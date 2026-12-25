/**
 * BederPOS 2027 — Pure Order Table Layout & Renderer Module (zero DOM dependencies).
 * Powers independent invoice table vs list/card display modes and per-screen column
 * visibility (Size / Price / Total) for Cart, Place Hub Customer Orders, and My Orders.
 */

export const DEFAULT_TABLE_LAYOUTS = Object.freeze({
  cart: Object.freeze({
    mode: "invoice_table",
    sizeCol: "auto",
    showPrice: true,
    showTotal: true
  }),
  hubOrders: Object.freeze({
    mode: "invoice_table",
    sizeCol: "show",
    showPrice: false,
    showTotal: false
  }),
  myOrders: Object.freeze({
    mode: "invoice_table",
    sizeCol: "auto",
    showPrice: true,
    showTotal: true
  })
});

export function resolveTableLayout(settings, screenKey) {
  const base = DEFAULT_TABLE_LAYOUTS[screenKey] || DEFAULT_TABLE_LAYOUTS.myOrders;
  const saved = settings?.ui_config?.tableLayouts?.[screenKey];
  const fallbackMode =
    screenKey === "cart"
      ? (settings?.ui_config?.cartDisplayMode || base.mode)
      : base.mode;
  const mode = saved?.mode || fallbackMode;
  const sizeCol = ["auto", "show", "hide"].includes(saved?.sizeCol) ? saved.sizeCol : base.sizeCol;
  const showPrice = typeof saved?.showPrice === "boolean" ? saved.showPrice : base.showPrice;
  const showTotal = typeof saved?.showTotal === "boolean" ? saved.showTotal : base.showTotal;
  return { mode, sizeCol, showPrice, showTotal };
}

export function resolveSizeColumnVisible(sizeCol, items = []) {
  if (sizeCol === "hide") return false;
  if (sizeCol === "show") return true;
  return (Array.isArray(items) ? items : []).some(
    it => !(Number(it?.weight_kg) > 0) && Boolean(String(it?.size_name || "").trim())
  );
}

function defaultEsc(s) {
  return String(s ?? "").replace(/[&<>"']/g, ch => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[ch]));
}

export function buildOrderItemsHtml({
  items = [],
  layout = DEFAULT_TABLE_LAYOUTS.hubOrders,
  lang = "ar",
  currency = "",
  addonBatchLabel = "أصناف إضافية",
  formatTime = () => "",
  labels = {},
  resolveItemName = null,
  resolveSizeLabel = null,
  escapeHtml = defaultEsc
} = {}) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return "";

  const grouped = new Map();
  list.forEach(it => {
    const b = Number(it.batch_no || 1);
    if (!grouped.has(b)) grouped.set(b, []);
    grouped.get(b).push(it);
  });
  const sortedBatches = Array.from(grouped.keys()).sort((a, b) => a - b);

  const getName = (it) => (typeof resolveItemName === "function" ? resolveItemName(it) : (it.item_name || ""));
  const getSize = (it) => (typeof resolveSizeLabel === "function" ? resolveSizeLabel(it) : (it.size_name || ""));

  if (layout?.mode === "invoice_table") {
    const showSize = resolveSizeColumnVisible(layout.sizeCol, list);
    const showPrice = Boolean(layout.showPrice);
    const showTotal = Boolean(layout.showTotal);
    const colItem = labels.colItem || (lang === "en" ? "Item" : "الصنف");
    const colQty = labels.colQty || (lang === "en" ? "Qty" : "الكمية");
    const colSize = labels.colSize || (lang === "en" ? "Size" : "الحجم");
    const colPrice = labels.colPrice || (lang === "en" ? "Price" : "السعر");
    const colTotal = labels.colTotal || (lang === "en" ? "Total" : "الإجمالي");
    const colCount = 2 + (showSize ? 1 : 0) + (showPrice ? 1 : 0) + (showTotal ? 1 : 0);

    const rowsHtml = sortedBatches.map(b => {
      const batchItems = grouped.get(b) || [];
      const sepRow = b > 1
        ? `<tr class="order-addon-sep-row"><td colspan="${colCount}">➕ ${escapeHtml(addonBatchLabel)} #${b - 1}${batchItems[0]?.added_at ? ` • ${escapeHtml(formatTime(batchItems[0].added_at))}` : ""}</td></tr>`
        : "";
      const itemRows = batchItems.map(it => {
        const isWeight = Number(it.weight_kg) > 0;
        const nm = getName(it);
        const szLbl = getSize(it);
        const qtyVal = isWeight
          ? (szLbl || `${it.weight_kg} ${lang === "en" ? "kg" : "كجم"}`)
          : `×${Number(it.quantity || 1)}`;
        const sizeVal = isWeight ? "—" : (szLbl || "—");
        const unitP = Number(it.unit_price || 0);
        const lineT = Number(it.line_total ?? (unitP * (isWeight ? 1 : Number(it.quantity || 1))));
        const addons = Array.isArray(it.addons) && it.addons.length
          ? `<div class="inv-item-sub">+ ${it.addons.map(a => escapeHtml(a.name || a.name_ar || "")).filter(Boolean).join("، ")}</div>`
          : "";
        const note = it.item_note
          ? `<div class="inv-item-sub" style="color:var(--warning);">📝 ${escapeHtml(it.item_note)}</div>`
          : "";
        return `
          <tr>
            <td class="col-item"><div class="inv-item-name">${escapeHtml(nm)}</div>${addons}${note}</td>
            <td class="col-qty">${escapeHtml(qtyVal)}</td>
            ${showSize ? `<td class="col-size">${escapeHtml(sizeVal)}</td>` : ""}
            ${showPrice ? `<td class="col-price">${unitP.toFixed(0)}</td>` : ""}
            ${showTotal ? `<td class="col-total">${lineT.toFixed(0)}</td>` : ""}
          </tr>`;
      }).join("");
      return sepRow + itemRows;
    }).join("");

    return `
      <div class="order-inv-wrap">
        <table class="order-inv-table">
          <thead>
            <tr>
              <th class="col-item">${escapeHtml(colItem)}</th>
              <th class="col-qty">${escapeHtml(colQty)}</th>
              ${showSize ? `<th class="col-size">${escapeHtml(colSize)}</th>` : ""}
              ${showPrice ? `<th class="col-price">${escapeHtml(colPrice)}</th>` : ""}
              ${showTotal ? `<th class="col-total">${escapeHtml(colTotal)}</th>` : ""}
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>`;
  }

  // Compact list mode
  const renderLine = (it) => {
    const isWeight = Number(it.weight_kg) > 0;
    const nm = getName(it);
    const szLbl = getSize(it);
    const qtySuffix = isWeight ? "" : ` ×${Number(it.quantity || 1)}`;
    const priceSuffix = layout?.showPrice || layout?.showTotal
      ? ` — ${Number(it.line_total ?? (Number(it.unit_price || 0) * (isWeight ? 1 : Number(it.quantity || 1)))).toFixed(0)}${currency ? ` ${escapeHtml(currency)}` : ""}`
      : "";
    return `<div>- ${escapeHtml(nm)}${szLbl ? ` (${escapeHtml(szLbl)})` : ""}${qtySuffix}${priceSuffix}</div>`;
  };
  return sortedBatches.map(b => {
    const batchItems = grouped.get(b) || [];
    if (b <= 1) return batchItems.map(renderLine).join("");
    return `<div class="order-addon-batch">
      <div class="order-addon-batch-head">➕ ${escapeHtml(addonBatchLabel)} #${b - 1}${batchItems[0]?.added_at ? ` • ${escapeHtml(formatTime(batchItems[0].added_at))}` : ""}</div>
      ${batchItems.map(renderLine).join("")}
    </div>`;
  }).join("");
}
