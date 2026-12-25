/**
 * BederPOS 2027 — Zero-SDK Supabase Auth (GoTrue) Client.
 * Uses native fetch against /auth/v1/* — works with BOTH classic JWT anon keys
 * AND new sb_publishable_... keys on GitHub Pages without external SDK dependencies.
 */
import { normalizeSupabaseUrl, buildSupabaseHeaders } from "./cloud-config.js";

export const AUTH_SESSION_STORAGE_KEY = "bp27_sb_auth_session";

function defaultStorage() {
  try {
    return typeof sessionStorage !== "undefined" ? sessionStorage : null;
  } catch (e) {
    return null;
  }
}

export function getStoredAuthSession(storage = null) {
  const st = storage || defaultStorage();
  if (!st || typeof st.getItem !== "function") return null;
  try {
    const parsed = JSON.parse(st.getItem(AUTH_SESSION_STORAGE_KEY) || "null");
    if (!parsed || typeof parsed !== "object" || !parsed.access_token) return null;
    return parsed;
  } catch (e) {
    return null;
  }
}

export function saveAuthSession(session, storage = null) {
  const st = storage || defaultStorage();
  if (!st || typeof st.setItem !== "function" || !session?.access_token) return false;
  try {
    st.setItem(AUTH_SESSION_STORAGE_KEY, JSON.stringify(session));
    return true;
  } catch (e) {
    return false;
  }
}

export function clearAuthSession(storage = null) {
  const st = storage || defaultStorage();
  if (!st || typeof st.removeItem !== "function") return;
  try {
    st.removeItem(AUTH_SESSION_STORAGE_KEY);
  } catch (e) {}
}

export function getActiveAccessToken(storage = null, nowMs = Date.now()) {
  const s = getStoredAuthSession(storage);
  if (!s) return "";
  const exp = Number(s.expires_at || 0);
  if (exp > 0 && exp <= nowMs + 15000) return "";
  return String(s.access_token || "");
}

export function isAuthSignedIn(storage = null, nowMs = Date.now()) {
  return Boolean(getActiveAccessToken(storage, nowMs));
}

export function getSignedInUser(storage = null, nowMs = Date.now()) {
  const s = getStoredAuthSession(storage);
  if (!s || !getActiveAccessToken(storage, nowMs)) return null;
  return s.user || null;
}

export function buildAuthorizedSupabaseHeaders(apiKey, extra = {}, accessToken = "", storage = null) {
  const headers = buildSupabaseHeaders(apiKey, extra);
  const token = String(accessToken || getActiveAccessToken(storage) || "").trim();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

function translateAuthError(msg, status) {
  const lower = String(msg || "").toLowerCase();
  if (lower.includes("invalid login credentials")) return "البريد الإلكتروني أو كلمة المرور غير صحيحة.";
  if (lower.includes("email not confirmed")) return "لم يتم تأكيد البريد الإلكتروني بعد. فعّل المستخدم من Supabase Auth.";
  if (lower.includes("user not found")) return "هذا الحساب غير مسجل.";
  if (lower.includes("too many requests") || status === 429) return "تم تجاوز حد المحاولات. انتظر قليلاً ثم أعد المحاولة.";
  return msg || `تعذر تسجيل الدخول (${status}).`;
}

export async function signInWithEmailPassword(supabaseUrl, apiKey, email, password, { storage = null } = {}) {
  const baseUrl = normalizeSupabaseUrl(supabaseUrl);
  const cleanEmail = String(email || "").trim().toLowerCase();
  const cleanPass = String(password || "");
  if (!baseUrl || !apiKey) throw new Error("إعدادات Supabase غير مكتملة.");
  if (!cleanEmail || !cleanPass) throw new Error("أدخل البريد الإلكتروني وكلمة المرور.");

  const res = await fetch(`${baseUrl}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: buildSupabaseHeaders(apiKey),
    body: JSON.stringify({ email: cleanEmail, password: cleanPass })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.access_token) {
    throw new Error(translateAuthError(data?.error_description || data?.msg || data?.message, res.status));
  }
  const expiresInSec = Number(data.expires_in || 3600);
  const session = {
    access_token: data.access_token,
    refresh_token: data.refresh_token || "",
    expires_at: Date.now() + expiresInSec * 1000,
    user: {
      id: data.user?.id || "",
      email: data.user?.email || cleanEmail
    }
  };
  saveAuthSession(session, storage);
  return session;
}

export async function refreshAuthSession(supabaseUrl, apiKey, { storage = null } = {}) {
  const baseUrl = normalizeSupabaseUrl(supabaseUrl);
  const current = getStoredAuthSession(storage);
  if (!baseUrl || !apiKey || !current?.refresh_token) {
    clearAuthSession(storage);
    return null;
  }
  try {
    const res = await fetch(`${baseUrl}/auth/v1/token?grant_type=refresh_token`, {
      method: "POST",
      headers: buildSupabaseHeaders(apiKey),
      body: JSON.stringify({ refresh_token: current.refresh_token })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.access_token) {
      clearAuthSession(storage);
      return null;
    }
    const expiresInSec = Number(data.expires_in || 3600);
    const updated = {
      access_token: data.access_token,
      refresh_token: data.refresh_token || current.refresh_token,
      expires_at: Date.now() + expiresInSec * 1000,
      user: {
        id: data.user?.id || current.user?.id || "",
        email: data.user?.email || current.user?.email || ""
      }
    };
    saveAuthSession(updated, storage);
    return updated;
  } catch (e) {
    clearAuthSession(storage);
    return null;
  }
}

export async function signOutAuthSession(supabaseUrl, apiKey, { storage = null } = {}) {
  const token = getActiveAccessToken(storage);
  clearAuthSession(storage);
  if (!supabaseUrl || !apiKey || !token) return;
  try {
    const baseUrl = normalizeSupabaseUrl(supabaseUrl);
    await fetch(`${baseUrl}/auth/v1/logout`, {
      method: "POST",
      headers: buildAuthorizedSupabaseHeaders(apiKey, {}, token, storage)
    });
  } catch (e) {}
}

export async function changeOwnPassword(supabaseUrl, apiKey, newPassword, { storage = null } = {}) {
  const baseUrl = normalizeSupabaseUrl(supabaseUrl);
  const token = getActiveAccessToken(storage);
  const pw = String(newPassword || "");
  if (!baseUrl || !apiKey) throw new Error("إعدادات Supabase غير مكتملة.");
  if (!token) throw new Error("يجب تسجيل الدخول بالبريد الإلكتروني أولاً لتغيير كلمة المرور.");
  if (pw.length < 6) throw new Error("كلمة المرور يجب أن لا تقل عن 6 أحرف.");
  const res = await fetch(`${baseUrl}/auth/v1/user`, {
    method: "PUT",
    headers: buildAuthorizedSupabaseHeaders(apiKey, {}, token, storage),
    body: JSON.stringify({ password: pw })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(translateAuthError(data?.error_description || data?.msg || data?.message, res.status));
  }
  return { ok: true, email: data?.email || "" };
}
