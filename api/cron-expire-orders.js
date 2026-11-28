import { getAdminDb, admin } from './_lib/firebaseAdmin.js';
import { safeEqual } from './_lib/validate.js';
import {
  cashfreeConfigured, fetchCashfreePayments, summarizeCashfreePayments, amountMatches,
} from './_lib/cashfree.js';
import { finalizeCashfreePayment, recordPaymentIssue } from './_lib/finalizeCashfree.js';
import { istDayKey } from './_lib/codSettings.js';

// Daily Vercel cron (see vercel.json). Vercel calls it with
//   Authorization: Bearer <CRON_SECRET>
// so set CRON_SECRET in the Vercel project env. Without it the endpoint is
// closed (503), never open.
//
// What it does (idempotent — running it twice, or two runs overlapping, is safe):
//  1. RECONCILES then expires unpaid orders. A `pending_payment` order older than
//     ORDER_EXPIRY_HOURS is first checked with Cashfree:
//       paid          -> finalized exactly like the browser/webhook path (a
//                        customer whose browser and webhook both failed is not lost)
//       still pending -> left alone, checked again on the next run
//       not paid      -> cancelled with paymentStatus 'expired'
//       Cashfree unreachable / amount mismatch -> left alone (never cancel an
//                        order whose payment status is unknown)
//     Unpaid orders never took stock or a coupon, so nothing is restored.
//  2. Purges expired bookkeeping: cod_usage (past days), rate_limits (old
//     windows) and webhook_events (older than WEBHOOK_EVENT_RETENTION_DAYS —
//     far longer than any webhook retry or replay window).
const ORDER_EXPIRY_HOURS = 2;
const BATCH_LIMIT = 200;
const WEBHOOK_EVENT_RETENTION_DAYS = 30;
const RATE_LIMIT_RETENTION_HOURS = 24;

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const secret = process.env.CRON_SECRET;
  if (!secret) {
    console.error('cron-expire-orders called but CRON_SECRET is not set.');
    return res.status(503).json({ error: 'Cron is not configured.' });
  }
  const match = String(req.headers?.authorization || '').match(/^Bearer (.+)$/);
  if (!match || !safeEqual(match[1], secret)) {
    return res.status(401).json({ error: 'Unauthorized.' });
  }

  let db;
  try {
    db = getAdminDb();
  } catch (err) {
    console.error(err.message);
    return res.status(503).json({ error: 'Server is not fully configured yet.' });
  }

  const summary = { cancelled: 0, reconciled: 0, skipped: 0, errors: 0, purged: { cod_usage: 0, rate_limits: 0, webhook_events: 0 }, locksPurged: 0 };

  try {
    const cutoff = admin.firestore.Timestamp.fromMillis(Date.now() - ORDER_EXPIRY_HOURS * 3600_000);
    const stale = await db.collection('orders')
      .where('status', '==', 'pending_payment')
      .where('createdAt', '<', cutoff)
      .limit(BATCH_LIMIT)
      .get();

    for (const doc of stale.docs) {
      const orderRef = doc.ref;
      const order = doc.data();
      try {
        if (order.paymentMethod === 'cashfree' && order.cashfreeOrderId && cashfreeConfigured()) {
          const result = summarizeCashfreePayments(await fetchCashfreePayments(order.cashfreeOrderId));
          if (result.state === 'pending') { summary.skipped += 1; continue; }
          if (result.state === 'success') {
            if (!amountMatches(result.payment, order.total)) {
              await recordPaymentIssue(db, orderRef, { type: 'amount_mismatch', cfPaymentId: result.payment.cf_payment_id, amount: Number(result.payment.payment_amount) || null });
              summary.skipped += 1;
              continue;
            }
            const outcome = await finalizeCashfreePayment(db, orderRef, { cfPaymentId: result.payment.cf_payment_id, via: 'cron' });
            if (outcome.outcome === 'error') summary.errors += 1; else summary.reconciled += 1;
            continue;
          }
          // 'failed' or 'none': genuinely unpaid -> fall through and expire it.
        }

        let expired = false;
        await db.runTransaction(async (tx) => {
          expired = false;
          const fresh = await tx.get(orderRef);
          // Re-read inside the transaction: a webhook may have confirmed it meanwhile.
          if (!fresh.exists || fresh.data().status !== 'pending_payment') return;
          tx.update(orderRef, {
            status: 'cancelled',
            paymentStatus: 'expired',
            cancelledAt: admin.firestore.FieldValue.serverTimestamp(),
            cancelReason: 'Payment not completed in time',
          });
          expired = true;
        });
        if (expired) summary.cancelled += 1;
      } catch (err) {
        console.error(`cron-expire-orders: order ${order.orderId} not processed:`, err.message);
        summary.errors += 1;
      }
    }

    summary.purged.cod_usage = await purge(db.collection('cod_usage').where('day', '<', istDayKey()).limit(BATCH_LIMIT));
    summary.purged.rate_limits = await purge(
      db.collection('rate_limits').where('windowStart', '<', Date.now() - RATE_LIMIT_RETENTION_HOURS * 3600_000).limit(BATCH_LIMIT),
    );
    summary.purged.webhook_events = await purge(
      db.collection('webhook_events')
        .where('processedAt', '<', admin.firestore.Timestamp.fromMillis(Date.now() - WEBHOOK_EVENT_RETENTION_DAYS * 86_400_000))
        .limit(BATCH_LIMIT),
    );
    // Cashfree checkout claims that never completed (the lease is 45 s; anything
    // still 'creating'/'abandoned' after an hour is dead). Nothing can pay for
    // them: the payment session is only ever returned once the order exists.
    const deadLocks = [];
    for (const state of ['creating', 'abandoned']) {
      const snap = await db.collection('order_locks').where('state', '==', state).limit(BATCH_LIMIT).get();
      deadLocks.push(...snap.docs.filter((d) => Number(d.data().leaseUntil || 0) < Date.now() - 3600_000));
    }
    await Promise.all(deadLocks.map((d) => d.ref.delete()));
    summary.locksPurged = deadLocks.length;
  } catch (err) {
    console.error('cron-expire-orders failed:', err);
    return res.status(500).json({ error: 'Cron run failed.', ...summary });
  }

  return res.status(200).json({ ok: true, ...summary });
}

async function purge(query) {
  const snap = await query.get();
  await Promise.all(snap.docs.map((d) => d.ref.delete()));
  return snap.docs.length;
}
