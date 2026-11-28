import { rateLimit } from './_lib/rateLimit.js';
import { parseJsonBody, hasControlChars } from './_lib/validate.js';

// HIGH fix: the contact form used to call EmailJS directly from the
// browser with no rate limiting, no server-side validation, and no bot
// protection — anyone could script arbitrary, unlimited submissions.
// The form now posts here first. This endpoint validates and rate-limits
// the request, then sends the email itself via EmailJS's REST API
// (server-side), so a request that never came through this endpoint can't
// send mail on the store's behalf.
//
// No new secret is required to run this: EMAILJS_SERVICE_ID /
// EMAILJS_CONTACT_TEMPLATE_ID / EMAILJS_PUBLIC_KEY below intentionally
// fall back to the existing VITE_EMAILJS_* values (a "public key" is,
// deliberately, not a secret — see EmailJS's own docs). The one optional
// addition is EMAILJS_PRIVATE_KEY: EmailJS's REST API rejects server-to-
// server (non-browser) requests unless either "Allow non-browser
// requests" is turned on for the account, or an accessToken (private key)
// is sent. If you have a private key, set EMAILJS_PRIVATE_KEY and it will
// be used automatically; otherwise, enable that setting in your EmailJS
// dashboard. See README.md.

const MAX_LENGTHS = { name: 100, email: 254, phone: 20, orderId: 40, subject: 150, message: 3000 };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function badRequest(res, error) {
  return res.status(400).json({ error });
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  // Fail-open: a contact form should never become unusable just because
  // the rate-limit store itself is briefly unavailable.
  if (!(await rateLimit(req, res, { key: 'contact', max: 5, windowMs: 60 * 60 * 1000, failClosed: false }))) return;

  const body = parseJsonBody(req, res, {
    allowed: ['name', 'email', 'phone', 'orderId', 'subject', 'message', 'website'],
    maxBytes: 16 * 1024,
  });
  if (!body) return;
  const { name, email, phone = '', orderId = '', subject, message } = body;

  // Honeypot: a hidden field real users never see or fill in. Any non-empty
  // value here means a bot filled in every field it could find — reject,
  // but with a generic-looking success response so the bot doesn't learn
  // its field name was detected and adapt.
  if (typeof body.website === 'string' && body.website.trim() !== '') {
    return res.status(200).json({ ok: true });
  }

  if (typeof name !== 'string' || !name.trim()) return badRequest(res, 'Please enter your name.');
  if (typeof email !== 'string' || !EMAIL_RE.test(email.trim())) return badRequest(res, 'Please enter a valid email address.');
  if (typeof subject !== 'string' || !subject.trim()) return badRequest(res, 'Please enter a subject.');
  if (typeof message !== 'string' || !message.trim()) return badRequest(res, 'Please enter a message.');

  // Optional fields must still be strings if present (never objects/arrays).
  if (typeof phone !== 'string' || typeof orderId !== 'string') {
    return badRequest(res, 'Invalid contact details.');
  }
  // These values end up in an email: no control characters (tab/newline are
  // fine in the message body, which is why they are excluded from the check).
  if ([name, email, phone, orderId, subject, message].some(hasControlChars)) {
    return badRequest(res, 'Your message contains invalid characters.');
  }

  for (const [field, max] of Object.entries(MAX_LENGTHS)) {
    const value = body[field];
    if (typeof value === 'string' && value.length > max) {
      return badRequest(res, `${field === 'orderId' ? 'Order ID' : field[0].toUpperCase() + field.slice(1)} is too long.`);
    }
  }

  const SERVICE_ID = process.env.EMAILJS_SERVICE_ID || process.env.VITE_EMAILJS_SERVICE_ID;
  const TEMPLATE_ID = process.env.EMAILJS_CONTACT_TEMPLATE_ID || process.env.VITE_EMAILJS_CONTACT_TEMPLATE_ID;
  const PUBLIC_KEY = process.env.EMAILJS_PUBLIC_KEY || process.env.VITE_EMAILJS_PUBLIC_KEY;
  const PRIVATE_KEY = process.env.EMAILJS_PRIVATE_KEY;

  if (!SERVICE_ID || !TEMPLATE_ID || !PUBLIC_KEY) {
    // Controlled, generic error — never leak which env var is missing.
    console.error('[api/contact] EmailJS is not configured.');
    return res.status(503).json({ error: 'The contact form is not available right now. Please try again later.' });
  }

  try {
    const emailRes = await fetch('https://api.emailjs.com/api/v1.0/email/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service_id: SERVICE_ID,
        template_id: TEMPLATE_ID,
        user_id: PUBLIC_KEY,
        ...(PRIVATE_KEY ? { accessToken: PRIVATE_KEY } : {}),
        template_params: {
          from_name: name.trim().slice(0, MAX_LENGTHS.name),
          from_email: email.trim().slice(0, MAX_LENGTHS.email),
          from_phone: String(phone).trim().slice(0, MAX_LENGTHS.phone),
          order_id: (orderId && String(orderId).trim()) || '—',
          subject: subject.trim().slice(0, MAX_LENGTHS.subject),
          message: message.trim().slice(0, MAX_LENGTHS.message),
        },
      }),
    });

    if (!emailRes.ok) {
      // Controlled response: log the provider's detail server-side only.
      const detail = await emailRes.text().catch(() => '');
      console.error('[api/contact] EmailJS send failed:', emailRes.status, detail);
      return res.status(502).json({ error: 'Could not send your message right now. Please try again shortly.' });
    }
  } catch (err) {
    console.error('[api/contact] EmailJS request error:', err);
    return res.status(502).json({ error: 'Could not send your message right now. Please try again shortly.' });
  }

  return res.status(200).json({ ok: true });
}
