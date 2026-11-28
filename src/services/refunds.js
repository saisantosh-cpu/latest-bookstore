import { auth } from '../firebase/config';

// Admin-only calls to /api/admin-refunds. This only RECORDS refund activity;
// the money itself is refunded by the admin in the Cashfree / Razorpay
// dashboard. The server re-validates everything — nothing here is a control.
async function refundApi(payload) {
  const headers = { 'Content-Type': 'application/json' };
  if (auth?.currentUser) headers.Authorization = `Bearer ${await auth.currentUser.getIdToken()}`;
  const res = await fetch('/api/admin-refunds', { method: 'POST', headers, body: JSON.stringify(payload) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || 'Could not save the refund change.');
    err.code = data.code;
    throw err;
  }
  return data;
}

export const recordManualRefund = ({ internalOrderId, amount, reason, requestKey }) =>
  refundApi({ action: 'record', internalOrderId, amount, reason, requestKey });

export const updateRefundStatus = ({ refundId, toStatus, ...rest }) =>
  refundApi({ action: 'update_status', refundId, toStatus, ...rest });
