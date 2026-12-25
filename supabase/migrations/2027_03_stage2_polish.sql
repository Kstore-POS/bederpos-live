-- ============================================================================
-- BederPOS 2027 — Stage 2 Polish Migration (Idempotent & Non-Destructive)
-- Adds:
--   1) public.validate_coupon()         — safe single-coupon check for Strict RLS
--   2) Per-customer coupon usage cap    — enforces max_uses_per_customer (default 1)
--   3) 'stats' role key                 — protects dedicated Stats tab in manage.html
-- ============================================================================

-- 1) Add 'stats' role to roles_credentials and staff_pins CHECK constraints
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

-- 2) Safe single-coupon validation RPC (never exposes the full coupons table to anon)
create or replace function public.validate_coupon(
  p_place_id uuid,
  p_code text,
  p_client_token text default '',
  p_customer_phone text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_code text := upper(trim(coalesce(p_code, '')));
  v_coupon public.coupons%rowtype;
  v_max_uses integer;
  v_max_per_cust integer;
  v_cust_used integer := 0;
  v_tok text := trim(coalesce(p_client_token, ''));
  v_phone text := trim(coalesce(p_customer_phone, ''));
begin
  if v_code = '' then
    return jsonb_build_object('valid', false, 'reason', 'أدخل كود الكوبون.');
  end if;

  select * into v_coupon from public.coupons
   where place_id = p_place_id and upper(code) = v_code
   limit 1;

  if not found or v_coupon.is_active = false then
    return jsonb_build_object('valid', false, 'reason', 'كود الكوبون غير موجود أو موقوف.');
  end if;

  if v_coupon.expires_at is not null and v_coupon.expires_at < current_date then
    return jsonb_build_object('valid', false, 'reason', 'هذا الكوبون منتهي الصلاحية.');
  end if;

  v_max_uses := coalesce(v_coupon.max_uses, 0);
  if v_max_uses > 0 and coalesce(v_coupon.usage_count, 0) >= v_max_uses then
    return jsonb_build_object('valid', false, 'reason', 'تم استنفاد الحد الأقصى لاستخدام هذا الكوبون.');
  end if;

  v_max_per_cust := coalesce((v_coupon.rules->>'max_uses_per_customer')::integer, 1);
  if v_max_per_cust > 0 and (v_tok <> '' or v_phone <> '') then
    select count(*)::integer into v_cust_used from public.orders
     where place_id = p_place_id
       and upper(coalesce(coupon_code, '')) = v_code
       and status <> 'rejected'
       and (
         (v_tok <> '' and client_token = v_tok)
         or (v_phone <> '' and customer_phone = v_phone)
       );
    if v_cust_used >= v_max_per_cust then
      return jsonb_build_object(
        'valid', false,
        'customerUsageCount', v_cust_used,
        'reason', 'لقد استخدمت هذا الكوبون بالحد الأقصى المسموح لكل عميل.'
      );
    end if;
  end if;

  return jsonb_build_object(
    'valid', true,
    'customerUsageCount', v_cust_used,
    'coupon', jsonb_build_object(
      'id', v_coupon.id,
      'code', v_coupon.code,
      'type', v_coupon.type,
      'value', v_coupon.value,
      'min_order', v_coupon.min_order,
      'max_uses', v_coupon.max_uses,
      'usage_count', v_coupon.usage_count,
      'rules', v_coupon.rules,
      'expires_at', v_coupon.expires_at,
      'is_active', v_coupon.is_active
    )
  );
end;
$$;

-- 3) Upgrade create_order_atomic to enforce max_uses_per_customer atomically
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
  v_max_per_cust integer;
  v_cust_used integer := 0;
  v_tok text := trim(coalesce(p_payload->>'client_token', ''));
  v_phone text := trim(coalesce(p_payload->>'customer_phone', ''));
begin
  if v_idem is not null then
    select * into v_existing from public.orders
     where place_id = v_place_id and idempotency_key = v_idem limit 1;
    if found then
      return to_jsonb(v_existing) || jsonb_build_object('duplicate_prevented', true);
    end if;
  end if;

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
    v_max_per_cust := coalesce((v_coupon.rules->>'max_uses_per_customer')::integer, 1);
    if v_max_per_cust > 0 and (v_tok <> '' or v_phone <> '') then
      select count(*)::integer into v_cust_used from public.orders
       where place_id = v_place_id
         and upper(coalesce(coupon_code, '')) = v_coupon_code
         and status <> 'rejected'
         and ((v_tok <> '' and client_token = v_tok) or (v_phone <> '' and customer_phone = v_phone));
      if v_cust_used >= v_max_per_cust then
        raise exception 'COUPON_PER_CUSTOMER_LIMIT';
      end if;
    end if;
    update public.coupons set usage_count = usage_count + 1 where id = v_coupon.id;
  end if;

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
    coalesce(p_payload->>'customer_name', ''), v_phone,
    coalesce(p_payload->>'address', ''), coalesce(p_payload->>'delivery_zone_name', ''),
    v_delivery, v_service, v_tax, v_rounding,
    coalesce(p_payload->>'table_number', ''), coalesce(p_payload->>'pickup_time', ''),
    coalesce(p_payload->>'payment_method', ''), v_coupon_code,
    v_discount, v_subtotal, v_total, coalesce(p_payload->>'invoice_note', ''),
    v_idem, v_tok,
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

-- 4) Update set_staff_pin allowed roles to include 'stats'
create or replace function public.set_staff_pin(
  p_place_id uuid,
  p_role_key text,
  p_pin text
)
returns jsonb
language plpgsql
security definer
set search_path = public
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

grant execute on function public.validate_coupon(uuid, text, text, text) to anon, authenticated;
grant execute on function public.create_order_atomic(jsonb) to anon, authenticated;
grant execute on function public.set_staff_pin(uuid, text, text) to authenticated;
