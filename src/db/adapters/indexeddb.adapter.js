/**
 * BederPOS 2027 — Local IndexedDB Relational Adapter + InMemoryAdapter for tests.
 * Stores ALL data & media outside localStorage so 5MB QuotaExceededError never occurs.
 */
import { DB_NAME, DB_IDB_VERSION, TABLE_SPECS } from "../schema.js";

function clone(val) {
  return val === undefined ? undefined : JSON.parse(JSON.stringify(val));
}

function getKeyField(tableName) {
  const spec = TABLE_SPECS.find(t => t.name === tableName);
  return spec ? spec.keyPath : "id";
}

export function createInMemoryAdapter() {
  const stores = new Map();
  TABLE_SPECS.forEach(spec => stores.set(spec.name, new Map()));

  function ensureStore(table) {
    if (!stores.has(table)) stores.set(table, new Map());
    return stores.get(table);
  }

  return {
    mode: "memory",
    async init() { return true; },
    async getAll(table, filter = null) {
      let rows = Array.from(ensureStore(table).values()).map(clone);
      if (filter && typeof filter === "object") {
        rows = rows.filter(r => Object.entries(filter).every(([k, v]) => r[k] === v));
      }
      return rows;
    },
    async getById(table, id) {
      const val = ensureStore(table).get(id);
      return val ? clone(val) : null;
    },
    async upsert(table, row) {
      const key = getKeyField(table);
      const saved = clone(row);
      ensureStore(table).set(saved[key], saved);
      return clone(saved);
    },
    async bulkUpsert(table, rows = []) {
      const map = ensureStore(table);
      const key = getKeyField(table);
      rows.forEach(row => {
        const saved = clone(row);
        map.set(saved[key], saved);
      });
      return rows.length;
    },
    async remove(table, id) {
      return ensureStore(table).delete(id);
    },
    async clearTable(table) {
      ensureStore(table).clear();
      return true;
    },
    async exportSnapshot() {
      const out = {};
      for (const spec of TABLE_SPECS) out[spec.name] = await this.getAll(spec.name);
      return out;
    },
    async importSnapshot(snapshot) {
      for (const spec of TABLE_SPECS) {
        if (Array.isArray(snapshot?.[spec.name])) {
          await this.clearTable(spec.name);
          await this.bulkUpsert(spec.name, snapshot[spec.name]);
        }
      }
      return true;
    }
  };
}

export function createIndexedDbAdapter({ dbName = DB_NAME, version = DB_IDB_VERSION } = {}) {
  let dbPromise = null;

  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === "undefined") {
        reject(new Error("IndexedDB is not available in this environment."));
        return;
      }
      const req = indexedDB.open(dbName, version);
      req.onupgradeneeded = () => {
        const db = req.result;
        TABLE_SPECS.forEach(spec => {
          if (!db.objectStoreNames.contains(spec.name)) {
            const store = db.createObjectStore(spec.name, { keyPath: spec.keyPath });
            (spec.indexes || []).forEach(idx => {
              store.createIndex(idx.name, idx.keyPath, { unique: Boolean(idx.unique) });
            });
          }
        });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        const err = req.error || new Error("Failed to open IndexedDB");
        console.warn("[IndexedDB] Open failed (private mode or quota):", err?.message || err);
        reject(err);
      };
    });
    return dbPromise;
  }

  async function withTx(table, mode, fn) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(table, mode);
      const store = tx.objectStore(table);
      let result;
      try {
        result = fn(store, tx);
      } catch (err) {
        reject(err);
        return;
      }
      if (result && typeof result.onsuccess === "object") {
        result.onsuccess = () => resolve(result.result);
        result.onerror = () => reject(result.error);
      } else {
        tx.oncomplete = () => resolve(result);
        tx.onerror = () => reject(tx.error);
      }
    });
  }

  return {
    mode: "indexeddb",
    dbName,
    async init() {
      await openDb();
      return true;
    },
    async getAll(table, filter = null) {
      const rows = (await withTx(table, "readonly", store => store.getAll())) || [];
      if (filter && typeof filter === "object") {
        return rows.filter(r => Object.entries(filter).every(([k, v]) => r[k] === v));
      }
      return rows;
    },
    async getById(table, id) {
      const row = await withTx(table, "readonly", store => store.get(id));
      return row || null;
    },
    async upsert(table, row) {
      await withTx(table, "readwrite", store => { store.put(row); return row; });
      return clone(row);
    },
    async bulkUpsert(table, rows = []) {
      if (!rows.length) return 0;
      await withTx(table, "readwrite", store => {
        rows.forEach(r => store.put(r));
        return rows.length;
      });
      return rows.length;
    },
    async remove(table, id) {
      await withTx(table, "readwrite", store => { store.delete(id); return true; });
      return true;
    },
    async clearTable(table) {
      await withTx(table, "readwrite", store => { store.clear(); return true; });
      return true;
    },
    async exportSnapshot() {
      const out = {};
      for (const spec of TABLE_SPECS) out[spec.name] = await this.getAll(spec.name);
      return out;
    },
    async importSnapshot(snapshot) {
      for (const spec of TABLE_SPECS) {
        if (Array.isArray(snapshot?.[spec.name])) {
          await this.clearTable(spec.name);
          await this.bulkUpsert(spec.name, snapshot[spec.name]);
        }
      }
      return true;
    }
  };
}
