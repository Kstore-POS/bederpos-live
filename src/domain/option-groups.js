/**
 * BederPOS 2027 — Option Groups Domain Logic (Stage 3).
 * Supports required/optional option groups, single (radio) vs multiple (checkbox) selection,
 * min/max constraints, and 100% backward compatibility with legacy ungrouped item_addons.
 */

export const UNGROUPED_OPTION_GROUP_ID = "__ungrouped__";

/**
 * Normalizes an item's option_groups and addons into renderable, sorted option groups.
 * Empty groups are omitted so customers are never blocked from ordering.
 * Legacy addons without a matching active group_id are placed inside a synthetic optional group.
 * @param {object} item
 * @returns {Array<object>}
 */
export function normalizeItemOptionGroups(item = {}) {
  const rawGroups = Array.isArray(item?.option_groups) ? item.option_groups : [];
  const rawAddons = Array.isArray(item?.addons) ? item.addons : [];

  const activeAddons = rawAddons
    .filter(a => a && a.is_active !== false && String(a.name_ar || a.name || "").trim())
    .slice()
    .sort((a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0));

  const activeGroups = rawGroups
    .filter(g => g && g.is_active !== false && String(g.name_ar || g.name || "").trim())
    .slice()
    .sort((a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0));

  const activeGroupIds = new Set(activeGroups.map(g => g.id).filter(Boolean));
  const addonsByGroup = new Map();
  const ungrouped = [];

  for (const addon of activeAddons) {
    const gid = addon.group_id || "";
    if (gid && activeGroupIds.has(gid)) {
      if (!addonsByGroup.has(gid)) addonsByGroup.set(gid, []);
      addonsByGroup.get(gid).push(addon);
    } else {
      ungrouped.push(addon);
    }
  }

  const normalized = [];
  for (const g of activeGroups) {
    const options = addonsByGroup.get(g.id) || [];
    if (!options.length) continue;
    const selectionMode = g.selection_mode === "single" ? "single" : "multiple";
    const isRequired = Boolean(g.is_required);
    const minSelect = Math.max(0, Math.floor(Number(g.min_select) || 0));
    const maxSelect = Math.max(0, Math.floor(Number(g.max_select) || 0));
    normalized.push({
      id: g.id,
      name_ar: String(g.name_ar || g.name || "").trim(),
      name_en: String(g.name_en || "").trim(),
      selection_mode: selectionMode,
      is_required: isRequired,
      min_select: minSelect,
      max_select: maxSelect,
      sort_order: Number(g.sort_order) || 0,
      options,
      isSynthetic: false
    });
  }

  if (ungrouped.length) {
    normalized.push({
      id: UNGROUPED_OPTION_GROUP_ID,
      name_ar: "إضافات اختيارية",
      name_en: "Optional Add-ons",
      selection_mode: "multiple",
      is_required: false,
      min_select: 0,
      max_select: 0,
      sort_order: 9999,
      options: ungrouped,
      isSynthetic: true
    });
  }

  return normalized;
}

/**
 * Returns true if the item has any active non-empty option group that requires at least 1 choice.
 * @param {object} item
 * @returns {boolean}
 */
export function hasRequiredOptionGroups(item = {}) {
  const groups = normalizeItemOptionGroups(item);
  return groups.some(g => g.is_required || g.min_select > 0);
}

/**
 * Returns a concise Arabic/English constraint hint for a normalized option group.
 * @param {object} group
 * @param {string} lang
 * @returns {string}
 */
export function getOptionGroupHint(group, lang = "ar") {
  if (!group) return "";
  const isEn = lang === "en";
  if (group.selection_mode === "single") {
    const req = Boolean(group.is_required || group.min_select > 0);
    if (req) return isEn ? "Required • Choose 1" : "إجباري • اختر خياراً واحداً";
    return isEn ? "Optional • Up to 1" : "اختياري • اختر حتى 1";
  }
  const effectiveMin = Math.max(group.is_required ? 1 : 0, Math.floor(Number(group.min_select) || 0));
  const max = Math.floor(Number(group.max_select) || 0);
  if (effectiveMin > 0 && max > 0) {
    if (effectiveMin === max) {
      return isEn ? `Choose ${effectiveMin}` : `اختر ${effectiveMin}`;
    }
    return isEn ? `Choose ${effectiveMin} to ${max}` : `اختر من ${effectiveMin} إلى ${max}`;
  }
  if (effectiveMin > 0) {
    return isEn ? `Choose at least ${effectiveMin}` : `اختر على الأقل ${effectiveMin}`;
  }
  if (max > 0) {
    return isEn ? `Optional • Up to ${max}` : `اختياري • حتى ${max}`;
  }
  return isEn ? "Optional • Multiple" : "اختياري • متعدد";
}

function getSelectedCountForGroup(selectedByGroup, groupId) {
  if (!selectedByGroup) return 0;
  if (selectedByGroup instanceof Map) {
    return Number(selectedByGroup.get(groupId) || 0);
  }
  if (Array.isArray(selectedByGroup)) {
    let count = 0;
    for (const sel of selectedByGroup) {
      if (sel && String(sel.group_id || "") === String(groupId)) count++;
    }
    return count;
  }
  if (typeof selectedByGroup === "object") {
    return Number(selectedByGroup[groupId] || 0);
  }
  return 0;
}

/**
 * Validates customer selections against normalized option groups.
 * @param {Array<object>} groups
 * @param {Map|Array|object} selectedByGroup
 * @param {string} lang
 * @returns {{ ok: boolean, errors: Array<object>, firstError: object|null }}
 */
export function validateOptionGroupSelections(groups = [], selectedByGroup = null, lang = "ar") {
  const isEn = lang === "en";
  const errors = [];
  for (const group of (Array.isArray(groups) ? groups : [])) {
    if (!group || !group.id) continue;
    const count = getSelectedCountForGroup(selectedByGroup, group.id);
    const groupName = (isEn && group.name_en) ? group.name_en : (group.name_ar || group.name || "");
    const effectiveMin = group.selection_mode === "single"
      ? (group.is_required || Number(group.min_select) > 0 ? 1 : 0)
      : Math.max(group.is_required ? 1 : 0, Math.floor(Number(group.min_select) || 0));
    const effectiveMax = group.selection_mode === "single"
      ? 1
      : (Math.floor(Number(group.max_select) || 0) > 0 ? Math.floor(Number(group.max_select)) : Infinity);

    if (count < effectiveMin) {
      const message = group.selection_mode === "single"
        ? (isEn ? `Please select an option in "${groupName}".` : `يرجى اختيار خيار واحد في «${groupName}».`)
        : (isEn ? `Please select at least ${effectiveMin} option(s) in "${groupName}".` : `يرجى اختيار ${effectiveMin} على الأقل في «${groupName}».`);
      errors.push({ groupId: group.id, groupName, code: "MIN_NOT_MET", message });
    } else if (count > effectiveMax) {
      const message = group.selection_mode === "single"
        ? (isEn ? `Only 1 option is allowed in "${groupName}".` : `يُسمح بخيار واحد فقط في «${groupName}».`)
        : (isEn ? `Maximum ${effectiveMax} option(s) allowed in "${groupName}".` : `الحد الأقصى في «${groupName}» هو ${effectiveMax}.`);
      errors.push({ groupId: group.id, groupName, code: "MAX_EXCEEDED", message });
    }
  }
  return { ok: errors.length === 0, errors, firstError: errors[0] || null };
}
