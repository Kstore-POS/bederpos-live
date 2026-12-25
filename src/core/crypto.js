/**
 * BederPOS 2027 — Dual-hash RBAC helper (SHA-256 + deterministic fallback for file://).
 */

export const ROLE_KEYS = Object.freeze(["admin", "master_admin", "place_hub", "orders", "coupons", "zones", "stats", "tools", "special"]);

export function computeFallbackHash(roleKey, password) {
  const text = `bederpos_${roleKey}::${String(password || "")}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
  }
  return `fb_${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

export async function hashRolePassword(roleKey, password) {
  const text = `bederpos_${roleKey}::${String(password || "")}`;
  const fallbackHash = computeFallbackHash(roleKey, password);
  let sha256Hash = fallbackHash;
  try {
    if (typeof crypto !== "undefined" && crypto.subtle) {
      const buf = new TextEncoder().encode(text);
      const digest = await crypto.subtle.digest("SHA-256", buf);
      sha256Hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
    }
  } catch (e) {}
  return { role_key: roleKey, sha256_hash: sha256Hash, fallback_hash: fallbackHash };
}

export async function verifyRolePassword(roleKey, inputPassword, credentialRow) {
  if (!credentialRow) return false;
  const fb = computeFallbackHash(roleKey, inputPassword);
  if (credentialRow.fallback_hash && fb === credentialRow.fallback_hash) return true;
  if (credentialRow.sha256_hash) {
    if (credentialRow.sha256_hash.startsWith("fb_")) return fb === credentialRow.sha256_hash;
    const { sha256_hash } = await hashRolePassword(roleKey, inputPassword);
    return sha256_hash === credentialRow.sha256_hash;
  }
  return false;
}

/**
 * UTF-8 safe reversible vault encoding for developer password review inside unlocked admin.html ONLY.
 * Never used for customer-facing pages or authentication checks.
 */
export function encodeDevVault(password) {
  const s = String(password ?? "");
  if (!s) return "";
  try {
    const bytes = new TextEncoder().encode(s);
    let bin = "";
    bytes.forEach(b => { bin += String.fromCharCode(b); });
    return `v1:${btoa(bin)}`;
  } catch (e) {
    return "";
  }
}

export function decodeDevVault(encoded) {
  const raw = String(encoded ?? "");
  if (!raw.startsWith("v1:")) return "";
  try {
    const bin = atob(raw.slice(3));
    const bytes = Uint8Array.from(bin, ch => ch.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch (e) {
    return "";
  }
}

/**
 * Standalone SHA-256 hex digest helper (used for POS API key hashes & backup checksums).
 */
export async function hashSecretSha256(plainText) {
  const text = String(plainText ?? "");
  try {
    if (typeof crypto !== "undefined" && crypto.subtle) {
      const buf = new TextEncoder().encode(text);
      const digest = await crypto.subtle.digest("SHA-256", buf);
      return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
    }
  } catch (e) {}
  return computeFallbackHash("sha_fallback", text);
}

/**
 * Client-side auth rate limiter (progressive lockout after repeated failures).
 */
export function createRateLimiter(storageKey, { maxAttempts = 5, lockMs = 60 * 1000, getLockMs = null, storage = null } = {}) {
  const resolveLockMs = () => {
    if (typeof getLockMs === "function") {
      try {
        const dyn = Number(getLockMs());
        if (Number.isFinite(dyn) && dyn >= 1000) return Math.round(dyn);
      } catch (e) {}
    }
    return lockMs;
  };
  const resolveStore = () => {
    if (storage) return storage;
    try { return typeof localStorage !== "undefined" ? localStorage : null; } catch (e) { return null; }
  };
  const read = () => {
    try {
      const st = resolveStore();
      if (!st) return { count: 0, lockedUntil: 0 };
      const parsed = JSON.parse(st.getItem(storageKey) || "null");
      if (!parsed || typeof parsed !== "object") return { count: 0, lockedUntil: 0 };
      return { count: Number(parsed.count || 0), lockedUntil: Number(parsed.lockedUntil || 0) };
    } catch (e) {
      return { count: 0, lockedUntil: 0 };
    }
  };
  const write = (val) => {
    try {
      const st = resolveStore();
      if (st) st.setItem(storageKey, JSON.stringify(val));
    } catch (e) {}
  };
  return {
    check(now = Date.now()) {
      const rec = read();
      if (rec.lockedUntil > now) {
        return { allowed: false, remainingSec: Math.ceil((rec.lockedUntil - now) / 1000), attempts: rec.count };
      }
      if (rec.lockedUntil && rec.lockedUntil <= now) {
        write({ count: 0, lockedUntil: 0 });
        return { allowed: true, remainingSec: 0, attempts: 0 };
      }
      return { allowed: true, remainingSec: 0, attempts: rec.count };
    },
    recordFailure(now = Date.now()) {
      const rec = read();
      const effectiveLockMs = resolveLockMs();
      const nextCount = (rec.lockedUntil > now ? rec.count : rec.count) + 1;
      const lockedUntil = nextCount >= maxAttempts ? now + effectiveLockMs : 0;
      write({ count: nextCount, lockedUntil });
      return { count: nextCount, locked: lockedUntil > 0, remainingSec: lockedUntil ? Math.ceil(effectiveLockMs / 1000) : 0 };
    },
    reset() {
      try {
        const st = resolveStore();
        if (st) st.removeItem(storageKey);
      } catch (e) {}
    }
  };
}

/**
 * Timed session unlock helper (expires automatically after TTL).
 */
export function setTimedSessionUnlock(storage, key, ttlMs = 8 * 60 * 60 * 1000, now = Date.now()) {
  if (!storage || typeof storage.setItem !== "function") return;
  try {
    storage.setItem(key, JSON.stringify({ unlockedAt: now, expiresAt: now + ttlMs }));
  } catch (e) {}
}

export function isTimedSessionUnlocked(storage, key, now = Date.now()) {
  if (!storage || typeof storage.getItem !== "function") return false;
  try {
    const raw = storage.getItem(key);
    if (!raw) return false;
    if (raw === "1") return true; // legacy compatibility
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return false;
    if (Number(parsed.expiresAt || 0) > now) return true;
    storage.removeItem(key);
    return false;
  } catch (e) {
    return false;
  }
}
