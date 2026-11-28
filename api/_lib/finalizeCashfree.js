import { admin } from './firebaseAdmin.js';
import { readCouponForFinalize, writeCouponRedemption } from './couponRedeem.js';
import { aggregateByBookId, readBooksInTx, assertStock, decrementStock } from './stock.js';
import { actorOf, readRefundContext, planSystemObligation, systemRefundId } from './refunds.js';

/**
 * Finalizes a Cashfree-paid order. Shared by the browser verify endpoint, the
 * webhook and the reconciliation cron so all go through ONE transaction:
 * re-read the order inside the transaction, strict stock/coupon re-check,
 * decrement, mark confirmed.
 *
 * If stock/coupon conflict after payment succeeded, NOTHING is refunded here
 * (refunds are manual — see api/_lib/refunds.js). The order is parked as
 * `stock_conflict_needs_refund` with a refund obligation recorded in the same
 * transaction, so the money is always visible to the admin. If recording the
 * obligation itself fails the outcome is 'error' (HTTP 500), which makes
 * Cashfree retry the webhook rather than letting the payment fall through.
 *
 * @returns {Promise<{outcome: 'confirmed'|'already_confirmed'|'payment_mismatch'|'cancelled'|'not_pending'|'needs_manual_refund'|'duplicate_event'|'error', detail?: string}>}
 */
export async function finalizeCashfreePayment(db, orderRef, { cfPaymentId, via, webhookEventRef, webhookEventName }) {
  const markEvent = (tx, orderId, outcome) => {
    if (webhookEventRef) {
      tx.set(webhookEventRef, {
        processedAt: admin.firestore.FieldValue.serverTimestamp(),
        orderId, event: webhookEventName, outcome,
      });
    }
  };

  let result = { outcome: 'confirmed' };

  try {
    await db.runTransaction(async (tx) => {
      result = { outcome: 'confirmed' };
      const freshSnap = await tx.get(orderRef);
      const eventSnap = webhookEventRef ? await tx.get(webhookEventRef) : null;
      if (eventSnap?.exists) { result = { outcome: 'duplicate_event' }; return; }
      if (!freshSnap.exists) throw new Error('ORDER_NOT_FOUND');
      const fresh = freshSnap.data();

      if (fresh.status === 'confirmed') {
        if (fresh.cashfreePaymentId === String(cfPaymentId)) {
          result = { outcome: 'already_confirmed' };
          markEvent(tx, fresh.orderId, 'already_confirmed');
        } else {
          result = { outcome: 'payment_mismatch' };
          markEvent(tx, fresh.orderId, 'payment_mismatch');
        }
        return;
      }
      if (fresh.status === 'cancelled') { result = { outcome: 'cancelled' }; markEvent(tx, fresh.orderId, 'order_cancelled'); return; }
      if (fresh.status !== 'pending_payment') { result = { outcome: 'not_pending' }; return; }

      const stockEntries = await readBooksInTx(tx, db, aggregateByBookId(fresh.items || []));
      const identityKey = fresh.uid || fresh.shippingEmail;
      const couponRedemption = fresh.couponCode
        ? await readCouponForFinalize(tx, db, {
            couponCode: fresh.couponCode,
            subtotal: fresh.subtotal,
            identityKey,
            orderOwnerField: fresh.uid ? 'uid' : 'shippingEmail',
            ownerValue: fresh.uid || fresh.shippingEmail,
            excludeOrderId: orderRef.id, // this order is itself pending_payment
          })
        : null;

      assertStock(stockEntries);
      decrementStock(tx, stockEntries);
      tx.update(orderRef, {
        status: 'confirmed',
        paymentStatus: 'paid',
        cashfreePaymentId: String(cfPaymentId),
        confirmedVia: via,
      });
      if (couponRedemption) writeCouponRedemption(tx, couponRedemption);
      markEvent(tx, fresh.orderId, 'confirmed');
    });
  } catch (err) {
    const msg = String(err.message);
    const isStock = msg.startsWith('STOCK_CONFLICT');
    const isCoupon = msg.startsWith('COUPON_CONFLICT');
    if (isStock || isCoupon) {
      const detail = msg.split(':').slice(1).join(':');
      const reason = isStock ? `Out of stock: ${detail}` : `Coupon conflict: ${detail}`;
      const snap = await orderRef.get();
      const order = snap.data();
      try {
        const recorded = await recordConflictRefundObligation(db, orderRef, { cfPaymentId, reason });
        if (recorded === 'cancelled') return { outcome: 'cancelled' };       // expired meanwhile: the late-payment path takes over
        if (recorded === 'confirmed') return { outcome: 'already_confirmed' };
        result = { outcome: 'needs_manual_refund', detail };
      } catch (recordErr) {
        console.error('Could not record the refund obligation for a conflicted payment:', recordErr.message);
        return { outcome: 'error' };
      }
      if (webhookEventRef) {
        await webhookEventRef.set({
          processedAt: admin.firestore.FieldValue.serverTimestamp(),
          orderId: order.orderId, event: webhookEventName, outcome: isStock ? 'stock_conflict' : 'coupon_conflict',
        }).catch(() => {});
      }
      return result;
    }
    if (msg === 'ORDER_NOT_FOUND') return { outcome: 'not_pending' };
    console.error('Cashfree finalize transaction failed:', err);
    return { outcome: 'error' };
  }
  return result;
}

/**
 * Records an anomaly about a payment on an order (additive `paymentIssues`
 * array on the order document, written by the server only). Idempotent per
 * (type, cfPaymentId): a redelivered webhook never adds a second entry.
 * Types: 'duplicate_payment' | 'late_payment' | 'amount_mismatch'.
 */
export async function recordPaymentIssue(db, orderRef, { type, cfPaymentId, amount = null }) {
  try {
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(orderRef);
      if (!snap.exists) return;
      const issues = Array.isArray(snap.data().paymentIssues) ? snap.data().paymentIssues : [];
      if (issues.some((i) => i.type === type && i.cfPaymentId === String(cfPaymentId))) return;
      tx.update(orderRef, {
        paymentIssues: [...issues, { type, cfPaymentId: String(cfPaymentId), amount, at: new Date().toISOString() }].slice(-20),
      });
    });
  } catch (err) {
    console.error('recordPaymentIssue failed:', err.message);
  }
}

/**
 * A payment that succeeded on an order we had already given up on (the daily
 * cron expired it, or it was otherwise cancelled before ever being paid). The
 * money is with the store but no order will be fulfilled, so it must go back.
 * Only a never-paid cancelled order qualifies — an order we already refunded,
 * or one cancelled AFTER being paid, has cashfreePaymentId / a refund status
 * and is not "late".
 */
export const isLateCashfreePayment = (order) =>
  order.status === 'cancelled'
  && !order.cashfreePaymentId
  && ['pending', 'expired'].includes(order.paymentStatus);

/**
 * Payment succeeded but the order cannot be fulfilled because of a stock or
 * coupon conflict. In ONE transaction: re-read the order, record the (single)
 * refund obligation and park the order as `stock_conflict_needs_refund`.
 * Safe to call from the browser path and the webhook at the same moment — the
 * obligation's ID is deterministic per order, so the loser finds it already
 * there and changes nothing.
 *
 * @returns {Promise<'recorded'|'cancelled'|'confirmed'>}
 */
export async function recordConflictRefundObligation(db, orderRef, { cfPaymentId, reason }) {
  let outcome = 'recorded';
  await db.runTransaction(async (tx) => {
    outcome = 'recorded';
    const snap = await tx.get(orderRef);
    if (!snap.exists) throw new Error('ORDER_NOT_FOUND');
    const order = snap.data();
    if (order.status === 'confirmed') { outcome = 'confirmed'; return; }
    if (order.status === 'cancelled') { outcome = 'cancelled'; return; }
    const ctx = await readRefundContext(tx, db, orderRef.id);

    const plan = planSystemObligation(tx, db, {
      orderRef, order, ctx,
      source: 'stock_conflict',
      reason: String(reason).slice(0, 200),
      actor: actorOf({ role: 'system' }),
      gateway: 'cashfree',
      paymentId: String(cfPaymentId),
      paymentConfirmed: true,
    });
    if (order.status !== 'stock_conflict_needs_refund') {
      tx.update(orderRef, {
        status: 'stock_conflict_needs_refund',
        cashfreePaymentId: String(cfPaymentId),
        cancelReason: reason,
        ...plan.orderPatch,
      });
    }
  });
  return outcome;
}

/**
 * Records the refund obligation for a late payment (see isLateCashfreePayment):
 * the money is with the store but the order was already given up on. Nothing is
 * refunded here — the admin refunds from the Cashfree dashboard. Safe to call
 * from the webhook and the browser path at the same time: the obligation has a
 * deterministic ID, so the second call finds it and reports the same outcome.
 *
 * @returns {Promise<'refund_recorded'|'not_late'>}
 */
export async function handleLateCashfreePayment(db, orderRef, { cfPaymentId, webhookEventRef, webhookEventName }) {
  const peek = await orderRef.get();
  if (!peek.exists) return 'not_late';
  const orderId = peek.data().orderId;
  if (!isLateCashfreePayment(peek.data()) && !(await hasSystemObligation(db, orderRef))) return 'not_late';

  await recordPaymentIssue(db, orderRef, { type: 'late_payment', cfPaymentId, amount: peek.data().total });

  let outcome = 'not_late';
  await db.runTransaction(async (tx) => {
    outcome = 'not_late';
    const snap = await tx.get(orderRef);
    if (!snap.exists) return;
    const order = snap.data();
    const ctx = await readRefundContext(tx, db, orderRef.id);
    const already = ctx.docs.some((d) => d.id === systemRefundId(orderRef.id));
    if (!already && !isLateCashfreePayment(order)) return;

    const plan = planSystemObligation(tx, db, {
      orderRef, order, ctx,
      source: 'late_payment',
      reason: 'Payment received after the order expired',
      actor: actorOf({ role: 'system' }),
      gateway: 'cashfree',
      paymentId: String(cfPaymentId),
      paymentConfirmed: true,
    });
    outcome = 'refund_recorded';
    if (!already) {
      tx.update(orderRef, { cashfreePaymentId: String(cfPaymentId), ...plan.orderPatch });
    }
  });

  if (webhookEventRef && outcome !== 'not_late') {
    await webhookEventRef.set({
      processedAt: admin.firestore.FieldValue.serverTimestamp(),
      orderId, event: webhookEventName, outcome: `late_payment_${outcome}`,
    }).catch(() => {});
  }
  return outcome;
}

async function hasSystemObligation(db, orderRef) {
  const snap = await db.collection('refunds').doc(systemRefundId(orderRef.id)).get();
  return snap.exists;
}
