/**
 * BederPOS 2027 — Pure Inventory / Stock Tracking (Items + Sizes + Apparel Sizes)
 * & Smart Back-in-Stock WhatsApp Waitlist Helpers.
 */

export const DEFAULT_BACK_IN_STOCK_TEMPLATE =
  "مرحباً {customer_name} 👋\nيسعدنا إبلاغك بتوفر «{item_name}{size_name}» الآن في {place_name} بسعر {price}!\nاطلبه الآن قبل نفاد الكمية 🛍️";

export const APPAREL_SIZE_PRESETS = Object.freeze(["XS", "S", "M", "L", "XL", "XXL", "3XL"]);

export const STOCK_MOVEMENT_TYPES = Object.freeze(["sale", "restock", "adjustment", "return", "damage"]);

export const STOCK_MOVEMENT_LABELS = Object.freeze({
  sale: { ar: "بيع / طلب", en: "Sale" },
  restock: { ar: "توريد / إضافة", en: "Restock" },
  adjustment: { ar: "تعديل جرد", en: "Adjustment" },
  return: { ar: "مرتجع", en: "Return" },
  damage: { ar: "تالف", en: "Damage" }
});

export function isWebMasterStockMode(place) {
  return String(place?.stock_source_mode || "web_master") === "web_master";
}

export function buildStockMovementEntry({
  place_id = "",
  item_id = null,
  item_name = "",
  size_id = null,
  size_name = "",
  movement_type = "adjustment",
  delta_qty = 0,
  qty_before = null,
  qty_after = null,
  ref_order_id = null,
  note = "",
  actor_label = ""
} = {}) {
  const safeType = STOCK_MOVEMENT_TYPES.includes(movement_type) ? movement_type : "adjustment";
  const hasBefore = qty_before !== null && qty_before !== undefined && qty_before !== "";
  const hasAfter = qty_after !== null && qty_after !== undefined && qty_after !== "";
  const beforeInt = hasBefore ? Math.max(0, Math.floor(Number(qty_before) || 0)) : null;
  const afterInt = hasAfter ? Math.max(0, Math.floor(Number(qty_after) || 0)) : null;
  let delta = Math.trunc(Number(delta_qty) || 0);
  if (delta === 0 && beforeInt !== null && afterInt !== null) {
    delta = afterInt - beforeInt;
  }
  return {
    place_id: String(place_id || ""),
    item_id: item_id || null,
    item_name: String(item_name || "").trim(),
    size_id: size_id || null,
    size_name: String(size_name || "").trim(),
    movement_type: safeType,
    delta_qty: delta,
    qty_before: beforeInt,
    qty_after: afterInt,
    ref_order_id: ref_order_id || null,
    note: String(note || "").trim(),
    actor_label: String(actor_label || "").trim(),
    created_at: new Date().toISOString()
  };
}

export const COLOR_PRESETS = Object.freeze([
  { name: "أسود", hex: "#111827" },
  { name: "أبيض", hex: "#f8fafc" },
  { name: "أحمر", hex: "#dc2626" },
  { name: "أزرق", hex: "#2563eb" },
  { name: "كحلي", hex: "#1e3a8a" },
  { name: "أخضر", hex: "#16a34a" },
  { name: "بيج", hex: "#d6c5a3" },
  { name: "رمادي", hex: "#64748b" },
  { name: "بني", hex: "#78350f" },
  { name: "وردي", hex: "#ec4899" }
]);

const COLOR_NAME_HEX_MAP = Object.freeze({
  "اسود": "#111827", "أسود": "#111827", black: "#111827",
  "ابيض": "#f8fafc", "أبيض": "#f8fafc", white: "#f8fafc",
  "احمر": "#dc2626", "أحمر": "#dc2626", red: "#dc2626",
  "ازرق": "#2563eb", "أزرق": "#2563eb", blue: "#2563eb",
  "كحلي": "#1e3a8a", navy: "#1e3a8a",
  "اخضر": "#16a34a", "أخضر": "#16a34a", green: "#16a34a",
  "زيتي": "#4d7c0f", olive: "#4d7c0f",
  "بيج": "#d6c5a3", beige: "#d6c5a3",
  "رمادي": "#64748b", رصاصي: "#64748b", gray: "#64748b", grey: "#64748b",
  "بني": "#78350f", brown: "#78350f",
  "وردي": "#ec4899", بينك: "#ec4899", pink: "#ec4899",
  "اصفر": "#eab308", "أصفر": "#eab308", yellow: "#eab308",
  "برتقالي": "#f97316", orange: "#f97316",
  "بنفسجي": "#9333ea", موف: "#9333ea", purple: "#9333ea",
  "نبيتي": "#881337", عنابي: "#881337", maroon: "#881337",
  "ذهبي": "#ca8a04", gold: "#ca8a04",
  "فضي": "#94a3b8", silver: "#94a3b8"
});

export function guessColorHex(name) {
  const clean = String(name || "").trim().toLowerCase();
  return COLOR_NAME_HEX_MAP[clean] || "#64748b";
}

function parseOptionalQty(val) {
  if (val === null || val === undefined || val === "") return null;
  const n = Number(val);
  if (Number.isNaN(n)) return null;
  return Math.max(0, Math.floor(n));
}

export function normalizeColorList(raw) {
  if (!raw) return [];
  const entries = [];
  const parseToken = (tok) => {
    const clean = String(tok || "").trim();
    if (!clean) return;
    // Supports: "أسود:#111827=2" | "أسود=2" | "أسود:#111827" | "أسود"
    const mFull = clean.match(/^(.+?)\s*:\s*(#[0-9a-fA-F]{6})\s*=\s*(\d+)$/);
    if (mFull) { entries.push({ name: mFull[1].trim(), hex: mFull[2], qty: parseOptionalQty(mFull[3]) }); return; }
    const mQty = clean.match(/^(.+?)\s*=\s*(\d+)$/);
    if (mQty) { const nm = mQty[1].trim(); entries.push({ name: nm, hex: guessColorHex(nm), qty: parseOptionalQty(mQty[2]) }); return; }
    const mHex = clean.match(/^(.+?)\s*[:=]\s*(#[0-9a-fA-F]{6})$/);
    if (mHex) { entries.push({ name: mHex[1].trim(), hex: mHex[2], qty: null }); return; }
    entries.push({ name: clean, hex: guessColorHex(clean), qty: null });
  };
  if (typeof raw === "string") {
    raw.split(/[|,،;]+/).forEach(parseToken);
  } else if (Array.isArray(raw)) {
    raw.forEach(entry => {
      if (!entry) return;
      if (typeof entry === "string") {
        parseToken(entry);
      } else if (typeof entry === "object") {
        const name = String(entry.name || entry.color || "").trim();
        if (!name) return;
        const rawHex = String(entry.hex || entry.color_hex || "").trim();
        entries.push({
          name,
          hex: /^#[0-9a-fA-F]{6}$/.test(rawHex) ? rawHex : guessColorHex(name),
          qty: parseOptionalQty(entry.qty)
        });
      }
    });
  }
  const seen = new Set();
  const out = [];
  for (const e of entries) {
    const k = e.name.toLowerCase();
    if (!e.name || seen.has(k)) continue;
    seen.add(k);
    out.push({ name: e.name, hex: e.hex, qty: e.qty });
  }
  return out;
}

export function serializeColorList(colors = []) {
  return normalizeColorList(colors)
    .map(c => `${c.name}:${c.hex}${c.qty !== null && c.qty !== undefined ? `=${c.qty}` : ""}`)
    .join(" | ");
}

export function sumColorStock(colors = []) {
  const list = normalizeColorList(colors);
  const trackedList = list.filter(c => c.qty !== null && c.qty !== undefined);
  const total = trackedList.reduce((acc, c) => acc + c.qty, 0);
  return {
    tracked: trackedList.length > 0,
    total,
    trackedCount: trackedList.length,
    allTracked: list.length > 0 && trackedList.length === list.length,
    breakdown: trackedList.map(c => `${c.name}:${c.qty}`).join(" • ")
  };
}

export function getSizeColors(sizeObj) {
  const attrs = (sizeObj && sizeObj.attributes && typeof sizeObj.attributes === "object") ? sizeObj.attributes : {};
  if (Array.isArray(attrs.colors) && attrs.colors.length > 0) {
    return normalizeColorList(attrs.colors);
  }
  const legacyName = String(attrs.color || "").trim();
  if (!legacyName) return [];
  const rawHex = String(attrs.color_hex || "").trim();
  return normalizeColorList([{ name: legacyName, hex: rawHex || guessColorHex(legacyName) }]);
}

export function getItemColors(item) {
  return normalizeColorList(item?.colors || []);
}

export function getSizeColorInfo(sizeObj) {
  const colors = getSizeColors(sizeObj);
  const first = colors[0] || null;
  return {
    color: first ? first.name : "",
    colorHex: first ? first.hex : "",
    hasColor: colors.length > 0,
    colors
  };
}

export function extractDistinctColors(sizes = []) {
  const seen = new Set();
  const out = [];
  for (const sz of (Array.isArray(sizes) ? sizes : [])) {
    if (!sz || sz.is_active === false) continue;
    for (const c of getSizeColors(sz)) {
      const key = c.name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ color: c.name, colorHex: c.hex || "#64748b" });
    }
  }
  return out;
}

export function formatSizeWithColor(sizeLabel, color) {
  const base = String(sizeLabel || "").trim();
  const clr = String(color || "").trim();
  if (!clr) return base;
  if (!base) return clr;
  if (base.toLowerCase().includes(clr.toLowerCase())) return base;
  return `${base} — ${clr}`;
}

function hasQtyValue(val) {
  return val !== null && val !== undefined && val !== "" && !Number.isNaN(Number(val));
}

function toSafeIntQty(val) {
  return Math.max(0, Math.floor(Number(val) || 0));
}

/**
 * Computes effective stock availability for an item (or a specific size row).
 */
export function getEffectiveStockInfo(item, rules = {}, sizeObj = null, colorName = "") {
  if (!rules?.enableInventory || !item) {
    return { tracked: false, qty: null, outOfStock: false, labelAr: "", labelEn: "" };
  }
  const cleanColor = String(colorName || "").trim().toLowerCase();
  const mkInfo = (qty, forceOut = null) => {
    const q = toSafeIntQty(qty);
    const out = forceOut !== null ? Boolean(forceOut) : q <= 0;
    return {
      tracked: true,
      qty: q,
      outOfStock: out,
      labelAr: out ? "نفدت الكمية" : `متوفر: ${q}`,
      labelEn: out ? "Out of stock" : `In stock: ${q}`
    };
  };

  const sizes = Array.isArray(item.sizes) ? item.sizes : [];
  if (rules.enableSizeInventory && item.pricing_type === "sizes" && sizes.length > 0) {
    if (sizeObj) {
      const szColors = getSizeColors(sizeObj);
      if (cleanColor && szColors.length > 0) {
        const hitClr = szColors.find(c => c.name.toLowerCase() === cleanColor);
        if (hitClr && hitClr.qty !== null && hitClr.qty !== undefined) {
          return mkInfo(hitClr.qty);
        }
      }
      const clrSum = sumColorStock(szColors);
      if (!cleanColor && clrSum.tracked) {
        return mkInfo(clrSum.total, clrSum.allTracked && clrSum.total <= 0);
      }
      if (!hasQtyValue(sizeObj.stock_qty)) {
        return { tracked: false, qty: null, outOfStock: false, labelAr: "", labelEn: "" };
      }
      return mkInfo(sizeObj.stock_qty);
    }

    const sizeEntries = sizes.filter(Boolean).map(s => {
      const cSum = sumColorStock(getSizeColors(s));
      if (cSum.tracked) return { tracked: true, qty: cSum.total, allZero: cSum.allTracked && cSum.total <= 0 };
      if (hasQtyValue(s.stock_qty)) {
        const q = toSafeIntQty(s.stock_qty);
        return { tracked: true, qty: q, allZero: q <= 0 };
      }
      return { tracked: false, qty: 0, allZero: false };
    });
    const trackedSizes = sizeEntries.filter(e => e.tracked);
    if (trackedSizes.length > 0) {
      const totalQty = trackedSizes.reduce((acc, e) => acc + e.qty, 0);
      const allTracked = trackedSizes.length === sizes.length;
      const outOfStock = allTracked && trackedSizes.every(e => e.allZero);
      return mkInfo(totalQty, outOfStock);
    }
  }

  // Non-sized item per-color stock check
  const itemColors = getItemColors(item);
  if (cleanColor && itemColors.length > 0) {
    const hitClr = itemColors.find(c => c.name.toLowerCase() === cleanColor);
    if (hitClr && hitClr.qty !== null && hitClr.qty !== undefined) {
      return mkInfo(hitClr.qty);
    }
  }
  const itemClrSum = sumColorStock(itemColors);
  if (!cleanColor && itemClrSum.tracked) {
    return mkInfo(itemClrSum.total, itemClrSum.allTracked && itemClrSum.total <= 0);
  }

  if (item.track_stock || hasQtyValue(item.stock_qty)) {
    return mkInfo(item.stock_qty);
  }

  return { tracked: false, qty: null, outOfStock: false, labelAr: "", labelEn: "" };
}

/**
 * Formats a customizable Back-in-Stock WhatsApp message using placeholders.
 */
export function buildBackInStockMessage(
  template,
  {
    customerName = "",
    itemName = "",
    sizeName = "",
    placeName = "",
    price = "",
    currency = "ج.م",
    qty = ""
  } = {}
) {
  const tpl = String(template || "").trim() || DEFAULT_BACK_IN_STOCK_TEMPLATE;
  const sizeSuffix = sizeName ? ` (${sizeName})` : "";
  const formattedPrice = price !== "" && price !== null && price !== undefined
    ? `${price} ${currency}`.trim()
    : "";
  return tpl
    .replace(/\{customer_name\}/g, customerName || "عميلنا العزيز")
    .replace(/\{item_name\}/g, itemName || "الصنف")
    .replace(/\{size_name\}/g, sizeSuffix)
    .replace(/\{place_name\}/g, placeName || "المتجر")
    .replace(/\{price\}/g, formattedPrice)
    .replace(/\{qty\}/g, qty !== "" && qty !== null && qty !== undefined ? String(qty) : "");
}

/**
 * Builds a clean wa.me URL for 1-click WhatsApp restock notification.
 */
export function buildBackInStockWhatsAppUrl(phone, message) {
  let digits = String(phone || "").replace(/[^0-9]/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.length === 11 && digits.startsWith("01")) {
    digits = `2${digits}`;
  }
  if (digits.length < 8) return "";
  return `https://wa.me/${digits}?text=${encodeURIComponent(String(message || ""))}`;
}

/**
 * Pure stock decrement planner for a newly placed order.
 * Returns { itemUpdates: [{ id, stock_qty }], sizeUpdates: [{ id, item_id, stock_qty }] }.
 */
function extractLineColorName(line) {
  if (line?.color_name) return String(line.color_name).trim();
  const sn = String(line?.size_name || "").trim();
  const mPrefix = sn.match(/^(?:اللون|Color)\s*:\s*(.+)$/i);
  if (mPrefix) return mPrefix[1].trim();
  const mDash = sn.match(/\s+—\s+(.+)$/);
  if (mDash) return mDash[1].trim();
  return "";
}

export function computeStockDecrementPlan(items = [], orderLines = [], rules = {}) {
  if (!rules?.enableInventory || rules?.autoDecrementStockOnOrder === false) {
    return { itemUpdates: [], sizeUpdates: [] };
  }
  const itemList = Array.isArray(items) ? items : [];
  const lines = Array.isArray(orderLines) ? orderLines : [];
  if (!itemList.length || !lines.length) {
    return { itemUpdates: [], sizeUpdates: [] };
  }

  const itemDeltas = new Map();
  const itemColorDeltas = new Map();
  const sizeDeltas = new Map();
  const sizeColorDeltas = new Map();
  const itemMap = new Map(itemList.map(it => [it.id, it]));

  for (const line of lines) {
    if (!line?.item_id) continue;
    const item = itemMap.get(line.item_id);
    if (!item) continue;
    const qty = Math.max(1, Math.floor(Number(line.quantity || 1)));
    const sizes = Array.isArray(item.sizes) ? item.sizes : [];
    const lineColor = extractLineColorName(line);
    const lineColorLow = lineColor.toLowerCase();

    if (rules.enableSizeInventory && item.pricing_type === "sizes" && sizes.length > 0 && (line.size_id || line.size_name)) {
      const sz = sizes.find(s =>
        (line.size_id && s.id === line.size_id) ||
        (line.size_name && (String(s.name_ar || "").trim() === String(line.size_name).trim() || String(line.size_name).trim().startsWith(`${String(s.name_ar || "").trim()} —`)))
      );
      if (sz) {
        const szColors = getSizeColors(sz);
        const hitClr = lineColorLow ? szColors.find(c => c.name.toLowerCase() === lineColorLow && c.qty !== null && c.qty !== undefined) : null;
        if (hitClr) {
          const sk = `${item.id}::${sz.id || sz.name_ar}`;
          if (!sizeColorDeltas.has(sk)) sizeColorDeltas.set(sk, { item, sz, map: new Map() });
          const entry = sizeColorDeltas.get(sk);
          entry.map.set(hitClr.name.toLowerCase(), (entry.map.get(hitClr.name.toLowerCase()) || 0) + qty);
          continue;
        }
        if (hasQtyValue(sz.stock_qty)) {
          const key = `${item.id}::${sz.id || sz.name_ar}`;
          const prev = sizeDeltas.get(key) || { item, sz, delta: 0 };
          prev.delta += qty;
          sizeDeltas.set(key, prev);
          continue;
        }
      }
    }

    const itemColors = getItemColors(item);
    const hitItemClr = lineColorLow ? itemColors.find(c => c.name.toLowerCase() === lineColorLow && c.qty !== null && c.qty !== undefined) : null;
    if (hitItemClr) {
      if (!itemColorDeltas.has(item.id)) itemColorDeltas.set(item.id, new Map());
      const cm = itemColorDeltas.get(item.id);
      cm.set(hitItemClr.name.toLowerCase(), (cm.get(hitItemClr.name.toLowerCase()) || 0) + qty);
      continue;
    }

    if (item.track_stock || hasQtyValue(item.stock_qty)) {
      itemDeltas.set(item.id, (itemDeltas.get(item.id) || 0) + qty);
    }
  }

  const itemUpdates = [];
  const handledItemIds = new Set();
  itemColorDeltas.forEach((clrDeltaMap, id) => {
    const item = itemMap.get(id);
    if (!item) return;
    handledItemIds.add(id);
    const nextColors = getItemColors(item).map(c => {
      const d = clrDeltaMap.get(c.name.toLowerCase()) || 0;
      if (d > 0 && c.qty !== null && c.qty !== undefined) {
        return { ...c, qty: Math.max(0, c.qty - d) };
      }
      return { ...c };
    });
    const extraDelta = itemDeltas.get(id) || 0;
    const sum = sumColorStock(nextColors);
    const nextStockQty = sum.tracked ? Math.max(0, sum.total - extraDelta) : Math.max(0, toSafeIntQty(item.stock_qty) - extraDelta);
    itemUpdates.push({ id, stock_qty: nextStockQty, nextColors });
  });

  itemDeltas.forEach((delta, id) => {
    if (handledItemIds.has(id)) return;
    const item = itemMap.get(id);
    if (!item) return;
    const prev = toSafeIntQty(item.stock_qty);
    itemUpdates.push({ id, stock_qty: Math.max(0, prev - delta) });
  });

  const sizeUpdates = [];
  const handledSizeIds = new Set();
  sizeColorDeltas.forEach(({ item, sz, map }, key) => {
    if (!sz?.id) return;
    handledSizeIds.add(key);
    const nextColors = getSizeColors(sz).map(c => {
      const d = map.get(c.name.toLowerCase()) || 0;
      if (d > 0 && c.qty !== null && c.qty !== undefined) {
        return { ...c, qty: Math.max(0, c.qty - d) };
      }
      return { ...c };
    });
    const sum = sumColorStock(nextColors);
    const extraDelta = sizeDeltas.get(key)?.delta || 0;
    const nextStockQty = sum.tracked ? Math.max(0, sum.total - extraDelta) : Math.max(0, toSafeIntQty(sz.stock_qty) - extraDelta);
    sizeUpdates.push({
      id: sz.id,
      item_id: item.id,
      name_ar: sz.name_ar || "",
      stock_qty: nextStockQty,
      nextAttributes: {
        ...(sz.attributes || {}),
        color: nextColors[0]?.name || "",
        color_hex: nextColors[0]?.hex || "",
        colors: nextColors
      }
    });
  });

  sizeDeltas.forEach(({ item, sz, delta }, key) => {
    if (!sz?.id || handledSizeIds.has(key)) return;
    const prev = toSafeIntQty(sz.stock_qty);
    sizeUpdates.push({ id: sz.id, item_id: item.id, name_ar: sz.name_ar || "", stock_qty: Math.max(0, prev - delta) });
  });

  return { itemUpdates, sizeUpdates };
}
