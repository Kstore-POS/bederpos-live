/**
 * BederPOS 2027 — Order Add-on Batch Guards.
 * Allows customers to append extra items as a separate batch on an existing saved order
 * ONLY when allowed for that order type, status is pending/confirmed, and within time limit.
 */

export function canAddItemsToOrder(order, orderRules = {}, now = new Date()) {
  if (!order || typeof order !== "object") {
    return { allowed: false, reason: "الطلب غير موجود.", remainingMinutes: 0 };
  }
  const status = String(order.status || "");
  if (["ready", "delivered", "rejected"].includes(status)) {
    return { allowed: false, reason: "لا يمكن التعديل بعد تجهيز أو تسليم أو رفض الطلب.", remainingMinutes: 0 };
  }

  const rules = orderRules && typeof orderRules === "object" ? orderRules : {};
  const type = String(order.order_type || "");
  const typeAllowed =
    (type === "delivery" && Boolean(rules.allowOrderAddonDelivery)) ||
    (type === "dinein" && Boolean(rules.allowOrderAddonDineIn)) ||
    (type === "pickup" && Boolean(rules.allowOrderAddonPickup));

  if (!typeAllowed) {
    return { allowed: false, reason: "الإضافة على الطلب غير مفعّلة لهذا النوع من الطلبات.", remainingMinutes: 0 };
  }

  const fallbackMins = rules.orderAddonMaxMinutes ?? 20;
  const maxMins = Number(
    type === "delivery"
      ? (rules.orderAddonMaxMinutesDelivery ?? fallbackMins)
      : type === "dinein"
      ? (rules.orderAddonMaxMinutesDineIn ?? fallbackMins)
      : (rules.orderAddonMaxMinutesPickup ?? fallbackMins)
  );
  if (maxMins > 0 && order.created_at) {
    const createdMs = new Date(order.created_at).getTime();
    if (Number.isFinite(createdMs)) {
      const elapsedMins = (now.getTime() - createdMs) / 60000;
      if (elapsedMins > maxMins) {
        return { allowed: false, reason: "انتهت المهلة المسموحة لإضافة أصناف على هذا الطلب.", remainingMinutes: 0 };
      }
      return { allowed: true, reason: "", remainingMinutes: Math.max(1, Math.ceil(maxMins - elapsedMins)) };
    }
  }

  return { allowed: true, reason: "", remainingMinutes: 0 };
}
