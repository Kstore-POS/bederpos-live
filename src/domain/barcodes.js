/**
 * BederPOS 2027 — EAN-13 Barcode generator & validator (pure module).
 */

export function computeEan13CheckDigit(digits12) {
  const s = String(digits12 || "");
  if (!/^\d{12}$/.test(s)) throw new Error("computeEan13CheckDigit expects exactly 12 digits.");
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    const n = Number(s[i]);
    sum += i % 2 === 0 ? n : n * 3;
  }
  return String((10 - (sum % 10)) % 10);
}

export function isValidEan13(code) {
  const s = String(code || "").trim();
  if (!/^\d{13}$/.test(s)) return false;
  return computeEan13CheckDigit(s.slice(0, 12)) === s[12];
}

export function generateUniqueBarcode(usedSet = new Set(), prefix = "200") {
  let seq = usedSet.size + 1;
  for (let attempt = 0; attempt < 100000; attempt++) {
    const body = `${prefix}${String(seq).padStart(12 - prefix.length, "0").slice(-(12 - prefix.length))}`;
    const ean = `${body}${computeEan13CheckDigit(body)}`;
    if (!usedSet.has(ean)) {
      usedSet.add(ean);
      return ean;
    }
    seq++;
  }
  const fallback = `${prefix}${String(Date.now()).slice(-(12 - prefix.length))}`;
  const ean = `${fallback}${computeEan13CheckDigit(fallback)}`;
  usedSet.add(ean);
  return ean;
}

export function assignMissingBarcodes(items = []) {
  const used = new Set(items.map(it => String(it?.barcode || "").trim()).filter(Boolean));
  let generated = 0;
  const updated = items.map(it => {
    if (String(it?.barcode || "").trim()) return it;
    generated++;
    return { ...it, barcode: generateUniqueBarcode(used) };
  });
  return { items: updated, generated, totalBarcoded: used.size };
}
