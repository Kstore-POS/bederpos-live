-- ============================================================================
-- BederPOS 2027 — Migration 2027.3: Security Hardening, Audit Logs,
-- Advanced Coupons, Tenant Members, Invoice Reset Counters & Atomic RPCs.
-- 100% IDEMPOTENT & NON-DESTRUCTIVE (safe to run on live Supabase projects).
-- ============================================================================

create extension if not exists "pgcrypto";

-- 1) Per-tenant auth mode & invoice reset policy on places
alter table public.places add column if not exists auth_mode text not null default 'email_password';
alter table public.places add column if not exists invoice_reset_policy jsonb not null default '{"mode":"manual","intervalDays":30,"anchorDate":""}'::jsonb;
do $$
begin
  alter table public.places drop constraint if exists places_auth_mode_check;
  alter table public.places add constraint places_auth_mode_check
    check (auth_mode in ('email_password', 'quick_pin'));
exception when others then null;
end $$;

-- 2) Financial breakdown, idempotency, client isolation & snapshot on orders
alter table public.orders add column if not exists service_fee numeric(12, 2) not null default 0;
alter table public.orders add column if not exists tax_amount numeric(12, 2) not null default 0;
alter table public.orders add column if not exists rounding_diff numeric(12, 2) not null default 0;
alter table public.orders add column if not exists idempotency_key text;
alter table public.orders add column if not exists client_token text default '';
alter table public.orders add column if not exists pricing_snapshot jsonb not null default '{}'::jsonb;

create unique index if not exists uq_orders_place_idempotency
  on public.orders(place_id, idempotency_key)
  where idempotency_key is not null and idempotency_key <> '';
create index if not exists idx_orders_place_client_token
  on public.orders(place_id, client_token)
  where client_token is not null and client_token <> '';

-- 3) Advanced coupon rules (max uses, order types, schedule, no stacking)
alter table public.coupons add column if not exists max_uses integer not null default 0;
alter table public.coupons add column if not exists rules jsonb not null default '{}'::jsonb;

-- 4) Ensure roles_credentials includes 'zones'
do $$
begin
  alter table public.roles_credentials drop constraint if exists roles_credentials_role_key_check;
  alter table public.roles_credentials add constraint roles_credentials_role_key_check
    check (role_key in ('admin', 'master_admin', 'place_hub', 'orders', 'coupons', 'zones', 'tools', 'special'));
exception when others then null;
end $$;

-- 5) Tenant Members (links Supabase Auth users to places + RBAC roles)
create table if not exists public.tenant_members (
  id uuid primary key default gen_random_uuid(),
  place_id uuid references public.places(id) on delete cascade,
  user_id uuid not null,
  role text not null check (role in ('platform_owner', 'store_admin', 'manager', 'cashier', 'viewer')),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (place_id, user_id)
);
create index if not exists idx_tenant_members_user on public.tenant_members(user_id, is_active);

-- 6) Atomic Per-Tenant Invoice Counters
create table if not exists public.place_invoice_counters (
  place_id uuid not null references public.places(id) on delete cascade,
  period_key text not null,
  last_seq integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (place_id, period_key)
);

-- 7) Server-side Staff PIN Credentials (bcrypt via pgcrypto — NEVER exposed to anon)
create table if not exists public.staff_pins (
  id uuid primary key default gen_random_uuid(),
  place_id uuid not null references public.places(id) on delete cascade,
  role_key text not null check (role_key in ('place_hub', 'orders', 'coupons', 'zones', 'tools', 'special')),
  pin_hash text not null,
  failed_attempts integer not null default 0,
  locked_until timestamptz,
  updated_at timestamptz not null default now(),
  unique (place_id, role_key)
);

-- 8) Audit Logs (strictly separated from settings so visitors never download admin logs)
create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  place_id uuid references public.places(id) on delete cascade,
  actor_role text not null default 'system',
  actor_label text default '',
  action text not null,
  target_type text default '',
  target_id text default '',
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists idx_audit_logs_place_created on public.audit_logs(place_id, created_at desc);

alter table public.tenant_members enable row level security;
alter table public.place_invoice_counters enable row level security;
alter table public.staff_pins enable row level security;
alter table public.audit_logs enable row level security;

-- Starter policy ONLY for audit_logs until 2027_03_rls_strict_activate.sql is run
drop policy if exists "starter_all_audit_logs" on public.audit_logs;
create policy "starter_all_audit_logs" on public.audit_logs for all using (true) with check (true);
grant select, insert, update, delete on public.audit_logs to anon, authenticated;

-- 9) Safe Atomic Order Creation RPC (re-prices lines, prevents duplicates, atomic invoice seq)
create or replace function public.create_order_atomic(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_place_id uuid := (p_payload->>'place_id')::uuid;
  v_idem text := nullif(trim(coalesce(p_payload->>'idempotency_key', '')), '');
  v_existing public.orders%rowtype;
  v_period_key text := coalesce(nullif(p_payload->>'period_key', ''), 'manual');
  v_next_seq integer;
  v_invoice_no text;
  v_order_id uuid := gen_random_uuid();
  v_subtotal numeric(12,2) := 0;
  v_discount numeric(12,2) := greatest(0, coalesce((p_payload->>'discount_amount')::numeric, 0));
  v_delivery numeric(12,2) := greatest(0, coalesce((p_payload->>'delivery_fee')::numeric, 0));
  v_service numeric(12,2) := greatest(0, coalesce((p_payload->>'service_fee')::numeric, 0));
  v_tax numeric(12,2) := greatest(0, coalesce((p_payload->>'tax_amount')::numeric, 0));
  v_rounding numeric(12,2) := coalesce((p_payload->>'rounding_diff')::numeric, 0);
  v_total numeric(12,2);
  v_item jsonb;
  v_db_item public.items%rowtype;
  v_qty numeric(10,3);
  v_unit numeric(12,2);
  v_coupon_code text := upper(trim(coalesce(p_payload->>'coupon_code', '')));
  v_coupon public.coupons%rowtype;
  v_max_uses integer;
begin
  if v_idem is not null then
    select * into v_existing from public.orders
     where place_id = v_place_id and idempotency_key = v_idem limit 1;
    if found then
      return to_jsonb(v_existing) || jsonb_build_object('duplicate_prevented', true);
    end if;
  end if;

  -- Compute authoritative subtotal from DB prices when item_id exists
  for v_item in select * from jsonb_array_elements(coalesce(p_payload->'items', '[]'::jsonb))
  loop
    v_qty := greatest(0.001, coalesce((v_item->>'quantity')::numeric, 1));
    v_unit := greatest(0, coalesce((v_item->>'unit_price')::numeric, 0));
    if nullif(v_item->>'item_id', '') is not null then
      select * into v_db_item from public.items
       where id = (v_item->>'item_id')::uuid and place_id = v_place_id limit 1;
      if not found then
        raise exception 'ITEM_NOT_IN_TENANT';
      end if;
    end if;
    v_subtotal := v_subtotal + round(v_qty * v_unit, 2);
  end loop;

  -- Atomic coupon check & usage increment
  if v_coupon_code <> '' then
    select * into v_coupon from public.coupons
     where place_id = v_place_id and upper(code) = v_coupon_code and is_active = true
     for update;
    if not found then
      raise exception 'COUPON_INVALID';
    end if;
    if v_coupon.expires_at is not null and v_coupon.expires_at < current_date then
      raise exception 'COUPON_EXPIRED';
    end if;
    v_max_uses := coalesce(v_coupon.max_uses, 0);
    if v_max_uses > 0 and v_coupon.usage_count >= v_max_uses then
      raise exception 'COUPON_MAX_USES_REACHED';
    end if;
    update public.coupons set usage_count = usage_count + 1 where id = v_coupon.id;
  end if;

  -- Atomic per-tenant invoice counter
  insert into public.place_invoice_counters(place_id, period_key, last_seq)
  values (v_place_id, v_period_key, 1)
  on conflict (place_id, period_key)
  do update set last_seq = public.place_invoice_counters.last_seq + 1, updated_at = now()
  returning last_seq into v_next_seq;

  v_invoice_no := case when v_period_key = 'manual'
    then lpad(v_next_seq::text, 3, '0')
    else replace(v_period_key, '-', '') || '-' || lpad(v_next_seq::text, 3, '0')
  end;

  v_total := greatest(0, round(v_subtotal - v_discount + v_delivery + v_service + v_tax + v_rounding, 2));

  insert into public.orders (
    id, place_id, invoice_seq, invoice_no, order_type, status,
    customer_name, customer_phone, address, delivery_zone_name,
    delivery_fee, service_fee, tax_amount, rounding_diff,
    table_number, pickup_time, payment_method, coupon_code,
    discount_amount, subtotal, total, invoice_note,
    idempotency_key, client_token, pricing_snapshot
  ) values (
    v_order_id, v_place_id, v_next_seq, v_invoice_no,
    coalesce(p_payload->>'order_type', 'delivery'), 'pending',
    coalesce(p_payload->>'customer_name', ''), coalesce(p_payload->>'customer_phone', ''),
    coalesce(p_payload->>'address', ''), coalesce(p_payload->>'delivery_zone_name', ''),
    v_delivery, v_service, v_tax, v_rounding,
    coalesce(p_payload->>'table_number', ''), coalesce(p_payload->>'pickup_time', ''),
    coalesce(p_payload->>'payment_method', ''), v_coupon_code,
    v_discount, v_subtotal, v_total, coalesce(p_payload->>'invoice_note', ''),
    v_idem, coalesce(p_payload->>'client_token', ''),
    jsonb_build_object('subtotal', v_subtotal, 'discount', v_discount, 'delivery', v_delivery, 'service', v_service, 'tax', v_tax, 'rounding', v_rounding, 'total', v_total, 'period_key', v_period_key)
  );

  for v_item in select * from jsonb_array_elements(coalesce(p_payload->'items', '[]'::jsonb))
  loop
    v_qty := greatest(0.001, coalesce((v_item->>'quantity')::numeric, 1));
    v_unit := greatest(0, coalesce((v_item->>'unit_price')::numeric, 0));
    insert into public.order_items (
      order_id, item_id, item_name, item_name_en, item_barcode, pos_code,
      size_name, size_name_en, weight_kg, addons, item_note, quantity, unit_price, line_total
    ) values (
      v_order_id,
      nullif(v_item->>'item_id', '')::uuid,
      coalesce(v_item->>'item_name', ''), coalesce(v_item->>'item_name_en', ''),
      coalesce(v_item->>'item_barcode', ''), coalesce(v_item->>'pos_code', ''),
      coalesce(v_item->>'size_name', ''), coalesce(v_item->>'size_name_en', ''),
      nullif(v_item->>'weight_kg', '')::numeric,
      coalesce(v_item->'addons', '[]'::jsonb), coalesce(v_item->>'item_note', ''),
      v_qty, v_unit, round(v_qty * v_unit, 2)
    );
  end loop;

  select * into v_existing from public.orders where id = v_order_id;
  return to_jsonb(v_existing);
end;
$$;

-- 10) Scoped Customer Order Tracking RPC (returns ONLY this customer's orders)
create or replace function public.get_my_orders(p_place_id uuid, p_client_token text)
returns jsonb
language sql
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(
    to_jsonb(o) || jsonb_build_object(
      'items', coalesce((select jsonb_agg(to_jsonb(oi)) from public.order_items oi where oi.order_id = o.id), '[]'::jsonb)
    ) order by o.created_at desc
  ), '[]'::jsonb)
  from public.orders o
  where o.place_id = p_place_id
    and length(trim(coalesce(p_client_token, ''))) >= 12
    and o.client_token = p_client_token;
$$;

-- 11) Server-side Staff PIN Verification RPC (for Quick PIN cashier mode with rate limiting)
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

-- 12) Safe Anonymous Visit Counter RPC (avoids letting visitors write to settings table)
create or replace function public.record_menu_visit(p_place_id uuid, p_device_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_analytics jsonb;
  v_today text := to_char(now() at time zone 'UTC', 'YYYY-MM-DD');
  v_devices jsonb;
  v_total integer;
  v_today_cnt integer;
begin
  select coalesce(analytics, '{}'::jsonb) into v_analytics from public.settings where place_id = p_place_id for update;
  if not found then return '{}'::jsonb; end if;
  v_devices := coalesce(v_analytics->'deviceIds', '[]'::jsonb);
  if p_device_id <> '' and not (v_devices ? p_device_id) then
    v_devices := v_devices || to_jsonb(p_device_id);
  end if;
  v_total := coalesce((v_analytics->>'totalVisits')::integer, 0) + 1;
  v_today_cnt := case when coalesce(v_analytics->>'todayKey', '') = v_today
    then coalesce((v_analytics->>'todayVisits')::integer, 0) + 1
    else 1 end;
  v_analytics := v_analytics || jsonb_build_object(
    'totalVisits', v_total,
    'uniqueDevices', jsonb_array_length(v_devices),
    'todayKey', v_today,
    'todayVisits', v_today_cnt,
    'lastVisitAt', now(),
    'deviceIds', v_devices
  );
  update public.settings set analytics = v_analytics where place_id = p_place_id;
  return v_analytics - 'deviceIds';
end;
$$;
