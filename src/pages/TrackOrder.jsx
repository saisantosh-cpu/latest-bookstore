import React, { useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { Search } from 'lucide-react';

// A standalone entry point for someone who has ONLY their order number (no
// saved link, no confirmation email at hand) — e.g. typed from a photo of
// the printed slip, or read out over a phone call. It doesn't do the
// lookup itself; it passes the order number in the URL and the email in
// router state (so the email never appears in the address bar) and hands
// off to OrderInvoice, which already knows how to verify ownership
// and fetch the order (see /api/get-order). Signed-in customers don't need
// this at all — their orders already live in their profile.
const TrackOrder = () => {
  const navigate = useNavigate();
  const [orderId, setOrderId] = useState('');
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');

  const handleSubmit = (e) => {
    e.preventDefault();
    const trimmedId = orderId.trim().toUpperCase();
    const trimmedEmail = email.trim();
    if (!trimmedId || !trimmedEmail) {
      setError('Please enter both your order number and the email used at checkout.');
      return;
    }
    // Email goes in router state, not the URL, so it stays out of history/logs.
    navigate(`/invoice/${encodeURIComponent(trimmedId)}`, { state: { email: trimmedEmail } });
  };

  return (
    <div className="max-w-sm mx-auto px-4 py-12 text-center">
      <div className="w-12 h-12 rounded-full bg-brandAccent/10 flex items-center justify-center mx-auto mb-4">
        <Search size={20} className="text-brandAccent" />
      </div>
      <h1 className="font-serif text-2xl font-black text-gray-900 dark:text-white mb-1.5">Track Your Order</h1>
      <p className="text-sm text-gray-500 mb-6">
        Enter your order number and the email used at checkout to view your invoice.
      </p>

      <form onSubmit={handleSubmit} className="space-y-3 text-left">
        <div>
          <label htmlFor="track-order-id" className="block text-xs font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400 mb-1.5">
            Order Number
          </label>
          <input
            id="track-order-id"
            type="text"
            value={orderId}
            onChange={(e) => setOrderId(e.target.value)}
            placeholder="NB-XXXXXXXXXX"
            required
            className="w-full p-3 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-darkZinc dark:text-white text-sm focus:ring-2 focus:ring-brandAccent focus:outline-none font-mono uppercase"
          />
          <p className="text-[11px] text-gray-400 mt-1">Found on your order confirmation or invoice — e.g. NB-4K92P0S7QX.</p>
        </div>
        <div>
          <label htmlFor="track-order-email" className="block text-xs font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400 mb-1.5">
            Email
          </label>
          <input
            id="track-order-email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            required
            className="w-full p-3 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-darkZinc dark:text-white text-sm focus:ring-2 focus:ring-brandAccent focus:outline-none"
          />
        </div>

        {error && <p className="text-xs text-red-500">{error}</p>}

        <button
          type="submit"
          className="w-full px-4 py-3 bg-[#1C1A18] dark:bg-[#F5F3EF] text-[#FAF6EE] dark:text-[#1C1A18] rounded-lg text-sm font-semibold"
        >
          View Invoice
        </button>
      </form>

      <p className="text-xs text-gray-400 mt-6">
        Signed in already? <Link to="/profile" className="font-semibold text-brandAccent">See all your orders</Link> instead — no order number needed.
      </p>
      <Link to="/" className="inline-block mt-4 text-sm font-semibold text-brandAccent">Back to home</Link>
    </div>
  );
};

export default TrackOrder;
