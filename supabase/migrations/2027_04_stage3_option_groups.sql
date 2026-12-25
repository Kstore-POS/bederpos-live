-- BederPOS 2027 — Stage 3 Migration: Item Option Groups (idempotent, Strict RLS)
-- Adds public.item_option_groups and links public.item_addons.group_id -> item_option_groups(id).
-- Safe to run multiple times on an existing database.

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

-- Extend item_addons with backward-compatible columns (existing rows keep group_id = null).
alter table public.item_addons
  add column if not exists group_id uuid references public.item_option_groups(id) on delete set null;
alter table public.item_addons
  add column if not exists name_en text default '';
alter table public.item_addons
  add column if not exists sort_order integer not null default 0;

create index if not exists idx_item_addons_group on public.item_addons(group_id);

-- Strict RLS policies for item_option_groups
alter table public.item_option_groups enable row level security;

drop policy if exists anon_read_item_option_groups on public.item_option_groups;
create policy anon_read_item_option_groups
  on public.item_option_groups
  for select
  using (true);

drop policy if exists member_manage_item_option_groups on public.item_option_groups;
create policy member_manage_item_option_groups
  on public.item_option_groups
  for all
  to authenticated
  using (public.is_place_member(place_id, array['platform_owner','store_admin','manager']))
  with check (public.is_place_member(place_id, array['platform_owner','store_admin','manager']));

grant select on public.item_option_groups to anon;
grant all on public.item_option_groups to authenticated;
