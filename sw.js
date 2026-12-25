/**
 * BederPOS 2027 — Offline Menu Service Worker (Network-First with Cache Fallback).
 * Caches same-origin static assets so returning customers can browse the menu & prices offline.
 * Never caches Supabase REST calls (those are mirrored cleanly inside IndexedDB by bootstrap.js).
 */
const CACHE_NAME = "bederpos-2027-v2";
const CORE_SHELL = [
  "./",
  "./index.html",
  "./manifest.json",
  "./cloud-config.json",
  "./assets/css/tokens.css",
  "./assets/css/menu.css"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(CORE_SHELL).catch(() => {}))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // Only handle same-origin assets; let Supabase & external APIs pass straight through
  if (url.origin !== self.location.origin) return;
  // NEVER intercept admin, manage, master, tests, or local log endpoint!
  if (
    url.pathname.endsWith("/admin.html") ||
    url.pathname.endsWith("/manage.html") ||
    url.pathname.endsWith("/master.html") ||
    url.pathname.endsWith("/tests.html") ||
    url.pathname.startsWith("/__bederpos_log")
  ) return;

  const isMenuNavigate = req.mode === "navigate" && (url.pathname === "/" || url.pathname.endsWith("/index.html"));

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.status === 200 && res.type === "basic") {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req).then((cached) => {
        if (cached) return cached;
        return isMenuNavigate ? caches.match("./index.html") : Response.error();
      }))
  );
});
