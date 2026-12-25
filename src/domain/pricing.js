/**
 * BederPOS 2027 — Pure Pricing Engine (unit / multi-sizes / weight / addons / discounts).
 */
import { calculateCouponDiscount } from "./coupons.js";

export function roundMoney(val) {
  return Math.round((Number(val) || 0) * 100) / 100;
}

export function formatCleanPrice(val) {
  const n = roundMoney(val);
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

export function applyDiscountRounding(price, roundingMode = "none") {
  const p = Number(price) || 0;
  if (p <= 0) return 0;
  const step = Number(roundingMode);
  if (step === 1 || step === 5 || step === 10) {
    return Math.max(1, Math.round(p / step) * step);
  }
  return Math.max(1, roundMoney(p));
}

export function getDiscountMeta(price, originalPrice) {
  const p = Number(price) || 0;
  const op = Number(originalPrice) || 0;
  if (op > p && p > 0) {
    return { hasDiscount: true, originalPrice: roundMoney(op), savings: roundMoney(op - p), percent: Math.round(((op - p) / op) * 100) };
  }
  return { hasDiscount: false, originalPrice: 0, savings: 0, percent: 0 };
}

export function calculateItemLinePrice({ unitPrice = 0, weightKg = null, pricePerKg = 0, addons = [], quantity = 1 }) {
  const base = weightKg !== null && weightKg !== undefined && Number(weightKg) > 0
    ? Number(weightKg) * Number(pricePerKg || unitPrice)
    : Number(unitPrice);
  const addonsTotal = (Array.isArray(addons) ? addons : []).reduce((s, a) => s + Math.max(0, Number(a?.price || 0)), 0);
  const singleUnit = roundMoney(base + addonsTotal);
  const qty = Math.max(0, Number(quantity) || 1);
  return { unitPrice: singleUnit, quantity: qty, lineTotal: roundMoney(singleUnit * qty) };
}

export function calculateCartTotals({
  lines = [],
  deliveryFee = 0,
  coupon = null,
  orderType = "",
  couponRulesOverride = null,
  serviceEnabled = null,
  servicePct = 0,
  serviceBase = "after_discount",
  taxEnabled = false,
  taxPct = 0,
  taxBase = "after_discount",
  taxIncludesService = true,
  discountRounding = "none",
  invoiceTotalRounding = "none",
  now = new Date()
}) {
  const subtotal = roundMoney(
    lines.reduce((sum, l) => sum + roundMoney((Number(l.unit_price ?? l.unitPrice ?? l.price ?? 0)) * (l.weight_kg ? 1 : (Number(l.quantity) || 1))), 0)
  );
  const rawDelivery = Math.max(0, Number(deliveryFee) || 0);
  const couponResult = calculateCouponDiscount(coupon, subtotal, rawDelivery, now, {
    discountRounding,
    orderType,
    lines,
    rulesOverride: couponRulesOverride
  });
  const effectiveDelivery = couponResult.freeDelivery ? 0 : rawDelivery;
  const discountAmount = couponResult.discount || 0;
  const netAfterDiscount = Math.max(0, roundMoney(subtotal - discountAmount));

  const svcActive = serviceEnabled === false ? false : Number(servicePct) > 0;
  const effectiveServicePct = svcActive ? Math.max(0, Number(servicePct)) : 0;
  const svcBasis = serviceBase === "before_discount" ? subtotal : netAfterDiscount;
  const serviceFee = svcActive ? roundMoney((svcBasis * effectiveServicePct) / 100) : 0;

  const taxActive = Boolean(taxEnabled) && Number(taxPct) > 0;
  const effectiveTaxPct = taxActive ? Math.max(0, Number(taxPct)) : 0;
  const taxBasisCore = taxBase === "before_discount" ? subtotal : netAfterDiscount;
  const taxableBase = taxBasisCore + (taxIncludesService !== false ? serviceFee : 0);
  const taxAmount = taxActive ? roundMoney((taxableBase * effectiveTaxPct) / 100) : 0;

  const rawTotal = roundMoney(Math.max(0, subtotal - discountAmount + effectiveDelivery + serviceFee + taxAmount));
  const invStep = Number(invoiceTotalRounding);
  const total = ((invStep === 1 || invStep === 5 || invStep === 10) && rawTotal > 0)
    ? Math.max(1, Math.round(rawTotal / invStep) * invStep)
    : rawTotal;
  const roundingDiff = roundMoney(total - rawTotal);
  return {
    subtotal,
    discountAmount,
    appliedCoupon: couponResult.valid ? coupon : null,
    couponReason: couponResult.reason || "",
    deliveryFee: effectiveDelivery,
    freeDelivery: couponResult.freeDelivery,
    servicePct: effectiveServicePct,
    serviceFee,
    taxPct: effectiveTaxPct,
    taxAmount,
    rawTotal,
    roundingDiff,
    total
  };
}
