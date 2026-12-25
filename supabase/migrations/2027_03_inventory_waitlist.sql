-- ============================================================================
-- BederPOS 2027 — Phase 2: Inventory/Stock Tracking (Items + Sizes + Apparel)
-- & Smart Back-in-Stock WhatsApp Waitlist (Idempotent & Non-Destructive).
-- ============================================================================

-- 1) Stock columns on items & item_sizes
alter table public.items add column if not exists track_stock boolean not null default false;
alter table public.items add column if not exists stock_qty integer;
alter table public.items add column if not exists size_mode text not null default 'size';
do $$
begin
  alter table public.items drop constraint if exists items_size_mode_check;
  alter table public.items add constraint items_size_mode_check
    check (size_mode in ('size', 'apparel'));
exception when others then null;
end $$;

alter table public.item_sizes add column if not exists stock_qty integer;

-- 2) Back-in-stock waitlist table
create table if not exists public.stock_waitlist (
  id uuid primary key default gen_random_uuid(),
  place_id uuid not null references public.places(id) on delete cascade,
  item_id uuid not null references public.items(id) on delete cascade,
  item_name text not null default '',
  size_id uuid references public.item_sizes(id) on delete set null,
  size_name text not null default '',
  customer_name text not null default '',
  customer_phone text not null,
  client_token text not null default '',
  status text not null default 'waiting' check (status in ('waiting', 'notified')),
  notified_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists idx_stock_waitlist_place_status on public.stock_waitlist(place_id, status, created_at desc);
create index if not exists idx_stock_waitlist_item on public.stock_waitlist(item_id, status);

alter table public.stock_waitlist enable row level security;
revoke select, insert, update, delete on public.stock_waitlist from anon;
grant select, insert, update, delete on public.stock_waitlist to authenticated;
drop policy if exists "member_manage_stock_waitlist" on public.stock_waitlist;
create policy "member_manage_stock_waitlist" on public.stock_waitlist
  for all to authenticated
  using (public.is_place_member(place_id, array['platform_owner','store_admin','manager','cashier']))
  with check (public.is_place_member(place_id, array['platform_owner','store_admin','manager','cashier']));

-- 3) Safe public RPC: register customer for back-in-stock notification
create or replace function public.register_stock_waitlist(
  p_place_id uuid,
  p_item_id uuid,
  p_item_name text default '',
  p_size_id uuid default null,
  p_size_name text default '',
  p_customer_name text default '',
  p_customer_phone text default '',
  p_client_token text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_phone text := regexp_replace(coalesce(p_customer_phone, ''), '[^0-9+]', '', 'g');
  v_size_name text := trim(coalesce(p_size_name, ''));
  v_row public.stock_waitlist%rowtype;
begin
  if length(regexp_replace(v_phone, '[^0-9]', '', 'g')) < 8 then
    raise exception 'INVALID_PHONE';
  end if;

  if not exists (select 1 from public.items where id = p_item_id and place_id = p_place_id) then
    raise exception 'ITEM_NOT_IN_TENANT';
  end if;

  select * into v_row
    from public.stock_waitlist
   where place_id = p_place_id
     and item_id = p_item_id
     and lower(coalesce(size_name, '')) = lower(v_size_name)
     and customer_phone = v_phone
     and status = 'waiting'
   limit 1;

  if found then
    update public.stock_waitlist
       set customer_name = coalesce(nullif(trim(p_customer_name), ''), customer_name)
     where id = v_row.id
    returning * into v_row;
    return jsonb_build_object('ok', true, 'duplicate', true, 'entry', to_jsonb(v_row));
  end if;

  insert into public.stock_waitlist (
    place_id, item_id, item_name, size_id, size_name, customer_name, customer_phone, client_token, status
  ) values (
    p_place_id, p_item_id, coalesce(p_item_name, ''), p_size_id, v_size_name,
    trim(coalesce(p_customer_name, '')), v_phone, trim(coalesce(p_client_token, '')), 'waiting'
  ) returning * into v_row;

  return jsonb_build_object('ok', true, 'duplicate', false, 'entry', to_jsonb(v_row));
end;
$$;

grant execute on function public.register_stock_waitlist(uuid, uuid, text, uuid, text, text, text, text) to anon, authenticated;

-- 4) Safe atomic RPC: decrement tracked item/size stock when an order is created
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
  v_enabled boolean;
  v_auto_dec boolean;
  v_size_inv boolean;
  v_line jsonb;
  v_item_id uuid;
  v_size_id uuid;
  v_size_name text;
  v_qty integer;
  v_updated integer := 0;
begin
  select coalesce(order_rules, '{}'::jsonb) into v_rules
    from public.settings
   where place_id = p_place_id;

  v_enabled := coalesce((v_rules->>'enableInventory')::boolean, false);
  v_auto_dec := coalesce((v_rules->>'autoDecrementStockOnOrder')::boolean, true);
  v_size_inv := coalesce((v_rules->>'enableSizeInventory')::boolean, false);

  if not v_enabled or not v_auto_dec then
    return jsonb_build_object('ok', true, 'skipped', true, 'updated', 0);
  end if;

  for v_line in select * from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb))
  loop
    v_item_id := nullif(v_line->>'item_id', '')::uuid;
    v_qty := greatest(1, coalesce((v_line->>'quantity')::integer, 1));
    v_size_id := nullif(v_line->>'size_id', '')::uuid;
    v_size_name := trim(coalesce(v_line->>'size_name', ''));

    if v_item_id is null then
      continue;
    end if;

    if v_size_inv and (v_size_id is not null or v_size_name <> '') then
      update public.item_sizes s
         set stock_qty = greatest(0, s.stock_qty - v_qty)
        from public.items i
       where s.item_id = i.id
         and i.id = v_item_id
         and i.place_id = p_place_id
         and s.stock_qty is not null
         and (
           (v_size_id is not null and s.id = v_size_id)
           or (v_size_name <> '' and lower(s.name_ar) = lower(v_size_name))
         );
      if found then
        v_updated := v_updated + 1;
        continue;
      end if;
    end if;

    update public.items
       set stock_qty = greatest(0, stock_qty - v_qty),
           updated_at = now()
     where id = v_item_id
       and place_id = p_place_id
       and (track_stock = true or stock_qty is not null)
       and stock_qty is not null;
    if found then
      v_updated := v_updated + 1;
    end if;
  end loop;

  return jsonb_build_object('ok', true, 'updated', v_updated);
end;
$$;

grant execute on function public.decrement_stock_for_order(uuid, jsonb) to anon, authenticated;
