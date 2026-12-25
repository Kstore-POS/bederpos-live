/**
 * BederPOS 2027 — Unified HTML Escaping, URL & Image Upload Sanitization Helpers.
 * Single source of truth to prevent XSS, javascript: links, and unsafe SVG uploads.
 */

export function esc(str) {
  return String(str ?? "").replace(/[&<>"']/g, ch => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[ch]));
}

export function sanitizeHttpUrl(rawUrl) {
  const s = String(rawUrl ?? "").trim();
  if (!s) return "";
  try {
    const parsed = new URL(s);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
    return "";
  } catch (e) {
    return "";
  }
}

export function sanitizeImageUrl(rawUrl, fallback = "") {
  const s = String(rawUrl ?? "").trim();
  if (!s) return fallback;
  // Block executable / dangerous schemes immediately
  const lower = s.toLowerCase();
  if (lower.startsWith("javascript:") || lower.startsWith("vbscript:") || lower.startsWith("file:")) {
    return fallback;
  }
  // Explicitly disallow raw SVG data URIs uploaded by untrusted sources
  if (lower.startsWith("data:image/svg")) {
    return fallback;
  }
  if (lower.startsWith("data:")) {
    return /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(s) ? s : fallback;
  }
  if (s.startsWith("./") || s.startsWith("../") || s.startsWith("/") || s.startsWith("assets/")) {
    return s;
  }
  const safeHttp = sanitizeHttpUrl(s);
  return safeHttp || fallback;
}

export const ALLOWED_IMAGE_MIME_TYPES = Object.freeze([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
  "image/gif"
]);

export function validateUploadedImageFile(file, { maxBytes = 5 * 1024 * 1024 } = {}) {
  if (!file) return { ok: false, error: "لم يتم اختيار ملف صورة." };
  const mime = String(file.type || "").toLowerCase();
  const name = String(file.name || "").toLowerCase();
  if (mime === "image/svg+xml" || name.endsWith(".svg") || name.endsWith(".svgz")) {
    return { ok: false, error: "ملفات SVG غير مسموح بها لأسباب أمنية. يرجى اختيار PNG أو JPG أو WebP." };
  }
  if (mime && !ALLOWED_IMAGE_MIME_TYPES.includes(mime)) {
    return { ok: false, error: `نوع الملف غير مدعوم (${mime}). المسموح: PNG, JPG, WebP, GIF.` };
  }
  if (!mime && !/\.(png|jpe?g|webp|gif)$/i.test(name)) {
    return { ok: false, error: "امتداد الصورة غير مدعوم. المسموح: PNG, JPG, WebP, GIF." };
  }
  const size = Number(file.size || 0);
  if (size > maxBytes) {
    const mb = (maxBytes / (1024 * 1024)).toFixed(0);
    return { ok: false, error: `حجم الصورة أكبر من الحد المسموح (${mb} ميجابايت).` };
  }
  return { ok: true, error: "" };
}

export function safeJsonForScriptTag(obj) {
  return JSON.stringify(obj)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}
