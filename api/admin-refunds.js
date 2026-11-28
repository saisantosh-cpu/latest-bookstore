import { getAdminDb, admin } from './_lib/firebaseAdmin.js';
import { getVerifiedUser } from './_lib/verifyUser.js';
import { rateLimit } from './_lib/rateLimit.js';
import { parseJsonBody, isDocId, isIdempotencyKey, hasControlChars } from './_lib/validate.js';
import {
  RefundError, REFUND_STATUSES, GATEWAY_REFUND_ID_RE, isValidRefundAmount,
  recordManualRefund, updateRefundStatus, actorOf,
} from './_lib/refunds.js';

// ADMIN-ONLY refund TRACKING. This endpoint never contacts a payment gateway:
// the administrator refunds from the Cashfree / Razorpay dashboard and then
// records what happened here. Every rule (who may do it, legal status
// transitions, amount limits, duplicate guards, "refunded needs a gateway ID,
// a date and a confirmation") is enforced here and inside the transaction in
// api/_lib/refunds.js — the admin UI is a convenience, never the control.
//
//   POST { action: 'record',        internalOrderId, amount, reason, requestKey }
//   POST { action: 'update_status', refundId, toStatus, gatewayRefundId?, processedAt?,
//                                   gatewayConfirmed?, failureReason?, note?, expectedStatus? }

const TEXT_MIN = 3;
const TEXT_MAX = 300;

function cleanText(v, { required = false } = {}) {
  if (v === undefined || v === null || v === '') return required ? { error: true } : { value: null };
  if (typeof v !== 'string' || hasControlChars(v)) return { error: true };
  const t = v.trim();
  if (!t) return required ? { error: true } : { value: null };
  if (t.length < TEXT_MIN || t.length > TEXT_MAX) return { error: true };
  return { value: t };
}

/** 'YYYY-MM-DD' or ISO datetime -> Timestamp, not before 2020 and not more than a day ahead. */
function parseProcessedAt(v) {
  if (typeof v !== 'string' || v.length > 40) return null;
  const ms = Date.parse(v);
  if (!Number.isFinite(ms)) return null;
  if (ms < Date.parse('2020-01-01') || ms > Date.now() + 86_400_000) return null;
  return admin.firestore.Timestamp.fromMillis(ms);
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  let db;
  try {
    db = getAdminDb();
  } catch (err) {
    console.error(err.message);
    return res.status(503).json({ error: 'Server is not fully configured yet.' });
  }

  // Authenticate + authorise BEFORE looking at the body, so an outsider learns
  // nothing about what is accepted.
  const user = await getVerifiedUser(req);
  if (!user) return res.status(401).json({ error: 'Please sign in.' });
  const userDoc = await db.collection('users').doc(user.uid).get();
  if (!userDoc.exists || userDoc.data()?.role !== 'admin') {
    return res.status(403).json({ error: 'Only administrators can manage refunds.' });
  }
  if (!(await rateLimit(req, res, { key: 'admin-refunds', max: 60, windowMs: 60_000, identity: user.uid, failClosed: true }))) return;

  const body = parseJsonBody(req, res, {
    allowed: ['action', 'internalOrderId', 'amount', 'reason', 'requestKey', 'refundId', 'toStatus',
      'gatewayRefundId', 'processedAt', 'gatewayConfirmed', 'failureReason', 'note', 'expectedStatus'],
    maxBytes: 4 * 1024,
  });
  if (!body) return;

  const actor = actorOf({ role: 'admin', uid: user.uid, email: user.email });

  try {
    if (body.action === 'record') {
      if (!isDocId(body.internalOrderId)) return res.status(400).json({ error: 'Invalid order.' });
      if (!isValidRefundAmount(body.amount)) return res.status(400).json({ error: 'Enter a refund amount greater than zero (at most 2 decimal places).' });
      if (!isIdempotencyKey(body.requestKey)) return res.status(400).json({ error: 'Missing or invalid request identifier.' });
      const reason = cleanText(body.reason, { required: true });
      if (reason.error) return res.status(400).json({ error: `Enter the refund reason (${TEXT_MIN}–${TEXT_MAX} characters).` });

      const out = await recordManualRefund(db, {
        internalOrderId: body.internalOrderId, amount: body.amount, reason: reason.value, requestKey: body.requestKey, actor,
      });
      return res.status(out.created ? 201 : 200).json({ ok: true, ...out });
    }

    if (body.action === 'update_status') {
      if (!isDocId(body.refundId)) return res.status(400).json({ error: 'Invalid refund.' });
      if (!REFUND_STATUSES.includes(body.toStatus)) return res.status(400).json({ error: 'Invalid refund status.' });
      if (body.expectedStatus !== undefined && !REFUND_STATUSES.includes(body.expectedStatus)) return res.status(400).json({ error: 'Invalid expected status.' });
      if (body.gatewayConfirmed !== undefined && typeof body.gatewayConfirmed !== 'boolean') return res.status(400).json({ error: 'Invalid confirmation.' });

      let gatewayRefundId = null;
      if (body.gatewayRefundId !== undefined && body.gatewayRefundId !== null && body.gatewayRefundId !== '') {
        if (typeof body.gatewayRefundId !== 'string' || !GATEWAY_REFUND_ID_RE.test(body.gatewayRefundId.trim())) {
          return res.status(400).json({ error: 'The gateway refund ID may only contain letters, digits, "_" and "-" (3–64 characters).' });
        }
        gatewayRefundId = body.gatewayRefundId.trim();
      }
      let processedAt = null;
      if (body.processedAt !== undefined && body.processedAt !== null && body.processedAt !== '') {
        processedAt = parseProcessedAt(body.processedAt);
        if (!processedAt) return res.status(400).json({ error: 'Enter a valid processing date (not in the future).' });
      }
      const failureReason = cleanText(body.failureReason);
      const note = cleanText(body.note);
      if (failureReason.error || note.error) return res.status(400).json({ error: `Text fields must be ${TEXT_MIN}–${TEXT_MAX} characters.` });

      const out = await updateRefundStatus(db, {
        refundId: body.refundId, toStatus: body.toStatus, gatewayRefundId, processedAt,
        gatewayConfirmed: body.gatewayConfirmed === true, failureReason: failureReason.value, note: note.value,
        expectedStatus: body.expectedStatus || null, actor,
      });
      return res.status(200).json({ ok: true, ...out });
    }

    return res.status(400).json({ error: 'Unknown action.' });
  } catch (err) {
    if (err instanceof RefundError) {
      return res.status(err.status).json({ error: err.message, code: err.code, ...err.extra });
    }
    console.error('admin-refunds failed:', err);
    return res.status(500).json({ error: 'Could not save the refund change. Please try again.' });
  }
}
