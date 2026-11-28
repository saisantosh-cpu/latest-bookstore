// ---------------------------------------------------------------------------
// Cashfree — the only online payment gateway (Cash on Delivery needs none).
// ---------------------------------------------------------------------------
let cashfreeScriptPromise = null;

const loadCashfreeScript = () => {
  if (window.Cashfree) return Promise.resolve(true);
  if (cashfreeScriptPromise) return cashfreeScriptPromise;

  cashfreeScriptPromise = new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = 'https://sdk.cashfree.com/js/v3/cashfree.js';
    script.onload = () => resolve(true);
    script.onerror = () => { cashfreeScriptPromise = null; resolve(false); };
    document.body.appendChild(script);
  });

  return cashfreeScriptPromise;
};

/**
 * Opens Cashfree Checkout (modal) for an order the SERVER already created.
 * The payment_session_id and mode come from /api/create-order; the amount is
 * fixed server-side inside that session, so nothing here can change it.
 *
 * Resolves { success: true } only to mean "the modal closed" — it is NOT proof
 * of payment. The caller must always follow up with the server verify call,
 * which asks Cashfree directly what happened (paid / pending / failed).
 * Resolves { success: false, reason: 'script_failed' } if the SDK can't load.
 */
export const openCashfreeCheckout = async ({ paymentSessionId, mode }) => {
  const scriptLoaded = await loadCashfreeScript();
  if (!scriptLoaded || !window.Cashfree) {
    return { success: false, reason: 'script_failed' };
  }
  try {
    const cashfree = window.Cashfree({ mode: mode === 'production' ? 'production' : 'sandbox' });
    const result = await cashfree.checkout({ paymentSessionId, redirectTarget: '_modal' });
    return { success: true, sdkError: result?.error?.message || null };
  } catch (err) {
    console.error('Cashfree checkout error:', err);
    return { success: true, sdkError: err?.message || 'checkout_error' };
  }
};
