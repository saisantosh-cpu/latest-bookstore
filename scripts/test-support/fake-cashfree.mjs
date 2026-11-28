// TEST-ONLY fake of the Cashfree PG REST API (sandbox.cashfree.com/pg).
// Installs a fetch interceptor for *.cashfree.com; every other URL falls
// through to whatever fetch was already in place.
const C = (globalThis.__CF__ = globalThis.__CF__ || {});
C.reset = () => {
  C.orders = {};     // order_id -> { order_id, order_amount, ..., payment_session_id }
  C.payments = {};   // order_id -> [ { cf_payment_id, payment_status, payment_amount, payment_currency } ]
  C.refunds = [];
  C.failRefund = false; C.failCreate = false; C.failFetchOrder = false; C.createLands = false; C.failFetch = false; C.seq = 0; C.calls = [];
};
C.reset();

// Test helper: record a payment attempt against an order.
C.addPayment = (orderId, { status = 'SUCCESS', id, amount, currency = 'INR' } = {}) => {
  const o = C.orders[orderId];
  const p = { cf_payment_id: id || `CFPAY${String(++C.seq).padStart(6, '0')}`, payment_status: status, payment_amount: amount ?? o.order_amount, payment_currency: currency };
  (C.payments[orderId] = C.payments[orderId] || []).push(p);
  return p;
};

const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

if (!globalThis.__CF_FETCH_INSTALLED__) {
  globalThis.__CF_FETCH_INSTALLED__ = true;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (!/\.cashfree\.com\/pg\//.test(u)) return realFetch(url, opts);
    const path = u.split('/pg')[1];
    const method = opts.method || 'GET';
    const body = opts.body ? JSON.parse(opts.body) : undefined;
    C.calls.push({ method, path, headers: opts.headers, body });
    if (!opts.headers?.['x-client-id'] || !opts.headers?.['x-client-secret'] || !opts.headers?.['x-api-version']) return json(401, { message: 'auth' });

    if (method === 'POST' && path === '/orders') {
      if (C.failCreate) {
        if (C.createLands && !C.orders[body.order_id]) C.orders[body.order_id] = { ...body, cf_order_id: `cf_${++C.seq}`, payment_session_id: `session_FAKE_${body.order_id}`, order_status: 'ACTIVE' };
        return json(500, { message: 'cashfree down' });
      }
      if (C.orders[body.order_id]) return json(409, { message: 'order_id already exists' });
      C.orders[body.order_id] = { ...body, cf_order_id: `cf_${++C.seq}`, payment_session_id: `session_FAKE_${body.order_id}`, order_status: 'ACTIVE' };
      return json(200, C.orders[body.order_id]);
    }
    let m = path.match(/^\/orders\/([^/]+)$/);
    if (method === 'GET' && m) {
      if (C.failFetchOrder) return json(500, { message: 'cashfree down' });
      const found = C.orders[decodeURIComponent(m[1])];
      return found ? json(200, found) : json(404, { message: 'order_not_found' });
    }
    m = path.match(/^\/orders\/([^/]+)\/payments$/);
    if (method === 'GET' && m) {
      if (C.failFetch) return json(500, { message: 'cashfree down' });
      return json(200, C.payments[decodeURIComponent(m[1])] || []);
    }
    m = path.match(/^\/orders\/([^/]+)\/refunds$/);
    if (method === 'POST' && m) {
      if (C.failRefund) return json(500, { message: 'refund failure' });
      const orderId = decodeURIComponent(m[1]);
      if (C.refunds.some((r) => r.order_id === orderId)) return json(400, { message: 'already refunded' });
      const r = { cf_refund_id: `rf_${C.refunds.length + 1}`, order_id: orderId, refund_amount: body.refund_amount, refund_status: 'PENDING' };
      C.refunds.push(r);
      return json(200, r);
    }
    return json(404, { message: 'unknown fake route' });
  };
}
