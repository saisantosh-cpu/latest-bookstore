import { getAdminDb } from './_lib/firebaseAdmin.js';
import {
  verifyCashfreeSignature, classifyWebhookTimestamp, amountMatches, cashfreeConfigured,
  fetchCashfreePayments, summarizeCashfreePayments,
} from './_lib/cashfree.js';
import {
  finalizeCashfreePayment, recordPaymentIssue, isLateCashfreePayment, handleLateCashfreePayment,
} from './_lib/finalizeCashfree.js';
import { ORDER_ID_RE } from './_lib/validate.js';

const isProduction = () => process.env.VERCEL_ENV === 'production' || process.env.NODE_ENV === 'production';
const PAYMENT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Cashfree -> us, server-to-server. Backstop for a customer who pays and then
 * closes the tab before the browser verify call runs.
 *
 * Setup: Cashfree Dashboard -> Developers -> Webhooks -> add
 * https://<your-domain>/api/cashfree-webhook (event: payment success; failed /
 * dropped events are acknowledged and ignored). The signature uses your
 * CASHFREE_SECRET_KEY — there is no separate webhook secret.
 *
 * Order of checks: configured -> raw body -> signature (over the exact bytes)
 * -> timestamp sanity -> event shape -> order lookup -> amount/currency ->
 * freshness (a stale event is re-confirmed with Cashfree's API instead of
 * being trusted) -> one transaction that finalizes the order.
 *
 * Only PAYMENT_SUCCESS_WEBHOOK moves an order forward, and it can only move
 * pending_payment -> confirmed, so an old or out-of-order failed/dropped event
 * can never undo a successful payment. Every response to a *validly signed*
 * event is 200 unless processing itself errored (500 => Cashfree retries).
 */
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  if (!cashfreeConfigured()) {
    // In production a missing secret is a misconfiguration, not something to
    // acknowledge quietly: answer 500 so Cashfree's dashboard shows failing
    // deliveries (and retries) instead of the gap going unnoticed.
    console.error('cashfree-webhook called but Cashfree is not configured.');
    if (isProduction()) return res.status(500).json({ error: 'Webhook is not configured on the server.' });
    return res.status(200).json({ ok: true, skipped: 'webhook not configured' });
  }

  const rawBody = await getRawBody(req).catch((err) => {
    console.warn('cashfree-webhook: rejecting oversized/invalid body:', err.message);
    return null;
  });
  if (rawBody === null) return res.status(400).json({ error: 'Invalid payload.' });

  const signature = req.headers['x-webhook-signature'];
  const timestamp = req.headers['x-webhook-timestamp'];
  if (!signature || !timestamp) return res.status(400).json({ error: 'Missing signature.' });
  if (!verifyCashfreeSignature(rawBody, String(timestamp), String(signature))) {
    console.warn('cashfree-webhook: signature mismatch, rejecting.');
    return res.status(400).json({ error: 'Invalid signature.' });
  }
  const freshness = classifyWebhookTimestamp(timestamp);
  if (freshness === 'invalid') {
    console.warn('cashfree-webhook: implausible timestamp, rejecting.');
    return res.status(400).json({ error: 'Invalid timestamp.' });
  }

  let event;
  try { event = JSON.parse(rawBody.toString('utf8')); } catch { return res.status(400).json({ error: 'Invalid payload.' }); }

  if (typeof event?.type !== 'string' || event.type !== 'PAYMENT_SUCCESS_WEBHOOK') {
    return res.status(200).json({ ok: true, ignored: typeof event?.type === 'string' ? event.type : 'unknown' });
  }
  const cfOrderId = event.data?.order?.order_id;
  const payment = event.data?.payment;
  const cfPaymentId = payment?.cf_payment_id;
  if (typeof cfOrderId !== 'string' || !ORDER_ID_RE.test(cfOrderId)
      || !['string', 'number'].includes(typeof cfPaymentId) || !PAYMENT_ID_RE.test(String(cfPaymentId))
      || payment.payment_status !== 'SUCCESS') {
    return res.status(200).json({ ok: true, ignored: 'malformed or non-success payload' });
  }

  const db = getAdminDb();
  const found = await db.collection('orders').where('cashfreeOrderId', '==', cfOrderId).limit(1).get();
  if (found.empty) {
    console.warn(`cashfree-webhook: no order for Cashfree order ${cfOrderId}; acknowledged.`);
    return res.status(200).json({ ok: true, ignored: 'no matching order' });
  }
  const orderRef = found.docs[0].ref;
  const order = found.docs[0].data();
  if (order.paymentMethod !== 'cashfree') {
    return res.status(200).json({ ok: true, ignored: 'not a cashfree order' });
  }

  if (!amountMatches(payment, order.total)) {
    console.error(`cashfree-webhook: amount/currency mismatch for order ${order.orderId}`);
    await recordPaymentIssue(db, orderRef, { type: 'amount_mismatch', cfPaymentId, amount: Number(payment.payment_amount) || null });
    return res.status(200).json({ ok: true, ignored: 'amount mismatch' });
  }

  // A stale event is never trusted on its own: ask Cashfree whether this exact
  // payment really succeeded. (Defeats replays of an old captured webhook.)
  if (freshness === 'stale') {
    try {
      const summary = summarizeCashfreePayments(await fetchCashfreePayments(cfOrderId));
      const confirmed = summary.state === 'success' && String(summary.payment.cf_payment_id) === String(cfPaymentId)
        && amountMatches(summary.payment, order.total);
      if (!confirmed) return res.status(200).json({ ok: true, ignored: 'stale event not confirmed' });
    } catch (err) {
      console.error('cashfree-webhook: could not confirm stale event:', err.message);
      return res.status(500).json({ error: 'Could not confirm payment.' });
    }
  }

  // Cashfree sends no event-id header; payment id + event type is unique per delivery.
  const eventId = `cf_${cfPaymentId}_${event.type}`;
  const webhookEventRef = db.collection('webhook_events').doc(eventId);

  // Payment arrived for an order we had already expired: record the refund obligation (refunded manually).
  if (isLateCashfreePayment(order)) {
    const outcome = await handleLateCashfreePayment(db, orderRef, { cfPaymentId, webhookEventRef, webhookEventName: event.type });
    return res.status(200).json({ ok: true, latePayment: true, refunded: false, refundRecorded: outcome === 'refund_recorded' });
  }

  // Settled already (cancelled / shipped / awaiting manual refund): ack so Cashfree stops retrying.
  if (order.status !== 'pending_payment' && order.status !== 'confirmed') {
    return res.status(200).json({ ok: true, alreadyFinalized: true });
  }

  const result = await finalizeCashfreePayment(db, orderRef, {
    cfPaymentId,
    via: 'webhook',
    webhookEventRef,
    webhookEventName: event.type,
  });

  if (result.outcome === 'error') return res.status(500).json({ error: 'Could not finalize order.' });
  if (result.outcome === 'payment_mismatch') {
    // A second, different successful payment on an order that is already paid.
    console.error(`cashfree-webhook: second payment on already-confirmed order ${order.orderId}`);
    await recordPaymentIssue(db, orderRef, { type: 'duplicate_payment', cfPaymentId, amount: Number(payment.payment_amount) || null });
    return res.status(200).json({ ok: true, paymentMismatch: true });
  }
  if (result.outcome === 'cancelled') {
    // Cancelled between our read and the transaction: same as a late payment.
    const outcome = await handleLateCashfreePayment(db, orderRef, { cfPaymentId, webhookEventRef, webhookEventName: event.type });
    return res.status(200).json({ ok: true, latePayment: outcome !== 'not_late', refunded: false, refundRecorded: outcome === 'refund_recorded' });
  }
  return res.status(200).json({
    ok: true,
    duplicateEvent: result.outcome === 'duplicate_event',
    stockConflict: result.outcome === 'needs_manual_refund',
  });
}

// Collect the exact bytes. (Concatenating chunks as strings can corrupt a
// multi-byte character that is split across two chunks and break the HMAC.)
function getRawBody(req) {
  const MAX_BODY_BYTES = 1024 * 1024;
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    let aborted = false;
    req.on('data', (chunk) => {
      if (aborted) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buf.length;
      if (bytes > MAX_BODY_BYTES) { aborted = true; reject(new Error('BODY_TOO_LARGE')); req.destroy(); return; }
      chunks.push(buf);
    });
    req.on('end', () => { if (!aborted) resolve(Buffer.concat(chunks)); });
    req.on('error', reject);
  });
}

// Vercel must not pre-parse JSON: the signature covers the exact raw bytes.
export const config = { api: { bodyParser: false } };
