-- ============================================================================
-- BederPOS 2027 — Stage 2 Fixes Migration (Idempotent & Non-Destructive)
-- Fixes:
--   1) Adds missing RLS policy `member_manage_roles_credentials` so authenticated
--      store_admin / platform_owner can save passwords from admin.html!
--   2) Adds `admin_upsert_tenant_member()` RPC accepting Email OR User UID
--      (prevents HTTP 409 unique conflicts & links owners/cashiers cleanly).
--   3) Adds `platform_list_tenant_members()` RPC returning user email + UID.
-- ============================================================================

-- 1) Fix missing RLS policy on public.roles_credentials
alter table public.roles_credentials enable row level security;
grant select, insert, update, delete on public.roles_credentials to authenticated;
drop policy if exists "member_manage_roles_credentials" on public.roles_credentials;
create policy "member_manage_roles_credentials" on public.roles_credentials
  for all to authenticated
  using (public.is_place_member(place_id, array['platform_owner', 'store_admin']))
  with check (public.is_place_member(place_id, array['platform_owner', 'store_admin']));

-- 2) Safe RPC: upsert tenant_members by Email OR User UID (platform_owner only)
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
  if not public.is_platform_owner() then
    raise exception 'FORBIDDEN_PLATFORM_OWNER_ONLY';
  end if;

  if v_ident = '' then
    raise exception 'USER_IDENTIFIER_REQUIRED';
  end if;

  if v_role not in ('platform_owner', 'store_admin', 'manager', 'cashier', 'viewer') then
    raise exception 'INVALID_MEMBER_ROLE';
  end if;

  if position('@' in v_ident) > 0 then
    select id, coalesce(email, '') into v_user_id, v_email
      from auth.users
     where lower(email) = lower(v_ident)
     limit 1;
  else
    begin
      v_user_id := v_ident::uuid;
    exception when invalid_text_representation then
      raise exception 'USER_NOT_FOUND_IN_AUTH';
    end;
    select id, coalesce(email, '') into v_user_id, v_email
      from auth.users
     where id = v_user_id
     limit 1;
  end if;

  if v_user_id is null then
    raise exception 'USER_NOT_FOUND_IN_AUTH';
  end if;

  if v_role = 'platform_owner' then
    v_place_id := null;
    select * into v_row
      from public.tenant_members
     where user_id = v_user_id and place_id is null
     limit 1;
    if found then
      update public.tenant_members
         set role = v_role, is_active = coalesce(p_is_active, true), updated_at = now()
       where id = v_row.id
      returning * into v_row;
    else
      insert into public.tenant_members (place_id, user_id, role, is_active, updated_at)
      values (null, v_user_id, v_role, coalesce(p_is_active, true), now())
      returning * into v_row;
    end if;
  else
    if v_place_id is null then
      raise exception 'PLACE_REQUIRED_FOR_ROLE';
    end if;
    insert into public.tenant_members (place_id, user_id, role, is_active, updated_at)
    values (v_place_id, v_user_id, v_role, coalesce(p_is_active, true), now())
    on conflict (place_id, user_id) do update
      set role = excluded.role,
          is_active = excluded.is_active,
          updated_at = now()
    returning * into v_row;
  end if;

  return jsonb_build_object(
    'id', v_row.id,
    'place_id', v_row.place_id,
    'user_id', v_row.user_id,
    'email', v_email,
    'role', v_row.role,
    'is_active', v_row.is_active,
    'created_at', v_row.created_at,
    'updated_at', v_row.updated_at
  );
end;
$$;

-- 3) Safe RPC: list tenant_members with auth email (platform_owner only)
create or replace function public.platform_list_tenant_members()
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_result jsonb;
begin
  if not public.is_platform_owner() then
    raise exception 'FORBIDDEN_PLATFORM_OWNER_ONLY';
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', tm.id,
        'place_id', tm.place_id,
        'user_id', tm.user_id,
        'email', coalesce(u.email, ''),
        'role', tm.role,
        'is_active', tm.is_active,
        'created_at', tm.created_at,
        'updated_at', tm.updated_at
      )
      order by tm.created_at desc
    ),
    '[]'::jsonb
  ) into v_result
  from public.tenant_members tm
  left join auth.users u on u.id = tm.user_id;

  return v_result;
end;
$$;

revoke execute on function public.admin_upsert_tenant_member(uuid, text, text, boolean) from anon, public;
grant execute on function public.admin_upsert_tenant_member(uuid, text, text, boolean) to authenticated;

revoke execute on function public.platform_list_tenant_members() from anon, public;
grant execute on function public.platform_list_tenant_members() to authenticated;
