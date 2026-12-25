/**
 * BederPOS 2027 — Coupons & Offers Domain Logic (pure module).
 */

export function generateCouponCode(existingCodes = [], prefix = "OFFER") {
  const used = new Set(existingCodes.map(c => String(c || "").toUpperCase()));
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  for (let attempt = 0; attempt < 500; attempt++) {
    let suffix = "";
    for (let i = 0; i < 4; i++) suffix += chars[Math.floor(Math.random() * chars.length)];
    const code = `${prefix}-${suffix}`;
    if (!used.has(code)) return code;
  }
  return `${prefix}-${Date.now().toString(36).toUpperCase().slice(-4)}`;
}

export function getCouponExpiryInfo(expiresAt, now = new Date()) {
  const exp = String(expiresAt || "").trim();
  if (!exp) return { expired: false, daysLeft: null, label: "♾️ مفتوح بدون تاريخ انتهاء" };
  const targetMs = new Date(`${exp}T23:59:59`).getTime();
  if (Number.isNaN(targetMs)) return { expired: false, daysLeft: null, label: `ينتهي: ${exp}` };
  const diffMs = targetMs - now.getTime();
  if (diffMs <= 0) {
    const daysAgo = Math.max(1, Math.floor(Math.abs(diffMs) / 86400000));
    return { expired: true, daysLeft: -daysAgo, label: `⛔ منتهي منذ ${daysAgo} يوم (${exp})` };
  }
  const days = Math.floor(diffMs / 86400000);
  const hours = Math.floor((diffMs % 86400000) / 3600000);
  if (days > 0) return { expired: false, daysLeft: days, label: `⏳ متبقي ${days} يوم و ${hours} ساعة` };
  return { expired: false, daysLeft: 0, label: `⏳ متبقي ${Math.max(1, hours)} ساعة فقط!` };
}

function parseTimeMinutes(hhmm) {
  const m = String(hhmm || "").trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

const ORDER_TYPE_AR = Object.freeze({
  delivery: "الدليفري",
  pickup: "التيك أواي",
  dinein: "الصالة"
});

export function summarizeCouponRules(coupon) {
  const rules = (coupon && typeof coupon.rules === "object" && coupon.rules) ? coupon.rules : {};
  const parts = [];
  const maxUses = Number(coupon?.max_uses ?? rules.max_uses ?? 0);
  if (maxUses > 0) parts.push(`الاستخدام: ${Number(coupon?.usage_count || 0)}/${maxUses}`);
  else if (Number(coupon?.usage_count || 0) > 0) parts.push(`استُخدم: ${Number(coupon.usage_count)}`);
  const maxPerCust = Number(rules.max_uses_per_customer ?? 1);
  if (maxPerCust > 0) parts.push(`لكل عميل: ${maxPerCust}`);
  else parts.push("لكل عميل: بلا حد");
  if (Array.isArray(rules.allowed_order_types) && rules.allowed_order_types.length > 0 && rules.allowed_order_types.length < 3) {
    parts.push(`فقط: ${rules.allowed_order_types.map(t => ORDER_TYPE_AR[t] || t).join(" / ")}`);
  }
  if (rules.start_hour && rules.end_hour) {
    parts.push(`الوقت: ${rules.start_hour}–${rules.end_hour}`);
  }
  if (Array.isArray(rules.active_days) && rules.active_days.length > 0 && rules.active_days.length < 7) {
    const dayNames = ["ح", "ن", "ث", "ر", "خ", "ج", "س"];
    parts.push(`أيام: ${rules.active_days.map(d => dayNames[Number(d)] ?? d).join(",")}`);
  }
  if (rules.no_stack_with_item_discount) {
    parts.push("بدون تكديس خصومات");
  }
  return parts.join(" • ");
}

export function calculateCouponDiscount(coupon, subtotal, deliveryFee = 0, now = new Date(), options = {}) {
  const {
    discountRounding = "none",
    orderType = "",
    lines = [],
    rulesOverride = null,
    customerUsageCount = 0
  } = options || {};

  if (!coupon) return { valid: false, discount: 0, freeDelivery: false, reason: "" };
  if (coupon.is_active === false || coupon.active === false) {
    return { valid: false, discount: 0, freeDelivery: false, reason: "الكوبون موقوف حالياً." };
  }
  const expInfo = getCouponExpiryInfo(coupon.expires_at ?? coupon.expiry, now);
  if (expInfo.expired) {
    return { valid: false, discount: 0, freeDelivery: false, reason: expInfo.label };
  }

  const rules = (rulesOverride && typeof rulesOverride === "object")
    ? rulesOverride
    : ((coupon.rules && typeof coupon.rules === "object") ? coupon.rules : {});

  // 1) Total max uses cap
  const maxUses = Number(coupon.max_uses ?? rules.max_uses ?? 0);
  if (maxUses > 0 && Number(coupon.usage_count || 0) >= maxUses) {
    return { valid: false, discount: 0, freeDelivery: false, reason: "تم استنفاد الحد الأقصى لاستخدام هذا الكوبون." };
  }

  // 1b) Per-customer max uses cap (default 1 when not explicitly set to 0)
  const maxPerCust = rules.max_uses_per_customer !== undefined && rules.max_uses_per_customer !== ""
    ? Math.max(0, Number(rules.max_uses_per_customer))
    : 1;
  if (maxPerCust > 0 && Number(customerUsageCount || 0) >= maxPerCust) {
    return { valid: false, discount: 0, freeDelivery: false, reason: "لقد استخدمت هذا الكوبون بالحد الأقصى المسموح لكل عميل." };
  }

  // 2) Order type restriction
  if (Array.isArray(rules.allowed_order_types) && rules.allowed_order_types.length > 0 && orderType) {
    if (!rules.allowed_order_types.includes(orderType)) {
      const allowedTxt = rules.allowed_order_types.map(t => ORDER_TYPE_AR[t] || t).join(" أو ");
      return { valid: false, discount: 0, freeDelivery: false, reason: `هذا الكوبون متاح لطلبات (${allowedTxt}) فقط.` };
    }
  }

  // 3) Active days restriction (0 = Sunday .. 6 = Saturday)
  if (Array.isArray(rules.active_days) && rules.active_days.length > 0) {
    const allowedDays = rules.active_days.map(Number);
    if (!allowedDays.includes(now.getDay())) {
      return { valid: false, discount: 0, freeDelivery: false, reason: "هذا الكوبون غير متاح في هذا اليوم." };
    }
  }

  // 4) Time-of-day window restriction (supports overnight windows too)
  const startMin = parseTimeMinutes(rules.start_hour);
  const endMin = parseTimeMinutes(rules.end_hour);
  if (startMin !== null && endMin !== null && startMin !== endMin) {
    const curMin = now.getHours() * 60 + now.getMinutes();
    const inWindow = startMin < endMin
      ? (curMin >= startMin && curMin <= endMin)
      : (curMin >= startMin || curMin <= endMin);
    if (!inWindow) {
      return { valid: false, discount: 0, freeDelivery: false, reason: `هذا الكوبون متاح فقط من ${rules.start_hour} إلى ${rules.end_hour}.` };
    }
  }

  // 5) Min order check (against full order subtotal)
  const minOrder = Number(coupon.min_order ?? coupon.minOrder ?? 0);
  if (minOrder > 0 && subtotal < minOrder) {
    return { valid: false, discount: 0, freeDelivery: false, reason: `الحد الأدنى للطلب هو ${minOrder}.` };
  }

  if (coupon.type === "free_delivery") {
    return { valid: true, discount: 0, freeDelivery: true, reason: "توصيل مجاني" };
  }

  // 6) Anti-stacking: exclude lines that already carry an item discount
  let eligibleSubtotal = Number(subtotal) || 0;
  let excludedDiscountedCount = 0;
  if (rules.no_stack_with_item_discount && Array.isArray(lines) && lines.length > 0) {
    eligibleSubtotal = 0;
    lines.forEach(l => {
      const unitP = Number(l.unit_price ?? l.unitPrice ?? l.price ?? 0);
      const origP = Number(l.original_price ?? l.originalPrice ?? 0);
      const qty = l.weight_kg ? 1 : (Number(l.quantity) || 1);
      const alreadyDiscounted = Boolean(l.has_item_discount) || (origP > unitP && unitP > 0);
      if (alreadyDiscounted) {
        excludedDiscountedCount += 1;
      } else {
        eligibleSubtotal += unitP * qty;
      }
    });
    eligibleSubtotal = Math.round(eligibleSubtotal * 100) / 100;
    if (eligibleSubtotal <= 0) {
      return { valid: false, discount: 0, freeDelivery: false, reason: "لا يمكن جمع هذا الكوبون مع أصناف عليها خصم بالفعل." };
    }
  }

  if (coupon.type === "percent") {
    const pct = Math.min(100, Math.max(0, Number(coupon.value || 0)));
    let discount = Math.min(eligibleSubtotal, Math.round(((eligibleSubtotal * pct) / 100) * 100) / 100);
    const step = Number(discountRounding);
    if ((step === 1 || step === 5 || step === 10) && eligibleSubtotal > 0 && discount > 0) {
      const afterRaw = Math.max(0, eligibleSubtotal - discount);
      const afterRounded = Math.max(0, Math.min(eligibleSubtotal, Math.round(afterRaw / step) * step));
      discount = Math.round(Math.max(0, eligibleSubtotal - afterRounded) * 100) / 100;
    }
    const suffix = excludedDiscountedCount > 0 ? " (على الأصناف غير المخفّضة فقط)" : "";
    return { valid: true, discount, freeDelivery: false, reason: `خصم ${pct}%${suffix}` };
  }
  const fixed = Math.min(eligibleSubtotal, Math.max(0, Number(coupon.value || 0)));
  const suffix = excludedDiscountedCount > 0 ? " (على الأصناف غير المخفّضة فقط)" : "";
  return { valid: true, discount: Math.round(fixed * 100) / 100, freeDelivery: false, reason: `خصم ${fixed}${suffix}` };
}

export function filterCoupons(coupons = [], { status = "all", type = "all" } = {}, now = new Date()) {
  return coupons.filter(c => {
    const exp = getCouponExpiryInfo(c.expires_at ?? c.expiry, now);
    const running = (c.is_active !== false && c.active !== false) && !exp.expired;
    if (status === "active" && !running) return false;
    if (status === "expired" && running) return false;
    if (type !== "all" && c.type !== type) return false;
    return true;
  });
}

export function buildBarcodeSvg(text) {
  const s = String(text || "COUPON");
  let bars = "";
  let x = 10;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    for (let b = 0; b < 7; b++) {
      const bit = (code >> b) & 1;
      const w = bit ? 3 : 2;
      if ((i + b) % 2 === 0 || bit) bars += `<rect x="${x}" y="6" width="${w}" height="52" fill="#111"/>`;
      x += w + 1;
    }
  }
  const tw = x + 10;
  const safe = s.replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${tw}" height="78" viewBox="0 0 ${tw} 78"><rect width="${tw}" height="78" fill="#fff"/>${bars}<text x="${tw / 2}" y="72" font-family="monospace" font-size="13" font-weight="bold" text-anchor="middle" fill="#111">${safe}</text></svg>`;
}
