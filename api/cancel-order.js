import { getAdminDb, admin } from './_lib/firebaseAdmin.js';
import { getVerifiedUser } from './_lib/verifyUser.js';
import { rateLimit } from './_lib/rateLimit.js';
import { parseJsonBody, isDocId } from './_lib/validate.js';
import { CUSTOMER_CANCELLABLE, ADMIN_CANCELLABLE, STOCK_HELD_STATUSES } from './_lib/orderStatus.js';
import { aggregateByBookId, readBooksInTx, incrementStock } from './_lib/stock.js';
import { actorOf, readRefundContext, planSystemObligation, REFUND_STATUS, RefundError } from './_lib/refunds.js';

// Cancelling restores stock, which means writing to store_books — something
// only admins may do directly (see firestore.rules). So cancellation has to
// happen here, server-side, rather than in a client-side transaction.
//
// Which statuses may be cancelled, by whom, lives in _lib/orderStatus.js.
// In particular NOBODY (admin included) can cancel a shipped or delivered
// order here: that path restocks the shelf and refunds the customer for goods
// that have already left the building.
//
// REFUNDS ARE MANUAL (Phase 4). This endpoint never calls a payment gateway.
// For an order the customer has already paid for online it RECORDS the refund
// obligation (api/_lib/refunds.js) and the administrator refunds it from the
// gateway dashboard, then records the outcome in the admin Refunds tab.
//
// Stock restoration, the order's status change and the refund obligation are
// ONE Firestore transaction. They are still separate concerns (restocking the
// shelf is not refunding the customer), but they can never be half-done:
//   * the order cannot become 'cancelled' without its refund obligation being
//     recorded (so a paid order's refund can never be silently dropped);
//   * stock cannot be restored without the order becoming 'cancelled', and the
//     fresh status re-read inside the transaction means it is restored once.
// If anything throws, nothing is written and the customer may simply retry.

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const body = parseJsonBody(req, res, { allowed: ['internalOrderId'], maxBytes: 1024 });
  if (!body) return;
  const { internalOrderId } = body;
  if (!isDocId(internalOrderId)) {
    return res.status(400).json({ error: 'Missing order reference.' });
  }

  let db;
  try {
    db = getAdminDb();
  } catch (err) {
    console.error(err.message);
    return res.status(503).json({ error: 'Server is not fully configured yet.' });
  }

  const user = await getVerifiedUser(req);
  if (!user) {
    return res.status(401).json({ error: 'Please sign in to cancel an order.' });
  }

  // Bound to this account + IP, and fails CLOSED: this touches stock and
  // records a refund obligation, so an unreachable rate limiter should block
  // rather than silently allow unlimited cancel attempts.
  if (!(await rateLimit(req, res, { key: 'cancel-order', max: 10, windowMs: 60_000, identity: user.uid, failClosed: true }))) return;

  const orderRef = db.collection('orders').doc(internalOrderId);
  const orderSnap = await orderRef.get();
  if (!orderSnap.exists) {
    return res.status(404).json({ error: 'Order not found.' });
  }
  const order = orderSnap.data();

  // Authorization: the order's own owner, or an admin.
  const userDoc = await db.collection('users').doc(user.uid).get();
  const isAdmin = userDoc.exists && userDoc.data()?.role === 'admin';
  const isOwner = order.uid === user.uid;
  if (!isAdmin && !isOwner) {
    return res.status(403).json({ error: 'You cannot cancel this order.' });
  }

  // Cheap, non-authoritative shortcut for the common case. The actual
  // guard against a double-cancel (e.g. a double-click, or two tabs)
  // restoring stock twice is the fresh re-read of the order INSIDE the
  // transaction below.
  if (order.status === 'cancelled') {
    return res.status(200).json({ cancelled: true }); // idempotent
  }
  const cancellable = isAdmin ? ADMIN_CANCELLABLE : CUSTOMER_CANCELLABLE;
  if (!cancellable.includes(order.status)) {
    return res.status(409).json({ error: 'This order can no longer be cancelled. Please contact the store.' });
  }

  const actor = actorOf({ role: isAdmin ? 'admin' : 'customer', uid: user.uid, email: user.email });
  let alreadyCancelled = false;
  let refund = null; // { refundId, status, amount } when a paid order has a refund obligation

  try {
    await db.runTransaction(async (tx) => {
      alreadyCancelled = false;
      refund = null;

      // ---- ALL READS FIRST ----
      const freshOrderSnap = await tx.get(orderRef);
      if (!freshOrderSnap.exists) throw new Error('ORDER_NOT_FOUND');
      const freshOrder = freshOrderSnap.data();

      if (freshOrder.status === 'cancelled') {
        alreadyCancelled = true;
        return;
      }
      if (!cancellable.includes(freshOrder.status)) {
        throw new Error('NOT_CANCELLABLE');
      }

      const refundCtx = await readRefundContext(tx, db, orderRef.id);

      // Only restock orders that actually took stock (confirmed). A
      // stock_conflict_needs_refund order never did — restocking it would
      // invent inventory. Same-book lines (different sizes) share ONE stock
      // number, so restore once per book using the summed quantity.
      let stockEntries = null;
      if (STOCK_HELD_STATUSES.includes(freshOrder.status)) {
        const lines = (freshOrder.items || []).map((i) => ({ id: i.id, title: i.title, quantity: Number(i.quantity) || 0 }));
        stockEntries = await readBooksInTx(tx, db, aggregateByBookId(lines));
      }

      // ---- WRITES ----
      if (stockEntries) incrementStock(tx, stockEntries);

      // Paid online -> record what is owed. COD / unpaid -> nothing is owed.
      // Already recorded (e.g. a payment-conflict order) -> left exactly as is.
      const plan = planSystemObligation(tx, db, {
        orderRef,
        order: freshOrder,
        ctx: refundCtx,
        source: 'cancellation',
        reason: isAdmin ? 'Order cancelled by admin' : 'Order cancelled by customer',
        actor,
      });

      tx.update(orderRef, {
        status: 'cancelled',
        cancelledAt: admin.firestore.FieldValue.serverTimestamp(),
        cancelledBy: actor.role,
        ...plan.orderPatch,
      });

      if (plan.created) {
        refund = { refundId: plan.refundId, status: REFUND_STATUS.REQUESTED, amount: plan.amount };
      } else if (plan.existing) {
        refund = { refundId: plan.refundId, status: plan.existing.status, amount: plan.existing.amount };
      }
    });
  } catch (err) {
    if (err.message === 'NOT_CANCELLABLE') {
      return res.status(409).json({ error: 'This order can no longer be cancelled. Please contact the store.' });
    }
    if (err.message === 'ORDER_NOT_FOUND') {
      return res.status(404).json({ error: 'Order not found.' });
    }
    if (err instanceof RefundError) {
      // Paid, but we cannot tell which gateway took the money. Refuse rather
      // than cancel and lose track of the refund.
      console.error(`cancel-order: ${err.code} for order ${internalOrderId}`);
      return res.status(err.status).json({ error: 'This order cannot be cancelled automatically. Please contact the store.' });
    }
    console.error('Cancellation transaction failed:', err);
    return res.status(500).json({ error: 'Could not cancel the order. Please try again.' });
  }

  if (alreadyCancelled) {
    return res.status(200).json({ cancelled: true }); // idempotent — a concurrent request won the race
  }

  if (refund && refund.status !== REFUND_STATUS.REFUNDED) {
    return res.status(200).json({
      cancelled: true,
      refunded: false,
      refundRequired: true,
      refundId: refund.refundId,
      refundStatus: refund.status,
      refundAmount: refund.amount,
      warning: `Order cancelled. A refund of ₹${refund.amount} has been recorded and will be processed manually by our team.`,
    });
  }

  return res.status(200).json({ cancelled: true });
}
