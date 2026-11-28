/**
 * Real, legally-defensible sequential invoice numbers — SLV-2026-000127,
 * SLV-2026-000128, ... — never reused, never colliding, and resetting to
 * 000001 at the start of each calendar year (by India Standard Time, since
 * that's the store's own business day).
 *
 * The counter lives in Firestore at counters/invoices_{year}, and is only
 * ever read+incremented from WITHIN the same transaction that creates the
 * order document (see create-order.js). That's what makes numbers
 * collision-free: Firestore retries a transaction whenever a document it
 * read changes before it commits, so two concurrent checkouts can never
 * walk away with the same number — the loser re-reads the now-updated
 * counter and gets the next one instead.
 *
 * Must be called with all of this transaction's OTHER reads not yet done as
 * writes (Firestore requires all reads before any writes in a transaction) —
 * call it early, alongside the transaction's other tx.get() calls.
 */

const INVOICE_PREFIX = 'SLV';
const PAD_LENGTH = 6;

const currentInvoiceYear = () => {
  // India Standard Time is UTC+5:30, fixed (no DST) — safe to compute this
  // way without a timezone library.
  const istMs = Date.now() + 5.5 * 60 * 60 * 1000;
  return new Date(istMs).getUTCFullYear();
};

/**
 * @param {FirebaseFirestore.Transaction} tx
 * @param {FirebaseFirestore.Firestore} db
 * @returns {Promise<{ invoiceNumber: string, counterRef: FirebaseFirestore.DocumentReference, nextCount: number }>}
 *   Call `tx.set(counterRef, { count: nextCount, year }, { merge: true })`
 *   yourself, alongside this transaction's other writes.
 */
export async function getNextInvoiceNumber(tx, db) {
  const year = currentInvoiceYear();
  const counterRef = db.collection('counters').doc(`invoices_${year}`);
  const counterSnap = await tx.get(counterRef);
  const nextCount = (counterSnap.exists ? counterSnap.data().count || 0 : 0) + 1;
  const invoiceNumber = `${INVOICE_PREFIX}-${year}-${String(nextCount).padStart(PAD_LENGTH, '0')}`;
  return { invoiceNumber, counterRef, nextCount, year };
}
