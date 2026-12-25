-- ============================================================================
-- BederPOS 2027 — Stage 2 SQL Helpers (Idempotent & Non-Destructive)
-- Adds:
--   1) public.set_staff_pin()         — bcrypt-hashed Quick PIN setter
--   2) public.claim_lucky_discount()  — atomic visitor claim without UPDATE on settings
--   3) RPC execution grants aligned with Stage 2 Auth & Strict RLS
-- ============================================================================

create extension if not exists "pgcrypto";

-- 1) Server-side bcrypt Staff PIN setter (replaces plaintext/client-side hashes for Quick PIN mode)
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
  if p_role_key not in ('place_hub', 'orders', 'coupons', 'zones', 'tools', 'special') then
    raise exception 'INVALID_ROLE_KEY';
  end if;
  if length(v_clean_pin) < 3 then
    raise exception 'PIN_TOO_SHORT';
  end if;

  -- Once strict RLS is active with Supabase Auth, enforce tenant membership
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

-- 2) Atomic Welcome Lucky Discount Claim RPC (avoids letting anon update settings directly)
create or replace function public.claim_lucky_discount(
  p_place_id uuid,
  p_device_id text,
  p_claim jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_camp jsonb;
  v_claims jsonb;
  v_count integer;
  v_max integer;
  v_dev text := trim(coalesce(p_device_id, ''));
begin
  if v_dev = '' then
    return jsonb_build_object('ok', false, 'reason', 'MISSING_DEVICE');
  end if;

  select coalesce(lucky_campaign, '{}'::jsonb)
    into v_camp
    from public.settings
   where place_id = p_place_id
   for update;

  if not found or coalesce((v_camp->>'enabled')::boolean, false) = false then
    return jsonb_build_object('ok', false, 'reason', 'CAMPAIGN_DISABLED');
  end if;

  v_claims := coalesce(v_camp->'deviceClaims', '{}'::jsonb);
  if v_claims ? v_dev then
    return jsonb_build_object('ok', true, 'existing', true, 'claim', v_claims->v_dev);
  end if;

  v_count := coalesce((v_camp->>'claimsCount')::integer, 0);
  v_max := coalesce((v_camp->>'maxClaims')::integer, 0);
  if v_max > 0 and v_count >= v_max then
    return jsonb_build_object('ok', false, 'reason', 'MAX_CLAIMS_REACHED');
  end if;

  v_claims := v_claims || jsonb_build_object(v_dev, p_claim);
  v_camp := v_camp || jsonb_build_object(
    'claimsCount', v_count + 1,
    'deviceClaims', v_claims
  );

  update public.settings set lucky_campaign = v_camp where place_id = p_place_id;
  return jsonb_build_object('ok', true, 'existing', false, 'claim', p_claim);
end;
$$;

-- 3) Ensure RPC execution grants are ready for both starter & strict RLS modes
grant execute on function public.create_order_atomic(jsonb) to anon, authenticated;
grant execute on function public.get_my_orders(uuid, text) to anon, authenticated;
grant execute on function public.verify_staff_pin(uuid, text, text) to anon, authenticated;
grant execute on function public.record_menu_visit(uuid, text) to anon, authenticated;
grant execute on function public.claim_lucky_discount(uuid, text, jsonb) to anon, authenticated;
grant execute on function public.set_staff_pin(uuid, text, text) to authenticated;
