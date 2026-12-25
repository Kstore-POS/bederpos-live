/**
 * BederPOS 2027 — Supabase PostgREST Cloud Adapter (zero external SDK required).
 * Ready for GitHub Pages storefront + Realtime cashier orders + Desktop POS API sync.
 * Includes strict schema column whitelisting, null coercion, key-signature grouping & chunked bulk upserts.
 */
import { TABLE_SPECS } from "../schema.js";
import { normalizeSupabaseUrl } from "../../core/cloud-config.js";
import { buildAuthorizedSupabaseHeaders, getActiveAccessToken, refreshAuthSession } from "../../core/supabase-auth.js";
import { logError } from "../../core/logger.js";

const BULK_CHUNK_SIZE = 100;
const MAX_MEDIA_URL_BYTES = 400000;

const TABLE_COLUMNS = Object.freeze({
  places: new Set(["id", "slug", "name_ar", "name_en", "tagline", "description", "business_domain", "currency", "currency_full", "logo_url", "cover_url", "image_folder", "announcement", "schedule", "contact", "footer", "auth_mode", "invoice_reset_policy", "stock_source_mode", "created_at", "updated_at"]),
  categories: new Set(["id", "place_id", "external_id", "pos_code", "name_ar", "name_en", "icon", "image_url", "sort_order", "is_active", "created_at", "updated_at"]),
  items: new Set(["id", "place_id", "category_id", "external_id", "name_ar", "name_en", "is_manual_name_en", "description", "pricing_type", "price", "original_price", "weight_unit", "price_per_kg", "default_weight", "weight_step", "weight_presets", "barcode", "pos_code", "calories", "prep_time", "is_manual_prep_time", "image_url", "gallery_urls", "colors", "tags", "is_available", "sort_order", "track_stock", "stock_qty", "low_stock_threshold", "size_mode", "created_at", "updated_at"]),
  item_sizes: new Set(["id", "item_id", "name_ar", "name_en", "pos_code", "barcode", "price", "original_price", "calories", "sort_order", "stock_qty", "low_stock_threshold", "is_active", "attributes", "external_id"]),
  item_option_groups: new Set(["id", "place_id", "item_id", "name_ar", "name_en", "selection_mode", "is_required", "min_select", "max_select", "sort_order", "is_active", "created_at"]),
  item_addons: new Set(["id", "item_id", "group_id", "name_ar", "name_en", "price", "sort_order", "is_active"]),
  delivery_zones: new Set(["id", "place_id", "name_ar", "fee", "is_active", "sort_order"]),
  coupons: new Set(["id", "place_id", "code", "type", "value", "min_order", "display_format", "expires_at", "is_active", "usage_count", "max_uses", "rules", "created_at"]),
  orders: new Set(["id", "place_id", "invoice_seq", "invoice_no", "order_type", "status", "customer_name", "customer_phone", "address", "delivery_zone_id", "delivery_zone_name", "delivery_fee", "service_fee", "tax_amount", "rounding_diff", "table_number", "pickup_time", "payment_method", "coupon_code", "discount_amount", "subtotal", "total", "invoice_note", "rejection_reason", "idempotency_key", "client_token", "pricing_snapshot", "has_addons", "addon_batches_count", "pos_synced", "pos_synced_at", "created_at", "updated_at"]),
  order_items: new Set(["id", "order_id", "item_id", "item_name", "item_name_en", "item_barcode", "pos_code", "size_name", "size_name_en", "weight_kg", "addons", "item_note", "quantity", "unit_price", "line_total", "batch_no", "added_at"]),
  settings: new Set(["place_id", "schema_version", "theme", "ui_config", "order_rules", "sound_config", "invoice_config", "payment_methods", "quick_filters", "custom_labels", "analytics", "backup_config", "lucky_campaign", "updated_at"]),
  media_assets: new Set(["id", "place_id", "kind", "path", "mime_type", "size_bytes", "storage_url", "updated_at"]),
  roles_credentials: new Set(["id", "place_id", "role_key", "sha256_hash", "fallback_hash", "dev_hint", "updated_at"]),
  backups_log: new Set(["id", "place_id", "filename", "schema_version", "reason", "date_key", "size_bytes", "stats", "snapshot_json", "created_at"]),
  audit_logs: new Set(["id", "place_id", "actor_role", "actor_label", "action", "target_type", "target_id", "details", "created_at"]),
  tenant_members: new Set(["id", "place_id", "user_id", "role", "is_active", "created_at", "updated_at"]),
  stock_waitlist: new Set(["id", "place_id", "item_id", "item_name", "size_id", "size_name", "customer_name", "customer_phone", "client_token", "status", "notified_at", "created_at"]),
  stock_movements: new Set(["id", "place_id", "item_id", "item_name", "size_id", "size_name", "movement_type", "delta_qty", "qty_before", "qty_after", "ref_order_id", "note", "actor_label", "created_at"])
});

function keyFieldFor(table) {
  const spec = TABLE_SPECS.find(t => t.name === table);
  return spec ? spec.keyPath : "id";
}

export function sanitizeRowForSupabase(table, row) {
  if (!row || typeof row !== "object") return row;
  const allowed = TABLE_COLUMNS[table] || null;
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    if (v === undefined) continue;
    if (allowed && !allowed.has(k)) continue;
    out[k] = v;
  }

  // Per-table NOT NULL / UUID / empty-string coercions matching supabase/schema.sql
  if (table === "items") {
    if (!Array.isArray(out.weight_presets)) out.weight_presets = [0.25, 0.5, 0.75, 1];
    if (!Array.isArray(out.tags)) out.tags = [];
    if (out.category_id === "") out.category_id = null;
    if (out.external_id === "") out.external_id = null;
    ["price", "original_price", "price_per_kg", "calories", "sort_order"].forEach(f => {
      if (out[f] === null || out[f] === "") out[f] = 0;
      else if (f in out) out[f] = Number(out[f]) || 0;
    });
    if (out.default_weight === null || out.default_weight === "") out.default_weight = 0.5;
    if (out.weight_step === null || out.weight_step === "") out.weight_step = 0.25;
    if ("track_stock" in out) out.track_stock = Boolean(out.track_stock);
    if ("stock_qty" in out) {
      if (out.stock_qty === "" || out.stock_qty === null || out.stock_qty === undefined) out.stock_qty = null;
      else out.stock_qty = Math.max(0, Math.floor(Number(out.stock_qty) || 0));
    }
    if ("size_mode" in out && !["size", "apparel"].includes(String(out.size_mode))) out.size_mode = "size";
    if ("gallery_urls" in out) {
      out.gallery_urls = Array.isArray(out.gallery_urls)
        ? out.gallery_urls.filter(u => typeof u === "string" && u.trim() && u.length <= MAX_MEDIA_URL_BYTES).slice(0, 3)
        : [];
    }
    if ("colors" in out) {
      out.colors = Array.isArray(out.colors)
        ? out.colors
            .map(c => (typeof c === "string" ? { name: c.trim(), hex: "#64748b", qty: null } : c))
            .filter(c => c && typeof c === "object" && String(c.name || "").trim())
            .map(c => ({
              name: String(c.name).trim(),
              hex: /^#[0-9a-fA-F]{6}$/.test(String(c.hex || "")) ? String(c.hex) : "#64748b",
              qty: (c.qty === null || c.qty === undefined || c.qty === "" || Number.isNaN(Number(c.qty))) ? null : Math.max(0, Math.floor(Number(c.qty)))
            }))
        : [];
    }
  } else if (table === "categories") {
    if (out.external_id === "") out.external_id = null;
    if (out.sort_order === null || out.sort_order === "") out.sort_order = 0;
  } else if (table === "item_sizes") {
    ["price", "original_price", "calories", "sort_order"].forEach(f => {
      if (out[f] === null || out[f] === "") out[f] = 0;
      else if (f in out) out[f] = Number(out[f]) || 0;
    });
    if ("stock_qty" in out) {
      if (out.stock_qty === "" || out.stock_qty === null || out.stock_qty === undefined) out.stock_qty = null;
      else out.stock_qty = Math.max(0, Math.floor(Number(out.stock_qty) || 0));
    }
    if ("is_active" in out) out.is_active = out.is_active !== false;
    if ("attributes" in out && (!out.attributes || typeof out.attributes !== "object")) out.attributes = {};
    if ("external_id" in out && out.external_id === "") out.external_id = null;
    if ("low_stock_threshold" in out) {
      if (out.low_stock_threshold === "" || out.low_stock_threshold === null || out.low_stock_threshold === undefined) out.low_stock_threshold = null;
      else out.low_stock_threshold = Math.max(0, Math.floor(Number(out.low_stock_threshold) || 0));
    }
  } else if (table === "item_option_groups") {
    out.selection_mode = out.selection_mode === "single" ? "single" : "multiple";
    out.is_required = Boolean(out.is_required);
    out.is_active = out.is_active !== false;
    ["min_select", "max_select", "sort_order"].forEach(f => {
      if (f in out) out[f] = Math.max(0, Math.floor(Number(out[f]) || 0));
    });
  } else if (table === "item_addons") {
    if (out.group_id === "") out.group_id = null;
    if ("price" in out) out.price = Math.max(0, Number(out.price) || 0);
    if ("sort_order" in out) out.sort_order = Math.max(0, Math.floor(Number(out.sort_order) || 0));
    if ("is_active" in out) out.is_active = out.is_active !== false;
  } else if (table === "stock_waitlist") {
    if (out.size_id === "") out.size_id = null;
    if (out.notified_at === "") out.notified_at = null;
  } else if (table === "stock_movements") {
    if (out.item_id === "") out.item_id = null;
    if (out.size_id === "") out.size_id = null;
    if (out.ref_order_id === "") out.ref_order_id = null;
    if (!["sale", "restock", "adjustment", "return", "damage"].includes(String(out.movement_type || ""))) {
      out.movement_type = "adjustment";
    }
    if ("delta_qty" in out) out.delta_qty = Math.trunc(Number(out.delta_qty) || 0);
    ["qty_before", "qty_after"].forEach(f => {
      if (f in out) {
        if (out[f] === "" || out[f] === null || out[f] === undefined) out[f] = null;
        else out[f] = Math.max(0, Math.floor(Number(out[f]) || 0));
      }
    });
  } else if (table === "coupons") {
    if (out.expires_at === "") out.expires_at = null;
    if (out.max_uses === null || out.max_uses === "") out.max_uses = 0;
    else if ("max_uses" in out) out.max_uses = Math.max(0, Math.floor(Number(out.max_uses) || 0));
    if (out.rules === null || typeof out.rules !== "object") out.rules = {};
  } else if (table === "orders") {
    if (out.delivery_zone_id === "") out.delivery_zone_id = null;
    if (out.pos_synced_at === "") out.pos_synced_at = null;
    if (out.idempotency_key === "") out.idempotency_key = null;
    ["service_fee", "tax_amount", "rounding_diff"].forEach(f => {
      if (f in out) out[f] = Number(out[f]) || 0;
    });
    if ("pricing_snapshot" in out && (out.pricing_snapshot === null || typeof out.pricing_snapshot !== "object")) {
      out.pricing_snapshot = {};
    }
  } else if (table === "order_items") {
    if (out.item_id === "") out.item_id = null;
    if (out.added_at === "") out.added_at = null;
    if (!Array.isArray(out.addons)) out.addons = [];
    if (out.batch_no === null || out.batch_no === "") out.batch_no = 1;
  } else if (table === "media_assets") {
    if (out.size_bytes === null || out.size_bytes === "") out.size_bytes = 0;
    if (typeof out.storage_url === "string" && out.storage_url.length > MAX_MEDIA_URL_BYTES) {
      out.storage_url = "";
    }
  } else if (table === "roles_credentials") {
    // Security: NEVER store reversible passwords in Supabase cloud rows.
    out.dev_hint = "";
  } else if (table === "backups_log") {
    // Cost & quota protection: keep full snapshots local; store metadata/stats only in Supabase.
    out.snapshot_json = "";
  } else if (table === "audit_logs") {
    if (out.details === null || typeof out.details !== "object") out.details = {};
  } else if (table === "places") {
    ["announcement", "schedule", "contact", "footer", "invoice_reset_policy"].forEach(f => {
      if (f in out && (out[f] === null || typeof out[f] !== "object")) out[f] = {};
    });
  } else if (table === "settings") {
    ["theme", "ui_config", "order_rules", "sound_config", "invoice_config", "custom_labels", "analytics", "backup_config", "lucky_campaign"].forEach(f => {
      if (out[f] === null || typeof out[f] !== "object") out[f] = {};
    });
    ["payment_methods", "quick_filters"].forEach(f => {
      if (!Array.isArray(out[f])) out[f] = [];
    });
  }
  return out;
}

export function createSupabaseAdapter({ supabaseUrl, supabaseAnonKey, pollIntervalMs = 4000, requestTimeoutMs = 25000 } = {}) {
  const baseUrl = normalizeSupabaseUrl(supabaseUrl);
  if (!baseUrl || !supabaseAnonKey) {
    throw new Error("Supabase adapter requires supabaseUrl and supabaseAnonKey.");
  }
  const restUrl = `${baseUrl}/rest/v1`;

  async function request(path, options = {}, retriedAfterRefresh = false) {
    const activeToken = getActiveAccessToken();
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timeoutMs = Number(options.timeoutMs || requestTimeoutMs || 25000);
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    const method = String(options.method || "GET").toUpperCase();
    const cleanAction = `supabase:${method} ${String(path || "").split("?")[0]}`;
    let res;
    try {
      res = await fetch(`${restUrl}${path}`, {
        ...options,
        signal: controller ? controller.signal : options.signal,
        headers: buildAuthorizedSupabaseHeaders(supabaseAnonKey, options.headers || {}, activeToken)
      });
    } catch (fetchErr) {
      if (timer) clearTimeout(timer);
      const isAbort = fetchErr?.name === "AbortError";
      const errMsg = isAbort
        ? `انتهت مهلة الاتصال بسيرفر Supabase (${Math.round(timeoutMs / 1000)} ثانية).`
        : (fetchErr?.message || "Failed to fetch");
      logError({
        action: cleanAction,
        message: errMsg,
        detail: isAbort ? "AbortError timeout" : fetchErr,
        level: "error"
      });
      const outErr = new Error(errMsg);
      if (isAbort) outErr.name = "AbortError";
      throw outErr;
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (res.status === 401 && activeToken && !retriedAfterRefresh) {
      const refreshed = await refreshAuthSession(baseUrl, supabaseAnonKey);
      if (refreshed?.access_token) {
        return request(path, options, true);
      }
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      const msg = `Supabase ${res.status}: ${text || res.statusText}`;
      logError({
        action: cleanAction,
        status: res.status,
        message: msg,
        detail: text || res.statusText,
        level: res.status === 404 ? "warn" : "error"
      });
      throw new Error(msg);
    }
    const ct = res.headers.get("content-type") || "";
    return ct.includes("application/json") ? res.json() : null;
  }

  function buildFilterQuery(filter, options = null) {
    const parts = [];
    const select = options?.select || "";
    if (select && String(select).trim()) {
      parts.push(`select=${encodeURIComponent(String(select).trim())}`);
    }
    if (filter && typeof filter === "object") {
      Object.entries(filter).forEach(([k, v]) => {
        parts.push(`${encodeURIComponent(k)}=eq.${encodeURIComponent(String(v))}`);
      });
    }
    if (options?.order) {
      parts.push(`order=${encodeURIComponent(String(options.order))}`);
    }
    if (Number(options?.limit) > 0) {
      parts.push(`limit=${Math.floor(Number(options.limit))}`);
    }
    return parts.length ? `?${parts.join("&")}` : "";
  }

  function extractMissingColumn(err) {
    const msg = String(err?.message || "");
    if (!msg.includes("PGRST204") && !msg.includes("Could not find")) return "";
    const m = msg.match(/Could not find the '([^']+)' column/);
    return m ? m[1] : "";
  }

  async function upsertWithSchemaFallback(table, pk, cleanRow) {
    let payload = { ...cleanRow };
    for (let attempt = 0; attempt < 8; attempt++) {
      try {
        const rows = await request(`/${table}?on_conflict=${pk}`, {
          method: "POST",
          headers: { Prefer: "resolution=merge-duplicates,return=representation" },
          body: JSON.stringify(payload)
        });
        return Array.isArray(rows) && rows.length ? rows[0] : payload;
      } catch (err) {
        const missingCol = extractMissingColumn(err);
        if (missingCol && missingCol in payload) {
          delete payload[missingCol];
          continue;
        }
        throw err;
      }
    }
    throw new Error(`Supabase upsert schema mismatch on ${table}`);
  }

  async function bulkChunkWithSchemaFallback(table, pk, chunk) {
    let payload = chunk.map(r => ({ ...r }));
    for (let attempt = 0; attempt < 8; attempt++) {
      try {
        await request(`/${table}?on_conflict=${pk}`, {
          method: "POST",
          headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
          body: JSON.stringify(payload)
        });
        return;
      } catch (err) {
        const missingCol = extractMissingColumn(err);
        if (missingCol) {
          let stripped = false;
          payload = payload.map(row => {
            if (missingCol in row) {
              stripped = true;
              const copy = { ...row };
              delete copy[missingCol];
              return copy;
            }
            return row;
          });
          if (stripped) continue;
        }
        throw err;
      }
    }
    throw new Error(`Supabase bulkUpsert schema mismatch on ${table}`);
  }

  return {
    mode: "supabase",
    baseUrl,
    async init() { return true; },
    async rpc(fnName, params = {}) {
      return request(`/rpc/${encodeURIComponent(String(fnName || ""))}`, {
        method: "POST",
        body: JSON.stringify(params || {})
      });
    },
    async getAll(table, filter = null, options = null) {
      return (await request(`/${table}${buildFilterQuery(filter, options)}`)) || [];
    },
    async getById(table, id) {
      const pk = keyFieldFor(table);
      const rows = await request(`/${table}?${pk}=eq.${encodeURIComponent(String(id))}&limit=1`);
      return Array.isArray(rows) && rows.length ? rows[0] : null;
    },
    async upsert(table, row) {
      const pk = keyFieldFor(table);
      const clean = sanitizeRowForSupabase(table, row);
      return upsertWithSchemaFallback(table, pk, clean);
    },
    async bulkUpsert(table, rows = []) {
      if (!Array.isArray(rows) || !rows.length) return 0;
      const pk = keyFieldFor(table);
      // Group sanitized rows by exact key signature so PostgREST never throws "All object keys must match"
      const groups = new Map();
      rows.forEach(raw => {
        const clean = sanitizeRowForSupabase(table, raw);
        const sig = Object.keys(clean).sort().join("|");
        if (!groups.has(sig)) groups.set(sig, []);
        groups.get(sig).push(clean);
      });
      for (const groupRows of groups.values()) {
        for (let i = 0; i < groupRows.length; i += BULK_CHUNK_SIZE) {
          const chunk = groupRows.slice(i, i + BULK_CHUNK_SIZE);
          await bulkChunkWithSchemaFallback(table, pk, chunk);
        }
      }
      return rows.length;
    },
    async remove(table, id) {
      const pk = keyFieldFor(table);
      await request(`/${table}?${pk}=eq.${encodeURIComponent(String(id))}`, { method: "DELETE" });
      return true;
    },
    async clearTable(table) {
      const pk = keyFieldFor(table);
      await request(`/${table}?${pk}=not.is.null`, { method: "DELETE" });
      return true;
    },
    async exportSnapshot() {
      const out = {};
      for (const spec of TABLE_SPECS) {
        try {
          out[spec.name] = await this.getAll(spec.name);
        } catch (err) {
          if (spec.name === "audit_logs" && /404|42P01|PGRST205/.test(String(err?.message || ""))) {
            out[spec.name] = [];
          } else {
            throw err;
          }
        }
      }
      return out;
    },
    async importSnapshot(snapshot) {
      const synced = {};
      for (const spec of TABLE_SPECS) {
        if (Array.isArray(snapshot?.[spec.name]) && snapshot[spec.name].length) {
          try {
            await this.bulkUpsert(spec.name, snapshot[spec.name]);
            synced[spec.name] = snapshot[spec.name].length;
          } catch (err) {
            throw new Error(`[${spec.name}] ${err?.message || err}`);
          }
        }
      }
      return { ok: true, synced };
    },
    /**
     * Subscribes to new pending orders (polling fallback works on static GitHub Pages without extra SDK).
     */
    subscribeOrders(placeId, onNewOrder) {
      const seen = new Set();
      let active = true;
      const tick = async () => {
        if (!active) return;
        try {
          const rows = await this.getAll("orders", { place_id: placeId, status: "pending" });
          rows.forEach(o => {
            if (o && o.id && !seen.has(o.id)) {
              seen.add(o.id);
              if (typeof onNewOrder === "function") onNewOrder(o);
            }
          });
        } catch (err) {
          console.warn("[SupabaseAdapter] Order poll error:", err.message);
        }
      };
      tick();
      const timer = setInterval(tick, pollIntervalMs);
      return () => { active = false; clearInterval(timer); };
    }
  };
}
