
const BASE_URL = process.env.TEST_BASE_URL || 'http://localhost:3000';
const TEST_BOOK_ID = process.env.TEST_BOOK_ID || 'REPLACE_WITH_A_REAL_BOOK_ID';
const TEST_NAMESPACE = `run-${Date.now()}`;

let passed = 0;
let failed = 0;

function report(name, ok, detail = '') {
  if (ok) {
    passed++;
    console.log(`✅ PASS — ${name}`);
  } else {
    failed++;
    console.log(`❌ FAIL — ${name}${detail ? ` (${detail})` : ''}`);
  }
}

const sampleShipping = {
  name: 'Test Customer',
  email: `test-${Date.now()}@example.com`,
  phone: '9876543210',
  address: '123 Test Lane',
  city: 'Testville',
  zip: '600001',
};

async function requestJson(path, body, headers = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
    body: JSON.stringify(body),
  });

  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function createOrder(body) {
  return requestJson('/api/create-order', body, {
    'x-test-rate-limit-namespace': TEST_NAMESPACE,
  });
}

function describeResponse(result) {
  return `status=${result.status}, error=${result.data?.error || 'none'}`;
}

async function run() {
  console.log(`\nRunning checkout security tests against ${BASE_URL}\n`);

  if (TEST_BOOK_ID === 'REPLACE_WITH_A_REAL_BOOK_ID') {
    console.error('Set TEST_BOOK_ID to a real document ID from store_books.');
    process.exitCode = 1;
    return;
  }

  // 1. Missing shipping information must be rejected.
  {
    const result = await createOrder({
      items: [{ bookId: TEST_BOOK_ID, quantity: 1 }],
      shippingInfo: {},
      paymentMethod: 'cod',
      idempotencyKey: `test-${Date.now()}-1`,
    });

    report(
      'Missing shipping info is rejected',
      result.status === 400,
      describeResponse(result)
    );
  }

  // 2. Excessive quantity must be rejected.
  {
    const result = await createOrder({
      items: [{ bookId: TEST_BOOK_ID, quantity: 999 }],
      shippingInfo: sampleShipping,
      paymentMethod: 'cod',
      idempotencyKey: `test-${Date.now()}-2`,
    });

    report(
      'Excessive quantity is rejected',
      result.status === 400,
      describeResponse(result)
    );
  }

  // 3. A nonexistent book must be rejected.
  {
    const result = await createOrder({
      items: [{ bookId: 'this-book-does-not-exist-xyz', quantity: 1 }],
      shippingInfo: sampleShipping,
      paymentMethod: 'cod',
      idempotencyKey: `test-${Date.now()}-3`,
    });

    report(
      'Nonexistent book is rejected',
      result.status === 409,
      describeResponse(result)
    );
  }

  // 4. The API must not accept a client-supplied price.
  {
    const result = await createOrder({
      items: [{ bookId: TEST_BOOK_ID, quantity: 1, price: 1 }],
      shippingInfo: sampleShipping,
      paymentMethod: 'cod',
      idempotencyKey: `test-${Date.now()}-4`,
    });

    report(
      'Client-supplied price is rejected',
      result.status === 400,
      describeResponse(result)
    );
  }

  // 5. Reusing the same idempotency key must not create a second order.
  {
    const key = `test-${Date.now()}-5`;

    const payload = {
      items: [{ bookId: TEST_BOOK_ID, quantity: 1 }],
      shippingInfo: sampleShipping,
      paymentMethod: 'cod',
      idempotencyKey: key,
    };

    const first = await createOrder(payload);
    const second = await createOrder(payload);

    const sameOrder =
      first.status === 200 &&
      second.status === 200 &&
      typeof first.data.internalOrderId === 'string' &&
      first.data.internalOrderId.length > 0 &&
      first.data.internalOrderId === second.data.internalOrderId;

    report(
      'Duplicate idempotency key returns the same order',
      sameOrder,
      `first: ${describeResponse(first)}; second: ${describeResponse(second)}`
    );
  }

  // 6. A nonexistent coupon must be rejected.
  {
    const result = await createOrder({
      items: [{ bookId: TEST_BOOK_ID, quantity: 1 }],
      couponCode: 'THIS-CODE-DOES-NOT-EXIST',
      shippingInfo: sampleShipping,
      paymentMethod: 'cod',
      idempotencyKey: `test-${Date.now()}-6`,
    });

    report(
      'Invalid coupon code is rejected',
      result.status === 400,
      describeResponse(result)
    );
  }

  // 7. A forged Cashfree webhook signature must not be accepted, and the
  //    browser verify endpoint must not accept client-supplied payment details.
  {
    const result = await requestJson(
      '/api/cashfree-webhook',
      { type: 'PAYMENT_SUCCESS_WEBHOOK', data: {} },
      { 'x-webhook-signature': 'Zm9yZ2Vk', 'x-webhook-timestamp': String(Date.now()) }
    );

    report(
      'Forged payment-notification signature is rejected',
      result.status === 400 || (result.status === 200 && Boolean(result.data?.skipped)),
      describeResponse(result)
    );

    const verify = await requestJson('/api/verify-cashfree-payment', {
      internalOrderId: 'fake-internal-id',
      payment_status: 'SUCCESS',
    });

    report(
      'Client-supplied payment details are rejected',
      verify.status === 400,
      describeResponse(verify)
    );
  }

  // 8. Guest order lookup must require a second identifying factor.
  {
    const result = await requestJson('/api/get-order', {
      orderId: 'NB-000000',
    });

    report(
      'Guest order lookup requires an identifying factor',
      result.status === 400,
      describeResponse(result)
    );
  }

  // 9. GET must not expose order lookup parameters in a query string.
  {
    const res = await fetch(
      `${BASE_URL}/api/get-order?orderId=NB-000000&email=a%40b.co`
    );

    report(
      'GET /api/get-order is refused',
      res.status === 405,
      `got ${res.status}`
    );
  }

  // 10. Concurrency test.
  // For a meaningful last-copy test, TEST_BOOK_ID must have exactly
  // one unit of stock before these two distinct orders are submitted.
  console.log('\nRunning concurrent last-copy test...');

  {
    const timestamp = Date.now();

    const payloadA = {
      items: [{ bookId: TEST_BOOK_ID, quantity: 1 }],
      shippingInfo: sampleShipping,
      paymentMethod: 'cod',
      idempotencyKey: `test-${timestamp}-race-A`,
    };

    const payloadB = {
      items: [{ bookId: TEST_BOOK_ID, quantity: 1 }],
      shippingInfo: {
        ...sampleShipping,
        email: `race-${timestamp}@example.com`,
      },
      paymentMethod: 'cod',
      idempotencyKey: `test-${timestamp}-race-B`,
    };

    const [resultA, resultB] = await Promise.all([
      createOrder(payloadA),
      createOrder(payloadB),
    ]);

    const successCount = [resultA, resultB].filter(
      (result) => result.status === 200
    ).length;

    const conflictCount = [resultA, resultB].filter(
      (result) => result.status === 409
    ).length;

    report(
      'Concurrent last-copy orders do not oversell stock',
      successCount === 1 && conflictCount === 1,
      `A: ${describeResponse(resultA)}; B: ${describeResponse(resultB)}. Expected one 200 and one 409.`
    );
  }

  console.log(`\n${passed} passed, ${failed} failed.\n`);

  if (failed > 0) {
    process.exitCode = 1;
  }
}

run().catch((error) => {
  console.error('Security test script crashed:', error);
  process.exitCode = 1;
});
