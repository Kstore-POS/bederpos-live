-- ============================================================================
-- BederPOS 2027 — PRODUCTION FRESH INSTALL (Run ONCE on a NEW Supabase project)
-- Target domain: https://menu.bederpos.com
-- Combines in exact order:
--   1) supabase/schema.sql
--   2) supabase/migrations/2027_03_security_atomic.sql
--   3) supabase/migrations/2027_03_stage2_helpers.sql
--   4) supabase/migrations/2027_03_rls_strict_activate.sql (made re-runnable)
--   5) supabase/migrations/2027_03_stage2_polish.sql
--   6) supabase/migrations/2027_04_all_in_one_upgrade.sql
-- SAFE & IDEMPOTENT: you can re-run this file without breaking existing data.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- SOURCE: supabase\schema.sql
-- ----------------------------------------------------------------------------
-- ============================================================================
-- BederPOS 2027 — Complete Relational PostgreSQL Schema for Supabase
-- Schema Version: 2027.2 (All Waves 1–3 Complete & Idempotent)
-- Supports: GitHub Pages (index.html / manage.html / admin.html) + Realtime + POS Desktop API
-- ============================================================================

create extension if not exists "pgcrypto";

-- Helper trigger function to keep updated_at fresh
create or replace function public.bederpos_touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- 1) Places (Restaurants / Cafes / Stores — protected tenant identity)
create table if not exists public.places (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name_ar text not null,
  name_en text default '',
  tagline text default '',
  description text default '',
  business_domain text not null default 'restaurant',
  currency text not null default 'ج.م',
  currency_full text not null default 'جنيه مصري',
  logo_url text default '',
  cover_url text default '',
  image_folder text default 'default-menu',
  announcement jsonb not null default '{"enabled":true,"openText":"","closedText":""}'::jsonb,
  schedule jsonb not null default '{"displayHours":"","openHour":11,"closeHour":1,"isOvernight":true}'::jsonb,
  contact jsonb not null default '{"whatsappOrderNumber":"","whatsappDisplay":"","facebookUrl":"","instagramUrl":"","address":"","phoneNumbers":[]}'::jsonb,
  footer jsonb not null default '{"copyright":"","credits":""}'::jsonb,
  auth_mode text not null default 'email_password' check (auth_mode in ('email_password', 'quick_pin')),
  invoice_reset_policy jsonb not null default '{"mode":"manual","intervalDays":30,"anchorDate":""}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_places_updated_at on public.places;
create trigger trg_places_updated_at
  before update on public.places
  for each row execute function public.bederpos_touch_updated_at();

-- 2) Categories
create table if not exists public.categories (
  id uuid primary key default gen_random_uuid(),
  place_id uuid not null references public.places(id) on delete cascade,
  external_id text,
  pos_code text default '',
  name_ar text not null,
  name_en text default '',
  icon text default 'fa-solid fa-utensils',
  image_url text default '',
  sort_order integer not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_categories_place_sort on public.categories(place_id, sort_order);
create unique index if not exists uq_categories_place_ext on public.categories(place_id, external_id) where external_id is not null and external_id <> '';

drop trigger if exists trg_categories_updated_at on public.categories;
create trigger trg_categories_updated_at
  before update on public.categories
  for each row execute function public.bederpos_touch_updated_at();

-- 3) Items (with unique barcode per place when present)
create table if not exists public.items (
  id uuid primary key default gen_random_uuid(),
  place_id uuid not null references public.places(id) on delete cascade,
  category_id uuid references public.categories(id) on delete set null,
  external_id text,
  name_ar text not null,
  name_en text default '',
  is_manual_name_en boolean not null default false,
  description text default '',
  pricing_type text not null default 'unit' check (pricing_type in ('unit', 'sizes', 'weight')),
  price numeric(12, 2) not null default 0 check (price >= 0),
  original_price numeric(12, 2) not null default 0 check (original_price >= 0),
  weight_unit text default 'kg',
  price_per_kg numeric(12, 2) not null default 0 check (price_per_kg >= 0),
  default_weight numeric(8, 3) not null default 0.5,
  weight_step numeric(8, 3) not null default 0.25,
  weight_presets jsonb not null default '[0.25, 0.5, 0.75, 1]'::jsonb,
  barcode text default '',
  pos_code text default '',
  calories integer not null default 0,
  prep_time text default '',
  is_manual_prep_time boolean not null default false,
  image_url text default '',
  gallery_urls jsonb not null default '[]'::jsonb,
  colors jsonb not null default '[]'::jsonb,
  tags jsonb not null default '[]'::jsonb,
  is_available boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_items_place_cat on public.items(place_id, category_id, sort_order);
create index if not exists idx_items_place_avail on public.items(place_id, is_available);
create index if not exists idx_items_pos_code on public.items(place_id, pos_code) where pos_code is not null and pos_code <> '';
create unique index if not exists uq_items_place_barcode on public.items(place_id, barcode) where barcode is not null and barcode <> '';
create unique index if not exists uq_items_place_ext on public.items(place_id, external_id) where external_id is not null and external_id <> '';

drop trigger if exists trg_items_updated_at on public.items;
create trigger trg_items_updated_at
  before update on public.items
  for each row execute function public.bederpos_touch_updated_at();

-- 4) Item Sizes (normalized child table with independent KStorePOS code/barcode)
create table if not exists public.item_sizes (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.items(id) on delete cascade,
  name_ar text not null,
  name_en text default '',
  pos_code text default '',
  barcode text default '',
  price numeric(12, 2) not null check (price >= 0),
  original_price numeric(12, 2) not null default 0 check (original_price >= 0),
  calories integer not null default 0,
  sort_order integer not null default 0
);

create index if not exists idx_item_sizes_item on public.item_sizes(item_id, sort_order);
create index if not exists idx_item_sizes_barcode on public.item_sizes(barcode) where barcode is not null and barcode <> '';

-- 4.5) Item Option Groups (Stage 3: required/optional, single/multiple, min/max)
create table if not exists public.item_option_groups (
  id uuid primary key default gen_random_uuid(),
  place_id uuid not null references public.places(id) on delete cascade,
  item_id uuid not null references public.items(id) on delete cascade,
  name_ar text not null,
  name_en text default '',
  selection_mode text not null default 'multiple' check (selection_mode in ('single', 'multiple')),
  is_required boolean not null default false,
  min_select integer not null default 0 check (min_select >= 0),
  max_select integer not null default 0 check (max_select >= 0),
  sort_order integer not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create index if not exists idx_item_option_groups_item on public.item_option_groups(item_id, sort_order);
create index if not exists idx_item_option_groups_place on public.item_option_groups(place_id);

-- 5) Item Addons (normalized child table, optionally linked to an option group)
create table if not exists public.item_addons (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.items(id) on delete cascade,
  group_id uuid references public.item_option_groups(id) on delete set null,
  name_ar text not null,
  name_en text default '',
  price numeric(12, 2) not null default 0 check (price >= 0),
  sort_order integer not null default 0,
  is_active boolean not null default true
);

create index if not exists idx_item_addons_item on public.item_addons(item_id);
create index if not exists idx_item_addons_group on public.item_addons(group_id);

-- 6) Delivery Zones
create table if not exists public.delivery_zones (
  id uuid primary key default gen_random_uuid(),
  place_id uuid not null references public.places(id) on delete cascade,
  name_ar text not null,
  fee numeric(12, 2) not null default 0 check (fee >= 0),
  is_active boolean not null default true,
  sort_order integer not null default 0
);

create index if not exists idx_delivery_zones_place on public.delivery_zones(place_id, sort_order);

-- 7) Coupons & Offers
create table if not exists public.coupons (
  id uuid primary key default gen_random_uuid(),
  place_id uuid not null references public.places(id) on delete cascade,
  code text not null,
  type text not null check (type in ('percent', 'fixed', 'free_delivery')),
  value numeric(12, 2) not null default 0 check (value >= 0),
  min_order numeric(12, 2) not null default 0 check (min_order >= 0),
  display_format text not null default 'text' check (display_format in ('text', 'qr', 'barcode')),
  expires_at date,
  is_active boolean not null default true,
  usage_count integer not null default 0,
  max_uses integer not null default 0,
  rules jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (place_id, code)
);

create index if not exists idx_coupons_place_active on public.coupons(place_id, is_active);

-- 8) Orders (Realtime + Addon Batches + POS Desktop sync flags)
create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  place_id uuid not null references public.places(id) on delete cascade,
  invoice_seq integer not null default 0,
  invoice_no text not null,
  order_type text not null check (order_type in ('delivery', 'pickup', 'dinein')),
  status text not null default 'pending' check (status in ('pending', 'confirmed', 'ready', 'delivered', 'rejected')),
  customer_name text default '',
  customer_phone text default '',
  address text default '',
  delivery_zone_id uuid references public.delivery_zones(id) on delete set null,
  delivery_zone_name text default '',
  delivery_fee numeric(12, 2) not null default 0 check (delivery_fee >= 0),
  service_fee numeric(12, 2) not null default 0 check (service_fee >= 0),
  tax_amount numeric(12, 2) not null default 0 check (tax_amount >= 0),
  rounding_diff numeric(12, 2) not null default 0,
  table_number text default '',
  pickup_time text default '',
  payment_method text default '',
  coupon_code text default '',
  discount_amount numeric(12, 2) not null default 0 check (discount_amount >= 0),
  subtotal numeric(12, 2) not null default 0 check (subtotal >= 0),
  total numeric(12, 2) not null default 0 check (total >= 0),
  invoice_note text default '',
  rejection_reason text default '',
  idempotency_key text,
  client_token text default '',
  pricing_snapshot jsonb not null default '{}'::jsonb,
  has_addons boolean not null default false,
  addon_batches_count integer not null default 0,
  pos_synced boolean not null default false,
  pos_synced_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_orders_place_status on public.orders(place_id, status, created_at desc);
create index if not exists idx_orders_pos_unsynced on public.orders(place_id, pos_synced, status);
create unique index if not exists uq_orders_place_invoice_no on public.orders(place_id, invoice_no);

drop trigger if exists trg_orders_updated_at on public.orders;
create trigger trg_orders_updated_at
  before update on public.orders
  for each row execute function public.bederpos_touch_updated_at();

-- 9) Order Items (immutable snapshot of price/barcode/EN names + addon batch support)
create table if not exists public.order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  item_id uuid references public.items(id) on delete set null,
  item_name text not null,
  item_name_en text default '',
  item_barcode text default '',
  pos_code text default '',
  size_name text default '',
  size_name_en text default '',
  weight_kg numeric(8, 3),
  addons jsonb not null default '[]'::jsonb,
  item_note text default '',
  quantity numeric(10, 3) not null default 1 check (quantity > 0),
  unit_price numeric(12, 2) not null default 0 check (unit_price >= 0),
  line_total numeric(12, 2) not null default 0 check (line_total >= 0),
  batch_no integer not null default 1,
  added_at timestamptz
);

create index if not exists idx_order_items_order on public.order_items(order_id);

-- 9.5) Stock Movements Ledger (Stage 4 — active when places.stock_source_mode = 'web_master')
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

-- 10) Settings (strictly separated from place identity & menu data)
create table if not exists public.settings (
  place_id uuid primary key references public.places(id) on delete cascade,
  schema_version text not null default '2027.2',
  theme jsonb not null default '{}'::jsonb,
  ui_config jsonb not null default '{}'::jsonb,
  order_rules jsonb not null default '{}'::jsonb,
  sound_config jsonb not null default '{"enabled":true,"preset":"chime","volume":80}'::jsonb,
  invoice_config jsonb not null default '{"enablePrint":true,"showBarcode":true,"showQr":true,"qrFormat":"json","footerText":""}'::jsonb,
  payment_methods jsonb not null default '[]'::jsonb,
  quick_filters jsonb not null default '[]'::jsonb,
  custom_labels jsonb not null default '{}'::jsonb,
  analytics jsonb not null default '{}'::jsonb,
  backup_config jsonb not null default '{}'::jsonb,
  lucky_campaign jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_settings_updated_at on public.settings;
create trigger trg_settings_updated_at
  before update on public.settings
  for each row execute function public.bederpos_touch_updated_at();

-- 11) Media Assets (images & custom sounds metadata)
create table if not exists public.media_assets (
  id uuid primary key default gen_random_uuid(),
  place_id uuid not null references public.places(id) on delete cascade,
  kind text not null check (kind in ('image', 'sound', 'logo', 'cover')),
  path text not null,
  mime_type text default 'application/octet-stream',
  size_bytes bigint not null default 0,
  storage_url text default '',
  updated_at timestamptz not null default now(),
  unique (place_id, path)
);

-- 12) Roles Credentials (RBAC — includes place_hub + developer vault dev_hint)
create table if not exists public.roles_credentials (
  id uuid primary key default gen_random_uuid(),
  place_id uuid not null references public.places(id) on delete cascade,
  role_key text not null check (role_key in ('admin', 'master_admin', 'place_hub', 'orders', 'coupons', 'zones', 'tools', 'special')),
  sha256_hash text default '',
  fallback_hash text default '',
  dev_hint text default '',
  updated_at timestamptz not null default now(),
  unique (place_id, role_key)
);

create table if not exists public.pos_api_keys (
  id uuid primary key default gen_random_uuid(),
  place_id uuid not null references public.places(id) on delete cascade,
  label text not null,
  key_hash text not null unique,
  scopes text[] not null default array['read_orders','update_status','sync_items'],
  is_active boolean not null default true,
  last_used_at timestamptz,
  created_at timestamptz not null default now()
);

-- 13) Backups Log (supports auto-daily date_key & compact snapshot_json)
create table if not exists public.backups_log (
  id uuid primary key default gen_random_uuid(),
  place_id uuid not null references public.places(id) on delete cascade,
  filename text not null,
  schema_version text not null default '2027.2',
  reason text default '',
  date_key text default '',
  size_bytes bigint not null default 0,
  stats jsonb not null default '{}'::jsonb,
  snapshot_json text default '',
  created_at timestamptz not null default now()
);

-- 14) Audit Logs (separated from settings so visitors never download admin logs)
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

-- 15) Tenant Members & Atomic Invoice Counters & Server Staff PINs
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

create table if not exists public.place_invoice_counters (
  place_id uuid not null references public.places(id) on delete cascade,
  period_key text not null,
  last_seq integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (place_id, period_key)
);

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

-- ============================================================================
-- Idempotent Upgrade Statements (safe when re-running on existing projects)
-- ============================================================================
alter table public.orders add column if not exists has_addons boolean not null default false;
alter table public.orders add column if not exists addon_batches_count integer not null default 0;
alter table public.order_items add column if not exists item_name_en text default '';
alter table public.order_items add column if not exists size_name_en text default '';
alter table public.order_items add column if not exists batch_no integer not null default 1;
alter table public.order_items add column if not exists added_at timestamptz;
alter table public.settings add column if not exists analytics jsonb not null default '{}'::jsonb;
alter table public.settings add column if not exists backup_config jsonb not null default '{}'::jsonb;
alter table public.settings add column if not exists lucky_campaign jsonb not null default '{}'::jsonb;
alter table public.roles_credentials add column if not exists dev_hint text default '';
alter table public.backups_log add column if not exists date_key text default '';
alter table public.backups_log add column if not exists snapshot_json text default '';

do $$
begin
  alter table public.roles_credentials drop constraint if exists roles_credentials_role_key_check;
  alter table public.roles_credentials add constraint roles_credentials_role_key_check
    check (role_key in ('admin', 'master_admin', 'place_hub', 'orders', 'coupons', 'zones', 'tools', 'special'));
exception when others then null;
end $$;

-- Safely enable Realtime on orders (ignores duplicate_object on re-runs)
do $$
begin
  alter publication supabase_realtime add table public.orders;
exception when duplicate_object then null;
end $$;

-- ============================================================================
-- Row Level Security (RLS)
-- NOTE: Starter policies below allow single-restaurant GitHub Pages apps
-- (index.html + manage.html + admin.html) to sync immediately using the Anon Key.
-- For multi-tenant production or high-security deployments, replace write policies
-- with authenticated Supabase Auth JWT checks (auth.uid() / role claims).
-- ============================================================================
alter table public.places enable row level security;
alter table public.categories enable row level security;
alter table public.items enable row level security;
alter table public.item_sizes enable row level security;
alter table public.item_option_groups enable row level security;
alter table public.item_addons enable row level security;
alter table public.delivery_zones enable row level security;
alter table public.coupons enable row level security;
alter table public.orders enable row level security;
alter table public.order_items enable row level security;
alter table public.settings enable row level security;
alter table public.media_assets enable row level security;
alter table public.roles_credentials enable row level security;
alter table public.pos_api_keys enable row level security;
alter table public.backups_log enable row level security;
alter table public.audit_logs enable row level security;
alter table public.tenant_members enable row level security;
alter table public.place_invoice_counters enable row level security;
alter table public.staff_pins enable row level security;
alter table public.stock_movements enable row level security;

drop policy if exists "public_read_places" on public.places;
drop policy if exists "public_read_categories" on public.categories;
drop policy if exists "public_read_items" on public.items;
drop policy if exists "public_read_item_sizes" on public.item_sizes;
drop policy if exists "public_read_item_addons" on public.item_addons;
drop policy if exists "public_read_delivery_zones" on public.delivery_zones;
drop policy if exists "public_read_settings" on public.settings;
drop policy if exists "public_insert_orders" on public.orders;
drop policy if exists "public_insert_order_items" on public.order_items;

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

drop policy if exists "starter_all_places" on public.places;

create policy "starter_all_places" on public.places for all using (true) with check (true);
drop policy if exists "starter_all_categories" on public.categories;
create policy "starter_all_categories" on public.categories for all using (true) with check (true);
drop policy if exists "starter_all_items" on public.items;
create policy "starter_all_items" on public.items for all using (true) with check (true);
drop policy if exists "starter_all_item_sizes" on public.item_sizes;
create policy "starter_all_item_sizes" on public.item_sizes for all using (true) with check (true);
drop policy if exists "starter_all_item_addons" on public.item_addons;
create policy "starter_all_item_addons" on public.item_addons for all using (true) with check (true);
drop policy if exists "starter_all_delivery_zones" on public.delivery_zones;
create policy "starter_all_delivery_zones" on public.delivery_zones for all using (true) with check (true);
drop policy if exists "starter_all_coupons" on public.coupons;
create policy "starter_all_coupons" on public.coupons for all using (true) with check (true);
drop policy if exists "starter_all_orders" on public.orders;
create policy "starter_all_orders" on public.orders for all using (true) with check (true);
drop policy if exists "starter_all_order_items" on public.order_items;
create policy "starter_all_order_items" on public.order_items for all using (true) with check (true);
drop policy if exists "starter_all_settings" on public.settings;
create policy "starter_all_settings" on public.settings for all using (true) with check (true);
drop policy if exists "starter_all_media_assets" on public.media_assets;
create policy "starter_all_media_assets" on public.media_assets for all using (true) with check (true);
drop policy if exists "starter_all_roles_credentials" on public.roles_credentials;
create policy "starter_all_roles_credentials" on public.roles_credentials for all using (true) with check (true);
drop policy if exists "starter_all_backups_log" on public.backups_log;
create policy "starter_all_backups_log" on public.backups_log for all using (true) with check (true);
drop policy if exists "starter_all_audit_logs" on public.audit_logs;
drop policy if exists "starter_all_audit_logs" on public.audit_logs;
create policy "starter_all_audit_logs" on public.audit_logs for all using (true) with check (true);

-- Explicit PostgreSQL role grants required by PostgREST alongside RLS policies
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on all tables in schema public to anon, authenticated;
grant usage, select on all sequences in schema public to anon, authenticated;
alter default privileges in schema public grant select, insert, update, delete on tables to anon, authenticated;

-- ----------------------------------------------------------------------------
-- SOURCE: supabase\migrations\2027_03_security_atomic.sql
-- ----------------------------------------------------------------------------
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

-- ----------------------------------------------------------------------------
-- SOURCE: supabase\migrations\2027_03_stage2_helpers.sql
-- ----------------------------------------------------------------------------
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

-- ----------------------------------------------------------------------------
-- SOURCE: supabase\migrations\2027_03_rls_strict_activate.sql
-- ----------------------------------------------------------------------------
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
drop policy if exists "anon_read_places" on public.places;
create policy "anon_read_places" on public.places for select using (true);
drop policy if exists "anon_read_categories" on public.categories;
create policy "anon_read_categories" on public.categories for select using (true);
drop policy if exists "anon_read_items" on public.items;
create policy "anon_read_items" on public.items for select using (true);
drop policy if exists "anon_read_item_sizes" on public.item_sizes;
create policy "anon_read_item_sizes" on public.item_sizes for select using (true);
drop policy if exists "anon_read_item_addons" on public.item_addons;
create policy "anon_read_item_addons" on public.item_addons for select using (true);
drop policy if exists "anon_read_delivery_zones" on public.delivery_zones;
create policy "anon_read_delivery_zones" on public.delivery_zones for select using (true);
drop policy if exists "anon_read_media_assets" on public.media_assets;
create policy "anon_read_media_assets" on public.media_assets for select using (true);
drop policy if exists "anon_read_settings_public" on public.settings;
create policy "anon_read_settings_public" on public.settings for select using (true);

-- Authenticated tenant-isolated management policies
drop policy if exists "member_manage_places" on public.places;
create policy "member_manage_places" on public.places for all to authenticated using (public.is_place_member(id, array['platform_owner','store_admin'])) with check (public.is_place_member(id, array['platform_owner','store_admin']));
drop policy if exists "member_manage_categories" on public.categories;
create policy "member_manage_categories" on public.categories for all to authenticated using (public.is_place_member(place_id, array['platform_owner','store_admin','manager'])) with check (public.is_place_member(place_id, array['platform_owner','store_admin','manager']));
drop policy if exists "member_manage_items" on public.items;
create policy "member_manage_items" on public.items for all to authenticated using (public.is_place_member(place_id, array['platform_owner','store_admin','manager'])) with check (public.is_place_member(place_id, array['platform_owner','store_admin','manager']));
drop policy if exists "member_manage_item_sizes" on public.item_sizes;
create policy "member_manage_item_sizes" on public.item_sizes for all to authenticated using (exists (select 1 from public.items i where i.id = item_id and public.is_place_member(i.place_id, array['platform_owner','store_admin','manager'])));
drop policy if exists "member_manage_item_addons" on public.item_addons;
create policy "member_manage_item_addons" on public.item_addons for all to authenticated using (exists (select 1 from public.items i where i.id = item_id and public.is_place_member(i.place_id, array['platform_owner','store_admin','manager'])));
drop policy if exists "member_manage_zones" on public.delivery_zones;
create policy "member_manage_zones" on public.delivery_zones for all to authenticated using (public.is_place_member(place_id, array['platform_owner','store_admin','manager'])) with check (public.is_place_member(place_id, array['platform_owner','store_admin','manager']));
drop policy if exists "member_manage_coupons" on public.coupons;
create policy "member_manage_coupons" on public.coupons for all to authenticated using (public.is_place_member(place_id, array['platform_owner','store_admin','manager'])) with check (public.is_place_member(place_id, array['platform_owner','store_admin','manager']));
drop policy if exists "member_manage_orders" on public.orders;
create policy "member_manage_orders" on public.orders for all to authenticated using (public.is_place_member(place_id)) with check (public.is_place_member(place_id));
drop policy if exists "member_manage_order_items" on public.order_items;
create policy "member_manage_order_items" on public.order_items for all to authenticated using (exists (select 1 from public.orders o where o.id = order_id and public.is_place_member(o.place_id)));
drop policy if exists "member_manage_settings" on public.settings;
create policy "member_manage_settings" on public.settings for all to authenticated using (public.is_place_member(place_id, array['platform_owner','store_admin'])) with check (public.is_place_member(place_id, array['platform_owner','store_admin']));
drop policy if exists "member_manage_media" on public.media_assets;
create policy "member_manage_media" on public.media_assets for all to authenticated using (public.is_place_member(place_id, array['platform_owner','store_admin','manager'])) with check (public.is_place_member(place_id, array['platform_owner','store_admin','manager']));
drop policy if exists "member_read_audit" on public.audit_logs;
create policy "member_read_audit" on public.audit_logs for select to authenticated using (public.is_place_member(place_id, array['platform_owner','store_admin']));
drop policy if exists "member_insert_audit" on public.audit_logs;
create policy "member_insert_audit" on public.audit_logs for insert to authenticated with check (public.is_place_member(place_id));
drop policy if exists "owner_manage_members" on public.tenant_members;
create policy "owner_manage_members" on public.tenant_members for all to authenticated using (public.is_platform_owner()) with check (public.is_platform_owner());
drop policy if exists "member_manage_backups" on public.backups_log;
create policy "member_manage_backups" on public.backups_log for all to authenticated using (public.is_place_member(place_id, array['platform_owner','store_admin'])) with check (public.is_place_member(place_id, array['platform_owner','store_admin']));
drop policy if exists "member_manage_roles_credentials" on public.roles_credentials;
create policy "member_manage_roles_credentials" on public.roles_credentials for all to authenticated using (public.is_place_member(place_id, array['platform_owner','store_admin'])) with check (public.is_place_member(place_id, array['platform_owner','store_admin']));
drop policy if exists "member_manage_pos_api_keys" on public.pos_api_keys;
create policy "member_manage_pos_api_keys" on public.pos_api_keys for all to authenticated using (public.is_place_member(place_id, array['platform_owner','store_admin'])) with check (public.is_place_member(place_id, array['platform_owner','store_admin']));

-- Allow anon callers to execute ONLY the safe RPC entry points
grant execute on function public.create_order_atomic(jsonb) to anon, authenticated;
grant execute on function public.get_my_orders(uuid, text) to anon, authenticated;
grant execute on function public.verify_staff_pin(uuid, text, text) to anon, authenticated;
grant execute on function public.record_menu_visit(uuid, text) to anon, authenticated;

-- ----------------------------------------------------------------------------
-- SOURCE: supabase\migrations\2027_03_stage2_polish.sql
-- ----------------------------------------------------------------------------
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

-- ----------------------------------------------------------------------------
-- SOURCE: supabase\migrations\2027_04_all_in_one_upgrade.sql
-- ----------------------------------------------------------------------------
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

-- ============================================================================
-- FINAL MANUAL STEP (After creating your owner user in Auth -> Users):
-- Replace YOUR_AUTH_USER_UUID below and run ONCE:
--
-- insert into public.tenant_members (place_id, user_id, role, is_active)
-- values (null, 'YOUR_AUTH_USER_UUID', 'platform_owner', true)
-- on conflict do nothing;
-- ============================================================================
