// Run: npm run test:gst  (no Firebase or network needed)
import assert from 'node:assert/strict';
import { computeItemTax, round2 } from '../api/_lib/tax.js';
import { getNextInvoiceNumber } from '../api/_lib/invoiceNumber.js';
import { amountInWords } from '../src/utils/amountInWords.js';

let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log(`  ok  ${name}`); };
const cart = (...rows) => rows.map(([price, quantity, gstRate]) => ({ price, quantity, gstRate }));
const subtotalOf = (items) => items.reduce((s, i) => s + i.price * i.quantity, 0);

await test('0% book + 12% item, 10% discount shared proportionally', () => {
  const items = cart([450, 2, 0], [500, 1, 12]);
  const r = computeItemTax(items, subtotalOf(items), 140, false);
  assert.equal(r.items[0].taxableAmount, 810);
  assert.equal(r.items[1].taxableAmount, 450);
  assert.equal(r.tax, 54);
});

await test('gstFree coupon zeroes tax but keeps item prices', () => {
  const items = cart([450, 2, 5], [500, 1, 18]);
  const r = computeItemTax(items, subtotalOf(items), 100, true);
  assert.equal(r.tax, 0);
  assert.ok(r.items.every((i) => i.taxAmount === 0));
});

await test('per-item discount shares always add up to the discount exactly', () => {
  const items = cart([33, 1, 5], [33, 1, 5], [34, 1, 5]);
  const r = computeItemTax(items, 100, 33, false);
  assert.equal(round2(r.items.reduce((s, i) => s + i.taxableAmount, 0)), 67);
});

await test('bad GST rates are clamped to 0-100', () => {
  const r = computeItemTax(cart([100, 1, 1800], [100, 1, -5]), 200, 0, false);
  assert.equal(r.items[0].taxAmount, 100);
  assert.equal(r.items[1].taxAmount, 0);
});

await test('100% discount leaves nothing to tax', () => {
  const r = computeItemTax(cart([200, 1, 18]), 200, 200, false);
  assert.equal(r.tax, 0);
});

await test('amount in words (Indian lakh/crore system)', () => {
  assert.equal(amountInWords(997.5), 'Rupees Nine Hundred Ninety-Seven and Fifty Paise Only');
  assert.equal(amountInWords(100000), 'Rupees One Lakh Only');
  assert.equal(amountInWords(10000000), 'Rupees One Crore Only');
  assert.equal(amountInWords(0), 'Rupees Zero Only');
  assert.equal(amountInWords(0.5), 'Rupees Zero and Fifty Paise Only');
  assert.equal(amountInWords(1234567.89), 'Rupees Twelve Lakh Thirty-Four Thousand Five Hundred Sixty-Seven and Eighty-Nine Paise Only');
});

await test('invoice numbers are sequential, zero-padded, and continue from the counter', async () => {
  let doc = null;
  const tx = { get: async () => ({ exists: !!doc, data: () => doc }) };
  const db = { collection: () => ({ doc: () => ({}) }) };
  const year = new Date(Date.now() + 5.5 * 3600 * 1000).getUTCFullYear();
  const a = await getNextInvoiceNumber(tx, db);
  assert.equal(a.invoiceNumber, `SLV-${year}-000001`);
  doc = { count: 126 };
  const b = await getNextInvoiceNumber(tx, db);
  assert.equal(b.invoiceNumber, `SLV-${year}-000127`);
});

console.log(`\n${passed} tests passed`);
