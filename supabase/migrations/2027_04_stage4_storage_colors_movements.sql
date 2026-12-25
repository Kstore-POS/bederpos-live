-- BederPOS 2027 — Stage 4 Migration (idempotent, Strict RLS)
-- 1) Supabase Storage public bucket `bederpos-media` (5 MB max, raster images only)
-- 2) Multi-image gallery column `items.gallery_urls`
-- 3) Stock movements ledger `public.stock_movements` (active in `web_master` mode)
-- 4) Upgraded `decrement_stock_for_order` RPC logging `'sale'` movements when `stock_source_mode = 'web_master'`

-- ============================================================================
-- 1) Storage Bucket & RLS Policies (`bederpos-media`)
-- ============================================================================
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'bederpos-media',
  'bederpos-media',
  true,
  5242880,
  array['image/webp', 'image/jpeg', 'image/png', 'image/gif']
)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists bederpos_media_public_read on storage.objects;
create policy bederpos_media_public_read
  on storage.objects
  for select
  using (bucket_id = 'bederpos-media');

drop policy if exists bederpos_media_auth_insert on storage.objects;
create policy bederpos_media_auth_insert
  on storage.objects
  for insert
  to authenticated
  with check (bucket_id = 'bederpos-media');

drop policy if exists bederpos_media_auth_update on storage.objects;
create policy bederpos_media_auth_update
  on storage.objects
  for update
  to authenticated
  using (bucket_id = 'bederpos-media')
  with check (bucket_id = 'bederpos-media');

drop policy if exists bederpos_media_auth_delete on storage.objects;
create policy bederpos_media_auth_delete
  on storage.objects
  for delete
  to authenticated
  using (bucket_id = 'bederpos-media');

-- ============================================================================
-- 2) Multi-Image Gallery on `public.items`
-- ============================================================================
alter table public.items
  add column if not exists gallery_urls jsonb not null default '[]'::jsonb;

-- ============================================================================
-- 3) Stock Movements Ledger (`public.stock_movements`)
-- ============================================================================
create table if not exists public.stock_movements (
  id uuid primary key default gen_random_uuid(),
  place_id uuid not null references public.places(id) on delete cascade,
  item_id uuid references public.items(id) on delete set null,
  item_name text default '',
  size_id uuid references public.item_sizes(id) on delete set null,
  size_name text default '',
  movement_type text not null default 'adjustment'
    check (movement_type in ('sale', 'restock', 'adjustment', 'return', 'damage')),
  delta_qty integer not null default 0,
  qty_before integer,
  qty_after integer,
  ref_order_id uuid references public.orders(id) on delete set null,
  note text default '',
  actor_label text default '',
  created_at timestamptz not null default now()
);

create index if not exists idx_stock_movements_place_created on public.stock_movements(place_id, created_at desc);
create index if not exists idx_stock_movements_item on public.stock_movements(item_id);

alter table public.stock_movements enable row level security;

drop policy if exists member_read_stock_movements on public.stock_movements;
create policy member_read_stock_movements
  on public.stock_movements
  for select
  to authenticated
  using (public.is_place_member(place_id, array['platform_owner','store_admin','manager','cashier']));

drop policy if exists member_manage_stock_movements on public.stock_movements;
create policy member_manage_stock_movements
  on public.stock_movements
  for all
  to authenticated
  using (public.is_place_member(place_id, array['platform_owner','store_admin','manager','cashier']))
  with check (public.is_place_member(place_id, array['platform_owner','store_admin','manager','cashier']));

grant select, insert, update, delete on public.stock_movements to authenticated;

-- ============================================================================
-- 4) Upgrade `decrement_stock_for_order` RPC to log movements in `web_master` mode
-- ============================================================================
create or replace function public.decrement_stock_for_order(
  p_place_id uuid,
  p_lines jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rules jsonb;
  v_stock_source text;
  v_line jsonb;
  v_item_id uuid;
  v_size_id uuid;
  v_size_name text;
  v_qty int;
  v_updated int := 0;
  v_prev int;
  v_next int;
  v_item_name text;
  v_found_sz_id uuid;
  v_found_sz_name text;
begin
  select order_rules into v_rules from public.settings where place_id = p_place_id;
  if coalesce((v_rules->>'enableInventory')::boolean, false) = false then
    return jsonb_build_object('ok', true, 'skipped', true, 'updated', 0);
  end if;
  if coalesce((v_rules->>'autoDecrementStockOnOrder')::boolean, true) = false then
    return jsonb_build_object('ok', true, 'skipped', true, 'updated', 0);
  end if;

  select coalesce(stock_source_mode, 'web_master') into v_stock_source
  from public.places where id = p_place_id;

  for v_line in select * from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb))
  loop
    v_qty := greatest(1, coalesce((v_line->>'quantity')::int, 1));
    v_item_id := nullif(trim(coalesce(v_line->>'item_id', '')), '')::uuid;
    v_size_id := nullif(trim(coalesce(v_line->>'size_id', '')), '')::uuid;
    v_size_name := trim(coalesce(v_line->>'size_name', ''));
    if v_item_id is null then continue; end if;

    select name_ar into v_item_name from public.items where id = v_item_id and place_id = p_place_id;

    if coalesce((v_rules->>'enableSizeInventory')::boolean, false) = true and (v_size_id is not null or v_size_name <> '') then
      select id, name_ar, stock_qty into v_found_sz_id, v_found_sz_name, v_prev
      from public.item_sizes
      where item_id = v_item_id
        and ((v_size_id is not null and id = v_size_id) or (v_size_name <> '' and trim(name_ar) = v_size_name))
        and stock_qty is not null
      limit 1;

      if v_found_sz_id is not null then
        v_next := greatest(0, v_prev - v_qty);
        update public.item_sizes set stock_qty = v_next where id = v_found_sz_id;
        v_updated := v_updated + 1;
        if v_stock_source = 'web_master' then
          insert into public.stock_movements (place_id, item_id, item_name, size_id, size_name, movement_type, delta_qty, qty_before, qty_after, note, actor_label)
          values (p_place_id, v_item_id, coalesce(v_item_name, ''), v_found_sz_id, coalesce(v_found_sz_name, ''), 'sale', v_next - v_prev, v_prev, v_next, 'خصم تلقائي عند الطلب', 'طلب عميل');
        end if;
        continue;
      end if;
    end if;

    select stock_qty into v_prev
    from public.items
    where id = v_item_id and place_id = p_place_id and stock_qty is not null;

    if v_prev is not null then
      v_next := greatest(0, v_prev - v_qty);
      update public.items set stock_qty = v_next where id = v_item_id and place_id = p_place_id;
      v_updated := v_updated + 1;
      if v_stock_source = 'web_master' then
        insert into public.stock_movements (place_id, item_id, item_name, movement_type, delta_qty, qty_before, qty_after, note, actor_label)
        values (p_place_id, v_item_id, coalesce(v_item_name, ''), 'sale', v_next - v_prev, v_prev, v_next, 'خصم تلقائي عند الطلب', 'طلب عميل');
      end if;
    end if;
  end loop;

  return jsonb_build_object('ok', true, 'updated', v_updated, 'stock_source_mode', v_stock_source);
end;
$$;

grant execute on function public.decrement_stock_for_order(uuid, jsonb) to anon, authenticated;
