/**
 * BederPOS 2027 — Admin Tab 2: Categories CRUD + Orphan Items Guard.
 */
import { adminStore, reloadAdminState, esc, toast, compressImageDataUrl, readAndCompressImageFileWithStats, IMG_FALLBACK } from "./context.js";
import { autoTranslateArabicToEnglish } from "../../core/i18n.js";
import { resolveImageUploadTarget } from "../../core/supabase-storage.js";
import { logError } from "../../core/logger.js";

let repoRef = null;
let tabBound = false;
let editingCatId = null;

export function renderCategoriesTab() {
  const { categories, items } = adminStore.getState();
  const orphans = items.filter(it => !it.category_id || !categories.some(c => c.id === it.category_id));
  const banner = document.getElementById("catOrphanBanner");
  if (banner) {
    if (orphans.length) {
      banner.style.display = "flex";
      const opts = categories.map(c => `<option value="${esc(c.id)}">${esc(c.name_ar)}</option>`).join("");
      banner.innerHTML = `
        <span>⚠️ يوجد <strong>${orphans.length}</strong> صنف يتيم بدون قسم.</span>
        <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
          <select id="orphanTargetCat" class="input" style="width:auto;">${opts}</select>
          <button type="button" class="btn btn-sm btn-primary" id="reassignOrphansBtn">نقل الكل للقسم</button>
          <button type="button" class="btn btn-sm btn-danger" id="deleteOrphansBtn">حذف اليتيمة</button>
        </div>`;
      banner.querySelector("#reassignOrphansBtn")?.addEventListener("click", async () => {
        const targetId = banner.querySelector("#orphanTargetCat")?.value;
        if (!targetId) return;
        for (const it of orphans) await repoRef.items.save({ ...it, category_id: targetId });
        await reloadAdminState(repoRef);
        toast(`✅ تم نقل ${orphans.length} صنف يتيم بنجاح.`, "success");
      });
      banner.querySelector("#deleteOrphansBtn")?.addEventListener("click", async () => {
        if (!confirm(`حذف ${orphans.length} صنف يتيم نهائياً؟`)) return;
        for (const it of orphans) await repoRef.items.remove(it.id);
        await reloadAdminState(repoRef);
        toast("تم حذف الأصناف اليتيمة.", "info");
      });
    } else banner.style.display = "none";
  }

  const sortedCats = [...categories].sort((a, b) => Number(a.sort_order ?? 9999) - Number(b.sort_order ?? 9999));
  const tbody = document.getElementById("categoriesTableBody");
  if (!tbody) return;
  tbody.innerHTML = sortedCats.map((c, idx) => {
    const cnt = items.filter(i => i.category_id === c.id).length;
    return `<tr>
      <td style="white-space:nowrap;">
        <div style="display:flex; gap:3px; align-items:center;">
          <span class="pill" style="min-width:26px; justify-content:center;">${idx + 1}</span>
          <button type="button" class="btn btn-sm" data-cmove="${esc(c.id)}:top" title="نقل لأول القائمة" ${idx === 0 ? "disabled" : ""}>🔝</button>
          <button type="button" class="btn btn-sm" data-cmove="${esc(c.id)}:up" title="أعلى" ${idx === 0 ? "disabled" : ""}>▲</button>
          <button type="button" class="btn btn-sm" data-cmove="${esc(c.id)}:down" title="أسفل" ${idx === sortedCats.length - 1 ? "disabled" : ""}>▼</button>
        </div>
      </td>
      <td><img class="thumb" src="${esc(c.image_url || IMG_FALLBACK)}" alt="" onerror="this.onerror=null;this.src='${IMG_FALLBACK}'"></td>
      <td><strong>${esc(c.name_ar)}</strong><div style="font-size:0.74rem;color:var(--text-muted);">${esc(c.name_en || "")}</div></td>
      <td><code>${esc(c.pos_code || "—")}</code></td>
      <td><span class="pill accent">${cnt} صنف</span></td>
      <td>
        <div style="display:flex; gap:6px; flex-wrap:wrap;">
          <button type="button" class="btn btn-sm" data-cedit="${esc(c.id)}">✏️ تعديل</button>
          <button type="button" class="btn btn-sm btn-warn" data-cdel-only="${esc(c.id)}" title="حذف القسم فقط (تبقى الأصناف كأصناف يتيمة)">🗑️ قسم فقط</button>
          <button type="button" class="btn btn-sm btn-danger" data-cdel-all="${esc(c.id)}" title="حذف القسم بكل أصنافه">💥 الكل</button>
        </div>
      </td>
    </tr>`;
  }).join("") || `<tr><td colspan="6" style="text-align:center;color:var(--text-muted);">لا توجد أقسام بعد.</td></tr>`;

  tbody.querySelectorAll("[data-cmove]").forEach(b => b.addEventListener("click", async () => {
    const [cid, dir] = b.dataset.cmove.split(":");
    await moveCategoryOrder(cid, dir);
  }));
  tbody.querySelectorAll("[data-cedit]").forEach(b => b.addEventListener("click", () => openCatModal(b.dataset.cedit)));
  tbody.querySelectorAll("[data-cdel-only]").forEach(b => b.addEventListener("click", async () => {
    const cat = categories.find(x => x.id === b.dataset.cdelOnly);
    const affected = items.filter(i => i.category_id === b.dataset.cdelOnly);
    if (!confirm(`حذف القسم "${cat?.name_ar}" فقط؟\n(${affected.length} صنف لن يُحذف وسيُحوَّل إلى أصناف يتيمة يمكن نقلها لاحقاً)`)) return;
    for (const it of affected) await repoRef.items.save({ ...it, category_id: null });
    await repoRef.categories.remove(b.dataset.cdelOnly);
    await reloadAdminState(repoRef);
    toast("تم حذف القسم مع الإبقاء على الأصناف كأصناف يتيمة.", "info");
  }));
  tbody.querySelectorAll("[data-cdel-all]").forEach(b => b.addEventListener("click", async () => {
    const cat = categories.find(x => x.id === b.dataset.cdelAll);
    const affected = items.filter(i => i.category_id === b.dataset.cdelAll);
    if (!confirm(`⚠️ حذف شامل للقسم "${cat?.name_ar}" ومعه ${affected.length} صنف نهائياً؟`)) return;
    for (const it of affected) await repoRef.items.remove(it.id);
    await repoRef.categories.remove(b.dataset.cdelAll);
    await reloadAdminState(repoRef);
    toast("تم حذف القسم وجميع أصنافه.", "success");
  }));
}

async function moveCategoryOrder(catId, direction) {
  const sorted = [...adminStore.getState().categories].sort((a, b) => Number(a.sort_order ?? 9999) - Number(b.sort_order ?? 9999));
  const idx = sorted.findIndex(c => c.id === catId);
  if (idx < 0) return;
  const [moved] = sorted.splice(idx, 1);
  if (direction === "top") sorted.unshift(moved);
  else if (direction === "up") sorted.splice(Math.max(0, idx - 1), 0, moved);
  else if (direction === "down") sorted.splice(Math.min(sorted.length, idx + 1), 0, moved);
  for (let i = 0; i < sorted.length; i++) {
    if (Number(sorted[i].sort_order) !== i) {
      await repoRef.categories.save({ ...sorted[i], sort_order: i });
    }
  }
  await reloadAdminState(repoRef);
  toast(`✅ تم تحديث ترتيب ظهور «${moved.name_ar}» في المنيو.`, "success");
}

export function openCatModal(catId = null) {
  editingCatId = catId;
  const cat = catId ? adminStore.getState().categories.find(c => c.id === catId) : null;
  document.getElementById("catModalTitle").textContent = cat ? `تعديل قسم: ${cat.name_ar}` : "إضافة قسم جديد";
  document.getElementById("catNameAr").value = cat?.name_ar || "";
  document.getElementById("catNameEn").value = cat?.name_en || "";
  document.getElementById("catPosCode").value = cat?.pos_code || "";
  document.getElementById("catSortOrder").value = cat ? Number(cat.sort_order ?? 0) : adminStore.getState().categories.length;
  document.getElementById("catImageUrl").value = cat?.image_url || "";
  document.getElementById("catImagePreview").src = cat?.image_url || IMG_FALLBACK;
  document.getElementById("catModalBackdrop").classList.add("open");
}

export function initCategoriesTab(repo) {
  repoRef = repo;
  if (tabBound) return;
  tabBound = true;
  document.getElementById("addCatBtn")?.addEventListener("click", () => openCatModal(null));
  document.getElementById("catModalCloseBtn")?.addEventListener("click", () => document.getElementById("catModalBackdrop").classList.remove("open"));
  document.getElementById("catImageFile")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const { validateUploadedImageFile } = await import("../../core/html.js");
    const chk = validateUploadedImageFile(file);
    if (!chk.ok) { toast(chk.error, "error", 5500); e.target.value = ""; return; }
    const { dataUrl, originalBytes, compressedBytes, savedPct } = await readAndCompressImageFileWithStats(file, { maxWidth: 720, maxHeight: 720, quality: 0.82, maxBytes: 70000 });
    const uploaded = await resolveImageUploadTarget({ repo: repoRef, place: adminStore.getState().place, folder: "categories", dataUrl });
    const finalUrl = uploaded.url || dataUrl;
    document.getElementById("catImageUrl").value = finalUrl;
    document.getElementById("catImagePreview").src = finalUrl;
    const stNote = uploaded.storage === "supabase_storage" ? " • رُفعت إلى Storage ☁️" : "";
    toast(`🗜️ تم ضغط صورة القسم: ${Math.round(originalBytes / 1024)} KB ← ${Math.round(compressedBytes / 1024)} KB (توفير ${savedPct}%)${stNote}`, "info", 4500);
  });
  document.getElementById("catSaveBtn")?.addEventListener("click", async () => {
    const { place, categories } = adminStore.getState();
    const existing = editingCatId ? categories.find(c => c.id === editingCatId) : null;
    try {
      const rawOrder = parseInt(document.getElementById("catSortOrder")?.value, 10);
      let catImgUrl = document.getElementById("catImageUrl").value.trim();
      if (catImgUrl.startsWith("data:image/") && catImgUrl.length > 95000) {
        catImgUrl = await compressImageDataUrl(catImgUrl, { maxWidth: 720, maxHeight: 720, quality: 0.82, maxBytes: 70000 });
      }
      const catNameAr = document.getElementById("catNameAr").value.trim();
      let catNameEn = document.getElementById("catNameEn").value.trim();
      if (!catNameEn && catNameAr && adminStore.getState().settings?.order_rules?.autoTranslateEn !== false) {
        catNameEn = await autoTranslateArabicToEnglish(catNameAr);
        if (catNameEn) document.getElementById("catNameEn").value = catNameEn;
      }
      await repoRef.categories.save({
        ...(existing || {}),
        place_id: place.id,
        name_ar: catNameAr,
        name_en: catNameEn,
        pos_code: document.getElementById("catPosCode").value.trim(),
        image_url: catImgUrl,
        sort_order: Number.isNaN(rawOrder) ? (existing ? existing.sort_order : categories.length) : Math.max(0, rawOrder)
      });
      document.getElementById("catModalBackdrop").classList.remove("open");
      await reloadAdminState(repoRef);
      toast(existing ? "✅ تم تعديل القسم." : "✅ تمت إضافة القسم بنجاح.", "success");
    } catch (err) {
      logError({ page: "admin.html", action: "save_category", message: err?.message || String(err), detail: err });
      toast("❌ تعذر حفظ القسم: " + (err?.message || err), "error", 6000);
    }
  });
}
