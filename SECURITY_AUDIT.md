# SECURITY_AUDIT.md

> **Note:** no `SECURITY_AUDIT.md` was present in the uploaded `bookstore-phase2-3.zip`, so this file was created
> fresh and contains the **Phase 4 section only**. Findings and results from earlier phases were not available
> and have not been reconstructed — merge this section into your existing audit file.

---

## Phase 4 — Order, inventory and manual-refund security

**Decision implemented:** all refunds are handled **manually** in the payment-gateway dashboards. Cashfree is the only
gateway for new payments; historical Razorpay orders are reconciled manually. The application only *tracks* refunds.

### Validation results (run in this environment)

| Command | Result |
|---|---|
| `npm run lint` | 0 errors, 28 warnings (all pre-existing, none in files changed/added in Phase 4) |
| `npm run build` | passes |
| `npm run test:gst` | 7 / 7 pass |
| `npm run test:api` | **92 / 92 pass** (80 existing: 11 rewritten because they asserted automatic refunds; 22 new Phase 4 / F-17 tests) |
| `npm run test:rules` | **NOT RUN** — needs the Firebase emulator (CLI not installed, emulator download blocked in this sandbox). 14 new rules checks were added to `scripts/rules-test.mjs`; run them before deploying. |

### What changed

1. **No automatic refunds anywhere.** `refundCashfreePayment` was deleted from `api/_lib/cashfree.js`; the three code
   paths that called it (cancellation, stock/coupon conflict after payment, late payment) now *record* a refund
   obligation instead. A static test (`P4-15`) fails if a gateway refund helper, a refund URL, the Razorpay SDK, or a
   `razorpay` dependency ever reappears.
2. **Refund tracking** (`api/_lib/refunds.js`, `api/admin-refunds.js`, collection `refunds`, sub-collection `history`):
   states `refund_requested → refund_pending → refunded | refund_failed` (failed can be re-opened); records gateway,
   original payment ID, amount, reason, gateway refund ID, processing date, requester; append-only history of every change.
   `refunded` requires gateway refund ID + processing date + explicit "checked the gateway dashboard" confirmation, and
   can only be reached from `refund_pending`. All rules are enforced server-side inside Firestore transactions.
3. **Cancellation / inventory consistency** (`api/cancel-order.js`): order status change, **stock restoration (once)** and
   the **refund obligation** are one transaction. Interruption leaves nothing half-done; retry is safe. Stock restoration
   and refund processing are independent concerns (stock is restored at cancellation; the refund is processed later).
   An unprocessed obligation stays visible (order `paymentStatus` mirrors it; red banner for legacy orders without a record).
4. **F-17 — Cashfree create-order idempotency** (`api/create-order.js`): the lock is claimed *before* Cashfree is called,
   with a 45 s lease and stable ids (`orderId` doubles as Cashfree `order_id`; internal order id pre-allocated).
   Concurrent same-key requests wait and return the same order; an uncertain Cashfree reply is reconciled by fetching the
   order (new read-only `fetchCashfreeOrder`); a dead claim is resumed after the lease; a price change between attempts
   abandons the stale Cashfree order; the cron purges dead claims. Response shape is unchanged.
5. **Historical Razorpay:** records untouched; cancellation records a `razorpay` refund for manual reconciliation;
   invoices / `get-order` still show `razorpayPaymentId`. No SDK, no API calls.

### Schema changes (all additive)

* New collection `refunds/{id}` and `refunds/{id}/history/{id}`; new collection `refund_gateway_ids/{gateway}__{id}`.
* `orders`: new optional fields `refundSummary {requested,pending,refunded,failed}`, `refundUpdatedAt`, `cancelledBy`;
  new `paymentStatus` values `refund_requested`, `refund_pending`, `refund_failed`, `partially_refunded` (existing values kept).
* `order_locks`: new optional fields `state`, `owner`, `orderId`, `internalOrderId`, `total`, `leaseUntil`, `attempts`.
  Locks without `state` (older locks, COD) are treated as completed.
* `firestore.rules`: `refunds` + `history` admin-read / no client write; `refund_gateway_ids` no access. **No new indexes.**

### Behaviour changes to be aware of

* A payment that hits a stock/coupon conflict now leaves the order as `stock_conflict_needs_refund` (previously it became
  `cancelled` after an automatic refund). When the refund is confirmed `refunded`, the order closes itself to `cancelled`
  **without restocking** (stock was never taken).
* Customer/admin API messages change from "refunded automatically" to "recorded and will be processed manually".
* Cancelling a paid order whose gateway cannot be determined is refused (409) rather than losing the obligation.

### Remaining risks

* **Manual process is the control.** The app cannot verify a gateway refund (by design). An admin could enter a wrong ID or
  falsely confirm; mitigations are the mandatory confirmation, unique gateway IDs, and the audit history — not reconciliation.
* **Rules tests unexecuted** (see above). The in-memory Firestore fake does not model real transaction contention or
  query-range locking; the concurrency tests prove the logic, not production behaviour. Exercise on staging.
* **No customer notification** when a refund is processed; customers see the order `paymentStatus` only.
* Legacy orders flagged `paid_refund_failed` by the old code need an admin to record a refund (the Refunds tab lists them).
* `refunded` is two admin steps (`pending` then `refunded`) by design.
* The same-key waiter holds a serverless function up to 6 s (`CREATE_ORDER_LOCK_WAIT_MS`, default 6000); keep it under
  your platform's function time limit.

### Manual configuration required

1. Deploy `firestore.rules` (Firebase console or `firebase deploy --only firestore:rules`).
2. Run `npm run test:rules` against the emulator.
3. Admin → Refunds: record refunds for any orders listed in the red "no refund record" box.
4. Optional env var: `CREATE_ORDER_LOCK_WAIT_MS`. No other new configuration.
