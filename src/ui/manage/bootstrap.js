/**
 * BederPOS 2027 — Standalone Place Management Hub Bootstrap (manage.html).
 * Shares context.js and place-hub.js with index.html (zero duplicated logic).
 * Includes Smart Sync / Offline Temporary Local Banner with auto-reconnect (hides raw 404/Pause errors).
 */
import { createBederPOSDatabase } from "../../db/repository.js";
import { store, showToast, getLabel, registerRefreshHook, refreshDatabaseState } from "../menu/context.js";
import { initPlaceHub, renderPlaceHubGateState } from "../menu/place-hub.js";
import { resolveCloudConfig } from "../../core/cloud-config.js";
import { resolveRequestedPlaceSlug, buildTenantUrl } from "../../core/tenant.js";
import { installGlobalErrorHandlers } from "../../core/logger.js";
installGlobalErrorHandlers("manage.html");

let cloudCfgRef = null;
let reqTenantRef = null;
let activeRepoRef = null;
let reconnectTimer = null;
let isLocalFallback = false;

function setSyncBanner(show, msg = "") {
  const bar = document.getElementById("manageSyncBanner");
  const txt = document.getElementById("manageSyncBannerText");
  if (!bar) return;
  bar.style.display = show ? "flex" : "none";
  if (msg && txt) txt.textContent = msg;
}

function syncStandaloneHeader() {
  const { place } = store.getState();
  if (!place) return;
  const titleEl = document.getElementById("placeHubTitle");
  if (titleEl) titleEl.textContent = `${getLabel("managePlace")} ${place.name_ar || "المكان"}`;
  document.title = `إدارة ${place.name_ar || "المكان"} — BederPOS 2027`;
  document.querySelectorAll('a[href*="index.html"]').forEach(a => {
    a.setAttribute("href", buildTenantUrl("./index.html", place.slug));
  });
}

registerRefreshHook(syncStandaloneHeader);

async function tryReconnectCloud() {
  if (!cloudCfgRef || (cloudCfgRef.mode !== "supabase" && cloudCfgRef.mode !== "rest_api")) return false;
  try {
    const cloudRepo = createBederPOSDatabase({
      mode: cloudCfgRef.mode,
      supabaseUrl: cloudCfgRef.supabaseUrl,
      supabaseAnonKey: cloudCfgRef.supabaseAnonKey,
      apiBaseUrl: cloudCfgRef.apiBaseUrl,
      apiKey: cloudCfgRef.apiKey
    });
    await cloudRepo.init();
    const snap = await refreshDatabaseState(cloudRepo, {
      useBootBundle: true,
      placeSlug: reqTenantRef.slug,
      explicitSlug: reqTenantRef.explicit
    });
    if (snap?.place && !snap.notFound) {
      activeRepoRef = cloudRepo;
      isLocalFallback = false;
      setSyncBanner(false);
      if (reconnectTimer) { clearInterval(reconnectTimer); reconnectTimer = null; }
      initPlaceHub(cloudRepo);
      renderPlaceHubGateState();
      showToast("✅ تمت استعادة الاتصال بالسحابة بنجاح!", "success");
      return true;
    }
  } catch (e) {
    // Intentionally keep cashier UI calm without exposing raw HTTP/404 errors
    setSyncBanner(true, "📡 وضع محلي مؤقت — تعذّر الاتصال بالسحابة حالياً. جاري محاولة إعادة الاتصال تلقائياً...");
  }
  return false;
}

function scheduleAutoReconnect() {
  if (reconnectTimer) return;
  reconnectTimer = setInterval(() => {
    if (isLocalFallback && navigator.onLine !== false) {
      tryReconnectCloud();
    }
  }, 30000);
}

async function init() {
  cloudCfgRef = await resolveCloudConfig();
  const useCloud = cloudCfgRef.mode === "supabase" || cloudCfgRef.mode === "rest_api";
  reqTenantRef = resolveRequestedPlaceSlug({ cloudCfg: cloudCfgRef });
  window.__BP27_TENANT_SLUG = reqTenantRef.slug || "default";

  let repo = createBederPOSDatabase(
    useCloud
      ? { mode: cloudCfgRef.mode, supabaseUrl: cloudCfgRef.supabaseUrl, supabaseAnonKey: cloudCfgRef.supabaseAnonKey, apiBaseUrl: cloudCfgRef.apiBaseUrl, apiKey: cloudCfgRef.apiKey }
      : { mode: "local" }
  );
  await repo.init();

  let loaded = false;
  if (useCloud) {
    try {
      const snap = await refreshDatabaseState(repo, { useBootBundle: true, placeSlug: reqTenantRef.slug, explicitSlug: reqTenantRef.explicit });
      if (snap?.notFound) {
        showToast("المتجر المطلوب غير موجود.", "error", 6000);
        return;
      }
      if (snap?.place) {
        loaded = true;
        setSyncBanner(false);
        if (snap.place.slug) window.__BP27_TENANT_SLUG = snap.place.slug;
      }
    } catch (cloudErr) {
      console.warn("[Manage] Cloud unreachable, switching to temporary local mode.");
      isLocalFallback = true;
      setSyncBanner(true);
      scheduleAutoReconnect();
      repo = createBederPOSDatabase({ mode: "local" });
      await repo.init();
    }
  }

  if (!loaded && repo.mode !== "supabase" && repo.mode !== "rest_api") {
    let snap = await refreshDatabaseState(repo, { useBootBundle: true, placeSlug: reqTenantRef.slug, explicitSlug: reqTenantRef.explicit });
    if (!snap?.place && !reqTenantRef.explicit) {
      try {
        const res = await fetch("./seed/tegi-b-elslamah.json", { cache: "no-cache" });
        if (res.ok) {
          await repo.importSeedSnapshot(await res.json());
          snap = await refreshDatabaseState(repo, { useBootBundle: true, placeSlug: reqTenantRef.slug, explicitSlug: reqTenantRef.explicit });
        }
      } catch (err) {
        console.error("[Manage] Auto-seed error:", err);
      }
    }
    if (snap?.place?.slug) window.__BP27_TENANT_SLUG = snap.place.slug;
  }

  activeRepoRef = repo;
  document.getElementById("manageRetrySyncBtn")?.addEventListener("click", async () => {
    const btn = document.getElementById("manageRetrySyncBtn");
    if (btn) btn.disabled = true;
    await tryReconnectCloud();
    if (btn) btn.disabled = false;
  });
  window.addEventListener("online", () => {
    if (isLocalFallback) tryReconnectCloud();
  });

  initPlaceHub(repo);
  renderPlaceHubGateState();
  window.__BP27_MANAGE__ = {
    get repo() { return activeRepoRef; },
    store,
    get isLocalFallback() { return isLocalFallback; },
    tenantSlug: window.__BP27_TENANT_SLUG,
    retrySync: tryReconnectCloud,
    refresh: () => refreshDatabaseState(activeRepoRef, { useBootBundle: true, placeSlug: reqTenantRef.slug, explicitSlug: reqTenantRef.explicit })
  };
}

init().catch(err => {
  console.error("[BederPOS 2027 Manage] Fatal init error:", err);
  showToast("تعذر تشغيل شاشة إدارة المكان حالياً.", "error", 6000);
});
