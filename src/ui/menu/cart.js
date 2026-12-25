/**
 * BederPOS 2027 — Customer Cart, Order Submission, Captain Summary & My Orders.
 * NOTE: Customer cart intentionally has NO print button (printing is cashier-only in Place Hub).
 */
import { store, esc, getCurrency, getLabel, getMyOrdersMode, showToast, refreshDatabaseState } from "./context.js";
import { translateWeightLabel, translateSizeOrTerm, DEFAULT_WHATSAPP_TEMPLATE } from "../../core/i18n.js";
import { calculateCartTotals, roundMoney } from "../../domain/pricing.js";
import { calculateCouponDiscount } from "../../domain/coupons.js";
import { canAddItemsToOrder } from "../../domain/order-addons.js";
import { resolveTableLayout, resolveSizeColumnVisible, buildOrderItemsHtml } from "../../domain/order-table.js";
import { readScopedStorage, writeScopedStorage, getOrCreateClientToken } from "../../core/tenant.js";
import { generateUuid } from "../../core/id.js";

function getTenantSlug() {
  return (typeof window !== "undefined" ? window.__BP27_TENANT_SLUG : "") || store.getState().place?.slug || "default";
}

function getMyOrderIds() {
  try {
    const raw = JSON.parse(readScopedStorage(localStorage, getTenantSlug(), "my_order_ids") || "[]");
    return Array.isArray(raw) ? raw : [];
  } catch (e) { return []; }
}

function rememberMyOrderId(orderId) {
  if (!orderId) return;
  try {
    const list = getMyOrderIds();
    if (!list.includes(orderId)) {
      list.unshift(orderId);
      writeScopedStorage(localStorage, getTenantSlug(), "my_order_ids", JSON.stringify(list.slice(0, 100)));
    }
  } catch (e) {}
}

function filterOrdersForThisCustomer(allOrders = []) {
  const myToken = getOrCreateClientToken(getTenantSlug());
  const myIds = new Set(getMyOrderIds());
  return (allOrders || []).filter(o => {
    if (!o) return false;
    if (o.client_token && o.client_token === myToken) return true;
    if (myIds.has(o.id)) return true;
    return false;
  });
}

function computeOrderTotals(cart, orderType, deliveryFee, appliedCoupon, settings) {
  const rules = settings?.order_rules || {};
  const isDineIn = orderType === "dinein";
  return calculateCartTotals({
    lines: cart,
    deliveryFee,
    coupon: appliedCoupon,
    orderType,
    serviceEnabled: isDineIn ? Boolean(rules.dineInServiceEnabled ?? (Number(rules.dineInServicePct || 0) > 0)) : false,
    servicePct: isDineIn ? Number(rules.dineInServicePct || 0) : 0,
    serviceBase: rules.dineInServiceBase || "after_discount",
    taxEnabled: isDineIn ? Boolean(rules.dineInTaxEnabled) : false,
    taxPct: isDineIn ? Number(rules.dineInTaxPct || 0) : 0,
    taxBase: rules.dineInTaxBase || "after_discount",
    taxIncludesService: rules.dineInTaxIncludesService !== false,
    discountRounding: rules.discountRounding || "none",
    invoiceTotalRounding: rules.invoiceTotalRounding || "none"
  });
}

let repoRef = null;
let myOrdersStatusFilter = "pending";
let myOrdersRefreshTimer = null;
let myOrdersTickTimer = null;
let lastMyOrdersSignature = "";
let cachedMyOrders = [];
let isSubmittingOrder = false;
let pendingIdempotencyKey = "";

function saveCartLocal(cart) {
  writeScopedStorage(localStorage, getTenantSlug(), "cart", JSON.stringify(cart), "bederpos_2027_cart");
}

function loadCartLocal() {
  try { return JSON.parse(readScopedStorage(localStorage, getTenantSlug(), "cart", "bederpos_2027_cart") || "[]"); } catch (e) { return []; }
}

function saveCustomerProfile() {
  try {
    const profile = {
      name: (document.getElementById("cartCustName")?.value || "").trim(),
      phone: (document.getElementById("cartCustPhone")?.value || "").trim(),
      address: (document.getElementById("cartAddress")?.value || "").trim(),
      zoneId: document.getElementById("cartZoneSelect")?.value || ""
    };
    writeScopedStorage(localStorage, getTenantSlug(), "customer_profile", JSON.stringify(profile), "bederpos_2027_customer_profile");
  } catch (e) {}
}

function loadCustomerProfile() {
  try { return JSON.parse(readScopedStorage(localStorage, getTenantSlug(), "customer_profile", "bederpos_2027_customer_profile") || "null"); } catch (e) { return null; }
}

function getSelectedDeliveryFee() {
  const { orderType, deliveryZones } = store.getState();
  if (orderType !== "delivery") return 0;
  const sel = document.getElementById("cartZoneSelect");
  const zone = deliveryZones.find(z => z.id === sel?.value);
  return zone ? Number(zone.fee || 0) : 0;
}

function getLineDisplayName(line, lang) {
  return lang === "en" && line.item_name_en ? line.item_name_en : line.item_name;
}

function getLineSizeLabel(line, lang) {
  if (line.weight_kg && Number(line.weight_kg) > 0) {
    return translateWeightLabel(line.weight_kg, lang);
  }
  if (lang === "en") return line.size_name_en || translateSizeOrTerm(line.size_name || "", "en");
  return line.size_name || "";
}

export function addItemToCart(line) {
  const { lang } = store.getState();
  const cart = [...store.getState().cart];
  const isWeight = Boolean(line.weight_kg && Number(line.weight_kg) > 0);

  if (isWeight) {
    const key = `${line.item_id}::weight::${line.item_note || ""}`;
    const existing = cart.find(c => c.key === key);
    if (existing) {
      const nextKg = Math.round((Number(existing.weight_kg) + Number(line.weight_kg)) * 1000) / 1000;
      const ppk = Number(existing.price_per_kg || line.price_per_kg || 0);
      const addonsSum = (existing.addons || []).reduce((s, a) => s + Number(a.price || 0), 0);
      existing.weight_kg = nextKg;
      existing.quantity = 1;
      existing.unit_price = roundMoney(nextKg * ppk + addonsSum);
      existing.size_name = translateWeightLabel(nextKg, "ar");
      existing.size_name_en = translateWeightLabel(nextKg, "en");
    } else {
      cart.push({ ...line, key, quantity: 1 });
    }
  } else {
    const key = `${line.item_id}::${line.size_name || ""}::${line.item_note || ""}`;
    const existing = cart.find(c => c.key === key);
    const maxStock = (store.getState().settings?.order_rules?.enableInventory && line.max_stock !== null && line.max_stock !== undefined)
      ? Math.max(0, Math.floor(Number(line.max_stock)))
      : null;
    if (existing) {
      const nextQty = existing.quantity + Number(line.quantity || 1);
      if (maxStock !== null && nextQty > maxStock) {
        existing.quantity = maxStock;
        showToast(`⚠️ أقصى كمية متاحة من هذا الصنف هي ${maxStock}.`, "warning");
      } else {
        existing.quantity = nextQty;
      }
      if (maxStock !== null) existing.max_stock = maxStock;
    } else {
      const initQty = maxStock !== null ? Math.min(Number(line.quantity || 1), maxStock) : Number(line.quantity || 1);
      if (initQty <= 0) {
        showToast("⚠️ نفدت كمية هذا الصنف حالياً.", "warning");
        return;
      }
      cart.push({ ...line, quantity: initQty, key });
    }
  }

  store.setState({ cart });
  saveCartLocal(cart);
  renderCartBar();
  showToast(`✅ ${getLabel("addedToast")} "${getLineDisplayName(line, lang)}" ${getLabel("toCartToast")}`, "success");
}

export async function refreshMyOrdersBadge() {
  const { place, settings } = store.getState();
  if (!place || !repoRef) return;
  const mode = getMyOrdersMode(settings);
  if (mode === "disabled") return;
  try {
    const rawAll = (repoRef.mode === "supabase" && typeof repoRef.orders.listForCustomer === "function")
      ? await repoRef.orders.listForCustomer(place.id, getOrCreateClientToken(getTenantSlug()))
      : await repoRef.orders.list(place.id, { includeItems: false });
    const all = filterOrdersForThisCustomer(rawAll);
    const activeCount = all.filter(o => ["pending", "confirmed", "ready"].includes(o.status)).length;
    ["dockMyOrdersCount", "topMyOrdersCount"].forEach(id => {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = String(activeCount);
      el.style.display = activeCount > 0 ? "inline-flex" : "none";
    });
    if (mode === "after_order" && activeCount > 0) {
      writeScopedStorage(localStorage, getTenantSlug(), "has_ordered", "1", "bederpos_2027_has_ordered");
      const pos = settings?.ui_config?.myOrdersBtnPosition || "beside_cart";
      const dockBtn = document.getElementById("dockMyOrdersBtn");
      const topBtn = document.getElementById("topMyOrdersBtn");
      if (dockBtn) dockBtn.style.display = pos !== "top_bar" ? "inline-flex" : "none";
      if (topBtn) topBtn.style.display = pos === "top_bar" ? "inline-flex" : "none";
    }
  } catch (e) {}
}

export function renderCartBar() {
  const { cart, appliedCoupon, settings } = store.getState();
  const currency = getCurrency();
  const count = cart.reduce((s, c) => s + (c.weight_kg ? 1 : Number(c.quantity || 1)), 0);
  const totals = calculateCartTotals({
    lines: cart,
    deliveryFee: getSelectedDeliveryFee(),
    coupon: appliedCoupon,
    orderType: store.getState().orderType,
    servicePct: store.getState().orderType === "dinein" ? Number(settings?.order_rules?.dineInServicePct || 0) : 0,
    discountRounding: settings?.order_rules?.discountRounding || "none",
    invoiceTotalRounding: settings?.order_rules?.invoiceTotalRounding || "none"
  });
  const countEl = document.getElementById("cartBarCount");
  const totalEl = document.getElementById("cartBarTotal");
  const lblEl = document.getElementById("cartBarLabel");
  if (countEl) countEl.textContent = String(count);
  if (totalEl) totalEl.textContent = `${totals.total.toFixed(2)} ${currency}`;
  if (lblEl) lblEl.textContent = getLabel("viewCart");
}

function syncAddonModeBanner() {
  const target = store.getState().addonTargetOrder;
  const banner = document.getElementById("addonModeBanner");
  const txt = document.getElementById("addonModeBannerText");
  if (banner && txt) {
    if (target) {
      txt.textContent = `${getLabel("addonBannerPrefix")}${target.invoice_no}`;
      banner.style.display = "flex";
    } else {
      banner.style.display = "none";
    }
  }
}

function exitAddonMode() {
  store.setState({ addonTargetOrder: null });
  syncAddonModeBanner();
  renderCartDrawer();
}

export function renderCartDrawer() {
  const st = store.getState();
  const { cart, orderType, deliveryZones, appliedCoupon, settings, lang, addonTargetOrder } = st;
  const currency = getCurrency();
  const host = document.getElementById("cartLinesHost");
  if (!host) return;
  syncAddonModeBanner();

  const addonNotice = document.getElementById("cartAddonNotice");
  const addonNoticeTxt = document.getElementById("cartAddonNoticeText");
  if (addonNotice && addonNoticeTxt) {
    if (addonTargetOrder) {
      addonNoticeTxt.textContent = `${getLabel("addonBannerPrefix")}${addonTargetOrder.invoice_no}`;
      addonNotice.style.display = "flex";
    } else {
      addonNotice.style.display = "none";
    }
  }

  if (!cart.length) {
    host.innerHTML = `<div class="empty-state">${esc(getLabel("cartEmpty"))}</div>`;
  } else {
    const cartLayout = resolveTableLayout(settings, "cart");
    if (cartLayout.mode === "invoice_table") {
      const showSize = resolveSizeColumnVisible(cartLayout.sizeCol, cart);
      const showPrice = Boolean(cartLayout.showPrice);
      const showTotal = Boolean(cartLayout.showTotal);
      host.innerHTML = `
        <div class="cart-inv-wrap">
          <table class="cart-inv-table ${showSize ? "has-size" : ""}">
            <thead>
              <tr>
                <th class="col-item">${esc(getLabel("colItem"))}</th>
                ${showSize ? `<th class="col-size">${esc(getLabel("colSize"))}</th>` : ""}
                <th class="col-qty">${esc(getLabel("colQty"))}</th>
                ${showPrice ? `<th class="col-price">${esc(getLabel("colPrice"))}</th>` : ""}
                ${showTotal ? `<th class="col-total">${esc(getLabel("colTotal"))}</th>` : ""}
                <th class="col-rm"></th>
              </tr>
            </thead>
            <tbody>
              ${cart.map((c, idx) => {
                const isWeight = Boolean(c.weight_kg && Number(c.weight_kg) > 0);
                const szLbl = getLineSizeLabel(c, lang);
                const qtyDisplay = isWeight ? `${c.weight_kg}` : String(c.quantity);
                const unitPrice = Number(c.unit_price ?? c.unitPrice ?? 0);
                const displayUnit = isWeight ? Number(c.price_per_kg || (unitPrice / c.weight_kg)) : unitPrice;
                const lineTotal = unitPrice * (isWeight ? 1 : Number(c.quantity || 1));
                return `
                  <tr>
                    <td class="col-item">
                      <div class="inv-item-name">${esc(getLineDisplayName(c, lang))}</div>
                      ${(isWeight && szLbl) ? `<div class="inv-item-sub">⚖️ ${esc(szLbl)}</div>` : ""}
                      ${c.addons?.length ? `<div class="inv-item-sub">+ ${c.addons.map(a => esc(a.name)).join("، ")}</div>` : ""}
                      ${c.item_note ? `<div class="inv-item-sub" style="color:var(--warning);">📝 ${esc(c.item_note)}</div>` : ""}
                    </td>
                    ${showSize ? `<td class="col-size">${isWeight ? "—" : esc(szLbl || "—")}</td>` : ""}
                    <td class="col-qty">
                      <div class="inv-qty-ctrl">
                        <button type="button" class="inv-qty-btn" data-dec="${idx}" aria-label="Decrease">−</button>
                        <span class="inv-qty-val">${esc(qtyDisplay)}${isWeight ? (lang === "en" ? "kg" : "ك") : ""}</span>
                        <button type="button" class="inv-qty-btn" data-inc="${idx}" aria-label="Increase">+</button>
                      </div>
                    </td>
                    ${showPrice ? `<td class="col-price">${displayUnit.toFixed(0)}</td>` : ""}
                    ${showTotal ? `<td class="col-total">${lineTotal.toFixed(0)}</td>` : ""}
                    <td class="col-rm"><button type="button" class="inv-rm-btn" data-rm="${idx}" aria-label="Remove">✕</button></td>
                  </tr>`;
              }).join("")}
            </tbody>
          </table>
        </div>`;
    } else {
      host.innerHTML = cart.map((c, idx) => {
        const isWeight = Boolean(c.weight_kg && Number(c.weight_kg) > 0);
        const szLbl = getLineSizeLabel(c, lang);
        const qtyDisplay = isWeight ? `${c.weight_kg} ${lang === "en" ? "kg" : "كجم"}` : String(c.quantity);
        const unitPrice = Number(c.unit_price ?? c.unitPrice ?? 0);
        const lineTotal = unitPrice * (isWeight ? 1 : Number(c.quantity || 1));
        return `
        <div class="cart-line">
          <div style="flex:1; min-width:0;">
            <div style="font-weight:800; font-size:0.9rem;">${esc(getLineDisplayName(c, lang))}</div>
            ${szLbl ? `<div style="font-size:0.76rem; color:var(--text-muted);">${isWeight ? "⚖️ " : ""}${esc(szLbl)}</div>` : ""}
            ${c.addons?.length ? `<div style="font-size:0.74rem; color:var(--text-secondary);">+ ${c.addons.map(a => esc(a.name)).join("، ")}</div>` : ""}
            ${c.item_note ? `<div style="font-size:0.74rem; color:var(--warning);">📝 ${esc(c.item_note)}</div>` : ""}
            <div style="color:var(--accent); font-weight:800; font-size:0.86rem;">${lineTotal.toFixed(2)} ${esc(currency)}</div>
          </div>
          <div style="display:flex; gap:5px; align-items:center;">
            <button type="button" class="btn btn-sm" data-dec="${idx}">−</button>
            <strong style="min-width:${isWeight ? "48px" : "20px"}; text-align:center; font-size:0.82rem;">${esc(qtyDisplay)}</strong>
            <button type="button" class="btn btn-sm" data-inc="${idx}">+</button>
            <button type="button" class="btn btn-sm btn-danger" data-rm="${idx}">✕</button>
          </div>
        </div>`;
      }).join("");
    }

    host.querySelectorAll("[data-dec]").forEach(b => b.addEventListener("click", () => {
      const i = Number(b.dataset.dec);
      const next = [...store.getState().cart];
      const item = next[i];
      if (item.weight_kg && Number(item.weight_kg) > 0) {
        const step = Number(item.weight_step || 0.25);
        const w = Math.round((Number(item.weight_kg) - step) * 1000) / 1000;
        if (w <= 0.05) next.splice(i, 1);
        else {
          const ppk = Number(item.price_per_kg || (item.unit_price / item.weight_kg));
          const addonsSum = (item.addons || []).reduce((s, a) => s + Number(a.price || 0), 0);
          item.weight_kg = w;
          item.quantity = 1;
          item.unit_price = roundMoney(w * ppk + addonsSum);
          item.size_name = translateWeightLabel(w, "ar");
          item.size_name_en = translateWeightLabel(w, "en");
        }
      } else {
        item.quantity = Math.max(0, item.quantity - 1);
      }
      const filtered = next.filter(x => x.weight_kg ? x.weight_kg > 0.05 : x.quantity > 0);
      store.setState({ cart: filtered }); saveCartLocal(filtered); renderCartDrawer(); renderCartBar();
    }));

    host.querySelectorAll("[data-inc]").forEach(b => b.addEventListener("click", () => {
      const i = Number(b.dataset.inc);
      const next = [...store.getState().cart];
      const item = next[i];
      if (item.weight_kg && Number(item.weight_kg) > 0) {
        const step = Number(item.weight_step || 0.25);
        const w = Math.round((Number(item.weight_kg) + step) * 1000) / 1000;
        const ppk = Number(item.price_per_kg || (item.unit_price / item.weight_kg));
        const addonsSum = (item.addons || []).reduce((s, a) => s + Number(a.price || 0), 0);
        item.weight_kg = w;
        item.quantity = 1;
        item.unit_price = roundMoney(w * ppk + addonsSum);
        item.size_name = translateWeightLabel(w, "ar");
        item.size_name_en = translateWeightLabel(w, "en");
      } else {
        const maxStock = (store.getState().settings?.order_rules?.enableInventory && item.max_stock !== null && item.max_stock !== undefined)
          ? Math.max(0, Math.floor(Number(item.max_stock)))
          : null;
        if (maxStock !== null && item.quantity + 1 > maxStock) {
          showToast(`⚠️ أقصى كمية متاحة من هذا الصنف هي ${maxStock}.`, "warning");
          return;
        }
        item.quantity += 1;
      }
      store.setState({ cart: next }); saveCartLocal(next); renderCartDrawer(); renderCartBar();
    }));

    host.querySelectorAll("[data-rm]").forEach(b => b.addEventListener("click", () => {
      const i = Number(b.dataset.rm);
      const next = store.getState().cart.filter((_, idx) => idx !== i);
      store.setState({ cart: next }); saveCartLocal(next); renderCartDrawer(); renderCartBar();
    }));
  }

  // Order type toggle visibility rules (hidden when appending addon batch to an existing order)
  const inAddon = Boolean(addonTargetOrder);
  const otLbl = document.getElementById("cartOrderTypeLabel");
  const otGrid = document.getElementById("cartOrderTypeGrid");
  const custWrap = document.getElementById("cartCustDetailsWrap");
  const cpnBox = document.getElementById("cartCouponBox");
  if (otLbl) otLbl.style.display = inAddon ? "none" : "block";
  if (otGrid) otGrid.style.display = inAddon ? "none" : "grid";
  if (custWrap) custWrap.style.display = inAddon ? "none" : "grid";
  if (cpnBox) cpnBox.style.display = inAddon ? "none" : "block";

  document.querySelectorAll("[data-otype]").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.otype === orderType);
  });
  const isDelivery = !inAddon && orderType === "delivery";
  const isDineIn = !inAddon && orderType === "dinein";
  document.getElementById("cartDeliveryFields").style.display = isDelivery ? "block" : "none";
  document.getElementById("cartPickupFields").style.display = (!inAddon && orderType === "pickup") ? "block" : "none";
  document.getElementById("cartPaymentBlock").style.display = (!inAddon && !isDineIn) ? "block" : "none";
  document.getElementById("cartTableBlock").style.display = isDineIn ? "block" : "none";

  const submitBtnEl = document.getElementById("cartSubmitBtn");
  if (submitBtnEl) {
    submitBtnEl.textContent = inAddon
      ? `${getLabel("submitAddonBtn")} (#${addonTargetOrder.invoice_no})`
      : getLabel("sendWhatsApp");
  }

  const captainBtn = document.getElementById("cartCaptainSummaryBtn");
  if (captainBtn) {
    const showCap = !inAddon && isDineIn && settings?.order_rules?.showCaptainSummaryBtn !== false;
    captainBtn.style.display = showCap ? "inline-flex" : "none";
  }

  // 3 independent toggles for "Save Order Only (without WhatsApp)"
  const saveOnlyBtn = document.getElementById("cartSaveOnlyBtn");
  if (saveOnlyBtn) {
    const rules = settings?.order_rules || {};
    const allowSaveOnly = !inAddon && (
      (orderType === "delivery" && Boolean(rules.enableSaveOnlyDelivery)) ||
      (orderType === "dinein" && Boolean(rules.enableSaveOnlyDineIn)) ||
      (orderType === "pickup" && Boolean(rules.enableSaveOnlyPickup))
    );
    saveOnlyBtn.style.display = allowSaveOnly ? "inline-flex" : "none";
  }

  const zoneSel = document.getElementById("cartZoneSelect");
  if (zoneSel) {
    const savedProf = loadCustomerProfile();
    const curVal = zoneSel.value || savedProf?.zoneId || "";
    const block = document.getElementById("cartZoneBlock");
    if (block) block.style.display = (isDelivery && settings?.order_rules?.enableDeliveryZones && deliveryZones.length) ? "block" : "none";
    zoneSel.innerHTML = `<option value="">${esc(getLabel("selectZone"))}</option>` + deliveryZones.map(z =>
      `<option value="${esc(z.id)}">${esc(z.name_ar)} (+${Number(z.fee).toFixed(0)} ${esc(currency)})</option>`
    ).join("");
    if (curVal && deliveryZones.some(z => z.id === curVal)) zoneSel.value = curVal;
  }

  // Totals (with Dine-In Service & Tax support)
  const totals = computeOrderTotals(cart, orderType, getSelectedDeliveryFee(), appliedCoupon, settings);
  document.getElementById("cartSubtotalVal").textContent = `${totals.subtotal.toFixed(2)} ${currency}`;
  const delRow = document.getElementById("cartDeliveryRow");
  delRow.style.display = totals.deliveryFee > 0 ? "flex" : "none";
  document.getElementById("cartDeliveryVal").textContent = `${totals.deliveryFee.toFixed(2)} ${currency}`;
  const discRow = document.getElementById("cartDiscountRow");
  discRow.style.display = (totals.appliedCoupon && (totals.discountAmount > 0 || totals.freeDelivery)) ? "flex" : "none";
  document.getElementById("cartDiscountVal").textContent = totals.freeDelivery ? getLabel("freeDelivery") : `-${totals.discountAmount.toFixed(2)} ${currency}`;
  const svcRow = document.getElementById("cartServiceRow");
  const svcLbl = document.getElementById("cartServiceLabel");
  const svcVal = document.getElementById("cartServiceVal");
  if (svcRow && svcVal) {
    svcRow.style.display = totals.serviceFee > 0 ? "flex" : "none";
    if (svcLbl) svcLbl.textContent = `${getLabel("serviceFeeLabel").replace(":", "")} (${totals.servicePct}%):`;
    svcVal.textContent = `${totals.serviceFee.toFixed(2)} ${currency}`;
  }
  const taxRow = document.getElementById("cartTaxRow");
  const taxLbl = document.getElementById("cartTaxLabel");
  const taxVal = document.getElementById("cartTaxVal");
  if (taxRow && taxVal) {
    taxRow.style.display = totals.taxAmount > 0 ? "flex" : "none";
    if (taxLbl) taxLbl.textContent = `${getLabel("taxFeeLabel").replace(":", "")} (${totals.taxPct}%):`;
    taxVal.textContent = `${totals.taxAmount.toFixed(2)} ${currency}`;
  }
  const rndRow = document.getElementById("cartRoundingRow");
  const rndVal = document.getElementById("cartRoundingVal");
  if (rndRow && rndVal) {
    rndRow.style.display = totals.roundingDiff !== 0 ? "flex" : "none";
    rndVal.textContent = `${totals.roundingDiff > 0 ? "+" : ""}${totals.roundingDiff.toFixed(2)} ${currency}`;
  }
  document.getElementById("cartGrandTotalVal").textContent = `${totals.total.toFixed(2)} ${currency}`;
}

function showCaptainSummary() {
  const { cart, lang } = store.getState();
  if (!cart.length) { showToast(getLabel("cartEmptyToast"), "warning"); return; }
  const backdrop = document.getElementById("captainModalBackdrop");
  const titleEl = document.getElementById("captainModalTitle");
  const bodyEl = document.getElementById("captainModalBody");
  if (!backdrop || !bodyEl) return;
  const capPrintBtn = document.getElementById("captainPrintBtn");
  if (capPrintBtn) {
    capPrintBtn.style.display = store.getState().settings?.order_rules?.showCaptainPrintBtn !== false ? "" : "none";
  }

  const tableNo = document.getElementById("cartTableInput")?.value?.trim() || "—";
  if (titleEl) titleEl.textContent = `${getLabel("captainModalTitle")} — ${getLabel("tableBadge")} ${tableNo}`;

  const currency = getCurrency();
  const rows = cart.map(c => {
    const isWeight = Boolean(c.weight_kg && Number(c.weight_kg) > 0);
    const sizeCol = isWeight ? "-" : (lang === "en" ? (c.size_name_en || c.size_name || "-") : (c.size_name || "-"));
    const qtyCol = isWeight ? translateWeightLabel(c.weight_kg, lang) : `×${c.quantity}`;
    const unitPrice = Number(c.unit_price ?? c.unitPrice ?? 0);
    const noteLine = c.item_note ? `<div style="font-size:0.78rem; color:var(--warning);">📝 ${esc(c.item_note)}</div>` : "";
    return `<tr>
      <td><strong>${esc(getLineDisplayName(c, lang))}</strong>${noteLine}</td>
      <td>${esc(sizeCol)}</td>
      <td><strong>${esc(qtyCol)}</strong></td>
      <td>${unitPrice.toFixed(0)} ${esc(currency)}</td>
    </tr>`;
  }).join("");

  const capTotals = computeOrderTotals(cart, "dinein", 0, store.getState().appliedCoupon, store.getState().settings);
  const feeNotes = [];
  if (capTotals.serviceFee > 0) feeNotes.push(`${getLabel("serviceFeeLabel")} ${capTotals.serviceFee.toFixed(2)} ${esc(currency)}`);
  if (capTotals.taxAmount > 0) feeNotes.push(`${getLabel("taxFeeLabel")} ${capTotals.taxAmount.toFixed(2)} ${esc(currency)}`);
  bodyEl.innerHTML = `
    <table class="captain-table">
      <thead>
        <tr>
          <th>${esc(getLabel("colItem"))}</th>
          <th>${esc(getLabel("colSize"))}</th>
          <th>${esc(getLabel("colQty"))}</th>
          <th>${esc(getLabel("colPrice"))}</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
    ${feeNotes.length ? `<div style="margin-top:8px; font-size:0.84rem; color:var(--text-secondary); text-align:end;">${feeNotes.join(" • ")}</div>` : ""}
    <div style="margin-top:8px; font-weight:900; font-size:1.02rem; text-align:end; color:var(--accent);">
      ${esc(getLabel("grandTotal"))} ${capTotals.total.toFixed(2)} ${esc(currency)}
    </div>`;
  backdrop.classList.add("open");
}

async function submitOrder({ sendWhatsApp = true } = {}) {
  if (isSubmittingOrder) return;
  const { place, cart, orderType, paymentMethod, appliedCoupon, deliveryZones, settings, addonTargetOrder, isOfflineReadOnly, items: liveItems } = store.getState();
  if (isOfflineReadOnly || navigator.onLine === false) {
    showToast("📡 لا يوجد اتصال بالإنترنت — المنيو للتصفح فقط، أعد الاتصال لإرسال الطلب أو اطلب عبر الويتر.", "warning", 5500);
    return;
  }
  if (!cart.length || !place) { showToast(getLabel("cartEmptyToast"), "warning"); return; }

  // Price drift protection: verify cart lines against live catalog prices
  if (!addonTargetOrder && Array.isArray(liveItems) && liveItems.length) {
    let priceChanged = false;
    const syncedCart = cart.map(line => {
      if (line.weight_kg) return line;
      const liveItem = liveItems.find(x => x.id === line.item_id);
      if (!liveItem) return line;
      let expectedPrice = Number(liveItem.price || 0);
      if (line.size_name && Array.isArray(liveItem.sizes) && liveItem.sizes.length) {
        const liveSz = liveItem.sizes.find(s => (s.name_ar || s.name) === line.size_name);
        if (liveSz) expectedPrice = Number(liveSz.price || 0);
      }
      const addonsSum = (line.addons || []).reduce((s, a) => s + Number(a.price || 0), 0);
      const liveUnit = roundMoney(expectedPrice + addonsSum);
      const curUnit = roundMoney(line.unit_price ?? line.unitPrice ?? 0);
      if (expectedPrice > 0 && Math.abs(liveUnit - curUnit) > 0.01) {
        priceChanged = true;
        return { ...line, unit_price: liveUnit };
      }
      return line;
    });
    if (priceChanged) {
      store.setState({ cart: syncedCart });
      saveCartLocal(syncedCart);
      renderCartDrawer();
      renderCartBar();
      showToast("⚠️ تم تحديث سعر بعض الأصناف في المنيو — يرجى مراجعة الإجمالي الجديد ثم إعادة الضغط للإرسال.", "warning", 6500);
      return;
    }
  }

  const subBtn = document.getElementById("cartSubmitBtn");
  const saveBtn = document.getElementById("cartSaveOnlyBtn");
  isSubmittingOrder = true;
  if (subBtn) subBtn.disabled = true;
  if (saveBtn) saveBtn.disabled = true;
  try {

  // Wave 3 #10: Append extra items as a separate addon batch to an existing saved order
  if (addonTargetOrder) {
    const latestOrders = await repoRef.orders.list(place.id);
    const liveOrd = latestOrders.find(o => o.id === addonTargetOrder.id) || addonTargetOrder;
    const guard = canAddItemsToOrder(liveOrd, settings?.order_rules || {});
    if (!guard.allowed) {
      showToast(guard.reason || "لا يمكن الإضافة على هذا الطلب.", "error", 5000);
      exitAddonMode();
      return;
    }
    const note = (document.getElementById("cartInvoiceNote")?.value || "").trim();
    try {
      const res = await repoRef.orders.appendAddonBatch(liveOrd.id, cart, { note });
      const noteIn = document.getElementById("cartInvoiceNote");
      if (noteIn) noteIn.value = "";
      if (sendWhatsApp) {
        const waNum = String(place.contact?.whatsappOrderNumber || "").replace(/[^0-9]/g, "");
        if (waNum) {
          const cur = place.currency || "ج.م";
          const linesTxt = cart.map((c, i) => `${i + 1}. ${c.item_name}${c.weight_kg ? ` (${translateWeightLabel(c.weight_kg, "ar")})` : `${c.size_name ? ` (${c.size_name})` : ""} ×${c.quantity}`}`).join("\n");
          const msg = `➕ إضافة أصناف على فاتورة *#${liveOrd.invoice_no}*\nالعميل: ${liveOrd.customer_name || "عميل"}\n---\n${linesTxt}\n---\nقيمة الإضافة: ${res.batchSubtotal.toFixed(2)} ${cur}\nإجمالي الفاتورة الجديد: ${res.order.total.toFixed(2)} ${cur}${note ? `\nملاحظة: ${note}` : ""}`;
          window.open(`https://wa.me/${waNum}?text=${encodeURIComponent(msg)}`, "_blank");
        }
      }
      store.setState({ cart: [], addonTargetOrder: null });
      saveCartLocal([]);
      syncAddonModeBanner();
      renderCartDrawer();
      renderCartBar();
      document.getElementById("cartBackdrop")?.classList.remove("open");
      showToast(`✅ تمت إضافة الدفعة الإضافية (#${res.batchNo - 1}) على فاتورة #${liveOrd.invoice_no}!`, "success", 5000);
      await refreshMyOrdersBadge();
    } catch (err) {
      showToast(err?.message || "تعذر إضافة الأصناف.", "error", 5000);
    }
    return;
  }

  const name = (document.getElementById("cartCustName")?.value || "").trim();
  const phone = (document.getElementById("cartCustPhone")?.value || "").trim();
  const address = (document.getElementById("cartAddress")?.value || "").trim();
  const note = (document.getElementById("cartInvoiceNote")?.value || "").trim();
  const tableNo = (document.getElementById("cartTableInput")?.value || "").trim();
  const pickupTime = document.getElementById("cartPickupTime")?.value || "خلال 20-30 دقيقة";
  const zoneSel = document.getElementById("cartZoneSelect");
  const zone = deliveryZones.find(z => z.id === zoneSel?.value);

  if (settings?.order_rules?.requireCustomerName && !name) { showToast(getLabel("reqNameToast"), "error"); return; }
  if (orderType === "delivery" && settings?.order_rules?.requireAddress && !address) { showToast(getLabel("reqAddressToast"), "error"); return; }
  if (orderType === "dinein" && !tableNo) { showToast(getLabel("reqTableToast"), "error"); return; }

  const totals = computeOrderTotals(cart, orderType, zone ? Number(zone.fee || 0) : 0, appliedCoupon, settings);
  if (!pendingIdempotencyKey) pendingIdempotencyKey = `ord_${generateUuid()}`;
  const clientToken = getOrCreateClientToken(getTenantSlug());

  const savedOrder = await repoRef.orders.create({
    place_id: place.id,
    tenant_slug: getTenantSlug(),
    idempotency_key: pendingIdempotencyKey,
    client_token: clientToken,
    order_type: orderType,
    customer_name: name || "عميل",
    customer_phone: phone,
    address,
    delivery_zone_name: zone?.name_ar || "",
    delivery_fee: totals.deliveryFee,
    service_fee: totals.serviceFee,
    tax_amount: totals.taxAmount,
    rounding_diff: totals.roundingDiff,
    table_number: tableNo,
    pickup_time: pickupTime,
    payment_method: orderType === "dinein" ? "حساب الصالة" : paymentMethod,
    coupon_code: totals.appliedCoupon?.code || "",
    discount_amount: totals.discountAmount,
    subtotal: totals.subtotal,
    total: totals.total,
    invoice_note: note,
    items: cart
  });
  pendingIdempotencyKey = "";
  rememberMyOrderId(savedOrder.id);

  // Decrement tracked item/size stock automatically if enabled
  const invRules = store.getState().settings?.order_rules || {};
  if (invRules.enableInventory && invRules.autoDecrementStockOnOrder !== false && repoRef.inventory?.decrementForOrder) {
    try {
      await repoRef.inventory.decrementForOrder(place.id, store.getState().items, cart, invRules, {
        stockSourceMode: place?.stock_source_mode || "web_master",
        orderId: savedOrder?.id || null
      });
      if (typeof refreshDatabaseState === "function") await refreshDatabaseState(repoRef);
    } catch (e) {}
  }

  // Always persist customer profile (except invoice note which clears every order)
  saveCustomerProfile();

  // Always clear invoice note so every new order starts with a fresh note
  const noteIn = document.getElementById("cartInvoiceNote");
  if (noteIn) noteIn.value = "";

  if (sendWhatsApp) {
    const currency = place.currency || "ج.م";
    const linesTxt = cart.map((c, i) => {
      const qtyTxt = c.weight_kg ? `(${translateWeightLabel(c.weight_kg, "ar")})` : `${c.size_name ? `(${c.size_name}) ` : ""}×${c.quantity}`;
      return `${i + 1}. ${c.item_name} ${qtyTxt} = ${(Number(c.unit_price) * (c.weight_kg ? 1 : Number(c.quantity || 1))).toFixed(2)} ${currency}`;
    }).join("\n");
    const orderTypeLine = orderType === "delivery"
      ? `دليفري\nالعنوان: ${address}`
      : orderType === "dinein"
      ? `صالة — طاولة ${tableNo}`
      : `استلام من الفرع (${pickupTime})`;
    const vars = {
      place_name: place.name_ar || "",
      invoice_no: savedOrder.invoice_no,
      customer_name: savedOrder.customer_name,
      customer_phone: phone,
      customer_phone_line: phone ? `الهاتف: ${phone}\n` : "",
      order_type: orderType,
      order_type_line: orderTypeLine,
      address,
      table_no: tableNo,
      pickup_time: pickupTime,
      payment_method: paymentMethod,
      payment_line: orderType !== "dinein" ? `الدفع: ${paymentMethod}\n` : "",
      items: linesTxt,
      discount_line: totals.discountAmount > 0 ? `خصم (${totals.appliedCoupon.code}): -${totals.discountAmount.toFixed(2)} ${currency}\n` : "",
      delivery_line: totals.deliveryFee > 0 ? `التوصيل: ${totals.deliveryFee.toFixed(2)} ${currency}\n` : "",
      service_line: totals.serviceFee > 0 ? `الخدمة (${totals.servicePct}%): ${totals.serviceFee.toFixed(2)} ${currency}\n` : "",
      tax_line: totals.taxAmount > 0 ? `الضريبة (${totals.taxPct}%): ${totals.taxAmount.toFixed(2)} ${currency}\n` : "",
      total: `${totals.total.toFixed(2)} ${currency}`,
      note,
      note_line: note ? `ملاحظة: ${note}` : ""
    };
    const tpl = String(settings?.order_rules?.whatsappTemplate || "").trim() || DEFAULT_WHATSAPP_TEMPLATE;
    let msg = tpl.replace(/\{([a-z_]+)\}/g, (_, k) => (vars[k] !== undefined ? String(vars[k]) : `{${k}}`)).replace(/\n{3,}/g, "\n\n").trim();
    const extraFees = `${!tpl.includes("{service_line}") ? vars.service_line : ""}${!tpl.includes("{tax_line}") ? vars.tax_line : ""}`;
    if (extraFees) msg += `\n${extraFees.trim()}`;
    const waNum = String(place.contact?.whatsappOrderNumber || "").replace(/[^0-9]/g, "");
    if (waNum) window.open(`https://wa.me/${waNum}?text=${encodeURIComponent(msg)}`, "_blank");
  }

  // Mark lucky welcome claim as used if applied on this order (#31)
  if (totals.appliedCoupon?.isLucky && place) {
    const campId = settings?.lucky_campaign?.campaignId || "camp_default";
    const sKey = `bederpos_2027_lucky_${place.id}_${campId}`;
    try {
      const savedClaim = JSON.parse(localStorage.getItem(sKey) || "null");
      if (savedClaim) {
        savedClaim.used = true;
        localStorage.setItem(sKey, JSON.stringify(savedClaim));
      }
    } catch (e) {}
    const lBar = document.getElementById("luckyBannerBar");
    if (lBar) lBar.style.display = "none";
  }

  writeScopedStorage(localStorage, getTenantSlug(), "has_ordered", "1", "bederpos_2027_has_ordered");
  showToast(`✅ ${getLabel("orderSavedToast")} #${savedOrder.invoice_no}`, "success", 5000);
  const myMode = getMyOrdersMode(settings);
  if (myMode === "after_order") {
    const pos = settings?.ui_config?.myOrdersBtnPosition || "beside_cart";
    const dockBtn = document.getElementById("dockMyOrdersBtn");
    const topBtn = document.getElementById("topMyOrdersBtn");
    if (dockBtn) dockBtn.style.display = pos !== "top_bar" ? "inline-flex" : "none";
    if (topBtn) topBtn.style.display = pos === "top_bar" ? "inline-flex" : "none";
  } else if (myMode === "disabled") {
    const body = document.getElementById("orderConfirmBody");
    const backdrop = document.getElementById("orderConfirmBackdrop");
    if (body && backdrop) {
      const cur = place.currency || "ج.م";
      body.innerHTML = `<div style="font-size:1.1rem; font-weight:900; color:var(--accent); margin-bottom:6px;">فاتورة #${esc(savedOrder.invoice_no)}</div>
        <div style="font-size:0.9rem; color:var(--text-secondary);">الإجمالي: <strong>${Number(totals.total).toFixed(2)} ${esc(cur)}</strong></div>
        <p style="font-size:0.82rem; color:var(--text-muted); margin-top:8px;">شكراً لطلبك! تم حفظ الطلب بنجاح.</p>`;
      document.getElementById("cartBackdrop")?.classList.remove("open");
      backdrop.classList.add("open");
    }
  }
  if (settings?.order_rules?.autoClearCartOnOrder !== false) {
    store.setState({ cart: [], appliedCoupon: null });
    saveCartLocal([]);
    const cpnIn = document.getElementById("cartCouponInput");
    if (cpnIn) cpnIn.value = "";
    renderCartDrawer();
    renderCartBar();
  }
  await refreshMyOrdersBadge();
  } finally {
    isSubmittingOrder = false;
    const isOff = Boolean(store.getState().isOfflineReadOnly || navigator.onLine === false);
    if (subBtn) subBtn.disabled = isOff;
    if (saveBtn) saveBtn.disabled = isOff;
  }
}

function formatOrderTime(iso, lang) {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleTimeString(lang === "en" ? "en-US" : "ar-EG", { hour: "2-digit", minute: "2-digit" });
  } catch (e) { return "—"; }
}

function formatElapsedMs(ms) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function computeOrderTimerText(createdIso, updatedIso, status, lang) {
  const start = createdIso ? new Date(createdIso).getTime() : Date.now();
  const isFinal = status === "delivered" || status === "rejected";
  const end = isFinal && updatedIso ? new Date(updatedIso).getTime() : Date.now();
  const elapsed = formatElapsedMs(end - start);
  if (status === "delivered") return `✅ ${getLabel("completedIn")} ${elapsed}`;
  if (status === "rejected") return `⛔ ${elapsed}`;
  return `⏱ ${elapsed}`;
}

function updateLiveTimersOnly() {
  const lang = store.getState().lang;
  document.querySelectorAll("[data-order-timer]").forEach(el => {
    const st = el.dataset.status;
    if (st === "delivered" || st === "rejected") return;
    el.textContent = computeOrderTimerText(el.dataset.created, el.dataset.updated, st, lang);
  });
}

function stopMyOrdersTimers() {
  if (myOrdersRefreshTimer) { clearInterval(myOrdersRefreshTimer); myOrdersRefreshTimer = null; }
  if (myOrdersTickTimer) { clearInterval(myOrdersTickTimer); myOrdersTickTimer = null; }
}

function startMyOrdersTimers() {
  stopMyOrdersTimers();
  // 1-second lightweight DOM textContent-only timer tick (zero DB query, zero DOM rebuild)
  myOrdersTickTimer = setInterval(() => {
    if (document.visibilityState !== "visible") return;
    if (!document.getElementById("myOrdersBackdrop")?.classList.contains("open")) {
      stopMyOrdersTimers();
      return;
    }
    updateLiveTimersOnly();
  }, 1000);

  // 10-second smart auto-refresh: skips hidden tabs, only re-renders if signature changed
  myOrdersRefreshTimer = setInterval(async () => {
    if (document.visibilityState !== "visible") return;
    if (!document.getElementById("myOrdersBackdrop")?.classList.contains("open")) {
      stopMyOrdersTimers();
      return;
    }
    const place = store.getState().place;
    if (!place || !repoRef) return;
    try {
      const rawAll = (repoRef.mode === "supabase" && typeof repoRef.orders.listForCustomer === "function")
        ? await repoRef.orders.listForCustomer(place.id, getOrCreateClientToken(getTenantSlug()))
        : await repoRef.orders.list(place.id);
      const all = filterOrdersForThisCustomer(rawAll);
      const sig = all.map(o => `${o.id}:${o.status}:${o.updated_at || ""}`).join("|");
      if (sig !== lastMyOrdersSignature) {
        await renderMyOrders(all);
        await refreshMyOrdersBadge();
      }
    } catch (e) {}
  }, 10000);
}

function buildStepperHtml(status) {
  if (status === "rejected") return "";
  const rank = { pending: 0, confirmed: 1, ready: 2, delivered: 3 }[status] ?? 0;
  const steps = [
    { key: "stepSent", idx: 0 },
    { key: "stepConfirmed", idx: 1 },
    { key: "stepReady", idx: 2 },
    { key: "stepDelivered", idx: 3 }
  ];
  return `<div class="order-stepper">${steps.map(s => {
    const cls = s.idx < rank ? "done" : (s.idx === rank ? (rank === 3 ? "done" : "current") : "");
    return `<div class="order-step ${cls}">${esc(getLabel(s.key))}</div>`;
  }).join("")}</div>`;
}

export async function renderMyOrders(preloaded = null) {
  const host = document.getElementById("myOrdersListHost");
  if (!host || !repoRef) return;
  const { place, lang } = store.getState();
  const rawAll = preloaded || (place
    ? ((repoRef.mode === "supabase" && typeof repoRef.orders.listForCustomer === "function")
        ? await repoRef.orders.listForCustomer(place.id, getOrCreateClientToken(getTenantSlug()))
        : await repoRef.orders.list(place.id))
    : []);
  const all = preloaded ? preloaded : filterOrdersForThisCustomer(rawAll);
  cachedMyOrders = all;
  lastMyOrdersSignature = all.map(o => `${o.id}:${o.status}:${o.updated_at || ""}`).join("|");
  const filtered = myOrdersStatusFilter === "all" ? all : all.filter(o => o.status === myOrdersStatusFilter);
  const stLbl = {
    pending: getLabel("statusPending"),
    confirmed: getLabel("statusConfirmed"),
    ready: getLabel("statusReady"),
    delivered: getLabel("statusDelivered"),
    rejected: getLabel("statusRejected")
  };
  host.innerHTML = filtered.length
    ? filtered.map(o => {
        const timerCls = o.status === "delivered" ? "done" : (o.status === "rejected" ? "rejected" : "");
        const addonGuard = canAddItemsToOrder(o, store.getState().settings?.order_rules || {});
        const itemsHtml = buildOrderItemsHtml({
          items: o.items || [],
          layout: resolveTableLayout(store.getState().settings, "myOrders"),
          lang,
          currency: getCurrency(),
          addonBatchLabel: getLabel("addonBatchLabel"),
          formatTime: (iso) => formatOrderTime(iso, lang),
          labels: {
            colItem: getLabel("colItem"),
            colQty: getLabel("colQty"),
            colSize: getLabel("colSize"),
            colPrice: getLabel("colPrice"),
            colTotal: getLabel("colTotal")
          },
          resolveItemName: (it) => {
            const fallbackEn = store.getState().items.find(x => x.id === it.item_id)?.name_en || "";
            return lang === "en" ? (it.item_name_en || fallbackEn || it.item_name) : it.item_name;
          },
          resolveSizeLabel: (it) => (Number(it.weight_kg) > 0
            ? translateWeightLabel(it.weight_kg, lang)
            : (lang === "en" ? (it.size_name_en || translateSizeOrTerm(it.size_name || "", "en")) : (it.size_name || ""))),
          escapeHtml: esc
        });
        return `
        <div class="order-card">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; flex-wrap:wrap;">
            <strong>${esc(getLabel("invoicePrefix"))}${esc(o.invoice_no)}</strong>
            <span class="badge-pill ${esc(o.status)}">${esc(stLbl[o.status] || o.status)}</span>
          </div>
          <div class="order-meta-row">
            <span>🕒 ${esc(getLabel("orderedAt"))}: ${esc(formatOrderTime(o.created_at, lang))}</span>
            <span class="order-timer-pill ${timerCls}" data-order-timer data-created="${esc(o.created_at || "")}" data-updated="${esc(o.updated_at || "")}" data-status="${esc(o.status)}">${esc(computeOrderTimerText(o.created_at, o.updated_at, o.status, lang))}</span>
          </div>
          ${store.getState().settings?.ui_config?.showOrderStepper !== false ? buildStepperHtml(o.status) : ""}
          ${o.status === "rejected" && o.rejection_reason ? `<div class="order-reject-box">⛔ ${esc(getLabel("rejectionReason"))}: ${esc(o.rejection_reason)}</div>` : ""}
          <div style="font-size:0.8rem; color:var(--text-secondary); margin:4px 0;">
            ${itemsHtml}
          </div>
          <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin-top:6px;">
            <span style="font-weight:800; color:var(--accent); font-size:0.88rem;">${esc(getLabel("totalLabel"))} ${Number(o.total).toFixed(2)} ${esc(getCurrency())}</span>
            <div style="display:flex; gap:6px; flex-wrap:wrap;">
              ${addonGuard.allowed ? `<button type="button" class="btn btn-sm btn-primary" data-addon-order-id="${esc(o.id)}">${esc(getLabel("addMoreItemsBtn"))}${addonGuard.remainingMinutes > 0 ? ` (${addonGuard.remainingMinutes}د)` : ""}</button>` : ""}
              <button type="button" class="btn btn-sm" data-reorder-id="${esc(o.id)}">${esc(getLabel("reorderBtn"))}</button>
            </div>
          </div>
        </div>`;
      }).join("")
    : `<div class="empty-state">${esc(getLabel("noOrdersInStatus"))}</div>`;

  host.querySelectorAll("[data-addon-order-id]").forEach(btn => {
    btn.addEventListener("click", () => {
      const ord = cachedMyOrders.find(x => x.id === btn.dataset.addonOrderId);
      if (!ord) return;
      store.setState({ addonTargetOrder: ord });
      syncAddonModeBanner();
      stopMyOrdersTimers();
      document.getElementById("myOrdersBackdrop")?.classList.remove("open");
      showToast(`${getLabel("addonBannerPrefix")}${ord.invoice_no} — اختر الأصناف ثم افتح السلة.`, "info", 5000);
      document.getElementById("catalogHost")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  });

  host.querySelectorAll("[data-reorder-id]").forEach(btn => {
    btn.addEventListener("click", () => {
      const ord = cachedMyOrders.find(x => x.id === btn.dataset.reorderId);
      if (!ord || !Array.isArray(ord.items)) return;
      ord.items.forEach(it => {
        const w = it.weight_kg ? Number(it.weight_kg) : null;
        addItemToCart({
          item_id: it.item_id,
          item_name: it.item_name,
          item_name_en: it.item_name_en || "",
          item_barcode: it.item_barcode || "",
          pos_code: it.pos_code || "",
          size_name: it.size_name || "",
          size_name_en: it.size_name_en || "",
          weight_kg: w,
          price_per_kg: w ? Number(it.unit_price || 0) / w : 0,
          weight_step: 0.25,
          addons: Array.isArray(it.addons) ? it.addons : [],
          item_note: it.item_note || "",
          unit_price: Number(it.unit_price || 0),
          quantity: w ? 1 : Number(it.quantity || 1)
        });
      });
      showToast(`✅ ${getLabel("reorderedToast")}`, "success");
      stopMyOrdersTimers();
      document.getElementById("myOrdersBackdrop")?.classList.remove("open");
      renderCartDrawer();
      document.getElementById("cartBackdrop")?.classList.add("open");
    });
  });
}

async function openMyOrdersModal() {
  if (getMyOrdersMode(store.getState().settings) === "disabled") return;
  myOrdersStatusFilter = "pending";
  document.querySelectorAll("[data-myostatus]").forEach(b => b.classList.toggle("active", b.dataset.myostatus === "pending"));
  await renderMyOrders();
  await refreshMyOrdersBadge();
  document.getElementById("myOrdersBackdrop")?.classList.add("open");
  startMyOrdersTimers();
}

export function initCart(repo) {
  repoRef = repo;
  store.setState({ cart: loadCartLocal() });
  renderCartBar();

  // Restore saved customer profile (name, phone, address, zone — NEVER invoice note)
  const prof = loadCustomerProfile();
  if (prof) {
    const nmEl = document.getElementById("cartCustName"); if (nmEl && prof.name) nmEl.value = prof.name;
    const phEl = document.getElementById("cartCustPhone"); if (phEl && prof.phone) phEl.value = prof.phone;
    const adEl = document.getElementById("cartAddress"); if (adEl && prof.address) adEl.value = prof.address;
  }
  ["cartCustName", "cartCustPhone", "cartAddress"].forEach(id => {
    document.getElementById(id)?.addEventListener("input", saveCustomerProfile);
  });
  document.getElementById("cartZoneSelect")?.addEventListener("change", saveCustomerProfile);

  document.getElementById("floatingCartBar")?.addEventListener("click", async () => {
    const place = store.getState().place;
    if (place && repoRef) {
      try {
        const freshSettings = await repoRef.settings.get(place.id);
        if (freshSettings) store.setState({ settings: freshSettings });
      } catch (e) {}
    }
    renderCartDrawer();
    renderCartBar();
    document.getElementById("cartBackdrop")?.classList.add("open");
  });
  document.getElementById("cartCloseBtn")?.addEventListener("click", () => document.getElementById("cartBackdrop")?.classList.remove("open"));
  document.getElementById("cartBackdrop")?.addEventListener("click", e => { if (e.target.id === "cartBackdrop") e.currentTarget.classList.remove("open"); });

  document.querySelectorAll("[data-otype]").forEach(btn => {
    btn.addEventListener("click", () => {
      store.setState({ orderType: btn.dataset.otype });
      renderCartDrawer();
      renderCartBar();
    });
  });
  document.querySelectorAll("[data-pay]").forEach(btn => {
    btn.addEventListener("click", () => {
      store.setState({ paymentMethod: btn.dataset.pay });
      document.querySelectorAll("[data-pay]").forEach(b => b.classList.toggle("active", b === btn));
    });
  });
  document.getElementById("cartZoneSelect")?.addEventListener("change", () => { renderCartDrawer(); renderCartBar(); });
  document.getElementById("cartClearBtn")?.addEventListener("click", () => {
    store.setState({ cart: [], appliedCoupon: null });
    saveCartLocal([]);
    renderCartDrawer();
    renderCartBar();
  });
  document.getElementById("cancelAddonBannerBtn")?.addEventListener("click", exitAddonMode);
  document.getElementById("cancelAddonModeBtn")?.addEventListener("click", exitAddonMode);
  document.getElementById("cartCaptainSummaryBtn")?.addEventListener("click", showCaptainSummary);
  document.getElementById("cartSubmitBtn")?.addEventListener("click", () => submitOrder({ sendWhatsApp: true }));
  document.getElementById("cartSaveOnlyBtn")?.addEventListener("click", () => submitOrder({ sendWhatsApp: false }));

  // In-page Captain Summary Modal controls
  const closeCapModal = () => document.getElementById("captainModalBackdrop")?.classList.remove("open");
  document.getElementById("captainModalCloseBtn")?.addEventListener("click", closeCapModal);
  document.getElementById("captainCloseFootBtn")?.addEventListener("click", closeCapModal);
  document.getElementById("captainModalBackdrop")?.addEventListener("click", e => { if (e.target.id === "captainModalBackdrop") closeCapModal(); });
  document.getElementById("captainPrintBtn")?.addEventListener("click", () => {
    const content = document.getElementById("captainModalBody")?.innerHTML || "";
    const title = document.getElementById("captainModalTitle")?.textContent || "ملخص الكابتن";
    const w = window.open("", "_blank", "width=460,height=600");
    if (!w) { window.print(); return; }
    w.document.write(`<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${esc(title)}</title><style>body{font-family:Arial,sans-serif;padding:16px;}table{width:100%;border-collapse:collapse;}th,td{border:1px solid #333;padding:8px;text-align:center;}th{background:#f1f5f9;}</style></head><body><h3>${esc(title)}</h3>${content}</body></html>`);
    w.document.close();
    w.focus();
    w.print();
  });

  document.getElementById("cartApplyCouponBtn")?.addEventListener("click", async () => {
    const place = store.getState().place;
    if (place && repoRef) {
      try {
        const freshSettings = await repoRef.settings.get(place.id);
        if (freshSettings) store.setState({ settings: freshSettings });
      } catch (e) {}
    }
    const code = String(document.getElementById("cartCouponInput")?.value || "").trim().toUpperCase();
    const fb = document.getElementById("cartCouponFeedback");
    const sub = store.getState().cart.reduce((s, l) => s + Number(l.unit_price ?? l.unitPrice ?? 0) * (l.weight_kg ? 1 : Number(l.quantity || 1)), 0);
    if (!code) { if (fb) { fb.textContent = getLabel("couponNotFound"); fb.style.color = "var(--danger)"; } return; }
    let cpn = null;
    let customerUsageCount = 0;
    const myTok = getOrCreateClientToken(getTenantSlug());
    const myPhone = (document.getElementById("cartCustPhone")?.value || "").trim();
    if (place && repoRef?.coupons?.validateForCustomer) {
      try {
        const vRes = await repoRef.coupons.validateForCustomer(place.id, code, { clientToken: myTok, customerPhone: myPhone });
        if (vRes && vRes.valid === false && vRes.reason) {
          if (fb) { fb.textContent = vRes.reason; fb.style.color = "var(--danger)"; }
          return;
        }
        if (vRes?.coupon) cpn = vRes.coupon;
        customerUsageCount = Number(vRes?.customerUsageCount || 0);
      } catch (e) {}
    }
    if (!cpn) cpn = store.getState().coupons.find(c => String(c.code).toUpperCase() === code);
    if (!cpn) { if (fb) { fb.textContent = getLabel("couponNotFound"); fb.style.color = "var(--danger)"; } return; }
    const check = calculateCouponDiscount(cpn, sub, getSelectedDeliveryFee(), new Date(), {
      discountRounding: store.getState().settings?.order_rules?.discountRounding || "none",
      orderType: store.getState().orderType,
      lines: store.getState().cart,
      customerUsageCount
    });
    if (!check.valid) { if (fb) { fb.textContent = check.reason; fb.style.color = "var(--danger)"; } return; }
    store.setState({ appliedCoupon: cpn });
    if (fb) { fb.textContent = `✅ ${getLabel("couponApplied")} ${cpn.code} (${check.reason})`; fb.style.color = "var(--success)"; }
    renderCartDrawer();
    renderCartBar();
  });

  // Order confirmation modal close handlers
  const closeConfirm = () => document.getElementById("orderConfirmBackdrop")?.classList.remove("open");
  document.getElementById("orderConfirmCloseBtn")?.addEventListener("click", closeConfirm);
  document.getElementById("orderConfirmOkBtn")?.addEventListener("click", closeConfirm);
  document.getElementById("orderConfirmBackdrop")?.addEventListener("click", e => {
    if (e.target.id === "orderConfirmBackdrop") closeConfirm();
  });

  // Both My Orders triggers (beside cart dock + top bar next to EN/AR)
  document.getElementById("dockMyOrdersBtn")?.addEventListener("click", openMyOrdersModal);
  document.getElementById("topMyOrdersBtn")?.addEventListener("click", openMyOrdersModal);
  document.getElementById("myOrdersCloseBtn")?.addEventListener("click", () => {
    stopMyOrdersTimers();
    document.getElementById("myOrdersBackdrop")?.classList.remove("open");
  });
  document.getElementById("myOrdersBackdrop")?.addEventListener("click", e => {
    if (e.target.id === "myOrdersBackdrop") {
      stopMyOrdersTimers();
      e.currentTarget.classList.remove("open");
    }
  });
  document.querySelectorAll("[data-myostatus]").forEach(btn => {
    btn.addEventListener("click", async () => {
      myOrdersStatusFilter = btn.dataset.myostatus;
      document.querySelectorAll("[data-myostatus]").forEach(b => b.classList.toggle("active", b === btn));
      await renderMyOrders();
    });
  });
}
