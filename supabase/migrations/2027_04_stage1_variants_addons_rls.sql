-- ============================================================================
-- BederPOS 2027 — Approved Roadmap Stage 1 Migration (Idempotent & Non-Destructive)
-- Adds:
--   1) places.stock_source_mode ('none' | 'web_master' | 'pos_master')
--   2) item_sizes evolution: is_active, attributes (jsonb), low_stock_threshold, external_id
--   3) items.low_stock_threshold
--   4) Explicit RLS policy on public.pos_api_keys (platform_owner / store_admin only)
-- ============================================================================

-- 1) Per-tenant single source of truth for stock
alter table public.places add column if not exists stock_source_mode text not null default 'web_master';
do $$
begin
  alter table public.places drop constraint if exists places_stock_source_mode_check;
  alter table public.places add constraint places_stock_source_mode_check
    check (stock_source_mode in ('none', 'web_master', 'pos_master', 'external_pos_master'));
exception when others then null;
end $$;

-- 2) Evolve item_sizes into flexible variants (preserving 100% backward compatibility)
alter table public.item_sizes add column if not exists is_active boolean not null default true;
alter table public.item_sizes add column if not exists attributes jsonb not null default '{}'::jsonb;
alter table public.item_sizes add column if not exists low_stock_threshold integer;
alter table public.item_sizes add column if not exists external_id text;

-- 3) Low stock threshold on items
alter table public.items add column if not exists low_stock_threshold integer;

-- 4) Explicit RLS policy on pos_api_keys
alter table public.pos_api_keys enable row level security;
revoke select, insert, update, delete on public.pos_api_keys from anon;
grant select, insert, update, delete on public.pos_api_keys to authenticated;
drop policy if exists "member_manage_pos_api_keys" on public.pos_api_keys;
create policy "member_manage_pos_api_keys" on public.pos_api_keys
  for all to authenticated
  using (public.is_place_member(place_id, array['platform_owner', 'store_admin']))
  with check (public.is_place_member(place_id, array['platform_owner', 'store_admin']));
