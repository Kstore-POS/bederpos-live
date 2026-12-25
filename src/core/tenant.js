/**
 * BederPOS 2027 — Multi-Tenant Isolation & Desktop POS Integration Core.
 * Isolates storage keys, BroadcastChannel alerts, session locks, and URL routing per place slug.
 */

export function normalizePlaceSlug(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/[^a-z0-9\u0600-\u06FF-]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

export function resolveRequestedPlaceSlug({
  search = typeof window !== "undefined" ? window.location.search : "",
  cloudCfg = null
} = {}) {
  try {
    const params = new URLSearchParams(search || "");
    const rawParam = params.get("place") || params.get("tenant") || "";
    const fromUrl = normalizePlaceSlug(rawParam);
    if (fromUrl) return { slug: fromUrl, explicit: true, source: "url" };
  } catch (e) {}

  const fromCfg = normalizePlaceSlug(cloudCfg?.placeSlug || "");
  if (fromCfg) return { slug: fromCfg, explicit: true, source: "config" };

  return { slug: "", explicit: false, source: "default" };
}

export function scopedKey(slug, key) {
  const s = normalizePlaceSlug(slug) || "default";
  return `bp27:${s}:${String(key || "").trim()}`;
}

export function readScopedStorage(storage, slug, key, legacyKey = "") {
  if (!storage || typeof storage.getItem !== "function") return null;
  const s = normalizePlaceSlug(slug) || "default";
  try {
    const scopedVal = storage.getItem(scopedKey(s, key));
    if (scopedVal !== null) return scopedVal;
    if (legacyKey && s === "default") {
      return storage.getItem(legacyKey);
    }
  } catch (e) {}
  return null;
}

export function writeScopedStorage(storage, slug, key, value, _legacyKey = "") {
  if (!storage || typeof storage.setItem !== "function") return;
  const s = normalizePlaceSlug(slug) || "default";
  try {
    storage.setItem(scopedKey(s, key), value);
    // Security & isolation: intentionally do NOT write back to legacy un-scoped global keys.
  } catch (e) {}
}

export function removeScopedStorage(storage, slug, key, legacyKey = "") {
  if (!storage || typeof storage.removeItem !== "function") return;
  const s = normalizePlaceSlug(slug) || "default";
  try {
    storage.removeItem(scopedKey(s, key));
    if (legacyKey && s === "default") {
      storage.removeItem(legacyKey);
    }
  } catch (e) {}
}

/**
 * One-time safe migration of legacy cart keys into the real tenant slug namespace.
 */
export function migrateLegacyCartOnce(slug, storage = null) {
  const st = storage || (typeof localStorage !== "undefined" ? localStorage : null);
  const s = normalizePlaceSlug(slug);
  if (!st || !s || s === "default") return false;
  try {
    const targetKey = scopedKey(s, "cart");
    const existing = st.getItem(targetKey);
    if (existing && existing !== "[]") return false;
    const defaultCart = st.getItem(scopedKey("default", "cart"));
    const legacyCart = st.getItem("bederpos_2027_cart");
    const candidate = (defaultCart && defaultCart !== "[]") ? defaultCart : ((legacyCart && legacyCart !== "[]") ? legacyCart : "");
    if (!candidate) return false;
    st.setItem(targetKey, candidate);
    if (legacyCart) st.removeItem("bederpos_2027_cart");
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * Per-tenant customer tracking token so "My Orders" only shows this customer's own orders.
 */
export function getOrCreateClientToken(slug, storage = null) {
  const st = storage || (typeof localStorage !== "undefined" ? localStorage : null);
  const key = scopedKey(slug, "client_token");
  if (st) {
    try {
      const existing = st.getItem(key);
      if (existing && existing.length >= 12) return existing;
    } catch (e) {}
  }
  const alphabet = "abcdefghjkmnpqrstuvwxyz0123456789";
  let token = "ct_";
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const bytes = new Uint8Array(20);
    crypto.getRandomValues(bytes);
    for (let i = 0; i < bytes.length; i++) token += alphabet[bytes[i] % alphabet.length];
  } else {
    for (let i = 0; i < 20; i++) token += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  if (st) {
    try { st.setItem(key, token); } catch (e) {}
  }
  return token;
}

export function getOrderChannelName(slug) {
  const s = normalizePlaceSlug(slug) || "default";
  return `bp27_orders_${s}`;
}

export function buildTenantUrl(pageFile, slug, baseHref = "") {
  const cleanPage = String(pageFile || "./index.html").split("?")[0];
  const s = normalizePlaceSlug(slug);
  const query = s ? `?place=${encodeURIComponent(s)}` : "";
  if (baseHref) {
    try {
      const u = new URL(cleanPage, baseHref);
      if (s) u.searchParams.set("place", s);
      return u.toString();
    } catch (e) {}
  }
  return `${cleanPage}${query}`;
}

export function generatePosApiKey() {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  let token = "";
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    for (let i = 0; i < bytes.length; i++) token += alphabet[bytes[i] % alphabet.length];
  } else {
    for (let i = 0; i < 24; i++) token += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return `bp_pos_${token}`;
}
