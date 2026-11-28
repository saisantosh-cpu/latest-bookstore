import { admin } from './firebaseAdmin.js';
import { FIRST_ORDER_BLOCKING_STATUSES } from './orderStatus.js';

/**
 * CRITICAL security fix: coupon eligibility (usageLimit, perUserLimit,
 * firstOrderOnly, active/expiry) used to be checked ONCE, before the
 * Firestore transaction that actually creates/finalizes the order. Two
 * concurrent requests for the same limited coupon could both pass that
 * earlier check (neither had written anything yet) and both go on to
 * increment usage — letting a `usageLimit: 1` coupon be used twice.
 *
 * Fix: every finalization path (COD's own create transaction, the browser
 * payment-verification transaction, and the webhook transaction) now reads
 * the coupon and redemption docs FRESH, *inside* that same transaction, via
 * `readCouponForFinalize`, and only increments usage — also inside that
 * transaction — via `writeCouponRedemption`. Firestore transactions
 * automatically retry when a document they read changes before they commit,
 * so if two requests race, only one can observe "not yet at the limit" and
 * commit; the other is forced to re-read the now-updated coupon/redemption
 * docs and correctly fail the limit check.
 *
 * Usage inside a transaction (reads-before-writes, as Firestore requires):
 *
 *   const redemption = couponCode
 *     ? await readCouponForFinalize(tx, db, { couponCode, subtotal, identityKey, isFirstOrderCheck, orderOwnerField, ownerValue })
 *     : null;
 *   ...(other reads)...
 *   ...(other writes)...
 *   if (redemption) writeCouponRedemption(tx, redemption);
 *
 * Throws Error('COUPON_CONFLICT:<message>') if the coupon is no longer
 * valid at finalize time (limit hit, expired, deactivated by an admin,
 * etc.) — callers should handle this the same way they already handle
 * STOCK_CONFLICT (for online payments: auto-refund the payment and cancel the
 * order, since money may already have been captured).
 */
// Extra options:
//   excludeOrderId — the order being finalized right now. At online-payment
//     finalization that order is itself `pending_payment` and belongs to the
//     same customer, so without excluding it a `firstOrderOnly` coupon
//     always "found a prior order" (itself) and every legitimate first-order
//     online payment was auto-refunded.
//   requireAccount — set by order CREATION paths only. `firstOrderOnly`
//     means "one real customer", which a guest's free-text email cannot
//     prove, so it needs a signed-in account. Not passed at payment
//     finalization, so orders created before this rule can still complete.
export async function readCouponForFinalize(tx, db, { couponCode, subtotal, identityKey, orderOwnerField, ownerValue, excludeOrderId = null, requireAccount = false }) {
  const code = couponCode.trim().toUpperCase();
  const couponRef = db.collection('coupons').doc(code);
  const redemptionRef = couponRef.collection('redemptions').doc(identityKey);

  // All reads for this coupon happen here, together, before any writes.
  const couponSnap = await tx.get(couponRef);
  if (!couponSnap.exists) {
    throw new Error(`COUPON_CONFLICT:Coupon "${code}" is no longer available.`);
  }
  const coupon = couponSnap.data();
  const now = admin.firestore.Timestamp.now();

  if (!coupon.active) {
    throw new Error(`COUPON_CONFLICT:Coupon "${code}" is no longer active.`);
  }
  if (coupon.startDate && now.toMillis() < coupon.startDate.toMillis()) {
    throw new Error(`COUPON_CONFLICT:Coupon "${code}" is not active yet.`);
  }
  if (coupon.expiryDate && now.toMillis() > coupon.expiryDate.toMillis()) {
    throw new Error(`COUPON_CONFLICT:Coupon "${code}" has expired.`);
  }
  if (coupon.minOrderAmount && subtotal < coupon.minOrderAmount) {
    throw new Error(`COUPON_CONFLICT:Coupon "${code}" requires a minimum order of ₹${coupon.minOrderAmount}.`);
  }
  if (coupon.usageLimit && (coupon.usageCount || 0) >= coupon.usageLimit) {
    throw new Error(`COUPON_CONFLICT:Coupon "${code}" has reached its usage limit.`);
  }

  const redemptionSnap = await tx.get(redemptionRef);
  const prevCount = redemptionSnap.exists ? redemptionSnap.data().count || 0 : 0;
  if (coupon.perUserLimit && prevCount >= coupon.perUserLimit) {
    throw new Error(`COUPON_CONFLICT:Coupon "${code}" usage limit for this account has been reached.`);
  }

  if (coupon.firstOrderOnly && requireAccount && orderOwnerField !== 'uid') {
    throw new Error(`COUPON_CONFLICT:Coupon "${code}" is only available to signed-in customers. Please sign in to use it.`);
  }
  if (coupon.firstOrderOnly && orderOwnerField && ownerValue) {
    // Transactional query read — still counts as a "read" for Firestore's
    // reads-before-writes rule, and still participates in the same
    // retry-on-conflict guarantee as the doc reads above.
    // limit(2) so that excluding the current order can't hide a real one.
    const priorOrdersQuery = db.collection('orders')
      .where(orderOwnerField, '==', ownerValue)
      .where('status', 'in', FIRST_ORDER_BLOCKING_STATUSES)
      .limit(2);
    const priorOrders = await tx.get(priorOrdersQuery);
    if (priorOrders.docs.some((d) => d.id !== excludeOrderId)) {
      throw new Error(`COUPON_CONFLICT:Coupon "${code}" is only valid on your first order.`);
    }
  }

  let discountAmount = Math.round(subtotal * ((coupon.percent || 0) / 100));
  if (coupon.maxDiscount) discountAmount = Math.min(discountAmount, coupon.maxDiscount);
  discountAmount = Math.max(0, Math.min(discountAmount, subtotal));

  // GST-free flag, read fresh alongside everything else above — so if an
  // admin toggles it between the pre-transaction preview and this
  // finalize-time read, the transaction sees the current value, same as
  // active/expiry/limits.
  const gstFree = Boolean(coupon.gstFree);

  return { couponRef, redemptionRef, prevCount, discountAmount, gstFree, code };
}

// For an online order, the discount/total were already fixed (and
// charged) at order-creation time. At finalize time (finalizeCashfree.js)
// we still call readCouponForFinalize
// with the order's STORED subtotal, so minOrderAmount is checked against
// the real number — but we deliberately ignore its returned
// `discountAmount`, since the order's own stored discount is authoritative
// once payment has been collected against it. The only thing that matters
// at that point is "is this coupon still within its limits?".

export function writeCouponRedemption(tx, { couponRef, redemptionRef, prevCount }) {
  tx.set(redemptionRef, { count: prevCount + 1, lastUsedAt: admin.firestore.FieldValue.serverTimestamp() });
  tx.update(couponRef, { usageCount: admin.firestore.FieldValue.increment(1) });
}
