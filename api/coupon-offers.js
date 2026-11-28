
import { getAdminDb, admin } from './_lib/firebaseAdmin.js';
import { getVerifiedUser } from './_lib/verifyUser.js';
import { rateLimit } from './_lib/rateLimit.js';
import { FIRST_ORDER_BLOCKING_STATUSES } from './_lib/orderStatus.js';

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const user = await getVerifiedUser(req);

  if (!(await rateLimit(req, res, {
    key: 'coupon-offers',
    max: 30,
    windowMs: 60_000,
    identity: user?.uid,
    failClosed: true,
  }))) return;

  let db;
  try {
    db = getAdminDb();
  } catch (error) {
    console.error('Coupon offers configuration error:', error.message);
    return res.status(503).json({ error: 'Coupon offers are temporarily unavailable.' });
  }

  try {
    const snapshot = await db.collection('coupons').get();
    const now = admin.firestore.Timestamp.now();

    const offers = [];

    for (const document of snapshot.docs) {
      const coupon = document.data();

      if (!coupon.active || !coupon.cartSuggestionEnabled) continue;

      if (coupon.startDate && now.toMillis() < coupon.startDate.toMillis()) continue;
      if (coupon.expiryDate && now.toMillis() > coupon.expiryDate.toMillis()) continue;

      if (coupon.usageLimit && (coupon.usageCount || 0) >= coupon.usageLimit) continue;

      const minOrderAmount = Number(coupon.minOrderAmount);
      const percent = Math.max(0, Math.min(100, Number(coupon.percent) || 0));

      if (!Number.isFinite(minOrderAmount) || minOrderAmount <= 0 || percent <= 0) continue;

      // First-order coupons require a signed-in customer.
      if (coupon.firstOrderOnly && !user) continue;

      if (coupon.firstOrderOnly && user) {
        const priorOrders = await db.collection('orders')
          .where('uid', '==', user.uid)
          .where('status', 'in', FIRST_ORDER_BLOCKING_STATUSES)
          .limit(1)
          .get();

        if (!priorOrders.empty) continue;
      }
      if (coupon.perUserLimit && user) {
        const redemption = await db.collection('coupons')
          .doc(document.id)
          .collection('redemptions')
          .doc(user.uid)
          .get();

        if (redemption.exists &&
            (redemption.data().count || 0) >= coupon.perUserLimit) {
          continue;
        }
      }

      // Only return the public details needed for cart suggestions.
      offers.push({
        minOrderAmount,
        percent,
        label: String(coupon.label || `${percent}% off`).slice(0, 100),
        maxDiscount: Number(coupon.maxDiscount) > 0
          ? Number(coupon.maxDiscount)
          : null,
      });
    }
    offers.sort((a, b) => a.minOrderAmount - b.minOrderAmount);
    return res.status(200).json({ offers });
  } catch (error) {
    console.error('Failed to load coupon offers:', error);
    return res.status(500).json({ error: 'Unable to load coupon offers.' });
  }
}
