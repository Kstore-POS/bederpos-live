/**
 * BederPOS 2027 — Full Database Snapshot Backup, Auto Daily Backup & Smart Save Location Picker.
 */
import { DB_SCHEMA_VERSION, TABLES } from "../db/schema.js";
import { hashSecretSha256 } from "../core/crypto.js";

const FS_HANDLE_DB = "bederpos_2027_fs_handles";
const FS_HANDLE_STORE = "handles";
const BACKUP_DIR_KEY = "backup_dir_handle";
const MAX_AUTO_DAILY_LOGS = 7;
const COMPATIBLE_SCHEMA_VERSIONS = new Set(["2027.1", "2027.2"]);

export function getTodayDateKey(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

export async function buildFullSnapshot(repo, { reason = "manual-backup", placeId = "", includeCredentials = false } = {}) {
  const rawTables = await repo.exportSnapshot();
  let tables = { ...rawTables };
  if (placeId) {
    const pid = String(placeId);
    const places = (rawTables[TABLES.PLACES] || []).filter(p => p.id === pid);
    const categories = (rawTables[TABLES.CATEGORIES] || []).filter(c => c.place_id === pid);
    const items = (rawTables[TABLES.ITEMS] || []).filter(i => i.place_id === pid);
    const itemIds = new Set(items.map(i => i.id));
    const orders = (rawTables[TABLES.ORDERS] || []).filter(o => o.place_id === pid);
    const orderIds = new Set(orders.map(o => o.id));
    tables = {
      [TABLES.PLACES]: places,
      [TABLES.SETTINGS]: (rawTables[TABLES.SETTINGS] || []).filter(s => s.place_id === pid),
      [TABLES.CATEGORIES]: categories,
      [TABLES.ITEMS]: items,
      [TABLES.ITEM_SIZES]: (rawTables[TABLES.ITEM_SIZES] || []).filter(s => itemIds.has(s.item_id)),
      [TABLES.ITEM_ADDONS]: (rawTables[TABLES.ITEM_ADDONS] || []).filter(a => itemIds.has(a.item_id)),
      [TABLES.DELIVERY_ZONES]: (rawTables[TABLES.DELIVERY_ZONES] || []).filter(z => z.place_id === pid),
      [TABLES.COUPONS]: (rawTables[TABLES.COUPONS] || []).filter(c => c.place_id === pid),
      [TABLES.ORDERS]: orders,
      [TABLES.ORDER_ITEMS]: (rawTables[TABLES.ORDER_ITEMS] || []).filter(oi => orderIds.has(oi.order_id)),
      [TABLES.MEDIA_ASSETS]: (rawTables[TABLES.MEDIA_ASSETS] || []).filter(m => m.place_id === pid),
      [TABLES.ROLES_CREDENTIALS]: includeCredentials
        ? (rawTables[TABLES.ROLES_CREDENTIALS] || []).filter(r => r.place_id === pid).map(r => ({ ...r, dev_hint: "" }))
        : [],
      [TABLES.BACKUPS_LOG]: (rawTables[TABLES.BACKUPS_LOG] || []).filter(b => b.place_id === pid),
      [TABLES.AUDIT_LOGS]: (rawTables[TABLES.AUDIT_LOGS] || []).filter(a => a.place_id === pid)
    };
  } else {
    tables[TABLES.ROLES_CREDENTIALS] = includeCredentials
      ? (rawTables[TABLES.ROLES_CREDENTIALS] || []).map(r => ({ ...r, dev_hint: "" }))
      : [];
    if (!Array.isArray(tables[TABLES.AUDIT_LOGS])) tables[TABLES.AUDIT_LOGS] = [];
  }
  const mediaRows = Array.isArray(tables[TABLES.MEDIA_ASSETS]) ? tables[TABLES.MEDIA_ASSETS] : [];
  const totalMediaBytes = mediaRows.reduce((s, m) => s + (Number(m.size_bytes) || 0), 0);
  const checksum_sha256 = await hashSecretSha256(JSON.stringify(tables));
  const stats = {
    places: (tables[TABLES.PLACES] || []).length,
    categories: (tables[TABLES.CATEGORIES] || []).length,
    items: (tables[TABLES.ITEMS] || []).length,
    item_sizes: (tables[TABLES.ITEM_SIZES] || []).length,
    coupons: (tables[TABLES.COUPONS] || []).length,
    orders: (tables[TABLES.ORDERS] || []).length,
    media_assets: mediaRows.length,
    audit_logs: (tables[TABLES.AUDIT_LOGS] || []).length,
    totalMediaBytes
  };
  return {
    schema_version: DB_SCHEMA_VERSION,
    format: "bederpos-2027-snapshot",
    scope: placeId ? "tenant" : "full",
    place_id: placeId || null,
    created_at: new Date().toISOString(),
    reason,
    checksum_sha256,
    credentials_included: Boolean(includeCredentials),
    stats,
    tables
  };
}

export function validateSnapshot(snapshot) {
  const errors = [];
  if (!snapshot || typeof snapshot !== "object") return { ok: false, errors: ["ملف النسخة فارغ أو غير صالح."] };
  if (!snapshot.tables || typeof snapshot.tables !== "object") return { ok: false, errors: ["مفقود قسم tables داخل النسخة."] };
  if (snapshot.schema_version && !COMPATIBLE_SCHEMA_VERSIONS.has(String(snapshot.schema_version))) {
    errors.push(`إصدار المخطط غير متوافق (${snapshot.schema_version}).`);
  }
  if (!Array.isArray(snapshot.tables[TABLES.PLACES])) errors.push("جدول places مفقود.");
  if (!Array.isArray(snapshot.tables[TABLES.CATEGORIES])) errors.push("جدول categories مفقود.");
  if (!Array.isArray(snapshot.tables[TABLES.ITEMS])) errors.push("جدول items مفقود.");
  return { ok: errors.length === 0, errors };
}

export async function verifySnapshotChecksum(snapshot) {
  if (!snapshot?.checksum_sha256) return { ok: true, skipped: true };
  const computed = await hashSecretSha256(JSON.stringify(snapshot.tables || {}));
  if (computed !== snapshot.checksum_sha256) {
    return { ok: false, error: "بصمة التحقق (SHA-256) غير مطابقة — قد يكون ملف النسخة تالفاً أو معدّلاً." };
  }
  return { ok: true, skipped: false };
}

export async function restoreFullSnapshot(repo, snapshot, { targetPlaceId = "" } = {}) {
  const check = validateSnapshot(snapshot);
  if (!check.ok) throw new Error(check.errors.join(" | "));
  const cs = await verifySnapshotChecksum(snapshot);
  if (!cs.ok) throw new Error(cs.error);

  const scopedPid = targetPlaceId || (snapshot.scope === "tenant" ? snapshot.place_id : "");
  if (scopedPid) {
    // Tenant-isolated restore: NEVER calls clearTable() so other tenants remain 100% untouched!
    const t = snapshot.tables;
    const ad = repo.adapter;
    const rmByFilter = async (table, filter) => {
      const rows = await ad.getAll(table, filter);
      for (const r of rows) {
        const pk = table === TABLES.SETTINGS ? r.place_id : r.id;
        if (pk) await ad.remove(table, pk);
      }
    };
    const oldItems = await ad.getAll(TABLES.ITEMS, { place_id: scopedPid });
    for (const it of oldItems) {
      await rmByFilter(TABLES.ITEM_SIZES, { item_id: it.id });
      await rmByFilter(TABLES.ITEM_ADDONS, { item_id: it.id });
    }
    const oldOrders = await ad.getAll(TABLES.ORDERS, { place_id: scopedPid });
    for (const o of oldOrders) {
      await rmByFilter(TABLES.ORDER_ITEMS, { order_id: o.id });
    }
    for (const tbl of [
      TABLES.CATEGORIES, TABLES.ITEMS, TABLES.DELIVERY_ZONES,
      TABLES.COUPONS, TABLES.ORDERS, TABLES.MEDIA_ASSETS, TABLES.AUDIT_LOGS
    ]) {
      await rmByFilter(tbl, { place_id: scopedPid });
    }
    const upsertList = async (tbl, rows) => {
      if (Array.isArray(rows) && rows.length) await ad.bulkUpsert(tbl, rows);
    };
    await upsertList(TABLES.PLACES, t[TABLES.PLACES]);
    await upsertList(TABLES.SETTINGS, t[TABLES.SETTINGS]);
    await upsertList(TABLES.CATEGORIES, t[TABLES.CATEGORIES]);
    await upsertList(TABLES.ITEMS, t[TABLES.ITEMS]);
    await upsertList(TABLES.ITEM_SIZES, t[TABLES.ITEM_SIZES]);
    await upsertList(TABLES.ITEM_ADDONS, t[TABLES.ITEM_ADDONS]);
    await upsertList(TABLES.DELIVERY_ZONES, t[TABLES.DELIVERY_ZONES]);
    await upsertList(TABLES.COUPONS, t[TABLES.COUPONS]);
    await upsertList(TABLES.ORDERS, t[TABLES.ORDERS]);
    await upsertList(TABLES.ORDER_ITEMS, t[TABLES.ORDER_ITEMS]);
    await upsertList(TABLES.MEDIA_ASSETS, t[TABLES.MEDIA_ASSETS]);
    if (Array.isArray(t[TABLES.ROLES_CREDENTIALS]) && t[TABLES.ROLES_CREDENTIALS].length) {
      await upsertList(TABLES.ROLES_CREDENTIALS, t[TABLES.ROLES_CREDENTIALS]);
    }
    if (Array.isArray(t[TABLES.AUDIT_LOGS]) && t[TABLES.AUDIT_LOGS].length) {
      await upsertList(TABLES.AUDIT_LOGS, t[TABLES.AUDIT_LOGS]);
    }
    return { ok: true, scope: "tenant", placeId: scopedPid, restoredStats: snapshot.stats || {}, schemaVersion: snapshot.schema_version };
  }

  await repo.importSeedSnapshot(snapshot.tables);
  return { ok: true, scope: "full", restoredStats: snapshot.stats || {}, schemaVersion: snapshot.schema_version };
}

export function shouldRunAutoDailyBackup(settings, backupsList = [], now = new Date()) {
  if (settings?.backup_config?.autoDailyEnabled === false) return false;
  const today = getTodayDateKey(now);
  return !(Array.isArray(backupsList) ? backupsList : []).some(
    b => b && b.reason === "auto-daily" && b.date_key === today
  );
}

function openHandleDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") { reject(new Error("IndexedDB unavailable")); return; }
    const req = indexedDB.open(FS_HANDLE_DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(FS_HANDLE_STORE)) db.createObjectStore(FS_HANDLE_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveBackupDirHandle(handle) {
  try {
    const db = await openHandleDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(FS_HANDLE_STORE, "readwrite");
      tx.objectStore(FS_HANDLE_STORE).put(handle, BACKUP_DIR_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    return true;
  } catch (e) { return false; }
}

export async function loadBackupDirHandle() {
  try {
    const db = await openHandleDb();
    const res = await new Promise((resolve) => {
      const tx = db.transaction(FS_HANDLE_STORE, "readonly");
      const req = tx.objectStore(FS_HANDLE_STORE).get(BACKUP_DIR_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
    db.close();
    return res;
  } catch (e) { return null; }
}

export async function clearBackupDirHandle() {
  try {
    const db = await openHandleDb();
    await new Promise((resolve) => {
      const tx = db.transaction(FS_HANDLE_STORE, "readwrite");
      tx.objectStore(FS_HANDLE_STORE).delete(BACKUP_DIR_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    db.close();
    return true;
  } catch (e) { return false; }
}

export async function writeTextToBackupDir(filename, jsonText) {
  try {
    const dir = await loadBackupDirHandle();
    if (!dir || typeof dir.getFileHandle !== "function") return { ok: false, reason: "no_handle" };
    let perm = "granted";
    if (typeof dir.queryPermission === "function") {
      perm = await dir.queryPermission({ mode: "readwrite" });
    }
    if (perm !== "granted") return { ok: false, reason: "permission_needed", folderName: dir.name || "" };
    const fh = await dir.getFileHandle(filename, { create: true });
    const writable = await fh.createWritable();
    await writable.write(jsonText);
    await writable.close();
    return { ok: true, folderName: dir.name || "" };
  } catch (e) {
    return { ok: false, reason: e?.message || "write_error" };
  }
}

export async function saveBackupFileSmart({ filename, jsonText, preferPicker = false }) {
  if (preferPicker && typeof window !== "undefined" && typeof window.showSaveFilePicker === "function") {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: filename,
        types: [{ description: "BederPOS JSON Backup", accept: { "application/json": [".json"] } }]
      });
      const writable = await handle.createWritable();
      await writable.write(jsonText);
      await writable.close();
      return { ok: true, mode: "picker", filename: handle.name || filename };
    } catch (err) {
      if (err?.name === "AbortError") return { ok: false, aborted: true };
    }
  }
  const blob = new Blob([jsonText], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 1000);
  return { ok: true, mode: "download", filename };
}

export async function runAutoDailyBackupIfDue(repo, placeId, settings, { force = false, now = new Date() } = {}) {
  if (!repo || !placeId) return { ran: false, skipped: true };
  const existing = await repo.backups.list(placeId);
  if (!force && !shouldRunAutoDailyBackup(settings, existing, now)) {
    return { ran: false, skipped: true };
  }
  const snap = await buildFullSnapshot(repo, { reason: "auto-daily", placeId });
  const json = JSON.stringify(snap);
  const today = getTodayDateKey(now);
  const filename = `BederPOS_2027_AutoDaily_${today}.json`;
  const storeInlineJson = repo.mode !== "supabase" && repo.mode !== "rest_api";

  await repo.backups.log({
    place_id: placeId,
    filename,
    size_bytes: json.length,
    reason: "auto-daily",
    date_key: today,
    stats: snap.stats,
    snapshot_json: storeInlineJson ? json : ""
  });

  const diskRes = await writeTextToBackupDir(filename, json);

  // Prune old auto-daily snapshots beyond latest 7
  if (typeof repo.backups.remove === "function") {
    const refreshed = (await repo.backups.list(placeId))
      .filter(b => b.reason === "auto-daily")
      .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
    for (const old of refreshed.slice(MAX_AUTO_DAILY_LOGS)) {
      await repo.backups.remove(old.id);
    }
  }

  return {
    ran: true,
    filename,
    sizeBytes: json.length,
    dateKey: today,
    wroteToFolder: Boolean(diskRes?.ok),
    folderName: diskRes?.folderName || ""
  };
}
