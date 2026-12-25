/**
 * BederPOS 2027 — Admin Tab 4: Excel/CSV Import with Dynamic Column Mapping & Detailed Error Report.
 */
import { adminStore, reloadAdminState, esc, toast, downloadTextFile } from "./context.js";
import {
  MAPPING_FIELDS, parseCsvText, autoSuggestExcelMapping,
  parseMappedRowsToItems, formatExcelIssuesReport,
  buildSampleCsvContent, exportItemsToCsv
} from "../../domain/excel.js";

let repoRef = null;
let tabBound = false;
let rawHeaders = [];
let rawRows = [];
let lastReport = null;

export function renderExcelTab() {
  // Static layout managed in admin.html; report & mapping rendered dynamically.
}

function renderMappingUI(suggested) {
  const host = document.getElementById("xlMappingHost");
  if (!host) return;
  const opts = `<option value="">&lt;تجاهل الخانة&gt;</option>` +
    rawHeaders.map(h => `<option value="${esc(h)}">${esc(h)}</option>`).join("");
  host.innerHTML = MAPPING_FIELDS.map(f => `
    <div>
      <label class="field-label">${esc(f.label)}:</label>
      <select class="input" data-xl-map="${esc(f.key)}">${opts}</select>
    </div>`).join("");
  MAPPING_FIELDS.forEach(f => {
    const el = host.querySelector(`[data-xl-map="${f.key}"]`);
    if (el && suggested.fields[f.key]) el.value = suggested.fields[f.key];
  });

  const spHost = document.getElementById("xlSizePairsHost");
  const pairs = suggested.sizePairs.length ? suggested.sizePairs : [{ nameCol: "", priceCol: "", barcodeCol: "", posCodeCol: "", stockCol: "", colorCol: "", activeCol: "" }];
  spHost.innerHTML = `<div style="display:grid; grid-template-columns:repeat(7,minmax(90px,1fr)); gap:6px; margin-bottom:4px; font-size:0.72rem; color:var(--text-muted); font-weight:700; overflow-x:auto;"><span>اسم الحجم</span><span>سعر الحجم</span><span>باركود الحجم</span><span>كود POS</span><span>مخزون الحجم</span><span>ألوان الحجم</span><span>تفعيل الحجم</span></div>` +
    pairs.map((p, i) => `
    <div style="display:grid; grid-template-columns:repeat(7,minmax(90px,1fr)); gap:6px; margin-bottom:6px; overflow-x:auto;">
      <select class="input" data-xl-sp="nameCol" data-i="${i}">${opts}</select>
      <select class="input" data-xl-sp="priceCol" data-i="${i}">${opts}</select>
      <select class="input" data-xl-sp="barcodeCol" data-i="${i}">${opts}</select>
      <select class="input" data-xl-sp="posCodeCol" data-i="${i}">${opts}</select>
      <select class="input" data-xl-sp="stockCol" data-i="${i}">${opts}</select>
      <select class="input" data-xl-sp="colorCol" data-i="${i}">${opts}</select>
      <select class="input" data-xl-sp="activeCol" data-i="${i}">${opts}</select>
    </div>`).join("");
  pairs.forEach((p, i) => {
    ["nameCol", "priceCol", "barcodeCol", "posCodeCol", "stockCol", "colorCol", "activeCol"].forEach(k => {
      const sel = spHost.querySelector(`[data-xl-sp="${k}"][data-i="${i}"]`);
      if (sel && p[k]) sel.value = p[k];
    });
  });

  document.getElementById("xlMappingCard").style.display = "block";
}

function readCurrentMapping() {
  const fields = {};
  document.querySelectorAll("[data-xl-map]").forEach(el => { fields[el.dataset.xlMap] = el.value; });
  const pairIndexes = new Set(Array.from(document.querySelectorAll("[data-xl-sp]")).map(el => Number(el.dataset.i)));
  const sizePairs = Array.from(pairIndexes).sort((a, b) => a - b).map(i => {
    const get = k => document.querySelector(`[data-xl-sp="${k}"][data-i="${i}"]`)?.value || "";
    return { nameCol: get("nameCol"), priceCol: get("priceCol"), barcodeCol: get("barcodeCol"), posCodeCol: get("posCodeCol"), stockCol: get("stockCol"), colorCol: get("colorCol"), activeCol: get("activeCol") };
  });
  return { fields, sizePairs };
}

function renderReportUI(report) {
  const box = document.getElementById("xlReportBox");
  if (!box) return;
  box.style.display = "block";
  const rows = (report.issues || []).map(it =>
    `<tr><td><span class="pill ${it.severity === "error" ? "err" : "warn"}">${it.severity === "error" ? "خطأ" : "تحذير"}</span></td><td>${it.row}</td><td>${esc(it.column)}</td><td>${esc(it.itemName)}</td><td>${esc(it.reason)}</td></tr>`
  ).join("");
  box.innerHTML = `
    <div class="alert-box ${report.stats.rejected ? "err" : "ok"}">
      <span><strong>نتيجة التحليل:</strong> إجمالي ${report.stats.totalRows} • صالح <strong>${report.stats.valid}</strong> • مرفوض <strong>${report.stats.rejected}</strong> • تحذيرات <strong>${report.stats.warnings}</strong> • أقسام جديدة: <strong>${report.categoriesToCreate.length}</strong></span>
      <div style="display:flex; gap:6px; flex-wrap:wrap;">
        <button type="button" class="btn btn-sm" id="xlCopyReportBtn">📋 نسخ التقرير</button>
        <button type="button" class="btn btn-sm" id="xlDlReportBtn">📥 تنزيل .txt</button>
        <button type="button" class="btn btn-sm btn-success" id="xlConfirmAppendBtn" ${report.items.length ? "" : "disabled"}>✅ استيراد (إضافة)</button>
      </div>
    </div>
    ${rows ? `<div class="table-wrap"><table><thead><tr><th>النوع</th><th>الصف</th><th>العمود</th><th>الصنف</th><th>السبب</th></tr></thead><tbody>${rows}</tbody></table></div>` : ""}
  `;
  box.querySelector("#xlCopyReportBtn")?.addEventListener("click", () => {
    navigator.clipboard?.writeText(formatExcelIssuesReport(report));
    toast("تم نسخ تقرير الأخطاء.", "success");
  });
  box.querySelector("#xlDlReportBtn")?.addEventListener("click", () => {
    downloadTextFile("excel-import-report.txt", formatExcelIssuesReport(report));
  });
  box.querySelector("#xlConfirmAppendBtn")?.addEventListener("click", async () => {
    for (const c of report.categoriesToCreate) await repoRef.categories.save(c);
    for (const it of report.items) {
      const sizes = it.__sizes || [];
      const optionGroups = it.__optionGroups || [];
      const addons = it.__addons || [];
      const clean = { ...it };
      delete clean.__sizes;
      delete clean.__optionGroups;
      delete clean.__addons;
      await repoRef.items.save(clean, { sizes, optionGroups, addons });
    }
    await reloadAdminState(repoRef);
    toast(`🎉 تم استيراد ${report.items.length} صنف و${report.categoriesToCreate.length} قسم جديد بنجاح!`, "success", 5500);
    document.getElementById("xlMappingCard").style.display = "none";
  });
}

function loadSheetJsIfNeeded() {
  if (typeof window.XLSX !== "undefined") return Promise.resolve(true);
  return new Promise((resolve) => {
    const s = document.createElement("script");
    s.src = "https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js";
    s.async = true;
    const timer = setTimeout(() => resolve(false), 8000);
    s.onload = () => { clearTimeout(timer); resolve(typeof window.XLSX !== "undefined"); };
    s.onerror = () => { clearTimeout(timer); resolve(false); };
    document.head.appendChild(s);
  });
}

export function initExcelTab(repo) {
  repoRef = repo;
  if (tabBound) return;
  tabBound = true;
  document.getElementById("xlSampleBtn")?.addEventListener("click", () => {
    downloadTextFile("BederPOS_2027_Template.csv", buildSampleCsvContent(), "text/csv;charset=utf-8");
  });
  document.getElementById("xlExportCsvBtn")?.addEventListener("click", () => {
    const { items, categories } = adminStore.getState();
    downloadTextFile("BederPOS_Menu_Export.csv", exportItemsToCsv(items, categories), "text/csv;charset=utf-8");
  });
  document.getElementById("xlFileInput")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      if (file.name.toLowerCase().endsWith(".csv")) {
        const parsed = parseCsvText(await file.text());
        rawHeaders = parsed.headers;
        rawRows = parsed.rows;
      } else {
        const loaded = await loadSheetJsIfNeeded();
        if (!loaded) {
          toast("تعذر تحميل مكتبة SheetJS لقراءة .xlsx (تحقق من الإنترنت أو احفظ الملف بصيغة CSV للعمل أوفلاين).", "warning", 6500);
          return;
        }
        const buf = await file.arrayBuffer();
        const wb = window.XLSX.read(buf, { type: "array" });
        const sheet = wb.Sheets[wb.SheetNames[0]];
        const json = window.XLSX.utils.sheet_to_json(sheet, { defval: "" });
        rawHeaders = json.length ? Object.keys(json[0]) : [];
        rawRows = json.map((r, i) => ({ ...r, __excelRowNum: i + 2 }));
      }
      if (!rawRows.length) { toast("الملف فارغ أو لا يحتوي على صفوف بيانات.", "error"); return; }
      renderMappingUI(autoSuggestExcelMapping(rawHeaders));
      toast(`تمت قراءة ${rawRows.length} صف — راجع ربط الأعمدة ثم اضغط معاينة.`, "info");
    } catch (err) {
      toast("فشل قراءة الملف: " + (err?.message || err), "error");
    }
  });
  document.getElementById("xlPreviewBtn")?.addEventListener("click", () => {
    const { place, categories, items } = adminStore.getState();
    lastReport = parseMappedRowsToItems(rawRows, readCurrentMapping(), {
      placeId: place.id,
      existingCategories: categories,
      existingItems: items
    });
    renderReportUI(lastReport);
  });
}
