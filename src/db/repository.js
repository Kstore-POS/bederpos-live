/**
 * BederPOS 2027 — Single Source of Truth Repository Pattern.
 * UI modules MUST read/write exclusively through this repository.
 */
import { TABLES, DB_SCHEMA_VERSION } from "./schema.js";
import { generateUuid } from "../core/id.js";
import { appEvents } from "../core/event-bus.js";
import { validatePlace, validateCategory, validateItem, validateCoupon, validateOrder } from "../core/validators.js";
import { createIndexedDbAdapter, createInMemoryAdapter } from "./adapters/indexeddb.adapter.js";
import { createSupabaseAdapter } from "./adapters/supabase.adapter.js";
import { createRestApiAdapter } from "./adapters/rest-api.adapter.js";
import { getOrderChannelName, scopedKey } from "../core/tenant.js";
import { computeNextInvoiceMeta, getInvoicePeriodKey } from "../domain/invoice-number.js";
import { computeStockDecrementPlan, buildStockMovementEntry, isWebMasterStockMode } from "../domain/inventory-stock.js";

export const ORDER_TRANSITIONS = Object.freeze({
  pending: ["confirmed", "ready", "delivered", "rejected"],
  confirmed: ["ready", "delivered", "rejected"],
  ready: ["delivered", "rejected"],
  delivered: [],
  rejected: []
});

const customAdapters = new Map();
export function registerDatabaseAdapter(name, factory) {
  const key = String(name || "").trim().toLowerCase();
  if (!key || typeof factory !== "function") throw new Error("registerDatabaseAdapter requires (name, factory)");
  customAdapters.set(key, factory);
}

export const PLACES_FAST_SELECT = "id,slug,name_ar,name_en,tagline,description,business_domain,currency,currency_full,logo_url,image_folder,announcement,schedule,contact,footer,created_at,updated_at";

function assertValid(res, label) {
  if (!res.ok) throw new Error(`${label}: ${res.errors.join(" | ")}`);
  return res.value;
}

export function createRepository(adapter, events = appEvents) {
  let auditTableUnavailable = false;
  let optionGroupsTableUnavailable = false;
  let stockMovementsTableUnavailable = false;
  let waitlistTableUnavailable = false;

  async function safeFetchOptionGroups(placeId, embeddedItems = null) {
    if (adapter.mode !== "supabase") {
      return (await adapter.getAll(TABLES.ITEM_OPTION_GROUPS, placeId ? { place_id: placeId } : null).catch(() => [])) || [];
    }
    if (optionGroupsTableUnavailable) return [];
    if (Array.isArray(embeddedItems)) {
      const hasGroupCol = embeddedItems.some(it => (it.item_addons || it.addons || []).some(a => a && Object.prototype.hasOwnProperty.call(a, "group_id")));
      if (!hasGroupCol) return [];
    }
    try {
      return (await adapter.getAll(TABLES.ITEM_OPTION_GROUPS, placeId ? { place_id: placeId } : null)) || [];
    } catch (err) {
      if (/404|42P01|PGRST205/.test(String(err?.message || ""))) optionGroupsTableUnavailable = true;
      return [];
    }
  }

  function groupOptionGroupsByItem(groups = []) {
    const map = new Map();
    (groups || []).forEach(g => {
      if (!g || !g.item_id) return;
      if (!map.has(g.item_id)) map.set(g.item_id, []);
      map.get(g.item_id).push(g);
    });
    for (const arr of map.values()) {
      arr.sort((a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0));
    }
    return map;
  }

  return {
    mode: adapter.mode,
    schemaVersion: DB_SCHEMA_VERSION,
    adapter,

    async init() {
      return adapter.init();
    },

    places: {
      list: () => adapter.getAll(TABLES.PLACES),
      get: (id) => adapter.getById(TABLES.PLACES, id),
      async findBySlug(slug) {
        const clean = String(slug || "").trim().toLowerCase();
        if (!clean) return null;
        const rows = await adapter.getAll(TABLES.PLACES, { slug: clean });
        return rows[0] || null;
      },
      async save(place) {
        const row = { id: place.id || generateUuid(), ...place, updated_at: new Date().toISOString() };
        assertValid(validatePlace(row), "Invalid place");
        const saved = await adapter.upsert(TABLES.PLACES, row);
        events.emit("place:saved", saved);
        return saved;
      }
    },

    categories: {
      async list(placeId) {
        const rows = await adapter.getAll(TABLES.CATEGORIES, placeId ? { place_id: placeId } : null);
        return rows.sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
      },
      async save(cat) {
        const row = { id: cat.id || generateUuid(), is_active: true, sort_order: 0, ...cat };
        assertValid(validateCategory(row), "Invalid category");
        const saved = await adapter.upsert(TABLES.CATEGORIES, row);
        events.emit("category:saved", saved);
        return saved;
      },
      async remove(id) {
        await adapter.remove(TABLES.CATEGORIES, id);
        events.emit("category:removed", { id });
        return true;
      }
    },

    items: {
      async list(placeId, { includeChildren = false } = {}) {
        const filter = placeId ? { place_id: placeId } : null;
        if (!includeChildren) {
          const rows = await adapter.getAll(TABLES.ITEMS, filter);
          return rows.sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
        }
        if (adapter.mode === "supabase" && placeId) {
          const rows = await adapter.getAll(TABLES.ITEMS, filter, { select: "*,item_sizes(*),item_addons(*)" });
          const optGroups = await safeFetchOptionGroups(placeId, rows);
          const groupsByItem = groupOptionGroupsByItem(optGroups);
          return (rows || [])
            .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0))
            .map(it => ({
              ...it,
              sizes: (it.item_sizes || []).sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0)),
              addons: (it.item_addons || []).slice().sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0)),
              option_groups: groupsByItem.get(it.id) || []
            }));
        }
        const [rows, sizes, addons, optGroups] = await Promise.all([
          adapter.getAll(TABLES.ITEMS, filter),
          adapter.getAll(TABLES.ITEM_SIZES),
          adapter.getAll(TABLES.ITEM_ADDONS),
          safeFetchOptionGroups(placeId)
        ]);
        const groupsByItem = groupOptionGroupsByItem(optGroups);
        rows.sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
        return rows.map(it => ({
          ...it,
          sizes: sizes.filter(s => s.item_id === it.id).sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0)),
          addons: addons.filter(a => a.item_id === it.id).sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0)),
          option_groups: groupsByItem.get(it.id) || []
        }));
      },
      async findByBarcode(placeId, barcode) {
        const clean = String(barcode || "").trim();
        if (!clean) return null;
        const rows = await adapter.getAll(TABLES.ITEMS, { place_id: placeId, barcode: clean });
        return rows[0] || null;
      },
      async save(item, { sizes = null, addons = null, optionGroups = null } = {}) {
        const existing = await adapter.getAll(TABLES.ITEMS, { place_id: item.place_id });
        const row = {
          id: item.id || generateUuid(),
          pricing_type: "unit",
          is_available: true,
          sort_order: 0,
          ...item,
          updated_at: new Date().toISOString()
        };
        assertValid(validateItem(row, existing), "Invalid item");
        const saved = await adapter.upsert(TABLES.ITEMS, row);
        if (Array.isArray(sizes)) {
          const seenSizeBc = new Set();
          const preparedSizes = sizes.map((sz, i) => {
            const cleanBc = String(sz.barcode || "").trim();
            if (cleanBc) {
              if (seenSizeBc.has(cleanBc)) {
                throw new Error(`الباركود الفرعي (${cleanBc}) مكرر بين الأحجام داخل نفس الصنف.`);
              }
              seenSizeBc.add(cleanBc);
            }
            return {
              id: sz.id || generateUuid(),
              item_id: saved.id,
              name_ar: sz.name_ar || sz.name,
              name_en: sz.name_en || "",
              pos_code: sz.pos_code || "",
              barcode: cleanBc,
              price: Number(sz.price || 0),
              original_price: Number(sz.original_price || 0),
              calories: Number(sz.calories || 0),
              sort_order: i,
              stock_qty: (sz.stock_qty === "" || sz.stock_qty === null || sz.stock_qty === undefined) ? null : Math.max(0, Math.floor(Number(sz.stock_qty) || 0)),
              low_stock_threshold: (sz.low_stock_threshold === "" || sz.low_stock_threshold === null || sz.low_stock_threshold === undefined) ? null : Math.max(0, Math.floor(Number(sz.low_stock_threshold) || 0)),
              is_active: sz.is_active !== false,
              attributes: (sz.attributes && typeof sz.attributes === "object") ? sz.attributes : {},
              external_id: sz.external_id || null
            };
          });
          // Diff sync: preserve existing IDs so stock_waitlist & POS refs NEVER break!
          const keepSizeIds = new Set(preparedSizes.map(s => s.id));
          const oldSizes = await adapter.getAll(TABLES.ITEM_SIZES, { item_id: saved.id });
          for (const os of oldSizes) {
            if (!keepSizeIds.has(os.id)) await adapter.remove(TABLES.ITEM_SIZES, os.id);
          }
          if (preparedSizes.length) await adapter.bulkUpsert(TABLES.ITEM_SIZES, preparedSizes);
        }
        let validGroupIdSet = null;
        if (Array.isArray(optionGroups)) {
          const preparedGroups = optionGroups.map((g, i) => ({
            id: g.id || generateUuid(),
            place_id: saved.place_id,
            item_id: saved.id,
            name_ar: String(g.name_ar || g.name || "").trim(),
            name_en: String(g.name_en || "").trim(),
            selection_mode: g.selection_mode === "single" ? "single" : "multiple",
            is_required: Boolean(g.is_required),
            min_select: Math.max(0, Math.floor(Number(g.min_select) || 0)),
            max_select: Math.max(0, Math.floor(Number(g.max_select) || 0)),
            sort_order: i,
            is_active: g.is_active !== false
          })).filter(g => g.name_ar);
          validGroupIdSet = new Set(preparedGroups.map(g => g.id));
          try {
            if (adapter.mode !== "supabase" || !optionGroupsTableUnavailable || preparedGroups.length > 0) {
              const oldGroups = await adapter.getAll(TABLES.ITEM_OPTION_GROUPS, { item_id: saved.id });
              for (const og of oldGroups) {
                if (!validGroupIdSet.has(og.id)) await adapter.remove(TABLES.ITEM_OPTION_GROUPS, og.id);
              }
              if (preparedGroups.length) {
                await adapter.bulkUpsert(TABLES.ITEM_OPTION_GROUPS, preparedGroups);
                optionGroupsTableUnavailable = false;
              }
            }
          } catch (err) {
            if (/404|42P01|PGRST205/.test(String(err?.message || ""))) {
              optionGroupsTableUnavailable = true;
              if (preparedGroups.length > 0) {
                throw new Error("جدول مجموعات الخيارات غير مُفعّل بعد في Supabase — شغّل ملف supabase/migrations/2027_04_stage3_option_groups.sql أولاً.");
              }
            } else {
              throw err;
            }
          }
        }
        if (Array.isArray(addons)) {
          const preparedAddons = addons.map((ad, i) => {
            const rawGid = ad.group_id || null;
            const safeGid = validGroupIdSet ? (rawGid && validGroupIdSet.has(rawGid) ? rawGid : null) : rawGid;
            return {
              id: ad.id || generateUuid(),
              item_id: saved.id,
              group_id: safeGid,
              name_ar: String(ad.name_ar || ad.name || "").trim(),
              name_en: String(ad.name_en || "").trim(),
              price: Math.max(0, Number(ad.price || 0)),
              sort_order: i,
              is_active: ad.is_active !== false
            };
          }).filter(ad => ad.name_ar);
          // Diff sync: preserve existing addon IDs
          const keepAddonIds = new Set(preparedAddons.map(a => a.id));
          const oldAddons = await adapter.getAll(TABLES.ITEM_ADDONS, { item_id: saved.id });
          for (const oa of oldAddons) {
            if (!keepAddonIds.has(oa.id)) await adapter.remove(TABLES.ITEM_ADDONS, oa.id);
          }
          if (preparedAddons.length) await adapter.bulkUpsert(TABLES.ITEM_ADDONS, preparedAddons);
        }
        events.emit("item:saved", saved);
        return saved;
      },
      async remove(id) {
        await adapter.remove(TABLES.ITEMS, id);
        const oldSizes = await adapter.getAll(TABLES.ITEM_SIZES, { item_id: id });
        for (const s of oldSizes) await adapter.remove(TABLES.ITEM_SIZES, s.id);
        const oldAddons = await adapter.getAll(TABLES.ITEM_ADDONS, { item_id: id });
        for (const a of oldAddons) await adapter.remove(TABLES.ITEM_ADDONS, a.id);
        const oldGroups = await adapter.getAll(TABLES.ITEM_OPTION_GROUPS, { item_id: id }).catch(() => []);
        for (const g of (oldGroups || [])) await adapter.remove(TABLES.ITEM_OPTION_GROUPS, g.id).catch(() => {});
        events.emit("item:removed", { id });
        return true;
      }
    },

    coupons: {
      list: (placeId) => adapter.getAll(TABLES.COUPONS, placeId ? { place_id: placeId } : null),
      async save(coupon) {
        const existing = await adapter.getAll(TABLES.COUPONS, { place_id: coupon.place_id });
        const row = {
          id: coupon.id || generateUuid(),
          display_format: "text",
          is_active: true,
          usage_count: 0,
          created_at: new Date().toISOString(),
          ...coupon,
          code: String(coupon.code || "").trim().toUpperCase()
        };
        assertValid(validateCoupon(row, existing), "Invalid coupon");
        const saved = await adapter.upsert(TABLES.COUPONS, row);
        events.emit("coupon:saved", saved);
        return saved;
      },
      async remove(id) {
        await adapter.remove(TABLES.COUPONS, id);
        events.emit("coupon:removed", { id });
        return true;
      },
      async validateForCustomer(placeId, code, { clientToken = "", customerPhone = "" } = {}) {
        const cleanCode = String(code || "").trim().toUpperCase();
        if (!placeId || !cleanCode) return { valid: false, reason: "أدخل كود الكوبون." };
        if (adapter.mode === "supabase" && typeof adapter.rpc === "function") {
          return adapter.rpc("validate_coupon", {
            p_place_id: placeId,
            p_code: cleanCode,
            p_client_token: String(clientToken || "").trim(),
            p_customer_phone: String(customerPhone || "").trim()
          });
        }
        const allCpns = await adapter.getAll(TABLES.COUPONS, { place_id: placeId });
        const hit = (allCpns || []).find(c => String(c.code || "").trim().toUpperCase() === cleanCode);
        if (!hit || hit.is_active === false) {
          return { valid: false, reason: "كود الكوبون غير موجود أو موقوف." };
        }
        let customerUsageCount = 0;
        const tok = String(clientToken || "").trim();
        const ph = String(customerPhone || "").trim();
        if (tok || ph) {
          const allOrders = await adapter.getAll(TABLES.ORDERS, { place_id: placeId });
          customerUsageCount = (allOrders || []).filter(o =>
            o &&
            o.status !== "rejected" &&
            String(o.coupon_code || "").trim().toUpperCase() === cleanCode &&
            ((tok && o.client_token === tok) || (ph && o.customer_phone === ph))
          ).length;
        }
        return { valid: true, coupon: hit, customerUsageCount };
      }
    },

    deliveryZones: {
      list: (placeId) => adapter.getAll(TABLES.DELIVERY_ZONES, placeId ? { place_id: placeId } : null),
      save: (zone) => adapter.upsert(TABLES.DELIVERY_ZONES, { id: zone.id || generateUuid(), is_active: true, ...zone }),
      remove: (id) => adapter.remove(TABLES.DELIVERY_ZONES, id)
    },

    orders: {
      async list(placeId, { status = null, includeItems = true, clientToken = "", limit = 200 } = {}) {
        const filter = placeId ? { place_id: placeId } : {};
        if (status && status !== "all") filter.status = status;
        if (clientToken) filter.client_token = clientToken;
        const queryFilter = Object.keys(filter).length ? filter : null;
        const queryOpts = { order: "created_at.desc", ...(Number(limit) > 0 ? { limit: Math.floor(Number(limit)) } : {}) };
        if (!includeItems) {
          const rows = await adapter.getAll(TABLES.ORDERS, queryFilter, queryOpts);
          const sorted = rows.sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
          return Number(limit) > 0 ? sorted.slice(0, limit) : sorted;
        }
        if (adapter.mode === "supabase" && placeId) {
          const rows = await adapter.getAll(TABLES.ORDERS, queryFilter, { ...queryOpts, select: "*,order_items(*)" });
          return (rows || [])
            .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")))
            .map(o => ({ ...o, items: o.order_items || [] }));
        }
        const [rows, items] = await Promise.all([
          adapter.getAll(TABLES.ORDERS, queryFilter, queryOpts),
          adapter.getAll(TABLES.ORDER_ITEMS)
        ]);
        const sorted = rows.sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
        const capped = Number(limit) > 0 ? sorted.slice(0, limit) : sorted;
        return capped.map(o => ({ ...o, items: items.filter(oi => oi.order_id === o.id) }));
      },
      async listForCustomer(placeId, clientToken = "") {
        const cleanTok = String(clientToken || "").trim();
        if (!placeId || !cleanTok) return [];
        if (adapter.mode === "supabase" && typeof adapter.rpc === "function") {
          try {
            const rows = await adapter.rpc("get_my_orders", { p_place_id: placeId, p_client_token: cleanTok });
            if (Array.isArray(rows)) return rows;
          } catch (e) {}
        }
        return this.list(placeId, { clientToken: cleanTok });
      },
      async create(orderInput) {
        assertValid(validateOrder(orderInput), "Invalid order");
        const idemKey = String(orderInput.idempotency_key || "").trim();
        let resetPolicy = orderInput.invoice_reset_policy || null;
        if (!resetPolicy && orderInput.place_id) {
          try {
            const stRow = await adapter.getById(TABLES.SETTINGS, orderInput.place_id);
            resetPolicy = stRow?.order_rules?.invoiceResetPolicy || null;
          } catch (e) {}
        }
        const orderItemRows = orderInput.items.map(it => ({
          id: generateUuid(),
          item_id: it.item_id || null,
          item_name: it.item_name || it.name,
          item_name_en: it.item_name_en || "",
          item_barcode: it.item_barcode || it.barcode || "",
          pos_code: it.pos_code || "",
          size_name: it.size_name || it.sizeName || "",
          size_name_en: it.size_name_en || "",
          weight_kg: it.weight_kg ?? it.weightKg ?? null,
          addons: it.addons || [],
          item_note: it.item_note || "",
          quantity: Number(it.quantity || 1),
          unit_price: Number(it.unit_price ?? it.price ?? 0),
          line_total: Math.round(Number(it.quantity || 1) * Number(it.unit_price ?? it.price ?? 0) * 100) / 100
        }));

        // Atomic server-side order creation RPC on Supabase (safe under strict RLS)
        if (adapter.mode === "supabase" && typeof adapter.rpc === "function") {
          const periodKey = getInvoicePeriodKey(resetPolicy);
          const rpcPayload = {
            place_id: orderInput.place_id,
            period_key: periodKey,
            idempotency_key: idemKey || "",
            client_token: String(orderInput.client_token || "").trim(),
            order_type: orderInput.order_type,
            customer_name: orderInput.customer_name || "",
            customer_phone: orderInput.customer_phone || "",
            address: orderInput.address || "",
            delivery_zone_name: orderInput.delivery_zone_name || "",
            delivery_fee: Number(orderInput.delivery_fee || 0),
            service_fee: Number(orderInput.service_fee || 0),
            tax_amount: Number(orderInput.tax_amount || 0),
            rounding_diff: Number(orderInput.rounding_diff || 0),
            table_number: orderInput.table_number || "",
            pickup_time: orderInput.pickup_time || "",
            payment_method: orderInput.payment_method || "",
            coupon_code: orderInput.coupon_code || "",
            discount_amount: Number(orderInput.discount_amount || 0),
            invoice_note: orderInput.invoice_note || "",
            items: orderItemRows
          };
          let rpcRes;
          try {
            rpcRes = await adapter.rpc("create_order_atomic", { p_payload: rpcPayload });
          } catch (rpcErr) {
            const msg = String(rpcErr?.message || "");
            if (msg.includes("COUPON_PER_CUSTOMER_LIMIT")) throw new Error("لقد استخدمت هذا الكوبون مسبقاً بالحد الأقصى المسموح لكل عميل.");
            if (msg.includes("COUPON_MAX_USES_REACHED")) throw new Error("تم استنفاد الحد الأقصى لاستخدام هذا الكوبون.");
            if (msg.includes("COUPON_EXPIRED")) throw new Error("هذا الكوبون منتهي الصلاحية.");
            if (msg.includes("COUPON_INVALID")) throw new Error("كود الكوبون غير صالح أو موقوف.");
            if (msg.includes("ITEM_NOT_IN_TENANT")) throw new Error("أحد الأصناف لا ينتمي لهذا المتجر.");
            throw rpcErr;
          }
          const fullOrder = {
            ...rpcRes,
            items: orderItemRows.map(r => ({ ...r, order_id: rpcRes.id })),
            duplicatePrevented: Boolean(rpcRes?.duplicate_prevented)
          };
          events.emit("order:created", fullOrder);
          const tSlug = orderInput.tenant_slug || (typeof window !== "undefined" ? window.__BP27_TENANT_SLUG : "") || "default";
          try {
            if (typeof BroadcastChannel !== "undefined") {
              const ch = new BroadcastChannel(getOrderChannelName(tSlug));
              ch.postMessage({ type: "order:created", order: fullOrder });
              ch.close();
            }
          } catch (e) {}
          return fullOrder;
        }

        const existing = await adapter.getAll(TABLES.ORDERS, { place_id: orderInput.place_id });
        // Idempotency guard: if an order with this exact key already exists, return it instead of duplicating
        if (idemKey) {
          const dup = existing.find(o => o.idempotency_key && o.idempotency_key === idemKey);
          if (dup) {
            const dupItems = await adapter.getAll(TABLES.ORDER_ITEMS, { order_id: dup.id });
            return { ...dup, items: dupItems, duplicatePrevented: true };
          }
        }
        const invMeta = computeNextInvoiceMeta(existing, resetPolicy);
        const orderId = orderInput.id || generateUuid();
        const orderRow = {
          id: orderId,
          place_id: orderInput.place_id,
          invoice_seq: invMeta.invoice_seq,
          invoice_no: orderInput.invoice_no || invMeta.invoice_no,
          order_type: orderInput.order_type,
          status: orderInput.status || "pending",
          customer_name: orderInput.customer_name || "",
          customer_phone: orderInput.customer_phone || "",
          address: orderInput.address || "",
          delivery_zone_name: orderInput.delivery_zone_name || "",
          delivery_fee: Number(orderInput.delivery_fee || 0),
          service_fee: Number(orderInput.service_fee || 0),
          tax_amount: Number(orderInput.tax_amount || 0),
          rounding_diff: Number(orderInput.rounding_diff || 0),
          table_number: orderInput.table_number || "",
          pickup_time: orderInput.pickup_time || "",
          payment_method: orderInput.payment_method || "",
          coupon_code: orderInput.coupon_code || "",
          discount_amount: Number(orderInput.discount_amount || 0),
          subtotal: Number(orderInput.subtotal || 0),
          total: Number(orderInput.total || 0),
          invoice_note: orderInput.invoice_note || "",
          rejection_reason: orderInput.rejection_reason || "",
          idempotency_key: idemKey || null,
          client_token: String(orderInput.client_token || "").trim(),
          pricing_snapshot: orderInput.pricing_snapshot || {
            subtotal: Number(orderInput.subtotal || 0),
            discount_amount: Number(orderInput.discount_amount || 0),
            delivery_fee: Number(orderInput.delivery_fee || 0),
            service_fee: Number(orderInput.service_fee || 0),
            tax_amount: Number(orderInput.tax_amount || 0),
            rounding_diff: Number(orderInput.rounding_diff || 0),
            total: Number(orderInput.total || 0),
            period_key: invMeta.period_key
          },
          pos_synced: false,
          created_at: new Date().toISOString()
        };
        await adapter.upsert(TABLES.ORDERS, orderRow);
        const rowsWithOrderId = orderItemRows.map(r => ({ ...r, order_id: orderId }));
        try {
          await adapter.bulkUpsert(TABLES.ORDER_ITEMS, rowsWithOrderId);
        } catch (itemsErr) {
          // Compensation rollback: never leave an orphan order without items!
          try { await adapter.remove(TABLES.ORDERS, orderId); } catch (rbErr) {}
          throw itemsErr;
        }
        // Auto-increment coupon usage_count when a registered coupon was applied
        const usedCode = String(orderRow.coupon_code || "").trim().toUpperCase();
        if (usedCode) {
          try {
            const allCpns = await adapter.getAll(TABLES.COUPONS, { place_id: orderRow.place_id });
            const matched = (allCpns || []).find(c => String(c.code || "").trim().toUpperCase() === usedCode);
            if (matched) {
              await adapter.upsert(TABLES.COUPONS, { ...matched, usage_count: Number(matched.usage_count || 0) + 1 });
            }
          } catch (cpnErr) {}
        }
        const fullOrder = { ...orderRow, items: rowsWithOrderId };
        events.emit("order:created", fullOrder);
        // Cross-tab tenant-scoped real-time signal so different clients never alert each other
        const tSlug = orderInput.tenant_slug || (typeof window !== "undefined" ? window.__BP27_TENANT_SLUG : "") || "default";
        try {
          if (typeof BroadcastChannel !== "undefined") {
            const ch = new BroadcastChannel(getOrderChannelName(tSlug));
            ch.postMessage({ type: "order:created", order: fullOrder });
            ch.close();
          }
        } catch (e) {}
        try {
          if (typeof localStorage !== "undefined") {
            localStorage.setItem(scopedKey(tSlug, "last_order_signal"), JSON.stringify({
              id: fullOrder.id,
              invoice_no: fullOrder.invoice_no,
              ts: Date.now()
            }));
          }
        } catch (e) {}
        return fullOrder;
      },
      async updateStatus(orderId, newStatus, rejectionReason = "") {
        const current = await adapter.getById(TABLES.ORDERS, orderId);
        if (!current) throw new Error("الطلب غير موجود.");
        if (current.status === newStatus) return current;
        if (current.status === "delivered" && newStatus === "rejected") {
          throw new Error("لا يمكن رفض طلب تم تسليمه للعميل بالفعل.");
        }
        const allowedNext = ORDER_TRANSITIONS[current.status] || [];
        if (!allowedNext.includes(newStatus)) {
          throw new Error(`انتقال حالة الطلب غير مسموح (${current.status} ← ${newStatus}).`);
        }
        if (newStatus === "rejected" && !String(rejectionReason || "").trim()) {
          throw new Error("سبب الرفض إلزامي عند رفض الطلب.");
        }
        const updated = {
          ...current,
          status: newStatus,
          rejection_reason: newStatus === "rejected" ? String(rejectionReason).trim() : "",
          updated_at: new Date().toISOString()
        };
        await adapter.upsert(TABLES.ORDERS, updated);
        events.emit("order:updated", updated);
        return updated;
      },
      async appendAddonBatch(orderId, newItems = [], { note = "" } = {}) {
        const current = await adapter.getById(TABLES.ORDERS, orderId);
        if (!current) throw new Error("الطلب غير موجود.");
        if (["ready", "delivered", "rejected"].includes(current.status)) {
          throw new Error("لا يمكن إضافة أصناف بعد تجهيز أو تسليم أو رفض الطلب.");
        }
        if (!Array.isArray(newItems) || !newItems.length) {
          throw new Error("لا توجد أصناف إضافية لإرسالها.");
        }
        const existingItems = await adapter.getAll(TABLES.ORDER_ITEMS, { order_id: orderId });
        const maxBatch = existingItems.reduce((m, x) => Math.max(m, Number(x.batch_no || 1)), 1);
        const nextBatchNo = maxBatch + 1;
        const addedAt = new Date().toISOString();
        const newRows = newItems.map(it => {
          const qty = Number(it.quantity || 1);
          const unitP = Number(it.unit_price ?? it.price ?? 0);
          return {
            id: generateUuid(),
            order_id: orderId,
            item_id: it.item_id || null,
            item_name: it.item_name || it.name,
            item_name_en: it.item_name_en || "",
            item_barcode: it.item_barcode || it.barcode || "",
            pos_code: it.pos_code || "",
            size_name: it.size_name || it.sizeName || "",
            size_name_en: it.size_name_en || "",
            weight_kg: it.weight_kg ?? it.weightKg ?? null,
            addons: it.addons || [],
            item_note: it.item_note || note || "",
            quantity: qty,
            unit_price: unitP,
            line_total: Math.round(qty * unitP * 100) / 100,
            batch_no: nextBatchNo,
            added_at: addedAt
          };
        });
        await adapter.bulkUpsert(TABLES.ORDER_ITEMS, newRows);
        const batchSubtotal = Math.round(newRows.reduce((s, r) => s + Number(r.line_total || 0), 0) * 100) / 100;
        const updatedOrderRow = {
          ...current,
          subtotal: Math.round((Number(current.subtotal || 0) + batchSubtotal) * 100) / 100,
          total: Math.round((Number(current.total || 0) + batchSubtotal) * 100) / 100,
          has_addons: true,
          addon_batches_count: nextBatchNo - 1,
          updated_at: addedAt
        };
        await adapter.upsert(TABLES.ORDERS, updatedOrderRow);
        const fullOrder = { ...updatedOrderRow, items: [...existingItems, ...newRows] };
        const payload = { order: fullOrder, addedItems: newRows, batchNo: nextBatchNo, batchSubtotal };
        events.emit("order:addon_added", payload);
        const tSlug = (typeof window !== "undefined" ? window.__BP27_TENANT_SLUG : "") || "default";
        try {
          if (typeof BroadcastChannel !== "undefined") {
            const ch = new BroadcastChannel(getOrderChannelName(tSlug));
            ch.postMessage({ type: "order:addon_added", ...payload });
            ch.close();
          }
        } catch (e) {}
        try {
          if (typeof localStorage !== "undefined") {
            localStorage.setItem(scopedKey(tSlug, "last_order_signal"), JSON.stringify({
              type: "addon",
              id: fullOrder.id,
              invoice_no: fullOrder.invoice_no,
              batchNo: nextBatchNo,
              ts: Date.now()
            }));
          }
        } catch (e) {}
        return payload;
      },
      async resetAll(placeId) {
        const existing = await adapter.getAll(TABLES.ORDERS, { place_id: placeId });
        for (const o of existing) {
          await adapter.remove(TABLES.ORDERS, o.id);
          const ois = await adapter.getAll(TABLES.ORDER_ITEMS, { order_id: o.id });
          for (const oi of ois) await adapter.remove(TABLES.ORDER_ITEMS, oi.id);
        }
        events.emit("orders:reset", { placeId, removed: existing.length });
        return existing.length;
      }
    },

    settings: {
      get: (placeId) => adapter.getById(TABLES.SETTINGS, placeId),
      save: (settingsRow) => adapter.upsert(TABLES.SETTINGS, { schema_version: DB_SCHEMA_VERSION, ...settingsRow, updated_at: new Date().toISOString() })
    },

    media: {
      list: (placeId) => adapter.getAll(TABLES.MEDIA_ASSETS, placeId ? { place_id: placeId } : null),
      save: (asset) => adapter.upsert(TABLES.MEDIA_ASSETS, { id: asset.id || generateUuid(), ...asset, updated_at: new Date().toISOString() }),
      remove: (id) => adapter.remove(TABLES.MEDIA_ASSETS, id)
    },

    roles: {
      list: (placeId) => adapter.getAll(TABLES.ROLES_CREDENTIALS, placeId ? { place_id: placeId } : null),
      save: (cred) => adapter.upsert(TABLES.ROLES_CREDENTIALS, { id: cred.id || generateUuid(), ...cred, updated_at: new Date().toISOString() }),
      async verifyStaffPin(placeId, roleKey, pin) {
        if (adapter.mode === "supabase" && typeof adapter.rpc === "function") {
          return adapter.rpc("verify_staff_pin", {
            p_place_id: placeId,
            p_role_key: roleKey,
            p_pin: String(pin || "")
          });
        }
        return { ok: false, reason: "LOCAL_MODE" };
      },
      async setStaffPin(placeId, roleKey, pin) {
        if (adapter.mode === "supabase" && typeof adapter.rpc === "function") {
          try {
            return await adapter.rpc("set_staff_pin", {
              p_place_id: placeId,
              p_role_key: roleKey,
              p_pin: String(pin || "")
            });
          } catch (err) {
            return { ok: false, reason: err?.message || "RPC_UNAVAILABLE" };
          }
        }
        return { ok: false, reason: "LOCAL_MODE" };
      }
    },

    backups: {
      list: (placeId) => adapter.getAll(TABLES.BACKUPS_LOG, placeId ? { place_id: placeId } : null),
      log: (entry) => adapter.upsert(TABLES.BACKUPS_LOG, { id: entry.id || generateUuid(), created_at: new Date().toISOString(), ...entry }),
      remove: (id) => adapter.remove(TABLES.BACKUPS_LOG, id)
    },

    audit: {
      async list(placeId = "", { limit = 150, action = "" } = {}) {
        if (auditTableUnavailable) return [];
        try {
          const filter = placeId ? { place_id: placeId } : null;
          const rows = await adapter.getAll(TABLES.AUDIT_LOGS, filter, { order: "created_at.desc", limit });
          const filtered = action && action !== "all" ? (rows || []).filter(r => r.action === action) : (rows || []);
          return filtered
            .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")))
            .slice(0, Math.max(1, Number(limit) || 150));
        } catch (err) {
          if (/404|42P01|PGRST205/.test(String(err?.message || ""))) auditTableUnavailable = true;
          return [];
        }
      },
      async log(entry = {}) {
        if (auditTableUnavailable) return null;
        try {
          if (!entry.action) return null;
          const row = {
            id: entry.id || generateUuid(),
            place_id: entry.place_id || "",
            actor_role: String(entry.actor_role || "system"),
            actor_label: String(entry.actor_label || ""),
            action: String(entry.action),
            target_type: String(entry.target_type || ""),
            target_id: String(entry.target_id || ""),
            details: (entry.details && typeof entry.details === "object") ? entry.details : {},
            created_at: new Date().toISOString()
          };
          const saved = await adapter.upsert(TABLES.AUDIT_LOGS, row);
          events.emit("audit:logged", saved);
          return saved;
        } catch (err) {
          if (/404|42P01|PGRST205/.test(String(err?.message || ""))) auditTableUnavailable = true;
          return null;
        }
      }
    },

    async loadBootBundle({ includeRoles = false, includeOrders = false, fastPlaces = true, placeSlug = "", explicitSlug = false } = {}) {
      const cleanSlug = String(placeSlug || "").trim().toLowerCase();
      const fastOpts = fastPlaces ? { select: PLACES_FAST_SELECT } : null;

      // Strict tenant-scoped path when a slug is specified (fetches ONLY this tenant's rows from server!)
      if (cleanSlug) {
        const matchedPlaces = await adapter.getAll(TABLES.PLACES, { slug: cleanSlug }, fastOpts);
        const place = (matchedPlaces || [])[0] || null;
        if (!place) {
          if (explicitSlug) return { notFound: true, requestedSlug: cleanSlug };
        } else {
          const pid = place.id;
          const isSupabase = adapter.mode === "supabase";
          const [
            settingsRows, categories, allItems, allSizes, allAddons,
            deliveryZones, coupons, roles, allOrders, allOrderItems
          ] = await Promise.all([
            adapter.getAll(TABLES.SETTINGS, { place_id: pid }),
            adapter.getAll(TABLES.CATEGORIES, { place_id: pid }),
            isSupabase
              ? adapter.getAll(TABLES.ITEMS, { place_id: pid }, { select: "*,item_sizes(*),item_addons(*)" })
              : adapter.getAll(TABLES.ITEMS, { place_id: pid }),
            isSupabase ? Promise.resolve([]) : adapter.getAll(TABLES.ITEM_SIZES),
            isSupabase ? Promise.resolve([]) : adapter.getAll(TABLES.ITEM_ADDONS),
            adapter.getAll(TABLES.DELIVERY_ZONES, { place_id: pid }),
            adapter.getAll(TABLES.COUPONS, { place_id: pid }),
            includeRoles ? adapter.getAll(TABLES.ROLES_CREDENTIALS, { place_id: pid }) : Promise.resolve([]),
            includeOrders
              ? (isSupabase
                  ? adapter.getAll(TABLES.ORDERS, { place_id: pid }, { select: "*,order_items(*)", order: "created_at.desc", limit: 200 })
                  : adapter.getAll(TABLES.ORDERS, { place_id: pid }))
              : Promise.resolve([]),
            (includeOrders && !isSupabase) ? adapter.getAll(TABLES.ORDER_ITEMS) : Promise.resolve([])
          ]);
          const settings = (settingsRows || [])[0] || null;
          const sortedCats = (categories || []).sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
          const optGroups = await safeFetchOptionGroups(pid, isSupabase ? allItems : null);
          const groupsByItem = groupOptionGroupsByItem(optGroups);
          let items;
          if (isSupabase) {
            items = (allItems || [])
              .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0))
              .map(it => ({
                ...it,
                sizes: (it.item_sizes || []).sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0)),
                addons: (it.item_addons || []).slice().sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0)),
                option_groups: groupsByItem.get(it.id) || []
              }));
          } else {
            const sizesByItem = new Map();
            (allSizes || []).forEach(s => {
              if (!sizesByItem.has(s.item_id)) sizesByItem.set(s.item_id, []);
              sizesByItem.get(s.item_id).push(s);
            });
            const addonsByItem = new Map();
            (allAddons || []).forEach(a => {
              if (!addonsByItem.has(a.item_id)) addonsByItem.set(a.item_id, []);
              addonsByItem.get(a.item_id).push(a);
            });
            items = (allItems || [])
              .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0))
              .map(it => ({
                ...it,
                sizes: (sizesByItem.get(it.id) || []).sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0)),
                addons: (addonsByItem.get(it.id) || []).sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0)),
                option_groups: groupsByItem.get(it.id) || []
              }));
          }
          let orders = [];
          if (includeOrders) {
            if (isSupabase) {
              orders = (allOrders || [])
                .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")))
                .map(o => ({ ...o, items: o.order_items || [] }));
            } else {
              const orderItemsByOrder = new Map();
              (allOrderItems || []).forEach(oi => {
                if (!orderItemsByOrder.has(oi.order_id)) orderItemsByOrder.set(oi.order_id, []);
                orderItemsByOrder.get(oi.order_id).push(oi);
              });
              orders = (allOrders || [])
                .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")))
                .map(o => ({ ...o, items: orderItemsByOrder.get(o.id) || [] }));
            }
          }
          return { place, settings, categories: sortedCats, items, deliveryZones: deliveryZones || [], coupons: coupons || [], roles: roles || [], orders };
        }
      }

      const [
        places, allSettings, allCategories, allItems, allSizes, allAddons, allOptionGroups,
        allZones, allCoupons, allRoles, allOrders, allOrderItems
      ] = await Promise.all([
        adapter.getAll(TABLES.PLACES, null, fastOpts),
        adapter.getAll(TABLES.SETTINGS),
        adapter.getAll(TABLES.CATEGORIES),
        adapter.getAll(TABLES.ITEMS),
        adapter.getAll(TABLES.ITEM_SIZES),
        adapter.getAll(TABLES.ITEM_ADDONS),
        adapter.mode === "supabase" ? Promise.resolve([]) : adapter.getAll(TABLES.ITEM_OPTION_GROUPS).catch(() => []),
        adapter.getAll(TABLES.DELIVERY_ZONES),
        adapter.getAll(TABLES.COUPONS),
        includeRoles ? adapter.getAll(TABLES.ROLES_CREDENTIALS) : Promise.resolve([]),
        includeOrders ? adapter.getAll(TABLES.ORDERS) : Promise.resolve([]),
        includeOrders ? adapter.getAll(TABLES.ORDER_ITEMS) : Promise.resolve([])
      ]);
      const place = places[0] || null;
      if (!place) return null;
      const pid = place.id;
      const settings = (allSettings || []).find(s => s.place_id === pid) || null;
      const categories = (allCategories || [])
        .filter(c => c.place_id === pid)
        .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
      const sizesByItem = new Map();
      (allSizes || []).forEach(s => {
        if (!sizesByItem.has(s.item_id)) sizesByItem.set(s.item_id, []);
        sizesByItem.get(s.item_id).push(s);
      });
      const addonsByItem = new Map();
      (allAddons || []).forEach(a => {
        if (!addonsByItem.has(a.item_id)) addonsByItem.set(a.item_id, []);
        addonsByItem.get(a.item_id).push(a);
      });
      const groupsByItem = groupOptionGroupsByItem(
        adapter.mode === "supabase" ? await safeFetchOptionGroups(pid, allItems) : (allOptionGroups || [])
      );
      const items = (allItems || [])
        .filter(it => it.place_id === pid)
        .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0))
        .map(it => ({
          ...it,
          sizes: (sizesByItem.get(it.id) || []).sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0)),
          addons: (addonsByItem.get(it.id) || []).sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0)),
          option_groups: groupsByItem.get(it.id) || []
        }));
      const deliveryZones = (allZones || []).filter(z => z.place_id === pid);
      const coupons = (allCoupons || []).filter(c => c.place_id === pid);
      const roles = includeRoles ? (allRoles || []).filter(r => r.place_id === pid) : [];
      const orderItemsByOrder = new Map();
      if (includeOrders) {
        (allOrderItems || []).forEach(oi => {
          if (!orderItemsByOrder.has(oi.order_id)) orderItemsByOrder.set(oi.order_id, []);
          orderItemsByOrder.get(oi.order_id).push(oi);
        });
      }
      const orders = includeOrders
        ? (allOrders || [])
            .filter(o => o.place_id === pid)
            .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")))
            .map(o => ({ ...o, items: orderItemsByOrder.get(o.id) || [] }))
        : [];
      return { place, settings, categories, items, deliveryZones, coupons, roles, orders };
    },

    waitlist: {
      async list(placeId, { status = "waiting", itemId = "" } = {}) {
        if (adapter.mode === "supabase" && waitlistTableUnavailable) return [];
        try {
          const filter = {};
          if (placeId) filter.place_id = placeId;
          if (status && status !== "all") filter.status = status;
          if (itemId) filter.item_id = itemId;
          const rows = await adapter.getAll(TABLES.STOCK_WAITLIST, Object.keys(filter).length ? filter : null);
          return (rows || []).sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
        } catch (err) {
          const msg = String(err?.message || "");
          if (/404|42P01|PGRST205/.test(msg)) waitlistTableUnavailable = true;
          if (msg.includes("401") || msg.includes("404") || msg.includes("PGRST205") || msg.includes("42501")) return [];
          throw err;
        }
      },
      async register({ place_id, item_id, item_name = "", size_id = null, size_name = "", customer_name = "", customer_phone = "", client_token = "" }) {
        const cleanPhone = String(customer_phone || "").replace(/[^0-9+]/g, "");
        if (cleanPhone.replace(/[^0-9]/g, "").length < 8) {
          throw new Error("أدخل رقم واتساب صحيح (8 أرقام على الأقل).");
        }
        const cleanSizeName = String(size_name || "").trim();
        if (adapter.mode === "supabase" && typeof adapter.rpc === "function") {
          const res = await adapter.rpc("register_stock_waitlist", {
            p_place_id: place_id,
            p_item_id: item_id,
            p_item_name: String(item_name || ""),
            p_size_id: size_id || null,
            p_size_name: cleanSizeName,
            p_customer_name: String(customer_name || "").trim(),
            p_customer_phone: cleanPhone,
            p_client_token: String(client_token || "").trim()
          });
          events.emit("waitlist:registered", res?.entry || res);
          return res;
        }
        const existing = await adapter.getAll(TABLES.STOCK_WAITLIST, { place_id });
        const dup = (existing || []).find(r =>
          r.item_id === item_id &&
          r.status === "waiting" &&
          String(r.size_name || "").trim().toLowerCase() === cleanSizeName.toLowerCase() &&
          String(r.customer_phone || "") === cleanPhone
        );
        if (dup) {
          const updated = await adapter.upsert(TABLES.STOCK_WAITLIST, {
            ...dup,
            customer_name: String(customer_name || "").trim() || dup.customer_name
          });
          return { ok: true, duplicate: true, entry: updated };
        }
        const entry = await adapter.upsert(TABLES.STOCK_WAITLIST, {
          id: generateUuid(),
          place_id,
          item_id,
          item_name: String(item_name || ""),
          size_id: size_id || null,
          size_name: cleanSizeName,
          customer_name: String(customer_name || "").trim(),
          customer_phone: cleanPhone,
          client_token: String(client_token || "").trim(),
          status: "waiting",
          notified_at: null,
          created_at: new Date().toISOString()
        });
        events.emit("waitlist:registered", entry);
        return { ok: true, duplicate: false, entry };
      },
      async markNotified(id) {
        const cur = await adapter.getById(TABLES.STOCK_WAITLIST, id);
        if (!cur) return null;
        return adapter.upsert(TABLES.STOCK_WAITLIST, {
          ...cur,
          status: "notified",
          notified_at: new Date().toISOString()
        });
      },
      remove: (id) => adapter.remove(TABLES.STOCK_WAITLIST, id)
    },

    inventory: {
      async recordMovement(entry = {}, { stockSourceMode = "web_master" } = {}) {
        if (!isWebMasterStockMode({ stock_source_mode: stockSourceMode })) {
          return { ok: true, skipped: true, reason: "EXTERNAL_POS_MASTER" };
        }
        if (adapter.mode === "supabase" && stockMovementsTableUnavailable) {
          return { ok: true, skipped: true, reason: "TABLE_UNAVAILABLE" };
        }
        try {
          const row = {
            id: entry.id || generateUuid(),
            ...buildStockMovementEntry(entry)
          };
          const saved = await adapter.upsert(TABLES.STOCK_MOVEMENTS, row);
          events.emit("stock_movement:recorded", saved);
          return { ok: true, movement: saved };
        } catch (err) {
          if (/404|42P01|PGRST205/.test(String(err?.message || ""))) {
            stockMovementsTableUnavailable = true;
            return { ok: false, skipped: true, reason: "TABLE_UNAVAILABLE" };
          }
          return { ok: false, skipped: true, error: err?.message || String(err) };
        }
      },
      async listMovements(placeId, { itemId = "", movementType = "all", limit = 60 } = {}) {
        if (!placeId) return [];
        if (adapter.mode === "supabase" && stockMovementsTableUnavailable) return [];
        try {
          const filter = { place_id: placeId };
          if (itemId) filter.item_id = itemId;
          const rows = await adapter.getAll(TABLES.STOCK_MOVEMENTS, filter, { order: "created_at.desc", limit });
          const filtered = (rows || []).filter(r => {
            if (movementType && movementType !== "all" && r.movement_type !== movementType) return false;
            return true;
          });
          return filtered
            .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")))
            .slice(0, Math.max(1, Number(limit) || 60));
        } catch (err) {
          const msg = String(err?.message || "");
          if (/404|42P01|PGRST205/.test(msg)) stockMovementsTableUnavailable = true;
          if (/401|404|42P01|PGRST205|42501/.test(msg)) return [];
          throw err;
        }
      },
      async decrementForOrder(placeId, itemsSnapshot, orderLines, rules = {}, { stockSourceMode = "web_master", orderId = null } = {}) {
        const plan = computeStockDecrementPlan(itemsSnapshot, orderLines, rules);
        if (!plan.itemUpdates.length && !plan.sizeUpdates.length) {
          return { ok: true, skipped: true, updated: 0 };
        }
        if (adapter.mode === "supabase" && typeof adapter.rpc === "function") {
          try {
            return await adapter.rpc("decrement_stock_for_order", {
              p_place_id: placeId,
              p_lines: (orderLines || []).map(l => ({
                item_id: l.item_id || "",
                size_id: l.size_id || "",
                size_name: l.size_name || "",
                quantity: Number(l.quantity || 1)
              }))
            });
          } catch (err) {
            return { ok: false, skipped: true, error: err?.message || String(err) };
          }
        }
        let updated = 0;
        const canLogMovements = isWebMasterStockMode({ stock_source_mode: stockSourceMode });
        for (const u of plan.itemUpdates) {
          const cur = await adapter.getById(TABLES.ITEMS, u.id);
          if (cur) {
            const prevQty = Math.max(0, Math.floor(Number(cur.stock_qty) || 0));
            const nextItemRow = { ...cur, stock_qty: u.stock_qty, updated_at: new Date().toISOString() };
            if (Array.isArray(u.nextColors)) nextItemRow.colors = u.nextColors;
            await adapter.upsert(TABLES.ITEMS, nextItemRow);
            updated++;
            if (canLogMovements) {
              await this.recordMovement({
                place_id: placeId,
                item_id: cur.id,
                item_name: cur.name_ar || "",
                movement_type: "sale",
                delta_qty: u.stock_qty - prevQty,
                qty_before: prevQty,
                qty_after: u.stock_qty,
                ref_order_id: orderId,
                note: "خصم تلقائي عند الطلب",
                actor_label: "طلب عميل"
              }, { stockSourceMode });
            }
          }
        }
        for (const su of plan.sizeUpdates) {
          const curSz = await adapter.getById(TABLES.ITEM_SIZES, su.id);
          if (curSz) {
            const prevQty = Math.max(0, Math.floor(Number(curSz.stock_qty) || 0));
            const nextSzRow = { ...curSz, stock_qty: su.stock_qty };
            if (su.nextAttributes && typeof su.nextAttributes === "object") nextSzRow.attributes = su.nextAttributes;
            await adapter.upsert(TABLES.ITEM_SIZES, nextSzRow);
            updated++;
            if (canLogMovements) {
              const parentItem = (itemsSnapshot || []).find(it => it.id === su.item_id);
              await this.recordMovement({
                place_id: placeId,
                item_id: su.item_id,
                item_name: parentItem?.name_ar || "",
                size_id: curSz.id,
                size_name: curSz.name_ar || su.name_ar || "",
                movement_type: "sale",
                delta_qty: su.stock_qty - prevQty,
                qty_before: prevQty,
                qty_after: su.stock_qty,
                ref_order_id: orderId,
                note: "خصم تلقائي عند الطلب",
                actor_label: "طلب عميل"
              }, { stockSourceMode });
            }
          }
        }
        events.emit("inventory:updated", { place_id: placeId, updated });
        return { ok: true, updated };
      }
    },

    async importSeedSnapshot(snapshot) {
      await adapter.importSnapshot(snapshot);
      events.emit("db:seeded", { schemaVersion: DB_SCHEMA_VERSION });
      return true;
    },

    exportSnapshot: () => adapter.exportSnapshot()
  };
}

export function createBederPOSDatabase(options = {}) {
  const { mode = "local", supabaseUrl = "", supabaseAnonKey = "", apiBaseUrl = "", apiKey = "" } = options;
  const customFactory = customAdapters.get(String(mode || "").toLowerCase());
  const adapter = customFactory
    ? customFactory(options)
    : mode === "supabase"
    ? createSupabaseAdapter({ supabaseUrl, supabaseAnonKey })
    : mode === "rest_api"
    ? createRestApiAdapter({ apiBaseUrl, apiKey })
    : mode === "memory"
    ? createInMemoryAdapter()
    : createIndexedDbAdapter();
  return createRepository(adapter);
}
