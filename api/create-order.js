import crypto from 'crypto';
import { getAdminDb, admin } from './_lib/firebaseAdmin.js';
import { getVerifiedUser } from './_lib/verifyUser.js';
import { rateLimit, getClientIp } from './_lib/rateLimit.js';
import { verifyTurnstile } from './_lib/turnstile.js';
import { aggregateByBookId, readBooksInTx, assertStock, decrementStock } from './_lib/stock.js';
import { FIRST_ORDER_BLOCKING_STATUSES } from './_lib/orderStatus.js';
import {
  parseJsonBody, isPlainObject, isDocId, isIdempotencyKey, isValidEmail, isValidPhone,
  hasControlChars, COUPON_CODE_RE, SIZE_RE,
} from './_lib/validate.js';
import { generateOrderId, generateAccessToken, hashAccessToken } from './_lib/orderSecurity.js';
import { readCouponForFinalize, writeCouponRedemption } from './_lib/couponRedeem.js';
import { computeItemTax, round2 } from './_lib/tax.js';
import { getNextInvoiceNumber } from './_lib/invoiceNumber.js';
import { cashfreeConfigured, cashfreeMode, createCashfreeOrder, fetchCashfreeOrder } from './_lib/cashfree.js';
import { getCodSettings, phoneMatches, last10, istDayKey, codUsageId } from './_lib/codSettings.js';

const MAX_QTY_PER_ITEM = 20;

const isProduction = () => process.env.VERCEL_ENV === 'production' || process.env.NODE_ENV === 'production';

// Firestore doc IDs can't contain "/". The idempotencyKey is already
// length-capped below, so a straight replace is enough for a deterministic
// per-request lock document — see the `order_locks` usage further down.
const lockDocIdFor = (idempotencyKey) => idempotencyKey.replace(/\//g, '_');


// --- F-17: Cashfree order-creation idempotency ---------------------------------
// The lock document for a Cashfree checkout is CLAIMED BEFORE Cashfree is
// called, and records the ids (our orderId == Cashfree order_id, and the
// internal order document id) the attempt will use:
//
//   order_locks/{key} = { state: 'creating'|'completed'|'abandoned', owner, orderId,
//                         internalOrderId, total, leaseUntil, attempts }
//
//   * concurrent same-key requests: one claims the lock, the others wait for it
//     to complete and then return the SAME order (never a second order);
//   * the claim is a LEASE: if the claiming request dies (crash, timeout) the
//     lease expires and the next retry RESUMES with the same ids — so a lock can
//     never be stuck forever, and no second Cashfree order is ever created
//     (Cashfree de-duplicates by order_id; an "already exists"/uncertain reply
//     is reconciled by fetching the order);
//   * the internal order document has a pre-allocated id and is created
//     idempotently in one transaction together with the invoice number and the
//     lock's move to 'completed'.
// The browser contract (response shape) is unchanged.
const LOCK_LEASE_MS = 45_000;
const lockWaitMs = () => {
  const raw = process.env.CREATE_ORDER_LOCK_WAIT_MS;
  return raw !== undefined && Number.isFinite(Number(raw)) ? Number(raw) : 6_000;
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function claimCashfreeLock(db, lockRef, { owner, orderId, internalOrderId, total }) {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(lockRef);
    const now = Date.now();
    const fresh = () => ({
      state: 'creating', owner, orderId, internalOrderId, total,
      leaseUntil: now + LOCK_LEASE_MS, attempts: 1,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    if (!snap.exists) {
      tx.set(lockRef, fresh());
      return { mode: 'acquired', orderId, internalOrderId };
    }
    const d = snap.data();
    if (d.owner && d.owner !== owner) return { mode: 'owner_mismatch' };
    // Locks written before this change (and COD locks) have no `state`: they
    // only ever existed alongside a created order.
    if (d.state === 'completed' || !d.state) return { mode: 'completed' };
    if (d.state === 'creating') {
      if (Number(d.leaseUntil) > now) return { mode: 'busy' };
      tx.update(lockRef, { leaseUntil: now + LOCK_LEASE_MS, attempts: (Number(d.attempts) || 1) + 1 });
      return { mode: 'resumed', orderId: d.orderId, internalOrderId: d.internalOrderId, total: d.total };
    }
    // 'abandoned': the earlier attempt was given up on — start again with fresh ids.
    tx.set(lockRef, fresh());
    return { mode: 'acquired', orderId, internalOrderId };
  });
}

// Make the lock immediately resumable (best effort — the lease expires anyway).
const releaseLease = (lockRef) => lockRef.update({ leaseUntil: 0 }).catch(() => {});

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  let db;
  try {
    db = getAdminDb();
  } catch (err) {
    console.error(err.message);
    return res.status(503).json({ error: 'Checkout is not fully set up yet on the server. See README.md (Firebase Admin SDK setup).' });
  }

  const user = await getVerifiedUser(req); // null for guest checkout — that's allowed

  // Placing an order is the most sensitive/expensive action on the site
  // (it touches payments and stock), so it gets the tightest limit: 10
  // attempts per minute is generous for a real shopper retrying a failed
  // card, but stops a script from spamming fake orders or hammering the
  // coupon-validation logic below to brute-force codes. Bound to
  // account+IP when signed in (so one customer's retries don't share a
  // bucket with everyone else on the same IP), and fails CLOSED — an
  // unreachable rate limiter should block order creation, not wave it
  // through unthrottled.
  if (!(await rateLimit(req, res, { key: 'create-order', max: 10, windowMs: 60_000, identity: user?.uid, failClosed: true }))) return;

  // Whitelisted, size-bounded JSON object. `captchaToken` is the Cloudflare
  // Turnstile token (guest COD only) — never a client-side "isHuman" flag.
  const body = parseJsonBody(req, res, {
    allowed: ['items', 'couponCode', 'shippingInfo', 'paymentMethod', 'idempotencyKey', 'captchaToken'],
    maxBytes: 32 * 1024,
  });
  if (!body) return;
  const { items, couponCode, shippingInfo, paymentMethod, idempotencyKey, captchaToken } = body;

  // --- Basic input validation (never trust shape/types from the client) ---
  if (!isIdempotencyKey(idempotencyKey)) {
    return res.status(400).json({ error: 'Missing or invalid request identifier.' });
  }
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'Your cart is empty.' });
  }
  // Upper bound on cart size: nothing legitimate needs hundreds of distinct
  // line items, and without a cap this array directly drives how many
  // Firestore document reads/writes create-order.js does per request — an
  // easy, cheap way to inflate Firestore costs or slow the endpoint down.
  const MAX_ITEMS_PER_ORDER = 50;
  if (items.length > MAX_ITEMS_PER_ORDER) {
    return res.status(400).json({ error: 'Too many different items in one order. Please split into multiple orders.' });
  }
  for (const item of items) {
    if (!isPlainObject(item) || Object.keys(item).some((k) => !['bookId', 'quantity', 'selectedSize'].includes(k))) {
      return res.status(400).json({ error: 'Invalid item in cart.' });
    }
    if (!isDocId(item.bookId)) {
      return res.status(400).json({ error: 'Invalid item in cart.' });
    }
    if (!Number.isInteger(item.quantity) || item.quantity <= 0 || item.quantity > MAX_QTY_PER_ITEM) {
      return res.status(400).json({ error: 'Invalid quantity in cart.' });
    }
    if (item.selectedSize !== undefined && item.selectedSize !== null
        && (typeof item.selectedSize !== 'string' || (item.selectedSize !== '' && !SIZE_RE.test(item.selectedSize)))) {
      return res.status(400).json({ error: 'Invalid size in cart.' });
    }
  }
  if (!isPlainObject(shippingInfo)) {
    return res.status(400).json({ error: 'Missing shipping details.' });
  }
  const requiredShipping = ['name', 'email', 'phone', 'address', 'city', 'zip'];
  if (Object.keys(shippingInfo).some((k) => !requiredShipping.includes(k))) {
    return res.status(400).json({ error: 'Unexpected field in shipping details.' });
  }
  for (const field of requiredShipping) {
    if (!shippingInfo[field] || typeof shippingInfo[field] !== 'string' || !shippingInfo[field].trim()) {
      return res.status(400).json({ error: `Missing ${field} in shipping details.` });
    }
    if (hasControlChars(shippingInfo[field])) {
      return res.status(400).json({ error: `Invalid characters in ${field}.` });
    }
  }
  // Sensible upper bounds so nobody can hand the server (and every
  // downstream consumer — Firestore documents, the confirmation email,
  // the admin dashboard, printed invoices) a multi-megabyte "name" or
  // "address". Generous enough for any real address, tight enough to stop
  // abuse.
  const SHIPPING_FIELD_MAX_LENGTHS = { name: 120, email: 254, phone: 20, address: 300, city: 100, zip: 10 };
  for (const [field, maxLength] of Object.entries(SHIPPING_FIELD_MAX_LENGTHS)) {
    if (shippingInfo[field].trim().length > maxLength) {
      return res.status(400).json({ error: `${field} is too long.` });
    }
  }
  if (!/^\d{6}$/.test(shippingInfo.zip.trim())) {
    return res.status(400).json({ error: 'PIN code must be exactly 6 digits.' });
  }
  // Strict on purpose: a guest's email is used as a Firestore document ID
  // (coupon redemptions), so "/" and reserved-ID shapes must never get here.
  if (!isValidEmail(shippingInfo.email.trim())) {
    return res.status(400).json({ error: 'Please enter a valid email address.' });
  }
  if (!isValidPhone(shippingInfo.phone.trim())) {
    return res.status(400).json({ error: 'Please enter a valid phone number (10–15 digits).' });
  }
  if (!['cashfree', 'cod'].includes(paymentMethod)) {
    return res.status(400).json({ error: 'Invalid payment method.' });
  }
  if (couponCode !== undefined && couponCode !== null) {
    if (typeof couponCode !== 'string' || couponCode.trim().length > 40
        || (couponCode.trim() !== '' && !COUPON_CODE_RE.test(couponCode.trim().toUpperCase()))) {
      return res.status(400).json({ error: 'Invalid coupon code.' });
    }
  }

  // --- Idempotency: a duplicate submit (double-click, refresh, retry)
  // returns the SAME order instead of creating a second one — but ONLY to
  // the same requester who created it. An idempotencyKey is a client-
  // generated random UUID, effectively unguessable, but defense-in-depth
  // says we still shouldn't blindly hand back order details (total,
  // internalOrderId, payment session) to whoever happens to present a
  // given key. The owning identity is the signed-in uid, or — for a guest
  // checkout, which has no uid — the shipping email on THIS request.
  const requestIdentityEmail = shippingInfo.email.trim().toLowerCase();
  const existing = await db.collection('orders').where('idempotencyKey', '==', idempotencyKey).limit(1).get();
  if (!existing.empty) {
    const doc = existing.docs[0];
    const data = doc.data();
    const ownerMatches = user?.uid
      ? data.uid === user.uid
      : (!data.uid && data.shippingEmail === requestIdentityEmail);
    if (!ownerMatches) {
      console.warn('create-order: idempotencyKey reused by a different identity — rejecting.');
      return res.status(409).json({ error: 'Could not process this request. Please start checkout again.' });
    }
    return res.status(200).json({
      internalOrderId: doc.id,
      orderId: data.orderId,
      status: data.status,
      total: data.total,
      ...(data.paymentMethod === 'cashfree' && data.status === 'pending_payment' ? {
        cashfreePaymentSessionId: data.cashfreePaymentSessionId || null,
        cashfreeMode: cashfreeMode(),
      } : {}),
      // No accessToken here: only the raw token from the ORIGINAL response
      // is usable (only its hash is ever stored — see orderSecurity.js), so
      // a retry after that first response was lost can't recover it. The
      // guest still has the email/phone fallback in /api/get-order.
    });
  }

  // --- Cash-on-Delivery policy (admin-controlled: settings/cod). COD has no
  // payment step, so these rules are what stop fake/abusive orders:
  //  * COD can be switched off entirely;
  //  * phone OTP: the caller must be signed in AND their Firebase-verified
  //    phone number (a claim inside the ID token, set by Firebase Phone Auth
  //    — it cannot be forged from the browser) must match the order's phone;
  //  * a max order value and a per-day order cap are enforced below (value
  //    after the total is known, the daily cap inside the order transaction).
  // Online payments are unaffected. ---
  let codSettings = null;
  if (paymentMethod === 'cod') {
    codSettings = await getCodSettings(db);
    if (!codSettings.enabled) {
      return res.status(403).json({ error: 'Cash on Delivery is not available right now. Please pay online.' });
    }
    if (codSettings.requirePhoneOtp) {
      if (!user) {
        return res.status(401).json({
          code: 'PHONE_VERIFICATION_REQUIRED',
          error: 'Please sign in and verify your phone number to use Cash on Delivery, or pay online.',
        });
      }
      if (!phoneMatches(user.phone, shippingInfo.phone)) {
        return res.status(403).json({
          code: 'PHONE_VERIFICATION_REQUIRED',
          error: 'Please verify the phone number on this order (OTP) to use Cash on Delivery.',
        });
      }
    }
  }

  // --- Anti-abuse for GUEST Cash-on-Delivery. COD has no payment step, so a
  // script could otherwise place thousands of fake confirmed orders (each
  // consuming stock and an invoice number). Guests must present a Cloudflare
  // Turnstile token, which is verified HERE, server-side, with a secret key;
  // a client-side boolean would prove nothing. Signed-in customers and online
  // payments (which need a real payment) are not affected. This sits AFTER
  // the idempotency lookup above so a legitimate retry of an order that was
  // already created never needs a second (single-use) token.
  if (!user && paymentMethod === 'cod') {
    const human = await verifyTurnstile(captchaToken, getClientIp(req));
    if (!human.ok) {
      if (human.reason === 'not_configured' || human.reason === 'unavailable') {
        console.error(`create-order: guest COD blocked — Turnstile ${human.reason}`);
        return res.status(503).json({ error: 'Guest Cash on Delivery is temporarily unavailable. Please sign in or pay online.' });
      }
      return res.status(human.reason === 'missing' ? 400 : 403).json({
        error: 'We could not verify that you are human. Please refresh the page and try again.',
      });
    }
    // Backstop on top of the captcha: cap guest COD orders per IP per hour.
    // Runs after verification so failed-captcha traffic can't burn a real
    // shopper's quota on a shared IP.
    if (!(await rateLimit(req, res, { key: 'create-order-guest-cod', max: 6, windowMs: 60 * 60_000, failClosed: true }))) return;
  }

  // --- Fetch real book data server-side. Client-supplied price/title are
  // never trusted — only bookId and quantity are used from the request. ---
  // The same book can appear on several cart lines (different sizes) but has
  // ONE shared stock number, so read each distinct book once and check the
  // AGGREGATED quantity per book.
  const uniqueBookIds = [...new Set(items.map((i) => i.bookId))];
  const bookSnaps = await db.getAll(...uniqueBookIds.map((id) => db.collection('store_books').doc(id)));
  const snapById = new Map(bookSnaps.map((snap) => [snap.id, snap]));

  const orderItems = [];
  for (const item of items) {
    const snap = snapById.get(item.bookId);
    if (!snap || !snap.exists) {
      return res.status(409).json({ error: `An item in your cart is no longer available. Please remove it and try again.` });
    }
    const book = snap.data();
    // Never total an order from a missing/garbled price (would be NaN or negative).
    if (typeof book.price !== 'number' || !Number.isFinite(book.price) || book.price < 0) {
      console.error(`create-order: book ${snap.id} has an invalid price; refusing to sell it.`);
      return res.status(409).json({ error: `An item in your cart is no longer available. Please remove it and try again.` });
    }
    // A size, if given, must be one this product actually offers. (A size is
    // optional: the listing-page quick-add puts sized products in the cart
    // without one.)
    if (item.selectedSize) {
      const offered = Array.isArray(book.sizes) ? book.sizes : [];
      if (!offered.includes(item.selectedSize)) {
        return res.status(400).json({ error: `Size "${item.selectedSize}" is not available for "${book.title}". Please remove it and add it again.` });
      }
    }
    orderItems.push({
      id: snap.id,
      title: book.title,
      price: book.price,
      quantity: item.quantity,
      selectedSize: item.selectedSize || null,
      // Per-item GST rate (%), set by the admin per product (see
      // AdminDashboard.jsx). Books default to 0%; other product types
      // (medical instruments, calculators, PPE, etc.) can carry their own
      // rate. Never trust anything the client sent for this — always the
      // book's own stored value.
      gstRate: Math.min(100, Math.max(0, Number(book.gstRate) || 0)),
    });
  }

  const requestedByBook = aggregateByBookId(orderItems);
  for (const [id, { quantity, title }] of requestedByBook) {
    const available = snapById.get(id).data().stockQuantity ?? 0;
    if (available < quantity) {
      return res.status(409).json({ error: `"${title}" only has ${available} left in stock.` });
    }
  }

  const subtotal = orderItems.reduce((sum, i) => sum + i.price * i.quantity, 0);

  // --- Server-side coupon PREVIEW. This fast-fails obviously-bad codes and
  // fixes the amount Cashfree will charge, but it is NOT the authoritative
  // check — it runs before any transaction, so two concurrent requests for
  // a limited coupon could both pass it. The AUTHORITATIVE check (fresh
  // usageLimit/perUserLimit/firstOrderOnly re-read + usage increment, all
  // inside the same transaction that finalizes the order) happens below,
  // in the COD transaction for COD orders, and in finalizeCashfree.js at
  // payment confirmation for online orders. See api/_lib/couponRedeem.js. ---
  let discountAmount = 0;
  let appliedCouponCode = null;
  let appliedCouponGstFree = false;
  const identityKey = user?.uid || requestIdentityEmail;

  if (couponCode && typeof couponCode === 'string') {
    const code = couponCode.trim().toUpperCase();
    const couponSnap = await db.collection('coupons').doc(code).get();

    if (!couponSnap.exists) {
      return res.status(400).json({ error: `Coupon "${code}" does not exist.` });
    }
    const coupon = couponSnap.data();
    const now = admin.firestore.Timestamp.now();

    if (!coupon.active) return res.status(400).json({ error: `Coupon "${code}" is no longer active.` });
    if (coupon.startDate && now.toMillis() < coupon.startDate.toMillis()) {
      return res.status(400).json({ error: `Coupon "${code}" is not active yet.` });
    }
    if (coupon.expiryDate && now.toMillis() > coupon.expiryDate.toMillis()) {
      return res.status(400).json({ error: `Coupon "${code}" has expired.` });
    }
    if (coupon.minOrderAmount && subtotal < coupon.minOrderAmount) {
      return res.status(400).json({ error: `Coupon "${code}" requires a minimum order of ₹${coupon.minOrderAmount}.` });
    }
    if (coupon.usageLimit && (coupon.usageCount || 0) >= coupon.usageLimit) {
      return res.status(400).json({ error: `Coupon "${code}" has reached its usage limit.` });
    }
    if (coupon.firstOrderOnly) {
      // "First order" means one real customer; a guest's free-text email
      // can't prove that, so this coupon needs a signed-in account.
      if (!user) {
        return res.status(401).json({ error: `Coupon "${code}" is only available to signed-in customers. Please sign in to use it.` });
      }
      const priorOrders = await db.collection('orders')
        .where('uid', '==', user.uid)
        .where('status', 'in', FIRST_ORDER_BLOCKING_STATUSES)
        .limit(1)
        .get();
      if (!priorOrders.empty) {
        return res.status(400).json({ error: `Coupon "${code}" is only valid on your first order.` });
      }
    }
    if (coupon.perUserLimit) {
      const redemptionSnap = await db.collection('coupons').doc(code).collection('redemptions').doc(identityKey).get();
      const usedCount = redemptionSnap.exists ? redemptionSnap.data().count || 0 : 0;
      if (usedCount >= coupon.perUserLimit) {
        return res.status(400).json({ error: `You've already used coupon "${code}" the maximum number of times.` });
      }
    }

    discountAmount = Math.round(subtotal * ((coupon.percent || 0) / 100));
    if (coupon.maxDiscount) discountAmount = Math.min(discountAmount, coupon.maxDiscount);
    // Belt-and-suspenders: whatever percent/maxDiscount ended up stored on
    // the coupon document, the discount this order actually gets can never
    // exceed the subtotal itself (no coupon should ever be able to push a
    // total negative) and never below zero.
    discountAmount = Math.max(0, Math.min(discountAmount, subtotal));
    appliedCouponCode = code;
    // GST-free coupon: zeroes tax on the order entirely (item prices, and
    // the discount itself, are unaffected — only the tax line becomes ₹0).
    // Separate from percent/maxDiscount — a coupon can waive tax with or
    // without also discounting the price.
    appliedCouponGstFree = Boolean(coupon.gstFree);
  }

  const discountedSubtotal = subtotal - discountAmount;
  const { items: itemsWithTax, tax } = computeItemTax(orderItems, subtotal, discountAmount, appliedCouponGstFree);
  const total = round2(discountedSubtotal + tax);

  if (paymentMethod === 'cod' && codSettings.maxOrderValue > 0 && total > codSettings.maxOrderValue) {
    return res.status(400).json({
      error: `Cash on Delivery is available only for orders up to ₹${codSettings.maxOrderValue}. Please pay online for this order.`,
    });
  }

  // --- Production safety: never silently complete a "free" order because
  // payment infrastructure isn't configured. ---
  if (paymentMethod === 'cashfree' && !cashfreeConfigured() && isProduction()) {
    return res.status(503).json({ error: 'Online payment is not available right now. Please try Cash on Delivery or contact the store.' });
  }

  const orderId = generateOrderId();

  // Guest orders (no uid) get a random access token, generated here and
  // returned to the client ONCE in the response below — only its hash is
  // ever written to Firestore. /api/get-order accepts this token as a
  // second, stronger alternative to the existing email/phone lookup (see
  // orderSecurity.js for why only the hash is stored). Signed-in users
  // don't need this: their Firebase ID token already proves ownership.
  const accessToken = user?.uid ? null : generateAccessToken();
  const accessTokenHash = accessToken ? hashAccessToken(accessToken) : null;

  const orderDoc = {
    idempotencyKey,
    orderId,
    uid: user?.uid || null,
    accessTokenHash,
    name: shippingInfo.name.trim(),
    email: shippingInfo.email.trim(),
    shippingEmail: shippingInfo.email.trim().toLowerCase(),
    phone: shippingInfo.phone.trim(),
    phoneNormalized: shippingInfo.phone.replace(/\D/g, ''),
    address: shippingInfo.address.trim(),
    city: shippingInfo.city.trim(),
    zip: shippingInfo.zip.trim(),
    items: itemsWithTax,
    subtotal,
    discountAmount,
    couponCode: appliedCouponCode,
    couponGstFree: appliedCouponGstFree,
    tax,
    total,
    paymentMethod,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  };

  // --- Cash on Delivery: finalize immediately (strict stock re-check +
  // decrement + coupon usage, all in ONE atomic transaction — so a crash
  // mid-way can never leave stock decremented without the order recorded,
  // or an order confirmed without its coupon usage counted). ---
  if (paymentMethod === 'cod') {
    const lockRef = db.collection('order_locks').doc(lockDocIdFor(idempotencyKey));
    const newOrderRef = db.collection('orders').doc();
    let finalTotal = total;

    try {
      await db.runTransaction(async (tx) => {
        // --- ALL READS FIRST (Firestore transaction requirement) ---

        // Atomic duplicate-submit guard: if two requests with the same
        // idempotencyKey race each other, both may pass the earlier
        // (non-transactional) query check above, but only one can win this
        // transactional read+write — Firestore retries a transaction
        // whenever a document it read changes before it commits, so the
        // loser re-observes the lock as existing and throws below.
        const lockSnap = await tx.get(lockRef);
        if (lockSnap.exists) throw new Error('DUPLICATE_REQUEST');

        // One read per distinct book (not per cart line).
        const stockEntries = await readBooksInTx(tx, db, requestedByBook);

        // CRITICAL fix: coupon usageLimit/perUserLimit/firstOrderOnly are
        // re-verified HERE, inside this same transaction, using a fresh
        // read of the coupon/redemption docs — not the pre-transaction
        // preview above. See api/_lib/couponRedeem.js.
        const couponRedemption = appliedCouponCode
          ? await readCouponForFinalize(tx, db, {
              couponCode: appliedCouponCode,
              subtotal,
              identityKey,
              orderOwnerField: user ? 'uid' : 'shippingEmail',
              ownerValue: user ? user.uid : requestIdentityEmail,
              requireAccount: true,
            })
          : null;

        // Sequential invoice number — assigned now, at order creation
        // (not at payment confirmation), so numbers stay chronological
        // with real sales. See api/_lib/invoiceNumber.js.
        const { invoiceNumber, counterRef, nextCount, year } = await getNextInvoiceNumber(tx, db);

        // Aggregated per book: same-book lines (different sizes) are checked
        // together against the one shared stock number.
        assertStock(stockEntries);

        // Daily COD cap, per phone number AND per account (India-time day).
        // Counter documents are read here and incremented in the writes
        // below, inside this same transaction, so concurrent requests can't
        // both slip under the cap. (Reads must all happen before writes.)
        const day = istDayKey();
        const usageRefs = [db.collection('cod_usage').doc(codUsageId(day, 'phone', last10(shippingInfo.phone)))];
        if (user?.uid) usageRefs.push(db.collection('cod_usage').doc(codUsageId(day, 'acct', user.uid)));
        const usageSnaps = await Promise.all(usageRefs.map((r) => tx.get(r)));
        if (codSettings.maxOrdersPerDay > 0
            && usageSnaps.some((sn) => (sn.exists ? sn.data().count || 0 : 0) >= codSettings.maxOrdersPerDay)) {
          throw new Error('COD_DAILY_LIMIT');
        }

        // Recompute the final total from the authoritative in-transaction
        // discount (guards against the coupon having changed between the
        // preview above and this transaction).
        const finalDiscountAmount = couponRedemption ? couponRedemption.discountAmount : 0;
        const finalGstFree = couponRedemption ? couponRedemption.gstFree : false;
        const finalDiscountedSubtotal = subtotal - finalDiscountAmount;
        const { items: finalItemsWithTax, tax: finalTax } = computeItemTax(orderItems, subtotal, finalDiscountAmount, finalGstFree);
        finalTotal = round2(finalDiscountedSubtotal + finalTax);
        if (codSettings.maxOrderValue > 0 && finalTotal > codSettings.maxOrderValue) {
          throw new Error(`COD_LIMIT:Cash on Delivery is available only for orders up to ₹${codSettings.maxOrderValue}. Please pay online for this order.`);
        }

        // --- ALL WRITES ---
        // Exactly ONE write per book, using the aggregated quantity.
        decrementStock(tx, stockEntries);
        tx.set(newOrderRef, {
          ...orderDoc,
          items: finalItemsWithTax,
          discountAmount: finalDiscountAmount,
          couponGstFree: finalGstFree,
          tax: finalTax,
          total: finalTotal,
          invoiceNumber,
          status: 'confirmed',
          paymentStatus: 'cod_pending',
        });
        tx.set(lockRef, { createdAt: admin.firestore.FieldValue.serverTimestamp(), orderRef: newOrderRef.path });
        tx.set(counterRef, { count: nextCount, year }, { merge: true });
        if (couponRedemption) writeCouponRedemption(tx, couponRedemption);
        usageRefs.forEach((ref, i) => {
          const prev = usageSnaps[i].exists ? usageSnaps[i].data().count || 0 : 0;
          tx.set(ref, { count: prev + 1, day, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
        });
      });
    } catch (err) {
      if (err.message === 'COD_DAILY_LIMIT') {
        return res.status(429).json({ error: `You have reached the daily limit of ${codSettings.maxOrdersPerDay} Cash on Delivery orders. Please pay online or try again tomorrow.` });
      }
      if (String(err.message).startsWith('COD_LIMIT')) {
        return res.status(400).json({ error: err.message.split(':').slice(1).join(':') });
      }
      if (err.message === 'DUPLICATE_REQUEST') {
        const dupSnap = await db.collection('orders').where('idempotencyKey', '==', idempotencyKey).limit(1).get();
        if (!dupSnap.empty) {
          const d = dupSnap.docs[0].data();
          return res.status(200).json({ internalOrderId: dupSnap.docs[0].id, orderId: d.orderId, status: d.status, total: d.total, accessToken: null });
        }
        return res.status(409).json({ error: 'This order is already being processed. Please check your order history in a moment.' });
      }
      if (String(err.message).startsWith('STOCK_CONFLICT')) {
        return res.status(409).json({ error: `${err.message.split(':')[1]} sold out while you were checking out. Please remove it and try again.` });
      }
      if (String(err.message).startsWith('COUPON_CONFLICT')) {
        return res.status(400).json({ error: err.message.split(':').slice(1).join(':') });
      }
      console.error('COD order transaction failed:', err);
      return res.status(500).json({ error: 'Could not place your order. Please try again.' });
    }

    return res.status(200).json({
      internalOrderId: newOrderRef.id,
      orderId,
      status: 'confirmed',
      total: finalTotal,
      accessToken,
    });
  }

  // --- Cashfree path: create a Cashfree order bound to the server-computed
  // total, then a pending_payment order
  // (stock is NOT touched until the payment is independently confirmed in
  // verify-cashfree-payment.js / cashfree-webhook.js). The Cashfree order id
  // is our own orderId, so it is unique per order and traceable. ---
  if (paymentMethod === 'cashfree') {
    const cfLockRef = db.collection('order_locks').doc(lockDocIdFor(idempotencyKey));

    if (!cashfreeConfigured()) {
      // No demo/"free order" fallback exists: unconfigured means refused.
      return res.status(503).json({ error: 'Cashfree is not configured on the server. Set CASHFREE_APP_ID and CASHFREE_SECRET_KEY (see README.md).' });
    }

    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '');
    // In production the callback origin comes ONLY from APP_BASE_URL (a request
    // Host header is attacker-influenced); without it no per-order notify_url is
    // sent and the webhook URL configured in the Cashfree dashboard is used.
    const publicBase = process.env.APP_BASE_URL
      || (!isProduction() && host && !/^(localhost|127\.)/.test(host) ? `https://${host}` : '');
    const phoneDigits = shippingInfo.phone.replace(/\D/g, '').slice(-10);
    const owner = user?.uid ? `uid:${user.uid}` : `email:${requestIdentityEmail}`;

    // Returns the order that already exists for this key (to its owner only).
    const respondWithExisting = async () => {
      const dupSnap = await db.collection('orders').where('idempotencyKey', '==', idempotencyKey).limit(1).get();
      if (dupSnap.empty) return res.status(409).json({ error: 'This order is already being processed. Please check your order history in a moment.' });
      const d = dupSnap.docs[0].data();
      return res.status(200).json({
        internalOrderId: dupSnap.docs[0].id, orderId: d.orderId, status: d.status, total: d.total,
        ...(d.status === 'pending_payment' ? { cashfreePaymentSessionId: d.cashfreePaymentSessionId || null, cashfreeMode: cashfreeMode() } : {}),
        accessToken: null,
      });
    };

    // ---- A. claim the lock BEFORE touching Cashfree ----
    const claimArgs = { owner, orderId, internalOrderId: db.collection('orders').doc().id, total };
    let claim;
    try {
      claim = await claimCashfreeLock(db, cfLockRef, claimArgs);
      const deadline = Date.now() + lockWaitMs();
      while (claim.mode === 'busy' && Date.now() < deadline) {
        await sleep(150);
        claim = await claimCashfreeLock(db, cfLockRef, claimArgs);
      }
    } catch (err) {
      console.error('Cashfree order lock failed:', err);
      return res.status(500).json({ error: 'Could not start the payment. Please try again.' });
    }
    if (claim.mode === 'owner_mismatch') {
      console.warn('create-order: idempotencyKey reused by a different identity — rejecting.');
      return res.status(409).json({ error: 'Could not process this request. Please start checkout again.' });
    }
    if (claim.mode === 'completed') return respondWithExisting();
    if (claim.mode === 'busy') {
      return res.status(409).json({ error: 'This order is already being processed. Please try again in a moment.' });
    }
    const cfOrderIdToUse = claim.orderId;
    const internalOrderId = claim.internalOrderId;

    // ---- B. create (or recover) the Cashfree order under OUR stable order_id ----
    let cfOrder = null;
    try {
      cfOrder = await createCashfreeOrder({
        orderId: cfOrderIdToUse,
        amount: total,
        customer: {
          id: (user?.uid || `guest_${crypto.createHash('sha256').update(requestIdentityEmail).digest('hex').slice(0, 24)}`),
          name: shippingInfo.name.trim(),
          email: shippingInfo.email.trim(),
          phone: phoneDigits,
        },
        notifyUrl: publicBase ? `${publicBase.replace(/\/$/, '')}/api/cashfree-webhook` : undefined,
      });
    } catch (err) {
      console.error('Cashfree order creation failed:', err.message);
      // The reply may be wrong or missing (timeout, 5xx, "order already exists"
      // from an earlier attempt). Ask Cashfree what really exists under our id.
      try {
        cfOrder = await fetchCashfreeOrder(cfOrderIdToUse);
      } catch (fetchErr) {
        // Cannot tell. Keep the claim (same ids) but make it resumable at once,
        // so the customer's retry reconciles instead of waiting out the lease.
        console.error('Could not confirm the Cashfree order either:', fetchErr.message);
        await releaseLease(cfLockRef);
        return res.status(500).json({ error: 'Could not start the payment. Please try again.' });
      }
      if (!cfOrder) {
        // Cashfree has no such order: nothing was created. Drop the claim cleanly.
        await cfLockRef.delete().catch(() => {});
        return res.status(500).json({ error: 'Could not start the payment. Please try again.' });
      }
    }

    // A recovered order must be the one we meant: same amount, usable session.
    if (!cfOrder.payment_session_id) {
      await releaseLease(cfLockRef);
      return res.status(500).json({ error: 'Could not start the payment. Please try again.' });
    }
    if (cfOrder.order_amount !== undefined && Math.round(Number(cfOrder.order_amount) * 100) !== Math.round(total * 100)) {
      // The cart's price changed between two attempts with the same key. The old
      // Cashfree order is never shown to the customer and expires by itself.
      await cfLockRef.update({ state: 'abandoned' }).catch(() => {});
      return res.status(409).json({ error: 'Your cart changed while the payment was starting. Please review it and try again.' });
    }

    // ---- C. create the internal order, exactly once ----
    const cfNewOrderRef = db.collection('orders').doc(internalOrderId);
    let alreadyCreated = null;
    try {
      await db.runTransaction(async (tx) => {
        alreadyCreated = null;
        const existingOrder = await tx.get(cfNewOrderRef);
        if (existingOrder.exists) { alreadyCreated = existingOrder.data(); return; } // another attempt finished first
        const { invoiceNumber, counterRef, nextCount, year } = await getNextInvoiceNumber(tx, db);
        tx.set(cfNewOrderRef, {
          ...orderDoc,
          orderId: cfOrderIdToUse,
          invoiceNumber,
          status: 'pending_payment',
          paymentStatus: 'pending',
          paymentGateway: 'cashfree',
          cashfreeOrderId: cfOrder.order_id || cfOrderIdToUse,
          cashfreePaymentSessionId: cfOrder.payment_session_id,
        });
        tx.set(cfLockRef, {
          state: 'completed', orderRef: cfNewOrderRef.path, leaseUntil: null,
          completedAt: admin.firestore.FieldValue.serverTimestamp(),
        }, { merge: true });
        tx.set(counterRef, { count: nextCount, year }, { merge: true });
      });
    } catch (err) {
      console.error('Cashfree order creation transaction failed:', err);
      await releaseLease(cfLockRef);
      return res.status(500).json({ error: 'Could not place your order. Please try again.' });
    }

    if (alreadyCreated) {
      return res.status(200).json({
        internalOrderId, orderId: alreadyCreated.orderId, status: alreadyCreated.status, total: alreadyCreated.total,
        cashfreePaymentSessionId: alreadyCreated.cashfreePaymentSessionId || null, cashfreeMode: cashfreeMode(), accessToken: null,
      });
    }
    return res.status(200).json({
      internalOrderId,
      orderId: cfOrderIdToUse,
      status: 'pending_payment',
      total,
      cashfreePaymentSessionId: cfOrder.payment_session_id,
      cashfreeMode: cashfreeMode(),
      accessToken,
    });
  }

  // Unreachable: paymentMethod was validated against ['cashfree', 'cod'] above.
  return res.status(400).json({ error: 'Invalid payment method.' });
}
