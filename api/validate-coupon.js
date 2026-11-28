import { getAdminDb, admin } from './_lib/firebaseAdmin.js';
import { getVerifiedUser } from './_lib/verifyUser.js';
import { rateLimit } from './_lib/rateLimit.js';
import { parseJsonBody, isValidEmail, COUPON_CODE_RE } from './_lib/validate.js';
import { FIRST_ORDER_BLOCKING_STATUSES } from './_lib/orderStatus.js';

// Same eligibility checks create-order.js applies when a coupon is actually
// redeemed — this endpoint is READ-ONLY (no usage counters are touched, no
// order is created) and exists purely so the checkout page can show "10%
// off applied" without ever reading the coupons collection directly. See
// firestore.rules: customers can no longer read /coupons/{code} at all, so
// this is now the only way the UI learns anything about a coupon.
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const user = await getVerifiedUser(req);
  // Coupon-code brute-forcing is exactly what this endpoint's rate limit
  // needs to stop, so it's tight and fails closed like the other
  // order/payment-adjacent endpoints.
  if (!(await rateLimit(req, res, { key: 'validate-coupon', max: 20, windowMs: 60_000, identity: user?.uid, failClosed: true }))) return;

  const body = parseJsonBody(req, res, { allowed: ['code', 'subtotal', 'email'], maxBytes: 2 * 1024 });
  if (!body) return;
  const { code, subtotal, email } = body;
  if (!code || typeof code !== 'string' || !code.trim() || code.trim().length > 40) {
    return res.status(400).json({ valid: false, error: 'Please enter a coupon code.' });
  }
  // The code becomes a Firestore document ID, so it must be a plain code —
  // otherwise "/" or reserved shapes turn into an uncaught exception (500).
  if (!COUPON_CODE_RE.test(code.trim().toUpperCase())) {
    return res.status(400).json({ valid: false, error: 'That coupon code contains invalid characters.' });
  }
  if (subtotal !== undefined && subtotal !== null
      && (typeof subtotal !== 'number' || !Number.isFinite(subtotal) || subtotal < 0 || subtotal > 10_000_000)) {
    return res.status(400).json({ valid: false, error: 'Invalid order amount.' });
  }
  if (email !== undefined && email !== null && (typeof email !== 'string' || email.length > 254)) {
    return res.status(400).json({ valid: false, error: 'Invalid email.' });
  }
  const safeSubtotal = typeof subtotal === 'number' ? subtotal : 0;

  let db;
  try {
    db = getAdminDb();
  } catch (err) {
    console.error(err.message);
    return res.status(503).json({ valid: false, error: 'Server is not fully configured yet.' });
  }

  const normalizedCode = code.trim().toUpperCase();
  const couponSnap = await db.collection('coupons').doc(normalizedCode).get();
  if (!couponSnap.exists) {
    return res.status(400).json({ valid: false, error: `Coupon "${normalizedCode}" does not exist.` });
  }
  const coupon = couponSnap.data();
  const now = admin.firestore.Timestamp.now();

  if (!coupon.active) {
    return res.status(400).json({ valid: false, error: `Coupon "${normalizedCode}" is no longer active.` });
  }
  if (coupon.startDate && now.toMillis() < coupon.startDate.toMillis()) {
    return res.status(400).json({ valid: false, error: `Coupon "${normalizedCode}" is not active yet.` });
  }
  if (coupon.expiryDate && now.toMillis() > coupon.expiryDate.toMillis()) {
    return res.status(400).json({ valid: false, error: `Coupon "${normalizedCode}" has expired.` });
  }
  if (coupon.minOrderAmount && safeSubtotal > 0 && safeSubtotal < coupon.minOrderAmount) {
    return res.status(400).json({ valid: false, error: `Coupon "${normalizedCode}" requires a minimum order of ₹${coupon.minOrderAmount}.` });
  }
  if (coupon.usageLimit && (coupon.usageCount || 0) >= coupon.usageLimit) {
    return res.status(400).json({ valid: false, error: `Coupon "${normalizedCode}" has reached its usage limit.` });
  }

  // These two checks need an identity. A signed-in uid is authoritative;
  // for a guest we only have whatever email the checkout form has been
  // filled in with so far, which the client sends best-effort — this is a
  // PREVIEW, so a guest who hasn't typed their email yet just skips this
  // particular check here (it's still enforced authoritatively, for real,
  // in create-order.js when the order is actually placed).
  // A half-typed / malformed guest email simply means "no identity yet" for
  // this preview (never used as a doc ID unless it's a valid email).
  const guestEmail = typeof email === 'string' && isValidEmail(email.trim()) ? email.trim().toLowerCase() : null;
  const identityKey = user?.uid || guestEmail;

  // "First order only" means ONE REAL CUSTOMER. A guest's free-text email can
  // be changed at will, so it can't prove that — this coupon needs a
  // signed-in account. (Ordinary coupons, including perUserLimit ones, keep
  // working for guests.) Enforced authoritatively again in create-order.js.
  if (coupon.firstOrderOnly && !user) {
    return res.status(401).json({ valid: false, error: `Coupon "${normalizedCode}" is only available to signed-in customers. Please sign in to use it.` });
  }

  if (identityKey) {
    if (coupon.firstOrderOnly) {
      const priorOrders = await db.collection('orders')
        .where('uid', '==', user.uid)
        .where('status', 'in', FIRST_ORDER_BLOCKING_STATUSES)
        .limit(1)
        .get();
      if (!priorOrders.empty) {
        return res.status(400).json({ valid: false, error: `Coupon "${normalizedCode}" is only valid on your first order.` });
      }
    }
    if (coupon.perUserLimit) {
      const redemptionSnap = await db.collection('coupons').doc(normalizedCode).collection('redemptions').doc(identityKey).get();
      const usedCount = redemptionSnap.exists ? redemptionSnap.data().count || 0 : 0;
      if (usedCount >= coupon.perUserLimit) {
        return res.status(400).json({ valid: false, error: `You've already used coupon "${normalizedCode}" the maximum number of times.` });
      }
    }
  }

  // Only what the UI needs to preview the discount — never usageCount,
  // usageLimit, dates, perUserLimit, or any other internal configuration.
  // percent is clamped defensively (0–100) so a stray/bad value on the
  // coupon document can't be echoed straight into the preview UI.
  const safePercent = Math.max(0, Math.min(100, Number(coupon.percent) || 0));
  const gstFree = Boolean(coupon.gstFree);
  return res.status(200).json({
    valid: true,
    code: normalizedCode,
    percent: safePercent,
    maxDiscount: coupon.maxDiscount || null,
    label: coupon.label || '',
    gstFree,
    message: gstFree ? `${safePercent}% discount applied — GST waived on this order` : `${safePercent}% discount applied`,
  });
}
