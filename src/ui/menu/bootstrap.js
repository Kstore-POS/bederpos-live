/**
 * BederPOS 2027 — Menu App Bootstrap (ES Module).
 * Shares state & helpers with manage.html via context.js.
 */
import { createBederPOSDatabase } from "../../db/repository.js";
import { translateHoursText, translateCategoryName, DEV_ABOUT_DEFAULTS } from "../../core/i18n.js";
import {
  store, IMG_FALLBACK, esc, showToast, getCurrency, getLabel, getMyOrdersMode,
  isPlaceOpen, registerRefreshHook, refreshDatabaseState, mirrorCatalogToLocalCache
} from "./context.js";
import { initCatalog, renderCatalog } from "./catalog.js";
import { initCart, renderCartBar, renderCartDrawer, renderMyOrders, refreshMyOrdersBadge } from "./cart.js";
import { initPlaceHub } from "./place-hub.js";
import { getOrCreateDeviceId, recordMenuVisit } from "../../domain/analytics.js";
import { evaluateLuckyCampaign, buildLuckyCouponObject } from "../../domain/lucky-discount.js";
import { resolveCloudConfig } from "../../core/cloud-config.js";
import { resolveRequestedPlaceSlug, readScopedStorage, migrateLegacyCartOnce } from "../../core/tenant.js";
import { sanitizeHttpUrl, sanitizeImageUrl } from "../../core/html.js";
import { installGlobalErrorHandlers } from "../../core/logger.js";
installGlobalErrorHandlers("index.html");

export { store, IMG_FALLBACK, esc, showToast, getCurrency, getLabel, isPlaceOpen, refreshDatabaseState };

export function applyMyOrdersPlacement() {
  const { settings } = store.getState();
  const mode = getMyOrdersMode(settings);
  const pos = settings?.ui_config?.myOrdersBtnPosition || "beside_cart";
  const hasOrdered = readScopedStorage(localStorage, (typeof window !== "undefined" ? window.__BP27_TENANT_SLUG : "") || "default", "has_ordered", "bederpos_2027_has_ordered") === "1";
  const badgeCount = Number(document.getElementById("dockMyOrdersCount")?.textContent || 0);
  const enabled = mode === "always" || (mode === "after_order" && (hasOrdered || badgeCount > 0));
  const dockBtn = document.getElementById("dockMyOrdersBtn");
  const topBtn = document.getElementById("topMyOrdersBtn");
  if (dockBtn) dockBtn.style.display = (enabled && pos !== "top_bar") ? "inline-flex" : "none";
  if (topBtn) topBtn.style.display = (enabled && pos === "top_bar") ? "inline-flex" : "none";
  if (mode === "disabled") {
    const addonBanner = document.getElementById("addonModeBanner");
    if (addonBanner) addonBanner.style.display = "none";
  }
  const lbl = getLabel("myOrders");
  document.querySelectorAll("[data-label-myorders]").forEach(el => { el.textContent = lbl; });
}

function renderPlaceContactCard() {
  const host = document.getElementById("placeContactCard");
  const { place, lang } = store.getState();
  if (!host || !place) return;
  const c = place.contact || {};
  const phones = Array.isArray(c.phoneNumbers) ? c.phoneNumbers.filter(p => p && p.number) : [];
  const waClean = String(c.whatsappOrderNumber || "").replace(/[^0-9]/g, "");
  const parts = [];
  phones.forEach(p => {
    parts.push(`<a class="btn btn-sm" href="tel:${esc(p.number)}">📞 ${esc(lang === "en" ? getLabel("callLabel") : (p.label || getLabel("callLabel")))}: <span dir="ltr">${esc(p.number)}</span></a>`);
  });
  if (waClean) {
    parts.push(`<a class="btn btn-sm btn-success" href="https://wa.me/${esc(waClean)}" target="_blank" rel="noopener">💬 ${esc(getLabel("devWhatsappCta"))}</a>`);
  }
  const safeFb = sanitizeHttpUrl(c.facebookUrl);
  if (safeFb) {
    parts.push(`<a class="btn btn-sm btn-primary" href="${esc(safeFb)}" target="_blank" rel="noopener">📘 Facebook</a>`);
  }
  const safeIg = sanitizeHttpUrl(c.instagramUrl);
  if (safeIg) {
    parts.push(`<a class="btn btn-sm" href="${esc(safeIg)}" target="_blank" rel="noopener">📸 Instagram</a>`);
  }
  if (!parts.length && !c.address) {
    host.style.display = "none";
    return;
  }
  host.style.display = "block";
  host.innerHTML = `
    <h3 class="place-contact-title">${lang === "en" ? "Contact Us" : "تواصل معنا"}</h3>
    ${c.address ? `<div style="font-size:0.8rem; color:var(--text-secondary); margin-bottom:8px;">📍 ${esc(c.address)}</div>` : ""}
    <div class="place-contact-links">${parts.join("")}</div>
  `;
}

function updateHeroIdentityForLang() {
  const { place, lang } = store.getState();
  if (!place) return;
  const placeName = lang === "en" && place.name_en ? place.name_en : (place.name_ar || "المكان");
  const heroName = document.getElementById("heroTitle");
  if (heroName) heroName.textContent = placeName;
  const open = isPlaceOpen(place);
  const stPill = document.getElementById("storeStatusPill");
  if (stPill) {
    stPill.classList.toggle("closed", !open);
    stPill.textContent = open ? getLabel("openNow") : getLabel("closedNow");
  }
  const hrsChip = document.getElementById("heroHoursChip");
  if (hrsChip) hrsChip.textContent = `🕒 ${translateHoursText(place.schedule?.displayHours || getLabel("dailyAvailable"), lang)}`;

  const tBadge = document.getElementById("activeTableBadge");
  const scannedTbl = store.getState().scannedTableNumber || "";
  if (tBadge) {
    tBadge.style.display = scannedTbl ? "inline-flex" : "none";
    if (scannedTbl) tBadge.textContent = `🍽️ ${getLabel("tableBadge")} ${scannedTbl}`;
  }

  const managePrefix = getLabel("managePlace");
  const hubLabel = document.getElementById("placeHubEntryLabel");
  if (hubLabel) hubLabel.textContent = `${managePrefix} ${placeName}`;
  const hubTitle = document.getElementById("placeHubTitle");
  if (hubTitle) hubTitle.textContent = `${managePrefix} ${placeName}`;
  const copy = document.getElementById("footerCopyright");
  if (copy) {
    const st = store.getState().settings;
    const customLabel = String(st?.custom_labels?.devFooterText || "").trim();
    const devFooter = String(st?.ui_config?.devInfo?.footerText || "").trim();
    copy.textContent = customLabel || devFooter || (lang === "en" ? getLabel("devFooterText") : DEV_ABOUT_DEFAULTS.footerText);
  }
  renderPlaceContactCard();
}

export function applyLanguage(lang) {
  const next = lang === "en" ? "en" : "ar";
  store.setState({ lang: next });
  try { localStorage.setItem("bederpos_2027_lang", next); } catch (e) {}
  document.documentElement.lang = next;
  document.documentElement.dir = next === "en" ? "ltr" : "rtl";

  const langBtn = document.getElementById("langToggleBtn");
  if (langBtn) {
    const showSwitch = store.getState().settings?.ui_config?.enableLanguageSwitcher !== false;
    langBtn.style.display = showSwitch ? "inline-flex" : "none";
    langBtn.textContent = next === "en" ? "AR" : "EN";
  }

  const searchEl = document.getElementById("searchInput");
  if (searchEl) searchEl.placeholder = getLabel("searchPlaceholder");

  document.querySelectorAll("[data-i18n]").forEach(el => {
    el.textContent = getLabel(el.dataset.i18n);
  });
  document.querySelectorAll("[data-i18n-placeholder]").forEach(el => {
    el.placeholder = getLabel(el.dataset.i18nPlaceholder);
  });

  updateHeroIdentityForLang();
  applyMyOrdersPlacement();
  renderCatalog();
  renderCartBar();
  if (document.getElementById("cartBackdrop")?.classList.contains("open")) renderCartDrawer();
  if (document.getElementById("myOrdersBackdrop")?.classList.contains("open")) renderMyOrders();
}

function applyUiSizingVars(settings) {
  const sz = settings?.ui_config?.uiSizing || {};
  const root = document.documentElement.style;
  const setPx = (name, val, min = 0, max = 9999) => {
    const n = Number(val);
    if (n > 0) root.setProperty(name, `${Math.min(max, Math.max(min, n))}px`);
    else root.removeProperty(name);
  };
  setPx("--bp-item-w", sz.itemW, 140, 600);
  setPx("--bp-item-h", sz.itemH, 40, 480);
  setPx("--bp-catdd-w", sz.catDdW, 80, 400);
  setPx("--bp-catdd-h", sz.catDdH, 28, 160);
  setPx("--bp-catfree-w", sz.catFreeW, 40, 360);
  setPx("--bp-catfree-h", sz.catFreeH, 26, 120);
  setPx("--bp-wa-w", sz.waW, 120, 900);
  setPx("--bp-wa-h", sz.waH, 32, 120);
  setPx("--bp-browsecats-w", sz.browseCatsW, 120, 900);
  setPx("--bp-browsecats-h", sz.browseCatsH, 32, 120);
  setPx("--bp-tags-w", sz.tagsW, 40, 320);
  setPx("--bp-tags-h", sz.tagsH, 24, 100);
  setPx("--bp-myorders-w", sz.myOrdersW, 60, 420);
  setPx("--bp-myorders-h", sz.myOrdersH, 28, 110);
  setPx("--bp-clearcart-w", sz.clearCartW, 100, 900);
  setPx("--bp-clearcart-h", sz.clearCartH, 30, 110);
  setPx("--bp-ordertype-w", sz.orderTypeW, 50, 320);
  setPx("--bp-ordertype-h", sz.orderTypeH, 30, 110);
  const cw = Number(sz.logoCoverW);
  if (cw > 0) root.setProperty("--bp-cover-w", cw <= 100 ? `${Math.max(25, cw)}%` : `${Math.min(1200, cw)}px`);
  else root.removeProperty("--bp-cover-w");
  setPx("--bp-cover-h", sz.logoCoverH, 60, 420);
}

function applyIdentityAndTheme() {
  const { place, settings } = store.getState();
  if (!place) return;
  applyUiSizingVars(settings);

  // Metadata
  document.title = `${place.name_ar}${place.name_en ? ` | ${place.name_en}` : ""}`;
  const metaDesc = document.querySelector('meta[name="description"]');
  if (metaDesc) metaDesc.setAttribute("content", place.description || place.tagline || place.name_ar);

  const heroTag = document.getElementById("heroTagline");
  if (heroTag) heroTag.textContent = place.tagline || place.description || "";
  const heroLogo = document.getElementById("heroLogo");
  const heroLogoWrap = document.getElementById("heroLogoWrap");
  const heroLogoBlurBg = document.getElementById("heroLogoBlurBg");
  const heroRow = document.querySelector(".hero-row");
  if (heroLogo) {
    const useCover = Boolean(settings?.ui_config?.logoAsCover);
    const fitContain = settings?.ui_config?.logoCoverFit !== "cover";
    const logoSrc = sanitizeImageUrl(place.logo_url, IMG_FALLBACK);
    heroLogo.classList.toggle("cover-mode", useCover);
    heroLogoWrap?.classList.toggle("cover-mode", useCover);
    heroLogoWrap?.classList.toggle("fit-contain", useCover && fitContain);
    heroRow?.classList.toggle("cover-layout", useCover);
    heroLogo.src = logoSrc;
    heroLogo.onerror = () => { heroLogo.onerror = null; heroLogo.src = IMG_FALLBACK; };
    if (heroLogoBlurBg) {
      heroLogoBlurBg.src = logoSrc;
      heroLogoBlurBg.onerror = () => { heroLogoBlurBg.onerror = null; heroLogoBlurBg.src = IMG_FALLBACK; };
    }
  }

  // Show/hide Place Hub button in footer (users can hide it and access via manage.html directly!)
  const hubBtn = document.getElementById("openPlaceHubBtn");
  if (hubBtn) hubBtn.style.display = settings?.order_rules?.showPlaceHubBtnInMenu === false ? "none" : "inline-flex";

  // Footer + clickable Developer About trigger (uses BederPOS brand label, never place name)
  const copy = document.getElementById("footerCopyright");
  if (copy) {
    const customLabel = String(settings?.custom_labels?.devFooterText || "").trim();
    const devFooter = String(settings?.ui_config?.devInfo?.footerText || "").trim();
    copy.textContent = customLabel || devFooter || (store.getState().lang === "en" ? getLabel("devFooterText") : DEV_ABOUT_DEFAULTS.footerText);
  }
  const credits = document.getElementById("footerCredits");
  if (credits) {
    const credTxt = String(place.footer?.credits || "").trim();
    credits.textContent = credTxt;
    credits.style.display = credTxt && credTxt !== copy?.textContent ? "" : "none";
  }
  const devBtn = document.getElementById("openDevAboutBtn");
  const devBadge = document.getElementById("footerDevInfoBadge");
  const allowDevModal = settings?.ui_config?.showDevAboutModal !== false;
  if (devBtn) {
    devBtn.classList.toggle("static", !allowDevModal);
    devBtn.disabled = !allowDevModal;
  }
  if (devBadge) devBadge.style.display = allowDevModal ? "inline" : "none";

  // Quick Nav FABs config
  const topFab = document.getElementById("scrollTopFab");
  const catFab = document.getElementById("quickCatsFab");
  if (topFab) topFab.style.display = settings?.ui_config?.showScrollTopBtn === false ? "none" : "inline-flex";
  if (catFab) catFab.style.display = settings?.ui_config?.showQuickCatsFab === false ? "none" : "inline-flex";

  updateHeroIdentityForLang();
  applyMyOrdersPlacement();
}

function getEffectiveDevInfo() {
  const custom = store.getState().settings?.ui_config?.devInfo || {};
  const contacts = Array.isArray(custom.contacts) && custom.contacts.length
    ? custom.contacts
    : DEV_ABOUT_DEFAULTS.contacts;
  return {
    systemName: custom.systemName || DEV_ABOUT_DEFAULTS.systemName,
    version: custom.version || DEV_ABOUT_DEFAULTS.version,
    releaseDate: custom.releaseDate || DEV_ABOUT_DEFAULTS.releaseDate,
    address: custom.address || DEV_ABOUT_DEFAULTS.address,
    facebookUrl: custom.facebookUrl !== undefined ? custom.facebookUrl : DEV_ABOUT_DEFAULTS.facebookUrl,
    websiteUrl: custom.websiteUrl || DEV_ABOUT_DEFAULTS.websiteUrl,
    contacts
  };
}

function openDevAboutModal() {
  if (store.getState().settings?.ui_config?.showDevAboutModal === false) return;
  const body = document.getElementById("devAboutBody");
  const backdrop = document.getElementById("devAboutBackdrop");
  if (!body || !backdrop) return;
  const info = getEffectiveDevInfo();
  const addresses = String(info.address || "").split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const contactsHtml = (info.contacts || []).map(c => {
    const cleanNum = String(c.phone || "").replace(/[^0-9]/g, "");
    const waNum = cleanNum.startsWith("0") ? `2${cleanNum}` : cleanNum;
    return `
      <div class="dev-contact-card">
        <div>
          <div style="font-weight:800; font-size:0.9rem;">${esc(c.name)}</div>
          <div dir="ltr" style="font-size:0.8rem; color:var(--text-muted);">${esc(c.phone)}</div>
        </div>
        <div style="display:flex; gap:6px;">
          <a class="btn btn-sm" href="tel:${esc(cleanNum)}">📞 ${esc(getLabel("devCallCta"))}</a>
          <a class="btn btn-sm btn-success" href="https://wa.me/${esc(waNum)}" target="_blank" rel="noopener">💬 ${esc(getLabel("devWhatsappCta"))}</a>
        </div>
      </div>`;
  }).join("");

  body.innerHTML = `
    <div class="dev-about-meta">
      <div style="font-size:1.25rem; font-weight:900; color:var(--accent);">${esc(info.systemName)}</div>
      <div style="font-size:0.8rem; color:var(--text-secondary); margin-top:4px;">
        ${esc(getLabel("devVersion"))}: <strong>${esc(info.version)}</strong>${info.releaseDate ? ` • ${esc(info.releaseDate)}` : ""}
      </div>
      ${addresses.map(addr => `<div style="font-size:0.8rem; color:var(--text-muted); margin-top:4px;">📍 ${esc(addr)}</div>`).join("")}
    </div>
    ${contactsHtml ? `<div class="field-label">${esc(getLabel("devContacts"))}:</div>${contactsHtml}` : ""}
    ${(sanitizeHttpUrl(info.facebookUrl) || sanitizeHttpUrl(info.websiteUrl)) ? `
      <div class="field-label">${esc(getLabel("devSocial"))}:</div>
      <div style="display:flex; gap:8px; flex-wrap:wrap;">
        ${sanitizeHttpUrl(info.facebookUrl) ? `<a class="btn btn-primary btn-sm" href="${esc(sanitizeHttpUrl(info.facebookUrl))}" target="_blank" rel="noopener">📘 Facebook</a>` : ""}
        ${sanitizeHttpUrl(info.websiteUrl) ? `<a class="btn btn-sm" href="${esc(sanitizeHttpUrl(info.websiteUrl))}" target="_blank" rel="noopener">🌐 Website</a>` : ""}
      </div>` : ""}
  `;
  backdrop.classList.add("open");
}

function setupQuickNavFabs() {
  const wrap = document.getElementById("quickNavFabs");
  const updateVisibility = () => {
    if (!wrap) return;
    const ui = store.getState().settings?.ui_config || {};
    const anyOn = ui.showScrollTopBtn !== false || ui.showQuickCatsFab !== false;
    wrap.style.display = (anyOn && window.scrollY > 240) ? "flex" : "none";
  };
  window.addEventListener("scroll", updateVisibility, { passive: true });
  document.getElementById("scrollTopFab")?.addEventListener("click", () => {
    window.scrollTo({ top: 0, behavior: "smooth" });
  });
  document.getElementById("quickCatsFab")?.addEventListener("click", () => {
    const { categories, items, activeCategoryId, lang } = store.getState();
    const host = document.getElementById("quickCatsGridHost");
    if (!host) return;
    const sorted = [...categories]
      .sort((a, b) => Number(a.sort_order ?? 9999) - Number(b.sort_order ?? 9999))
      .filter(c => !(items.filter(i => i.category_id === c.id).length === 0 && String(c.name_ar || "").trim() === "جميع الأصناف"));
    host.innerHTML = `<div class="quick-cats-grid">
      <button type="button" class="cat-dd-btn ${activeCategoryId === "all" ? "active" : ""}" data-qcat="all"><span>${esc(getLabel("all"))}</span><span class="chip-count">${items.length}</span></button>
      ${sorted.map(c => {
        const cnt = items.filter(i => i.category_id === c.id).length;
        return `<button type="button" class="cat-dd-btn ${activeCategoryId === c.id ? "active" : ""}" data-qcat="${esc(c.id)}"><span>${esc(translateCategoryName(c, lang))}</span><span class="chip-count">${cnt}</span></button>`;
      }).join("")}
    </div>`;
    host.querySelectorAll("[data-qcat]").forEach(btn => btn.addEventListener("click", () => {
      store.setState({ activeCategoryId: btn.dataset.qcat });
      renderCatalog();
      document.getElementById("quickCatsBackdrop")?.classList.remove("open");
      document.getElementById("catalogHost")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }));
    document.getElementById("quickCatsBackdrop")?.classList.add("open");
  });
  document.getElementById("quickCatsCloseBtn")?.addEventListener("click", () => document.getElementById("quickCatsBackdrop")?.classList.remove("open"));
  document.getElementById("quickCatsBackdrop")?.addEventListener("click", e => {
    if (e.target.id === "quickCatsBackdrop") e.currentTarget.classList.remove("open");
  });
}

function hideBootSplash() {
  const el = document.getElementById("menuBootSplash");
  if (!el || el.classList.contains("hidden")) return;
  el.classList.add("hidden");
  setTimeout(() => { el.style.display = "none"; }, 260);
}

registerRefreshHook(() => {
  applyIdentityAndTheme();
  renderCatalog();
  renderCartBar();
});

async function init() {
  // Register PWA Service Worker for offline menu browsing (safe on http/https only)
  try {
    if ("serviceWorker" in navigator && /^https?:$/i.test(window.location.protocol)) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }
  } catch (e) {}

  const offlineBanner = document.getElementById("offlineModeBanner");
  const syncOfflineBanner = (forceOff = false) => {
    const isOff = Boolean(forceOff || navigator.onLine === false);
    store.setState({ isOfflineReadOnly: isOff });
    if (offlineBanner) offlineBanner.style.display = isOff ? "flex" : "none";
    const notice = document.getElementById("cartOfflineNotice");
    if (notice) notice.style.display = isOff ? "block" : "none";
    const subBtn = document.getElementById("cartSubmitBtn");
    const saveBtn = document.getElementById("cartSaveOnlyBtn");
    if (subBtn) subBtn.disabled = isOff;
    if (saveBtn) saveBtn.disabled = isOff;
  };
  window.addEventListener("online", () => syncOfflineBanner(false));
  window.addEventListener("offline", () => syncOfflineBanner(true));
  syncOfflineBanner(false);

  const localCacheRepo = createBederPOSDatabase({ mode: "local" });
  const [cloudCfg] = await Promise.all([
    resolveCloudConfig(),
    localCacheRepo.init()
  ]);
  const useCloud = cloudCfg.mode === "supabase" || cloudCfg.mode === "rest_api";
  const reqTenant = resolveRequestedPlaceSlug({ cloudCfg });
  window.__BP27_TENANT_SLUG = reqTenant.slug || "default";

  // Instant Cache-First paint (<100ms): render cached menu immediately before waiting on Cloud!
  let renderedFromCache = false;
  try {
    const cachedSnap = await refreshDatabaseState(localCacheRepo, {
      useBootBundle: true,
      placeSlug: reqTenant.slug,
      explicitSlug: reqTenant.explicit
    });
    if (cachedSnap?.place && !cachedSnap.notFound) renderedFromCache = true;
  } catch (e) {}

  let repo = useCloud
    ? createBederPOSDatabase({
        mode: cloudCfg.mode,
        supabaseUrl: cloudCfg.supabaseUrl,
        supabaseAnonKey: cloudCfg.supabaseAnonKey,
        apiBaseUrl: cloudCfg.apiBaseUrl,
        apiKey: cloudCfg.apiKey
      })
    : localCacheRepo;
  await repo.init();

  const renderTenantGuard = (title, detail = "") => {
    const host = document.getElementById("catalogHost");
    const hero = document.getElementById("heroTitle");
    if (hero) hero.textContent = title;
    if (host) {
      host.innerHTML = `<div class="empty-state" style="padding:36px 18px; text-align:center;">
        <div style="font-size:2.2rem; margin-bottom:8px;">🏪</div>
        <h3 style="margin:0 0 6px;">${esc(title)}</h3>
        ${detail ? `<p style="margin:0; color:var(--text-muted); font-size:0.86rem;">${esc(detail)}</p>` : ""}
      </div>`;
    }
  };

  const wireUiAndQuery = () => {
    document.getElementById("langToggleBtn")?.addEventListener("click", () => {
      applyLanguage(store.getState().lang === "en" ? "ar" : "en");
    });
    document.getElementById("openDevAboutBtn")?.addEventListener("click", openDevAboutModal);
    document.getElementById("devAboutCloseBtn")?.addEventListener("click", () => document.getElementById("devAboutBackdrop")?.classList.remove("open"));
    document.getElementById("devAboutBackdrop")?.addEventListener("click", e => {
      if (e.target.id === "devAboutBackdrop") e.currentTarget.classList.remove("open");
    });

    initCatalog(repo);
    initCart(repo);
    initPlaceHub(repo);
    setupQuickNavFabs();

    try {
      const tNum = new URLSearchParams(window.location.search).get("table");
      if (tNum && tNum.trim()) {
        const cleanT = tNum.trim();
        store.setState({ orderType: "dinein", scannedTableNumber: cleanT });
        const tblIn = document.getElementById("cartTableInput");
        if (tblIn) tblIn.value = cleanT;
        showToast(`🍽️ ${getLabel("tableBadge")} ${cleanT}`, "success", 4000);
      }
    } catch (e) {}
  };

  const runBackgroundHooks = () => {
    const loadedPlace = store.getState().place;
    if (loadedPlace?.slug) {
      window.__BP27_TENANT_SLUG = loadedPlace.slug;
      migrateLegacyCartOnce(loadedPlace.slug);
    }
    refreshMyOrdersBadge().catch(() => {});
    const stNow = store.getState();
    if (stNow.place) {
      setTimeout(() => {
        if (!store.getState().isOfflineReadOnly) {
          recordMenuVisit(repo, stNow.place.id, stNow.settings).then(({ analytics }) => {
            const curS = store.getState().settings;
            if (curS) store.setState({ settings: { ...curS, analytics } });
          }).catch(() => {});
          initLuckyWelcomeCampaign(repo).catch(() => {});
        }
      }, 600);
    }
  };

  const savedLang = (() => { try { return localStorage.getItem("bederpos_2027_lang") || ""; } catch (e) { return ""; } })();

  if (renderedFromCache) {
    // Cached load: make menu 100% interactive right now, then sync Supabase silently in background!
    wireUiAndQuery();
    applyLanguage(savedLang || store.getState().settings?.ui_config?.defaultCustomerLang || "ar");
    hideBootSplash();
    if (useCloud) {
      refreshDatabaseState(repo, { useBootBundle: true, placeSlug: reqTenant.slug, explicitSlug: reqTenant.explicit }).then((freshSnap) => {
        if (freshSnap?.notFound) {
          renderTenantGuard(getLabel("tenantNotFoundTitle"), reqTenant.slug);
          return;
        }
        if (freshSnap) {
          syncOfflineBanner(false);
          if (freshSnap.settings?.order_rules?.tenantSuspended) {
            renderTenantGuard(freshSnap.settings.order_rules.tenantSuspendedMsg || getLabel("tenantSuspendedTitle"));
            return;
          }
          applyLanguage(store.getState().lang);
          mirrorCatalogToLocalCache(localCacheRepo, freshSnap).catch(() => {});
        }
      }).catch((cloudErr) => {
        console.warn("[Menu] Cloud unreachable, staying on local offline cache:", cloudErr);
        syncOfflineBanner(true);
      }).finally(() => {
        runBackgroundHooks();
      });
    } else {
      if (store.getState().settings?.order_rules?.tenantSuspended) {
        renderTenantGuard(store.getState().settings.order_rules.tenantSuspendedMsg || getLabel("tenantSuspendedTitle"));
      }
      runBackgroundHooks();
    }
  } else {
    // Cold start (new phone/origin): fetch everything in ONE single parallel wave!
    let loaded = false;
    let notFound = false;
    if (useCloud) {
      try {
        const freshSnap = await refreshDatabaseState(repo, { useBootBundle: true, placeSlug: reqTenant.slug, explicitSlug: reqTenant.explicit });
        if (freshSnap?.notFound) {
          notFound = true;
        } else if (freshSnap?.place) {
          loaded = true;
          syncOfflineBanner(false);
          mirrorCatalogToLocalCache(localCacheRepo, freshSnap).catch(() => {});
        }
      } catch (cloudErr) {
        console.warn("[Menu] Cloud unreachable, falling back to local offline cache:", cloudErr);
        repo = localCacheRepo;
        syncOfflineBanner(true);
      }
    }

    if (notFound) {
      wireUiAndQuery();
      renderTenantGuard(getLabel("tenantNotFoundTitle"), `place=${reqTenant.slug}`);
      hideBootSplash();
      return;
    }

    if (!loaded && repo.mode !== "supabase" && repo.mode !== "rest_api") {
      try {
        const existing = await repo.places.list();
        if (!existing.length && !reqTenant.explicit) {
          const res = await fetch("./seed/tegi-b-elslamah.json", { cache: "no-cache" });
          if (res.ok) await repo.importSeedSnapshot(await res.json());
        }
        const localSnap = await refreshDatabaseState(repo, { useBootBundle: true, placeSlug: reqTenant.slug, explicitSlug: reqTenant.explicit });
        if (localSnap?.notFound) {
          wireUiAndQuery();
          renderTenantGuard(getLabel("tenantNotFoundTitle"), `place=${reqTenant.slug}`);
          hideBootSplash();
          return;
        }
      } catch (err) {
        console.error("[Bootstrap] Auto-seed error:", err);
        showToast("تعذر تحميل بيانات البداية (seed).", "error");
      }
    }

    wireUiAndQuery();
    applyLanguage(savedLang || store.getState().settings?.ui_config?.defaultCustomerLang || "ar");
    if (store.getState().settings?.order_rules?.tenantSuspended) {
      renderTenantGuard(store.getState().settings.order_rules.tenantSuspendedMsg || getLabel("tenantSuspendedTitle"));
    }
    hideBootSplash();
    runBackgroundHooks();
  }

  window.__BEDERPOS_2027__ = { repo, store, tenantSlug: window.__BP27_TENANT_SLUG, refresh: () => refreshDatabaseState(repo, { useBootBundle: true, placeSlug: reqTenant.slug, explicitSlug: reqTenant.explicit }) };
}

async function initLuckyWelcomeCampaign(repo) {
  const { place, settings } = store.getState();
  const camp = settings?.lucky_campaign;
  if (!place || !camp || !camp.enabled) return;

  const deviceId = getOrCreateDeviceId();
  const storageKey = `bederpos_2027_lucky_${place.id}_${camp.campaignId || "camp_default"}`;
  let existingClaim = null;
  try { existingClaim = JSON.parse(localStorage.getItem(storageKey) || "null"); } catch (e) {}

  const res = evaluateLuckyCampaign({ campaign: camp, deviceId, existingClaim });
  if (res.status !== "active" || !res.claim) {
    const bar = document.getElementById("luckyBannerBar");
    if (bar) bar.style.display = "none";
    return;
  }

  try { localStorage.setItem(storageKey, JSON.stringify(res.claim)); } catch (e) {}
  if (res.isNew) {
    if (repo.adapter?.mode === "supabase" && typeof repo.adapter.rpc === "function") {
      try {
        const rpcRes = await repo.adapter.rpc("claim_lucky_discount", {
          p_place_id: place.id,
          p_device_id: deviceId,
          p_claim: res.claim
        });
        if (rpcRes && rpcRes.ok === false) return;
      } catch (e) {}
    } else {
      const nextCamp = {
        ...camp,
        claimsCount: Number(camp.claimsCount || 0) + 1,
        deviceClaims: { ...(camp.deviceClaims || {}), [deviceId]: res.claim }
      };
      const nextSettings = { ...(settings || { place_id: place.id }), lucky_campaign: nextCamp };
      await repo.settings.save(nextSettings);
      store.setState({ settings: nextSettings });
    }
  }

  const minsLeft = res.claim.expiresAt
    ? Math.max(1, Math.ceil((new Date(res.claim.expiresAt).getTime() - Date.now()) / 60000))
    : 0;
  const bar = document.getElementById("luckyBannerBar");
  const barTxt = document.getElementById("luckyBannerText");
  const featName = getLabel("luckyFeatureName");
  if (bar && barTxt) {
    barTxt.textContent = `🎁 ${featName}: ${res.claim.percent}%${res.claim.minOrder > 0 ? ` (حد أدنى ${res.claim.minOrder})` : ""}${minsLeft ? ` • متبقي ${minsLeft} د` : ""}`;
    bar.style.display = "flex";
  }

  const applyLucky = () => {
    const cpn = buildLuckyCouponObject(res.claim);
    if (!cpn) return;
    store.setState({ appliedCoupon: cpn });
    document.getElementById("luckyModalBackdrop")?.classList.remove("open");
    renderCartBar();
    if (document.getElementById("cartBackdrop")?.classList.contains("open")) renderCartDrawer();
    showToast(`🎉 تم تطبيق ${featName} (${res.claim.percent}%) على السلة!`, "success");
  };

  document.getElementById("luckyBannerApplyBtn")?.addEventListener("click", applyLucky);
  document.getElementById("luckyApplyBtn")?.addEventListener("click", applyLucky);
  document.getElementById("luckyCloseBtn")?.addEventListener("click", () => {
    document.getElementById("luckyModalBackdrop")?.classList.remove("open");
  });
  document.getElementById("luckyModalBackdrop")?.addEventListener("click", e => {
    if (e.target.id === "luckyModalBackdrop") e.currentTarget.classList.remove("open");
  });

  if (res.isNew) {
    const tEl = document.getElementById("luckyModalTitle");
    const pEl = document.getElementById("luckyPercentBadge");
    const mEl = document.getElementById("luckyModalMeta");
    if (tEl) tEl.textContent = camp.titleAr || `🎉 مبروك! كسبت ${featName}`;
    if (pEl) pEl.textContent = `${res.claim.percent}%`;
    if (mEl) mEl.textContent = `كودك الخاص: ${res.claim.code}${res.claim.minOrder > 0 ? ` • الحد الأدنى للطلب: ${res.claim.minOrder}` : ""}${minsLeft ? ` • صالح لمدة ${minsLeft} دقيقة` : ""}`;
    document.getElementById("luckyModalBackdrop")?.classList.add("open");
  }
}

init().catch(err => {
  console.error("[BederPOS 2027] Fatal init error:", err);
  hideBootSplash();
  showToast("حدث خطأ أثناء تشغيل المنيو: " + (err?.message || err), "error", 6000);
});
