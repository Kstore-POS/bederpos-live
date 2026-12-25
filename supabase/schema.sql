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
drop policy if exists "starter_all_audit_logs" on public.audit_logs;
create policy "starter_all_audit_logs" on public.audit_logs for all using (true) with check (true);

-- Explicit PostgreSQL role grants required by PostgREST alongside RLS policies
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on all tables in schema public to anon, authenticated;
grant usage, select on all sequences in schema public to anon, authenticated;
alter default privileges in schema public grant select, insert, update, delete on tables to anon, authenticated;
