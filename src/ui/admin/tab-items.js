/**
 * BederPOS 2027 — Admin Tab 3: Items CRUD (Unit / Sizes+pos_code+barcode / Weight),
 * Orphan Filter, Bulk Barcode Generator & Local Image Upload to IndexedDB.
 */
import { adminStore, reloadAdminState, esc, toast, compressImageDataUrl, readAndCompressImageFileWithStats, IMG_FALLBACK } from "./context.js";
import { generateUniqueBarcode, assignMissingBarcodes } from "../../domain/barcodes.js";
import { APPAREL_SIZE_PRESETS, COLOR_PRESETS, guessColorHex, normalizeColorList, getSizeColors, getItemColors, sumColorStock, getEffectiveStockInfo, buildBackInStockMessage, buildBackInStockWhatsAppUrl, isWebMasterStockMode, STOCK_MOVEMENT_LABELS } from "../../domain/inventory-stock.js";
import { getDefaultShowPrepTime, autoTranslateArabicToEnglish } from "../../core/i18n.js";
import { generateUuid } from "../../core/id.js";
import { resolveImageUploadTarget, MAX_ITEM_GALLERY_EXTRA } from "../../core/supabase-storage.js";
import { logError } from "../../core/logger.js";

const FALLBACK_PRESET_SIZES = ["صغير", "وسط", "كبير", "S", "M", "L", "XL"];

let repoRef = null;
let tabBound = false;
let editingItemId = null;
let draftSizes = [];
let draftOptionGroups = [];
let draftAddons = [];
let draftGallery = [];
let draftItemColors = [];
let cachedWaitlist = [];
let cachedMovements = [];
let activeQuickStockTab = "stock";

function setQuickStockTab(tabName) {
  activeQuickStockTab = ["stock", "waitlist", "movements"].includes(tabName) ? tabName : "stock";
  document.querySelectorAll("#quickStockTabsBar [data-qs-tab]").forEach(btn => {
    btn.classList.toggle("btn-primary", btn.dataset.qsTab === activeQuickStockTab);
  });
  document.querySelectorAll("#quickStockModalBackdrop [data-qs-pane]").forEach(pane => {
    pane.style.display = pane.dataset.qsPane === activeQuickStockTab ? "block" : "none";
  });
}

function syncItemOptionalSectionsUI() {
  const pType = document.getElementById("itemPricingType")?.value || "unit";
  const rules = adminStore.getState().settings?.order_rules || {};
  const togglesBar = document.getElementById("itemOptionalTogglesBar");
  const clrWrap = document.getElementById("itemEnableColorsToggleWrap");
  const clrCb = document.getElementById("itemEnableColorsToggle");
  const clrSec = document.getElementById("itemColorsSection");
  const galWrap = document.getElementById("itemEnableGalleryToggleWrap");
  const galCb = document.getElementById("itemEnableGalleryToggle");
  const galSec = document.getElementById("itemGallerySection");

  const colorsAllowedByDomain = pType !== "sizes" && (Boolean(rules.enableVariantColors) || draftItemColors.length > 0);
  if (clrWrap) clrWrap.style.display = colorsAllowedByDomain ? "inline-flex" : "none";
  if (clrSec) clrSec.style.display = (colorsAllowedByDomain && Boolean(clrCb?.checked)) ? "" : "none";

  const galleryAllowed = rules.enableItemGallery !== false || draftGallery.length > 0;
  if (galWrap) galWrap.style.display = galleryAllowed ? "inline-flex" : "none";
  if (galSec) galSec.style.display = (galleryAllowed && Boolean(galCb?.checked)) ? "" : "none";

  if (togglesBar) {
    togglesBar.style.display = (colorsAllowedByDomain || galleryAllowed) ? "flex" : "none";
  }
}

function syncItemStockModeUI() {
  const trackCb = document.getElementById("itemTrackStock");
  const qtyBox = document.getElementById("itemStockQtyBox");
  const qtyLbl = document.getElementById("itemStockQtyLabel");
  const qtyIn = document.getElementById("itemStockQty");
  const autoBadge = document.getElementById("itemStockAutoBadge");
  const pType = document.getElementById("itemPricingType")?.value || "unit";
  const rules = adminStore.getState().settings?.order_rules || {};
  const tracked = Boolean(trackCb?.checked);
  const colorsEnabled = Boolean(document.getElementById("itemEnableColorsToggle")?.checked);
  const sizesOwnStock = pType === "sizes" && Boolean(rules.enableSizeInventory) && tracked && draftSizes.length > 0;
  const colorsOwnStock = pType !== "sizes" && tracked && colorsEnabled && draftItemColors.length > 0;

  if (!qtyBox || !qtyIn || !qtyLbl || !autoBadge) return;

  if (!tracked) {
    qtyBox.style.display = "none";
    qtyLbl.style.display = "";
    qtyIn.style.display = "";
    qtyIn.readOnly = false;
    qtyIn.style.opacity = "";
    qtyIn.style.background = "";
    qtyLbl.textContent = "الكمية المتاحة حالياً:";
    autoBadge.style.display = "none";
    autoBadge.textContent = "";
    return;
  }

  qtyBox.style.display = "";
  if (sizesOwnStock) {
    const trackedSizes = draftSizes.filter(s => s.stock_qty !== null && s.stock_qty !== undefined && s.stock_qty !== "");
    const total = trackedSizes.reduce((acc, s) => acc + Math.max(0, Math.floor(Number(s.stock_qty) || 0)), 0);
    qtyIn.value = trackedSizes.length ? String(total) : "";
    qtyLbl.style.display = "none";
    qtyIn.style.display = "none";
    qtyIn.readOnly = true;
    autoBadge.style.display = "inline-flex";
    autoBadge.style.alignItems = "center";
    autoBadge.style.gap = "6px";
    autoBadge.style.padding = "6px 10px";
    autoBadge.style.borderRadius = "8px";
    autoBadge.style.background = "var(--bg-card)";
    autoBadge.style.border = "1px solid var(--border)";
    autoBadge.textContent = trackedSizes.length
      ? `🔒 إجمالي المخزون المحسوب من المقاسات: ${total}`
      : "أدخل كمية لكل مقاس أو لون أعلاه لحساب الإجمالي تلقائياً.";
    return;
  }

  qtyLbl.style.display = "";
  qtyIn.style.display = "";
  autoBadge.style.padding = "";
  autoBadge.style.borderRadius = "";
  autoBadge.style.background = "";
  autoBadge.style.border = "";

  if (colorsOwnStock) {
    const sum = sumColorStock(draftItemColors);
    qtyIn.value = sum.tracked ? String(sum.total) : "";
    qtyIn.readOnly = true;
    qtyIn.style.opacity = "0.85";
    qtyIn.style.background = "var(--bg-card)";
    qtyLbl.textContent = "🔒 إجمالي المخزون (محسوب تلقائياً من الألوان):";
    autoBadge.style.display = "block";
    autoBadge.textContent = `تُعدّل الكمية من شريحة كل لون بالأسفل${sum.breakdown ? ` (${sum.breakdown})` : ""}.`;
    return;
  }

  qtyIn.readOnly = false;
  qtyIn.style.opacity = "";
  qtyIn.style.background = "";
  qtyLbl.textContent = "الكمية المتاحة حالياً:";
  autoBadge.style.display = "none";
  autoBadge.textContent = "";
}

function renderColorPresetsBar() {
  const bar = document.getElementById("itemColorPresetsBar");
  if (!bar) return;
  bar.innerHTML = COLOR_PRESETS.map(c =>
    `<button type="button" class="btn btn-sm" style="padding:2px 8px; font-size:0.74rem; display:inline-flex; align-items:center; gap:5px;" data-add-pclr="${esc(c.name)}" data-add-phex="${esc(c.hex)}"><span style="width:10px; height:10px; border-radius:50%; background:${esc(c.hex)}; border:1px solid rgba(0,0,0,0.25); display:inline-block;"></span>${esc(c.name)}</button>`
  ).join("");
  bar.querySelectorAll("[data-add-pclr]").forEach(btn => btn.addEventListener("click", () => {
    const name = btn.dataset.addPclr;
    const hex = btn.dataset.addPhex || guessColorHex(name);
    if (!draftItemColors.some(x => x.name.toLowerCase() === name.toLowerCase())) {
      draftItemColors.push({ name, hex });
      renderItemColorsDraft();
    }
  }));
}

function syncItemColorsTotalUI() {
  const sumEl = document.getElementById("itemColorsStockSummary");
  const showColorQty = Boolean(document.getElementById("itemTrackStock")?.checked);
  const sum = sumColorStock(draftItemColors);
  if (sumEl) {
    if (showColorQty && sum.tracked) {
      sumEl.style.display = "inline-flex";
      sumEl.textContent = `إجمالي الألوان: ${sum.total}${sum.breakdown ? ` (${sum.breakdown})` : ""}`;
    } else {
      sumEl.style.display = "none";
      sumEl.textContent = "";
    }
  }
  syncItemStockModeUI();
}

function renderItemColorsDraft() {
  renderColorPresetsBar();
  const host = document.getElementById("itemColorsDraftHost");
  if (!host) return;
  const showColorQty = Boolean(document.getElementById("itemTrackStock")?.checked);
  if (!draftItemColors.length) {
    host.innerHTML = `<span style="font-size:0.78rem; color:var(--text-muted);">لا توجد ألوان مضافة بعد (اتركها فارغة إن كان الصنف بدون ألوان).</span>`;
    syncItemColorsTotalUI();
    return;
  }
  host.innerHTML = draftItemColors.map((c, i) => `
    <span class="pill" style="display:inline-flex; align-items:center; gap:5px; padding:4px 8px;">
      <span style="width:12px; height:12px; border-radius:50%; background:${esc(c.hex)}; border:1px solid rgba(0,0,0,0.25); display:inline-block;"></span>
      <span>${esc(c.name)}</span>
      ${showColorQty ? `<input type="number" min="0" step="1" class="input" style="width:58px; padding:2px 5px; font-size:0.72rem;" data-iclr-qty="${i}" value="${c.qty ?? ""}" placeholder="∞" title="الكمية المتاحة من هذا اللون">` : ""}
      <button type="button" class="btn btn-sm btn-danger" style="padding:0 5px; font-size:0.68rem;" data-iclr-del="${i}">✕</button>
    </span>`).join("");
  host.querySelectorAll("[data-iclr-qty]").forEach(inp => inp.addEventListener("input", () => {
    const idx = Number(inp.dataset.iclrQty);
    if (!draftItemColors[idx]) return;
    draftItemColors[idx].qty = inp.value === "" ? null : Math.max(0, Math.floor(Number(inp.value) || 0));
    syncItemColorsTotalUI();
  }));
  host.querySelectorAll("[data-iclr-del]").forEach(btn => btn.addEventListener("click", () => {
    draftItemColors.splice(Number(btn.dataset.iclrDel), 1);
    renderItemColorsDraft();
  }));
  syncItemColorsTotalUI();
}

function renderGalleryDraft() {
  const host = document.getElementById("itemGalleryHost");
  if (!host) return;
  if (!draftGallery.length) {
    host.innerHTML = `<span style="font-size:0.78rem; color:var(--text-muted);">لا توجد صور إضافية بعد (يمكن إضافة حتى ${MAX_ITEM_GALLERY_EXTRA} صور إضافية).</span>`;
    return;
  }
  host.innerHTML = draftGallery.map((url, i) => `
    <div style="display:flex; flex-direction:column; gap:4px; align-items:center; padding:6px; border:1px solid var(--border); border-radius:8px; background:var(--bg-card);">
      <img src="${esc(url)}" class="thumb" style="width:62px; height:62px; object-fit:cover;" alt="" onerror="this.onerror=null;this.src='${IMG_FALLBACK}'">
      <div style="display:flex; gap:4px;">
        <button type="button" class="btn btn-sm" style="padding:2px 6px; font-size:0.7rem;" data-gal-main="${i}" title="تعيين كصورة رئيسية">⭐</button>
        <button type="button" class="btn btn-sm btn-danger" style="padding:2px 6px; font-size:0.7rem;" data-gal-del="${i}" title="حذف">✕</button>
      </div>
    </div>`).join("");

  host.querySelectorAll("[data-gal-main]").forEach(btn => btn.addEventListener("click", () => {
    const idx = Number(btn.dataset.galMain);
    const chosen = draftGallery[idx];
    if (!chosen) return;
    const prevMain = (document.getElementById("itemImageUrl")?.value || "").trim();
    document.getElementById("itemImageUrl").value = chosen;
    document.getElementById("itemImagePreview").src = chosen;
    draftGallery.splice(idx, 1);
    if (prevMain && prevMain !== chosen) draftGallery.unshift(prevMain);
    draftGallery = draftGallery.slice(0, MAX_ITEM_GALLERY_EXTRA);
    renderGalleryDraft();
    toast("⭐ تم تعيين الصورة كصورة رئيسية.", "info");
  }));
  host.querySelectorAll("[data-gal-del]").forEach(btn => btn.addEventListener("click", () => {
    draftGallery.splice(Number(btn.dataset.galDel), 1);
    renderGalleryDraft();
  }));
}

function renderOptionGroupsDraft() {
  const host = document.getElementById("itemOptionGroupsDraftHost");
  if (!host) return;
  const cols = "1.2fr 0.9fr auto 0.5fr 0.5fr auto auto";
  const header = draftOptionGroups.length
    ? `<div style="display:grid; grid-template-columns:${cols}; gap:6px; margin-bottom:4px; font-size:0.72rem; font-weight:700; color:var(--text-muted); padding:0 2px;">
        <span>اسم المجموعة</span><span>نوع الاختيار</span><span>إجباري</span><span>حد أدنى</span><span>حد أقصى</span><span>مفعّل</span><span>حذف</span>
      </div>`
    : "";
  host.innerHTML = header + (draftOptionGroups.map((g, i) => `
    <div style="display:grid; grid-template-columns:${cols}; gap:6px; margin-bottom:6px; align-items:center;">
      <input type="text" class="input" data-og-f="name_ar" data-og-i="${i}" value="${esc(g.name_ar || "")}" placeholder="مثال: نوع العجينة / درجة التسوية">
      <select class="input" data-og-f="selection_mode" data-og-i="${i}">
        <option value="single" ${g.selection_mode === "single" ? "selected" : ""}>اختيار واحد</option>
        <option value="multiple" ${g.selection_mode !== "single" ? "selected" : ""}>اختيار متعدد</option>
      </select>
      <input type="checkbox" data-og-f="is_required" data-og-i="${i}" ${g.is_required ? "checked" : ""} title="إجباري">
      <input type="number" class="input" data-og-f="min_select" data-og-i="${i}" value="${g.min_select ?? 0}" min="0" step="1" title="الحد الأدنى">
      <input type="number" class="input" data-og-f="max_select" data-og-i="${i}" value="${g.max_select ?? 0}" min="0" step="1" placeholder="0=بلا حد" title="الحد الأقصى (0 = بلا حد)">
      <input type="checkbox" data-og-f="is_active" data-og-i="${i}" ${g.is_active !== false ? "checked" : ""} title="مفعّل / موقوف">
      <button type="button" class="btn btn-sm btn-danger" data-og-del="${i}">✕</button>
    </div>`).join("") || `<div style="font-size:0.8rem;color:var(--text-muted);">اضغط «+ إضافة مجموعة خيارات» لإنشاء مجموعات منظّمة (مثل: نوع العجينة إجباري، صوصات اختيارية حتى 2).</div>`);

  host.querySelectorAll("[data-og-f]").forEach(inp => {
    const ev = (inp.type === "checkbox" || inp.tagName === "SELECT") ? "change" : "input";
    inp.addEventListener(ev, () => {
      const i = Number(inp.dataset.ogI);
      const f = inp.dataset.ogF;
      if (!draftOptionGroups[i]) return;
      if (f === "is_required" || f === "is_active") {
        draftOptionGroups[i][f] = inp.checked;
      } else if (f === "min_select" || f === "max_select") {
        draftOptionGroups[i][f] = Math.max(0, Math.floor(Number(inp.value) || 0));
      } else {
        draftOptionGroups[i][f] = inp.value;
      }
      if (f === "name_ar") {
        // Keep addon group dropdown labels synced live without losing focus on the group name input
        const gid = draftOptionGroups[i].id;
        document.querySelectorAll('#itemAddonsDraftHost select[data-ad-f="group_id"] option').forEach(opt => {
          if (opt.value === gid) opt.textContent = inp.value.trim() || "مجموعة بدون اسم";
        });
      }
    });
  });
  host.querySelectorAll("[data-og-del]").forEach(btn => btn.addEventListener("click", () => {
    const idx = Number(btn.dataset.ogDel);
    const removed = draftOptionGroups[idx];
    draftOptionGroups.splice(idx, 1);
    if (removed?.id) {
      draftAddons.forEach(ad => { if (ad.group_id === removed.id) ad.group_id = null; });
    }
    renderOptionGroupsDraft();
    renderAddonsDraft();
  }));
}

function renderAddonsDraft() {
  const host = document.getElementById("itemAddonsDraftHost");
  if (!host) return;
  const cols = "1.2fr 1fr 0.65fr auto auto";
  const header = draftAddons.length
    ? `<div style="display:grid; grid-template-columns:${cols}; gap:6px; margin-bottom:4px; font-size:0.72rem; font-weight:700; color:var(--text-muted); padding:0 2px;">
        <span>اسم الخيار / الإضافة</span><span>المجموعة</span><span>السعر (0 = مجاني)</span><span>مفعّل</span><span>حذف</span>
      </div>`
    : "";
  const buildGroupOptions = (selectedGid) => {
    const base = `<option value="" ${!selectedGid ? "selected" : ""}>بدون مجموعة (إضافات اختيارية)</option>`;
    return base + draftOptionGroups.map(g =>
      `<option value="${esc(g.id)}" ${selectedGid === g.id ? "selected" : ""}>${esc(String(g.name_ar || "").trim() || "مجموعة بدون اسم")}</option>`
    ).join("");
  };
  host.innerHTML = header + (draftAddons.map((ad, i) => `
    <div style="display:grid; grid-template-columns:${cols}; gap:6px; margin-bottom:6px; align-items:center;">
      <input type="text" class="input" data-ad-f="name_ar" data-ad-i="${i}" value="${esc(ad.name_ar || "")}" placeholder="مثال: صوص شيدر / جبنة إضافية">
      <select class="input" data-ad-f="group_id" data-ad-i="${i}">${buildGroupOptions(ad.group_id || "")}</select>
      <input type="number" class="input" data-ad-f="price" data-ad-i="${i}" value="${ad.price ?? 0}" min="0" step="0.5" placeholder="السعر">
      <input type="checkbox" data-ad-f="is_active" data-ad-i="${i}" ${ad.is_active !== false ? "checked" : ""} title="مفعّل / موقوف">
      <button type="button" class="btn btn-sm btn-danger" data-ad-del="${i}">✕</button>
    </div>`).join("") || `<div style="font-size:0.8rem;color:var(--text-muted);">اضغط «+ إضافة» لإدخال خيارات أو إضافات (صوصات، جبنة، تغليف، إلخ).</div>`);

  host.querySelectorAll("[data-ad-f]").forEach(inp => {
    const ev = (inp.type === "checkbox" || inp.tagName === "SELECT") ? "change" : "input";
    inp.addEventListener(ev, () => {
      const i = Number(inp.dataset.adI);
      const f = inp.dataset.adF;
      if (!draftAddons[i]) return;
      draftAddons[i][f] = f === "is_active"
        ? inp.checked
        : (f === "price" ? Math.max(0, Number(inp.value || 0)) : (f === "group_id" ? (inp.value || null) : inp.value));
    });
  });
  host.querySelectorAll("[data-ad-del]").forEach(btn => btn.addEventListener("click", () => {
    draftAddons.splice(Number(btn.dataset.adDel), 1);
    renderAddonsDraft();
  }));
}

function renderPresetSizesBar() {
  const bar = document.getElementById("itemPresetSizesBar");
  if (!bar) return;
  const presets = Array.isArray(adminStore.getState().settings?.order_rules?.presetSizes) && adminStore.getState().settings.order_rules.presetSizes.length
    ? adminStore.getState().settings.order_rules.presetSizes
    : FALLBACK_PRESET_SIZES;
  bar.innerHTML = `<span style="font-size:0.74rem; color:var(--text-muted); align-self:center;">مقاسات ثابتة:</span>` +
    presets.map(sz => `<button type="button" class="btn btn-sm" style="padding:2px 8px; font-size:0.74rem;" data-add-psize="${esc(sz)}">+ ${esc(sz)}</button>`).join("");
  bar.querySelectorAll("[data-add-psize]").forEach(btn => btn.addEventListener("click", () => {
    const label = btn.dataset.addPsize;
    if (draftSizes.some(s => String(s.name_ar || "").trim().toLowerCase() === label.toLowerCase())) return;
    const basePrice = Number(document.getElementById("itemPrice")?.value || 0);
    draftSizes.push({ name_ar: label, price: basePrice, stock_qty: null, pos_code: "", barcode: "" });
    renderSizesDraft();
  }));
}

function renderSizesDraft() {
  const host = document.getElementById("itemSizesDraftHost");
  if (!host) return;
  renderPresetSizesBar();
  const rules = adminStore.getState().settings?.order_rules || {};
  const trackItemStock = Boolean(document.getElementById("itemTrackStock")?.checked);
  const showSizeStock = Boolean(rules.enableSizeInventory) && trackItemStock;
  const showColor = Boolean(rules.enableVariantColors) || draftSizes.some(s => getSizeColors(s).length > 0);
  host.innerHTML = draftSizes.map((sz, i) => {
    const szColors = getSizeColors(sz);
    const szClrSum = sumColorStock(szColors);
    const lockSzStock = showSizeStock && szClrSum.tracked;
    const clrChipsHtml = szColors.map((c, ci) =>
      `<span class="pill" style="display:inline-flex; align-items:center; gap:4px; padding:2px 7px; font-size:0.74rem; background:var(--bg-input); border:1px solid var(--border);">
        <span style="width:10px; height:10px; border-radius:50%; background:${esc(c.hex)}; border:1px solid rgba(0,0,0,0.22); display:inline-block;"></span>
        <span>${esc(c.name)}</span>
        ${showSizeStock ? `<input type="number" min="0" step="1" data-sz-clrqty="${i}:${ci}" value="${c.qty ?? ""}" placeholder="∞" title="كمية هذا اللون" style="width:46px; padding:1px 4px; font-size:0.7rem; border:1px solid var(--border); border-radius:4px; background:var(--bg-card); color:var(--text-primary);">` : ""}
        <button type="button" style="border:none; background:transparent; color:var(--danger); cursor:pointer; padding:0 2px; font-size:0.72rem;" data-sz-clrdel="${i}:${ci}" title="حذف اللون">✕</button>
      </span>`
    ).join("");
    const colorBarHtml = showColor
      ? `<div style="margin-top:8px; padding-top:8px; border-top:1px dashed var(--border);">
          <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px; margin-bottom:5px;">
            <span style="font-size:0.72rem; font-weight:700; color:var(--text-muted);">🎨 ألوان هذا المقاس:</span>
            ${showSizeStock && szClrSum.tracked ? `<span class="pill ok" style="font-size:0.68rem;">إجمالي: ${szClrSum.total}</span>` : ""}
          </div>
          ${szColors.length ? `<div style="display:flex; flex-wrap:wrap; gap:5px; margin-bottom:6px;">${clrChipsHtml}</div>` : ""}
          <div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap;">
            <input type="color" data-sz-addclr-hex="${i}" value="#111827" style="width:30px; height:30px; padding:0; border:none; background:transparent; cursor:pointer;" title="درجة اللون">
            <input type="text" class="input" data-sz-addclr-name="${i}" placeholder="أضف لوناً لهذا المقاس (مثال: أسود، كحلي)" style="padding:4px 8px; font-size:0.78rem; flex:1; min-width:150px;">
            <button type="button" class="btn btn-sm btn-primary" data-sz-addclr-btn="${i}" title="إضافة لون لهذا المقاس">+ لون</button>
          </div>
        </div>`
      : "";
    return `
    <div style="border:1px solid var(--border); border-radius:10px; padding:10px; margin-bottom:8px; background:var(--bg-card);">
      <div style="display:grid; grid-template-columns:1.2fr 0.8fr ${showSizeStock ? "0.9fr " : ""}auto auto; gap:8px; align-items:end;">
        <div>
          <label style="display:block; font-size:0.7rem; color:var(--text-muted); margin-bottom:2px;">الاسم / المقاس</label>
          <input type="text" class="input" data-sz-f="name_ar" data-sz-i="${i}" value="${esc(sz.name_ar || "")}" placeholder="مثال: S / وسط">
        </div>
        <div>
          <label style="display:block; font-size:0.7rem; color:var(--text-muted); margin-bottom:2px;">السعر</label>
          <input type="number" class="input" data-sz-f="price" data-sz-i="${i}" value="${sz.price ?? ""}" placeholder="0" min="0" step="0.5">
        </div>
        ${showSizeStock ? `<div>
          <label style="display:block; font-size:0.7rem; color:var(--text-muted); margin-bottom:2px;">${lockSzStock ? "🔒 المخزون (من الألوان)" : "المخزون"}</label>
          <input type="number" class="input" data-sz-f="stock_qty" data-sz-i="${i}" value="${sz.stock_qty ?? ""}" placeholder="∞" min="0" step="1" ${lockSzStock ? 'readonly style="opacity:0.8; background:var(--bg-input);"' : ""}>
        </div>` : ""}
        <label style="display:inline-flex; align-items:center; gap:4px; font-size:0.78rem; padding-bottom:8px; cursor:pointer;" title="إتاحة أو إيقاف هذا المقاس">
          <input type="checkbox" data-sz-f="is_active" data-sz-i="${i}" ${sz.is_active !== false ? "checked" : ""}> مفعّل
        </label>
        <button type="button" class="btn btn-sm btn-danger" style="margin-bottom:2px;" data-sz-del="${i}" title="حذف المقاس">✕</button>
      </div>
      <div class="form-grid-2" style="gap:8px; margin-top:8px;">
        <div>
          <label style="display:block; font-size:0.7rem; color:var(--text-muted); margin-bottom:2px;">كود POS</label>
          <input type="text" class="input" dir="ltr" data-sz-f="pos_code" data-sz-i="${i}" value="${esc(sz.pos_code || "")}" placeholder="pos_code">
        </div>
        <div>
          <label style="display:block; font-size:0.7rem; color:var(--text-muted); margin-bottom:2px;">الباركود الفرعي</label>
          <input type="text" class="input" dir="ltr" data-sz-f="barcode" data-sz-i="${i}" value="${esc(sz.barcode || "")}" placeholder="باركود فرعي">
        </div>
      </div>
      ${colorBarHtml}
    </div>`;
  }).join("") || `<div style="font-size:0.8rem;color:var(--text-muted);">اضغط «+ إضافة حجم» أو «👕 مقاسات S–XXL» أو اختر من المقاسات الثابتة أعلاه.</div>`;

  const addColorsToSize = (idx) => {
    const nameEl = host.querySelector(`[data-sz-addclr-name="${idx}"]`);
    const hexEl = host.querySelector(`[data-sz-addclr-hex="${idx}"]`);
    const raw = (nameEl?.value || "").trim();
    if (!raw || !draftSizes[idx]) return;
    const current = getSizeColors(draftSizes[idx]);
    const pickedHex = hexEl?.value || "";
    const parts = raw.split(/[,،|]+/).map(x => x.trim()).filter(Boolean);
    const toAdd = parts.length === 1
      ? [{ name: parts[0], hex: pickedHex || guessColorHex(parts[0]) }]
      : normalizeColorList(raw);
    const merged = normalizeColorList([...current, ...toAdd]);
    draftSizes[idx].attributes = {
      ...(draftSizes[idx].attributes || {}),
      color: merged[0]?.name || "",
      color_hex: merged[0]?.hex || "",
      colors: merged
    };
    renderSizesDraft();
  };
  host.querySelectorAll("[data-sz-addclr-btn]").forEach(btn => btn.addEventListener("click", () => addColorsToSize(Number(btn.dataset.szAddclrBtn))));
  host.querySelectorAll("[data-sz-addclr-name]").forEach(inp => inp.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); addColorsToSize(Number(inp.dataset.szAddclrName)); }
  }));
  host.querySelectorAll("[data-sz-clrqty]").forEach(inp => inp.addEventListener("input", () => {
    const [si, ci] = inp.dataset.szClrqty.split(":").map(Number);
    if (!draftSizes[si]) return;
    const list = getSizeColors(draftSizes[si]);
    if (!list[ci]) return;
    list[ci].qty = inp.value === "" ? null : Math.max(0, Math.floor(Number(inp.value) || 0));
    const sum = sumColorStock(list);
    draftSizes[si].attributes = {
      ...(draftSizes[si].attributes || {}),
      color: list[0]?.name || "",
      color_hex: list[0]?.hex || "",
      colors: list
    };
    if (sum.tracked) {
      draftSizes[si].stock_qty = sum.total;
      const stInp = host.querySelector(`[data-sz-f="stock_qty"][data-sz-i="${si}"]`);
      if (stInp) stInp.value = String(sum.total);
    }
    syncItemStockModeUI();
  }));
  host.querySelectorAll("[data-sz-clrdel]").forEach(btn => btn.addEventListener("click", () => {
    const [si, ci] = btn.dataset.szClrdel.split(":").map(Number);
    if (!draftSizes[si]) return;
    const next = getSizeColors(draftSizes[si]).filter((_, idx) => idx !== ci);
    const sum = sumColorStock(next);
    draftSizes[si].attributes = {
      ...(draftSizes[si].attributes || {}),
      color: next[0]?.name || "",
      color_hex: next[0]?.hex || "",
      colors: next
    };
    if (sum.tracked) draftSizes[si].stock_qty = sum.total;
    renderSizesDraft();
  }));

  host.querySelectorAll("[data-sz-f]").forEach(inp => {
    const ev = (inp.type === "checkbox" || inp.type === "color") ? "change" : "input";
    inp.addEventListener(ev, () => {
      const i = Number(inp.dataset.szI);
      const f = inp.dataset.szF;
      if (!draftSizes[i]) return;
      draftSizes[i][f] = f === "is_active"
        ? inp.checked
        : (f === "price" ? Number(inp.value || 0) : (f === "stock_qty" ? (inp.value === "" ? null : Math.max(0, Math.floor(Number(inp.value) || 0))) : inp.value));
      if (f === "stock_qty") syncItemStockModeUI();
    });
  });
  host.querySelectorAll("[data-sz-del]").forEach(btn => btn.addEventListener("click", () => {
    draftSizes.splice(Number(btn.dataset.szDel), 1);
    renderSizesDraft();
  }));
  syncItemStockModeUI();
}

function togglePricingFields(type) {
  document.getElementById("itemUnitPriceWrap").style.display = type === "unit" ? "block" : "none";
  document.getElementById("itemSizesWrap").style.display = type === "sizes" ? "block" : "none";
  document.getElementById("itemWeightWrap").style.display = type === "weight" ? "block" : "none";
  syncItemOptionalSectionsUI();
  syncItemStockModeUI();
}

export function renderItemsTab() {
  const { categories, items, place } = adminStore.getState();
  const catSel = document.getElementById("itemsCategoryFilter");
  if (catSel) {
    const prev = catSel.value || "all";
    catSel.innerHTML = `<option value="all">كل الأقسام (${items.length})</option>` +
      `<option value="__orphans__">⚠️ الأصناف اليتيمة (${items.filter(i => !i.category_id || !categories.some(c => c.id === i.category_id)).length})</option>` +
      categories.map(c => `<option value="${esc(c.id)}">${esc(c.name_ar)} (${items.filter(i => i.category_id === c.id).length})</option>`).join("");
    if (Array.from(catSel.options).some(o => o.value === prev)) catSel.value = prev;
  }

  const q = (document.getElementById("itemsSearchInput")?.value || "").trim().toLowerCase();
  const fCat = catSel?.value || "all";
  const filtered = items.filter(it => {
    const isOrphan = !it.category_id || !categories.some(c => c.id === it.category_id);
    if (fCat === "__orphans__" && !isOrphan) return false;
    if (fCat !== "all" && fCat !== "__orphans__" && it.category_id !== fCat) return false;
    if (q) {
      const hay = `${it.name_ar} ${it.name_en} ${it.barcode} ${it.pos_code}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const cur = place?.currency || "ج.م";
  const tbody = document.getElementById("itemsTableBody");
  if (!tbody) return;
  tbody.innerHTML = filtered.slice(0, 250).map(it => {
    const cat = categories.find(c => c.id === it.category_id);
    const priceTxt = it.pricing_type === "weight"
      ? `${Number(it.price_per_kg || it.price).toFixed(0)} ${cur}/كجم`
      : it.pricing_type === "sizes"
      ? `من ${Number(it.price).toFixed(0)} ${cur} (${it.sizes?.length || 0})`
      : `${Number(it.price).toFixed(0)} ${cur}`;
    const rules = adminStore.getState().settings?.order_rules || {};
    const stInfo = getEffectiveStockInfo(it, rules);
    let stockBadge = "";
    if (stInfo.tracked) {
      if (rules.enableSizeInventory && it.pricing_type === "sizes" && Array.isArray(it.sizes) && it.sizes.length) {
        const breakdown = it.sizes.filter(s => s.stock_qty !== null && s.stock_qty !== undefined && s.stock_qty !== "").map(s => `${s.name_ar}:${s.stock_qty}`).join(" • ");
        stockBadge = `<div style="font-size:0.72rem; color:${stInfo.outOfStock ? "var(--danger)" : "var(--success)"};">📦 إجمالي: ${stInfo.qty}${breakdown ? ` (${esc(breakdown)})` : ""}</div>`;
      } else {
        const clrSum = sumColorStock(getItemColors(it));
        stockBadge = clrSum.tracked
          ? `<div style="font-size:0.72rem; color:${stInfo.outOfStock ? "var(--danger)" : "var(--success)"};">📦 إجمالي: ${stInfo.qty} (${esc(clrSum.breakdown)})</div>`
          : `<div style="font-size:0.72rem; color:${stInfo.outOfStock ? "var(--danger)" : "var(--success)"};">📦 ${stInfo.outOfStock ? "نفد (0)" : `متاح: ${stInfo.qty}`}</div>`;
      }
    }
    return `<tr>
      <td><img class="thumb" src="${esc(it.image_url || IMG_FALLBACK)}" alt="" onerror="this.onerror=null;this.src='${IMG_FALLBACK}'"></td>
      <td><strong>${esc(it.name_ar)}</strong><div style="font-size:0.74rem;color:var(--text-muted);">${esc(it.name_en || "")}</div>${stockBadge}</td>
      <td>${cat ? esc(cat.name_ar) : `<span class="pill warn">يتيم</span>`}</td>
      <td>${esc(priceTxt)}</td>
      <td><code style="font-size:0.76rem;">${esc(it.pos_code || "—")}</code></td>
      <td><code style="font-size:0.76rem;">${esc(it.barcode || "—")}</code></td>
      <td><button type="button" class="btn btn-sm ${it.is_available !== false ? "btn-success" : "btn-danger"}" data-itog="${esc(it.id)}">${it.is_available !== false ? "متاح" : "موقوف"}</button></td>
      <td>
        <div style="display:flex; gap:5px;">
          <button type="button" class="btn btn-sm" data-iedit="${esc(it.id)}">✏️</button>
          <button type="button" class="btn btn-sm btn-danger" data-idel="${esc(it.id)}">🗑️</button>
        </div>
      </td>
    </tr>`;
  }).join("") || `<tr><td colspan="8" style="text-align:center;color:var(--text-muted);">لا توجد أصناف مطابقة.</td></tr>`;

  tbody.querySelectorAll("[data-iedit]").forEach(b => b.addEventListener("click", () => openItemModal(b.dataset.iedit)));
  tbody.querySelectorAll("[data-idel]").forEach(b => b.addEventListener("click", async () => {
    const it = items.find(x => x.id === b.dataset.idel);
    if (!it || !confirm(`حذف الصنف "${it.name_ar}"؟`)) return;
    await repoRef.items.remove(it.id);
    await reloadAdminState(repoRef);
    toast("تم حذف الصنف.", "info");
  }));
  tbody.querySelectorAll("[data-itog]").forEach(b => b.addEventListener("click", async () => {
    const it = items.find(x => x.id === b.dataset.itog);
    if (!it) return;
    await repoRef.items.save({ ...it, is_available: it.is_available === false });
    await reloadAdminState(repoRef);
  }));
}

export function openItemModal(itemId = null) {
  editingItemId = itemId;
  const { categories, items } = adminStore.getState();
  const it = itemId ? items.find(x => x.id === itemId) : null;
  document.getElementById("itemModalTitle").textContent = it ? `تعديل صنف: ${it.name_ar}` : "إضافة صنف جديد";
  const catSel = document.getElementById("itemCatSelect");
  catSel.innerHTML = `<option value="">-- بدون قسم (يتيم) --</option>` + categories.map(c => `<option value="${esc(c.id)}">${esc(c.name_ar)}</option>`).join("");
  catSel.value = it?.category_id || (categories[0]?.id || "");
  document.getElementById("itemNameAr").value = it?.name_ar || "";
  document.getElementById("itemNameEn").value = it?.name_en || "";
  document.getElementById("itemDesc").value = it?.description || "";
  document.getElementById("itemPosCode").value = it?.pos_code || "";
  document.getElementById("itemBarcode").value = it?.barcode || "";
  document.getElementById("itemPrepTime").value = it?.prep_time || "";
  document.getElementById("itemImageUrl").value = it?.image_url || "";
  document.getElementById("itemImagePreview").src = it?.image_url || IMG_FALLBACK;
  document.getElementById("itemAvailable").checked = it ? it.is_available !== false : true;
  const tagsHost = document.getElementById("itemTagsChecklist");
  if (tagsHost) {
    const qfs = Array.isArray(adminStore.getState().settings?.quick_filters) && adminStore.getState().settings.quick_filters.length
      ? adminStore.getState().settings.quick_filters
      : [
          { id: "bestseller", name: "الأكثر طلباً ⭐" },
          { id: "spicy", name: "حار 🌶️" },
          { id: "family", name: "عائلية" },
          { id: "new", name: "جديد ✨" }
        ];
    const itemTags = Array.isArray(it?.tags) ? it.tags : [];
    tagsHost.innerHTML = qfs.filter(t => t.id !== "all").map(t =>
      `<label style="display:inline-flex; align-items:center; gap:5px; font-size:0.82rem; cursor:pointer; padding:3px 7px; border-radius:6px; background:var(--bg-card); border:1px solid var(--border);">
        <input type="checkbox" class="item-tag-cb" value="${esc(t.id)}" ${itemTags.includes(t.id) ? "checked" : ""}> ${esc(t.name)}
      </label>`
    ).join("") || `<span style="font-size:0.78rem; color:var(--text-muted);">لا توجد وسوم — أضفها من الإعدادات.</span>`;
  }
  document.getElementById("itemPrice").value = it?.price ?? "";
  document.getElementById("itemOrigPrice").value = it?.original_price || "";
  document.getElementById("itemPricePerKg").value = it?.price_per_kg || it?.price || "";
  document.getElementById("itemWeightPresets").value = (it?.weight_presets || [0.25, 0.5, 0.75, 1]).join(", ");
  document.getElementById("itemPricingType").value = it?.pricing_type || "unit";
  const rules = adminStore.getState().settings?.order_rules || {};
  const sizeModeSel = document.getElementById("itemSizeMode");
  if (sizeModeSel) {
    sizeModeSel.value = it?.size_mode || (rules.enableApparelSizes ? "apparel" : "size");
    sizeModeSel.style.display = (rules.enableApparelSizes || it?.size_mode === "apparel") ? "" : "none";
  }
  const presetBtn = document.getElementById("itemAddApparelPresetsBtn");
  if (presetBtn) presetBtn.style.display = (rules.enableApparelSizes || it?.size_mode === "apparel") ? "" : "none";
  const trackCb = document.getElementById("itemTrackStock");
  if (trackCb) trackCb.checked = Boolean(it?.track_stock);
  const stockQtyEl = document.getElementById("itemStockQty");
  if (stockQtyEl) stockQtyEl.value = (it?.stock_qty === null || it?.stock_qty === undefined) ? "" : String(it.stock_qty);
  const prepWrap = document.getElementById("itemPrepTimeWrap");
  if (prepWrap) prepWrap.style.display = getDefaultShowPrepTime(adminStore.getState().place, rules) ? "" : "none";
  const quickCatWrap = document.getElementById("itemQuickCatWrap");
  if (quickCatWrap) quickCatWrap.style.display = "none";
  draftSizes = Array.isArray(it?.sizes) ? JSON.parse(JSON.stringify(it.sizes)) : [];
  draftOptionGroups = Array.isArray(it?.option_groups)
    ? JSON.parse(JSON.stringify(it.option_groups)).map(g => ({ ...g, id: g.id || generateUuid() }))
    : [];
  draftAddons = Array.isArray(it?.addons) ? JSON.parse(JSON.stringify(it.addons)) : [];
  draftGallery = Array.isArray(it?.gallery_urls) ? it.gallery_urls.filter(Boolean).slice(0, MAX_ITEM_GALLERY_EXTRA) : [];
  draftItemColors = normalizeColorList(it?.colors || []);
  const galIn = document.getElementById("itemGalleryUrlInput");
  if (galIn) galIn.value = "";
  const clrIn = document.getElementById("itemNewColorName");
  if (clrIn) clrIn.value = "";
  const ogSec = document.getElementById("itemOptionGroupsSection");
  if (ogSec) ogSec.style.display = (rules.enableOptionGroups !== false || draftOptionGroups.length > 0) ? "" : "none";
  const clrToggle = document.getElementById("itemEnableColorsToggle");
  if (clrToggle) clrToggle.checked = draftItemColors.length > 0;
  const galToggle = document.getElementById("itemEnableGalleryToggle");
  if (galToggle) galToggle.checked = draftGallery.length > 0;
  togglePricingFields(it?.pricing_type || "unit");
  renderSizesDraft();
  renderItemColorsDraft();
  renderOptionGroupsDraft();
  renderAddonsDraft();
  renderGalleryDraft();
  syncItemOptionalSectionsUI();
  syncItemStockModeUI();
  document.getElementById("itemModalBackdrop").classList.add("open");
  setTimeout(() => document.getElementById("itemNameAr")?.focus(), 40);
}

async function refreshQuickStockWaitlist() {
  const place = adminStore.getState().place;
  if (!place) { cachedWaitlist = []; cachedMovements = []; return; }
  const mvFilter = document.getElementById("quickStockMovementsFilter")?.value || "all";
  const [wl, mvs] = await Promise.all([
    repoRef?.waitlist ? repoRef.waitlist.list(place.id, { status: "waiting" }).catch(() => []) : Promise.resolve([]),
    (repoRef?.inventory?.listMovements && isWebMasterStockMode(place))
      ? repoRef.inventory.listMovements(place.id, { movementType: mvFilter, limit: 60 }).catch(() => [])
      : Promise.resolve([])
  ]);
  cachedWaitlist = wl || [];
  cachedMovements = mvs || [];
}

async function renderQuickStockModal() {
  const host = document.getElementById("quickStockListHost");
  const wlHost = document.getElementById("quickWaitlistHost");
  const summaryBar = document.getElementById("quickStockSummaryBar");
  const catSel = document.getElementById("quickStockCategoryFilter");
  if (!host || !wlHost) return;
  const { place, items, categories, settings } = adminStore.getState();
  const rules = settings?.order_rules || {};
  const waitingByItem = new Map();
  (cachedWaitlist || []).forEach(w => {
    waitingByItem.set(w.item_id, (waitingByItem.get(w.item_id) || 0) + 1);
  });

  if (catSel) {
    const prevCat = catSel.value || "";
    const orphanCount = (items || []).filter(i => !i.category_id || !(categories || []).some(c => c.id === i.category_id)).length;
    catSel.innerHTML = `<option value="">— اختر القسم —</option>` +
      (categories || []).map(c => `<option value="${esc(c.id)}">${esc(c.name_ar)} (${(items || []).filter(i => i.category_id === c.id).length})</option>`).join("") +
      (orphanCount ? `<option value="__orphans__">⚠️ بدون قسم (${orphanCount})</option>` : "");
    if (Array.from(catSel.options).some(o => o.value === prevCat)) catSel.value = prevCat;
  }

  let trackedCount = 0;
  let outCount = 0;
  let lowCount = 0;
  (items || []).forEach(it => {
    const info = getEffectiveStockInfo(it, rules);
    if (info.tracked) {
      trackedCount++;
      if (info.outOfStock) outCount++;
      if (info.qty <= 5) lowCount++;
    }
  });

  if (summaryBar) {
    summaryBar.innerHTML = `
      <button type="button" class="btn" style="flex-direction:column; gap:2px; padding:8px 10px;" data-qs-kpi="tracked">
        <span style="font-size:0.74rem; color:var(--text-muted);">أصناف متتبعة</span>
        <strong style="font-size:1.15rem; color:var(--accent);">${trackedCount}</strong>
      </button>
      <button type="button" class="btn" style="flex-direction:column; gap:2px; padding:8px 10px;" data-qs-kpi="out">
        <span style="font-size:0.74rem; color:var(--text-muted);">🔴 نفدت (0)</span>
        <strong style="font-size:1.15rem; color:var(--danger);">${outCount}</strong>
      </button>
      <button type="button" class="btn" style="flex-direction:column; gap:2px; padding:8px 10px;" data-qs-kpi="low">
        <span style="font-size:0.74rem; color:var(--text-muted);">🟠 منخفضة (≤ 5)</span>
        <strong style="font-size:1.15rem; color:var(--warning);">${lowCount}</strong>
      </button>
      <button type="button" class="btn" style="flex-direction:column; gap:2px; padding:8px 10px;" data-qs-kpi="waitlist">
        <span style="font-size:0.74rem; color:var(--text-muted);">🔔 قائمة انتظار</span>
        <strong style="font-size:1.15rem; color:var(--success);">${(cachedWaitlist || []).length}</strong>
      </button>`;
    summaryBar.querySelectorAll("[data-qs-kpi]").forEach(btn => btn.addEventListener("click", () => {
      const k = btn.dataset.qsKpi;
      if (k === "waitlist") {
        setQuickStockTab("waitlist");
        return;
      }
      const fltEl = document.getElementById("quickStockFilter");
      if (fltEl) fltEl.value = k;
      setQuickStockTab("stock");
      renderQuickStockModal();
    }));
  }

  const wlBadge = document.getElementById("qsTabWaitlistBadge");
  if (wlBadge) wlBadge.textContent = String((cachedWaitlist || []).length);
  const mvBadge = document.getElementById("qsTabMovementsBadge");
  if (mvBadge) mvBadge.textContent = String((cachedMovements || []).length);

  const q = (document.getElementById("quickStockSearch")?.value || "").trim().toLowerCase();
  const catId = document.getElementById("quickStockCategoryFilter")?.value || "";
  const flt = document.getElementById("quickStockFilter")?.value || "idle";

  const showPrompt = !q && !catId && flt === "idle";
  if (showPrompt) {
    host.innerHTML = `<div style="padding:20px 14px; text-align:center; border:1px dashed var(--border); border-radius:10px; background:var(--bg-input); color:var(--text-secondary);">
      <div style="font-size:0.9rem; font-weight:700; margin-bottom:6px;">ابحث باسم الصنف / الباركود، أو اختر قسماً أو حالة لعرض الأصناف وتعديل كمياتها</div>
      <div style="font-size:0.78rem; color:var(--text-muted); margin-bottom:10px;">الأصناف مخفية افتراضياً لإبقاء الشاشة خفيفة وسريعة حتى مع مئات المنتجات.</div>
      <div style="display:flex; gap:6px; justify-content:center; flex-wrap:wrap;">
        <button type="button" class="btn btn-sm" id="quickStockShowOutBtn">🔴 النافدة (${outCount})</button>
        <button type="button" class="btn btn-sm" id="quickStockShowLowBtn">🟠 المنخفضة (${lowCount})</button>
        <button type="button" class="btn btn-sm btn-primary" id="quickStockShowAllBtn">📋 عرض كل الأصناف (${(items || []).length})</button>
      </div>
    </div>`;
    host.querySelector("#quickStockShowOutBtn")?.addEventListener("click", () => {
      document.getElementById("quickStockFilter").value = "out";
      renderQuickStockModal();
    });
    host.querySelector("#quickStockShowLowBtn")?.addEventListener("click", () => {
      document.getElementById("quickStockFilter").value = "low";
      renderQuickStockModal();
    });
    host.querySelector("#quickStockShowAllBtn")?.addEventListener("click", () => {
      document.getElementById("quickStockFilter").value = "all";
      renderQuickStockModal();
    });
  } else {
    const filtered = (items || []).filter(it => {
      if (catId === "__orphans__") {
        const isOrphan = !it.category_id || !(categories || []).some(c => c.id === it.category_id);
        if (!isOrphan) return false;
      } else if (catId && it.category_id !== catId) {
        return false;
      }
      if (q) {
        const hay = `${it.name_ar || ""} ${it.name_en || ""} ${it.barcode || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      const info = getEffectiveStockInfo(it, rules);
      const waitCnt = waitingByItem.get(it.id) || 0;
      if (flt === "out") return info.tracked && info.outOfStock;
      if (flt === "low") return info.tracked && info.qty <= 5;
      if (flt === "waitlist") return waitCnt > 0;
      if (flt === "tracked") return info.tracked;
      return true;
    });

    host.innerHTML = filtered.map(it => {
    const waitCnt = waitingByItem.get(it.id) || 0;
    const isSizes = rules.enableSizeInventory && it.pricing_type === "sizes" && Array.isArray(it.sizes) && it.sizes.length > 0;
    if (isSizes) {
      const sizeRows = it.sizes.map(sz => `
        <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; padding:4px 0; border-top:1px dashed var(--border);">
          <span style="font-size:0.84rem;">${esc(sz.name_ar || sz.name)} <small style="color:var(--text-muted);">(${Number(sz.price || 0)})</small></span>
          <div style="display:flex; gap:4px; align-items:center;">
            <input type="number" min="0" step="1" class="input" style="width:82px; padding:4px 6px;" data-qs-sz-inp="${esc(it.id)}::${esc(sz.id)}" value="${sz.stock_qty ?? ""}" placeholder="∞">
            <button type="button" class="btn btn-sm btn-primary" data-qs-sz-save="${esc(it.id)}::${esc(sz.id)}">💾</button>
          </div>
        </div>`).join("");
      const sumInfo = getEffectiveStockInfo(it, rules);
      return `<div style="padding:10px; border:1px solid var(--border); border-radius:10px; margin-bottom:8px;">
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px; margin-bottom:4px;">
          <strong>${esc(it.name_ar)} ${it.size_mode === "apparel" ? '<span class="pill">مقاسات</span>' : ""}</strong>
          <div style="display:flex; gap:6px; align-items:center;">
            ${sumInfo.tracked ? `<span class="pill ${sumInfo.outOfStock ? "err" : "ok"}">إجمالي المتاح: ${sumInfo.qty}</span>` : ""}
            ${waitCnt ? `<span class="pill warn">🔔 ${waitCnt} منتظر</span>` : ""}
          </div>
        </div>
        ${sizeRows}
      </div>`;
    }
    const unitColors = getItemColors(it);
    const unitClrSum = sumColorStock(unitColors);
    if (unitClrSum.tracked) {
      const clrRows = unitColors.map((c, ci) => `
        <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; padding:4px 0; border-top:1px dashed var(--border);">
          <span style="display:inline-flex; align-items:center; gap:6px; font-size:0.84rem;"><span style="width:12px; height:12px; border-radius:50%; background:${esc(c.hex)}; border:1px solid rgba(0,0,0,0.25); display:inline-block;"></span>${esc(c.name)}</span>
          <div style="display:flex; gap:4px; align-items:center;">
            <input type="number" min="0" step="1" class="input" style="width:82px; padding:4px 6px;" data-qs-clr-inp="${esc(it.id)}::${ci}" value="${c.qty ?? ""}" placeholder="∞">
            <button type="button" class="btn btn-sm btn-primary" data-qs-clr-save="${esc(it.id)}::${ci}">💾</button>
          </div>
        </div>`).join("");
      const sumInfo = getEffectiveStockInfo(it, rules);
      return `<div style="padding:10px; border:1px solid var(--border); border-radius:10px; margin-bottom:8px;">
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px; margin-bottom:4px;">
          <strong>${esc(it.name_ar)} <span class="pill">ألوان</span></strong>
          <div style="display:flex; gap:6px; align-items:center;">
            <span class="pill ${sumInfo.outOfStock ? "err" : "ok"}">إجمالي المتاح: ${sumInfo.qty}</span>
            ${waitCnt ? `<span class="pill warn">🔔 ${waitCnt} منتظر</span>` : ""}
          </div>
        </div>
        ${clrRows}
      </div>`;
    }
    return `<div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; padding:8px 10px; border:1px solid var(--border); border-radius:10px; margin-bottom:6px;">
      <div>
        <strong>${esc(it.name_ar)}</strong>
        ${it.barcode ? `<code style="font-size:0.72rem; margin-inline-start:6px;">${esc(it.barcode)}</code>` : ""}
        ${waitCnt ? `<span class="pill warn" style="margin-inline-start:6px;">🔔 ${waitCnt} منتظر</span>` : ""}
      </div>
      <div style="display:flex; gap:5px; align-items:center;">
        <input type="number" min="0" step="1" class="input" style="width:90px; padding:4px 8px;" data-qs-inp="${esc(it.id)}" value="${it.stock_qty ?? ""}" placeholder="∞">
        <button type="button" class="btn btn-sm btn-primary" data-qs-save="${esc(it.id)}">💾 حفظ</button>
      </div>
    </div>`;
  }).join("") || `<div style="padding:12px; text-align:center; color:var(--text-muted);">لا توجد أصناف مطابقة للفلتر.</div>`;

  host.querySelectorAll("[data-qs-clr-save]").forEach(btn => btn.addEventListener("click", async () => {
    const [itemId, ciStr] = btn.dataset.qsClrSave.split("::");
    const ci = Number(ciStr);
    const it = adminStore.getState().items.find(x => x.id === itemId);
    if (!it) return;
    const inp = host.querySelector(`[data-qs-clr-inp="${itemId}::${ci}"]`);
    const nextQty = (inp?.value === "" || inp?.value === undefined) ? null : Math.max(0, Math.floor(Number(inp.value) || 0));
    const colors = getItemColors(it);
    if (!colors[ci]) return;
    const prevQty = colors[ci].qty;
    const wasZero = prevQty !== null && prevQty <= 0;
    const nextColors = colors.map((c, idx) => idx === ci ? { ...c, qty: nextQty } : c);
    const sum = sumColorStock(nextColors);
    const totalQty = sum.tracked ? sum.total : null;
    const mvType = document.getElementById("quickStockReason")?.value || "adjustment";
    const mvNote = (document.getElementById("quickStockNote")?.value || "").trim();
    await repoRef.items.save({ ...it, colors: nextColors, track_stock: sum.tracked, stock_qty: totalQty });
    if (nextQty !== null && repoRef.inventory?.recordMovement) {
      await repoRef.inventory.recordMovement({
        place_id: place.id,
        item_id: it.id,
        item_name: it.name_ar || "",
        size_name: `اللون: ${colors[ci].name}`,
        movement_type: mvType,
        delta_qty: prevQty !== null ? nextQty - prevQty : nextQty,
        qty_before: prevQty,
        qty_after: nextQty,
        note: mvNote,
        actor_label: "لوحة التحكم"
      }, { stockSourceMode: place?.stock_source_mode || "web_master" });
    }
    await reloadAdminState(repoRef);
    await refreshQuickStockWaitlist();
    await renderQuickStockModal();
    const waiters = cachedWaitlist.filter(w => w.item_id === it.id);
    if (wasZero && nextQty !== null && nextQty > 0 && waiters.length) {
      toast(`🔔 توفر «${it.name_ar} (${colors[ci].name})» — يوجد ${waiters.length} عميل ينتظر إشعار واتساب!`, "warning", 7000);
    } else {
      toast(`✅ تم تحديث كمية اللون «${colors[ci].name}» (الإجمالي: ${totalQty ?? "∞"}).`, "success");
    }
  }));

  host.querySelectorAll("[data-qs-save]").forEach(btn => btn.addEventListener("click", async () => {
    const itemId = btn.dataset.qsSave;
    const it = adminStore.getState().items.find(x => x.id === itemId);
    if (!it) return;
    const inp = host.querySelector(`[data-qs-inp="${itemId}"]`);
    const nextQty = (inp?.value === "" || inp?.value === undefined) ? null : Math.max(0, Math.floor(Number(inp.value) || 0));
    const wasZero = (it.stock_qty !== null && it.stock_qty !== undefined && Number(it.stock_qty) <= 0);
    const prevQty = (it.stock_qty === null || it.stock_qty === undefined) ? null : Math.max(0, Math.floor(Number(it.stock_qty) || 0));
    const mvType = document.getElementById("quickStockReason")?.value || "adjustment";
    const mvNote = (document.getElementById("quickStockNote")?.value || "").trim();
    await repoRef.items.save({ ...it, track_stock: nextQty !== null, stock_qty: nextQty });
    if (nextQty !== null && repoRef.inventory?.recordMovement) {
      await repoRef.inventory.recordMovement({
        place_id: place.id,
        item_id: it.id,
        item_name: it.name_ar || "",
        movement_type: mvType,
        delta_qty: prevQty !== null ? nextQty - prevQty : nextQty,
        qty_before: prevQty,
        qty_after: nextQty,
        note: mvNote,
        actor_label: "لوحة التحكم"
      }, { stockSourceMode: place?.stock_source_mode || "web_master" });
    }
    await reloadAdminState(repoRef);
    await refreshQuickStockWaitlist();
    await renderQuickStockModal();
    const waiters = cachedWaitlist.filter(w => w.item_id === it.id);
    if (wasZero && nextQty !== null && nextQty > 0 && waiters.length) {
      toast(`🔔 توفر «${it.name_ar}» — يوجد ${waiters.length} عميل ينتظر إشعار واتساب بالأسفل!`, "warning", 7000);
    } else {
      toast(`✅ تم تحديث كمية «${it.name_ar}».`, "success");
    }
  }));

  host.querySelectorAll("[data-qs-sz-save]").forEach(btn => btn.addEventListener("click", async () => {
    const [itemId, sizeId] = btn.dataset.qsSzSave.split("::");
    const it = adminStore.getState().items.find(x => x.id === itemId);
    if (!it || !Array.isArray(it.sizes)) return;
    const inp = host.querySelector(`[data-qs-sz-inp="${itemId}::${sizeId}"]`);
    const nextQty = (inp?.value === "" || inp?.value === undefined) ? null : Math.max(0, Math.floor(Number(inp.value) || 0));
    const oldSz = it.sizes.find(s => s.id === sizeId);
    const wasZero = oldSz && oldSz.stock_qty !== null && oldSz.stock_qty !== undefined && Number(oldSz.stock_qty) <= 0;
    const nextSizes = it.sizes.map(s => s.id === sizeId ? { ...s, stock_qty: nextQty } : s);
    const prevQty = (oldSz?.stock_qty === null || oldSz?.stock_qty === undefined) ? null : Math.max(0, Math.floor(Number(oldSz.stock_qty) || 0));
    const mvType = document.getElementById("quickStockReason")?.value || "adjustment";
    const mvNote = (document.getElementById("quickStockNote")?.value || "").trim();
    await repoRef.items.save({ ...it }, { sizes: nextSizes });
    if (nextQty !== null && repoRef.inventory?.recordMovement) {
      await repoRef.inventory.recordMovement({
        place_id: place.id,
        item_id: it.id,
        item_name: it.name_ar || "",
        size_id: oldSz?.id || null,
        size_name: oldSz?.name_ar || "",
        movement_type: mvType,
        delta_qty: prevQty !== null ? nextQty - prevQty : nextQty,
        qty_before: prevQty,
        qty_after: nextQty,
        note: mvNote,
        actor_label: "لوحة التحكم"
      }, { stockSourceMode: place?.stock_source_mode || "web_master" });
    }
    await reloadAdminState(repoRef);
    await refreshQuickStockWaitlist();
    await renderQuickStockModal();
    const waiters = cachedWaitlist.filter(w => w.item_id === it.id);
    if (wasZero && nextQty !== null && nextQty > 0 && waiters.length) {
      toast(`🔔 توفر «${it.name_ar} (${oldSz?.name_ar || ""})» — يوجد ${waiters.length} عميل ينتظر إشعار واتساب!`, "warning", 7000);
    } else {
      toast(`✅ تم تحديث مخزون المقاس «${oldSz?.name_ar || ""}».`, "success");
    }
  }));
  }

  wlHost.innerHTML = (cachedWaitlist || []).map(w => {
    const it = (items || []).find(x => x.id === w.item_id);
    const szObj = (it?.sizes || []).find(s => (w.size_id && s.id === w.size_id) || (w.size_name && s.name_ar === w.size_name));
    const info = it ? getEffectiveStockInfo(it, rules, szObj || null) : { tracked: false, outOfStock: false, qty: null };
    const isNowReady = !info.tracked || !info.outOfStock;
    const msg = buildBackInStockMessage(rules.backInStockTemplate, {
      customerName: w.customer_name || "",
      itemName: w.item_name || it?.name_ar || "",
      sizeName: w.size_name || "",
      placeName: place?.name_ar || "",
      price: szObj ? szObj.price : (it?.price ?? ""),
      currency: place?.currency || "ج.م",
      qty: info.qty ?? ""
    });
    const waUrl = buildBackInStockWhatsAppUrl(w.customer_phone, msg);
    return `<div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; padding:8px 10px; border:1px solid var(--border); border-radius:10px; margin-bottom:6px;">
      <div>
        <strong>${esc(w.customer_name || "عميل")}</strong> — <code dir="ltr">${esc(w.customer_phone)}</code>
        <div style="font-size:0.8rem; color:var(--text-secondary);">${esc(w.item_name || it?.name_ar || "")}${w.size_name ? ` (${esc(w.size_name)})` : ""} • ${isNowReady ? '<span style="color:var(--success);">متوفر الآن ✅</span>' : '<span style="color:var(--warning);">ما زال نافداً ⏳</span>'}</div>
      </div>
      <div style="display:flex; gap:6px;">
        ${waUrl ? `<button type="button" class="btn btn-sm btn-success" data-wl-send="${esc(w.id)}" data-wl-url="${esc(waUrl)}">📲 إرسال واتساب</button>` : ""}
        <button type="button" class="btn btn-sm btn-danger" data-wl-del="${esc(w.id)}">✕</button>
      </div>
    </div>`;
  }).join("") || `<div style="padding:12px; text-align:center; color:var(--text-muted);">لا يوجد عملاء في قائمة الانتظار حالياً.</div>`;

  wlHost.querySelectorAll("[data-wl-send]").forEach(btn => btn.addEventListener("click", async () => {
    window.open(btn.dataset.wlUrl, "_blank", "noopener,noreferrer");
    await repoRef.waitlist.markNotified(btn.dataset.wlSend);
    await refreshQuickStockWaitlist();
    await renderQuickStockModal();
    toast("✅ تم فتح واتساب وتحديث حالة الإشعار.", "success");
  }));
  wlHost.querySelectorAll("[data-wl-del]").forEach(btn => btn.addEventListener("click", async () => {
    await repoRef.waitlist.remove(btn.dataset.wlDel);
    await refreshQuickStockWaitlist();
    await renderQuickStockModal();
  }));

  const mvHost = document.getElementById("quickStockMovementsHost");
  if (mvHost) {
    if (!isWebMasterStockMode(place)) {
      mvHost.innerHTML = `<div style="padding:10px; border-radius:8px; background:var(--bg-input); font-size:0.8rem; color:var(--text-muted);">المتجر مضبوط على وضع <strong>external_pos_master</strong> — تُدار حركات المخزون من برنامج الكاشير الخارجي.</div>`;
    } else if (!cachedMovements.length) {
      mvHost.innerHTML = `<div style="padding:10px; text-align:center; font-size:0.8rem; color:var(--text-muted);">لا توجد حركات مخزون مسجّلة بعد.</div>`;
    } else {
      mvHost.innerHTML = cachedMovements.map(m => {
        const lbl = STOCK_MOVEMENT_LABELS[m.movement_type]?.ar || m.movement_type;
        const delta = Number(m.delta_qty || 0);
        const deltaColor = delta >= 0 ? "var(--success)" : "var(--danger)";
        const dt = m.created_at ? new Date(m.created_at).toLocaleString("ar-EG", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" }) : "";
        return `<div style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding:6px 8px; border-bottom:1px solid var(--border); font-size:0.78rem;">
          <div>
            <strong>${esc(m.item_name || "صنف")}</strong>${m.size_name ? ` <small>(${esc(m.size_name)})</small>` : ""}
            <span class="pill" style="margin-inline-start:6px;">${esc(lbl)}</span>
            ${m.note ? `<div style="color:var(--text-muted); font-size:0.72rem;">${esc(m.note)}</div>` : ""}
          </div>
          <div style="text-align:end; white-space:nowrap;">
            <strong style="color:${deltaColor}; direction:ltr; display:inline-block;">${delta >= 0 ? "+" : ""}${delta}</strong>
            ${m.qty_before !== null && m.qty_after !== null ? `<div style="color:var(--text-muted); font-size:0.7rem;">${m.qty_before} ← ${m.qty_after}</div>` : ""}
            <div style="color:var(--text-muted); font-size:0.68rem;">${esc(dt)}</div>
          </div>
        </div>`;
      }).join("");
    }
  }
}

export function initItemsTab(repo) {
  repoRef = repo;
  if (tabBound) return;
  tabBound = true;
  document.getElementById("addItemBtn")?.addEventListener("click", () => openItemModal(null));
  document.getElementById("itemsSearchInput")?.addEventListener("input", renderItemsTab);
  document.getElementById("itemsCategoryFilter")?.addEventListener("change", renderItemsTab);
  document.getElementById("itemModalCloseBtn")?.addEventListener("click", () => document.getElementById("itemModalBackdrop").classList.remove("open"));
  document.getElementById("itemPricingType")?.addEventListener("change", e => togglePricingFields(e.target.value));
  document.getElementById("itemAddSizeBtn")?.addEventListener("click", () => {
    draftSizes.push({ name_ar: "", price: 0, stock_qty: null, is_active: true, pos_code: "", barcode: "" });
    renderSizesDraft();
  });
  document.getElementById("itemAddOptionGroupBtn")?.addEventListener("click", () => {
    draftOptionGroups.push({
      id: generateUuid(),
      name_ar: "",
      name_en: "",
      selection_mode: "single",
      is_required: true,
      min_select: 1,
      max_select: 1,
      is_active: true
    });
    renderOptionGroupsDraft();
    renderAddonsDraft();
  });
  document.getElementById("itemAddAddonBtn")?.addEventListener("click", () => {
    draftAddons.push({ name_ar: "", name_en: "", group_id: null, price: 0, is_active: true });
    renderAddonsDraft();
  });
  document.getElementById("itemGenSizeBarcodesBtn")?.addEventListener("click", () => {
    const used = new Set();
    adminStore.getState().items.forEach(i => {
      if (i.barcode) used.add(String(i.barcode).trim());
      (i.sizes || []).forEach(s => { if (s.barcode) used.add(String(s.barcode).trim()); });
    });
    const pBc = (document.getElementById("itemBarcode")?.value || "").trim();
    if (pBc) used.add(pBc);
    draftSizes.forEach(s => { if (s.barcode) used.add(String(s.barcode).trim()); });
    let generated = 0;
    draftSizes.forEach(s => {
      if (!String(s.barcode || "").trim()) {
        const nextBc = generateUniqueBarcode(used);
        used.add(nextBc);
        s.barcode = nextBc;
        generated++;
      }
    });
    renderSizesDraft();
    toast(generated ? `🏷️ تم توليد ${generated} باركود فرعي فريد للأحجام.` : "كل الأحجام تملك باركود فرعي بالفعل.", generated ? "success" : "info");
  });
  document.getElementById("itemQuickAddCatBtn")?.addEventListener("click", () => {
    const wrap = document.getElementById("itemQuickCatWrap");
    if (!wrap) return;
    wrap.style.display = wrap.style.display === "none" ? "block" : "none";
    if (wrap.style.display === "block") document.getElementById("itemQuickCatAr")?.focus();
  });
  document.getElementById("itemQuickCatCancelBtn")?.addEventListener("click", () => {
    const wrap = document.getElementById("itemQuickCatWrap");
    if (wrap) wrap.style.display = "none";
  });
  document.getElementById("itemQuickCatSaveBtn")?.addEventListener("click", async () => {
    const { place, categories, settings } = adminStore.getState();
    const ar = (document.getElementById("itemQuickCatAr")?.value || "").trim();
    let en = (document.getElementById("itemQuickCatEn")?.value || "").trim();
    if (!place || !ar) { toast("أدخل اسم القسم بالعربية.", "error"); return; }
    try {
      if (!en && settings?.order_rules?.autoTranslateEn !== false) en = await autoTranslateArabicToEnglish(ar);
      const savedCat = await repoRef.categories.save({
        place_id: place.id,
        name_ar: ar,
        name_en: en,
        sort_order: categories.length,
        is_active: true
      });
      await reloadAdminState(repoRef);
      const sel = document.getElementById("itemCatSelect");
      if (sel) {
        sel.innerHTML = adminStore.getState().categories.map(c => `<option value="${esc(c.id)}">${esc(c.name_ar)}</option>`).join("");
        if (savedCat?.id) sel.value = savedCat.id;
      }
      document.getElementById("itemQuickCatAr").value = "";
      document.getElementById("itemQuickCatEn").value = "";
      document.getElementById("itemQuickCatWrap").style.display = "none";
      toast(`✅ تمت إضافة القسم «${ar}» واختياره.`, "success");
    } catch (err) {
      logError({ page: "admin.html", action: "quick_add_category", message: err?.message || String(err), detail: err });
      toast("❌ تعذر إضافة القسم: " + (err?.message || err), "error");
    }
  });
  document.getElementById("itemAddApparelPresetsBtn")?.addEventListener("click", () => {
    const basePrice = Number(document.getElementById("itemPrice")?.value || 0);
    const existingNames = new Set(draftSizes.map(s => String(s.name_ar || "").trim().toUpperCase()));
    ["S", "M", "L", "XL", "XXL"].forEach(szName => {
      if (!existingNames.has(szName)) {
        draftSizes.push({ name_ar: szName, name_en: szName, price: basePrice, stock_qty: 0, pos_code: "", barcode: "" });
      }
    });
    const modeSel = document.getElementById("itemSizeMode");
    if (modeSel) modeSel.value = "apparel";
    renderSizesDraft();
    toast("👕 تمت إضافة المقاسات (S–XXL) — حدّد السعر والمخزون لكل مقاس.", "info");
  });
  document.getElementById("openQuickStockBtn")?.addEventListener("click", async () => {
    const sEl = document.getElementById("quickStockSearch");
    const cEl = document.getElementById("quickStockCategoryFilter");
    const fEl = document.getElementById("quickStockFilter");
    if (sEl) sEl.value = "";
    if (cEl) cEl.value = "";
    if (fEl) fEl.value = "idle";
    setQuickStockTab("stock");
    await refreshQuickStockWaitlist();
    await renderQuickStockModal();
    document.getElementById("quickStockModalBackdrop")?.classList.add("open");
  });
  document.querySelectorAll("#quickStockTabsBar [data-qs-tab]").forEach(btn => {
    btn.addEventListener("click", () => setQuickStockTab(btn.dataset.qsTab));
  });
  document.getElementById("quickStockCloseBtn")?.addEventListener("click", () => {
    document.getElementById("quickStockModalBackdrop")?.classList.remove("open");
  });
  document.getElementById("quickStockSearch")?.addEventListener("input", renderQuickStockModal);
  document.getElementById("quickStockCategoryFilter")?.addEventListener("change", renderQuickStockModal);
  document.getElementById("quickStockFilter")?.addEventListener("change", renderQuickStockModal);
  document.getElementById("itemTrackStock")?.addEventListener("change", () => {
    renderSizesDraft();
    renderItemColorsDraft();
    syncItemStockModeUI();
  });
  document.getElementById("itemEnableColorsToggle")?.addEventListener("change", () => {
    syncItemOptionalSectionsUI();
    syncItemStockModeUI();
  });
  document.getElementById("itemEnableGalleryToggle")?.addEventListener("change", () => {
    syncItemOptionalSectionsUI();
  });
  document.getElementById("quickStockRefreshBtn")?.addEventListener("click", async () => {
    await refreshQuickStockWaitlist();
    await renderQuickStockModal();
  });
  document.getElementById("quickStockMovementsFilter")?.addEventListener("change", async () => {
    await refreshQuickStockWaitlist();
    await renderQuickStockModal();
  });
  document.getElementById("itemGenBarcodeBtn")?.addEventListener("click", () => {
    const used = new Set(adminStore.getState().items.map(i => String(i.barcode || "").trim()).filter(Boolean));
    document.getElementById("itemBarcode").value = generateUniqueBarcode(used);
  });
  document.getElementById("itemImageFile")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const { validateUploadedImageFile } = await import("../../core/html.js");
    const chk = validateUploadedImageFile(file);
    if (!chk.ok) { toast(chk.error, "error", 5500); e.target.value = ""; return; }
    const { dataUrl, originalBytes, compressedBytes, savedPct } = await readAndCompressImageFileWithStats(file, { maxWidth: 720, maxHeight: 720, quality: 0.82, maxBytes: 70000 });
    const uploaded = await resolveImageUploadTarget({ repo: repoRef, place: adminStore.getState().place, folder: "items", dataUrl });
    const finalUrl = uploaded.url || dataUrl;
    document.getElementById("itemImageUrl").value = finalUrl;
    document.getElementById("itemImagePreview").src = finalUrl;
    const stNote = uploaded.storage === "supabase_storage" ? " • رُفعت إلى Storage ☁️" : "";
    toast(`🗜️ تم ضغط صورة الصنف: ${Math.round(originalBytes / 1024)} KB ← ${Math.round(compressedBytes / 1024)} KB (توفير ${savedPct}%)${stNote}`, "info", 4500);
  });
  const addItemColor = () => {
    const nEl = document.getElementById("itemNewColorName");
    const hEl = document.getElementById("itemNewColorHex");
    const raw = (nEl?.value || "").trim();
    if (!raw) return;
    const parts = raw.split(/[,،|]+/).map(x => x.trim()).filter(Boolean);
    const toAdd = parts.length === 1
      ? [{ name: parts[0], hex: hEl?.value || guessColorHex(parts[0]), qty: null }]
      : normalizeColorList(raw);
    draftItemColors = normalizeColorList([...draftItemColors, ...toAdd]);
    if (nEl) nEl.value = "";
    renderItemColorsDraft();
  };
  document.getElementById("itemAddColorBtn")?.addEventListener("click", addItemColor);
  document.getElementById("itemNewColorName")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); addItemColor(); }
  });
  document.getElementById("itemGalleryAddUrlBtn")?.addEventListener("click", () => {
    const inp = document.getElementById("itemGalleryUrlInput");
    const url = (inp?.value || "").trim();
    if (!url) return;
    if (draftGallery.length >= MAX_ITEM_GALLERY_EXTRA) {
      toast(`الحد الأقصى ${MAX_ITEM_GALLERY_EXTRA} صور إضافية (إجمالي 4 مع الصورة الرئيسية).`, "warning");
      return;
    }
    draftGallery.push(url);
    inp.value = "";
    renderGalleryDraft();
  });
  document.getElementById("itemGalleryFile")?.addEventListener("change", async (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    const { validateUploadedImageFile } = await import("../../core/html.js");
    let added = 0;
    for (const file of files) {
      if (draftGallery.length >= MAX_ITEM_GALLERY_EXTRA) {
        toast(`تم الوصول للحد الأقصى (${MAX_ITEM_GALLERY_EXTRA} صور إضافية).`, "warning");
        break;
      }
      const chk = validateUploadedImageFile(file);
      if (!chk.ok) { toast(chk.error, "error", 5000); continue; }
      const { dataUrl } = await readAndCompressImageFileWithStats(file, { maxWidth: 720, maxHeight: 720, quality: 0.82, maxBytes: 70000 });
      const uploaded = await resolveImageUploadTarget({ repo: repoRef, place: adminStore.getState().place, folder: "items", dataUrl });
      draftGallery.push(uploaded.url || dataUrl);
      added++;
    }
    e.target.value = "";
    renderGalleryDraft();
    if (added > 0) toast(`🖼️ تمت إضافة ${added} صورة إضافية للصنف.`, "success");
  });

  document.getElementById("bulkBarcodesBtn")?.addEventListener("click", async () => {
    const { items } = adminStore.getState();
    const res = assignMissingBarcodes(items);
    if (!res.generated) { toast("جميع الأصناف تملك باركود بالفعل.", "info"); return; }
    for (const it of res.items) {
      const orig = items.find(x => x.id === it.id);
      if (orig && orig.barcode !== it.barcode) await repoRef.items.save(it);
    }
    await reloadAdminState(repoRef);
    toast(`✅ تم توليد باركود EAN-13 فريد لـ ${res.generated} صنف.`, "success");
  });

  document.getElementById("itemSaveBtn")?.addEventListener("click", async () => {
    const { place, items } = adminStore.getState();
    const existing = editingItemId ? items.find(i => i.id === editingItemId) : null;
    const pType = document.getElementById("itemPricingType").value;
    const validSizes = pType === "sizes" ? draftSizes.filter(s => s.name_ar?.trim() && Number(s.price) > 0) : [];
    const price = pType === "weight"
      ? Number(document.getElementById("itemPricePerKg").value || 0)
      : pType === "sizes" && validSizes.length
      ? Math.min(...validSizes.map(s => Number(s.price)))
      : Number(document.getElementById("itemPrice").value || 0);
    const weightPresets = document.getElementById("itemWeightPresets").value.split(/[,،\s]+/).map(Number).filter(n => n > 0);
    try {
      let itemImgUrl = document.getElementById("itemImageUrl").value.trim();
      if (itemImgUrl.startsWith("data:image/") && itemImgUrl.length > 95000) {
        itemImgUrl = await compressImageDataUrl(itemImgUrl, { maxWidth: 720, maxHeight: 720, quality: 0.82, maxBytes: 70000 });
      }
      const rawStockVal = document.getElementById("itemStockQty")?.value;
      const trackStock = Boolean(document.getElementById("itemTrackStock")?.checked);
      const colorsEnabledNow = pType !== "sizes" && Boolean(document.getElementById("itemEnableColorsToggle")?.checked);
      const galleryEnabledNow = Boolean(document.getElementById("itemEnableGalleryToggle")?.checked);
      let parsedStockQty = null;
      let colorsToSave = colorsEnabledNow ? draftItemColors : [];
      if (!trackStock) {
        parsedStockQty = null;
        colorsToSave = colorsToSave.map(({ qty, ...rest }) => rest);
      } else if (colorsEnabledNow && colorsToSave.length > 0) {
        const clrSum = sumColorStock(colorsToSave);
        parsedStockQty = clrSum.tracked ? clrSum.total : null;
      } else {
        parsedStockQty = (rawStockVal === "" || rawStockVal === undefined) ? null : Math.max(0, Math.floor(Number(rawStockVal) || 0));
      }
      const sizeMode = document.getElementById("itemSizeMode")?.value === "apparel" ? "apparel" : "size";
      const prevWasZero = existing && existing.stock_qty !== null && existing.stock_qty !== undefined && Number(existing.stock_qty) <= 0;
      const nameAr = document.getElementById("itemNameAr").value.trim();
      let nameEn = document.getElementById("itemNameEn").value.trim();
      const rulesNow = adminStore.getState().settings?.order_rules || {};
      if (!nameEn && nameAr && rulesNow.autoTranslateEn !== false) {
        nameEn = await autoTranslateArabicToEnglish(nameAr);
        if (nameEn) document.getElementById("itemNameEn").value = nameEn;
      }
      const validOptionGroups = (draftOptionGroups || [])
        .filter(g => String(g.name_ar || "").trim())
        .map(g => ({ ...g, id: g.id || generateUuid() }));
      const validAddons = (draftAddons || []).filter(a => String(a.name_ar || "").trim());
      if (rulesNow.autoTranslateEn !== false) {
        for (const g of validOptionGroups) {
          if (!String(g.name_en || "").trim()) g.name_en = await autoTranslateArabicToEnglish(g.name_ar).catch(() => "");
        }
        for (const a of validAddons) {
          if (!String(a.name_en || "").trim()) a.name_en = await autoTranslateArabicToEnglish(a.name_ar).catch(() => "");
        }
      }
      const savedItem = await repoRef.items.save({
        ...(existing || {}),
        place_id: place.id,
        category_id: document.getElementById("itemCatSelect").value || null,
        name_ar: nameAr,
        name_en: nameEn,
        description: document.getElementById("itemDesc").value.trim(),
        pos_code: document.getElementById("itemPosCode").value.trim(),
        barcode: document.getElementById("itemBarcode").value.trim(),
        prep_time: document.getElementById("itemPrepTime").value.trim(),
        image_url: itemImgUrl,
        gallery_urls: galleryEnabledNow ? draftGallery.slice(0, MAX_ITEM_GALLERY_EXTRA) : [],
        colors: colorsToSave,
        pricing_type: pType,
        size_mode: sizeMode,
        track_stock: trackStock,
        stock_qty: parsedStockQty,
        price,
        original_price: Number(document.getElementById("itemOrigPrice").value || 0),
        price_per_kg: pType === "weight" ? price : 0,
        weight_presets: weightPresets.length ? weightPresets : [0.25, 0.5, 0.75, 1],
        tags: Array.from(document.querySelectorAll(".item-tag-cb:checked")).map(cb => cb.value),
        is_available: document.getElementById("itemAvailable").checked
      }, { sizes: pType === "sizes" ? validSizes : [], addons: validAddons, optionGroups: validOptionGroups });
      document.getElementById("itemModalBackdrop").classList.remove("open");
      await reloadAdminState(repoRef);
      if (prevWasZero && parsedStockQty !== null && parsedStockQty > 0 && savedItem?.id) {
        const waiting = await repoRef.waitlist?.list(place.id, { status: "waiting", itemId: savedItem.id }).catch(() => []);
        if (waiting?.length) {
          toast(`🔔 يوجد ${waiting.length} عميل ينتظر توفر «${savedItem.name_ar}» — افتح «الجرد السريع والانتظار» لإرسال رسائل واتساب!`, "warning", 7500);
        }
      }
      if (existing && Number(existing.price) !== Number(price)) {
        await repoRef.audit?.log({
          place_id: place.id,
          actor_role: "admin",
          actor_label: "لوحة التحكم",
          action: "item_price_update",
          target_type: "item",
          target_id: existing.id,
          details: { name: existing.name_ar, oldPrice: Number(existing.price), newPrice: Number(price) }
        });
      }
      toast(existing ? "✅ تم تعديل الصنف بنجاح." : "✅ تمت إضافة الصنف بنجاح.", "success");
    } catch (err) {
      logError({ page: "admin.html", action: "save_item", message: err?.message || String(err), detail: err });
      toast("❌ تعذر حفظ الصنف: " + (err?.message || err), "error", 6000);
    }
  });
}
