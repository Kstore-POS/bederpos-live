# دليل إطلاق بيئة الإنتاج (Production) — `https://menu.bederpos.com`

هذا الدليل يفصل تماماً بين **معمل التطوير (Dev)** و**بيئة العملاء الحقيقيين (Production)** بحيث لا يتأثر أي عميل شغال (مثل **مطعم الخال**) بأي تطوير أو تجربة مستقبلية.

---

## 📌 بيانات الدومين وتذكير التجديد
- **الدومين الرئيسي:** `bederpos.com`
- **نطاق المنيو الرسمي للإنتاج:** `https://menu.bederpos.com`
- **شركة الحجز:** `GoDaddy`
- **تاريخ الشراء:** `2026-12-25` (المدة: 3 سنوات)
- **تاريخ الانتهاء:** `2029-12-25`
- **موعد التذكير (قبل الانتهاء بشهرين):** **`2029-10-25`** *(يظهر أيضاً تلقائياً داخل شاشة `master.html` عند الدخول قبل الانتهاء بـ 60 يوماً).*

---

## 1️⃣ تجهيز مشروع Supabase الثاني (Production)
1. افتح لوحة Supabase وأنشئ مشروعاً جديداً مستقلاً باسم **`BederPOS-Production`**.
2. افتح **SQL Editor** داخل المشروع الجديد وشغّل ملف **`supabase/production_fresh_install.sql`** مرة واحدة فقط.
   - *(يُنشئ جميع الجداول + الدوال الذرية + `RLS` الصارم + Storage `bederpos-media` + `pgcrypto` `search_path` + `items.colors` دفعة واحدة وبشكل آمن لإعادة التشغيل).*
3. أنشئ حساب مالك المنصة من **Authentication → Users → Add user** مع تفعيل **`Auto Confirm User`**.
4. خذ **User UID** الخاص بحسابك وشغّل سطر الترقية الموجود في نهاية `production_fresh_install.sql` داخل **SQL Editor**:
   ```sql
   insert into public.tenant_members (place_id, user_id, role, is_active)
   values (null, 'YOUR_AUTH_USER_UUID', 'platform_owner', true)
   on conflict do nothing;
   ```
5. من **Project Settings → API** انسخ:
   - `Project URL`
   - `anon / publishable key` (ممنوع تماماً استخدام `service_role` أو `sb_secret_`).

---

## 2️⃣ إنشاء ريبو الإنتاج المستقل وربط `menu.bederpos.com` على GoDaddy
1. أنشئ ريبو GitHub جديداً ومستقلاً للنسخة المستقرة فقط (مثلاً: **`bederpos-live`**).
2. ارفع إليه ملفات المشروع المستقرة (بعد التأكد من نجاح **100 / 100** في `tests.html` و`AUDIT_ISSUES=0`)، مع وضع `cloud-config.json` الخاص بمشروع **Production** فقط.
3. أضف ملفاً في جذر الريبو اسمه **`CNAME`** (بدون أي امتداد) ويحتوي على سطر واحد فقط:
   ```text
   menu.bederpos.com
   ```
4. افتح **GoDaddy → My Products → bederpos.com → DNS → Add New Record**:
   - **Type:** `CNAME`
   - **Name:** `menu`
   - **Value:** `<your-github-username>.github.io`
   - **TTL:** `Default` (أو 1 Hour)
5. افتح ريبو `bederpos-live` → **Settings → Pages**:
   - اختر الفرع `main` والمجلد `/ (root)` ثم احفظ.
   - في خانة **Custom domain** اكتب **`menu.bederpos.com`**.
   - بعد تحقق DNS فعّل خيار **`Enforce HTTPS`**.

---

## 3️⃣ إضافة «مطعم الخال» وتسليمه الـ QR الدائم
1. افتح `https://menu.bederpos.com/master.html` وسجّل الدخول بحساب مالك المنصة.
2. تأكد أن خانة **رابط الإنتاج الأساسي** مضبوطة على **`https://menu.bederpos.com`**.
3. أنشئ عميلاً جديداً:
   - الاسم: **`مطعم الخال`**
   - المعرّف (`slug`): **`elkhal`**
4. افتح **`لوحة التحكم`** الخاصة به (`https://menu.bederpos.com/admin.html?place=elkhal`) ← تبويب **`السحابة والنسخ`** ← **`🚚 ترحيل ملف عميل قديم (config.js / JSON)`** لاستيراد الأصناف والأقسام القديمة.
5. من **`master.html`** (أو من `admin.html` تبويب `قسم الصالة`) اضغط **`📲 QR دائم`**:
   - الرابط المشفّر مباشرة داخل الـ QR هو: **`https://menu.bederpos.com/?place=elkhal`**
   - نزّل نسخة **`SVG`** (للمطبعة بدقة لا نهائية) أو **`PNG 1000×1000`** أو اطبع البوستر مباشرة.
   - هذا الكود **Static QR مباشر 100%** لا يمر بأي موقع وسيط ولا ينتهي اشتراكه أبداً.

---

## 4️⃣ حماية Supabase المجاني من التوقف التلقائي (Keep-Alive عام — لا يرتبط بـ GitHub فقط)

> **توضيح مهم:** ملفات الموقع الأمامية (`HTML/JS`) لا تعمل إلا عندما يفتحها زائر في المتصفح؛ لذلك لا يمكن لها وحدها أن ترسل طلباً كل 3 أيام إذا لم يفتح أحد الموقع في إجازة.

### الخيار (أ) — وأنت على GitHub Pages (جاهز تلقائياً):
- ملف **[`.github/workflows/supabase-keepalive.yml`](../.github/workflows/supabase-keepalive.yml)** يعمل تلقائياً كل 3 أيام ويقرأ `cloud-config.json` (أو Secrets باسم `SUPABASE_URL` و`SUPABASE_ANON_KEY`) ويرسل طلب قراءة خفيفاً لجدول `places`.

### الخيار (ب) — لو نقلت الموقع مستقبلاً من GitHub إلى أي استضافة أخرى (Hostinger / Cloudflare / Vercel / سيرفر خاص):
استخدم أي خدمة Cron مجانية مستقلة عن الاستضافة (مثل **cron-job.org** أو **UptimeRobot**) بنفس الإعداد التالي تماماً:
- **URL:** `https://<PRODUCTION_REF>.supabase.co/rest/v1/places?select=id&limit=1`
- **Method:** `GET`
- **Schedule:** كل **3 أيام** (أو يومياً)
- **Headers:**
  - `apikey`: `<PRODUCTION_ANON_OR_PUBLISHABLE_KEY>`
  - `Authorization`: `Bearer <PRODUCTION_ANON_OR_PUBLISHABLE_KEY>`

*(وعند ترقية مشروع الإنتاج مستقبلاً إلى **Supabase Pro** لا تحتاج إلى أي Keep-Alive لأن القاعدة لا تتوقف أبداً).*
