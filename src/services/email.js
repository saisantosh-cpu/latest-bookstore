import emailjs from '@emailjs/browser';

// EmailJS lets you send real emails straight from the browser — no backend
// server needed, free for up to 200 emails/month. See README.md for setup.
const SERVICE_ID = import.meta.env.VITE_EMAILJS_SERVICE_ID;
const TEMPLATE_ID = import.meta.env.VITE_EMAILJS_TEMPLATE_ID;
const CONTACT_TEMPLATE_ID = import.meta.env.VITE_EMAILJS_CONTACT_TEMPLATE_ID;
const PUBLIC_KEY = import.meta.env.VITE_EMAILJS_PUBLIC_KEY;

export const isEmailConfigured = Boolean(SERVICE_ID && TEMPLATE_ID && PUBLIC_KEY);
export const isContactFormConfigured = Boolean(SERVICE_ID && CONTACT_TEMPLATE_ID && PUBLIC_KEY);

/**
 * Sends an order confirmation email to the customer.
 * Silently does nothing (and resolves) if EmailJS isn't configured yet —
 * this should never block or break the checkout flow.
 */
export const sendOrderConfirmationEmail = async ({ toEmail, toName, orderId, total, itemsSummary }) => {
  if (!isEmailConfigured) {
    console.warn('[email] EmailJS is not configured — skipping order confirmation email. See README.md.');
    return { skipped: true };
  }

  return emailjs.send(
    SERVICE_ID,
    TEMPLATE_ID,
    {
      to_email: toEmail,
      to_name: toName,
      order_id: orderId,
      order_total: `₹${(total || 0).toLocaleString('en-IN')}`,
      order_items: itemsSummary,
    },
    { publicKey: PUBLIC_KEY }
  );
};

/**
 * Sends a Contact Us form submission via POST /api/contact, which
 * validates, rate-limits, and bot-checks the request server-side before
 * relaying it through EmailJS (see api/contact.js) — the browser no
 * longer calls EmailJS for this form directly.
 *
 * `honeypot` is a hidden field real visitors never fill in; forward
 * whatever the form collected there as-is and let the server decide.
 */
export const sendContactMessage = async ({ name, email, phone, orderId, subject, message, honeypot }) => {
  const response = await fetch('/api/contact', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, email, phone, orderId, subject, message, website: honeypot }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data?.error || 'not_configured');
  }
  return data;
};
