/**
 * BederPOS 2027 — Hidden Menu Visitor Analytics (Unique deviceId + Total Visits).
 * Displayed strictly inside Admin Settings (never shown to customers).
 */

export const DEVICE_ID_STORAGE_KEY = "bederpos_2027_device_id";
const MAX_STORED_DEVICES = 10000;
const MAX_DAILY_DAYS = 30;

export function getOrCreateDeviceId() {
  try {
    if (typeof localStorage !== "undefined") {
      const existing = localStorage.getItem(DEVICE_ID_STORAGE_KEY);
      if (existing && existing.trim()) return existing.trim();
      const fresh = `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
      localStorage.setItem(DEVICE_ID_STORAGE_KEY, fresh);
      return fresh;
    }
  } catch (e) {}
  return `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function computeVisitUpdate(currentAnalytics = {}, deviceId = "", now = new Date()) {
  const cur = currentAnalytics && typeof currentAnalytics === "object" ? currentAnalytics : {};
  const todayKey = now.toISOString().slice(0, 10);
  const rawIds = Array.isArray(cur.uniqueDeviceIds) ? cur.uniqueDeviceIds.filter(Boolean) : [];
  const cleanId = String(deviceId || "").trim();
  const isNewDevice = Boolean(cleanId) && !rawIds.includes(cleanId);
  const uniqueDeviceIds = isNewDevice ? [...rawIds, cleanId] : [...rawIds];
  if (uniqueDeviceIds.length > MAX_STORED_DEVICES) {
    uniqueDeviceIds.splice(0, uniqueDeviceIds.length - MAX_STORED_DEVICES);
  }
  const prevUniqueCount = Number(cur.uniqueCount || 0);
  const uniqueCount = isNewDevice
    ? Math.max(prevUniqueCount + 1, uniqueDeviceIds.length)
    : Math.max(prevUniqueCount, uniqueDeviceIds.length);
  const totalVisits = Number(cur.totalVisits || 0) + 1;

  const dailyVisits = { ...(cur.dailyVisits && typeof cur.dailyVisits === "object" ? cur.dailyVisits : {}) };
  dailyVisits[todayKey] = Number(dailyVisits[todayKey] || 0) + 1;
  const dayKeys = Object.keys(dailyVisits).sort();
  if (dayKeys.length > MAX_DAILY_DAYS) {
    dayKeys.slice(0, dayKeys.length - MAX_DAILY_DAYS).forEach(k => { delete dailyVisits[k]; });
  }

  return {
    totalVisits,
    uniqueCount,
    uniqueDeviceIds,
    dailyVisits,
    lastVisitAt: now.toISOString(),
    isNewDevice
  };
}

export async function recordMenuVisit(repo, placeId, settings, now = new Date()) {
  const deviceId = getOrCreateDeviceId();
  if (repo?.adapter?.mode === "supabase" && typeof repo.adapter.rpc === "function" && placeId) {
    try {
      const rpcRes = await repo.adapter.rpc("record_menu_visit", { p_place_id: placeId, p_device_id: deviceId });
      if (rpcRes && typeof rpcRes === "object") {
        const merged = {
          ...(settings?.analytics || {}),
          ...rpcRes,
          uniqueCount: rpcRes.uniqueDevices ?? rpcRes.uniqueCount ?? (settings?.analytics?.uniqueCount || 0)
        };
        return { analytics: merged, deviceId };
      }
    } catch (e) {}
  }
  const nextAnalytics = computeVisitUpdate(settings?.analytics || {}, deviceId, now);
  if (repo && placeId) {
    await repo.settings.save({
      ...(settings || { place_id: placeId }),
      analytics: nextAnalytics
    });
  }
  return { analytics: nextAnalytics, deviceId };
}
