import crypto from 'crypto';

// --- Order ID -----------------------------------------------------------
// Keeps the friendly "NB-XXXXXXXXXX" shape the frontend/emails/invoices
// already expect, but the random portion now comes from a cryptographically
// secure generator instead of Math.random(), and has far more entropy than
// the old 6-digit number (900,000 possible values — trivially brute-forced
// alongside a guessed email/phone). 10 base36 digits from a secure random
// source gives roughly 51 bits of entropy — enough that guessing a live
// order ID isn't practical even paired with rate-limited guessing of the
// second factor in /api/get-order.
export function generateOrderId() {
  // 8 random bytes -> up to 16 base36 chars; slice to a consistent 10.
  const random = crypto.randomBytes(8).toString('hex');
  const asBase36 = BigInt(`0x${random}`).toString(36).toUpperCase().padStart(10, '0').slice(-10);
  return `NB-${asBase36}`;
}

// --- Guest order access token --------------------------------------------
// For a guest (no uid) order, this is a second, stronger way to prove
// ownership beyond "know the order ID + the email/phone on it" — a random,
// unguessable token that's only ever shown once, right after checkout, and
// otherwise only ever compared by its hash. The raw token is never stored;
// only its hash is, exactly like a password, so that reading the Firestore
// document (e.g. via any future bug or misconfigured rule) can't itself
// leak something an attacker could log in with.
export function generateAccessToken() {
  return crypto.randomBytes(24).toString('base64url'); // ~32 chars, URL-safe
}

export function hashAccessToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function verifyAccessToken(token, storedHash) {
  if (!token || !storedHash) return false;
  const candidate = Buffer.from(hashAccessToken(token));
  const expected = Buffer.from(storedHash);
  if (candidate.length !== expected.length) return false;
  return crypto.timingSafeEqual(candidate, expected);
}
