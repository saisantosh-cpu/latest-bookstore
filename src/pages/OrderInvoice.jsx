import React, { useEffect, useState } from 'react';
import { useParams, useSearchParams, useLocation, useNavigate, Link } from 'react-router-dom';
import { Printer, ArrowLeft } from 'lucide-react';
import { businessInfo } from '../data/businessInfo';
import { amountInWords } from '../utils/amountInWords';
import OrderStatusTimeline from '../components/OrderStatusTimeline';
import { auth } from '../firebase/config';
import { useAuth } from '../context/AuthContext';

const formatDate = (createdAtMs) => {
  const d = createdAtMs ? new Date(createdAtMs) : new Date();
  return d.toLocaleDateString('en-IN', { year: 'numeric', month: 'short', day: '2-digit' });
};

const formatTime = (createdAtMs) => {
  const d = createdAtMs ? new Date(createdAtMs) : new Date();
  return d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true });
};

const money = (n) => `₹${(Number(n) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// 'razorpay' stays ONLY so invoices of orders paid before that gateway was retired still render.
const PAYMENT_METHOD_LABEL = { cod: 'Cash on Delivery', razorpay: 'UPI / Card / Netbanking', cashfree: 'UPI / Card / Netbanking' };
const PAYMENT_STATUS_LABEL = {
  paid: 'PAID',
  cod_pending: 'PENDING (Cash on Delivery)',
  pending: 'PENDING',
  demo_no_gateway: 'DEMO (no real charge)',
  refunded: 'REFUNDED',
  paid_refund_failed: 'PAID — refund pending',
  refund_requested: 'REFUND REQUESTED',
  refund_pending: 'REFUND IN PROGRESS',
  refund_failed: 'REFUND DELAYED — contact the store',
  partially_refunded: 'PARTIALLY REFUNDED',
};

const OrderInvoice = () => {
  const { orderId } = useParams();
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  // The email / guest access token (see create-order.js / get-order.js) now
  // arrive via router state, not the URL, so they don't end up in browser
  // history or server logs. Old links that still carry ?email= / ?token= are
  // accepted once, then rewritten to a clean URL (see the effect below).
  const emailFromState = location.state?.email;
  const tokenFromState = location.state?.token;
  const emailFromLink = searchParams.get('email');
  const tokenFromLink = searchParams.get('token');
  const { user } = useAuth();

  const [order, setOrder] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [lookupValue, setLookupValue] = useState('');

  const fetchOrder = async ({ email, token } = {}) => {
    setLoading(true);
    setError('');
    try {
      // If signed in, attach an ID token — this is the strongest proof of
      // ownership (matched against the order's uid server-side) and, for a
      // signed-in customer's own order, works with no email/token needed
      // at all.
      const headers = { 'Content-Type': 'application/json' };
      if (auth?.currentUser) {
        try {
          headers.Authorization = `Bearer ${await auth.currentUser.getIdToken()}`;
        } catch (tokenErr) {
          // Non-fatal — fall back to whatever email/token was provided.
        }
      }

      const res = await fetch('/api/get-order', {
        method: 'POST',
        headers,
        body: JSON.stringify({ orderId, email, token }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Could not find that order.');
        setOrder(null);
      } else {
        setOrder(data);
      }
    } catch (err) {
      setError('Something went wrong. Please try again.');
    }
    setLoading(false);
  };

  useEffect(() => {
    // Try automatically whenever we have SOME way to prove ownership: a
    // link with an email or access token, or simply being signed in
    // (in which case the ID token attached above does the proving).
    if (emailFromLink || tokenFromLink) {
      // Legacy link with credentials in the URL: move them into router
      // state and drop them from the address bar. The navigation changes
      // location, so this effect re-runs and does the actual fetch.
      navigate(location.pathname, {
        replace: true,
        state: { email: emailFromLink || emailFromState, token: tokenFromLink || tokenFromState },
      });
      return;
    }
    if (emailFromState || tokenFromState || user) {
      fetchOrder({ email: emailFromState, token: tokenFromState });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId, emailFromLink, tokenFromLink, emailFromState, tokenFromState, user]);

  const handleLookupSubmit = (e) => {
    e.preventDefault();
    if (lookupValue.trim()) fetchOrder({ email: lookupValue.trim() });
  };

  if (loading) {
    return <div className="p-16 text-center text-gray-500 font-medium">Loading invoice…</div>;
  }

  if (!order) {
    return (
      <div className="max-w-sm mx-auto p-8 text-center">
        <p className="font-bold text-gray-900 dark:text-white mb-1">View invoice for {orderId}</p>
        <p className="text-sm text-gray-500 mb-5">Enter the email address used on this order to view it.</p>
        <form onSubmit={handleLookupSubmit} className="flex gap-2">
          <input
            type="email"
            value={lookupValue}
            onChange={(e) => setLookupValue(e.target.value)}
            placeholder="you@example.com"
            required
            className="flex-1 p-2.5 rounded border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-darkZinc dark:text-white text-sm focus:ring-2 focus:ring-brandAccent focus:outline-none"
          />
          <button type="submit" className="px-4 py-2.5 bg-[#1C1A18] dark:bg-[#F5F3EF] text-[#FAF6EE] dark:text-[#1C1A18] rounded text-sm font-semibold">
            View
          </button>
        </form>
        {error && <p className="text-xs text-red-500 mt-3">{error}</p>}
        <Link to="/" className="inline-block mt-6 text-sm font-semibold text-brandAccent">Back to home</Link>
      </div>
    );
  }

  const items = order.items || [];
  const itemsTotal = items.reduce((sum, i) => sum + (i.price || 0) * (i.quantity || 0), 0);
  const subtotal = order.subtotal ?? itemsTotal;
  const isGstFree = Boolean(order.couponGstFree);
  // Total CGST/SGST across all items — the item table below shows each
  // item's own split; these are just the column totals. Intra-state
  // (CGST+SGST) is assumed, since this is a single-state local store; for
  // an out-of-state shipment the same total would legally need to be
  // IGST instead — see your accountant if that ever applies here.
  const totalTax = order.tax || 0;
  const totalCgst = totalTax / 2;
  const totalSgst = totalTax / 2;
  const address = businessInfo.address || {};

  return (
    <div className="max-w-3xl mx-auto">
      <div className="flex justify-between items-center mb-6 print:hidden">
        <Link to="/" className="inline-flex items-center gap-1.5 text-sm text-gray-500 hover:text-brandAccent">
          <ArrowLeft size={15} /> Back home
        </Link>
        <button
          onClick={() => window.print()}
          className="inline-flex items-center gap-2 px-4 py-2 bg-[#1C1A18] dark:bg-[#F5F3EF] text-[#FAF6EE] dark:text-[#1C1A18] rounded text-sm font-semibold"
        >
          <Printer size={15} /> Print
        </button>
      </div>

      {/* Status tracking — screen-only. Not part of the formal GST bill
          below (which is the thing that stays fixed once printed/emailed),
          so this is excluded from print output. */}
      <div className="bg-white dark:bg-[#1A1A20] border border-gray-200 dark:border-gray-800 rounded-sm p-6 mb-6 print:hidden">
        <p className="text-xs font-bold uppercase tracking-wider text-gray-400 mb-4">Order Status</p>
        <OrderStatusTimeline status={order.status} />
      </div>

      <div className="invoice-sheet bg-white dark:bg-[#1A1A20] border border-gray-200 dark:border-gray-800 rounded-sm p-4 sm:p-8 print:border-0 print:p-0 font-mono text-[13px] leading-relaxed text-gray-800 dark:text-gray-200">
        {/* Store header */}
        <div className="text-center pb-4 border-b-2 border-dashed border-gray-300 dark:border-gray-700 mb-4">
          <h1 className="font-serif text-xl font-black tracking-wide text-gray-900 dark:text-white uppercase">{businessInfo.storeName}</h1>
          {(address.line1 || address.line2) && (
            <p className="text-gray-500 mt-0.5">{[address.line1, address.line2].filter(Boolean).join(', ')}</p>
          )}
          {businessInfo.gstin && <p className="text-gray-500">GSTIN: {businessInfo.gstin}</p>}
          {(businessInfo.phone1 || businessInfo.phone2) && (
            <p className="text-gray-500">Phone: {[businessInfo.phone1, businessInfo.phone2].filter(Boolean).join(' / ')}</p>
          )}
        </div>

        <h2 className="text-center font-bold tracking-[0.3em] text-gray-900 dark:text-white mb-4">INVOICE</h2>

        {/* Invoice meta + Bill To */}
        <div className="grid grid-cols-2 gap-6 mb-4 text-xs">
          <div className="space-y-0.5">
            <p><span className="text-gray-400">Invoice No:</span> <span className="font-bold text-gray-900 dark:text-white">{order.invoiceNumber || '—'}</span></p>
            <p><span className="text-gray-400">Order ID:</span> {order.orderId}</p>
            <p><span className="text-gray-400">Date:</span> {formatDate(order.createdAt)}</p>
            <p><span className="text-gray-400">Time:</span> {formatTime(order.createdAt)}</p>
          </div>
          <div className="space-y-0.5 text-right">
            <p className="text-gray-400 uppercase tracking-wider text-[10px] font-bold">Bill To</p>
            <p className="font-bold text-gray-900 dark:text-white">{order.name}</p>
            <p className="text-gray-500">{order.phone}</p>
            <p className="text-gray-500">{order.email}</p>
          </div>
        </div>

        <div className="mb-4 text-xs">
          <p className="text-gray-400 uppercase tracking-wider text-[10px] font-bold mb-0.5">Ship To</p>
          <p className="text-gray-500">{order.address}, {order.city} {order.zip}</p>
        </div>

        <div className="border-t border-dashed border-gray-300 dark:border-gray-700 my-3" />

        {/* Item table */}
        {/* Phones: one stacked card per item (below). sm+ and print: the full table. */}
        <div className="hidden sm:block print:block overflow-x-auto -mx-1 px-1">
          <table className="w-full text-xs min-w-[560px]">
            <thead>
              <tr className="border-b border-gray-300 dark:border-gray-700 text-[10px] uppercase font-bold tracking-wider text-gray-400">
                <th className="text-left py-1.5 pr-2">Item</th>
                <th className="text-center py-1.5 px-1">Qty</th>
                <th className="text-right py-1.5 px-1">Rate</th>
                <th className="text-right py-1.5 px-1">Amount</th>
                <th className="text-right py-1.5 px-1">GST%</th>
                <th className="text-right py-1.5 px-1">CGST</th>
                <th className="text-right py-1.5 px-1">SGST</th>
                <th className="text-right py-1.5 pl-1">Total</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item, idx) => {
                const lineAmount = (item.price || 0) * (item.quantity || 0);
                const lineTaxAmount = isGstFree ? 0 : (item.taxAmount || 0);
                const lineCgst = lineTaxAmount / 2;
                const lineSgst = lineTaxAmount / 2;
                const lineTaxable = item.taxableAmount ?? lineAmount;
                const gstRate = isGstFree ? 0 : (item.gstRate || 0);
                return (
                  <tr key={idx} className="border-b border-gray-100 dark:border-gray-900">
                    <td className="py-2 pr-2 text-gray-900 dark:text-white">
                      {item.title}{item.selectedSize ? ` (${item.selectedSize})` : ''}
                    </td>
                    <td className="py-2 px-1 text-center text-gray-500">{item.quantity}</td>
                    <td className="py-2 px-1 text-right text-gray-500">{money(item.price)}</td>
                    <td className="py-2 px-1 text-right text-gray-500">{money(lineAmount)}</td>
                    <td className="py-2 px-1 text-right text-gray-500">{gstRate}%</td>
                    <td className="py-2 px-1 text-right text-gray-500">{money(lineCgst)}</td>
                    <td className="py-2 px-1 text-right text-gray-500">{money(lineSgst)}</td>
                    <td className="py-2 pl-1 text-right font-bold text-gray-900 dark:text-white">
                      {money(lineTaxable + lineTaxAmount)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="sm:hidden print:hidden space-y-3">
          {items.map((item, idx) => {
            const lineAmount = (item.price || 0) * (item.quantity || 0);
            const lineTaxAmount = isGstFree ? 0 : (item.taxAmount || 0);
            const lineTaxable = item.taxableAmount ?? lineAmount;
            const gstRate = isGstFree ? 0 : (item.gstRate || 0);
            return (
              <div key={idx} className="border border-gray-200 dark:border-gray-800 rounded p-3 text-xs">
                <div className="flex justify-between gap-3 font-bold text-gray-900 dark:text-white mb-2">
                  <span className="min-w-0 break-words">{item.title}{item.selectedSize ? ` (${item.selectedSize})` : ''}</span>
                  <span className="shrink-0">Qty {item.quantity}</span>
                </div>
                <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-gray-500">
                  <div className="flex justify-between"><span>Rate</span><span>{money(item.price)}</span></div>
                  <div className="flex justify-between"><span>Amount</span><span>{money(lineAmount)}</span></div>
                  <div className="flex justify-between"><span>GST</span><span>{gstRate}%</span></div>
                  <div className="flex justify-between"><span>CGST</span><span>{money(lineTaxAmount / 2)}</span></div>
                  <div className="flex justify-between col-start-2"><span>SGST</span><span>{money(lineTaxAmount / 2)}</span></div>
                </div>
                <div className="flex justify-between font-bold text-gray-900 dark:text-white border-t border-gray-100 dark:border-gray-800 mt-2 pt-2">
                  <span>Line total</span><span>{money(lineTaxable + lineTaxAmount)}</span>
                </div>
              </div>
            );
          })}
        </div>

        <div className="border-t border-dashed border-gray-300 dark:border-gray-700 my-3" />

        {/* Totals */}
        <div className="flex justify-end">
          <div className="w-full sm:w-64 space-y-1 text-xs">
            <div className="flex justify-between text-gray-500">
              <span>Subtotal</span>
              <span>{money(subtotal)}</span>
            </div>
            {order.discountAmount > 0 && (
              <div className="flex justify-between text-green-600 dark:text-green-400">
                <span>Coupon{order.couponCode ? ` (${order.couponCode})` : ''}</span>
                <span>−{money(order.discountAmount)}</span>
              </div>
            )}
            <div className="flex justify-between text-gray-500">
              <span>Taxable Value</span>
              <span>{money(subtotal - (order.discountAmount || 0))}</span>
            </div>
            {isGstFree ? (
              <div className="flex justify-between text-green-600 dark:text-green-400">
                <span>GST (waived — coupon)</span>
                <span>{money(0)}</span>
              </div>
            ) : (
              <>
                <div className="flex justify-between text-gray-500">
                  <span>CGST</span>
                  <span>{money(totalCgst)}</span>
                </div>
                <div className="flex justify-between text-gray-500">
                  <span>SGST</span>
                  <span>{money(totalSgst)}</span>
                </div>
              </>
            )}
            <div className="flex justify-between font-bold text-sm text-gray-900 dark:text-white pt-1.5 border-t border-gray-300 dark:border-gray-700">
              <span>TOTAL</span>
              <span>{money(order.total)}</span>
            </div>
          </div>
        </div>

        <div className="border-t border-dashed border-gray-300 dark:border-gray-700 my-3" />

        {/* Amount in words */}
        <div className="text-xs mb-4">
          <p className="text-gray-400 uppercase tracking-wider text-[10px] font-bold mb-0.5">Amount in Words</p>
          <p className="text-gray-700 dark:text-gray-300 italic">{amountInWords(order.total)}</p>
        </div>

        {/* Payment details */}
        <div className="text-xs space-y-0.5 mb-4">
          <p><span className="text-gray-400">Payment Mode:</span> {PAYMENT_METHOD_LABEL[order.paymentMethod] || (order.paymentMethod || '—').toUpperCase()}</p>
          <p><span className="text-gray-400">Payment Status:</span> <span className="font-bold text-gray-900 dark:text-white">{PAYMENT_STATUS_LABEL[order.paymentStatus] || (order.paymentStatus || order.status || 'pending').replace(/_/g, ' ').toUpperCase()}</span></p>
          {order.transactionId && <p><span className="text-gray-400">Transaction ID:</span> {order.transactionId}</p>}
        </div>

        <div className="border-t-2 border-dashed border-gray-300 dark:border-gray-700 pt-4 text-center text-xs text-gray-500">
          <p className="font-semibold text-gray-700 dark:text-gray-300">Thank you for shopping with us!</p>
          {(businessInfo.phone1 || businessInfo.email) && (
            <p className="mt-2">
              Returns/Support: {[businessInfo.phone1, businessInfo.phone2, businessInfo.email].filter((v) => v && !v.startsWith('REPLACE_ME')).join(' | ') || '—'}
            </p>
          )}
        </div>
      </div>
    </div>
  );
};

export default OrderInvoice;
