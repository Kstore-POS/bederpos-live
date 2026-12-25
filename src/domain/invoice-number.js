/**
 * BederPOS 2027 — Per-Tenant Invoice Numbering & Reset Policy Engine.
 * Supports: manual | monthly | yearly | custom_days.
 */

export const DEFAULT_INVOICE_RESET_POLICY = Object.freeze({
  mode: "manual",
  intervalDays: 30,
  anchorDate: ""
});

export function normalizeInvoiceResetPolicy(policy) {
  if (!policy || typeof policy !== "object") return { ...DEFAULT_INVOICE_RESET_POLICY };
  const mode = ["manual", "monthly", "yearly", "custom_days"].includes(policy.mode) ? policy.mode : "manual";
  const intervalDays = Math.max(1, Math.min(365, parseInt(policy.intervalDays || "30", 10) || 30));
  const anchorDate = String(policy.anchorDate || "").trim();
  return { mode, intervalDays, anchorDate };
}

export function getInvoicePeriodKey(policy, now = new Date()) {
  const p = normalizeInvoiceResetPolicy(policy);
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  if (p.mode === "monthly") return `${y}-${m}`;
  if (p.mode === "yearly") return `${y}`;
  if (p.mode === "custom_days") {
    const anchorMs = p.anchorDate ? new Date(`${p.anchorDate}T00:00:00Z`).getTime() : Date.UTC(y, 0, 1);
    const validAnchor = Number.isNaN(anchorMs) ? Date.UTC(y, 0, 1) : anchorMs;
    const nowUtcDay = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
    const diffDays = Math.max(0, Math.floor((nowUtcDay - validAnchor) / 86400000));
    const bucket = Math.floor(diffDays / p.intervalDays) + 1;
    return `P${bucket}`;
  }
  return "manual";
}

export function formatInvoiceNo(seq, periodKey) {
  const padded = String(Math.max(1, Number(seq) || 1)).padStart(3, "0");
  if (!periodKey || periodKey === "manual") return padded;
  return `${periodKey.replace("-", "")}-${padded}`;
}

export function computeNextInvoiceMeta(existingOrders = [], policy = null, now = new Date()) {
  const p = normalizeInvoiceResetPolicy(policy);
  const periodKey = getInvoicePeriodKey(p, now);
  const list = Array.isArray(existingOrders) ? existingOrders : [];

  if (p.mode === "manual") {
    const maxSeq = list.reduce((max, o) => Math.max(max, Number(o?.invoice_seq || 0)), 0);
    const nextSeq = maxSeq + 1;
    return { invoice_seq: nextSeq, invoice_no: formatInvoiceNo(nextSeq, periodKey), period_key: periodKey };
  }

  const prefix = `${periodKey.replace("-", "")}-`;
  const maxSeq = list.reduce((max, o) => {
    const invNo = String(o?.invoice_no || "");
    if (invNo.startsWith(prefix)) {
      return Math.max(max, Number(o?.invoice_seq || 0));
    }
    return max;
  }, 0);
  const nextSeq = maxSeq + 1;
  return { invoice_seq: nextSeq, invoice_no: formatInvoiceNo(nextSeq, periodKey), period_key: periodKey };
}
