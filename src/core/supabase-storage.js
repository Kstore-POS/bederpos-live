/**
 * BederPOS 2027 — Supabase Storage (`bederpos-media`) Helper + Item Gallery Utilities.
 * Enables uploading compressed images to Supabase Storage instead of bloating PostgreSQL
 * rows with inline Base64 strings, with automatic graceful fallback to inline data URLs.
 */
import { normalizeSupabaseUrl, resolveCloudConfig } from "./cloud-config.js";
import { buildAuthorizedSupabaseHeaders, isAuthSignedIn } from "./supabase-auth.js";

export const DEFAULT_MEDIA_BUCKET = "bederpos-media";
export const MAX_ITEM_GALLERY_EXTRA = 3; // 1 primary + 3 extra = 4 total images

/**
 * Converts a base64 data:image/* URL into a binary Blob + metadata.
 * @param {string} dataUrl
 * @returns {{ blob: Blob, mimeType: string, ext: string, sizeBytes: number } | null}
 */
export function dataUrlToBlob(dataUrl) {
  if (!dataUrl || typeof dataUrl !== "string") return null;
  const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!match) return null;
  const mimeType = match[1].toLowerCase();
  if (mimeType.includes("svg")) return null;
  const b64 = match[2];
  let ext = "jpg";
  if (mimeType === "image/webp") ext = "webp";
  else if (mimeType === "image/png") ext = "png";
  else if (mimeType === "image/gif") ext = "gif";
  try {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    const blob = new Blob([bytes], { type: mimeType });
    return { blob, mimeType, ext, sizeBytes: bytes.length };
  } catch (e) {
    return null;
  }
}

function encodeStoragePath(objectPath) {
  return String(objectPath || "")
    .replace(/^\/+/, "")
    .split("/")
    .filter(Boolean)
    .map(seg => encodeURIComponent(seg))
    .join("/");
}

/**
 * Builds the public object URL for a file stored in a public Supabase Storage bucket.
 */
export function buildPublicStorageUrl(supabaseUrl, bucket = DEFAULT_MEDIA_BUCKET, objectPath = "") {
  const baseUrl = normalizeSupabaseUrl(supabaseUrl);
  const cleanBucket = encodeURIComponent(String(bucket || DEFAULT_MEDIA_BUCKET).trim());
  const encodedPath = encodeStoragePath(objectPath);
  if (!baseUrl || !encodedPath) return "";
  return `${baseUrl}/storage/v1/object/public/${cleanBucket}/${encodedPath}`;
}

/**
 * Builds a tenant-scoped, sanitized Storage object path.
 */
export function buildStorageObjectPath(tenantKey = "default", folder = "items", ext = "webp") {
  const safeTenant = String(tenantKey || "default").toLowerCase().replace(/[^a-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "") || "default";
  const safeFolder = String(folder || "items").toLowerCase().replace(/[^a-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "") || "items";
  const cleanExt = String(ext || "webp").toLowerCase().replace(/[^a-z0-9]+/g, "") || "webp";
  const rand = Math.random().toString(36).slice(2, 8);
  return `${safeTenant}/${safeFolder}/${Date.now()}_${rand}.${cleanExt}`;
}

/**
 * Uploads a base64 image dataUrl directly to Supabase Storage via native fetch.
 */
export async function uploadImageToSupabaseStorage({
  supabaseUrl,
  apiKey,
  bucket = DEFAULT_MEDIA_BUCKET,
  path = "",
  tenantKey = "default",
  folder = "items",
  dataUrl = "",
  accessToken = "",
  fetchImpl = typeof fetch === "function" ? fetch : null
} = {}) {
  const baseUrl = normalizeSupabaseUrl(supabaseUrl);
  if (!baseUrl || !apiKey) return { ok: false, error: "MISSING_CLOUD_CONFIG" };
  if (!fetchImpl) return { ok: false, error: "FETCH_UNAVAILABLE" };
  const parsed = dataUrlToBlob(dataUrl);
  if (!parsed) return { ok: false, error: "INVALID_DATA_URL" };

  const objectPath = path || buildStorageObjectPath(tenantKey, folder, parsed.ext);
  const encodedPath = encodeStoragePath(objectPath);
  const cleanBucket = encodeURIComponent(String(bucket || DEFAULT_MEDIA_BUCKET).trim());
  const url = `${baseUrl}/storage/v1/object/${cleanBucket}/${encodedPath}`;

  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: buildAuthorizedSupabaseHeaders(apiKey, {
        "Content-Type": parsed.mimeType,
        "x-upsert": "true"
      }, accessToken),
      body: parsed.blob
    });
    if (res.ok) {
      return {
        ok: true,
        publicUrl: buildPublicStorageUrl(baseUrl, bucket, objectPath),
        path: objectPath,
        bucket,
        sizeBytes: parsed.sizeBytes
      };
    }
    const errText = await res.text().catch(() => "");
    return {
      ok: false,
      status: res.status,
      error: errText || res.statusText || `HTTP ${res.status}`
    };
  } catch (err) {
    return {
      ok: false,
      error: err?.message || String(err)
    };
  }
}

/**
 * Smart upload wrapper: uploads to Supabase Storage when signed in on Supabase mode,
 * otherwise falls back gracefully to the inline compressed dataUrl so images are never lost.
 */
export async function resolveImageUploadTarget({
  repo = null,
  place = null,
  folder = "items",
  dataUrl = "",
  cloudConfig = null,
  fetchImpl = typeof fetch === "function" ? fetch : null
} = {}) {
  if (!dataUrl || typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/")) {
    return { url: dataUrl || "", storage: "external_url" };
  }
  const canUseCloud = repo?.mode === "supabase" && isAuthSignedIn();
  if (!canUseCloud) {
    return { url: dataUrl, storage: "inline_fallback", warning: "" };
  }
  const cfg = cloudConfig || (await resolveCloudConfig().catch(() => null));
  const supabaseUrl = cfg?.supabaseUrl || "";
  const apiKey = cfg?.supabaseAnonKey || "";
  if (!supabaseUrl || !apiKey) {
    return { url: dataUrl, storage: "inline_fallback", warning: "MISSING_CLOUD_CONFIG" };
  }
  const tenantKey = place?.slug || place?.id || "default";
  const res = await uploadImageToSupabaseStorage({
    supabaseUrl,
    apiKey,
    tenantKey,
    folder,
    dataUrl,
    fetchImpl
  });
  if (res.ok && res.publicUrl) {
    return { url: res.publicUrl, storage: "supabase_storage", path: res.path, sizeBytes: res.sizeBytes };
  }
  return { url: dataUrl, storage: "inline_fallback", warning: res.error || "" };
}

/**
 * Returns deduplicated gallery image URLs for an item (primary + up to 3 extra = max 4).
 */
export function getItemGalleryImages(item = {}) {
  const out = [];
  const seen = new Set();
  const push = (u) => {
    const clean = String(u || "").trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    out.push(clean);
  };
  push(item?.image_url);
  if (Array.isArray(item?.gallery_urls)) {
    for (const u of item.gallery_urls) {
      if (out.length >= 1 + MAX_ITEM_GALLERY_EXTRA) break;
      push(u);
    }
  }
  return out;
}

/**
 * Counts inline Base64 images across place logo, categories, and items (primary + gallery).
 */
export function countInlineBase64Images({ place = null, categories = [], items = [] } = {}) {
  let count = 0;
  let totalBytes = 0;
  const check = (u) => {
    if (typeof u === "string" && u.startsWith("data:image/") && !u.startsWith("data:image/svg")) {
      count++;
      totalBytes += u.length;
    }
  };
  check(place?.logo_url);
  for (const c of (categories || [])) check(c?.image_url);
  for (const it of (items || [])) {
    check(it?.image_url);
    if (Array.isArray(it?.gallery_urls)) {
      for (const g of it.gallery_urls) check(g);
    }
  }
  return { count, totalBytes };
}
