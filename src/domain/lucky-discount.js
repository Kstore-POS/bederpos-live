/**
 * BederPOS 2027 — Random Lucky Welcome Discount Campaign (with Anti-Refresh deviceId Lock).
 */

export const DEFAULT_LUCKY_CAMPAIGN = Object.freeze({
  enabled: false,
  campaignId: "camp_default",
  titleAr: "🎉 مبروك! كسبت خصم ترحيبي عشوائي",
  minPercent: 5,
  maxPercent: 20,
  minOrderAmount: 100,
  durationMinutes: 60,
  maxClaims: 50,
  claimsCount: 0,
  deviceClaims: {}
});

export function rollLuckyPercent(minPercent = 5, maxPercent = 20, randFn = Math.random) {
  const lo = Math.max(1, Math.min(90, Math.round(Number(minPercent) || 1)));
  const hi = Math.max(lo, Math.min(90, Math.round(Number(maxPercent) || lo)));
  const r = Math.min(0.999999, Math.max(0, Number(randFn())));
  return lo + Math.floor(r * (hi - lo + 1));
}

export function evaluateLuckyCampaign({
  campaign,
  deviceId = "",
  existingClaim = null,
  now = new Date(),
  randFn = Math.random
} = {}) {
  if (!campaign || !campaign.enabled) {
    return { status: "disabled", claim: null, isNew: false };
  }

  const campId = String(campaign.campaignId || "camp_default");
  const cleanDev = String(deviceId || "").trim();
  const dbClaim = (cleanDev && campaign.deviceClaims && typeof campaign.deviceClaims === "object")
    ? campaign.deviceClaims[cleanDev]
    : null;
  const candidate = (existingClaim && existingClaim.campaignId === campId)
    ? existingClaim
    : (dbClaim && dbClaim.campaignId === campId ? dbClaim : null);

  if (candidate) {
    if (candidate.used) {
      return { status: "used", claim: candidate, isNew: false };
    }
    if (candidate.expiresAt && new Date(candidate.expiresAt).getTime() <= now.getTime()) {
      return { status: "expired", claim: candidate, isNew: false };
    }
    return { status: "active", claim: candidate, isNew: false };
  }

  const maxClaims = Number(campaign.maxClaims || 0);
  const claimsCount = Number(campaign.claimsCount || 0);
  if (maxClaims > 0 && claimsCount >= maxClaims) {
    return { status: "limit_reached", claim: null, isNew: false };
  }

  const percent = rollLuckyPercent(campaign.minPercent ?? 5, campaign.maxPercent ?? 20, randFn);
  const durationMins = Math.max(5, Number(campaign.durationMinutes || 60));
  const claim = {
    campaignId: campId,
    deviceId: cleanDev,
    percent,
    code: `LUCKY-${percent}`,
    minOrder: Math.max(0, Number(campaign.minOrderAmount || 0)),
    claimedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + durationMins * 60000).toISOString(),
    used: false
  };
  return { status: "active", claim, isNew: true };
}

export function buildLuckyCouponObject(claim) {
  if (!claim || !(Number(claim.percent) > 0)) return null;
  return {
    code: claim.code || `LUCKY-${claim.percent}`,
    type: "percent",
    value: Number(claim.percent),
    min_order: Math.max(0, Number(claim.minOrder || 0)),
    expires_at: claim.expiresAt || null,
    is_active: true,
    isLucky: true
  };
}
