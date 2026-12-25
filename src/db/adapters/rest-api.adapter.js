/**
 * BederPOS 2027 — Generic REST API Database Adapter (Backend-Agnostic).
 * Allows switching from Supabase to ANY custom backend (Node/Express, Laravel, .NET, C# POS API, etc.)
 * by changing a single `provider: "rest_api"` line in cloud-config.json — zero UI rewrites.
 */
import { TABLE_SPECS } from "../schema.js";

function keyFieldFor(table) {
  const spec = TABLE_SPECS.find(t => t.name === table);
  return spec ? spec.keyPath : "id";
}

export function createRestApiAdapter({ apiBaseUrl, apiKey = "", authHeader = "Authorization", pollIntervalMs = 4000 } = {}) {
  const baseUrl = String(apiBaseUrl || "").trim().replace(/\/+$/, "");
  if (!baseUrl) {
    throw new Error("REST API adapter requires apiBaseUrl.");
  }

  const baseHeaders = { "Content-Type": "application/json" };
  if (apiKey) {
    baseHeaders[authHeader] = authHeader.toLowerCase() === "authorization" ? `Bearer ${apiKey}` : apiKey;
  }

  async function request(path, options = {}) {
    const res = await fetch(`${baseUrl}${path}`, {
      ...options,
      headers: { ...baseHeaders, ...(options.headers || {}) }
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`REST API ${res.status}: ${text || res.statusText}`);
    }
    if (res.status === 204) return null;
    const ct = res.headers.get("content-type") || "";
    return ct.includes("application/json") ? res.json() : null;
  }

  function buildQuery(filter = null, options = null) {
    const params = new URLSearchParams();
    if (options?.select) params.set("select", String(options.select));
    if (filter && typeof filter === "object") {
      Object.entries(filter).forEach(([k, v]) => params.set(k, String(v)));
    }
    const qs = params.toString();
    return qs ? `?${qs}` : "";
  }

  return {
    mode: "rest_api",
    baseUrl,
    async init() { return true; },
    async getAll(table, filter = null, options = null) {
      const rows = await request(`/${table}${buildQuery(filter, options)}`);
      return Array.isArray(rows) ? rows : (Array.isArray(rows?.data) ? rows.data : []);
    },
    async getById(table, id) {
      const res = await request(`/${table}/${encodeURIComponent(String(id))}`);
      return res?.data ?? res ?? null;
    },
    async upsert(table, row) {
      const pk = keyFieldFor(table);
      const id = row?.[pk];
      const saved = await request(id ? `/${table}/${encodeURIComponent(String(id))}` : `/${table}`, {
        method: id ? "PUT" : "POST",
        body: JSON.stringify(row)
      });
      return saved?.data ?? saved ?? row;
    },
    async bulkUpsert(table, rows = []) {
      if (!Array.isArray(rows) || !rows.length) return 0;
      await request(`/${table}/bulk`, {
        method: "POST",
        body: JSON.stringify({ rows })
      });
      return rows.length;
    },
    async remove(table, id) {
      await request(`/${table}/${encodeURIComponent(String(id))}`, { method: "DELETE" });
      return true;
    },
    async clearTable(table) {
      await request(`/${table}`, { method: "DELETE" });
      return true;
    },
    async exportSnapshot() {
      const out = {};
      for (const spec of TABLE_SPECS) out[spec.name] = await this.getAll(spec.name);
      return out;
    },
    async importSnapshot(snapshot) {
      const synced = {};
      for (const spec of TABLE_SPECS) {
        if (Array.isArray(snapshot?.[spec.name]) && snapshot[spec.name].length) {
          await this.bulkUpsert(spec.name, snapshot[spec.name]);
          synced[spec.name] = snapshot[spec.name].length;
        }
      }
      return { ok: true, synced };
    },
    subscribeOrders(placeId, onNewOrder) {
      const seen = new Set();
      let active = true;
      const tick = async () => {
        if (!active) return;
        try {
          const rows = await this.getAll("orders", { place_id: placeId, status: "pending" });
          rows.forEach(o => {
            if (o && o.id && !seen.has(o.id)) {
              seen.add(o.id);
              if (typeof onNewOrder === "function") onNewOrder(o);
            }
          });
        } catch (err) {
          console.warn("[RestApiAdapter] Order poll error:", err?.message || err);
        }
      };
      tick();
      const timer = setInterval(tick, pollIntervalMs);
      return () => { active = false; clearInterval(timer); };
    }
  };
}
