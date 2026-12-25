/**
 * BederPOS 2027 — Self-Diagnosing Error & Crash Logger.
 * Persists structured logs to localStorage (ring buffer, max 200),
 * appends automatically to logs/bederpos-errors.log when running on local-server.ps1,
 * and ships an Arabic root-cause & fix suggester + built-in viewer/exporter modal.
 */

export const ERROR_LOG_STORAGE_KEY = "bp27_error_logs";
const MAX_LOG_ENTRIES = 200;

function safeLocalStorage() {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch (e) {
    return null;
  }
}

export function diagnoseError(errOrMsg, context = "") {
  const raw = typeof errOrMsg === "string"
    ? errOrMsg
    : String(errOrMsg?.message || errOrMsg?.detail || errOrMsg || "");
  const combined = `${raw} ${context}`.toLowerCase();

  if (combined.includes("42501") || combined.includes("row-level security") || combined.includes("permission denied")) {
    return {
      code: "RLS_DENIED",
      causeAr: "سياسة الأمان (RLS) في Supabase رفضت العملية (إما لعدم تسجيل الدخول بحساب Supabase Auth، أو لعدم صلاحية الحساب على هذا المتجر، أو لعدم تشغيل ملف الترقية SQL).",
      solutionAr: "سجّل الدخول عبر البريد الإلكتروني (Supabase Auth)، وتأكد من تشغيل ملفات الترقية في supabase/migrations/ (خاصة 2027_03_stage2_fixes.sql)، وأن حسابك مربوط في tenant_members بدور مناسب."
    };
  }
  if (combined.includes("401") || combined.includes("jwt") || combined.includes("unauthorized")) {
    return {
      code: "AUTH_UNAUTHORIZED",
      causeAr: "انتهت جلسة تسجيل الدخول أو مفتاح API غير مصرح به لهذا الطلب.",
      solutionAr: "اضغط زر «قفل» ثم أعد تسجيل الدخول بالبريد الإلكتروني وكلمة المرور، أو تحقق من صحة Anon/Publishable Key في إعدادات السحابة."
    };
  }
  if (combined.includes("409") || combined.includes("duplicate key") || combined.includes("23505")) {
    return {
      code: "CONFLICT_DUPLICATE",
      causeAr: "محاولة إدخال سجل مكرر يخالف قيد التفرد في قاعدة البيانات (مثل slug أو باركود أو ربط عضو موجود مسبقاً).",
      solutionAr: "حدّث السجل الموجود بدلاً من إنشاء نسخة مكررة، أو تأكد من عدم تكرار المعرّف (slug) أو الباركود أو ربط نفس العضو مرتين."
    };
  }
  if (combined.includes("aborterror") || combined.includes("timeout") || combined.includes("انتهت مهلة")) {
    return {
      code: "REQUEST_TIMEOUT",
      causeAr: "استغرق الطلب وقتاً طويلاً وتوقف تلقائياً (بسبب بطء الإنترنت أو حجم صورة/بيانات كبير جداً).",
      solutionAr: "تحقّق من سرعة الاتصال بالإنترنت، واضغط «🗜️ ضغط جميع الصور الحالية» من تبويب الهوية لتقليص حجم اللوجو والصور، ثم أعد المحاولة."
    };
  }
  if (combined.includes("failed to fetch") || combined.includes("networkerror") || combined.includes("err_internet")) {
    return {
      code: "NETWORK_ERROR",
      causeAr: "انقطاع الاتصال بالإنترنت أو تعذر الوصول إلى سيرفر Supabase.",
      solutionAr: "تأكد من اتصالك بالإنترنت وصحة رابط المشروع (Project URL) في إعدادات السحابة، وأن المشروع ليس متوقفاً (Paused) في لوحة Supabase."
    };
  }
  if (combined.includes("pgrst204") || combined.includes("could not find the")) {
    return {
      code: "SCHEMA_MISSING_COLUMN",
      causeAr: "عمود جديد في الكود غير موجود بعد في جدول قاعدة البيانات على Supabase.",
      solutionAr: "افتح Supabase SQL Editor ونفّذ أحدث ملفات الترقية داخل مجلد supabase/migrations/."
    };
  }
  if (combined.includes("42883") || combined.includes("gen_salt") || combined.includes("pgcrypto")) {
    return {
      code: "PGCRYPTO_SEARCH_PATH",
      causeAr: "دالة التشفير gen_salt / crypt داخل إضافة pgcrypto غير مرئية في search_path للدالة على Supabase.",
      solutionAr: "افتح Supabase SQL Editor وشغّل الملف الموحّد supabase/migrations/2027_04_all_in_one_upgrade.sql (يصلح search_path إلى public, extensions تلقائياً)."
    };
  }
  if (combined.includes("pgrst202") || combined.includes("could not find the function")) {
    return {
      code: "SCHEMA_MISSING_RPC",
      causeAr: "دالة SQL RPC مطلوبة غير مثبّتة بعد في قاعدة البيانات على Supabase.",
      solutionAr: "نفّذ ملفات الترقية 2027_03_stage2_helpers.sql و 2027_03_stage2_polish.sql و 2027_03_stage2_fixes.sql داخل Supabase SQL Editor."
    };
  }
  if (combined.includes("quotaexceedederror") || combined.includes("quota exceeded")) {
    return {
      code: "STORAGE_QUOTA",
      causeAr: "امتلاء مساحة التخزين المحلية في المتصفح (localStorage).",
      solutionAr: "افتح سجل الأعطال واضغط «مسح السجل»، واحذف أي بيانات غير ضرورية أو استخدم ضغط الصور التلقائي."
    };
  }
  if (combined.includes("user_not_found_in_auth")) {
    return {
      code: "USER_NOT_FOUND",
      causeAr: "الحساب المطلوب ربطه غير موجود في Supabase Auth (Authentication → Users).",
      solutionAr: "أنشئ المستخدم أولاً في لوحة Supabase → Authentication → Users، ثم أعد ربطه باستخدام البريد الإلكتروني أو الـ UID."
    };
  }
  if (combined.includes("forbidden_platform_owner_only")) {
    return {
      code: "OWNER_ONLY",
      causeAr: "هذه العملية مخصصة لمالك المنصة (platform_owner) فقط.",
      solutionAr: "سجّل الدخول عبر Supabase Auth بحساب مضاف في tenant_members بدور platform_owner."
    };
  }
  return {
    code: "UNKNOWN",
    causeAr: "حدث خطأ غير متوقع أثناء تنفيذ العملية.",
    solutionAr: "افتح ملف الـ Log وانسخ تفاصيل الخطأ لمراجعتها، أو تأكد من اتصال الإنترنت وتحديث الصفحة."
  };
}

export function getErrorLogs(storage = null) {
  const st = storage || safeLocalStorage();
  if (!st || typeof st.getItem !== "function") return [];
  try {
    const parsed = JSON.parse(st.getItem(ERROR_LOG_STORAGE_KEY) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

export function clearErrorLogs(storage = null) {
  const st = storage || safeLocalStorage();
  if (!st || typeof st.removeItem !== "function") return;
  try {
    st.removeItem(ERROR_LOG_STORAGE_KEY);
  } catch (e) {}
  try {
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("bp27:log-cleared"));
  } catch (e) {}
}

function postLogToLocalServer(entry) {
  try {
    if (typeof window === "undefined" || !window.location) return;
    const host = String(window.location.hostname || "").toLowerCase();
    if (host !== "127.0.0.1" && host !== "localhost") return;
    if (typeof fetch !== "function") return;
    fetch("/__bederpos_log", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(entry)
    }).catch(() => {});
  } catch (e) {}
}

export function logError({
  page = "",
  action = "runtime",
  message = "",
  detail = "",
  stack = "",
  status = 0,
  level = "error",
  storage = null,
  skipServerPost = false
} = {}) {
  const msgStr = String(message || detail || "Unknown error").slice(0, 1200);
  const detStr = typeof detail === "string"
    ? detail.slice(0, 1200)
    : (detail instanceof Error ? String(detail.message || "").slice(0, 1200) : (detail ? JSON.stringify(detail).slice(0, 1200) : ""));
  const stkStr = String(stack || (detail instanceof Error ? detail.stack : "") || "").slice(0, 2000);
  const diag = diagnoseError(`${status ? `HTTP ${status}: ` : ""}${msgStr}`, `${action} ${detStr}`);
  const entry = {
    id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    ts: new Date().toISOString(),
    level: level === "warn" ? "warn" : (level === "info" ? "info" : "error"),
    page: page || (typeof window !== "undefined" ? (window.location?.pathname || "").split("/").pop() || "app" : "app"),
    action: String(action || "runtime"),
    status: Number(status || 0),
    code: diag.code,
    message: msgStr,
    detail: detStr,
    causeAr: diag.causeAr,
    solutionAr: diag.solutionAr,
    stack: stkStr
  };

  const st = storage || safeLocalStorage();
  if (st && typeof st.setItem === "function") {
    try {
      const list = getErrorLogs(st);
      list.unshift(entry);
      st.setItem(ERROR_LOG_STORAGE_KEY, JSON.stringify(list.slice(0, MAX_LOG_ENTRIES)));
    } catch (e) {
      try {
        st.setItem(ERROR_LOG_STORAGE_KEY, JSON.stringify([entry]));
      } catch (_) {}
    }
  }

  try {
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("bp27:log-added", { detail: entry }));
  } catch (e) {}

  if (!skipServerPost) {
    postLogToLocalServer(entry);
  }
  return entry;
}

export function formatErrorLogsAsText(entries = getErrorLogs()) {
  const list = Array.isArray(entries) ? entries : [];
  const header = [
    "================================================================",
    "  BederPOS 2027 — Diagnostic Error & Crash Log",
    `  Exported At : ${new Date().toISOString()}`,
    `  Total Lines : ${list.length}`,
    "================================================================",
    ""
  ];
  if (!list.length) {
    return header.concat(["لا توجد أخطاء مسجلة حالياً ✅"]).join("\n");
  }
  const blocks = list.map((e, i) => {
    const lines = [
      `#${i + 1} [${e.ts}] [${String(e.level || "error").toUpperCase()}] [${e.page || "app"}] ${e.action || "runtime"}${e.status ? ` (HTTP ${e.status})` : ""} [${e.code || "UNKNOWN"}]`,
      `  الرسالة   : ${e.message || ""}`,
    ];
    if (e.detail && e.detail !== e.message) lines.push(`  التفاصيل  : ${e.detail}`);
    lines.push(`  السبب     : ${e.causeAr || ""}`);
    lines.push(`  طريقة الحل: ${e.solutionAr || ""}`);
    if (e.stack) lines.push(`  Stack     : ${String(e.stack).replace(/\r?\n/g, " | ").slice(0, 600)}`);
    lines.push("----------------------------------------------------------------");
    return lines.join("\n");
  });
  return header.concat(blocks).join("\n");
}

export function installGlobalErrorHandlers(pageName = "") {
  if (typeof window === "undefined") return;
  if (window.__BP27_LOGGER_INSTALLED) return;
  window.__BP27_LOGGER_INSTALLED = true;

  const page = pageName || (window.location?.pathname || "").split("/").pop() || "app";
  window.addEventListener("error", (ev) => {
    const msg = ev?.message || ev?.error?.message || "Uncaught script error";
    if (!msg || msg === "Script error.") return;
    logError({
      page,
      action: "window.onerror",
      message: msg,
      detail: ev?.filename ? `${ev.filename}:${ev.lineno || 0}:${ev.colno || 0}` : "",
      stack: ev?.error?.stack || "",
      level: "error"
    });
  });
  window.addEventListener("unhandledrejection", (ev) => {
    const reason = ev?.reason;
    const msg = reason?.message || String(reason || "Unhandled promise rejection");
    logError({
      page,
      action: "unhandledrejection",
      message: msg,
      detail: reason,
      stack: reason?.stack || "",
      level: "error"
    });
  });
}

function escLocal(str) {
  return String(str ?? "").replace(/[&<>"']/g, ch => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[ch]));
}

export function openErrorLogModal({ downloadFn = null, toastFn = null } = {}) {
  if (typeof document === "undefined") return;
  let backdrop = document.getElementById("bp27ErrorLogBackdrop");
  if (!backdrop) {
    backdrop = document.createElement("div");
    backdrop.id = "bp27ErrorLogBackdrop";
    backdrop.style.cssText = "position:fixed;inset:0;z-index:99990;background:rgba(2,6,23,.72);display:none;align-items:center;justify-content:center;padding:14px;direction:rtl;font-family:inherit;";
    backdrop.innerHTML = `
      <div style="background:var(--surface,#0f172a);color:var(--text,#f8fafc);border:1px solid var(--border,#334155);border-radius:14px;width:min(860px,96vw);max-height:88vh;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 24px 60px rgba(0,0,0,.45);">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:14px 16px;border-bottom:1px solid var(--border,#334155);flex-wrap:wrap;">
          <div>
            <strong style="font-size:1.02rem;">🩺 سجل الأعطال والتشخيص الذكي (Log)</strong>
            <div id="bp27LogCountMeta" style="font-size:0.76rem;color:var(--text-muted,#94a3b8);margin-top:2px;"></div>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
            <select id="bp27LogFilterSel" style="padding:6px 8px;border-radius:8px;border:1px solid var(--border,#334155);background:var(--surface-2,#1e293b);color:var(--text,#f8fafc);font-size:0.8rem;">
              <option value="all">الكل</option>
              <option value="error">أخطاء فقط</option>
              <option value="warn">تحذيرات فقط</option>
            </select>
            <button type="button" id="bp27LogDlBtn" style="padding:6px 10px;border-radius:8px;border:1px solid var(--border,#334155);background:#15803d;color:#fff;cursor:pointer;font-size:0.8rem;">📥 تنزيل .log</button>
            <button type="button" id="bp27LogCopyBtn" style="padding:6px 10px;border-radius:8px;border:1px solid var(--border,#334155);background:#1d4ed8;color:#fff;cursor:pointer;font-size:0.8rem;">📋 نسخ السجل</button>
            <button type="button" id="bp27LogClearBtn" style="padding:6px 10px;border-radius:8px;border:1px solid var(--border,#334155);background:#b91c1c;color:#fff;cursor:pointer;font-size:0.8rem;">🗑️ مسح</button>
            <button type="button" id="bp27LogCloseBtn" style="padding:6px 10px;border-radius:8px;border:1px solid var(--border,#334155);background:var(--surface-2,#1e293b);color:var(--text,#f8fafc);cursor:pointer;font-size:0.8rem;">✕ إغلاق</button>
          </div>
        </div>
        <div id="bp27LogBodyHost" style="padding:12px 16px;overflow-y:auto;flex:1;font-size:0.84rem;line-height:1.55;"></div>
      </div>
    `;
    document.body.appendChild(backdrop);

    const close = () => { backdrop.style.display = "none"; };
    backdrop.addEventListener("click", (e) => { if (e.target === backdrop) close(); });
    backdrop.querySelector("#bp27LogCloseBtn")?.addEventListener("click", close);
    backdrop.querySelector("#bp27LogFilterSel")?.addEventListener("change", () => renderModal());
    backdrop.querySelector("#bp27LogClearBtn")?.addEventListener("click", () => {
      if (!confirm("هل تريد مسح جميع سجلات الأعطال المحفوظة محلياً؟")) return;
      clearErrorLogs();
      renderModal();
      if (toastFn) toastFn("🗑️ تم مسح سجل الأعطال.", "info");
    });
    backdrop.querySelector("#bp27LogCopyBtn")?.addEventListener("click", async () => {
      const txt = formatErrorLogsAsText(getErrorLogs());
      try {
        await navigator.clipboard.writeText(txt);
        if (toastFn) toastFn("📋 تم نسخ ملف الـ Log!", "success");
      } catch (e) {
        if (toastFn) toastFn("تعذر النسخ التلقائي — استخدم زر تنزيل .log.", "warning");
      }
    });
    backdrop.querySelector("#bp27LogDlBtn")?.addEventListener("click", () => {
      const txt = formatErrorLogsAsText(getErrorLogs());
      const fname = `bederpos-errors-${new Date().toISOString().slice(0, 10)}.log`;
      if (typeof downloadFn === "function") {
        downloadFn(fname, txt, "text/plain;charset=utf-8");
      } else {
        const blob = new Blob([txt], { type: "text/plain;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url; a.download = fname;
        document.body.appendChild(a); a.click(); document.body.removeChild(a);
        URL.revokeObjectURL(url);
      }
      if (toastFn) toastFn(`📥 تم تنزيل ${fname}`, "success");
    });
  }

  function renderModal() {
    const host = backdrop.querySelector("#bp27LogBodyHost");
    const meta = backdrop.querySelector("#bp27LogCountMeta");
    const filter = backdrop.querySelector("#bp27LogFilterSel")?.value || "all";
    const all = getErrorLogs();
    const list = filter === "all" ? all : all.filter(x => x.level === filter);
    if (meta) {
      meta.textContent = `إجمالي السجلات: ${all.length} • المعروض: ${list.length} • يُحفظ تلقائياً أيضاً في logs/bederpos-errors.log أثناء التشغيل المحلي`;
    }
    if (!host) return;
    if (!list.length) {
      host.innerHTML = `<div style="padding:26px;text-align:center;color:var(--text-muted,#94a3b8);">لا توجد أخطاء أو أعطال مسجّلة حتى الآن ✅</div>`;
      return;
    }
    host.innerHTML = list.map(e => {
      const badgeColor = e.level === "warn" ? "#d97706" : (e.level === "info" ? "#2563eb" : "#dc2626");
      const dt = e.ts ? new Date(e.ts).toLocaleString("ar-EG") : "";
      return `<div style="border:1px solid var(--border,#334155);border-right:4px solid ${badgeColor};border-radius:10px;padding:10px 12px;margin-bottom:10px;background:var(--surface-2,#1e293b);">
        <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:6px;">
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
            <span style="background:${badgeColor};color:#fff;padding:1px 7px;border-radius:99px;font-size:0.72rem;font-weight:700;">${escLocal(String(e.level || "error").toUpperCase())}</span>
            <code style="font-size:0.76rem;">${escLocal(e.page || "app")}</code>
            <strong style="font-size:0.84rem;">${escLocal(e.action || "runtime")}</strong>
            ${e.status ? `<span style="font-size:0.72rem;padding:1px 6px;border:1px solid var(--border,#475569);border-radius:6px;">HTTP ${escLocal(e.status)}</span>` : ""}
          </div>
          <span style="font-size:0.72rem;color:var(--text-muted,#94a3b8);">${escLocal(dt)}</span>
        </div>
        <div style="word-break:break-word;margin-bottom:6px;" dir="ltr"><code>${escLocal(e.message)}</code></div>
        ${e.causeAr ? `<div style="font-size:0.8rem;margin-bottom:4px;"><strong>🔎 السبب المحتمل:</strong> ${escLocal(e.causeAr)}</div>` : ""}
        ${e.solutionAr ? `<div style="font-size:0.8rem;color:#4ade80;"><strong>💡 طريقة الحل:</strong> ${escLocal(e.solutionAr)}</div>` : ""}
      </div>`;
    }).join("");
  }

  renderModal();
  backdrop.style.display = "flex";
}
