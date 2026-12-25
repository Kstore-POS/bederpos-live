/**
 * BederPOS 2027 — Safe Non-Destructive Migration Engine.
 * Converts legacy single-file config.js (e.g. Tegi B Elslamah v2.7–v7.2) to normalized 2027.1 tables.
 */
import { generateUuid, slugify } from "../core/id.js";
import { DB_SCHEMA_VERSION, TABLES } from "./schema.js";
import { generateUniqueBarcode } from "../domain/barcodes.js";

export function migrateLegacyConfigToV2027(legacyConfig, { autoGenerateBarcodes = false } = {}) {
  if (!legacyConfig || typeof legacyConfig !== "object") {
    throw new Error("Legacy config object is required for migration.");
  }
  const rest = legacyConfig.restaurant || {};
  const dev = legacyConfig.devSettings || {};
  const placeId = generateUuid();
  const slug = slugify(rest.imageFolder || rest.nameEn || rest.name, "restaurant");

  const place = {
    id: placeId,
    slug,
    name_ar: String(rest.name || "مطعم").trim(),
    name_en: String(rest.nameEn || "").trim(),
    tagline: String(rest.tagline || "").trim(),
    description: String(rest.description || "").trim(),
    business_domain: dev.activeDomainId || "restaurant",
    currency: String(rest.currency || "ج.م").trim(),
    currency_full: String(rest.currencyFull || "جنيه مصري").trim(),
    logo_url: rest.logo?.type === "image" ? String(rest.logo.imageUrl || "") : "",
    cover_url: dev.logoAsCover && rest.logo?.imageUrl ? String(rest.logo.imageUrl) : "",
    image_folder: String(rest.imageFolder || slug),
    announcement: rest.announcement || { enabled: true, openText: "", closedText: "" },
    schedule: rest.schedule || { displayHours: "", openHour: 11, closeHour: 1, isOvernight: true },
    contact: rest.contact || { whatsappOrderNumber: "", whatsappDisplay: "", facebookUrl: "", instagramUrl: "", phoneNumbers: [] },
    footer: rest.footer || { copyright: "", credits: "" }
  };

  const catIdMap = new Map();
  const categories = (Array.isArray(legacyConfig.categories) ? legacyConfig.categories : []).map((c, idx) => {
    const id = generateUuid();
    catIdMap.set(c.id, id);
    return {
      id,
      place_id: placeId,
      external_id: String(c.id || ""),
      pos_code: String(c.posCode || c.pos_code || ""),
      name_ar: String(c.name || "قسم").trim(),
      name_en: String(c.nameEn || "").trim(),
      icon: String(c.icon || "fa-solid fa-utensils"),
      image_url: String(c.image || "").trim(),
      sort_order: idx,
      is_active: true
    };
  });

  const usedBarcodes = new Set();
  const items = [];
  const item_sizes = [];
  const item_addons = [];

  (Array.isArray(legacyConfig.menuItems) ? legacyConfig.menuItems : []).forEach((it, idx) => {
    const itemId = generateUuid();
    const isWeight = it.pricingType === "weight";
    const hasSizes = !isWeight && Boolean(it.hasSizes) && Array.isArray(it.sizes) && it.sizes.length > 0;
    const pricingType = isWeight ? "weight" : (hasSizes ? "sizes" : "unit");
    let barcode = String(it.barcode || "").trim();
    if (barcode) usedBarcodes.add(barcode);
    else if (autoGenerateBarcodes) barcode = generateUniqueBarcode(usedBarcodes);

    items.push({
      id: itemId,
      place_id: placeId,
      category_id: catIdMap.get(it.category) || null,
      external_id: String(it.id || ""),
      name_ar: String(it.name || "").trim(),
      name_en: String(it.nameEn || "").trim(),
      is_manual_name_en: Boolean(it.isManualNameEn),
      description: String(it.description || "").trim(),
      pricing_type: pricingType,
      price: Number(isWeight ? (it.pricePerKg || it.price || 0) : (it.price || 0)),
      original_price: Number(it.originalPrice || 0),
      weight_unit: "kg",
      price_per_kg: isWeight ? Number(it.pricePerKg || it.price || 0) : 0,
      default_weight: isWeight ? Number(it.defaultWeight || 0.5) : 0.5,
      weight_step: isWeight ? Number(it.weightStep || 0.25) : 0.25,
      weight_presets: Array.isArray(it.weightPresets) && it.weightPresets.length ? it.weightPresets : [0.25, 0.5, 0.75, 1],
      barcode,
      pos_code: String(it.posCode || it.pos_code || ""),
      calories: Number(it.calories || 0),
      prep_time: String(it.prepTime || "").trim(),
      is_manual_prep_time: Boolean(it.isManualPrepTime),
      image_url: String(it.image || "").trim(),
      tags: Array.isArray(it.tags) ? [...it.tags] : [],
      is_available: it.isAvailable !== false,
      sort_order: idx
    });

    if (hasSizes) {
      it.sizes.forEach((sz, sIdx) => {
        item_sizes.push({
          id: generateUuid(),
          item_id: itemId,
          name_ar: String(sz.name || "").trim(),
          name_en: "",
          pos_code: String(sz.posCode || sz.pos_code || ""),
          barcode: String(sz.barcode || "").trim(),
          price: Number(sz.price || 0),
          original_price: Number(sz.originalPrice || 0),
          calories: Number(sz.calories || 0),
          sort_order: sIdx
        });
      });
    }

    if (Array.isArray(it.addons)) {
      it.addons.forEach(ad => {
        if (!ad || !ad.name) return;
        item_addons.push({
          id: generateUuid(),
          item_id: itemId,
          name_ar: String(ad.name).trim(),
          price: Math.max(0, Number(ad.price || 0)),
          is_active: true
        });
      });
    }
  });

  const delivery_zones = (Array.isArray(dev.deliveryZones) ? dev.deliveryZones : []).map((z, idx) => ({
    id: generateUuid(),
    place_id: placeId,
    name_ar: String(z.name || "").trim(),
    fee: Math.max(0, Number(z.fee || 0)),
    is_active: true,
    sort_order: idx
  }));

  const coupons = (Array.isArray(dev.coupons) ? dev.coupons : []).map(c => ({
    id: generateUuid(),
    place_id: placeId,
    code: String(c.code || "").trim().toUpperCase(),
    type: ["percent", "fixed", "free_delivery"].includes(c.type) ? c.type : "percent",
    value: Math.max(0, Number(c.value || 0)),
    min_order: Math.max(0, Number(c.minOrder || 0)),
    display_format: ["text", "qr", "barcode"].includes(c.displayFormat) ? c.displayFormat : "text",
    expires_at: c.expiry || null,
    is_active: c.active !== false,
    usage_count: 0,
    created_at: c.createdAt || new Date().toISOString()
  })).filter(c => c.code);

  const settings = {
    place_id: placeId,
    schema_version: DB_SCHEMA_VERSION,
    theme: legacyConfig.theme || {},
    ui_config: {
      logoAsCover: Boolean(dev.logoAsCover),
      logoCoverWidth: dev.logoCoverWidth || "100%",
      logoCoverHeightPx: Number(dev.logoCoverHeightPx || 180),
      showDevLogo: Boolean(dev.showDevLogo),
      devLogoUrl: dev.devLogoUrl || "",
      cartBtnFixedBar: Boolean(dev.cartBtnFixedBar),
      cartBtnDraggable: Boolean(dev.cartBtnDraggable),
      uiLayout: dev.uiLayout || {},
      enableLanguageSwitcher: dev.enableLanguageSwitcher !== false,
      defaultCustomerLang: dev.defaultCustomerLang || "ar"
    },
    order_rules: {
      enableDelivery: dev.enableDelivery !== false,
      enablePickup: dev.enablePickup !== false,
      enableDineIn: dev.enableDineIn !== false,
      requireCustomerName: Boolean(dev.requireCustomerName),
      requireAddress: dev.requireAddress !== false,
      requireDeliveryZone: dev.requireDeliveryZone !== false,
      enableDeliveryZones: Boolean(dev.enableDeliveryZones),
      autoClearCartOnOrder: dev.autoClearCartOnOrder !== false,
      enableInvoiceSequence: dev.enableInvoiceSequence !== false,
      showMyOrdersBtn: dev.showMyOrdersBtn !== false,
      showInvoiceNote: dev.showInvoiceNote !== false,
      showCaptainSummaryBtn: dev.showCaptainSummaryBtn !== false,
      lockOrdersTabWithPass: Boolean(dev.lockOrdersTabWithPass),
      showCouponsTabInPlaceHub: dev.showCouponsTabInPlaceHub !== false,
      tableCount: Number(dev.tableCount || 10),
      dineInServicePct: Number(dev.dineInServicePct || 0),
      siteUrl: dev.siteUrl || ""
    },
    sound_config: {
      enabled: dev.enableOrderSoundAlert !== false,
      preset: dev.orderSoundPreset || "chime",
      volume: Number(dev.orderSoundVolume ?? 80),
      customUrl: dev.orderSoundCustomUrl || ""
    },
    invoice_config: {
      enablePrint: dev.enablePrintInvoice !== false,
      showBarcode: dev.showBarcodeOnInvoice !== false,
      showQr: dev.showQrOnInvoice !== false,
      qrFormat: dev.invoiceQrFormat || "json",
      footerText: dev.invoiceFooterText || ""
    },
    payment_methods: Array.isArray(legacyConfig.paymentMethods) ? legacyConfig.paymentMethods : [],
    quick_filters: Array.isArray(legacyConfig.quickFilters) ? legacyConfig.quickFilters : [],
    custom_labels: dev.customLabels || {}
  };

  return {
    schema_version: DB_SCHEMA_VERSION,
    [TABLES.PLACES]: [place],
    [TABLES.CATEGORIES]: categories,
    [TABLES.ITEMS]: items,
    [TABLES.ITEM_SIZES]: item_sizes,
    [TABLES.ITEM_ADDONS]: item_addons,
    [TABLES.DELIVERY_ZONES]: delivery_zones,
    [TABLES.COUPONS]: coupons,
    [TABLES.ORDERS]: [],
    [TABLES.ORDER_ITEMS]: [],
    [TABLES.SETTINGS]: [settings],
    [TABLES.MEDIA_ASSETS]: [],
    [TABLES.ROLES_CREDENTIALS]: [],
    [TABLES.BACKUPS_LOG]: []
  };
}
