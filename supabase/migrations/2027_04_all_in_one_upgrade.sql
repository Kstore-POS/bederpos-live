-- ============================================================================
-- BederPOS 2027 — ALL-IN-ONE IDEMPOTENT UPGRADE MIGRATION (Run ONCE in SQL Editor)
-- Combines ALL pending migrations + fixes pgcrypto search_path (error 42883)
-- + adds item-level multi-colors (items.colors).
-- 100% NON-DESTRUCTIVE & SAFE TO RE-RUN MULTIPLE TIMES.
-- ============================================================================

-- 0) Ensure pgcrypto extension exists in extensions schema
create extension if not exists "pgcrypto" with schema extensions;

-- 1) Fix pgcrypto search_path in set_staff_pin & verify_staff_pin (fixes 42883 gen_salt not found)
create or replace function public.set_staff_pin(
  p_place_id uuid,
  p_role_key text,
  p_pin text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_clean_pin text := trim(coalesce(p_pin, ''));
begin
  if p_role_key not in ('place_hub', 'orders', 'coupons', 'zones', 'stats', 'tools', 'special') then
    raise exception 'INVALID_ROLE_KEY';
  end if;
  if length(v_clean_pin) < 3 then
    raise exception 'PIN_TOO_SHORT';
  end if;

  if auth.uid() is not null then
    if not exists (
      select 1 from public.tenant_members
       where user_id = auth.uid()
         and is_active = true
         and (role = 'platform_owner' or (place_id = p_place_id and role in ('store_admin', 'manager')))
    ) then
      raise exception 'FORBIDDEN';
    end if;
  end if;

  insert into public.staff_pins (place_id, role_key, pin_hash, failed_attempts, locked_until, updated_at)
  values (p_place_id, p_role_key, crypt(v_clean_pin, gen_salt('bf')), 0, null, now())
  on conflict (place_id, role_key)
  do update set
    pin_hash = crypt(v_clean_pin, gen_salt('bf')),
    failed_attempts = 0,
    locked_until = null,
    updated_at = now();

  return jsonb_build_object('ok', true, 'role_key', p_role_key);
end;
$$;

create or replace function public.verify_staff_pin(p_place_id uuid, p_role_key text, p_pin text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_row public.staff_pins%rowtype;
begin
  select * into v_row from public.staff_pins
   where place_id = p_place_id and role_key = p_role_key for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'NOT_CONFIGURED');
  end if;
  if v_row.locked_until is not null and v_row.locked_until > now() then
    return jsonb_build_object('ok', false, 'reason', 'LOCKED', 'locked_until', v_row.locked_until);
  end if;
  if v_row.pin_hash = crypt(p_pin, v_row.pin_hash) then
    update public.staff_pins set failed_attempts = 0, locked_until = null, updated_at = now() where id = v_row.id;
    return jsonb_build_object('ok', true);
  end if;
  update public.staff_pins
     set failed_attempts = failed_attempts + 1,
         locked_until = case when failed_attempts + 1 >= 5 then now() + interval '5 minutes' else null end,
         updated_at = now()
   where id = v_row.id;
  return jsonb_build_object('ok', false, 'reason', 'INVALID_PIN');
end;
$$;

grant execute on function public.set_staff_pin(uuid, text, text) to authenticated;
grant execute on function public.verify_staff_pin(uuid, text, text) to anon, authenticated;

-- 2) Ensure staff_pins & roles_credentials allow 'stats' role
do $$
begin
  alter table public.roles_credentials drop constraint if exists roles_credentials_role_key_check;
  alter table public.roles_credentials add constraint roles_credentials_role_key_check
    check (role_key in ('admin', 'master_admin', 'place_hub', 'orders', 'coupons', 'zones', 'stats', 'tools', 'special'));
exception when others then null;
end $$;
do $$
begin
  alter table public.staff_pins drop constraint if exists staff_pins_role_key_check;
  alter table public.staff_pins add constraint staff_pins_role_key_check
    check (role_key in ('place_hub', 'orders', 'coupons', 'zones', 'stats', 'tools', 'special'));
exception when others then null;
end $$;

-- 3) RLS Policy on roles_credentials + Member Management RPCs
alter table public.roles_credentials enable row level security;
grant select, insert, update, delete on public.roles_credentials to authenticated;
drop policy if exists "member_manage_roles_credentials" on public.roles_credentials;
create policy "member_manage_roles_credentials" on public.roles_credentials
  for all to authenticated
  using (public.is_place_member(place_id, array['platform_owner', 'store_admin']))
  with check (public.is_place_member(place_id, array['platform_owner', 'store_admin']));

create or replace function public.admin_upsert_tenant_member(
  p_place_id uuid,
  p_user_identifier text,
  p_role text,
  p_is_active boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_ident text := trim(coalesce(p_user_identifier, ''));
  v_role text := trim(coalesce(p_role, 'store_admin'));
  v_user_id uuid;
  v_email text := '';
  v_place_id uuid := p_place_id;
  v_row public.tenant_members%rowtype;
begin
  if not public.is_platform_owner() then raise exception 'FORBIDDEN_PLATFORM_OWNER_ONLY'; end if;
  if v_ident = '' then raise exception 'USER_IDENTIFIER_REQUIRED'; end if;
  if v_role not in ('platform_owner', 'store_admin', 'manager', 'cashier', 'viewer') then raise exception 'INVALID_MEMBER_ROLE'; end if;
  if position('@' in v_ident) > 0 then
    select id, coalesce(email, '') into v_user_id, v_email from auth.users where lower(email) = lower(v_ident) limit 1;
  else
    begin v_user_id := v_ident::uuid; exception when invalid_text_representation then raise exception 'USER_NOT_FOUND_IN_AUTH'; end;
    select id, coalesce(email, '') into v_user_id, v_email from auth.users where id = v_user_id limit 1;
  end if;
  if v_user_id is null then raise exception 'USER_NOT_FOUND_IN_AUTH'; end if;
  if v_role = 'platform_owner' then
    v_place_id := null;
    select * into v_row from public.tenant_members where user_id = v_user_id and place_id is null limit 1;
    if found then
      update public.tenant_members set role = v_role, is_active = coalesce(p_is_active, true), updated_at = now() where id = v_row.id returning * into v_row;
    else
      insert into public.tenant_members (place_id, user_id, role, is_active, updated_at) values (null, v_user_id, v_role, coalesce(p_is_active, true), now()) returning * into v_row;
    end if;
  else
    if v_place_id is null then raise exception 'PLACE_REQUIRED_FOR_ROLE'; end if;
    insert into public.tenant_members (place_id, user_id, role, is_active, updated_at)
    values (v_place_id, v_user_id, v_role, coalesce(p_is_active, true), now())
    on conflict (place_id, user_id) do update set role = excluded.role, is_active = excluded.is_active, updated_at = now()
    returning * into v_row;
  end if;
  return jsonb_build_object('id', v_row.id, 'place_id', v_row.place_id, 'user_id', v_row.user_id, 'email', v_email, 'role', v_row.role, 'is_active', v_row.is_active, 'created_at', v_row.created_at, 'updated_at', v_row.updated_at);
end;
$$;

create or replace function public.platform_list_tenant_members()
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare v_result jsonb;
begin
  if not public.is_platform_owner() then raise exception 'FORBIDDEN_PLATFORM_OWNER_ONLY'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', tm.id, 'place_id', tm.place_id, 'user_id', tm.user_id, 'email', coalesce(u.email, ''), 'role', tm.role, 'is_active', tm.is_active, 'created_at', tm.created_at, 'updated_at', tm.updated_at) order by tm.created_at desc), '[]'::jsonb)
    into v_result from public.tenant_members tm left join auth.users u on u.id = tm.user_id;
  return v_result;
end;
$$;
grant execute on function public.admin_upsert_tenant_member(uuid, text, text, boolean) to authenticated;
grant execute on function public.platform_list_tenant_members() to authenticated;

-- 4) Places Stock Source Mode + Items Columns (Stock, Colors, Gallery) + Sizes Variants Columns
alter table public.places add column if not exists stock_source_mode text not null default 'web_master';
do $$
begin
  alter table public.places drop constraint if exists places_stock_source_mode_check;
  alter table public.places add constraint places_stock_source_mode_check
    check (stock_source_mode in ('none', 'web_master', 'pos_master', 'external_pos_master'));
exception when others then null;
end $$;

alter table public.items add column if not exists track_stock boolean not null default false;
alter table public.items add column if not exists stock_qty integer;
alter table public.items add column if not exists low_stock_threshold integer;
alter table public.items add column if not exists size_mode text not null default 'size';
alter table public.items add column if not exists gallery_urls jsonb not null default '[]'::jsonb;
alter table public.items add column if not exists colors jsonb not null default '[]'::jsonb;
do $$
begin
  alter table public.items drop constraint if exists items_size_mode_check;
  alter table public.items add constraint items_size_mode_check check (size_mode in ('size', 'apparel'));
exception when others then null;
end $$;

alter table public.item_sizes add column if not exists stock_qty integer;
alter table public.item_sizes add column if not exists is_active boolean not null default true;
alter table public.item_sizes add column if not exists attributes jsonb not null default '{}'::jsonb;
alter table public.item_sizes add column if not exists low_stock_threshold integer;
alter table public.item_sizes add column if not exists external_id text;

alter table public.pos_api_keys enable row level security;
revoke select, insert, update, delete on public.pos_api_keys from anon;
grant select, insert, update, delete on public.pos_api_keys to authenticated;
drop policy if exists "member_manage_pos_api_keys" on public.pos_api_keys;
create policy "member_manage_pos_api_keys" on public.pos_api_keys
  for all to authenticated
  using (public.is_place_member(place_id, array['platform_owner', 'store_admin']))
  with check (public.is_place_member(place_id, array['platform_owner', 'store_admin']));

-- 5) Stock Waitlist Table & RPC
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

create or replace function public.register_stock_waitlist(
  p_place_id uuid, p_item_id uuid, p_item_name text default '', p_size_id uuid default null,
  p_size_name text default '', p_customer_name text default '', p_customer_phone text default '', p_client_token text default ''
)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_phone text := regexp_replace(coalesce(p_customer_phone, ''), '[^0-9+]', '', 'g');
  v_size_name text := trim(coalesce(p_size_name, ''));
  v_row public.stock_waitlist%rowtype;
begin
  if length(regexp_replace(v_phone, '[^0-9]', '', 'g')) < 8 then raise exception 'INVALID_PHONE'; end if;
  if not exists (select 1 from public.items where id = p_item_id and place_id = p_place_id) then raise exception 'ITEM_NOT_IN_TENANT'; end if;
  select * into v_row from public.stock_waitlist
   where place_id = p_place_id and item_id = p_item_id and lower(coalesce(size_name, '')) = lower(v_size_name) and customer_phone = v_phone and status = 'waiting' limit 1;
  if found then
    update public.stock_waitlist set customer_name = coalesce(nullif(trim(p_customer_name), ''), customer_name) where id = v_row.id returning * into v_row;
    return jsonb_build_object('ok', true, 'duplicate', true, 'entry', to_jsonb(v_row));
  end if;
  insert into public.stock_waitlist (place_id, item_id, item_name, size_id, size_name, customer_name, customer_phone, client_token, status)
  values (p_place_id, p_item_id, coalesce(p_item_name, ''), p_size_id, v_size_name, trim(coalesce(p_customer_name, '')), v_phone, trim(coalesce(p_client_token, '')), 'waiting')
  returning * into v_row;
  return jsonb_build_object('ok', true, 'duplicate', false, 'entry', to_jsonb(v_row));
end;
$$;
grant execute on function public.register_stock_waitlist(uuid, uuid, text, uuid, text, text, text, text) to anon, authenticated;

-- 6) Stage 3: Item Option Groups & Add-ons Linkage
create table if not exists public.item_option_groups (
  id uuid primary key default gen_random_uuid(),
  place_id uuid not null references public.places(id) on delete cascade,
  item_id uuid not null references public.items(id) on delete cascade,
  name_ar text not null,
  name_en text default '',
  selection_mode text not null default 'multiple' check (selection_mode in ('single','multiple')),
  is_required boolean not null default false,
  min_select integer not null default 0 check (min_select >= 0),
  max_select integer not null default 0 check (max_select >= 0),
  sort_order integer not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);
create index if not exists idx_item_option_groups_item on public.item_option_groups(item_id, sort_order);
create index if not exists idx_item_option_groups_place on public.item_option_groups(place_id);
alter table public.item_addons add column if not exists group_id uuid references public.item_option_groups(id) on delete set null;
alter table public.item_addons add column if not exists name_en text default '';
alter table public.item_addons add column if not exists sort_order integer not null default 0;
create index if not exists idx_item_addons_group on public.item_addons(group_id);
alter table public.item_option_groups enable row level security;
drop policy if exists anon_read_item_option_groups on public.item_option_groups;
create policy anon_read_item_option_groups on public.item_option_groups for select using (true);
drop policy if exists member_manage_item_option_groups on public.item_option_groups;
create policy member_manage_item_option_groups on public.item_option_groups
  for all to authenticated
  using (public.is_place_member(place_id, array['platform_owner','store_admin','manager']))
  with check (public.is_place_member(place_id, array['platform_owner','store_admin','manager']));
grant select on public.item_option_groups to anon;
grant all on public.item_option_groups to authenticated;

-- 7) Stage 4: Supabase Storage Bucket `bederpos-media` + Policies
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('bederpos-media', 'bederpos-media', true, 5242880, array['image/webp', 'image/jpeg', 'image/png', 'image/gif'])
on conflict (id) do update set public = excluded.public, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists bederpos_media_public_read on storage.objects;
create policy bederpos_media_public_read on storage.objects for select using (bucket_id = 'bederpos-media');
drop policy if exists bederpos_media_auth_insert on storage.objects;
create policy bederpos_media_auth_insert on storage.objects for insert to authenticated with check (bucket_id = 'bederpos-media');
drop policy if exists bederpos_media_auth_update on storage.objects;
create policy bederpos_media_auth_update on storage.objects for update to authenticated using (bucket_id = 'bederpos-media') with check (bucket_id = 'bederpos-media');
drop policy if exists bederpos_media_auth_delete on storage.objects;
create policy bederpos_media_auth_delete on storage.objects for delete to authenticated using (bucket_id = 'bederpos-media');

-- 8) Stage 4: Stock Movements Ledger + Upgraded `decrement_stock_for_order`
create table if not exists public.stock_movements (
  id uuid primary key default gen_random_uuid(),
  place_id uuid not null references public.places(id) on delete cascade,
  item_id uuid references public.items(id) on delete set null,
  item_name text default '',
  size_id uuid references public.item_sizes(id) on delete set null,
  size_name text default '',
  movement_type text not null default 'adjustment' check (movement_type in ('sale', 'restock', 'adjustment', 'return', 'damage')),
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
create policy member_read_stock_movements on public.stock_movements for select to authenticated using (public.is_place_member(place_id, array['platform_owner','store_admin','manager','cashier']));
drop policy if exists member_manage_stock_movements on public.stock_movements;
create policy member_manage_stock_movements on public.stock_movements for all to authenticated using (public.is_place_member(place_id, array['platform_owner','store_admin','manager','cashier'])) with check (public.is_place_member(place_id, array['platform_owner','store_admin','manager','cashier']));
grant select, insert, update, delete on public.stock_movements to authenticated;

create or replace function public.decrement_stock_for_order(p_place_id uuid, p_lines jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_rules jsonb; v_stock_source text; v_line jsonb; v_item_id uuid; v_size_id uuid; v_size_name text;
  v_qty int; v_updated int := 0; v_prev int; v_next int; v_item_name text; v_found_sz_id uuid; v_found_sz_name text;
begin
  select order_rules into v_rules from public.settings where place_id = p_place_id;
  if coalesce((v_rules->>'enableInventory')::boolean, false) = false then return jsonb_build_object('ok', true, 'skipped', true, 'updated', 0); end if;
  if coalesce((v_rules->>'autoDecrementStockOnOrder')::boolean, true) = false then return jsonb_build_object('ok', true, 'skipped', true, 'updated', 0); end if;
  select coalesce(stock_source_mode, 'web_master') into v_stock_source from public.places where id = p_place_id;

  for v_line in select * from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) loop
    v_qty := greatest(1, coalesce((v_line->>'quantity')::int, 1));
    v_item_id := nullif(trim(coalesce(v_line->>'item_id', '')), '')::uuid;
    v_size_id := nullif(trim(coalesce(v_line->>'size_id', '')), '')::uuid;
    v_size_name := trim(coalesce(v_line->>'size_name', ''));
    if v_item_id is null then continue; end if;
    select name_ar into v_item_name from public.items where id = v_item_id and place_id = p_place_id;

    if coalesce((v_rules->>'enableSizeInventory')::boolean, false) = true and (v_size_id is not null or v_size_name <> '') then
      select id, name_ar, stock_qty into v_found_sz_id, v_found_sz_name, v_prev from public.item_sizes
       where item_id = v_item_id and ((v_size_id is not null and id = v_size_id) or (v_size_name <> '' and trim(name_ar) = v_size_name)) and stock_qty is not null limit 1;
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

    select stock_qty into v_prev from public.items where id = v_item_id and place_id = p_place_id and stock_qty is not null;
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

-- 9) Reload PostgREST schema cache automatically
notify pgrst, 'reload schema';
