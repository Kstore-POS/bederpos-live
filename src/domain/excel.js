/**
 * BederPOS 2027 — Pure Excel / CSV Import & Export Engine (zero DOM coupling).
 * Supports dynamic column mapping, weight detection by unit, separate size pairs
 * (name/price/pos_code/barcode), KStorePOS pos_code, duplicate detection, and detailed error reports.
 */
import { generateUuid, slugify } from "../core/id.js";
import { normalizeColorList, serializeColorList, getSizeColors, sumColorStock } from "./inventory-stock.js";

export const MAPPING_FIELDS = Object.freeze([
  { key: "name_ar", label: "اسم الصنف بالعربية (إلزامي)", required: true, hints: ["الاسم", "اسم الصنف", "اسم الوجبة", "name", "item"] },
  { key: "name_en", label: "الاسم بالإنجليزية", hints: ["الاسم_بالانجليزية", "الاسم بالانجليزية", "nameen", "english"] },
  { key: "category", label: "القسم / التصنيف", hints: ["القسم", "التصنيف", "category", "section"] },
  { key: "category_en", label: "القسم بالإنجليزية", hints: ["القسم_بالانجليزية", "القسم بالانجليزية", "categoryen", "category_en", "sectionen"] },
  { key: "description", label: "الوصف", hints: ["الوصف", "المكونات", "description", "desc"] },
  { key: "price", label: "السعر / سعر الكيلو", hints: ["السعر", "سعر الكيلو", "سعر_الكيلو", "price", "priceperkg"] },
  { key: "unit", label: "وحدة القياس (كيلو / عادي)", hints: ["وحدة القياس", "وحدة_القياس", "نوع البيع", "unit", "pricingtype"] },
  { key: "weight_presets", label: "الأوزان المتاحة", hints: ["الأوزان المتاحة", "الأوزان_المتاحة", "الاوزان", "weightpresets"] },
  { key: "pos_code", label: "كود KStorePOS (pos_code)", hints: ["pos_code", "poscode", "كود_POS", "كود POS", "كودpos", "كود الصنف", "كود الكاشير", "كود", "code"] },
  { key: "barcode", label: "الباركود (barcode)", hints: ["الباركود", "باركود", "barcode", "ean", "ean13", "sku"] },
  { key: "prep_time", label: "وقت التجهيز", hints: ["وقت_التجهيز", "وقت التجهيز", "preptime"] },
  { key: "calories", label: "السعرات الحرارية", hints: ["السعرات", "calories", "kcal"] },
  { key: "tags", label: "الوسوم", hints: ["الوسوم", "tags"] },
  { key: "image_url", label: "رابط الصورة", hints: ["رابط_الصورة", "رابط الصورة", "image", "image_url"] },
  { key: "gallery_urls", label: "صور إضافية (مفصولة بـ |)", hints: ["صور_اضافية", "صور اضافية", "صور_إضافية", "معرض_الصور", "gallery_urls", "gallery"] },
  { key: "colors", label: "ألوان الصنف (بدون مقاسات)", hints: ["الوان_الصنف", "ألوان_الصنف", "الوان الصنف", "ألوان الصنف", "الالوان", "الألوان", "colors", "color"] },
  { key: "option_groups", label: "مجموعات الخيارات (Option Groups)", hints: ["مجموعات_الخيارات", "مجموعات الخيارات", "option_groups", "optiongroups"] },
  { key: "addons", label: "إضافات اختيارية (اسم=سعر | ...)", hints: ["الاضافات", "الإضافات", "اضافات", "إضافات", "addons", "extras"] },
  { key: "available", label: "متوفر", hints: ["متوفر", "الحالة", "available"] },
  { key: "size_mode", label: "نوع المقاسات (size / apparel)", hints: ["نوع_المقاسات", "نوع المقاسات", "sizemode", "size_mode"] },
  { key: "track_stock", label: "تفعيل الجرد (نعم / لا)", hints: ["تفعيل_الجرد", "تفعيل الجرد", "trackstock", "track_stock"] },
  { key: "stock_qty", label: "الكمية المتاحة", hints: ["الكمية_المتاحة", "الكمية المتاحة", "المخزون", "stockqty", "stock_qty", "stock"] }
]);

function parseAddonsCell(raw) {
  const s = String(raw || "").trim();
  if (!s) return [];
  return s.split(/[|;]+/).map(tok => {
    const clean = tok.trim();
    if (!clean) return null;
    const m = clean.match(/^(.+?)\s*[=:]\s*([\d٠-٩.]+)$/);
    if (m) return { id: generateUuid(), name_ar: m[1].trim(), price: Math.max(0, parseNumber(m[2]) || 0), group_id: null, is_active: true };
    return { id: generateUuid(), name_ar: clean, price: 0, group_id: null, is_active: true };
  }).filter(a => a && a.name_ar);
}

function serializeAddonsCell(addons = []) {
  return (Array.isArray(addons) ? addons : [])
    .filter(a => a && !a.group_id && String(a.name_ar || a.name || "").trim())
    .map(a => `${String(a.name_ar || a.name).trim()}=${Number(a.price || 0)}`)
    .join(" | ");
}

function parseOptionGroupsCell(raw) {
  const s = String(raw || "").trim();
  if (!s) return { optionGroups: [], groupedAddons: [] };
  const optionGroups = [];
  const groupedAddons = [];
  s.split(";").forEach((block, gi) => {
    const clean = block.trim();
    if (!clean) return;
    const colonIdx = clean.indexOf(":");
    const head = (colonIdx >= 0 ? clean.slice(0, colonIdx) : clean).trim();
    const optsPart = colonIdx >= 0 ? clean.slice(colonIdx + 1).trim() : "";
    let groupName = head;
    let selectionMode = "multiple";
    let isRequired = false;
    let minSelect = 0;
    let maxSelect = 0;
    const metaMatch = head.match(/^(.+?)\s*\[([^\]]+)\]\s*$/);
    if (metaMatch) {
      groupName = metaMatch[1].trim();
      const flags = metaMatch[2].split("|").map(x => x.trim()).filter(Boolean);
      for (const fl of flags) {
        const low = fl.toLowerCase();
        if (low === "فردي" || low === "single") selectionMode = "single";
        else if (low === "متعدد" || low === "multiple") selectionMode = "multiple";
        else if (low === "اجباري" || low === "إجباري" || low === "required") isRequired = true;
        else if (/^\d+\s*-\s*\d+$/.test(fl)) {
          const [mn, mx] = fl.split("-").map(n => Math.max(0, parseInt(n, 10) || 0));
          minSelect = mn;
          maxSelect = mx;
        }
      }
      if (isRequired && minSelect === 0) minSelect = 1;
      if (selectionMode === "single" && maxSelect === 0) maxSelect = 1;
    }
    if (!groupName) return;
    const gid = generateUuid();
    optionGroups.push({
      id: gid,
      name_ar: groupName,
      name_en: "",
      selection_mode: selectionMode,
      is_required: isRequired,
      min_select: minSelect,
      max_select: maxSelect,
      sort_order: gi,
      is_active: true
    });
    if (optsPart) {
      optsPart.split(/[,،|]+/).forEach((ot, oi) => {
        const oClean = ot.trim();
        if (!oClean) return;
        const om = oClean.match(/^(.+?)\s*[=:]\s*([\d٠-٩.]+)$/);
        groupedAddons.push({
          id: generateUuid(),
          group_id: gid,
          name_ar: om ? om[1].trim() : oClean,
          price: om ? Math.max(0, parseNumber(om[2]) || 0) : 0,
          sort_order: oi,
          is_active: true
        });
      });
    }
  });
  return { optionGroups, groupedAddons };
}

function serializeOptionGroupsCell(optionGroups = [], addons = []) {
  const groups = Array.isArray(optionGroups) ? optionGroups : [];
  const adList = Array.isArray(addons) ? addons : [];
  if (!groups.length) return "";
  return groups.map(g => {
    const modeLbl = g.selection_mode === "single" ? "فردي" : "متعدد";
    const meta = [modeLbl];
    if (g.is_required) meta.push("إجباري");
    if (g.selection_mode !== "single" && (Number(g.min_select) > 0 || Number(g.max_select) > 0)) {
      meta.push(`${Number(g.min_select) || 0}-${Number(g.max_select) || 0}`);
    }
    const opts = adList
      .filter(a => a && a.group_id === g.id && String(a.name_ar || a.name || "").trim())
      .map(a => `${String(a.name_ar || a.name).trim()}=${Number(a.price || 0)}`)
      .join(", ");
    return `${String(g.name_ar || g.name || "").trim()}[${meta.join("|")}]${opts ? `: ${opts}` : ""}`;
  }).join(" ; ");
}

export function normalizeHeader(s) {
  return String(s || "")
    .trim()
    .toLowerCase()
    .replace(/[\u064B-\u065F]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/[\s_\-]+/g, "");
}

export function cleanImportedCode(raw) {
  let s = String(raw ?? "").trim();
  const eqMatch = s.match(/^="([^"]*)"$/);
  if (eqMatch) s = eqMatch[1];
  if (s.startsWith("'")) s = s.slice(1);
  return s.trim();
}

export function excelSafeBarcode(code) {
  const clean = cleanImportedCode(code);
  if (!clean) return "";
  if (/^\d{8,}$/.test(clean)) return `="${clean}"`;
  return clean;
}

export function parseNumber(raw) {
  if (raw === null || raw === undefined || raw === "") return NaN;
  const cleaned = String(raw)
    .replace(/[٠-٩]/g, d => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
    .replace(/[^\d.\-]/g, "");
  if (!cleaned) return NaN;
  return parseFloat(cleaned);
}

/**
 * Simple RFC-4180-compatible CSV parser (works offline without SheetJS).
 */
export function parseCsvText(csvText) {
  const text = String(csvText || "").replace(/^\uFEFF/, "");
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') { field += '"'; i++; }
      else if (ch === '"') inQuotes = false;
      else field += ch;
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field.trim()); field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && next === "\n") i++;
      row.push(field.trim()); field = "";
      if (row.some(cell => cell !== "")) rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some(cell => cell !== "")) rows.push(row);

  if (rows.length < 2) return { headers: rows[0] || [], rows: [] };
  const headers = rows[0].map((h, idx) => h || `COL_${idx + 1}`);
  const objects = rows.slice(1).map((r, idx) => {
    const obj = { __excelRowNum: idx + 2 };
    headers.forEach((h, i) => { obj[h] = r[i] ?? ""; });
    return obj;
  });
  return { headers, rows: objects };
}

export function autoSuggestExcelMapping(headers = []) {
  const normHeaders = headers.map(h => ({ raw: h, norm: normalizeHeader(h) }));
  const fields = {};
  for (const f of MAPPING_FIELDS) {
    const exact = normHeaders.find(h => f.hints.some(ht => h.norm === normalizeHeader(ht)));
    if (exact) { fields[f.key] = exact.raw; continue; }
    const partial = normHeaders.find(h => f.hints.some(ht => h.norm.includes(normalizeHeader(ht))));
    fields[f.key] = partial ? partial.raw : "";
  }
  const sizePairs = [];
  for (let i = 1; i <= 5; i++) {
    const nCol = normHeaders.find(h => h.norm === `حجم${i}` || h.norm === `size${i}` || h.norm === `اسمالحجم${i}`);
    const pCol = normHeaders.find(h => h.norm === `سعرالحجم${i}` || h.norm === `سعرحجم${i}` || h.norm === `sizeprice${i}`);
    const bCol = normHeaders.find(h => h.norm === `باركودالحجم${i}` || h.norm === `sizebarcode${i}`);
    const cCol = normHeaders.find(h => h.norm === `كودالحجم${i}` || h.norm === `poscode${i}`);
    const stCol = normHeaders.find(h => h.norm === `مخزونحجم${i}` || h.norm === `مخزونالحجم${i}` || h.norm === `sizestock${i}`);
    const clrCol = normHeaders.find(h => h.norm === `الوانحجم${i}` || h.norm === `الوانالحجم${i}` || h.norm === `لونالحجم${i}` || h.norm === `sizecolors${i}` || h.norm === `sizecolor${i}`);
    const actCol = normHeaders.find(h => h.norm === `تفعيلحجم${i}` || h.norm === `تفعيلالحجم${i}` || h.norm === `حالهالحجم${i}` || h.norm === `sizeactive${i}`);
    if (nCol || pCol) {
      sizePairs.push({
        nameCol: nCol?.raw || "",
        priceCol: pCol?.raw || "",
        barcodeCol: bCol?.raw || "",
        posCodeCol: cCol?.raw || "",
        stockCol: stCol?.raw || "",
        colorCol: clrCol?.raw || "",
        activeCol: actCol?.raw || ""
      });
    }
  }
  return { fields, sizePairs };
}

function parseWeightPresets(raw) {
  if (!raw) return [0.25, 0.5, 0.75, 1];
  const map = { "ثمن": 0.125, "ربع": 0.25, "نص": 0.5, "نصف": 0.5, "تلت ارباع": 0.75, "كيلو": 1 };
  const list = String(raw).split(/[,،|]+/).map(tok => {
    const t = tok.trim();
    const key = t.replace(/كيلو/g, "").trim();
    if (map[t]) return map[t];
    if (map[key]) return map[key];
    const n = parseNumber(t);
    return (!Number.isNaN(n) && n > 0 && n <= 50) ? n : 0;
  }).filter(n => n > 0);
  return list.length ? Array.from(new Set(list)).sort((a, b) => a - b) : [0.25, 0.5, 0.75, 1];
}

export function parseMappedRowsToItems(rawRows = [], mapping = { fields: {}, sizePairs: [] }, { placeId, existingCategories = [], existingItems = [] } = {}) {
  const f = mapping.fields || {};
  const sizePairs = Array.isArray(mapping.sizePairs) ? mapping.sizePairs : [];
  const issues = [];
  if (!f.name_ar) {
    issues.push({ severity: "error", row: 1, column: "اسم الصنف بالعربية", itemName: "-", reason: "عمود اسم الصنف بالعربية إلزامي ولم يتم ربطه." });
    return { items: [], categoriesToCreate: [], issues, stats: { totalRows: rawRows.length, valid: 0, rejected: rawRows.length, warnings: 0 } };
  }

  const catByNorm = new Map();
  existingCategories.forEach(c => catByNorm.set(normalizeHeader(c.name_ar), c));
  const categoriesToCreate = [];
  const usedBarcodes = new Set(existingItems.map(i => String(i.barcode || "").trim()).filter(Boolean));
  const seenKeys = new Set();
  const items = [];
  let rejected = 0;

  rawRows.forEach((row, idx) => {
    const rowNum = row.__excelRowNum || idx + 2;
    const nameAr = String(row[f.name_ar] || "").trim();
    if (!nameAr) {
      rejected++;
      issues.push({ severity: "error", row: rowNum, column: f.name_ar, itemName: "-", reason: "اسم الصنف فارغ." });
      return;
    }

    const catName = f.category ? String(row[f.category] || "").trim() : "";
    const catNameEn = f.category_en ? String(row[f.category_en] || "").trim() : "";
    let categoryId = null;
    if (catName) {
      const ck = normalizeHeader(catName);
      if (catByNorm.has(ck)) {
        const hit = catByNorm.get(ck);
        categoryId = hit.id;
        if (catNameEn && !hit.name_en) hit.name_en = catNameEn;
      } else {
        const newCat = { id: generateUuid(), place_id: placeId, external_id: `xl_${slugify(catName, "cat")}`, pos_code: "", name_ar: catName, name_en: catNameEn, icon: "fa-solid fa-utensils", image_url: "", sort_order: existingCategories.length + categoriesToCreate.length, is_active: true };
        categoriesToCreate.push(newCat);
        catByNorm.set(ck, newCat);
        categoryId = newCat.id;
      }
    } else {
      issues.push({ severity: "warning", row: rowNum, column: "القسم", itemName: nameAr, reason: "عمود القسم فارغ — سيظهر الصنف ضمن الأصناف اليتيمة." });
    }

    const dupKey = `${normalizeHeader(nameAr)}::${normalizeHeader(catName || "none")}`;
    if (seenKeys.has(dupKey)) {
      issues.push({ severity: "warning", row: rowNum, column: "الاسم / القسم", itemName: nameAr, reason: "صف مكرر داخل نفس القسم في الملف." });
    } else seenKeys.add(dupKey);

    const barcode = f.barcode ? cleanImportedCode(row[f.barcode]) : "";
    if (barcode) {
      if (usedBarcodes.has(barcode)) {
        rejected++;
        issues.push({ severity: "error", row: rowNum, column: f.barcode, itemName: nameAr, reason: `الباركود (${barcode}) مكرر ومستخدم مسبقاً.` });
        return;
      }
      usedBarcodes.add(barcode);
    }

    const unitRaw = f.unit ? String(row[f.unit] || "").trim() : "";
    const isWeight = /(كيلو|كجم|جرام|وزن|kg|weight)/i.test(unitRaw);
    const rawPrice = f.price ? parseNumber(row[f.price]) : NaN;

    const sizes = [];
    if (!isWeight) {
      sizePairs.forEach((sp, sIdx) => {
        if (!sp.nameCol || !sp.priceCol) return;
        const sName = String(row[sp.nameCol] || "").trim();
        const sPrice = parseNumber(row[sp.priceCol]);
        if (!sName) return;
        if (Number.isNaN(sPrice) || sPrice <= 0) {
          issues.push({ severity: "error", row: rowNum, column: sp.priceCol, itemName: nameAr, reason: `سعر الحجم "${sName}" غير رقمي أو <= 0.` });
          return;
        }
        const rawSzStock = sp.stockCol ? parseNumber(row[sp.stockCol]) : NaN;
        const szColors = sp.colorCol ? normalizeColorList(row[sp.colorCol]) : [];
        const szColorSum = sumColorStock(szColors);
        const szStockQty = Number.isNaN(rawSzStock)
          ? (szColorSum.tracked ? szColorSum.total : null)
          : Math.max(0, Math.floor(rawSzStock));
        const szActRaw = sp.activeCol ? normalizeHeader(row[sp.activeCol]) : "";
        const szActive = szActRaw ? !["لا", "false", "0", "no", "موقوف"].includes(szActRaw) : true;
        sizes.push({
          name_ar: sName,
          price: sPrice,
          barcode: sp.barcodeCol ? cleanImportedCode(row[sp.barcodeCol]) : "",
          pos_code: sp.posCodeCol ? cleanImportedCode(row[sp.posCodeCol]) : "",
          stock_qty: szStockQty,
          is_active: szActive,
          attributes: szColors.length ? { color: szColors[0].name, color_hex: szColors[0].hex, colors: szColors } : {},
          sort_order: sIdx
        });
      });
    }

    let pricingType = "unit";
    let finalPrice = 0;
    let pricePerKg = 0;
    if (isWeight) {
      if (Number.isNaN(rawPrice) || rawPrice <= 0) {
        rejected++;
        issues.push({ severity: "error", row: rowNum, column: f.price || "السعر", itemName: nameAr, reason: "صنف محدد بالوزن ولكن سعر الكيلو غير رقمي أو مفقود." });
        return;
      }
      pricingType = "weight";
      finalPrice = rawPrice;
      pricePerKg = rawPrice;
    } else if (sizes.length > 0) {
      pricingType = "sizes";
      finalPrice = Math.min(...sizes.map(s => s.price));
    } else {
      if (Number.isNaN(rawPrice) || rawPrice <= 0) {
        rejected++;
        issues.push({ severity: "error", row: rowNum, column: f.price || "السعر", itemName: nameAr, reason: "السعر فارغ أو غير رقمي ولا توجد أحجام صالحة." });
        return;
      }
      finalPrice = rawPrice;
    }

    const availRaw = f.available ? normalizeHeader(row[f.available]) : "نعم";
    const isAvailable = !["لا", "خلصان", "false", "0", "no", "غيرمتوفر"].includes(availRaw);
    const tagsRaw = f.tags ? String(row[f.tags] || "") : "";
    const tags = tagsRaw ? tagsRaw.split(/[,،|]/).map(t => t.trim()).filter(Boolean) : [];
    const galleryUrls = f.gallery_urls
      ? String(row[f.gallery_urls] || "").split(/[|\n]+/).map(u => u.trim()).filter(Boolean).slice(0, 3)
      : [];
    const itemColors = f.colors ? normalizeColorList(row[f.colors]) : [];
    const parsedOg = f.option_groups ? parseOptionGroupsCell(row[f.option_groups]) : { optionGroups: [], groupedAddons: [] };
    const flatAddons = f.addons ? parseAddonsCell(row[f.addons]) : [];
    const allAddons = [...parsedOg.groupedAddons, ...flatAddons];

    items.push({
      id: generateUuid(),
      place_id: placeId,
      category_id: categoryId,
      name_ar: nameAr,
      name_en: f.name_en ? String(row[f.name_en] || "").trim() : "",
      description: f.description ? String(row[f.description] || "").trim() : "",
      pricing_type: pricingType,
      price: finalPrice,
      original_price: 0,
      weight_unit: "kg",
      price_per_kg: pricePerKg,
      default_weight: 0.5,
      weight_step: 0.25,
      weight_presets: isWeight ? parseWeightPresets(f.weight_presets ? row[f.weight_presets] : "") : [0.25, 0.5, 0.75, 1],
      barcode,
      pos_code: f.pos_code ? cleanImportedCode(row[f.pos_code]) : "",
      prep_time: f.prep_time ? String(row[f.prep_time] || "").trim() : "",
      calories: f.calories ? (parseInt(row[f.calories], 10) || 0) : 0,
      image_url: f.image_url ? String(row[f.image_url] || "").trim() : "",
      gallery_urls: galleryUrls,
      colors: itemColors,
      tags,
      is_available: isAvailable,
      size_mode: f.size_mode && /apparel|ملابس|احذية|أحذية|مقاسات/i.test(String(row[f.size_mode] || "")) ? "apparel" : "size",
      track_stock: (() => {
        const tsRaw = f.track_stock ? normalizeHeader(row[f.track_stock]) : "";
        const qtyVal = f.stock_qty ? parseNumber(row[f.stock_qty]) : NaN;
        if (["نعم", "true", "1", "yes"].includes(tsRaw)) return true;
        return !Number.isNaN(qtyVal) || sumColorStock(itemColors).tracked;
      })(),
      stock_qty: (() => {
        const qtyVal = f.stock_qty ? parseNumber(row[f.stock_qty]) : NaN;
        const cSum = sumColorStock(itemColors);
        if (!Number.isNaN(qtyVal)) return Math.max(0, Math.floor(qtyVal));
        return cSum.tracked ? cSum.total : null;
      })(),
      sort_order: existingItems.length + items.length,
      __sizes: sizes,
      __optionGroups: parsedOg.optionGroups,
      __addons: allAddons
    });
  });

  const warnings = issues.filter(i => i.severity === "warning").length;
  return {
    items,
    categoriesToCreate,
    issues,
    stats: { totalRows: rawRows.length, valid: items.length, rejected, warnings }
  };
}

export function formatExcelIssuesReport(report) {
  const lines = [
    `تقرير استيراد الإكسل — BederPOS 2027`,
    `الإجمالي: ${report.stats.totalRows} | صالح: ${report.stats.valid} | مرفوض: ${report.stats.rejected} | تحذيرات: ${report.stats.warnings}`,
    "------------------------------------------------------------"
  ];
  (report.issues || []).forEach((it, idx) => {
    lines.push(`${idx + 1}. [${it.severity === "error" ? "خطأ" : "تحذير"}] صف ${it.row} | عمود: ${it.column} | الصنف: ${it.itemName} -> ${it.reason}`);
  });
  return lines.join("\n");
}

function csvCell(val) {
  const s = String(val ?? "");
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function buildSampleCsvContent() {
  const header = [
    "الاسم", "الاسم_بالانجليزية", "القسم", "القسم_بالانجليزية", "الوصف", "السعر", "وحدة_القياس",
    "الأوزان_المتاحة", "كود_POS", "الباركود", "نوع_المقاسات", "تفعيل_الجرد", "الكمية_المتاحة",
    "ألوان_الصنف", "صور_اضافية", "مجموعات_الخيارات", "الاضافات",
    "حجم 1", "سعر الحجم 1", "باركود الحجم 1", "مخزون حجم 1", "ألوان الحجم 1", "تفعيل الحجم 1",
    "حجم 2", "سعر الحجم 2", "باركود الحجم 2", "مخزون حجم 2", "ألوان الحجم 2", "تفعيل الحجم 2"
  ];
  const rows = [
    ["ساندوتش كريسبي", "Crispy Sandwich", "ساندوتشات", "Sandwiches", "دجاج مقرمش مع صوص خاص", "95", "عادي", "", "800101", excelSafeBarcode("2001000000017"), "size", "لا", "", "", "", "نوع الخبز[فردي|إجباري]: عادي=0, سوري=10", "جبنة شيدر=15 | هالبينو=5", "", "", "", "", "", "", "", "", "", "", "", ""],
    ["كفتة مشوية", "Grilled Kofta", "مشويات", "Grills", "كفتة فحم بلدي", "480", "كيلو", "ربع, نص, تلت ارباع, كيلو", "800201", "", "size", "لا", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", ""],
    ["حقيبة يد جلد", "Leather Handbag", "إكسسوارات", "Accessories", "خامة جلد طبيعي (ألوان بدون مقاسات)", "420", "عادي", "", "800300", "", "size", "نعم", "10", "أسود:#111827=2 | أبيض:#f8fafc=5 | بيج:#d6c5a3=1 | بينك:#ec4899=2", "https://example.com/bag2.jpg | https://example.com/bag3.jpg", "", "", "", "", "", "", "", "", "", "", "", "", "", ""],
    ["تيشيرت بولو", "Polo T-Shirt", "ملابس", "Apparel", "قطن 100%", "250", "عادي", "", "800301", "", "apparel", "نعم", "", "", "", "", "", "M", "250", "8003011", "4", "أسود:#111827 | كحلي:#1e3a8a", "نعم", "L", "250", "8003012", "5", "أبيض:#f8fafc | أحمر:#dc2626", "نعم"]
  ];
  return "\uFEFF" + [header, ...rows].map(r => r.map(csvCell).join(",")).join("\n");
}

export function exportItemsToCsv(items = [], categories = []) {
  const catOf = id => categories.find(c => c.id === id) || null;
  const maxSizes = Math.max(2, ...items.map(it => (Array.isArray(it.sizes) ? it.sizes.length : 0)));
  const header = [
    "الاسم", "الاسم_بالانجليزية", "القسم", "القسم_بالانجليزية", "الوصف",
    "السعر", "وحدة_القياس", "الأوزان_المتاحة", "كود_POS", "الباركود", "متوفر",
    "نوع_المقاسات", "تفعيل_الجرد", "الكمية_المتاحة",
    "ألوان_الصنف", "صور_اضافية", "مجموعات_الخيارات", "الاضافات"
  ];
  for (let i = 1; i <= maxSizes; i++) {
    header.push(`حجم ${i}`, `سعر الحجم ${i}`, `كود الحجم ${i}`, `باركود الحجم ${i}`, `مخزون حجم ${i}`, `ألوان الحجم ${i}`, `تفعيل الحجم ${i}`);
  }
  const rows = items.map(it => {
    const cat = catOf(it.category_id);
    const isWeight = it.pricing_type === "weight";
    const row = [
      it.name_ar || "",
      it.name_en || "",
      cat?.name_ar || "",
      cat?.name_en || "",
      it.description || "",
      isWeight ? (it.price_per_kg || it.price || 0) : (it.price || 0),
      isWeight ? "كيلو" : "عادي",
      isWeight && Array.isArray(it.weight_presets) ? it.weight_presets.join(", ") : "",
      it.pos_code || "",
      excelSafeBarcode(it.barcode || ""),
      it.is_available === false ? "لا" : "نعم",
      it.size_mode === "apparel" ? "apparel" : "size",
      it.track_stock ? "نعم" : "لا",
      it.stock_qty === null || it.stock_qty === undefined ? "" : it.stock_qty,
      serializeColorList(it.colors || []),
      Array.isArray(it.gallery_urls) ? it.gallery_urls.filter(Boolean).slice(0, 3).join(" | ") : "",
      serializeOptionGroupsCell(it.option_groups || [], it.addons || []),
      serializeAddonsCell(it.addons || [])
    ];
    const szList = Array.isArray(it.sizes) ? it.sizes : [];
    for (let i = 0; i < maxSizes; i++) {
      const sz = szList[i];
      row.push(
        sz ? (sz.name_ar || sz.name || "") : "",
        sz ? (sz.price ?? "") : "",
        sz ? (sz.pos_code || "") : "",
        sz ? excelSafeBarcode(sz.barcode || "") : "",
        sz && sz.stock_qty !== null && sz.stock_qty !== undefined ? sz.stock_qty : "",
        sz ? serializeColorList(getSizeColors(sz)) : "",
        sz ? (sz.is_active === false ? "لا" : "نعم") : ""
      );
    }
    return row;
  });
  return "\uFEFF" + [header, ...rows].map(r => r.map(csvCell).join(",")).join("\n");
}
