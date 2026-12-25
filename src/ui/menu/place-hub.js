/**
 * BederPOS 2027 — Expandable Place Management Hub («إدارة [اسم المكان]»).
 * Features: Orders (open by default + 80mm QR Print), Coupons (RBAC + auto-code + QR/Barcode/Text + remaining time + filters),
 * Future Tools (RBAC), Special Privileges master key, Session Lock, and Restricted Sound + Top Alert Banner.
 */
import { store, esc, getCurrency, getLabel, showToast, refreshDatabaseState } from "./context.js";
import { verifyRolePassword, createRateLimiter, setTimedSessionUnlock, isTimedSessionUnlocked } from "../../core/crypto.js";
import { appEvents } from "../../core/event-bus.js";
import { generateCouponCode, getCouponExpiryInfo, filterCoupons, buildBarcodeSvg, summarizeCouponRules } from "../../domain/coupons.js";
import { buildThermalReceiptHtml } from "../../domain/invoice-qr.js";
import { applyDiscountRounding, formatCleanPrice } from "../../domain/pricing.js";
import { DEFAULT_LUCKY_CAMPAIGN } from "../../domain/lucky-discount.js";
import { resolveTableLayout, buildOrderItemsHtml } from "../../domain/order-table.js";
import { translateWeightLabel } from "../../core/i18n.js";
import { generateUniqueBarcode } from "../../domain/barcodes.js";
import { scopedKey, getOrderChannelName } from "../../core/tenant.js";
import { normalizeOffersRegistry, createDiscountOfferRecord, createBundleOfferRecord, isBundleItem } from "../../domain/offers.js";
import { computeOperationalKpis } from "../../domain/kpis.js";
import { getEffectiveStockInfo, buildBackInStockMessage, buildBackInStockWhatsAppUrl } from "../../domain/inventory-stock.js";
import { signInWithEmailPassword, signOutAuthSession, isAuthSignedIn } from "../../core/supabase-auth.js";
import { resolveCloudConfig } from "../../core/cloud-config.js";

function getTenantAuthMode() {
  const { place, settings } = store.getState();
  return place?.auth_mode || settings?.order_rules?.authMode || "email_password";
}

function logHubAudit(action, targetType = "", targetId = "", details = {}) {
  const place = store.getState().place;
  if (!place || !repoRef?.audit) return;
  const actorRole = isTimedSessionUnlocked(sessionStorage, hubKey("special_unlocked")) ? "special" : (activeTabId || "place_hub");
  repoRef.audit.log({
    place_id: place.id,
    actor_role: actorRole,
    actor_label: "إدارة المكان",
    action,
    target_type: targetType,
    target_id: String(targetId || ""),
    details
  }).catch(() => {});
}

let expandedOfferId = "";

function hubTenantSlug() {
  return (typeof window !== "undefined" ? window.__BP27_TENANT_SLUG : "") || store.getState().place?.slug || "default";
}
function hubKey(k) {
  return scopedKey(hubTenantSlug(), k);
}

let repoRef = null;
let activeTabId = "orders";
let ordersStatusFilter = "pending";
let audioCtx = null;
let alertHideTimer = null;
let hubTickTimer = null;
let hubPollTimer = null;
let knownOrderIds = new Set();
let orderChannel = null;
let cachedCustomSoundUrl = null;
let cachedCustomSoundLoaded = false;
const selectedOfferItemIds = new Set();
const selectedBundleItems = new Map(); // itemId -> qty

export const PLACE_HUB_TABS = [
  { id: "orders", label: "طلبات العملاء", icon: "📋", paneId: "hubPaneOrders" },
  { id: "inventory", label: "الجرد والانتظار", icon: "📦", paneId: "hubPaneInventory" },
  { id: "stats", label: "الإحصاءات", icon: "📊", paneId: "hubPaneStats" },
  { id: "coupons", label: "الكوبونات والعروض", icon: "🎟️", paneId: "hubPaneCoupons" },
  { id: "zones", label: "مناطق التوصيل", icon: "🗺️", paneId: "hubPaneZones" },
  { id: "tools", label: "أدوات مستقبلية", icon: "🧰", paneId: "hubPaneTools" }
];

export function registerPlaceHubTab(tabDef) {
  if (!tabDef || !tabDef.id || !tabDef.paneId) return false;
  const idx = PLACE_HUB_TABS.findIndex(t => t.id === tabDef.id);
  if (idx >= 0) PLACE_HUB_TABS[idx] = tabDef;
  else PLACE_HUB_TABS.push(tabDef);
  renderTabsBar();
  return true;
}

function isEntryLocked() {
  const rules = store.getState().settings?.order_rules || {};
  if (repoRef?.mode === "supabase" && isAuthSignedIn()) return false;
  if (isTimedSessionUnlocked(sessionStorage, hubKey("special_unlocked"))) return false;
  if (isTimedSessionUnlocked(sessionStorage, hubKey("hub_entry_unlocked"))) return false;
  return rules.lockPlaceHubEntry !== false;
}

function isTabLocked(tabId) {
  if (isTimedSessionUnlocked(sessionStorage, hubKey("special_unlocked"))) return false;
  if (tabId === "orders") {
    if (store.getState().settings?.order_rules?.lockOrdersTabWithPass !== true) return false;
    return !isTimedSessionUnlocked(sessionStorage, hubKey("tab_unlocked_orders"));
  }
  return !isTimedSessionUnlocked(sessionStorage, hubKey(`tab_unlocked_${tabId}`));
}

function anySessionUnlocked() {
  if (isTimedSessionUnlocked(sessionStorage, hubKey("special_unlocked"))) return true;
  if (isTimedSessionUnlocked(sessionStorage, hubKey("hub_entry_unlocked"))) return true;
  return PLACE_HUB_TABS.some(t => isTimedSessionUnlocked(sessionStorage, hubKey(`tab_unlocked_${t.id}`)));
}

function isStandaloneHub() {
  return document.body?.dataset?.standaloneHub === "1";
}

function isInsideOrdersScreen() {
  const modal = document.getElementById("placeHubBackdrop");
  const pane = document.getElementById("hubPaneOrders");
  const visible = isStandaloneHub() || Boolean(modal?.classList.contains("open"));
  return Boolean(visible && !isEntryLocked() && !isTabLocked("orders") && activeTabId === "orders" && pane?.style.display !== "none");
}

function updateAudioBadge() {
  const badge = document.getElementById("hubAudioPermBadge");
  if (!badge) return;
  const soundEnabled = store.getState().settings?.sound_config?.enabled !== false;
  if (!soundEnabled) {
    badge.textContent = "🔕 التنبيه الصوتي معطّل";
    return;
  }
  const st = audioCtx ? audioCtx.state : "suspended";
  badge.textContent = st === "running" ? "🔊 تنبيه الصوت نشط (شاشة الطلبات فقط)" : "🔇 إذن الصوت متوقف — اضغط للتفعيل";
  badge.classList.toggle("confirmed", st === "running");
  badge.classList.toggle("pending", st !== "running");
}

async function getCustomSoundUrl() {
  if (cachedCustomSoundLoaded) return cachedCustomSoundUrl;
  cachedCustomSoundLoaded = true;
  try {
    const place = store.getState().place;
    if (!place || !repoRef) return null;
    const assets = await repoRef.media.list(place.id);
    const snd = assets.find(a => a.kind === "sound" && a.path === "sounds/custom_alert" && a.storage_url);
    cachedCustomSoundUrl = snd ? snd.storage_url : null;
  } catch (e) {
    cachedCustomSoundUrl = null;
  }
  return cachedCustomSoundUrl;
}

async function playAlertTone({ force = false } = {}) {
  const cfg = store.getState().settings?.sound_config || {};
  if (!force && cfg.enabled === false) return;
  const vol = Math.max(0, Math.min(1, Number(cfg.volume ?? 80) / 100));
  // 1) Try custom uploaded sound stored in IndexedDB media_assets
  try {
    const customUrl = await getCustomSoundUrl();
    if (customUrl) {
      const audio = new Audio(customUrl);
      audio.volume = vol;
      await audio.play();
      return;
    }
  } catch (e) {}
  // 2) Fallback: WebAudio chime (explicitly resume if suspended)
  try {
    const AudioCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtor) return;
    if (!audioCtx) audioCtx = new AudioCtor();
    if (audioCtx.state !== "running") await audioCtx.resume();
    [{ f: 587, t: 0, d: 0.14 }, { f: 880, t: 0.12, d: 0.24 }].forEach(n => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.frequency.setValueAtTime(n.f, audioCtx.currentTime + n.t);
      gain.gain.setValueAtTime(vol * 0.28, audioCtx.currentTime + n.t);
      gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + n.t + n.d);
      osc.connect(gain); gain.connect(audioCtx.destination);
      osc.start(audioCtx.currentTime + n.t); osc.stop(audioCtx.currentTime + n.t + n.d + 0.02);
    });
    updateAudioBadge();
  } catch (e) {}
}

function handleIncomingOrder(order) {
  if (!order || !order.id) return;
  if (knownOrderIds.has(order.id)) return;
  knownOrderIds.add(order.id);
  if (isInsideOrdersScreen()) {
    playAlertTone();
    showTopNewOrderAlert(order);
    renderOrdersPane();
  }
}

function formatHubOrderTime(iso) {
  if (!iso) return "—";
  try { return new Date(iso).toLocaleTimeString("ar-EG", { hour: "2-digit", minute: "2-digit" }); }
  catch (e) { return "—"; }
}

function formatHubElapsed(ms) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad = n => String(n).padStart(2, "0");
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function computeHubTimerText(createdIso, updatedIso, status) {
  const start = createdIso ? new Date(createdIso).getTime() : Date.now();
  const isFinal = status === "delivered" || status === "rejected";
  const end = isFinal && updatedIso ? new Date(updatedIso).getTime() : Date.now();
  const el = formatHubElapsed(end - start);
  if (status === "delivered") return `✅ ${el}`;
  if (status === "rejected") return `⛔ ${el}`;
  return `⏱ ${el}`;
}

function startHubLiveTimers() {
  if (!hubTickTimer) {
    hubTickTimer = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      document.querySelectorAll("[data-hub-timer]").forEach(el => {
        const st = el.dataset.status;
        if (st === "delivered" || st === "rejected") return;
        el.textContent = computeHubTimerText(el.dataset.created, el.dataset.updated, st);
      });
    }, 1000);
  }
  if (!hubPollTimer) {
    // Lightweight 5-second cross-tab/cross-device order watcher while inside Orders screen
    hubPollTimer = setInterval(async () => {
      if (document.visibilityState !== "visible" || !isInsideOrdersScreen()) return;
      const place = store.getState().place;
      if (!place || !repoRef) return;
      try {
        const all = await repoRef.orders.list(place.id);
        const fresh = all.filter(o => !knownOrderIds.has(o.id));
        if (fresh.length) {
          fresh.forEach(o => knownOrderIds.add(o.id));
          playAlertTone();
          showTopNewOrderAlert(fresh[0]);
          renderOrdersPane();
        }
      } catch (e) {}
    }, 5000);
  }
}

function showTopNewOrderAlert(order) {
  const banner = document.getElementById("newOrderTopAlert");
  const title = document.getElementById("newOrderAlertTitle");
  const desc = document.getElementById("newOrderAlertDesc");
  if (!banner) return;
  if (title) title.textContent = `🔔 طلب جديد وصل! فاتورة #${order.invoice_no}`;
  if (desc) desc.textContent = `${order.customer_name || "عميل"} • ${Number(order.total || 0).toFixed(2)} ${getCurrency()}`;
  banner.classList.add("open");
  if (alertHideTimer) clearTimeout(alertHideTimer);
  alertHideTimer = setTimeout(() => banner.classList.remove("open"), 9000);
}

async function syncFreshSettings() {
  const place = store.getState().place;
  if (!place || !repoRef) return store.getState().settings;
  try {
    const fresh = await repoRef.settings.get(place.id);
    if (fresh) store.setState({ settings: fresh });
    return fresh;
  } catch (e) {
    return store.getState().settings;
  }
}

function renderTabsBar() {
  const bar = document.getElementById("placeHubTabsBar");
  if (!bar) return;
  const showCoupons = store.getState().settings?.order_rules?.showCouponsTabInPlaceHub !== false;
  const showZones = store.getState().settings?.order_rules?.showZonesTabInPlaceHub === true;
  const showStats = store.getState().settings?.order_rules?.showStatsTabInPlaceHub !== false;
  const showInventory = Boolean(store.getState().settings?.order_rules?.enableInventory);
  const visible = PLACE_HUB_TABS.filter(t => {
    if (t.id === "coupons" && !showCoupons) return false;
    if (t.id === "zones" && !showZones) return false;
    if (t.id === "stats" && !showStats) return false;
    if (t.id === "inventory" && !showInventory) return false;
    return true;
  });
  bar.innerHTML = visible.map(t => {
    const lbl = t.id === "tools" ? getLabel("futureToolsTab") : t.label;
    return `<button type="button" class="tab-btn ${activeTabId === t.id ? "active" : ""}" data-hubtab="${esc(t.id)}">${t.icon} ${esc(lbl)}${isTabLocked(t.id) ? " 🔒" : ""}</button>`;
  }).join("");
  bar.querySelectorAll("[data-hubtab]").forEach(b => b.addEventListener("click", () => switchHubTab(b.dataset.hubtab)));

  const lockBtn = document.getElementById("hubLockSessionBtn");
  if (lockBtn) lockBtn.style.display = anySessionUnlocked() ? "inline-flex" : "none";
  const spBadge = document.getElementById("hubSpecialBadge");
  if (spBadge) spBadge.style.display = isTimedSessionUnlocked(sessionStorage, hubKey("special_unlocked")) ? "inline-flex" : "none";
}

function renderHubOrdersKpis(allOrders = []) {
  const bar = document.getElementById("hubOrdersKpiBar");
  if (!bar) return;
  const showKpis = store.getState().settings?.ui_config?.showHubKpis === true;
  if (!showKpis) {
    bar.style.display = "none";
    return;
  }
  const k = computeOperationalKpis(allOrders);
  const cur = getCurrency();
  bar.style.display = "grid";
  bar.innerHTML = `
    <div style="padding:8px 10px; border:1px solid var(--border); border-radius:10px; background:var(--bg-elevated);">
      <div style="font-size:0.7rem; color:var(--text-muted);">طلبات اليوم (نشط / إجمالي)</div>
      <div style="font-size:1.05rem; font-weight:900; color:var(--accent);">${k.activeCount} / ${k.todayCount}</div>
      <div style="font-size:0.68rem; color:var(--text-secondary);">جديد ${k.byStatus.pending} • جاهز ${k.byStatus.ready} • مسلّم ${k.byStatus.delivered} • مرفوض ${k.byStatus.rejected}</div>
    </div>
    <div style="padding:8px 10px; border:1px solid var(--border); border-radius:10px; background:var(--bg-elevated);">
      <div style="font-size:0.7rem; color:var(--text-muted);">مبيعات اليوم</div>
      <div style="font-size:1.05rem; font-weight:900; color:var(--success);">${k.todayRevenue.toFixed(0)} ${esc(cur)}</div>
      <div style="font-size:0.68rem; color:var(--text-secondary);">بدون الطلبات المرفوضة</div>
    </div>
    <div style="padding:8px 10px; border:1px solid var(--border); border-radius:10px; background:var(--bg-elevated);">
      <div style="font-size:0.7rem; color:var(--text-muted);">متوسط قيمة الطلب (AOV)</div>
      <div style="font-size:1.05rem; font-weight:900; color:var(--text-primary);">${k.avgOrderValue.toFixed(0)} ${esc(cur)}</div>
    </div>
    <div style="padding:8px 10px; border:1px solid var(--border); border-radius:10px; background:var(--bg-elevated);">
      <div style="font-size:0.7rem; color:var(--text-muted);">استخدام الكوبونات</div>
      <div style="font-size:1.05rem; font-weight:900; color:var(--warning);">${k.couponUsageRatePct}%</div>
      <div style="font-size:0.68rem; color:var(--text-secondary);">${k.couponUsedCount} من ${k.todayCount} طلب</div>
    </div>`;
}

async function renderOrdersPane() {
  const host = document.getElementById("hubOrdersList");
  const place = store.getState().place;
  if (!host || !place || !repoRef) return;
  const q = (document.getElementById("hubOrderSearch")?.value || "").trim().toLowerCase();
  const typeF = document.getElementById("hubOrderTypeFilter")?.value || "all";
  const allOrders = await repoRef.orders.list(place.id, { limit: 250 });
  if (!knownOrderIds.size) {
    allOrders.forEach(o => knownOrderIds.add(o.id));
  }
  renderHubOrdersKpis(allOrders);
  const orders = ordersStatusFilter === "all" ? allOrders : allOrders.filter(o => o.status === ordersStatusFilter);
  const filtered = orders.filter(o => {
    if (typeF !== "all" && o.order_type !== typeF) return false;
    if (q) {
      const hay = `${o.invoice_no} ${o.customer_name} ${o.customer_phone} ${o.address} ${(o.items || []).map(i => i.item_name).join(" ")}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  if (!filtered.length) { host.innerHTML = `<div class="empty-state">لا توجد طلبات مطابقة للفلتر الحالي.</div>`; return; }
  const stTxt = { pending: "طلب جديد", confirmed: "تم الاستلام", ready: "جاهز للتسليم", delivered: "تم التسليم", rejected: "مرفوض" };
  const invCfg = store.getState().settings?.invoice_config || {};
  host.innerHTML = filtered.map(o => {
    const timerCls = o.status === "delivered" ? "done" : (o.status === "rejected" ? "rejected" : "");
    return `
    <div class="order-card">
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px;">
        <strong>فاتورة #${esc(o.invoice_no)} — ${esc(o.customer_name || "عميل")}</strong>
        <span class="badge-pill ${esc(o.status)}">${esc(stTxt[o.status] || o.status)}</span>
      </div>
      <div class="order-meta-row">
        <span>🕒 وقت الطلب: ${esc(formatHubOrderTime(o.created_at))}</span>
        <span class="order-timer-pill ${timerCls}" data-hub-timer data-created="${esc(o.created_at || "")}" data-updated="${esc(o.updated_at || "")}" data-status="${esc(o.status)}">${esc(computeHubTimerText(o.created_at, o.updated_at, o.status))}</span>
      </div>
      <div style="font-size:0.78rem; color:var(--text-muted); margin:4px 0;">
        ${esc(o.order_type)} ${o.customer_phone ? `• ${esc(o.customer_phone)}` : ""} ${o.table_number ? `• طاولة ${esc(o.table_number)}` : ""} • <strong>${Number(o.total).toFixed(2)} ${esc(getCurrency())}</strong>
      </div>
      <div style="margin:6px 0;">
        ${buildOrderItemsHtml({
          items: o.items || [],
          layout: resolveTableLayout(store.getState().settings, "hubOrders"),
          lang: "ar",
          currency: getCurrency(),
          addonBatchLabel: getLabel("addonBatchLabel"),
          formatTime: formatHubOrderTime,
          labels: {
            colItem: "الصنف",
            colQty: "الكمية",
            colSize: "الحجم",
            colPrice: "السعر",
            colTotal: "الإجمالي"
          },
          resolveItemName: (it) => it.item_name || "",
          resolveSizeLabel: (it) => (Number(it.weight_kg) > 0 ? translateWeightLabel(it.weight_kg, "ar") : (it.size_name || "")),
          escapeHtml: esc
        })}
      </div>
      ${o.status === "rejected" && o.rejection_reason ? `<div style="font-size:0.78rem; color:var(--danger); margin-bottom:6px;">سبب الرفض: ${esc(o.rejection_reason)}</div>` : ""}
      <div style="display:flex; gap:6px; flex-wrap:wrap;">
        ${!["confirmed", "ready", "delivered"].includes(o.status) ? `<button type="button" class="btn btn-sm btn-success" data-ost="${esc(o.id)}:confirmed">✅ تم الاستلام</button>` : ""}
        ${!["ready", "delivered"].includes(o.status) ? `<button type="button" class="btn btn-sm" data-ost="${esc(o.id)}:ready">📦 جاهز</button>` : ""}
        ${o.status !== "delivered" ? `<button type="button" class="btn btn-sm" data-ost="${esc(o.id)}:delivered">🎉 تم التسليم</button>` : ""}
        ${!["rejected", "delivered"].includes(o.status) ? `<button type="button" class="btn btn-sm btn-danger" data-ost="${esc(o.id)}:rejected">❌ رفض</button>` : ""}
        ${invCfg.enablePrint !== false ? `<button type="button" class="btn btn-sm btn-primary" data-print="${esc(o.id)}">🖨️ طباعة / QR</button>` : ""}
      </div>
    </div>`;
  }).join("");

  host.querySelectorAll("[data-ost]").forEach(btn => btn.addEventListener("click", async () => {
    const [oid, nextSt] = btn.dataset.ost.split(":");
    let reason = "";
    if (nextSt === "rejected") {
      const r = prompt("سبب رفض الطلب (إلزامي):");
      if (r === null) return;
      reason = r.trim();
      if (!reason) { showToast("يرجى كتابة سبب الرفض.", "error"); return; }
    }
    try {
      await repoRef.orders.updateStatus(oid, nextSt, reason);
      logHubAudit(nextSt === "rejected" ? "order_rejected" : "order_status", "order", oid, { nextStatus: nextSt, ...(reason ? { reason } : {}) });
      showToast("تم تحديث حالة الطلب بنجاح.", "success");
      renderOrdersPane();
    } catch (e) { showToast(e.message, "error"); }
  }));

  host.querySelectorAll("[data-print]").forEach(btn => btn.addEventListener("click", async () => {
    const ord = filtered.find(o => o.id === btn.dataset.print);
    if (!ord) return;
    const html = buildThermalReceiptHtml({
      placeName: place.name_ar,
      currency: getCurrency(),
      order: ord,
      showBarcode: invCfg.showBarcode !== false,
      showQr: invCfg.showQr !== false,
      qrFormat: invCfg.qrFormat || "json",
      footerText: invCfg.footerText || ""
    });
    const w = window.open("", "_blank", "width=400,height=660");
    if (!w) { showToast("يرجى السماح بالنوافذ المنبثقة للطباعة.", "warning"); return; }
    w.document.open(); w.document.write(html); w.document.close();
  }));
}

async function renderCouponsPane() {
  const host = document.getElementById("hubCouponsList");
  const place = store.getState().place;
  if (!host || !place || !repoRef) return;
  const all = await repoRef.coupons.list(place.id);
  const stF = document.getElementById("hubCouponStatusFilter")?.value || "all";
  const tpF = document.getElementById("hubCouponTypeFilter")?.value || "all";
  const filtered = filterCoupons(all, { status: stF, type: tpF });
  const fmtLbl = { text: "📝 نص", qr: "📱 QR", barcode: "🏷️ باركود" };
  host.innerHTML = filtered.length
    ? filtered.map(c => {
        const exp = getCouponExpiryInfo(c.expires_at);
        const rulesSummary = summarizeCouponRules(c);
        const typeLbl = c.type === "percent" ? `${c.value}%` : (c.type === "free_delivery" ? "توصيل مجاني" : `${c.value} ${getCurrency()}`);
        const running = c.is_active !== false && !exp.expired;
        return `<div class="order-card" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
          <div>
            <strong dir="ltr" style="color:var(--accent);">${esc(c.code)}</strong>
            <span class="badge-pill">${fmtLbl[c.display_format || "text"]}</span>
            <span style="font-size:0.84rem;">(${typeLbl})</span>
            <div style="font-size:0.76rem; color:${running ? "var(--success)" : "var(--danger)"}; margin-top:3px;">${running ? "● شغال" : (exp.expired ? "● منتهي" : "● موقوف")} • ${esc(exp.label)}</div>
            ${rulesSummary ? `<div style="font-size:0.74rem; color:var(--text-secondary); margin-top:2px;">⚙️ ${esc(rulesSummary)}</div>` : ""}
          </div>
          <div style="display:flex; gap:6px; flex-wrap:wrap;">
            <button type="button" class="btn btn-sm btn-primary" data-cprint="${esc(c.id)}">🖨️ مشاركة</button>
            <button type="button" class="btn btn-sm" data-ctog="${esc(c.id)}">${c.is_active !== false ? "إيقاف" : "تفعيل"}</button>
            <button type="button" class="btn btn-sm btn-danger" data-cdel="${esc(c.id)}">🗑️</button>
          </div>
        </div>`;
      }).join("")
    : `<div class="empty-state">لا توجد كوبونات مطابقة.</div>`;

  host.querySelectorAll("[data-cprint]").forEach(btn => btn.addEventListener("click", () => {
    const c = filtered.find(x => x.id === btn.dataset.cprint);
    if (!c) return;
    let vis = `<div style="font-size:24px;font-weight:900;padding:12px;border:2px dashed #111;border-radius:10px;margin:12px 0;direction:ltr;">${esc(c.code)}</div>`;
    if (c.display_format === "qr") vis += `<img src="https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(c.code)}" width="180" height="180">`;
    else if (c.display_format === "barcode") vis += buildBarcodeSvg(c.code);
    const w = window.open("", "_blank", "width=420,height=560");
    if (!w) { showToast("اسمح بالنوافذ المنبثقة.", "warning"); return; }
    w.document.write(`<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${esc(c.code)}</title></head><body style="font-family:Arial;text-align:center;padding:18px;"><h2>${esc(place.name_ar)}</h2>${vis}<p>${esc(getCouponExpiryInfo(c.expires_at).label)}</p><button onclick="window.print()">طباعة</button></body></html>`);
    w.document.close();
  }));
  host.querySelectorAll("[data-ctog]").forEach(btn => btn.addEventListener("click", async () => {
    const c = filtered.find(x => x.id === btn.dataset.ctog);
    if (!c) return;
    await repoRef.coupons.save({ ...c, is_active: c.is_active === false });
    logHubAudit("coupon_toggle", "coupon", c.id, { code: c.code, is_active: c.is_active === false });
    await refreshDatabaseState(repoRef);
    renderCouponsPane();
  }));
  host.querySelectorAll("[data-cdel]").forEach(btn => btn.addEventListener("click", async () => {
    const c = filtered.find(x => x.id === btn.dataset.cdel);
    await repoRef.coupons.remove(btn.dataset.cdel);
    logHubAudit("coupon_delete", "coupon", btn.dataset.cdel, { code: c?.code || "" });
    await refreshDatabaseState(repoRef);
    renderCouponsPane();
  }));
}

function updateOfferSelectedCount() {
  const el = document.getElementById("offerSelectedCount");
  if (el) el.textContent = `${selectedOfferItemIds.size} صنف محدد`;
}

function renderOfferSelectors() {
  const { items, categories } = store.getState();
  const cur = getCurrency();
  const q = (document.getElementById("offerItemSearch")?.value || "").trim().toLowerCase();
  const host = document.getElementById("offerItemsChecklist");
  if (host) {
    const filtered = items.filter(it => {
      if (!q) return true;
      return `${it.name_ar} ${it.name_en} ${it.barcode} ${it.pos_code}`.toLowerCase().includes(q);
    });
    host.innerHTML = filtered.slice(0, 200).map(it => {
      const checked = selectedOfferItemIds.has(it.id);
      const priceVal = it.pricing_type === "weight" ? Number(it.price_per_kg || it.price) : Number(it.price);
      const hasDisc = Number(it.original_price || 0) > priceVal;
      return `<label class="multi-check-row ${checked ? "checked" : ""}">
        <span class="multi-check-main">
          <input type="checkbox" class="offer-item-cb" data-oid="${esc(it.id)}" ${checked ? "checked" : ""}>
          <span>${esc(it.name_ar)}</span>
          ${hasDisc ? `<span class="badge-pill rejected" style="font-size:0.66rem;padding:1px 6px;">عرض</span>` : ""}
        </span>
        <span style="font-size:0.78rem;font-weight:700;color:var(--accent);">${priceVal.toFixed(0)} ${esc(cur)}${it.pricing_type === "weight" ? "/كجم" : ""}</span>
      </label>`;
    }).join("") || `<div class="empty-state" style="padding:10px;">لا توجد أصناف مطابقة</div>`;
    host.querySelectorAll(".offer-item-cb").forEach(cb => {
      cb.addEventListener("change", () => {
        if (cb.checked) selectedOfferItemIds.add(cb.dataset.oid);
        else selectedOfferItemIds.delete(cb.dataset.oid);
        cb.closest(".multi-check-row")?.classList.toggle("checked", cb.checked);
        updateOfferSelectedCount();
      });
    });
  }
  updateOfferSelectedCount();
  const rndEl = document.getElementById("offerRoundingBadge");
  if (rndEl) {
    const mode = String(store.getState().settings?.order_rules?.discountRounding || "none");
    const rndLabels = {
      none: "بدون تقريب (دقيق)",
      "1": "لأقرب 1 ج.م",
      "5": "لأقرب 5 ج.م",
      "10": "لأقرب 10 ج.م"
    };
    rndEl.textContent = `ℹ️ التقريب النشط للنسبة %: ${rndLabels[mode] || mode}`;
  }
  const catSel = document.getElementById("offerCatSelect");
  if (catSel) {
    catSel.innerHTML = categories.map(c =>
      `<option value="${esc(c.id)}">${esc(c.name_ar)} (${items.filter(i => i.category_id === c.id).length})</option>`
    ).join("");
  }
  renderActiveOffersList();
}

function getBundleOrigSum() {
  const { items } = store.getState();
  let sum = 0;
  for (const [id, qty] of selectedBundleItems.entries()) {
    const it = items.find(x => x.id === id);
    if (!it) continue;
    const base = Number(it.original_price > 0 ? it.original_price : (it.pricing_type === "weight" ? (it.price_per_kg || it.price) : it.price));
    sum += base * Math.max(1, Number(qty) || 1);
  }
  return Math.round(sum * 100) / 100;
}

function updateBundleSumHint() {
  const hint = document.getElementById("bundleOrigSumHint");
  if (!hint) return;
  const sum = getBundleOrigSum();
  const count = Array.from(selectedBundleItems.values()).reduce((s, q) => s + q, 0);
  hint.textContent = `إجمالي الأصناف المختارة (${count}): ${sum.toFixed(0)} ${getCurrency()}`;
}

function renderBundlesPane() {
  const { items } = store.getState();
  const cur = getCurrency();
  const q = (document.getElementById("bundleItemSearch")?.value || "").trim().toLowerCase();
  const host = document.getElementById("bundleItemsChecklist");
  if (host) {
    const candidates = items.filter(it => {
      if (Array.isArray(it.tags) && it.tags.includes("bundle")) return false;
      if (!q) return true;
      return `${it.name_ar} ${it.name_en} ${it.barcode} ${it.pos_code}`.toLowerCase().includes(q);
    });
    host.innerHTML = candidates.slice(0, 200).map(it => {
      const qty = selectedBundleItems.get(it.id) || 0;
      const checked = qty > 0;
      const base = Number(it.original_price > 0 ? it.original_price : (it.pricing_type === "weight" ? (it.price_per_kg || it.price) : it.price));
      return `<div class="multi-check-row ${checked ? "checked" : ""}">
        <label class="multi-check-main" style="cursor:pointer;">
          <input type="checkbox" class="bundle-item-cb" data-bid="${esc(it.id)}" ${checked ? "checked" : ""}>
          <span>${esc(it.name_ar)}</span>
          <span style="font-size:0.75rem;color:var(--text-muted);">(${base.toFixed(0)} ${esc(cur)})</span>
        </label>
        ${checked ? `<span class="bundle-qty-wrap">
          <button type="button" class="bundle-qty-btn" data-bqdec="${esc(it.id)}">−</button>
          <strong style="min-width:18px;text-align:center;">${qty}</strong>
          <button type="button" class="bundle-qty-btn" data-bqinc="${esc(it.id)}">+</button>
        </span>` : ""}
      </div>`;
    }).join("") || `<div class="empty-state" style="padding:10px;">لا توجد أصناف مطابقة</div>`;

    host.querySelectorAll(".bundle-item-cb").forEach(cb => cb.addEventListener("change", () => {
      if (cb.checked) selectedBundleItems.set(cb.dataset.bid, 1);
      else selectedBundleItems.delete(cb.dataset.bid);
      renderBundlesPane();
    }));
    host.querySelectorAll("[data-bqdec]").forEach(btn => btn.addEventListener("click", () => {
      const id = btn.dataset.bqdec;
      const qVal = (selectedBundleItems.get(id) || 1) - 1;
      if (qVal <= 0) selectedBundleItems.delete(id);
      else selectedBundleItems.set(id, qVal);
      renderBundlesPane();
    }));
    host.querySelectorAll("[data-bqinc]").forEach(btn => btn.addEventListener("click", () => {
      const id = btn.dataset.bqinc;
      selectedBundleItems.set(id, (selectedBundleItems.get(id) || 1) + 1);
      renderBundlesPane();
    }));
  }
  updateBundleSumHint();
  renderUnifiedOffersRegistry();
}

async function saveOffersRegistry(nextRegistry) {
  const { place, settings } = store.getState();
  if (!place || !repoRef) return;
  const nextSettings = {
    ...(settings || { place_id: place.id }),
    order_rules: {
      ...(settings?.order_rules || {}),
      activeOffersRegistry: nextRegistry
    }
  };
  await repoRef.settings.save(nextSettings);
  store.setState({ settings: nextSettings });
}

function getLiveOffersRegistry() {
  const { settings, items } = store.getState();
  return normalizeOffersRegistry(settings?.order_rules?.activeOffersRegistry || [], items);
}

function renderActiveOffersList() {
  renderUnifiedOffersRegistry();
}

function renderUnifiedOffersRegistry() {
  const host = document.getElementById("activeOffersListHost");
  if (!host) return;
  const { items } = store.getState();
  const cur = getCurrency();
  const registry = getLiveOffersRegistry();

  if (!registry.length) {
    host.innerHTML = `<div class="empty-state">لا توجد عروض أو باكدجات نشطة حالياً.</div>`;
    return;
  }

  const itemById = new Map(items.map(i => [i.id, i]));
  const nonBundleItems = items.filter(i => !isBundleItem(i));

  host.innerHTML = registry.map((off, idx) => {
    const isExpanded = expandedOfferId === off.id;
    const seq = idx + 1;
    if (off.kind === "bundle") {
      const bItem = itemById.get(off.bundleItemId);
      if (!bItem) return "";
      const price = Number(bItem.price || 0);
      const orig = Number(bItem.original_price || 0);
      const pct = orig > price && orig > 0 ? Math.round(((orig - price) / orig) * 100) : 0;
      const comps = Array.isArray(off.bundleComponents) ? off.bundleComponents : [];
      return `
        <div class="order-card" style="padding:10px 12px;">
          <div data-toggle-offer="${esc(off.id)}" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; cursor:pointer;">
            <div>
              <strong>${seq}- 🎁 عرض باكدج (${esc(bItem.name_ar)})</strong>
              ${pct > 0 ? `<span class="badge-pill rejected" style="margin-inline-start:6px;">وفّر ${pct}%</span>` : ""}
              <div style="font-size:0.78rem; color:var(--text-secondary); margin-top:2px;">
                ${orig > price ? `<span class="price-old">${formatCleanPrice(orig)} ${esc(cur)}</span> ` : ""}
                <strong style="color:var(--accent);">${formatCleanPrice(price)} ${esc(cur)}</strong>
                ${bItem.barcode ? ` • باركود: <code>${esc(bItem.barcode)}</code>` : ""}
              </div>
            </div>
            <span class="btn btn-sm">${isExpanded ? "▲ إخفاء التفاصيل" : "▼ عرض وتعديل"}</span>
          </div>
          ${isExpanded ? `
            <div style="margin-top:10px; padding-top:10px; border-top:1px dashed var(--border-strong);">
              <div style="font-size:0.78rem; color:var(--text-secondary); margin-bottom:8px;">${esc(bItem.description || "")}</div>
              <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center; margin-bottom:8px;">
                <label class="field-label" style="margin:0;">سعر الباكدج:</label>
                <input type="number" class="field-input" style="width:110px;" min="1" step="0.5" data-bnd-price-in="${esc(off.id)}" value="${price}">
                <button type="button" class="btn btn-sm btn-success" data-bnd-price-save="${esc(off.id)}">💾 حفظ السعر</button>
              </div>
              ${comps.length ? comps.map((c, ci) => `
                <div style="display:flex; justify-content:space-between; align-items:center; padding:5px 8px; border:1px solid var(--border); border-radius:8px; margin-bottom:5px; font-size:0.82rem;">
                  <span>${c.qty || 1}× ${esc(c.name)}</span>
                  <button type="button" class="btn btn-sm btn-danger" data-bnd-rm-comp="${esc(off.id)}:${ci}">✕ حذف</button>
                </div>`).join("") : `<div style="font-size:0.76rem; color:var(--text-muted); margin-bottom:6px;">(باكدج قديم — يمكنك تعديل سعره أو إضافة مكونات جديدة أو حذفه.)</div>`}
              <div style="display:flex; gap:6px; flex-wrap:wrap; margin:8px 0;">
                <select class="field-input" style="flex:1; min-width:160px;" data-bnd-add-sel="${esc(off.id)}">
                  <option value="">+ اختر صنفاً لإضافته للباكدج...</option>
                  ${nonBundleItems.map(x => `<option value="${esc(x.id)}">${esc(x.name_ar)} (${formatCleanPrice(x.original_price > 0 ? x.original_price : x.price)} ${esc(cur)})</option>`).join("")}
                </select>
                <button type="button" class="btn btn-sm btn-primary" data-bnd-add-btn="${esc(off.id)}">+ إضافة</button>
              </div>
              <button type="button" class="btn btn-sm btn-danger" data-del-offer="${esc(off.id)}" style="width:100%;">🗑️ حذف الباكدج بالكامل</button>
            </div>` : ""}
        </div>`;
    }

    // Discount Offer Card
    const incItems = (off.itemIds || []).map(id => itemById.get(id)).filter(Boolean);
    const incSet = new Set(incItems.map(i => i.id));
    const availableToAdd = nonBundleItems.filter(i => !incSet.has(i.id));
    const badgeTxt = off.discountType === "percent"
      ? `خصم ${off.discountValue}%`
      : off.discountType === "fixed"
      ? `خصم ${off.discountValue} ${cur}`
      : `سعر ${off.discountValue} ${cur}`;
    return `
      <div class="order-card" style="padding:10px 12px;">
        <div data-toggle-offer="${esc(off.id)}" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; cursor:pointer;">
          <div>
            <strong>${seq}- 🏷️ عرض خصم على أصناف — ${esc(off.name)}</strong>
            <span class="badge-pill rejected" style="margin-inline-start:6px;">${esc(badgeTxt)}</span>
            <div style="font-size:0.78rem; color:var(--text-secondary); margin-top:2px;">يشمل <strong>${incItems.length}</strong> صنف</div>
          </div>
          <span class="btn btn-sm">${isExpanded ? "▲ إخفاء التفاصيل" : "▼ عرض وتعديل"}</span>
        </div>
        ${isExpanded ? `
          <div style="margin-top:10px; padding-top:10px; border-top:1px dashed var(--border-strong);">
            ${incItems.map(it => {
              const curP = Number(it.pricing_type === "weight" ? (it.price_per_kg || it.price) : it.price);
              const origP = Number(it.original_price || 0);
              return `<div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; padding:6px 8px; border:1px solid var(--border); border-radius:8px; margin-bottom:5px; font-size:0.82rem;">
                <div>
                  <strong>${esc(it.name_ar)}</strong>
                  <div style="font-size:0.76rem;"><span class="price-old">${formatCleanPrice(origP)} ${esc(cur)}</span> <strong style="color:var(--accent); margin-inline-start:4px;">${formatCleanPrice(curP)} ${esc(cur)}</strong></div>
                </div>
                <button type="button" class="btn btn-sm btn-danger" data-off-rm-item="${esc(off.id)}:${esc(it.id)}">✕ حذف من العرض</button>
              </div>`;
            }).join("")}
            <div style="display:flex; gap:6px; flex-wrap:wrap; margin:8px 0;">
              <select class="field-input" style="flex:1; min-width:160px;" data-off-add-sel="${esc(off.id)}">
                <option value="">+ اختر صنفاً لإضافته لهذا العرض...</option>
                ${availableToAdd.map(x => `<option value="${esc(x.id)}">${esc(x.name_ar)} (${formatCleanPrice(x.price)} ${esc(cur)})</option>`).join("")}
              </select>
              <button type="button" class="btn btn-sm btn-primary" data-off-add-btn="${esc(off.id)}">+ إضافة</button>
            </div>
            <button type="button" class="btn btn-sm btn-danger" data-del-offer="${esc(off.id)}" style="width:100%;">🗑️ حذف العرض بالكامل واستعادة الأسعار الأصلية</button>
          </div>` : ""}
      </div>`;
  }).join("");

  // Toggle expand/collapse
  host.querySelectorAll("[data-toggle-offer]").forEach(el => el.addEventListener("click", () => {
    const id = el.dataset.toggleOffer;
    expandedOfferId = expandedOfferId === id ? "" : id;
    renderUnifiedOffersRegistry();
  }));

  // Remove single item from discount offer
  host.querySelectorAll("[data-off-rm-item]").forEach(btn => btn.addEventListener("click", async () => {
    const [offId, itemId] = btn.dataset.offRmItem.split(":");
    const it = store.getState().items.find(x => x.id === itemId);
    if (!it) return;
    await restoreItemOriginalPrice(it);
    const nextReg = getLiveOffersRegistry().map(o => o.id === offId ? { ...o, itemIds: (o.itemIds || []).filter(x => x !== itemId) } : o).filter(o => o.kind === "bundle" || (o.itemIds && o.itemIds.length));
    await saveOffersRegistry(nextReg);
    await refreshDatabaseState(repoRef);
    renderOfferSelectors();
    showToast(`↺ تم حذف «${it.name_ar}» من العرض.`, "info");
  }));

  // Add item into existing discount offer
  host.querySelectorAll("[data-off-add-btn]").forEach(btn => btn.addEventListener("click", async () => {
    const offId = btn.dataset.offAddBtn;
    const sel = host.querySelector(`[data-off-add-sel="${offId}"]`);
    const itemId = sel?.value;
    if (!itemId) return;
    const off = getLiveOffersRegistry().find(o => o.id === offId);
    const it = store.getState().items.find(x => x.id === itemId);
    if (!off || !it) return;
    await applyOfferToItem(it, off.discountType || "percent", off.discountValue || 10);
    const curReg = getLiveOffersRegistry();
    const exists = curReg.some(o => o.id === offId);
    const nextReg = exists
      ? curReg.map(o => o.id === offId ? { ...o, itemIds: Array.from(new Set([...(o.itemIds || []), itemId])) } : o)
      : [...curReg, { ...off, itemIds: Array.from(new Set([...(off.itemIds || []), itemId])) }];
    await saveOffersRegistry(nextReg);
    await refreshDatabaseState(repoRef);
    renderOfferSelectors();
    showToast(`✅ تمت إضافة «${it.name_ar}» إلى العرض.`, "success");
  }));

  // Update bundle price
  host.querySelectorAll("[data-bnd-price-save]").forEach(btn => btn.addEventListener("click", async () => {
    const offId = btn.dataset.bndPriceSave;
    const off = getLiveOffersRegistry().find(o => o.id === offId);
    const bItem = off ? store.getState().items.find(x => x.id === off.bundleItemId) : null;
    const nextPrice = Number(host.querySelector(`[data-bnd-price-in="${offId}"]`)?.value || 0);
    if (!bItem || !(nextPrice > 0)) { showToast("أدخل سعراً صالحاً.", "error"); return; }
    await repoRef.items.save({ ...bItem, price: nextPrice });
    const nextReg = getLiveOffersRegistry().map(o => o.id === offId ? { ...o, bundlePrice: nextPrice } : o);
    await saveOffersRegistry(nextReg);
    await refreshDatabaseState(repoRef);
    renderUnifiedOffersRegistry();
    showToast("✅ تم تحديث سعر الباكدج.", "success");
  }));

  // Remove / Add component inside bundle
  const rebuildBundleFromComps = async (off, nextComps) => {
    const allItems = store.getState().items;
    const bItem = allItems.find(x => x.id === off.bundleItemId);
    if (!bItem) return;
    let origSum = 0;
    const parts = [];
    nextComps.forEach(c => {
      const ref = allItems.find(x => x.id === c.itemId);
      const base = ref ? Number(ref.original_price > 0 ? ref.original_price : (ref.pricing_type === "weight" ? (ref.price_per_kg || ref.price) : ref.price)) : 0;
      origSum += base * Number(c.qty || 1);
      parts.push(`${c.qty || 1}× ${c.name}`);
    });
    origSum = Math.round(origSum * 100) / 100;
    await repoRef.items.save({
      ...bItem,
      description: parts.length ? `محتويات الباكدج: ${parts.join(" + ")}` : bItem.description,
      original_price: origSum > Number(bItem.price) ? origSum : 0
    });
    const curReg = getLiveOffersRegistry();
    const exists = curReg.some(o => o.id === off.id);
    const nextReg = exists
      ? curReg.map(o => o.id === off.id ? { ...o, bundleComponents: nextComps } : o)
      : [...curReg, { ...off, bundleComponents: nextComps }];
    await saveOffersRegistry(nextReg);
    await refreshDatabaseState(repoRef);
    renderUnifiedOffersRegistry();
  };

  host.querySelectorAll("[data-bnd-rm-comp]").forEach(btn => btn.addEventListener("click", async () => {
    const [offId, idxStr] = btn.dataset.bndRmComp.split(":");
    const off = getLiveOffersRegistry().find(o => o.id === offId);
    if (!off) return;
    const nextComps = (off.bundleComponents || []).filter((_, i) => i !== Number(idxStr));
    await rebuildBundleFromComps(off, nextComps);
    showToast("تم حذف المكوّن من الباكدج.", "info");
  }));

  host.querySelectorAll("[data-bnd-add-btn]").forEach(btn => btn.addEventListener("click", async () => {
    const offId = btn.dataset.bndAddBtn;
    const itemId = host.querySelector(`[data-bnd-add-sel="${offId}"]`)?.value;
    if (!itemId) return;
    const off = getLiveOffersRegistry().find(o => o.id === offId);
    const ref = store.getState().items.find(x => x.id === itemId);
    if (!off || !ref) return;
    const nextComps = [...(off.bundleComponents || []), { itemId: ref.id, name: ref.name_ar, qty: 1 }];
    await rebuildBundleFromComps(off, nextComps);
    showToast(`✅ تمت إضافة «${ref.name_ar}» إلى الباكدج.`, "success");
  }));

  // Delete entire offer (discount or bundle)
  host.querySelectorAll("[data-del-offer]").forEach(btn => btn.addEventListener("click", async () => {
    const offId = btn.dataset.delOffer;
    const off = getLiveOffersRegistry().find(o => o.id === offId);
    if (!off || !confirm(`هل تريد حذف العرض «${off.name}» بالكامل؟`)) return;
    if (off.kind === "bundle") {
      await repoRef.items.remove(off.bundleItemId);
    } else {
      for (const iid of (off.itemIds || [])) {
        const it = store.getState().items.find(x => x.id === iid);
        if (it) await restoreItemOriginalPrice(it);
      }
    }
    const nextReg = (store.getState().settings?.order_rules?.activeOffersRegistry || []).filter(o => o.id !== offId);
    await saveOffersRegistry(nextReg);
    if (expandedOfferId === offId) expandedOfferId = "";
    await refreshDatabaseState(repoRef);
    renderOfferSelectors();
    showToast(`🗑️ تم حذف العرض «${off.name}».`, "info");
  }));
}

function calcOfferPrice(basePrice, type, val) {
  const b = Number(basePrice || 0);
  const v = Number(val || 0);
  if (type === "percent") {
    const raw = b * (1 - Math.min(95, Math.max(1, v)) / 100);
    const rounding = store.getState().settings?.order_rules?.discountRounding || "none";
    return applyDiscountRounding(raw, rounding);
  }
  if (type === "fixed") return Math.max(1, Math.round((b - Math.max(0, v)) * 100) / 100);
  if (type === "direct_price") return Math.max(1, Math.round(v * 100) / 100);
  return b;
}

async function applyOfferToItem(it, type, val) {
  const isWeight = it.pricing_type === "weight";
  const isSizes = it.pricing_type === "sizes" && Array.isArray(it.sizes) && it.sizes.length > 0;
  if (isSizes) {
    const nextSizes = it.sizes.map(sz => {
      const base = Number(sz.original_price > 0 ? sz.original_price : sz.price);
      const next = calcOfferPrice(base, type, val);
      return { ...sz, original_price: next < base ? base : 0, price: next };
    });
    const minNext = Math.min(...nextSizes.map(s => s.price));
    const minOrig = Math.min(...nextSizes.map(s => s.original_price || s.price));
    await repoRef.items.save({ ...it, price: minNext, original_price: minNext < minOrig ? minOrig : 0 }, { sizes: nextSizes });
  } else {
    const base = Number(it.original_price > 0 ? it.original_price : (isWeight ? (it.price_per_kg || it.price) : it.price));
    const next = calcOfferPrice(base, type, val);
    await repoRef.items.save({
      ...it,
      price: next,
      price_per_kg: isWeight ? next : it.price_per_kg,
      original_price: next < base ? base : 0
    });
  }
}

async function restoreItemOriginalPrice(it) {
  const isWeight = it.pricing_type === "weight";
  const isSizes = it.pricing_type === "sizes" && Array.isArray(it.sizes) && it.sizes.length > 0;
  if (isSizes) {
    const nextSizes = it.sizes.map(sz => ({
      ...sz,
      price: Number(sz.original_price > 0 ? sz.original_price : sz.price),
      original_price: 0
    }));
    await repoRef.items.save({ ...it, price: Math.min(...nextSizes.map(s => s.price)), original_price: 0 }, { sizes: nextSizes });
  } else if (Number(it.original_price || 0) > 0) {
    const orig = Number(it.original_price);
    await repoRef.items.save({
      ...it,
      price: orig,
      price_per_kg: isWeight ? orig : it.price_per_kg,
      original_price: 0
    });
  }
}

async function renderToolsPane() {
  const host = document.getElementById("hubToolsStats");
  const place = store.getState().place;
  if (!host || !place || !repoRef) return;
  const settings = await syncFreshSettings();
  const orders = await repoRef.orders.list(place.id);
  const { items, categories, coupons } = store.getState();
  host.innerHTML = `
    <div class="order-card" style="text-align:center;"><strong style="font-size:1.3rem;">${categories.length}</strong><div style="font-size:0.78rem;color:var(--text-muted);">الأقسام</div></div>
    <div class="order-card" style="text-align:center;"><strong style="font-size:1.3rem;">${items.length}</strong><div style="font-size:0.78rem;color:var(--text-muted);">الأصناف</div></div>
    <div class="order-card" style="text-align:center;"><strong style="font-size:1.3rem;">${orders.length}</strong><div style="font-size:0.78rem;color:var(--text-muted);">الطلبات</div></div>
    <div class="order-card" style="text-align:center;"><strong style="font-size:1.3rem;">${coupons.length}</strong><div style="font-size:0.78rem;color:var(--text-muted);">الكوبونات</div></div>
  `;

  // Lucky Welcome Campaign moved into Future Tools tab (#hubLuckyToolCard)
  const card = document.getElementById("hubLuckyToolCard");
  if (card) {
    const showLucky = settings?.order_rules?.showLuckyToolInHub !== false;
    card.style.display = showLucky ? "block" : "none";
    const featName = getLabel("luckyFeatureName");
    const tEl = document.getElementById("hubLuckyCardTitle");
    if (tEl) tEl.textContent = `🎁 ${featName}`;
    const lucky = { ...DEFAULT_LUCKY_CAMPAIGN, ...(settings?.lucky_campaign || {}) };
    const setCb = (id, v) => { const el = document.getElementById(id); if (el) el.checked = Boolean(v); };
    const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v ?? ""; };
    setCb("hubLuckyEnabled", Boolean(lucky.enabled));
    setVal("hubLuckyTitle", lucky.titleAr || `🎉 مبروك! كسبت ${featName}`);
    setVal("hubLuckyMinOrder", Number(lucky.minOrderAmount ?? 100));
    setVal("hubLuckyMinPct", Number(lucky.minPercent ?? 5));
    setVal("hubLuckyMaxPct", Number(lucky.maxPercent ?? 20));
    setVal("hubLuckyDurationMins", Number(lucky.durationMinutes ?? 60));
    setVal("hubLuckyMaxClaims", Number(lucky.maxClaims ?? 50));
    const stLine = document.getElementById("hubLuckyStatsLine");
    if (stLine) {
      stLine.textContent = `معرّف الحملة: ${lucky.campaignId} • المستفيدون: ${Number(lucky.claimsCount || 0)}${Number(lucky.maxClaims || 0) > 0 ? ` / ${lucky.maxClaims}` : " (مفتوح)"}`;
    }
  }
}

async function renderHubZonesPane() {
  const host = document.getElementById("hubZonesListHost");
  const { place, deliveryZones } = store.getState();
  if (!host || !place || !repoRef) return;
  const cur = getCurrency();
  host.innerHTML = deliveryZones.length
    ? deliveryZones.map(z => `
        <div class="order-card" style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; padding:8px 10px;">
          <strong style="flex:1; min-width:120px;">${esc(z.name_ar)}</strong>
          <div style="display:flex; gap:6px; align-items:center;">
            <input type="number" class="field-input" min="0" step="1" data-hzfee="${esc(z.id)}" value="${Number(z.fee || 0)}" style="width:92px; padding:5px 8px;">
            <span style="font-size:0.78rem; color:var(--text-muted);">${esc(cur)}</span>
            <button type="button" class="btn btn-sm btn-success" data-hzsave="${esc(z.id)}" title="حفظ السعر">💾</button>
            <button type="button" class="btn btn-sm btn-danger" data-hzdel="${esc(z.id)}" title="حذف المنطقة">🗑️</button>
          </div>
        </div>`).join("")
    : `<div class="empty-state">لا توجد مناطق توصيل مضافة بعد.</div>`;
  host.querySelectorAll("[data-hzsave]").forEach(btn => btn.addEventListener("click", async () => {
    const id = btn.dataset.hzsave;
    const target = store.getState().deliveryZones.find(z => z.id === id);
    if (!target) return;
    const fee = Math.max(0, Number(host.querySelector(`[data-hzfee="${id}"]`)?.value || 0));
    await repoRef.deliveryZones.save({ ...target, fee });
    await refreshDatabaseState(repoRef);
    renderHubZonesPane();
    showToast(`✅ تم تحديث سعر «${target.name_ar}» إلى ${fee} ${cur}.`, "success");
  }));
  host.querySelectorAll("[data-hzdel]").forEach(btn => btn.addEventListener("click", async () => {
    const id = btn.dataset.hzdel;
    const target = store.getState().deliveryZones.find(z => z.id === id);
    if (!target || !confirm(`هل تريد حذف منطقة «${target.name_ar}»؟`)) return;
    await repoRef.deliveryZones.remove(id);
    await refreshDatabaseState(repoRef);
    renderHubZonesPane();
    showToast("تم حذف المنطقة.", "info");
  }));
}

export function renderPlaceHubGateState() {
  const entryGate = document.getElementById("hubEntryGate");
  const tabsBar = document.getElementById("placeHubTabsBar");
  const body = document.getElementById("placeHubBody");
  const badges = document.getElementById("hubHeaderBadges");
  const errEl = document.getElementById("hubEntryErr");
  if (errEl) errEl.textContent = "";

  if (isEntryLocked()) {
    if (entryGate) entryGate.style.display = "flex";
    if (tabsBar) tabsBar.style.display = "none";
    if (body) body.style.display = "none";
    if (badges) badges.style.display = "none";
    const mode = getTenantAuthMode();
    const emailWrap = document.getElementById("hubEntryEmailWrap");
    const modeBadge = document.getElementById("hubAuthModeBadge");
    if (emailWrap) emailWrap.style.display = (repoRef?.mode === "supabase" && mode === "email_password") ? "block" : "none";
    if (modeBadge) {
      modeBadge.textContent = mode === "quick_pin"
        ? "🔢 وضع الدخول السريع للكاشير (Quick PIN آمن خادمياً)"
        : (repoRef?.mode === "supabase" ? "📧 وضع البريد الإلكتروني وكلمة المرور (أو رمز المتجر)" : "🔑 دخول بكلمة مرور المتجر");
    }
  } else {
    if (entryGate) entryGate.style.display = "none";
    if (tabsBar) tabsBar.style.display = "flex";
    if (body) body.style.display = "block";
    if (badges) badges.style.display = "flex";
    switchHubTab(activeTabId);
  }
}

async function renderInventoryPane() {
  const host = document.getElementById("hubStockListHost");
  const wlHost = document.getElementById("hubWaitlistHost");
  const { place, items, settings } = store.getState();
  if (!host || !wlHost || !place || !repoRef) return;
  const rules = settings?.order_rules || {};
  const waitlist = await repoRef.waitlist?.list(place.id, { status: "waiting" }).catch(() => []) || [];
  const waitingByItem = new Map();
  waitlist.forEach(w => waitingByItem.set(w.item_id, (waitingByItem.get(w.item_id) || 0) + 1));

  const q = (document.getElementById("hubStockSearch")?.value || "").trim().toLowerCase();
  const flt = document.getElementById("hubStockFilter")?.value || "all";
  const filtered = (items || []).filter(it => {
    if (q) {
      const hay = `${it.name_ar || ""} ${it.name_en || ""} ${it.barcode || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    const info = getEffectiveStockInfo(it, rules);
    const wCnt = waitingByItem.get(it.id) || 0;
    if (flt === "out") return info.tracked && info.outOfStock;
    if (flt === "low") return info.tracked && info.qty <= 5;
    if (flt === "waitlist") return wCnt > 0;
    return true;
  });

  host.innerHTML = filtered.map(it => {
    const wCnt = waitingByItem.get(it.id) || 0;
    const isSizes = rules.enableSizeInventory && it.pricing_type === "sizes" && Array.isArray(it.sizes) && it.sizes.length > 0;
    if (isSizes) {
      return `<div class="order-card" style="margin-bottom:8px;">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
          <strong>${esc(it.name_ar)} ${it.size_mode === "apparel" ? '<span class="pill">مقاسات</span>' : ""}</strong>
          ${wCnt ? `<span class="pill warn">🔔 ${wCnt} منتظر</span>` : ""}
        </div>
        ${it.sizes.map(sz => `
          <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; padding:4px 0; border-top:1px dashed var(--border);">
            <span style="font-size:0.84rem;">${esc(sz.name_ar || sz.name)}</span>
            <div style="display:flex; gap:4px; align-items:center;">
              <input type="number" min="0" step="1" class="field-input" style="width:76px; padding:4px 6px;" data-hub-sz-inp="${esc(it.id)}::${esc(sz.id)}" value="${sz.stock_qty ?? ""}" placeholder="∞">
              <button type="button" class="btn btn-sm btn-primary" data-hub-sz-save="${esc(it.id)}::${esc(sz.id)}">💾</button>
            </div>
          </div>`).join("")}
      </div>`;
    }
    return `<div class="order-card" style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:6px; padding:10px;">
      <div><strong>${esc(it.name_ar)}</strong> ${wCnt ? `<span class="pill warn">🔔 ${wCnt} منتظر</span>` : ""}</div>
      <div style="display:flex; gap:5px; align-items:center;">
        <input type="number" min="0" step="1" class="field-input" style="width:84px; padding:4px 8px;" data-hub-st-inp="${esc(it.id)}" value="${it.stock_qty ?? ""}" placeholder="∞">
        <button type="button" class="btn btn-sm btn-primary" data-hub-st-save="${esc(it.id)}">💾 حفظ</button>
      </div>
    </div>`;
  }).join("") || `<div style="padding:14px; text-align:center; color:var(--text-muted);">لا توجد أصناف مطابقة للفلتر.</div>`;

  host.querySelectorAll("[data-hub-st-save]").forEach(btn => btn.addEventListener("click", async () => {
    const itemId = btn.dataset.hubStSave;
    const it = (store.getState().items || []).find(x => x.id === itemId);
    if (!it) return;
    const inp = host.querySelector(`[data-hub-st-inp="${itemId}"]`);
    const nextQty = (inp?.value === "" || inp?.value === undefined) ? null : Math.max(0, Math.floor(Number(inp.value) || 0));
    const wasZero = it.stock_qty !== null && it.stock_qty !== undefined && Number(it.stock_qty) <= 0;
    await repoRef.items.save({ ...it, track_stock: nextQty !== null, stock_qty: nextQty });
    await refreshDatabaseState(repoRef);
    await renderInventoryPane();
    const waiters = waitlist.filter(w => w.item_id === it.id);
    if (wasZero && nextQty !== null && nextQty > 0 && waiters.length) {
      showToast(`🔔 توفر «${it.name_ar}» — يوجد ${waiters.length} عميل ينتظر رسالة واتساب بالأسفل!`, "warning", 7000);
    } else {
      showToast(`✅ تم تحديث كمية «${it.name_ar}».`, "success");
    }
  }));

  host.querySelectorAll("[data-hub-sz-save]").forEach(btn => btn.addEventListener("click", async () => {
    const [itemId, sizeId] = btn.dataset.hubSzSave.split("::");
    const it = (store.getState().items || []).find(x => x.id === itemId);
    if (!it || !Array.isArray(it.sizes)) return;
    const inp = host.querySelector(`[data-hub-sz-inp="${itemId}::${sizeId}"]`);
    const nextQty = (inp?.value === "" || inp?.value === undefined) ? null : Math.max(0, Math.floor(Number(inp.value) || 0));
    const oldSz = it.sizes.find(s => s.id === sizeId);
    const wasZero = oldSz && oldSz.stock_qty !== null && oldSz.stock_qty !== undefined && Number(oldSz.stock_qty) <= 0;
    const nextSizes = it.sizes.map(s => s.id === sizeId ? { ...s, stock_qty: nextQty } : s);
    await repoRef.items.save({ ...it }, { sizes: nextSizes });
    await refreshDatabaseState(repoRef);
    await renderInventoryPane();
    const waiters = waitlist.filter(w => w.item_id === it.id);
    if (wasZero && nextQty !== null && nextQty > 0 && waiters.length) {
      showToast(`🔔 توفر «${it.name_ar} (${oldSz?.name_ar || ""})» — يوجد ${waiters.length} عميل ينتظر رسالة واتساب!`, "warning", 7000);
    } else {
      showToast(`✅ تم تحديث مخزون المقاس «${oldSz?.name_ar || ""}».`, "success");
    }
  }));

  wlHost.innerHTML = waitlist.map(w => {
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
    return `<div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; padding:8px 0; border-bottom:1px dashed var(--border);">
      <div>
        <strong>${esc(w.customer_name || "عميل")}</strong> — <code dir="ltr">${esc(w.customer_phone)}</code>
        <div style="font-size:0.8rem; color:var(--text-secondary);">${esc(w.item_name || it?.name_ar || "")}${w.size_name ? ` (${esc(w.size_name)})` : ""} • ${isNowReady ? '<span style="color:var(--success);">متوفر الآن ✅</span>' : '<span style="color:var(--warning);">ما زال نافداً ⏳</span>'}</div>
      </div>
      <div style="display:flex; gap:6px;">
        ${waUrl ? `<button type="button" class="btn btn-sm btn-primary" data-hub-wl-send="${esc(w.id)}" data-hub-wl-url="${esc(waUrl)}">📲 إرسال واتساب</button>` : ""}
        <button type="button" class="btn btn-sm btn-danger" data-hub-wl-del="${esc(w.id)}">✕</button>
      </div>
    </div>`;
  }).join("") || `<div style="padding:10px; text-align:center; color:var(--text-muted);">لا يوجد عملاء في قائمة الانتظار حالياً.</div>`;

  wlHost.querySelectorAll("[data-hub-wl-send]").forEach(btn => btn.addEventListener("click", async () => {
    window.open(btn.dataset.hubWlUrl, "_blank", "noopener,noreferrer");
    await repoRef.waitlist.markNotified(btn.dataset.hubWlSend);
    await renderInventoryPane();
    showToast("✅ تم فتح واتساب وتحديث حالة الإشعار.", "success");
  }));
  wlHost.querySelectorAll("[data-hub-wl-del]").forEach(btn => btn.addEventListener("click", async () => {
    await repoRef.waitlist.remove(btn.dataset.hubWlDel);
    await renderInventoryPane();
  }));
}

async function renderStatsPane() {
  const sumHost = document.getElementById("hubStatsSummaryHost");
  const typesHost = document.getElementById("hubStatsTypesHost");
  const topHost = document.getElementById("hubStatsTopItemsHost");
  const place = store.getState().place;
  if (!sumHost || !place || !repoRef) return;
  const allOrders = await repoRef.orders.list(place.id, { limit: 300 });
  const k = computeOperationalKpis(allOrders);
  const cur = getCurrency();
  sumHost.innerHTML = `
    <div class="order-card" style="text-align:center;">
      <div style="font-size:0.75rem; color:var(--text-muted);">طلبات اليوم (نشط / إجمالي)</div>
      <div style="font-size:1.35rem; font-weight:900; color:var(--accent);">${k.activeCount} / ${k.todayCount}</div>
      <div style="font-size:0.72rem; color:var(--text-secondary);">جديد ${k.byStatus.pending} • مؤكد ${k.byStatus.confirmed} • جاهز ${k.byStatus.ready} • مسلّم ${k.byStatus.delivered} • مرفوض ${k.byStatus.rejected}</div>
    </div>
    <div class="order-card" style="text-align:center;">
      <div style="font-size:0.75rem; color:var(--text-muted);">مبيعات اليوم (بدون المرفوض)</div>
      <div style="font-size:1.35rem; font-weight:900; color:var(--success);">${k.todayRevenue.toFixed(2)} ${esc(cur)}</div>
    </div>
    <div class="order-card" style="text-align:center;">
      <div style="font-size:0.75rem; color:var(--text-muted);">متوسط قيمة الطلب (AOV)</div>
      <div style="font-size:1.35rem; font-weight:900; color:var(--text-primary);">${k.avgOrderValue.toFixed(2)} ${esc(cur)}</div>
    </div>
    <div class="order-card" style="text-align:center;">
      <div style="font-size:0.75rem; color:var(--text-muted);">معدل استخدام الكوبونات</div>
      <div style="font-size:1.35rem; font-weight:900; color:var(--warning);">${k.couponUsageRatePct}%</div>
      <div style="font-size:0.72rem; color:var(--text-secondary);">${k.couponUsedCount} من ${k.todayCount} طلب</div>
    </div>`;
  if (typesHost) {
    typesHost.innerHTML = `
      <div style="padding:10px; border:1px solid var(--border); border-radius:10px; text-align:center;">
        <div style="font-size:0.76rem; color:var(--text-muted);">🛵 دليفري</div>
        <strong style="font-size:1.25rem;">${k.byOrderType.delivery}</strong>
      </div>
      <div style="padding:10px; border:1px solid var(--border); border-radius:10px; text-align:center;">
        <div style="font-size:0.76rem; color:var(--text-muted);">🛍️ تيك أواي</div>
        <strong style="font-size:1.25rem;">${k.byOrderType.pickup}</strong>
      </div>
      <div style="padding:10px; border:1px solid var(--border); border-radius:10px; text-align:center;">
        <div style="font-size:0.76rem; color:var(--text-muted);">🍽️ صالة</div>
        <strong style="font-size:1.25rem;">${k.byOrderType.dinein}</strong>
      </div>`;
  }
  if (topHost) {
    topHost.innerHTML = k.topItems.length
      ? k.topItems.map((it, idx) => `<div style="display:flex; justify-content:space-between; align-items:center; padding:6px 0; border-bottom:1px dashed var(--border); font-size:0.84rem;">
          <span><strong>${idx + 1}.</strong> ${esc(it.name)}</span>
          <span style="color:var(--accent); font-weight:800;">×${it.qty} • ${it.revenue.toFixed(0)} ${esc(cur)}</span>
        </div>`).join("")
      : `<div class="empty-state" style="padding:12px;">لا توجد مبيعات مسجلة لليوم بعد.</div>`;
  }
}

export function switchHubTab(tabId) {
  const tab = PLACE_HUB_TABS.find(t => t.id === tabId) || PLACE_HUB_TABS[0];
  activeTabId = tab.id;
  PLACE_HUB_TABS.forEach(t => {
    const p = document.getElementById(t.paneId);
    if (p) p.style.display = "none";
  });
  const gate = document.getElementById("hubPassGate");
  const errEl = document.getElementById("hubPassErr");
  if (errEl) errEl.textContent = "";
  if (isTabLocked(tab.id)) {
    if (gate) gate.style.display = "flex";
    const lbl = document.getElementById("hubPassPrompt");
    if (lbl) lbl.textContent = `أدخل كلمة مرور «${tab.label}» للمتابعة:`;
  } else {
    if (gate) gate.style.display = "none";
    const pane = document.getElementById(tab.paneId);
    if (pane) pane.style.display = "block";
    if (tab.id === "orders") renderOrdersPane();
    else if (tab.id === "inventory") renderInventoryPane();
    else if (tab.id === "stats") renderStatsPane();
    else if (tab.id === "coupons") { renderCouponsPane(); renderOfferSelectors(); renderBundlesPane(); }
    else if (tab.id === "zones") renderHubZonesPane();
    else if (tab.id === "tools") renderToolsPane();
  }
  renderTabsBar();
  updateAudioBadge();
}

export function initPlaceHub(repo) {
  repoRef = repo;
  window.registerPlaceHubTab = registerPlaceHubTab;

  document.getElementById("openPlaceHubBtn")?.addEventListener("click", () => {
    activeTabId = "orders";
    renderPlaceHubGateState();
    document.getElementById("placeHubBackdrop")?.classList.add("open");
    updateAudioBadge();
  });
  document.getElementById("placeHubCloseBtn")?.addEventListener("click", () => document.getElementById("placeHubBackdrop")?.classList.remove("open"));
  document.getElementById("hubLockSessionBtn")?.addEventListener("click", async () => {
    sessionStorage.removeItem(hubKey("hub_entry_unlocked"));
    sessionStorage.removeItem(hubKey("special_unlocked"));
    PLACE_HUB_TABS.forEach(t => sessionStorage.removeItem(hubKey(`tab_unlocked_${t.id}`)));
    if (repoRef?.mode === "supabase") {
      const cfg = await resolveCloudConfig().catch(() => null);
      if (cfg?.supabaseUrl && cfg?.supabaseAnonKey) await signOutAuthSession(cfg.supabaseUrl, cfg.supabaseAnonKey);
    }
    showToast("🔒 تم قفل الجلسة.", "info");
    activeTabId = "orders";
    renderPlaceHubGateState();
  });

  // Full-screen independent entry gate for Place Hub (Email/Password Auth OR Server Quick PIN OR Local)
  const getHubLockMs = () => {
    const fromRules = Number(store.getState().settings?.order_rules?.authLockoutSeconds || 0);
    const fromLocal = Number(localStorage.getItem("bp27_auth_lockout_sec") || 60);
    const sec = Math.max(10, Math.min(600, fromRules > 0 ? fromRules : (fromLocal > 0 ? fromLocal : 60)));
    return sec * 1000;
  };
  const entryLimiter = createRateLimiter(hubKey("rl_hub_entry"), { getLockMs: getHubLockMs });
  const tabLimiter = createRateLimiter(hubKey("rl_hub_tab"), { getLockMs: getHubLockMs });
  document.getElementById("hubEntryGate")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = document.getElementById("hubEntryErr");
    const chk = entryLimiter.check();
    if (!chk.allowed) {
      if (errEl) errEl.textContent = `⏳ تم إيقاف المحاولات مؤقتاً. انتظر ${chk.remainingSec} ثانية.`;
      return;
    }
    const emailVal = (document.getElementById("hubEntryEmailInput")?.value || "").trim();
    const pw = document.getElementById("hubEntryInput")?.value || "";
    const place = store.getState().place;
    const authMode = getTenantAuthMode();

    // Option A: Supabase Auth Email/Password when email provided
    if (repo.mode === "supabase" && authMode === "email_password" && emailVal) {
      try {
        const cfg = await resolveCloudConfig();
        const session = await signInWithEmailPassword(cfg.supabaseUrl, cfg.supabaseAnonKey, emailVal, pw);
        entryLimiter.reset();
        setTimedSessionUnlock(sessionStorage, hubKey("hub_entry_unlocked"));
        document.getElementById("hubEntryInput").value = "";
        if (errEl) errEl.textContent = "";
        logHubAudit("hub_unlock", "entry", "email_auth", { email: session.user?.email || emailVal });
        showToast("📧 تم تسجيل الدخول بنجاح!", "success");
        renderPlaceHubGateState();
      } catch (err) {
        entryLimiter.recordFailure();
        if (errEl) errEl.textContent = err?.message || "بيانات الدخول غير صحيحة.";
      }
      return;
    }

    // Option B: Server-side bcrypt Quick PIN RPC on Supabase
    if (repo.mode === "supabase" && authMode === "quick_pin" && place && typeof repo.roles.verifyStaffPin === "function") {
      try {
        const spPin = await repo.roles.verifyStaffPin(place.id, "special", pw);
        if (spPin?.ok) {
          entryLimiter.reset();
          setTimedSessionUnlock(sessionStorage, hubKey("special_unlocked"));
          setTimedSessionUnlock(sessionStorage, hubKey("hub_entry_unlocked"));
          document.getElementById("hubEntryInput").value = "";
          if (errEl) errEl.textContent = "";
          logHubAudit("hub_unlock", "entry", "quick_pin_special");
          showToast("👑 تم الدخول بصلاحيات خاصة (PIN).", "success");
          renderPlaceHubGateState();
          return;
        }
        const hubPin = await repo.roles.verifyStaffPin(place.id, "place_hub", pw);
        if (hubPin?.ok) {
          entryLimiter.reset();
          setTimedSessionUnlock(sessionStorage, hubKey("hub_entry_unlocked"));
          document.getElementById("hubEntryInput").value = "";
          if (errEl) errEl.textContent = "";
          logHubAudit("hub_unlock", "entry", "quick_pin");
          renderPlaceHubGateState();
          return;
        }
        if (hubPin?.reason === "LOCKED") {
          if (errEl) errEl.textContent = "⏳ تم قفل الدخول مؤقتاً بسبب محاولات خاطئة متكررة.";
          return;
        }
        // If NOT_CONFIGURED on server, fall through to transition roles_credentials check below
      } catch (pinErr) {}
    }

    const creds = place ? await repo.roles.list(place.id) : [];
    const byKey = (k) => creds.find(c => c.role_key === k);

    const spCred = byKey("special");
    if (spCred && await verifyRolePassword("special", pw, spCred)) {
      entryLimiter.reset();
      setTimedSessionUnlock(sessionStorage, hubKey("special_unlocked"));
      setTimedSessionUnlock(sessionStorage, hubKey("hub_entry_unlocked"));
      document.getElementById("hubEntryInput").value = "";
      logHubAudit("hub_unlock", "entry", "special", { mode: "special" });
      showToast("👑 تم الدخول بصلاحيات خاصة.", "success");
      renderPlaceHubGateState();
      return;
    }

    let ok = false;
    const hubCred = byKey("place_hub");
    const adminCred = byKey("admin");
    if (hubCred) ok = await verifyRolePassword("place_hub", pw, hubCred);
    else if (adminCred) ok = await verifyRolePassword("admin", pw, adminCred);
    else ok = (pw === "admin");

    if (!ok) {
      const fail = entryLimiter.recordFailure();
      if (errEl) errEl.textContent = fail.locked ? `⏳ محاولات خاطئة متكررة — انتظر ${fail.remainingSec} ثانية.` : "كلمة المرور غير صحيحة.";
      return;
    }
    entryLimiter.reset();
    setTimedSessionUnlock(sessionStorage, hubKey("hub_entry_unlocked"));
    document.getElementById("hubEntryInput").value = "";
    logHubAudit("hub_unlock", "entry", "place_hub");
    renderPlaceHubGateState();
  });

  document.getElementById("hubAudioPermBadge")?.addEventListener("click", async () => {
    try {
      const AudioCtor = window.AudioContext || window.webkitAudioContext;
      if (!audioCtx && AudioCtor) audioCtx = new AudioCtor();
      if (audioCtx && audioCtx.state !== "running") await audioCtx.resume();
      playAlertTone();
      updateAudioBadge();
      showToast("🔊 تم تفعيل تنبيه الصوت لشاشة الطلبات!", "success");
    } catch (e) { updateAudioBadge(); }
  });

  document.getElementById("hubPassGate")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = document.getElementById("hubPassErr");
    const chk = tabLimiter.check();
    if (!chk.allowed) {
      if (errEl) errEl.textContent = `⏳ تم إيقاف المحاولات مؤقتاً. انتظر ${chk.remainingSec} ثانية.`;
      return;
    }
    const pw = document.getElementById("hubPassInput")?.value || "";
    const place = store.getState().place;
    const authMode = getTenantAuthMode();
    if (repo.mode === "supabase" && authMode === "quick_pin" && place && typeof repo.roles.verifyStaffPin === "function") {
      try {
        const spPin = await repo.roles.verifyStaffPin(place.id, "special", pw);
        if (spPin?.ok) {
          tabLimiter.reset();
          setTimedSessionUnlock(sessionStorage, hubKey("special_unlocked"));
          document.getElementById("hubPassInput").value = "";
          logHubAudit("hub_unlock", "tab", activeTabId, { mode: "quick_pin_special" });
          showToast("👑 تم فتح كل التبويبات بصلاحيات خاصة (PIN).", "success");
          switchHubTab(activeTabId);
          return;
        }
        const tabPinKey = activeTabId === "inventory" ? "tools" : activeTabId;
        const tabPin = await repo.roles.verifyStaffPin(place.id, tabPinKey, pw);
        if (tabPin?.ok) {
          tabLimiter.reset();
          setTimedSessionUnlock(sessionStorage, hubKey(`tab_unlocked_${activeTabId}`));
          document.getElementById("hubPassInput").value = "";
          logHubAudit("hub_unlock", "tab", activeTabId, { mode: "quick_pin" });
          switchHubTab(activeTabId);
          return;
        }
        if (tabPin?.reason === "LOCKED") {
          if (errEl) errEl.textContent = "⏳ تم قفل الدخول مؤقتاً بسبب محاولات خاطئة متكررة.";
          return;
        }
      } catch (e) {}
    }
    const creds = place ? await repo.roles.list(place.id) : [];
    const byKey = (k) => creds.find(c => c.role_key === k);

    const spCred = byKey("special");
    if (spCred && await verifyRolePassword("special", pw, spCred)) {
      tabLimiter.reset();
      setTimedSessionUnlock(sessionStorage, hubKey("special_unlocked"));
      document.getElementById("hubPassInput").value = "";
      logHubAudit("hub_unlock", "tab", activeTabId, { mode: "special" });
      showToast("👑 تم فتح كل التبويبات بوضع الصلاحيات الخاصة!", "success");
      switchHubTab(activeTabId);
      return;
    }

    let ok = false;
    const roleCred = byKey(activeTabId);
    const toolsFallbackCred = activeTabId === "inventory" ? (byKey("tools") || byKey("coupons")) : null;
    const zonesSettingsCred = activeTabId === "zones" ? store.getState().settings?.order_rules?.zonesRoleCred : null;
    const adminCred = byKey("admin");
    if (roleCred && await verifyRolePassword(activeTabId, pw, roleCred)) ok = true;
    else if (toolsFallbackCred && await verifyRolePassword(toolsFallbackCred.role_key, pw, toolsFallbackCred)) ok = true;
    else if (zonesSettingsCred && await verifyRolePassword("zones", pw, zonesSettingsCred)) ok = true;
    else if (activeTabId === "orders" && !roleCred && pw === "1234") ok = true;
    else if (adminCred && await verifyRolePassword("admin", pw, adminCred)) ok = true;
    else if (!adminCred && pw === "admin") ok = true;

    if (!ok) {
      const fail = tabLimiter.recordFailure();
      if (errEl) errEl.textContent = fail.locked ? `⏳ محاولات خاطئة متكررة — انتظر ${fail.remainingSec} ثانية.` : "كلمة المرور غير صحيحة.";
      return;
    }
    tabLimiter.reset();
    setTimedSessionUnlock(sessionStorage, hubKey(`tab_unlocked_${activeTabId}`));
    document.getElementById("hubPassInput").value = "";
    logHubAudit("hub_unlock", "tab", activeTabId);
    switchHubTab(activeTabId);
  });

  // Delivery Zones management inside Place Hub (controlled from Delivery settings + independent password)
  document.getElementById("hubAddZoneBtn")?.addEventListener("click", async () => {
    const place = store.getState().place;
    if (!place) return;
    const name = (document.getElementById("hubZoneNameInput")?.value || "").trim();
    const fee = Math.max(0, Number(document.getElementById("hubZoneFeeInput")?.value || 0));
    if (!name) { showToast("أدخل اسم منطقة التوصيل.", "error"); return; }
    const zSaved = await repo.deliveryZones.save({ place_id: place.id, name_ar: name, fee });
    logHubAudit("zone_add", "delivery_zone", zSaved?.id || "", { name, fee });
    document.getElementById("hubZoneNameInput").value = "";
    document.getElementById("hubZoneFeeInput").value = "";
    await refreshDatabaseState(repo);
    renderHubZonesPane();
    showToast(`✅ تمت إضافة منطقة «${name}» (${fee} ${getCurrency()}).`, "success");
  });

  // Sub-tabs inside Coupons & Offers (Coupons / Multi-Item Offers / Bundle Packages)
  const subCpnBtn = document.getElementById("hubSubCouponsBtn");
  const subOffBtn = document.getElementById("hubSubOffersBtn");
  const subBndBtn = document.getElementById("hubSubBundlesBtn");
  const subCpnPane = document.getElementById("hubCouponsSubpane");
  const subOffPane = document.getElementById("hubItemOffersSubpane");
  const subBndPane = document.getElementById("hubBundlesSubpane");
  const unifiedSec = document.getElementById("unifiedActiveOffersSection");
  const showCouponSub = (which) => {
    subCpnBtn?.classList.toggle("active", which === "coupons");
    subOffBtn?.classList.toggle("active", which === "offers");
    subBndBtn?.classList.toggle("active", which === "bundles");
    if (subCpnPane) subCpnPane.style.display = which === "coupons" ? "block" : "none";
    if (subOffPane) subOffPane.style.display = which === "offers" ? "block" : "none";
    if (subBndPane) subBndPane.style.display = which === "bundles" ? "block" : "none";
    if (unifiedSec) unifiedSec.style.display = which === "coupons" ? "none" : "block";
    if (which === "offers") { syncFreshSettings().then(() => renderOfferSelectors()); }
    else if (which === "bundles") { syncFreshSettings().then(() => renderBundlesPane()); }
  };
  subCpnBtn?.addEventListener("click", () => showCouponSub("coupons"));
  subOffBtn?.addEventListener("click", () => showCouponSub("offers"));
  subBndBtn?.addEventListener("click", () => showCouponSub("bundles"));

  // Item Offers controls (#15 Multi-Select)
  document.getElementById("offerScopeSelect")?.addEventListener("change", (e) => {
    const isCat = e.target.value === "category";
    document.getElementById("offerItemBox").style.display = isCat ? "none" : "block";
    document.getElementById("offerCatBox").style.display = isCat ? "block" : "none";
  });
  document.getElementById("offerItemSearch")?.addEventListener("input", renderOfferSelectors);
  document.getElementById("offerSelectAllBtn")?.addEventListener("click", () => {
    document.querySelectorAll(".offer-item-cb").forEach(cb => {
      cb.checked = true;
      selectedOfferItemIds.add(cb.dataset.oid);
      cb.closest(".multi-check-row")?.classList.add("checked");
    });
    updateOfferSelectedCount();
  });
  document.getElementById("offerClearSelBtn")?.addEventListener("click", () => {
    selectedOfferItemIds.clear();
    document.querySelectorAll(".offer-item-cb").forEach(cb => {
      cb.checked = false;
      cb.closest(".multi-check-row")?.classList.remove("checked");
    });
    updateOfferSelectedCount();
  });
  document.getElementById("applyItemOfferBtn")?.addEventListener("click", async () => {
    await syncFreshSettings();
    const scope = document.getElementById("offerScopeSelect")?.value || "item";
    const type = document.getElementById("offerDiscountType")?.value || "percent";
    const val = Number(document.getElementById("offerDiscountValue")?.value || 0);
    if (val <= 0) { showToast("أدخل قيمة خصم صالحة (> 0).", "error"); return; }
    const { items } = store.getState();
    const targets = scope === "category"
      ? items.filter(i => i.category_id === document.getElementById("offerCatSelect")?.value)
      : items.filter(i => selectedOfferItemIds.has(i.id));
    if (!targets.length) { showToast("اختر صنفاً واحداً على الأقل لتطبيق العرض.", "warning"); return; }
    for (const it of targets) await applyOfferToItem(it, type, val);
    const offerName = (document.getElementById("offerNameInput")?.value || "").trim();
    const curReg = getLiveOffersRegistry().filter(o => !o.isLegacy);
    const newRec = createDiscountOfferRecord({ name: offerName, discountType: type, discountValue: val, itemIds: targets.map(t => t.id) });
    await saveOffersRegistry([...curReg, newRec]);
    if (document.getElementById("offerNameInput")) document.getElementById("offerNameInput").value = "";
    expandedOfferId = newRec.id;
    await refreshDatabaseState(repo);
    renderOfferSelectors();
    showToast(`✅ تم تطبيق وحفظ العرض «${newRec.name}» على ${targets.length} صنف.`, "success");
  });
  document.getElementById("removeItemOfferBtn")?.addEventListener("click", async () => {
    const scope = document.getElementById("offerScopeSelect")?.value || "item";
    const { items } = store.getState();
    const targets = scope === "category"
      ? items.filter(i => i.category_id === document.getElementById("offerCatSelect")?.value)
      : items.filter(i => selectedOfferItemIds.has(i.id));
    if (!targets.length) { showToast("اختر صنفاً واحداً على الأقل لإزالة العرض.", "warning"); return; }
    for (const it of targets) await restoreItemOriginalPrice(it);
    await refreshDatabaseState(repo);
    renderOfferSelectors();
    showToast(`↺ تمت إزالة العروض عن ${targets.length} صنف.`, "info");
  });

  // Bundle / Package Offers (#16)
  document.getElementById("bundleItemSearch")?.addEventListener("input", renderBundlesPane);
  document.getElementById("createBundleBtn")?.addEventListener("click", async () => {
    const { place, categories, items } = store.getState();
    if (!place) return;
    const nameAr = (document.getElementById("bundleNameInput")?.value || "").trim();
    const nameEn = (document.getElementById("bundleNameEnInput")?.value || "").trim();
    const bundlePrice = Number(document.getElementById("bundlePriceInput")?.value || 0);
    if (!nameAr) { showToast("أدخل اسم الباكدج بالعربية.", "error"); return; }
    if (!selectedBundleItems.size) { showToast("اختر صنفاً واحداً على الأقل داخل الباكدج.", "warning"); return; }
    if (!(bundlePrice > 0)) { showToast("أدخل سعراً صالحاً للباكدج.", "error"); return; }

    let offersCat = categories.find(c =>
      String(c.name_ar || "").trim() === "العروض" ||
      String(c.name_en || "").trim().toLowerCase() === "offers"
    );
    if (!offersCat) {
      offersCat = await repo.categories.save({
        place_id: place.id,
        name_ar: "العروض",
        name_en: "Offers",
        sort_order: 0
      });
    }
    const parts = [];
    let origSum = 0;
    for (const [id, qty] of selectedBundleItems.entries()) {
      const it = items.find(x => x.id === id);
      if (!it) continue;
      const base = Number(it.original_price > 0 ? it.original_price : (it.pricing_type === "weight" ? (it.price_per_kg || it.price) : it.price));
      origSum += base * qty;
      parts.push(`${qty}× ${it.name_ar}`);
    }
    origSum = Math.round(origSum * 100) / 100;
    const usedBarcodes = new Set(items.map(x => String(x.barcode || "").trim()).filter(Boolean));
    const bundleBarcode = generateUniqueBarcode(usedBarcodes);
    const savedBundle = await repo.items.save({
      place_id: place.id,
      category_id: offersCat.id,
      name_ar: nameAr,
      name_en: nameEn,
      description: `محتويات الباكدج: ${parts.join(" + ")}`,
      pricing_type: "unit",
      barcode: bundleBarcode,
      price: bundlePrice,
      original_price: origSum > bundlePrice ? origSum : 0,
      tags: ["bundle"],
      is_available: true
    });
    const bundleComponents = Array.from(selectedBundleItems.entries())
      .map(([id, qty]) => {
        const it = items.find(x => x.id === id);
        return it ? { itemId: id, name: it.name_ar, qty } : null;
      })
      .filter(Boolean);
    const curReg = (store.getState().settings?.order_rules?.activeOffersRegistry || []);
    const newBundleRec = createBundleOfferRecord({ name: nameAr, bundleItemId: savedBundle.id, bundleComponents, bundlePrice, barcode: bundleBarcode });
    await saveOffersRegistry([...curReg, newBundleRec]);
    expandedOfferId = newBundleRec.id;
    selectedBundleItems.clear();
    document.getElementById("bundleNameInput").value = "";
    document.getElementById("bundleNameEnInput").value = "";
    document.getElementById("bundlePriceInput").value = "";
    document.getElementById("bundleItemSearch").value = "";
    await refreshDatabaseState(repo);
    renderBundlesPane();
    showToast(`🎁 تم نشر عرض الباكدج «${nameAr}» داخل قسم العروض! (باركود: ${bundleBarcode})`, "success", 5500);
  });

  // Lucky Welcome Campaign controls inside Future Tools tab
  document.getElementById("hubSaveLuckyBtn")?.addEventListener("click", async () => {
    const place = store.getState().place;
    if (!place) return;
    const settings = await syncFreshSettings();
    const prev = settings?.lucky_campaign || DEFAULT_LUCKY_CAMPAIGN;
    const featName = getLabel("luckyFeatureName");
    await repo.settings.save({
      ...(settings || { place_id: place.id }),
      lucky_campaign: {
        ...DEFAULT_LUCKY_CAMPAIGN,
        ...prev,
        enabled: Boolean(document.getElementById("hubLuckyEnabled")?.checked),
        titleAr: (document.getElementById("hubLuckyTitle")?.value || "").trim() || `🎉 مبروك! كسبت ${featName}`,
        minPercent: Math.max(1, Math.min(90, Number(document.getElementById("hubLuckyMinPct")?.value ?? 5))),
        maxPercent: Math.max(1, Math.min(90, Number(document.getElementById("hubLuckyMaxPct")?.value ?? 20))),
        minOrderAmount: Math.max(0, Number(document.getElementById("hubLuckyMinOrder")?.value ?? 100)),
        durationMinutes: Math.max(5, Number(document.getElementById("hubLuckyDurationMins")?.value ?? 60)),
        maxClaims: Math.max(0, Number(document.getElementById("hubLuckyMaxClaims")?.value ?? 50))
      }
    });
    await refreshDatabaseState(repo);
    renderToolsPane();
    showToast(`✅ تم حفظ إعدادات «${featName}» بنجاح!`, "success");
  });
  document.getElementById("hubResetLuckyBtn")?.addEventListener("click", async () => {
    const place = store.getState().place;
    const featName = getLabel("luckyFeatureName");
    if (!place || !confirm(`هل تريد بدء حملة جديدة لـ «${featName}»؟ (سيُسمح للعملاء السابقين بالحصول على خصم جديد)`)) return;
    const settings = await syncFreshSettings();
    const prev = settings?.lucky_campaign || DEFAULT_LUCKY_CAMPAIGN;
    await repo.settings.save({
      ...(settings || { place_id: place.id }),
      lucky_campaign: {
        ...DEFAULT_LUCKY_CAMPAIGN,
        ...prev,
        campaignId: `camp_${Date.now().toString(36)}`,
        claimsCount: 0,
        deviceClaims: {}
      }
    });
    await refreshDatabaseState(repo);
    renderToolsPane();
    showToast(`🎁 تم إطلاق حملة جديدة لـ «${featName}»!`, "success");
  });

  // Order filters, Inventory & Stats refresh
  document.getElementById("hubRefreshStockBtn")?.addEventListener("click", renderInventoryPane);
  document.getElementById("hubStockSearch")?.addEventListener("input", renderInventoryPane);
  document.getElementById("hubStockFilter")?.addEventListener("change", renderInventoryPane);
  document.getElementById("hubRefreshStatsBtn")?.addEventListener("click", renderStatsPane);
  document.getElementById("hubOrderSearch")?.addEventListener("input", renderOrdersPane);
  document.getElementById("hubOrderTypeFilter")?.addEventListener("change", renderOrdersPane);
  document.querySelectorAll("[data-hubost]").forEach(btn => btn.addEventListener("click", () => {
    ordersStatusFilter = btn.dataset.hubost;
    document.querySelectorAll("[data-hubost]").forEach(b => b.classList.toggle("active", b === btn));
    renderOrdersPane();
  }));

  // Coupons controls
  document.getElementById("hubGenCouponBtn")?.addEventListener("click", () => {
    const existing = store.getState().coupons.map(c => c.code);
    document.getElementById("hubCouponCodeInput").value = generateCouponCode(existing);
  });
  document.getElementById("hubAddCouponBtn")?.addEventListener("click", async () => {
    const place = store.getState().place;
    if (!place) return;
    try {
      const maxUses = Math.max(0, Math.floor(Number(document.getElementById("hubCouponMaxUses")?.value || 0)));
      const rawPerCust = document.getElementById("hubCouponMaxPerCustomer")?.value;
      const maxPerCust = rawPerCust === "" || rawPerCust === undefined ? 1 : Math.max(0, Math.floor(Number(rawPerCust)));
      const ordTypeSel = document.getElementById("hubCouponOrderTypes")?.value || "all";
      const startHour = (document.getElementById("hubCouponStartHour")?.value || "").trim();
      const endHour = (document.getElementById("hubCouponEndHour")?.value || "").trim();
      const activeDays = Array.from(document.querySelectorAll(".hub-cpn-day:checked")).map(cb => Number(cb.value));
      const noStack = Boolean(document.getElementById("hubCouponNoStack")?.checked);
      const rules = {
        max_uses_per_customer: maxPerCust,
        ...(maxUses > 0 ? { max_uses: maxUses } : {}),
        ...(ordTypeSel !== "all" ? { allowed_order_types: [ordTypeSel] } : {}),
        ...(startHour && endHour ? { start_hour: startHour, end_hour: endHour } : {}),
        ...(activeDays.length ? { active_days: activeDays } : {}),
        ...(noStack ? { no_stack_with_item_discount: true } : {})
      };
      const savedCpn = await repo.coupons.save({
        place_id: place.id,
        code: document.getElementById("hubCouponCodeInput").value,
        display_format: document.getElementById("hubCouponFormat").value,
        type: document.getElementById("hubCouponType").value,
        value: Number(document.getElementById("hubCouponValue").value || 0),
        min_order: Number(document.getElementById("hubCouponMin").value || 0),
        max_uses: maxUses,
        rules,
        expires_at: document.getElementById("hubCouponExpiry").value || null,
        is_active: true
      });
      logHubAudit("coupon_create", "coupon", savedCpn?.id || "", { code: savedCpn?.code || "", maxUses, rules });
      ["hubCouponCodeInput", "hubCouponValue", "hubCouponMin", "hubCouponExpiry", "hubCouponMaxUses", "hubCouponStartHour", "hubCouponEndHour"].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = "";
      });
      if (document.getElementById("hubCouponOrderTypes")) document.getElementById("hubCouponOrderTypes").value = "all";
      if (document.getElementById("hubCouponNoStack")) document.getElementById("hubCouponNoStack").checked = false;
      document.querySelectorAll(".hub-cpn-day").forEach(cb => { cb.checked = false; });
      await refreshDatabaseState(repo);
      renderCouponsPane();
      showToast("✅ تم إنشاء الكوبون بنجاح!", "success");
    } catch (err) { showToast(err.message, "error"); }
  });
  document.getElementById("hubCouponStatusFilter")?.addEventListener("change", renderCouponsPane);
  document.getElementById("hubCouponTypeFilter")?.addEventListener("change", renderCouponsPane);

  // Top alert actions
  document.getElementById("newOrderAlertClose")?.addEventListener("click", () => document.getElementById("newOrderTopAlert")?.classList.remove("open"));
  document.getElementById("newOrderAlertView")?.addEventListener("click", () => {
    document.getElementById("newOrderTopAlert")?.classList.remove("open");
    ordersStatusFilter = "pending";
    switchHubTab("orders");
  });

  // Test Sound Button + Permission Activation
  document.getElementById("hubTestSoundBtn")?.addEventListener("click", async () => {
    cachedCustomSoundLoaded = false;
    await playAlertTone({ force: true });
    showToast("🔊 تم تشغيل صوت التنبيه التجريبي.", "success");
  });

  // 1) Same-tab event bus
  appEvents.on("order:created", handleIncomingOrder);
  appEvents.on("order:addon_added", (payload) => {
    if (!payload?.order) return;
    if (isInsideOrdersScreen()) {
      playAlertTone();
      const banner = document.getElementById("newOrderTopAlert");
      const title = document.getElementById("newOrderAlertTitle");
      const desc = document.getElementById("newOrderAlertDesc");
      if (banner) {
        if (title) title.textContent = `➕ أصناف إضافية على فاتورة #${payload.order.invoice_no}`;
        if (desc) desc.textContent = `دفعة #${Math.max(1, (payload.batchNo || 2) - 1)} • ${payload.order.customer_name || "عميل"}`;
        banner.classList.add("open");
        if (alertHideTimer) clearTimeout(alertHideTimer);
        alertHideTimer = setTimeout(() => banner.classList.remove("open"), 9000);
      }
      renderOrdersPane();
    }
  });

  // 2) Cross-tab BroadcastChannel (so manage.html receives orders & addons from index.html instantly!)
  try {
    if (typeof BroadcastChannel !== "undefined" && !orderChannel) {
      orderChannel = new BroadcastChannel(getOrderChannelName(hubTenantSlug()));
      orderChannel.onmessage = (ev) => {
        if (ev?.data?.type === "order:created" && ev.data.order) {
          handleIncomingOrder(ev.data.order);
        } else if (ev?.data?.type === "order:addon_added" && ev.data.order && isInsideOrdersScreen()) {
          playAlertTone();
          const banner = document.getElementById("newOrderTopAlert");
          const title = document.getElementById("newOrderAlertTitle");
          const desc = document.getElementById("newOrderAlertDesc");
          if (banner) {
            if (title) title.textContent = `➕ أصناف إضافية على فاتورة #${ev.data.order.invoice_no}`;
            if (desc) desc.textContent = `دفعة #${Math.max(1, (ev.data.batchNo || 2) - 1)} • ${ev.data.order.customer_name || "عميل"}`;
            banner.classList.add("open");
            if (alertHideTimer) clearTimeout(alertHideTimer);
            alertHideTimer = setTimeout(() => banner.classList.remove("open"), 9000);
          }
          renderOrdersPane();
        }
      };
    }
  } catch (e) {}

  // 3) Cross-tab localStorage signal fallback
  window.addEventListener("storage", async (ev) => {
    if (ev.key === scopedKey(hubTenantSlug(), "last_order_signal") && ev.newValue && isInsideOrdersScreen()) {
      const place = store.getState().place;
      if (!place || !repoRef) return;
      try {
        const all = await repoRef.orders.list(place.id);
        const fresh = all.filter(o => !knownOrderIds.has(o.id));
        if (fresh.length) handleIncomingOrder(fresh[0]);
      } catch (e) {}
    }
  });

  // Start lightweight 1s timer tick + 5s cross-tab/cross-device poll
  startHubLiveTimers();
}
