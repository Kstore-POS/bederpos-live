/**
 * BederPOS 2027 — Live Project Inventory Markdown Generator (pure parser + browser fetcher).
 * Generates docs/project-inventory.md directly from the live HTML, SQL, and schema files.
 */

export const KNOWN_STORAGE_KEYS = Object.freeze([
  { scope: "localStorage", key: "bederpos_2027_last_theme", purpose: "آخر ثيم نشط لتفادي وميض الألوان قبل الرسم" },
  { scope: "localStorage", key: "bederpos_2027_lang", purpose: "لغة العميل المختارة (ar / en)" },
  { scope: "localStorage", key: "bederpos_cloud_config", purpose: "إعدادات الاتصال السحابي المحلية (Supabase / REST API)" },
  { scope: "localStorage", key: "bederpos_2027_device_id", purpose: "معرّف جهاز العميل لعدّاد الزيارات الفريدة وحملات الحظ" },
  { scope: "localStorage", key: "bp27:<slug>:cart", purpose: "سلة الطلبات معزولة لكل عميل (fallback: bederpos_2027_cart)" },
  { scope: "localStorage", key: "bp27:<slug>:customer_profile", purpose: "بيانات العميل المحفوظة معزولة لكل متجر" },
  { scope: "localStorage", key: "bp27:<slug>:has_ordered", purpose: "علم إرسال أول طلب لوضع متابعة طلباتي (after_order)" },
  { scope: "localStorage", key: "bp27:<slug>:last_order_signal", purpose: "إشارة وصول طلب جديد بين التبويبات لنفس المتجر فقط" },
  { scope: "localStorage", key: "bederpos_2027_lucky_<placeId>_<campaignId>", purpose: "تثبيت خصم الحظ الترحيبي لمنع التلاعب بالتحديث" },
  { scope: "sessionStorage", key: "bp27:<slug>:admin_unlocked", purpose: "جلسة فتح لوحة تحكم المتجر admin.html" },
  { scope: "sessionStorage", key: "bp27:<slug>:hub_entry_unlocked", purpose: "جلسة دخول شاشة إدارة المكان" },
  { scope: "sessionStorage", key: "bp27:<slug>:special_unlocked", purpose: "جلسة الصلاحيات الخاصة داخل إدارة المكان" },
  { scope: "sessionStorage", key: "bp27:<slug>:tab_unlocked_<tabId>", purpose: "جلسة فتح تبويب معيّن (orders/coupons/zones/tools)" },
  { scope: "sessionStorage", key: "bp27_master_unlocked", purpose: "جلسة فتح لوحة إدارة المنصة master.html" },
  { scope: "BroadcastChannel", key: "bp27_orders_<slug>", purpose: "تنبيهات الطلبات والأصناف الإضافية الفورية معزولة لكل عميل" }
]);

export const KNOWN_IDB_STORES = Object.freeze([
  { db: "bederpos_2027_db (v1)", stores: "places, categories, items, item_sizes, item_addons, delivery_zones, coupons, orders, order_items, settings, media_assets, roles_credentials, backups_log" },
  { db: "bederpos_2027_fs_handles (v1)", stores: "handles (حفظ DirectoryHandle لمجلد النسخ الاحتياطي التلقائي)" }
]);

export const KNOWN_SETTINGS_KEYS = Object.freeze({
  theme: ["activeThemeId"],
  ui_config: [
    "logoAsCover", "logoCoverFit", "enableLanguageSwitcher", "defaultCustomerLang",
    "myOrdersBtnPosition", "showOrderStepper", "showScrollTopBtn", "showQuickCatsFab",
    "cartDisplayMode", "tableLayouts.{cart,hubOrders,myOrders}.{mode,sizeCol,showPrice,showTotal}",
    "categoriesDisplayMode", "showDiscountBadge", "discountBadgeStyle", "uiSizing.*",
    "showDevAboutModal", "devInfo.*", "adminSettingsLayout.{cards,items,customTabs}",
    "adminCustomTitles.{cards,items}"
  ],
  order_rules: [
    "myOrdersMode", "showMyOrdersBtn", "showPlaceHubBtnInMenu", "lockPlaceHubEntry",
    "lockOrdersTabWithPass", "showCouponsTabInPlaceHub", "showZonesTabInPlaceHub",
    "zonesRoleCred", "showLuckyToolInHub", "instantAddOnSizeClick",
    "enableDelivery", "enablePickup", "enableDineIn", "showCaptainSummaryBtn",
    "enableSaveOnlyDelivery", "enableSaveOnlyDineIn", "enableSaveOnlyPickup",
    "allowOrderAddonDelivery", "allowOrderAddonDineIn", "allowOrderAddonPickup",
    "orderAddonMaxMinutesDelivery", "orderAddonMaxMinutesDineIn", "orderAddonMaxMinutesPickup",
    "dineInServiceEnabled", "dineInServicePct", "dineInServiceBase",
    "dineInTaxEnabled", "dineInTaxPct", "dineInTaxBase", "dineInTaxIncludesService",
    "whatsappTemplate", "discountRounding", "invoiceTotalRounding",
    "tableCount", "siteUrl", "posBranchCode", "posApiKey",
    "tenantSuspended", "tenantSuspendedMsg", "activeOffersRegistry"
  ],
  sound_config: ["enabled", "volume"],
  invoice_config: ["enablePrint", "showBarcode", "showQr", "qrFormat", "footerText"],
  other_columns: ["payment_methods[]", "quick_filters[]", "custom_labels{}", "analytics{}", "backup_config{}", "lucky_campaign{}"]
});

export function extractIdsAndOnclicks(htmlText) {
  const html = String(htmlText || "");
  const ids = [];
  const onclicks = [];
  const idRe = /\bid="([^"]+)"/g;
  const ocRe = /\bonclick="([^"]+)"/g;
  let m;
  while ((m = idRe.exec(html)) !== null) ids.push(m[1]);
  while ((m = ocRe.exec(html)) !== null) onclicks.push(m[1]);
  return {
    ids: Array.from(new Set(ids)),
    onclicks: Array.from(new Set(onclicks))
  };
}

export function extractSchemaTables(schemaSql) {
  const sql = String(schemaSql || "");
  const tables = [];
  const tblRe = /create\s+table\s+if\s+not\s+exists\s+public\.([a-z0-9_]+)\s*\(([\s\S]*?)\);/gi;
  let m;
  while ((m = tblRe.exec(sql)) !== null) {
    const tableName = m[1];
    const body = m[2];
    const cols = body
      .split("\n")
      .map(l => l.trim().replace(/,$/, ""))
      .filter(l => l && !l.startsWith("--") && !/^(primary|unique|check|foreign|constraint)\b/i.test(l))
      .map(l => {
        const parts = l.split(/\s+/);
        return { name: parts[0], type: parts.slice(1, 3).join(" ") };
      });
    tables.push({ name: tableName, columns: cols });
  }
  return tables;
}

export function buildProjectInventoryMarkdown({
  htmlFiles = {},
  schemaSql = "",
  generatedAt = new Date().toISOString()
} = {}) {
  const lines = [];
  lines.push("# جرد مشروع BederPOS 2027 (Project Inventory)");
  lines.push("");
  lines.push(`> آخر توليد تلقائي: \`${generatedAt}\`  `);
  lines.push("> هذا الملف يُولَّد مباشرة من الكود الفعلي ليكون المرجع الوحيد لكل الشاشات والأزرار والمفاتيح والجداول.");
  lines.push("");

  // 1) HTML Screens & IDs / onclick
  lines.push("## 1) الشاشات والأزرار والعناصر (`id` / `onclick`)");
  lines.push("");
  for (const [filename, content] of Object.entries(htmlFiles)) {
    const { ids, onclicks } = extractIdsAndOnclicks(content);
    lines.push(`### \`${filename}\` — (${ids.length} معرّف \`id\` | ${onclicks.length} \`onclick\`)`);
    lines.push("");
    if (ids.length) {
      lines.push(ids.map(id => `\`#${id}\``).join("، "));
    } else {
      lines.push("_لا توجد معرّفات._");
    }
    if (onclicks.length) {
      lines.push("");
      lines.push("**Inline `onclick`:** " + onclicks.map(oc => `\`${oc}\``).join("، "));
    }
    lines.push("");
  }

  // 2) Settings Keys
  lines.push("## 2) مفاتيح إعدادات المطور والتحكم (`settings`)");
  lines.push("");
  for (const [group, keys] of Object.entries(KNOWN_SETTINGS_KEYS)) {
    lines.push(`- **\`${group}\`:** ${keys.map(k => `\`${k}\``).join("، ")}`);
  }
  lines.push("");

  // 3) Storage & IndexedDB
  lines.push("## 3) مفاتيح `localStorage` / `sessionStorage` / `BroadcastChannel` و `IndexedDB`");
  lines.push("");
  lines.push("| النطاق | المفتاح | الغرض |");
  lines.push("| :--- | :--- | :--- |");
  KNOWN_STORAGE_KEYS.forEach(row => {
    lines.push(`| \`${row.scope}\` | \`${row.key}\` | ${row.purpose} |`);
  });
  lines.push("");
  lines.push("### قواعد `IndexedDB`");
  KNOWN_IDB_STORES.forEach(db => {
    lines.push(`- **\`${db.db}\`:** ${db.stores}`);
  });
  lines.push("");

  // 4) Supabase Schema Tables & Columns
  lines.push("## 4) جداول وأعمدة قاعدة البيانات (`supabase/schema.sql`)");
  lines.push("");
  const tables = extractSchemaTables(schemaSql);
  if (tables.length) {
    tables.forEach(t => {
      lines.push(`### \`public.${t.name}\` (${t.columns.length} عمود)`);
      lines.push(t.columns.map(c => `\`${c.name}\` (${c.type})`).join("، "));
      lines.push("");
    });
  } else {
    lines.push("_تعذر قراءة ملف `supabase/schema.sql`._");
    lines.push("");
  }

  // 5) Documentation Gaps Summary
  lines.push("## 5) ملخص الفجوات والملاحظات مقارنة بـ `docs/system-features.md`");
  lines.push("");
  lines.push("- **الاعتماد على الكود كمرجع:** تم إنشاء `docs/system-features.md` ليعكس البنية الفعلية لنسخة `BederPOS 2027 (v2027.2)` بدلاً من الوثيقة القديمة.");
  lines.push("- **كلمة سر تبويب مناطق التوصيل:** تُحفظ حالياً مشفّرة داخل `settings.order_rules.zonesRoleCred` لتعمل فوراً على Supabase دون ترقية يدوية للجدول، كما أُضيف الدور `zones` في `supabase/schema.sql` للتركيبات الجديدة.");
  lines.push("- **لوجو المكان:** عند حفظ الهوية في `admin.html` يُضغط اللوجو تلقائياً ويُفرّغ `cover_url` لتقليص حجم صف `places` إلى ~35 KB.");
  lines.push("- **سجل العروض:** العروض القديمة (خصومات الأصناف والباكدجات) تُدمج تلقائياً في القائمة الموحّدة القابلة للفتح والتعديل.");
  lines.push("- **فصل المنصة عن المتجر:** إنشاء العملاء الجدد وإدارة المشاريع نُقلت بالكامل إلى `master.html` المقفولة بـ `master_admin`.");
  lines.push("");

  return lines.join("\n");
}

export async function generateLiveProjectInventory() {
  const fetchText = async (p) => {
    try {
      const r = await fetch(p, { cache: "no-cache" });
      return r.ok ? await r.text() : "";
    } catch (e) {
      return "";
    }
  };
  const [idxHtml, mgHtml, admHtml, mstHtml, schemaSql] = await Promise.all([
    fetchText("./index.html"),
    fetchText("./manage.html"),
    fetchText("./admin.html"),
    fetchText("./master.html"),
    fetchText("./supabase/schema.sql")
  ]);
  return buildProjectInventoryMarkdown({
    htmlFiles: {
      "index.html": idxHtml,
      "manage.html": mgHtml,
      "admin.html": admHtml,
      "master.html": mstHtml
    },
    schemaSql
  });
}
