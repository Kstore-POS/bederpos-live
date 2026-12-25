/**
 * BederPOS 2027 — Relational Schema Definition (Mirrors supabase/schema.sql).
 */

export const DB_SCHEMA_VERSION = "2027.2";
export const DB_NAME = "bederpos_2027_db";
export const DB_IDB_VERSION = 5;

export const TABLES = Object.freeze({
  PLACES: "places",
  CATEGORIES: "categories",
  ITEMS: "items",
  ITEM_SIZES: "item_sizes",
  ITEM_OPTION_GROUPS: "item_option_groups",
  ITEM_ADDONS: "item_addons",
  DELIVERY_ZONES: "delivery_zones",
  COUPONS: "coupons",
  ORDERS: "orders",
  ORDER_ITEMS: "order_items",
  SETTINGS: "settings",
  MEDIA_ASSETS: "media_assets",
  ROLES_CREDENTIALS: "roles_credentials",
  BACKUPS_LOG: "backups_log",
  AUDIT_LOGS: "audit_logs",
  STOCK_WAITLIST: "stock_waitlist",
  STOCK_MOVEMENTS: "stock_movements"
});

export const TABLE_SPECS = Object.freeze([
  { name: TABLES.PLACES, keyPath: "id", indexes: [{ name: "by_slug", keyPath: "slug", unique: true }] },
  { name: TABLES.CATEGORIES, keyPath: "id", indexes: [{ name: "by_place", keyPath: "place_id" }, { name: "by_sort", keyPath: "sort_order" }] },
  { name: TABLES.ITEMS, keyPath: "id", indexes: [{ name: "by_place", keyPath: "place_id" }, { name: "by_category", keyPath: "category_id" }, { name: "by_barcode", keyPath: "barcode" }] },
  { name: TABLES.ITEM_SIZES, keyPath: "id", indexes: [{ name: "by_item", keyPath: "item_id" }] },
  { name: TABLES.ITEM_OPTION_GROUPS, keyPath: "id", indexes: [{ name: "by_place", keyPath: "place_id" }, { name: "by_item", keyPath: "item_id" }] },
  { name: TABLES.ITEM_ADDONS, keyPath: "id", indexes: [{ name: "by_item", keyPath: "item_id" }] },
  { name: TABLES.DELIVERY_ZONES, keyPath: "id", indexes: [{ name: "by_place", keyPath: "place_id" }] },
  { name: TABLES.COUPONS, keyPath: "id", indexes: [{ name: "by_place", keyPath: "place_id" }, { name: "by_code", keyPath: "code" }] },
  { name: TABLES.ORDERS, keyPath: "id", indexes: [{ name: "by_place", keyPath: "place_id" }, { name: "by_status", keyPath: "status" }, { name: "by_invoice", keyPath: "invoice_no" }] },
  { name: TABLES.ORDER_ITEMS, keyPath: "id", indexes: [{ name: "by_order", keyPath: "order_id" }] },
  { name: TABLES.SETTINGS, keyPath: "place_id", indexes: [] },
  { name: TABLES.MEDIA_ASSETS, keyPath: "id", indexes: [{ name: "by_place", keyPath: "place_id" }, { name: "by_path", keyPath: "path" }] },
  { name: TABLES.ROLES_CREDENTIALS, keyPath: "id", indexes: [{ name: "by_place", keyPath: "place_id" }, { name: "by_role", keyPath: "role_key" }] },
  { name: TABLES.BACKUPS_LOG, keyPath: "id", indexes: [{ name: "by_place", keyPath: "place_id" }] },
  { name: TABLES.AUDIT_LOGS, keyPath: "id", indexes: [{ name: "by_place", keyPath: "place_id" }, { name: "by_created", keyPath: "created_at" }] },
  { name: TABLES.STOCK_WAITLIST, keyPath: "id", indexes: [{ name: "by_place", keyPath: "place_id" }, { name: "by_item", keyPath: "item_id" }, { name: "by_status", keyPath: "status" }] },
  { name: TABLES.STOCK_MOVEMENTS, keyPath: "id", indexes: [{ name: "by_place", keyPath: "place_id" }, { name: "by_item", keyPath: "item_id" }, { name: "by_created", keyPath: "created_at" }] }
]);
