/**
 * BederPOS 2027 — Lightweight Operational Shift KPIs (pure, zero extra DB queries).
 */

function toDateKey(isoOrDate) {
  try {
    const d = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
    if (Number.isNaN(d.getTime())) return "";
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  } catch (e) {
    return "";
  }
}

export function computeOperationalKpis(orders = [], now = new Date()) {
  const todayKey = toDateKey(now);
  const list = Array.isArray(orders) ? orders : [];
  const todayOrders = list.filter(o => o && toDateKey(o.created_at) === todayKey);

  const byStatus = { pending: 0, confirmed: 0, ready: 0, delivered: 0, rejected: 0 };
  const byOrderType = { delivery: 0, pickup: 0, dinein: 0 };
  const itemsAgg = new Map();
  let todayRevenue = 0;
  let revenueOrdersCount = 0;
  let couponUsedCount = 0;

  todayOrders.forEach(o => {
    const st = String(o.status || "pending");
    if (st in byStatus) byStatus[st] += 1;
    const ot = String(o.order_type || "");
    if (st !== "rejected" && ot in byOrderType) byOrderType[ot] += 1;
    if (st !== "rejected") {
      todayRevenue += Math.max(0, Number(o.total || 0));
      revenueOrdersCount += 1;
      (Array.isArray(o.items) ? o.items : []).forEach(it => {
        const name = String(it?.item_name || it?.name || "").trim();
        if (!name) return;
        const qty = it.weight_kg ? 1 : Math.max(1, Number(it.quantity || 1));
        const rev = Number(it.line_total ?? (qty * Number(it.unit_price ?? it.price ?? 0))) || 0;
        const prev = itemsAgg.get(name) || { name, qty: 0, revenue: 0 };
        prev.qty += qty;
        prev.revenue = Math.round((prev.revenue + rev) * 100) / 100;
        itemsAgg.set(name, prev);
      });
    }
    if (String(o.coupon_code || "").trim()) {
      couponUsedCount += 1;
    }
  });

  todayRevenue = Math.round(todayRevenue * 100) / 100;
  const activeCount = byStatus.pending + byStatus.confirmed + byStatus.ready;
  const avgOrderValue = revenueOrdersCount > 0 ? Math.round((todayRevenue / revenueOrdersCount) * 100) / 100 : 0;
  const couponUsageRatePct = todayOrders.length > 0 ? Math.round((couponUsedCount / todayOrders.length) * 100) : 0;
  const topItems = Array.from(itemsAgg.values())
    .sort((a, b) => b.qty - a.qty || b.revenue - a.revenue)
    .slice(0, 5);

  return {
    todayKey,
    todayCount: todayOrders.length,
    totalLoadedCount: list.length,
    byStatus,
    byOrderType,
    topItems,
    activeCount,
    todayRevenue,
    avgOrderValue,
    couponUsedCount,
    couponUsageRatePct
  };
}
