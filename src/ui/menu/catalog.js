/**
 * BederPOS 2027 — Menu Catalog & Unified Item Picker (unit / sizes / weight).
 * - Single-unit items: clicking `+` adds directly to cart; clicking the card opens details.
 * - Weight items: single weight input (NO duplicate quantity box) with +/- steppers and
 *   cumulative repeated-tap preset selection.
 * - Full AR/EN i18n support.
 */
import { store, esc, getCurrency, getLabel, showToast, IMG_FALLBACK } from "./context.js";
import { translateWeightLabel, translateSizeOrTerm, translateCategoryName, getDefaultShowPrepTime, isFoodDomain } from "../../core/i18n.js";
import { getDiscountMeta, calculateItemLinePrice, formatCleanPrice } from "../../domain/pricing.js";
import { getEffectiveStockInfo, getSizeColorInfo, getSizeColors, getItemColors, extractDistinctColors, formatSizeWithColor } from "../../domain/inventory-stock.js";
import { normalizeItemOptionGroups, hasRequiredOptionGroups, getOptionGroupHint, validateOptionGroupSelections } from "../../domain/option-groups.js";
import { getItemGalleryImages } from "../../core/supabase-storage.js";
import { getOrCreateClientToken, scopedKey } from "../../core/tenant.js";
import { addItemToCart } from "./cart.js";

let repoRef = null;
let pickerState = { item: null, sizeIdx: 0, weightKg: 0.5, qty: 1, lastPresetWeight: null, optionGroups: [], gallery: [], galleryIdx: 0, selectedColor: "", selectedItemColor: "" };
let lightboxState = { images: [], idx: 0, caption: "" };
let waitlistTarget = { item: null, sizeObj: null };
let catalogSortMode = "default";
let catalogInStockOnly = false;

function renderLightboxView() {
  const lb = document.getElementById("imgLightboxBackdrop");
  const lbImg = document.getElementById("imgLightboxImg");
  const lbCap = document.getElementById("imgLightboxCaption");
  const lbCounter = document.getElementById("imgLightboxCounter");
  const prevBtn = document.getElementById("imgLightboxPrevBtn");
  const nextBtn = document.getElementById("imgLightboxNextBtn");
  if (!lb || !lbImg || !lightboxState.images.length) return;
  const total = lightboxState.images.length;
  const safeIdx = ((lightboxState.idx % total) + total) % total;
  lightboxState.idx = safeIdx;
  lbImg.src = lightboxState.images[safeIdx];
  if (lbCap) lbCap.textContent = lightboxState.caption || "";
  if (lbCounter) {
    lbCounter.style.display = total > 1 ? "" : "none";
    lbCounter.textContent = `${safeIdx + 1} / ${total}`;
  }
  if (prevBtn) prevBtn.style.display = total > 1 ? "inline-flex" : "none";
  if (nextBtn) nextBtn.style.display = total > 1 ? "inline-flex" : "none";
  lb.classList.add("open");
}

export function resolveMenuCardLayout(place, uiConfig = {}) {
  const mode = String(uiConfig?.menuCardLayout || "auto");
  if (["restaurant_compact", "retail_showcase", "compact_list"].includes(mode)) return mode;
  return isFoodDomain(place?.business_domain) ? "restaurant_compact" : "retail_showcase";
}

function getActiveSizes(item) {
  return (Array.isArray(item?.sizes) ? item.sizes : []).filter(s => s && s.is_active !== false);
}

function getActiveAddons(item) {
  return (Array.isArray(item?.addons) ? item.addons : []).filter(a => a && a.is_active !== false);
}

function getItemTitle(item, lang) {
  return lang === "en" && item.name_en ? item.name_en : item.name_ar;
}

function getSizeLabel(sz, lang) {
  if (!sz) return "";
  if (lang === "en") return sz.name_en || translateSizeOrTerm(sz.name_ar || sz.name || "", "en");
  return sz.name_ar || sz.name || "";
}

function getQuickFilterLabel(qf, lang) {
  if (lang !== "en") return qf.name;
  if (qf.id === "all") return getLabel("all");
  if (qf.id === "__discounts__") return getLabel("discountsFilter");
  if (qf.name_en) return qf.name_en;
  if (qf.id === "bestseller") return getLabel("bestseller");
  if (qf.id === "spicy") return getLabel("spicy");
  if (qf.id === "family") return getLabel("family");
  if (qf.id === "new") return getLabel("newItems");
  return translateSizeOrTerm(qf.name, "en");
}

function roundWeight(val) {
  return Math.max(0.1, Math.round(Number(val || 0) * 1000) / 1000);
}

export function renderCatalog() {
  const st = store.getState();
  const { categories, items, activeCategoryId, activeQuickFilter, searchQuery, lang, settings } = st;
  const currency = getCurrency();

  // Auto «الخصومات» quick filter when ANY item has an active discount (#18)
  const hasAnyDiscount = items.some(it => {
    const p = it.pricing_type === "weight" ? Number(it.price_per_kg || it.price) : Number(it.price);
    return getDiscountMeta(p, it.original_price).hasDiscount;
  });
  let effectiveQuickFilter = activeQuickFilter;
  if (effectiveQuickFilter === "__discounts__" && !hasAnyDiscount) {
    effectiveQuickFilter = "all";
    store.setState({ activeQuickFilter: "all" });
  }

  // Quick filters
  const qfRow = document.getElementById("quickFiltersRow");
  if (qfRow) {
    const baseQfs = Array.isArray(settings?.quick_filters) && settings.quick_filters.length
      ? settings.quick_filters
      : [
          { id: "all", name: getLabel("all"), name_en: "All" },
          { id: "bestseller", name: getLabel("bestseller"), name_en: "Best Seller ⭐" },
          { id: "spicy", name: getLabel("spicy"), name_en: "Spicy 🌶️" },
          { id: "family", name: getLabel("family"), name_en: "Family" },
          { id: "new", name: getLabel("newItems"), name_en: "New ✨" }
        ];
    const qfs = hasAnyDiscount
      ? [
          baseQfs[0],
          { id: "__discounts__", name: getLabel("discountsFilter"), name_en: getLabel("discountsFilter") },
          ...baseQfs.slice(1).filter(q => q.id !== "__discounts__")
        ]
      : baseQfs;
    qfRow.innerHTML = qfs.map(q =>
      `<button type="button" class="chip-btn ${q.id === "__discounts__" ? "chip-discount" : ""} ${effectiveQuickFilter === q.id ? "active" : ""}" data-qf="${esc(q.id)}">${esc(getQuickFilterLabel(q, lang))}</button>`
    ).join("");
    qfRow.querySelectorAll("[data-qf]").forEach(btn => {
      btn.addEventListener("click", () => {
        store.setState({ activeQuickFilter: btn.dataset.qf });
        renderCatalog();
      });
    });
  }

  // Ordered categories (hide empty duplicate "جميع الأصناف" so it doesn't clutter alongside "الكل")
  const orderedCategories = [...categories]
    .sort((a, b) => Number(a.sort_order ?? 9999) - Number(b.sort_order ?? 9999))
    .filter(c => {
      const cnt = items.filter(i => i.category_id === c.id).length;
      if (cnt === 0 && String(c.name_ar || "").trim() === "جميع الأصناف") return false;
      return true;
    });

  // Categories UI: wrapped grid OR custom multi-column button dropdown (configured in Admin UI settings)
  const catContainer = document.getElementById("categoriesContainer");
  const catMode = settings?.ui_config?.categoriesDisplayMode || "grid";
  if (catContainer) {
    if (catMode === "dropdown") {
      const activeCat = activeCategoryId === "all"
        ? { name: getLabel("all"), cnt: items.length }
        : (() => {
            const hit = orderedCategories.find(c => c.id === activeCategoryId);
            return {
              name: hit ? translateCategoryName(hit, lang) : getLabel("all"),
              cnt: hit ? items.filter(i => i.category_id === hit.id).length : items.length
            };
          })();
      catContainer.innerHTML = `
        <div class="cat-custom-dd" id="catCustomDd">
          <button type="button" class="cat-dd-trigger" id="catDdTrigger" aria-expanded="false">
            <span>${esc(getLabel("categoriesDropdownLabel"))}</span>
            <span style="display:inline-flex; align-items:center; gap:6px;">
              <span class="cat-dd-trigger-active">${esc(activeCat.name)} (${activeCat.cnt})</span>
              <span aria-hidden="true">▾</span>
            </span>
          </button>
          <div class="cat-dd-panel" id="catDdPanel">
            <button type="button" class="cat-dd-btn ${activeCategoryId === "all" ? "active" : ""}" data-cat="all">
              <span>${esc(getLabel("all"))}</span>
              <span class="chip-count">${items.length}</span>
            </button>
            ${orderedCategories.map(c => {
              const cnt = items.filter(i => i.category_id === c.id).length;
              return `<button type="button" class="cat-dd-btn ${activeCategoryId === c.id ? "active" : ""}" data-cat="${esc(c.id)}">
                <span>${esc(translateCategoryName(c, lang))}</span>
                <span class="chip-count">${cnt}</span>
              </button>`;
            }).join("")}
          </div>
        </div>`;
      const trigger = catContainer.querySelector("#catDdTrigger");
      const panel = catContainer.querySelector("#catDdPanel");
      trigger?.addEventListener("click", (e) => {
        e.stopPropagation();
        const isOpen = panel?.classList.toggle("open");
        trigger.setAttribute("aria-expanded", String(Boolean(isOpen)));
      });
      catContainer.querySelectorAll("[data-cat]").forEach(btn => {
        btn.addEventListener("click", () => {
          panel?.classList.remove("open");
          store.setState({ activeCategoryId: btn.dataset.cat });
          renderCatalog();
        });
      });
    } else {
      const allChip = `<button type="button" class="chip-btn ${activeCategoryId === "all" ? "active" : ""}" data-cat="all">${esc(getLabel("all"))} <span class="chip-count">${items.length}</span></button>`;
      const catChips = orderedCategories.map(c => {
        const cnt = items.filter(i => i.category_id === c.id).length;
        return `<button type="button" class="chip-btn ${activeCategoryId === c.id ? "active" : ""}" data-cat="${esc(c.id)}">${esc(translateCategoryName(c, lang))} <span class="chip-count">${cnt}</span></button>`;
      }).join("");
      catContainer.innerHTML = `<div class="chips-row" id="categoriesRow">${allChip}${catChips}</div>`;
      catContainer.querySelectorAll("[data-cat]").forEach(btn => {
        btn.addEventListener("click", () => {
          store.setState({ activeCategoryId: btn.dataset.cat });
          renderCatalog();
        });
      });
    }
  }

  // Filter items
  const effectiveLayout = resolveMenuCardLayout(st.place, settings?.ui_config);
  const showDescOnCard = settings?.ui_config?.cardShowDesc !== false && effectiveLayout !== "compact_list";
  const desktopColsRaw = String(settings?.ui_config?.cardDesktopCols || "auto");
  const desktopColsClass = ["2", "3", "4"].includes(desktopColsRaw) ? `cols-${desktopColsRaw}` : "";

  const toolsBar = document.getElementById("catalogToolsBar");
  if (toolsBar) {
    const showTools = Boolean(settings?.order_rules?.enableInventory) || effectiveLayout !== "restaurant_compact";
    toolsBar.style.display = showTools ? "flex" : "none";
  }

  const q = String(searchQuery || "").trim().toLowerCase();
  const visibleItems = items.filter(it => {
    if (activeCategoryId !== "all" && it.category_id !== activeCategoryId) return false;
    if (effectiveQuickFilter === "__discounts__") {
      const p = it.pricing_type === "weight" ? Number(it.price_per_kg || it.price) : Number(it.price);
      if (!getDiscountMeta(p, it.original_price).hasDiscount) return false;
    } else if (effectiveQuickFilter !== "all" && !(Array.isArray(it.tags) && it.tags.includes(effectiveQuickFilter))) {
      return false;
    }
    if (catalogInStockOnly) {
      const si = getEffectiveStockInfo(it, settings?.order_rules);
      if (it.is_available === false || si.outOfStock) return false;
    }
    if (q) {
      const hay = `${it.name_ar} ${it.name_en} ${it.description} ${it.barcode}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (catalogSortMode === "price_asc" || catalogSortMode === "price_desc") {
    const priceOf = (it) => it.pricing_type === "weight" ? Number(it.price_per_kg || it.price) : Number(it.price);
    visibleItems.sort((a, b) => catalogSortMode === "price_asc" ? priceOf(a) - priceOf(b) : priceOf(b) - priceOf(a));
  }

  const host = document.getElementById("catalogHost");
  if (!host) return;
  if (!visibleItems.length) {
    host.innerHTML = `<div class="empty-state">${esc(getLabel("noMatchingItems"))}</div>`;
    return;
  }

  const groups = activeCategoryId === "all"
    ? orderedCategories
        .map(c => ({ cat: c, list: visibleItems.filter(i => i.category_id === c.id) }))
        .filter(g => g.list.length > 0)
    : [{ cat: orderedCategories.find(c => c.id === activeCategoryId) || categories.find(c => c.id === activeCategoryId) || { name_ar: "الأصناف", name_en: "Items", image_url: "" }, list: visibleItems }];

  host.innerHTML = groups.map(({ cat, list }) => `
    <section class="cat-section">
      <div class="cat-header">
        ${cat.image_url ? `<img class="cat-thumb" src="${esc(cat.image_url)}" alt="${esc(translateCategoryName(cat, lang))}" onerror="this.onerror=null;this.src='${IMG_FALLBACK}'">` : ""}
        <h2 class="cat-title">${esc(translateCategoryName(cat, lang))}</h2>
        <span class="cat-badge">${list.length}</span>
      </div>
      <div class="items-grid ${esc(`layout-${String(effectiveLayout).replace(/_/g, "-")}`)} ${esc(desktopColsClass)}">
        ${list.map(it => {
          const isWeight = it.pricing_type === "weight";
          const activeSizes = getActiveSizes(it);
          const isSizes = it.pricing_type === "sizes" && activeSizes.length > 0;
          const activePrice = isWeight ? Number(it.price_per_kg || it.price) : Number(it.price);
          const disc = getDiscountMeta(activePrice, it.original_price);
          const showDiscBadge = settings?.ui_config?.showDiscountBadge !== false;
          const discStyle = settings?.ui_config?.discountBadgeStyle || "ribbon";
          const discRibbonHtml = (disc.hasDiscount && showDiscBadge && discStyle === "ribbon")
            ? `<span class="disc-ribbon">-${disc.percent}%</span>` : "";
          const discInlineHtml = (disc.hasDiscount && showDiscBadge && discStyle === "pulse")
            ? `<span class="disc-pulse">🔥 ${esc(getLabel("discountPct"))} ${disc.percent}%</span>`
            : (disc.hasDiscount && showDiscBadge && discStyle === "savings")
            ? `<span class="disc-savings">🔥 ${esc(getLabel("discountPct"))} ${disc.percent}% • ${esc(getLabel("savedAmount"))} ${disc.savings.toFixed(0)} ${esc(currency)}</span>`
            : "";
          const stockInfo = getEffectiveStockInfo(it, settings?.order_rules);
          const isUnavailable = it.is_available === false || stockInfo.outOfStock;
          const stockBadgeHtml = stockInfo.tracked
            ? `<span class="mini-tag ${stockInfo.outOfStock ? "sale" : ""}">${esc(lang === "en" ? stockInfo.labelEn : stockInfo.labelAr)}</span>`
            : "";
          const sizeBadgeText = it.size_mode === "apparel"
            ? `${activeSizes.length} ${lang === "en" ? "sizes" : "مقاس"}`
            : `${activeSizes.length} ${esc(getLabel("sizesCount"))}`;
          const sizePreviewHtml = (effectiveLayout === "retail_showcase" && isSizes)
            ? `<div class="size-preview-pills">${activeSizes.slice(0, 6).map(s => `<span class="size-preview-pill">${esc(getSizeLabel(s, lang))}</span>`).join("")}</div>`
            : "";
          const galleryCnt = getItemGalleryImages(it).length;
          const galleryBadgeHtml = (effectiveLayout === "retail_showcase" && galleryCnt > 1)
            ? `<span class="mini-tag">📷 ${galleryCnt}</span>`
            : "";
          const cardColors = isSizes
            ? extractDistinctColors(activeSizes).map(c => ({ name: c.color, hex: c.colorHex }))
            : getItemColors(it);
          const colorDotsPreviewHtml = cardColors.length > 0
            ? `<div style="display:flex; align-items:center; gap:4px; flex-wrap:wrap; margin:2px 0;" title="${esc(cardColors.map(c => c.name).join("، "))}">${cardColors.slice(0, 6).map(c => `<span class="color-dot" style="background:${esc(c.hex)};"></span>`).join("")}${cardColors.length > 6 ? `<small style="font-size:0.68rem; color:var(--text-muted);">+${cardColors.length - 6}</small>` : ""}</div>`
            : "";
          const displayPrice = isWeight
            ? `${formatCleanPrice(activePrice)} ${currency}${getLabel("perKg")}`
            : `${isSizes ? `${getLabel("startsFrom")} ` : ""}${formatCleanPrice(activePrice)} ${currency}`;
          return `
            <article class="item-card ${disc.hasDiscount ? "has-discount" : ""} ${isUnavailable ? "sold-out" : ""}" data-item-id="${esc(it.id)}">
              ${discRibbonHtml}
              <img class="item-img" src="${esc(it.image_url || IMG_FALLBACK)}" alt="${esc(getItemTitle(it, lang))}" loading="lazy" onerror="this.onerror=null;this.src='${IMG_FALLBACK}'">
              <div class="item-body">
                <h3 class="item-name">${esc(getItemTitle(it, lang))}</h3>
                ${showDescOnCard && it.description ? `<p class="item-desc">${esc(it.description)}</p>` : ""}
                ${sizePreviewHtml}
                ${colorDotsPreviewHtml}
                <div class="item-tags">
                  ${isWeight ? `<span class="mini-tag weight">${esc(getLabel("byWeight"))}</span>` : ""}
                  ${isSizes ? `<span class="mini-tag sizes">${esc(sizeBadgeText)}</span>` : ""}
                  ${galleryBadgeHtml}
                  ${hasRequiredOptionGroups(it) ? `<span class="mini-tag">${esc(lang === "en" ? "Custom options" : "خيارات مطلوبة")}</span>` : ""}
                  ${discInlineHtml}
                  ${stockBadgeHtml}
                  ${it.is_available === false && !stockInfo.outOfStock ? `<span class="mini-tag sale">${esc(getLabel("soldOut"))}</span>` : ""}
                </div>
                <div class="item-price-row">
                  <div>
                    <span class="price-val">${esc(displayPrice)}</span>
                    ${disc.hasDiscount ? `<span class="price-old">${disc.originalPrice}</span>` : ""}
                  </div>
                  ${stockInfo.outOfStock
                    ? `<button type="button" class="add-circle" data-waitlist-add="${esc(it.id)}" title="نبّهني عند التوفر" aria-label="Notify me">🔔</button>`
                    : `<button type="button" class="add-circle" data-quick-add="${esc(it.id)}" ${it.is_available === false ? "disabled" : ""} aria-label="Add">+</button>`}
                </div>
              </div>
            </article>`;
        }).join("")}
      </div>
    </section>
  `).join("");

  // Clicking card always opens details / picker (or waitlist when out of stock!)
  host.querySelectorAll("[data-item-id]").forEach(card => {
    card.addEventListener("click", () => {
      const item = items.find(i => i.id === card.dataset.itemId);
      if (!item) return;
      const stockInfo = getEffectiveStockInfo(item, settings?.order_rules);
      if (stockInfo.outOfStock) { openWaitlistModal(item, null); return; }
      if (item.is_available !== false) openItemPicker(item);
    });
  });

  // Notify-me bell button on out-of-stock cards
  host.querySelectorAll("[data-waitlist-add]").forEach(btn => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const item = items.find(i => i.id === btn.dataset.waitlistAdd);
      if (item) openWaitlistModal(item, null);
    });
  });

  // Clicking `+`: unit items add straight to cart; sizes/weight open picker
  host.querySelectorAll("[data-quick-add]").forEach(btn => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const item = items.find(i => i.id === btn.dataset.quickAdd);
      if (!item || item.is_available === false) return;
      const stockInfo = getEffectiveStockInfo(item, settings?.order_rules);
      if (stockInfo.outOfStock) { openWaitlistModal(item, null); return; }
      const isWeight = item.pricing_type === "weight";
      const isSizes = item.pricing_type === "sizes" && Array.isArray(item.sizes) && item.sizes.length > 0;
      if (isWeight || isSizes || hasRequiredOptionGroups(item) || getItemColors(item).length > 0) {
        openItemPicker(item);
        return;
      }
      const discQuick = getDiscountMeta(Number(item.price), item.original_price);
      addItemToCart({
        item_id: item.id,
        item_name: item.name_ar,
        item_name_en: item.name_en || "",
        item_barcode: item.barcode || "",
        pos_code: item.pos_code || "",
        size_id: "",
        size_name: "",
        size_name_en: "",
        weight_kg: null,
        addons: [],
        item_note: "",
        unit_price: Number(item.price),
        original_price: Number(item.original_price || 0),
        has_item_discount: discQuick.hasDiscount,
        max_stock: stockInfo.tracked ? stockInfo.qty : null,
        quantity: 1
      });
    });
  });
}

function updatePickerLiveTotal() {
  const { item, sizeIdx, weightKg, qty } = pickerState;
  if (!item) return;
  const currency = getCurrency();
  const addons = Array.from(document.querySelectorAll(".picker-addon-cb:checked")).map(cb => ({
    name: cb.dataset.name,
    price: Number(cb.dataset.price || 0)
  }));
  const line = item.pricing_type === "weight"
    ? calculateItemLinePrice({ weightKg, pricePerKg: item.price_per_kg || item.price, addons, quantity: 1 })
    : item.pricing_type === "sizes" && item.sizes?.length
    ? calculateItemLinePrice({ unitPrice: item.sizes[sizeIdx]?.price || item.price, addons, quantity: qty })
    : calculateItemLinePrice({ unitPrice: item.price, addons, quantity: qty });
  const totalEl = document.getElementById("pickerTotalPrice");
  if (totalEl) totalEl.textContent = `${line.lineTotal.toFixed(2)} ${currency}`;
}

export function openItemPicker(item) {
  const backdrop = document.getElementById("itemPickerBackdrop");
  const titleEl = document.getElementById("pickerTitle");
  const bodyEl = document.getElementById("pickerBody");
  if (!backdrop || !bodyEl) return;

  const lang = store.getState().lang;
  const currency = getCurrency();
  const isWeight = item.pricing_type === "weight";
  const activeSizes = getActiveSizes(item);
  const activeAddons = getActiveAddons(item);
  const optionGroups = normalizeItemOptionGroups({ ...item, addons: activeAddons });
  const isSizes = item.pricing_type === "sizes" && activeSizes.length > 0;
  const defaultWeight = Number(item.default_weight || 0.5);
  const weightStep = Number(item.weight_step || 0.25);

  const rules = store.getState().settings?.order_rules || {};
  let firstAvailIdx = 0;
  if (isSizes) {
    const idx = activeSizes.findIndex(sz => !getEffectiveStockInfo(item, rules, sz).outOfStock);
    if (idx >= 0) firstAvailIdx = idx;
  }

  const galleryImages = getItemGalleryImages(item);
  const itemColors = !isSizes ? getItemColors(item) : [];
  const firstAvailItemColor = itemColors.find(c => !getEffectiveStockInfo(item, rules, null, c.name).outOfStock) || itemColors[0] || null;
  pickerState = {
    item: { ...item, sizes: activeSizes, addons: activeAddons },
    sizeIdx: firstAvailIdx,
    weightKg: defaultWeight,
    qty: 1,
    lastPresetWeight: null,
    optionGroups,
    gallery: galleryImages.length ? galleryImages : [IMG_FALLBACK],
    galleryIdx: 0,
    selectedColor: "",
    selectedItemColor: firstAvailItemColor?.name || ""
  };
  if (titleEl) titleEl.textContent = getItemTitle(item, lang);

  const instantSizeAdd = Boolean(rules.instantAddOnSizeClick);
  const isApparel = item.size_mode === "apparel";
  const chooseSizeText = isApparel
    ? (lang === "en" ? "Choose Size:" : "اختر المقاس:")
    : getLabel("chooseSize");
  const distinctColors = isSizes ? extractDistinctColors(activeSizes) : [];
  const colorsBarHtml = distinctColors.length > 0
    ? `<div class="color-swatches-bar" id="pickerColorSwatches">
        <button type="button" class="color-swatch-btn active" data-clr="">${lang === "en" ? "All Colors" : "كل الألوان"}</button>
        ${distinctColors.map(c => `<button type="button" class="color-swatch-btn" data-clr="${esc(c.color)}"><span class="color-dot" style="background:${esc(c.colorHex)};"></span>${esc(c.color)}</button>`).join("")}
      </div>`
    : "";
  const itemColorsPickerHtml = (!isSizes && itemColors.length > 0)
    ? `<div style="margin-bottom:8px;">
        <label class="field-label">${lang === "en" ? "Choose Color:" : "🎨 اختر اللون:"}</label>
        <div class="color-swatches-bar" id="pickerItemColorsBar">
          ${itemColors.map(c => {
            const cSt = getEffectiveStockInfo(item, rules, null, c.name);
            const showQty = rules.enableInventory && c.qty !== null && c.qty !== undefined;
            const qtyTag = showQty ? ` <small style="opacity:0.85;">(${cSt.outOfStock ? "نفد 🔔" : c.qty})</small>` : "";
            const isAct = c.name.toLowerCase() === (pickerState.selectedItemColor || "").toLowerCase();
            return `<button type="button" class="color-swatch-btn ${isAct ? "active" : ""} ${cSt.outOfStock ? "sold-out" : ""}" data-iclr="${esc(c.name)}" data-iclr-oos="${cSt.outOfStock ? "1" : "0"}"><span class="color-dot" style="background:${esc(c.hex)};"></span>${esc(c.name)}${qtyTag}</button>`;
          }).join("")}
        </div>
      </div>`
    : "";
  let modeHtml = itemColorsPickerHtml;
  if (isSizes) {
    modeHtml = `
      <label class="field-label">${esc(chooseSizeText)}</label>
      ${colorsBarHtml}
      ${instantSizeAdd ? `<div class="instant-size-hint" id="instantSizeHint">${esc(getLabel("instantSizeHint"))}</div>` : ""}
      <div class="option-grid" id="pickerSizesGrid">
        ${activeSizes.map((sz, i) => {
          const szDisc = getDiscountMeta(sz.price, sz.original_price);
          const szStock = getEffectiveStockInfo(item, rules, sz);
          const szColors = getSizeColors(sz);
          const szClrAttr = szColors.map(c => c.name.toLowerCase()).join(",");
          const colorRow = szColors.length > 0
            ? `<div style="display:inline-flex; align-items:center; justify-content:center; flex-wrap:wrap; gap:3px; font-size:0.7rem; margin-top:2px; color:var(--text-secondary);">${szColors.slice(0, 4).map(c => `<span class="color-dot" style="width:10px; height:10px; background:${esc(c.hex)};" title="${esc(c.name)}"></span>`).join("")}${szColors.length === 1 ? `<span>${esc(szColors[0].name)}</span>` : ""}</div>`
            : "";
          const stockLine = szStock.tracked
            ? `<div style="font-size:0.72rem; margin-top:2px; color:${szStock.outOfStock ? "var(--danger)" : "var(--success)"};">${szStock.outOfStock ? "نفد 🔔" : `متاح ${szStock.qty}`}</div>`
            : "";
          return `
          <button type="button" class="option-card ${i === pickerState.sizeIdx ? "active" : ""} ${szStock.outOfStock ? "sold-out" : ""}" data-sidx="${i}" data-sz-clrs="${esc(szClrAttr)}" data-sz-oos="${szStock.outOfStock ? "1" : "0"}">
            <div>${esc(getSizeLabel(sz, lang))}</div>
            ${colorRow}
            <div style="color:var(--accent); font-size:0.86rem; margin-top:3px;">
              ${formatCleanPrice(sz.price)} ${esc(currency)}
              ${szDisc.hasDiscount ? `<span class="price-old" style="font-size:0.72rem;">${formatCleanPrice(szDisc.originalPrice)}</span>` : ""}
            </div>
            ${stockLine}
          </button>`;
        }).join("")}
      </div>
      <div id="pickerSizeColorsRow" style="display:none; margin-top:8px;"></div>`;
  } else if (isWeight) {
    const presets = Array.isArray(item.weight_presets) && item.weight_presets.length ? item.weight_presets : [0.25, 0.5, 0.75, 1];
    modeHtml = itemColorsPickerHtml + `
      <label class="field-label">${esc(getLabel("chooseWeight"))} ${Number(item.price_per_kg || item.price).toFixed(0)} ${esc(currency)}):</label>
      <div class="option-grid" id="pickerWeightsGrid">
        ${presets.map(w => `
          <button type="button" class="option-card ${Math.abs(Number(w) - pickerState.weightKg) < 0.001 ? "active" : ""}" data-w="${w}">
            <div>${esc(translateWeightLabel(w, lang))}</div>
            <div style="color:var(--accent); font-size:0.82rem; margin-top:2px;">${(Number(w) * Number(item.price_per_kg || item.price)).toFixed(0)} ${esc(currency)}</div>
          </button>`).join("")}
      </div>
      <div class="weight-hint">
        <span>${esc(getLabel("weightHint"))}</span>
        <button type="button" class="weight-reset-btn" id="pickerResetWeightBtn">↺ ${esc(getLabel("resetWeight"))}</button>
      </div>
      <label class="field-label" for="pickerCustomWeight">${esc(getLabel("manualWeight"))}</label>
      <div class="qty-stepper">
        <button type="button" class="qty-step-btn" id="pickerWeightDec" aria-label="Decrease weight">−</button>
        <input type="number" id="pickerCustomWeight" class="field-input" min="0.1" step="${weightStep}" value="${pickerState.weightKg}">
        <button type="button" class="qty-step-btn" id="pickerWeightInc" aria-label="Increase weight">+</button>
      </div>`;
  }

  const addonsHtml = optionGroups.length
    ? optionGroups.map(grp => {
        const grpTitle = (lang === "en" && grp.name_en) ? grp.name_en : (grp.isSynthetic && lang === "en" ? "Optional Add-ons" : grp.name_ar);
        const isReq = Boolean(grp.is_required || grp.min_select > 0);
        const badgeHtml = isReq
          ? `<span class="opt-group-badge req">${lang === "en" ? "Required" : "إجباري"}</span>`
          : `<span class="opt-group-badge opt">${lang === "en" ? "Optional" : "اختياري"}</span>`;
        const hintTxt = getOptionGroupHint(grp, lang);
        const inputType = grp.selection_mode === "single" ? "radio" : "checkbox";
        const nameAttr = grp.selection_mode === "single" ? `name="optgrp_${esc(grp.id)}"` : "";
        return `
          <div class="opt-group-box" data-opt-group="${esc(grp.id)}">
            <div class="opt-group-head">
              <strong>${esc(grpTitle)}</strong>
              <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                <span class="opt-group-hint">${esc(hintTxt)}</span>
                ${badgeHtml}
              </div>
            </div>
            <div style="display:flex; flex-direction:column; gap:6px;">
              ${grp.options.map(a => {
                const optLabel = (lang === "en" && a.name_en) ? a.name_en : (a.name_ar || a.name);
                const optPrice = Number(a.price || 0);
                const priceLabel = optPrice > 0 ? `+${formatCleanPrice(optPrice)} ${esc(currency)}` : (lang === "en" ? "Free" : "مجاني");
                return `<label class="meta-chip" style="justify-content:space-between; cursor:pointer;"><span><input type="${inputType}" ${nameAttr} class="picker-addon-cb" data-group-id="${esc(grp.id)}" data-group-name="${esc(grpTitle)}" data-name="${esc(optLabel)}" data-price="${optPrice}"> ${esc(optLabel)}</span><span>${priceLabel}</span></label>`;
              }).join("")}
            </div>
          </div>`;
      }).join("")
    : "";

  const qtyBlockHtml = isWeight
    ? `<div>
         <label class="field-label" for="pickerNoteInput">${esc(getLabel("itemNote"))}</label>
         <input type="text" id="pickerNoteInput" class="field-input" placeholder="${esc(getLabel("itemNotePlaceholder"))}">
       </div>`
    : `<div class="form-grid" style="margin-top:8px;">
         <div>
           <label class="field-label" for="pickerQtyInput">${esc(getLabel("quantity"))}</label>
           <div class="qty-stepper">
             <button type="button" class="qty-step-btn" id="pickerQtyDec" aria-label="Decrease quantity">−</button>
             <input type="number" id="pickerQtyInput" class="field-input" min="1" step="1" value="1">
             <button type="button" class="qty-step-btn" id="pickerQtyInc" aria-label="Increase quantity">+</button>
           </div>
         </div>
         <div>
           <label class="field-label" for="pickerNoteInput">${esc(getLabel("itemNote"))}</label>
           <input type="text" id="pickerNoteInput" class="field-input" placeholder="${esc(getLabel("itemNotePlaceholder"))}">
         </div>
       </div>`;

  const showPrep = getDefaultShowPrepTime(store.getState().place, store.getState().settings?.order_rules);
  const prepTxt = (showPrep && item.prep_time) ? translateSizeOrTerm(item.prep_time, lang) : "";

  const thumbsHtml = pickerState.gallery.length > 1
    ? `<div class="picker-gallery-thumbs" id="pickerGalleryThumbs">
        ${pickerState.gallery.map((gUrl, gi) => `<img src="${esc(gUrl)}" class="picker-gallery-thumb ${gi === 0 ? "active" : ""}" data-gidx="${gi}" alt="" onerror="this.onerror=null;this.src='${IMG_FALLBACK}'">`).join("")}
      </div>`
    : "";

  bodyEl.innerHTML = `
    <div style="display:flex; gap:10px; align-items:center; margin-bottom:10px;">
      <img id="pickerZoomImg" src="${esc(pickerState.gallery[0] || IMG_FALLBACK)}" alt="${esc(getItemTitle(item, lang))}" class="item-img picker-img-zoom" title="اضغط للتكبير" onerror="this.onerror=null;this.src='${IMG_FALLBACK}'">
      <div>
        <div style="font-size:0.84rem; color:var(--text-secondary);">${esc(item.description || "")}</div>
        ${prepTxt ? `<div style="font-size:0.74rem; color:var(--text-muted); margin-top:4px;">⏱️ ${esc(prepTxt)}</div>` : ""}
      </div>
    </div>
    ${thumbsHtml}
    ${modeHtml}
    ${addonsHtml}
    <div style="margin-top:8px;">${qtyBlockHtml}</div>
  `;

  bodyEl.querySelectorAll("[data-gidx]").forEach(th => th.addEventListener("click", () => {
    const idx = Number(th.dataset.gidx);
    pickerState.galleryIdx = idx;
    const zImg = bodyEl.querySelector("#pickerZoomImg");
    if (zImg) zImg.src = pickerState.gallery[idx] || IMG_FALLBACK;
    bodyEl.querySelectorAll("[data-gidx]").forEach(t => t.classList.toggle("active", t === th));
  }));

  bodyEl.querySelector("#pickerZoomImg")?.addEventListener("click", () => {
    lightboxState = {
      images: pickerState.gallery.length ? pickerState.gallery : [item.image_url || IMG_FALLBACK],
      idx: pickerState.galleryIdx || 0,
      caption: getItemTitle(item, lang)
    };
    renderLightboxView();
  });

  // Color picker for items WITHOUT sizes
  bodyEl.querySelectorAll("#pickerItemColorsBar [data-iclr]").forEach(btn => {
    btn.addEventListener("click", () => {
      const clrName = btn.dataset.iclr || "";
      if (btn.dataset.iclrOos === "1") {
        document.getElementById("itemPickerBackdrop")?.classList.remove("open");
        openWaitlistModal(item, { id: null, name_ar: `اللون: ${clrName}` });
        return;
      }
      pickerState.selectedItemColor = clrName;
      bodyEl.querySelectorAll("#pickerItemColorsBar [data-iclr]").forEach(b => b.classList.toggle("active", b === btn));
    });
  });

  // Helper to show inline color picker when a selected size has multiple colors
  const renderSelectedSizeColors = () => {
    const rowEl = bodyEl.querySelector("#pickerSizeColorsRow");
    if (!rowEl || !isSizes) return;
    const curSz = activeSizes[pickerState.sizeIdx];
    const szColors = curSz ? getSizeColors(curSz) : [];
    if (szColors.length <= 1) {
      rowEl.style.display = "none";
      rowEl.innerHTML = "";
      return;
    }
    const matchingExisting = szColors.find(c => c.name.toLowerCase() === (pickerState.selectedColor || "").toLowerCase() && !getEffectiveStockInfo(item, rules, curSz, c.name).outOfStock);
    const firstAvail = matchingExisting || szColors.find(c => !getEffectiveStockInfo(item, rules, curSz, c.name).outOfStock) || szColors[0];
    const activeName = firstAvail.name;
    pickerState.selectedColor = activeName;
    rowEl.style.display = "block";
    rowEl.innerHTML = `
      <label class="field-label">${lang === "en" ? "Choose Color for this Size:" : "🎨 اختر لون هذا المقاس:"}</label>
      <div class="color-swatches-bar">
        ${szColors.map(c => {
          const cSt = getEffectiveStockInfo(item, rules, curSz, c.name);
          const showQty = rules.enableInventory && c.qty !== null && c.qty !== undefined;
          const qtyTag = showQty ? ` <small style="opacity:0.85;">(${cSt.outOfStock ? "نفد 🔔" : c.qty})</small>` : "";
          return `<button type="button" class="color-swatch-btn ${c.name.toLowerCase() === activeName.toLowerCase() ? "active" : ""} ${cSt.outOfStock ? "sold-out" : ""}" data-sclr-pick="${esc(c.name)}" data-sclr-oos="${cSt.outOfStock ? "1" : "0"}"><span class="color-dot" style="background:${esc(c.hex)};"></span>${esc(c.name)}${qtyTag}</button>`;
        }).join("")}
      </div>`;
    rowEl.querySelectorAll("[data-sclr-pick]").forEach(cb => cb.addEventListener("click", () => {
      const cName = cb.dataset.sclrPick || "";
      if (cb.dataset.sclrOos === "1") {
        document.getElementById("itemPickerBackdrop")?.classList.remove("open");
        openWaitlistModal(item, { ...curSz, name_ar: formatSizeWithColor(curSz.name_ar || "", cName) });
        return;
      }
      pickerState.selectedColor = cName;
      rowEl.querySelectorAll("[data-sclr-pick]").forEach(b => b.classList.toggle("active", b === cb));
    }));
  };
  if (isSizes) renderSelectedSizeColors();

  // Color swatch filtering (filters size cards containing the selected color)
  bodyEl.querySelectorAll("#pickerColorSwatches [data-clr]").forEach(btn => {
    btn.addEventListener("click", () => {
      const clr = btn.dataset.clr || "";
      pickerState.selectedColor = clr;
      bodyEl.querySelectorAll("#pickerColorSwatches [data-clr]").forEach(b => b.classList.toggle("active", b === btn));
      let firstVisibleIdx = -1;
      let firstVisibleAvailIdx = -1;
      bodyEl.querySelectorAll("#pickerSizesGrid [data-sidx]").forEach(sb => {
        const sClrs = (sb.dataset.szClrs || "").split(",").filter(Boolean);
        const match = !clr || sClrs.includes(clr.toLowerCase());
        sb.style.display = match ? "" : "none";
        if (match) {
          const si = Number(sb.dataset.sidx);
          if (firstVisibleIdx < 0) firstVisibleIdx = si;
          if (firstVisibleAvailIdx < 0 && sb.dataset.szOos !== "1") firstVisibleAvailIdx = si;
        }
      });
      const pickNext = firstVisibleAvailIdx >= 0 ? firstVisibleAvailIdx : firstVisibleIdx;
      if (pickNext >= 0) {
        pickerState.sizeIdx = pickNext;
        bodyEl.querySelectorAll("#pickerSizesGrid [data-sidx]").forEach(sb => sb.classList.toggle("active", Number(sb.dataset.sidx) === pickNext));
        updatePickerLiveTotal();
      }
      renderSelectedSizeColors();
    });
  });

  // Sizes buttons (supports instantAddOnSizeClick when enabled in Admin)
  bodyEl.querySelectorAll("[data-sidx]").forEach(btn => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.sidx);
      if (btn.dataset.szOos === "1" && activeSizes[idx]) {
        document.getElementById("itemPickerBackdrop")?.classList.remove("open");
        openWaitlistModal(item, activeSizes[idx]);
        return;
      }
      pickerState.sizeIdx = idx;
      bodyEl.querySelectorAll("[data-sidx]").forEach(b => b.classList.toggle("active", b === btn));
      renderSelectedSizeColors();
      updatePickerLiveTotal();
      if (instantSizeAdd) {
        const curSzClrs = getSizeColors(activeSizes[idx]);
        const curAddons = Array.from(document.querySelectorAll(".picker-addon-cb:checked")).map(cb => ({ group_id: cb.dataset.groupId || "" }));
        const val = validateOptionGroupSelections(pickerState.optionGroups || [], curAddons, lang);
        if (val.ok && curSzClrs.length <= 1) {
          commitPickerSelection();
        }
      }
    });
  });

  // Weight preset buttons (repeated tap accumulates weight!)
  const syncWeightUI = () => {
    const cw = document.getElementById("pickerCustomWeight");
    if (cw) cw.value = String(pickerState.weightKg);
    bodyEl.querySelectorAll("[data-w]").forEach(b => {
      b.classList.toggle("active", Math.abs(Number(b.dataset.w) - pickerState.weightKg) < 0.001 || (pickerState.lastPresetWeight !== null && Math.abs(Number(b.dataset.w) - pickerState.lastPresetWeight) < 0.001));
    });
    updatePickerLiveTotal();
  };

  bodyEl.querySelectorAll("[data-w]").forEach(btn => {
    btn.addEventListener("click", () => {
      const w = Number(btn.dataset.w);
      if (pickerState.lastPresetWeight !== null && Math.abs(pickerState.lastPresetWeight - w) < 0.001) {
        pickerState.weightKg = roundWeight(pickerState.weightKg + w);
      } else {
        pickerState.weightKg = roundWeight(w);
        pickerState.lastPresetWeight = w;
      }
      syncWeightUI();
    });
  });

  document.getElementById("pickerResetWeightBtn")?.addEventListener("click", () => {
    pickerState.weightKg = defaultWeight;
    pickerState.lastPresetWeight = null;
    syncWeightUI();
  });

  const cw = document.getElementById("pickerCustomWeight");
  if (cw) {
    cw.addEventListener("input", () => {
      const v = parseFloat(cw.value);
      if (v > 0) {
        pickerState.weightKg = roundWeight(v);
        pickerState.lastPresetWeight = null;
        updatePickerLiveTotal();
      }
    });
  }
  document.getElementById("pickerWeightDec")?.addEventListener("click", () => {
    pickerState.weightKg = roundWeight(pickerState.weightKg - weightStep);
    pickerState.lastPresetWeight = null;
    syncWeightUI();
  });
  document.getElementById("pickerWeightInc")?.addEventListener("click", () => {
    pickerState.weightKg = roundWeight(pickerState.weightKg + weightStep);
    pickerState.lastPresetWeight = null;
    syncWeightUI();
  });

  // Quantity stepper (non-weight items)
  const qtyIn = document.getElementById("pickerQtyInput");
  if (qtyIn) {
    qtyIn.addEventListener("input", () => {
      pickerState.qty = Math.max(1, parseInt(qtyIn.value, 10) || 1);
      updatePickerLiveTotal();
    });
  }
  document.getElementById("pickerQtyDec")?.addEventListener("click", () => {
    pickerState.qty = Math.max(1, pickerState.qty - 1);
    if (qtyIn) qtyIn.value = String(pickerState.qty);
    updatePickerLiveTotal();
  });
  document.getElementById("pickerQtyInc")?.addEventListener("click", () => {
    pickerState.qty = pickerState.qty + 1;
    if (qtyIn) qtyIn.value = String(pickerState.qty);
    updatePickerLiveTotal();
  });

  bodyEl.querySelectorAll(".picker-addon-cb").forEach(cb => cb.addEventListener("change", () => {
    const gid = cb.dataset.groupId || "";
    const grp = (pickerState.optionGroups || []).find(g => g.id === gid);
    if (cb.type === "checkbox" && cb.checked && grp && grp.selection_mode !== "single" && grp.max_select > 0) {
      const checkedInGroup = bodyEl.querySelectorAll(`.picker-addon-cb[data-group-id="${gid}"]:checked`);
      if (checkedInGroup.length > grp.max_select) {
        cb.checked = false;
        const grpTitle = (lang === "en" && grp.name_en) ? grp.name_en : grp.name_ar;
        showToast(lang === "en" ? `⚠️ Maximum ${grp.max_select} option(s) allowed in "${grpTitle}".` : `⚠️ الحد الأقصى في «${grpTitle}» هو ${grp.max_select}.`, "warning");
      }
    }
    const box = cb.closest(".opt-group-box");
    if (box) box.classList.remove("opt-group-error");
    updatePickerLiveTotal();
  }));

  updatePickerLiveTotal();
  backdrop.classList.add("open");
}

function commitPickerSelection() {
  const { item, sizeIdx, weightKg, qty, optionGroups } = pickerState;
  if (!item) return;
  const lang = store.getState().lang;
  const addons = Array.from(document.querySelectorAll(".picker-addon-cb:checked")).map(cb => ({
    name: cb.dataset.name,
    price: Number(cb.dataset.price || 0),
    group_id: cb.dataset.groupId || "",
    group_name: cb.dataset.groupName || ""
  }));
  const optVal = validateOptionGroupSelections(optionGroups || [], addons, lang);
  if (!optVal.ok) {
    showToast(`⚠️ ${optVal.firstError.message}`, "warning");
    const errBox = document.querySelector(`.opt-group-box[data-opt-group="${optVal.firstError.groupId}"]`);
    if (errBox) {
      errBox.classList.add("opt-group-error");
      errBox.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    return;
  }
  const note = (document.getElementById("pickerNoteInput")?.value || "").trim();
  const isWeight = item.pricing_type === "weight";
  const isSizes = item.pricing_type === "sizes" && item.sizes?.length;
  const szObj = isSizes ? item.sizes[sizeIdx] : null;
  const rules = store.getState().settings?.order_rules || {};
  const szColorsList = szObj ? getSizeColors(szObj) : [];
  const chosenSizeColor = szObj
    ? (szColorsList.some(c => c.name.toLowerCase() === (pickerState.selectedColor || "").toLowerCase()) ? pickerState.selectedColor : (szColorsList[0]?.name || ""))
    : "";
  const unitItemColor = (!isSizes && pickerState.selectedItemColor) ? pickerState.selectedItemColor : "";
  const selectedColorName = isSizes ? chosenSizeColor : unitItemColor;
  const stockInfo = getEffectiveStockInfo(item, rules, szObj, selectedColorName);
  if (stockInfo.outOfStock) {
    document.getElementById("itemPickerBackdrop")?.classList.remove("open");
    openWaitlistModal(item, szObj || (selectedColorName ? { id: null, name_ar: `اللون: ${selectedColorName}` } : null));
    return;
  }
  const lineQty = isWeight ? 1 : (stockInfo.tracked ? Math.min(qty, stockInfo.qty) : qty);
  if (!isWeight && stockInfo.tracked && qty > stockInfo.qty) {
    showToast(`⚠️ أقصى كمية متاحة من هذا الاختيار هي ${stockInfo.qty}.`, "warning");
  }
  const pricePerKg = Number(item.price_per_kg || item.price);
  const line = isWeight
    ? calculateItemLinePrice({ weightKg, pricePerKg, addons, quantity: 1 })
    : calculateItemLinePrice({ unitPrice: szObj ? szObj.price : item.price, addons, quantity: lineQty });

  const origBase = isWeight
    ? Number(item.original_price || 0)
    : (szObj ? Number(szObj.original_price || 0) : Number(item.original_price || 0));
  const unitBase = isWeight ? pricePerKg : (szObj ? Number(szObj.price || 0) : Number(item.price || 0));
  const discMeta = getDiscountMeta(unitBase, origBase);

  const finalSizeAr = isWeight
    ? formatSizeWithColor(translateWeightLabel(weightKg, "ar"), unitItemColor)
    : (szObj ? formatSizeWithColor(szObj.name_ar || szObj.name || "", chosenSizeColor) : (unitItemColor ? `اللون: ${unitItemColor}` : ""));
  const finalSizeEn = isWeight
    ? formatSizeWithColor(translateWeightLabel(weightKg, "en"), unitItemColor)
    : (szObj ? formatSizeWithColor(szObj.name_en || translateSizeOrTerm(szObj.name_ar || szObj.name || "", "en"), chosenSizeColor) : (unitItemColor ? `Color: ${unitItemColor}` : ""));

  addItemToCart({
    item_id: item.id,
    item_name: item.name_ar,
    item_name_en: item.name_en || "",
    item_barcode: (szObj && szObj.barcode) ? szObj.barcode : (item.barcode || ""),
    pos_code: (szObj && szObj.pos_code) ? szObj.pos_code : (item.pos_code || ""),
    size_id: szObj?.id || "",
    size_name: finalSizeAr,
    size_name_en: finalSizeEn,
    color_name: selectedColorName,
    weight_kg: isWeight ? weightKg : null,
    price_per_kg: isWeight ? pricePerKg : 0,
    weight_step: isWeight ? Number(item.weight_step || 0.25) : 0,
    addons,
    item_note: note,
    unit_price: line.unitPrice,
    original_price: origBase,
    has_item_discount: discMeta.hasDiscount,
    max_stock: stockInfo.tracked ? stockInfo.qty : null,
    quantity: lineQty
  });
  document.getElementById("itemPickerBackdrop")?.classList.remove("open");
}

export function openWaitlistModal(item, sizeObj = null) {
  const backdrop = document.getElementById("waitlistModalBackdrop");
  if (!backdrop || !item) return;
  waitlistTarget = { item, sizeObj };
  const lang = store.getState().lang;
  const titleText = getItemTitle(item, lang);
  const szLabel = sizeObj ? ` (${getSizeLabel(sizeObj, lang)})` : "";
  const summaryEl = document.getElementById("waitlistItemSummary");
  if (summaryEl) summaryEl.textContent = `${titleText}${szLabel}`;
  const fbEl = document.getElementById("waitlistFeedback");
  if (fbEl) fbEl.textContent = "";
  try {
    const slug = window.__BP27_TENANT_SLUG || "default";
    const prof = JSON.parse(localStorage.getItem(scopedKey(slug, "customer_profile")) || "null");
    if (prof) {
      const nEl = document.getElementById("waitlistCustName");
      const pEl = document.getElementById("waitlistCustPhone");
      if (nEl && !nEl.value && prof.name) nEl.value = prof.name;
      if (pEl && !pEl.value && prof.phone) pEl.value = prof.phone;
    }
  } catch (e) {}
  backdrop.classList.add("open");
}

export function initCatalog(repo = null) {
  if (repo) repoRef = repo;
  document.getElementById("catalogSortSelect")?.addEventListener("change", (e) => {
    catalogSortMode = e.target.value || "default";
    renderCatalog();
  });
  document.getElementById("catalogInStockOnlyBtn")?.addEventListener("click", (e) => {
    catalogInStockOnly = !catalogInStockOnly;
    e.currentTarget.classList.toggle("active", catalogInStockOnly);
    renderCatalog();
  });
  const closeLb = () => document.getElementById("imgLightboxBackdrop")?.classList.remove("open");
  document.getElementById("imgLightboxCloseBtn")?.addEventListener("click", closeLb);
  document.getElementById("imgLightboxPrevBtn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    lightboxState.idx -= 1;
    renderLightboxView();
  });
  document.getElementById("imgLightboxNextBtn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    lightboxState.idx += 1;
    renderLightboxView();
  });
  document.getElementById("imgLightboxBackdrop")?.addEventListener("click", (e) => {
    if (e.target.id === "imgLightboxBackdrop") closeLb();
  });
  const closeWaitlist = () => document.getElementById("waitlistModalBackdrop")?.classList.remove("open");
  document.getElementById("waitlistCloseBtn")?.addEventListener("click", closeWaitlist);
  document.getElementById("waitlistModalBackdrop")?.addEventListener("click", (e) => {
    if (e.target.id === "waitlistModalBackdrop") closeWaitlist();
  });
  document.getElementById("waitlistSubmitBtn")?.addEventListener("click", async () => {
    const fb = document.getElementById("waitlistFeedback");
    const place = store.getState().place;
    const { item, sizeObj } = waitlistTarget;
    if (!place || !item || !repoRef?.waitlist) return;
    const name = (document.getElementById("waitlistCustName")?.value || "").trim();
    const phone = (document.getElementById("waitlistCustPhone")?.value || "").trim();
    if (phone.replace(/[^0-9]/g, "").length < 8) {
      if (fb) { fb.style.color = "var(--danger)"; fb.textContent = "أدخل رقم واتساب صحيح (8 أرقام على الأقل)."; }
      return;
    }
    const btn = document.getElementById("waitlistSubmitBtn");
    if (btn) btn.disabled = true;
    try {
      const tok = getOrCreateClientToken(window.__BP27_TENANT_SLUG || "default");
      const res = await repoRef.waitlist.register({
        place_id: place.id,
        item_id: item.id,
        item_name: item.name_ar || item.name_en || "",
        size_id: sizeObj?.id || null,
        size_name: sizeObj?.name_ar || sizeObj?.name || "",
        customer_name: name,
        customer_phone: phone,
        client_token: tok
      });
      showToast(res?.duplicate ? "🔔 رقمك مسجّل مسبقاً في قائمة الانتظار لهذا الصنف." : "✅ تم تسجيلك بنجاح! سنبلغك عند توفر الصنف.", "success", 5500);
      closeWaitlist();
    } catch (err) {
      if (fb) { fb.style.color = "var(--danger)"; fb.textContent = err?.message || "تعذر تسجيل الطلب حالياً."; }
    } finally {
      if (btn) btn.disabled = false;
    }
  });
  const searchEl = document.getElementById("searchInput");
  if (searchEl) {
    searchEl.addEventListener("input", () => {
      store.setState({ searchQuery: searchEl.value });
      renderCatalog();
    });
  }
  document.addEventListener("click", (e) => {
    const dd = document.getElementById("catCustomDd");
    const panel = document.getElementById("catDdPanel");
    if (dd && panel && !dd.contains(e.target)) {
      panel.classList.remove("open");
      document.getElementById("catDdTrigger")?.setAttribute("aria-expanded", "false");
    }
  });
  document.getElementById("pickerCloseBtn")?.addEventListener("click", () => {
    document.getElementById("itemPickerBackdrop")?.classList.remove("open");
  });
  document.getElementById("itemPickerBackdrop")?.addEventListener("click", (e) => {
    if (e.target.id === "itemPickerBackdrop") e.currentTarget.classList.remove("open");
  });
  document.getElementById("pickerAddBtn")?.addEventListener("click", commitPickerSelection);
}
