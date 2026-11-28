/**
 * Per-item GST calculation.
 *
 * Every order item carries its own gstRate (a percentage, e.g. 0 for books,
 * 5/12/18/28 for other product types — see AdminDashboard.jsx's per-product
 * "GST rate" field, stored on the store_books document). A single flat
 * TAX_RATE is no longer correct once a cart can mix a 0% book with, say, a
 * 12% calculator or 5% PPE item.
 *
 * A percentage-off coupon discount is applied to the *order* as a whole, not
 * to any one item, so — to tax each item on what it actually, proportionally
 * cost after the discount — the discount is allocated across items in
 * proportion to each item's share of the pre-discount subtotal. GST is then
 * computed on each item's own discounted (taxable) amount at its own rate.
 *
 * A gstFree coupon (see couponRedeem.js / AdminCoupons.jsx) zeroes tax
 * entirely, regardless of any item's own rate — item prices themselves are
 * unaffected.
 *
 * Money here is kept to 2 decimal places (paise precision), since GST line
 * amounts are legally meaningful even below a whole rupee (e.g. ₹23.75).
 */

export const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

/**
 * @param {Array<object>} items - each with at least {price, quantity, gstRate}
 * @param {number} subtotal - sum of price*quantity across items, BEFORE discount
 * @param {number} discountAmount - the order-level discount to allocate proportionally
 * @param {boolean} gstFree - if true, tax is zero regardless of item rates
 * @returns {{ items: Array<object>, tax:number }}
 *   `items` is the input array, same order/length, each spread with
 *   `taxableAmount` and `taxAmount` added (all other fields on each item —
 *   id, title, price, quantity, selectedSize, gstRate — pass through
 *   unchanged, so this can be stored directly on the order document).
 */
export function computeItemTax(items, subtotal, discountAmount, gstFree) {
  let runningDiscount = 0;
  const taxedItems = items.map((item, idx) => {
    const lineAmount = item.price * item.quantity;
    // Allocate the order-level discount proportionally to this item's share
    // of the subtotal. The last item absorbs any leftover paise from
    // rounding, so the per-item shares always sum exactly to discountAmount.
    const isLast = idx === items.length - 1;
    const lineDiscount = isLast
      ? round2(discountAmount - runningDiscount)
      : round2(subtotal > 0 ? (lineAmount / subtotal) * discountAmount : 0);
    runningDiscount = round2(runningDiscount + lineDiscount);

    const taxableAmount = Math.max(0, round2(lineAmount - lineDiscount));
    // Clamped to 0-100 so a bad stored value (negative, or a typo like 1800)
    // can never produce negative or absurd tax.
    const gstRate = gstFree ? 0 : Math.min(100, Math.max(0, Number(item.gstRate) || 0));
    const taxAmount = gstFree ? 0 : round2(taxableAmount * (gstRate / 100));

    return { ...item, taxableAmount, taxAmount };
  });

  const tax = round2(taxedItems.reduce((sum, i) => sum + i.taxAmount, 0));
  return { items: taxedItems, tax };
}
