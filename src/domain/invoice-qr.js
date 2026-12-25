/**
 * BederPOS 2027 — 80mm Thermal POS Invoice & QR Payload Builder (pure module, XSS-safe).
 */
import { esc, safeJsonForScriptTag } from "../core/html.js";

export function buildInvoiceQrPayload(order, format = "json") {
  const items = (order?.items || []).map(it => ({
    bc: it.item_barcode || it.barcode || "",
    n: it.item_name || it.name || "",
    sz: it.size_name || it.sizeName || "",
    q: Number(it.quantity || 1),
    p: Number(it.unit_price ?? it.price ?? 0)
  }));

  if (format === "csv") {
    const hdr = `INV:${order.invoice_no || order.id}|TYPE:${order.order_type || ""}|TOT:${Number(order.total || 0).toFixed(2)}`;
    return [hdr, ...items.map(i => `${i.bc},${i.n},${i.q},${i.p}`)].join("\n");
  }
  if (format === "text") {
    const lines = [`#${order.invoice_no || order.id}`, `Total: ${Number(order.total || 0).toFixed(2)}`];
    items.forEach(i => lines.push(`${i.n} x${i.q} @${i.p}${i.bc ? ` [${i.bc}]` : ""}`));
    return lines.join("\n");
  }
  return JSON.stringify({
    inv: order.invoice_no || order.id || "",
    t: order.order_type || "",
    tbl: order.table_number || "",
    cust: order.customer_name || "",
    disc: Number(order.discount_amount || 0),
    del: Number(order.delivery_fee || 0),
    tot: Number(order.total || 0),
    ...(Number(order.service_fee || 0) > 0 ? { svc: Number(order.service_fee) } : {}),
    ...(Number(order.tax_amount || 0) > 0 ? { tax: Number(order.tax_amount) } : {}),
    ...(Number(order.rounding_diff || 0) !== 0 ? { rnd: Number(order.rounding_diff) } : {}),
    items
  });
}

export function buildThermalReceiptHtml({ placeName = "BederPOS", currency = "ج.م", order, showBarcode = true, showQr = true, qrFormat = "json", footerText = "" }) {
  const payload = buildInvoiceQrPayload(order, qrFormat);
  const jsonObj = JSON.parse(buildInvoiceQrPayload(order, "json"));
  const safeJsonScript = safeJsonForScriptTag(jsonObj);
  const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=220x220&margin=6&data=${encodeURIComponent(payload)}`;
  const rows = (order.items || []).map(it => {
    const sz = (it.size_name || it.sizeName) ? ` <small>(${esc(it.size_name || it.sizeName)})</small>` : "";
    const bcVal = it.item_barcode || it.barcode || "";
    const bc = (showBarcode && bcVal) ? `<div style="font-size:10px;font-family:monospace;">BC: ${esc(bcVal)}</div>` : "";
    const lineTot = Number(it.line_total ?? (Number(it.quantity || 1) * Number(it.unit_price ?? it.price ?? 0)));
    return `<tr><td>${esc(it.item_name || it.name)}${sz}${bc}</td><td style="text-align:center;">${esc(it.quantity)}</td><td style="text-align:left;">${lineTot.toFixed(2)}</td></tr>`;
  }).join("");
  const rndDiff = Number(order.rounding_diff || 0);

  return `<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>فاتورة ${esc(order.invoice_no || "")}</title>
  <style>body{font-family:Arial,sans-serif;width:76mm;margin:0 auto;padding:8px;font-size:12px;color:#111;}h2{margin:0 0 6px;text-align:center;}table{width:100%;border-collapse:collapse;}th,td{border-bottom:1px dashed #ccc;padding:4px 0;}.tot{border-top:1px solid #000;margin-top:8px;padding-top:6px;display:flex;justify-content:space-between;font-weight:bold;font-size:14px;}.qr{text-align:center;margin-top:10px;}.np{margin-top:10px;display:flex;gap:6px;justify-content:center;}@media print{.np{display:none;}}</style></head><body>
  <h2>${esc(placeName)}</h2>
  <div>رقم الفاتورة: <strong>${esc(order.invoice_no || order.id)}</strong></div>
  <div>العميل: ${esc(order.customer_name || "عميل")}</div>
  <table><thead><tr><th style="text-align:right;">الصنف</th><th>ك</th><th style="text-align:left;">السعر</th></tr></thead><tbody>${rows}</tbody></table>
  ${Number(order.discount_amount || 0) > 0 ? `<div style="display:flex;justify-content:space-between;font-size:11px;margin-top:4px;"><span>الخصم:</span><span>-${Number(order.discount_amount).toFixed(2)} ${esc(currency)}</span></div>` : ""}
  ${Number(order.delivery_fee || 0) > 0 ? `<div style="display:flex;justify-content:space-between;font-size:11px;margin-top:2px;"><span>التوصيل:</span><span>${Number(order.delivery_fee).toFixed(2)} ${esc(currency)}</span></div>` : ""}
  ${Number(order.service_fee || 0) > 0 ? `<div style="display:flex;justify-content:space-between;font-size:11px;margin-top:2px;"><span>الخدمة:</span><span>${Number(order.service_fee).toFixed(2)} ${esc(currency)}</span></div>` : ""}
  ${Number(order.tax_amount || 0) > 0 ? `<div style="display:flex;justify-content:space-between;font-size:11px;margin-top:2px;"><span>الضريبة:</span><span>${Number(order.tax_amount).toFixed(2)} ${esc(currency)}</span></div>` : ""}
  ${rndDiff !== 0 ? `<div style="display:flex;justify-content:space-between;font-size:11px;margin-top:2px;"><span>التقريب:</span><span>${rndDiff > 0 ? "+" : ""}${rndDiff.toFixed(2)} ${esc(currency)}</span></div>` : ""}
  <div class="tot"><span>الإجمالي:</span><span>${Number(order.total || 0).toFixed(2)} ${esc(currency)}</span></div>
  ${showQr ? `<div class="qr"><img src="${qrUrl}" width="170" height="170" alt="QR"><div style="font-size:10px;">امسح QR لسحب الفاتورة والباركود إلى الكاشير (${esc(String(qrFormat).toUpperCase())})</div></div>` : ""}
  ${footerText ? `<p style="text-align:center;font-size:10px;">${esc(footerText)}</p>` : ""}
  <div class="np"><button type="button" id="bpPrintBtn">طباعة</button><button type="button" id="bpCopyJsonBtn">نسخ JSON للكاشير</button></div>
  <script type="application/json" id="bpQrPayload">${safeJsonScript}</script>
  <script>(function(){var p=document.getElementById("bpPrintBtn");if(p)p.addEventListener("click",function(){window.print();});var c=document.getElementById("bpCopyJsonBtn");if(c)c.addEventListener("click",function(){var el=document.getElementById("bpQrPayload");var txt=el?el.textContent:"";if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(txt).then(function(){alert("تم نسخ JSON للكاشير!");}).catch(function(){});}});})();</script>
  </body></html>`;
}
