/**
 * BederPOS 2027 — Shared Cloud Config Resolver & Helpers.
 * Priority: localStorage ("bederpos_cloud_config") → ./cloud-config.json → local IndexedDB.
 * Supports BOTH classic JWT anon keys (eyJ...) AND new Supabase Publishable keys (sb_publishable_...).
 */

export const CLOUD_STORAGE_KEY = "bederpos_cloud_config";

export function normalizeSupabaseUrl(raw) {
  let clean = String(raw || "").trim().replace(/\/+$/, "");
  if (!clean) return "";
  // Allow entering just the Supabase project ref ID (e.g., gcpkdmaxxkxtcernubfb)
  if (/^[a-z0-9]{15,30}$/i.test(clean)) {
    return `https://${clean}.supabase.co`;
  }
  if (!/^https?:\/\//i.test(clean)) {
    clean = `https://${clean}`;
  }
  return clean.replace(/\/+$/, "");
}

export function buildSupabaseHeaders(apiKey, extra = {}) {
  const key = String(apiKey || "").trim();
  const headers = {
    apikey: key,
    "Content-Type": "application/json",
    ...extra
  };
  // Only attach Authorization: Bearer for classic 3-segment JWT anon keys.
  // New sb_publishable_... keys work via `apikey` alone and fail with 401 if passed as Bearer JWT.
  if (key.split(".").length === 3) {
    headers.Authorization = `Bearer ${key}`;
  }
  return headers;
}

function decodeBase64UrlJson(segment) {
  try {
    let b64 = String(segment || "").replace(/-/g, "+").replace(/_/g, "/");
    while (b64.length % 4 !== 0) b64 += "=";
    const raw = typeof atob === "function"
      ? atob(b64)
      : (typeof Buffer !== "undefined" ? Buffer.from(b64, "base64").toString("utf8") : "");
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

export function inspectSupabaseKey(rawKey) {
  const key = String(rawKey || "").trim();
  if (!key) {
    return { valid: false, kind: "empty", forbidden: false, reason: "المفتاح فارغ." };
  }
  if (/^sb_secret_/i.test(key)) {
    return {
      valid: false,
      kind: "sb_secret",
      forbidden: true,
      reason: "ممنوع استخدام مفتاح سري (sb_secret_) في المتصفح! استخدم مفتاح sb_publishable_ أو anon فقط."
    };
  }
  if (/^sb_publishable_/i.test(key)) {
    return { valid: true, kind: "sb_publishable", forbidden: false, reason: "" };
  }
  const parts = key.split(".");
  if (parts.length === 3) {
    const payload = decodeBase64UrlJson(parts[1]);
    const role = String(payload?.role || "").toLowerCase();
    if (role === "service_role" || role === "supabase_admin") {
      return {
        valid: false,
        kind: role,
        forbidden: true,
        reason: "ممنوع وضع مفتاح service_role السري داخل المتصفح! استخدم مفتاح anon أو sb_publishable_ فقط."
      };
    }
    if (role === "anon") {
      return { valid: true, kind: "anon", forbidden: false, reason: "" };
    }
    return { valid: true, kind: role || "jwt", forbidden: false, reason: "" };
  }
  return { valid: false, kind: "unknown", forbidden: false, reason: "صيغة مفتاح Supabase غير معروفة." };
}

export function isForbiddenSecretKey(rawKey) {
  return Boolean(inspectSupabaseKey(rawKey).forbidden);
}

function parseCloudCfgObject(obj, source) {
  if (!obj || typeof obj !== "object") return null;
  const placeSlug = String(obj.placeSlug || "").trim();
  const provider = String(obj.provider || "").trim().toLowerCase();

  if (provider === "local") {
    return { mode: "local", provider: "local", source, supabaseUrl: "", supabaseAnonKey: "", apiBaseUrl: "", apiKey: "", placeSlug };
  }
  if (provider === "rest_api" && obj.apiBaseUrl) {
    const apiBaseUrl = String(obj.apiBaseUrl).trim().replace(/\/+$/, "");
    if (apiBaseUrl.startsWith("http")) {
      return {
        mode: "rest_api",
        provider: "rest_api",
        source,
        supabaseUrl: "",
        supabaseAnonKey: "",
        apiBaseUrl,
        apiKey: String(obj.apiKey || "").trim(),
        placeSlug
      };
    }
  }
  const url = normalizeSupabaseUrl(obj.supabaseUrl);
  const key = String(obj.supabaseAnonKey || "").trim();
  if (url.startsWith("http") && key.length > 0) {
    const keyInfo = inspectSupabaseKey(key);
    if (keyInfo.forbidden) {
      console.error("[BederPOS Security] Blocked forbidden secret key in cloud config:", source, keyInfo.kind);
      return null;
    }
    return {
      mode: "supabase",
      provider: "supabase",
      source,
      supabaseUrl: url,
      supabaseAnonKey: key,
      apiBaseUrl: "",
      apiKey: "",
      placeSlug
    };
  }
  return null;
}

export async function resolveCloudConfig({ fetchUrl = "./cloud-config.json" } = {}) {
  // 1) Local override (set in admin.html)
  try {
    if (typeof localStorage !== "undefined") {
      const raw = JSON.parse(localStorage.getItem(CLOUD_STORAGE_KEY) || "null");
      const parsed = parseCloudCfgObject(raw, "localStorage");
      if (parsed) return parsed;
    }
  } catch (e) {}

  // 2) Public repo file ./cloud-config.json (for GitHub Pages / mobile visitors)
  try {
    if (typeof fetch === "function") {
      const res = await fetch(fetchUrl, { cache: "no-cache" });
      if (res.ok) {
        const fileCfg = await res.json();
        const parsed = parseCloudCfgObject(fileCfg, "file");
        if (parsed) return parsed;
      }
    }
  } catch (e) {}

  // 3) Default local IndexedDB mode
  return { mode: "local", provider: "local", source: "default", supabaseUrl: "", supabaseAnonKey: "", apiBaseUrl: "", apiKey: "", placeSlug: "" };
}

export function buildCloudConfigJson(supabaseUrl, supabaseAnonKey, { provider = "supabase", placeSlug = "", apiBaseUrl = "", apiKey = "" } = {}) {
  const out = { provider: provider || "supabase" };
  if (out.provider === "rest_api") {
    out.apiBaseUrl = String(apiBaseUrl || "").trim().replace(/\/+$/, "");
    out.apiKey = String(apiKey || "").trim();
  } else if (out.provider === "supabase") {
    out.supabaseUrl = normalizeSupabaseUrl(supabaseUrl);
    out.supabaseAnonKey = String(supabaseAnonKey || "").trim();
  }
  if (placeSlug && String(placeSlug).trim()) {
    out.placeSlug = String(placeSlug).trim();
  }
  return JSON.stringify(out, null, 2);
}
