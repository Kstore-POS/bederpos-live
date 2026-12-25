/**
 * BederPOS 2027 — Strict domain validators before any database write.
 */

export function okResult(value) {
  return { ok: true, errors: [], value };
}

export function failResult(errors) {
  return { ok: false, errors: Array.isArray(errors) ? errors : [String(errors)] };
}

export function validatePlace(place) {
  const errors = [];
  if (!place || typeof place !== "object") return failResult("بيانات المكان غير صالحة.");
  if (!String(place.name_ar || "").trim()) errors.push("اسم المكان بالعربية إلزامي.");
  if (!String(place.slug || "").trim()) errors.push("معرّف المكان (slug) إلزامي.");
  return errors.length ? failResult(errors) : okResult(place);
}

export function validateCategory(cat) {
  const errors = [];
  if (!cat || typeof cat !== "object") return failResult("بيانات القسم غير صالحة.");
  if (!String(cat.name_ar || "").trim()) errors.push("اسم القسم بالعربية إلزامي.");
  if (!String(cat.place_id || "").trim()) errors.push("معرّف المكان (place_id) مفقود.");
  return errors.length ? failResult(errors) : okResult(cat);
}

export function validateItem(item, existingItems = []) {
  const errors = [];
  if (!item || typeof item !== "object") return failResult("بيانات الصنف غير صالحة.");
  if (!String(item.name_ar || "").trim()) errors.push("اسم الصنف بالعربية إلزامي.");
  if (!String(item.place_id || "").trim()) errors.push("معرّف المكان (place_id) مفقود.");
  const pricing = item.pricing_type || "unit";
  if (!["unit", "sizes", "weight"].includes(pricing)) errors.push(`نوع تسعير غير صالح: ${pricing}`);
  if (Number(item.price) < 0 || Number.isNaN(Number(item.price))) errors.push("السعر يجب أن يكون رقماً غير سالب.");
  if (pricing === "weight" && !(Number(item.price_per_kg) > 0)) errors.push("سعر الكيلو مطلوب لأصناف الوزن.");
  const bc = String(item.barcode || "").trim();
  if (bc) {
    const dup = existingItems.find(
      ex => ex && ex.place_id === item.place_id && String(ex.barcode || "").trim() === bc && ex.id !== item.id
    );
    if (dup) errors.push(`الباركود (${bc}) مكرر مع الصنف "${dup.name_ar}".`);
  }
  return errors.length ? failResult(errors) : okResult(item);
}

export function validateCoupon(coupon, existingCoupons = []) {
  const errors = [];
  if (!coupon || typeof coupon !== "object") return failResult("بيانات الكوبون غير صالحة.");
  const code = String(coupon.code || "").trim().toUpperCase();
  if (!code) errors.push("كود الكوبون إلزامي.");
  if (!["percent", "fixed", "free_delivery"].includes(coupon.type)) errors.push("نوع الكوبون غير صالح.");
  const val = Number(coupon.value || 0);
  if (coupon.type === "percent" && (val <= 0 || val > 100)) errors.push("نسبة الخصم يجب أن تكون بين 1 و 100.");
  if (coupon.type === "fixed" && val <= 0) errors.push("قيمة الخصم الثابت يجب أن تكون أكبر من صفر.");
  if (coupon.display_format && !["text", "qr", "barcode"].includes(coupon.display_format)) {
    errors.push("هيئة الكوبون يجب أن تكون text أو qr أو barcode.");
  }
  const dup = existingCoupons.find(
    ex => ex && ex.place_id === coupon.place_id && String(ex.code || "").toUpperCase() === code && ex.id !== coupon.id
  );
  if (dup) errors.push(`كود الكوبون (${code}) موجود بالفعل.`);
  return errors.length ? failResult(errors) : okResult({ ...coupon, code });
}

export function validateOrder(order) {
  const errors = [];
  if (!order || typeof order !== "object") return failResult("بيانات الطلب غير صالحة.");
  if (!["delivery", "pickup", "dinein"].includes(order.order_type)) errors.push("نوع الطلب غير صالح.");
  if (!["pending", "confirmed", "ready", "delivered", "rejected"].includes(order.status || "pending")) {
    errors.push("حالة الطلب غير صالحة.");
  }
  if (!Array.isArray(order.items) || order.items.length === 0) errors.push("الطلب لا يحتوي على أي أصناف.");
  if (order.status === "rejected" && !String(order.rejection_reason || "").trim()) {
    errors.push("سبب الرفض إلزامي عند رفض الطلب.");
  }
  return errors.length ? failResult(errors) : okResult(order);
}
