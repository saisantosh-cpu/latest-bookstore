import { admin } from './firebaseAdmin.js';

// =============================================================================
// Application-level refund TRACKING (Phase 4).
//
// THIS MODULE NEVER MOVES MONEY. Refunds are issued by the administrator in the
// payment gateway's own dashboard (Cashfree for new orders, Razorpay for
// historical ones). The application only records the obligation, lets the admin
// record what they did, and keeps an audit trail. There is deliberately no
// gateway client, no refund API call and no retry loop anywhere in the API.
//
// Collections (all server-written via the Admin SDK; admin-read only, see
// firestore.rules):
//   refunds/{refundId}                      one record per refund obligation
//   refunds/{refundId}/history/{autoId}     append-only audit trail
//   refund_gateway_ids/{gateway}__{id}      uniqueness guard: one gateway refund
//                                           ID can belong to exactly one record
//
// Order documents get two ADDITIVE denormalised fields, written in the same
// transaction as every refund change so they cannot drift:
//   refundSummary { requested, pending, refunded, failed }   (rupees)
//   paymentStatus is derived from it (see derivePaymentStatus)
//
// The refund records themselves (not the summary) are the source of truth: every
// transaction re-reads them, so the summary is only a display cache.
// =============================================================================

export const REFUNDS = 'refunds';
export const GATEWAY_KEYS = 'refund_gateway_ids';

export const REFUND_STATUS = Object.freeze({
  REQUESTED: 'refund_requested',
  PENDING: 'refund_pending',
  REFUNDED: 'refunded',
  FAILED: 'refund_failed',
});
export const REFUND_STATUSES = Object.values(REFUND_STATUS);

/**
 *   refund_requested ──▶ refund_pending ──▶ refunded   (terminal)
 *         │                    │
 *         └──────▶ refund_failed ◀──────┘
 *                       │
 *                       └──▶ refund_requested   (admin re-opens it)
 *
 * `refunded` can only be reached from `refund_pending`, and only with a gateway
 * refund ID, a processing date and an explicit "I checked the gateway
 * dashboard" confirmation — submitting a request never completes a refund.
 */
export const REFUND_TRANSITIONS = Object.freeze({
  refund_requested: ['refund_pending', 'refund_failed'],
  refund_pending: ['refunded', 'refund_failed'],
  refund_failed: ['refund_requested'],
  refunded: [],
});
export const canTransition = (from, to) => REFUND_TRANSITIONS[from]?.includes(to) === true;

export const REFUND_GATEWAYS = ['cashfree', 'razorpay'];
export const REFUND_SOURCES = ['cancellation', 'stock_conflict', 'late_payment', 'admin'];

// Gateway refund IDs are typed in by an admin and become Firestore document IDs.
export const GATEWAY_REFUND_ID_RE = /^[A-Za-z0-9_-]{3,64}$/;

/** An error the API layer can turn straight into an HTTP response. */
export class RefundError extends Error {
  constructor(code, message, status = 409, extra = {}) {
    super(message);
    this.code = code;
    this.status = status;
    this.extra = extra;
  }
}

// ---- money: always compared in paise (integers) so 0.1 + 0.2 never bites ----
export const toPaise = (rupees) => Math.round(Number(rupees) * 100);
const toRupees = (paise) => paise / 100;

/** Positive amount with at most 2 decimal places. */
export function isValidRefundAmount(amount) {
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) return false;
  return Math.abs(amount * 100 - Math.round(amount * 100)) < 1e-6;
}

// ---- which gateway / payment does an order belong to? -----------------------
export function gatewayOf(order) {
  if (REFUND_GATEWAYS.includes(order.paymentGateway)) return order.paymentGateway;
  if (order.paymentMethod === 'cashfree' || order.cashfreePaymentId || order.cashfreeOrderId) return 'cashfree';
  // Historical orders paid before Razorpay was retired.
  if (order.paymentMethod === 'razorpay' || order.razorpayPaymentId) return 'razorpay';
  return null;
}

export function paymentIdOf(order, gateway) {
  const id = gateway === 'razorpay' ? order.razorpayPaymentId : order.cashfreePaymentId;
  return id ? String(id) : null;
}

// Payment statuses that mean "the customer's money reached the gateway".
const MONEY_RECEIVED_STATUSES = [
  'paid', 'paid_refund_failed', // 'paid_refund_failed' = legacy flag from the old automatic-refund code
  'refund_requested', 'refund_pending', 'refund_failed', 'partially_refunded', 'refunded',
];
export const moneyReceived = (order) => order.paymentMethod !== 'cod' && MONEY_RECEIVED_STATUSES.includes(order.paymentStatus);

// ---- summaries ---------------------------------------------------------------
const BUCKET = {
  refund_requested: 'requested',
  refund_pending: 'pending',
  refunded: 'refunded',
  refund_failed: 'failed',
};

/** Sums a list of refund records (paise per bucket). */
export function summarize(order, refundDatas) {
  const sum = { requested: 0, pending: 0, refunded: 0, failed: 0 };
  for (const r of refundDatas) {
    const bucket = BUCKET[r.status];
    if (bucket) sum[bucket] += toPaise(r.amount);
  }
  // Orders refunded by the OLD automatic code have no refund records, only
  // paymentStatus 'refunded'. They were refunded in full: nothing remains.
  if (refundDatas.length === 0 && order.paymentStatus === 'refunded' && order.refundSummary == null) {
    sum.refunded = toPaise(order.total);
  }
  return sum;
}

/** Failed refunds do NOT hold back money; requested/pending/refunded do. */
export const reservedPaise = (s) => s.requested + s.pending + s.refunded;
export const remainingRefundablePaise = (order, s) => Math.max(0, toPaise(order.total) - reservedPaise(s));

/** Keeps the order's paymentStatus consistent with its refund records. */
export function derivePaymentStatus(order, s) {
  const total = toPaise(order.total);
  if (total > 0 && s.refunded >= total) return 'refunded';
  if (s.pending > 0) return 'refund_pending';
  if (s.requested > 0) return 'refund_requested';
  if (s.failed > 0) return 'refund_failed';
  if (s.refunded > 0) return 'partially_refunded';
  return order.paymentStatus;
}

function summaryPatch(order, s) {
  return {
    refundSummary: {
      requested: toRupees(s.requested),
      pending: toRupees(s.pending),
      refunded: toRupees(s.refunded),
      failed: toRupees(s.failed),
    },
    paymentStatus: derivePaymentStatus(order, s),
    refundUpdatedAt: admin.firestore.FieldValue.serverTimestamp(),
  };
}

// ---- ids -----------------------------------------------------------------------
/** ONE system-raised obligation per order (cancellation / conflict / late payment). */
export const systemRefundId = (orderDocId) => `sys_${orderDocId}`;
export const adminRefundId = (requestKey) => `adm_${requestKey}`;
export const gatewayKeyId = (gateway, gatewayRefundId) => `${gateway}__${gatewayRefundId}`;

// ---- history ---------------------------------------------------------------------
/** Actor stored on every history row. Customers are recorded by uid only (no PII). */
export function actorOf({ role, uid = null, email = null }) {
  return { role, uid, email: role === 'admin' ? email : null };
}

function historyEntry({ action, fromStatus = null, toStatus = null, actor, note = null, changes = null }) {
  return {
    at: admin.firestore.FieldValue.serverTimestamp(),
    action, fromStatus, toStatus, actor, note, changes,
  };
}

// ---- transaction helpers -----------------------------------------------------------
// Firestore requires every read before any write, so these come in two halves:
//   readRefundContext()   — READ phase
//   plan…()/apply…()      — WRITE phase (only schedules tx writes)

/** READ phase: every refund record belonging to an order. */
export async function readRefundContext(tx, db, orderDocId) {
  const snap = await tx.get(db.collection(REFUNDS).where('orderDocId', '==', orderDocId));
  return { docs: snap.docs.map((d) => ({ id: d.id, ref: d.ref, data: d.data() })) };
}

function newRefundDoc({ order, orderDocId, gateway, paymentId, amountPaise, reason, source, actor }) {
  const FV = admin.firestore.FieldValue;
  return {
    orderDocId,
    orderId: order.orderId || null,
    gateway,
    originalPaymentId: paymentId,
    amount: toRupees(amountPaise),
    currency: 'INR',
    status: REFUND_STATUS.REQUESTED,
    reason,
    source,
    gatewayRefundId: null,
    processedAt: null,
    failureReason: null,
    requestedBy: { uid: actor.uid, role: actor.role },
    requestedAt: FV.serverTimestamp(),
    updatedAt: FV.serverTimestamp(),
  };
}

/**
 * WRITE phase. Records the (single) refund obligation the system raises for an
 * order: the full amount still refundable, as `refund_requested`.
 *
 *   - already recorded for this order       -> no-op (this is the duplicate guard:
 *                                              the record's ID is deterministic)
 *   - payment never received (COD, unpaid)  -> no-op, nothing is owed
 *   - everything already refunded/reserved  -> no-op
 *   - money received but gateway unknown    -> throws REFUND_GATEWAY_UNKNOWN so the
 *                                              caller aborts instead of silently
 *                                              dropping the obligation
 *
 * `paymentConfirmed` is for callers that KNOW the money arrived although the
 * order document does not say so yet (stock conflict / late payment).
 *
 * Returns { created, refundId?, amount?, orderPatch } — merge `orderPatch` into
 * the caller's own update of the order document.
 */
export function planSystemObligation(tx, db, { orderRef, order, ctx, source, reason, actor, gateway, paymentId, paymentConfirmed = false }) {
  const refundId = systemRefundId(orderRef.id);
  const existing = ctx.docs.find((d) => d.id === refundId);
  if (existing) return { created: false, refundId, existing: existing.data, orderPatch: {} };
  if (!paymentConfirmed && !moneyReceived(order)) return { created: false, orderPatch: {} };

  const resolvedGateway = gateway || gatewayOf(order);
  if (!resolvedGateway) throw new RefundError('REFUND_GATEWAY_UNKNOWN', 'This paid order has no recognisable payment gateway; it needs manual review.', 409);

  const summary = summarize(order, ctx.docs.map((d) => d.data));
  const amountPaise = remainingRefundablePaise(order, summary);
  if (amountPaise <= 0) return { created: false, orderPatch: {} };

  const refundRef = db.collection(REFUNDS).doc(refundId);
  tx.set(refundRef, newRefundDoc({
    order, orderDocId: orderRef.id, gateway: resolvedGateway,
    paymentId: paymentId ?? paymentIdOf(order, resolvedGateway),
    amountPaise, reason, source, actor,
  }));
  tx.set(refundRef.collection('history').doc(), historyEntry({
    action: 'created', toStatus: REFUND_STATUS.REQUESTED, actor, note: reason,
    changes: { amount: toRupees(amountPaise), gateway: resolvedGateway, source },
  }));
  const next = { ...summary, requested: summary.requested + amountPaise };
  return { created: true, refundId, amount: toRupees(amountPaise), orderPatch: summaryPatch(order, next) };
}

// ---- admin: record a manual refund ---------------------------------------------------
/**
 * Admin records a refund obligation (typically a partial refund, or a refund for
 * a historical/legacy order that has none yet). Starts as `refund_requested`.
 * `requestKey` makes a double-submit idempotent.
 */
export async function recordManualRefund(db, { internalOrderId, amount, reason, requestKey, actor }) {
  const orderRef = db.collection('orders').doc(internalOrderId);
  const refundRef = db.collection(REFUNDS).doc(adminRefundId(requestKey));
  const amountPaise = toPaise(amount);

  return db.runTransaction(async (tx) => {
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists) throw new RefundError('ORDER_NOT_FOUND', 'Order not found.', 404);
    const refundSnap = await tx.get(refundRef);
    const ctx = await readRefundContext(tx, db, orderRef.id);
    const order = orderSnap.data();

    if (refundSnap.exists) {
      // Same request replayed: idempotent. Same key, different content: refuse.
      const prior = refundSnap.data();
      if (prior.orderDocId === orderRef.id && toPaise(prior.amount) === amountPaise) {
        return { created: false, refundId: refundRef.id, status: prior.status, paymentStatus: order.paymentStatus };
      }
      throw new RefundError('REQUEST_KEY_CONFLICT', 'This request identifier was already used for a different refund.', 409);
    }

    if (!moneyReceived(order)) {
      throw new RefundError('NOT_PAID', 'This order has no online payment to refund (unpaid or Cash on Delivery).', 409);
    }
    const gateway = gatewayOf(order);
    if (!gateway) throw new RefundError('REFUND_GATEWAY_UNKNOWN', 'This order has no recognisable payment gateway.', 409);

    const summary = summarize(order, ctx.docs.map((d) => d.data));
    const remaining = remainingRefundablePaise(order, summary);
    if (amountPaise > remaining) {
      throw new RefundError(
        'AMOUNT_EXCEEDS',
        `Refund amount exceeds the remaining refundable amount (₹${toRupees(remaining).toFixed(2)}).`,
        409,
        { remaining: toRupees(remaining) },
      );
    }
    // Belt and braces on top of requestKey: an identical OPEN record on the same
    // order is almost certainly the same refund entered twice.
    const duplicateOpen = ctx.docs.some((d) => (d.data.status === REFUND_STATUS.REQUESTED || d.data.status === REFUND_STATUS.PENDING)
      && toPaise(d.data.amount) === amountPaise);
    if (duplicateOpen) {
      throw new RefundError('DUPLICATE_REFUND', 'An open refund for the same amount already exists on this order.', 409);
    }

    tx.set(refundRef, newRefundDoc({
      order, orderDocId: orderRef.id, gateway, paymentId: paymentIdOf(order, gateway),
      amountPaise, reason, source: 'admin', actor,
    }));
    tx.set(refundRef.collection('history').doc(), historyEntry({
      action: 'created', toStatus: REFUND_STATUS.REQUESTED, actor, note: reason,
      changes: { amount: toRupees(amountPaise), gateway, source: 'admin' },
    }));
    const next = { ...summary, requested: summary.requested + amountPaise };
    const patch = summaryPatch(order, next);
    tx.update(orderRef, patch);
    return { created: true, refundId: refundRef.id, status: REFUND_STATUS.REQUESTED, paymentStatus: patch.paymentStatus };
  });
}

// ---- admin: update a refund's status ---------------------------------------------------
/**
 * Moves a refund along REFUND_TRANSITIONS after the admin has checked the
 * gateway dashboard. Every rule is enforced here, inside the transaction.
 */
export async function updateRefundStatus(db, {
  refundId, toStatus, gatewayRefundId = null, processedAt = null, gatewayConfirmed = false,
  failureReason = null, note = null, expectedStatus = null, actor,
}) {
  const refundRef = db.collection(REFUNDS).doc(refundId);

  return db.runTransaction(async (tx) => {
    const refundSnap = await tx.get(refundRef);
    if (!refundSnap.exists) throw new RefundError('REFUND_NOT_FOUND', 'Refund not found.', 404);
    const refund = refundSnap.data();
    const orderRef = db.collection('orders').doc(refund.orderDocId);
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists) throw new RefundError('ORDER_NOT_FOUND', 'The order for this refund no longer exists.', 404);
    const order = orderSnap.data();
    const ctx = await readRefundContext(tx, db, orderRef.id);

    const from = refund.status;
    if (expectedStatus && expectedStatus !== from) {
      throw new RefundError('STALE_STATUS', `This refund is now "${from}" — refresh and try again.`, 409);
    }
    if (!canTransition(from, toStatus)) {
      throw new RefundError('INVALID_TRANSITION', `A refund cannot move from "${from}" to "${toStatus}".`, 409);
    }

    // The gateway refund ID kept on the record after this update.
    const nextGatewayRefundId = gatewayRefundId ?? refund.gatewayRefundId ?? null;
    let nextProcessedAt = refund.processedAt ?? null;

    if (toStatus === REFUND_STATUS.REFUNDED) {
      if (!nextGatewayRefundId) {
        throw new RefundError('MISSING_GATEWAY_REFUND_ID', 'Enter the gateway refund ID before marking a refund as refunded.', 400);
      }
      if (gatewayConfirmed !== true) {
        throw new RefundError('CONFIRMATION_REQUIRED', 'Confirm that you checked the gateway dashboard and the refund was actually processed.', 400);
      }
      if (!processedAt) {
        throw new RefundError('MISSING_PROCESSED_DATE', 'Enter the date the gateway processed the refund.', 400);
      }
      nextProcessedAt = processedAt;
    }
    if (toStatus === REFUND_STATUS.FAILED && !failureReason) {
      throw new RefundError('FAILURE_REASON_REQUIRED', 'Enter why the refund failed.', 400);
    }

    // Re-opening a failed refund puts its money back on hold: it must still fit.
    const summary = summarize(order, ctx.docs.map((d) => d.data));
    if (toStatus === REFUND_STATUS.REQUESTED) {
      const remaining = remainingRefundablePaise(order, summary);
      if (toPaise(refund.amount) > remaining) {
        throw new RefundError(
          'AMOUNT_EXCEEDS',
          `Re-opening would exceed the remaining refundable amount (₹${toRupees(remaining).toFixed(2)}).`,
          409,
          { remaining: toRupees(remaining) },
        );
      }
    }

    // One gateway refund ID can only ever belong to one record.
    let newKeyRef = null;
    let oldKeyRef = null;
    if (nextGatewayRefundId) {
      newKeyRef = db.collection(GATEWAY_KEYS).doc(gatewayKeyId(refund.gateway, nextGatewayRefundId));
      const keySnap = await tx.get(newKeyRef);
      if (keySnap.exists && keySnap.data().refundId !== refundId) {
        throw new RefundError('DUPLICATE_GATEWAY_REFUND_ID', 'That gateway refund ID is already recorded against another refund.', 409);
      }
      if (refund.gatewayRefundId && refund.gatewayRefundId !== nextGatewayRefundId) {
        oldKeyRef = db.collection(GATEWAY_KEYS).doc(gatewayKeyId(refund.gateway, refund.gatewayRefundId));
      }
    }

    // ---- WRITES ----
    const FV = admin.firestore.FieldValue;
    const update = {
      status: toStatus,
      gatewayRefundId: nextGatewayRefundId,
      processedAt: nextProcessedAt,
      failureReason: toStatus === REFUND_STATUS.FAILED ? failureReason : (toStatus === REFUND_STATUS.REQUESTED ? null : refund.failureReason ?? null),
      updatedAt: FV.serverTimestamp(),
      updatedBy: { uid: actor.uid, role: actor.role },
    };
    tx.update(refundRef, update);
    if (oldKeyRef) tx.delete(oldKeyRef);
    if (newKeyRef) tx.set(newKeyRef, { refundId, gateway: refund.gateway, createdAt: FV.serverTimestamp() });

    const changes = {};
    if ((refund.gatewayRefundId ?? null) !== nextGatewayRefundId) changes.gatewayRefundId = { from: refund.gatewayRefundId ?? null, to: nextGatewayRefundId };
    if (toStatus === REFUND_STATUS.REFUNDED) changes.processedAt = nextProcessedAt.toMillis();
    if (toStatus === REFUND_STATUS.FAILED) changes.failureReason = failureReason;
    tx.set(refundRef.collection('history').doc(), historyEntry({
      action: 'status_changed', fromStatus: from, toStatus, actor, note, changes: Object.keys(changes).length ? changes : null,
    }));

    // Re-derive the order's refund summary from the records as they will stand.
    const nextDatas = ctx.docs.map((d) => (d.id === refundId ? { ...d.data, status: toStatus } : d.data));
    const nextSummary = summarize(order, nextDatas);
    const orderPatch = summaryPatch(order, nextSummary);
    // An order that was only ever held open for its refund (payment conflict —
    // stock never taken) closes itself once the money is confirmed back.
    // NO stock is restored: it was never taken.
    if (toStatus === REFUND_STATUS.REFUNDED
        && order.status === 'stock_conflict_needs_refund'
        && orderPatch.paymentStatus === 'refunded') {
      orderPatch.status = 'cancelled';
      orderPatch.cancelledAt = FV.serverTimestamp();
    }
    tx.update(orderRef, orderPatch);

    return { refundId, status: toStatus, paymentStatus: orderPatch.paymentStatus, orderStatus: orderPatch.status || order.status };
  });
}
