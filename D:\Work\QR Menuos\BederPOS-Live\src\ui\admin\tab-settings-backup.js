/**
 * BederPOS 2027 — Admin Tab 5: RBAC Security (incl. independent Place Hub & Special Privileges),
 * Settings Search & Dirty-Changes Bar, WhatsApp Template, Tables QR Generator,
 * Delivery Zones, Developer About Info, Labels Manager, Supabase Cloud Sync & Full Backups.
 * NOTE: Coupons & Item Offers are managed exclusively inside Place Management Hub («إدارة المكان»).
 */
import { adminStore, reloadAdminState, esc, toast, downloadTextFile, readFileAsDataUrl } from "./context.js";
import { CUSTOM_LABEL_DEFS, DEV_ABOUT_DEFAULTS, DEFAULT_WHATSAPP_TEMPLATE, getDefaultShowPrepTime, autoTranslateArabicToEnglish } from "../../core/i18n.js";
import { hashRolePassword, hashSecretSha256 } from "../../core/crypto.js";
import {
  buildFullSnapshot, restoreFullSnapshot, runAutoDailyBackupIfDue,
  saveBackupFileSmart, saveBackupDirHandle, loadBackupDirHandle, clearBackupDirHandle
} from "../../domain/backup.js";
import { migrateLegacyConfigToV2027, parseLegacyConfigText } from "../../db/migrations.js";
import { createBederPOSDatabase } from "../../db/repository.js";
import {
  resolveCloudConfig, buildCloudConfigJson, CLOUD_STORAGE_KEY,
  normalizeSupabaseUrl, buildSupabaseHeaders, inspectSupabaseKey
} from "../../core/cloud-config.js";
import { resolveTableLayout } from "../../domain/order-table.js";
import { normalizePlaceSlug, generatePosApiKey } from "../../core/tenant.js";
import { generateLiveProjectInventory } from "../../domain/inventory.js";
import { isAuthSignedIn } from "../../core/supabase-auth.js";
import { logError } from "../../core/logger.js";
import { DEFAULT_BACK_IN_STOCK_TEMPLATE } from "../../domain/inventory-stock.js";
import { uploadImageToSupabaseStorage, countInlineBase64Images } from "../../core/supabase-storage.js";
import { PRODUCTION_MENU_DOMAIN, buildPermanentStoreMenuUrl, buildStaticQrUrls, buildPrintableStoreQrPosterHtml } from "../../domain/store-qr.js";

const PLATFORM_ADMIN_TEMPLATE_KEY = "bp27_platform_admin_template";
const DEFAULT_PRESET_SIZES = Object.freeze(["صغير", "وسط", "كبير", "S", "M", "L", "XL"]);

const BASE_SETTINGS_SUBTABS = Object.freeze([
  { id: "ui", label: "🎨 الواجهة والعرض" },
  { id: "items", label: "🏷️ الأصناف" },
  { id: "orders", label: "🧾 الطلبات والفواتير" },
  { id: "dinein", label: "🍽️ قسم الصالة" },
  { id: "delivery", label: "🛵 قسم التوصيل" },
  { id: "pickup", label: "🛍️ قسم التيك أواي" },
  { id: "labels", label: "🏷️ المسميات والنصوص" },
  { id: "security", label: "🔒 الأمان والصلاحيات" },
  { id: "cloud", label: "☁️ السحابة والنسخ" },
  { id: "dev", label: "📊 الإحصائيات والمطور" }
]);

let repoRef = null;
let tabBound = false;
let activeSettingsSubtab = "ui";
let draftAdminLayout = { cards: {}, items: {}, customTabs: [] };
let draftCustomTitles = { cards: {}, items: {} };
let activeRenameCardId = "";
let homesCaptured = false;
const defaultCardHomes = new Map();
const defaultOptHomes = new Map();
const defaultCardTitles = new Map();
const defaultOptTexts = new Map();
const dirtyFields = new Map();

function getAllSubtabs() {
  const custom = Array.isArray(draftAdminLayout?.customTabs) ? draftAdminLayout.customTabs : [];
  return [...BASE_SETTINGS_SUBTABS, ...custom.map(t => ({ id: t.id, label: `${t.icon || "✨"} ${t.name || t.label || t.id}`, isCustom: true, icon: t.icon || "✨", name: t.name || t.label || t.id }))];
}
function getSubtabLabelMap() {
  return Object.fromEntries(getAllSubtabs().map(t => [t.id, t.label]));
}
function getValidSubtabIds() {
  return new Set(getAllSubtabs().map(t => t.id));
}

const FIELD_LABELS = {
  setShowPlaceHubBtnInMenu: "إظهار زر إدارة المكان بالمنيو",
  setLockPlaceHubEntry: "قفل دخول إدارة المكان",
  setLockOrdersTab: "قفل تبويب طلبات العملاء",
  setShowCouponsInHub: "إظهار الكوبونات وعروض الأصناف",
  setShowZonesInHub: "إظهار مناطق التوصيل بإدارة المكان",
  setShowLuckyInTools: "إظهار أداة خصم الحظ بإدارة المكان",
  setInstantAddOnSize: "إضافة فورية عند اختيار الحجم",
  setEnableDelivery: "تفعيل الدليفري",
  setEnablePickup: "تفعيل التيك أواي",
  setEnableDineIn: "تفعيل الصالة",
  setShowCaptainBtn: "إظهار ملخص الكابتن",
  setShowCaptainPrintBtn: "إظهار زر طباعة ملخص الكابتن",
  setAuthLockoutSeconds: "مدة الانتظار بعد المحاولات الخاطئة",
  setEnableInventory: "تفعيل نظام الجرد والكميات المتاحة",
  setEnableSizeInventory: "تفعيل الجرد المنفصل للأحجام والمقاسات",
  setEnableApparelSizes: "تفعيل نظام المقاسات المتعددة للأصناف",
  setEnableVariantColors: "تفعيل ألوان المنتجات (متعددة مع أو بدون مقاسات)",
  setEnableOptionGroups: "تفعيل مجموعات الخيارات في كارت الصنف",
  setEnableItemGallery: "تفعيل الصور الإضافية للصنف",
  setStockSourceMode: "مصدر المخزون الرئيسي",
  setAutoDecrementStock: "خصم الكمية تلقائياً عند الطلب",
  setBackInStockTemplate: "نموذج رسالة توفر الصنف واتساب",
  setShowPrepTime: "إظهار وقت التجهيز للأصناف",
  setAutoTranslateEn: "الترجمة التلقائية للإنجليزية",
  setMenuCardLayout: "نمط عرض كروت الأصناف",
  setCardDesktopCols: "عدد أعمدة الكروت على الكمبيوتر",
  setCardShowDesc: "إظهار الوصف على كارت الصنف",
  setSaveOnlyDelivery: "حفظ بدون واتساب (دليفري)",
  setSaveOnlyDineIn: "حفظ بدون واتساب (صالة)",
  setSaveOnlyPickup: "حفظ بدون واتساب (تيك أواي)",
  setAddonDelivery: "إضافة أصناف لطلب محفوظ (دليفري)",
  setAddonDineIn: "إضافة أصناف لطلب محفوظ (صالة)",
  setAddonPickup: "إضافة أصناف لطلب محفوظ (تيك أواي)",
  setAddonMaxMinutes: "مهلة الأصناف الإضافية (تيك أواي)",
  setAddonMaxMinsDelivery: "مهلة الأصناف الإضافية (دليفري)",
  setAddonMaxMinsDineIn: "مهلة الأصناف الإضافية (صالة)",
  setDineInServiceEnabled: "تفعيل الخدمة (صالة)",
  setDineInServicePct: "نسبة الخدمة (%)",
  setDineInServiceBase: "حساب الخدمة (بعد/قبل الخصم)",
  setDineInTaxEnabled: "تفعيل الضريبة (صالة)",
  setDineInTaxPct: "نسبة الضريبة (%)",
  setDineInTaxBase: "حساب الضريبة (بعد/قبل الخصم)",
  setDineInTaxIncludesService: "ترتيب الخدمة والضريبة",
  setPosBranchCode: "كود فرع POS",
  setPosApiKey: "مفتاح POS API",
  setTenantSuspended: "تعليق المتجر مؤقتاً",
  setTenantSuspendedMsg: "رسالة التعليق",
  setAutoDailyBackup: "النسخ التلقائي اليومي",
  setBackupPathLabel: "مسار الحفظ المرجعي",
  setMyOrdersMode: "حالة شاشة متابعة طلباتي",
  setMyOrdersPos: "موضع زر متابعة طلباتي",
  setShowOrderStepper: "شريط مراحل حالة الطلب",
  setShowScrollTopBtn: "سهم الصعود لأعلى",
  setShowQuickCatsFab: "زر الأقسام السريع",
  setCartDisplayMode: "طريقة عرض السلة",
  setCartColSize: "عمود الحجم (السلة)",
  setCartColPrice: "عمود السعر (السلة)",
  setCartColTotal: "عمود الإجمالي (السلة)",
  setHubOrdersDisplayMode: "شكل طلبات العملاء",
  setHubOrdersColSize: "عمود الحجم (طلبات العملاء)",
  setHubOrdersColPrice: "عمود السعر (طلبات العملاء)",
  setHubOrdersColTotal: "عمود الإجمالي (طلبات العملاء)",
  setMyOrdersDisplayMode: "شكل متابعة طلباتي",
  setMyOrdersColSize: "عمود الحجم (متابعة طلباتي)",
  setMyOrdersColPrice: "عمود السعر (متابعة طلباتي)",
  setMyOrdersColTotal: "عمود الإجمالي (متابعة طلباتي)",
  setCategoriesMode: "طريقة عرض التصنيفات",
  setShowDiscountBadge: "إظهار شارة الخصم",
  setDiscountBadgeStyle: "شكل شارة الخصم",
  setDiscountRounding: "تقريب سعر الصنف وقت تطبيق الخصومات",
  setInvoiceRounding: "تقريب إجمالي الفاتورة النهائي",
  szItemW: "عرض كرت الصنف",
  szItemH: "ارتفاع كرت الصنف",
  szCatDdW: "عرض قسم المنسدلة",
  szCatDdH: "ارتفاع قسم المنسدلة",
  szCatFreeW: "عرض زر القسم الحر",
  szCatFreeH: "ارتفاع زر القسم الحر",
  szWaW: "عرض زر واتساب",
  szWaH: "ارتفاع زر واتساب",
  szBrowseCatsW: "عرض زر تصفح الأقسام",
  szBrowseCatsH: "ارتفاع زر تصفح الأقسام",
  szTagsW: "عرض أزرار الوسوم",
  szTagsH: "ارتفاع أزرار الوسوم",
  szMyOrdersW: "عرض زر متابعة طلباتي",
  szMyOrdersH: "ارتفاع زر متابعة طلباتي",
  szClearCartW: "عرض زر إفراغ السلة",
  szClearCartH: "ارتفاع زر إفراغ السلة",
  szOrderTypeW: "عرض أزرار أنواع الطلب",
  szOrderTypeH: "ارتفاع أزرار أنواع الطلب",
  szLogoCoverW: "عرض لوجو الغلاف",
  szLogoCoverH: "ارتفاع لوجو الغلاف",
  setSoundEnabled: "التنبيه الصوتي",
  setSoundVolume: "مستوى الصوت",
  setPrintEnabled: "طباعة الفاتورة",
  setShowBarcodeOnInv: "إظهار الباركود بالفاتورة",
  setShowQrOnInv: "إظهار QR بالفاتورة",
  setQrFormat: "صيغة QR",
  setEnableLangSwitch: "تبديل اللغة AR/EN",
  setDefaultLang: "اللغة الافتراضية",
  setWhatsappTemplate: "قالب رسالة واتساب",
  setTableCount: "عدد الطاولات",
  setSiteUrl: "رابط المنيو للطاولات",
  setShowDevAbout: "نافذة بيانات المطور",
  devSystemName: "اسم النظام",
  devVersion: "إصدار النظام",
  devFacebookUrl: "رابط فيسبوك المطور",
  devWebsiteUrl: "موقع المطور",
  devAddress: "عنوان المطور",
  devContactsText: "أرقام تواصل المطور"
};

function updateDirtyBar() {
  const bar = document.getElementById("settingsDirtyBar");
  const sum = document.getElementById("settingsDirtySummary");
  if (!bar || !sum) return;
  if (!dirtyFields.size) {
    bar.style.display = "none";
    return;
  }
  const names = Array.from(dirtyFields.values());
  const preview = names.slice(0, 4).join("، ") + (names.length > 4 ? ` (+${names.length - 4} أخرى)` : "");
  sum.textContent = `⚠️ لديك (${names.length}) تعديل غير محفوظ: ${preview}`;
  bar.style.display = "flex";
}

function clearDirtyState() {
  dirtyFields.clear();
  updateDirtyBar();
}

export function renderSettingsBackupTab() {
  const { settings, deliveryZones, roles, place } = adminStore.getState();
  const rules = settings?.order_rules || {};
  const sound = settings?.sound_config || {};
  const inv = settings?.invoice_config || {};
  const ui = settings?.ui_config || {};

  const setCb = (id, v) => { const el = document.getElementById(id); if (el) el.checked = Boolean(v); };
  const setVal = (id, v) => { const el = document.getElementById(id); if (el && v !== undefined) el.value = v; };

  setCb("setShowPlaceHubBtnInMenu", rules.showPlaceHubBtnInMenu !== false);
  setCb("setLockPlaceHubEntry", rules.lockPlaceHubEntry !== false);
  setCb("setLockOrdersTab", rules.lockOrdersTabWithPass === true);
  setCb("setShowCouponsInHub", rules.showCouponsTabInPlaceHub !== false);
  setCb("setShowStatsInHub", rules.showStatsTabInPlaceHub !== false);
  setCb("setShowZonesInHub", Boolean(rules.showZonesTabInPlaceHub));
  setCb("setShowLuckyInTools", rules.showLuckyToolInHub !== false);
  setCb("setInstantAddOnSize", Boolean(rules.instantAddOnSizeClick));
  setCb("setEnableDelivery", rules.enableDelivery !== false);
  setCb("setEnablePickup", rules.enablePickup !== false);
  setCb("setEnableDineIn", rules.enableDineIn !== false);
  setCb("setShowCaptainBtn", rules.showCaptainSummaryBtn !== false);
  setCb("setShowCaptainPrintBtn", rules.showCaptainPrintBtn !== false);
  const lockoutSec = Math.max(10, Math.min(600, Number(rules.authLockoutSeconds || 60)));
  setVal("setAuthLockoutSeconds", lockoutSec);
  try { localStorage.setItem("bp27_auth_lockout_sec", String(lockoutSec)); } catch (e) {}
  setCb("setEnableInventory", Boolean(rules.enableInventory));
  setCb("setEnableSizeInventory", Boolean(rules.enableSizeInventory));
  setCb("setEnableApparelSizes", Boolean(rules.enableApparelSizes));
  setCb("setEnableVariantColors", Boolean(rules.enableVariantColors));
  setCb("setEnableOptionGroups", rules.enableOptionGroups !== false);
  setCb("setEnableItemGallery", rules.enableItemGallery !== false);
  setVal("setStockSourceMode", place?.stock_source_mode || "web_master");
  setCb("setAutoDecrementStock", rules.autoDecrementStockOnOrder !== false);
  setVal("setBackInStockTemplate", rules.backInStockTemplate || DEFAULT_BACK_IN_STOCK_TEMPLATE);
  setCb("setShowPrepTime", getDefaultShowPrepTime(place, rules));
  setCb("setAutoTranslateEn", rules.autoTranslateEn !== false);
  renderPresetSizesManager();
  setCb("setSaveOnlyDelivery", Boolean(rules.enableSaveOnlyDelivery));
  setCb("setSaveOnlyDineIn", Boolean(rules.enableSaveOnlyDineIn));
  setCb("setSaveOnlyPickup", Boolean(rules.enableSaveOnlyPickup));
  setCb("setAddonDelivery", Boolean(rules.allowOrderAddonDelivery));
  setCb("setAddonDineIn", Boolean(rules.allowOrderAddonDineIn));
  setCb("setAddonPickup", Boolean(rules.allowOrderAddonPickup));
  setVal("setAddonMaxMinutes", Number(rules.orderAddonMaxMinutesPickup ?? rules.orderAddonMaxMinutes ?? 20));
  setVal("setAddonMaxMinsDelivery", Number(rules.orderAddonMaxMinutesDelivery ?? rules.orderAddonMaxMinutes ?? 15));
  setVal("setAddonMaxMinsDineIn", Number(rules.orderAddonMaxMinutesDineIn ?? rules.orderAddonMaxMinutes ?? 30));
  setCb("setDineInServiceEnabled", Boolean(rules.dineInServiceEnabled ?? (Number(rules.dineInServicePct || 0) > 0)));
  setVal("setDineInServicePct", Number(rules.dineInServicePct ?? 12));
  setVal("setDineInServiceBase", rules.dineInServiceBase || "after_discount");
  setCb("setDineInTaxEnabled", Boolean(rules.dineInTaxEnabled));
  setVal("setDineInTaxPct", Number(rules.dineInTaxPct ?? 14));
  setVal("setDineInTaxBase", rules.dineInTaxBase || "after_discount");
  setVal("setDineInTaxIncludesService", rules.dineInTaxIncludesService === false ? "separate" : "after_service");
  setVal("setPosBranchCode", rules.posBranchCode || "");
  setVal("setPosApiKey", rules.posApiKeyHint ? `••••${rules.posApiKeyHint}` : "");
  setCb("setTenantSuspended", Boolean(rules.tenantSuspended));
  setVal("setTenantSuspendedMsg", rules.tenantSuspendedMsg || "");
  setCb("setSoundEnabled", sound.enabled !== false);
  setVal("setSoundVolume", sound.volume ?? 80);
  setCb("setPrintEnabled", inv.enablePrint !== false);
  setCb("setShowBarcodeOnInv", inv.showBarcode !== false);
  setCb("setShowQrOnInv", inv.showQr !== false);
  setVal("setQrFormat", inv.qrFormat || "json");
  setCb("setEnableLangSwitch", ui.enableLanguageSwitcher !== false);
  setVal("setDefaultLang", ui.defaultCustomerLang || "ar");
  setVal("setMyOrdersMode", rules.myOrdersMode || (rules.showMyOrdersBtn === false ? "disabled" : "always"));
  setVal("setMyOrdersPos", ui.myOrdersBtnPosition || "beside_cart");
  setCb("setShowOrderStepper", ui.showOrderStepper !== false);
  setCb("setShowHubKpis", ui.showHubKpis !== false);
  setCb("setShowScrollTopBtn", ui.showScrollTopBtn !== false);
  setCb("setShowQuickCatsFab", ui.showQuickCatsFab !== false);
  const cartL = resolveTableLayout(settings, "cart");
  const hubL = resolveTableLayout(settings, "hubOrders");
  const myL = resolveTableLayout(settings, "myOrders");
  setVal("setCartDisplayMode", cartL.mode);
  setVal("setCartColSize", cartL.sizeCol);
  setCb("setCartColPrice", cartL.showPrice);
  setCb("setCartColTotal", cartL.showTotal);
  setVal("setHubOrdersDisplayMode", hubL.mode);
  setVal("setHubOrdersColSize", hubL.sizeCol);
  setCb("setHubOrdersColPrice", hubL.showPrice);
  setCb("setHubOrdersColTotal", hubL.showTotal);
  setVal("setMyOrdersDisplayMode", myL.mode);
  setVal("setMyOrdersColSize", myL.sizeCol);
  setCb("setMyOrdersColPrice", myL.showPrice);
  setCb("setMyOrdersColTotal", myL.showTotal);
  setVal("setCategoriesMode", ui.categoriesDisplayMode || "grid");
  setCb("setShowDiscountBadge", ui.showDiscountBadge !== false);
  setVal("setDiscountBadgeStyle", ui.discountBadgeStyle || "ribbon");
  setVal("setMenuCardLayout", ui.menuCardLayout || "auto");
  setVal("setCardDesktopCols", String(ui.cardDesktopCols || "auto"));
  setCb("setCardShowDesc", ui.cardShowDesc !== false);
  setVal("setDiscountRounding", rules.discountRounding || "none");
  setVal("setInvoiceRounding", rules.invoiceTotalRounding || "none");

  // UI Sizing controls (#1)
  const sz = ui.uiSizing || {};
  const szMap = [
    ["szItemW", "itemW"], ["szItemH", "itemH"],
    ["szCatDdW", "catDdW"], ["szCatDdH", "catDdH"],
    ["szCatFreeW", "catFreeW"], ["szCatFreeH", "catFreeH"],
    ["szWaW", "waW"], ["szWaH", "waH"],
    ["szBrowseCatsW", "browseCatsW"], ["szBrowseCatsH", "browseCatsH"],
    ["szTagsW", "tagsW"], ["szTagsH", "tagsH"],
    ["szMyOrdersW", "myOrdersW"], ["szMyOrdersH", "myOrdersH"],
    ["szClearCartW", "clearCartW"], ["szClearCartH", "clearCartH"],
    ["szOrderTypeW", "orderTypeW"], ["szOrderTypeH", "orderTypeH"],
    ["szLogoCoverW", "logoCoverW"], ["szLogoCoverH", "logoCoverH"]
  ];
  szMap.forEach(([id, k]) => setVal(id, Number(sz[k]) > 0 ? String(sz[k]) : ""));

  // Tags / Quick Filters CRUD (#11)
  renderTagsEditor();

  // Hidden Visitor Analytics (#3)
  const analytics = settings?.analytics || {};
  const todayKey = new Date().toISOString().slice(0, 10);
  const elUniq = document.getElementById("statUniqueDevices");
  const elTotal = document.getElementById("statTotalVisits");
  const elToday = document.getElementById("statTodayVisits");
  const elLast = document.getElementById("statLastVisitAt");
  if (elUniq) elUniq.textContent = String(Number(analytics.uniqueCount || 0));
  if (elTotal) elTotal.textContent = String(Number(analytics.totalVisits || 0));
  if (elToday) elToday.textContent = String(Number(analytics.dailyVisits?.[todayKey] || 0));
  if (elLast) elLast.textContent = `آخر زيارة: ${analytics.lastVisitAt ? new Date(analytics.lastVisitAt).toLocaleString("ar-EG") : "—"}`;

  // Auto Daily Backup & History (#4)
  const bkCfg = settings?.backup_config || {};
  setCb("setAutoDailyBackup", bkCfg.autoDailyEnabled !== false);
  setVal("setBackupPathLabel", bkCfg.preferredPathLabel || "");
  renderBackupsHistoryAndFolder();

  // WhatsApp Template & Tables
  setVal("setWhatsappTemplate", String(rules.whatsappTemplate || "").trim() || DEFAULT_WHATSAPP_TEMPLATE);
  setVal("setTableCount", Number(rules.tableCount || 10));
  setVal("setSiteUrl", rules.siteUrl || "");

  // Developer About info
  setCb("setShowDevAbout", ui.showDevAboutModal !== false);
  const devInfo = ui.devInfo || {};
  setVal("devSystemName", devInfo.systemName || DEV_ABOUT_DEFAULTS.systemName);
  setVal("devVersion", devInfo.version || DEV_ABOUT_DEFAULTS.version);
  setVal("devAddress", devInfo.address || DEV_ABOUT_DEFAULTS.address);
  setVal("devFacebookUrl", devInfo.facebookUrl !== undefined ? devInfo.facebookUrl : DEV_ABOUT_DEFAULTS.facebookUrl);
  setVal("devWebsiteUrl", devInfo.websiteUrl || DEV_ABOUT_DEFAULTS.websiteUrl);
  const contactsArr = Array.isArray(devInfo.contacts) && devInfo.contacts.length ? devInfo.contacts : DEV_ABOUT_DEFAULTS.contacts;
  setVal("devContactsText", contactsArr.map(c => `${c.name} | ${c.phone}`).join("\n"));

  renderLabelsEditor();

  // Role hints (security hardening: NEVER pre-fill reversible plaintext passwords)
  const roleHint = (roleKey, elId, inputId, fallbackTxt) => {
    const el = document.getElementById(elId);
    const inp = document.getElementById(inputId);
    const hit = roles.find(r => r.role_key === roleKey);
    if (inp) {
      inp.value = "";
      inp.placeholder = hit ? "كلمة سر مخصصة مضبوطة — اكتب لتغييرها" : "أدخل كلمة سر جديدة...";
      inp.type = "password";
    }
    if (el) {
      el.textContent = hit
        ? "✅ كلمة سر مخصصة ومشفّرة مضبوطة (مخفية للأمان)"
        : fallbackTxt;
      el.style.color = hit ? "var(--success)" : "var(--text-muted)";
    }
  };
  roleHint("admin", "hintRoleAdmin", "pwAdmin", "لم تُخصص بعد — يرجى ضبط كلمة سر قوية");
  roleHint("stats", "hintRoleStats", "pwStats", "غير مخصصة — تستخدم كلمة سر الإدارة");
  roleHint("place_hub", "hintRolePlaceHub", "pwPlaceHub", "غير مخصصة — تستخدم كلمة سر الإدارة");
  roleHint("orders", "hintRoleOrders", "pwOrders", "غير مخصصة — تستخدم كلمة سر الإدارة");
  roleHint("coupons", "hintRoleCoupons", "pwCoupons", "تستخدم كلمة سر الإدارة");
  roleHint("tools", "hintRoleTools", "pwTools", "تستخدم كلمة سر الإدارة");
  roleHint("special", "hintRoleSpecial", "pwSpecial", "غير مفعّلة — تفتح كل تبويبات إدارة المكان");

  const zRoleRow = roles.find(r => r.role_key === "zones");
  const zCred = zRoleRow || rules.zonesRoleCred;
  const zInp = document.getElementById("pwZones");
  const zHint = document.getElementById("hintRoleZones");
  if (zInp) {
    zInp.value = "";
    zInp.placeholder = zCred ? "كلمة سر مناطق التوصيل مضبوطة" : "أدخل كلمة سر مناطق التوصيل...";
    zInp.type = "password";
  }
  if (zHint) {
    zHint.textContent = zCred
      ? "✅ كلمة سر مخصصة ومشفّرة مضبوطة (مخفية للأمان)"
      : "تستخدم كلمة سر الإدارة افتراضياً (أو الصلاحيات الخاصة)";
    zHint.style.color = zCred ? "var(--success)" : "var(--text-muted)";
  }
  renderAuditLogsCard();

  // Cloud config (localStorage → ./cloud-config.json)
  let cloud = null;
  try { cloud = JSON.parse(localStorage.getItem(CLOUD_STORAGE_KEY) || "null"); } catch (e) {}
  setVal("sbUrlInput", cloud?.supabaseUrl || "");
  setVal("sbKeyInput", cloud?.supabaseAnonKey || "");
  if (!cloud?.supabaseUrl) {
    resolveCloudConfig().then(cfg => {
      if (cfg.mode === "supabase") {
        setVal("sbUrlInput", cfg.supabaseUrl);
        setVal("sbKeyInput", cfg.supabaseAnonKey);
      }
    }).catch(() => {});
  }

  // Delivery zones
  const zHost = document.getElementById("zonesListHost");
  if (zHost) {
    zHost.innerHTML = deliveryZones.map(z => `
      <div style="display:flex; justify-content:space-between; align-items:center; padding:6px 10px; border:1px solid var(--border); border-radius:8px; margin-bottom:6px;">
        <span>${esc(z.name_ar)} — <strong>${Number(z.fee).toFixed(0)} ${esc(place?.currency || "ج.م")}</strong></span>
        <button type="button" class="btn btn-sm btn-danger" data-zdel="${esc(z.id)}">✕</button>
      </div>`).join("") || `<div style="font-size:0.8rem;color:var(--text-muted);">لا توجد مناطق توصيل.</div>`;
    zHost.querySelectorAll("[data-zdel]").forEach(b => b.addEventListener("click", async () => {
      await repoRef.deliveryZones.remove(b.dataset.zdel);
      await reloadAdminState(repoRef);
    }));
  }

  let sharedTpl = null;
  try { sharedTpl = JSON.parse(localStorage.getItem(PLATFORM_ADMIN_TEMPLATE_KEY) || "null"); } catch (e) {}
  const storeLayout = ui.adminSettingsLayout || {};
  const storeTitles = ui.adminCustomTitles || {};
  const useShared = Boolean(sharedTpl?.updatedAt) && Number(sharedTpl.updatedAt) >= Number(ui.adminTemplateUpdatedAt || 0);
  const rawLayout = useShared ? (sharedTpl.layout || storeLayout) : storeLayout;
  draftAdminLayout = {
    cards: { ...(rawLayout.cards || {}) },
    items: { ...(rawLayout.items || {}) },
    customTabs: Array.isArray(rawLayout.customTabs) ? rawLayout.customTabs.map(t => ({ ...t })) : []
  };
  const rawTitles = useShared ? (sharedTpl.titles || storeTitles) : storeTitles;
  draftCustomTitles = {
    cards: { ...(rawTitles.cards || {}) },
    items: { ...(rawTitles.items || {}) }
  };
  captureDefaultHomesOnce();
  syncCustomSubtabsDom();
  applyAdminSettingsLayout(draftAdminLayout);
  applyAdminCustomTitles(draftCustomTitles);
  renderLayoutOrganizer();

  clearDirtyState();
}

function getOptPrimaryLabelEl(optEl) {
  return optEl.querySelector(".sizing-name, .field-label, label.switch-row");
}

function getLabelTextOnly(el) {
  if (!el) return "";
  for (const node of el.childNodes) {
    if (node.nodeType === Node.TEXT_NODE && node.textContent.trim()) return node.textContent.trim();
  }
  return el.textContent?.trim() || "";
}

function setLabelTextOnly(el, newText) {
  if (!el) return;
  for (const node of el.childNodes) {
    if (node.nodeType === Node.TEXT_NODE && node.textContent.trim()) {
      node.textContent = ` ${newText}`;
      return;
    }
  }
  el.textContent = newText;
}

function captureDefaultHomesOnce() {
  if (homesCaptured) return;
  homesCaptured = true;
  document.querySelectorAll("[data-settings-card][data-card-id]").forEach(el => {
    const titleEl = el.querySelector(".card-title");
    const cid = el.dataset.cardId;
    if (titleEl && !titleEl.querySelector(".edit-titles-btn")) {
      defaultCardTitles.set(cid, titleEl.textContent.trim());
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-sm edit-titles-btn";
      btn.dataset.renameCard = cid;
      btn.title = "تعديل مسمى القسم والأوبشنات داخله";
      btn.textContent = "✏️";
      btn.addEventListener("click", (e) => { e.stopPropagation(); openRenameSectionModal(cid); });
      titleEl.appendChild(btn);
    }
    defaultCardHomes.set(cid, {
      el,
      parent: el.parentNode,
      nextSibling: el.nextSibling,
      defaultTab: el.dataset.defaultTab || "ui",
      label: el.dataset.cardLabel || defaultCardTitles.get(cid) || cid
    });
  });
  document.querySelectorAll("[data-setting-item][data-opt-id]").forEach(el => {
    const oid = el.dataset.optId;
    const lblEl = getOptPrimaryLabelEl(el);
    defaultOptTexts.set(oid, el.dataset.optLabel || getLabelTextOnly(lblEl) || oid);
    defaultOptHomes.set(oid, {
      el,
      parent: el.parentNode,
      nextSibling: el.nextSibling,
      defaultTab: el.dataset.defaultTab || "ui",
      label: el.dataset.optLabel || el.textContent?.trim().slice(0, 60) || oid
    });
  });
}

function applyAdminCustomTitles(titlesCfg) {
  const cardMap = titlesCfg?.cards || {};
  const itemMap = titlesCfg?.items || {};
  defaultCardHomes.forEach((home, cid) => {
    const titleEl = home.el.querySelector(".card-title");
    if (!titleEl) return;
    const desired = String(cardMap[cid] || "").trim() || defaultCardTitles.get(cid) || home.label;
    home.label = desired;
    home.el.dataset.cardLabel = desired;
    const editBtn = titleEl.querySelector(".edit-titles-btn");
    const badge = titleEl.querySelector(".search-tab-badge");
    titleEl.textContent = desired + " ";
    if (editBtn) titleEl.appendChild(editBtn);
    if (badge) titleEl.appendChild(badge);
  });
  defaultOptHomes.forEach((home, oid) => {
    const customTxt = String(itemMap[oid] || "").trim();
    const defTxt = defaultOptTexts.get(oid) || oid;
    const desired = customTxt || defTxt;
    home.label = desired;
    home.el.dataset.optLabel = desired;
    const lblEl = getOptPrimaryLabelEl(home.el);
    if (lblEl) {
      if (lblEl.querySelector("input, select, textarea")) setLabelTextOnly(lblEl, desired);
      else lblEl.textContent = desired;
    }
  });
}

function openRenameSectionModal(cardId) {
  const home = defaultCardHomes.get(cardId);
  const backdrop = document.getElementById("renameSectionBackdrop");
  const titleIn = document.getElementById("renameSectionInput");
  const host = document.getElementById("renameSectionOptsHost");
  if (!home || !backdrop || !titleIn || !host) return;
  activeRenameCardId = cardId;
  const curCardTitle = draftCustomTitles.cards?.[cardId] || defaultCardTitles.get(cardId) || home.label;
  titleIn.value = curCardTitle;
  titleIn.placeholder = defaultCardTitles.get(cardId) || "";

  const opts = Array.from(home.el.querySelectorAll("[data-setting-item][data-opt-id]"));
  host.innerHTML = opts.length
    ? opts.map(el => {
        const oid = el.dataset.optId;
        const defT = defaultOptTexts.get(oid) || oid;
        const curT = draftCustomTitles.items?.[oid] || "";
        return `<div style="margin-bottom:8px;">
          <label class="field-label" style="font-size:0.76rem; color:var(--text-muted);">الافتراضي: ${esc(defT)}</label>
          <input type="text" class="input" data-rn-opt="${esc(oid)}" value="${esc(curT)}" placeholder="${esc(defT)}">
        </div>`;
      }).join("")
    : `<div style="font-size:0.82rem; color:var(--text-muted);">لا توجد أوبشنات فردية قابلة لإعادة التسمية داخل هذا القسم.</div>`;
  backdrop.classList.add("open");
}

function syncCustomSubtabsDom() {
  const bar = document.getElementById("settingsSubtabsBar");
  const paneRoot = document.getElementById("pane-settings");
  const dirtyBar = document.getElementById("settingsDirtyBar");
  const customTabs = Array.isArray(draftAdminLayout?.customTabs) ? draftAdminLayout.customTabs : [];
  const customIds = new Set(customTabs.map(t => t.id));

  // Remove deleted custom tab buttons & panes
  bar?.querySelectorAll("[data-stab-custom='1']").forEach(b => {
    if (!customIds.has(b.dataset.stab)) b.remove();
  });
  paneRoot?.querySelectorAll("[data-stab-pane-custom='1']").forEach(p => {
    if (!customIds.has(p.dataset.stabPane)) p.remove();
  });

  // Add/update existing custom tabs
  customTabs.forEach(t => {
    if (!t || !t.id) return;
    const lbl = `${t.icon || "✨"} ${t.name || t.label || t.id}`;
    if (bar) {
      let btn = bar.querySelector(`[data-stab="${t.id}"]`);
      if (!btn) {
        btn = document.createElement("button");
        btn.type = "button";
        btn.className = "settings-subtab-btn";
        btn.dataset.stab = t.id;
        btn.dataset.stabCustom = "1";
        btn.addEventListener("click", () => switchSettingsSubtab(t.id, { clearSearch: true }));
        bar.appendChild(btn);
      }
      btn.textContent = lbl;
    }
    if (paneRoot && !paneRoot.querySelector(`[data-stab-pane="${t.id}"]`)) {
      const pane = document.createElement("div");
      pane.className = "settings-subpane";
      pane.dataset.stabPane = t.id;
      pane.dataset.stabPaneCustom = "1";
      pane.innerHTML = `<div class="card settings-moved-slot" data-moved-slot="${esc(t.id)}" style="display:none;"><h3 class="card-title">✨ إعدادات منقولة إلى هذا التبويب</h3><div class="form-grid-2" data-moved-slot-body="${esc(t.id)}"></div></div>`;
      paneRoot.insertBefore(pane, dirtyBar || null);
    }
  });

  // Render chips inside Layout Organizer to allow deleting custom tabs
  const chipsHost = document.getElementById("customTabsManageHost");
  if (chipsHost) {
    chipsHost.innerHTML = customTabs.map(t => `
      <span class="custom-tab-chip">${esc(t.icon || "✨")} ${esc(t.name || t.label || t.id)}
        <button type="button" data-del-ctab="${esc(t.id)}" title="حذف التبويب وإرجاع محتوياته">✕</button>
      </span>`).join("");
    chipsHost.querySelectorAll("[data-del-ctab]").forEach(btn => {
      btn.addEventListener("click", () => {
        const tid = btn.dataset.delCtab;
        if (!confirm("حذف هذا التبويب المخصص؟ (ستعود كل الأقسام والأوبشنات بداخله لأماكنها الافتراضية تلقائياً)")) return;
        draftAdminLayout.customTabs = (draftAdminLayout.customTabs || []).filter(x => x.id !== tid);
        Object.keys(draftAdminLayout.cards || {}).forEach(k => { if (draftAdminLayout.cards[k] === tid) delete draftAdminLayout.cards[k]; });
        Object.keys(draftAdminLayout.items || {}).forEach(k => { if (draftAdminLayout.items[k] === tid) delete draftAdminLayout.items[k]; });
        if (activeSettingsSubtab === tid) activeSettingsSubtab = "ui";
        syncCustomSubtabsDom();
        applyAdminSettingsLayout(draftAdminLayout);
        switchSettingsSubtab(activeSettingsSubtab);
        dirtyFields.set("adminSettingsLayout", "تنظيم أماكن الإعدادات");
        updateDirtyBar();
        renderLayoutOrganizer();
      });
    });
  }
}

function applyAdminSettingsLayout(layoutCfg) {
  if (!homesCaptured) return;
  const validIds = getValidSubtabIds();
  const cardMoves = layoutCfg?.cards || {};
  const itemMoves = layoutCfg?.items || {};

  // 1) Restore all cards & options to their original default homes in order
  defaultCardHomes.forEach(home => {
    if (home.parent && home.el.parentNode !== home.parent) {
      home.parent.insertBefore(home.el, home.nextSibling && home.nextSibling.parentNode === home.parent ? home.nextSibling : null);
    }
  });
  defaultOptHomes.forEach(home => {
    if (home.parent && home.el.parentNode !== home.parent) {
      home.parent.insertBefore(home.el, home.nextSibling && home.nextSibling.parentNode === home.parent ? home.nextSibling : null);
    }
  });

  // 2) Move custom-assigned cards into target sub-pane (right before its moved-slot)
  defaultCardHomes.forEach((home, cardId) => {
    const targetTab = cardMoves[cardId];
    if (!targetTab || !validIds.has(targetTab) || targetTab === home.defaultTab) return;
    const targetPane = document.querySelector(`.settings-subpane[data-stab-pane="${targetTab}"]`);
    const slot = targetPane?.querySelector(`[data-moved-slot="${targetTab}"]`);
    if (targetPane) targetPane.insertBefore(home.el, slot || null);
  });

  // 3) Move custom-assigned individual options into target tab's moved-slot
  defaultOptHomes.forEach((home, optId) => {
    const targetTab = itemMoves[optId];
    if (!targetTab || !validIds.has(targetTab) || targetTab === home.defaultTab) return;
    const slotBody = document.querySelector(`[data-moved-slot-body="${targetTab}"]`);
    if (slotBody) slotBody.appendChild(home.el);
  });

  // 4) Toggle visibility of moved-slots cleanly
  document.querySelectorAll("[data-moved-slot]").forEach(slot => {
    const tid = slot.dataset.movedSlot;
    const body = slot.querySelector(`[data-moved-slot-body="${tid}"]`);
    slot.style.display = body && body.children.length > 0 ? "" : "none";
  });
}

function getCurrentTabForCard(cardId) {
  const home = defaultCardHomes.get(cardId);
  if (!home) return "ui";
  const moved = draftAdminLayout?.cards?.[cardId];
  return moved && getValidSubtabIds().has(moved) ? moved : home.defaultTab;
}

function getCurrentTabForOpt(optId) {
  const home = defaultOptHomes.get(optId);
  if (!home) return "ui";
  const moved = draftAdminLayout?.items?.[optId];
  return moved && getValidSubtabIds().has(moved) ? moved : home.defaultTab;
}

function switchSettingsSubtab(tabId, { clearSearch = false } = {}) {
  const next = getValidSubtabIds().has(tabId) ? tabId : "ui";
  activeSettingsSubtab = next;
  if (clearSearch) {
    const sIn = document.getElementById("settingsSearchInput");
    if (sIn && sIn.value) {
      sIn.value = "";
      applySettingsGlobalSearch("");
    }
  }
  document.querySelectorAll("[data-stab]").forEach(b => b.classList.toggle("active", b.dataset.stab === next));
  document.querySelectorAll("[data-stab-pane]").forEach(p => {
    p.classList.toggle("active", p.dataset.stabPane === next);
  });
}

function applySettingsGlobalSearch(rawQuery) {
  const q = normSearchAr(rawQuery);
  const sumEl = document.getElementById("settingsSearchSummary");
  const labelMap = getSubtabLabelMap();
  let matchedItems = 0;
  let matchedCards = 0;

  // Clean old tab badges
  document.querySelectorAll(".search-tab-badge").forEach(b => b.remove());

  if (!q) {
    document.querySelectorAll("[data-stab-pane]").forEach(pane => {
      pane.classList.remove("search-visible");
      pane.classList.toggle("active", pane.dataset.stabPane === activeSettingsSubtab);
    });
    document.querySelectorAll("[data-settings-card]").forEach(card => {
      card.style.display = "";
      card.querySelectorAll("[data-setting-item]").forEach(it => { it.style.display = ""; });
    });
    document.querySelectorAll("[data-moved-slot]").forEach(slot => {
      const tid = slot.dataset.movedSlot;
      const body = slot.querySelector(`[data-moved-slot-body="${tid}"]`);
      slot.style.display = body && body.children.length > 0 ? "" : "none";
    });
    if (sumEl) sumEl.textContent = "";
    return;
  }

  document.querySelectorAll("[data-stab-pane]").forEach(pane => {
    let paneHasMatch = false;
    pane.querySelectorAll("[data-settings-card]").forEach(card => {
      const items = card.querySelectorAll("[data-setting-item]");
      const paneId = pane.dataset.stabPane;
      const addBadge = () => {
        const title = card.querySelector(".card-title");
        if (!title) return;
        const badge = document.createElement("span");
        badge.className = "search-tab-badge";
        badge.textContent = labelMap[paneId] || paneId;
        title.appendChild(badge);
      };
      if (!items.length) {
        const cardHit = normSearchAr(`${card.dataset.keywords || ""} ${card.dataset.cardLabel || ""} ${card.textContent || ""}`).includes(q);
        card.style.display = cardHit ? "" : "none";
        if (cardHit) { matchedCards++; matchedItems++; paneHasMatch = true; addBadge(); }
        return;
      }
      let cardMatches = 0;
      items.forEach(it => {
        const hit = normSearchAr(`${it.dataset.optLabel || ""} ${it.textContent || ""}`).includes(q);
        it.style.display = hit ? "" : "none";
        if (hit) { cardMatches++; matchedItems++; }
      });
      const titleHit = normSearchAr(`${card.dataset.keywords || ""} ${card.dataset.cardLabel || ""} ${card.querySelector(".card-title")?.textContent || ""}`).includes(q);
      if (cardMatches > 0) {
        card.style.display = "";
        matchedCards++;
        paneHasMatch = true;
        addBadge();
      } else if (titleHit) {
        card.style.display = "";
        items.forEach(it => { it.style.display = ""; });
        matchedCards++;
        matchedItems += items.length;
        paneHasMatch = true;
        addBadge();
      } else {
        card.style.display = "none";
      }
    });
    const movedSlot = pane.querySelector("[data-moved-slot]");
    if (movedSlot) {
      const movedItems = movedSlot.querySelectorAll("[data-setting-item]");
      let movedMatch = 0;
      movedItems.forEach(it => {
        const hit = normSearchAr(`${it.dataset.optLabel || ""} ${it.textContent || ""}`).includes(q);
        it.style.display = hit ? "" : "none";
        if (hit) { movedMatch++; matchedItems++; }
      });
      movedSlot.style.display = movedMatch > 0 ? "" : "none";
      if (movedMatch > 0) paneHasMatch = true;
    }
    pane.classList.toggle("search-visible", paneHasMatch);
    pane.classList.remove("active");
  });

  if (sumEl) {
    sumEl.textContent = `🔎 تم العثور على (${matchedItems}) خيار مطابق داخل (${matchedCards}) قسم في جميع التبويبات.`;
  }
}

function renderLayoutOrganizer() {
  const host = document.getElementById("layoutOrganizerHost");
  if (!host) return;
  captureDefaultHomesOnce();
  const scope = document.getElementById("layoutOrgScope")?.value || "cards";
  const q = normSearchAr(document.getElementById("layoutOrgSearch")?.value || "");
  const allTabs = getAllSubtabs();
  const labelMap = getSubtabLabelMap();
  const optsHtml = (cur) => allTabs.map(t => `<option value="${esc(t.id)}" ${t.id === cur ? "selected" : ""}>${esc(t.label)}</option>`).join("");

  if (scope === "cards") {
    const entries = Array.from(defaultCardHomes.entries()).filter(([, h]) => !q || normSearchAr(h.label).includes(q));
    host.innerHTML = entries.map(([cid, h]) => {
      const curTab = getCurrentTabForCard(cid);
      const isMoved = curTab !== h.defaultTab;
      return `
        <div class="layout-org-row">
          <div class="org-meta">
            <div class="org-title">${esc(h.label)}${isMoved ? ` <span class="pill accent">منقول</span>` : ""}</div>
            <div class="org-sub">الافتراضي: ${esc(labelMap[h.defaultTab] || h.defaultTab)}</div>
          </div>
          <select class="input" data-org-card="${esc(cid)}">${optsHtml(curTab)}</select>
        </div>`;
    }).join("") || `<div style="font-size:0.82rem; color:var(--text-muted); padding:8px;">لا توجد أقسام مطابقة.</div>`;
    host.querySelectorAll("[data-org-card]").forEach(sel => {
      sel.addEventListener("change", () => {
        const cid = sel.dataset.orgCard;
        const home = defaultCardHomes.get(cid);
        if (!home) return;
        const target = sel.value;
        if (target === home.defaultTab) delete draftAdminLayout.cards[cid];
        else draftAdminLayout.cards[cid] = target;
        applyAdminSettingsLayout(draftAdminLayout);
        dirtyFields.set("adminSettingsLayout", "تنظيم أماكن الإعدادات");
        updateDirtyBar();
        renderLayoutOrganizer();
      });
    });
  } else {
    const entries = Array.from(defaultOptHomes.entries()).filter(([, h]) => !q || normSearchAr(h.label).includes(q));
    host.innerHTML = entries.map(([oid, h]) => {
      const curTab = getCurrentTabForOpt(oid);
      const isMoved = curTab !== h.defaultTab;
      return `
        <div class="layout-org-row">
          <div class="org-meta">
            <div class="org-title">${esc(h.label)}${isMoved ? ` <span class="pill accent">منقول</span>` : ""}</div>
            <div class="org-sub">الافتراضي: ${esc(labelMap[h.defaultTab] || h.defaultTab)}</div>
          </div>
          <select class="input" data-org-opt="${esc(oid)}">${optsHtml(curTab)}</select>
        </div>`;
    }).join("") || `<div style="font-size:0.82rem; color:var(--text-muted); padding:8px;">لا توجد أوبشنات مطابقة.</div>`;
    host.querySelectorAll("[data-org-opt]").forEach(sel => {
      sel.addEventListener("change", () => {
        const oid = sel.dataset.orgOpt;
        const home = defaultOptHomes.get(oid);
        if (!home) return;
        const target = sel.value;
        if (target === home.defaultTab) delete draftAdminLayout.items[oid];
        else draftAdminLayout.items[oid] = target;
        applyAdminSettingsLayout(draftAdminLayout);
        dirtyFields.set("adminSettingsLayout", "تنظيم أماكن الإعدادات");
        updateDirtyBar();
        renderLayoutOrganizer();
      });
    });
  }
}

function readTableLayoutsFromForm() {
  return {
    cart: {
      mode: document.getElementById("setCartDisplayMode")?.value || "invoice_table",
      sizeCol: document.getElementById("setCartColSize")?.value || "auto",
      showPrice: Boolean(document.getElementById("setCartColPrice")?.checked),
      showTotal: Boolean(document.getElementById("setCartColTotal")?.checked)
    },
    hubOrders: {
      mode: document.getElementById("setHubOrdersDisplayMode")?.value || "invoice_table",
      sizeCol: document.getElementById("setHubOrdersColSize")?.value || "show",
      showPrice: Boolean(document.getElementById("setHubOrdersColPrice")?.checked),
      showTotal: Boolean(document.getElementById("setHubOrdersColTotal")?.checked)
    },
    myOrders: {
      mode: document.getElementById("setMyOrdersDisplayMode")?.value || "invoice_table",
      sizeCol: document.getElementById("setMyOrdersColSize")?.value || "auto",
      showPrice: Boolean(document.getElementById("setMyOrdersColPrice")?.checked),
      showTotal: Boolean(document.getElementById("setMyOrdersColTotal")?.checked)
    }
  };
}

function getEffectiveQuickFilters(settings) {
  if (Array.isArray(settings?.quick_filters) && settings.quick_filters.length) {
    return settings.quick_filters;
  }
  return [
    { id: "all", name: "الكل", name_en: "All" },
    { id: "bestseller", name: "الأكثر طلباً ⭐", name_en: "Best Sellers ⭐" },
    { id: "spicy", name: "حار 🌶️", name_en: "Spicy 🌶️" },
    { id: "family", name: "عائلية", name_en: "Family" },
    { id: "new", name: "جديد ✨", name_en: "New ✨" }
  ];
}

function readUiSizingFromForm() {
  const num = (id) => {
    const v = Number(document.getElementById(id)?.value || 0);
    return v > 0 ? v : 0;
  };
  return {
    itemW: num("szItemW"), itemH: num("szItemH"),
    catDdW: num("szCatDdW"), catDdH: num("szCatDdH"),
    catFreeW: num("szCatFreeW"), catFreeH: num("szCatFreeH"),
    waW: num("szWaW"), waH: num("szWaH"),
    browseCatsW: num("szBrowseCatsW"), browseCatsH: num("szBrowseCatsH"),
    tagsW: num("szTagsW"), tagsH: num("szTagsH"),
    myOrdersW: num("szMyOrdersW"), myOrdersH: num("szMyOrdersH"),
    clearCartW: num("szClearCartW"), clearCartH: num("szClearCartH"),
    orderTypeW: num("szOrderTypeW"), orderTypeH: num("szOrderTypeH"),
    logoCoverW: num("szLogoCoverW"), logoCoverH: num("szLogoCoverH")
  };
}

function renderTagsEditor() {
  const host = document.getElementById("tagsListHost");
  if (!host) return;
  const { settings, place } = adminStore.getState();
  const list = getEffectiveQuickFilters(settings);
  host.innerHTML = list.map((t, i) => `
    <div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap; padding:7px 9px; border:1px solid var(--border); border-radius:8px; margin-bottom:6px;">
      <input type="text" class="input" data-tag-ar="${i}" value="${esc(t.name || "")}" placeholder="الاسم بالعربية" style="flex:1; min-width:130px;">
      <input type="text" class="input" dir="ltr" data-tag-en="${i}" value="${esc(t.name_en || "")}" placeholder="English name" style="flex:1; min-width:120px;">
      <button type="button" class="btn btn-sm btn-success" data-tag-save="${i}" title="حفظ الوسم">💾</button>
      ${t.id === "all"
        ? `<span class="pill" style="font-size:0.72rem;">افتراضي</span>`
        : `<button type="button" class="btn btn-sm btn-danger" data-tag-del="${i}" title="حذف الوسم">🗑️</button>`}
    </div>`).join("");

  host.querySelectorAll("[data-tag-save]").forEach(btn => btn.addEventListener("click", async () => {
    if (!place || !repoRef) return;
    const idx = Number(btn.dataset.tagSave);
    const cur = [...getEffectiveQuickFilters(adminStore.getState().settings)];
    const name = (host.querySelector(`[data-tag-ar="${idx}"]`)?.value || "").trim();
    const name_en = (host.querySelector(`[data-tag-en="${idx}"]`)?.value || "").trim();
    if (!name) { toast("اسم الوسم مطلوب.", "error"); return; }
    cur[idx] = { ...cur[idx], name, name_en };
    await repoRef.settings.save({ ...(adminStore.getState().settings || { place_id: place.id }), quick_filters: cur });
    await reloadAdminState(repoRef);
    toast("✅ تم تحديث الوسم.", "success");
  }));

  host.querySelectorAll("[data-tag-del]").forEach(btn => btn.addEventListener("click", async () => {
    if (!place || !repoRef) return;
    const idx = Number(btn.dataset.tagDel);
    const cur = [...getEffectiveQuickFilters(adminStore.getState().settings)];
    const target = cur[idx];
    if (!target || target.id === "all") return;
    if (!confirm(`هل تريد حذف الوسم «${target.name}»؟`)) return;
    cur.splice(idx, 1);
    await repoRef.settings.save({ ...(adminStore.getState().settings || { place_id: place.id }), quick_filters: cur });
    await reloadAdminState(repoRef);
    toast("تم حذف الوسم.", "info");
  }));
}

async function renderBackupsHistoryAndFolder() {
  const folderEl = document.getElementById("bkFolderNameLabel");
  if (folderEl) {
    const dir = await loadBackupDirHandle();
    folderEl.textContent = dir?.name ? `📁 ${dir.name}` : "التخزين الداخلي للمتصفح / تنزيل يدوي";
  }
  const host = document.getElementById("backupsHistoryHost");
  const place = adminStore.getState().place;
  if (!host || !place || !repoRef) return;
  if (repoRef.mode === "supabase" && !isAuthSignedIn()) {
    host.innerHTML = `<div style="padding:10px; color:var(--text-muted); text-align:center;">سجّل الدخول عبر Supabase Auth لعرض سجل النسخ الاحتياطي.</div>`;
    return;
  }
  const list = (await repoRef.backups.list(place.id))
    .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")))
    .slice(0, 12);
  host.innerHTML = list.length
    ? list.map(b => `
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; padding:7px 10px; border:1px solid var(--border); border-radius:8px; margin-bottom:6px; font-size:0.8rem;">
        <div>
          <strong dir="ltr">${esc(b.filename || "backup.json")}</strong>
          <span class="pill" style="margin-inline-start:6px;">${b.reason === "auto-daily" ? "تلقائي يومي" : "يدوي"}</span>
          <div style="color:var(--text-muted); font-size:0.74rem;">${b.created_at ? new Date(b.created_at).toLocaleString("ar-EG") : ""} • ${Math.round((Number(b.size_bytes) || 0) / 1024)} KB</div>
        </div>
        ${b.snapshot_json ? `<div style="display:flex; gap:5px;">
          <button type="button" class="btn btn-sm" data-bk-dl="${esc(b.id)}">📥 تنزيل</button>
          <button type="button" class="btn btn-sm btn-success" data-bk-rst="${esc(b.id)}">🔄 استعادة</button>
        </div>` : ""}
      </div>`).join("")
    : `<div style="font-size:0.8rem; color:var(--text-muted);">لا توجد نسخ محفوظة في السجل بعد.</div>`;

  host.querySelectorAll("[data-bk-dl]").forEach(btn => btn.addEventListener("click", () => {
    const entry = list.find(x => x.id === btn.dataset.bkDl);
    if (!entry?.snapshot_json) return;
    downloadTextFile(entry.filename || "backup.json", entry.snapshot_json, "application/json;charset=utf-8");
  }));
  host.querySelectorAll("[data-bk-rst]").forEach(btn => btn.addEventListener("click", async () => {
    const entry = list.find(x => x.id === btn.dataset.bkRst);
    if (!entry?.snapshot_json || !confirm(`استعادة النسخة «${entry.filename}»؟`)) return;
    try {
      await restoreFullSnapshot(repoRef, JSON.parse(entry.snapshot_json));
      await reloadAdminState(repoRef);
      toast("🎉 تمت استعادة النسخة الاحتياطية بنجاح!", "success");
    } catch (err) { toast("فشلت الاستعادة: " + err.message, "error"); }
  }));
}

function renderLabelsEditor() {
  const host = document.getElementById("labelsEditorHost");
  if (!host) return;
  const custom = adminStore.getState().settings?.custom_labels || {};
  const q = (document.getElementById("labelsSearchInput")?.value || "").trim().toLowerCase();
  const filtered = CUSTOM_LABEL_DEFS.filter(def => {
    if (!q) return true;
    const hay = `${def.title} ${def.defaultAr} ${def.defaultEn} ${custom[`${def.key}_ar`] || custom[def.key] || ""} ${custom[`${def.key}_en`] || ""}`.toLowerCase();
    return hay.includes(q);
  });
  host.innerHTML = filtered.length
    ? filtered.map(def => {
        const valAr = custom[`${def.key}_ar`] || custom[def.key] || "";
        const valEn = custom[`${def.key}_en`] || "";
        return `<div style="padding:10px; border:1px solid var(--border); border-radius:10px; margin-bottom:8px;">
          <div style="font-weight:800; font-size:0.86rem; margin-bottom:6px;">${esc(def.title)}</div>
          <div class="form-grid-2">
            <div>
              <label class="field-label">النص بالعربية (الافتراضي: ${esc(def.defaultAr)}):</label>
              <input type="text" class="input" data-lbl-key="${esc(def.key)}_ar" data-lbl-title="${esc(def.title)} (AR)" value="${esc(valAr)}" placeholder="${esc(def.defaultAr)}">
            </div>
            <div>
              <label class="field-label">English Label (Default: ${esc(def.defaultEn)}):</label>
              <input type="text" class="input" dir="ltr" data-lbl-key="${esc(def.key)}_en" data-lbl-title="${esc(def.title)} (EN)" value="${esc(valEn)}" placeholder="${esc(def.defaultEn)}">
            </div>
          </div>
        </div>`;
      }).join("")
    : `<div style="font-size:0.82rem; color:var(--text-muted); padding:8px;">لا توجد مسميات مطابقة للبحث.</div>`;
}

function getEffectiveMenuBaseUrl() {
  const manual = (document.getElementById("setSiteUrl")?.value || "").trim();
  if (manual) return manual.split("?")[0];
  return `${window.location.origin}${window.location.pathname.replace(/admin\.html$/i, "index.html")}`;
}

function renderTablesQrCards() {
  const host = document.getElementById("tablesQrGridHost");
  if (!host) return;
  const count = Math.max(1, Math.min(200, parseInt(document.getElementById("setTableCount")?.value || "10", 10) || 10));
  const baseUrl = getEffectiveMenuBaseUrl();
  const warn = document.getElementById("qrLocalhostWarn");
  if (warn) {
    const isLocal = /127\.0\.0\.1|localhost/i.test(baseUrl);
    warn.style.display = isLocal ? "block" : "none";
    warn.innerHTML = isLocal
      ? "⚠️ <strong>تنبيه:</strong> الرابط الحالي محلي (<code>" + esc(baseUrl) + "</code>) ولن يعمل على موبايلات العملاء. بعد رفع الموقع على GitHub Pages ضع رابطه في خانة <strong>رابط المنيو الأونلاين</strong> ثم أعد التوليد وحفظ PDF."
      : "";
  }
  const cards = [];
  const placeSlug = adminStore.getState().place?.slug || "";
  for (let i = 1; i <= count; i++) {
    const tableUrl = buildPermanentStoreMenuUrl({ baseUrl, slug: placeSlug, tableNo: i }).url;
    cards.push(`
      <div class="qr-table-card">
        <strong style="color:var(--accent);">طاولة #${i}</strong>
        <img src="https://api.qrserver.com/v1/create-qr-code/?size=160x160&ecc=H&data=${encodeURIComponent(tableUrl)}" alt="QR ${i}" loading="lazy">
        <a href="${esc(tableUrl)}" target="_blank" style="font-size:0.7rem; word-break:break-all; display:block;" dir="ltr">?table=${i}</a>
      </div>`);
  }
  host.innerHTML = cards.join("");
}

function normSearchAr(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/[\u064B-\u065F]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .trim();
}

async function playAdminTestSound() {
  const vol = Math.max(0, Math.min(1, Number(document.getElementById("setSoundVolume")?.value ?? 80) / 100));
  try {
    const place = adminStore.getState().place;
    if (place && repoRef) {
      const assets = await repoRef.media.list(place.id);
      const snd = assets.find(a => a.kind === "sound" && a.path === "sounds/custom_alert" && a.storage_url);
      if (snd) {
        const audio = new Audio(snd.storage_url);
        audio.volume = vol;
        await audio.play();
        toast("🔊 تم تشغيل الصوت المخصص بنجاح!", "success");
        return;
      }
    }
  } catch (e) {}
  try {
    const AudioCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtor) { toast("المتصفح لا يدعم WebAudio.", "warning"); return; }
    const ctx = new AudioCtor();
    if (ctx.state !== "running") await ctx.resume();
    [{ f: 587, t: 0, d: 0.14 }, { f: 880, t: 0.12, d: 0.24 }].forEach(n => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.setValueAtTime(n.f, ctx.currentTime + n.t);
      gain.gain.setValueAtTime(vol * 0.28, ctx.currentTime + n.t);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + n.t + n.d);
      osc.connect(gain); gain.connect(ctx.destination);
      osc.start(ctx.currentTime + n.t); osc.stop(ctx.currentTime + n.t + n.d + 0.02);
    });
    toast("🔊 تم تشغيل نغمة التنبيه التجريبية!", "success");
  } catch (e) { toast("تعذر تشغيل الصوت: " + e.message, "error"); }
}

function readDevInfoFromForm() {
  const existing = adminStore.getState().settings?.ui_config?.devInfo;
  if (!document.getElementById("devSystemName")) {
    return existing || { ...DEV_ABOUT_DEFAULTS };
  }
  const rawLines = (document.getElementById("devContactsText")?.value || "").split(/\r?\n/);
  const contacts = rawLines
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => {
      const parts = line.split("|");
      if (parts.length >= 2) return { name: parts[0].trim(), phone: parts.slice(1).join("|").trim() };
      return { name: line, phone: line.replace(/[^\d+]/g, "") };
    })
    .filter(c => c.phone);
  return {
    systemName: document.getElementById("devSystemName").value.trim() || DEV_ABOUT_DEFAULTS.systemName,
    version: document.getElementById("devVersion").value.trim() || DEV_ABOUT_DEFAULTS.version,
    releaseDate: new Date().toISOString().slice(0, 10),
    address: document.getElementById("devAddress").value.trim(),
    facebookUrl: document.getElementById("devFacebookUrl").value.trim(),
    websiteUrl: document.getElementById("devWebsiteUrl").value.trim(),
    contacts: contacts.length ? contacts : [...DEV_ABOUT_DEFAULTS.contacts]
  };
}

function readCustomLabelsFromForm() {
  const { settings } = adminStore.getState();
  const nextLabels = { ...(settings?.custom_labels || {}) };
  document.querySelectorAll("[data-lbl-key]").forEach(inp => {
    const val = inp.value.trim();
    const k = inp.dataset.lblKey;
    if (val) nextLabels[k] = val;
    else delete nextLabels[k];
    if (k.endsWith("_ar")) {
      const base = k.slice(0, -3);
      if (val) nextLabels[base] = val;
      else delete nextLabels[base];
    }
  });
  return nextLabels;
}

async function renderPresetSizesManager() {
  const host = document.getElementById("presetSizesListHost");
  if (!host) return;
  const { place, settings } = adminStore.getState();
  const list = Array.isArray(settings?.order_rules?.presetSizes) && settings.order_rules.presetSizes.length
    ? settings.order_rules.presetSizes
    : [...DEFAULT_PRESET_SIZES];
  host.innerHTML = list.map((sz, i) => `
    <span class="pill" style="gap:6px; padding:5px 10px;">
      <strong>${esc(sz)}</strong>
      <button type="button" class="btn btn-sm" style="padding:1px 5px; font-size:0.7rem;" data-del-psize="${i}" title="حذف">✕</button>
    </span>`).join("");
  host.querySelectorAll("[data-del-psize]").forEach(btn => btn.addEventListener("click", async () => {
    if (!place) return;
    const next = list.filter((_, idx) => idx !== Number(btn.dataset.delPsize));
    await repoRef.settings.save({ ...(settings || { place_id: place.id }), order_rules: { ...(settings?.order_rules || {}), presetSizes: next } });
    await reloadAdminState(repoRef);
  }));
}

async function renderAuditLogsCard() {
  const host = document.getElementById("auditLogHost");
  const place = adminStore.getState().place;
  if (!host || !place || !repoRef?.audit) return;
  if (repoRef.mode === "supabase" && !isAuthSignedIn()) {
    host.innerHTML = `<div style="padding:12px; color:var(--text-muted); text-align:center;">سجّل الدخول عبر Supabase Auth لعرض سجل التدقيق.</div>`;
    return;
  }
  const filterAction = document.getElementById("auditLogFilter")?.value || "all";
  const rows = await repoRef.audit.list(place.id, { limit: 100, action: filterAction });
  if (!rows.length) {
    host.innerHTML = `<div style="padding:12px; color:var(--text-muted); text-align:center;">لا توجد عمليات مسجّلة حتى الآن.</div>`;
    return;
  }
  const actLabels = {
    hub_unlock: "🔓 فتح تبويب محمي",
    order_status: "📋 تغيير حالة طلب",
    order_rejected: "❌ رفض طلب",
    coupon_create: "🎟️ إنشاء كوبون",
    coupon_toggle: "🔁 تفعيل/إيقاف كوبون",
    coupon_delete: "🗑️ حذف كوبون",
    zone_add: "🗺️ إضافة منطقة توصيل",
    item_price_update: "💲 تعديل سعر صنف",
    role_password_change: "🔑 تغيير كلمة سر",
    orders_reset: "♻️ تصفير الطلبات",
    backup_restore: "📦 استعادة نسخة",
    tenant_policy_update: "🏢 تحديث سياسات عميل"
  };
  host.innerHTML = rows.map(r => {
    const dt = r.created_at ? new Date(r.created_at).toLocaleString("ar-EG") : "";
    const detailStr = r.details && Object.keys(r.details).length ? JSON.stringify(r.details) : "";
    return `<div style="padding:7px 9px; border-bottom:1px solid var(--border); display:flex; justify-content:space-between; gap:8px; flex-wrap:wrap;">
      <div>
        <strong>${esc(actLabels[r.action] || r.action)}</strong>
        <span style="color:var(--text-muted); font-size:0.74rem; margin-inline-start:6px;">(${esc(r.actor_role || "system")})</span>
        ${detailStr ? `<div style="font-size:0.72rem; color:var(--text-secondary); direction:ltr; text-align:right; margin-top:2px;">${esc(detailStr)}</div>` : ""}
      </div>
      <div style="font-size:0.72rem; color:var(--text-muted); white-space:nowrap;">${esc(dt)}</div>
    </div>`;
  }).join("");
}

async function saveAllSettingsBundle() {
  const { place, settings } = adminStore.getState();
  if (!place) return;
  try {
  const tableCount = Math.max(1, Math.min(200, parseInt(document.getElementById("setTableCount")?.value || "10", 10) || 10));
  const authLockoutSeconds = Math.max(10, Math.min(600, parseInt(document.getElementById("setAuthLockoutSeconds")?.value || "60", 10) || 60));
  try { localStorage.setItem("bp27_auth_lockout_sec", String(authLockoutSeconds)); } catch (e) {}
  const myOrdersMode = document.getElementById("setMyOrdersMode")?.value || "always";
  const rawPosKey = (document.getElementById("setPosApiKey")?.value || "").trim();
  const prevRules = { ...(settings?.order_rules || {}) };
  let nextPosHash = prevRules.posApiKeyHash || "";
  let nextPosHint = prevRules.posApiKeyHint || "";
  if (rawPosKey && !rawPosKey.startsWith("••••")) {
    nextPosHash = await hashSecretSha256(rawPosKey);
    nextPosHint = rawPosKey.slice(-4);
  }
  // Security: strip plaintext posApiKey from public settings JSONB
  delete prevRules.posApiKey;
  await repoRef.settings.save({
    ...(settings || { place_id: place.id }),
    order_rules: {
      ...prevRules,
      myOrdersMode,
      showMyOrdersBtn: myOrdersMode !== "disabled",
      showPlaceHubBtnInMenu: document.getElementById("setShowPlaceHubBtnInMenu").checked,
      lockPlaceHubEntry: document.getElementById("setLockPlaceHubEntry").checked,
      lockOrdersTabWithPass: document.getElementById("setLockOrdersTab").checked,
      showCouponsTabInPlaceHub: document.getElementById("setShowCouponsInHub").checked,
      showStatsTabInPlaceHub: document.getElementById("setShowStatsInHub")?.checked !== false,
      showZonesTabInPlaceHub: Boolean(document.getElementById("setShowZonesInHub")?.checked),
      showLuckyToolInHub: document.getElementById("setShowLuckyInTools")?.checked !== false,
      instantAddOnSizeClick: document.getElementById("setInstantAddOnSize").checked,
      enableDelivery: document.getElementById("setEnableDelivery").checked,
      enablePickup: document.getElementById("setEnablePickup").checked,
      enableDineIn: document.getElementById("setEnableDineIn").checked,
      showCaptainSummaryBtn: document.getElementById("setShowCaptainBtn").checked,
      showCaptainPrintBtn: document.getElementById("setShowCaptainPrintBtn")?.checked !== false,
      authLockoutSeconds,
      enableInventory: Boolean(document.getElementById("setEnableInventory")?.checked),
      enableSizeInventory: Boolean(document.getElementById("setEnableSizeInventory")?.checked),
      enableApparelSizes: Boolean(document.getElementById("setEnableApparelSizes")?.checked),
      enableVariantColors: Boolean(document.getElementById("setEnableVariantColors")?.checked),
      enableOptionGroups: document.getElementById("setEnableOptionGroups")?.checked !== false,
      enableItemGallery: document.getElementById("setEnableItemGallery")?.checked !== false,
      autoDecrementStockOnOrder: document.getElementById("setAutoDecrementStock")?.checked !== false,
      backInStockTemplate: (document.getElementById("setBackInStockTemplate")?.value || "").trim() || DEFAULT_BACK_IN_STOCK_TEMPLATE,
      showPrepTime: document.getElementById("setShowPrepTime") ? Boolean(document.getElementById("setShowPrepTime").checked) : getDefaultShowPrepTime(place, prevRules),
      autoTranslateEn: document.getElementById("setAutoTranslateEn")?.checked !== false,
      enableSaveOnlyDelivery: document.getElementById("setSaveOnlyDelivery").checked,
      enableSaveOnlyDineIn: document.getElementById("setSaveOnlyDineIn").checked,
      enableSaveOnlyPickup: document.getElementById("setSaveOnlyPickup").checked,
      allowOrderAddonDelivery: Boolean(document.getElementById("setAddonDelivery")?.checked),
      allowOrderAddonDineIn: Boolean(document.getElementById("setAddonDineIn")?.checked),
      allowOrderAddonPickup: Boolean(document.getElementById("setAddonPickup")?.checked),
      orderAddonMaxMinutesPickup: Math.max(0, Number(document.getElementById("setAddonMaxMinutes")?.value ?? 20)),
      orderAddonMaxMinutesDelivery: Math.max(0, Number(document.getElementById("setAddonMaxMinsDelivery")?.value ?? 15)),
      orderAddonMaxMinutesDineIn: Math.max(0, Number(document.getElementById("setAddonMaxMinsDineIn")?.value ?? 30)),
      orderAddonMaxMinutes: Math.max(0, Number(document.getElementById("setAddonMaxMinutes")?.value ?? 20)),
      dineInServiceEnabled: Boolean(document.getElementById("setDineInServiceEnabled")?.checked),
      dineInServicePct: Math.max(0, Math.min(100, Number(document.getElementById("setDineInServicePct")?.value ?? 0))),
      dineInServiceBase: document.getElementById("setDineInServiceBase")?.value || "after_discount",
      dineInTaxEnabled: Boolean(document.getElementById("setDineInTaxEnabled")?.checked),
      dineInTaxPct: Math.max(0, Math.min(100, Number(document.getElementById("setDineInTaxPct")?.value ?? 0))),
      dineInTaxBase: document.getElementById("setDineInTaxBase")?.value || "after_discount",
      dineInTaxIncludesService: (document.getElementById("setDineInTaxIncludesService")?.value || "after_service") !== "separate",
      posBranchCode: (document.getElementById("setPosBranchCode")?.value || "").trim(),
      posApiKeyHash: nextPosHash,
      posApiKeyHint: nextPosHint,
      tenantSuspended: Boolean(document.getElementById("setTenantSuspended")?.checked),
      tenantSuspendedMsg: (document.getElementById("setTenantSuspendedMsg")?.value || "").trim(),
      whatsappTemplate: document.getElementById("setWhatsappTemplate")?.value || DEFAULT_WHATSAPP_TEMPLATE,
      discountRounding: document.getElementById("setDiscountRounding")?.value || "none",
      invoiceTotalRounding: document.getElementById("setInvoiceRounding")?.value || "none",
      tableCount,
      siteUrl: (document.getElementById("setSiteUrl")?.value || "").trim()
    },
    sound_config: {
      ...(settings?.sound_config || {}),
      enabled: document.getElementById("setSoundEnabled").checked,
      volume: Number(document.getElementById("setSoundVolume").value || 80)
    },
    invoice_config: {
      ...(settings?.invoice_config || {}),
      enablePrint: document.getElementById("setPrintEnabled").checked,
      showBarcode: document.getElementById("setShowBarcodeOnInv").checked,
      showQr: document.getElementById("setShowQrOnInv").checked,
      qrFormat: document.getElementById("setQrFormat").value
    },
    ui_config: {
      ...(settings?.ui_config || {}),
      enableLanguageSwitcher: document.getElementById("setEnableLangSwitch").checked,
      defaultCustomerLang: document.getElementById("setDefaultLang").value,
      myOrdersBtnPosition: document.getElementById("setMyOrdersPos")?.value || "beside_cart",
      showOrderStepper: document.getElementById("setShowOrderStepper").checked,
      showHubKpis: document.getElementById("setShowHubKpis")?.checked !== false,
      showScrollTopBtn: document.getElementById("setShowScrollTopBtn").checked,
      showQuickCatsFab: document.getElementById("setShowQuickCatsFab").checked,
      cartDisplayMode: document.getElementById("setCartDisplayMode")?.value || "invoice_table",
      tableLayouts: readTableLayoutsFromForm(),
      adminSettingsLayout: {
        cards: { ...(draftAdminLayout?.cards || {}) },
        items: { ...(draftAdminLayout?.items || {}) },
        customTabs: Array.isArray(draftAdminLayout?.customTabs) ? draftAdminLayout.customTabs.map(t => ({ ...t })) : []
      },
      adminCustomTitles: {
        cards: { ...(draftCustomTitles?.cards || {}) },
        items: { ...(draftCustomTitles?.items || {}) }
      },
      adminTemplateUpdatedAt: Date.now(),
      categoriesDisplayMode: document.getElementById("setCategoriesMode")?.value || "grid",
      showDiscountBadge: document.getElementById("setShowDiscountBadge")?.checked !== false,
      discountBadgeStyle: document.getElementById("setDiscountBadgeStyle")?.value || "ribbon",
      menuCardLayout: document.getElementById("setMenuCardLayout")?.value || "auto",
      cardDesktopCols: document.getElementById("setCardDesktopCols")?.value || "auto",
      cardShowDesc: document.getElementById("setCardShowDesc")?.checked !== false,
      uiSizing: readUiSizingFromForm(),
      showDevAboutModal: document.getElementById("setShowDevAbout") ? document.getElementById("setShowDevAbout").checked : (settings?.ui_config?.showDevAboutModal !== false),
      devInfo: readDevInfoFromForm()
    },
    backup_config: {
      ...(settings?.backup_config || {}),
      autoDailyEnabled: document.getElementById("setAutoDailyBackup")?.checked !== false,
      preferredPathLabel: (document.getElementById("setBackupPathLabel")?.value || "").trim()
    },
    custom_labels: readCustomLabelsFromForm()
  });
  const templateSnap = {
    updatedAt: Date.now(),
    layout: {
      cards: { ...(draftAdminLayout?.cards || {}) },
      items: { ...(draftAdminLayout?.items || {}) },
      customTabs: Array.isArray(draftAdminLayout?.customTabs) ? draftAdminLayout.customTabs.map(t => ({ ...t })) : []
    },
    titles: {
      cards: { ...(draftCustomTitles?.cards || {}) },
      items: { ...(draftCustomTitles?.items || {}) }
    }
  };
  try { localStorage.setItem(PLATFORM_ADMIN_TEMPLATE_KEY, JSON.stringify(templateSnap)); } catch (e) {}
  if (document.getElementById("setApplyLayoutAllTenants")?.checked !== false) {
    try {
      const allPlaces = await repoRef.places.list();
      for (const p of (allPlaces || [])) {
        if (!p?.id || p.id === place.id) continue;
        const otherSt = await repoRef.settings.get(p.id).catch(() => null);
        if (!otherSt) continue;
        await repoRef.settings.save({
          ...otherSt,
          ui_config: {
            ...(otherSt.ui_config || {}),
            adminSettingsLayout: templateSnap.layout,
            adminCustomTitles: templateSnap.titles,
            adminTemplateUpdatedAt: templateSnap.updatedAt
          }
        }).catch(() => {});
      }
    } catch (e) {}
  }
  const nextStockSourceMode = document.getElementById("setStockSourceMode")?.value === "external_pos_master"
    ? "external_pos_master"
    : "web_master";
  if ((place.stock_source_mode || "web_master") !== nextStockSourceMode) {
    await repoRef.places.save({ ...place, stock_source_mode: nextStockSourceMode });
  }
  await reloadAdminState(repoRef);
  clearDirtyState();
  toast("✅ تم حفظ جميع الإعدادات بنجاح!", "success");
  } catch (err) {
    logError({ page: "admin.html", action: "save_settings", message: err?.message || String(err), detail: err });
    toast("❌ تعذر حفظ الإعدادات: " + (err?.message || err), "error", 6500);
  }
}

async function saveRolePass(roleKey, inputId, minLen = 3) {
  const { place, roles } = adminStore.getState();
  if (!place) { toast("لم يتم تحميل بيانات المكان بعد.", "warning"); return; }
  if (repoRef?.mode === "supabase" && !isAuthSignedIn()) {
    toast("⚠️ سجّل الدخول عبر البريد الإلكتروني (Supabase Auth) أولاً لحفظ كلمات السر.", "warning", 6500);
    return;
  }
  const pw = (document.getElementById(inputId)?.value || "").trim();
  if (pw.length < minLen) { toast(`كلمة المرور يجب أن لا تقل عن ${minLen} أحرف.`, "error"); return; }
  try {
    const cred = await hashRolePassword(roleKey, pw);
    const existing = roles.find(r => r.role_key === roleKey);
    await repoRef.roles.save({ ...(existing || {}), place_id: place.id, ...cred, dev_hint: "" });
    if (["place_hub", "orders", "coupons", "zones", "stats", "tools", "special"].includes(roleKey)) {
      await repoRef.roles.setStaffPin?.(place.id, roleKey, pw);
    }
    await repoRef.audit?.log({ place_id: place.id, actor_role: "admin", actor_label: "لوحة التحكم", action: "role_password_change", target_type: "role", target_id: roleKey });
    await reloadAdminState(repoRef);
    toast(`✅ تم حفظ كلمة سر (${roleKey}) بأمان!`, "success");
  } catch (err) {
    logError({ page: "admin.html", action: `save_role_password:${roleKey}`, message: err?.message || String(err), detail: err });
    toast(`❌ تعذر حفظ كلمة سر (${roleKey}): ` + (err?.message || err), "error", 7000);
  }
}

export function initSettingsBackupTab(repo) {
  repoRef = repo;
  if (tabBound) return;
  tabBound = true;
  captureDefaultHomesOnce();

  // Live project-inventory.md generator button
  document.getElementById("genProjectInventoryBtn")?.addEventListener("click", async () => {
    try {
      const md = await generateLiveProjectInventory();
      downloadTextFile("project-inventory.md", md, "text/markdown;charset=utf-8");
      toast("📄 تم توليد وتنزيل project-inventory.md المحدّث بنجاح!", "success", 5000);
    } catch (err) {
      toast("❌ تعذر توليد الجرد: " + (err?.message || err), "error");
    }
  });

  // Per-store Desktop POS & Suspend controls (platform multi-client management lives in master.html)
  document.getElementById("genPosApiKeyBtn")?.addEventListener("click", () => {
    const inp = document.getElementById("setPosApiKey");
    if (inp) {
      inp.value = generatePosApiKey();
      dirtyFields.set("setPosApiKey", FIELD_LABELS.setPosApiKey);
      updateDirtyBar();
      toast("🎲 تم توليد مفتاح POS API جديد — اضغط «حفظ إعدادات POS والحالة».", "info");
    }
  });
  document.getElementById("savePosTenantCfgBtn")?.addEventListener("click", saveAllSettingsBundle);
  document.getElementById("bkDownloadTenantBtn")?.addEventListener("click", async () => {
    const place = adminStore.getState().place;
    if (!place) return;
    const snap = await buildFullSnapshot(repo, { reason: "tenant-backup", placeId: place.id });
    const json = JSON.stringify(snap, null, 2);
    const fname = `BederPOS_Tenant_${normalizePlaceSlug(place.slug || place.name_ar) || "place"}_${new Date().toISOString().slice(0, 10)}.json`;
    downloadTextFile(fname, json, "application/json;charset=utf-8");
    toast(`📦 تم تنزيل نسخة العميل «${place.name_ar}» (${Math.round(json.length / 1024)} KB)!`, "success");
  });

  // 8 Settings Sub-Tabs navigation
  document.querySelectorAll("[data-stab]").forEach(btn => {
    btn.addEventListener("click", () => switchSettingsSubtab(btn.dataset.stab, { clearSearch: true }));
  });

  // Global Search across ALL 8 Sub-Tabs
  document.getElementById("settingsSearchInput")?.addEventListener("input", (e) => {
    applySettingsGlobalSearch(e.target.value);
  });

  // Live Settings Layout Organizer controls (+ create custom empty tabs)
  document.getElementById("layoutOrgScope")?.addEventListener("change", renderLayoutOrganizer);
  document.getElementById("layoutOrgSearch")?.addEventListener("input", renderLayoutOrganizer);
  document.getElementById("saveLayoutOrgBtn")?.addEventListener("click", saveAllSettingsBundle);
  document.getElementById("addCustomTabBtn")?.addEventListener("click", () => {
    const icon = (document.getElementById("newCustomTabIcon")?.value || "").trim() || "✨";
    const name = (document.getElementById("newCustomTabName")?.value || "").trim();
    if (!name) { toast("أدخل اسم التبويب الجديد أولاً.", "error"); return; }
    const id = `custom_${Date.now().toString(36)}`;
    draftAdminLayout.customTabs = [...(draftAdminLayout.customTabs || []), { id, icon, name, label: `${icon} ${name}` }];
    document.getElementById("newCustomTabIcon").value = "";
    document.getElementById("newCustomTabName").value = "";
    syncCustomSubtabsDom();
    dirtyFields.set("adminSettingsLayout", "تنظيم أماكن الإعدادات");
    updateDirtyBar();
    renderLayoutOrganizer();
    toast(`✅ تم إنشاء تبويب «${icon} ${name}» — انقل إليه أي قسم أو أوبشن ثم اضغط «حفظ التوزيع».`, "success", 5500);
  });
  document.getElementById("resetLayoutOrgBtn")?.addEventListener("click", async () => {
    if (!confirm("هل تريد استعادة التوزيع الافتراضي لجميع الأقسام والأوبشنات (وحذف التبويبات المخصصة)؟")) return;
    draftAdminLayout = { cards: {}, items: {}, customTabs: [] };
    activeSettingsSubtab = "ui";
    syncCustomSubtabsDom();
    applyAdminSettingsLayout(draftAdminLayout);
    switchSettingsSubtab("ui");
    renderLayoutOrganizer();
    await saveAllSettingsBundle();
    toast("↺ تمت استعادة التوزيع الافتراضي للتبويبات.", "info");
  });

  // Inline Rename Section & Options modal
  document.getElementById("renameSectionCloseBtn")?.addEventListener("click", () => document.getElementById("renameSectionBackdrop")?.classList.remove("open"));
  document.getElementById("renameSectionBackdrop")?.addEventListener("click", e => {
    if (e.target.id === "renameSectionBackdrop") e.currentTarget.classList.remove("open");
  });
  document.getElementById("renameSectionSaveBtn")?.addEventListener("click", async () => {
    if (!activeRenameCardId) return;
    const newTitle = (document.getElementById("renameSectionInput")?.value || "").trim();
    const defTitle = defaultCardTitles.get(activeRenameCardId) || "";
    if (!newTitle || newTitle === defTitle) delete draftCustomTitles.cards[activeRenameCardId];
    else draftCustomTitles.cards[activeRenameCardId] = newTitle;
    document.querySelectorAll("[data-rn-opt]").forEach(inp => {
      const oid = inp.dataset.rnOpt;
      const val = inp.value.trim();
      const defT = defaultOptTexts.get(oid) || "";
      if (!val || val === defT) delete draftCustomTitles.items[oid];
      else draftCustomTitles.items[oid] = val;
    });
    applyAdminCustomTitles(draftCustomTitles);
    renderLayoutOrganizer();
    document.getElementById("renameSectionBackdrop")?.classList.remove("open");
    await saveAllSettingsBundle();
    toast("✅ تم حفظ المسميات الجديدة بنجاح!", "success");
  });
  document.getElementById("renameSectionResetBtn")?.addEventListener("click", async () => {
    if (!activeRenameCardId) return;
    delete draftCustomTitles.cards[activeRenameCardId];
    document.querySelectorAll("[data-rn-opt]").forEach(inp => delete draftCustomTitles.items[inp.dataset.rnOpt]);
    applyAdminCustomTitles(draftCustomTitles);
    renderLayoutOrganizer();
    document.getElementById("renameSectionBackdrop")?.classList.remove("open");
    await saveAllSettingsBundle();
    toast("↺ تمت استعادة المسميات الافتراضية لهذا القسم.", "info");
  });

  // Audit log filter & refresh
  document.getElementById("refreshAuditLogBtn")?.addEventListener("click", renderAuditLogsCard);
  document.getElementById("auditLogFilter")?.addEventListener("change", renderAuditLogsCard);

  // Delivery Zones independent password — unified in roles_credentials (with graceful pre-SQL fallback)
  document.getElementById("saveZonesRoleBtn")?.addEventListener("click", async () => {
    const { place, settings, roles } = adminStore.getState();
    const pw = (document.getElementById("pwZones")?.value || "").trim();
    if (!place) return;
    if (pw.length < 3) { toast("كلمة المرور يجب أن لا تقل عن 3 أحرف.", "error"); return; }
    const cred = await hashRolePassword("zones", pw);
    try {
      const existingZ = (roles || []).find(r => r.role_key === "zones");
      await repoRef.roles.save({ ...(existingZ || {}), place_id: place.id, ...cred, dev_hint: "" });
      const cleanRules = { ...(settings?.order_rules || {}) };
      delete cleanRules.zonesRoleCred;
      await repoRef.settings.save({ ...(settings || { place_id: place.id }), order_rules: cleanRules });
    } catch (sqlErr) {
      await repoRef.settings.save({
        ...(settings || { place_id: place.id }),
        order_rules: { ...(settings?.order_rules || {}), zonesRoleCred: { ...cred, dev_hint: "" } }
      });
    }
    await repoRef.roles.setStaffPin?.(place.id, "zones", pw);
    await repoRef.audit?.log({ place_id: place.id, actor_role: "admin", actor_label: "لوحة التحكم", action: "role_password_change", target_type: "role", target_id: "zones" });
    await reloadAdminState(repoRef);
    toast("✅ تم حفظ كلمة سر تبويب مناطق التوصيل بأمان!", "success");
  });

  // Password eye reveal/hide buttons (#28)
  document.querySelectorAll("[data-toggle-pw]").forEach(btn => {
    btn.addEventListener("click", () => {
      const inp = document.getElementById(btn.dataset.togglePw);
      if (!inp) return;
      const show = inp.type === "password";
      inp.type = show ? "text" : "password";
      btn.textContent = show ? "🙈" : "👁️";
    });
  });

  // Admin test sound button (#6)
  document.getElementById("testAdminSoundBtn")?.addEventListener("click", playAdminTestSound);

  // Track Dirty Changes inside Settings pane
  const pane = document.getElementById("pane-settings");
  const trackChange = (e) => {
    const el = e.target;
    if (!el || ["settingsSearchInput", "labelsSearchInput", "newZoneName", "newZoneFee", "newTagName", "newTagNameEn"].includes(el.id)) return;
    if (el.id && FIELD_LABELS[el.id]) {
      dirtyFields.set(el.id, FIELD_LABELS[el.id]);
      updateDirtyBar();
    } else if (el.dataset?.lblKey) {
      dirtyFields.set(`lbl:${el.dataset.lblKey}`, el.dataset.lblTitle || el.dataset.lblKey);
      updateDirtyBar();
    }
  };
  pane?.addEventListener("input", trackChange);
  pane?.addEventListener("change", trackChange);

  // Save buttons
  document.getElementById("saveOpsSettingsBtn")?.addEventListener("click", saveAllSettingsBundle);
  document.getElementById("saveSizingBtn")?.addEventListener("click", saveAllSettingsBundle);
  document.getElementById("resetSizingBtn")?.addEventListener("click", async () => {
    if (!confirm("هل تريد استعادة جميع أبعاد الأزرار وصورة الغلاف إلى الوضع الافتراضي التلقائي؟")) return;
    ["szItemW", "szItemH", "szCatDdW", "szCatDdH", "szCatFreeW", "szCatFreeH", "szWaW", "szWaH", "szBrowseCatsW", "szBrowseCatsH", "szTagsW", "szTagsH", "szMyOrdersW", "szMyOrdersH", "szClearCartW", "szClearCartH", "szOrderTypeW", "szOrderTypeH", "szLogoCoverW", "szLogoCoverH"].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.value = "";
    });
    await saveAllSettingsBundle();
    toast("↺ تمت استعادة الأبعاد الافتراضية.", "info");
  });
  document.getElementById("addTagBtn")?.addEventListener("click", async () => {
    const { place, settings } = adminStore.getState();
    if (!place) return;
    const name = (document.getElementById("newTagName")?.value || "").trim();
    let name_en = (document.getElementById("newTagNameEn")?.value || "").trim();
    if (!name) { toast("أدخل اسم الوسم بالعربية.", "error"); return; }
    if (!name_en && settings?.order_rules?.autoTranslateEn !== false) {
      name_en = await autoTranslateArabicToEnglish(name);
      const enEl = document.getElementById("newTagNameEn");
      if (enEl && name_en) enEl.value = name_en;
    }
    const cur = [...getEffectiveQuickFilters(settings)];
    const id = `tag_${Date.now().toString(36)}`;
    cur.push({ id, name, name_en });
    await repoRef.settings.save({ ...(settings || { place_id: place.id }), quick_filters: cur });
    document.getElementById("newTagName").value = "";
    document.getElementById("newTagNameEn").value = "";
    await reloadAdminState(repoRef);
    toast(`✅ تمت إضافة الوسم «${name}»${name_en ? ` (${name_en})` : ""}.`, "success");
  });

  document.getElementById("addPresetSizeBtn")?.addEventListener("click", async () => {
    const { place, settings } = adminStore.getState();
    if (!place) return;
    const val = (document.getElementById("newPresetSizeName")?.value || "").trim();
    if (!val) { toast("أدخل اسم الحجم أو المقاس الثابت.", "error"); return; }
    const cur = Array.isArray(settings?.order_rules?.presetSizes) && settings.order_rules.presetSizes.length
      ? [...settings.order_rules.presetSizes]
      : [...DEFAULT_PRESET_SIZES];
    if (cur.some(s => String(s).toLowerCase() === val.toLowerCase())) {
      toast("هذا المقاس موجود بالفعل.", "warning");
      return;
    }
    cur.push(val);
    await repoRef.settings.save({ ...(settings || { place_id: place.id }), order_rules: { ...(settings?.order_rules || {}), presetSizes: cur } });
    document.getElementById("newPresetSizeName").value = "";
    await reloadAdminState(repoRef);
    toast(`✅ تمت إضافة المقاس الثابت «${val}».`, "success");
  });
  document.getElementById("settingsDirtySaveBtn")?.addEventListener("click", saveAllSettingsBundle);
  document.getElementById("settingsDirtyDiscardBtn")?.addEventListener("click", () => {
    renderSettingsBackupTab();
    toast("تم تجاهل التعديلات غير المحفوظة.", "info");
  });

  // WhatsApp Template buttons
  document.getElementById("saveWaTplBtn")?.addEventListener("click", saveAllSettingsBundle);
  document.getElementById("resetWaTplBtn")?.addEventListener("click", () => {
    const ta = document.getElementById("setWhatsappTemplate");
    if (ta) {
      ta.value = DEFAULT_WHATSAPP_TEMPLATE;
      dirtyFields.set("setWhatsappTemplate", FIELD_LABELS.setWhatsappTemplate);
      updateDirtyBar();
    }
  });
  document.getElementById("resetBackInStockTplBtn")?.addEventListener("click", () => {
    const ta = document.getElementById("setBackInStockTemplate");
    if (ta) {
      ta.value = DEFAULT_BACK_IN_STOCK_TEMPLATE;
      dirtyFields.set("setBackInStockTemplate", FIELD_LABELS.setBackInStockTemplate);
      updateDirtyBar();
    }
  });
  document.querySelectorAll("[data-bis-var]").forEach(btn => {
    btn.addEventListener("click", () => {
      const ta = document.getElementById("setBackInStockTemplate");
      if (!ta) return;
      const v = btn.dataset.bisVar;
      const start = ta.selectionStart ?? ta.value.length;
      const end = ta.selectionEnd ?? ta.value.length;
      ta.value = ta.value.slice(0, start) + v + ta.value.slice(end);
      ta.focus();
      dirtyFields.set("setBackInStockTemplate", FIELD_LABELS.setBackInStockTemplate);
      updateDirtyBar();
    });
  });
  document.querySelectorAll("[data-wa-var]").forEach(btn => {
    btn.addEventListener("click", () => {
      const ta = document.getElementById("setWhatsappTemplate");
      if (!ta) return;
      const v = btn.dataset.waVar;
      const start = ta.selectionStart ?? ta.value.length;
      const end = ta.selectionEnd ?? ta.value.length;
      ta.value = ta.value.slice(0, start) + v + ta.value.slice(end);
      ta.focus();
      dirtyFields.set("setWhatsappTemplate", FIELD_LABELS.setWhatsappTemplate);
      updateDirtyBar();
    });
  });

  // Tables QR Generator + PDF Save (A4 print-to-PDF)
  const openPrintableQrSheet = (isPdfMode = false) => {
    renderTablesQrCards();
    const html = document.getElementById("tablesQrGridHost")?.innerHTML || "";
    const placeName = adminStore.getState().place?.name_ar || "BederPOS";
    const baseUrl = getEffectiveMenuBaseUrl();
    const w = window.open("", "_blank", "width=840,height=720");
    if (!w) { toast("اسمح بالنوافذ المنبثقة لحفظ/طباعة PDF.", "warning"); return; }
    w.document.write(`<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>QR الطاولات - ${esc(placeName)}</title><style>@page{size:A4;margin:12mm;}body{font-family:Arial,sans-serif;padding:10px;color:#111;}h2{text-align:center;margin:0 0 6px;}.sub{text-align:center;font-size:12px;color:#555;margin-bottom:14px;}.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:14px;}.qr-table-card{border:1.5px solid #222;border-radius:10px;padding:12px;text-align:center;page-break-inside:avoid;}.qr-table-card img{width:140px;height:140px;display:block;margin:6px auto;}</style></head><body><h2>🍽️ باركود QR الطاولات — ${esc(placeName)}</h2><div class="sub">${isPdfMode ? "اختر من نافذة الطباعة: Save as PDF (حفظ كملف PDF) — " : ""}${esc(baseUrl)}</div><div class="grid">${html}</div><script>setTimeout(()=>window.print(),600);<\/script></body></html>`);
    w.document.close();
  };
  document.getElementById("openStorePermanentQrBtn")?.addEventListener("click", () => {
    const place = adminStore.getState().place;
    const rawBase = (document.getElementById("setSiteUrl")?.value || "").trim() || PRODUCTION_MENU_DOMAIN;
    const built = buildPermanentStoreMenuUrl({ baseUrl: rawBase, slug: place?.slug || "" });
    if (built.isLocalhost) {
      toast("⚠️ الرابط الحالي محلي — ضع رابط الإنتاج (https://menu.bederpos.com) قبل الطباعة!", "warning", 6000);
    }
    const qr = buildStaticQrUrls(built.url, 1000);
    const html = buildPrintableStoreQrPosterHtml({
      placeName: place?.name_ar || "BederPOS",
      slug: place?.slug || "",
      menuUrl: built.url,
      qrImgUrl: qr.pngUrl
    });
    const w = window.open("", "_blank", "width=620,height=780");
    if (!w) { toast("اسمح بالنوافذ المنبثقة لطباعة بوستر QR.", "warning"); return; }
    w.document.open();
    w.document.write(html);
    w.document.close();
  });
  document.getElementById("genTablesQrBtn")?.addEventListener("click", renderTablesQrCards);
  document.getElementById("saveTablesPdfBtn")?.addEventListener("click", () => openPrintableQrSheet(true));
  document.getElementById("printTablesQrBtn")?.addEventListener("click", () => openPrintableQrSheet(false));

  // Save Developer / About BederPOS info
  document.getElementById("saveDevAboutBtn")?.addEventListener("click", saveAllSettingsBundle);

  // Labels manager
  document.getElementById("labelsSearchInput")?.addEventListener("input", renderLabelsEditor);
  document.getElementById("saveLabelsBtn")?.addEventListener("click", saveAllSettingsBundle);
  document.getElementById("resetLabelsBtn")?.addEventListener("click", async () => {
    const { place, settings } = adminStore.getState();
    if (!place || !confirm("هل تريد استعادة جميع المسميات إلى النص الافتراضي؟")) return;
    await repoRef.settings.save({ ...(settings || { place_id: place.id }), custom_labels: {} });
    await reloadAdminState(repoRef);
    toast("تمت استعادة المسميات الافتراضية.", "info");
  });

  // Custom sound upload to IndexedDB
  document.getElementById("setSoundFile")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const dataUrl = await readFileAsDataUrl(file);
    const place = adminStore.getState().place;
    await repoRef.media.save({ place_id: place.id, kind: "sound", path: "sounds/custom_alert", mime_type: file.type, size_bytes: file.size, storage_url: dataUrl });
    toast(`🔊 تم حفظ ملف الصوت "${file.name}" في IndexedDB.`, "success");
  });

  // RBAC role passwords
  document.querySelectorAll("[data-save-role]").forEach(btn => {
    btn.addEventListener("click", () => saveRolePass(btn.dataset.saveRole, btn.dataset.input, Number(btn.dataset.min || 3)));
  });

  // Delivery Zones
  document.getElementById("addZoneBtn")?.addEventListener("click", async () => {
    const place = adminStore.getState().place;
    const name = document.getElementById("newZoneName").value.trim();
    const fee = Math.max(0, Number(document.getElementById("newZoneFee").value || 0));
    if (!name) { toast("أدخل اسم المنطقة.", "error"); return; }
    await repoRef.deliveryZones.save({ place_id: place.id, name_ar: name, fee });
    document.getElementById("newZoneName").value = "";
    document.getElementById("newZoneFee").value = "";
    await reloadAdminState(repoRef);
    toast("✅ تمت إضافة منطقة التوصيل.", "success");
  });

  // Supabase cloud connection, live test, push & cloud-config.json download (with forbidden secret key guard!)
  document.getElementById("sbSaveBtn")?.addEventListener("click", () => {
    const supabaseUrl = normalizeSupabaseUrl(document.getElementById("sbUrlInput").value);
    const supabaseAnonKey = document.getElementById("sbKeyInput").value.trim();
    document.getElementById("sbUrlInput").value = supabaseUrl;
    if (!supabaseUrl || !supabaseAnonKey) {
      localStorage.removeItem(CLOUD_STORAGE_KEY);
      toast("تم الرجوع للوضع المحلي (IndexedDB) — أعد تحميل الصفحة.", "info");
      return;
    }
    const keyInfo = inspectSupabaseKey(supabaseAnonKey);
    if (keyInfo.forbidden) {
      toast(`⛔ ${keyInfo.reason}`, "error", 9000);
      setSyncBox(`⛔ ${esc(keyInfo.reason)}`, "var(--danger)");
      return;
    }
    localStorage.setItem(CLOUD_STORAGE_KEY, JSON.stringify({ supabaseUrl, supabaseAnonKey }));
    toast("✅ تم حفظ إعدادات Supabase — أعد تحميل الصفحة للتبديل إلى الوضع السحابي.", "success");
  });
  const setSyncBox = (html, color = "var(--text-secondary)") => {
    const box = document.getElementById("sbSyncStatusBox");
    if (!box) return;
    box.style.color = color;
    box.innerHTML = html;
  };

  document.getElementById("sbTestConnBtn")?.addEventListener("click", async () => {
    const supabaseUrl = normalizeSupabaseUrl(document.getElementById("sbUrlInput").value);
    const supabaseAnonKey = document.getElementById("sbKeyInput").value.trim();
    document.getElementById("sbUrlInput").value = supabaseUrl;
    if (!supabaseUrl || !supabaseAnonKey) { toast("أدخل رابط ومفتاح Supabase أولاً.", "error"); return; }
    const keyInfo = inspectSupabaseKey(supabaseAnonKey);
    if (keyInfo.forbidden) {
      toast(`⛔ ${keyInfo.reason}`, "error", 9000);
      setSyncBox(`⛔ ${esc(keyInfo.reason)}`, "var(--danger)");
      return;
    }
    setSyncBox("⏳ جاري فحص الاتصال بـ Supabase...", "var(--text-secondary)");
    try {
      const res = await fetch(`${supabaseUrl}/rest/v1/places?select=id,name_ar&limit=3`, {
        headers: buildSupabaseHeaders(supabaseAnonKey)
      });
      if (!res.ok) {
        const txt = await res.text().catch(() => "");
        if (txt.includes("42501") || txt.toLowerCase().includes("permission denied")) {
          throw new Error("صلاحيات الجداول غير مفعّلة في Supabase (42501). شغّل أمر GRANT من ملف supabase/schema.sql داخل SQL Editor.");
        }
        if (res.status === 401) {
          throw new Error(`مفتاح API غير صحيح (401). في Supabase ادخل إلى Project Settings → API Keys وانسخ مفتاح anon (Legacy JWT يبدأ بـ eyJ) أو Publishable key (يبدأ بـ sb_publishable_). ${txt}`);
        }
        throw new Error(`HTTP ${res.status}: ${txt || res.statusText}`);
      }
      const rows = await res.json();
      const msg = `✅ الاتصال ناجح! الجداول جاهزة (${Array.isArray(rows) ? rows.length : 0} مطعم مسجل).`;
      setSyncBox(esc(msg), "var(--success)");
      toast(msg, "success", 5500);
    } catch (err) {
      const em = err?.message || String(err);
      setSyncBox(`❌ ${esc(em)}`, "var(--danger)");
      toast("❌ " + em, "error", 7500);
    }
  });
  document.getElementById("migrateMediaToStorageBtn")?.addEventListener("click", async () => {
    const statusEl = document.getElementById("storageMigrationStatus");
    const setSt = (msg, col = "var(--text-secondary)") => {
      if (statusEl) { statusEl.textContent = msg; statusEl.style.color = col; }
    };
    if (repoRef?.mode !== "supabase" || !isAuthSignedIn()) {
      toast("⚠️ سجّل الدخول بحساب Supabase Auth في وضع السحابة أولاً لترحيل الصور إلى Storage.", "warning", 6500);
      setSt("يتطلب وضع Supabase + تسجيل الدخول عبر البريد الإلكتروني.", "var(--warning)");
      return;
    }
    const { place, categories, items } = adminStore.getState();
    const cfg = await resolveCloudConfig().catch(() => null);
    if (!cfg?.supabaseUrl || !cfg?.supabaseAnonKey) {
      toast("إعدادات Supabase غير مكتملة.", "error");
      return;
    }
    const stats = countInlineBase64Images({ place, categories, items });
    if (!stats.count) {
      setSt("👌 لا توجد صور Base64 تحتاج إلى ترحيل.", "var(--success)");
      toast("👌 جميع الصور الحالية مرفوعة بالفعل أو روابط خارجية.", "info");
      return;
    }
    const btn = document.getElementById("migrateMediaToStorageBtn");
    if (btn) btn.disabled = true;
    setSt(`⏳ جاري ترحيل ${stats.count} صورة (${Math.round(stats.totalBytes / 1024)} KB)...`);
    let migrated = 0;
    let savedBytes = 0;
    try {
      const tenantKey = place?.slug || place?.id || "default";
      if (place?.logo_url?.startsWith("data:image/")) {
        const r = await uploadImageToSupabaseStorage({ supabaseUrl: cfg.supabaseUrl, apiKey: cfg.supabaseAnonKey, tenantKey, folder: "logos", dataUrl: place.logo_url });
        if (r.ok && r.publicUrl) {
          savedBytes += place.logo_url.length;
          await repoRef.places.save({ ...place, logo_url: r.publicUrl, cover_url: "" });
          migrated++;
        }
      }
      for (const c of (categories || [])) {
        if (c?.image_url?.startsWith("data:image/")) {
          const r = await uploadImageToSupabaseStorage({ supabaseUrl: cfg.supabaseUrl, apiKey: cfg.supabaseAnonKey, tenantKey, folder: "categories", dataUrl: c.image_url });
          if (r.ok && r.publicUrl) {
            savedBytes += c.image_url.length;
            await repoRef.categories.save({ ...c, image_url: r.publicUrl });
            migrated++;
          }
        }
      }
      for (const it of (items || [])) {
        let nextMain = it.image_url;
        let nextGal = Array.isArray(it.gallery_urls) ? [...it.gallery_urls] : [];
        let changed = false;
        if (nextMain?.startsWith("data:image/")) {
          const r = await uploadImageToSupabaseStorage({ supabaseUrl: cfg.supabaseUrl, apiKey: cfg.supabaseAnonKey, tenantKey, folder: "items", dataUrl: nextMain });
          if (r.ok && r.publicUrl) {
            savedBytes += nextMain.length;
            nextMain = r.publicUrl;
            changed = true;
            migrated++;
          }
        }
        for (let gi = 0; gi < nextGal.length; gi++) {
          if (nextGal[gi]?.startsWith("data:image/")) {
            const r = await uploadImageToSupabaseStorage({ supabaseUrl: cfg.supabaseUrl, apiKey: cfg.supabaseAnonKey, tenantKey, folder: "items", dataUrl: nextGal[gi] });
            if (r.ok && r.publicUrl) {
              savedBytes += nextGal[gi].length;
              nextGal[gi] = r.publicUrl;
              changed = true;
              migrated++;
            }
          }
        }
        if (changed) {
          await repoRef.items.save({ ...it, image_url: nextMain, gallery_urls: nextGal });
        }
      }
      await reloadAdminState(repoRef);
      const msg = `✅ تم ترحيل ${migrated} / ${stats.count} صورة وتوفير ${Math.round(savedBytes / 1024)} KB من قاعدة البيانات!`;
      setSt(msg, "var(--success)");
      toast(msg, "success", 7000);
    } catch (err) {
      logError({ page: "admin.html", action: "migrate_media_storage", message: err?.message || String(err), detail: err });
      setSt(`❌ تعذر الترحيل: ${err?.message || err}`, "var(--danger)");
      toast("❌ تعذر الترحيل — تأكد من تشغيل ملف الترقية 2027_04_stage4_storage_colors_movements.sql أولاً.", "error", 7000);
    } finally {
      if (btn) btn.disabled = false;
    }
  });
  document.getElementById("sbDownloadCfgBtn")?.addEventListener("click", () => {
    const supabaseUrl = normalizeSupabaseUrl(document.getElementById("sbUrlInput").value);
    const supabaseAnonKey = document.getElementById("sbKeyInput").value.trim();
    document.getElementById("sbUrlInput").value = supabaseUrl;
    if (!supabaseUrl || !supabaseAnonKey) { toast("أدخل رابط ومفتاح Supabase أولاً قبل التنزيل.", "error"); return; }
    const keyInfo = inspectSupabaseKey(supabaseAnonKey);
    if (keyInfo.forbidden) {
      toast(`⛔ ${keyInfo.reason}`, "error", 9000);
      setSyncBox(`⛔ ${esc(keyInfo.reason)}`, "var(--danger)");
      return;
    }
    downloadTextFile("cloud-config.json", buildCloudConfigJson(supabaseUrl, supabaseAnonKey), "application/json;charset=utf-8");
    toast("📥 تم تنزيل cloud-config.json — ضعه في المجلد الرئيسي للمشروع على GitHub.", "success", 5500);
  });
  document.getElementById("sbPushBtn")?.addEventListener("click", async () => {
    const supabaseUrl = normalizeSupabaseUrl(document.getElementById("sbUrlInput").value);
    const supabaseAnonKey = document.getElementById("sbKeyInput").value.trim();
    document.getElementById("sbUrlInput").value = supabaseUrl;
    if (!supabaseUrl || !supabaseAnonKey) { toast("أدخل رابط ومفتاح Supabase أولاً.", "error"); return; }
    const btn = document.getElementById("sbPushBtn");
    if (btn) btn.disabled = true;
    setSyncBox("⏳ جاري قراءة قاعدة البيانات المحلية (IndexedDB) ورفعها إلى Supabase...", "var(--text-secondary)");
    try {
      // ALWAYS read from local browser IndexedDB as source of truth (never overwrite cloud with cloud!)
      const localRepo = createBederPOSDatabase({ mode: "local" });
      await localRepo.init();
      const snap = await buildFullSnapshot(localRepo, { reason: "cloud-sync" });
      const localPlaces = snap.tables.places?.length || 0;
      const localItems = snap.tables.items?.length || 0;
      if (localPlaces === 0 && localItems === 0) {
        const warnMsg = "⚠️ قاعدة البيانات المحلية (IndexedDB) فارغة في هذا المتصفح/الرابط. افتح http://127.0.0.1:8080/admin.html حيث توجد بياناتك المحلية ثم اضغط الرفع، أو استرجع ملف النسخة الاحتياطية JSON أولاً.";
        setSyncBox(esc(warnMsg), "var(--warning)");
        toast(warnMsg, "warning", 8000);
        return;
      }
      const cloudRepo = createBederPOSDatabase({ mode: "supabase", supabaseUrl, supabaseAnonKey });
      await cloudRepo.init();
      const res = await cloudRepo.adapter.importSnapshot(snap.tables);
      const keyTables = ["places", "categories", "items", "item_sizes", "delivery_zones", "settings", "coupons", "orders", "roles_credentials", "media_assets"];
      const summary = keyTables
        .map(t => `${t}: ${res?.synced?.[t] ?? (snap.tables[t]?.length || 0)}`)
        .join(" • ");
      const okMsg = `☁️ تم رفع ومزامنة البيانات المحلية (IndexedDB) إلى Supabase بنجاح!<br>${summary}`;
      setSyncBox(okMsg, "var(--success)");
      await reloadAdminState(repo);
      toast("☁️ تم رفع ومزامنة جميع البيانات المحلية إلى Supabase بنجاح!", "success", 6500);
    } catch (err) {
      const em = err?.message || String(err);
      setSyncBox(`❌ فشلت المزامنة: ${esc(em)}`, "var(--danger)");
      toast("فشلت المزامنة مع Supabase: " + em, "error", 7500);
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  // Hidden Visitor Counter Reset (#3)
  document.getElementById("resetVisitsBtn")?.addEventListener("click", async () => {
    const { place, settings } = adminStore.getState();
    if (!place || !confirm("هل تريد تصفير عدّاد الزيارات والأجهزة الفريدة؟")) return;
    await repoRef.settings.save({
      ...(settings || { place_id: place.id }),
      analytics: { totalVisits: 0, uniqueCount: 0, uniqueDeviceIds: [], dailyVisits: {}, lastVisitAt: "" }
    });
    await reloadAdminState(repoRef);
    toast("🔄 تم تصفير عدّاد الزيارات.", "info");
  });

  // Full backup export / Save As picker / Folder link / Auto daily run (#4)
  document.getElementById("bkSaveAsBtn")?.addEventListener("click", async () => {
    const snap = await buildFullSnapshot(repoRef, { reason: "admin-save-as" });
    const json = JSON.stringify(snap, null, 2);
    const fname = `BederPOS_2027_Backup_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.json`;
    const res = await saveBackupFileSmart({ filename: fname, jsonText: json, preferPicker: true });
    if (res.aborted) return;
    const place = adminStore.getState().place;
    if (place) await repoRef.backups.log({ place_id: place.id, filename: res.filename || fname, size_bytes: json.length, reason: "manual", stats: snap.stats });
    await renderBackupsHistoryAndFolder();
    toast(`✅ تم حفظ النسخة في: ${res.filename || fname} (${Math.round(json.length / 1024)} KB)`, "success");
  });
  document.getElementById("bkPickFolderBtn")?.addEventListener("click", async () => {
    if (typeof window.showDirectoryPicker !== "function") {
      toast("هذا المتصفح لا يدعم ربط المجلد المباشر. استخدم زر «Save As» أو التنزيل اليدوي.", "warning");
      return;
    }
    try {
      const dir = await window.showDirectoryPicker({ mode: "readwrite" });
      await saveBackupDirHandle(dir);
      await renderBackupsHistoryAndFolder();
      toast(`📁 تم ربط مجلد الحفظ التلقائي: ${dir.name}`, "success");
    } catch (err) {
      if (err?.name !== "AbortError") toast("تعذر ربط المجلد: " + err.message, "error");
    }
  });
  document.getElementById("bkClearFolderBtn")?.addEventListener("click", async () => {
    await clearBackupDirHandle();
    await renderBackupsHistoryAndFolder();
    toast("تم إلغاء ربط المجلد.", "info");
  });
  document.getElementById("bkRunAutoNowBtn")?.addEventListener("click", async () => {
    const { place, settings } = adminStore.getState();
    if (!place) return;
    const res = await runAutoDailyBackupIfDue(repoRef, place.id, settings, { force: true });
    await renderBackupsHistoryAndFolder();
    toast(`⚡ تم إنشاء نسخة تلقائية (${Math.round((res.sizeBytes || 0) / 1024)} KB)${res.wroteToFolder ? ` وحفظها في مجلد ${res.folderName}` : ""}.`, "success", 5500);
  });
  document.getElementById("bkDownloadFullBtn")?.addEventListener("click", async () => {
    const snap = await buildFullSnapshot(repoRef, { reason: "admin-manual-backup" });
    const json = JSON.stringify(snap, null, 2);
    const fname = `BederPOS_2027_Backup_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.json`;
    downloadTextFile(fname, json, "application/json;charset=utf-8");
    const place = adminStore.getState().place;
    if (place) await repoRef.backups.log({ place_id: place.id, filename: fname, size_bytes: json.length, reason: "manual", stats: snap.stats });
    await renderBackupsHistoryAndFolder();
    toast(`✅ تم تصدير النسخة الكاملة (${Math.round(json.length / 1024)} KB)!`, "success");
  });
  document.getElementById("bkRestoreInput")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const res = await restoreFullSnapshot(repoRef, parsed);
      const curPlace = adminStore.getState().place;
      if (curPlace) await repoRef.audit?.log({ place_id: curPlace.id, actor_role: "admin", actor_label: "لوحة التحكم", action: "backup_restore", target_type: "backup", target_id: parsed.scope || "full", details: { stats: res.restoredStats } });
      await reloadAdminState(repoRef);
      toast(`🎉 تمت استعادة النسخة (${res.scope === "tenant" ? "هذا العميل فقط" : "كاملة"}) بنجاح!`, "success");
    } catch (err) { toast("فشلت الاستعادة: " + (err?.message || err), "error"); }
  });
  document.getElementById("bkMigrateLegacyInput")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const legacy = parseLegacyConfigText(text);
      const currentPlace = adminStore.getState().place || null;
      const migrated = migrateLegacyConfigToV2027(legacy.config || legacy, {
        autoGenerateBarcodes: true,
        targetPlace: currentPlace
      });
      await repoRef.importSeedSnapshot(migrated);
      await reloadAdminState(repoRef);
      toast(`✅ تم ترحيل "${migrated.places[0].name_ar}" (${migrated.categories.length} قسم / ${migrated.items.length} صنف)!`, "success", 6000);
    } catch (err) {
      logError({ page: "admin.html", action: "migrate_legacy_config", message: err?.message || String(err), detail: err });
      toast("فشل ترحيل الملف القديم: " + (err?.message || err), "error", 6500);
    } finally {
      e.target.value = "";
    }
  });
}
