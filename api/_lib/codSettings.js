// Cash-on-Delivery policy helpers (settings/cod in Firestore).
// Used by api/create-order.js. If the settings doc is missing or unreadable we
// fall back to SAFE defaults (OTP required + limits), never to "open".

export const COD_DEFAULTS = Object.freeze({
  enabled: true,
  requirePhoneOtp: true,
  maxOrderValue: 3000, // Rs; 0 = no limit
  maxOrdersPerDay: 3, // per phone / per account; 0 = no limit
});

const toNum = (v, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};

export async function getCodSettings(db) {
  try {
    const snap = await db.collection('settings').doc('cod').get();
    if (!snap.exists) return { ...COD_DEFAULTS };
    const d = snap.data() || {};
    return {
      enabled: typeof d.enabled === 'boolean' ? d.enabled : COD_DEFAULTS.enabled,
      requirePhoneOtp:
        typeof d.requirePhoneOtp === 'boolean' ? d.requirePhoneOtp : COD_DEFAULTS.requirePhoneOtp,
      maxOrderValue: toNum(d.maxOrderValue, COD_DEFAULTS.maxOrderValue),
      maxOrdersPerDay: toNum(d.maxOrdersPerDay, COD_DEFAULTS.maxOrdersPerDay),
    };
  } catch (err) {
    console.error('getCodSettings failed, using safe defaults:', err.message);
    return { ...COD_DEFAULTS };
  }
}

/** Last 10 digits of any phone string ("+91 98765-43210" -> "9876543210"). */
export const last10 = (p) => String(p || '').replace(/\D/g, '').slice(-10);

/** True only when both are real 10-digit numbers and equal. */
export const phoneMatches = (a, b) => {
  const x = last10(a);
  const y = last10(b);
  return x.length === 10 && x === y;
};

/** Current date in India (IST) as YYYY-MM-DD — the COD daily cap resets at IST midnight. */
export const istDayKey = (now = new Date()) =>
  new Date(now.getTime() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);

/** Firestore doc id for a daily counter, e.g. 2026-11-12_phone_9876543210. */
export const codUsageId = (day, kind, value) => `${day}_${kind}_${value}`;
