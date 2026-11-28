import { getAdminDb, admin } from './firebaseAdmin.js';
export async function rateLimit(req, res, { key, max = 10, windowMs = 60_000, identity = null, failClosed = false } = {}) {
  try {
    const ip = getClientIp(req);
    // When we know who's calling (a verified uid), bind the limit to that
    // account + IP rather than IP alone — otherwise many accounts behind
    // the same IP (or one account rotating IPs) can each get their own
    // fresh bucket.
    const clientId = identity ? `uid_${identity}__${ip}` : ip;
    const db = getAdminDb();
    // Doc IDs can't contain "/"; IPv6 addresses use ":" which is fine.
    // Test isolation is available only in non-production environments.
// It does not disable rate limiting; it gives each local test run
// its own rate-limit bucket.
const testNamespace =
  process.env.RATE_LIMIT_TEST_MODE === 'true' &&
  process.env.NODE_ENV !== 'production' &&
  process.env.VERCEL_ENV !== 'production'
    ? String(req.headers['x-test-rate-limit-namespace'] || '')
        .replace(/[^a-zA-Z0-9_-]/g, '')
        .slice(0, 60)
    : '';

const docId = `${key}__${clientId}${testNamespace ? `__test_${testNamespace}` : ''}`
  .replace(/\//g, '_');
    const ref = db.collection('rate_limits').doc(docId);
    const now = Date.now();

    let allowed = true;
    let retryAfterMs = 0;

    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const data = snap.exists ? snap.data() : null;

      if (!data || now - data.windowStart > windowMs) {
        // New window (first request, or previous window expired).
        tx.set(ref, { windowStart: now, count: 1, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
        return;
      }

      if (data.count >= max) {
        allowed = false;
        retryAfterMs = windowMs - (now - data.windowStart);
        return;
      }

      tx.update(ref, { count: admin.firestore.FieldValue.increment(1) });
    });

    if (!allowed) {
      res.setHeader('Retry-After', Math.max(1, Math.ceil(retryAfterMs / 1000)));
      res.status(429).json({ error: 'Too many requests. Please wait a moment and try again.' });
      return false;
    }
    return true;
  } catch (err) {
    console.error(`Rate limiter error for key "${key}" (${failClosed ? 'failing closed' : 'failing open'}):`, err.message);
    if (failClosed) {
      res.status(503).json({ error: 'This action is temporarily unavailable. Please try again in a moment.' });
      return false;
    }
    return true;
  }
}

export function getClientIp(req) {
  // Vercel's own docs (vercel.com/docs/headers/request-headers): "If you
  // are trying to use Vercel behind a proxy, we currently overwrite the
  // X-Forwarded-For header and do not forward external IPs. This
  // restriction is in place to prevent IP spoofing." So on a direct Vercel
  // deployment (this project's setup — see vercel.json), the value Vercel
  // hands the function is already trustworthy and a client cannot simply
  // set its own X-Forwarded-For to get a fresh rate-limit bucket.
  //
  // x-real-ip is documented as carrying the same value but — per the same
  // page — staying intact even if something in front of Vercel (a CDN, a
  // custom reverse proxy) rewrites x-forwarded-for. Preferring it here
  // costs nothing on a plain Vercel deployment and adds a bit of safety
  // margin if a proxy is ever added in front later.
  const realIp = req.headers['x-real-ip'];
  if (realIp) return String(realIp).trim();

  const forwarded = req.headers['x-forwarded-for'];
  if (forwarded) return String(forwarded).split(',')[0].trim();

  return req.socket?.remoteAddress || 'unknown';
}
