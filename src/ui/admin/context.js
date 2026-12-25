/**
 * BederPOS 2027 — Shared Admin Context (zero circular imports).
 */
import { createStore } from "../../core/store.js";

export const IMG_FALLBACK =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="#1e293b"/><text x="50%" y="55%" font-size="28" text-anchor="middle" fill="#f97316">🍽️</text></svg>`);

export function esc(str) {
  return String(str ?? "").replace(/[&<>"']/g, ch => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[ch]));
}

const recentToasts = new Map();
export function toast(msg, type = "success", ms = 3600) {
  const key = `${type}::${msg}`;
  const now = Date.now();
  if (now - (recentToasts.get(key) || 0) < 1600) return;
  recentToasts.set(key, now);
  const stack = document.getElementById("adminToastStack");
  if (!stack) return;
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = msg;
  stack.appendChild(el);
  setTimeout(() => el.remove(), ms);
}

export function downloadTextFile(filename, content, mime = "text/plain;charset=utf-8") {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

/**
 * Adaptive image compression: converts data:image/* URLs to smallest crisp WebP/JPEG
 * with stepped quality reduction + optional one-time downscale + safety timeout so saves never hang.
 */
export function compressImageDataUrl(dataUrl, { maxWidth = 900, maxHeight = 900, quality = 0.82, maxBytes = 85000, timeoutMs = 8000 } = {}) {
  return new Promise((resolve) => {
    if (!dataUrl || typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/") || dataUrl.startsWith("data:image/svg")) {
      resolve(dataUrl);
      return;
    }
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(safetyTimer);
      resolve(val);
    };
    const safetyTimer = setTimeout(() => finish(dataUrl), Math.max(1500, timeoutMs));
    const img = new Image();
    img.onload = () => {
      try {
        const { width, height } = img;
        if (!width || !height) { finish(dataUrl); return; }
        const renderAt = (scaleW, scaleH, q) => {
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(scaleW));
          canvas.height = Math.max(1, Math.round(scaleH));
          const ctx = canvas.getContext("2d");
          if (!ctx) return dataUrl;
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          let out = canvas.toDataURL("image/webp", q);
          if (!out.startsWith("data:image/webp")) {
            out = canvas.toDataURL("image/jpeg", q);
          }
          return out;
        };
        const ratio = Math.min(1, maxWidth / width, maxHeight / height);
        const baseW = Math.max(1, Math.round(width * ratio));
        const baseH = Math.max(1, Math.round(height * ratio));
        let best = renderAt(baseW, baseH, quality);
        if (maxBytes > 0 && best.length > maxBytes) {
          for (const qStep of [0.72, 0.62, 0.52]) {
            if (qStep >= quality) continue;
            const candidate = renderAt(baseW, baseH, qStep);
            if (candidate.length < best.length) best = candidate;
            if (best.length <= maxBytes) break;
          }
        }
        if (maxBytes > 0 && best.length > maxBytes * 1.5) {
          const smaller = renderAt(baseW * 0.78, baseH * 0.78, 0.62);
          if (smaller.length < best.length) best = smaller;
        }
        finish(best.length < dataUrl.length ? best : dataUrl);
      } catch (e) {
        finish(dataUrl);
      }
    };
    img.onerror = () => finish(dataUrl);
    img.src = dataUrl;
  });
}

export async function readAndCompressImageFileWithStats(file, opts = {}) {
  const raw = await readFileAsDataUrl(file);
  const originalBytes = raw.length;
  const dataUrl = await compressImageDataUrl(raw, opts);
  const compressedBytes = dataUrl.length;
  const savedPct = originalBytes > 0 ? Math.max(0, Math.round((1 - compressedBytes / originalBytes) * 100)) : 0;
  return { dataUrl, originalBytes, compressedBytes, savedPct };
}

export async function readAndCompressImageFile(file, opts = {}) {
  const res = await readAndCompressImageFileWithStats(file, opts);
  return res.dataUrl;
}

export const adminStore = createStore({
  activeTab: "general",
  mode: "local",
  place: null,
  settings: null,
  categories: [],
  items: [],
  deliveryZones: [],
  coupons: [],
  roles: [],
  ordersCount: 0
});

let activeRepo = null;
let reloaderFn = null;

export function setActiveRepo(repo) {
  activeRepo = repo;
  window.__BP27_ADMIN_REPO__ = repo;
}

export function getActiveRepo() {
  return activeRepo || window.__BP27_ADMIN_REPO__;
}

export function registerAdminReloader(fn) {
  reloaderFn = fn;
}

export async function reloadAdminState(repo = getActiveRepo()) {
  if (!reloaderFn) return;
  return reloaderFn(repo);
}
