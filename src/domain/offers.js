/**
 * BederPOS 2027 — Unified Chronological Offers & Bundles Registry (pure module).
 * Tracks discount offers (item/category) and bundle packages in activation order
 * so store owners can expand any offer to inspect, add/remove items, or delete it wholly.
 */

export function createDiscountOfferRecord({
  name = "",
  discountType = "percent",
  discountValue = 0,
  itemIds = [],
  createdAt = new Date().toISOString()
} = {}) {
  const uniqueIds = Array.from(new Set((Array.isArray(itemIds) ? itemIds : []).filter(Boolean)));
  const cleanName = String(name || "").trim() || (
    discountType === "percent"
      ? `خصم ${discountValue}% على ${uniqueIds.length} صنف`
      : discountType === "fixed"
      ? `خصم ${discountValue} على ${uniqueIds.length} صنف`
      : `سعر عرض ${discountValue} (${uniqueIds.length} صنف)`
  );
  return {
    id: `off_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    kind: "discount",
    name: cleanName,
    discountType,
    discountValue: Number(discountValue || 0),
    itemIds: uniqueIds,
    createdAt
  };
}

export function createBundleOfferRecord({
  name = "",
  bundleItemId = "",
  bundleComponents = [],
  bundlePrice = 0,
  barcode = "",
  createdAt = new Date().toISOString()
} = {}) {
  return {
    id: `bnd_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    kind: "bundle",
    name: String(name || "").trim() || "عرض باكدج",
    bundleItemId,
    bundleComponents: Array.isArray(bundleComponents) ? bundleComponents.map(c => ({ ...c })) : [],
    bundlePrice: Number(bundlePrice || 0),
    barcode: String(barcode || ""),
    createdAt
  };
}

export function isItemDiscounted(it) {
  if (!it) return false;
  const orig = Number(it.original_price || 0);
  const cur = Number(it.pricing_type === "weight" ? (it.price_per_kg || it.price) : it.price);
  return orig > cur && cur > 0;
}

export function isBundleItem(it) {
  return Boolean(it && Array.isArray(it.tags) && it.tags.includes("bundle"));
}

/**
 * Reconciles persisted registry against live items and synthesizes legacy entries
 * for pre-existing discounted items or bundle packages so NOTHING is ever hidden.
 */
export function normalizeOffersRegistry(rawRegistry = [], items = []) {
  const list = Array.isArray(items) ? items : [];
  const itemById = new Map(list.map(i => [i.id, i]));
  const claimedDiscountItemIds = new Set();
  const claimedBundleItemIds = new Set();

  const normalized = [];
  for (const entry of (Array.isArray(rawRegistry) ? rawRegistry : [])) {
    if (!entry || typeof entry !== "object") continue;
    if (entry.kind === "bundle") {
      const bItem = itemById.get(entry.bundleItemId);
      if (!bItem) continue;
      claimedBundleItemIds.add(bItem.id);
      normalized.push({
        ...entry,
        name: bItem.name_ar || entry.name,
        bundlePrice: Number(bItem.price || entry.bundlePrice || 0),
        barcode: bItem.barcode || entry.barcode || "",
        bundleComponents: Array.isArray(entry.bundleComponents) ? entry.bundleComponents : []
      });
    } else if (entry.kind === "discount") {
      const validIds = (Array.isArray(entry.itemIds) ? entry.itemIds : []).filter(id => {
        const it = itemById.get(id);
        return it && !isBundleItem(it) && isItemDiscounted(it);
      });
      if (!validIds.length) continue;
      validIds.forEach(id => claimedDiscountItemIds.add(id));
      normalized.push({
        ...entry,
        itemIds: validIds
      });
    }
  }

  // Legacy bundles not yet in registry
  list.filter(it => isBundleItem(it) && !claimedBundleItemIds.has(it.id)).forEach(b => {
    normalized.push({
      id: `legacy_bnd_${b.id}`,
      kind: "bundle",
      name: b.name_ar || "عرض باكدج",
      bundleItemId: b.id,
      bundleComponents: [],
      bundlePrice: Number(b.price || 0),
      barcode: b.barcode || "",
      createdAt: b.created_at || b.updated_at || "2026-01-01T00:00:00.000Z",
      isLegacy: true
    });
  });

  // Legacy discounted items not yet grouped under a registered discount offer
  const legacyDiscItems = list.filter(it => !isBundleItem(it) && isItemDiscounted(it) && !claimedDiscountItemIds.has(it.id));
  if (legacyDiscItems.length) {
    normalized.push({
      id: "legacy_disc_group",
      kind: "discount",
      name: `خصومات أصناف حالية (${legacyDiscItems.length})`,
      discountType: "percent",
      discountValue: 10,
      itemIds: legacyDiscItems.map(i => i.id),
      createdAt: "2026-01-01T00:00:00.000Z",
      isLegacy: true
    });
  }

  return normalized.sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
}
