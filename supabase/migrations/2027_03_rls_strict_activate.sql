-- ============================================================================
-- BederPOS 2027 — Stage 2 Strict RLS Activation (RUN ONLY AFTER):
--   1) 2027_03_security_atomic.sql has been executed cleanly.
--   2) You have created your Supabase Auth user(s) and inserted at least one
--      row in public.tenant_members with role = 'platform_owner' (and store admins).
--   3) You have switched the frontend to Stage 2 Auth mode.
-- ============================================================================

-- Helper functions for tenant isolation
create or replace function public.is_platform_owner()
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.tenant_members
    where user_id = auth.uid() and role = 'platform_owner' and is_active = true
  );
$$;

create or replace function public.is_place_member(p_place_id uuid, p_roles text[] default array['platform_owner','store_admin','manager','cashier'])
returns boolean
language sql stable security definer set search_path = public
as $$
  select public.is_platform_owner() or exists (
    select 1 from public.tenant_members
    where user_id = auth.uid()
      and place_id = p_place_id
      and role = any(p_roles)
      and is_active = true
  );
$$;

-- Remove permissive starter policies
drop policy if exists "starter_all_places" on public.places;
drop policy if exists "starter_all_categories" on public.categories;
drop policy if exists "starter_all_items" on public.items;
drop policy if exists "starter_all_item_sizes" on public.item_sizes;
drop policy if exists "starter_all_item_addons" on public.item_addons;
drop policy if exists "starter_all_delivery_zones" on public.delivery_zones;
drop policy if exists "starter_all_coupons" on public.coupons;
drop policy if exists "starter_all_orders" on public.orders;
drop policy if exists "starter_all_order_items" on public.order_items;
drop policy if exists "starter_all_settings" on public.settings;
drop policy if exists "starter_all_media_assets" on public.media_assets;
drop policy if exists "starter_all_roles_credentials" on public.roles_credentials;
drop policy if exists "starter_all_backups_log" on public.backups_log;
drop policy if exists "starter_all_audit_logs" on public.audit_logs;

-- Revoke broad writes from anon
revoke insert, update, delete on all tables in schema public from anon;
revoke select on public.roles_credentials, public.staff_pins, public.backups_log, public.audit_logs, public.tenant_members, public.orders, public.order_items, public.pos_api_keys from anon;

-- Public catalog read policies (anon visitors can browse menus)
create policy "anon_read_places" on public.places for select using (true);
create policy "anon_read_categories" on public.categories for select using (true);
create policy "anon_read_items" on public.items for select using (true);
create policy "anon_read_item_sizes" on public.item_sizes for select using (true);
create policy "anon_read_item_addons" on public.item_addons for select using (true);
create policy "anon_read_delivery_zones" on public.delivery_zones for select using (true);
create policy "anon_read_media_assets" on public.media_assets for select using (true);
create policy "anon_read_settings_public" on public.settings for select using (true);

-- Authenticated tenant-isolated management policies
create policy "member_manage_places" on public.places for all to authenticated using (public.is_place_member(id, array['platform_owner','store_admin'])) with check (public.is_place_member(id, array['platform_owner','store_admin']));
create policy "member_manage_categories" on public.categories for all to authenticated using (public.is_place_member(place_id, array['platform_owner','store_admin','manager'])) with check (public.is_place_member(place_id, array['platform_owner','store_admin','manager']));
create policy "member_manage_items" on public.items for all to authenticated using (public.is_place_member(place_id, array['platform_owner','store_admin','manager'])) with check (public.is_place_member(place_id, array['platform_owner','store_admin','manager']));
create policy "member_manage_item_sizes" on public.item_sizes for all to authenticated using (exists (select 1 from public.items i where i.id = item_id and public.is_place_member(i.place_id, array['platform_owner','store_admin','manager'])));
create policy "member_manage_item_addons" on public.item_addons for all to authenticated using (exists (select 1 from public.items i where i.id = item_id and public.is_place_member(i.place_id, array['platform_owner','store_admin','manager'])));
create policy "member_manage_zones" on public.delivery_zones for all to authenticated using (public.is_place_member(place_id, array['platform_owner','store_admin','manager'])) with check (public.is_place_member(place_id, array['platform_owner','store_admin','manager']));
create policy "member_manage_coupons" on public.coupons for all to authenticated using (public.is_place_member(place_id, array['platform_owner','store_admin','manager'])) with check (public.is_place_member(place_id, array['platform_owner','store_admin','manager']));
create policy "member_manage_orders" on public.orders for all to authenticated using (public.is_place_member(place_id)) with check (public.is_place_member(place_id));
create policy "member_manage_order_items" on public.order_items for all to authenticated using (exists (select 1 from public.orders o where o.id = order_id and public.is_place_member(o.place_id)));
create policy "member_manage_settings" on public.settings for all to authenticated using (public.is_place_member(place_id, array['platform_owner','store_admin'])) with check (public.is_place_member(place_id, array['platform_owner','store_admin']));
create policy "member_manage_media" on public.media_assets for all to authenticated using (public.is_place_member(place_id, array['platform_owner','store_admin','manager'])) with check (public.is_place_member(place_id, array['platform_owner','store_admin','manager']));
create policy "member_read_audit" on public.audit_logs for select to authenticated using (public.is_place_member(place_id, array['platform_owner','store_admin']));
create policy "member_insert_audit" on public.audit_logs for insert to authenticated with check (public.is_place_member(place_id));
create policy "owner_manage_members" on public.tenant_members for all to authenticated using (public.is_platform_owner()) with check (public.is_platform_owner());
create policy "member_manage_backups" on public.backups_log for all to authenticated using (public.is_place_member(place_id, array['platform_owner','store_admin'])) with check (public.is_place_member(place_id, array['platform_owner','store_admin']));
create policy "member_manage_roles_credentials" on public.roles_credentials for all to authenticated using (public.is_place_member(place_id, array['platform_owner','store_admin'])) with check (public.is_place_member(place_id, array['platform_owner','store_admin']));
create policy "member_manage_pos_api_keys" on public.pos_api_keys for all to authenticated using (public.is_place_member(place_id, array['platform_owner','store_admin'])) with check (public.is_place_member(place_id, array['platform_owner','store_admin']));

-- Allow anon callers to execute ONLY the safe RPC entry points
grant execute on function public.create_order_atomic(jsonb) to anon, authenticated;
grant execute on function public.get_my_orders(uuid, text) to anon, authenticated;
grant execute on function public.verify_staff_pin(uuid, text, text) to anon, authenticated;
grant execute on function public.record_menu_visit(uuid, text) to anon, authenticated;
