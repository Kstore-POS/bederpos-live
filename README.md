# BederPOS 2027 — Full Modular Architecture

Clean, zero-build **ES Modules** architecture ready for **GitHub Pages** and hybrid **IndexedDB + Supabase PostgreSQL** operation with **KStorePOS (`C++ / Qt 5`)** compatibility.

## Pages
- `index.html` — Customer interactive menu + expandable **Place Management Hub («إدارة [اسم المكان]»)**.
- `admin.html` — Modular admin dashboard (Identity/Themes, Categories+Orphans, Items+Sizes+Weight+Barcodes+`pos_code`, Excel/CSV Importer, RBAC Security + Special Privileges, Supabase Cloud Sync, and Full Backup/Restore + Legacy Migration).
- `tests.html` — Automated 13-test verification suite.

## Quick Start (Local)
Double-click `start-local.bat` (launches zero-dependency PowerShell server on `http://127.0.0.1:8080/index.html` — works even without Python or Node.js!).

## Default Credentials (changeable in `admin.html`)
- Admin panel (`admin.html`): `admin`
- Master Admin recovery: `Beder@Admin2026`
- Orders screen (when lock enabled): `1234`

## Deploying to Cloud (Supabase + GitHub Pages)
1. Create a free project on [Supabase](https://supabase.com).
2. Run `supabase/schema.sql` in **SQL Editor**.
3. Open `admin.html` → **الإعدادات والأمان والنسخ** → enter Supabase URL & Anon Key → click **رفع ومزامنة البيانات المحلية إلى Supabase**.
4. Upload this folder to GitHub Pages.
5. See `docs/pos-desktop-api.md` for `C++ / Qt 5 (KStorePOS)` REST API integration examples.
