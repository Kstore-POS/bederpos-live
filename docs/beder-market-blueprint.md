# Beder Market — المخطط الفني والقرارات المعتمدة (Web + Android APK)

> **الحالة:** محفوظ ومعتمد للتنفيذ لاحقاً (مؤجل لحين طلب صاحب المشروع بدء التنفيذ).  
> **تاريخ الاعتماد:** 2026-12-22  
> **النظام الأساسي:** BederPOS 2027 (`v2027.2` — 87 اختباراً آلياً ناجحاً، `AUDIT_ISSUES=0`)

---

## 1) القرارات المعتمدة من صاحب المشروع (2026-12-22)

1. **الحالة الافتراضية للمتاجر الجديدة:**
   - يبدأ أي متجر جديد بحالة `draft` (مسودة) حتى تكتمل بياناته الأساسية (قسم + صنف + مدينة/منطقة) ثم يُنشر من `master.html`.
   - عند الترحيل الأول، تُضبط المتاجر النشطة الجاهزة حالياً على `published`.
   - يحتفظ صاحب المتجر بحق الانسحاب عبر `marketplace_opt_out` من `admin.html`.
2. **صفحة المتجر داخل السوق (المرحلة 1):**
   - إعادة استخدام صفحة المتجر الحالية `index.html?place=<slug>&from=market` مع إضافة شريط علوي صغير **«← العودة إلى Beder Market»** وإخفاء زر **«إدارة المكان»** عند الدخول من السوق (`from=market`)، لضمان توافق 100% مع الأحجام، الأوزان، الألوان، مجموعات الخيارات، معرض الصور، الكوبونات، والجرد.
3. **استراتيجية تطبيق Android APK:**
   - **المرحلة 1–3:** بناء واجهة مستقلة **`market.html`** (Web + PWA متجاوبة بتجربة تطبيق موبايل: *الرئيسية / البحث / العروض / المفضلة / طلباتي*). يمكن إصدار APK تجريبي سريع بـ **TWA (Bubblewrap)** للاختبار الداخلي فور الرفع على HTTPS.
   - **المرحلة 4 (الإطلاق الرسمي):** تغليف واجهة السوق والعميل فقط داخل مشروع **Capacitor** مستقل في **`apps/android-market/`** لإصدار **APK** و**AAB** للنشر على Google Play.
   - **شرط أمني غير قابل للتفاوض:** ممنوع نهائياً تضمين `admin.html` أو `manage.html` أو `master.html` داخل الـ APK، وممنوع تضمين أي مفاتيح سرية (`service_role` / `sb_secret_`).
4. **موعد البدء:**
   - **مؤجل حالياً** — لا يبدأ أي تعديل برمجي أو Migration إلا بعد طلب صريح من صاحب المشروع.

---

## 2) الفجوات المؤكدة في الكود الفعلي (Stage 0 Technical Audit)

| الأولوية | الفجوة | موقع الدليل في المشروع | الحل الإلزامي قبل الإطلاق |
|---|---|---|---|
| **P0 (حرج)** | **`create_order_atomic` يثق في الأسعار والخصومات والتوصيل المرسلة من المتصفح** | [2027_03_security_atomic.sql](file:///D:/Work/QR%20Menuos/New%20Version%202027/supabase/migrations/2027_03_security_atomic.sql#L122-L157) و[#L211-L228](file:///D:/Work/QR%20Menuos/New%20Version%202027/supabase/migrations/2027_03_security_atomic.sql#L211-L228) | يتحقق أن `item_id` يتبع المتجر فقط لكنه يأخذ `unit_price`, `discount_amount`, `delivery_fee`, `service_fee`, `tax_amount` من العميل. يجب إعادة الحساب الكامل من جداول DB، التحقق من `is_available` والمخزون والكوبون والرسوم، ورفض المتجر الموقوف/المغلق/معطّل الطلبات على السيرفر. |
| **P0 (حرج)** | **المتاجر المخفية/الموقوفة مقروءة عبر API العام + `settings` مكشوفة بالكامل** | [2027_03_rls_strict_activate.sql](file:///D:/Work/QR%20Menuos/New%20Version%202027/supabase/migrations/2027_03_rls_strict_activate.sql#L54-L61) | `anon_read_places` و`anon_read_items` و`anon_read_settings_public` تستخدم `using (true)`، و`tenantSuspended` فحص واجهة فقط. يجب فرض `marketplace_status` ومفاتيح المشاركة الأربعة داخل سياسات RLS والـ RPCs، وحجب `settings.analytics` و`settings.backup_config` عن `anon` عبر View عام (`public_store_settings`). |
| **P1 (مرتفع)** | **لا يوجد نموذج مدن ومناطق موحّد** | [schema.sql](file:///D:/Work/QR%20Menuos/New%20Version%202027/supabase/schema.sql#L143-L153) | العنوان و`delivery_zones.name_ar` نصوص حرة غير قياسية. يلزم إنشاء `market_cities` و`market_areas` وربط اختياري لـ `places.city_id/area_id` و`delivery_zones.area_id`. |
| **P1 (مرتفع)** | **غياب البحث الخادمي المفهرس (`pg_trgm`)** | `src/db/repository.js` (يجلب متجراً واحداً فقط) | إنشاء `search_marketplace_products` بفهرس `pg_trgm` + Pagination (20 نتيجة/صفحة)، وتجميع المطابقة بالباركود المصنعي فقط (مع استبعاد الباركود الداخلي `200...`). ممنوع تحميل كتالوج كل المتاجر لجهاز العميل. |
| **P2 (مهم)** | **تمييز مصدر الطلب وحساب العميل الموحد** | جدول `orders` يحوي `client_token` فقط | إضافة `orders.order_source` (`direct_qr` \| `marketplace` \| `pos`) ولاحقاً `orders.customer_user_id`. |

> **تذكير البنية التحتية:** خطة Supabase المجانية تتوقف بعد 7 أيام خمول ومحدودة بـ 500MB؛ ممتازة للتطوير والتجربة، لكن يُنصح بالترقية إلى **Supabase Pro (\$25/شهر)** قبل الإطلاق العام للسوق وتطبيق Android.

---

## 3) التصميم المقترح لقاعدة البيانات (إضافات غير هدّامة 100%)

### أ) أعمدة جديدة على `public.places`
- `marketplace_status text not null default 'draft'` (`draft` | `published` | `hidden` | `paused` | `suspended`) — يُعدَّل بواسطة `platform_owner` فقط.
- `marketplace_visible boolean not null default true`
- `marketplace_product_search_enabled boolean not null default true`
- `marketplace_offers_enabled boolean not null default true`
- `marketplace_orders_enabled boolean not null default true`
- `marketplace_opt_out boolean not null default false` *(حق انسحاب صاحب المتجر من `admin.html`)*
- `city_id uuid`, `area_id uuid`, `lat numeric(9,6)`, `lng numeric(9,6)`
- `min_order_amount numeric(12,2) not null default 0`
- `marketplace_featured_rank integer not null default 0`

### ب) جداول جغرافية وروابط جديدة
- `public.market_cities (id, name_ar, name_en, sort_order, is_active)`
- `public.market_areas (id, city_id, name_ar, name_en, sort_order, is_active)`
- عمود اختياري `public.delivery_zones.area_id uuid references public.market_areas(id)`
- أعمدة على `public.orders`:
  - `order_source text not null default 'direct_qr' check (order_source in ('direct_qr','marketplace','pos'))`
  - `customer_user_id uuid` *(للمرحلة 3)*

### ج) جداول المراحل اللاحقة
- **المرحلة 2:** `catalog_products` (اختياري لمنتجات الباركود المصنعي الموحّد) + فهارس `pg_trgm` على `items.name_ar`, `items.name_en`, `items.barcode`.
- **المرحلة 3:** `customer_profiles`, `customer_addresses`, `customer_favorites`, `store_reviews` *(مقيدة بوجود طلب `delivered` سابق)*.

---

## 4) واجهات RPC وسياسات RLS المطلوبة

### سياسات RLS
- تقييد `anon_read_places` لمنع قراءة المتاجر `draft` أو `suspended` للزائر العام (مع بقاء القراءة كاملة لأعضاء المتجر و`platform_owner`).
- View عام `public_store_settings` يخفي `analytics` و`backup_config` عن الجمهور.
- منع `store_admin` من تعديل `marketplace_status` (يملك تعديل `marketplace_opt_out` فقط)، فلا يستطيع أي متجر إظهار نفسه بعد إيقافه من المنصة.

### واجهات RPC الآمنة (`SECURITY DEFINER` مع تحقق مدخلات وPagination)
1. **`create_order_atomic(p_payload jsonb)` *(تحديث P0)*:**
   - يرفض المتجر الموقوف/المغلق/المعطّلة طلباته، يعيد تسعير كل صنف وحجم وإضافة من الجداول الحقيقية، يتحقق من الكوبون ورسوم التوصيل والخدمة والضريبة، ويحفظ `pricing_snapshot` و`order_source`.
2. **`list_marketplace_places(p_city_id, p_area_id, p_domain, p_query, p_limit, p_offset)`:**
   - يعيد المتاجر المنشورة المؤهلة فقط + حالة مفتوح/مغلق + أهلية توصيلها للمنطقة المختارة.
3. **`search_marketplace_products(p_query, p_city_id, p_area_id, p_domain, p_in_stock_only, p_sort, p_limit, p_offset)`:**
   - بحث خادمي مفهرس بـ `pg_trgm` يستبعد المتاجر التي عطّلت `marketplace_product_search_enabled` ويعيد السعر والخصم والمتجر والتوفر.
4. **`list_marketplace_offers(p_city_id, p_area_id, p_domain, p_limit)`:**
   - يعيد الأصناف المخفّضة (`original_price > price`) والباكدجات السارية من المتاجر التي فعّلت `marketplace_offers_enabled`.

---

## 5) خارطة التنفيذ المرحلية (عند طلب البدء)

- **المرحلة 1A — التأسيس والأمان (P0):**
  - ترقية `create_order_atomic` للتسعير الخادمي الكامل.
  - إضافة أعمدة Marketplace على `places` + `market_cities` / `market_areas` + تحديث سياسات RLS (ملف Migration مستقل قابل للـ Rollback).
  - إضافة لوحة **إعدادات Beder Market** في `master.html` (المفاتيح الأربعة + حالة المتجر + المدن والمناطق) وخيار `marketplace_opt_out` في `admin.html`.
- **المرحلة 1B — موقع `market.html` الأساسي (Web + PWA):**
  - الرئيسية (اختيار المدينة/المنطقة، البحث، الأقسام، المتاجر المتاحة للمنطقة، حالات مفتوح/مغلق/لا توجد متاجر) + فتح المتجر في `index.html?place=<slug>&from=market`.
- **المرحلة 2 — البحث الموحد ومقارنة الأسعار + عروض اليوم:**
  - تفعيل `pg_trgm` + `search_marketplace_products` + تجميع المنتجات ذات الباركود المصنعي المتطابق + قسم «🔥 عروض اليوم».
- **المرحلة 3 — حساب العميل الموحد:**
  - تسجيل دخول العميل، المفضلة، سجل الطلبات الموحد، إعادة الطلب، العناوين المحفوظة، والتقييمات بعد الطلب المسلّم *(ثم دراسة السلة متعددة المتاجر وتقسيم الطلبات)*.
- **المرحلة 4 — تطبيق Android APK/AAB بـ Capacitor:**
  - إعداد `apps/android-market/` (واجهات السوق والعميل فقط دون `admin/manage/master` أو أي أسرار).
  - ربط Push Notifications (FCM)، Deep Links، GPS (بإذن اختياري مع بقاء الاختيار اليدوي للمنطقة)، والتعامل مع ضعف الشبكة.
  - إصدار **APK** تجريبي للاختبار ثم **AAB** موقع للنشر على Google Play.
- **المرحلة 5 — التوسع التجاري:**
  - نقاط الولاء، كوبونات المنصة، المتاجر المميزة المروّج لها، تقارير العمولات والاشتراكات (بعد اعتماد نموذج مالي وقانوني)، وBeder Delivery.

---

## 6) معايير القبول واختبارات Regression الإلزامية

- الحفاظ على نجاح جميع اختبارات BederPOS الحالية (**87 / 87** في `tests.html`) و**`AUDIT_ISSUES=0`** في `scripts/audit-codebase.ps1`.
- اختبار محاولة تزوير سعر (`0.01`) أو خصم داخل `create_order_atomic` ← يُعاد حسابه من الخادم أو يُرفض.
- اختبار عزل المتاجر: متجر `hidden` / `suspended` / `marketplace_opt_out = true` لا يظهر في الدليل ولا البحث ولا العروض ولا الرابط المباشر.
- اختبار متجر مغلق أو `marketplace_orders_enabled = false` ← يظهر بحالته الصحيحة ويُمنع إنشاء طلب.
- اختبار عدم تأثر مسارات QR المباشرة (`index.html`), `manage.html`, `admin.html`, `master.html` والنسخ الاحتياطي.
- اختبار تطبيق Android: فتح الروابط العميقة، رفض إذن الموقع دون تعطل الاستخدام اليدوي، عدم تكرار الإشعارات، وخلو ملفات التطبيق تماماً من أي أسرار أو صفحات إدارة.
