import React, { useRef, useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import {
  CheckCircle,
  CreditCard,
  QrCode,
  Wallet,
  ArrowRight,
  ArrowLeft,
  Lock,
  Banknote
} from 'lucide-react';
import { useCart } from '../hooks/useCart';
import { useAuth } from '../context/AuthContext';
import { useOrders } from '../context/OrderContext';
import { useToast } from '../context/ToastContext';
import { sendOrderConfirmationEmail } from '../services/email';
import { openCashfreeCheckout } from '../services/payment';
import { useCoupons } from '../hooks/useCoupons';
import { getOrderCacheStorageKey, readJSON, writeJSON } from '../utils/userScopedStorage';
import { auth, isFirebaseConfigured } from '../firebase/config';
import TurnstileWidget from '../components/TurnstileWidget';
import { isTurnstileConfigured } from '../utils/turnstile';
import PhoneOtpVerify from '../components/PhoneOtpVerify';
import { useCodSettings } from '../services/codSettings';

const Checkout = () => {
  const { cart, getCartTotal, clearCart } = useCart();
  const { user } = useAuth();
  const { createOrder, verifyCashfreePayment } = useOrders();
  const { validateCoupon: validateCouponLocally } = useCoupons();
  const toast = useToast();
  const navigate = useNavigate();

  const [step, setStep] = useState(1);
  const [orderSummaryData, setOrderSummaryData] = useState(null);
  const [isPlacingOrder, setIsPlacingOrder] = useState(false);
  const [captchaToken, setCaptchaToken] = useState('');
  const [phoneVerified, setPhoneVerified] = useState(false);
  const codSettings = useCodSettings();
  const turnstileRef = useRef(null);

  const [idempotencyKey] = useState(() =>
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random()}`
  );

  const [couponInput, setCouponInput] = useState('');
  const [appliedCoupon, setAppliedCoupon] = useState(null);
  const [couponError, setCouponError] = useState('');
  const [isApplyingCoupon, setIsApplyingCoupon] = useState(false);

  const [formData, setFormData] = useState({
    name: user?.name || '',
    email: user?.email || '',
    address: '',
    city: '',
    state: '',
    zip: '',
    phone: '',
    paymentMethod: 'cashfree',
  });

  const [formErrors, setFormErrors] = useState({});

  if (cart.length === 0 && step !== 3) {
    navigate('/cart');
    return null;
  }

  const subtotal = getCartTotal();

  const discountAmount = appliedCoupon
    ? Math.max(
        0,
        Math.min(
          appliedCoupon.maxDiscount
            ? Math.min(
                Math.round(subtotal * (appliedCoupon.percent / 100)),
                appliedCoupon.maxDiscount
              )
            : Math.round(subtotal * (appliedCoupon.percent / 100)),
          subtotal
        )
      )
    : 0;

  const discountedSubtotal = subtotal - discountAmount;

  const tax = appliedCoupon?.gstFree
    ? 0
    : Math.round(
        cart.reduce((sum, item) => {
          const lineAmount = (item.price || 0) * (item.quantity || 0);
          const lineShare = subtotal > 0 ? lineAmount / subtotal : 0;
          const lineTaxable = lineAmount - discountAmount * lineShare;
          const gstRate = Number(item.gstRate) || 0;

          return sum + lineTaxable * (gstRate / 100);
        }, 0)
      );

  const total = discountedSubtotal + tax;

  // ============================================================
  // INPUT CHANGE
  // ============================================================

  const handleChange = (e) => {
    let value = e.target.value;

    // Phone: numbers only + maximum 10 digits
    if (e.target.name === 'phone') {
      value = value.replace(/\D/g, '').slice(0, 10);
    }

    setFormData({
      ...formData,
      [e.target.name]: value,
    });

    if (formErrors[e.target.name]) {
      setFormErrors({
        ...formErrors,
        [e.target.name]: '',
      });
    }
  };

  // ============================================================
  // PIN CODE
  // ============================================================

  const handleZipChange = (e) => {
    const digitsOnly = e.target.value.replace(/\D/g, '').slice(0, 6);

    setFormData({
      ...formData,
      zip: digitsOnly,
    });

    if (formErrors.zip) {
      setFormErrors({
        ...formErrors,
        zip: '',
      });
    }
  };

  // ============================================================
  // COUPON
  // ============================================================

  const handleApplyCoupon = async () => {
    if (!couponInput.trim()) return;

    if (!isFirebaseConfigured) {
      const match = validateCouponLocally(couponInput);

      if (match) {
        setAppliedCoupon({
          code: couponInput.trim().toUpperCase(),
          ...match,
        });
        setCouponError('');
      } else {
        setAppliedCoupon(null);
        setCouponError('That coupon code is not valid.');
      }

      return;
    }

    setIsApplyingCoupon(true);
    setCouponError('');

    try {
      const headers = {
        'Content-Type': 'application/json',
      };

      if (auth?.currentUser) {
        try {
          headers.Authorization =
            `Bearer ${await auth.currentUser.getIdToken()}`;
        } catch (tokenErr) {
          // Continue without token
        }
      }

      const res = await fetch('/api/validate-coupon', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          code: couponInput.trim(),
          subtotal,
          email: formData.email,
        }),
      });

      const data = await res.json();

      if (!res.ok || !data.valid) {
        setAppliedCoupon(null);
        setCouponError(data.error || 'That coupon code is not valid.');
      } else {
        setAppliedCoupon({
          code: data.code,
          percent: data.percent,
          maxDiscount: data.maxDiscount,
          label: data.label,
          gstFree: Boolean(data.gstFree),
        });

        setCouponError('');
      }
    } catch (err) {
      setAppliedCoupon(null);
      setCouponError(
        'Could not check that coupon right now. Please try again.'
      );
    }

    setIsApplyingCoupon(false);
  };

  const handleRemoveCoupon = () => {
    setAppliedCoupon(null);
    setCouponInput('');
    setCouponError('');
  };

  // ============================================================
  // ADDRESS VALIDATION
  // ============================================================

  const handleAddressSubmit = (e) => {
    e.preventDefault();

    const errors = {};

    if (!formData.name.trim()) {
      errors.name = 'Full name is required';
    }

    if (!formData.email.trim()) {
      errors.email = 'Email address is required';
    }

    if (!formData.address.trim()) {
      errors.address = 'Street address is required';
    }

    if (!formData.city.trim()) {
      errors.city = 'City is required';
    }

    if (!formData.zip.trim()) {
      errors.zip = 'PIN code is required';
    } else if (formData.zip.trim().length !== 6) {
      errors.zip = 'PIN code must be exactly 6 digits';
    }

    // Exactly 10 digits and starts with 6, 7, 8 or 9
    if (!formData.phone.trim()) {
      errors.phone = 'Phone number is required';
    } else if (!/^[6-9]\d{9}$/.test(formData.phone)) {
      errors.phone =
        'Enter a valid 10-digit Indian mobile number';
    }

    if (Object.keys(errors).length > 0) {
      setFormErrors(errors);
      return;
    }

    setStep(2);
    window.scrollTo(0, 0);
  };

  // Cash on Delivery rules (admin-set; the server enforces them again).
  const isCod = formData.paymentMethod === 'cod';
  const codBlocked = isCod && !codSettings.enabled;
  const codTooLarge =
    isCod && codSettings.maxOrderValue > 0 && total > codSettings.maxOrderValue;
  const codNeedsOtp = isCod && codSettings.enabled && codSettings.requirePhoneOtp;
  const codNeedsLogin = codNeedsOtp && !user;
  const codNeedsVerify = codNeedsOtp && Boolean(user) && !phoneVerified;
  const codNotAllowed = codBlocked || codTooLarge || codNeedsLogin || codNeedsVerify;

  // Guests only reach COD when OTP is switched off; then the captcha applies.
  const needsCaptcha =
    !user && isCod && !codSettings.requirePhoneOtp;

  // ============================================================
  // PAYMENT
  // ============================================================

  const handlePaymentSubmit = async (e) => {
    e.preventDefault();

    if (codNotAllowed) {
      toast?.show(
        codBlocked
          ? 'Cash on Delivery is not available right now. Please pay online.'
          : codTooLarge
            ? `Cash on Delivery is available only up to ₹${codSettings.maxOrderValue}. Please pay online.`
            : codNeedsLogin
              ? 'Please sign in and verify your phone to use Cash on Delivery.'
              : 'Please verify your phone number to use Cash on Delivery.',
        'info',
        5000
      );
      return;
    }

    if (
      needsCaptcha &&
      isTurnstileConfigured &&
      !captchaToken
    ) {
      toast?.show(
        'Please wait a moment while we verify your browser, then try again.',
        'info',
        5000
      );
      return;
    }

    setIsPlacingOrder(true);

    const shippingInfo = {
      name: formData.name,
      email: formData.email,
      phone: formData.phone,
      address: formData.address,
      city: formData.city,
      zip: formData.zip,
    };

    let created;

    try {
      created = await createOrder({
        items: cart.map((i) => ({
          bookId: i.id,
          quantity: i.quantity,
          selectedSize: i.selectedSize || null,
        })),
        couponCode: appliedCoupon?.code || null,
        shippingInfo,
        paymentMethod:
          formData.paymentMethod === 'cod'
            ? 'cod'
            : 'cashfree',
        idempotencyKey,
        captchaToken: needsCaptcha
          ? captchaToken || undefined
          : undefined,
      });
    } catch (err) {
      setIsPlacingOrder(false);

      if (needsCaptcha) {
        turnstileRef.current?.reset();
      }

      toast?.show(
        err.message ||
          'Could not place your order. Please try again.',
        'error',
        7000
      );

      return;
    }

    let paymentId = null;

    // ============================================================
    // CASHFREE
    // ============================================================

    if (
      created.status === 'pending_payment' &&
      created.cashfreePaymentSessionId
    ) {
      const cf = await openCashfreeCheckout({
        paymentSessionId:
          created.cashfreePaymentSessionId,
        mode: created.cashfreeMode,
      });

      if (!cf.success) {
        setIsPlacingOrder(false);

        toast?.show(
          'Could not load the payment gateway. Check your connection and try again.',
          'error'
        );

        return;
      }

      let outcome;

      try {
        outcome = await verifyCashfreePayment({
          internalOrderId: created.internalOrderId,
        });

        // Poll briefly if payment is still pending
        for (
          let i = 0;
          i < 6 && outcome.status === 'pending';
          i += 1
        ) {
          await new Promise((r) =>
            setTimeout(r, 3000)
          );

          outcome = await verifyCashfreePayment({
            internalOrderId: created.internalOrderId,
          });
        }
      } catch (err) {
        setIsPlacingOrder(false);

        toast?.show(
          err.message ||
            'Payment could not be verified. If money was deducted, contact support with your order ID.',
          'error',
          9000
        );

        return;
      }

      if (outcome.status === 'failed') {
        setIsPlacingOrder(false);

        toast?.show(
          cf.sdkError
            ? 'Payment was cancelled or failed. You have not been charged — please try again.'
            : outcome.message ||
                'Payment failed. Please try again.',
          'error',
          7000
        );

        return;
      }

      if (outcome.status === 'pending') {
        setIsPlacingOrder(false);

        toast?.show(
          `Your payment is still processing. Don't pay again — we'll confirm order ${created.orderId} automatically once it clears. Check "Track Order" in a few minutes.`,
          'info',
          12000
        );

        return;
      }

      paymentId = null;
    }

    // ============================================================
    // COD
    // ============================================================

    else if (formData.paymentMethod === 'cod') {
      toast?.show(
        'Order placed — pay in cash when it arrives.',
        'success'
      );
    }

    // ============================================================
    // ORDER RECORD
    // ============================================================

    const orderRecord = {
      orderId: created.orderId,
      accessToken: created.accessToken || null,

      date: new Date().toLocaleDateString(
        'en-US',
        {
          year: 'numeric',
          month: 'short',
          day: 'numeric',
        }
      ),

      items: [...cart],
      subtotal,
      discountAmount,
      couponCode:
        appliedCoupon?.code || null,
      tax,
      total: created.total,
      shippingAddress: shippingInfo,
      paymentMethod: formData.paymentMethod,
      paymentId,
    };

    const orderCacheKey =
      getOrderCacheStorageKey(user?.uid || null);

    const existingOrders =
      readJSON(orderCacheKey, []);

    writeJSON(orderCacheKey, [
      orderRecord,
      ...existingOrders,
    ]);

    // ============================================================
    // EMAIL
    // ============================================================

    sendOrderConfirmationEmail({
      toEmail: formData.email,
      toName: formData.name,
      orderId: created.orderId,
      total: created.total,
      itemsSummary: cart
        .map(
          (i) =>
            `${i.quantity}x ${i.title}${
              i.selectedSize
                ? ` (${i.selectedSize})`
                : ''
            }`
        )
        .join(', '),
    }).catch((err) =>
      console.error(
        'Order confirmation email failed:',
        err
      )
    );

    setIsPlacingOrder(false);
    setOrderSummaryData(orderRecord);
    clearCart();
    setStep(3);
    window.scrollTo(0, 0);
  };

  // ============================================================
  // CONFIRMATION
  // ============================================================

  if (step === 3 && orderSummaryData) {
    return (
      <div className="max-w-2xl mx-auto py-12 px-4 font-sans animate-in fade-in duration-300">
        <div className="bg-[#FFFFFF] dark:bg-[#1A1A20] p-8 sm:p-10 rounded border border-[#EDE4D8] dark:border-[#2A2A33] shadow-sm text-center">

          <div className="w-16 h-16 bg-green-50 dark:bg-green-950/40 text-[#2E7D32] dark:text-green-400 rounded-full flex items-center justify-center mx-auto mb-4 border border-green-200 dark:border-green-900/40">
            <CheckCircle size={32} />
          </div>

          <span className="text-[10px] font-mono uppercase tracking-widest text-[#877F74] block mb-1">
            Order Reference: {orderSummaryData.orderId}
          </span>

          <h1 className="font-serif text-3xl sm:text-4xl font-bold text-[#1C1A18] dark:text-[#F5F3EF] mb-3">
            Order Confirmed
          </h1>

          <p className="text-xs sm:text-sm text-[#575047] dark:text-[#CBC4B8] max-w-md mx-auto mb-8 leading-relaxed">
            Thank you,{' '}
            <span className="font-semibold text-[#1C1A18] dark:text-[#F5F3EF]">
              {orderSummaryData.shippingAddress.name}
            </span>
            . Your order has been placed and scheduled for careful parceling and dispatch.
          </p>

          <div className="border-t border-b border-[#EDE4D8] dark:border-[#2A2A33] py-5 mb-6 text-left">
            <h3 className="font-serif font-bold text-sm text-[#1C1A18] dark:text-[#F5F3EF] mb-3">
              Purchased Volumes (
              {orderSummaryData.items.reduce(
                (s, i) => s + i.quantity,
                0
              )}
              )
            </h3>

            <div className="space-y-3 max-h-48 overflow-y-auto pr-1 custom-scrollbar text-xs">
              {orderSummaryData.items.map(
                (item) => (
                  <div
                    key={item.id}
                    className="flex justify-between items-center text-[#575047] dark:text-[#CBC4B8]"
                  >
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[#877F74]">
                        {item.quantity}x
                      </span>

                      <span className="font-medium text-[#1C1A18] dark:text-[#F5F3EF] line-clamp-1 max-w-[280px]">
                        {item.title}
                        {item.selectedSize
                          ? ` (Size: ${item.selectedSize})`
                          : ''}
                      </span>
                    </div>

                    <span className="font-mono">
                      ₹
                      {(
                        item.price *
                        item.quantity
                      ).toLocaleString('en-IN')}
                    </span>
                  </div>
                )
              )}
            </div>

            <div className="border-t border-[#EDE4D8]/60 dark:border-[#2A2A33] mt-4 pt-3 flex justify-between items-baseline font-serif font-bold text-sm text-[#1C1A18] dark:text-[#F5F3EF]">
              <span>Total Paid</span>

              <span className="text-base text-[#C85A32] dark:text-[#E06F45]">
                ₹
                {orderSummaryData.total.toLocaleString(
                  'en-IN',
                  {
                    maximumFractionDigits: 2,
                  }
                )}
              </span>
            </div>
          </div>

          <div className="bg-[#FAF6EE] dark:bg-[#121215] p-4 rounded text-left text-xs text-[#575047] dark:text-[#CBC4B8] mb-8">
            <span className="font-semibold text-[#1C1A18] dark:text-[#F5F3EF] block mb-1">
              Dispatch Destination:
            </span>

            <p>
              {orderSummaryData.shippingAddress.address},{' '}
              {orderSummaryData.shippingAddress.city},{' '}
              {orderSummaryData.shippingAddress.zip}
            </p>

            <p className="text-[#877F74] mt-1">
              Recipient:{' '}
              {orderSummaryData.shippingAddress.email}
            </p>
          </div>

          <div className="flex flex-col sm:flex-row gap-3 justify-center flex-wrap">
            {user && (
              <Link
                to="/profile"
                className="px-6 py-2.5 bg-[#FAF6EE] hover:bg-[#EAE0D1] text-[#1C1A18] dark:bg-[#22222B] dark:text-[#F5F3EF] dark:hover:bg-[#2C2C36] text-xs font-semibold uppercase tracking-wider rounded border border-[#DCD0BF] dark:border-[#363644] transition-colors"
              >
                View in My Orders
              </Link>
            )}

            <Link
              to={`/invoice/${orderSummaryData.orderId}`}
              state={
                orderSummaryData.accessToken
                  ? {
                      token:
                        orderSummaryData.accessToken,
                    }
                  : {
                      email:
                        orderSummaryData
                          .shippingAddress.email,
                    }
              }
              className="px-6 py-2.5 bg-[#FAF6EE] hover:bg-[#EAE0D1] text-[#1C1A18] dark:bg-[#22222B] dark:text-[#F5F3EF] dark:hover:bg-[#2C2C36] text-xs font-semibold uppercase tracking-wider rounded border border-[#DCD0BF] dark:border-[#363644] transition-colors"
            >
              Print Invoice
            </Link>

            <Link
              to="/books"
              className="px-6 py-2.5 bg-[#1C1A18] hover:bg-[#2E2A27] text-[#FAF6EE] dark:bg-[#FAF6EE] dark:hover:bg-[#FFFFFF] dark:text-[#1C1A18] text-xs font-semibold uppercase tracking-wider rounded transition-colors shadow-sm"
            >
              Continue Browsing Stacks
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // ============================================================
  // MAIN CHECKOUT
  // ============================================================

  return (
    <div className="max-w-4xl mx-auto pb-20 font-sans">

      <div className="mb-10">
        <div className="flex items-center justify-between max-w-md mx-auto mb-4 text-xs font-semibold">

          <div
            className={`flex items-center gap-2 ${
              step >= 1
                ? 'text-[#C85A32] dark:text-[#E06F45]'
                : 'text-[#877F74]'
            }`}
          >
            <span
              className={`w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-mono ${
                step >= 1
                  ? 'bg-[#C85A32] text-white'
                  : 'bg-[#EDE4D8] text-[#877F74]'
              }`}
            >
              1
            </span>

            <span>Shipping</span>
          </div>

          <div
            className={`h-0.5 flex-1 mx-3 ${
              step >= 2
                ? 'bg-[#C85A32]'
                : 'bg-[#EDE4D8] dark:bg-[#2A2A33]'
            }`}
          />

          <div
            className={`flex items-center gap-2 ${
              step >= 2
                ? 'text-[#C85A32] dark:text-[#E06F45]'
                : 'text-[#877F74]'
            }`}
          >
            <span
              className={`w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-mono ${
                step >= 2
                  ? 'bg-[#C85A32] text-white'
                  : 'bg-[#EDE4D8] text-[#877F74]'
              }`}
            >
              2
            </span>

            <span>Payment</span>
          </div>

          <div
            className={`h-0.5 flex-1 mx-3 ${
              step >= 3
                ? 'bg-[#C85A32]'
                : 'bg-[#EDE4D8] dark:bg-[#2A2A33]'
            }`}
          />

          <div
            className={`flex items-center gap-2 ${
              step === 3
                ? 'text-[#C85A32] dark:text-[#E06F45]'
                : 'text-[#877F74]'
            }`}
          >
            <span
              className={`w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-mono ${
                step === 3
                  ? 'bg-[#C85A32] text-white'
                  : 'bg-[#EDE4D8] text-[#877F74]'
              }`}
            >
              3
            </span>

            <span>Confirmation</span>
          </div>
        </div>

        <h1 className="font-serif text-3xl font-bold text-[#1C1A18] dark:text-[#F5F3EF] text-center">
          {step === 1
            ? 'Shipping & Delivery Details'
            : 'Payment & Order Review'}
        </h1>
      </div>

      <div className="flex flex-col md:flex-row gap-8">

        <div className="w-full md:w-2/3">

          {/* ======================================================
              STEP 1
          ====================================================== */}

          {step === 1 && (
            <form
              onSubmit={handleAddressSubmit}
              className="bg-[#FFFFFF] dark:bg-[#1A1A20] p-6 sm:p-8 rounded border border-[#EDE4D8] dark:border-[#2A2A33] shadow-sm space-y-4"
            >
              <h2 className="font-serif font-bold text-lg text-[#1C1A18] dark:text-[#F5F3EF] pb-3 border-b border-[#EDE4D8] dark:border-[#2A2A33]">
                Delivery Address
              </h2>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">

                {/* NAME */}

                <div className="sm:col-span-2">
                  <label
                    htmlFor="checkout-name"
                    className="block font-semibold uppercase tracking-wider text-[#877F74] mb-1"
                  >
                    Full Recipient Name *
                  </label>

                  <input
                    id="checkout-name"
                    required
                    type="text"
                    name="name"
                    value={formData.name}
                    onChange={handleChange}
                    placeholder="e.g. Eleanor Vance"
                    aria-invalid={Boolean(formErrors.name)}
                    aria-describedby={
                      formErrors.name
                        ? 'checkout-name-error'
                        : undefined
                    }
                    className="w-full bg-[#FAF6EE] dark:bg-[#121215] text-[#1C1A18] dark:text-[#F5F3EF] p-2.5 rounded border border-[#DCD0BF] dark:border-[#363644] focus:border-[#C85A32] outline-none"
                  />

                  {formErrors.name && (
                    <span
                      id="checkout-name-error"
                      role="alert"
                      className="text-red-500 mt-1 block"
                    >
                      {formErrors.name}
                    </span>
                  )}
                </div>

                {/* EMAIL */}

                <div className="sm:col-span-2">
                  <label
                    htmlFor="checkout-email"
                    className="block font-semibold uppercase tracking-wider text-[#877F74] mb-1"
                  >
                    Email Address *
                  </label>

                  <input
                    id="checkout-email"
                    required
                    type="email"
                    name="email"
                    value={formData.email}
                    onChange={handleChange}
                    placeholder="e.g. reader@domain.com"
                    aria-invalid={Boolean(formErrors.email)}
                    aria-describedby={
                      formErrors.email
                        ? 'checkout-email-error'
                        : undefined
                    }
                    className="w-full bg-[#FAF6EE] dark:bg-[#121215] text-[#1C1A18] dark:text-[#F5F3EF] p-2.5 rounded border border-[#DCD0BF] dark:border-[#363644] focus:border-[#C85A32] outline-none"
                  />

                  {formErrors.email && (
                    <span
                      id="checkout-email-error"
                      role="alert"
                      className="text-red-500 mt-1 block"
                    >
                      {formErrors.email}
                    </span>
                  )}
                </div>

                {/* PHONE */}

                <div className="sm:col-span-2">
                  <label
                    htmlFor="checkout-phone"
                    className="block font-semibold uppercase tracking-wider text-[#877F74] mb-1"
                  >
                    Phone Number *
                  </label>

                  <input
                    id="checkout-phone"
                    required
                    type="tel"
                    name="phone"
                    value={formData.phone}
                    onChange={handleChange}
                    inputMode="numeric"
                    pattern="[6-9][0-9]{9}"
                    maxLength={10}
                    placeholder="e.g. 9876543210"
                    aria-invalid={Boolean(formErrors.phone)}
                    aria-describedby={
                      formErrors.phone
                        ? 'checkout-phone-error'
                        : 'checkout-phone-hint'
                    }
                    className="w-full bg-[#FAF6EE] dark:bg-[#121215] text-[#1C1A18] dark:text-[#F5F3EF] p-2.5 rounded border border-[#DCD0BF] dark:border-[#363644] focus:border-[#C85A32] outline-none"
                  />

                  <p
                    id="checkout-phone-hint"
                    className="mt-1 text-[10px] text-[#877F74] normal-case tracking-normal font-normal"
                  >
                    Used for delivery updates and to look up your order history.
                  </p>

                  {formErrors.phone && (
                    <span
                      id="checkout-phone-error"
                      role="alert"
                      className="text-red-500 mt-1 block"
                    >
                      {formErrors.phone}
                    </span>
                  )}
                </div>

                {/* ADDRESS */}

                <div className="sm:col-span-2">
                  <label
                    htmlFor="checkout-address"
                    className="block font-semibold uppercase tracking-wider text-[#877F74] mb-1"
                  >
                    Street Address *
                  </label>

                  <input
                    id="checkout-address"
                    required
                    type="text"
                    name="address"
                    value={formData.address}
                    onChange={handleChange}
                    placeholder="Apartment, suite, unit, street"
                    aria-invalid={Boolean(formErrors.address)}
                    aria-describedby={
                      formErrors.address
                        ? 'checkout-address-error'
                        : undefined
                    }
                    className="w-full bg-[#FAF6EE] dark:bg-[#121215] text-[#1C1A18] dark:text-[#F5F3EF] p-2.5 rounded border border-[#DCD0BF] dark:border-[#363644] focus:border-[#C85A32] outline-none"
                  />

                  {formErrors.address && (
                    <span
                      id="checkout-address-error"
                      role="alert"
                      className="text-red-500 mt-1 block"
                    >
                      {formErrors.address}
                    </span>
                  )}
                </div>

                {/* CITY */}

                <div>
                  <label
                    htmlFor="checkout-city"
                    className="block font-semibold uppercase tracking-wider text-[#877F74] mb-1"
                  >
                    City *
                  </label>

                  <input
                    id="checkout-city"
                    required
                    type="text"
                    name="city"
                    value={formData.city}
                    onChange={handleChange}
                    placeholder="City"
                    aria-invalid={Boolean(formErrors.city)}
                    aria-describedby={
                      formErrors.city
                        ? 'checkout-city-error'
                        : undefined
                    }
                    className="w-full bg-[#FAF6EE] dark:bg-[#121215] text-[#1C1A18] dark:text-[#F5F3EF] p-2.5 rounded border border-[#DCD0BF] dark:border-[#363644] focus:border-[#C85A32] outline-none"
                  />

                  {formErrors.city && (
                    <span
                      id="checkout-city-error"
                      role="alert"
                      className="text-red-500 mt-1 block"
                    >
                      {formErrors.city}
                    </span>
                  )}
                </div>

                {/* PIN */}

                <div>
                  <label
                    htmlFor="checkout-zip"
                    className="block font-semibold uppercase tracking-wider text-[#877F74] mb-1"
                  >
                    PIN / Postal Code *
                  </label>

                  <input
                    id="checkout-zip"
                    required
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]{6}"
                    maxLength={6}
                    name="zip"
                    value={formData.zip}
                    onChange={handleZipChange}
                    placeholder="e.g. 560001"
                    aria-invalid={Boolean(formErrors.zip)}
                    aria-describedby={
                      formErrors.zip
                        ? 'checkout-zip-error'
                        : undefined
                    }
                    className="w-full bg-[#FAF6EE] dark:bg-[#121215] text-[#1C1A18] dark:text-[#F5F3EF] p-2.5 rounded border border-[#DCD0BF] dark:border-[#363644] focus:border-[#C85A32] outline-none font-mono"
                  />

                  {formErrors.zip && (
                    <span
                      id="checkout-zip-error"
                      role="alert"
                      className="text-red-500 mt-1 block"
                    >
                      {formErrors.zip}
                    </span>
                  )}
                </div>

              </div>

              <div className="pt-4 flex justify-between items-center">

                <Link
                  to="/cart"
                  className="text-xs text-[#877F74] hover:text-[#C85A32] inline-flex items-center gap-1"
                >
                  <ArrowLeft size={13} />
                  Back to Cart
                </Link>

                <button
                  type="submit"
                  className="px-6 py-2.5 bg-[#1C1A18] hover:bg-[#2E2A27] text-[#FAF6EE] dark:bg-[#FAF6EE] dark:hover:bg-[#FFFFFF] dark:text-[#1C1A18] text-xs font-semibold uppercase tracking-wider rounded inline-flex items-center gap-1.5 shadow-sm"
                >
                  <span>Continue to Payment</span>
                  <ArrowRight size={13} />
                </button>

              </div>
            </form>
          )}

          {/* ======================================================
              STEP 2
          ====================================================== */}

          {step === 2 && (
            <form
              onSubmit={handlePaymentSubmit}
              className="bg-[#FFFFFF] dark:bg-[#1A1A20] p-6 sm:p-8 rounded border border-[#EDE4D8] dark:border-[#2A2A33] shadow-sm space-y-5"
            >

              <div className="flex items-center justify-between pb-3 border-b border-[#EDE4D8] dark:border-[#2A2A33]">

                <h2 className="font-serif font-bold text-lg text-[#1C1A18] dark:text-[#F5F3EF]">
                  Select Payment Method
                </h2>

                <span className="text-[11px] text-[#877F74] flex items-center gap-1">
                  <Lock size={12} />
                  Encrypted Session
                </span>

              </div>

              <div className="space-y-2 text-xs">

                {/* CASHFREE */}

                <label
                  htmlFor="paymentMethodCashfree"
                  className={`flex items-center justify-between p-3.5 rounded border cursor-pointer transition-colors ${
                    formData.paymentMethod === 'cashfree'
                      ? 'border-[#C85A32] bg-[#FAF6EE] dark:bg-[#22222B]'
                      : 'border-[#DCD0BF] dark:border-[#363644]'
                  }`}
                >

                  <div className="flex items-center gap-3">

                    <input
                      id="paymentMethodCashfree"
                      type="radio"
                      name="paymentMethod"
                      value="cashfree"
                      checked={
                        formData.paymentMethod === 'cashfree'
                      }
                      onChange={handleChange}
                      className="text-[#C85A32] focus:ring-[#C85A32]"
                    />

                    <div>
                      <span className="font-semibold text-[#1C1A18] dark:text-[#F5F3EF] block">
                        Online Payment (Cashfree)
                      </span>

                      <span className="text-[11px] text-[#877F74]">
                        Card, UPI, Net Banking, or Wallet — via Cashfree
                      </span>
                    </div>

                  </div>

                  <div className="flex items-center gap-1.5 text-[#877F74]">
                    <CreditCard size={16} />
                    <QrCode size={16} />
                    <Wallet size={16} />
                  </div>

                </label>

                {/* COD */}

                <label
                  htmlFor="paymentMethodCod"
                  className={`flex items-center justify-between p-3.5 rounded border cursor-pointer transition-colors ${
                    formData.paymentMethod === 'cod'
                      ? 'border-[#C85A32] bg-[#FAF6EE] dark:bg-[#22222B]'
                      : 'border-[#DCD0BF] dark:border-[#363644]'
                  }`}
                >

                  <div className="flex items-center gap-3">

                    <input
                      id="paymentMethodCod"
                      type="radio"
                      name="paymentMethod"
                      value="cod"
                      checked={
                        formData.paymentMethod === 'cod'
                      }
                      onChange={handleChange}
                      className="text-[#C85A32] focus:ring-[#C85A32]"
                    />

                    <div>
                      <span className="font-semibold text-[#1C1A18] dark:text-[#F5F3EF] block">
                        Cash on Delivery
                      </span>

                      <span className="text-[11px] text-[#877F74]">
                        Pay in cash when your order arrives
                      </span>
                    </div>

                  </div>

                  <Banknote
                    size={18}
                    className="text-[#877F74]"
                  />

                </label>

              </div>

              {formData.paymentMethod === 'cashfree' && (
                <div className="p-3.5 bg-[#FAF6EE] dark:bg-[#121215] rounded border border-[#DCD0BF] dark:border-[#363644] text-[11px] text-[#575047] dark:text-[#CBC4B8] flex items-center gap-2">
                  <Lock
                    size={13}
                    className="text-[#877F74] shrink-0"
                  />

                  You'll enter your card, UPI, or bank details in Cashfree's secure checkout window after clicking below — we never see or store that information.
                </div>
              )}

              {isCod && (
                <div className="space-y-2.5">
                  {codSettings.enabled && codSettings.maxOrderValue > 0 && (
                    <p className="text-[11px] text-[#877F74]">
                      Cash on Delivery is available for orders up to ₹
                      {codSettings.maxOrderValue.toLocaleString('en-IN')}.
                    </p>
                  )}
                  {codBlocked && (
                    <p role="alert" className="text-[11px] text-red-600">
                      Cash on Delivery is not available right now. Please pay online.
                    </p>
                  )}
                  {codTooLarge && (
                    <p role="alert" className="text-[11px] text-red-600">
                      This order is above the Cash on Delivery limit. Please pay online.
                    </p>
                  )}
                  {codNeedsLogin && (
                    <p role="alert" className="text-[11px] text-[#575047] dark:text-[#CBC4B8]">
                      Please{' '}
                      <Link to="/login" className="text-[#C85A32] underline">
                        sign in
                      </Link>{' '}
                      to use Cash on Delivery (we verify your phone with an OTP), or pay online.
                    </p>
                  )}
                  {codNeedsOtp && user && !codTooLarge && (
                    <PhoneOtpVerify
                      phone={formData.phone}
                      onVerifiedChange={setPhoneVerified}
                    />
                  )}
                </div>
              )}

              {needsCaptcha && (
                <TurnstileWidget
                  ref={turnstileRef}
                  onToken={setCaptchaToken}
                />
              )}

              <div className="pt-4 flex justify-between items-center">

                <button
                  type="button"
                  onClick={() => setStep(1)}
                  className="text-xs text-[#877F74] hover:text-[#C85A32] inline-flex items-center gap-1"
                >
                  <ArrowLeft size={13} />
                  Edit Address
                </button>

                <button
                  type="submit"
                  disabled={isPlacingOrder || codNotAllowed}
                  className="px-6 py-2.5 bg-[#C85A32] hover:bg-[#AF4A25] disabled:opacity-60 disabled:cursor-not-allowed text-white text-xs font-semibold uppercase tracking-wider rounded inline-flex items-center gap-1.5 shadow-sm"
                >
                  <span>
                    {isPlacingOrder
                      ? 'Processing…'
                      : formData.paymentMethod === 'cod'
                        ? 'Place Order (Pay on Delivery)'
                        : `Pay ₹${total.toLocaleString(
                            'en-IN',
                            {
                              maximumFractionDigits: 2,
                            }
                          )} & Place Order`}
                  </span>

                  <CheckCircle size={14} />
                </button>

              </div>

            </form>
          )}

        </div>

        {/* ======================================================
            ORDER SUMMARY
        ====================================================== */}

        <div className="w-full md:w-1/3">

          <div className="bg-[#FFFFFF] dark:bg-[#1A1A20] rounded border border-[#EDE4D8] dark:border-[#2A2A33] p-5 sticky top-24 shadow-sm space-y-4">

            <h2 className="font-serif font-bold text-base text-[#1C1A18] dark:text-[#F5F3EF] pb-2 border-b border-[#EDE4D8] dark:border-[#2A2A33]">
              Review Order (
              {cart.reduce(
                (s, i) => s + i.quantity,
                0
              )}{' '}
              items)
            </h2>

            <div className="max-h-56 overflow-y-auto pr-1 space-y-3 text-xs custom-scrollbar">

              {cart.map((item) => (
                <div
                  key={item.id}
                  className="flex justify-between items-start gap-2 text-[#575047] dark:text-[#CBC4B8]"
                >

                  <div className="flex gap-2">

                    <span className="font-mono text-[#877F74]">
                      {item.quantity}x
                    </span>

                    <span className="line-clamp-2 text-[#1C1A18] dark:text-[#F5F3EF]">
                      {item.title}
                      {item.selectedSize
                        ? ` (Size: ${item.selectedSize})`
                        : ''}
                    </span>

                  </div>

                  <span className="font-mono font-medium whitespace-nowrap">
                    ₹
                    {(
                      item.price *
                      item.quantity
                    ).toLocaleString('en-IN')}
                  </span>

                </div>
              ))}

            </div>

            <div className="pt-3 border-t border-[#EDE4D8] dark:border-[#2A2A33]">

              {appliedCoupon ? (
                <div className="flex items-center justify-between bg-green-50 dark:bg-green-950/30 border border-green-200 dark:border-green-900 rounded px-3 py-2 text-xs">

                  <span className="font-semibold text-green-700 dark:text-green-400">
                    "{appliedCoupon.code}" applied —{' '}
                    {appliedCoupon.percent}% off
                  </span>

                  <button
                    type="button"
                    onClick={handleRemoveCoupon}
                    className="text-green-700 dark:text-green-400 underline text-[11px] font-semibold"
                  >
                    Remove
                  </button>

                </div>
              ) : (
                <div>

                  <div className="flex gap-2">

                    <input
                      type="text"
                      value={couponInput}
                      onChange={(e) =>
                        setCouponInput(e.target.value)
                      }
                      placeholder="Coupon code"
                      className="flex-1 bg-[#FAF6EE] dark:bg-[#121215] text-[#1C1A18] dark:text-[#F5F3EF] text-xs p-2 rounded border border-[#DCD0BF] dark:border-[#363644] focus:border-[#C85A32] outline-none uppercase"
                    />

                    <button
                      type="button"
                      onClick={handleApplyCoupon}
                      disabled={isApplyingCoupon}
                      className="px-3 py-2 text-xs font-semibold bg-[#1C1A18] dark:bg-[#F5F3EF] text-[#FAF6EE] dark:text-[#1C1A18] rounded hover:opacity-90 disabled:opacity-50"
                    >
                      {isApplyingCoupon
                        ? 'Checking…'
                        : 'Apply'}
                    </button>

                  </div>

                  {couponError && (
                    <p className="text-[11px] text-red-500 mt-1">
                      {couponError}
                    </p>
                  )}

                </div>
              )}

            </div>

            <div className="space-y-2 pt-3 border-t border-[#EDE4D8] dark:border-[#2A2A33] text-xs text-[#575047] dark:text-[#CBC4B8]">

              <div className="flex justify-between">
                <span>Subtotal</span>

                <span className="font-medium text-[#1C1A18] dark:text-[#F5F3EF]">
                  ₹{subtotal.toLocaleString('en-IN')}
                </span>
              </div>

              {appliedCoupon && (
                <div className="flex justify-between text-green-700 dark:text-green-400">

                  <span>
                    Discount ({appliedCoupon.percent}%)
                  </span>

                  <span className="font-medium">
                    −₹
                    {discountAmount.toLocaleString(
                      'en-IN'
                    )}
                  </span>

                </div>
              )}

              <div className="flex justify-between">

                <span>
                  {appliedCoupon?.gstFree
                    ? 'GST (waived)'
                    : 'GST'}
                </span>

                <span className="font-medium text-[#1C1A18] dark:text-[#F5F3EF]">
                  ₹
                  {tax.toLocaleString('en-IN', {
                    maximumFractionDigits: 2,
                  })}
                </span>

              </div>

              <div className="flex justify-between">

                <span>Shipping</span>

                <span className="font-medium text-[#2E7D32] dark:text-green-400">
                  FREE
                </span>

              </div>

            </div>

            <div className="pt-3 border-t border-[#EDE4D8] dark:border-[#2A2A33] flex justify-between items-baseline">

              <span className="font-serif font-bold text-sm text-[#1C1A18] dark:text-[#F5F3EF]">
                Total Amount
              </span>

              <span className="font-serif font-bold text-xl text-[#C85A32] dark:text-[#E06F45]">
                ₹
                {total.toLocaleString('en-IN', {
                  maximumFractionDigits: 2,
                })}
              </span>

            </div>

          </div>

        </div>

      </div>
    </div>
  );
};

export default Checkout;