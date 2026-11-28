// Handler-level tests for the /api routes. Runs the REAL handler code against
// an in-memory Firestore + Cashfree fake (scripts/test-support) — no
// credentials, network or emulator needed.
//
//   npm run test:api
//   PROJECT_ROOT=/path/to/other/copy node --import ./scripts/test-support/register.mjs scripts/api-test.mjs
//
// LIMITS: this simulates Firestore; it does not test security rules,
// indexes, or real transaction/contention behaviour. Use
// `npm run test:rules` (emulator) and staging for those.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import './test-support/fake-cashfree.mjs';

const ROOT = process.env.PROJECT_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = async (name) => (await import(pathToFileURL(path.join(ROOT, 'api', `${name}.js`)).href)).default;
const H = {};
for (const n of ['create-order', 'verify-cashfree-payment', 'cashfree-webhook', 'cancel-order', 'get-order', 'validate-coupon', 'contact', 'upload-image', 'cron-expire-orders', 'admin-refunds']) H[n] = await load(n);

const T = globalThis.__TEST__;
const CF = globalThis.__CF__;
const CF_SECRET = 'test_cashfree_secret_value';
let ipCounter = 0;

function mockRes() {
  return {
    statusCode: 200, body: undefined, headers: {},
    setHeader(k, v) { this.headers[k] = v; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  };
}
async function call(name, { method = 'POST', body, headers = {}, ip } = {}) {
  const req = { method, body, query: {}, headers: { 'x-real-ip': ip || `10.0.0.${(ipCounter++ % 250) + 1}`, ...headers }, socket: { remoteAddress: '127.0.0.1' } };
  const res = mockRes();
  await H[name](req, res);
  return { status: res.statusCode, body: res.body };
}
const SHIP = { name: 'Asha K', email: 'asha@example.com', phone: '9876543210', address: '12 Main Road', city: 'Chennai', zip: '600001' };
const auth = (tok) => ({ authorization: `Bearer ${tok}` });
let keyN = 0;
const order = (o = {}) => ({ items: [{ bookId: 'b1', quantity: 1 }], shippingInfo: { ...SHIP }, paymentMethod: 'cod', idempotencyKey: `idem-key-${Date.now()}-${++keyN}`, ...o });
const stock = (id = 'b1') => T.db.read(`store_books/${id}`).stockQuantity;
const orders = () => T.db.list('orders').map((p) => ({ id: p.split('/')[1], ...T.db.read(p) }));

function setup({ cashfree = false, production = false } = {}) {
  T.reset(); CF.reset(); ipCounter = 0;
  for (const k of ['CRON_SECRET', 'CASHFREE_WEBHOOK_TOLERANCE_SECONDS', 'CASHFREE_APP_ID', 'CASHFREE_SECRET_KEY', 'CASHFREE_ENV', 'APP_BASE_URL', 'TURNSTILE_SECRET_KEY', 'VERCEL_ENV', 'NODE_ENV', 'CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET']) delete process.env[k];
  if (cashfree) { process.env.CASHFREE_APP_ID = 'cf_test_app'; process.env.CASHFREE_SECRET_KEY = CF_SECRET; }
  if (production) process.env.VERCEL_ENV = 'production';
  T.db.seed('store_books/b1', { title: 'Apron', price: 100, stockQuantity: 10, gstRate: 0, sizes: ['S', 'M', 'L'] });
  T.db.seed('store_books/b2', { title: 'Novel', price: 200, stockQuantity: 5, gstRate: 0 });
  // Legacy tests predate the admin COD rules: start from a permissive config
  // (no OTP, no limits). The C* tests below override it per test.
  T.db.seed('settings/cod', { enabled: true, requirePhoneOtp: false, maxOrderValue: 0, maxOrdersPerDay: 0 });
  T.db.seed('users/admin1', { role: 'admin' });
  T.db.seed('users/u1', { role: 'user' });
  T.db.seed('users/u2', { role: 'user' });
  T.tokens['tok-admin'] = { uid: 'admin1', email: 'admin@example.com' };
  T.tokens['tok-u1'] = { uid: 'u1', email: 'asha@example.com', phone_number: '+919876543210' };
  T.tokens['tok-u2'] = { uid: 'u2', email: 'other@example.com' };
}
const coupon = (code, extra = {}) => T.db.seed(`coupons/${code}`, { code, percent: 10, active: true, usageCount: 0, ...extra });
async function cashfreeOrder(items, extra = {}, tok) {
  const r = await call('create-order', { body: order({ paymentMethod: 'cashfree', items, ...extra }), headers: tok ? auth(tok) : { host: 'shop.example.com' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
}
const cfOrderId = (o) => T.db.read(`orders/${o.internalOrderId}`).cashfreeOrderId;
const cfVerify = (o) => call('verify-cashfree-payment', { body: { internalOrderId: o.internalOrderId } });
async function callCfWebhook(payload, { secret = CF_SECRET, timestamp = String(Date.now()), signature, omit = [], split = null } = {}) {
  const raw = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const sig = signature ?? crypto.createHmac('sha256', secret).update(`${timestamp}${raw}`).digest('base64');
  const buf = Buffer.from(raw);
  const req = Readable.from(split ? [buf.subarray(0, split), buf.subarray(split)] : [buf]);
  req.method = 'POST';
  req.headers = { 'x-webhook-signature': sig, 'x-webhook-timestamp': timestamp, 'x-real-ip': '9.9.9.9' };
  for (const h of omit) delete req.headers[h];
  const res = mockRes();
  await H['cashfree-webhook'](req, res);
  return { status: res.statusCode, body: res.body };
}
const cfEvt = (o, p, type = 'PAYMENT_SUCCESS_WEBHOOK') => ({
  type,
  data: {
    order: { order_id: cfOrderId(o), order_amount: p.payment_amount, order_currency: 'INR' },
    payment: { cf_payment_id: p.cf_payment_id, payment_status: p.payment_status, payment_amount: p.payment_amount, payment_currency: p.payment_currency },
  },
});

// ===================== 1. DUPLICATE bookId STOCK HANDLING =====================
test('G1 COD: same book, two size lines -> stock decremented by the SUM', async () => {
  setup();
  const r = await call('create-order', { body: order({ items: [{ bookId: 'b1', quantity: 2, selectedSize: 'S' }, { bookId: 'b1', quantity: 3, selectedSize: 'M' }] }) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(stock(), 5, 'stock must drop by 5 (2+3), not by one line only');
  assert.equal(orders()[0].items.length, 2, 'order keeps both lines (schema unchanged)');
});
test('G2 COD: aggregate exceeds stock even though each line fits -> rejected, stock untouched', async () => {
  setup(); T.db.seed('store_books/b1', { title: 'Apron', price: 100, stockQuantity: 3, sizes: ['S', 'M'] });
  const r = await call('create-order', { body: order({ items: [{ bookId: 'b1', quantity: 2, selectedSize: 'S' }, { bookId: 'b1', quantity: 2, selectedSize: 'M' }] }) });
  assert.equal(r.status, 409, `expected 409 got ${r.status}`);
  assert.equal(stock(), 3);
  assert.equal(orders().length, 0);
});
test('G3 Cashfree verify: duplicate lines decrement by the SUM', async () => {
  setup({ cashfree: true });
  const o = await cashfreeOrder([{ bookId: 'b1', quantity: 2, selectedSize: 'S' }, { bookId: 'b1', quantity: 2, selectedSize: 'L' }]);
  CF.addPayment(cfOrderId(o));
  const v = await cfVerify(o);
  assert.equal(v.status, 200, JSON.stringify(v.body));
  assert.equal(stock(), 6);
});
test('G5 Webhook: duplicate lines decrement by the SUM', async () => {
  setup({ cashfree: true });
  const o = await cashfreeOrder([{ bookId: 'b1', quantity: 1, selectedSize: 'S' }, { bookId: 'b1', quantity: 2, selectedSize: 'M' }]);
  const p = CF.addPayment(cfOrderId(o));
  const w = await callCfWebhook(cfEvt(o, p));
  assert.equal(w.status, 200);
  assert.equal(stock(), 7);
});
test('G6 Cancel: restores the SUM for duplicate lines', async () => {
  setup();
  const c = await call('create-order', { body: order({ items: [{ bookId: 'b1', quantity: 2, selectedSize: 'S' }, { bookId: 'b1', quantity: 3, selectedSize: 'M' }] }), headers: auth('tok-u1') });
  assert.equal(stock(), 5);
  const x = await call('cancel-order', { body: { internalOrderId: c.body.internalOrderId }, headers: auth('tok-u1') });
  assert.equal(x.status, 200, JSON.stringify(x.body));
  assert.equal(stock(), 10, 'all 5 units must come back');
});
test('G7 Concurrent orders with duplicate lines never oversell', async () => {
  setup(); T.db.seed('store_books/b1', { title: 'Apron', price: 100, stockQuantity: 4, sizes: ['S', 'M'] });
  const mk = () => call('create-order', { body: order({ items: [{ bookId: 'b1', quantity: 1, selectedSize: 'S' }, { bookId: 'b1', quantity: 1, selectedSize: 'M' }] }) });
  const rs = await Promise.all([mk(), mk(), mk()]);
  const ok = rs.filter((r) => r.status === 200).length;
  assert.equal(ok, 2, `only 2 of 3 orders (2 units each) fit in stock 4; got ${ok}`);
  assert.equal(stock(), 0);
});
test('F1 Insufficient stock -> 409', async () => {
  setup();
  const r = await call('create-order', { body: order({ items: [{ bookId: 'b2', quantity: 6 }] }) });
  assert.equal(r.status, 409);
});
test('G8 [new] selectedSize must be one of the book sizes / bounded', async () => {
  setup();
  let r = await call('create-order', { body: order({ items: [{ bookId: 'b1', quantity: 1, selectedSize: 'XXXL-not-offered' }] }) });
  assert.equal(r.status, 400);
  r = await call('create-order', { body: order({ items: [{ bookId: 'b1', quantity: 1, selectedSize: 'x'.repeat(500) }] }) });
  assert.equal(r.status, 400);
  r = await call('create-order', { body: order({ items: [{ bookId: 'b1', quantity: 1 }] }) });
  assert.equal(r.status, 200, 'sized book added without a size (BookCard quick-add) must still work');
});

// ===================== 2. GUEST COD ANTI-BOT =====================
const realFetch = globalThis.fetch;
const TOKEN = 'XXXX.DUMMY.TOKEN.'.repeat(4); // real Turnstile tokens are hundreds of chars
function mockTurnstile(success) {
  const calls = [];
  globalThis.fetch = async (url, opts) => { calls.push({ url: String(url), body: String(opts?.body) }); return { ok: true, json: async () => ({ success }) }; };
  return calls;
}
test('B1 Guest COD, dev (Turnstile unconfigured, non-production) still works', async () => {
  setup();
  assert.equal((await call('create-order', { body: order() })).status, 200);
});
test('B2 [new] Production, Turnstile not configured: guest COD refused (503) but signed-in COD and guest online payment are unaffected', async () => {
  setup({ production: true, cashfree: true });
  assert.equal((await call('create-order', { body: order() })).status, 503);
  assert.equal((await call('create-order', { body: order(), headers: auth('tok-u1') })).status, 200);
  assert.equal((await call('create-order', { body: order({ paymentMethod: 'cashfree' }) })).status, 200);
});
test('B3 [new] Guest COD requires a server-verified token; client boolean is useless', async () => {
  setup(); process.env.TURNSTILE_SECRET_KEY = 'secret';
  try {
    let r = await call('create-order', { body: order() });
    assert.equal(r.status, 400, 'no token');
    r = await call('create-order', { body: order({ isHuman: true }) });
    assert.equal(r.status, 400, 'isHuman:true is an unexpected field / not a token');
    const calls = mockTurnstile(false);
    r = await call('create-order', { body: order({ captchaToken: TOKEN + 'bad' }) });
    assert.equal(r.status, 403, 'Cloudflare says invalid');
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /challenges\.cloudflare\.com\/turnstile\/v0\/siteverify/);
    assert.equal(orders().length, 0);
    mockTurnstile(true);
    r = await call('create-order', { body: order({ captchaToken: TOKEN + 'good' }) });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  } finally { globalThis.fetch = realFetch; }
});
test('B4 [new] Signed-in COD and idempotent retry do not need a captcha token', async () => {
  setup(); process.env.TURNSTILE_SECRET_KEY = 'secret';
  try {
    assert.equal((await call('create-order', { body: order(), headers: auth('tok-u1') })).status, 200);
    mockTurnstile(true);
    const o = order({ captchaToken: TOKEN });
    const a = await call('create-order', { body: o });
    globalThis.fetch = async () => { throw new Error('should not be called on retry'); };
    const b = await call('create-order', { body: { ...o, captchaToken: undefined } });
    assert.equal(b.status, 200);
    assert.equal(b.body.internalOrderId, a.body.internalOrderId);
  } finally { globalThis.fetch = realFetch; }
});
test('B5 [new] Guest COD hourly per-IP cap', async () => {
  setup(); process.env.TURNSTILE_SECRET_KEY = 'secret'; mockTurnstile(true);
  try {
    const rs = [];
    for (let i = 0; i < 8; i++) rs.push((await call('create-order', { body: order({ captchaToken: TOKEN }), ip: '7.7.7.7' })).status);
    assert.ok(rs.includes(429), `expected a 429 in ${rs}`);
    assert.ok(rs.filter((s) => s === 200).length <= 6);
  } finally { globalThis.fetch = realFetch; }
});
test('B6 [new] Turnstile outage fails closed for guest COD', async () => {
  setup(); process.env.TURNSTILE_SECRET_KEY = 'secret';
  globalThis.fetch = async () => { throw new Error('network down'); };
  try { assert.equal((await call('create-order', { body: order({ captchaToken: TOKEN }) })).status, 503); } finally { globalThis.fetch = realFetch; }
});

// ===================== 3. COUPONS =====================
test('H1 Guest can use an ordinary coupon; discount computed server-side', async () => {
  setup(); coupon('SAVE10', { perUserLimit: 1 });
  const r = await call('create-order', { body: order({ couponCode: 'save10' }) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.total, 90);
  assert.equal(T.db.read('coupons/SAVE10').usageCount, 1);
});
test('I1 Invalid coupon -> 400; malformed code (contains "/") -> 400 not 500', async () => {
  setup();
  assert.equal((await call('create-order', { body: order({ couponCode: 'NOPE' }) })).status, 400);
  assert.equal((await call('create-order', { body: order({ couponCode: 'A/B' }) })).status, 400);
  assert.equal((await call('validate-coupon', { body: { code: 'A/B' } })).status, 400);
});
test('J1 [new] firstOrderOnly coupon requires sign-in (create + validate)', async () => {
  setup(); coupon('FIRST10', { firstOrderOnly: true });
  const v = await call('validate-coupon', { body: { code: 'FIRST10', subtotal: 100, email: 'new@example.com' } });
  assert.equal(v.body.valid, false); assert.ok(v.status >= 400);
  const c = await call('create-order', { body: order({ couponCode: 'FIRST10' }) });
  assert.ok(c.status === 401 || c.status === 400, `got ${c.status}`);
  assert.equal(orders().length, 0);
});
test('J2 Signed-in first order with firstOrderOnly coupon works (COD)', async () => {
  setup(); coupon('FIRST10', { firstOrderOnly: true });
  const c = await call('create-order', { body: order({ couponCode: 'FIRST10' }), headers: auth('tok-u1') });
  assert.equal(c.status, 200, JSON.stringify(c.body));
});
test('J3 firstOrderOnly cannot be reused after the first order has SHIPPED/DELIVERED', async () => {
  setup(); coupon('FIRST10', { firstOrderOnly: true });
  const c = await call('create-order', { body: order({ couponCode: 'FIRST10' }), headers: auth('tok-u1') });
  for (const s of ['shipped', 'delivered']) {
    T.db.seed(`orders/${c.body.internalOrderId}`, { ...T.db.read(`orders/${c.body.internalOrderId}`), status: s });
    const again = await call('create-order', { body: order({ couponCode: 'FIRST10' }), headers: auth('tok-u1') });
    assert.equal(again.status, 400, `reusable while previous order is ${s}`);
  }
});
test('J4 Cashfree + firstOrderOnly: the order being paid must not count as a "prior" order', async () => {
  setup({ cashfree: true }); coupon('FIRST10', { firstOrderOnly: true });
  const o = await cashfreeOrder([{ bookId: 'b2', quantity: 1 }], { couponCode: 'FIRST10' }, 'tok-u1');
  CF.addPayment(cfOrderId(o));
  const v = await cfVerify(o);
  assert.equal(v.status, 200, `customer who legitimately paid got: ${JSON.stringify(v.body)}`);
  assert.equal(CF.refunds.length, 0, 'must not auto-refund a valid first order');
});
test('J5 perUserLimit still enforced for signed-in user and guest email', async () => {
  setup(); coupon('ONCE', { perUserLimit: 1 });
  assert.equal((await call('create-order', { body: order({ couponCode: 'ONCE' }), headers: auth('tok-u1') })).status, 200);
  assert.equal((await call('create-order', { body: order({ couponCode: 'ONCE' }), headers: auth('tok-u1') })).status, 400);
  assert.equal((await call('create-order', { body: order({ couponCode: 'ONCE' }) })).status, 200);
  assert.equal((await call('create-order', { body: order({ couponCode: 'ONCE' }) })).status, 400);
});
test('J6 usageLimit is atomic under concurrency', async () => {
  setup(); coupon('ONLY1', { usageLimit: 1 });
  const rs = await Promise.all([1, 2, 3].map((i) => call('create-order', { body: order({ couponCode: 'ONLY1', shippingInfo: { ...SHIP, email: `c${i}@example.com` } }) })));
  assert.equal(rs.filter((r) => r.status === 200).length, 1);
  assert.equal(T.db.read('coupons/ONLY1').usageCount, 1);
});
test('J7 Guest email with "/" or reserved-id shape is rejected cleanly (no 500)', async () => {
  setup(); coupon('SAVE10');
  for (const email of ['a/b@example.com', '__x@y.co__']) {
    const r = await call('create-order', { body: order({ couponCode: 'SAVE10', shippingInfo: { ...SHIP, email } }) });
    assert.equal(r.status, 400, `${email} -> ${r.status}`);
  }
});

// ===================== 4. get-order =====================
test('O1 get-order is POST-only', async () => {
  setup();
  const r = await call('get-order', { method: 'GET', body: undefined });
  assert.equal(r.status, 405);
});
test('O2 Order tracking works: email / phone / token / signed-in owner; wrong factor -> 404', async () => {
  setup();
  const c = await call('create-order', { body: order() });
  const oid = c.body.orderId;
  assert.equal((await call('get-order', { body: { orderId: oid, email: 'ASHA@example.com' } })).status, 200);
  assert.equal((await call('get-order', { body: { orderId: oid, phone: '+91 98765-43210'.replace('+91 ', '') } })).status, 200);
  assert.equal((await call('get-order', { body: { orderId: oid, token: c.body.accessToken } })).status, 200);
  assert.equal((await call('get-order', { body: { orderId: oid, email: 'evil@example.com' } })).status, 404);
  assert.equal((await call('get-order', { body: { orderId: oid } })).status, 400);
  const u = await call('create-order', { body: order(), headers: auth('tok-u1') });
  assert.equal((await call('get-order', { body: { orderId: u.body.orderId }, headers: auth('tok-u1') })).status, 200);
  assert.equal((await call('get-order', { body: { orderId: u.body.orderId }, headers: auth('tok-u2') })).status, 404);
});
test('O3 [new] get-order: non-numeric stored phone cannot be matched by an empty-normalised phone', async () => {
  setup();
  T.db.seed('orders/legacy1', { orderId: 'NB-123456', email: 'x@y.com', phone: 'abc', phoneNormalized: '', uid: null, items: [], status: 'confirmed' });
  const r = await call('get-order', { body: { orderId: 'NB-123456', phone: 'zzz' } });
  assert.notEqual(r.status, 200);
});

// ===================== 5. VALIDATION =====================
test('V1 [new] create-order rejects malformed input with 4xx (never 5xx)', async () => {
  setup();
  const bad = [
    ['array body', []], ['string body', 'x'],
    ['unknown top-level field', { ...order(), admin: true }],
    ['unknown shipping field', order({ shippingInfo: { ...SHIP, role: 'admin' } })],
    ['unknown item field', order({ items: [{ bookId: 'b1', quantity: 1, price: 1 }] })],
    ['bookId with slash', order({ items: [{ bookId: 'a/b', quantity: 1 }] })],
    ['bookId reserved', order({ items: [{ bookId: '__a__', quantity: 1 }] })],
    ['bookId too long', order({ items: [{ bookId: 'a'.repeat(200), quantity: 1 }] })],
    ['qty float', order({ items: [{ bookId: 'b1', quantity: 1.5 }] })],
    ['qty string', order({ items: [{ bookId: 'b1', quantity: '1' }] })],
    ['qty zero', order({ items: [{ bookId: 'b1', quantity: 0 }] })],
    ['qty 21', order({ items: [{ bookId: 'b1', quantity: 21 }] })],
    ['bad email', order({ shippingInfo: { ...SHIP, email: 'nope' } })],
    ['bad phone', order({ shippingInfo: { ...SHIP, phone: 'abcdefghij' } })],
    ['short phone', order({ shippingInfo: { ...SHIP, phone: '123' } })],
    ['bad zip', order({ shippingInfo: { ...SHIP, zip: '12ab56' } })],
    ['object name', order({ shippingInfo: { ...SHIP, name: { a: 1 } } })],
    ['control chars', order({ shippingInfo: { ...SHIP, name: 'a\u0000b' } })],
    ['idem key bad', order({ idempotencyKey: 'a/b/c/d/e/f/g/h' })],
    ['idem key reserved', order({ idempotencyKey: '__reserved__' })],
    ['idem key short', order({ idempotencyKey: 'ab' })],
    ['bad payment method', order({ paymentMethod: 'bitcoin' })],
    ['coupon not string', order({ couponCode: 5 })],
    ['oversized body', order({ shippingInfo: { ...SHIP, address: 'x'.repeat(100) }, pad: 'y'.repeat(200000) })],
  ];
  for (const [name, body] of bad) {
    const r = await call('create-order', { body });
    assert.ok(r.status >= 400 && r.status < 500, `${name}: expected 4xx got ${r.status}`);
  }
  assert.equal(orders().length, 0);
});
test('V2 [new] other endpoints reject malformed input with 4xx', async () => {
  setup({ cashfree: true });
  const cases = [
    ['validate-coupon', { code: 5 }], ['validate-coupon', { code: 'OK', subtotal: 'abc' }], ['validate-coupon', { code: 'OK', extra: 1 }],
    ['get-order', { orderId: 'a/b', email: 'a@b.co' }], ['get-order', { orderId: { $ne: 1 }, email: 'a@b.co' }], ['get-order', { orderId: 'NB-ABCDEF', email: 'a@b.co', junk: 1 }],
    ['cancel-order', { internalOrderId: 'a/b' }], ['cancel-order', { internalOrderId: 5 }],
    ['verify-cashfree-payment', { internalOrderId: 'a/b' }], ['verify-cashfree-payment', { internalOrderId: 'abc', extra: 1 }],
    ['contact', { name: 5, email: 'a@b.co', subject: 's', message: 'm' }], ['contact', { name: 'n', email: 'bad', subject: 's', message: 'm' }],
    ['contact', { name: 'n', email: 'a@b.co', subject: 's', message: 'm', orderId: { x: 1 } }], ['contact', { name: 'n', email: 'a@b.co', subject: 's', message: 'm', evil: 1 }],
    ['contact', { name: 'n', email: 'a@b.co', subject: 's', message: 'm'.repeat(5000) }],
  ];
  for (const [n, body] of cases) {
    const r = await call(n, { body, headers: n === 'cancel-order' ? auth('tok-u1') : {} });
    assert.ok(r.status >= 400 && r.status < 500, `${n} ${JSON.stringify(body).slice(0, 60)}: expected 4xx got ${r.status}`);
  }
  for (const n of ['create-order', 'validate-coupon', 'get-order', 'cancel-order', 'verify-cashfree-payment', 'contact', 'upload-image', 'cashfree-webhook', 'cron-expire-orders']) {
    const r = await call(n, { method: 'PUT', body: {} });
    assert.equal(r.status, 405, `${n} PUT`);
  }
});
test('V3 valid contact request still succeeds (EmailJS mocked)', async () => {
  setup(); process.env.EMAILJS_SERVICE_ID = 's'; process.env.EMAILJS_CONTACT_TEMPLATE_ID = 't'; process.env.EMAILJS_PUBLIC_KEY = 'p';
  globalThis.fetch = async () => ({ ok: true, text: async () => '' });
  try {
    const r = await call('contact', { body: { name: 'Asha', email: 'asha@example.com', phone: '', orderId: '', subject: 'Hi', message: 'Hello there', website: '' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  } finally { globalThis.fetch = realFetch; }
});

// ===================== 6. PAYMENT IDEMPOTENCY / VERIFY / WEBHOOK =====================
test('E1 Duplicate submit (sequential + concurrent, same key) -> one order, one decrement', async () => {
  setup();
  const b = order({ items: [{ bookId: 'b2', quantity: 2 }] });
  const rs = await Promise.all([call('create-order', { body: b }), call('create-order', { body: b }), call('create-order', { body: b })]);
  assert.ok(rs.every((r) => r.status === 200), JSON.stringify(rs.map((r) => r.status)));
  assert.equal(new Set(rs.map((r) => r.body.internalOrderId)).size, 1);
  assert.equal(orders().length, 1);
  assert.equal(stock('b2'), 3);
  assert.equal((await call('create-order', { body: b })).body.internalOrderId, rs[0].body.internalOrderId);
});
test('E2 Idempotency key reused by a different identity is refused', async () => {
  setup();
  const b = order();
  await call('create-order', { body: b, headers: auth('tok-u1') });
  assert.equal((await call('create-order', { body: b, headers: auth('tok-u2') })).status, 409);
});
// ===================== 7. CANCEL + STATE MACHINE + UNAUTHORIZED =====================
test('P1 Customer cancels own confirmed COD order: stock restored; double cancel idempotent', async () => {
  setup();
  const c = await call('create-order', { body: order({ items: [{ bookId: 'b2', quantity: 2 }] }), headers: auth('tok-u1') });
  assert.equal(stock('b2'), 3);
  assert.equal((await call('cancel-order', { body: { internalOrderId: c.body.internalOrderId }, headers: auth('tok-u1') })).status, 200);
  assert.equal(stock('b2'), 5);
  const rs = await Promise.all([1, 2].map(() => call('cancel-order', { body: { internalOrderId: c.body.internalOrderId }, headers: auth('tok-u1') })));
  assert.ok(rs.every((r) => r.status === 200));
  assert.equal(stock('b2'), 5, 'no double restock');
});
test('K1 Unauthorized: no token 401, other user 403, guest order not cancellable', async () => {
  setup();
  const c = await call('create-order', { body: order(), headers: auth('tok-u1') });
  assert.equal((await call('cancel-order', { body: { internalOrderId: c.body.internalOrderId } })).status, 401);
  assert.equal((await call('cancel-order', { body: { internalOrderId: c.body.internalOrderId }, headers: auth('tok-u2') })).status, 403);
  assert.equal((await call('cancel-order', { body: { internalOrderId: c.body.internalOrderId }, headers: { authorization: 'Bearer garbage' } })).status, 401);
});
test('K2 upload-image: guest/non-admin 403; admin gets signed params; bad type/size 400', async () => {
  setup();
  process.env.AWS_REGION = 'ap-south-1';
  process.env.S3_BUCKET_NAME = 'test-book-covers';
  process.env.AWS_ACCESS_KEY_ID = 'test-access-key';
  process.env.AWS_SECRET_ACCESS_KEY = 'test-secret-key';
  assert.equal((await call('upload-image', { body: { fileType: 'image/png', fileSize: 10 } })).status, 403);
  assert.equal((await call('upload-image', { body: { fileType: 'image/png', fileSize: 10 }, headers: auth('tok-u1') })).status, 403);
  const ok = await call('upload-image', { body: { fileType: 'image/png', fileSize: 10 }, headers: auth('tok-admin') });
  assert.equal(ok.status, 200);
  assert.ok(ok.body.uploadUrl, 'Admin should receive a signed S3 upload URL');
  assert.ok(ok.body.imageUrl, 'Admin should receive the image URL');
  assert.ok(ok.body.key, 'Admin should receive the S3 object key');
  assert.equal(ok.body.contentType, 'image/png');
  assert.equal((await call('upload-image', { body: { fileType: 'text/html', fileSize: 10 }, headers: auth('tok-admin') })).status, 400);
  assert.equal((await call('upload-image', { body: { fileType: 'image/png', fileSize: 99999999 }, headers: auth('tok-admin') })).status, 400);
});
test('N1 [new] State machine: customer cannot cancel shipped/delivered; admin cannot cancel shipped/delivered/pending/cancelled->x', async () => {
  setup({ cashfree: true });
  for (const s of ['shipped', 'delivered']) {
    const c = await call('create-order', { body: order({ items: [{ bookId: 'b2', quantity: 1 }] }), headers: auth('tok-u1') });
    T.db.seed(`orders/${c.body.internalOrderId}`, { ...T.db.read(`orders/${c.body.internalOrderId}`), status: s });
    const before = stock('b2');
    assert.equal((await call('cancel-order', { body: { internalOrderId: c.body.internalOrderId }, headers: auth('tok-u1') })).status, 409, `customer ${s}`);
    assert.equal((await call('cancel-order', { body: { internalOrderId: c.body.internalOrderId }, headers: auth('tok-admin') })).status, 409, `admin ${s}`);
    assert.equal(stock('b2'), before, 'no restock for a non-cancellable order');
    assert.equal(T.db.read(`orders/${c.body.internalOrderId}`).status, s);
  }
  const o = await cashfreeOrder([{ bookId: 'b2', quantity: 1 }], {}, 'tok-u1');
  const before = stock('b2');
  assert.equal((await call('cancel-order', { body: { internalOrderId: o.internalOrderId }, headers: auth('tok-admin') })).status, 409, 'pending_payment');
  assert.equal(stock('b2'), before, 'pending order never decremented stock, so must never restock');
});
test('N2 [new] Admin can cancel confirmed; can close out stock_conflict_needs_refund WITHOUT restocking', async () => {
  setup();
  const c = await call('create-order', { body: order({ items: [{ bookId: 'b2', quantity: 2 }] }), headers: auth('tok-u1') });
  assert.equal((await call('cancel-order', { body: { internalOrderId: c.body.internalOrderId }, headers: auth('tok-admin') })).status, 200);
  assert.equal(stock('b2'), 5);
  T.db.seed('orders/needsrefund1', { orderId: 'NB-NR0001', uid: 'u1', status: 'stock_conflict_needs_refund', paymentMethod: 'cashfree', paymentStatus: 'paid_refund_failed', cashfreePaymentId: 'CFPAYLEGACY1', items: [{ id: 'b2', title: 'Novel', quantity: 2 }], total: 400 });
  assert.equal((await call('cancel-order', { body: { internalOrderId: 'needsrefund1' }, headers: auth('tok-admin') })).status, 200);
  assert.equal(stock('b2'), 5, 'stock was never taken for this order');
  assert.equal(T.db.read('orders/needsrefund1').status, 'cancelled');
  assert.equal(refundsFor('needsrefund1').length, 1, 'a legacy flagged order gets its refund obligation recorded, not dropped');
  T.db.seed('orders/needsrefund2', { orderId: 'NB-NR0002', uid: 'u1', status: 'stock_conflict_needs_refund', items: [{ id: 'b2', quantity: 1 }], total: 200 });
  assert.equal((await call('cancel-order', { body: { internalOrderId: 'needsrefund2' }, headers: auth('tok-u1') })).status, 409, 'customer may not close it');
});
test('A1 Normal signed-in checkout (COD) with tax + invoice number', async () => {
  setup(); T.db.seed('store_books/b2', { title: 'Novel', price: 200, stockQuantity: 5, gstRate: 12 });
  const c = await call('create-order', { body: order({ items: [{ bookId: 'b2', quantity: 1, price: 1 }].map(({ price, ...i }) => i) }), headers: auth('tok-u1') });
  assert.equal(c.status, 200);
  const o = orders()[0];
  assert.equal(o.total, 224); assert.match(o.invoiceNumber, /^SLV-\d{4}-000001$/); assert.equal(o.uid, 'u1');
});

// ===================== 8. CASHFREE =====================
test('CF1 create: pending order, server-computed amount, session returned, NO stock/coupon change', async () => {
  setup({ cashfree: true }); coupon('SAVE10', { usageLimit: 5 });
  const o = await cashfreeOrder([{ bookId: 'b2', quantity: 2 }], { couponCode: 'SAVE10' });
  assert.equal(o.status, 'pending_payment');
  assert.ok(o.cashfreePaymentSessionId);
  assert.equal(o.cashfreeMode, 'sandbox');
  assert.equal(o.total, 360); // 400 - 10%
  const d = T.db.read(`orders/${o.internalOrderId}`);
  assert.equal(d.paymentGateway, 'cashfree'); assert.equal(d.cashfreeOrderId, d.orderId);
  const created = CF.orders[d.orderId];
  assert.equal(created.order_amount, 360); assert.equal(created.order_currency, 'INR');
  assert.equal(created.customer_details.customer_phone, '9876543210');
  assert.equal(created.order_meta.notify_url, 'https://shop.example.com/api/cashfree-webhook');
  assert.equal(stock('b2'), 5); assert.equal(T.db.read('coupons/SAVE10').usageCount, 0);
  assert.equal(CF.calls[0].headers['x-client-secret'], CF_SECRET);
});

test('CF2 success: verify confirms once; replay + concurrent verify are idempotent; coupon counted once', async () => {
  setup({ cashfree: true }); coupon('SAVE10', { usageLimit: 5 });
  const o = await cashfreeOrder([{ bookId: 'b2', quantity: 2 }], { couponCode: 'SAVE10' });
  const p = CF.addPayment(cfOrderId(o));
  const v = await cfVerify(o);
  assert.equal(v.status, 200); assert.equal(v.body.verified, true);
  assert.equal(stock('b2'), 3); assert.equal(T.db.read('coupons/SAVE10').usageCount, 1);
  const d = T.db.read(`orders/${o.internalOrderId}`);
  assert.equal(d.status, 'confirmed'); assert.equal(d.paymentStatus, 'paid'); assert.equal(d.cashfreePaymentId, p.cf_payment_id); assert.equal(d.confirmedVia, 'browser');
  assert.equal((await cfVerify(o)).status, 200);
  await Promise.all([cfVerify(o), cfVerify(o)]);
  assert.equal(stock('b2'), 3, 'replays must not decrement again');
  assert.equal(T.db.read('coupons/SAVE10').usageCount, 1);
  assert.equal(orders().length, 1);
  const g = await call('get-order', { body: { orderId: d.orderId, token: o.accessToken } });
  assert.equal(g.status, 200); assert.equal(g.body.transactionId, p.cf_payment_id);
});

test('CF3 pending: 202, order + stock untouched; later SUCCESS then finalizes', async () => {
  setup({ cashfree: true });
  const o = await cashfreeOrder([{ bookId: 'b2', quantity: 1 }]);
  const p = CF.addPayment(cfOrderId(o), { status: 'PENDING' });
  const v = await cfVerify(o);
  assert.equal(v.status, 202); assert.equal(v.body.status, 'pending'); assert.equal(v.body.verified, false);
  assert.equal(T.db.read(`orders/${o.internalOrderId}`).status, 'pending_payment'); assert.equal(stock('b2'), 5);
  p.payment_status = 'SUCCESS';
  assert.equal((await cfVerify(o)).status, 200);
  assert.equal(stock('b2'), 4);
});

test('CF4 failed / user-dropped / no attempt: 402, stays pending_payment, retry can still succeed', async () => {
  setup({ cashfree: true });
  const o = await cashfreeOrder([{ bookId: 'b2', quantity: 1 }]);
  assert.equal((await cfVerify(o)).status, 402, 'no attempt yet');
  CF.addPayment(cfOrderId(o), { status: 'FAILED' });
  let v = await cfVerify(o);
  assert.equal(v.status, 402); assert.equal(v.body.status, 'failed');
  CF.addPayment(cfOrderId(o), { status: 'USER_DROPPED' });
  assert.equal((await cfVerify(o)).status, 402);
  assert.equal(T.db.read(`orders/${o.internalOrderId}`).status, 'pending_payment'); assert.equal(stock('b2'), 5);
  CF.addPayment(cfOrderId(o), { status: 'SUCCESS' }); // customer retried inside the same Cashfree order
  assert.equal((await cfVerify(o)).status, 200); assert.equal(stock('b2'), 4);
});

test('CF5 amount/currency mismatch -> 400, order stays pending (cannot underpay)', async () => {
  setup({ cashfree: true });
  const o = await cashfreeOrder([{ bookId: 'b2', quantity: 1 }]);
  const p = CF.addPayment(cfOrderId(o), { amount: 1 });
  assert.equal((await cfVerify(o)).status, 400);
  p.payment_amount = o.total; p.payment_currency = 'USD';
  assert.equal((await cfVerify(o)).status, 400);
  assert.equal(T.db.read(`orders/${o.internalOrderId}`).status, 'pending_payment'); assert.equal(stock('b2'), 5);
});

test('CF6 verify input hardening: client cannot supply payment details; wrong method/unknown order/GET rejected', async () => {
  setup({ cashfree: true });
  const o = await cashfreeOrder([{ bookId: 'b2', quantity: 1 }]);
  assert.equal((await call('verify-cashfree-payment', { body: { internalOrderId: o.internalOrderId, cf_payment_id: 'x', payment_status: 'SUCCESS' } })).status, 400);
  assert.equal((await call('verify-cashfree-payment', { body: { internalOrderId: 'a/b' } })).status, 400);
  assert.equal((await call('verify-cashfree-payment', { body: {} })).status, 400);
  assert.equal((await call('verify-cashfree-payment', { body: { internalOrderId: 'nope' } })).status, 404);
  assert.equal((await call('verify-cashfree-payment', { method: 'GET' })).status, 405);
  const cod = await call('create-order', { body: order(), headers: auth('tok-u1') });
  assert.equal((await call('verify-cashfree-payment', { body: { internalOrderId: cod.body.internalOrderId } })).status, 400, 'COD order is not a Cashfree order');
  const rz = T.db.list('orders').length; assert.ok(rz >= 2);
});

test('CF7 Cashfree API down: create -> 500 with no order/lock left; verify -> 502 with order untouched', async () => {
  setup({ cashfree: true });
  CF.failCreate = true;
  const r = await call('create-order', { body: order({ paymentMethod: 'cashfree' }) });
  assert.equal(r.status, 500); assert.equal(orders().length, 0); assert.equal(T.db.list('order_locks').length, 0);
  CF.failCreate = false;
  const o = await cashfreeOrder([{ bookId: 'b2', quantity: 1 }]);
  CF.failFetch = true;
  assert.equal((await cfVerify(o)).status, 502);
  assert.equal(T.db.read(`orders/${o.internalOrderId}`).status, 'pending_payment');
});

test('CF8 production guard + config: unconfigured Cashfree is refused (503), COD unaffected, Razorpay no longer accepted', async () => {
  setup({ production: true });
  assert.equal((await call('create-order', { body: order({ paymentMethod: 'cashfree' }) })).status, 503);
  setup();
  assert.equal((await call('create-order', { body: order({ paymentMethod: 'cashfree' }) })).status, 503, 'dev too: no silent free order');
  assert.equal(orders().length, 0);
  assert.equal((await call('create-order', { body: order() , headers: auth('tok-u1') })).status, 200);
  assert.equal((await call('create-order', { body: order({ paymentMethod: 'paypal' }) })).status, 400);
  setup({ cashfree: true });
  assert.equal((await call('create-order', { body: order({ paymentMethod: 'razorpay' }) })).status, 400, 'retired gateway');
  assert.equal(orders().length, 0);
});

test('CF9 create is idempotent: same key -> one order, one Cashfree order, same session', async () => {
  setup({ cashfree: true });
  const body = order({ paymentMethod: 'cashfree', idempotencyKey: 'idem-key-cashfree-1' });
  const a = await call('create-order', { body, headers: auth('tok-u1') });
  const b = await call('create-order', { body, headers: auth('tok-u1') });
  assert.equal(a.status, 200); assert.equal(b.status, 200);
  assert.equal(b.body.internalOrderId, a.body.internalOrderId);
  assert.equal(b.body.cashfreePaymentSessionId, a.body.cashfreePaymentSessionId);
  assert.equal(orders().length, 1); assert.equal(Object.keys(CF.orders).length, 1);
  const c = await call('create-order', { body, headers: auth('tok-u2') });
  assert.equal(c.status, 409, 'a different identity cannot replay the key');
});

test('CF10 webhook: bad/missing/forged signature rejected; tampered body rejected; nothing changes', async () => {
  setup({ cashfree: true });
  const o = await cashfreeOrder([{ bookId: 'b2', quantity: 1 }]);
  const p = CF.addPayment(cfOrderId(o));
  const evt = cfEvt(o, p);
  assert.equal((await callCfWebhook(evt, { signature: 'Zm9yZ2Vk' })).status, 400);
  assert.equal((await callCfWebhook(evt, { secret: 'wrong' })).status, 400);
  assert.equal((await callCfWebhook(evt, { omit: ['x-webhook-signature'] })).status, 400);
  assert.equal((await callCfWebhook(evt, { omit: ['x-webhook-timestamp'] })).status, 400);
  const ts = '1700000000000';
  const goodSig = crypto.createHmac('sha256', CF_SECRET).update(`${ts}${JSON.stringify(evt)}`).digest('base64');
  const tampered = { ...evt, data: { ...evt.data, payment: { ...evt.data.payment, payment_amount: 1 } } };
  assert.equal((await callCfWebhook(tampered, { timestamp: ts, signature: goodSig })).status, 400, 'signature covers the body');
  assert.equal((await callCfWebhook(evt, { timestamp: '1', signature: goodSig })).status, 400, 'signature covers the timestamp');
  assert.equal((await callCfWebhook('not json{')).status, 400);
  assert.equal(T.db.read(`orders/${o.internalOrderId}`).status, 'pending_payment'); assert.equal(stock('b2'), 5);
});

test('CF11 webhook success finalizes; redelivery + browser race are idempotent', async () => {
  setup({ cashfree: true }); coupon('SAVE10', { usageLimit: 5 });
  const o = await cashfreeOrder([{ bookId: 'b2', quantity: 2 }], { couponCode: 'SAVE10' });
  const p = CF.addPayment(cfOrderId(o));
  const evt = cfEvt(o, p);
  await Promise.all([callCfWebhook(evt), cfVerify(o), callCfWebhook(evt)]);
  assert.equal(stock('b2'), 3); assert.equal(T.db.read('coupons/SAVE10').usageCount, 1); assert.equal(orders().length, 1);
  assert.equal(orders()[0].status, 'confirmed'); assert.equal(orders()[0].cashfreePaymentId, p.cf_payment_id);
  assert.equal((await callCfWebhook(evt)).status, 200);
  assert.equal(stock('b2'), 3);
});

test('CF12 webhook-only success (customer closed the tab): confirmed via webhook', async () => {
  setup({ cashfree: true });
  const o = await cashfreeOrder([{ bookId: 'b2', quantity: 1 }]);
  const p = CF.addPayment(cfOrderId(o));
  const r = await callCfWebhook(cfEvt(o, p));
  assert.equal(r.status, 200);
  const d = T.db.read(`orders/${o.internalOrderId}`);
  assert.equal(d.status, 'confirmed'); assert.equal(d.confirmedVia, 'webhook'); assert.equal(stock('b2'), 4);
  assert.equal((await cfVerify(o)).status, 200, 'browser verify after webhook is idempotent');
});

test('CF13 webhook: failed/dropped events ignored (200, order stays pending); unknown order + amount mismatch acknowledged without effect', async () => {
  setup({ cashfree: true });
  const o = await cashfreeOrder([{ bookId: 'b2', quantity: 1 }]);
  const failed = CF.addPayment(cfOrderId(o), { status: 'FAILED' });
  for (const t of ['PAYMENT_FAILED_WEBHOOK', 'PAYMENT_USER_DROPPED_WEBHOOK']) {
    const r = await callCfWebhook(cfEvt(o, failed, t));
    assert.equal(r.status, 200); assert.ok(r.body.ignored);
  }
  const wrongPayload = { type: 'PAYMENT_SUCCESS_WEBHOOK', data: { order: { order_id: 'NB-UNKNOWN00' }, payment: { cf_payment_id: '1', payment_status: 'SUCCESS', payment_amount: 5, payment_currency: 'INR' } } };
  const r2 = await callCfWebhook(wrongPayload); assert.equal(r2.status, 200); assert.equal(r2.body.ignored, 'no matching order');
  const cheap = CF.addPayment(cfOrderId(o), { amount: 1 });
  const r3 = await callCfWebhook(cfEvt(o, cheap)); assert.equal(r3.status, 200); assert.equal(r3.body.ignored, 'amount mismatch');
  assert.equal((await callCfWebhook({ type: 'PAYMENT_SUCCESS_WEBHOOK', data: {} })).status, 200);
  assert.equal(T.db.read(`orders/${o.internalOrderId}`).status, 'pending_payment'); assert.equal(stock('b2'), 5);
});

test('CF14 webhook for an already-settled order (cancelled / needs-refund) is acknowledged (200), never retried forever', async () => {
  setup({ cashfree: true });
  const o = await cashfreeOrder([{ bookId: 'b2', quantity: 1 }]);
  const p = CF.addPayment(cfOrderId(o));
  T.db.seed(`orders/${o.internalOrderId}`, { ...T.db.read(`orders/${o.internalOrderId}`), status: 'stock_conflict_needs_refund', paymentStatus: 'paid_refund_failed' });
  assert.equal((await callCfWebhook(cfEvt(o, p))).status, 200);
  assert.equal(stock('b2'), 5);
  T.db.seed(`orders/${o.internalOrderId}`, { ...T.db.read(`orders/${o.internalOrderId}`), status: 'cancelled' });
  assert.equal((await cfVerify(o)).status, 409);
});

test('CF15 a second, different payment cannot overwrite a confirmed order', async () => {
  setup({ cashfree: true });
  const o = await cashfreeOrder([{ bookId: 'b2', quantity: 1 }]);
  const p1 = CF.addPayment(cfOrderId(o), { id: 'CFPAY_FIRST' });
  assert.equal((await cfVerify(o)).status, 200);
  const p2 = CF.addPayment(cfOrderId(o), { id: 'CFPAY_SECOND' });
  const r = await callCfWebhook(cfEvt(o, p2));
  assert.equal(r.status, 200); assert.equal(r.body.paymentMismatch, true);
  assert.equal(T.db.read(`orders/${o.internalOrderId}`).cashfreePaymentId, p1.cf_payment_id);
  assert.equal(stock('b2'), 4);
});

test('CF21 failed/pending payments never consume coupon usage or stock', async () => {
  setup({ cashfree: true }); coupon('SAVE10', { usageLimit: 1 });
  const o = await cashfreeOrder([{ bookId: 'b2', quantity: 1 }], { couponCode: 'SAVE10' }, 'tok-u1');
  CF.addPayment(cfOrderId(o), { status: 'FAILED' }); await cfVerify(o);
  CF.addPayment(cfOrderId(o), { status: 'PENDING' }); await cfVerify(o);
  assert.equal(T.db.read('coupons/SAVE10').usageCount, 0); assert.equal(stock('b2'), 5);
  const other = await call('create-order', { body: order({ paymentMethod: 'cashfree', couponCode: 'SAVE10' }), headers: auth('tok-u2') });
  assert.equal(other.status, 200, 'coupon still available to others');
});

test('CF25 webhook freshness: future/garbage timestamps rejected; stale event is re-confirmed with Cashfree, never trusted', async () => {
  setup({ cashfree: true });
  const o = await cashfreeOrder([{ bookId: 'b2', quantity: 1 }]);
  const p = CF.addPayment(cfOrderId(o));
  const evt = cfEvt(o, p);
  assert.equal((await callCfWebhook(evt, { timestamp: String(Date.now() + 3600_000) })).status, 400, 'future');
  assert.equal((await callCfWebhook(evt, { timestamp: 'abc' })).status, 400, 'garbage');
  assert.equal((await callCfWebhook(evt, { timestamp: '12' })).status, 400, 'too short');
  assert.equal(T.db.read(`orders/${o.internalOrderId}`).status, 'pending_payment');

  const old = String(Date.now() - 3600_000);
  // A stale event for a payment Cashfree does NOT know (a replayed/forged-old body) -> ignored.
  const o2 = await cashfreeOrder([{ bookId: 'b2', quantity: 1 }]);
  const ghost = { cf_payment_id: 'CFPAY_REPLAY', payment_status: 'SUCCESS', payment_amount: o2.total, payment_currency: 'INR' };
  const r0 = await callCfWebhook(cfEvt(o2, ghost), { timestamp: old });
  assert.equal(r0.status, 200); assert.equal(r0.body.ignored, 'stale event not confirmed');
  assert.equal(T.db.read(`orders/${o2.internalOrderId}`).status, 'pending_payment');
  assert.equal(stock('b2'), 5);

  // Cashfree unreachable while confirming a stale event -> 500 so Cashfree retries.
  CF.failFetch = true;
  assert.equal((await callCfWebhook(evt, { timestamp: old })).status, 500);
  CF.failFetch = false;

  // A stale (e.g. retried) event for a REAL payment is still honoured once Cashfree confirms it.
  const r1 = await callCfWebhook(evt, { timestamp: old });
  assert.equal(r1.status, 200, JSON.stringify(r1.body));
  assert.equal(T.db.read(`orders/${o.internalOrderId}`).status, 'confirmed');
  assert.equal(stock('b2'), 4);
});

test('CF26 webhook strictness: missing/non-INR currency, malformed ids and non-cashfree orders are ignored; mismatches are recorded once', async () => {
  setup({ cashfree: true });
  const o = await cashfreeOrder([{ bookId: 'b2', quantity: 1 }]);
  const p = CF.addPayment(cfOrderId(o));
  const noCurrency = cfEvt(o, { ...p, payment_currency: undefined });
  const r1 = await callCfWebhook(noCurrency);
  assert.equal(r1.status, 200); assert.equal(r1.body.ignored, 'amount mismatch');
  await callCfWebhook(noCurrency);
  const usd = cfEvt(o, { ...p, payment_currency: 'USD' });
  assert.equal((await callCfWebhook(usd)).body.ignored, 'amount mismatch');
  const issues = T.db.read(`orders/${o.internalOrderId}`).paymentIssues;
  assert.equal(issues.length, 1, 'same (type, payment) is recorded once'); assert.equal(issues[0].type, 'amount_mismatch');
  assert.equal(T.db.read(`orders/${o.internalOrderId}`).status, 'pending_payment');

  const base = (over) => ({ type: 'PAYMENT_SUCCESS_WEBHOOK', data: { order: { order_id: cfOrderId(o), ...over.order }, payment: { ...p, ...over.payment } } });
  for (const evt of [base({ order: { order_id: 'a/b' } }), base({ order: { order_id: { $ne: 1 } } }), base({ payment: { cf_payment_id: 'x/y' } }), base({ payment: { cf_payment_id: { a: 1 } } }), { type: 5, data: {} }, null]) {
    const r = await callCfWebhook(evt === null ? 'null' : evt);
    assert.equal(r.status, 200, JSON.stringify(evt)); assert.ok(r.body.ignored);
  }
  T.db.seed('orders/codlike1', { orderId: 'NB-CODLIKE1', cashfreeOrderId: 'NB-CODLIKE1', paymentMethod: 'cod', status: 'confirmed', total: 100 });
  const r3 = await callCfWebhook({ type: 'PAYMENT_SUCCESS_WEBHOOK', data: { order: { order_id: 'NB-CODLIKE1' }, payment: { cf_payment_id: '77', payment_status: 'SUCCESS', payment_amount: 100, payment_currency: 'INR' } } });
  assert.equal(r3.body.ignored, 'not a cashfree order');
  // browser verify records an amount mismatch too
  const o2 = await cashfreeOrder([{ bookId: 'b2', quantity: 1 }]);
  CF.addPayment(cfOrderId(o2), { amount: 1 });
  assert.equal((await cfVerify(o2)).status, 400);
  assert.equal(T.db.read(`orders/${o2.internalOrderId}`).paymentIssues[0].type, 'amount_mismatch');
});

test('CF28 a second successful payment on a paid order is recorded once for the admin and never overwrites the first', async () => {
  setup({ cashfree: true });
  const o = await cashfreeOrder([{ bookId: 'b2', quantity: 1 }]);
  const p1 = CF.addPayment(cfOrderId(o), { id: 'CFPAY_FIRST' });
  assert.equal((await cfVerify(o)).status, 200);
  const p2 = CF.addPayment(cfOrderId(o), { id: 'CFPAY_SECOND' });
  await callCfWebhook(cfEvt(o, p2)); await callCfWebhook(cfEvt(o, p2));
  const d = T.db.read(`orders/${o.internalOrderId}`);
  assert.equal(d.cashfreePaymentId, p1.cf_payment_id);
  assert.equal(d.paymentIssues.filter((i) => i.type === 'duplicate_payment').length, 1);
  assert.equal(CF.refunds.length, 0, 'ambiguous duplicates are escalated, not auto-refunded');
  assert.equal(stock('b2'), 4);
});

test('CF29 webhook signature is checked over exact bytes: a multi-byte character split across chunks still verifies', async () => {
  setup({ cashfree: true });
  const o = await cashfreeOrder([{ bookId: 'b2', quantity: 1 }]);
  const p = CF.addPayment(cfOrderId(o));
  const evt = { ...cfEvt(o, p), data: { ...cfEvt(o, p).data, customer_details: { customer_name: 'Zoë 🙂 Müller' } } };
  const raw = JSON.stringify(evt);
  const split = Buffer.from(raw).indexOf(Buffer.from('🙂')) + 2; // inside the 4-byte emoji
  const r = await callCfWebhook(raw, { split });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(T.db.read(`orders/${o.internalOrderId}`).status, 'confirmed');
});

test('CF30 create-order: retired gateway and bad prices are refused; production callback URL never comes from the Host header', async () => {
  setup({ cashfree: true });
  T.db.seed('store_books/bad1', { title: 'Broken', price: 'free', stockQuantity: 5 });
  T.db.seed('store_books/bad2', { title: 'Negative', price: -5, stockQuantity: 5 });
  for (const id of ['bad1', 'bad2']) {
    const r = await call('create-order', { body: order({ paymentMethod: 'cashfree', items: [{ bookId: id, quantity: 1 }] }), headers: { host: 'shop.example.com' } });
    assert.equal(r.status, 409, id);
  }
  assert.equal(orders().length, 0); assert.equal(Object.keys(CF.orders).length, 0);

  setup({ production: true, cashfree: true });
  const o = await cashfreeOrder([{ bookId: 'b2', quantity: 1 }]);
  assert.deepEqual(CF.orders[T.db.read(`orders/${o.internalOrderId}`).cashfreeOrderId].order_meta, {}, 'no notify_url derived from Host in production');
  setup({ production: true, cashfree: true }); process.env.APP_BASE_URL = 'https://shop.example.com';
  const o2 = await cashfreeOrder([{ bookId: 'b2', quantity: 1 }]);
  assert.equal(CF.orders[T.db.read(`orders/${o2.internalOrderId}`).cashfreeOrderId].order_meta.notify_url, 'https://shop.example.com/api/cashfree-webhook');
});

// ===================== PHASE 4: MANUAL REFUND TRACKING, CANCELLATION, F-17 =====================
// No test here touches a real gateway: Cashfree is the in-memory fake, Razorpay does not exist
// (historical Razorpay orders are plain seeded documents). Refunds are never issued by the app.
const refundsFor = (internalOrderId) => T.db.list('refunds').map((p) => ({ id: p.split('/')[1], ...T.db.read(p) })).filter((r) => r.orderDocId === internalOrderId);
const historyOf = (refundId) => T.db.list(`refunds/${refundId}/history`).map((p) => T.db.read(p));
const noGatewayRefundCalls = () => CF.refunds.length === 0 && CF.calls.every((c) => !/refund/i.test(c.path));
const cancelOrder = (o, tok = 'tok-u1') => call('cancel-order', { body: { internalOrderId: o.internalOrderId ?? o }, headers: auth(tok) });
const adminRefund = (body, tok = 'tok-admin') => call('admin-refunds', { body, headers: tok ? auth(tok) : {} });
let rkN = 0;
const recordRefund = (internalOrderId, amount, extra = {}) => adminRefund({ action: 'record', internalOrderId, amount, reason: 'Customer asked for a partial refund', requestKey: `req-key-${Date.now()}-${++rkN}`, ...extra });
const setStatus = (refundId, toStatus, extra = {}) => adminRefund({ action: 'update_status', refundId, toStatus, ...extra });
const today = () => new Date().toISOString().slice(0, 10);
async function paidCf(items = [{ bookId: 'b2', quantity: 2 }], tok = 'tok-u1') {
  const o = await cashfreeOrder(items, {}, tok);
  CF.addPayment(cfOrderId(o));
  assert.equal((await cfVerify(o)).status, 200);
  return o;
}
const seedRazorpay = (id, extra = {}) => T.db.seed(`orders/${id}`, { orderId: `NB-${id.toUpperCase().padEnd(6, '0')}`, uid: 'u1', status: 'confirmed', paymentMethod: 'razorpay', paymentStatus: 'paid', razorpayPaymentId: 'pay_OLD1234567', items: [{ id: 'b2', title: 'Novel', quantity: 1 }], total: 200, ...extra });

test('P4-1 duplicate cancellation requests (concurrent, repeated): one cancellation, one refund record, stock restored once', async () => {
  setup({ cashfree: true });
  const o = await paidCf(); assert.equal(stock('b2'), 3);
  const rs = await Promise.all([cancelOrder(o), cancelOrder(o), cancelOrder(o, 'tok-admin')]);
  assert.ok(rs.every((r) => r.status === 200), JSON.stringify(rs.map((r) => r.body)));
  assert.equal(stock('b2'), 5, 'restored exactly once');
  const again = await cancelOrder(o);
  assert.equal(again.status, 200); assert.equal(stock('b2'), 5);
  const recs = refundsFor(o.internalOrderId);
  assert.equal(recs.length, 1, 'exactly one refund obligation');
  assert.equal(historyOf(recs[0].id).filter((h) => h.action === 'created').length, 1);
  assert.ok(noGatewayRefundCalls());
});

test('P4-2 cancelling a paid Cashfree order records a manual refund obligation (no gateway call), restocks, keeps payment history', async () => {
  setup({ cashfree: true });
  const o = await paidCf([{ bookId: 'b2', quantity: 1 }]);
  const paymentId = T.db.read(`orders/${o.internalOrderId}`).cashfreePaymentId;
  const x = await cancelOrder(o);
  assert.equal(x.status, 200); assert.equal(x.body.cancelled, true); assert.equal(x.body.refunded, false); assert.equal(x.body.refundRequired, true);
  assert.equal(x.body.refundStatus, 'refund_requested'); assert.equal(x.body.refundAmount, 200); assert.ok(x.body.warning);
  assert.ok(noGatewayRefundCalls(), 'the app must never call a gateway refund API');
  assert.equal(stock('b2'), 5);
  const [r] = refundsFor(o.internalOrderId);
  assert.equal(r.status, 'refund_requested'); assert.equal(r.gateway, 'cashfree'); assert.equal(r.amount, 200);
  assert.equal(r.originalPaymentId, paymentId); assert.equal(r.source, 'cancellation'); assert.equal(r.gatewayRefundId, null);
  const d = T.db.read(`orders/${o.internalOrderId}`);
  assert.equal(d.status, 'cancelled'); assert.equal(d.paymentStatus, 'refund_requested'); assert.equal(d.refundSummary.requested, 200);
  assert.equal(d.cashfreePaymentId, paymentId, 'payment history preserved');
  assert.equal(d.cancelledBy, 'customer');
  // a pending (unpaid) Cashfree order is still not cancellable, so no obligation can be invented for it
  const p = await cashfreeOrder([{ bookId: 'b2', quantity: 1 }], {}, 'tok-u1');
  assert.equal((await cancelOrder(p, 'tok-admin')).status, 409); assert.equal(refundsFor(p.internalOrderId).length, 0);
});

test('P4-3 COD cancellation: stock restored, NO refund record, payment status untouched, still works', async () => {
  setup();
  const c = await call('create-order', { body: order({ items: [{ bookId: 'b2', quantity: 2 }] }), headers: auth('tok-u1') });
  assert.equal(stock('b2'), 3);
  const x = await cancelOrder(c.body);
  assert.equal(x.status, 200); assert.equal(x.body.cancelled, true); assert.ok(!x.body.refundRequired);
  assert.equal(stock('b2'), 5);
  assert.equal(refundsFor(c.body.internalOrderId).length, 0);
  const d = T.db.read(`orders/${c.body.internalOrderId}`);
  assert.equal(d.status, 'cancelled'); assert.equal(d.paymentStatus, 'cod_pending'); assert.equal(d.refundSummary, undefined);
  assert.equal(T.db.list('refunds').length, 0);
});

test('P4-4 cancellation interrupted/failing before completion leaves nothing half-done; retry completes exactly once', async () => {
  setup({ cashfree: true });
  const o = await paidCf([{ bookId: 'b2', quantity: 1 }]); assert.equal(stock('b2'), 4);
  // Stock document corrupted -> the transaction throws AFTER the refund write was scheduled.
  T.db.seed('store_books/b2', { title: 'Novel', price: 200, stockQuantity: 'garbled' });
  const failed = await cancelOrder(o);
  assert.equal(failed.status, 500);
  const mid = T.db.read(`orders/${o.internalOrderId}`);
  assert.equal(mid.status, 'confirmed', 'order not cancelled'); assert.equal(mid.paymentStatus, 'paid');
  assert.equal(refundsFor(o.internalOrderId).length, 0, 'no orphan refund record');
  assert.equal(T.db.read('store_books/b2').stockQuantity, 'garbled', 'no partial stock write');
  T.db.seed('store_books/b2', { title: 'Novel', price: 200, stockQuantity: 4 });
  assert.equal((await cancelOrder(o)).status, 200);
  assert.equal(stock('b2'), 5); assert.equal(refundsFor(o.internalOrderId).length, 1);
});

test('P4-5 an unprocessed refund obligation stays visible and is never discarded (cancel again, admin cancel, status checks)', async () => {
  setup({ cashfree: true });
  const o = await paidCf([{ bookId: 'b2', quantity: 1 }]);
  await cancelOrder(o);
  await cancelOrder(o, 'tok-admin');
  const [r] = refundsFor(o.internalOrderId);
  assert.equal(r.status, 'refund_requested');
  assert.equal(T.db.read(`orders/${o.internalOrderId}`).paymentStatus, 'refund_requested', 'order and refund agree');
  assert.equal(refundsFor(o.internalOrderId).length, 1);
  // paid but gateway cannot be identified -> refuse to cancel (never drop the obligation silently)
  T.db.seed('orders/mystery1', { orderId: 'NB-MYSTER1', uid: 'u1', status: 'confirmed', paymentStatus: 'paid', items: [{ id: 'b2', title: 'Novel', quantity: 1 }], total: 200 });
  const m = await cancelOrder('mystery1');
  assert.equal(m.status, 409); assert.equal(T.db.read('orders/mystery1').status, 'confirmed'); assert.equal(stock('b2'), 5);
});

test('P4-6 unauthorized refund operations are rejected by the backend', async () => {
  setup({ cashfree: true });
  const o = await paidCf([{ bookId: 'b2', quantity: 1 }]); await cancelOrder(o);
  const [r] = refundsFor(o.internalOrderId);
  const before = JSON.stringify(T.db.read(`refunds/${r.id}`));
  const upd = { action: 'update_status', refundId: r.id, toStatus: 'refund_pending' };
  assert.equal((await adminRefund(upd, null)).status, 401, 'no token');
  assert.equal((await call('admin-refunds', { body: upd, headers: { authorization: 'Bearer garbage' } })).status, 401);
  assert.equal((await adminRefund(upd, 'tok-u1')).status, 403, 'the customer who owns the order');
  assert.equal((await adminRefund(upd, 'tok-u2')).status, 403);
  assert.equal((await adminRefund({ action: 'record', internalOrderId: o.internalOrderId, amount: 10, reason: 'sneaky', requestKey: 'req-key-sneaky-1' }, 'tok-u1')).status, 403);
  assert.equal((await call('admin-refunds', { method: 'GET', headers: auth('tok-admin') })).status, 405);
  assert.equal((await adminRefund({ action: 'nope' })).status, 400);
  assert.equal((await adminRefund({ ...upd, extra: 1 })).status, 400, 'unknown fields rejected');
  assert.equal(JSON.stringify(T.db.read(`refunds/${r.id}`)), before, 'nothing changed');
  assert.equal((await adminRefund(upd)).status, 200, 'the admin can');
});

test('P4-7 refund amount cannot exceed the remaining refundable amount (partials, re-open, legacy full refund)', async () => {
  setup({ cashfree: true });
  const o = await paidCf([{ bookId: 'b2', quantity: 2 }]); // total 400
  const id = o.internalOrderId;
  assert.equal((await recordRefund(id, 150)).status, 201);
  const tooMuch = await recordRefund(id, 300);
  assert.equal(tooMuch.status, 409); assert.equal(tooMuch.body.code, 'AMOUNT_EXCEEDS'); assert.equal(tooMuch.body.remaining, 250);
  for (const bad of [0, -5, 1.234, '50', null, NaN]) assert.equal((await recordRefund(id, bad)).status, 400, String(bad));
  assert.equal((await recordRefund(id, 250)).status, 201);
  assert.equal((await recordRefund(id, 0.01)).status, 409, 'nothing left');
  // customer cancels: everything is already reserved, so no second obligation is invented
  await cancelOrder(o);
  assert.equal(refundsFor(id).length, 2);
  assert.equal(T.db.read(`orders/${id}`).refundSummary.requested, 400);
  // a FAILED refund releases its amount; re-opening it must still fit
  const [a, b] = refundsFor(id).sort((x, y) => x.amount - y.amount);
  assert.equal((await setStatus(a.id, 'refund_failed', { failureReason: 'Gateway rejected it' })).status, 200);
  assert.equal((await recordRefund(id, 150, { reason: 'Re-entered after failure' })).status, 201);
  const reopen = await setStatus(a.id, 'refund_requested');
  assert.equal(reopen.status, 409); assert.equal(reopen.body.code, 'AMOUNT_EXCEEDS');
  assert.equal(b.amount, 250);
  // legacy order auto-refunded by the OLD code (no records): nothing remains
  seedRazorpay('legacyrefunded', { paymentStatus: 'refunded', status: 'cancelled' });
  const legacy = await recordRefund('legacyrefunded', 50);
  assert.equal(legacy.status, 409); assert.equal(legacy.body.code, 'AMOUNT_EXCEEDS');
});

test('P4-8 duplicate refund records are prevented (replayed request, same amount, reused gateway ID)', async () => {
  setup({ cashfree: true });
  const o = await paidCf([{ bookId: 'b2', quantity: 2 }]); const id = o.internalOrderId;
  const body = { action: 'record', internalOrderId: id, amount: 100, reason: 'Damaged cover', requestKey: 'req-key-fixed-0001' };
  const r1 = await adminRefund(body); const r2 = await adminRefund(body);
  assert.equal(r1.status, 201); assert.equal(r2.status, 200, 'replay is idempotent'); assert.equal(r2.body.refundId, r1.body.refundId);
  assert.equal(refundsFor(id).length, 1);
  assert.equal((await adminRefund({ ...body, amount: 120 })).status, 409, 'same key, different refund');
  const same = await recordRefund(id, 100);
  assert.equal(same.status, 409); assert.equal(same.body.code, 'DUPLICATE_REFUND');
  assert.equal(refundsFor(id).length, 1);
  // one gateway refund ID can belong to only one record
  const other = await recordRefund(id, 120); assert.equal(other.status, 201);
  await setStatus(r1.body.refundId, 'refund_pending', { gatewayRefundId: 'rf_SHARED001' });
  const clash = await setStatus(other.body.refundId, 'refund_pending', { gatewayRefundId: 'rf_SHARED001' });
  assert.equal(clash.status, 409); assert.equal(clash.body.code, 'DUPLICATE_GATEWAY_REFUND_ID');
  assert.equal(T.db.read(`refunds/${other.body.refundId}`).status, 'refund_requested');
  // an ID can be corrected before completion, which frees the old one
  assert.equal((await setStatus(r1.body.refundId, 'refund_failed', { failureReason: 'wrong id typed' })).status, 200);
  assert.equal((await setStatus(r1.body.refundId, 'refund_requested')).status, 200);
  assert.equal((await setStatus(r1.body.refundId, 'refund_pending', { gatewayRefundId: 'rf_CORRECT01' })).status, 200);
  assert.equal((await setStatus(other.body.refundId, 'refund_pending', { gatewayRefundId: 'rf_SHARED001' })).status, 200, 'the old id was released');
});

test('P4-9 "refunded" needs a gateway refund ID, a processing date and an explicit confirmation — a request alone never completes it', async () => {
  setup({ cashfree: true });
  const o = await paidCf([{ bookId: 'b2', quantity: 1 }]); await cancelOrder(o);
  const [r] = refundsFor(o.internalOrderId);
  assert.equal((await setStatus(r.id, 'refunded', { gatewayRefundId: 'rf_ABC123', processedAt: today(), gatewayConfirmed: true })).status, 409, 'cannot skip refund_pending');
  assert.equal((await setStatus(r.id, 'refund_pending')).status, 200, 'pending needs no id yet');
  const noId = await setStatus(r.id, 'refunded', { processedAt: today(), gatewayConfirmed: true });
  assert.equal(noId.status, 400); assert.equal(noId.body.code, 'MISSING_GATEWAY_REFUND_ID');
  const noConfirm = await setStatus(r.id, 'refunded', { gatewayRefundId: 'rf_ABC123', processedAt: today() });
  assert.equal(noConfirm.status, 400); assert.equal(noConfirm.body.code, 'CONFIRMATION_REQUIRED');
  assert.equal((await setStatus(r.id, 'refunded', { gatewayRefundId: 'rf_ABC123', gatewayConfirmed: true })).body.code, 'MISSING_PROCESSED_DATE');
  assert.equal((await setStatus(r.id, 'refunded', { gatewayRefundId: 'rf_ABC123', gatewayConfirmed: 'yes', processedAt: today() })).status, 400, 'confirmation must be a real boolean');
  for (const badId of ['a b', 'x/y', 'ab', 'a'.repeat(65)]) assert.equal((await setStatus(r.id, 'refunded', { gatewayRefundId: badId, processedAt: today(), gatewayConfirmed: true })).status, 400, badId);
  assert.equal((await setStatus(r.id, 'refunded', { gatewayRefundId: 'rf_ABC123', processedAt: '2999-01-01', gatewayConfirmed: true })).status, 400, 'future date');
  assert.equal(T.db.read(`refunds/${r.id}`).status, 'refund_pending', 'still not completed');
  assert.equal(T.db.read(`orders/${o.internalOrderId}`).paymentStatus, 'refund_pending');
  const ok = await setStatus(r.id, 'refunded', { gatewayRefundId: 'rf_ABC123', processedAt: today(), gatewayConfirmed: true });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const done = T.db.read(`refunds/${r.id}`);
  assert.equal(done.status, 'refunded'); assert.equal(done.gatewayRefundId, 'rf_ABC123'); assert.ok(done.processedAt.toMillis());
  assert.equal(T.db.read(`orders/${o.internalOrderId}`).paymentStatus, 'refunded');
  assert.equal(T.db.read(`orders/${o.internalOrderId}`).refundSummary.refunded, 200);
  assert.ok(noGatewayRefundCalls());
});

test('P4-10 invalid refund status transitions are rejected; stale updates refused; failures need a reason; history is kept', async () => {
  setup({ cashfree: true });
  const o = await paidCf([{ bookId: 'b2', quantity: 1 }]); await cancelOrder(o);
  const [r] = refundsFor(o.internalOrderId);
  for (const to of ['refunded', 'refund_requested']) assert.equal((await setStatus(r.id, to, { gatewayRefundId: 'rf_X00001', processedAt: today(), gatewayConfirmed: true })).status, 409, `requested -> ${to}`);
  assert.equal((await setStatus(r.id, 'bogus')).status, 400);
  assert.equal((await setStatus('does-not-exist', 'refund_pending')).status, 404);
  assert.equal((await setStatus(r.id, 'refund_pending', { expectedStatus: 'refund_pending' })).body.code, 'STALE_STATUS');
  const f = await setStatus(r.id, 'refund_failed'); assert.equal(f.status, 400); assert.equal(f.body.code, 'FAILURE_REASON_REQUIRED');
  assert.equal((await setStatus(r.id, 'refund_failed', { failureReason: 'Bank rejected the refund' })).status, 200);
  assert.equal(T.db.read(`orders/${o.internalOrderId}`).paymentStatus, 'refund_failed', 'a failed refund stays visible on the order');
  assert.equal((await setStatus(r.id, 'refund_pending')).status, 409, 'failed -> pending not allowed');
  assert.equal((await setStatus(r.id, 'refund_requested')).status, 200, 'but it can be re-opened');
  assert.equal(T.db.read(`refunds/${r.id}`).failureReason, null);
  assert.equal((await setStatus(r.id, 'refund_pending', { gatewayRefundId: 'rf_H00001' })).status, 200);
  assert.equal((await setStatus(r.id, 'refunded', { gatewayRefundId: 'rf_H00001', processedAt: today(), gatewayConfirmed: true })).status, 200);
  for (const to of ['refund_requested', 'refund_pending', 'refund_failed']) assert.equal((await setStatus(r.id, to, { failureReason: 'late change' })).status, 409, `refunded is terminal (-> ${to})`);
  const h = historyOf(r.id);
  assert.deepEqual(h.map((e) => e.action), ['created', 'status_changed', 'status_changed', 'status_changed', 'status_changed']);
  assert.ok(h.every((e) => e.actor && e.actor.role && e.at));
  assert.equal(h[0].actor.role, 'customer'); assert.equal(h[0].actor.email, null, 'customers recorded by uid only');
  assert.equal(h[1].actor.role, 'admin'); assert.equal(h[1].actor.email, 'admin@example.com');
  assert.deepEqual(h.slice(1).map((e) => e.toStatus), ['refund_failed', 'refund_requested', 'refund_pending', 'refunded']);
});

test('P4-11 stock is restored once even when customer and admin cancel at the same moment', async () => {
  setup({ cashfree: true });
  const o = await paidCf([{ bookId: 'b2', quantity: 3 }]); assert.equal(stock('b2'), 2);
  await Promise.all([cancelOrder(o), cancelOrder(o, 'tok-admin'), cancelOrder(o), cancelOrder(o, 'tok-admin')]);
  assert.equal(stock('b2'), 5, 'restored once (2 + 3), never 8 or 11');
  assert.equal(refundsFor(o.internalOrderId).length, 1);
  const cod = await call('create-order', { body: order({ items: [{ bookId: 'b2', quantity: 2 }] }), headers: auth('tok-u1') });
  await Promise.all([cancelOrder(cod.body), cancelOrder(cod.body), cancelOrder(cod.body, 'tok-admin')]);
  assert.equal(stock('b2'), 5);
});

test('P4-12 historical Razorpay orders: cancel records a razorpay refund for manual reconciliation; invoices keep their payment reference; no Razorpay API exists', async () => {
  setup();
  seedRazorpay('legacy1');
  const x = await cancelOrder('legacy1');
  assert.equal(x.status, 200); assert.equal(x.body.refundRequired, true); assert.equal(stock('b2'), 6);
  const [r] = refundsFor('legacy1');
  assert.equal(r.gateway, 'razorpay'); assert.equal(r.originalPaymentId, 'pay_OLD1234567'); assert.equal(r.amount, 200); assert.equal(r.status, 'refund_requested');
  assert.equal(T.db.read('orders/legacy1').razorpayPaymentId, 'pay_OLD1234567', 'historical payment record untouched');
  assert.equal((await setStatus(r.id, 'refund_pending')).status, 200);
  assert.equal((await setStatus(r.id, 'refunded', { gatewayRefundId: 'rfnd_Razor0001', processedAt: today(), gatewayConfirmed: true })).status, 200);
  assert.equal(T.db.read('orders/legacy1').paymentStatus, 'refunded');
  const g = await call('get-order', { body: { orderId: 'NB-LEGACY1', email: 'x@y.co' }, headers: auth('tok-u1') });
  assert.equal(g.status, 200); assert.equal(g.body.transactionId, 'pay_OLD1234567'); assert.equal(g.body.paymentMethod, 'razorpay');
  // legacy order that the OLD code flagged "paid_refund_failed" and that was already cancelled: admin can still record it
  seedRazorpay('legacy2', { status: 'cancelled', paymentStatus: 'paid_refund_failed' });
  const rec = await recordRefund('legacy2', 200);
  assert.equal(rec.status, 201); assert.equal(T.db.read(`refunds/${rec.body.refundId}`).gateway, 'razorpay');
  assert.equal(T.db.read('orders/legacy2').paymentStatus, 'refund_requested');
  // COD and unpaid orders have nothing to refund
  const cod = await call('create-order', { body: order(), headers: auth('tok-u1') });
  const nope = await recordRefund(cod.body.internalOrderId, 50);
  assert.equal(nope.status, 409); assert.equal(nope.body.code, 'NOT_PAID');
  assert.equal((await recordRefund('nonexistent1', 50)).status, 404);
  assert.ok(noGatewayRefundCalls());
});

test('P4-13 stock-conflict payment: obligation recorded (no refund call), order closes itself without restocking once the refund is confirmed', async () => {
  setup({ cashfree: true });
  T.db.seed('store_books/b2', { title: 'Novel', price: 200, stockQuantity: 1, gstRate: 0 });
  const a = await cashfreeOrder([{ bookId: 'b2', quantity: 1 }]); const b = await cashfreeOrder([{ bookId: 'b2', quantity: 1 }]);
  CF.addPayment(cfOrderId(a)); const pb = CF.addPayment(cfOrderId(b), { id: 'CFPAY_LOSER' });
  assert.equal((await cfVerify(a)).status, 200);
  CF.failRefund = true; // would break an automatic refund — irrelevant now
  const v = await cfVerify(b);
  assert.equal(v.status, 409); assert.equal(v.body.refunded, false); assert.equal(v.body.refundRecorded, true); assert.match(v.body.error, /manually/);
  await callCfWebhook(cfEvt(b, pb)); await cfVerify(b);
  const d = T.db.read(`orders/${b.internalOrderId}`);
  assert.equal(d.status, 'stock_conflict_needs_refund'); assert.equal(d.paymentStatus, 'refund_requested'); assert.equal(d.cashfreePaymentId, 'CFPAY_LOSER');
  const recs = refundsFor(b.internalOrderId);
  assert.equal(recs.length, 1); assert.equal(recs[0].source, 'stock_conflict'); assert.equal(recs[0].originalPaymentId, 'CFPAY_LOSER'); assert.equal(recs[0].amount, 200);
  assert.equal(stock('b2'), 0); assert.ok(noGatewayRefundCalls());
  await setStatus(recs[0].id, 'refund_pending', { gatewayRefundId: 'rf_CFLOSER1' });
  await setStatus(recs[0].id, 'refunded', { gatewayRefundId: 'rf_CFLOSER1', processedAt: today(), gatewayConfirmed: true });
  const closed = T.db.read(`orders/${b.internalOrderId}`);
  assert.equal(closed.status, 'cancelled'); assert.equal(closed.paymentStatus, 'refunded'); assert.equal(stock('b2'), 0, 'never took stock, so never restocked');
  // concurrent browser verify + webhook on a conflict: still ONE record
  setup({ cashfree: true });
  const c = await cashfreeOrder([{ bookId: 'b2', quantity: 3 }]);
  T.db.seed('store_books/b2', { title: 'Novel', price: 200, stockQuantity: 1, gstRate: 0 });
  const pc = CF.addPayment(cfOrderId(c));
  await Promise.all([cfVerify(c), callCfWebhook(cfEvt(c, pc))]);
  assert.equal(refundsFor(c.internalOrderId).length, 1); assert.equal(T.db.read(`orders/${c.internalOrderId}`).status, 'stock_conflict_needs_refund');
  // coupon conflict goes the same way
  setup({ cashfree: true }); coupon('ONCE', { usageLimit: 1 });
  const e1 = await cashfreeOrder([{ bookId: 'b2', quantity: 1 }], { couponCode: 'ONCE' }, 'tok-u1');
  const e2 = await cashfreeOrder([{ bookId: 'b2', quantity: 1 }], { couponCode: 'ONCE' }, 'tok-u2');
  CF.addPayment(cfOrderId(e1)); CF.addPayment(cfOrderId(e2));
  assert.equal((await cfVerify(e1)).status, 200);
  const lost = await cfVerify(e2);
  assert.equal(lost.status, 409); assert.equal(lost.body.refundRecorded, true);
  assert.equal(refundsFor(e2.internalOrderId).length, 1); assert.equal(T.db.read('coupons/ONCE').usageCount, 1); assert.equal(stock('b2'), 4);
  assert.ok(noGatewayRefundCalls());
});

test('P4-14 late payment on an expired order: obligation recorded once (webhook + browser), order stays cancelled, no stock, no gateway call', async () => {
  const expire = async (o) => {
    T.db.seed(`orders/${o.internalOrderId}`, { ...T.db.read(`orders/${o.internalOrderId}`), createdAt: Date.now() - 3 * 3600_000 });
    process.env.CRON_SECRET = 'cron-secret';
    assert.equal((await cron()).status, 200);
    assert.equal(T.db.read(`orders/${o.internalOrderId}`).paymentStatus, 'expired');
  };
  setup({ cashfree: true });
  const a = await cashfreeOrder([{ bookId: 'b2', quantity: 1 }]); await expire(a);
  const pa = CF.addPayment(cfOrderId(a)); CF.failRefund = true;
  const w = await callCfWebhook(cfEvt(a, pa));
  assert.equal(w.status, 200); assert.equal(w.body.latePayment, true); assert.equal(w.body.refunded, false); assert.equal(w.body.refundRecorded, true);
  await callCfWebhook(cfEvt(a, pa)); const v = await cfVerify(a);
  assert.equal(v.status, 409);
  const d = T.db.read(`orders/${a.internalOrderId}`);
  assert.equal(d.status, 'cancelled'); assert.equal(d.paymentStatus, 'refund_requested'); assert.equal(d.cashfreePaymentId, pa.cf_payment_id);
  assert.ok(d.paymentIssues.some((i) => i.type === 'late_payment'));
  const recs = refundsFor(a.internalOrderId);
  assert.equal(recs.length, 1); assert.equal(recs[0].source, 'late_payment'); assert.equal(recs[0].gateway, 'cashfree'); assert.equal(recs[0].originalPaymentId, pa.cf_payment_id);
  assert.equal(stock('b2'), 5); assert.ok(noGatewayRefundCalls());
  const b = await cashfreeOrder([{ bookId: 'b2', quantity: 1 }]); await expire(b);
  CF.addPayment(cfOrderId(b));
  const vb = await cfVerify(b);
  assert.equal(vb.status, 409); assert.equal(vb.body.refundRecorded, true); assert.match(vb.body.error, /manually/);
  assert.equal(refundsFor(b.internalOrderId).length, 1);
});

test('P4-15 the app can never call a payment-gateway refund API or bring Razorpay back (static guard)', async () => {
  const fs = await import('node:fs'); const nodePath = await import('node:path');
  const files = []; const walk = (dir) => { for (const f of fs.readdirSync(dir, { withFileTypes: true })) { const p = nodePath.join(dir, f.name); if (f.isDirectory()) walk(p); else if (/\.(js|jsx)$/.test(f.name)) files.push(p); } };
  walk(nodePath.join(ROOT, 'api')); walk(nodePath.join(ROOT, 'src'));
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8');
    assert.ok(!/refundCashfreePayment/.test(text), `${f}: refund helper reappeared`);
    assert.ok(!/\/refunds[`'"?]/.test(text.replace(/db\.collection\('refunds'\)/g, '')) || /collection\(|firestore|REFUNDS/.test(text), `${f}: possible gateway refund URL`);
    assert.ok(!/from ['"]razorpay['"]|require\(['"]razorpay['"]\)|checkout\.razorpay\.com|api\.razorpay\.com/.test(text), `${f}: Razorpay SDK/API reference`);
  }
  const pkg = JSON.parse(fs.readFileSync(nodePath.join(ROOT, 'package.json'), 'utf8'));
  assert.ok(!Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).some((d) => /razorpay/i.test(d)));
  assert.ok(!/refund/i.test(fs.readFileSync(nodePath.join(ROOT, 'api/_lib/cashfree.js'), 'utf8').replace(/\/\/.*$/gm, '')), 'cashfree.js has no refund code');
});

// ---- F-17: Cashfree order-creation idempotency ----
const cfBody = (extra = {}) => order({ paymentMethod: 'cashfree', items: [{ bookId: 'b2', quantity: 1 }], ...extra });

test('F17-1 concurrent checkout with one key -> ONE internal order, ONE Cashfree order, same session for everyone', async () => {
  setup({ cashfree: true }); process.env.CREATE_ORDER_LOCK_WAIT_MS = '5000';
  try {
    const body = cfBody({ idempotencyKey: 'idem-key-concurrent-1' });
    const rs = await Promise.all([1, 2, 3, 4].map(() => call('create-order', { body, headers: auth('tok-u1') })));
    assert.ok(rs.every((r) => r.status === 200), JSON.stringify(rs.map((r) => [r.status, r.body])));
    assert.equal(new Set(rs.map((r) => r.body.internalOrderId)).size, 1);
    assert.equal(new Set(rs.map((r) => r.body.cashfreePaymentSessionId)).size, 1);
    assert.equal(orders().length, 1); assert.equal(Object.keys(CF.orders).length, 1);
    assert.equal(CF.calls.filter((c) => c.method === 'POST' && c.path === '/orders').length, 1, 'Cashfree order created once');
    assert.equal(T.db.read('order_locks/idem-key-concurrent-1').state, 'completed');
    assert.equal(orders()[0].invoiceNumber != null, true);
    assert.ok(rs.every((r) => !r.body.accessToken), 'signed-in customers never get a guest token');
    // browser contract unchanged
    for (const k of ['internalOrderId', 'orderId', 'status', 'total', 'cashfreePaymentSessionId', 'cashfreeMode']) assert.ok(k in rs[0].body, k);
    const guest = await Promise.all([1, 2, 3].map(() => call('create-order', { body: cfBody({ idempotencyKey: 'idem-key-guest-conc-1' }), headers: { host: 'shop.example.com' } })));
    assert.ok(guest.every((r) => r.status === 200)); assert.equal(orders().length, 2);
    assert.equal(guest.filter((r) => r.body.accessToken).length, 1, 'exactly one guest token');
  } finally { delete process.env.CREATE_ORDER_LOCK_WAIT_MS; }
});

test('F17-2 uncertain Cashfree reply (order DID get created but the response was an error) -> reconciled, no duplicate order', async () => {
  setup({ cashfree: true });
  CF.failCreate = true; CF.createLands = true;
  const body = cfBody({ idempotencyKey: 'idem-key-uncertain-1' });
  const r = await call('create-order', { body, headers: auth('tok-u1') });
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.status, 'pending_payment'); assert.ok(r.body.cashfreePaymentSessionId);
  CF.failCreate = false;
  const again = await call('create-order', { body, headers: auth('tok-u1') });
  assert.equal(again.body.internalOrderId, r.body.internalOrderId);
  assert.equal(orders().length, 1); assert.equal(Object.keys(CF.orders).length, 1);
  assert.equal(orders()[0].cashfreeOrderId, orders()[0].orderId);
});

test('F17-3 Cashfree unreachable AND unconfirmable -> 500 but the key is immediately retryable and re-uses the SAME ids (never stuck, never duplicated)', async () => {
  setup({ cashfree: true });
  CF.failCreate = true; CF.failFetchOrder = true; CF.createLands = true; // order lands at Cashfree, we cannot see it
  const body = cfBody({ idempotencyKey: 'idem-key-blind-0001' });
  const r1 = await call('create-order', { body, headers: auth('tok-u1') });
  assert.equal(r1.status, 500); assert.equal(orders().length, 0);
  const lock = T.db.read('order_locks/idem-key-blind-0001');
  assert.equal(lock.state, 'creating'); assert.ok(lock.leaseUntil <= Date.now(), 'lease released: resumable now');
  CF.failCreate = false; CF.failFetchOrder = false;
  const r2 = await call('create-order', { body, headers: auth('tok-u1') });
  assert.equal(r2.status, 200, JSON.stringify(r2.body));
  assert.equal(orders().length, 1); assert.equal(Object.keys(CF.orders).length, 1, 'Cashfree de-duplicated by our stable order_id');
  assert.equal(orders()[0].orderId, lock.orderId); assert.equal(r2.body.internalOrderId, lock.internalOrderId);
  assert.equal(T.db.read('order_locks/idem-key-blind-0001').state, 'completed');
});

test('F17-4 definite Cashfree failure leaves no lock; a dead claim (expired lease) is resumed; a live claim is respected; wrong identity refused', async () => {
  setup({ cashfree: true });
  CF.failCreate = true;
  assert.equal((await call('create-order', { body: cfBody({ idempotencyKey: 'idem-key-down-0001' }) })).status, 500);
  assert.equal(T.db.list('order_locks').length, 0); assert.equal(orders().length, 0);
  CF.failCreate = false;
  // crashed attempt: claim exists, lease long expired
  T.db.seed('order_locks/idem-key-dead-0001', { state: 'creating', owner: 'uid:u1', orderId: 'NB-DEADCLAIM', internalOrderId: 'preallocated1', total: 200, leaseUntil: Date.now() - 60_000, attempts: 1 });
  const r = await call('create-order', { body: cfBody({ idempotencyKey: 'idem-key-dead-0001' }), headers: auth('tok-u1') });
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.internalOrderId, 'preallocated1'); assert.equal(r.body.orderId, 'NB-DEADCLAIM');
  assert.equal(T.db.read('order_locks/idem-key-dead-0001').attempts, 2);
  // live claim by someone else's in-flight request: refused quickly, Cashfree not touched
  process.env.CREATE_ORDER_LOCK_WAIT_MS = '0';
  try {
    const callsBefore = CF.calls.length;
    T.db.seed('order_locks/idem-key-live-0001', { state: 'creating', owner: 'uid:u1', orderId: 'NB-LIVECLAIM', internalOrderId: 'preallocated2', total: 200, leaseUntil: Date.now() + 40_000, attempts: 1 });
    const busy = await call('create-order', { body: cfBody({ idempotencyKey: 'idem-key-live-0001' }), headers: auth('tok-u1') });
    assert.equal(busy.status, 409); assert.equal(CF.calls.length, callsBefore); assert.equal(orders().length, 1);
    const stranger = await call('create-order', { body: cfBody({ idempotencyKey: 'idem-key-live-0001' }), headers: auth('tok-u2') });
    assert.equal(stranger.status, 409);
    assert.equal(T.db.read('order_locks/idem-key-live-0001').owner, 'uid:u1', 'claim untouched');
  } finally { delete process.env.CREATE_ORDER_LOCK_WAIT_MS; }
});

test('F17-5 price change between two attempts with the same key abandons the stale Cashfree order instead of charging the wrong amount', async () => {
  setup({ cashfree: true });
  CF.orders['NB-STALEAMT01'] = { order_id: 'NB-STALEAMT01', order_amount: 999, payment_session_id: 'session_stale', order_status: 'ACTIVE' };
  T.db.seed('order_locks/idem-key-stale-0001', { state: 'creating', owner: 'uid:u1', orderId: 'NB-STALEAMT01', internalOrderId: 'preallocated3', total: 999, leaseUntil: Date.now() - 1000, attempts: 1 });
  const r = await call('create-order', { body: cfBody({ idempotencyKey: 'idem-key-stale-0001' }), headers: auth('tok-u1') });
  assert.equal(r.status, 409); assert.equal(orders().length, 0); assert.equal(T.db.read('order_locks/idem-key-stale-0001').state, 'abandoned');
  const retry = await call('create-order', { body: cfBody({ idempotencyKey: 'idem-key-stale-0001' }), headers: auth('tok-u1') });
  assert.equal(retry.status, 200, JSON.stringify(retry.body)); assert.notEqual(retry.body.orderId, 'NB-STALEAMT01'); assert.equal(retry.body.total, 200);
});

test('F17-6 cron removes dead checkout claims but never a live one or a completed lock', async () => {
  setup({ cashfree: true }); process.env.CRON_SECRET = 'cron-secret';
  try {
    T.db.seed('order_locks/dead-creating', { state: 'creating', leaseUntil: Date.now() - 2 * 3600_000 });
    T.db.seed('order_locks/dead-abandoned', { state: 'abandoned', leaseUntil: Date.now() - 2 * 3600_000 });
    T.db.seed('order_locks/live-creating', { state: 'creating', leaseUntil: Date.now() + 30_000 });
    T.db.seed('order_locks/done', { state: 'completed', orderRef: 'orders/x' });
    T.db.seed('order_locks/legacy-cod', { orderRef: 'orders/y' });
    const r = await cron(); assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.locksPurged, 2);
    assert.deepEqual(T.db.list('order_locks').sort(), ['order_locks/done', 'order_locks/legacy-cod', 'order_locks/live-creating']);
  } finally { delete process.env.CRON_SECRET; }
});

test('F17-7 COD checkout is unaffected: still instant, idempotent, one decrement', async () => {
  setup();
  const b = order({ items: [{ bookId: 'b2', quantity: 2 }], idempotencyKey: 'idem-key-cod-p4-001' });
  const rs = await Promise.all([call('create-order', { body: b }), call('create-order', { body: b })]);
  assert.ok(rs.every((r) => r.status === 200)); assert.equal(orders().length, 1); assert.equal(stock('b2'), 3);
  assert.equal(rs[0].body.status, 'confirmed');
});

// ===================== COD POLICY (admin settings: OTP, max value, daily cap) =====================
const cod = (o) => T.db.seed('settings/cod', { enabled: true, requirePhoneOtp: false, maxOrderValue: 0, maxOrdersPerDay: 0, ...o });
test('C1 COD switched off by admin -> 403; online payment unaffected', async () => {
  setup({ cashfree: true }); cod({ enabled: false });
  assert.equal((await call('create-order', { body: order(), headers: auth('tok-u1') })).status, 403);
  assert.equal((await call('create-order', { body: order({ paymentMethod: 'cashfree' }) })).status, 200);
});
test('C2 Phone OTP required: guest 401, account without verified phone 403, mismatched phone 403, matching verified phone 200', async () => {
  setup(); cod({ requirePhoneOtp: true });
  assert.equal((await call('create-order', { body: order() })).status, 401, 'guest');
  assert.equal((await call('create-order', { body: order(), headers: auth('tok-u2') })).status, 403, 'no phone claim');
  const other = { shippingInfo: { ...SHIP, phone: '9123456780' } };
  assert.equal((await call('create-order', { body: order(other), headers: auth('tok-u1') })).status, 403, 'phone differs from verified one');
  assert.equal((await call('create-order', { body: order(), headers: auth('tok-u1') })).status, 200, 'verified phone matches');
});
test('C3 Safe defaults when settings/cod is missing: OTP + limits apply', async () => {
  setup(); T.db.docs.delete('settings/cod');
  assert.equal((await call('create-order', { body: order() })).status, 401);
  assert.equal((await call('create-order', { body: order(), headers: auth('tok-u1') })).status, 200);
});
test('C4 Max COD order value enforced; online payment for the same order is not', async () => {
  setup({ cashfree: true }); cod({ maxOrderValue: 150 });
  const big = { items: [{ bookId: 'b2', quantity: 1 }] }; // Rs 200
  const r = await call('create-order', { body: order(big), headers: auth('tok-u1') });
  assert.equal(r.status, 400); assert.match(r.body.error, /150/);
  assert.equal((await call('create-order', { body: order() , headers: auth('tok-u1') })).status, 200, 'Rs 100 order is allowed');
  assert.equal((await call('create-order', { body: order({ ...big, paymentMethod: 'cashfree' }) })).status, 200);
});
test('C5 Daily COD cap per phone/account -> 429 on the next order; stock untouched by the refused one', async () => {
  setup(); cod({ maxOrdersPerDay: 2 });
  assert.equal((await call('create-order', { body: order(), headers: auth('tok-u1') })).status, 200);
  assert.equal((await call('create-order', { body: order(), headers: auth('tok-u1') })).status, 200);
  assert.equal((await call('create-order', { body: order(), headers: auth('tok-u1') })).status, 429);
  assert.equal(stock(), 8);
  // a different account using the SAME phone number is capped too
  assert.equal((await call('create-order', { body: order(), headers: auth('tok-u2') })).status, 429);
});
test('C6 Daily COD cap is atomic under concurrency', async () => {
  setup(); cod({ maxOrdersPerDay: 2 });
  const rs = await Promise.all(Array.from({ length: 6 }, () => call('create-order', { body: order(), headers: auth('tok-u1') })));
  assert.equal(rs.filter((r) => r.status === 200).length, 2, rs.map((r) => r.status).join(','));
  assert.equal(stock(), 8);
});
test('C7 Cashfree webhook: unconfigured in production -> 500 (not a silent 200); dev stays 200; GET -> 405', async () => {
  setup({ production: true });
  const call1 = async (method = 'POST') => {
    const req = Readable.from([Buffer.from('{}')]); req.method = method; req.headers = { 'x-real-ip': '9.9.9.9' };
    const res = mockRes(); await H['cashfree-webhook'](req, res); return res.statusCode;
  };
  assert.equal(await call1(), 500);
  setup(); assert.equal(await call1(), 200);
  assert.equal(await call1('GET'), 405);
});
// ===================== CRON: expire stale pending_payment orders =====================
const cron = (secret = 'cron-secret', method = 'GET') => call('cron-expire-orders', { method, headers: secret === null ? {} : { authorization: `Bearer ${secret}` } });
test('K1 Cron: closed without CRON_SECRET (503) and with a wrong one (401)', async () => {
  setup(); delete process.env.CRON_SECRET;
  assert.equal((await cron()).status, 503);
  process.env.CRON_SECRET = 'cron-secret';
  try { assert.equal((await cron('wrong')).status, 401); assert.equal((await cron(null)).status, 401); } finally { delete process.env.CRON_SECRET; }
});
test('K2 Cron: cancels only OLD pending_payment orders and leaves confirmed/fresh ones', async () => {
  setup(); process.env.CRON_SECRET = 'cron-secret';
  try {
    const old = Date.now() - 3 * 3600_000;
    T.db.seed('orders/old1', { status: 'pending_payment', createdAt: old, orderId: 'NB-OLD1' });
    T.db.seed('orders/fresh1', { status: 'pending_payment', createdAt: Date.now(), orderId: 'NB-FRESH1' });
    T.db.seed('orders/conf1', { status: 'confirmed', createdAt: old, orderId: 'NB-CONF1' });
    const r = await cron();
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(T.db.read('orders/old1').status, 'cancelled');
    assert.equal(T.db.read('orders/old1').paymentStatus, 'expired');
    assert.equal(T.db.read('orders/fresh1').status, 'pending_payment');
    assert.equal(T.db.read('orders/conf1').status, 'confirmed');
  } finally { delete process.env.CRON_SECRET; }
});

test('K3 Cron reconciles before expiring: an old pending order that Cashfree says is PAID is confirmed, not cancelled', async () => {
  setup({ cashfree: true }); process.env.CRON_SECRET = 'cron-secret';
  try {
    const o = await cashfreeOrder([{ bookId: 'b2', quantity: 2 }]);
    const p = CF.addPayment(cfOrderId(o));
    T.db.seed(`orders/${o.internalOrderId}`, { ...T.db.read(`orders/${o.internalOrderId}`), createdAt: Date.now() - 3 * 3600_000 });
    const r = await cron();
    assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.reconciled, 1); assert.equal(r.body.cancelled, 0);
    const d = T.db.read(`orders/${o.internalOrderId}`);
    assert.equal(d.status, 'confirmed'); assert.equal(d.confirmedVia, 'cron'); assert.equal(d.cashfreePaymentId, p.cf_payment_id);
    assert.equal(stock('b2'), 3);
    assert.equal((await cron()).body.reconciled, 0, 'second run is a no-op');
    assert.equal(stock('b2'), 3);
  } finally { delete process.env.CRON_SECRET; }
});
test('K4 Cron never cancels an order whose payment is still PENDING or whose status it cannot determine', async () => {
  setup({ cashfree: true }); process.env.CRON_SECRET = 'cron-secret';
  try {
    const pend = await cashfreeOrder([{ bookId: 'b2', quantity: 1 }]);
    CF.addPayment(cfOrderId(pend), { status: 'PENDING' });
    const unk = await cashfreeOrder([{ bookId: 'b2', quantity: 1 }]);
    const unpaid = await cashfreeOrder([{ bookId: 'b2', quantity: 1 }]);
    for (const o of [pend, unk, unpaid]) T.db.seed(`orders/${o.internalOrderId}`, { ...T.db.read(`orders/${o.internalOrderId}`), createdAt: Date.now() - 3 * 3600_000 });
    // Cashfree is down for the whole run: nothing may be cancelled.
    CF.failFetch = true;
    let r = await cron();
    assert.equal(r.body.cancelled, 0); assert.equal(r.body.errors, 3);
    for (const o of [pend, unk, unpaid]) assert.equal(T.db.read(`orders/${o.internalOrderId}`).status, 'pending_payment');
    // Cashfree back: PENDING is skipped, the genuinely unpaid orders expire.
    CF.failFetch = false;
    r = await cron();
    assert.equal(r.body.skipped, 1); assert.equal(r.body.cancelled, 2);
    assert.equal(T.db.read(`orders/${pend.internalOrderId}`).status, 'pending_payment');
    assert.equal(T.db.read(`orders/${unpaid.internalOrderId}`).paymentStatus, 'expired');
    assert.equal(stock('b2'), 5, 'unpaid orders never held stock');
  } finally { delete process.env.CRON_SECRET; }
});
test('K5 Cron purges expired bookkeeping only (old COD counters, old rate-limit windows, old webhook markers) and is GET-only', async () => {
  setup(); process.env.CRON_SECRET = 'cron-secret';
  try {
    const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
    T.db.seed('cod_usage/2020-01-01_phone_9876543210', { count: 3, day: '2020-01-01' });
    T.db.seed(`cod_usage/${today}_phone_9876543210`, { count: 1, day: today });
    T.db.seed('rate_limits/old', { windowStart: Date.now() - 48 * 3600_000, count: 5 });
    T.db.seed('rate_limits/new', { windowStart: Date.now(), count: 1 });
    T.db.seed('webhook_events/cf_old', { processedAt: Date.now() - 40 * 86_400_000 });
    T.db.seed('webhook_events/cf_new', { processedAt: Date.now() });
    const r = await cron();
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.purged, { cod_usage: 1, rate_limits: 1, webhook_events: 1 });
    assert.ok(!T.db.read('cod_usage/2020-01-01_phone_9876543210') && T.db.read(`cod_usage/${today}_phone_9876543210`));
    assert.ok(!T.db.read('rate_limits/old') && T.db.read('rate_limits/new'));
    assert.ok(!T.db.read('webhook_events/cf_old') && T.db.read('webhook_events/cf_new'));
    assert.equal((await cron('cron-secret', 'POST')).status, 405);
  } finally { delete process.env.CRON_SECRET; }
});
