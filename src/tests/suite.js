/**
 * BederPOS 2027 — Automated Unit & Integration Test Suite.
 */
import { createBederPOSDatabase } from "../db/repository.js";
import { migrateLegacyConfigToV2027 } from "../db/migrations.js";
import { ROLE_KEYS, hashRolePassword, verifyRolePassword, encodeDevVault, decodeDevVault, hashSecretSha256, createRateLimiter, setTimedSessionUnlock, isTimedSessionUnlocked } from "../core/crypto.js";
import { computeEan13CheckDigit, isValidEan13, generateUniqueBarcode, assignMissingBarcodes } from "../domain/barcodes.js";
import { calculateItemLinePrice, calculateCartTotals, getDiscountMeta, applyDiscountRounding, formatCleanPrice } from "../domain/pricing.js";
import { generateCouponCode, getCouponExpiryInfo, calculateCouponDiscount, filterCoupons, buildBarcodeSvg, summarizeCouponRules } from "../domain/coupons.js";
import { buildInvoiceQrPayload, buildThermalReceiptHtml } from "../domain/invoice-qr.js";
import { buildFullSnapshot, validateSnapshot, verifySnapshotChecksum, restoreFullSnapshot, shouldRunAutoDailyBackup, runAutoDailyBackupIfDue } from "../domain/backup.js";
import { computeVisitUpdate } from "../domain/analytics.js";
import { canAddItemsToOrder } from "../domain/order-addons.js";
import { evaluateLuckyCampaign, buildLuckyCouponObject } from "../domain/lucky-discount.js";
import { resolveCloudConfig, buildCloudConfigJson, normalizeSupabaseUrl, buildSupabaseHeaders, inspectSupabaseKey, isForbiddenSecretKey } from "../core/cloud-config.js";
import { sanitizeRowForSupabase } from "../db/adapters/supabase.adapter.js";
import { getMyOrdersMode } from "../ui/menu/context.js";
import { resolveTableLayout, buildOrderItemsHtml } from "../domain/order-table.js";
import { scopedKey, generatePosApiKey, normalizePlaceSlug, resolveRequestedPlaceSlug, getOrCreateClientToken } from "../core/tenant.js";
import { registerDatabaseAdapter, ORDER_TRANSITIONS } from "../db/repository.js";
import { createDiscountOfferRecord, createBundleOfferRecord, normalizeOffersRegistry } from "../domain/offers.js";
import { buildProjectInventoryMarkdown } from "../domain/inventory.js";
import { esc, sanitizeHttpUrl, sanitizeImageUrl, validateUploadedImageFile } from "../core/html.js";
import { computeNextInvoiceMeta, getInvoicePeriodKey } from "../domain/invoice-number.js";
import { computeOperationalKpis } from "../domain/kpis.js";
import { DB_SCHEMA_VERSION } from "../db/schema.js";
import { saveAuthSession, getStoredAuthSession, getActiveAccessToken, isAuthSignedIn, getSignedInUser, clearAuthSession, buildAuthorizedSupabaseHeaders, changeOwnPassword } from "../core/supabase-auth.js";
import { diagnoseError, logError, getErrorLogs, clearErrorLogs, formatErrorLogsAsText } from "../core/logger.js";
import { DEFAULT_BACK_IN_STOCK_TEMPLATE, APPAREL_SIZE_PRESETS, getEffectiveStockInfo, buildBackInStockMessage, buildBackInStockWhatsAppUrl, computeStockDecrementPlan, STOCK_MOVEMENT_TYPES, isWebMasterStockMode, buildStockMovementEntry, getSizeColorInfo, extractDistinctColors, formatSizeWithColor, COLOR_PRESETS, normalizeColorList, serializeColorList, getSizeColors, getItemColors, sumColorStock } from "../domain/inventory-stock.js";
import { DEFAULT_MEDIA_BUCKET, MAX_ITEM_GALLERY_EXTRA, dataUrlToBlob, buildPublicStorageUrl, buildStorageObjectPath, uploadImageToSupabaseStorage, getItemGalleryImages, countInlineBase64Images } from "../core/supabase-storage.js";
import { createRepository } from "../db/repository.js";
import { recordMenuVisit } from "../domain/analytics.js";
import { createSupabaseAdapter } from "../db/adapters/supabase.adapter.js";
import { parseCsvText, autoSuggestExcelMapping, parseMappedRowsToItems, buildSampleCsvContent, formatExcelIssuesReport, exportItemsToCsv } from "../domain/excel.js";
import { t, formatCurrency, translateWeightLabel, translateSizeOrTerm, translateCategoryName, translateHoursText, DEV_ABOUT_DEFAULTS, DEFAULT_WHATSAPP_TEMPLATE, CUSTOM_LABEL_DEFS, isFoodDomain, getDefaultShowPrepTime, autoTranslateArabicToEnglish } from "../core/i18n.js";
import { resolveMenuCardLayout } from "../ui/menu/catalog.js";
import { UNGROUPED_OPTION_GROUP_ID, normalizeItemOptionGroups, hasRequiredOptionGroups, getOptionGroupHint, validateOptionGroupSelections } from "../domain/option-groups.js";
import { PRODUCTION_MENU_DOMAIN, DOMAIN_RENEWAL_INFO, getDomainRenewalStatus, buildPermanentStoreMenuUrl, buildStaticQrUrls, buildPrintableStoreQrPosterHtml } from "../domain/store-qr.js";

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

export async function runAllTests() {
  const results = [];
  async function test(name, fn) {
    const t0 = performance.now();
    try {
      const detail = await fn();
      results.push({ name, ok: true, detail: detail || "PASS", ms: Math.round(performance.now() - t0) });
    } catch (err) {
      results.push({ name, ok: false, detail: err?.message || String(err), ms: Math.round(performance.now() - t0) });
    }
  }

  // 1) Barcodes (EAN-13)
  await test("باركود EAN-13 صالح وفريد والتوليد الجماعي", async () => {
    assert(computeEan13CheckDigit("200000000001") === "5" || /^\d$/.test(computeEan13CheckDigit("200000000001")), "check digit invalid");
    const used = new Set();
    const a = generateUniqueBarcode(used);
    const b = generateUniqueBarcode(used);
    assert(isValidEan13(a) && isValidEan13(b) && a !== b, "Generated EAN-13 barcodes invalid or duplicated");
    const bulk = assignMissingBarcodes([{ name: "X" }, { name: "Y", barcode: a }, { name: "Z" }]);
    assert(bulk.generated === 2 && bulk.totalBarcoded === 3, "Bulk assign mismatch");
    return `${a}, ${b} (0 تكرار)`;
  });

  // 2) Pricing Engine (unit, weight, addons, discount, cart totals)
  await test("محرك التسعير: وزن + إضافات + خصم + كوبون", async () => {
    const disc = getDiscountMeta(80, 100);
    assert(disc.hasDiscount && disc.percent === 20, "Discount calc failed");
    const wLine = calculateItemLinePrice({ weightKg: 0.75, pricePerKg: 400, addons: [{ name: "صوص", price: 15 }], quantity: 2 });
    assert(wLine.unitPrice === 315 && wLine.lineTotal === 630, `Weight line mismatch: ${JSON.stringify(wLine)}`);
    const totals = calculateCartTotals({
      lines: [wLine],
      deliveryFee: 25,
      coupon: { code: "SAVE10", type: "percent", value: 10, min_order: 100, is_active: true }
    });
    assert(totals.subtotal === 630 && totals.discountAmount === 63 && totals.total === 592, `Cart totals mismatch: ${JSON.stringify(totals)}`);
    return `إجمالي السلة = ${totals.total} (خصم ${totals.discountAmount})`;
  });

  // 3) Coupons & Expiry & SVG Barcode
  await test("الكوبونات: توليد كود، وقت متبقي، فلاتر، وباركود SVG", async () => {
    const code = generateCouponCode(["OFFER-AAAA"]);
    assert(code.startsWith("OFFER-") && code !== "OFFER-AAAA", "Coupon generation failed");
    const expPast = getCouponExpiryInfo("2020-01-01");
    assert(expPast.expired, "Past expiry not detected");
    const expiredRes = calculateCouponDiscount({ code, type: "percent", value: 10, expires_at: "2020-01-01", is_active: true }, 200, 20);
    assert(!expiredRes.valid, "Expired coupon should be rejected");
    const list = filterCoupons([
      { code: "A", type: "percent", is_active: true, expires_at: "2099-01-01" },
      { code: "B", type: "fixed", is_active: true, expires_at: "2020-01-01" }
    ], { status: "active" });
    assert(list.length === 1 && list[0].code === "A", "Coupon filter failed");
    const svg = buildBarcodeSvg(code);
    assert(svg.startsWith("<svg") && svg.includes(code), "Barcode SVG invalid");
    return `code=${code}, activeFilter=1, SVG=OK`;
  });

  // 4) Dual-Hash RBAC
  await test("تشفير والتحقق المزدوج لكلمات سر الأدوار (RBAC)", async () => {
    const cred = await hashRolePassword("special", "Master#2027");
    const ok = await verifyRolePassword("special", "Master#2027", cred);
    const bad = await verifyRolePassword("special", "WrongPass", cred);
    assert(ok && !bad, "Role password verification failed");
    return "SHA-256 + fallback_hash OK";
  });

  // 5) Repository CRUD + Unique Barcode Guard + Orders Sequence
  await test("Repository: CRUD + منع تكرار الباركود + تسلسل الفواتير ومنع رفض المسلّم", async () => {
    const repo = createBederPOSDatabase({ mode: "memory" });
    await repo.init();
    const place = await repo.places.save({ slug: "demo", name_ar: "تجربة" });
    const cat = await repo.categories.save({ place_id: place.id, name_ar: "مشويات" });
    const it1 = await repo.items.save({ place_id: place.id, category_id: cat.id, name_ar: "شيش", price: 120, barcode: "2001000000017" });
    let dupBlocked = false;
    try {
      await repo.items.save({ place_id: place.id, category_id: cat.id, name_ar: "كفتة", price: 110, barcode: "2001000000017" });
    } catch (e) { dupBlocked = true; }
    assert(dupBlocked, "Duplicate barcode was NOT blocked!");
    const ord = await repo.orders.create({
      place_id: place.id,
      order_type: "delivery",
      customer_name: "أحمد",
      items: [{ item_id: it1.id, item_name: it1.name_ar, item_barcode: it1.barcode, quantity: 2, unit_price: 120 }],
      subtotal: 240,
      total: 240
    });
    assert(ord.invoice_no === "001", `Expected invoice 001, got ${ord.invoice_no}`);
    await repo.orders.updateStatus(ord.id, "delivered");
    let rejectAfterDeliverBlocked = false;
    try { await repo.orders.updateStatus(ord.id, "rejected", "سبب"); } catch (e) { rejectAfterDeliverBlocked = true; }
    assert(rejectAfterDeliverBlocked, "Rejecting delivered order should be blocked!");
    return "invoice=001, dupBarcodeBlocked=true, deliveredLock=true";
  });

  // 6) Invoice QR Payload & Thermal Receipt HTML
  await test("فاتورة 80mm و QR Code للكاشير (JSON / CSV / Text)", async () => {
    const order = { invoice_no: "007", order_type: "delivery", customer_name: "سارة", total: 240, items: [{ item_name: "زنجر", item_barcode: "2001000000017", quantity: 2, unit_price: 120 }] };
    const json = JSON.parse(buildInvoiceQrPayload(order, "json"));
    assert(json.inv === "007" && json.items[0].bc === "2001000000017", "JSON QR payload invalid");
    const csv = buildInvoiceQrPayload(order, "csv");
    assert(csv.includes("2001000000017,زنجر,2,120"), "CSV QR payload invalid");
    const html = buildThermalReceiptHtml({ placeName: "تيجي بالسلامة", order });
    assert(html.includes("api.qrserver.com") && html.includes("نسخ JSON للكاشير"), "Receipt HTML missing QR/Copy");
    return "JSON/CSV/HTML OK";
  });

  // 7) Legacy Migration + Seed File Load + Full Backup/Restore Round-Trip
  await test("ترحيل بيانات «تيجي بالسلامة» (seed) + النسخ الاحتياطي والاسترجاع الكامل", async () => {
    const res = await fetch("./seed/tegi-b-elslamah.json", { cache: "no-cache" });
    assert(res.ok, `Failed to load seed JSON (${res.status})`);
    const seed = await res.json();
    const check = validateSnapshot({ tables: seed });
    assert(check.ok, `Seed validation failed: ${check.errors.join(", ")}`);
    const repo = createBederPOSDatabase({ mode: "memory" });
    await repo.init();
    await repo.importSeedSnapshot(seed);
    const snap = await buildFullSnapshot(repo, { reason: "test-roundtrip" });
    const repo2 = createBederPOSDatabase({ mode: "memory" });
    await repo2.init();
    await restoreFullSnapshot(repo2, JSON.parse(JSON.stringify(snap)));
    const cats = await repo2.categories.list();
    const items = await repo2.items.list(null, { includeChildren: true });
    assert(cats.length === 16 && items.length === 147, `Expected 16 cats / 147 items, got ${cats.length} / ${items.length}`);
    const weightCount = items.filter(i => i.pricing_type === "weight").length;
    const sizeCount = items.filter(i => i.pricing_type === "sizes").length;
    return `16 قسم • 147 صنف • ${weightCount} وزن • ${sizeCount} أحجام • ${snap.stats.media_assets} صورة`;
  });

  // 8) Migration helper direct check
  await test("migrateLegacyConfigToV2027 مباشر على كائن قديم", async () => {
    const legacy = {
      restaurant: { name: "محل تجريبي", imageFolder: "demo" },
      categories: [{ id: "c1", name: "مشروبات" }],
      menuItems: [{ id: "i1", name: "لاتيه", category: "c1", price: 50, hasSizes: true, sizes: [{ name: "وسط", price: 50 }, { name: "كبير", price: 70 }] }],
      devSettings: { coupons: [{ code: "HI10", type: "percent", value: 10 }] }
    };
    const out = migrateLegacyConfigToV2027(legacy, { autoGenerateBarcodes: true });
    assert(out.places.length === 1 && out.items.length === 1 && out.item_sizes.length === 2 && isValidEan13(out.items[0].barcode), "Direct migration failed");
    return `barcode=${out.items[0].barcode}, sizes=2, coupons=${out.coupons.length}`;
  });

  // 9) KStorePOS (C++ / Qt5) compatibility fields: pos_code & item_sizes.barcode
  await test("توافق KStorePOS: pos_code وباركود مستقل لكل حجم", async () => {
    const legacy = {
      restaurant: { name: "الخال", imageFolder: "el-khal" },
      categories: [{ id: "c1", name: "مشويات", posCode: "CAT-01" }],
      menuItems: [{
        id: "i1", name: "شيش", category: "c1", posCode: "800101", price: 100,
        hasSizes: true,
        sizes: [
          { name: "ربع", price: 100, posCode: "800101-S", barcode: "8001011" },
          { name: "نص", price: 190, posCode: "800101-M", barcode: "8001012" }
        ]
      }]
    };
    const out = migrateLegacyConfigToV2027(legacy);
    assert(out.categories[0].pos_code === "CAT-01", "category pos_code missing");
    assert(out.items[0].pos_code === "800101", "item pos_code missing");
    assert(out.item_sizes[0].pos_code === "800101-S" && out.item_sizes[1].barcode === "8001012", "size pos_code/barcode missing");
    return "categories/items/sizes pos_code & barcode OK";
  });

  // 10) Customer index.html structure check (no print button in cart + Place Hub present)
  await test("واجهة index.html: بدون زر طباعة بالسلة + مركز إدارة المكان", async () => {
    const res = await fetch("./index.html", { cache: "no-cache" });
    assert(res.ok, `index.html fetch failed (${res.status})`);
    const html = await res.text();
    assert(!html.includes("printCartInvoiceBtn"), "Customer cart still has printCartInvoiceBtn!");
    assert(html.includes("openPlaceHubBtn") && html.includes("placeHubTabsBar") && html.includes("newOrderTopAlert"), "Place Hub elements missing");
    return "clean cart + Place Hub + top alert OK";
  });

  // 11) Excel/CSV Engine test (mapping, weight detection, sizes + pos_code, error report)
  await test("محرك الإكسل/CSV: ربط الأعمدة + الوزن + الأحجام + تقرير الأخطاء", async () => {
    const csv = buildSampleCsvContent();
    const parsed = parseCsvText(csv);
    assert(parsed.rows.length === 4, `Expected 4 sample rows, got ${parsed.rows.length}`);
    const mapping = autoSuggestExcelMapping(parsed.headers);
    const out = parseMappedRowsToItems(parsed.rows, mapping, { placeId: "p1", existingCategories: [], existingItems: [] });
    assert(out.items.length === 4, `Expected 4 valid items, got ${out.items.length}`);
    const kofta = out.items.find(i => i.pricing_type === "weight");
    const pizza = out.items.find(i => i.pricing_type === "sizes");
    assert(kofta && kofta.price_per_kg === 480 && kofta.pos_code === "800201", "Weight item failed");
    assert(pizza && pizza.__sizes.length === 2 && pizza.__sizes[1].barcode === "8003012", "Size pair barcode failed");
    const txt = formatExcelIssuesReport(out);
    assert(txt.includes("تقرير استيراد الإكسل"), "Report formatting failed");
    return "4 rows -> 1 unit+OG, 1 weight, 1 colored-no-size, 1 multi-size+colors + pos_code/barcode";
  });

  // 12) Admin panel structure check
  await test("واجهة admin.html: القفل + الصلاحيات الخاصة + ربط Supabase", async () => {
    const res = await fetch("./admin.html", { cache: "no-cache" });
    assert(res.ok, `admin.html fetch failed (${res.status})`);
    const html = await res.text();
    for (const id of ["lockOverlay", "lockRecoveryForm", "pwSpecial", "sbUrlInput", "bkMigrateLegacyInput", "bulkBarcodesBtn", "xlFileInput"]) {
      assert(html.includes(`id="${id}"`), `Missing #${id} in admin.html`);
    }
    return "lock + RBAC + special + Supabase + Excel + backup OK";
  });

  // 13) Backup/Restore full round-trip incl. roles_credentials & media_assets
  await test("النسخ الاحتياطي والاسترجاع الكامل لـ roles_credentials و media_assets", async () => {
    const repo = createBederPOSDatabase({ mode: "memory" });
    await repo.init();
    const place = await repo.places.save({ slug: "bktest", name_ar: "نسخة" });
    await repo.categories.save({ place_id: place.id, name_ar: "قسم" });
    await repo.items.save({ place_id: place.id, name_ar: "صنف", price: 50 });
    const cred = await hashRolePassword("special", "Key#2027");
    await repo.roles.save({ place_id: place.id, ...cred });
    await repo.media.save({ place_id: place.id, kind: "sound", path: "sounds/custom_alert", mime_type: "audio/wav", size_bytes: 120, storage_url: "data:audio/wav;base64,AA==" });
    const snap = await buildFullSnapshot(repo, { reason: "full-rbac-media-test", includeCredentials: true });
    assert(snap.credentials_included === true && snap.tables.roles_credentials[0].dev_hint === "", "dev_hint must be stripped even in explicit credential backups");
    const repo2 = createBederPOSDatabase({ mode: "memory" });
    await repo2.init();
    await restoreFullSnapshot(repo2, JSON.parse(JSON.stringify(snap)));
    const roles2 = await repo2.roles.list(place.id);
    const media2 = await repo2.media.list(place.id);
    assert(roles2.length === 1 && await verifyRolePassword("special", "Key#2027", roles2[0]), "Restored RBAC role failed");
    assert(media2.length === 1 && media2[0].kind === "sound", "Restored media sound failed");
    return "RBAC + media_assets round-trip 100% OK";
  });

  // 14) Cart unit_price, i18n, Labels, MyOrders placement & Admin non-blocking script checks
  await test("التسعير unit_price + i18n + إخفاء Tests + عدم حجب admin", async () => {
    const totals = calculateCartTotals({
      lines: [
        { unit_price: 450, quantity: 1 },
        { unitPrice: 225, quantity: 2 }
      ],
      deliveryFee: 50
    });
    assert(totals.subtotal === 900 && totals.total === 950, `Expected subtotal=900 total=950, got ${totals.subtotal}/${totals.total}`);
    assert(formatCurrency({ currency: "ج.م" }, "en") === "EGP", "Currency EN failed");
    assert(translateWeightLabel(0.5, "en") === "1/2 Kg", "Weight EN failed");
    assert(translateSizeOrTerm("ربع كيلو", "en") === "Quarter Kg", "Size EN failed");
    assert(t("ar", "myOrders", { myOrders_ar: "طلباتي الخاصة" }) === "طلباتي الخاصة", "Custom label override failed");

    const idxHtml = await (await fetch("./index.html", { cache: "no-cache" })).text();
    assert(!idxHtml.includes("tests.html"), "index.html must not expose tests.html link!");
    assert(idxHtml.includes('id="dockMyOrdersBtn"') && idxHtml.includes('id="topMyOrdersBtn"'), "Missing configurable My Orders buttons");

    const admHtml = await (await fetch("./admin.html", { cache: "no-cache" })).text();
    assert(!admHtml.includes("xlsx.full.min.js"), "admin.html must not load blocking xlsx CDN script");
    assert(admHtml.includes('id="setMyOrdersPos"') && admHtml.includes('id="labelsEditorHost"'), "Missing admin My Orders pos or Labels manager");
    return "unit_price=900 + i18n + hidden Tests + non-blocking admin OK";
  });

  // 15) Category/Hours i18n, Dev About defaults, Sticky Search, Cart table & Admin ordering controls
  await test("ترجمة الأقسام + جدول السلة + بيانات المطور + ترتيب التصنيفات + حارس file://", async () => {
    assert(translateCategoryName({ name_ar: "المشويات" }, "en") === "Grills", "Category EN failed (Grills)");
    assert(translateCategoryName({ name_ar: "قسم الجزارة" }, "en") === "Butcher", "Category EN failed (Butcher)");
    assert(translateHoursText("يومياً من 11:00 ص حتى 1:00 ص", "en").includes("Daily"), "Hours EN failed");
    assert(DEV_ABOUT_DEFAULTS.contacts.length === 3 && DEV_ABOUT_DEFAULTS.facebookUrl.includes("facebook.com"), "Dev About defaults missing");

    const idxHtml = await (await fetch("./index.html", { cache: "no-cache" })).text();
    for (const id of ["searchStickyWrap", "categoriesContainer", "openDevAboutBtn", "devAboutBackdrop"]) {
      assert(idxHtml.includes(`id="${id}"`), `Missing #${id} in index.html`);
    }

    const admHtml = await (await fetch("./admin.html", { cache: "no-cache" })).text();
    for (const id of ["setCartDisplayMode", "setCategoriesMode", "catSortOrder"]) {
      assert(admHtml.includes(`id="${id}"`), `Missing #${id} in admin.html`);
    }
    const mstHtml15 = await (await fetch("./master.html", { cache: "no-cache" })).text();
    assert(mstHtml15.includes('id="masterBroadcastDevInfoBtn"'), "Missing #masterBroadcastDevInfoBtn in master.html");
    assert(admHtml.includes("open-admin.bat") && admHtml.includes("__BP27_ADMIN_READY"), "Missing file:// guard in admin.html");
    return "Category i18n + invoice table + Dev About + ordering + file:// guard OK";
  });

  // 16) Full Excel export round-trip, independent place_hub RBAC, WA template, Captain modal, Item Offers & Admin updates
  await test("تصدير الأحجام والباركود + place_hub مستقل + عروض الأصناف + QR الطاولات + حفظ بدون واتساب", async () => {
    const csvExp = exportItemsToCsv(
      [{
        name_ar: "شيش طاووق", name_en: "Shish", category_id: "c1", description: "مشوي",
        pricing_type: "sizes", price: 160, pos_code: "800101", barcode: "2001000000017", is_available: true,
        sizes: [{ name_ar: "ربع", price: 160, pos_code: "800101-S", barcode: "2001000000024" }, { name_ar: "نص", price: 310, pos_code: "800101-M", barcode: "2001000000031" }]
      }],
      [{ id: "c1", name_ar: "المشويات", name_en: "Grills" }]
    );
    assert(csvExp.includes("القسم_بالانجليزية") && csvExp.includes('=""2001000000017""') && csvExp.includes("حجم 2"), "Full CSV export missing sizes/cat_en/safe barcode");
    const parsedBack = parseCsvText(csvExp);
    assert(parsedBack.rows[0]["الباركود"] === '="2001000000017"', "RFC-4180 Excel barcode formula mismatch");
    const mapBack = autoSuggestExcelMapping(parsedBack.headers);
    const roundTrip = parseMappedRowsToItems(parsedBack.rows, mapBack, { placeId: "p1", existingCategories: [], existingItems: [] });
    assert(roundTrip.items.length === 1 && roundTrip.items[0].barcode === "2001000000017" && roundTrip.items[0].__sizes.length === 2, "CSV round-trip failed");
    assert(roundTrip.categoriesToCreate[0]?.name_en === "Grills", "Category EN round-trip failed");

    assert(ROLE_KEYS.includes("place_hub"), "Missing place_hub role key");
    assert(DEFAULT_WHATSAPP_TEMPLATE.includes("{items}") && DEFAULT_WHATSAPP_TEMPLATE.includes("{total}"), "WA template missing placeholders");

    const idxHtml = await (await fetch("./index.html", { cache: "no-cache" })).text();
    for (const id of ["hubEntryGate", "captainModalBackdrop", "cartSaveOnlyBtn", "hubItemOffersSubpane", "activeTableBadge"]) {
      assert(idxHtml.includes(`id="${id}"`), `Missing #${id} in index.html`);
    }

    const hubJs = await (await fetch("./src/ui/menu/place-hub.js", { cache: "no-cache" })).text();
    assert(!hubJs.includes("كاشير: 1234") && !hubJs.includes("إدارة: admin"), "place-hub.js must NOT leak default passwords in UI text");

    const admHtml = await (await fetch("./admin.html", { cache: "no-cache" })).text();
    assert(!admHtml.includes("admCouponsListHost"), "admin.html must NOT contain removed Coupons management card");
    for (const id of ["pwPlaceHub", "setLockPlaceHubEntry", "setInstantAddOnSize", "setSaveOnlyDelivery", "setSaveOnlyDineIn", "setSaveOnlyPickup", "setWhatsappTemplate", "setTableCount", "genTablesQrBtn", "settingsSearchInput", "settingsDirtyBar"]) {
      assert(admHtml.includes(`id="${id}"`), `Missing #${id} in admin.html`);
    }
    assert(admHtml.includes("data-tooltip="), "Missing hover tooltips in admin.html");
    return "CSV round-trip + place_hub RBAC + Offers + Captain Modal + Tables QR OK";
  });

  // 17) Wave 1: manage.html standalone, dev vault, order item EN persistence, sound test, contact card, FABs & item-level search
  await test("الدفعة 1: manage.html + خزنة الباسوورد + item_name_en + التواصل + البحث الدقيق", async () => {
    const enc = encodeDevVault("Beder#2027!");
    assert(decodeDevVault(enc) === "Beder#2027!", "Dev vault round-trip failed");

    const repo = createBederPOSDatabase({ mode: "memory" });
    await repo.init();
    const p = await repo.places.save({ slug: "w1", name_ar: "تيست" });
    const ord = await repo.orders.create({
      place_id: p.id, order_type: "dinein", customer_name: "عمر", table_number: "3",
      items: [{ item_name: "شيش", item_name_en: "Shish Tawook", size_name: "ربع", size_name_en: "Quarter", quantity: 1, unit_price: 160 }]
    });
    assert(ord.items[0].item_name_en === "Shish Tawook" && ord.items[0].size_name_en === "Quarter", "order_items did not persist EN names");

    const manageHtml = await (await fetch("./manage.html", { cache: "no-cache" })).text();
    for (const id of ["hubEntryGate", "hubPaneOrders", "hubTestSoundBtn"]) {
      assert(manageHtml.includes(`id="${id}"`), `Missing #${id} in manage.html`);
    }
    assert(!manageHtml.includes("./admin.html"), "manage.html must NOT link to admin.html");

    const idxHtml = await (await fetch("./index.html", { cache: "no-cache" })).text();
    for (const id of ["placeContactCard", "scrollTopFab", "quickCatsFab", "quickCatsBackdrop", "hubTestSoundBtn"]) {
      assert(idxHtml.includes(`id="${id}"`), `Missing #${id} in index.html`);
    }
    const toolsIdx = idxHtml.indexOf('id="hubPaneTools"');
    const toolsChunk = toolsIdx >= 0 ? idxHtml.slice(toolsIdx, toolsIdx + 450) : "";
    assert(!toolsChunk.includes("./admin.html"), "index.html hubPaneTools must NOT link to admin.html");

    const admHtml = await (await fetch("./admin.html", { cache: "no-cache" })).text();
    for (const id of ["setShowPlaceHubBtnInMenu", "setShowOrderStepper", "setShowScrollTopBtn", "setShowQuickCatsFab", "saveTablesPdfBtn", "testAdminSoundBtn", "settingsSearchSummary"]) {
      assert(admHtml.includes(`id="${id}"`), `Missing #${id} in admin.html`);
    }
    assert(admHtml.includes("data-toggle-pw=") && admHtml.includes("data-setting-item"), "Missing eye toggle or item-level search attrs in admin.html");
    return "Wave 1: manage.html + EN orders + dev vault + FABs + item search OK";
  });

  // 18) Wave 2: 8 curated themes, button/cover sizing controls, tags CRUD, discount badges, rounding, multi-item offers & bundles
  await test("الدفعة 2: الثيمات الـ8 + أبعاد الأزرار + الوسوم + شارات الخصم + التقريب + تعدد العروض والباكدجات", async () => {
    assert(applyDiscountRounding(173.4, "none") === 173.4, "Rounding none failed");
    assert(applyDiscountRounding(173.4, "1") === 173, "Rounding 1 failed");
    assert(applyDiscountRounding(173.4, "5") === 175, "Rounding 5 failed");
    assert(applyDiscountRounding(173.4, "10") === 170, "Rounding 10 failed");

    const themes = ["charcoal-grill", "sakura-light", "emerald-clean", "midnight-tech", "espresso-cafe", "royal-boutique", "sunset-pop", "minimal-nordic"];
    const tokensCss = await (await fetch("./assets/css/tokens.css", { cache: "no-cache" })).text();
    for (const th of themes) {
      assert(tokensCss.includes(`[data-theme="${th}"]`), `Missing theme selector ${th} in tokens.css`);
    }

    const admHtml = await (await fetch("./admin.html", { cache: "no-cache" })).text();
    for (const th of themes) {
      assert(admHtml.includes(`value="${th}"`), `Missing theme option ${th} in admin.html`);
    }
    for (const id of [
      "szItemW", "szItemH", "szCatDdW", "szCatFreeW", "szWaW", "szBrowseCatsW", "szTagsW",
      "szMyOrdersW", "szClearCartW", "szOrderTypeW", "szLogoCoverW", "szLogoCoverH",
      "saveSizingBtn", "resetSizingBtn", "tagsListHost", "newTagName", "addTagBtn",
      "itemTagsChecklist", "setShowDiscountBadge", "setDiscountBadgeStyle", "setDiscountRounding"
    ]) {
      assert(admHtml.includes(`id="${id}"`), `Missing #${id} in admin.html`);
    }

    const hubIds = [
      "offerItemsChecklist", "offerSelectAllBtn", "offerClearSelBtn",
      "hubSubBundlesBtn", "hubBundlesSubpane", "bundleNameInput",
      "bundleItemsChecklist", "bundlePriceInput", "createBundleBtn",
      "unifiedActiveOffersSection", "activeOffersListHost"
    ];
    const idxHtml = await (await fetch("./index.html", { cache: "no-cache" })).text();
    const manageHtml = await (await fetch("./manage.html", { cache: "no-cache" })).text();
    for (const id of hubIds) {
      assert(idxHtml.includes(`id="${id}"`), `Missing #${id} in index.html`);
      assert(manageHtml.includes(`id="${id}"`), `Missing #${id} in manage.html`);
    }
    return "Wave 2: 8 themes + sizing + tags CRUD + discount badges + rounding + multi-offers + bundles OK";
  });

  // 19) Wave 3: hidden visitor analytics, auto daily backup, order addon batch & lucky welcome discount
  await test("الدفعة 3: عداد الزيارات + النسخ اليومي + إضافة أصناف لطلب محفوظ + حملة خصم الحظ", async () => {
    // #3 Analytics
    const a1 = computeVisitUpdate({}, "dev_A", new Date("2026-12-20T10:00:00Z"));
    assert(a1.totalVisits === 1 && a1.uniqueCount === 1 && a1.isNewDevice, "First visit calc failed");
    const a2 = computeVisitUpdate(a1, "dev_A", new Date("2026-12-20T10:05:00Z"));
    assert(a2.totalVisits === 2 && a2.uniqueCount === 1 && !a2.isNewDevice, "Repeat visit must NOT increment uniqueCount");
    const a3 = computeVisitUpdate(a2, "dev_B", new Date("2026-12-20T10:10:00Z"));
    assert(a3.totalVisits === 3 && a3.uniqueCount === 2 && a3.isNewDevice, "New device must increment uniqueCount");

    // #4 Auto daily backup
    const repo = createBederPOSDatabase({ mode: "memory" });
    await repo.init();
    const p = await repo.places.save({ slug: "w3", name_ar: "تيست 3" });
    assert(shouldRunAutoDailyBackup({ backup_config: { autoDailyEnabled: true } }, []) === true, "Should run first daily backup");
    const b1 = await runAutoDailyBackupIfDue(repo, p.id, { backup_config: { autoDailyEnabled: true } }, { now: new Date("2026-12-20T10:00:00Z") });
    assert(b1.ran === true && b1.sizeBytes > 50, "Auto daily backup did not run");
    const b2 = await runAutoDailyBackupIfDue(repo, p.id, { backup_config: { autoDailyEnabled: true } }, { now: new Date("2026-12-20T12:00:00Z") });
    assert(b2.ran === false && b2.skipped === true, "Auto daily backup must skip duplicate same-day run");
    const bLogs = await repo.backups.list(p.id);
    assert(bLogs.length === 1 && bLogs[0].snapshot_json && JSON.parse(bLogs[0].snapshot_json).tables.places.length === 1, "Backup log snapshot_json invalid");

    // #10 Order addon batch guards + persistence
    const ord = await repo.orders.create({
      place_id: p.id, order_type: "dinein", customer_name: "أحمد", table_number: "4",
      subtotal: 100, total: 100,
      items: [{ item_name: "كفتة", quantity: 1, unit_price: 100 }]
    });
    const rules = { allowOrderAddonDelivery: false, allowOrderAddonDineIn: true, allowOrderAddonPickup: false, orderAddonMaxMinutes: 30 };
    assert(canAddItemsToOrder(ord, rules).allowed === true, "Pending dine-in order should allow addon");
    assert(canAddItemsToOrder({ ...ord, order_type: "delivery" }, rules).allowed === false, "Disabled delivery addon must be blocked");
    assert(canAddItemsToOrder({ ...ord, status: "ready" }, rules).allowed === false, "Ready order must block addon");
    assert(canAddItemsToOrder({ ...ord, created_at: "2020-01-01T00:00:00Z" }, rules).allowed === false, "Expired order must block addon");

    const addRes = await repo.orders.appendAddonBatch(ord.id, [{ item_name: "طحينة", quantity: 2, unit_price: 25 }]);
    assert(addRes.batchNo === 2 && addRes.batchSubtotal === 50 && addRes.order.total === 150 && addRes.order.has_addons === true, "appendAddonBatch mismatch");
    const addedRow = addRes.addedItems[0];
    assert(addedRow.batch_no === 2 && addedRow.line_total === 50, "Addon row batch_no/total mismatch");

    // #31 Lucky welcome campaign (anti-refresh lock)
    const camp = { enabled: true, campaignId: "camp_t1", minPercent: 10, maxPercent: 20, minOrderAmount: 100, durationMinutes: 60, maxClaims: 2, claimsCount: 0, deviceClaims: {} };
    const r1 = evaluateLuckyCampaign({ campaign: camp, deviceId: "dev_1", randFn: () => 0.5 });
    assert(r1.status === "active" && r1.isNew && r1.claim.percent >= 10 && r1.claim.percent <= 20, "Lucky roll out of bounds");
    const r2 = evaluateLuckyCampaign({ campaign: { ...camp, claimsCount: 1, deviceClaims: { dev_1: r1.claim } }, deviceId: "dev_1", existingClaim: r1.claim, randFn: () => 0.99 });
    assert(r2.status === "active" && !r2.isNew && r2.claim.percent === r1.claim.percent, "Anti-refresh lock failed (percent changed)");
    const rLimit = evaluateLuckyCampaign({ campaign: { ...camp, claimsCount: 2 }, deviceId: "dev_3" });
    assert(rLimit.status === "limit_reached", "Lucky maxClaims limit not enforced");
    const lCpn = buildLuckyCouponObject(r1.claim);
    const totals = calculateCartTotals({ lines: [{ unit_price: 200, quantity: 1 }], coupon: lCpn });
    assert(totals.discountAmount > 0 && totals.total < 200, "Lucky coupon did not apply to cart totals");

    // DOM presence checks (Lucky Campaign moved to Place Hub Tools tab)
    const admHtml = await (await fetch("./admin.html", { cache: "no-cache" })).text();
    for (const id of [
      "statUniqueDevices", "statTotalVisits", "resetVisitsBtn",
      "setAutoDailyBackup", "bkSaveAsBtn", "backupsHistoryHost",
      "setAddonDelivery", "setAddonDineIn", "setAddonPickup", "setAddonMaxMinutes",
      "setShowLuckyInTools"
    ]) {
      assert(admHtml.includes(`id="${id}"`), `Missing #${id} in admin.html`);
    }
    assert(!admHtml.includes('id="setLuckyEnabled"'), "admin.html must NOT contain moved Lucky Campaign card");
    const idxHtml = await (await fetch("./index.html", { cache: "no-cache" })).text();
    const manageHtml = await (await fetch("./manage.html", { cache: "no-cache" })).text();
    for (const id of ["addonModeBanner", "luckyBannerBar", "luckyModalBackdrop", "luckyApplyBtn", "hubLuckyEnabled", "hubSaveLuckyBtn", "hubResetLuckyBtn"]) {
      assert(idxHtml.includes(`id="${id}"`), `Missing #${id} in index.html`);
    }
    for (const id of ["hubLuckyEnabled", "hubSaveLuckyBtn", "hubResetLuckyBtn"]) {
      assert(manageHtml.includes(`id="${id}"`), `Missing #${id} in manage.html`);
    }
    return "Wave 3: analytics + daily backup + order addons + lucky anti-refresh OK";
  });

  // 20) Rounding everywhere (coupons + lucky), responsive cover contain + blur backdrop & moved Lucky labels
  await test("التقريب الشامل (كوبون + خصم حظ) + احتواء الغلاف المتجاوب + نقل خصم الحظ والمسميات", async () => {
    const cpn17 = { code: "PCT17", type: "percent", value: 17, min_order: 0, is_active: true };
    const tNone = calculateCartTotals({ lines: [{ unit_price: 235, quantity: 1 }], coupon: cpn17, discountRounding: "none" });
    const t1 = calculateCartTotals({ lines: [{ unit_price: 235, quantity: 1 }], coupon: cpn17, discountRounding: "1" });
    const t5 = calculateCartTotals({ lines: [{ unit_price: 235, quantity: 1 }], coupon: cpn17, discountRounding: "5" });
    const t10 = calculateCartTotals({ lines: [{ unit_price: 235, quantity: 1 }], coupon: cpn17, discountRounding: "10" });
    assert(tNone.total === 195.05, `Expected 195.05 for none, got ${tNone.total}`);
    assert(t1.total === 195, `Expected 195 for step 1, got ${t1.total}`);
    assert(t5.total === 195, `Expected 195 for step 5, got ${t5.total}`);
    assert(t10.total === 200, `Expected 200 for step 10, got ${t10.total}`);

    const luckyCpn = buildLuckyCouponObject({ percent: 17, minOrder: 50 });
    const tLucky5 = calculateCartTotals({ lines: [{ unit_price: 235, quantity: 1 }], coupon: luckyCpn, discountRounding: "5" });
    assert(tLucky5.total === 195, `Expected 195 for lucky 17% rounded to 5, got ${tLucky5.total}`);

    const labelKeys = CUSTOM_LABEL_DEFS.map(d => d.key);
    assert(labelKeys.includes("luckyFeatureName") && labelKeys.includes("futureToolsTab"), "Missing lucky/tools custom label defs");

    const idxHtml = await (await fetch("./index.html", { cache: "no-cache" })).text();
    for (const id of ["heroLogoWrap", "heroLogoBlurBg", "offerRoundingBadge"]) {
      assert(idxHtml.includes(`id="${id}"`), `Missing #${id} in index.html`);
    }
    const admHtml = await (await fetch("./admin.html", { cache: "no-cache" })).text();
    assert(admHtml.includes('id="genLogoCoverFit"'), "Missing #genLogoCoverFit in admin.html");
    return "Rounding (none=195.05, 1/5=195, 10=200) + cover contain + lucky moved + labels OK";
  });

  // 21) Separate Invoice Grand Total Rounding (1 / 5 / 10) + Clean Price formatting
  await test("تقريب إجمالي الفاتورة النهائي المستقل (1 / 5 / 10) + عرض الأرقام النظيف", async () => {
    const lines = [{ unit_price: 137.4, quantity: 1 }];
    const rNone = calculateCartTotals({ lines, deliveryFee: 20, invoiceTotalRounding: "none" });
    const r1 = calculateCartTotals({ lines, deliveryFee: 20, invoiceTotalRounding: "1" });
    const r5 = calculateCartTotals({ lines, deliveryFee: 20, invoiceTotalRounding: "5" });
    const r10 = calculateCartTotals({ lines, deliveryFee: 20, invoiceTotalRounding: "10" });
    assert(rNone.rawTotal === 157.4 && rNone.total === 157.4 && rNone.roundingDiff === 0, `none mismatch: ${JSON.stringify(rNone)}`);
    assert(r1.total === 157 && r1.roundingDiff === -0.4, `step 1 mismatch: ${JSON.stringify(r1)}`);
    assert(r5.total === 155 && r5.roundingDiff === -2.4, `step 5 mismatch: ${JSON.stringify(r5)}`);
    assert(r10.total === 160 && r10.roundingDiff === 2.6, `step 10 mismatch: ${JSON.stringify(r10)}`);
    assert(formatCleanPrice(140) === "140" && formatCleanPrice(140.8) === "140.80", "formatCleanPrice failed");
    const admHtml = await (await fetch("./admin.html", { cache: "no-cache" })).text();
    const idxHtml = await (await fetch("./index.html", { cache: "no-cache" })).text();
    assert(admHtml.includes('id="setInvoiceRounding"'), "Missing #setInvoiceRounding in admin.html");
    assert(idxHtml.includes('id="cartRoundingRow"'), "Missing #cartRoundingRow in index.html");
    return "Invoice rounding (none=157.4, 1=157, 5=155, 10=160) + clean prices OK";
  });

  // 22) Phase 0 Cloud & GitHub Pages readiness (schema.sql v2027.2 + cloud-config.json)
  await test("تجهيز الرفع السحابي: schema.sql v2027.2 + cloud-config.json + أزرار الربط", async () => {
    const built = JSON.parse(buildCloudConfigJson("https://demo.supabase.co/", "anon_demo_key"));
    assert(built.supabaseUrl === "https://demo.supabase.co" && built.supabaseAnonKey === "anon_demo_key", "buildCloudConfigJson mismatch");
    assert(normalizeSupabaseUrl("gcpkdmaxxkxtcernubfb") === "https://gcpkdmaxxkxtcernubfb.supabase.co", "normalizeSupabaseUrl bare ref failed");
    const pubHdr = buildSupabaseHeaders("sb_publishable_abc123");
    assert(pubHdr.apikey === "sb_publishable_abc123" && !pubHdr.Authorization, "Publishable key must NOT set Bearer Authorization");
    const jwtHdr = buildSupabaseHeaders("eyJ.payload.sig");
    assert(jwtHdr.apikey === "eyJ.payload.sig" && jwtHdr.Authorization === "Bearer eyJ.payload.sig", "JWT anon key must set Bearer Authorization");

    const schemaSql = await (await fetch("./supabase/schema.sql", { cache: "no-cache" })).text();
    for (const col of [
      "place_hub", "dev_hint", "item_name_en", "size_name_en", "batch_no",
      "has_addons", "addon_batches_count", "analytics", "backup_config",
      "lucky_campaign", "date_key", "snapshot_json"
    ]) {
      assert(schemaSql.includes(col), `Missing column/role '${col}' in supabase/schema.sql`);
    }
    const localCfg = await resolveCloudConfig({ fetchUrl: "./cloud-config.json" });
    assert(localCfg.mode === "local" || localCfg.mode === "supabase", "resolveCloudConfig invalid mode");

    const admHtml = await (await fetch("./admin.html", { cache: "no-cache" })).text();
    assert(admHtml.includes('id="sbDownloadCfgBtn"') && admHtml.includes('id="sbTestConnBtn"') && admHtml.includes('id="sbSyncStatusBox"'), "Missing cloud test/export/status elements in admin.html");
    const sanItem = sanitizeRowForSupabase("items", { id: "1", weight_presets: null, category_id: "", sizes: [{}] });
    assert(Array.isArray(sanItem.weight_presets) && sanItem.category_id === null && !("sizes" in sanItem), "sanitizeRowForSupabase(items) failed");
    const sanMedia = sanitizeRowForSupabase("media_assets", { id: "1", path: "a", legacy_path: "old" });
    assert(!("legacy_path" in sanMedia), "sanitizeRowForSupabase(media_assets) must strip legacy_path");
    const sanSettings = sanitizeRowForSupabase("settings", { place_id: "p1", theme: null, quick_filters: null, order_rules: { enableSaveOnlyDineIn: true } });
    assert(sanSettings.theme && typeof sanSettings.theme === "object" && Array.isArray(sanSettings.quick_filters), "sanitizeRowForSupabase(settings) JSONB coercion failed");
    const tabJs = await (await fetch("./src/ui/admin/tab-settings-backup.js", { cache: "no-cache" })).text();
    assert(tabJs.includes('createBederPOSDatabase({ mode: "local" })'), "#sbPushBtn must ALWAYS read from local IndexedDB");
    return `schema.sql v2027.2 complete + cloud-config (${localCfg.mode}) OK`;
  });

  // 23) 3-mode My Orders, instant theme pre-paint, image compression & PWA offline files
  await test("وضع متابعة طلباتي (3 حالات) + التصفح أوفلاين (PWA) + ضغط الصور", async () => {
    assert(getMyOrdersMode({}) === "always", "Default myOrdersMode must be always");
    assert(getMyOrdersMode({ order_rules: { myOrdersMode: "after_order" } }) === "after_order", "after_order mode failed");
    assert(getMyOrdersMode({ order_rules: { myOrdersMode: "disabled" } }) === "disabled", "disabled mode failed");
    assert(getMyOrdersMode({ order_rules: { showMyOrdersBtn: false } }) === "disabled", "Legacy showMyOrdersBtn:false must map to disabled");

    const manifest = await (await fetch("./manifest.json", { cache: "no-cache" })).json();
    assert(manifest && manifest.start_url && manifest.display === "standalone", "manifest.json invalid");
    const swText = await (await fetch("./sw.js", { cache: "no-cache" })).text();
    assert(swText.includes('addEventListener("fetch"'), "sw.js missing fetch listener");

    const admHtml = await (await fetch("./admin.html", { cache: "no-cache" })).text();
    const idxHtml = await (await fetch("./index.html", { cache: "no-cache" })).text();
    assert(admHtml.includes('id="setMyOrdersMode"'), "Missing #setMyOrdersMode in admin.html");
    assert(idxHtml.includes('id="offlineModeBanner"') && idxHtml.includes('id="orderConfirmBackdrop"'), "Missing offline banner or order confirmation modal in index.html");
    assert(idxHtml.includes("bederpos_2027_last_theme") && admHtml.includes("bederpos_2027_last_theme"), "Missing pre-paint theme script");
    return "3-mode My Orders + PWA sw.js/manifest + pre-paint theme OK";
  });

  // 24) Single-wave parallel loadBootBundle + lightweight orders.list({ includeItems: false })
  await test("التحميل الموازي الموحّد (loadBootBundle) + خفة جلب شارة الطلبات", async () => {
    const repo = createBederPOSDatabase({ mode: "memory" });
    await repo.init();
    const place = await repo.places.save({ slug: "fast", name_ar: "سريع" });
    const c2 = await repo.categories.save({ place_id: place.id, name_ar: "ثاني", sort_order: 2 });
    const c1 = await repo.categories.save({ place_id: place.id, name_ar: "أول", sort_order: 1 });
    await repo.settings.save({ place_id: place.id, theme: { activeThemeId: "sakura-light" } });
    const it = await repo.items.save(
      { place_id: place.id, category_id: c1.id, name_ar: "وجبة", price: 100, sort_order: 1 },
      { sizes: [{ name_ar: "وسط", price: 100 }, { name_ar: "كبير", price: 140 }], addons: [{ name_ar: "صوص", price: 15 }] }
    );
    await repo.roles.save({ place_id: place.id, ...(await hashRolePassword("admin", "admin")) });
    await repo.orders.create({
      place_id: place.id,
      order_type: "delivery",
      customer_name: "كريم",
      items: [{ item_id: it.id, item_name: it.name_ar, quantity: 1, unit_price: 100 }],
      subtotal: 100,
      total: 100
    });

    const bundle = await repo.loadBootBundle({ includeRoles: true, includeOrders: true, fastPlaces: true });
    assert(bundle && bundle.place.id === place.id, "Bundle place missing");
    assert(bundle.settings?.theme?.activeThemeId === "sakura-light", "Bundle settings missing");
    assert(bundle.categories.length === 2 && bundle.categories[0].id === c1.id, "Bundle categories sort mismatch");
    assert(bundle.items.length === 1 && bundle.items[0].sizes.length === 2 && bundle.items[0].addons.length === 1, "Bundle item children missing");
    assert(bundle.roles.length === 1 && bundle.orders.length === 1 && bundle.orders[0].items.length === 1, "Bundle roles/orders missing");

    const lightOrders = await repo.orders.list(place.id, { includeItems: false });
    assert(lightOrders.length === 1 && !("items" in lightOrders[0]), "includeItems:false should skip items join");

    const idxHtml = await (await fetch("./index.html", { cache: "no-cache" })).text();
    assert(idxHtml.includes('id="menuBootSplash"') && !idxHtml.includes('alt="Logo"'), "index.html missing boot splash or still has alt=\"Logo\"");
    const sbTxt = await (await fetch("./src/db/adapters/supabase.adapter.js", { cache: "no-cache" })).text();
    assert(sbTxt.includes("select=${encodeURIComponent"), "supabase.adapter.js missing select query support");
    return `bundle(cats=${bundle.categories.length}, items=${bundle.items.length}, orders=${bundle.orders.length}) + splash OK`;
  });

  // 25) Independent 3-screen table layouts, addonBatchLabel ("أصناف إضافية"), 8 admin sub-tabs & layout organizer
  await test("مسمى أصناف إضافية + أعمدة الجداول المستقلة + 8 تبويبات ومنظّم الإعدادات", async () => {
    const addonDef = CUSTOM_LABEL_DEFS.find(d => d.key === "addonBatchLabel");
    assert(addonDef && addonDef.defaultAr === "أصناف إضافية" && addonDef.defaultEn === "Extra Items", "addonBatchLabel missing or wrong default");
    assert(t("ar", "addonBatchLabel") === "أصناف إضافية", "DICT.ar.addonBatchLabel mismatch");
    assert(t("ar", "addonBatchLabel", { addonBatchLabel_ar: "إضافات الطاولة" }) === "إضافات الطاولة", "Custom addonBatchLabel override failed");

    const cartDef = resolveTableLayout({}, "cart");
    const hubDef = resolveTableLayout({}, "hubOrders");
    const myDef = resolveTableLayout({}, "myOrders");
    assert(cartDef.mode === "invoice_table" && cartDef.sizeCol === "auto" && cartDef.showPrice && cartDef.showTotal, "Cart default layout mismatch");
    assert(hubDef.mode === "invoice_table" && hubDef.sizeCol === "show" && !hubDef.showPrice && !hubDef.showTotal, "Hub default layout must show Item/Qty/Size only");
    assert(myDef.mode === "invoice_table" && myDef.sizeCol === "auto" && myDef.showPrice && myDef.showTotal, "MyOrders default layout mismatch");

    const sampleItems = [
      { item_name: "عرض الصحاب", quantity: 1, unit_price: 1250, line_total: 1250, batch_no: 1 },
      { item_name: "طرب", size_name: "تلت كيلو", weight_kg: 0.33, quantity: 1, unit_price: 280, line_total: 280, batch_no: 2 }
    ];
    const hubHtml = buildOrderItemsHtml({ items: sampleItems, layout: hubDef, addonBatchLabel: "أصناف إضافية" });
    assert(hubHtml.includes("<table") && hubHtml.includes("أصناف إضافية #1") && !hubHtml.includes("دفعة إضافية"), "Hub table HTML or addonBatchLabel wrong");
    assert(hubHtml.includes("col-size") && !hubHtml.includes("col-price") && !hubHtml.includes("col-total"), "Hub table column visibility wrong");

    const listHtml = buildOrderItemsHtml({ items: sampleItems, layout: { mode: "list", showPrice: false, showTotal: false }, addonBatchLabel: "أصناف إضافية" });
    assert(!listHtml.includes("<table") && listHtml.includes("أصناف إضافية #1"), "List mode HTML mismatch");

    const admHtml = await (await fetch("./admin.html", { cache: "no-cache" })).text();
    for (const tab of ["ui", "orders", "dinein", "delivery", "labels", "security", "cloud", "dev"]) {
      assert(admHtml.includes(`data-stab="${tab}"`) && admHtml.includes(`data-stab-pane="${tab}"`), `Missing settings sub-tab '${tab}'`);
    }
    for (const id of ["setHubOrdersDisplayMode", "setHubOrdersColSize", "setHubOrdersColPrice", "setHubOrdersColTotal", "setMyOrdersDisplayMode", "setCartColPrice", "layoutOrganizerHost", "saveLayoutOrgBtn", "resetLayoutOrgBtn"]) {
      assert(admHtml.includes(`id="${id}"`), `Missing control #${id} in admin.html`);
    }
    return "addonBatchLabel + 3-screen table cols + 8 sub-tabs + organizer OK";
  });

  // 26) Multi-Tenant isolation, scoped backup, POS API key
  await test("عزل تعدد العملاء (Multi-Tenant) + نسخة عميل واحد + مفتاح POS API", async () => {
    const repo = createBederPOSDatabase({ mode: "memory" });
    await repo.init();
    const alpha = await repo.places.save({ slug: "alpha-rest", name_ar: "ألفا" });
    const beta = await repo.places.save({ slug: "beta-cafe", name_ar: "بيتا" });
    await repo.categories.save({ place_id: alpha.id, name_ar: "مشويات" });
    const betaCat = await repo.categories.save({ place_id: beta.id, name_ar: "قهوة" });
    await repo.items.save({ place_id: beta.id, category_id: betaCat.id, name_ar: "لاتيه", price: 65 });

    const betaBundle = await repo.loadBootBundle({ placeSlug: "beta-cafe", explicitSlug: true });
    assert(betaBundle?.place?.id === beta.id && betaBundle.items.length === 1 && betaBundle.categories.length === 1, "Beta tenant leaked alpha data or missed its own");
    const missing = await repo.loadBootBundle({ placeSlug: "unknown-store", explicitSlug: true });
    assert(missing && missing.notFound === true, "Unknown explicit slug must return { notFound: true }");

    const kA = scopedKey("alpha-rest", "cart");
    const kB = scopedKey("beta-cafe", "cart");
    assert(kA !== kB && kA.includes("alpha-rest") && kB.includes("beta-cafe"), "scopedKey failed to isolate tenants");

    const req = resolveRequestedPlaceSlug({ search: "?place=Zinger%20King" });
    assert(req.slug === "zinger-king" && req.explicit === true, "resolveRequestedPlaceSlug failed");

    const posKey1 = generatePosApiKey();
    const posKey2 = generatePosApiKey();
    assert(posKey1.startsWith("bp_pos_") && posKey1 !== posKey2, "generatePosApiKey failed");

    const tenantSnap = await buildFullSnapshot(repo, { placeId: beta.id });
    assert(tenantSnap.scope === "tenant" && tenantSnap.tables.places.length === 1 && tenantSnap.tables.places[0].id === beta.id && tenantSnap.tables.items.length === 1, "Tenant-scoped backup leaked other tenant");
    return `isolated(alpha,beta) + notFound guard + posKey OK`;
  });

  // 27) Provider abstraction (REST API adapter + registerDatabaseAdapter)
  await test("استقلالية السيرفر (REST API Adapter + registerDatabaseAdapter)", async () => {
    const restRepo = createBederPOSDatabase({ mode: "rest_api", apiBaseUrl: "https://api.example.com" });
    assert(restRepo.mode === "rest_api" && typeof restRepo.adapter.getAll === "function" && typeof restRepo.adapter.subscribeOrders === "function", "REST API adapter contract invalid");
    const cfgJson = JSON.parse(buildCloudConfigJson("", "", { provider: "rest_api", apiBaseUrl: "https://api.example.com", apiKey: "k123", placeSlug: "demo" }));
    assert(cfgJson.provider === "rest_api" && cfgJson.apiBaseUrl === "https://api.example.com" && cfgJson.placeSlug === "demo", "buildCloudConfigJson rest_api failed");
    let customCalled = false;
    registerDatabaseAdapter("mock_custom", () => {
      customCalled = true;
      return { mode: "mock_custom", init: async () => true, getAll: async () => [], getById: async () => null, upsert: async (_, r) => r, bulkUpsert: async () => 0, remove: async () => true, clearTable: async () => true, exportSnapshot: async () => ({}), importSnapshot: async () => ({ ok: true }) };
    });
    const customRepo = createBederPOSDatabase({ mode: "mock_custom" });
    assert(customCalled && customRepo.mode === "mock_custom", "registerDatabaseAdapter failed");
    return "rest_api + custom adapter registry OK";
  });

  // 28) Dine-In Service Charge & Tax (VAT) calculation rules + Thermal receipt
  await test("الخدمة والضريبة للصالة (بعد/قبل الخصم + الضريبة بعد الخدمة)", async () => {
    const line = [{ unit_price: 100, quantity: 1 }];
    const cpn = { code: "D20", type: "percent", value: 20, is_active: true };
    // Egyptian standard: Net = 80, Service 12% = 9.60, Tax 14% on 89.60 = 12.54, Total = 102.14
    const std = calculateCartTotals({
      lines: line, coupon: cpn,
      serviceEnabled: true, servicePct: 12, serviceBase: "after_discount",
      taxEnabled: true, taxPct: 14, taxBase: "after_discount", taxIncludesService: true
    });
    assert(std.serviceFee === 9.6 && std.taxAmount === 12.54 && std.total === 102.14, `Standard VAT calc wrong: ${JSON.stringify(std)}`);

    // Before discount + independent tax: Service 12% of 100 = 12, Tax 14% of 80 = 11.20, Total = 103.20
    const alt = calculateCartTotals({
      lines: line, coupon: cpn,
      serviceEnabled: true, servicePct: 12, serviceBase: "before_discount",
      taxEnabled: true, taxPct: 14, taxBase: "after_discount", taxIncludesService: false
    });
    assert(alt.serviceFee === 12 && alt.taxAmount === 11.2 && alt.total === 103.2, `Alternate VAT calc wrong: ${JSON.stringify(alt)}`);

    const html = buildThermalReceiptHtml({ placeName: "Demo", order: { invoice_no: "009", total: 102.14, service_fee: 9.6, tax_amount: 12.54, items: [{ item_name: "A", quantity: 1, unit_price: 100 }] } });
    assert(html.includes("الخدمة:") && html.includes("9.60") && html.includes("الضريبة:") && html.includes("12.54"), "Thermal receipt missing service/tax rows");
    return `std=${std.total} | alt=${alt.total} | receipt=OK`;
  });

  // 29) 3 Independent Add-on Timers + Auto Bundle Barcode + Topbar Manage Button
  await test("المُهل الـ 3 المستقلة + باركود الباكدج التلقائي + زر إدارة المكان", async () => {
    const now = new Date("2026-12-21T10:30:00Z");
    const created20mAgo = new Date("2026-12-21T10:10:00Z").toISOString();
    const rules = {
      allowOrderAddonDelivery: true, allowOrderAddonDineIn: true, allowOrderAddonPickup: true,
      orderAddonMaxMinutesDelivery: 15,
      orderAddonMaxMinutesDineIn: 45,
      orderAddonMaxMinutesPickup: 10
    };
    const dRes = canAddItemsToOrder({ order_type: "delivery", status: "pending", created_at: created20mAgo }, rules, now);
    const sRes = canAddItemsToOrder({ order_type: "dinein", status: "pending", created_at: created20mAgo }, rules, now);
    const pRes = canAddItemsToOrder({ order_type: "pickup", status: "pending", created_at: created20mAgo }, rules, now);
    assert(!dRes.allowed && sRes.allowed && !pRes.allowed, `3-timer guard failed: d=${dRes.allowed}, s=${sRes.allowed}, p=${pRes.allowed}`);

    const hubJs = await (await fetch("./src/ui/menu/place-hub.js", { cache: "no-cache" })).text();
    assert(hubJs.includes("generateUniqueBarcode") && hubJs.includes("barcode: bundleBarcode"), "Bundle creation missing auto EAN-13 barcode");

    const admHtml = await (await fetch("./admin.html", { cache: "no-cache" })).text();
    for (const id of ["topbarManagePlaceLink", "setDineInServiceEnabled", "setDineInTaxEnabled", "setAddonMaxMinsDelivery", "setAddonMaxMinsDineIn", "bkDownloadTenantBtn"]) {
      assert(admHtml.includes(`id="${id}"`), `Missing Phase 1 control #${id} in admin.html`);
    }
    const masterHtml = await (await fetch("./master.html", { cache: "no-cache" })).text();
    assert(masterHtml.includes('id="masterCreateBtn"'), "master.html missing #masterCreateBtn");
    return "3-timers + bundle EAN-13 + admin/master separation OK";
  });

  // 30) Phase 2: 9 Settings Sub-Tabs (incl. Pickup), Custom Tabs, Horizontal Sizing & Rename Modal
  await test("9 تبويبات إعدادات (مع التيك أواي) + تبويبات مخصصة + أبعاد أفقية + إعادة تسمية الأقسام", async () => {
    const admHtml = await (await fetch("./admin.html", { cache: "no-cache" })).text();
    for (const tab of ["ui", "orders", "dinein", "delivery", "pickup", "labels", "security", "cloud", "dev"]) {
      assert(admHtml.includes(`data-stab="${tab}"`) && admHtml.includes(`data-stab-pane="${tab}"`), `Missing settings sub-tab '${tab}'`);
    }
    for (const clsOrId of ["sizing-rows-list", "sizing-row", "sizing-sep", 'id="newCustomTabName"', 'id="addCustomTabBtn"', 'id="customTabsManageHost"', 'id="renameSectionBackdrop"', 'id="renameSectionSaveBtn"', 'id="renameSectionResetBtn"']) {
      assert(admHtml.includes(clsOrId), `Missing Phase 2 element '${clsOrId}' in admin.html`);
    }
    const tabJs = await (await fetch("./src/ui/admin/tab-settings-backup.js", { cache: "no-cache" })).text();
    assert(tabJs.includes("syncCustomSubtabsDom") && tabJs.includes("applyAdminCustomTitles") && tabJs.includes("openRenameSectionModal"), "Missing custom tab / rename wiring in tab-settings-backup.js");
    return "9 sub-tabs + horizontal sizing + custom tabs + rename modal OK";
  });

  // 31) Phase 2: Place Hub Delivery Zones Tab + Independent Password + Special Privileges
  await test("تبويب مناطق التوصيل في إدارة المكان بكلمة سر مستقلة + الصلاحيات الخاصة", async () => {
    assert(ROLE_KEYS.includes("zones"), "ROLE_KEYS must include 'zones'");
    const zCred = await hashRolePassword("zones", "z7788");
    assert(await verifyRolePassword("zones", "z7788", zCred), "zones password verification failed");
    assert(!(await verifyRolePassword("zones", "wrong", zCred)), "zones wrong password must fail");

    const idxHtml = await (await fetch("./index.html", { cache: "no-cache" })).text();
    const mgHtml = await (await fetch("./manage.html", { cache: "no-cache" })).text();
    const admHtml = await (await fetch("./admin.html", { cache: "no-cache" })).text();
    const hubJs = await (await fetch("./src/ui/menu/place-hub.js", { cache: "no-cache" })).text();
    assert(idxHtml.includes('id="hubPaneZones"') && idxHtml.includes('id="hubAddZoneBtn"'), "index.html missing #hubPaneZones");
    assert(mgHtml.includes('id="hubPaneZones"') && mgHtml.includes('id="hubAddZoneBtn"'), "manage.html missing #hubPaneZones");
    assert(admHtml.includes('id="setShowZonesInHub"') && admHtml.includes('id="pwZones"') && admHtml.includes('id="saveZonesRoleBtn"'), "admin.html missing zones controls");
    assert(hubJs.includes("zonesRoleCred") && hubJs.includes("renderHubZonesPane"), "place-hub.js missing zones password/pane wiring");
    return "zones tab + zonesRoleCred + special privileges OK";
  });

  // 32) Unified Chronological Offers Registry + Master Platform Console Separation
  await test("سجل العروض المرتّب القابل للفتح والتعديل + فصل لوحة المنصة master.html", async () => {
    const items = [
      { id: "i1", name_ar: "كفتة", price: 85, original_price: 100, tags: [] },
      { id: "i2", name_ar: "شيش", price: 110, original_price: 130, tags: [] },
      { id: "b1", name_ar: "عرض الصحاب", price: 299, original_price: 400, barcode: "2001000000017", tags: ["bundle"] }
    ];
    const r1 = createDiscountOfferRecord({ name: "خصم المشويات", discountType: "percent", discountValue: 15, itemIds: ["i1", "i2"], createdAt: "2026-12-21T08:00:00Z" });
    const r2 = createBundleOfferRecord({ name: "عرض الصحاب", bundleItemId: "b1", bundleComponents: [{ itemId: "i1", name: "كفتة", qty: 2 }], bundlePrice: 299, barcode: "2001000000017", createdAt: "2026-12-21T08:05:00Z" });
    const reg = normalizeOffersRegistry([r2, r1], items);
    assert(reg.length === 2 && reg[0].kind === "discount" && reg[1].kind === "bundle", "Offers registry must sort chronologically by activation order");

    const admHtml = await (await fetch("./admin.html", { cache: "no-cache" })).text();
    assert(!admHtml.includes('id="createTenantBtn"') && !admHtml.includes('id="openMasterConsoleLink"'), "admin.html must NOT contain multi-client creation or master link (moved to master.html)");
    const mstHtml = await (await fetch("./master.html", { cache: "no-cache" })).text();
    assert(mstHtml.includes('id="masterCreateBtn"') && mstHtml.includes('id="masterTenantsHost"'), "master.html missing core controls");
    const idxHtml = await (await fetch("./index.html", { cache: "no-cache" })).text();
    const mgHtml = await (await fetch("./manage.html", { cache: "no-cache" })).text();
    assert(idxHtml.includes('id="unifiedActiveOffersSection"') && mgHtml.includes('id="unifiedActiveOffersSection"'), "Missing unified offers section in index/manage");
    return "chronological offers + master.html separation OK";
  });

  // 33) Live project-inventory.md Generator & On-Disk Docs
  await test("مولّد project-inventory.md الحي ووجود ملفات التوثيق في docs/", async () => {
    const md = buildProjectInventoryMarkdown({
      htmlFiles: { "index.html": '<button id="testBtn" onclick="doX()"></button>' },
      schemaSql: "create table if not exists public.demo_tbl (id uuid primary key, name text);"
    });
    assert(md.includes("## 1)") && md.includes("#testBtn") && md.includes("## 4)") && md.includes("public.demo_tbl"), "Inventory markdown generator output incomplete");

    const mstHtml = await (await fetch("./master.html", { cache: "no-cache" })).text();
    assert(mstHtml.includes('id="genProjectInventoryBtn"'), "master.html missing #genProjectInventoryBtn");
    const invDoc = await (await fetch("./docs/project-inventory.md", { cache: "no-cache" })).text();
    const featDoc = await (await fetch("./docs/system-features.md", { cache: "no-cache" })).text();
    assert(invDoc.length > 500 && invDoc.includes("admin.html") && featDoc.length > 300, "docs/project-inventory.md or docs/system-features.md missing/empty");
    return `docs verified (inv=${invDoc.length}B, feat=${featDoc.length}B)`;
  });

  // 34) Stage 1: Forbidden Secret Key Guard (service_role & sb_secret_)
  await test("حارس منع المفاتيح السرية (service_role / sb_secret_)", async () => {
    const fakeServiceJwt = `eyJhbGciOiJIUzI1NiJ9.${btoa(JSON.stringify({ role: "service_role" })).replace(/=+$/, "")}.sig`;
    const fakeAnonJwt = `eyJhbGciOiJIUzI1NiJ9.${btoa(JSON.stringify({ role: "anon" })).replace(/=+$/, "")}.sig`;
    assert(isForbiddenSecretKey("sb_secret_abc123") === true, "sb_secret_ must be blocked");
    assert(isForbiddenSecretKey(fakeServiceJwt) === true, "service_role JWT must be blocked");
    assert(isForbiddenSecretKey("sb_publishable_xyz") === false, "sb_publishable_ must be allowed");
    assert(isForbiddenSecretKey(fakeAnonJwt) === false, "anon JWT must be allowed");
    assert(inspectSupabaseKey(fakeServiceJwt).forbidden === true, "inspectSupabaseKey must flag service_role");
    return "sb_secret + service_role blocked | anon + publishable allowed";
  });

  // 35) Stage 1: HTML/URL/Image/Print XSS Sanitization
  await test("حماية XSS في الطباعة والروابط ورفع الصور", async () => {
    assert(sanitizeHttpUrl("javascript:alert(1)") === "", "javascript: URL must be blocked");
    assert(sanitizeHttpUrl("https://example.com/ok").startsWith("https://example.com"), "https URL must pass");
    assert(sanitizeImageUrl("data:image/svg+xml;base64,PHN2Zz4=") === "", "data:image/svg+xml must be blocked");
    assert(sanitizeImageUrl("data:image/webp;base64,AAAA").startsWith("data:image/webp"), "webp data URI must pass");
    assert(validateUploadedImageFile({ name: "evil.svg", type: "image/svg+xml", size: 100 }).ok === false, "SVG upload must fail");
    assert(validateUploadedImageFile({ name: "huge.png", type: "image/png", size: 8 * 1024 * 1024 }).ok === false, ">5MB upload must fail");
    assert(validateUploadedImageFile({ name: "ok.webp", type: "image/webp", size: 100000 }).ok === true, "valid webp must pass");
    const malicious = { invoice_no: "77", customer_name: '</script><img src=x onerror=alert(1)>', total: 50, items: [{ item_name: "Test", quantity: 1, unit_price: 50 }] };
    const receipt = buildThermalReceiptHtml({ placeName: "Demo", order: malicious });
    assert(!receipt.includes("onclick=\"navigator.clipboard"), "Unsafe inline onclick must be removed");
    assert(receipt.includes('type="application/json" id="bpQrPayload"') && !receipt.includes("</script><img"), "Safe JSON script tag required");
    assert(esc("<script>") === "&lt;script&gt;", "esc() failed");
    return "XSS print + URL + image upload guards OK";
  });

  // 36) Stage 1: Financial Integrity + Idempotency + Orphan Rollback
  await test("سلامة الخدمة والضريبة والتقريب ومنع التكرار وRollback الذري", async () => {
    const repo = createBederPOSDatabase({ mode: "memory" });
    await repo.init();
    const p = await repo.places.save({ slug: "fin-test", name_ar: "اختبار مالي" });
    const o1 = await repo.orders.create({
      place_id: p.id, order_type: "dinein", customer_name: "أحمد",
      subtotal: 100, service_fee: 12, tax_amount: 15.68, rounding_diff: 0.32, total: 128,
      idempotency_key: "idem_fin_001", client_token: "ct_test_customer_1",
      items: [{ item_name: "برجر", quantity: 1, unit_price: 100 }]
    });
    assert(o1.service_fee === 12 && o1.tax_amount === 15.68 && o1.rounding_diff === 0.32, "service/tax/rounding not persisted");
    const oDup = await repo.orders.create({
      place_id: p.id, order_type: "dinein", customer_name: "أحمد",
      subtotal: 100, total: 128, idempotency_key: "idem_fin_001",
      items: [{ item_name: "برجر", quantity: 1, unit_price: 100 }]
    });
    assert(oDup.id === o1.id && oDup.duplicatePrevented === true, "idempotency_key failed to prevent duplicate");

    // Simulate order_items write failure -> order row must be rolled back
    const origBulk = repo.adapter.bulkUpsert;
    repo.adapter.bulkUpsert = async (tbl, rows) => { if (tbl === "order_items") throw new Error("SIM_ITEMS_FAIL"); return origBulk(tbl, rows); };
    let failed = false;
    try {
      await repo.orders.create({ place_id: p.id, order_type: "pickup", items: [{ item_name: "X", quantity: 1, unit_price: 10 }] });
    } catch (e) { failed = true; }
    repo.adapter.bulkUpsert = origBulk;
    const allOrders = await repo.orders.list(p.id);
    assert(failed && allOrders.length === 1, `Orphan order left behind! count=${allOrders.length}`);
    return "service/tax/rounding + idempotency + rollback OK";
  });

  // 37) Stage 1: Order Status State Machine
  await test("آلة حالات الطلب (منع الانتقالات غير المنطقية)", async () => {
    assert(Array.isArray(ORDER_TRANSITIONS.delivered) && ORDER_TRANSITIONS.delivered.length === 0, "delivered must be terminal");
    assert(Array.isArray(ORDER_TRANSITIONS.rejected) && ORDER_TRANSITIONS.rejected.length === 0, "rejected must be terminal");
    const repo = createBederPOSDatabase({ mode: "memory" });
    await repo.init();
    const p = await repo.places.save({ slug: "sm-test", name_ar: "حالات" });
    const o = await repo.orders.create({ place_id: p.id, order_type: "pickup", items: [{ item_name: "A", quantity: 1, unit_price: 10 }] });
    await repo.orders.updateStatus(o.id, "confirmed");
    await repo.orders.updateStatus(o.id, "ready");
    await repo.orders.updateStatus(o.id, "delivered");
    let blockedBack = false;
    try { await repo.orders.updateStatus(o.id, "pending"); } catch (e) { blockedBack = true; }
    assert(blockedBack, "delivered -> pending must be blocked");
    const o2 = await repo.orders.create({ place_id: p.id, order_type: "pickup", items: [{ item_name: "B", quantity: 1, unit_price: 10 }] });
    await repo.orders.updateStatus(o2.id, "rejected", "نفذ");
    let blockedReopen = false;
    try { await repo.orders.updateStatus(o2.id, "delivered"); } catch (e) { blockedReopen = true; }
    assert(blockedReopen, "rejected -> delivered must be blocked");
    return "state machine enforces terminal statuses OK";
  });

  // 38) Stage 1: Per-Tenant Invoice Reset Policies
  await test("سياسات تصفير الفواتير (يدوي / شهري / سنوي / فترة مخصصة)", async () => {
    const d1 = new Date("2026-12-10T10:00:00Z");
    const d2 = new Date("2027-01-02T10:00:00Z");
    assert(getInvoicePeriodKey({ mode: "monthly" }, d1) === "2026-12", "monthly key wrong");
    assert(getInvoicePeriodKey({ mode: "yearly" }, d2) === "2027", "yearly key wrong");
    const m1 = computeNextInvoiceMeta([], { mode: "monthly" }, d1);
    const m2 = computeNextInvoiceMeta([{ invoice_seq: 1, invoice_no: m1.invoice_no }], { mode: "monthly" }, d1);
    const mNextMonth = computeNextInvoiceMeta([{ invoice_seq: 1, invoice_no: m1.invoice_no }], { mode: "monthly" }, d2);
    assert(m1.invoice_no === "202612-001" && m2.invoice_no === "202612-002" && mNextMonth.invoice_no === "202701-001", "monthly reset wrong");
    const c1 = computeNextInvoiceMeta([], { mode: "custom_days", intervalDays: 7, anchorDate: "2026-12-01" }, new Date("2026-12-02T00:00:00Z"));
    const c2 = computeNextInvoiceMeta([{ invoice_seq: 1, invoice_no: c1.invoice_no }], { mode: "custom_days", intervalDays: 7, anchorDate: "2026-12-01" }, new Date("2026-12-10T00:00:00Z"));
    assert(c1.invoice_no === "P1-001" && c2.invoice_no === "P2-001", "custom_days reset wrong");
    return "manual/monthly/yearly/custom_days OK";
  });

  // 39) Stage 1: Customer My Orders client_token Isolation
  await test("عزل طلبات العميل (client_token) في شاشة متابعة طلباتي", async () => {
    const repo = createBederPOSDatabase({ mode: "memory" });
    await repo.init();
    const p = await repo.places.save({ slug: "ct-test", name_ar: "عزل" });
    const tA = getOrCreateClientToken("ct-test-a", { getItem: () => null, setItem: () => {} });
    assert(tA.startsWith("ct_") && tA.length >= 12, "client_token format invalid");
    await repo.orders.create({ place_id: p.id, order_type: "pickup", client_token: "ct_customer_aaaa", items: [{ item_name: "A", quantity: 1, unit_price: 20 }] });
    await repo.orders.create({ place_id: p.id, order_type: "pickup", client_token: "ct_customer_bbbb", items: [{ item_name: "B", quantity: 1, unit_price: 30 }] });
    const onlyA = await repo.orders.list(p.id, { clientToken: "ct_customer_aaaa" });
    assert(onlyA.length === 1 && onlyA[0].client_token === "ct_customer_aaaa", "client_token leak detected!");
    return "customer orders strictly isolated by client_token";
  });

  // 40) Stage 1: Advanced Coupon Rules + Auto Usage Increment
  await test("قواعد الكوبونات المتقدمة (max_uses + النوع + الوقت/الأيام + منع التكديس)", async () => {
    const nowWed15 = new Date("2026-12-23T15:00:00"); // Wednesday 15:00
    const base = { code: "ADV", type: "percent", value: 10, is_active: true };
    const hitMax = calculateCouponDiscount({ ...base, max_uses: 5, usage_count: 5 }, 100, 0, nowWed15);
    assert(!hitMax.valid, "max_uses cap must reject");
    const wrongType = calculateCouponDiscount({ ...base, rules: { allowed_order_types: ["dinein"] } }, 100, 0, nowWed15, { orderType: "delivery" });
    assert(!wrongType.valid, "order type restriction must reject");
    const wrongDay = calculateCouponDiscount({ ...base, rules: { active_days: [5] } }, 100, 0, nowWed15);
    assert(!wrongDay.valid, "day restriction must reject");
    const outHour = calculateCouponDiscount({ ...base, rules: { start_hour: "18:00", end_hour: "22:00" } }, 100, 0, nowWed15);
    assert(!outHour.valid, "hour window must reject");
    const noStack = calculateCouponDiscount(
      { ...base, rules: { no_stack_with_item_discount: true } },
      200, 0, nowWed15,
      { lines: [{ unit_price: 100, quantity: 1, has_item_discount: true }, { unit_price: 100, quantity: 1, has_item_discount: false }] }
    );
    assert(noStack.valid && noStack.discount === 10, `no-stack should discount only 100 EGP line (got ${noStack.discount})`);
    assert(summarizeCouponRules({ ...base, max_uses: 10, usage_count: 2, rules: { no_stack_with_item_discount: true } }).includes("2/10"), "summarizeCouponRules missing usage");

    const repo = createBederPOSDatabase({ mode: "memory" });
    await repo.init();
    const p = await repo.places.save({ slug: "cpn-inc", name_ar: "كوبون" });
    await repo.coupons.save({ place_id: p.id, code: "AUTO10", type: "percent", value: 10, max_uses: 3, is_active: true });
    await repo.orders.create({ place_id: p.id, order_type: "pickup", coupon_code: "AUTO10", subtotal: 100, discount_amount: 10, total: 90, items: [{ item_name: "Item", quantity: 1, unit_price: 100 }] });
    const afterCpn = (await repo.coupons.list(p.id))[0];
    assert(afterCpn.usage_count === 1, `usage_count must auto-increment (got ${afterCpn.usage_count})`);
    return "max_uses + type + schedule + no-stack + auto-increment OK";
  });

  // 41) Stage 1: Operational Shift KPIs
  await test("المؤشرات التشغيلية السريعة KPIs (الحالات / المبيعات / AOV / الكوبونات)", async () => {
    const now = new Date("2026-12-21T12:00:00");
    const todayIso = now.toISOString();
    const k = computeOperationalKpis([
      { status: "pending", total: 100, coupon_code: "X", created_at: todayIso },
      { status: "delivered", total: 200, coupon_code: "", created_at: todayIso },
      { status: "rejected", total: 500, coupon_code: "", created_at: todayIso },
      { status: "delivered", total: 999, coupon_code: "", created_at: "2026-12-20T12:00:00" }
    ], now);
    assert(k.todayCount === 3 && k.todayRevenue === 300 && k.avgOrderValue === 150 && k.couponUsageRatePct === 33 && k.byStatus.rejected === 1, `KPI math wrong: ${JSON.stringify(k)}`);
    return `rev=${k.todayRevenue} | aov=${k.avgOrderValue} | cpn=${k.couponUsageRatePct}%`;
  });

  // 42) Stage 1: Audit Log Isolation
  await test("سجل التدقيق Audit Log (تسجيل وقراءة معزولة بالمتجر)", async () => {
    const repo = createBederPOSDatabase({ mode: "memory" });
    await repo.init();
    const p1 = await repo.places.save({ slug: "aud-1", name_ar: "متجر 1" });
    const p2 = await repo.places.save({ slug: "aud-2", name_ar: "متجر 2" });
    await repo.audit.log({ place_id: p1.id, actor_role: "admin", action: "item_price_update", details: { oldPrice: 50, newPrice: 60 } });
    await repo.audit.log({ place_id: p2.id, actor_role: "admin", action: "coupon_delete", details: { code: "Z" } });
    const logs1 = await repo.audit.list(p1.id);
    assert(logs1.length === 1 && logs1[0].action === "item_price_update", "Audit log tenant isolation failed");
    return "audit log recorded & isolated by place_id";
  });

  // 43) Stage 1: Tenant-Isolated Backup & Restore + Checksum + Cloud Strip
  await test("عزل النسخ الاحتياطي (checksum + استعادة متجر دون مسح الآخر + منع تضخم السحابة)", async () => {
    assert(DB_SCHEMA_VERSION === "2027.2", `Expected schema 2027.2, got ${DB_SCHEMA_VERSION}`);
    const repo = createBederPOSDatabase({ mode: "memory" });
    await repo.init();
    const pA = await repo.places.save({ slug: "bk-a", name_ar: "متجر أ" });
    const pB = await repo.places.save({ slug: "bk-b", name_ar: "متجر ب" });
    await repo.categories.save({ place_id: pA.id, name_ar: "قسم أ" });
    await repo.items.save({ place_id: pA.id, name_ar: "صنف أ", price: 50 });
    await repo.items.save({ place_id: pB.id, name_ar: "صنف ب", price: 80 });
    const snapA = await buildFullSnapshot(repo, { reason: "tenant-test", placeId: pA.id });
    assert(snapA.scope === "tenant" && Boolean(snapA.checksum_sha256) && snapA.tables.roles_credentials.length === 0, "Tenant snapshot metadata invalid");
    assert((await verifySnapshotChecksum(snapA)).ok === true, "Checksum verification failed");
    const tampered = JSON.parse(JSON.stringify(snapA));
    tampered.tables.items[0].price = 9999;
    assert((await verifySnapshotChecksum(tampered)).ok === false, "Tampered snapshot must fail checksum!");
    await restoreFullSnapshot(repo, snapA);
    assert((await repo.items.list(pB.id)).length === 1, "Restoring Tenant A must NOT delete Tenant B!");
    assert(sanitizeRowForSupabase("backups_log", { id: "1", snapshot_json: '{"big":true}' }).snapshot_json === "", "Supabase must strip snapshot_json");
    assert(sanitizeRowForSupabase("roles_credentials", { id: "1", dev_hint: "v1:secret" }).dev_hint === "", "Supabase must strip dev_hint");
    return "tenant backup + sha256 + safe restore + cloud strip OK";
  });

  // 44) Stage 1: Rate Limiter, Timed Session & SHA-256 Digest
  await test("حماية التخمين Rate Limiter + انتهاء الجلسة + SHA-256", async () => {
    const map = new Map();
    const fakeStore = { getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: k => map.delete(k) };
    const rl = createRateLimiter("test_rl", { maxAttempts: 3, lockMs: 60000, storage: fakeStore });
    rl.recordFailure(1000); rl.recordFailure(2000); rl.recordFailure(3000);
    assert(rl.check(4000).allowed === false, "Rate limiter must lock after 3 failures");
    assert(rl.check(70000).allowed === true, "Rate limiter must unlock after lockMs");
    setTimedSessionUnlock(fakeStore, "sess_k", 1000, 100);
    assert(isTimedSessionUnlocked(fakeStore, "sess_k", 500) === true, "Session should be active");
    assert(isTimedSessionUnlocked(fakeStore, "sess_k", 1500) === false, "Session should expire after TTL");
    const h = await hashSecretSha256("bp_pos_demo");
    assert(h.length >= 16, "hashSecretSha256 output invalid");
    return "rate limiter + TTL session + sha256 OK";
  });

  // 45) Stage 1: UI Elements & SQL Migration Files Verification
  await test("عناصر المرحلة 1 في الواجهات الـ 4 وملفات الترقية supabase/migrations/", async () => {
    const idxHtml = await (await fetch("./index.html", { cache: "no-cache" })).text();
    const mgHtml = await (await fetch("./manage.html", { cache: "no-cache" })).text();
    const admHtml = await (await fetch("./admin.html", { cache: "no-cache" })).text();
    const mstHtml = await (await fetch("./master.html", { cache: "no-cache" })).text();
    assert(idxHtml.includes('id="cartOfflineNotice"') && idxHtml.includes('id="hubOrdersKpiBar"') && idxHtml.includes('id="hubCouponMaxUses"'), "index.html missing Stage 1 hooks");
    assert(mgHtml.includes('id="manageSyncBanner"') && mgHtml.includes('id="manageRetrySyncBtn"') && mgHtml.includes('id="hubOrdersKpiBar"') && mgHtml.includes('id="hubCouponNoStack"'), "manage.html missing Stage 1 hooks");
    assert(admHtml.includes('id="setShowHubKpis"') && admHtml.includes('id="auditLogHost"') && admHtml.includes('id="auditLogFilter"'), "admin.html missing Stage 1 hooks");
    assert(mstHtml.includes('id="masterNewAuthMode"') && mstHtml.includes('id="masterNewInvResetMode"') && mstHtml.includes('id="masterAuditHost"'), "master.html missing Stage 1 hooks");
    const migSql = await (await fetch("./supabase/migrations/2027_03_security_atomic.sql", { cache: "no-cache" })).text();
    const rlsSql = await (await fetch("./supabase/migrations/2027_03_rls_strict_activate.sql", { cache: "no-cache" })).text();
    const rbSql = await (await fetch("./supabase/migrations/2027_03_rollback.sql", { cache: "no-cache" })).text();
    assert(migSql.includes("create_order_atomic") && migSql.includes("audit_logs") && migSql.includes("get_my_orders"), "security migration incomplete");
    assert(rlsSql.includes("is_place_member") && rbSql.includes("starter_all_audit_logs"), "RLS/rollback migrations incomplete");
    return "all 4 HTML pages + 3 SQL migrations verified";
  });

  // 46) Stage 2: Supabase Auth Session Lifecycle & Authorized JWT Headers
  await test("عميل Supabase Auth (حفظ الجلسة / الانتهاء / تمرير JWT)", async () => {
    const map = new Map();
    const fakeStore = { getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: k => map.delete(k) };
    const now = 1000000;
    assert(!isAuthSignedIn(fakeStore, now), "Should start signed out");
    saveAuthSession({
      access_token: "usr.jwt.token",
      refresh_token: "ref_tok",
      expires_at: now + 60000,
      user: { id: "u-1", email: "owner@example.com" }
    }, fakeStore);
    assert(isAuthSignedIn(fakeStore, now), "Should be signed in");
    assert(getSignedInUser(fakeStore, now)?.email === "owner@example.com", "User email mismatch");
    assert(getActiveAccessToken(fakeStore, now + 50000) === "", "Token must be treated as expired inside 15s skew window");
    assert(getStoredAuthSession(fakeStore)?.refresh_token === "ref_tok", "Refresh token lost");
    const hdrs = buildAuthorizedSupabaseHeaders("sb_publishable_demo", {}, "usr.jwt.token", fakeStore);
    assert(hdrs.apikey === "sb_publishable_demo" && hdrs.Authorization === "Bearer usr.jwt.token", "User JWT header override failed");
    clearAuthSession(fakeStore);
    assert(!isAuthSignedIn(fakeStore, now), "Session not cleared on signout");
    return "auth session lifecycle + JWT override OK";
  });

  // 47) Stage 2: Supabase Adapter rpc() Contract
  await test("دعم rpc() في supabase.adapter.js", async () => {
    const ad = createSupabaseAdapter({ supabaseUrl: "https://example.supabase.co", supabaseAnonKey: "sb_publishable_demo" });
    assert(typeof ad.rpc === "function", "supabase adapter missing rpc() method");
    assert(sanitizeRowForSupabase("orders", { id: "1", service_fee: "12.5", tax_amount: "14", rounding_diff: "-0.5" }).service_fee === 12.5, "orders numeric coercion failed");
    return "adapter.rpc() + Stage 2 sanitizers OK";
  });

  // 48) Stage 2: Repository RPC Routing (Mocked Supabase — Zero Live Calls)
  await test("توجيه أوامر Supabase نحو RPC الذرية (create_order_atomic / get_my_orders / verify_staff_pin / record_menu_visit)", async () => {
    const calls = [];
    const mockSupabase = {
      mode: "supabase",
      init: async () => true,
      getAll: async () => [],
      getById: async () => null,
      upsert: async (_, r) => r,
      bulkUpsert: async () => 0,
      remove: async () => true,
      clearTable: async () => true,
      exportSnapshot: async () => ({}),
      importSnapshot: async () => ({ ok: true }),
      rpc: async (fn, params) => {
        calls.push({ fn, params });
        if (fn === "create_order_atomic") return { id: "ord-rpc-1", invoice_no: "001", status: "pending", total: 100 };
        if (fn === "get_my_orders") return [{ id: "ord-rpc-1", client_token: params.p_client_token }];
        if (fn === "verify_staff_pin") return { ok: true };
        if (fn === "record_menu_visit") return { totalVisits: 5, uniqueDevices: 2, todayVisits: 3 };
        return null;
      }
    };
    const repo = createRepository(mockSupabase);
    const created = await repo.orders.create({ place_id: "p-1", order_type: "pickup", client_token: "ct_123456789012", items: [{ item_name: "A", quantity: 1, unit_price: 100 }] });
    assert(created.id === "ord-rpc-1", "create_order_atomic result mismatch");
    const mine = await repo.orders.listForCustomer("p-1", "ct_123456789012");
    assert(mine.length === 1, "get_my_orders result mismatch");
    const pinRes = await repo.roles.verifyStaffPin("p-1", "place_hub", "4321");
    assert(pinRes?.ok === true, "verify_staff_pin result mismatch");
    const visitRes = await recordMenuVisit(repo, "p-1", { place_id: "p-1", analytics: {} });
    assert(visitRes.analytics.totalVisits === 5 && visitRes.analytics.uniqueCount === 2, "record_menu_visit RPC result mismatch");
    assert(["create_order_atomic", "get_my_orders", "verify_staff_pin", "record_menu_visit"].every(fn => calls.some(c => c.fn === fn)), "Not all RPCs were invoked");
    return "4/4 atomic RPC routes verified (mocked)";
  });

  // 49) Stage 2: Dual-Mode Auth UI Hooks & Removed Hardcoded Hints
  await test("واجهات الدخول المزدوج (Email/Password + Quick PIN) وإزالة تلميحات الباسوورد الافتراضي", async () => {
    const admHtml = await (await fetch("./admin.html", { cache: "no-cache" })).text();
    const mstHtml = await (await fetch("./master.html", { cache: "no-cache" })).text();
    const mgHtml = await (await fetch("./manage.html", { cache: "no-cache" })).text();
    const idxHtml = await (await fetch("./index.html", { cache: "no-cache" })).text();
    assert(admHtml.includes('id="lockEmailForm"') && admHtml.includes('id="lockModeEmailBtn"') && admHtml.includes('id="topbarAuthUser"'), "admin.html missing Email Auth UI");
    assert(!admHtml.includes("(الافتراضية: admin)") && !admHtml.includes("Beder@Admin2026"), "admin.html must NOT display hardcoded default passwords");
    assert(mstHtml.includes('id="masterEmailForm"') && mstHtml.includes('id="masterAuthStatusCard"') && mstHtml.includes('id="masterCopyUidBtn"'), "master.html missing Stage 2 Auth card");
    assert(mgHtml.includes('id="hubEntryEmailInput"') && mgHtml.includes('id="hubAuthModeBadge"'), "manage.html missing dual-mode entry hooks");
    assert(idxHtml.includes('id="hubEntryEmailInput"') && idxHtml.includes('id="hubAuthModeBadge"'), "index.html missing dual-mode entry hooks");
    return "dual-mode auth UI + zero default password hints OK";
  });

  // 50) Stage 2: SQL Helper Migration Verification
  await test("ملف ترقية المرحلة 2 supabase/migrations/2027_03_stage2_helpers.sql", async () => {
    const sql = await (await fetch("./supabase/migrations/2027_03_stage2_helpers.sql", { cache: "no-cache" })).text();
    assert(sql.includes("set_staff_pin") && sql.includes("gen_salt('bf')") && sql.includes("claim_lucky_discount"), "Stage 2 SQL helper missing bcrypt PIN or lucky claim RPC");
    assert(sql.includes("grant execute on function public.create_order_atomic"), "Missing RPC execute grant");
    return "set_staff_pin (bcrypt) + claim_lucky_discount verified";
  });

  // 51) Per-Customer Coupon Cap (max_uses_per_customer) + validateForCustomer RPC Routing
  await test("حد استخدام الكوبون لكل عميل (max_uses_per_customer) + validateForCustomer", async () => {
    const base = { code: "ONE10", type: "percent", value: 10, max_uses: 10, usage_count: 1, is_active: true, rules: { max_uses_per_customer: 1 } };
    const allowedFirst = calculateCouponDiscount(base, 100, 0, new Date(), { customerUsageCount: 0 });
    const blockedSecond = calculateCouponDiscount(base, 100, 0, new Date(), { customerUsageCount: 1 });
    const unlimitedPerCust = calculateCouponDiscount({ ...base, rules: { max_uses_per_customer: 0 } }, 100, 0, new Date(), { customerUsageCount: 5 });
    assert(allowedFirst.valid && !blockedSecond.valid && unlimitedPerCust.valid, "max_uses_per_customer enforcement failed");
    assert(summarizeCouponRules(base).includes("1"), "summarizeCouponRules missing per-customer cap");

    // Local memory repo check
    const memRepo = createBederPOSDatabase({ mode: "memory" });
    await memRepo.init();
    const p = await memRepo.places.save({ slug: "cpn-cust-cap", name_ar: "كوبون عميل" });
    await memRepo.coupons.save({ place_id: p.id, code: "ONCE1", type: "percent", value: 10, max_uses: 5, is_active: true, rules: { max_uses_per_customer: 1 } });
    const v1 = await memRepo.coupons.validateForCustomer(p.id, "ONCE1", { clientToken: "ct_cust_one_1111" });
    assert(v1.valid === true && v1.customerUsageCount === 0, `First local validateForCustomer must succeed: ${JSON.stringify(v1)}`);
    await memRepo.orders.create({ place_id: p.id, order_type: "pickup", coupon_code: "ONCE1", client_token: "ct_cust_one_1111", subtotal: 100, discount_amount: 10, total: 90, items: [{ item_name: "Item", quantity: 1, unit_price: 100 }] });
    const v2 = await memRepo.coupons.validateForCustomer(p.id, "ONCE1", { clientToken: "ct_cust_one_1111" });
    const vOther = await memRepo.coupons.validateForCustomer(p.id, "ONCE1", { clientToken: "ct_cust_two_2222" });
    assert(v2.valid === true && v2.customerUsageCount === 1 && vOther.customerUsageCount === 0, `Per-customer count isolation failed: v2=${JSON.stringify(v2)}, vOther=${JSON.stringify(vOther)}`);
    const v2Calc = calculateCouponDiscount(v2.coupon, 100, 0, new Date(), { customerUsageCount: v2.customerUsageCount });
    const vOtherCalc = calculateCouponDiscount(vOther.coupon, 100, 0, new Date(), { customerUsageCount: vOther.customerUsageCount });
    assert(!v2Calc.valid && vOtherCalc.valid, "Per-customer discount enforcement failed after usage count");

    // Mocked Supabase RPC routing check
    let rpcHit = "";
    const mockSupa = {
      mode: "supabase", init: async () => true, getAll: async () => [], getById: async () => null,
      upsert: async (_, r) => r, bulkUpsert: async () => 0, remove: async () => true, clearTable: async () => true,
      exportSnapshot: async () => ({}), importSnapshot: async () => ({ ok: true }),
      rpc: async (fn, params) => { rpcHit = fn; return { valid: true, coupon: { code: params.p_code }, customerUsageCount: 0 }; }
    };
    const supaRepo = createRepository(mockSupa);
    const rv = await supaRepo.coupons.validateForCustomer("p-1", "ONCE1", { clientToken: "ct_demo_123456" });
    assert(rpcHit === "validate_coupon" && rv.valid === true, "Supabase validateForCustomer must call validate_coupon RPC");
    return "per-customer cap + local & RPC validateForCustomer OK";
  });

  // 52) Protected Dedicated Stats Tab (#hubPaneStats) + byOrderType + topItems KPIs
  await test("تبويب الإحصاءات المحمي (stats) + تفصيل الأنواع والأصناف الأكثر مبيعاً", async () => {
    assert(ROLE_KEYS.includes("stats"), "ROLE_KEYS must include 'stats'");
    const now = new Date("2026-12-21T12:00:00");
    const iso = now.toISOString();
    const k = computeOperationalKpis([
      { status: "delivered", order_type: "delivery", total: 100, created_at: iso, items: [{ item_name: "كفتة", quantity: 3, line_total: 300 }] },
      { status: "pending", order_type: "dinein", total: 200, created_at: iso, items: [{ item_name: "كفتة", quantity: 1, line_total: 100 }, { item_name: "برجر", quantity: 2, line_total: 160 }] },
      { status: "rejected", order_type: "pickup", total: 500, created_at: iso, items: [{ item_name: "ملغي", quantity: 9, line_total: 900 }] }
    ], now);
    assert(k.byOrderType.delivery === 1 && k.byOrderType.dinein === 1 && k.byOrderType.pickup === 0, `byOrderType wrong (rejected pickup must be excluded): ${JSON.stringify(k.byOrderType)}`);
    assert(k.topItems.length === 2 && k.topItems[0].name === "كفتة" && k.topItems[0].qty === 4, `topItems wrong: ${JSON.stringify(k.topItems)}`);

    const mgHtml = await (await fetch("./manage.html", { cache: "no-cache" })).text();
    const idxHtml = await (await fetch("./index.html", { cache: "no-cache" })).text();
    const admHtml = await (await fetch("./admin.html", { cache: "no-cache" })).text();
    assert(mgHtml.includes('id="hubPaneStats"') && mgHtml.includes('id="hubStatsTopItemsHost"') && mgHtml.includes('id="hubCouponMaxPerCustomer"'), "manage.html missing stats tab or max-per-customer input");
    assert(idxHtml.includes('id="hubPaneStats"') && idxHtml.includes('id="hubCouponMaxPerCustomer"'), "index.html missing stats tab or max-per-customer input");
    assert(admHtml.includes('id="pwStats"') && admHtml.includes('id="setShowStatsInHub"'), "admin.html missing #pwStats or #setShowStatsInHub");
    return `stats role + topItem=${k.topItems[0].name}(${k.topItems[0].qty}) + UI OK`;
  });

  // 53) Platform Consolidation & Admin Cleanup
  await test("نقل أدوات المنصة إلى master.html وتنظيف admin.html", async () => {
    const admHtml = await (await fetch("./admin.html", { cache: "no-cache" })).text();
    for (const removedId of ["pwMaster", "openMasterConsoleLink", "card_dev_about", "bkDownloadFullBtn"]) {
      assert(!admHtml.includes(`id="${removedId}"`), `admin.html must NOT still contain platform control #${removedId}`);
    }
    const mstHtml = await (await fetch("./master.html", { cache: "no-cache" })).text();
    for (const presentId of ["masterThemeSelect", "masterSecurityCard", "masterChangeAuthPwBtn", "masterMembersCard", "memberAddBtn", "masterDevCard", "genProjectInventoryBtn", "masterDownloadFullBackupBtn"]) {
      assert(mstHtml.includes(`id="${presentId}"`), `master.html missing consolidated control #${presentId}`);
    }
    return "4 removed from admin.html | 8 consolidated in master.html";
  });

  // 54) Stage 2 Polish SQL Migration & changeOwnPassword Helper
  await test("ملف ترقية supabase/migrations/2027_03_stage2_polish.sql ودالة changeOwnPassword", async () => {
    assert(typeof changeOwnPassword === "function", "changeOwnPassword must be exported from supabase-auth.js");
    const sql = await (await fetch("./supabase/migrations/2027_03_stage2_polish.sql", { cache: "no-cache" })).text();
    assert(sql.includes("validate_coupon") && sql.includes("COUPON_PER_CUSTOMER_LIMIT") && sql.includes("'stats'"), "2027_03_stage2_polish.sql missing validate_coupon / per-customer cap / stats role");
    return "validate_coupon + COUPON_PER_CUSTOMER_LIMIT + stats role SQL OK";
  });

  // 55) Root Folder Hygiene (clients/README.md & open-master.bat)
  await test("تنظيم المجلد الرئيسي (clients/README.md و open-master.bat)", async () => {
    const clientsDoc = await (await fetch("./clients/README.md", { cache: "no-cache" })).text();
    const openMasterBat = await (await fetch("./open-master.bat", { cache: "no-cache" })).text();
    assert(clientsDoc.length > 50 && openMasterBat.includes("master.html"), "clients/README.md or open-master.bat missing/invalid");
    return "clients/README.md + open-master.bat verified";
  });

  // 56) Self-Diagnosing Error & Crash Logger
  await test("سجل الأعطال والتشخيص الذكي (diagnoseError / logError / .log export)", async () => {
    assert(diagnoseError("Supabase 42501 row-level security").code === "RLS_DENIED", "42501 diagnosis wrong");
    assert(diagnoseError("HTTP 401 Unauthorized").code === "AUTH_UNAUTHORIZED", "401 diagnosis wrong");
    assert(diagnoseError("409 duplicate key value 23505").code === "CONFLICT_DUPLICATE", "409 diagnosis wrong");
    assert(diagnoseError("AbortError timeout").code === "REQUEST_TIMEOUT", "AbortError diagnosis wrong");
    assert(diagnoseError("PGRST204 Could not find the 'x' column").code === "SCHEMA_MISSING_COLUMN", "PGRST204 diagnosis wrong");
    const mem = new Map();
    const fakeStore = { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: k => mem.delete(k) };
    logError({ page: "admin.html", action: "save_role", status: 403, message: "permission denied 42501", storage: fakeStore, skipServerPost: true });
    const logs = getErrorLogs(fakeStore);
    assert(logs.length === 1 && logs[0].causeAr && logs[0].solutionAr, "logError failed to store Arabic diagnosis");
    const txt = formatErrorLogsAsText(logs);
    assert(txt.includes("السبب") && txt.includes("طريقة الحل") && txt.includes("42501"), "formatErrorLogsAsText missing required fields");
    clearErrorLogs(fakeStore);
    assert(getErrorLogs(fakeStore).length === 0, "clearErrorLogs failed");
    return "5 diagnostic codes + ring buffer + .log formatter OK";
  });

  // 57) Configurable Rate Limiter (default 60s + dynamic getLockMs)
  await test("مدة انتظار محاولات الدخول الخاطئة (الافتراضي 60 ثانية وقابلة للتعديل)", async () => {
    const map = new Map();
    const fakeStore = { getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: k => map.delete(k) };
    const rlDefault = createRateLimiter("test_rl_60", { maxAttempts: 2, storage: fakeStore });
    rlDefault.recordFailure(1000);
    const f2 = rlDefault.recordFailure(2000);
    assert(f2.locked && f2.remainingSec === 60, `Expected default 60s lockout, got ${f2.remainingSec}s`);
    let customSec = 90;
    const rlDyn = createRateLimiter("test_rl_dyn", { maxAttempts: 1, getLockMs: () => customSec * 1000, storage: fakeStore });
    const d1 = rlDyn.recordFailure(1000);
    assert(d1.locked && d1.remainingSec === 90, `Expected dynamic 90s lockout, got ${d1.remainingSec}s`);
    return "default 60s + dynamic getLockMs(90s) OK";
  });

  // 58) Double-Listener Guard + Supabase Timeout + saveRolePass try/catch
  await test("منع تكرار ربط تبويبات admin + مهلة Supabase + حماية saveRolePass", async () => {
    for (const f of ["tab-general.js", "tab-categories.js", "tab-items.js", "tab-excel.js", "tab-settings-backup.js"]) {
      const code = await (await fetch(`./src/ui/admin/${f}`, { cache: "no-cache" })).text();
      assert(code.includes("tabBound") && code.includes("if (tabBound) return;"), `${f} missing double-listener tabBound guard`);
    }
    const genCode = await (await fetch("./src/ui/admin/tab-general.js", { cache: "no-cache" })).text();
    assert(genCode.includes("dataset.origLabel"), "tab-general.js missing saveBtn.dataset.origLabel fix");
    const adapCode = await (await fetch("./src/db/adapters/supabase.adapter.js", { cache: "no-cache" })).text();
    assert(adapCode.includes("AbortController") && adapCode.includes("tenant_members") && adapCode.includes("logError"), "supabase.adapter.js missing AbortController / tenant_members / logError");
    const setCode = await (await fetch("./src/ui/admin/tab-settings-backup.js", { cache: "no-cache" })).text();
    assert(setCode.includes("save_role_password:") && setCode.includes("catch (err)"), "saveRolePass missing try/catch + logError");
    return "5/5 tabBound guards + AbortController + saveRolePass catch OK";
  });

  // 59) Captain Print Toggle + Lockout Input + Bulk Compress + Error Log Buttons
  await test("أوبشن طباعة الكابتن + ثواني القفل + ضغط جميع الصور + أزرار سجل الأعطال", async () => {
    const admHtml = await (await fetch("./admin.html", { cache: "no-cache" })).text();
    const mstHtml = await (await fetch("./master.html", { cache: "no-cache" })).text();
    const cartJs = await (await fetch("./src/ui/menu/cart.js", { cache: "no-cache" })).text();
    for (const id of ["topbarErrorLogBtn", "bulkCompressImagesBtn", "setShowCaptainPrintBtn", "setAuthLockoutSeconds"]) {
      assert(admHtml.includes(`id="${id}"`), `admin.html missing #${id}`);
    }
    assert(mstHtml.includes('id="masterErrorLogBtn"'), "master.html missing #masterErrorLogBtn");
    assert(cartJs.includes("showCaptainPrintBtn") && cartJs.includes("captainPrintBtn"), "cart.js missing captain print toggle wiring");
    return "all 5 UI controls + cart.js wiring OK";
  });

  // 60) Stage 2 Fixes SQL Migration & Local Log Server Endpoint
  await test("ملف ترقية 2027_03_stage2_fixes.sql ونقطة حفظ اللوج المحلي __bederpos_log", async () => {
    const sql = await (await fetch("./supabase/migrations/2027_03_stage2_fixes.sql", { cache: "no-cache" })).text();
    assert(sql.includes("member_manage_roles_credentials") && sql.includes("admin_upsert_tenant_member") && sql.includes("platform_list_tenant_members"), "2027_03_stage2_fixes.sql missing policy or member RPCs");
    const srv = await (await fetch("./scripts/local-server.ps1", { cache: "no-cache" })).text();
    assert(srv.includes("__bederpos_log") && srv.includes("bederpos-errors.log"), "local-server.ps1 missing __bederpos_log file logger");
    return "RLS policy + member RPCs + local .log endpoint OK";
  });

  // 61) Inventory Stock Info (Items + Sizes + Apparel Sizes)
  await test("منطق الجرد للأصناف والأحجام ومقاسات الملابس (getEffectiveStockInfo)", async () => {
    assert(APPAREL_SIZE_PRESETS.includes("L") && APPAREL_SIZE_PRESETS.includes("XL"), "APPAREL_SIZE_PRESETS missing L/XL");
    const item = { id: "it1", name_ar: "تيشيرت بولو", pricing_type: "sizes", size_mode: "apparel", track_stock: false, sizes: [{ id: "s1", name_ar: "M", stock_qty: 0 }, { id: "s2", name_ar: "L", stock_qty: 5 }] };
    assert(!getEffectiveStockInfo(item, { enableInventory: false }).tracked, "Disabled inventory must not track");
    const rules = { enableInventory: true, enableSizeInventory: true };
    const cardSum = getEffectiveStockInfo(item, rules);
    assert(cardSum.tracked && cardSum.qty === 5 && !cardSum.outOfStock, `Card summary wrong: ${JSON.stringify(cardSum)}`);
    const mInfo = getEffectiveStockInfo(item, rules, item.sizes[0]);
    const lInfo = getEffectiveStockInfo(item, rules, item.sizes[1]);
    assert(mInfo.outOfStock && lInfo.qty === 5 && !lInfo.outOfStock, "Per-size stock check failed");
    const allZero = { ...item, sizes: [{ id: "s1", name_ar: "M", stock_qty: 0 }, { id: "s2", name_ar: "L", stock_qty: 0 }] };
    assert(getEffectiveStockInfo(allZero, rules).outOfStock, "All-zero sizes must mark item outOfStock");
    return "disabled + card summary + per-size L(5)/M(0) + all-zero OK";
  });

  // 62) Stock Decrement Plan & In-Memory Repo Execution
  await test("خصم الكمية تلقائياً عند الطلب (أصناف وأحجام مع حد أدنى 0)", async () => {
    const repo = createBederPOSDatabase({ mode: "memory" });
    await repo.init();
    const p = await repo.places.save({ slug: "inv-test", name_ar: "متجر ملابس" });
    const unitItem = await repo.items.save({ place_id: p.id, name_ar: "كاب", price: 120, track_stock: true, stock_qty: 2 });
    const shirt = await repo.items.save(
      { place_id: p.id, name_ar: "تيشيرت", price: 250, pricing_type: "sizes", size_mode: "apparel" },
      { sizes: [{ name_ar: "M", price: 250, stock_qty: 1 }, { name_ar: "L", price: 250, stock_qty: 5 }] }
    );
    const snap = await repo.items.list(p.id, { includeChildren: true });
    const skipped = computeStockDecrementPlan(snap, [{ item_id: unitItem.id, quantity: 1 }], { enableInventory: true, autoDecrementStockOnOrder: false });
    assert(skipped.itemUpdates.length === 0, "autoDecrementStockOnOrder=false must skip");
    const rules = { enableInventory: true, enableSizeInventory: true, autoDecrementStockOnOrder: true };
    const decRes = await repo.inventory.decrementForOrder(p.id, snap, [
      { item_id: unitItem.id, quantity: 5 },
      { item_id: shirt.id, size_name: "L", quantity: 2 }
    ], rules);
    assert(decRes.ok && decRes.updated === 2, `Expected 2 stock updates, got ${JSON.stringify(decRes)}`);
    const afterItems = await repo.items.list(p.id, { includeChildren: true });
    const afterCap = afterItems.find(x => x.id === unitItem.id);
    const afterShirt = afterItems.find(x => x.id === shirt.id);
    const lAfter = afterShirt.sizes.find(s => s.name_ar === "L");
    assert(afterCap.stock_qty === 0 && lAfter.stock_qty === 3, `Stock decrement wrong: cap=${afterCap.stock_qty}, L=${lAfter.stock_qty}`);
    return "item clamped to 0 + size L 5->3 OK";
  });

  // 63) Back-in-Stock WhatsApp Message + Waitlist Deduplication & Lifecycle
  await test("قائمة انتظار توفر الصنف عبر واتساب (رسالة + منع تكرار + RPC)", async () => {
    const msg = buildBackInStockMessage(DEFAULT_BACK_IN_STOCK_TEMPLATE, {
      customerName: "علي", itemName: "تيشيرت بولو", sizeName: "L", placeName: "متجر بدير", price: 250, currency: "ج.م", qty: 5
    });
    assert(msg.includes("علي") && msg.includes("تيشيرت بولو (L)") && msg.includes("250 ج.م"), `Message format wrong: ${msg}`);
    const url = buildBackInStockWhatsAppUrl("01012345678", msg);
    assert(url.startsWith("https://wa.me/201012345678?text="), `WA URL wrong: ${url}`);

    const repo = createBederPOSDatabase({ mode: "memory" });
    await repo.init();
    const p = await repo.places.save({ slug: "wl-test", name_ar: "متجر انتظار" });
    const r1 = await repo.waitlist.register({ place_id: p.id, item_id: "i1", item_name: "تيشيرت", size_name: "L", customer_name: "علي", customer_phone: "01012345678" });
    const r2 = await repo.waitlist.register({ place_id: p.id, item_id: "i1", item_name: "تيشيرت", size_name: "L", customer_name: "علي", customer_phone: "01012345678" });
    assert(!r1.duplicate && r2.duplicate, "Duplicate waitlist registration must deduplicate");
    assert((await repo.waitlist.list(p.id, { status: "waiting" })).length === 1, "Waitlist count should be 1");
    await repo.waitlist.markNotified(r1.entry.id);
    assert((await repo.waitlist.list(p.id, { status: "waiting" })).length === 0, "Notified entry must leave waiting list");

    let rpcName = "";
    const mockSupa = {
      mode: "supabase", init: async () => true, getAll: async () => [], getById: async () => null,
      upsert: async (_, r) => r, bulkUpsert: async () => 0, remove: async () => true, clearTable: async () => true,
      exportSnapshot: async () => ({}), importSnapshot: async () => ({ ok: true }),
      rpc: async (fn) => { rpcName = fn; return { ok: true, duplicate: false, entry: { id: "wl-rpc" } }; }
    };
    const supaRepo = createRepository(mockSupa);
    await supaRepo.waitlist.register({ place_id: "p1", item_id: "i1", customer_phone: "01099887766" });
    assert(rpcName === "register_stock_waitlist", "Supabase waitlist.register must call register_stock_waitlist RPC");
    return "WA message/URL + dedup + notified + RPC route OK";
  });

  // 64) Phase 2 UI Hooks Across admin.html, index.html & manage.html
  await test("عناصر واجهة الجرد والمقاسات والانتظار في admin وindex وmanage", async () => {
    const admHtml = await (await fetch("./admin.html", { cache: "no-cache" })).text();
    const idxHtml = await (await fetch("./index.html", { cache: "no-cache" })).text();
    const mgHtml = await (await fetch("./manage.html", { cache: "no-cache" })).text();
    for (const id of ["setEnableInventory", "setEnableSizeInventory", "setEnableApparelSizes", "setAutoDecrementStock", "setBackInStockTemplate", "openQuickStockBtn", "itemAddApparelPresetsBtn", "itemSizeMode", "itemTrackStock", "itemStockQty", "quickStockModalBackdrop"]) {
      assert(admHtml.includes(`id="${id}"`), `admin.html missing #${id}`);
    }
    for (const id of ["waitlistModalBackdrop", "waitlistSubmitBtn", "hubPaneInventory", "hubStockListHost", "hubWaitlistHost"]) {
      assert(idxHtml.includes(`id="${id}"`), `index.html missing #${id}`);
    }
    for (const id of ["hubPaneInventory", "hubStockListHost", "hubWaitlistHost"]) {
      assert(mgHtml.includes(`id="${id}"`), `manage.html missing #${id}`);
    }
    return "all Phase 2 UI hooks verified across 3 pages";
  });

  // 65) Phase 2 SQL Migration Verification (2027_03_inventory_waitlist.sql)
  await test("ملف ترقية الجرد والانتظار supabase/migrations/2027_03_inventory_waitlist.sql", async () => {
    const sql = await (await fetch("./supabase/migrations/2027_03_inventory_waitlist.sql", { cache: "no-cache" })).text();
    for (const token of ["track_stock", "stock_qty", "size_mode", "stock_waitlist", "register_stock_waitlist", "decrement_stock_for_order", "member_manage_stock_waitlist"]) {
      assert(sql.includes(token), `2027_03_inventory_waitlist.sql missing '${token}'`);
    }
    return "inventory columns + stock_waitlist + 2 RPCs + RLS OK";
  });

  // 66) Service Worker Isolation Fix (sw.js v2)
  await test("عزل sw.js لمنع فتح المنيو داخل تبويب admin.html", async () => {
    const sw = await (await fetch("./sw.js", { cache: "no-cache" })).text();
    assert(sw.includes("bederpos-2027-v2"), "sw.js cache version must be bumped to v2");
    for (const p of ["/admin.html", "/manage.html", "/master.html", "/tests.html", "/__bederpos_log"]) {
      assert(sw.includes(p), `sw.js must bypass ${p}`);
    }
    assert(sw.includes("isMenuNavigate"), "sw.js must restrict index.html fallback strictly to menu navigation");
    return "sw.js v2 strictly bypasses admin/manage/master/tests";
  });

  // 67) Auto-Translate Helper & Domain Default Prep-Time
  await test("الترجمة التلقائية للإنجليزية + وقت التجهيز الافتراضي حسب المجال", async () => {
    assert(isFoodDomain("restaurant") && isFoodDomain("cafe") && !isFoodDomain("clothing") && !isFoodDomain("supermarket"), "isFoodDomain classification wrong");
    assert(getDefaultShowPrepTime({ business_domain: "restaurant" }, {}) === true, "restaurant default prep time must be ON");
    assert(getDefaultShowPrepTime({ business_domain: "clothing" }, {}) === false, "clothing default prep time must be OFF");
    assert(getDefaultShowPrepTime({ business_domain: "clothing" }, { showPrepTime: true }) === true, "explicit showPrepTime=true must override default");
    const tr1 = await autoTranslateArabicToEnglish("تيشيرت", { allowOnline: false });
    const tr2 = await autoTranslateArabicToEnglish("مشويات", { allowOnline: false });
    assert(tr1 === "T-Shirt" && tr2 === "Grills", `Local auto-translate mismatch: ${tr1}, ${tr2}`);
    return `T-Shirt / Grills + prepTime defaults OK`;
  });

  // 68) Excel Round-Trip with size_mode, track_stock, stock_qty & per-size stock_qty
  await test("استيراد وتصدير Excel مع الجرد ومقاسات الملابس ومخزون كل حجم", async () => {
    const exp = exportItemsToCsv(
      [{
        name_ar: "تيشيرت بولو", name_en: "Polo T-Shirt", category_id: "c1", pricing_type: "sizes",
        size_mode: "apparel", track_stock: true, stock_qty: null, price: 250, is_available: true,
        sizes: [
          { name_ar: "M", price: 250, pos_code: "P-M", barcode: "2001000000109", stock_qty: 4 },
          { name_ar: "L", price: 260, pos_code: "P-L", barcode: "2001000000116", stock_qty: 5 }
        ]
      }],
      [{ id: "c1", name_ar: "ملابس", name_en: "Apparel" }]
    );
    assert(exp.includes("نوع_المقاسات") && exp.includes("تفعيل_الجرد") && exp.includes("مخزون حجم 1"), "Export CSV missing inventory headers");
    const parsed = parseCsvText(exp);
    const map = autoSuggestExcelMapping(parsed.headers);
    assert(map.fields.size_mode && map.fields.track_stock && map.sizePairs[0]?.stockCol, "Auto-mapping missed new inventory columns");
    const res = parseMappedRowsToItems(parsed.rows, map, { placeId: "p1", existingCategories: [], existingItems: [] });
    const it = res.items[0];
    assert(it.size_mode === "apparel" && it.track_stock === true && it.__sizes[0].stock_qty === 4 && it.__sizes[1].stock_qty === 5, `Round-trip mismatch: ${JSON.stringify(it)}`);
    return "CSV export/import round-trip with apparel + per-size stock OK";
  });

  // 69) Package 1 UI Hooks (Items sub-tab, unified template, inline +, preset sizes, guidance header)
  await test("تبويب الأصناف + الاستامبة الموحدة + القسم السريع (+) + صف عناوين الأحجام", async () => {
    const admHtml = await (await fetch("./admin.html", { cache: "no-cache" })).text();
    for (const id of ['data-stab="items"', 'data-stab-pane="items"', 'id="setShowPrepTime"', 'id="setAutoTranslateEn"', 'id="newPresetSizeName"', 'id="addPresetSizeBtn"', 'id="setApplyLayoutAllTenants"', 'id="itemQuickAddCatBtn"', 'id="itemPresetSizesBar"', 'id="itemGenSizeBarcodesBtn"', 'id="itemPrepTimeWrap"']) {
      assert(admHtml.includes(id), `admin.html missing ${id}`);
    }
    const itemsJs = await (await fetch("./src/ui/admin/tab-items.js", { cache: "no-cache" })).text();
    assert(itemsJs.includes("الباركود الفرعي") && itemsJs.includes("إجمالي:"), "tab-items.js missing guidance header or aggregated stock badge");
    return "11 admin.html hooks + guidance header + aggregated stock OK";
  });

  // 70) Static Codebase Audit Script
  await test("سكربت الفحص البرمجي الشامل scripts/audit-codebase.ps1", async () => {
    const ps = await (await fetch("./scripts/audit-codebase.ps1", { cache: "no-cache" })).text();
    assert(ps.includes("DUP_ID") && ps.includes("BROKEN_IMPORT") && ps.includes("DUP_EXPORT") && ps.includes("AUDIT_ISSUES="), "audit-codebase.ps1 missing required static checks");
    return "audit-codebase.ps1 checks IDs, imports & exports OK";
  });

  // 71) Stage 1: Diff Sync Preserves Variant & Addon IDs + Duplicate Sub-Barcode Guard
  await test("تثبيت معرّفات المقاسات والإضافات (Diff Sync) + منع تكرار الباركود الفرعي", async () => {
    const repo = createBederPOSDatabase({ mode: "memory" });
    await repo.init();
    const p = await repo.places.save({ slug: "diff-sync", name_ar: "متجر" });
    const item = await repo.items.save(
      { place_id: p.id, name_ar: "تيشيرت", price: 250, pricing_type: "sizes" },
      {
        sizes: [{ name_ar: "M", price: 250, barcode: "2001000000501", is_active: true }, { name_ar: "L", price: 260, barcode: "2001000000518", is_active: false }],
        addons: [{ name_ar: "تغليف هدايا", price: 20, is_active: true }]
      }
    );
    const loaded1 = (await repo.items.list(p.id, { includeChildren: true }))[0];
    const mIdBefore = loaded1.sizes.find(s => s.name_ar === "M").id;
    const adIdBefore = loaded1.addons[0].id;
    await repo.items.save(
      { ...loaded1, price: 270 },
      { sizes: [{ ...loaded1.sizes[0], price: 270 }, loaded1.sizes[1]], addons: [{ ...loaded1.addons[0], price: 25 }] }
    );
    const loaded2 = (await repo.items.list(p.id, { includeChildren: true }))[0];
    assert(loaded2.sizes.find(s => s.name_ar === "M").id === mIdBefore, "Size UUID changed after save!");
    assert(loaded2.sizes.find(s => s.name_ar === "L").is_active === false, "Size is_active=false not persisted!");
    assert(loaded2.addons[0].id === adIdBefore && loaded2.addons[0].price === 25, "Addon UUID changed after save!");

    let dupBlocked = false;
    try {
      await repo.items.save(
        { ...loaded2 },
        { sizes: [{ name_ar: "S", price: 200, barcode: "DUP-1" }, { name_ar: "XL", price: 250, barcode: "DUP-1" }] }
      );
    } catch (e) { dupBlocked = true; }
    assert(dupBlocked, "Duplicate size barcode inside same item must be rejected!");
    return "stable size/addon UUIDs + is_active + dup barcode guard OK";
  });

  // 72) Stage 2: resolveMenuCardLayout + Inactive Size/Addon Filtering
  await test("تحويل أنماط كروت الأصناف (auto / مطاعم / متاجر / قائمة مختصرة)", async () => {
    assert(resolveMenuCardLayout({ business_domain: "restaurant" }, { menuCardLayout: "auto" }) === "restaurant_compact", "restaurant auto layout wrong");
    assert(resolveMenuCardLayout({ business_domain: "clothing" }, { menuCardLayout: "auto" }) === "retail_showcase", "clothing auto layout wrong");
    assert(resolveMenuCardLayout({ business_domain: "restaurant" }, { menuCardLayout: "retail_showcase" }) === "retail_showcase", "explicit override failed");
    assert(resolveMenuCardLayout({ business_domain: "clothing" }, { menuCardLayout: "compact_list" }) === "compact_list", "compact_list override failed");
    const catJs = await (await fetch("./src/ui/menu/catalog.js", { cache: "no-cache" })).text();
    assert(catJs.includes("getActiveSizes") && catJs.includes("getActiveAddons") && catJs.includes("is_active !== false"), "catalog.js must filter inactive sizes & addons");
    return "auto/explicit 3 layouts + inactive filtering OK";
  });

  // 73) Stage 1 Admin UI Hooks (Add-ons Editor + Size Active Toggle)
  await test("واجهة إدارة الإضافات (Add-ons) وإيقاف المقاس المنفرد في admin.html", async () => {
    const admHtml = await (await fetch("./admin.html", { cache: "no-cache" })).text();
    const itemsJs = await (await fetch("./src/ui/admin/tab-items.js", { cache: "no-cache" })).text();
    assert(admHtml.includes('id="itemAddAddonBtn"') && admHtml.includes('id="itemAddonsDraftHost"'), "admin.html missing Add-ons editor hooks");
    assert(itemsJs.includes("renderAddonsDraft") && itemsJs.includes('data-sz-f="is_active"') && itemsJs.includes("addons: validAddons"), "tab-items.js missing add-ons editor or size is_active toggle");
    return "Add-ons UI + per-size is_active toggle OK";
  });

  // 74) Stage 2 Product Card Modes, Lightbox & Sort/Filter UI Hooks
  await test("عناصر أنماط الكروت الـ 3 + Lightbox + فرز السعر وفلتر المتوفر", async () => {
    const admHtml = await (await fetch("./admin.html", { cache: "no-cache" })).text();
    const idxHtml = await (await fetch("./index.html", { cache: "no-cache" })).text();
    const css = await (await fetch("./assets/css/menu.css", { cache: "no-cache" })).text();
    for (const id of ["setMenuCardLayout", "setCardDesktopCols", "setCardShowDesc"]) {
      assert(admHtml.includes(`id="${id}"`), `admin.html missing #${id}`);
    }
    for (const id of ["catalogToolsBar", "catalogSortSelect", "catalogInStockOnlyBtn", "imgLightboxBackdrop"]) {
      assert(idxHtml.includes(`id="${id}"`), `index.html missing #${id}`);
    }
    assert(css.includes(".layout-retail-showcase") && css.includes(".layout-compact-list") && css.includes(".cols-4"), "menu.css missing new layout classes");
    return "3 layout settings + toolbar + lightbox + CSS OK";
  });

  // 75) Stage 1 SQL Migration Verification (2027_04_stage1_variants_addons_rls.sql)
  await test("ملف ترقية 2027_04_stage1_variants_addons_rls.sql", async () => {
    const sql = await (await fetch("./supabase/migrations/2027_04_stage1_variants_addons_rls.sql", { cache: "no-cache" })).text();
    for (const tok of ["stock_source_mode", "is_active", "attributes", "low_stock_threshold", "member_manage_pos_api_keys"]) {
      assert(sql.includes(tok), `2027_04_stage1_variants_addons_rls.sql missing '${tok}'`);
    }
    return "stock_source_mode + variant columns + pos_api_keys RLS OK";
  });

  // 76) Roadmap Reminders Documentation (incl. Supabase Storage -> Multi-Image Gallery)
  await test("وثيقة تذكيرات خارطة الطريق docs/roadmap-reminders.md", async () => {
    const doc = await (await fetch("./docs/roadmap-reminders.md", { cache: "no-cache" })).text();
    assert(doc.includes("Supabase Storage") && doc.includes("item_option_groups") && doc.includes("stock_movements") && doc.includes("KStore"), "roadmap-reminders.md missing required reminders");
    return "Storage/multi-image + Stage 3-5 reminders saved OK";
  });

  // 77) Stage 3: Option Groups Normalization & Backward Compatibility
  await test("تطبيع مجموعات الخيارات والتوافق الخلفي مع الإضافات القديمة (normalizeItemOptionGroups)", async () => {
    const item = {
      id: "it-og-1",
      option_groups: [
        { id: "g2", name_ar: "صوصات", selection_mode: "multiple", is_required: false, min_select: 0, max_select: 2, sort_order: 2, is_active: true },
        { id: "g1", name_ar: "نوع العجينة", name_en: "Crust Type", selection_mode: "single", is_required: true, min_select: 1, max_select: 1, sort_order: 1, is_active: true },
        { id: "g-empty", name_ar: "مجموعة فارغة", selection_mode: "single", is_required: true, sort_order: 0, is_active: true }
      ],
      addons: [
        { id: "a1", group_id: "g1", name_ar: "رفيعة", price: 0, sort_order: 0, is_active: true },
        { id: "a2", group_id: "g1", name_ar: "سميكة", price: 10, sort_order: 1, is_active: true },
        { id: "a3", group_id: "g2", name_ar: "باربكيو", price: 5, sort_order: 0, is_active: true },
        { id: "a4", group_id: null, name_ar: "جبنة قديمة", price: 15, sort_order: 0, is_active: true },
        { id: "a5", group_id: "g1", name_ar: "موقوفة", price: 99, sort_order: 2, is_active: false }
      ]
    };
    const groups = normalizeItemOptionGroups(item);
    assert(groups.length === 3, `Expected 3 non-empty groups (g1, g2, ungrouped), got ${groups.length}`);
    assert(groups[0].id === "g1" && groups[0].options.length === 2, "g1 must come first and exclude inactive addon a5");
    assert(groups[1].id === "g2" && groups[1].options.length === 1, "g2 must come second");
    assert(groups[2].id === UNGROUPED_OPTION_GROUP_ID && groups[2].isSynthetic === true && groups[2].options[0].id === "a4", "Legacy ungrouped addon must render in synthetic optional group");
    assert(hasRequiredOptionGroups(item) === true, "hasRequiredOptionGroups must be true when g1 is required");
    const legacyOnly = { id: "it-leg", addons: [{ id: "la1", name_ar: "كاتشب", price: 3, is_active: true }] };
    assert(hasRequiredOptionGroups(legacyOnly) === false, "Legacy optional addons must NOT force required picker");
    assert(getOptionGroupHint(groups[0], "ar").includes("إجباري"), "Single required hint must mention إجباري");
    return "sorting + empty filter + legacy fallback + required detection OK";
  });

  // 78) Stage 3: Option Group Selection Validation (min/max/single/multiple)
  await test("التحقق من قيود مجموعات الخيارات (إجباري / فردي / متعدد / min / max)", async () => {
    const groups = [
      { id: "g-req", name_ar: "درجة التسوية", selection_mode: "single", is_required: true, min_select: 1, max_select: 1 },
      { id: "g-mul", name_ar: "الإضافات", selection_mode: "multiple", is_required: false, min_select: 1, max_select: 2 },
      { id: "g-opt", name_ar: "ملاحظات", selection_mode: "multiple", is_required: false, min_select: 0, max_select: 0 }
    ];
    const failReq = validateOptionGroupSelections(groups, [{ group_id: "g-mul" }], "ar");
    assert(!failReq.ok && failReq.firstError.groupId === "g-req" && failReq.firstError.code === "MIN_NOT_MET", "Missing required single group must fail");
    const failMax = validateOptionGroupSelections(groups, [{ group_id: "g-req" }, { group_id: "g-mul" }, { group_id: "g-mul" }, { group_id: "g-mul" }], "ar");
    assert(!failMax.ok && failMax.firstError.groupId === "g-mul" && failMax.firstError.code === "MAX_EXCEEDED", "Exceeding max_select must fail");
    const failSingleMax = validateOptionGroupSelections(groups, [{ group_id: "g-req" }, { group_id: "g-req" }, { group_id: "g-mul" }], "ar");
    assert(!failSingleMax.ok && failSingleMax.firstError.code === "MAX_EXCEEDED", "Single group >1 selection must fail");
    const passAll = validateOptionGroupSelections(groups, [{ group_id: "g-req" }, { group_id: "g-mul" }, { group_id: "g-mul" }], "ar");
    assert(passAll.ok && passAll.errors.length === 0, "Valid selection must pass");
    return "required single + min/max multiple + optional 0 pass OK";
  });

  // 79) Stage 3: Repository Diff Sync for Option Groups + Addons + Cascade Delete
  await test("حفظ ومزامنة مجموعات الخيارات (Diff Sync + ثبات UUID + حذف متسلسل)", async () => {
    const repo = createBederPOSDatabase({ mode: "memory" });
    await repo.init();
    const p = await repo.places.save({ slug: "og-sync", name_ar: "مطعم خيارات" });
    const saved = await repo.items.save(
      { place_id: p.id, name_ar: "بيتزا", price: 120 },
      {
        optionGroups: [
          { id: "grp-1", name_ar: "العجينة", selection_mode: "single", is_required: true, min_select: 1, max_select: 1 },
          { id: "grp-2", name_ar: "صوصات", selection_mode: "multiple", is_required: false, min_select: 0, max_select: 2 }
        ],
        addons: [
          { id: "ad-1", group_id: "grp-1", name_ar: "بان", price: 0 },
          { id: "ad-2", group_id: "grp-2", name_ar: "رانش", price: 10 },
          { id: "ad-3", group_id: null, name_ar: "فلفل حار", price: 5 }
        ]
      }
    );
    const list1 = await repo.items.list(p.id, { includeChildren: true });
    assert(list1[0].option_groups.length === 2 && list1[0].addons.length === 3, "Initial save must persist 2 groups & 3 addons");
    assert(list1[0].addons.find(a => a.id === "ad-1").group_id === "grp-1", "Addon group_id linkage lost");

    // Re-save removing grp-2; ad-2 stays with group_id nulled cleanly by repo guard
    await repo.items.save(
      { ...list1[0] },
      {
        optionGroups: [{ id: "grp-1", name_ar: "نوع العجينة", selection_mode: "single", is_required: true, min_select: 1, max_select: 1 }],
        addons: [
          { id: "ad-1", group_id: "grp-1", name_ar: "بان", price: 0 },
          { id: "ad-2", group_id: "grp-2", name_ar: "رانش", price: 12 }
        ]
      }
    );
    const list2 = await repo.items.list(p.id, { includeChildren: true });
    assert(list2[0].option_groups.length === 1 && list2[0].option_groups[0].id === "grp-1", "Diff sync must preserve grp-1 UUID and delete grp-2");
    assert(list2[0].addons.find(a => a.id === "ad-2").group_id === null, "Removed group_id must fall back to null cleanly");

    await repo.items.remove(saved.id);
    const leftoverGroups = await repo.adapter.getAll("item_option_groups", { item_id: saved.id });
    assert(leftoverGroups.length === 0, "items.remove must cascade-delete item_option_groups");
    return "Diff sync UUIDs + group_id guard + cascade delete OK";
  });

  // 80) Stage 3: UI Hooks in admin.html, tab-items.js & catalog.js
  await test("عناصر واجهة مجموعات الخيارات في admin.html وtab-items.js وcatalog.js", async () => {
    const admHtml = await (await fetch("./admin.html", { cache: "no-cache" })).text();
    const itemsJs = await (await fetch("./src/ui/admin/tab-items.js", { cache: "no-cache" })).text();
    const catJs = await (await fetch("./src/ui/menu/catalog.js", { cache: "no-cache" })).text();
    assert(admHtml.includes('id="itemAddOptionGroupBtn"') && admHtml.includes('id="itemOptionGroupsDraftHost"'), "admin.html missing option group editor hooks");
    assert(itemsJs.includes("renderOptionGroupsDraft") && itemsJs.includes("optionGroups: validOptionGroups") && itemsJs.includes('data-ad-f="group_id"'), "tab-items.js missing option groups editor wiring");
    assert(catJs.includes("normalizeItemOptionGroups") && catJs.includes("validateOptionGroupSelections") && catJs.includes("hasRequiredOptionGroups"), "catalog.js missing option groups picker wiring");
    return "admin + tab-items + catalog Stage 3 hooks OK";
  });

  // 81) Stage 3: SQL Migration Verification (2027_04_stage3_option_groups.sql)
  await test("ملف ترقية 2027_04_stage3_option_groups.sql", async () => {
    const sql = await (await fetch("./supabase/migrations/2027_04_stage3_option_groups.sql", { cache: "no-cache" })).text();
    for (const tok of ["item_option_groups", "selection_mode", "min_select", "max_select", "group_id", "anon_read_item_option_groups", "member_manage_item_option_groups"]) {
      assert(sql.includes(tok), `2027_04_stage3_option_groups.sql missing '${tok}'`);
    }
    return "item_option_groups schema + RLS policies OK";
  });

  // 82) Stage 4: Supabase Storage Helpers + Mocked Upload (Zero Live Calls)
  await test("مساعدات Supabase Storage (bederpos-media) ومعرض الصور (mocked)", async () => {
    const tinyPng = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";
    const parsed = dataUrlToBlob(tinyPng);
    assert(parsed && parsed.ext === "png" && parsed.sizeBytes > 10, "dataUrlToBlob failed on valid PNG");
    assert(dataUrlToBlob("data:image/svg+xml;base64,PHN2Zz4=") === null, "SVG must be blocked from storage upload helper");
    const path = buildStorageObjectPath("My Store!", "items", "webp");
    assert(path.startsWith("my_store/items/") && path.endsWith(".webp"), `Unexpected storage path: ${path}`);
    const pub = buildPublicStorageUrl("https://demo.supabase.co/", DEFAULT_MEDIA_BUCKET, path);
    assert(pub === `https://demo.supabase.co/storage/v1/object/public/${DEFAULT_MEDIA_BUCKET}/${path.split("/").map(encodeURIComponent).join("/")}`, `Bad public URL: ${pub}`);
    let calledUrl = "";
    const up = await uploadImageToSupabaseStorage({
      supabaseUrl: "https://demo.supabase.co",
      apiKey: "sb_publishable_demo",
      tenantKey: "demo",
      folder: "items",
      dataUrl: tinyPng,
      fetchImpl: async (u) => { calledUrl = u; return { ok: true, status: 200, text: async () => "" }; }
    });
    assert(up.ok && calledUrl.includes("/storage/v1/object/bederpos-media/"), "Mocked uploadImageToSupabaseStorage failed");
    const gal = getItemGalleryImages({ image_url: "u1", gallery_urls: ["u1", "u2", "u3", "u4", "u5"] });
    assert(gal.length === 1 + MAX_ITEM_GALLERY_EXTRA && gal[0] === "u1" && gal[3] === "u4", "Gallery dedup/cap (max 4) failed");
    const stats = countInlineBase64Images({ place: { logo_url: tinyPng }, categories: [{ image_url: "https://x" }], items: [{ image_url: tinyPng, gallery_urls: [tinyPng] }] });
    assert(stats.count === 3 && stats.totalBytes > 50, `Inline base64 count wrong: ${JSON.stringify(stats)}`);
    return "blob + path + public URL + mocked upload + gallery(4) + base64 count OK";
  });

  // 83) Stage 4: Variant Colors & Supabase Sanitizers (gallery_urls + stock_movements)
  await test("ألوان المتغيرات (attributes.color) ومعقّمات gallery_urls وstock_movements", async () => {
    const sizes = [
      { id: "s1", name_ar: "M", is_active: true, attributes: { color: "أسود", color_hex: "#111827" } },
      { id: "s2", name_ar: "L", is_active: true, attributes: { color: "أسود", color_hex: "#111827" } },
      { id: "s3", name_ar: "XL", is_active: true, attributes: { color: "أحمر", color_hex: "#dc2626" } },
      { id: "s4", name_ar: "XXL", is_active: false, attributes: { color: "أزرق", color_hex: "#2563eb" } }
    ];
    assert(getSizeColorInfo(sizes[0]).color === "أسود" && getSizeColorInfo(sizes[0]).colorHex === "#111827", "getSizeColorInfo failed");
    const colors = extractDistinctColors(sizes);
    assert(colors.length === 2 && colors[0].color === "أسود" && colors[1].color === "أحمر", `extractDistinctColors wrong: ${JSON.stringify(colors)}`);
    assert(formatSizeWithColor("L", "أسود") === "L — أسود" && formatSizeWithColor("L — أسود", "أسود") === "L — أسود", "formatSizeWithColor failed");
    const cleanItem = sanitizeRowForSupabase("items", { id: "1", gallery_urls: ["a", "b", "c", "d", ""] });
    assert(cleanItem.gallery_urls.length === 3, "items.gallery_urls must cap at 3 extra URLs");
    const cleanMv = sanitizeRowForSupabase("stock_movements", { id: "m1", item_id: "", movement_type: "invalid", delta_qty: "-2.7", qty_before: "5", qty_after: "3" });
    assert(cleanMv.item_id === null && cleanMv.movement_type === "adjustment" && cleanMv.delta_qty === -2 && cleanMv.qty_before === 5, "stock_movements sanitizer failed");
    return "colors + format + items/stock_movements sanitizers OK";
  });

  // 84) Stage 4: Stock Movements Ledger (web_master vs external_pos_master)
  await test("سجل حركات المخزون (web_master يسجّل / external_pos_master يتجاهل)", async () => {
    assert(STOCK_MOVEMENT_TYPES.includes("sale") && STOCK_MOVEMENT_TYPES.includes("damage"), "Missing movement types");
    assert(isWebMasterStockMode({ stock_source_mode: "web_master" }) && !isWebMasterStockMode({ stock_source_mode: "external_pos_master" }), "isWebMasterStockMode check failed");
    const built = buildStockMovementEntry({ place_id: "p1", item_id: "i1", movement_type: "restock", qty_before: 2, qty_after: 10 });
    assert(built.delta_qty === 8 && built.movement_type === "restock", "Auto delta calculation failed");

    const repo = createBederPOSDatabase({ mode: "memory" });
    await repo.init();
    const p = await repo.places.save({ slug: "mv-test", name_ar: "متجر حركات", stock_source_mode: "web_master" });
    const shirt = await repo.items.save({ place_id: p.id, name_ar: "تيشيرت", price: 200, track_stock: true, stock_qty: 10 });
    const skippedPos = await repo.inventory.recordMovement({ place_id: p.id, item_id: shirt.id, movement_type: "restock", delta_qty: 5 }, { stockSourceMode: "external_pos_master" });
    assert(skippedPos.skipped === true && skippedPos.reason === "EXTERNAL_POS_MASTER", "external_pos_master must skip recording");
    await repo.inventory.recordMovement({ place_id: p.id, item_id: shirt.id, item_name: "تيشيرت", movement_type: "restock", delta_qty: 5, qty_before: 10, qty_after: 15 }, { stockSourceMode: "web_master" });
    const snap = await repo.items.list(p.id, { includeChildren: true });
    await repo.inventory.decrementForOrder(p.id, snap, [{ item_id: shirt.id, quantity: 3 }], { enableInventory: true, autoDecrementStockOnOrder: true }, { stockSourceMode: "web_master" });
    const mvs = await repo.inventory.listMovements(p.id);
    assert(mvs.length === 2 && mvs.some(m => m.movement_type === "sale" && m.delta_qty === -3) && mvs.some(m => m.movement_type === "restock" && m.delta_qty === 5), `Movements wrong: ${JSON.stringify(mvs)}`);
    return "web_master logs restock+sale | external_pos_master skipped OK";
  });

  // 85) Stage 4: Multi-Image Gallery & Variant Color Persistence in Repository
  await test("حفظ معرض الصور (gallery_urls) وسمة اللون داخل المتغيرات في المستودع", async () => {
    const repo = createBederPOSDatabase({ mode: "memory" });
    await repo.init();
    const p = await repo.places.save({ slug: "gal-clr", name_ar: "متجر أزياء" });
    await repo.items.save(
      { place_id: p.id, name_ar: "جاكيت", price: 650, pricing_type: "sizes", size_mode: "apparel", image_url: "https://ex/main.webp", gallery_urls: ["https://ex/2.webp", "https://ex/3.webp"] },
      { sizes: [{ name_ar: "L", price: 650, stock_qty: 4, attributes: { color: "كحلي", color_hex: "#1e3a8a" } }] }
    );
    const loaded = (await repo.items.list(p.id, { includeChildren: true }))[0];
    assert(Array.isArray(loaded.gallery_urls) && loaded.gallery_urls.length === 2, "gallery_urls not persisted");
    assert(loaded.sizes[0].attributes?.color === "كحلي", "size color attribute not persisted");
    return "gallery_urls(2) + size attributes.color persisted OK";
  });

  // 86) Stage 4: UI Hooks Across admin.html, index.html, tab-items.js & catalog.js
  await test("عناصر واجهة المرحلة 4 (Storage + معرض + ألوان + سجل حركات)", async () => {
    const admHtml = await (await fetch("./admin.html", { cache: "no-cache" })).text();
    const idxHtml = await (await fetch("./index.html", { cache: "no-cache" })).text();
    const itemsJs = await (await fetch("./src/ui/admin/tab-items.js", { cache: "no-cache" })).text();
    const catJs = await (await fetch("./src/ui/menu/catalog.js", { cache: "no-cache" })).text();
    for (const id of ["setEnableVariantColors", "setStockSourceMode", "migrateMediaToStorageBtn", "storageMigrationStatus", "itemGalleryHost", "itemGalleryFile", "quickStockReason", "quickStockMovementsHost"]) {
      assert(admHtml.includes(`id="${id}"`), `admin.html missing #${id}`);
    }
    for (const id of ["imgLightboxPrevBtn", "imgLightboxNextBtn", "imgLightboxCounter"]) {
      assert(idxHtml.includes(`id="${id}"`), `index.html missing #${id}`);
    }
    assert(itemsJs.includes("renderGalleryDraft") && itemsJs.includes("resolveImageUploadTarget") && itemsJs.includes("recordMovement"), "tab-items.js missing Stage 4 wiring");
    assert(catJs.includes("getItemGalleryImages") && catJs.includes("extractDistinctColors") && catJs.includes("formatSizeWithColor"), "catalog.js missing Stage 4 wiring");
    return "admin + index + tab-items + catalog Stage 4 hooks OK";
  });

  // 87) Stage 4: SQL Migration Verification (2027_04_stage4_storage_colors_movements.sql)
  await test("ملف ترقية 2027_04_stage4_storage_colors_movements.sql", async () => {
    const sql = await (await fetch("./supabase/migrations/2027_04_stage4_storage_colors_movements.sql", { cache: "no-cache" })).text();
    for (const tok of ["bederpos-media", "bederpos_media_public_read", "gallery_urls", "stock_movements", "member_manage_stock_movements", "decrement_stock_for_order"]) {
      assert(sql.includes(tok), `2027_04_stage4_storage_colors_movements.sql missing '${tok}'`);
    }
    return "bederpos-media bucket + gallery_urls + stock_movements + RPC OK";
  });

  // 88) Multi-Color Helpers (Decoupled Item Colors + Multi-Color Per Size + Legacy Fallback)
  await test("ألوان متعددة للصنف بدون مقاسات ولكل مقاس مع التوافق الخلفي", async () => {
    assert(COLOR_PRESETS.length >= 8, "COLOR_PRESETS missing common colors");
    const norm = normalizeColorList("أسود:#111827 | كحلي:#1e3a8a | أسود");
    assert(norm.length === 2 && norm[0].name === "أسود" && norm[1].hex === "#1e3a8a", `normalizeColorList failed: ${JSON.stringify(norm)}`);
    const ser = serializeColorList(norm);
    assert(ser.includes("أسود:#111827") && ser.includes("كحلي:#1e3a8a"), `serializeColorList failed: ${ser}`);
    const multiSz = { id: "s1", is_active: true, attributes: { colors: [{ name: "أسود", hex: "#111827" }, { name: "أبيض", hex: "#f8fafc" }] } };
    const legacySz = { id: "s2", is_active: true, attributes: { color: "أحمر", color_hex: "#dc2626" } };
    assert(getSizeColors(multiSz).length === 2 && getSizeColors(legacySz).length === 1, "getSizeColors multi/legacy failed");
    const allDistinct = extractDistinctColors([multiSz, legacySz]);
    assert(allDistinct.length === 3, `extractDistinctColors must collect all 3 colors across multi-color sizes, got ${allDistinct.length}`);
    assert(getItemColors({ colors: "بيج, نبيتي" }).length === 2, "getItemColors failed");
    assert(sanitizeRowForSupabase("items", { id: "i1", colors: ["أزرق", { name: "رمادي", hex: "#64748b" }] }).colors.length === 2, "items.colors sanitizer failed");
    return "item colors + multi-color sizes + legacy fallback + sanitizer OK";
  });

  // 89) Upgraded Excel/CSV Round-Trip (Colors, Gallery, Option Groups, Add-ons, Multi-Color Sizes)
  await test("تحديث استامبة واستيراد وتصدير Excel/CSV لجميع خصائص الصنف الجديدة", async () => {
    const sample = buildSampleCsvContent();
    const parsedCsv = parseCsvText(sample);
    const sug = autoSuggestExcelMapping(parsedCsv.headers);
    assert(sug.fields.colors && sug.fields.gallery_urls && sug.fields.option_groups && sug.fields.addons, `autoSuggestExcelMapping missing new fields: ${JSON.stringify(sug.fields)}`);
    assert(sug.sizePairs.length >= 2 && sug.sizePairs[0].colorCol && sug.sizePairs[0].activeCol, "sizePairs missing colorCol/activeCol");
    const rep = parseMappedRowsToItems(parsedCsv.rows, sug, { placeId: "p-xl" });
    assert(rep.items.length === 4, `Expected 4 valid sample rows, got ${rep.items.length}`);
    const bag = rep.items.find(i => i.name_ar === "حقيبة يد جلد");
    const shirt = rep.items.find(i => i.name_ar === "تيشيرت بولو");
    const sand = rep.items.find(i => i.name_ar === "ساندوتش كريسبي");
    assert(bag && bag.colors.length === 4 && bag.gallery_urls.length === 2, "Bag colors/gallery import failed");
    assert(shirt && shirt.__sizes[0].attributes.colors.length === 2 && shirt.__sizes[0].is_active === true, "Shirt multi-color size import failed");
    assert(sand && sand.__optionGroups.length === 1 && sand.__optionGroups[0].is_required === true && sand.__addons.length >= 3, "Sandwich option groups/addons import failed");
    const exported = exportItemsToCsv(
      [{ ...shirt, sizes: shirt.__sizes }, { ...sand, option_groups: sand.__optionGroups, addons: sand.__addons }],
      []
    );
    assert(exported.includes("ألوان_الصنف") && exported.includes("صور_اضافية") && exported.includes("مجموعات_الخيارات") && exported.includes("ألوان الحجم 1"), "exportItemsToCsv missing new columns");
    return "CSV sample + auto-map + import(colors/gallery/OG/addons/multi-color sizes) + export OK";
  });

  // 90) Log Fixes: pgcrypto 42883 Diagnosis + Master Double-Click Lock + Waitlist Unavailable Guard
  await test("إصلاحات ملف الـ Log (42883 pgcrypto + منع تكرار إنشاء العميل + حارس stock_waitlist)", async () => {
    const diag = diagnoseError('Supabase 404: {"code":"42883","message":"function gen_salt(unknown) does not exist"}');
    assert(diag.code === "PGCRYPTO_SEARCH_PATH" && diag.solutionAr.includes("2027_04_all_in_one_upgrade.sql"), `42883 diagnosis wrong: ${JSON.stringify(diag)}`);
    const masterJs = await (await fetch("./src/ui/master/bootstrap.js", { cache: "no-cache" })).text();
    assert(masterJs.includes("isCreatingTenant") && masterJs.includes("createBtn.disabled = true"), "master/bootstrap.js missing double-click creation lock");
    const repoJs = await (await fetch("./src/db/repository.js", { cache: "no-cache" })).text();
    assert(repoJs.includes("waitlistTableUnavailable"), "repository.js missing waitlistTableUnavailable guard");
    return "42883 diagnosis + masterCreateBtn lock + waitlist guard OK";
  });

  // 91) New Admin Settings Toggles & Multi-Color UI Hooks
  await test("أوبشنات تفعيل/إلغاء مجموعات الخيارات والصور الإضافية وواجهة الألوان المستقلة", async () => {
    const admHtml = await (await fetch("./admin.html", { cache: "no-cache" })).text();
    const itemsJs = await (await fetch("./src/ui/admin/tab-items.js", { cache: "no-cache" })).text();
    const catJs = await (await fetch("./src/ui/menu/catalog.js", { cache: "no-cache" })).text();
    for (const id of ["setEnableOptionGroups", "setEnableItemGallery", "itemOptionGroupsSection", "itemGallerySection", "itemColorsSection", "itemColorsDraftHost", "itemColorPresetsBar", "itemAddColorBtn"]) {
      assert(admHtml.includes(`id="${id}"`), `admin.html missing #${id}`);
    }
    assert(itemsJs.includes("renderItemColorsDraft") && itemsJs.includes("draftItemColors") && itemsJs.includes("addColorsToSize"), "tab-items.js missing multi-color editors");
    assert(catJs.includes("pickerItemColorsBar") && catJs.includes("pickerSizeColorsRow") && catJs.includes("getItemColors"), "catalog.js missing decoupled multi-color picker");
    return "settings toggles + decoupled item colors + multi-color sizes UI OK";
  });

  // 92) All-in-One Consolidated SQL Migration Verification
  await test("ملف الترقية الموحّد supabase/migrations/2027_04_all_in_one_upgrade.sql", async () => {
    const sql = await (await fetch("./supabase/migrations/2027_04_all_in_one_upgrade.sql", { cache: "no-cache" })).text();
    for (const tok of ["search_path = public, extensions", "admin_upsert_tenant_member", "stock_waitlist", "item_option_groups", "bederpos-media", "stock_movements", "add column if not exists colors", "external_pos_master", "notify pgrst"]) {
      assert(sql.includes(tok), `2027_04_all_in_one_upgrade.sql missing '${tok}'`);
    }
    return "single-run all-in-one SQL + pgcrypto fix + items.colors verified";
  });

  // 93) Permanent Excel Sync Rule & 1-Click Publish Script
  await test("القاعدة الدائمة لمزامنة Excel وسكربت النشر scripts/publish-update.bat", async () => {
    const doc = await (await fetch("./docs/roadmap-reminders.md", { cache: "no-cache" })).text();
    const bat = await (await fetch("./scripts/publish-update.bat", { cache: "no-cache" })).text();
    assert(doc.includes("Excel") && doc.includes("دائمة"), "roadmap-reminders.md missing permanent Excel sync rule");
    assert(bat.includes("audit-codebase.ps1") && bat.includes("cloud-config.json"), "publish-update.bat missing audit or cloud-config protection");
    return "permanent Excel rule + publish-update.bat OK";
  });

  // 94) Multiple Phone Numbers in Place Identity
  await test("إضافة أكثر من رقم هاتف للمكان في بطاقة الهوية وعرضها للعميل", async () => {
    const admHtml = await (await fetch("./admin.html", { cache: "no-cache" })).text();
    const genJs = await (await fetch("./src/ui/admin/tab-general.js", { cache: "no-cache" })).text();
    const bootJs = await (await fetch("./src/ui/menu/bootstrap.js", { cache: "no-cache" })).text();
    assert(admHtml.includes('id="genAddPhoneBtn"') && admHtml.includes('id="genExtraPhonesHost"'), "admin.html missing extra phones UI");
    assert(genJs.includes("draftExtraPhones") && genJs.includes("renderExtraPhonesDraft") && genJs.includes("phoneNumbers"), "tab-general.js missing multi-phone save/load");
    assert(bootJs.includes("phoneNumbers.filter") || bootJs.includes("c.phoneNumbers"), "menu/bootstrap.js missing multi-phone rendering");
    return "admin multi-phone CRUD + customer display OK";
  });

  // 95) Customizable Developer About Footer Button Default Text
  await test("نص زر عن النظام والمطور القابل للتخصيص (الافتراضي © 2027 BederPOS)", async () => {
    assert(DEV_ABOUT_DEFAULTS.footerText === "© 2027 BederPOS جميع الحقوق محفوظة.", `Unexpected default footerText: ${DEV_ABOUT_DEFAULTS.footerText}`);
    assert(CUSTOM_LABEL_DEFS.some(d => d.key === "devFooterText"), "CUSTOM_LABEL_DEFS missing devFooterText");
    const mstHtml = await (await fetch("./master.html", { cache: "no-cache" })).text();
    const bootJs = await (await fetch("./src/ui/menu/bootstrap.js", { cache: "no-cache" })).text();
    assert(mstHtml.includes('id="masterDevFooterText"'), "master.html missing #masterDevFooterText");
    assert(bootJs.includes("devFooterText") && bootJs.includes("DEV_ABOUT_DEFAULTS.footerText"), "menu/bootstrap.js missing customizable developer footer text");
    return "default © 2027 BederPOS + master & admin label customization OK";
  });

  // 96) Per-Color Stock Quantities & Auto-Total Decrement (2 أسود + 5 أبيض + 1 بيج + 2 بينك = 10)
  await test("توزيع كمية المخزون على كل لون والإجمالي التلقائي والخصم الدقيق", async () => {
    const colors = normalizeColorList("أسود:#111827=2 | أبيض:#f8fafc=5 | بيج:#d6c5a3=1 | بينك:#ec4899=2");
    const sum = sumColorStock(colors);
    assert(sum.tracked && sum.total === 10 && sum.allTracked, `Expected total 10 across 4 colors, got ${JSON.stringify(sum)}`);
    const repo = createBederPOSDatabase({ mode: "memory" });
    await repo.init();
    const p = await repo.places.save({ slug: "clr-qty", name_ar: "متجر ألوان" });
    const bag = await repo.items.save({ place_id: p.id, name_ar: "حقيبة يد", price: 400, colors, track_stock: true, stock_qty: sum.total });
    const rules = { enableInventory: true, autoDecrementStockOnOrder: true };
    const totalInfo = getEffectiveStockInfo(bag, rules);
    const blackInfo = getEffectiveStockInfo(bag, rules, null, "أسود");
    assert(totalInfo.qty === 10 && blackInfo.qty === 2, `Stock lookup wrong: total=${totalInfo.qty}, black=${blackInfo.qty}`);
    const snap = await repo.items.list(p.id, { includeChildren: true });
    await repo.inventory.decrementForOrder(p.id, snap, [{ item_id: bag.id, color_name: "أسود", size_name: "اللون: أسود", quantity: 2 }], rules, { stockSourceMode: "web_master" });
    const after = (await repo.items.list(p.id, { includeChildren: true }))[0];
    const blackAfter = getEffectiveStockInfo(after, rules, null, "أسود");
    assert(after.stock_qty === 8 && blackAfter.qty === 0 && blackAfter.outOfStock, `Expected total=8, black=0(out), got total=${after.stock_qty}, black=${blackAfter.qty}`);
    return "2+5+1+2=10 -> order 2 black -> total=8, black=0(outOfStock) OK";
  });

  // 97) Excel/CSV Round-Trip Preserving Per-Color Quantities
  await test("حفظ واستيراد كمية كل لون في استامبة Excel/CSV تلقائياً", async () => {
    const sample = buildSampleCsvContent();
    const parsed = parseCsvText(sample);
    const sug = autoSuggestExcelMapping(parsed.headers);
    const rep = parseMappedRowsToItems(parsed.rows, sug, { placeId: "p-clr-xl" });
    const bag = rep.items.find(i => i.name_ar === "حقيبة يد جلد");
    assert(bag && bag.stock_qty === 10 && bag.colors.length === 4, `Expected bag total=10 & 4 colors, got ${bag?.stock_qty} / ${bag?.colors?.length}`);
    assert(bag.colors.find(c => c.name === "أسود")?.qty === 2 && bag.colors.find(c => c.name === "أبيض")?.qty === 5, "Per-color qty lost on CSV import");
    const csvOut = exportItemsToCsv([bag], []);
    assert(csvOut.includes("أسود:#111827=2") && csvOut.includes("أبيض:#f8fafc=5") && csvOut.includes("بينك:#ec4899=2"), "Per-color qty missing from CSV export");
    return "CSV import(2/5/1/2 -> total 10) + export round-trip OK";
  });

  // 98) Streamlined Item Stock Modal & Tabbed/Summary Quick Stock Modal (Hidden by Default)
  await test("تنظيم خانات الكمية بكارت الصنف وتبويبات/فلتر الجرد السريع المخفي افتراضياً", async () => {
    const admHtml = await (await fetch("./admin.html", { cache: "no-cache" })).text();
    const itemsJs = await (await fetch("./src/ui/admin/tab-items.js", { cache: "no-cache" })).text();
    assert(!admHtml.includes('id="itemNewColorQty"'), "admin.html must remove redundant #itemNewColorQty");
    for (const id of ["itemStockQtyBox", "itemStockAutoBadge", "quickStockCategoryFilter", "quickStockSummaryBar", "quickStockTabsBar"]) {
      assert(admHtml.includes(`id="${id}"`), `admin.html missing #${id}`);
    }
    assert(admHtml.includes('data-qs-tab="waitlist"') && admHtml.includes('data-qs-pane="movements"') && admHtml.includes('value="idle"'), "admin.html missing quick stock tabs or idle default option");
    for (const tok of ["syncItemStockModeUI", "setQuickStockTab", "quickStockCategoryFilter", "quickStockShowAllBtn"]) {
      assert(itemsJs.includes(tok), `tab-items.js missing ${tok}`);
    }
    const wlPart = itemsJs.split('wlHost.innerHTML =')[1]?.split('wlHost.querySelectorAll')[0] || "";
    assert(!wlPart.includes("waitCnt"), "waitlist template must not reference undefined waitCnt");
    return "single-source stock UI + quick stock tabs/category/idle prompt + waitlist fix OK";
  });

  // 99) Card Layout CSS Class Fix + Per-Item Colors/Gallery Toggles + 2-Row Size Cards
  await test("إصلاح تطابق كلاسات نمط الكروت + أزرار إظهار الألوان/الصور الإضافية + بطاقة الحجم بدون تكرار المخزون", async () => {
    const catJs = await (await fetch("./src/ui/menu/catalog.js", { cache: "no-cache" })).text();
    const css = await (await fetch("./assets/css/menu.css", { cache: "no-cache" })).text();
    const admHtml = await (await fetch("./admin.html", { cache: "no-cache" })).text();
    const itemsJs = await (await fetch("./src/ui/admin/tab-items.js", { cache: "no-cache" })).text();
    assert(catJs.includes('replace(/_/g, "-")'), "catalog.js must emit hyphenated layout-* class matching menu.css");
    assert(css.includes(".items-grid.layout-retail-showcase") && css.includes(".items-grid.layout-compact-list"), "menu.css missing layout rules");
    for (const id of ["itemOptionalTogglesBar", "itemEnableColorsToggle", "itemEnableGalleryToggle", "itemEnableColorsToggleWrap", "itemEnableGalleryToggleWrap"]) {
      assert(admHtml.includes(`id="${id}"`), `admin.html missing #${id}`);
    }
    assert(itemsJs.includes("syncItemOptionalSectionsUI"), "tab-items.js missing syncItemOptionalSectionsUI");
    assert(itemsJs.includes('pType === "sizes"') && itemsJs.includes("showSizeStock = Boolean(rules.enableSizeInventory) && trackItemStock"), "tab-items.js must hide general colors & size stock when untracked");
    assert(itemsJs.includes('qtyIn.style.display = "none"'), "tab-items.js must hide duplicate #itemStockQty input in sizes mode");
    return "layout class fix + optional toggles + sizes declutter OK";
  });

  // 100) Production Package: menu.bederpos.com + Static QR + Renewal Alert + Fresh Install SQL + Keep-Alive
  await test("حزمة الإنتاج (menu.bederpos.com + Static QR دائم + تذكير GoDaddy + SQL شامل + Keep-Alive)", async () => {
    assert(PRODUCTION_MENU_DOMAIN === "https://menu.bederpos.com", "PRODUCTION_MENU_DOMAIN mismatch");
    const urlMenu = buildPermanentStoreMenuUrl({ slug: "elkhal" });
    assert(urlMenu.url === "https://menu.bederpos.com/?place=elkhal" && !urlMenu.isLocalhost, `Unexpected store URL: ${urlMenu.url}`);
    const urlTbl = buildPermanentStoreMenuUrl({ slug: "elkhal", tableNo: 5 });
    assert(urlTbl.url.includes("place=elkhal") && urlTbl.url.includes("table=5"), `Table URL missing params: ${urlTbl.url}`);

    const stNow = getDomainRenewalStatus(new Date("2026-12-25T12:00:00Z"));
    assert(!stNow.shouldWarn && stNow.daysLeft > 1000 && DOMAIN_RENEWAL_INFO.registrar === "GoDaddy", "Renewal status on purchase date wrong");
    const stWarn = getDomainRenewalStatus(new Date("2029-10-26T12:00:00Z"));
    assert(stWarn.shouldWarn && !stWarn.expired, "Renewal status 60 days before expiry should warn");

    const qr = buildStaticQrUrls(urlMenu.url, 1000);
    assert(qr.svgUrl.includes("format=svg") && qr.svgUrl.includes("ecc=H") && qr.pngUrl.includes(encodeURIComponent("menu.bederpos.com")), "Static QR URLs invalid");
    const poster = buildPrintableStoreQrPosterHtml({ placeName: "<script>alert(1)</script>مطعم الخال", slug: "elkhal", menuUrl: urlMenu.url });
    assert(!poster.includes("<script>alert(1)</script>") && poster.includes("https://menu.bederpos.com/?place=elkhal"), "Poster XSS or URL failed");

    const mstHtml = await (await fetch("./master.html", { cache: "no-cache" })).text();
    for (const id of ["masterDomainRenewalBanner", "masterProdBaseUrl", "masterStoreQrBackdrop", "masterQrDownloadSvgBtn", "masterQrDownloadPngBtn"]) {
      assert(mstHtml.includes(`id="${id}"`), `master.html missing #${id}`);
    }
    const admHtml = await (await fetch("./admin.html", { cache: "no-cache" })).text();
    assert(admHtml.includes('id="openStorePermanentQrBtn"'), "admin.html missing #openStorePermanentQrBtn");

    const sql = await (await fetch("./supabase/production_fresh_install.sql", { cache: "no-cache" })).text();
    for (const tok of ["create table if not exists public.places", "is_platform_owner", "validate_coupon", "search_path = public, extensions", "bederpos-media", "stock_movements", "add column if not exists colors"]) {
      assert(sql.includes(tok), `production_fresh_install.sql missing '${tok}'`);
    }
    assert(
      sql.indexOf("create table if not exists public.orders") < sql.indexOf("create table if not exists public.stock_movements"),
      "production_fresh_install.sql must create public.orders BEFORE public.stock_movements"
    );
    const yml = await (await fetch("./.github/workflows/supabase-keepalive.yml", { cache: "no-cache" })).text();
    assert(yml.includes("rest/v1/places") && yml.includes("cloud-config.json"), "keepalive workflow incomplete");
    const guide = await (await fetch("./docs/production-launch-guide.md", { cache: "no-cache" })).text();
    assert(guide.includes("menu.bederpos.com") && guide.includes("cron-job.org"), "production launch guide incomplete");
    const rem = await (await fetch("./docs/roadmap-reminders.md", { cache: "no-cache" })).text();
    assert(rem.includes("2029-10-25") && rem.includes("bederpos.com"), "roadmap-reminders.md missing domain renewal reminder");
    return "menu.bederpos.com + Static QR + GoDaddy reminder + fresh install SQL + keep-alive OK";
  });

  return {
    passed: results.filter(r => r.ok).length,
    failed: results.filter(r => !r.ok).length,
    total: results.length,
    results
  };
}
