# BederPOS 2027 — Architecture Guide

## Why this rebuild exists
The legacy prototype (`restaurant-menu`) grew into a single 11,145-line `admin.js` with 29 stacked `_orig*` monkey-patches, 163 direct `localStorage` calls, and duplicated root/`js/` mirror files.

**BederPOS 2027** replaces that with a clean, zero-build, ES-Module architecture that runs directly on **GitHub Pages** and switches seamlessly between **IndexedDB (offline/local)** and **Supabase PostgreSQL (online/realtime + POS Desktop API)**.

## Core Principles
1. **Single Source of Truth (`Repository Pattern`)**: UI modules never touch `localStorage`, `IndexedDB`, or `fetch` directly. All reads/writes go through `src/db/repository.js`.
2. **Normalized Relational Schema (`2027.1`)**: 12+ clean tables with foreign keys, `UNIQUE (place_id, barcode)`, `UNIQUE (place_id, code)`, and strict separation between tenant identity (`places`), menu data (`categories`, `items`, `item_sizes`, `item_addons`), operations (`orders`, `order_items`), and configuration (`settings`).
3. **Pure Domain Modules (`src/domain/`)**: Pricing, weights, multi-sizes, barcodes, coupons, QR invoices, and backups are pure testable functions with zero DOM coupling.
4. **Centralized State + Batching (`src/core/store.js`)**: Eliminates cascading saves and duplicate toasts.
5. **Dual-Adapter Hybrid Mode**:
   - `IndexedDBAdapter` (`bederpos_2027_db`): full offline multi-store relational database including `media_assets` (images + custom sounds) — never bloats `localStorage`.
   - `SupabaseAdapter`: talks to PostgREST (`/rest/v1/<table>`) with realtime polling/subscription hook for instant order delivery and future POS Desktop sync.

## Folder Map
- `supabase/schema.sql` — Ready-to-run PostgreSQL schema for Supabase.
- `docs/pos-desktop-api.md` — Integration guide for desktop POS apps (C#/.NET, Python, Electron).
- `src/core/` — `id.js`, `event-bus.js`, `store.js`, `crypto.js`, `validators.js`.
- `src/db/` — `schema.js`, `migrations.js`, `repository.js`, `adapters/indexeddb.adapter.js`, `adapters/supabase.adapter.js`.
- `src/domain/` — `barcodes.js`, `pricing.js`, `coupons.js`, `invoice-qr.js`, `backup.js`.
- `src/tests/suite.js` & `tests.html` — Live browser test runner.
- `seed/tegi-b-elslamah.json` & `assets/pic/` — Migrated data & 25 real images from legacy `تـيجي بالسلامة`.
