import { getAdminDb } from './_lib/firebaseAdmin.js';
import { getVerifiedUser } from './_lib/verifyUser.js';
import { rateLimit } from './_lib/rateLimit.js';
import { verifyAccessToken } from './_lib/orderSecurity.js';
import { parseJsonBody, ORDER_ID_RE, normalizePhone, hasControlChars } from './_lib/validate.js';

export default async function handler(req, res) {
  // POST only. The email/phone/token that identify an order are personal
  // data; on a GET they would sit in the URL (browser history, proxy and
  // server logs, Referer headers). The site has always called this with POST.
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // A signed-in caller (see the uid path below) gets their own account+IP
  // bucket; everyone else shares an IP-based one. This endpoint returns
  // another person's PII if it returns anything, so — like the other
  // order-touching endpoints — an unreachable rate limiter fails CLOSED
  // rather than opening the door to unthrottled guessing during an outage.
  const callingUser = await getVerifiedUser(req);
  if (!(await rateLimit(req, res, { key: 'get-order', max: 20, windowMs: 60_000, identity: callingUser?.uid, failClosed: true }))) return;

  const body = parseJsonBody(req, res, { allowed: ['orderId', 'email', 'phone', 'token'], maxBytes: 2 * 1024 });
  if (!body) return;
  const { orderId, email, phone, token } = body;
  if (typeof orderId !== 'string' || !ORDER_ID_RE.test(orderId)) {
    return res.status(400).json({ error: 'Missing or invalid order ID.' });
  }
  // Cheap upper bounds on the optional identifying fields, purely to stop
  // someone lobbing an absurdly long query string at this endpoint.
  if (email && (typeof email !== 'string' || email.length > 254 || hasControlChars(email))) {
    return res.status(400).json({ error: 'Invalid email.' });
  }
  if (phone && (typeof phone !== 'string' || phone.length > 20 || hasControlChars(phone))) {
    return res.status(400).json({ error: 'Invalid phone.' });
  }
  if (token && (typeof token !== 'string' || token.length > 100)) {
    return res.status(400).json({ error: 'Invalid access token.' });
  }
  // A guest lookup needs a second identifying factor (email, phone, or
  // access token) alongside the order ID — a bare order ID alone must
  // never be enough to look up an order, even one that turns out not to
  // exist, so this check happens BEFORE any database read.
  if (!callingUser?.uid && !email && !phone && !token) {
    return res.status(400).json({ error: 'Please provide your email or phone number along with the order ID.' });
  }
  let snap;
  try {
    const db = getAdminDb();
    snap = await db.collection('orders').where('orderId', '==', orderId).limit(1).get();
  } catch (err) {
    console.error(err.message);
    return res.status(503).json({ error: 'Server is not fully configured yet.' });
  }
  if (snap.empty) {
    return res.status(404).json({ error: 'Order not found.' });
  }

  const data = snap.docs[0].data();

  // Authorization — any ONE of these is sufficient:
  //
  // 1. Strongest: a verified Firebase ID token whose uid owns this order.
  //    Works regardless of what email/phone is on the order (e.g. the
  //    account's email changed since), and needs no second factor typed
  //    in by hand.
  const uidMatches = Boolean(callingUser?.uid) && data.uid === callingUser.uid;

  // 2. For guest (no-uid) orders: the random access token handed to the
  //    browser once, right after checkout (see create-order.js). Only its
  //    hash is ever stored, so this is a constant-time hash comparison,
  //    never a raw-value comparison.
  const tokenMatches = !data.uid && typeof token === 'string' && verifyAccessToken(token, data.accessTokenHash);

  // 3. Backward-compatible fallback so existing invoice links / the "look
  //    up my order" form keep working: the email or phone used on the
  //    order. Weaker on its own (a 2nd factor an attacker might also know)
  //    but paired with the rate limit above and the much higher-entropy
  //    order ID (see orderSecurity.js) this is no longer practically
  //    brute-forceable.
  const emailMatches = Boolean(email) && data.email?.toLowerCase() === String(email).toLowerCase();
  // Both sides must contain real digits: a non-numeric phone normalizes to
  // '' and '' === '' would otherwise "match" any order stored that way.
  const givenPhone = normalizePhone(phone);
  const phoneMatches = givenPhone.length >= 7 && Boolean(data.phoneNormalized) && data.phoneNormalized === givenPhone;

  if (!uidMatches && !tokenMatches && !emailMatches && !phoneMatches) {
    return res.status(404).json({ error: 'Order not found.' });
  }

  // Only return what an invoice/confirmation page needs — never leak the
  // raw uid, idempotencyKey, accessTokenHash, or internal gateway
  // identifiers.
  return res.status(200).json({
    orderId: data.orderId,
    invoiceNumber: data.invoiceNumber || null,
    name: data.name,
    email: data.email,
    phone: data.phone,
    address: data.address,
    city: data.city,
    zip: data.zip,
    items: data.items,
    subtotal: data.subtotal,
    discountAmount: data.discountAmount,
    couponCode: data.couponCode,
    couponGstFree: Boolean(data.couponGstFree),
    tax: data.tax,
    total: data.total,
    paymentMethod: data.paymentMethod,
    paymentStatus: data.paymentStatus || null,
    // Only the payment reference, never any other gateway identifiers
    // (order id, signature, etc.) — just enough for the invoice's
    // "Transaction ID" line. razorpayPaymentId is kept ONLY so invoices of
    // orders paid before the Razorpay gateway was retired still show it.
    transactionId: data.razorpayPaymentId || data.cashfreePaymentId || null,
    status: data.status,
    createdAt: data.createdAt ? data.createdAt.toMillis() : null,
  });
}
