/**
 * BederPOS 2027 — Permanent Static Store QR & Production Domain Helpers (pure module, XSS-safe).
 * Generates direct Static QR URLs (zero intermediary redirects, zero expiration)
 * targeting https://menu.bederpos.com (or any configured production base URL).
 */
import { esc } from "../core/html.js";

export const PRODUCTION_MENU_DOMAIN = "https://menu.bederpos.com";

export const DOMAIN_RENEWAL_INFO = Object.freeze({
  domain: "bederpos.com",
  menuSubdomain: "menu.bederpos.com",
  registrar: "GoDaddy",
  purchasedAt: "2026-12-25",
  expiresAt: "2029-12-25",
  remindDate: "2029-10-25",
  remindBeforeDays: 60
});

export function getDomainRenewalStatus(now = new Date(), info = DOMAIN_RENEWAL_INFO) {
  const nowDate = now instanceof Date ? now : new Date(now);
  const expMs = Date.parse(`${info.expiresAt}T00:00:00Z`);
  const nowMs = Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth(), nowDate.getUTCDate());
  const daysLeft = Math.ceil((expMs - nowMs) / 86400000);
  const remindBefore = Number(info.remindBeforeDays || 60);
  return {
    ...info,
    daysLeft,
    expired: daysLeft <= 0,
    shouldWarn: daysLeft <= remindBefore
  };
}

export function buildPermanentStoreMenuUrl({
  baseUrl = PRODUCTION_MENU_DOMAIN,
  slug = "",
  tableNo = null
} = {}) {
  const raw = String(baseUrl || "").trim() || PRODUCTION_MENU_DOMAIN;
  const cleaned = raw.split("?")[0].split("#")[0].trim();
  let u;
  try {
    u = new URL(cleaned);
  } catch (e) {
    try {
      u = new URL(`https://${cleaned}`);
    } catch (e2) {
      u = new URL(PRODUCTION_MENU_DOMAIN);
    }
  }
  const cleanSlug = String(slug || "").trim();
  if (cleanSlug) u.searchParams.set("place", cleanSlug);
  const tNum = parseInt(String(tableNo ?? ""), 10);
  if (Number.isFinite(tNum) && tNum > 0) u.searchParams.set("table", String(tNum));
  const finalUrl = u.toString();
  return {
    url: finalUrl,
    isLocalhost: /localhost|127\.0\.0\.1/i.test(finalUrl)
  };
}

export function buildStaticQrUrls(targetUrl, size = 1000) {
  const safeSize = Math.max(200, Math.min(2000, Math.round(Number(size) || 1000)));
  const enc = encodeURIComponent(String(targetUrl || "").trim());
  return {
    svgUrl: `https://api.qrserver.com/v1/create-qr-code/?format=svg&ecc=H&margin=16&size=${safeSize}x${safeSize}&data=${enc}`,
    pngUrl: `https://api.qrserver.com/v1/create-qr-code/?format=png&ecc=H&margin=16&size=${safeSize}x${safeSize}&data=${enc}`,
    previewUrl: `https://api.qrserver.com/v1/create-qr-code/?format=png&ecc=H&margin=12&size=320x320&data=${enc}`,
    fallbackPngUrl: `https://quickchart.io/qr?ecLevel=H&margin=2&size=${safeSize}&text=${enc}`
  };
}

export function buildPrintableStoreQrPosterHtml({
  placeName = "BederPOS",
  slug = "",
  menuUrl = "",
  qrImgUrl = "",
  tagline = "امسح الكود لتصفح المنيو والطلب مباشرة"
} = {}) {
  const safeName = esc(placeName || "BederPOS");
  const safeUrl = esc(menuUrl || PRODUCTION_MENU_DOMAIN);
  const safeImg = esc(qrImgUrl || buildStaticQrUrls(menuUrl || PRODUCTION_MENU_DOMAIN, 1000).pngUrl);
  const safeTag = esc(tagline);
  const safeSlug = esc(slug || "");
  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="utf-8">
  <title>QR دائم — ${safeName}</title>
  <style>
    @page { size: A5 portrait; margin: 10mm; }
    * { box-sizing: border-box; }
    body {
      font-family: "Cairo", "Segoe UI", Arial, sans-serif;
      margin: 0;
      padding: 20px;
      color: #111827;
      background: #f8fafc;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
    }
    .poster {
      width: min(100%, 420px);
      background: #ffffff;
      border: 3px solid #111827;
      border-radius: 22px;
      padding: 28px 22px;
      text-align: center;
      box-shadow: 0 12px 32px rgba(15, 23, 42, 0.08);
    }
    .brand { font-size: 1.55rem; font-weight: 900; margin: 0 0 6px; color: #0f172a; }
    .sub { font-size: 0.95rem; font-weight: 700; color: #ea580c; margin: 0 0 4px; }
    .sub-en { font-size: 0.82rem; color: #475569; margin: 0 0 16px; }
    .qr-box {
      display: inline-block;
      padding: 14px;
      background: #ffffff;
      border: 2px dashed #cbd5e1;
      border-radius: 16px;
      margin-bottom: 14px;
    }
    .qr-box img { display: block; width: 250px; height: 250px; object-fit: contain; }
    .url {
      direction: ltr;
      font-family: Consolas, Monaco, monospace;
      font-size: 0.78rem;
      color: #334155;
      background: #f1f5f9;
      padding: 7px 10px;
      border-radius: 8px;
      word-break: break-all;
      margin-bottom: 10px;
    }
    .foot { font-size: 0.74rem; color: #64748b; }
    .actions { margin-top: 16px; display: flex; gap: 8px; justify-content: center; }
    .btn {
      padding: 9px 18px;
      border: none;
      border-radius: 10px;
      background: #0f172a;
      color: #fff;
      font-size: 0.9rem;
      font-weight: 700;
      cursor: pointer;
    }
    @media print {
      body { background: #fff; padding: 0; min-height: auto; }
      .poster { box-shadow: none; width: 100%; border-width: 2px; }
      .actions { display: none !important; }
    }
  </style>
</head>
<body>
  <div class="poster" data-slug="${safeSlug}">
    <h1 class="brand">${safeName}</h1>
    <p class="sub">${safeTag}</p>
    <p class="sub-en" dir="ltr">Scan to view menu &amp; order</p>
    <div class="qr-box">
      <img src="${safeImg}" alt="Static QR Code for ${safeName}">
    </div>
    <div class="url">${safeUrl}</div>
    <div class="foot">Static QR مباشر ودائم — لا ينتهي اشتراكه • Powered by BederPOS</div>
  </div>
  <div class="actions">
    <button type="button" class="btn" id="bpPrintPosterBtn">🖨️ طباعة / حفظ كـ PDF</button>
  </div>
  <script>
    (function () {
      var b = document.getElementById("bpPrintPosterBtn");
      if (b) b.addEventListener("click", function () { window.print(); });
    })();
  </script>
</body>
</html>`;
}
