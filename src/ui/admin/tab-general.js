/**
 * BederPOS 2027 — Admin Tab 1: Place Identity, Business Domain, Auto-Compressed Logo/Cover & Themes.
 * Includes live save feedback and stops duplicating logo_url inside cover_url (eliminates 2MB places bloat).
 */
import {
  adminStore, reloadAdminState, esc, toast,
  compressImageDataUrl, readAndCompressImageFileWithStats, IMG_FALLBACK
} from "./context.js";
import { validateUploadedImageFile, sanitizeHttpUrl, sanitizeImageUrl } from "../../core/html.js";
import { resolveImageUploadTarget } from "../../core/supabase-storage.js";
import { logError } from "../../core/logger.js";

let repoRef = null;
let tabBound = false;
let draftExtraPhones = [];

function renderExtraPhonesDraft() {
  const host = document.getElementById("genExtraPhonesHost");
  if (!host) return;
  if (!draftExtraPhones.length) {
    host.innerHTML = `<div style="font-size:0.78rem; color:var(--text-muted);">اضغط «+ إضافة رقم هاتف» لإضافة أرقام إضافية (مثل رقم الدليفري أو فرع آخر).</div>`;
    return;
  }
  host.innerHTML = draftExtraPhones.map((p, i) => `
    <div style="display:grid; grid-template-columns:1fr 1fr auto; gap:6px; margin-bottom:6px; align-items:center;">
      <input type="text" class="input" data-ep-f="label" data-ep-i="${i}" value="${esc(p.label || "")}" placeholder="المسمى (مثال: دليفري / فرع 2)">
      <input type="text" class="input" data-ep-f="number" data-ep-i="${i}" value="${esc(p.number || "")}" dir="ltr" placeholder="010xxxxxxxx">
      <button type="button" class="btn btn-sm btn-danger" data-ep-del="${i}">✕</button>
    </div>`).join("");
  host.querySelectorAll("[data-ep-f]").forEach(inp => inp.addEventListener("input", () => {
    const i = Number(inp.dataset.epI);
    const f = inp.dataset.epF;
    if (draftExtraPhones[i]) draftExtraPhones[i][f] = inp.value;
  }));
  host.querySelectorAll("[data-ep-del]").forEach(btn => btn.addEventListener("click", () => {
    draftExtraPhones.splice(Number(btn.dataset.epDel), 1);
    renderExtraPhonesDraft();
  }));
}

export function renderGeneralTab() {
  const { place, settings } = adminStore.getState();
  if (!place) return;
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v ?? ""; };
  set("genNameAr", place.name_ar);
  set("genNameEn", place.name_en);
  set("genTagline", place.tagline);
  set("genDesc", place.description);
  set("genDomain", place.business_domain || "restaurant");
  set("genCurrency", place.currency || "ج.م");
  set("genWhatsapp", place.contact?.whatsappOrderNumber || "");
  set("genPhone", place.contact?.phoneNumbers?.[0]?.number || "");
  draftExtraPhones = (Array.isArray(place.contact?.phoneNumbers) ? place.contact.phoneNumbers : [])
    .slice(1)
    .map(p => ({ label: p?.label || "", number: p?.number || "" }));
  renderExtraPhonesDraft();
  set("genFacebookUrl", place.contact?.facebookUrl || "");
  set("genInstagramUrl", place.contact?.instagramUrl || "");
  set("genPlaceAddress", place.contact?.address || "");
  set("genHours", place.schedule?.displayHours || "");
  set("genLogoUrl", place.logo_url || "");
  set("genThemeSelect", settings?.theme?.activeThemeId || "charcoal-grill");
  const coverCb = document.getElementById("genLogoAsCover");
  if (coverCb) coverCb.checked = Boolean(settings?.ui_config?.logoAsCover);
  set("genLogoCoverFit", settings?.ui_config?.logoCoverFit || "contain");
  const preview = document.getElementById("genLogoPreview");
  if (preview) {
    preview.src = place.logo_url || IMG_FALLBACK;
    preview.onerror = () => { preview.onerror = null; preview.src = IMG_FALLBACK; };
  }
}

export function initGeneralTab(repo) {
  repoRef = repo;
  if (tabBound) return;
  tabBound = true;
  document.getElementById("genAddPhoneBtn")?.addEventListener("click", () => {
    draftExtraPhones.push({ label: "", number: "" });
    renderExtraPhonesDraft();
  });
  document.getElementById("genLogoFile")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const imgChk = validateUploadedImageFile(file);
    if (!imgChk.ok) { toast(imgChk.error, "error", 5500); e.target.value = ""; return; }
    try {
      const { dataUrl, originalBytes, compressedBytes, savedPct } = await readAndCompressImageFileWithStats(file, { maxWidth: 960, maxHeight: 540, quality: 0.82, maxBytes: 90000 });
      const place = adminStore.getState().place;
      const uploaded = await resolveImageUploadTarget({ repo: repoRef, place, folder: "logos", dataUrl });
      const finalUrl = uploaded.url || dataUrl;
      document.getElementById("genLogoUrl").value = finalUrl;
      document.getElementById("genLogoPreview").src = finalUrl;
      if (place) {
        await repoRef.media.save({
          place_id: place.id,
          kind: "logo",
          path: uploaded.path || `uploads/logo_${Date.now()}_${file.name}`,
          mime_type: "image/webp",
          size_bytes: uploaded.sizeBytes || compressedBytes,
          storage_url: finalUrl
        });
      }
      const stNote = uploaded.storage === "supabase_storage" ? " • رُفعت إلى Storage ☁️" : "";
      toast(`✅ تم ضغط اللوجو تلقائياً: ${Math.round(originalBytes / 1024)} KB ← ${Math.round(compressedBytes / 1024)} KB (توفير ${savedPct}%)${stNote} — اضغط «حفظ الهوية والقالب».`, "info", 6000);
    } catch (err) {
      logError({ page: "admin.html", action: "upload_logo", message: err?.message || String(err), detail: err });
      toast("❌ تعذر رفع اللوجو: " + (err?.message || err), "error", 6000);
    }
  });

  document.getElementById("bulkCompressImagesBtn")?.addEventListener("click", async () => {
    const btn = document.getElementById("bulkCompressImagesBtn");
    const { place, categories, items } = adminStore.getState();
    if (!place) { toast("لم يتم تحميل بيانات المكان بعد.", "warning"); return; }
    if (btn && !btn.dataset.origLabel) btn.dataset.origLabel = btn.textContent || "🗜️ ضغط جميع الصور الحالية";
    if (btn) { btn.disabled = true; btn.textContent = "⏳ جاري ضغط الصور..."; }
    try {
      let count = 0;
      let savedBytes = 0;
      if (place.logo_url && place.logo_url.startsWith("data:image/") && place.logo_url.length > 65000) {
        const nextLogo = await compressImageDataUrl(place.logo_url, { maxWidth: 960, maxHeight: 540, quality: 0.82, maxBytes: 90000 });
        if (nextLogo.length < place.logo_url.length) {
          savedBytes += (place.logo_url.length - nextLogo.length);
          await repoRef.places.save({ ...place, logo_url: nextLogo, cover_url: "" });
          count++;
        }
      }
      for (const c of (categories || [])) {
        if (c.image_url && c.image_url.startsWith("data:image/") && c.image_url.length > 65000) {
          const nextImg = await compressImageDataUrl(c.image_url, { maxWidth: 720, maxHeight: 720, quality: 0.82, maxBytes: 70000 });
          if (nextImg.length < c.image_url.length) {
            savedBytes += (c.image_url.length - nextImg.length);
            await repoRef.categories.save({ ...c, image_url: nextImg });
            count++;
          }
        }
      }
      for (const it of (items || [])) {
        if (it.image_url && it.image_url.startsWith("data:image/") && it.image_url.length > 65000) {
          const nextImg = await compressImageDataUrl(it.image_url, { maxWidth: 720, maxHeight: 720, quality: 0.82, maxBytes: 70000 });
          if (nextImg.length < it.image_url.length) {
            savedBytes += (it.image_url.length - nextImg.length);
            await repoRef.items.save({ ...it, image_url: nextImg });
            count++;
          }
        }
      }
      await reloadAdminState(repoRef);
      if (count > 0) {
        toast(`✅ تم ضغط ${count} صورة وتوفير ${Math.round(savedBytes / 1024)} KB بنجاح!`, "success", 6500);
      } else {
        toast("👌 جميع الصور الحالية مضغوطة بالفعل ولا تحتاج لتقليص.", "info");
      }
    } catch (err) {
      logError({ page: "admin.html", action: "bulk_compress_images", message: err?.message || String(err), detail: err });
      toast("❌ تعذر ضغط بعض الصور: " + (err?.message || err), "error", 6500);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = btn.dataset.origLabel || "🗜️ ضغط جميع الصور الحالية"; }
    }
  });

  document.getElementById("genSaveBtn")?.addEventListener("click", async () => {
    const { place, settings } = adminStore.getState();
    if (!place) {
      toast("⚠️ لم يتم تحميل بيانات المكان بعد.", "warning");
      return;
    }
    const saveBtn = document.getElementById("genSaveBtn");
    if (saveBtn && !saveBtn.dataset.origLabel) saveBtn.dataset.origLabel = saveBtn.textContent || "💾 حفظ الهوية والقالب";
    if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = "⏳ جاري الحفظ..."; }

    try {
      let logoUrl = document.getElementById("genLogoUrl").value.trim();
      if (logoUrl.startsWith("data:image/") && logoUrl.length > 95000) {
        logoUrl = await compressImageDataUrl(logoUrl, { maxWidth: 960, maxHeight: 540, quality: 0.82, maxBytes: 90000 });
        document.getElementById("genLogoUrl").value = logoUrl;
      }
      const logoAsCover = Boolean(document.getElementById("genLogoAsCover").checked);
      const logoCoverFit = document.getElementById("genLogoCoverFit")?.value || "contain";
      const phoneNum = document.getElementById("genPhone").value.trim();
      const phoneNumbers = [];
      if (phoneNum) {
        phoneNumbers.push({ label: place.contact?.phoneNumbers?.[0]?.label || "الخط الساخن", number: phoneNum, icon: "fa-solid fa-phone" });
      }
      draftExtraPhones.forEach(p => {
        const num = String(p?.number || "").trim();
        if (!num) return;
        phoneNumbers.push({ label: String(p?.label || "").trim() || "هاتف إضافي", number: num, icon: "fa-solid fa-phone" });
      });
      const nextPlace = {
        ...place,
        name_ar: document.getElementById("genNameAr").value.trim(),
        name_en: document.getElementById("genNameEn").value.trim(),
        tagline: document.getElementById("genTagline").value.trim(),
        description: document.getElementById("genDesc").value.trim(),
        business_domain: document.getElementById("genDomain").value,
        currency: document.getElementById("genCurrency").value.trim() || "ج.م",
        logo_url: sanitizeImageUrl(logoUrl, ""),
        // Never duplicate logo_url inside cover_url (menu uses logo_url for cover mode — cuts payload in half!)
        cover_url: "",
        schedule: { ...(place.schedule || {}), displayHours: document.getElementById("genHours").value.trim() },
        contact: {
          ...(place.contact || {}),
          whatsappOrderNumber: document.getElementById("genWhatsapp").value.replace(/[^0-9]/g, ""),
          whatsappDisplay: document.getElementById("genWhatsapp").value.trim(),
          facebookUrl: sanitizeHttpUrl((document.getElementById("genFacebookUrl")?.value || "").trim()),
          instagramUrl: sanitizeHttpUrl((document.getElementById("genInstagramUrl")?.value || "").trim()),
          address: (document.getElementById("genPlaceAddress")?.value || "").trim(),
          phoneNumbers
        }
      };
      const nextThemeId = document.getElementById("genThemeSelect").value;
      const nextSettings = {
        ...(settings || { place_id: place.id }),
        theme: { ...(settings?.theme || {}), activeThemeId: nextThemeId },
        ui_config: { ...(settings?.ui_config || {}), logoAsCover, logoCoverFit }
      };
      await Promise.all([
        repoRef.places.save(nextPlace),
        repoRef.settings.save(nextSettings)
      ]);
      try { localStorage.setItem("bederpos_2027_last_theme", nextThemeId); } catch (e) {}
      await reloadAdminState(repoRef);
      toast(`✅ تم حفظ هوية المكان والقالب بنجاح! (${Math.round((JSON.stringify(nextPlace).length) / 1024)} KB)`, "success");
    } catch (err) {
      logError({ page: "admin.html", action: "save_identity", message: err?.message || String(err), detail: err });
      toast("❌ فشل الحفظ: " + (err?.message || err), "error", 6500);
    } finally {
      if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = saveBtn.dataset.origLabel || "💾 حفظ الهوية والقالب"; }
    }
  });
}
