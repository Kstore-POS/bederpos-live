# BederPOS 2027 — تذكيرات خارطة الطريق والمراحل القادمة

هذا الملف محفوظ لضمان **عدم نسيان** البنود المؤجلة والمعتمدة من صاحب المشروع في مراجعة `2026-12-22` وبيانات تجديد الدومين.

## 🌐 تذكير تجديد الدومين (مهم جداً)
- **الدومين الرئيسي:** `bederpos.com`
- **نطاق المنيو الرسمي للإنتاج:** `https://menu.bederpos.com`
- **شركة الحجز:** `GoDaddy`
- **تاريخ الشراء:** `2026-12-25` (المدة: 3 سنوات)
- **تاريخ الانتهاء:** `2029-12-25`
- **موعد التذكير (قبل الانتهاء بشهرين):** **`2029-10-25`** *(يظهر أيضاً تلقائياً داخل لوحة `master.html` عند الدخول قبل الانتهاء بـ 60 يوماً — يُفضّل إضافة تذكير على Google Calendar أيضاً).*

## قاعدة هندسية دائمة (إلزامية)
- **تزامن Excel / CSV التلقائي مع خصائص الصنف:** عند إضافة أو تعديل أو حذف أي خاصية في كارت الصنف (مثل الألوان، المقاسات، الصور، الخيارات، المخزون، إلخ)، يجب تلقائياً تحديث استامبة القالب (`buildSampleCsvContent`)، والتصدير (`exportItemsToCsv`)، والربط الذكي (`MAPPING_FIELDS` / `autoSuggestExcelMapping`)، والاستيراد (`parseMappedRowsToItems` / `tab-excel.js`) في نفس التحديث.

## مكتمل ومنفّذ
- **المرحلة 1:** تثبيت معرّفات `item_sizes` و`item_addons` عبر Diff Sync، إضافة `stock_source_mode`، تفعيل `is_active` و`attributes` و`low_stock_threshold` على المتغيرات، سياسة RLS لجدول `pos_api_keys`، و**واجهة إدارة الإضافات الاختيارية (`Add-ons`)** داخل شاشة الصنف (`2027_04_stage1_variants_addons_rls.sql`).
- **المرحلة 2:** **3 أنماط لعرض كروت الأصناف** (`restaurant_compact` / `retail_showcase` / `compact_list`) مع التبديل التلقائي واليدوي من الإعدادات دون أي تغيير في بيانات الأصناف، **تكبير الصورة (Lightbox Zoom)**، و**شريط فرز السعر وفلتر المتوفر فقط**.
- **المرحلة 3 — مجموعات الخيارات (`item_option_groups`):** إجباري / اختياري، فردي (`radio`) / متعدد (`checkbox`)، قيود `min_select` / `max_select`، ربط `item_addons.group_id` مع توافق خلفي كامل للإضافات القديمة (`إضافات اختيارية`)، محرر كامل في `admin.html`، تحقق حي في `catalog.js`، وملف الترقية `2027_04_stage3_option_groups.sql`. *(تأجيل ربط الإضافة بحجم معيّن لمرحلة لاحقة إن لزم).*
- **المرحلة 4 — Supabase Storage + الصور المتعددة + الألوان + سجل حركات المخزون:**
  - رفع الصور تلقائياً إلى **Supabase Storage Bucket (`bederpos-media`)** مع زر ترحيل الصور القديمة (`Base64 → Storage`) وسقوط آمن.
  - **معرض صور متعدد للمنتج (`gallery_urls` — حتى 4 صور)** مع مصغّرات وأسهم تنقّل داخل `Lightbox`.
  - **الألوان كسمة داخل `item_sizes.attributes` (`color` / `color_hex`)** مع شريط اختيار اللون (`Swatches`) للعميل.
  - **جدول `stock_movements`** يعمل في وضع `web_master` فقط (`sale` / `restock` / `adjustment` / `return` / `damage`) مع ترقية `decrement_stock_for_order` (`2027_04_stage4_storage_colors_movements.sql`).

## القادم (بانتظار إشارة البدء / رد الشركة المطوّرة)
1. **المرحلة 5 — تكامل Desktop POS / KStore:**
   - مؤجل لحين استلام رد الشركة المطوّرة لـ KStore بخصوص الـ API / `Qt5HttpServer` / شروط التكامل الرسمي.
2. **مشروع Beder Market (موقع السوق + تطبيق Android APK/AAB بـ Capacitor):**
   - **محفوظ ومعتمد بتاريخ `2026-12-22` (مؤجل لحين طلب البدء):** التفاصيل الكاملة، نتائج فحص المرحلة 0، قراراتك المعتمدة (`draft` للمتاجر الجديدة، إعادة استخدام `index.html?place=<slug>&from=market`، واستراتيجية `market.html` PWA ثم Capacitor `apps/android-market/`)، والفجوات الحرجة (تسعير `create_order_atomic` الخادمي + RLS للمتاجر المخفية + `market_cities/areas` + `pg_trgm`) محفوظة بالكامل في [docs/beder-market-blueprint.md](file:///D:/Work/QR%20Menuos/New%20Version%202027/docs/beder-market-blueprint.md).
