/**
 * BederPOS 2027 — Admin Panel Bootstrap, Instant RBAC Lock Screen & Keyboard Shortcuts.
 * Uses context.js to avoid any circular imports, and binds lock screen synchronously on load.
 */
import { createBederPOSDatabase } from "../../db/repository.js";
import { hashRolePassword, verifyRolePassword, createRateLimiter, setTimedSessionUnlock, isTimedSessionUnlocked } from "../../core/crypto.js";
import { resolveThemeId } from "../menu/context.js";
import {
  adminStore, toast, downloadTextFile, setActiveRepo, getActiveRepo, registerAdminReloader, reloadAdminState
} from "./context.js";
import { installGlobalErrorHandlers, openErrorLogModal, logError } from "../../core/logger.js";
import { initGeneralTab, renderGeneralTab } from "./tab-general.js";
import { initCategoriesTab, renderCategoriesTab } from "./tab-categories.js";
import { initItemsTab, renderItemsTab, openItemModal } from "./tab-items.js";
import { initExcelTab, renderExcelTab } from "./tab-excel.js";
import { initSettingsBackupTab, renderSettingsBackupTab } from "./tab-settings-backup.js";
import { runAutoDailyBackupIfDue } from "../../domain/backup.js";
import { resolveCloudConfig } from "../../core/cloud-config.js";
import { resolveRequestedPlaceSlug, scopedKey, buildTenantUrl } from "../../core/tenant.js";
import { signInWithEmailPassword, signOutAuthSession, isAuthSignedIn, getSignedInUser } from "../../core/supabase-auth.js";

let adminCloudCfg = null;

function adminUnlockKey() {
  return scopedKey((typeof window !== "undefined" ? window.__BP27_TENANT_SLUG : "") || "default", "admin_unlocked");
}

async function loadFullAdminState(repo = getActiveRepo(), { preloadedBundle = null } = {}) {
  if (!repo) return;
  const slug = window.__BP27_TENANT_SLUG && window.__BP27_TENANT_SLUG !== "default" ? window.__BP27_TENANT_SLUG : "";
  const bundle = preloadedBundle || await repo.loadBootBundle({
    includeRoles: true,
    includeOrders: true,
    fastPlaces: true,
    placeSlug: slug,
    explicitSlug: Boolean(slug)
  });
  if (!bundle?.place) return;
  const { place, settings, categories, items, deliveryZones, coupons, roles, orders } = bundle;

  adminStore.batch(() => {
    adminStore.setState({
      place, settings, categories, items, deliveryZones, coupons, roles,
      ordersCount: orders.length
    });
  });

  // Topbar identity, scoped links & counts
  const titleEl = document.getElementById("topbarPlaceName");
  if (titleEl) titleEl.textContent = place.name_ar || "BederPOS 2027";
  const prevLink = document.getElementById("topbarPreviewMenuLink");
  if (prevLink) prevLink.setAttribute("href", buildTenantUrl("./index.html", place.slug));
  const mgLink = document.getElementById("topbarManagePlaceLink");
  if (mgLink) mgLink.setAttribute("href", buildTenantUrl("./manage.html", place.slug));
  const modeEl = document.getElementById("topbarDbMode");
  if (modeEl) {
    modeEl.textContent = repo.mode === "supabase"
      ? "☁️ Supabase"
      : repo.mode === "rest_api"
      ? "🌐 REST API"
      : (window.__BP27_CLOUD_FALLBACK ? "💾 IndexedDB (وضع احتياطي)" : "💾 IndexedDB");
  }
  const cCnt = document.getElementById("navCatCount");
  if (cCnt) cCnt.textContent = String(categories.length);
  const iCnt = document.getElementById("navItemCount");
  if (iCnt) iCnt.textContent = String(items.length);

  // Theme (all 8 curated themes supported + isolated per store slug)
  const resolvedTheme = resolveThemeId(settings?.theme?.activeThemeId);
  document.documentElement.setAttribute("data-theme", resolvedTheme);
  try {
    if (place.slug) localStorage.setItem(scopedKey(place.slug, "theme"), resolvedTheme);
    localStorage.setItem("bederpos_2027_last_theme", resolvedTheme);
  } catch (e) {}

  renderGeneralTab();
  renderCategoriesTab();
  renderItemsTab();
  renderExcelTab();
  renderSettingsBackupTab();
}

registerAdminReloader(loadFullAdminState);

export function switchAdminTab(tabId) {
  adminStore.setState({ activeTab: tabId });
  document.querySelectorAll("[data-tab]").forEach(b => b.classList.toggle("active", b.dataset.tab === tabId));
  document.querySelectorAll(".tab-pane").forEach(p => p.classList.toggle("active", p.id === `pane-${tabId}`));
}

function setupAuthLock(dbReadyPromise) {
  const overlay = document.getElementById("lockOverlay");
  const emailForm = document.getElementById("lockEmailForm");
  const loginForm = document.getElementById("lockLoginForm");
  const recForm = document.getElementById("lockRecoveryForm");
  const modeEmailBtn = document.getElementById("lockModeEmailBtn");
  const modeLocalBtn = document.getElementById("lockModeLocalBtn");
  const authBadge = document.getElementById("topbarAuthUser");
  const errEl = document.getElementById("lockError");
  const passIn = document.getElementById("lockPassInput");

  const setLockMode = (mode) => {
    const isEmail = mode === "email";
    if (emailForm) emailForm.style.display = isEmail ? "block" : "none";
    if (loginForm) loginForm.style.display = isEmail ? "none" : "block";
    if (recForm) recForm.style.display = "none";
    modeEmailBtn?.classList.toggle("btn-primary", isEmail);
    modeLocalBtn?.classList.toggle("btn-primary", !isEmail);
    if (errEl) errEl.textContent = "";
  };
  modeEmailBtn?.addEventListener("click", () => setLockMode("email"));
  modeLocalBtn?.addEventListener("click", () => setLockMode("local"));

  const syncAuthUserBadge = () => {
    if (!authBadge) return;
    const u = getSignedInUser();
    if (u?.email) {
      authBadge.textContent = ` • 📧 ${u.email}`;
      authBadge.style.display = "inline";
    } else {
      authBadge.textContent = "";
      authBadge.style.display = "none";
    }
  };

  const showUnlocked = () => {
    overlay?.classList.add("hidden");
    syncAuthUserBadge();
  };
  const showLocked = async () => {
    sessionStorage.removeItem(adminUnlockKey());
    sessionStorage.removeItem("bp27_admin_unlocked");
    if (adminCloudCfg?.mode === "supabase") {
      await signOutAuthSession(adminCloudCfg.supabaseUrl, adminCloudCfg.supabaseAnonKey);
    }
    syncAuthUserBadge();
    overlay?.classList.remove("hidden");
    setLockMode(adminCloudCfg?.mode === "supabase" ? "email" : "local");
    if (passIn) passIn.value = "";
    if (errEl) errEl.textContent = "";
  };

  if (isAuthSignedIn() || isTimedSessionUnlocked(sessionStorage, adminUnlockKey()) || (window.__BP27_TENANT_SLUG === "default" && isTimedSessionUnlocked(sessionStorage, "bp27_admin_unlocked"))) {
    showUnlocked();
  }

  dbReadyPromise.then(() => {
    if (adminCloudCfg?.mode === "supabase" && !overlay?.classList.contains("hidden")) {
      setLockMode("email");
    }
  }).catch(() => {});

  const adminLimiter = createRateLimiter(`bp27_rl_admin_${window.__BP27_TENANT_SLUG || "default"}`, {
    getLockMs: () => Math.max(10, Math.min(600, Number(localStorage.getItem("bp27_auth_lockout_sec") || 60))) * 1000
  });

  emailForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const chk = adminLimiter.check();
    if (!chk.allowed) {
      if (errEl) errEl.textContent = `⏳ تم إيقاف المحاولات مؤقتاً — انتظر ${chk.remainingSec} ثانية.`;
      return;
    }
    if (errEl) errEl.textContent = "جاري تسجيل الدخول عبر Supabase Auth...";
    try {
      await dbReadyPromise;
      const cfg = adminCloudCfg || await resolveCloudConfig();
      if (cfg.mode !== "supabase") {
        throw new Error("وضع البريد الإلكتروني يعمل عند ربط Supabase في الإعدادات.");
      }
      const email = document.getElementById("lockEmailInput")?.value || "";
      const pw = document.getElementById("lockEmailPassInput")?.value || "";
      const session = await signInWithEmailPassword(cfg.supabaseUrl, cfg.supabaseAnonKey, email, pw);
      adminLimiter.reset();
      if (errEl) errEl.textContent = "";
      setTimedSessionUnlock(sessionStorage, adminUnlockKey());
      // Re-attach live authenticated Supabase repository (with active User JWT) & load full protected data!
      const authedRepo = createBederPOSDatabase({
        mode: "supabase",
        supabaseUrl: cfg.supabaseUrl,
        supabaseAnonKey: cfg.supabaseAnonKey
      });
      await authedRepo.init();
      setActiveRepo(authedRepo);
      initGeneralTab(authedRepo);
      initCategoriesTab(authedRepo);
      initItemsTab(authedRepo);
      initExcelTab(authedRepo);
      initSettingsBackupTab(authedRepo);
      adminStore.setState({ mode: "supabase" });
      await loadFullAdminState(authedRepo);
      showUnlocked();
      const st = adminStore.getState();
      if (st.place) {
        authedRepo.audit?.log({ place_id: st.place.id, actor_role: "store_admin", actor_label: session.user?.email || email, action: "hub_unlock", target_type: "admin", target_id: session.user?.id || "" }).catch(() => {});
      }
      toast(`📧 مرحباً ${session.user?.email || ""}!`, "success");
    } catch (err) {
      adminLimiter.recordFailure();
      if (errEl) errEl.textContent = err?.message || "تعذر تسجيل الدخول.";
    }
  });

  // Instant switch to recovery form (does NOT wait for DB)
  document.getElementById("lockForgotBtn")?.addEventListener("click", () => {
    if (loginForm) loginForm.style.display = "none";
    if (recForm) recForm.style.display = "block";
    if (errEl) errEl.textContent = "";
    document.getElementById("lockMasterInput")?.focus();
  });
  document.getElementById("lockBackBtn")?.addEventListener("click", () => {
    if (recForm) recForm.style.display = "none";
    if (loginForm) loginForm.style.display = "block";
    if (errEl) errEl.textContent = "";
    passIn?.focus();
  });

  loginForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const chk = adminLimiter.check();
    if (!chk.allowed) {
      if (errEl) errEl.textContent = `⏳ تم إيقاف المحاولات مؤقتاً — انتظر ${chk.remainingSec} ثانية.`;
      return;
    }
    if (errEl) errEl.textContent = "جاري التحقق...";
    const pw = passIn?.value || "";
    try {
      await dbReadyPromise;
    } catch (err) {
      if (errEl) errEl.textContent = "تعذر الاتصال بقاعدة البيانات حالياً.";
    }
    try {
      const { roles } = adminStore.getState();
      const adminCred = (roles || []).find(r => r.role_key === "admin");
      const ok = adminCred ? await verifyRolePassword("admin", pw, adminCred) : (pw === "admin");
      if (!ok) {
        const fail = adminLimiter.recordFailure();
        if (errEl) errEl.textContent = fail.locked ? `⏳ محاولات خاطئة متكررة — انتظر ${fail.remainingSec} ثانية.` : "كلمة المرور غير صحيحة.";
        return;
      }
      adminLimiter.reset();
      if (errEl) errEl.textContent = "";
      setTimedSessionUnlock(sessionStorage, adminUnlockKey());
      if (window.__BP27_TENANT_SLUG === "default") setTimedSessionUnlock(sessionStorage, "bp27_admin_unlocked");
      showUnlocked();
      toast("مرحباً بك في لوحة التحكم BederPOS 2027!", "success");
    } catch (err) {
      if (errEl) errEl.textContent = "تعذر التحقق: " + (err?.message || err);
    }
  });

  recForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const chk = adminLimiter.check();
    if (!chk.allowed) {
      if (errEl) errEl.textContent = `⏳ تم إيقاف المحاولات مؤقتاً — انتظر ${chk.remainingSec} ثانية.`;
      return;
    }
    if (errEl) errEl.textContent = "جاري التحقق وإعادة الضبط...";
    const masterPw = document.getElementById("lockMasterInput")?.value || "";
    const newPw = (document.getElementById("lockNewPassInput")?.value || "").trim();
    if (newPw.length < 3) {
      if (errEl) errEl.textContent = "كلمة المرور الجديدة قصيرة جداً (3 أحرف على الأقل).";
      return;
    }
    try {
      const repo = await dbReadyPromise;
      const { place, roles } = adminStore.getState();
      const mCred = (roles || []).find(r => r.role_key === "master_admin");
      const ok = mCred ? await verifyRolePassword("master_admin", masterPw, mCred) : (masterPw === "Beder@Admin2026");
      if (!ok) {
        const fail = adminLimiter.recordFailure();
        if (errEl) errEl.textContent = fail.locked ? `⏳ محاولات خاطئة متكررة — انتظر ${fail.remainingSec} ثانية.` : "كلمة سر المدير العام غير صحيحة.";
        return;
      }
      if (!place) {
        if (errEl) errEl.textContent = "لم يتم تحميل بيانات المكان بعد. أعد تحميل الصفحة.";
        return;
      }
      const newCred = await hashRolePassword("admin", newPw);
      const existingAdmin = (roles || []).find(r => r.role_key === "admin");
      await repo.roles.save({ ...(existingAdmin || {}), place_id: place.id, ...newCred, dev_hint: "" });
      await repo.audit?.log({ place_id: place.id, actor_role: "master_admin", actor_label: "استعادة كلمة السر", action: "role_password_change", target_type: "role", target_id: "admin" });
      await reloadAdminState(repo);
      adminLimiter.reset();
      if (errEl) errEl.textContent = "";
      setTimedSessionUnlock(sessionStorage, adminUnlockKey());
      if (window.__BP27_TENANT_SLUG === "default") setTimedSessionUnlock(sessionStorage, "bp27_admin_unlocked");
      showUnlocked();
      toast("✅ تم تغيير كلمة مرور لوحة التحكم والدخول بنجاح!", "success");
    } catch (err) {
      if (errEl) errEl.textContent = "خطأ أثناء إعادة الضبط: " + (err?.message || err);
    }
  });

  document.getElementById("topbarLockBtn")?.addEventListener("click", showLocked);
}

function setupShortcuts() {
  document.addEventListener("keydown", (e) => {
    // F2 STRICTLY scoped to Items tab only
    if (e.key === "F2") {
      if (adminStore.getState().activeTab === "items") {
        e.preventDefault();
        openItemModal(null);
      }
      return;
    }
    // F3 focuses active tab search box
    if (e.key === "F3") {
      const active = adminStore.getState().activeTab;
      const box = active === "items" ? document.getElementById("itemsSearchInput") : null;
      if (box) { e.preventDefault(); box.focus(); box.select(); }
      return;
    }
    // Esc closes open modals
    if (e.key === "Escape") {
      document.querySelectorAll(".backdrop.open").forEach(m => m.classList.remove("open"));
    }
  });
}

async function initDatabase() {
  const cloudCfg = await resolveCloudConfig();
  adminCloudCfg = cloudCfg;
  const useCloud = cloudCfg.mode === "supabase" || cloudCfg.mode === "rest_api";
  const reqTenant = resolveRequestedPlaceSlug({ cloudCfg });
  window.__BP27_TENANT_SLUG = reqTenant.slug || "default";
  window.__BP27_CLOUD_FALLBACK = false;

  let repo = createBederPOSDatabase(
    useCloud
      ? { mode: cloudCfg.mode, supabaseUrl: cloudCfg.supabaseUrl, supabaseAnonKey: cloudCfg.supabaseAnonKey, apiBaseUrl: cloudCfg.apiBaseUrl, apiKey: cloudCfg.apiKey }
      : { mode: "local" }
  );
  await repo.init();

  // Under Strict RLS, do NOT request protected tables (orders/roles) before signing in via Supabase Auth!
  let preloadedBundle = null;
  if (useCloud) {
    const hasJwt = cloudCfg.mode !== "supabase" || isAuthSignedIn();
    try {
      preloadedBundle = await repo.loadBootBundle({
        includeRoles: hasJwt,
        includeOrders: hasJwt,
        fastPlaces: true,
        placeSlug: reqTenant.slug,
        explicitSlug: reqTenant.explicit
      });
    } catch (cloudErr) {
      if (hasJwt) {
        console.warn("[Admin] Cloud unreachable, falling back to local IndexedDB:", cloudErr);
        window.__BP27_CLOUD_FALLBACK = true;
        repo = createBederPOSDatabase({ mode: "local" });
        await repo.init();
        toast("⚠️ تعذر الاتصال بالسحابة — تم فتح لوحة التحكم بالوضع المحلي لتصحيح الرابط أو المفتاح في الإعدادات.", "warning", 7500);
      } else {
        // Unauthenticated boot on Strict RLS: keep Supabase repo active and wait cleanly on the login screen!
        console.info("[Admin] Waiting for Supabase Auth sign-in before loading protected data.");
      }
    }
  }
  setActiveRepo(repo);

  // Auto-seed on first run (local mode or fallback)
  if (repo.mode !== "supabase" && repo.mode !== "rest_api") {
    preloadedBundle = await repo.loadBootBundle({
      includeRoles: true,
      includeOrders: true,
      fastPlaces: true,
      placeSlug: reqTenant.slug,
      explicitSlug: reqTenant.explicit
    });
    if (!preloadedBundle?.place && !reqTenant.explicit) {
      const res = await fetch("./seed/tegi-b-elslamah.json", { cache: "no-cache" });
      if (res.ok) await repo.importSeedSnapshot(await res.json());
      preloadedBundle = await repo.loadBootBundle({ includeRoles: true, includeOrders: true, fastPlaces: true });
    }
  }

  adminStore.setState({ mode: repo.mode });

  // Sidebar navigation
  document.querySelectorAll("[data-tab]").forEach(btn => {
    btn.addEventListener("click", () => switchAdminTab(btn.dataset.tab));
  });

  // Reset orders to 001 (uses live active repo after Supabase Auth sign-in)
  document.getElementById("topbarResetOrdersBtn")?.addEventListener("click", async () => {
    const activeRepo = getActiveRepo() || repo;
    const place = adminStore.getState().place;
    if (!place) return;
    if (!confirm("هل تريد تصفير جميع الطلبات الموجودة والبدء من فاتورة رقم 001؟\n(لن تُمس الأقسام أو الأصناف أو الإعدادات)")) return;
    try {
      const removed = await activeRepo.orders.resetAll(place.id);
      await activeRepo.audit?.log({ place_id: place.id, actor_role: "admin", actor_label: "لوحة التحكم", action: "orders_reset", target_type: "orders", target_id: place.id, details: { removed } });
      await reloadAdminState(activeRepo);
      toast(`✅ تم تصفير ${removed} طلب — سيبدأ الأوردر القادم من 001.`, "success");
    } catch (err) {
      logError({ page: "admin.html", action: "reset_orders", message: err?.message || String(err), detail: err });
      toast("❌ تعذر تصفير الطلبات: " + (err?.message || err), "error", 6500);
    }
  });

  initGeneralTab(repo);
  initCategoriesTab(repo);
  initItemsTab(repo);
  initExcelTab(repo);
  initSettingsBackupTab(repo);
  await loadFullAdminState(repo, { preloadedBundle });
  // Silent daily auto-backup check (#4) — only when local or signed in via Supabase Auth
  const st = adminStore.getState();
  if (st.place && (repo.mode !== "supabase" || isAuthSignedIn())) {
    runAutoDailyBackupIfDue(repo, st.place.id, st.settings).catch(() => {});
  }
  return repo;
}

// Bind lock screen, error logger & shortcuts SYNCHRONOUSLY before awaiting DB/network!
installGlobalErrorHandlers("admin.html");
document.getElementById("topbarErrorLogBtn")?.addEventListener("click", () => {
  openErrorLogModal({ downloadFn: downloadTextFile, toastFn: toast });
});
const dbReadyPromise = initDatabase().catch(err => {
  console.error("[BederPOS 2027 Admin] Init error:", err);
  logError({ page: "admin.html", action: "initDatabase", message: err?.message || String(err), detail: err });
  toast("خطأ أثناء تهيئة لوحة التحكم: " + (err?.message || err), "error", 6500);
  throw err;
});
setupAuthLock(dbReadyPromise);
setupShortcuts();
window.__BP27_ADMIN_READY = true;
