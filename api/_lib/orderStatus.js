// Single source of truth for order-status rules used by the API.
// (Direct admin status edits made from the browser are constrained by
// firestore.rules with the same table — keep the two in sync.)
//
//   pending_payment ──(payment verified, server)──▶ confirmed ──(admin)──▶ shipped ──(admin)──▶ delivered
//   pending_payment ──(stock/coupon conflict, server)──▶ stock_conflict_needs_refund   (refund obligation recorded; NOT refunded automatically)
//   confirmed ──(customer or admin, /api/cancel-order)──▶ cancelled      (stock restored once; a paid order also gets a
//                                                                          refund obligation, in the SAME transaction)
//   stock_conflict_needs_refund ──(admin cancels, OR the refund is confirmed as `refunded`)──▶ cancelled   (NO restock: stock was never taken)
//
// Refunds are processed MANUALLY in the gateway dashboard and tracked in the `refunds`
// collection (see api/_lib/refunds.js). Refund status and order.paymentStatus are kept
// consistent by that module; nothing here ever calls a gateway.
//   delivered, cancelled are terminal.

/** Statuses from which a CUSTOMER may cancel. */
export const CUSTOMER_CANCELLABLE = ['confirmed'];
/** Statuses from which an ADMIN may cancel. */
export const ADMIN_CANCELLABLE = ['confirmed', 'stock_conflict_needs_refund'];
/** Only these statuses have actually decremented stock (so only they restock on cancel). */
export const STOCK_HELD_STATUSES = ['confirmed'];

/**
 * A customer "has ordered before" if they have any order that was, or is
 * still becoming, a real order. Cancelled / refund-failed orders don't count.
 * (The original list omitted shipped + delivered, so a first-order coupon
 * became reusable as soon as the first order shipped.)
 */
export const FIRST_ORDER_BLOCKING_STATUSES = ['confirmed', 'pending_payment', 'shipped', 'delivered'];
