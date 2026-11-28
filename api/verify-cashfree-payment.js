import { getAdminDb } from './_lib/firebaseAdmin.js';
import { getVerifiedUser } from './_lib/verifyUser.js';
import { rateLimit } from './_lib/rateLimit.js';
import { parseJsonBody, isDocId } from './_lib/validate.js';
import {
  cashfreeConfigured, fetchCashfreePayments, summarizeCashfreePayments, amountMatches,
} from './_lib/cashfree.js';
import { finalizeCashfreePayment, isLateCashfreePayment, handleLateCashfreePayment, recordPaymentIssue } from './_lib/finalizeCashfree.js';

/**
 * Browser-side confirmation for Cashfree. The browser only says "I finished
 * the checkout for internalOrderId X" — it supplies NO payment details. We
 * look up OUR stored cashfreeOrderId and ask Cashfree directly what happened,
 * so nothing the client sends can mark an order paid.
 *
 * Responses:
 *   200 { verified: true }                      paid + order finalized
 *   202 { verified: false, status: 'pending' }  payment still processing (poll again / webhook will finish it)
 *   402 { verified: false, status: 'failed' }   payment failed/cancelled; order stays pending_payment so the customer can retry
 *   409 refund recorded (stock/coupon conflict, or a payment that arrives for an order we had
 *       already expired) / already paid with another payment / cancelled.
 *       Refunds are processed MANUALLY by the store; nothing is refunded automatically.
 */
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const callingUser = await getVerifiedUser(req);
  // Generous cap: the browser polls while a payment is pending.
  if (!(await rateLimit(req, res, { key: 'verify-cashfree-payment', max: 40, windowMs: 60_000, identity: callingUser?.uid, failClosed: true }))) return;

  const body = parseJsonBody(req, res, { allowed: ['internalOrderId'], maxBytes: 1024 });
  if (!body) return;
  const { internalOrderId } = body;
  if (!isDocId(internalOrderId)) return res.status(400).json({ error: 'Invalid order.' });
  if (!cashfreeConfigured()) return res.status(500).json({ error: 'Cashfree is not configured on the server.' });

  let db, orderRef, orderSnap;
  try {
    db = getAdminDb();
    orderRef = db.collection('orders').doc(internalOrderId);
    orderSnap = await orderRef.get();
  } catch (err) {
    console.error(err.message);
    return res.status(503).json({ error: 'Server is not fully configured yet. See README.md.' });
  }
  if (!orderSnap.exists) return res.status(404).json({ error: 'Order not found.' });
  const order = orderSnap.data();
  if (order.paymentMethod !== 'cashfree' || !order.cashfreeOrderId) {
    return res.status(400).json({ verified: false, error: 'This order was not paid with Cashfree.' });
  }

  // Fast path for a duplicate verify call (non-authoritative; the transaction is).
  if (order.status === 'confirmed') return res.status(200).json({ verified: true, alreadyConfirmed: true });
  if (order.status === 'cancelled' && !isLateCashfreePayment(order)) {
    return res.status(409).json({ verified: false, error: 'This order was cancelled and can no longer be paid.' });
  }

  let payments;
  try {
    payments = await fetchCashfreePayments(order.cashfreeOrderId);
  } catch (err) {
    console.error('Failed to fetch Cashfree payments:', err.message);
    return res.status(502).json({ verified: false, error: 'Could not confirm payment with Cashfree.' });
  }

  const summary = summarizeCashfreePayments(payments);
  if (summary.state === 'pending') {
    return res.status(202).json({ verified: false, status: 'pending', message: 'Your payment is still being processed.' });
  }
  if (summary.state !== 'success') {
    return res.status(402).json({ verified: false, status: 'failed', error: 'Payment was not completed. You have not been charged — please try again.' });
  }
  if (!amountMatches(summary.payment, order.total)) {
    console.error(`verify-cashfree: amount/currency mismatch for order ${order.orderId}`);
    await recordPaymentIssue(db, orderRef, { type: 'amount_mismatch', cfPaymentId: summary.payment.cf_payment_id, amount: Number(summary.payment.payment_amount) || null });
    return res.status(400).json({ verified: false, error: 'Payment details do not match this order.' });
  }

  if (order.status === 'cancelled') {
    // The order expired, then a payment still went through. Nothing is refunded
    // automatically: the obligation is recorded and our team refunds it manually.
    const late = await handleLateCashfreePayment(db, orderRef, { cfPaymentId: summary.payment.cf_payment_id });
    return res.status(409).json({
      verified: false,
      refunded: false,
      refundRecorded: late === 'refund_recorded',
      error: `This order had expired but your payment went through. A full refund of ₹${order.total} has been recorded and our team will process it manually — keep order ${order.orderId} for reference.`,
    });
  }

  const result = await finalizeCashfreePayment(db, orderRef, { cfPaymentId: summary.payment.cf_payment_id, via: 'browser' });
  switch (result.outcome) {
    case 'confirmed': return res.status(200).json({ verified: true });
    case 'already_confirmed': return res.status(200).json({ verified: true, alreadyConfirmed: true });
    case 'payment_mismatch':
      await recordPaymentIssue(db, orderRef, { type: 'duplicate_payment', cfPaymentId: summary.payment.cf_payment_id, amount: Number(summary.payment.payment_amount) || null });
      return res.status(409).json({ verified: false, error: 'This order has already been paid with a different payment.' });
    case 'cancelled': {
      const late = await handleLateCashfreePayment(db, orderRef, { cfPaymentId: summary.payment.cf_payment_id });
      return res.status(409).json({ verified: false, refunded: false, refundRecorded: late === 'refund_recorded', error: 'This order was cancelled and can no longer be paid.' });
    }
    case 'not_pending': return res.status(409).json({ verified: false, error: 'This order is not awaiting payment.' });
    case 'needs_manual_refund':
      return res.status(409).json({ verified: true, refunded: false, refundRecorded: true, error: `Payment succeeded, but ${String(result.detail).toLowerCase()}, so your order could not be completed. A full refund of ₹${order.total} has been recorded and our team will process it manually — keep order ${order.orderId} for reference.` });
    default:
      return res.status(500).json({ verified: false, error: 'Could not finalize your order. Please contact support.' });
  }
}
