/**
 * BederPOS 2027 — Super-Admin Platform Console Bootstrap (master.html).
 * Completely separated from per-store admin.html.
 * Features: Independent theme (bp27_master_theme), Owner security, Multi-tenant directory,
 * tenant_members binding manager, Developer About broadcaster, Inventory generator & Full backup.
 */
import { createBederPOSDatabase } from "../../db/repository.js";
import { resolveCloudConfig } from "../../core/cloud-config.js";
import { normalizePlaceSlug, buildTenantUrl, generatePosApiKey } from "../../core/tenant.js";
import { hashRolePassword, verifyRolePassword, hashSecretSha256, createRateLimiter, setTimedSessionUnlock, isTimedSessionUnlocked } from "../../core/crypto.js";
import { buildFullSnapshot } from "../../domain/backup.js";
import { normalizeInvoiceResetPolicy } from "../../domain/invoice-number.js";
import { generateLiveProjectInventory } from "../../domain/inventory.js";
import { DEV_ABOUT_DEFAULTS } from "../../core/i18n.js";
import { esc } from "../../core/html.js";
import {
  PRODUCTION_MENU_DOMAIN, getDomainRenewalStatus,
  buildPermanentStoreMenuUrl, buildStaticQrUrls, buildPrintableStoreQrPosterHtml
} from "../../domain/store-qr.js";
import { installGlobalErrorHandlers, openErrorLogModal, logError } from "../../core/logger.js";
import {
  signInWithEmailPassword, signOutAuthSession, changeOwnPassword,
  isAuthSignedIn, getSignedInUser
} from "../../core/supabase-auth.js";

const MASTER_THEME_KEY = "bp27_master_theme";
const MASTER_PROD_BASE_KEY = "bp27_prod_base_url";
let masterCloudCfg = null;
let repoRef = null;
let cachedPlaces = [];
let cachedSettingsByPlace = new Map();
let activeQrTarget = null;

function getProductionBaseUrl() {
  const inpVal = (document.getElementById("masterProdBaseUrl")?.value || "").trim();
  if (inpVal) return inpVal;
  try { return (localStorage.getItem(MASTER_PROD_BASE_KEY) || "").trim() || PRODUCTION_MENU_DOMAIN; }
  catch (e) { return PRODUCTION_MENU_DOMAIN; }
}

function renderDomainRenewalUi() {
  const st = getDomainRenewalStatus(new Date());
  const pill = document.getElementById("masterDomainStatusPill");
  if (pill) {
    pill.className = `pill ${st.shouldWarn ? "warn" : "ok"}`;
    pill.textContent = st.expired
      ? `⚠️ ${st.domain} (${st.registrar}) منتهي الصلاحية!`
      : `🌐 ${st.domain} (${st.registrar}) • ينتهي ${st.expiresAt} (متبقٍ ${st.daysLeft} يوم)`;
    pill.title = `تاريخ الشراء: ${st.purchasedAt} | موعد التذكير: ${st.remindDate}`;
  }
  const banner = document.getElementById("masterDomainRenewalBanner");
  if (banner) {
    if (st.shouldWarn) {
      banner.style.display = "block";
      banner.innerHTML = `<div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
        <div>
          <strong style="color:var(--warning); font-size:0.95rem;">⚠️ تذكير تجديد الدومين (${esc(st.domain)} — ${esc(st.registrar)})</strong>
          <div style="font-size:0.82rem; color:var(--text-primary); margin-top:3px;">${st.expired ? "انتهت مدة الدومين — جدّده فوراً حتى لا تتوقف روابط المنيو والـ QR!" : `متبقٍ <strong>${st.daysLeft} يوماً</strong> على انتهاء الدومين في <strong>${esc(st.expiresAt)}</strong>. جدّده الآن للحفاظ على استمرارية <strong>${esc(st.menuSubdomain)}</strong> وجميع أكواد QR المطبوعة.`}</div>
        </div>
        <a href="https://dcc.godaddy.com/domains" target="_blank" rel="noopener noreferrer" class="btn btn-sm btn-warn">تجديد من GoDaddy ↗</a>
      </div>`;
    } else {
      banner.style.display = "none";
    }
  }
}

async function downloadRemoteQrFile(url, filename, fallbackUrl = "") {
  try {
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const blob = await resp.blob();
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = objUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { a.remove(); URL.revokeObjectURL(objUrl); }, 1000);
    toast(`✅ تم تنزيل ${filename}`, "success");
  } catch (err) {
    const target = fallbackUrl || url;
    window.open(target, "_blank", "noopener,noreferrer");
    toast("ℹ️ تم فتح صورة الـ QR في تبويب جديد — اضغط يمين ثم «حفظ الصورة باسم».", "info", 5500);
  }
}

function openMasterQrModal(place) {
  const modal = document.getElementById("masterStoreQrBackdrop");
  if (!modal || !place) return;
  const slug = normalizePlaceSlug(place.slug || place.name_ar || "");
  const built = buildPermanentStoreMenuUrl({ baseUrl: getProductionBaseUrl(), slug });
  const qr = buildStaticQrUrls(built.url, 1000);
  activeQrTarget = { place, slug, url: built.url, qr };

  const titleEl = document.getElementById("masterQrModalTitle");
  if (titleEl) titleEl.textContent = `📲 QR دائم — ${place.name_ar || slug}`;
  const imgEl = document.getElementById("masterQrPreviewImg");
  if (imgEl) {
    imgEl.src = qr.previewUrl;
    imgEl.onerror = () => { imgEl.onerror = null; imgEl.src = qr.fallbackPngUrl; };
  }
  const urlEl = document.getElementById("masterQrDirectUrl");
  if (urlEl) urlEl.textContent = built.url;
  const warnEl = document.getElementById("masterQrLocalWarn");
  if (warnEl) {
    warnEl.style.display = built.isLocalhost ? "block" : "none";
    warnEl.innerHTML = built.isLocalhost
      ? `⚠️ <strong>تحذير:</strong> الرابط الحالي محلي ولن يعمل على موبايلات العملاء! اضبط رابط الإنتاج على <code>${esc(PRODUCTION_MENU_DOMAIN)}</code> قبل التنزيل أو الطباعة.`
      : "";
  }
  modal.classList.add("open");
}

function toast(msg, type = "info", duration = 4200) {
  const stack = document.getElementById("masterToastStack");
  if (!stack) return;
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = msg;
  stack.appendChild(el);
  setTimeout(() => el.remove(), duration);
}

function downloadTextFile(filename, text, mime = "application/json;charset=utf-8") {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 800);
}

function initMasterTheme() {
  const sel = document.getElementById("masterThemeSelect");
  let saved = "midnight-tech";
  try { saved = localStorage.getItem(MASTER_THEME_KEY) || "midnight-tech"; } catch (e) {}
  document.documentElement.setAttribute("data-theme", saved);
  if (sel) {
    sel.value = saved;
    sel.addEventListener("change", () => {
      const next = sel.value || "midnight-tech";
      document.documentElement.setAttribute("data-theme", next);
      try { localStorage.setItem(MASTER_THEME_KEY, next); } catch (e) {}
      toast("🎨 تم تحديث ثيم لوحة المنصة (مستقل عن المتاجر).", "info", 2600);
    });
  }
}

function populateDevInfoForm() {
  const firstSettings = cachedSettingsByPlace.values().next().value;
  const info = firstSettings?.ui_config?.devInfo || DEV_ABOUT_DEFAULTS;
  const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v ?? ""; };
  setVal("masterDevSystemName", info.systemName || DEV_ABOUT_DEFAULTS.systemName);
  setVal("masterDevVersion", info.version || DEV_ABOUT_DEFAULTS.version);
  setVal("masterDevFooterText", info.footerText || DEV_ABOUT_DEFAULTS.footerText);
  setVal("masterDevFacebookUrl", info.facebookUrl !== undefined ? info.facebookUrl : DEV_ABOUT_DEFAULTS.facebookUrl);
  setVal("masterDevWebsiteUrl", info.websiteUrl || DEV_ABOUT_DEFAULTS.websiteUrl);
  setVal("masterDevAddress", info.address || DEV_ABOUT_DEFAULTS.address);
  const contacts = Array.isArray(info.contacts) && info.contacts.length ? info.contacts : DEV_ABOUT_DEFAULTS.contacts;
  setVal("masterDevContactsText", contacts.map(c => `${c.name} | ${c.phone}`).join("\n"));
}

function populateMemberPlaceSelect() {
  const sel = document.getElementById("memberPlaceSelect");
  if (!sel) return;
  sel.innerHTML = `<option value="__all__">👑 كل المتاجر (platform_owner فقط)</option>` +
    cachedPlaces.map(p => `<option value="${esc(p.id)}">🏪 ${esc(p.name_ar || p.slug)} (${esc(p.slug)})</option>`).join("");
}

async function loadMembers() {
  const host = document.getElementById("masterMembersHost");
  if (!host || !repoRef) return;
  if (repoRef.mode !== "supabase") {
    host.innerHTML = `<div style="padding:10px; color:var(--text-muted); font-size:0.8rem;">إدارة <code>tenant_members</code> تعمل عند الاتصال بـ Supabase وتسجيل الدخول كمالك منصة.</div>`;
    return;
  }
  if (!isAuthSignedIn()) {
    host.innerHTML = `<div style="padding:10px; color:var(--text-muted); font-size:0.8rem;">سجّل الدخول عبر Supabase Auth بحساب <code>platform_owner</code> لإدارة الأعضاء.</div>`;
    return;
  }
  try {
    let rows = null;
    if (typeof repoRef.adapter.rpc === "function") {
      try {
        rows = await repoRef.adapter.rpc("platform_list_tenant_members");
      } catch (rpcErr) {
        const msg = String(rpcErr?.message || "");
        if (!msg.includes("PGRST202") && !msg.includes("Could not find the function")) throw rpcErr;
        rows = null;
      }
    }
    if (!Array.isArray(rows)) {
      rows = await repoRef.adapter.getAll("tenant_members");
    }
    if (!rows || !rows.length) {
      host.innerHTML = `<div style="padding:10px; color:var(--text-muted); font-size:0.8rem; text-align:center;">لا توجد حسابات مربوطة بعد (أو تحتاج تسجيل الدخول بحساب <code>platform_owner</code>).</div>`;
      return;
    }
    const placeMap = new Map(cachedPlaces.map(p => [p.id, p.name_ar || p.slug]));
    host.innerHTML = rows.map(r => {
      const targetName = r.place_id ? (placeMap.get(r.place_id) || r.place_id) : "👑 كل المتاجر";
      const emailLine = r.email ? `<strong>${esc(r.email)}</strong> • ` : "";
      return `<div class="layout-org-row" style="margin-bottom:6px; padding:10px;">
        <div class="org-meta">
          <div class="org-title" style="font-size:0.86rem;">
            ${emailLine}${esc(targetName)} — <span class="pill ${r.is_active ? "ok" : "err"}">${esc(r.role)}</span>
          </div>
          <div class="org-sub" dir="ltr" style="font-size:0.74rem;">UID: ${esc(r.user_id)} • ${r.is_active ? "Active" : "Disabled"}</div>
        </div>
        <div style="display:flex; gap:6px;">
          <button type="button" class="btn btn-sm" data-memtog="${esc(r.id)}">${r.is_active ? "⏸️ تعطيل" : "▶️ تفعيل"}</button>
          <button type="button" class="btn btn-sm btn-danger" data-memdel="${esc(r.id)}">🗑️</button>
        </div>
      </div>`;
    }).join("");
    host.querySelectorAll("[data-memtog]").forEach(b => b.addEventListener("click", async () => {
      const row = rows.find(x => x.id === b.dataset.memtog);
      if (!row) return;
      try {
        await repoRef.adapter.upsert("tenant_members", { id: row.id, place_id: row.place_id, user_id: row.user_id, role: row.role, is_active: !row.is_active, updated_at: new Date().toISOString() });
        await loadMembers();
        toast("تم تحديث حالة الحساب.", "success");
      } catch (e) {
        logError({ page: "master.html", action: "toggle_tenant_member", message: e?.message || String(e), detail: e });
        toast("تعذر تحديث حالة الحساب: " + (e?.message || e), "error", 6500);
      }
    }));
    host.querySelectorAll("[data-memdel]").forEach(b => b.addEventListener("click", async () => {
      if (!confirm("هل تريد فك ربط هذا الحساب من المتجر؟")) return;
      try {
        await repoRef.adapter.remove("tenant_members", b.dataset.memdel);
        await loadMembers();
        toast("تم فك ربط الحساب.", "info");
      } catch (e) {
        logError({ page: "master.html", action: "delete_tenant_member", message: e?.message || String(e), detail: e });
        toast("تعذر فك ربط الحساب: " + (e?.message || e), "error", 6500);
      }
    }));
  } catch (err) {
    logError({ page: "master.html", action: "load_tenant_members", message: err?.message || String(err), detail: err });
    host.innerHTML = `<div style="padding:10px; color:var(--warning); font-size:0.8rem;">تعذر قراءة <code>tenant_members</code> — تأكد من تسجيل الدخول بحساب <code>platform_owner</code> وتشغيل ملف <code>2027_03_stage2_fixes.sql</code>.</div>`;
  }
}

async function loadTenants() {
  if (!repoRef) return;
  cachedPlaces = await repoRef.places.list();
  cachedSettingsByPlace = new Map();
  const allSettings = await repoRef.adapter.getAll("settings").catch(() => []);
  (allSettings || []).forEach(s => { if (s?.place_id) cachedSettingsByPlace.set(s.place_id, s); });
  populateMemberPlaceSelect();
  populateDevInfoForm();
  renderMasterTenants();
  await Promise.all([renderMasterAudit(), loadMembers()]);
}

async function renderMasterAudit() {
  const host = document.getElementById("masterAuditHost");
  if (!host || !repoRef?.audit) return;
  if (repoRef.mode === "supabase" && !isAuthSignedIn()) {
    host.innerHTML = `<div style="padding:12px; color:var(--text-muted); text-align:center;">سجّل الدخول عبر Supabase Auth لعرض سجل التدقيق.</div>`;
    return;
  }
  const rows = await repoRef.audit.list("", { limit: 60 });
  if (!rows.length) {
    host.innerHTML = `<div style="padding:12px; color:var(--text-muted); text-align:center;">لا توجد عمليات مسجّلة حتى الآن.</div>`;
    return;
  }
  const placeMap = new Map(cachedPlaces.map(p => [p.id, p.name_ar || p.slug]));
  host.innerHTML = rows.map(r => {
    const pName = placeMap.get(r.place_id) || "المنصة";
    const dt = r.created_at ? new Date(r.created_at).toLocaleString("ar-EG") : "";
    return `<div style="padding:7px 9px; border-bottom:1px solid var(--border); display:flex; justify-content:space-between; gap:8px; flex-wrap:wrap;">
      <div><strong>${esc(r.action)}</strong> • <span style="color:var(--accent);">${esc(pName)}</span> <span style="color:var(--text-muted); font-size:0.74rem;">(${esc(r.actor_role || "system")})</span></div>
      <div style="font-size:0.72rem; color:var(--text-muted);">${esc(dt)}</div>
    </div>`;
  }).join("");
}

function renderMasterTenants() {
  const host = document.getElementById("masterTenantsHost");
  const cnt = document.getElementById("masterTenantsCount");
  if (cnt) cnt.textContent = String(cachedPlaces.length);
  if (!host) return;

  const q = (document.getElementById("masterSearchInput")?.value || "").trim().toLowerCase();
  const filtered = cachedPlaces.filter(p => {
    if (!q) return true;
    return `${p.name_ar || ""} ${p.name_en || ""} ${p.slug || ""} ${p.business_domain || ""}`.toLowerCase().includes(q);
  });

  if (!filtered.length) {
    host.innerHTML = `<div style="padding:18px; text-align:center; color:var(--text-muted); font-size:0.86rem;">لا توجد عملاء مطابقة للبحث.</div>`;
    return;
  }

  host.innerHTML = filtered.map(p => {
    const st = cachedSettingsByPlace.get(p.id);
    const rules = st?.order_rules || {};
    const suspended = Boolean(rules.tenantSuspended);
    const authMode = p.auth_mode || rules.authMode || "email_password";
    const resetPol = normalizeInvoiceResetPolicy(p.invoice_reset_policy || rules.invoiceResetPolicy);
    const menuUrl = buildTenantUrl("./index.html", p.slug);
    const manageUrl = buildTenantUrl("./manage.html", p.slug);
    const adminUrl = buildTenantUrl("./admin.html", p.slug);
    const posCode = rules.posBranchCode || "—";
    return `
      <div class="layout-org-row" style="margin-bottom:8px; padding:12px; flex-direction:column; align-items:stretch; gap:8px;">
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
          <div class="org-meta">
            <div class="org-title" style="font-size:0.95rem;">
              ${esc(p.name_ar || p.slug)}
              <span class="pill ${suspended ? "err" : "ok"}" style="margin-inline-start:6px;">${suspended ? "معلّق مؤقتاً" : "نشط"}</span>
            </div>
            <div class="org-sub" dir="ltr" style="margin-top:3px;">
              slug: <strong>${esc(p.slug || "—")}</strong> • domain: ${esc(p.business_domain || "restaurant")} • POS: ${esc(posCode)}
            </div>
          </div>
          <div style="display:flex; gap:6px; flex-wrap:wrap;">
            <a class="btn btn-sm btn-primary" href="${esc(menuUrl)}" target="_blank">👁️ المنيو</a>
            <a class="btn btn-sm btn-success" href="${esc(manageUrl)}" target="_blank">🖥️ إدارة المكان</a>
            <a class="btn btn-sm" href="${esc(adminUrl)}" target="_blank">⚙️ لوحة التحكم</a>
            <button type="button" class="btn btn-sm btn-primary" data-mqr="${esc(p.id)}">📲 QR دائم</button>
            <button type="button" class="btn btn-sm" data-mcopy="${esc(p.slug)}">📋 نسخ الروابط</button>
            <button type="button" class="btn btn-sm ${suspended ? "btn-success" : "btn-warn"}" data-mtoggle="${esc(p.id)}">${suspended ? "▶️ تفعيل" : "⏸️ تعليق"}</button>
            <button type="button" class="btn btn-sm" data-mbk="${esc(p.id)}">📦 نسخة JSON</button>
          </div>
        </div>
        <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center; padding-top:8px; border-top:1px dashed var(--border); font-size:0.78rem;">
          <label>الدخول:
            <select class="input" style="width:auto; padding:4px 8px;" data-mauth="${esc(p.id)}">
              <option value="email_password" ${authMode === "email_password" ? "selected" : ""}>بريد + كلمة مرور</option>
              <option value="quick_pin" ${authMode === "quick_pin" ? "selected" : ""}>دخول سريع PIN</option>
            </select>
          </label>
          <label>تصفير الفواتير:
            <select class="input" style="width:auto; padding:4px 8px;" data-mreset="${esc(p.id)}">
              <option value="manual" ${resetPol.mode === "manual" ? "selected" : ""}>يدوي</option>
              <option value="monthly" ${resetPol.mode === "monthly" ? "selected" : ""}>شهري</option>
              <option value="yearly" ${resetPol.mode === "yearly" ? "selected" : ""}>سنوي</option>
              <option value="custom_days" ${resetPol.mode === "custom_days" ? "selected" : ""}>كل X يوم</option>
            </select>
          </label>
          <input type="number" class="input" style="width:74px; padding:4px 6px;" min="1" max="365" value="${resetPol.intervalDays}" data-mresetdays="${esc(p.id)}" title="عدد الأيام عند اختيار (كل X يوم)">
          <button type="button" class="btn btn-sm btn-primary" data-msavepol="${esc(p.id)}">💾 حفظ السياسات</button>
        </div>
      </div>`;
  }).join("");

  host.querySelectorAll("[data-msavepol]").forEach(btn => btn.addEventListener("click", async () => {
    const pid = btn.dataset.msavepol;
    const place = cachedPlaces.find(x => x.id === pid);
    if (!place) return;
    const authMode = host.querySelector(`[data-mauth="${pid}"]`)?.value || "email_password";
    const mode = host.querySelector(`[data-mreset="${pid}"]`)?.value || "manual";
    const intervalDays = Math.max(1, Math.min(365, parseInt(host.querySelector(`[data-mresetdays="${pid}"]`)?.value || "30", 10) || 30));
    const invoiceResetPolicy = normalizeInvoiceResetPolicy({ mode, intervalDays, anchorDate: new Date().toISOString().slice(0, 10) });
    const curSettings = cachedSettingsByPlace.get(pid) || { place_id: pid };
    await repoRef.places.save({ ...place, auth_mode: authMode, invoice_reset_policy: invoiceResetPolicy });
    await repoRef.settings.save({ ...curSettings, order_rules: { ...(curSettings.order_rules || {}), authMode, invoiceResetPolicy } });
    await repoRef.audit?.log({ place_id: pid, actor_role: "master_admin", actor_label: "لوحة المنصة", action: "tenant_policy_update", target_type: "place", target_id: pid, details: { authMode, invoiceResetPolicy } });
    await loadTenants();
    toast(`✅ تم حفظ سياسات «${place.name_ar}» بنجاح!`, "success");
  }));

  host.querySelectorAll("[data-mqr]").forEach(btn => btn.addEventListener("click", () => {
    const p = cachedPlaces.find(x => x.id === btn.dataset.mqr);
    if (p) openMasterQrModal(p);
  }));

  host.querySelectorAll("[data-mcopy]").forEach(btn => btn.addEventListener("click", async () => {
    const slug = btn.dataset.mcopy;
    const base = getProductionBaseUrl().replace(/\/+$/, "");
    const menuUrl = buildPermanentStoreMenuUrl({ baseUrl: base, slug }).url;
    const manageUrl = buildPermanentStoreMenuUrl({ baseUrl: `${base}/manage.html`, slug }).url;
    const adminUrl = buildPermanentStoreMenuUrl({ baseUrl: `${base}/admin.html`, slug }).url;
    const text = [
      `المنيو: ${menuUrl}`,
      `إدارة المكان: ${manageUrl}`,
      `لوحة التحكم: ${adminUrl}`
    ].join("\n");
    try { await navigator.clipboard.writeText(text); toast("📋 تم نسخ روابط الإنتاج الثلاثة للعميل!", "success"); }
    catch (e) { prompt("انسخ الروابط الثلاثة:", text); }
  }));

  host.querySelectorAll("[data-mtoggle]").forEach(btn => btn.addEventListener("click", async () => {
    const pid = btn.dataset.mtoggle;
    const place = cachedPlaces.find(x => x.id === pid);
    if (!place) return;
    const curSettings = cachedSettingsByPlace.get(pid) || { place_id: pid };
    const nextSuspended = !Boolean(curSettings?.order_rules?.tenantSuspended);
    await repoRef.settings.save({ ...curSettings, order_rules: { ...(curSettings.order_rules || {}), tenantSuspended: nextSuspended } });
    await loadTenants();
    toast(nextSuspended ? `⏸️ تم تعليق «${place.name_ar}» مؤقتاً.` : `▶️ تم إعادة تفعيل «${place.name_ar}».`, "info");
  }));

  host.querySelectorAll("[data-mbk]").forEach(btn => btn.addEventListener("click", async () => {
    const pid = btn.dataset.mbk;
    const place = cachedPlaces.find(x => x.id === pid);
    if (!place) return;
    const snap = await buildFullSnapshot(repoRef, { reason: "master-tenant-backup", placeId: pid });
    const json = JSON.stringify(snap, null, 2);
    const fname = `BederPOS_Tenant_${normalizePlaceSlug(place.slug || place.name_ar) || "place"}_${new Date().toISOString().slice(0, 10)}.json`;
    downloadTextFile(fname, json);
    toast(`📦 تم تنزيل نسخة «${place.name_ar}» (${Math.round(json.length / 1024)} KB).`, "success");
  }));
}

async function init() {
  installGlobalErrorHandlers("master.html");
  document.getElementById("masterErrorLogBtn")?.addEventListener("click", () => {
    openErrorLogModal({ downloadFn: downloadTextFile, toastFn: toast });
  });
  initMasterTheme();
  renderDomainRenewalUi();
  const prodBaseEl = document.getElementById("masterProdBaseUrl");
  if (prodBaseEl) {
    prodBaseEl.value = getProductionBaseUrl();
  }
  document.getElementById("masterSaveProdBaseUrlBtn")?.addEventListener("click", () => {
    const val = (document.getElementById("masterProdBaseUrl")?.value || "").trim() || PRODUCTION_MENU_DOMAIN;
    try { localStorage.setItem(MASTER_PROD_BASE_KEY, val); } catch (e) {}
    if (prodBaseEl) prodBaseEl.value = val;
    toast(`✅ تم حفظ رابط الإنتاج: ${val}`, "success");
  });
  document.getElementById("masterQrCloseBtn")?.addEventListener("click", () => {
    document.getElementById("masterStoreQrBackdrop")?.classList.remove("open");
  });
  document.getElementById("masterQrCopyUrlBtn")?.addEventListener("click", async () => {
    if (!activeQrTarget?.url) return;
    try { await navigator.clipboard.writeText(activeQrTarget.url); toast("📋 تم نسخ الرابط الدائم!", "success"); }
    catch (e) { prompt("انسخ الرابط:", activeQrTarget.url); }
  });
  document.getElementById("masterQrDownloadSvgBtn")?.addEventListener("click", () => {
    if (!activeQrTarget) return;
    downloadRemoteQrFile(activeQrTarget.qr.svgUrl, `QR_${activeQrTarget.slug || "store"}.svg`);
  });
  document.getElementById("masterQrDownloadPngBtn")?.addEventListener("click", () => {
    if (!activeQrTarget) return;
    downloadRemoteQrFile(activeQrTarget.qr.pngUrl, `QR_${activeQrTarget.slug || "store"}_1000px.png`, activeQrTarget.qr.fallbackPngUrl);
  });
  document.getElementById("masterQrPrintPosterBtn")?.addEventListener("click", () => {
    if (!activeQrTarget) return;
    const html = buildPrintableStoreQrPosterHtml({
      placeName: activeQrTarget.place?.name_ar || activeQrTarget.slug || "BederPOS",
      slug: activeQrTarget.slug,
      menuUrl: activeQrTarget.url,
      qrImgUrl: activeQrTarget.qr.pngUrl
    });
    const w = window.open("", "_blank", "width=620,height=780");
    if (!w) { toast("اسمح بالنوافذ المنبثقة لطباعة البوستر.", "warning"); return; }
    w.document.open();
    w.document.write(html);
    w.document.close();
  });
  const cloudCfg = await resolveCloudConfig();
  masterCloudCfg = cloudCfg;
  const useCloud = cloudCfg.mode === "supabase" || cloudCfg.mode === "rest_api";
  repoRef = createBederPOSDatabase(
    useCloud
      ? { mode: cloudCfg.mode, supabaseUrl: cloudCfg.supabaseUrl, supabaseAnonKey: cloudCfg.supabaseAnonKey, apiBaseUrl: cloudCfg.apiBaseUrl, apiKey: cloudCfg.apiKey }
      : { mode: "local" }
  );
  await repoRef.init();

  try {
    await repoRef.places.list();
  } catch (err) {
    console.warn("[Master] Cloud unreachable, falling back to local IndexedDB:", err);
    repoRef = createBederPOSDatabase({ mode: "local" });
    await repoRef.init();
  }

  const modeEl = document.getElementById("masterDbMode");
  if (modeEl) modeEl.textContent = repoRef.mode === "supabase" ? "☁️ Supabase" : (repoRef.mode === "rest_api" ? "🌐 REST API" : "💾 IndexedDB");

  const overlay = document.getElementById("masterLockOverlay");
  const emailForm = document.getElementById("masterEmailForm");
  const localForm = document.getElementById("masterLoginForm");
  const modeEmailBtn = document.getElementById("masterModeEmailBtn");
  const modeLocalBtn = document.getElementById("masterModeLocalBtn");
  const errEl = document.getElementById("masterLockErr");
  const uidEl = document.getElementById("masterCurrentUid");
  const copyUidBtn = document.getElementById("masterCopyUidBtn");
  const masterLimiter = createRateLimiter("bp27_rl_master_admin", {
    getLockMs: () => Math.max(10, Math.min(600, Number(localStorage.getItem("bp27_auth_lockout_sec") || 60))) * 1000
  });

  const setMasterMode = (mode) => {
    const isEmail = mode === "email";
    if (emailForm) emailForm.style.display = isEmail ? "block" : "none";
    if (localForm) localForm.style.display = isEmail ? "none" : "block";
    modeEmailBtn?.classList.toggle("btn-primary", isEmail);
    modeLocalBtn?.classList.toggle("btn-primary", !isEmail);
    if (errEl) errEl.textContent = "";
  };
  modeEmailBtn?.addEventListener("click", () => setMasterMode("email"));
  modeLocalBtn?.addEventListener("click", () => setMasterMode("local"));
  setMasterMode(masterCloudCfg?.mode === "supabase" ? "email" : "local");

  const syncMasterUserUi = () => {
    const u = getSignedInUser();
    if (uidEl) {
      if (u?.id) {
        uidEl.innerHTML = `✅ مسجّل عبر Supabase Auth: <strong>${esc(u.email || "")}</strong> • UID: <code dir="ltr">${esc(u.id)}</code>`;
        if (copyUidBtn) copyUidBtn.style.display = "inline-flex";
      } else {
        uidEl.textContent = "غير مسجّل عبر Supabase Auth حالياً (وضع انتقال/محلي).";
        if (copyUidBtn) copyUidBtn.style.display = "none";
      }
    }
  };
  copyUidBtn?.addEventListener("click", async () => {
    const u = getSignedInUser();
    if (!u?.id) return;
    try { await navigator.clipboard.writeText(u.id); toast("📋 تم نسخ User UID!", "success"); }
    catch (e) { prompt("User UID:", u.id); }
  });

  const unlock = async () => {
    setTimedSessionUnlock(sessionStorage, "bp27_master_unlocked");
    overlay?.classList.add("hidden");
    syncMasterUserUi();
    await loadTenants();
  };
  if (isAuthSignedIn() || isTimedSessionUnlocked(sessionStorage, "bp27_master_unlocked")) {
    await unlock();
  }

  emailForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const chk = masterLimiter.check();
    if (!chk.allowed) {
      if (errEl) errEl.textContent = `⏳ تم إيقاف المحاولات مؤقتاً — انتظر ${chk.remainingSec} ثانية.`;
      return;
    }
    try {
      if (masterCloudCfg?.mode !== "supabase") throw new Error("وضع البريد الإلكتروني يعمل عند ربط Supabase.");
      const email = document.getElementById("masterEmailInput")?.value || "";
      const pw = document.getElementById("masterEmailPassInput")?.value || "";
      await signInWithEmailPassword(masterCloudCfg.supabaseUrl, masterCloudCfg.supabaseAnonKey, email, pw);
      masterLimiter.reset();
      if (errEl) errEl.textContent = "";
      await unlock();
      toast("👑 تم الدخول عبر Supabase Auth!", "success");
    } catch (err) {
      masterLimiter.recordFailure();
      if (errEl) errEl.textContent = err?.message || "تعذر تسجيل الدخول.";
    }
  });

  localForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const chk = masterLimiter.check();
    if (!chk.allowed) {
      if (errEl) errEl.textContent = `⏳ تم إيقاف المحاولات مؤقتاً — انتظر ${chk.remainingSec} ثانية.`;
      return;
    }
    const pw = document.getElementById("masterPassInput")?.value || "";
    const allRoles = await repoRef.adapter.getAll("roles_credentials").catch(() => []);
    const masterCreds = (allRoles || []).filter(r => r.role_key === "master_admin");
    let ok = false;
    if (!masterCreds.length) ok = pw === "Beder@Admin2026";
    else {
      for (const mc of masterCreds) {
        if (await verifyRolePassword("master_admin", pw, mc)) { ok = true; break; }
      }
    }
    if (!ok) {
      const fail = masterLimiter.recordFailure();
      if (errEl) errEl.textContent = fail.locked ? `⏳ محاولات خاطئة متكررة — انتظر ${fail.remainingSec} ثانية.` : "كلمة سر المدير العام غير صحيحة.";
      return;
    }
    masterLimiter.reset();
    if (errEl) errEl.textContent = "";
    await unlock();
    toast("👑 مرحباً بك في لوحة إدارة المنصة!", "success");
  });

  document.getElementById("masterLockBtn")?.addEventListener("click", async () => {
    sessionStorage.removeItem("bp27_master_unlocked");
    if (masterCloudCfg?.mode === "supabase") {
      await signOutAuthSession(masterCloudCfg.supabaseUrl, masterCloudCfg.supabaseAnonKey);
    }
    syncMasterUserUi();
    document.getElementById("masterPassInput").value = "";
    overlay?.classList.remove("hidden");
  });

  // Owner Security Controls
  document.getElementById("masterChangeAuthPwBtn")?.addEventListener("click", async () => {
    const newPw = (document.getElementById("masterChangeAuthPwInput")?.value || "").trim();
    try {
      await changeOwnPassword(masterCloudCfg?.supabaseUrl, masterCloudCfg?.supabaseAnonKey, newPw);
      document.getElementById("masterChangeAuthPwInput").value = "";
      toast("✅ تم تغيير كلمة مرور حساب Supabase Auth بنجاح!", "success");
    } catch (err) { toast(err?.message || "تعذر التغيير.", "error"); }
  });
  document.getElementById("masterSaveLocalPwBtn")?.addEventListener("click", async () => {
    const newPw = (document.getElementById("masterLocalPwInput")?.value || "").trim();
    if (newPw.length < 6) { toast("كلمة السر يجب أن لا تقل عن 6 أحرف.", "error"); return; }
    const cred = await hashRolePassword("master_admin", newPw);
    const firstPlace = cachedPlaces[0];
    if (!firstPlace) { toast("لا يوجد متجر محفوظ بعد لحفظ الكلمة محلياً.", "warning"); return; }
    const existingRoles = await repoRef.roles.list(firstPlace.id).catch(() => []);
    const oldM = existingRoles.find(r => r.role_key === "master_admin");
    await repoRef.roles.save({ ...(oldM || {}), place_id: firstPlace.id, ...cred, dev_hint: "" });
    document.getElementById("masterLocalPwInput").value = "";
    toast("✅ تم حفظ كلمة سر المنصة المحلية بنجاح.", "success");
  });

  // Tenant Members Manager
  document.getElementById("masterRefreshMembersBtn")?.addEventListener("click", loadMembers);
  document.getElementById("memberAddBtn")?.addEventListener("click", async () => {
    if (repoRef.mode !== "supabase") { toast("يعمل ربط الحسابات في الوضع السحابي Supabase فقط.", "warning"); return; }
    if (!isAuthSignedIn()) {
      toast("⚠️ يجب تسجيل الدخول بالبريد الإلكتروني (Supabase Auth) كمالك منصة لربط الحسابات.", "warning", 6500);
      return;
    }
    const userInput = (document.getElementById("memberUserUidInput")?.value || "").trim();
    const selPlace = document.getElementById("memberPlaceSelect")?.value || "__all__";
    const role = document.getElementById("memberRoleSelect")?.value || "store_admin";
    const isEmail = userInput.includes("@");
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userInput);
    if (!userInput || (!isEmail && !isUuid)) {
      toast("أدخل بريداً إلكترونياً مسجلاً في Supabase Auth أو User UID صحيح.", "error", 5500);
      return;
    }
    if (selPlace === "__all__" && role !== "platform_owner") {
      toast("يجب اختيار متجر محدد لكل الأدوار عدا platform_owner.", "error");
      return;
    }
    const targetPlaceId = role === "platform_owner" ? null : selPlace;
    try {
      let usedRpc = false;
      if (typeof repoRef.adapter.rpc === "function") {
        try {
          await repoRef.adapter.rpc("admin_upsert_tenant_member", {
            p_place_id: targetPlaceId,
            p_user_identifier: userInput,
            p_role: role,
            p_is_active: true
          });
          usedRpc = true;
        } catch (rpcErr) {
          const msg = String(rpcErr?.message || "");
          if (msg.includes("USER_NOT_FOUND_IN_AUTH")) {
            throw new Error("هذا الحساب غير موجود في Supabase Auth (Authentication → Users). أنشئه أولاً ثم أعد الربط.");
          }
          if (msg.includes("FORBIDDEN_PLATFORM_OWNER_ONLY")) {
            throw new Error("الربط مخصص لحساب platform_owner فقط.");
          }
          if (!msg.includes("PGRST202") && !msg.includes("Could not find the function")) {
            throw rpcErr;
          }
        }
      }
      if (!usedRpc) {
        if (!isUuid) {
          throw new Error("لربط الحسابات بالبريد الإلكتروني شغّل ملف الترقية supabase/migrations/2027_03_stage2_fixes.sql أولاً (أو أدخل الـ UUID مباشرة).");
        }
        await repoRef.adapter.upsert("tenant_members", {
          place_id: targetPlaceId,
          user_id: userInput,
          role,
          is_active: true,
          updated_at: new Date().toISOString()
        });
      }
      document.getElementById("memberUserUidInput").value = "";
      await loadMembers();
      toast("✅ تم ربط الحساب بالمتجر بنجاح!", "success");
    } catch (err) {
      logError({ page: "master.html", action: "link_tenant_member", message: err?.message || String(err), detail: err });
      toast("تعذر ربط الحساب: " + (err?.message || err), "error", 7000);
    }
  });

  // Platform Developer Info Broadcast + Inventory Generator + Full Backup
  document.getElementById("genProjectInventoryBtn")?.addEventListener("click", async () => {
    try {
      const md = await generateLiveProjectInventory();
      downloadTextFile("project-inventory.md", md, "text/markdown;charset=utf-8");
      toast("📄 تم توليد وتنزيل project-inventory.md المحدّث!", "success", 5000);
    } catch (err) { toast("❌ تعذر توليد الجرد: " + (err?.message || err), "error"); }
  });
  document.getElementById("masterDownloadFullBackupBtn")?.addEventListener("click", async () => {
    try {
      const snap = await buildFullSnapshot(repoRef, { reason: "master-full-backup" });
      const json = JSON.stringify(snap, null, 2);
      const fname = `BederPOS_Platform_FULL_${new Date().toISOString().slice(0, 10)}.json`;
      downloadTextFile(fname, json);
      toast(`📥 تم تنزيل نسخة المنصة الكاملة (${Math.round(json.length / 1024)} KB)!`, "success");
    } catch (err) { toast("❌ تعذر تصدير النسخة: " + (err?.message || err), "error"); }
  });
  document.getElementById("masterBroadcastDevInfoBtn")?.addEventListener("click", async () => {
    const rawLines = (document.getElementById("masterDevContactsText")?.value || "").split(/\r?\n/);
    const contacts = rawLines.map(l => l.trim()).filter(Boolean).map(line => {
      const parts = line.split("|");
      return parts.length >= 2 ? { name: parts[0].trim(), phone: parts.slice(1).join("|").trim() } : { name: line, phone: line.replace(/[^\d+]/g, "") };
    }).filter(c => c.phone);
    const devInfo = {
      systemName: (document.getElementById("masterDevSystemName")?.value || "").trim() || DEV_ABOUT_DEFAULTS.systemName,
      version: (document.getElementById("masterDevVersion")?.value || "").trim() || DEV_ABOUT_DEFAULTS.version,
      footerText: (document.getElementById("masterDevFooterText")?.value || "").trim() || DEV_ABOUT_DEFAULTS.footerText,
      releaseDate: new Date().toISOString().slice(0, 10),
      address: (document.getElementById("masterDevAddress")?.value || "").trim(),
      facebookUrl: (document.getElementById("masterDevFacebookUrl")?.value || "").trim(),
      websiteUrl: (document.getElementById("masterDevWebsiteUrl")?.value || "").trim(),
      contacts: contacts.length ? contacts : [...DEV_ABOUT_DEFAULTS.contacts]
    };
    try {
      let updated = 0;
      for (const p of cachedPlaces) {
        const curSt = cachedSettingsByPlace.get(p.id) || { place_id: p.id };
        await repoRef.settings.save({ ...curSt, ui_config: { ...(curSt.ui_config || {}), devInfo } });
        updated++;
      }
      await loadTenants();
      toast(`✅ تم حفظ وتعميم بيانات المطور على ${updated} عميل!`, "success");
    } catch (err) { toast("تعذر تعميم البيانات: " + (err?.message || err), "error"); }
  });

  document.getElementById("masterRefreshBtn")?.addEventListener("click", loadTenants);
  document.getElementById("masterRefreshAuditBtn")?.addEventListener("click", renderMasterAudit);
  document.getElementById("masterSearchInput")?.addEventListener("input", renderMasterTenants);

  let isCreatingTenant = false;
  document.getElementById("masterCreateBtn")?.addEventListener("click", async () => {
    if (isCreatingTenant) return;
    const createBtn = document.getElementById("masterCreateBtn");
    const nameAr = (document.getElementById("masterNewNameAr")?.value || "").trim();
    const rawSlug = (document.getElementById("masterNewSlug")?.value || "").trim() || nameAr;
    const slug = normalizePlaceSlug(rawSlug);
    const domain = document.getElementById("masterNewDomain")?.value || "restaurant";
    const adminPw = (document.getElementById("masterNewAdminPw")?.value || "").trim() || "admin";
    const authMode = document.getElementById("masterNewAuthMode")?.value || "email_password";
    const resetMode = document.getElementById("masterNewInvResetMode")?.value || "manual";
    const resetDays = Math.max(1, Math.min(365, parseInt(document.getElementById("masterNewInvResetDays")?.value || "30", 10) || 30));
    const invoiceResetPolicy = normalizeInvoiceResetPolicy({ mode: resetMode, intervalDays: resetDays, anchorDate: new Date().toISOString().slice(0, 10) });
    if (!nameAr || !slug) { toast("أدخل اسم المكان والـ slug أولاً.", "error"); return; }
    if (cachedPlaces.some(p => String(p.slug || "").toLowerCase() === slug)) {
      toast(`المعرّف "${slug}" مستخدم بالفعل لعميل آخر.`, "warning");
      return;
    }
    isCreatingTenant = true;
    if (createBtn) createBtn.disabled = true;
    try {
      const existing = await repoRef.places.findBySlug(slug);
      if (existing) { toast(`المعرّف "${slug}" مستخدم بالفعل لعميل آخر.`, "error"); return; }
      const rawPosKey = generatePosApiKey();
      const posKeyHash = await hashSecretSha256(rawPosKey);
      const newPlace = await repoRef.places.save({
        slug, name_ar: nameAr, business_domain: domain, currency: "ج.م",
        auth_mode: authMode, invoice_reset_policy: invoiceResetPolicy
      });
      let sharedTemplate = null;
      try { sharedTemplate = JSON.parse(localStorage.getItem("bp27_platform_admin_template") || "null"); } catch (e) {}
      const isFood = ["restaurant", "cafe", "bakery"].includes(String(domain || "restaurant").toLowerCase());
      await repoRef.settings.save({
        place_id: newPlace.id,
        theme: { activeThemeId: "charcoal-grill" },
        ui_config: {
          ...(sharedTemplate?.layout ? { adminSettingsLayout: sharedTemplate.layout } : {}),
          ...(sharedTemplate?.titles ? { adminCustomTitles: sharedTemplate.titles } : {})
        },
        order_rules: {
          enableDelivery: true, enablePickup: true, enableDineIn: true,
          showPrepTime: isFood,
          authMode, invoiceResetPolicy,
          posApiKeyHash: posKeyHash, posApiKeyHint: rawPosKey.slice(-4),
          posBranchCode: slug.toUpperCase().slice(0, 12)
        }
      });
      const admCred = await hashRolePassword("admin", adminPw);
      await repoRef.roles.save({ place_id: newPlace.id, ...admCred, dev_hint: "" });
      await repoRef.audit?.log({
        place_id: newPlace.id, actor_role: "master_admin", actor_label: "لوحة المنصة",
        action: "tenant_create", target_type: "place", target_id: newPlace.id,
        details: { slug, authMode, invoiceResetPolicy }
      });
      document.getElementById("masterNewNameAr").value = "";
      document.getElementById("masterNewSlug").value = "";
      document.getElementById("masterNewAdminPw").value = "";
      await loadTenants();
      toast(`✅ تم إنشاء عميل «${nameAr}» (${slug}) بنجاح!`, "success", 5500);
    } catch (err) {
      toast("❌ فشل إنشاء العميل: " + (err?.message || err), "error", 6000);
    } finally {
      isCreatingTenant = false;
      if (createBtn) createBtn.disabled = false;
    }
  });
}

init().catch(err => {
  console.error("[Master] Fatal init error:", err);
  toast("خطأ أثناء تشغيل لوحة المنصة: " + (err?.message || err), "error", 6000);
});
