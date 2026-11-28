// Shared request validation for /api routes.
// Everything here is about rejecting malformed input with a clean 4xx BEFORE
// it reaches Firestore (where an unexpected value can become a thrown
// exception -> 500, or be used as a document ID).
import crypto from 'node:crypto';

// Firestore document IDs derived from client input must not contain "/",
// must not be "."/"..", and must not look like "__x__" (reserved).
const isSafeDocId = (v) => typeof v === 'string' && !/^__.*__$/.test(v);

export const DOC_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;              // bookId, internalOrderId
export const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._-]{8,128}$/;     // client uses randomUUID (or a Date.now()-random fallback)
export const ORDER_ID_RE = /^NB-[A-Z0-9]{4,16}$/;                // NB-123456 (legacy) / NB-XXXXXXXXXX
export const COUPON_CODE_RE = /^[A-Z0-9][A-Z0-9 _-]{0,39}$/;     // matched after trim().toUpperCase()
export const SIZE_RE = /^[A-Za-z0-9][A-Za-z0-9 ./+()-]{0,29}$/;
// No "/" in the local part on purpose: guest emails become Firestore doc IDs.
const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+=?^_`{|}~-]{1,64}@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,24}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

export const isDocId = (v) => typeof v === 'string' && DOC_ID_RE.test(v) && isSafeDocId(v);
export const isIdempotencyKey = (v) => typeof v === 'string' && IDEMPOTENCY_KEY_RE.test(v) && isSafeDocId(v);
export const isValidEmail = (v) => typeof v === 'string' && v.length <= 254 && EMAIL_RE.test(v) && isSafeDocId(v.toLowerCase());
export const hasControlChars = (v) => typeof v === 'string' && CONTROL_CHARS_RE.test(v);

/** Digits-only form of a phone number ('' if none). */
export const normalizePhone = (v) => String(v ?? '').replace(/\D/g, '');
/** 10–15 digits, and only phone-ish punctuation. */
export const isValidPhone = (v) => {
  if (typeof v !== 'string' || v.length > 20) return false;
  if (!/^[0-9+()\-.\s]+$/.test(v)) return false;
  const d = normalizePhone(v).length;
  return d >= 10 && d <= 15;
};

export const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Returns the first key in `obj` that is not in `allowed`, or null. */
export function findUnknownKey(obj, allowed) {
  for (const k of Object.keys(obj)) if (!allowed.includes(k)) return k;
  return null;
}

/**
 * Validates that the request body is a JSON object of bounded size that only
 * contains allowed keys. Sends the 4xx itself and returns null on failure.
 *
 * Note: Vercel already parses the body and caps it at 4.5 MB at the platform
 * level; this is a tighter, per-route bound applied before any real work.
 */
export function parseJsonBody(req, res, { allowed, maxBytes = 32 * 1024 } = {}) {
  const declared = Number(req.headers?.['content-length']);
  if (Number.isFinite(declared) && declared > maxBytes) {
    res.status(413).json({ error: 'Request body too large.' });
    return null;
  }
  const body = req.body;
  if (!isPlainObject(body)) {
    res.status(400).json({ error: 'Request body must be a JSON object.' });
    return null;
  }
  let size;
  try { size = Buffer.byteLength(JSON.stringify(body)); } catch { size = Infinity; }
  if (size > maxBytes) {
    res.status(413).json({ error: 'Request body too large.' });
    return null;
  }
  const unknown = allowed ? findUnknownKey(body, allowed) : null;
  if (unknown !== null) {
    res.status(400).json({ error: 'Unexpected field in request.' });
    return null;
  }
  return body;
}

/** Constant-time comparison of two hex/utf8 strings (false on length mismatch). */
export function safeEqual(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}
