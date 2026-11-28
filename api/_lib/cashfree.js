import crypto from 'crypto';

// Cashfree Payment Gateway helpers (REST, no SDK dependency).
// Docs: https://www.cashfree.com/docs/api-reference/payments/latest/orders/create
//
// Env:
//   CASHFREE_APP_ID / CASHFREE_SECRET_KEY   server only
//   CASHFREE_ENV                            'sandbox' (default) | 'production'
//   CASHFREE_API_VERSION                    optional, default 2025-01-01
//   APP_BASE_URL                            optional, public https origin used for notify_url

export const cashfreeConfigured = () => Boolean(process.env.CASHFREE_APP_ID && process.env.CASHFREE_SECRET_KEY);
export const cashfreeMode = () => (process.env.CASHFREE_ENV === 'production' ? 'production' : 'sandbox');
const CASHFREE_TIMEOUT_MS = 10_000;
const baseUrl = () => (cashfreeMode() === 'production' ? 'https://api.cashfree.com/pg' : 'https://sandbox.cashfree.com/pg');

async function cfFetch(path, { method = 'GET', body } = {}) {
  const res = await fetch(`${baseUrl()}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'x-client-id': process.env.CASHFREE_APP_ID,
      'x-client-secret': process.env.CASHFREE_SECRET_KEY,
      'x-api-version': process.env.CASHFREE_API_VERSION || '2025-01-01',
    },
    body: body ? JSON.stringify(body) : undefined,
    // Never let a hung gateway call hold a serverless function open.
    signal: AbortSignal.timeout(CASHFREE_TIMEOUT_MS),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(`Cashfree ${method} ${path} failed: ${res.status} ${data?.message || ''}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

export const createCashfreeOrder = ({ orderId, amount, customer, notifyUrl, expiryMinutes = 30 }) =>
  cfFetch('/orders', {
    method: 'POST',
    body: {
      order_id: orderId,
      order_amount: amount,
      order_currency: 'INR',
      customer_details: {
        customer_id: customer.id,
        customer_name: customer.name,
        customer_email: customer.email,
        customer_phone: customer.phone,
      },
      order_meta: notifyUrl ? { notify_url: notifyUrl } : {},
      order_expiry_time: new Date(Date.now() + expiryMinutes * 60_000).toISOString(),
    },
  });

export const fetchCashfreePayments = (orderId) => cfFetch(`/orders/${encodeURIComponent(orderId)}/payments`);

// Read-only: used by create-order.js to recover an order that may already exist
// at Cashfree after an uncertain create response (timeout / 5xx). Cashfree
// de-duplicates order creation by order_id, so we re-use our own id and ask.
// Returns null when Cashfree says the order does not exist (404).
export const fetchCashfreeOrder = async (orderId) => {
  try {
    return await cfFetch(`/orders/${encodeURIComponent(orderId)}`);
  } catch (err) {
    if (err.status === 404) return null;
    throw err;
  }
};

// NOTE: there is intentionally NO refund helper here. Refunds are processed by
// the administrator in the payment gateway's own dashboard and only *recorded*
// by the application (see api/_lib/refunds.js and api/admin-refunds.js).

/**
 * Cashfree signs `timestamp + rawBody` with the PG secret key (HMAC-SHA256,
 * base64). `rawBody` may be a Buffer (preferred: the exact bytes received) or
 * a string. Timing-safe compare; false on any malformed input.
 */
export function verifyCashfreeSignature(rawBody, timestamp, signature) {
  if (!process.env.CASHFREE_SECRET_KEY || !timestamp || typeof signature !== 'string') return false;
  const expected = crypto.createHmac('sha256', process.env.CASHFREE_SECRET_KEY).update(String(timestamp)).update(rawBody).digest('base64');
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Webhook freshness. Cashfree's `x-webhook-timestamp` is Unix time in
 * milliseconds (a 10-digit seconds value is tolerated).
 *   'invalid' -> not a plausible timestamp, or dated in the future (> 5 min skew)
 *   'stale'   -> older than the tolerance window (default 15 min, override with
 *                CASHFREE_WEBHOOK_TOLERANCE_SECONDS). Not rejected outright —
 *                legitimate retries can be old — but the caller must confirm
 *                the payment with Cashfree's API instead of trusting the body.
 *   'fresh'   -> inside the window.
 */
export function classifyWebhookTimestamp(timestamp, nowMs = Date.now()) {
  const raw = String(timestamp ?? '').trim();
  if (!/^\d{10,13}$/.test(raw)) return 'invalid';
  const ms = raw.length <= 10 ? Number(raw) * 1000 : Number(raw);
  const tolerance = Math.max(30, Number(process.env.CASHFREE_WEBHOOK_TOLERANCE_SECONDS) || 900) * 1000;
  if (ms > nowMs + 5 * 60_000) return 'invalid';
  return nowMs - ms > tolerance ? 'stale' : 'fresh';
}

/**
 * Collapses an order's payment attempts into ONE outcome:
 *   success -> a SUCCESS attempt exists (returned as `payment`)
 *   pending -> no success, but an attempt is still PENDING
 *   failed  -> attempts exist, none success/pending (FAILED / USER_DROPPED / CANCELLED / VOID...)
 *   none    -> customer hasn't attempted payment yet
 */
export function summarizeCashfreePayments(payments) {
  const list = Array.isArray(payments) ? payments : [];
  const success = list.find((p) => p.payment_status === 'SUCCESS');
  if (success) return { state: 'success', payment: success };
  if (list.some((p) => p.payment_status === 'PENDING')) return { state: 'pending' };
  if (list.length > 0) return { state: 'failed' };
  return { state: 'none' };
}

// Amounts come back as numbers (rupees). Compare in paise to avoid float drift.
// The currency must be present AND INR: a missing currency is not assumed.
export const amountMatches = (payment, orderTotal) =>
  Math.round(Number(payment.payment_amount) * 100) === Math.round(Number(orderTotal) * 100)
  && payment.payment_currency === 'INR';
