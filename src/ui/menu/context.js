/**
 * BederPOS 2027 — Shared Menu & Standalone Place Hub Context.
 * Allows index.html and manage.html to share the exact same store, i18n helpers & toast stack.
 */
import { createStore } from "../../core/store.js";
import { t, formatCurrency } from "../../core/i18n.js";

export const IMG_FALLBACK =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><rect width="120" height="120" fill="#1e293b"/><text x="50%" y="55%" font-size="36" text-anchor="middle" fill="#f97316">🍽️</text></svg>`
  );

export function esc(str) {
  return String(str ?? "").replace(/[&<>"']/g, ch => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[ch]));
}

const recentToasts = new Map();
export function showToast(message, type = "info", duration = 3500) {
  const key = `${type}::${message}`;
  const now = Date.now();
  if (now - (recentToasts.get(key) || 0) < 1600) return;
  recentToasts.set(key, now);
  const stack = document.getElementById("toastStack");
  if (!stack) return;
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = message;
  stack.appendChild(el);
  setTimeout(() => el.remove(), duration);
}

export const store = createStore({
  lang: "ar",
  place: null,
  settings: null,
  categories: [],
  items: [],
  deliveryZones: [],
  coupons: [],
  activeCategoryId: "all",
  activeQuickFilter: "all",
  searchQuery: "",
  cart: [],
  orderType: "delivery",
  paymentMethod: "نقداً عند الاستلام",
  appliedCoupon: null,
  scannedTableNumber: "",
  addonTargetOrder: null
});

export function getCurrency() {
  const st = store.getState();
  return formatCurrency(st.place, st.lang);
}

export function getLabel(key) {
  const st = store.getState();
  return t(st.lang, key, st.settings?.custom_labels || {});
}

export function isPlaceOpen(place) {
  const s = place?.schedule;
  if (!s) return true;
  const h = new Date().getHours();
  const openH = Number(s.openHour ?? 11);
  const closeH = Number(s.closeHour ?? 1);
  if (s.isOvernight) return h >= openH || h < closeH;
  return h >= openH && h < closeH;
}

export const VALID_THEMES = Object.freeze([
  "charcoal-grill",
  "sakura-light",
  "emerald-clean",
  "midnight-tech",
  "espresso-cafe",
  "royal-boutique",
  "sunset-pop",
  "minimal-nordic"
]);

export function resolveThemeId(themeId) {
  const id = String(themeId || "").trim();
  if (VALID_THEMES.includes(id)) return id;
  if (id.includes("sakura") || id.includes("light")) return "sakura-light";
  if (id.includes("emerald")) return "emerald-clean";
  return "charcoal-grill";
}

export function getMyOrdersMode(settings) {
  const rules = settings?.order_rules || {};
  if (rules.myOrdersMode === "disabled" || rules.showMyOrdersBtn === false) return "disabled";
  if (rules.myOrdersMode === "after_order") return "after_order";
  return "always";
}

export function applyActiveTheme(settings) {
  const resolved = resolveThemeId(settings?.theme?.activeThemeId);
  document.documentElement.setAttribute("data-theme", resolved);
  try { localStorage.setItem("bederpos_2027_last_theme", resolved); } catch (e) {}
}

let refreshHook = null;
export function registerRefreshHook(fn) {
  refreshHook = fn;
}

export function applyBundleToStore(bundle) {
  if (!bundle?.place) return null;
  const { place, settings, categories = [], items = [], deliveryZones = [], coupons = [] } = bundle;
  store.batch(() => {
    store.setState({ place, settings, categories, items, deliveryZones, coupons });
  });
  applyActiveTheme(settings);
  if (refreshHook) refreshHook();
  return bundle;
}

export async function refreshDatabaseState(repo, { preloadedPlace = null, useBootBundle = true, placeSlug = "", explicitSlug = false } = {}) {
  if (!preloadedPlace && useBootBundle && typeof repo.loadBootBundle === "function") {
    const bundle = await repo.loadBootBundle({ fastPlaces: true, placeSlug, explicitSlug });
    if (!bundle) return null;
    if (bundle.notFound) return bundle;
    return applyBundleToStore(bundle);
  }
  let place = preloadedPlace;
  if (!place) {
    const places = await repo.places.list();
    place = places[0] || null;
  }
  if (!place) return null;
  const [settings, categories, items, deliveryZones, coupons] = await Promise.all([
    repo.settings.get(place.id),
    repo.categories.list(place.id),
    repo.items.list(place.id, { includeChildren: true }),
    repo.deliveryZones.list(place.id),
    repo.coupons.list(place.id)
  ]);
  return applyBundleToStore({ place, settings, categories, items, deliveryZones, coupons });
}

export async function mirrorCatalogToLocalCache(localRepo, snapshotData) {
  if (!localRepo || !snapshotData?.place) return;
  try {
    const { place, settings, categories = [], items = [], deliveryZones = [], coupons = [] } = snapshotData;
    const itemSizes = [];
    const itemAddons = [];
    const cleanItems = items.map(it => {
      if (Array.isArray(it.sizes)) it.sizes.forEach(s => itemSizes.push(s));
      if (Array.isArray(it.addons)) it.addons.forEach(a => itemAddons.push(a));
      const { sizes, addons, ...rest } = it;
      return rest;
    });
    await localRepo.importSeedSnapshot({
      places: [place],
      settings: settings ? [settings] : [],
      categories,
      items: cleanItems,
      item_sizes: itemSizes,
      item_addons: itemAddons,
      delivery_zones: deliveryZones,
      coupons
    });
  } catch (e) {
    console.warn("[CacheMirror] Failed to mirror catalog locally:", e?.message || e);
  }
}
