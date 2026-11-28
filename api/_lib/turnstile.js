// Server-side verification of a Cloudflare Turnstile token (free service).
// The token is produced by the widget in the browser, but ONLY Cloudflare's
// siteverify endpoint can say whether it is genuine — so the decision is made
// here, with a secret the browser never sees.

const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

const isProduction = () => process.env.VERCEL_ENV === 'production' || process.env.NODE_ENV === 'production';

export const turnstileConfigured = () => Boolean(process.env.TURNSTILE_SECRET_KEY);

/**
 * @returns {Promise<{ ok: boolean, reason: 'ok'|'skipped'|'not_configured'|'missing'|'invalid'|'unavailable' }>}
 * 'skipped' = not configured AND not production (local dev / tests only).
 */
export async function verifyTurnstile(token, remoteIp) {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret) {
    return isProduction() ? { ok: false, reason: 'not_configured' } : { ok: true, reason: 'skipped' };
  }
  if (typeof token !== 'string' || token.length < 10 || token.length > 2048) return { ok: false, reason: 'missing' };
  try {
    const form = new URLSearchParams({ secret, response: token });
    if (remoteIp && remoteIp !== 'unknown') form.set('remoteip', remoteIp);
    const res = await fetch(VERIFY_URL, { method: 'POST', body: form, signal: AbortSignal.timeout(5000) });
    if (!res.ok) return { ok: false, reason: 'unavailable' };
    const data = await res.json();
    return data && data.success === true ? { ok: true, reason: 'ok' } : { ok: false, reason: 'invalid' };
  } catch (err) {
    console.error('Turnstile verification unavailable:', err?.message || err);
    return { ok: false, reason: 'unavailable' };
  }
}
