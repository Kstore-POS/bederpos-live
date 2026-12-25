-- ============================================================================
-- BederPOS 2027 — Emergency Rollback Script for Stage 2 Strict RLS
-- Leaves all newly added columns & tables intact so zero data is lost.
-- ============================================================================

drop policy if exists "anon_read_places" on public.places;
drop policy if exists "anon_read_categories" on public.categories;
drop policy if exists "anon_read_items" on public.items;
drop policy if exists "anon_read_item_sizes" on public.item_sizes;
drop policy if exists "anon_read_item_addons" on public.item_addons;
drop policy if exists "anon_read_delivery_zones" on public.delivery_zones;
drop policy if exists "anon_read_media_assets" on public.media_assets;
drop policy if exists "anon_read_settings_public" on public.settings;
drop policy if exists "member_manage_places" on public.places;
drop policy if exists "member_manage_categories" on public.categories;
drop policy if exists "member_manage_items" on public.items;
drop policy if exists "member_manage_item_sizes" on public.item_sizes;
drop policy if exists "member_manage_item_addons" on public.item_addons;
drop policy if exists "member_manage_zones" on public.delivery_zones;
drop policy if exists "member_manage_coupons" on public.coupons;
drop policy if exists "member_manage_orders" on public.orders;
drop policy if exists "member_manage_order_items" on public.order_items;
drop policy if exists "member_manage_settings" on public.settings;
drop policy if exists "member_manage_media" on public.media_assets;
drop policy if exists "member_read_audit" on public.audit_logs;
drop policy if exists "member_insert_audit" on public.audit_logs;
drop policy if exists "owner_manage_members" on public.tenant_members;
drop policy if exists "member_manage_backups" on public.backups_log;

create policy "starter_all_places" on public.places for all using (true) with check (true);
create policy "starter_all_categories" on public.categories for all using (true) with check (true);
create policy "starter_all_items" on public.items for all using (true) with check (true);
create policy "starter_all_item_sizes" on public.item_sizes for all using (true) with check (true);
create policy "starter_all_item_addons" on public.item_addons for all using (true) with check (true);
create policy "starter_all_delivery_zones" on public.delivery_zones for all using (true) with check (true);
create policy "starter_all_coupons" on public.coupons for all using (true) with check (true);
create policy "starter_all_orders" on public.orders for all using (true) with check (true);
create policy "starter_all_order_items" on public.order_items for all using (true) with check (true);
create policy "starter_all_settings" on public.settings for all using (true) with check (true);
create policy "starter_all_media_assets" on public.media_assets for all using (true) with check (true);
create policy "starter_all_roles_credentials" on public.roles_credentials for all using (true) with check (true);
create policy "starter_all_backups_log" on public.backups_log for all using (true) with check (true);
create policy "starter_all_audit_logs" on public.audit_logs for all using (true) with check (true);

grant select, insert, update, delete on all tables in schema public to anon, authenticated;
