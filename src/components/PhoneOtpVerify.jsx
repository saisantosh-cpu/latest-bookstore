import React, { useEffect, useRef, useState } from 'react';
import { BadgeCheck, Loader2, Smartphone } from 'lucide-react';
import {
  RecaptchaVerifier,
  linkWithPhoneNumber,
  unlink,
} from 'firebase/auth';
import { auth } from '../firebase/config';

const last10 = (p) => String(p || '').replace(/\D/g, '').slice(-10);
const VALID_PHONE = /^[6-9]\d{9}$/;
const RESEND_SECONDS = 30;

const errorMessage = (err) => {
  switch (err?.code) {
    case 'auth/invalid-phone-number':
      return 'That phone number looks invalid. Please check it.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Please wait a few minutes and try again.';
    case 'auth/invalid-verification-code':
      return 'Wrong OTP. Please check the code and try again.';
    case 'auth/code-expired':
      return 'This OTP has expired. Please request a new one.';
    case 'auth/credential-already-in-use':
    case 'auth/account-exists-with-different-credential':
      return 'This number is already linked to another account. Use a different number.';
    case 'auth/captcha-check-failed':
    case 'auth/missing-recaptcha-token':
      return 'Security check failed. Please refresh the page and try again.';
    case 'auth/quota-exceeded':
      return 'SMS limit reached right now. Please pay online or try later.';
    case 'auth/network-request-failed':
      return 'Network problem. Check your connection and try again.';
    case 'auth/requires-recent-login':
      return 'Please sign out and sign in again, then verify your phone.';
    default:
      return 'Could not verify your phone. Please try again.';
  }
};

/**
 * Phone OTP verification for Cash on Delivery.
 * Links the typed phone number to the signed-in Firebase account. Once linked,
 * the account's ID token carries a `phone_number` claim, which api/create-order.js
 * checks against the order's phone.
 *
 * Props:
 *   phone             10-digit number from the checkout form
 *   onVerifiedChange  (boolean) => void
 */
const PhoneOtpVerify = ({ phone, onVerifiedChange }) => {
  const [verified, setVerified] = useState(false);
  const [codeSent, setCodeSent] = useState(false);
  const [otp, setOtp] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [cooldown, setCooldown] = useState(0);

  const confirmationRef = useRef(null);
  const verifierRef = useRef(null);
  const holderRef = useRef(null);

  const phoneValid = VALID_PHONE.test(phone || '');

  const updateVerified = (v) => {
    setVerified(v);
    onVerifiedChange?.(v);
  };

  const clearVerifier = () => {
    try {
      verifierRef.current?.clear();
    } catch {
      /* ignore */
    }
    verifierRef.current = null;
    if (holderRef.current) holderRef.current.innerHTML = '';
  };

  // Re-check whenever the phone field changes: already verified for THIS number?
  useEffect(() => {
    const current = auth?.currentUser;
    const linked = current?.phoneNumber ? last10(current.phoneNumber) : '';
    const ok = phoneValid && linked === last10(phone);

    updateVerified(ok);
    if (!ok) {
      // Number changed -> any pending OTP no longer applies.
      setCodeSent(false);
      setOtp('');
      confirmationRef.current = null;
    }
    setError('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phone]);

  useEffect(() => {
    if (cooldown <= 0) return undefined;
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  useEffect(() => () => clearVerifier(), []);

  const sendOtp = async () => {
    const current = auth?.currentUser;
    if (!current) {
      setError('Please sign in to verify your phone.');
      return;
    }
    if (!phoneValid) {
      setError('Enter a valid 10-digit phone number above first.');
      return;
    }

    setBusy(true);
    setError('');
    try {
      // A different number is already linked -> replace it.
      if (current.providerData.some((p) => p.providerId === 'phone')) {
        await unlink(current, 'phone');
        await current.getIdToken(true);
      }

      clearVerifier();
      const el = document.createElement('div');
      holderRef.current.appendChild(el);
      verifierRef.current = new RecaptchaVerifier(auth, el, { size: 'invisible' });

      confirmationRef.current = await linkWithPhoneNumber(
        current,
        `+91${phone}`,
        verifierRef.current
      );
      setCodeSent(true);
      setOtp('');
      setCooldown(RESEND_SECONDS);
    } catch (err) {
      console.error('Send OTP failed:', err);
      setError(errorMessage(err));
      clearVerifier();
    }
    setBusy(false);
  };

  const confirmOtp = async () => {
    if (!confirmationRef.current || otp.length !== 6) return;
    setBusy(true);
    setError('');
    try {
      await confirmationRef.current.confirm(otp);
      // Pull the new phone_number claim into the ID token used by the API.
      await auth.currentUser.reload();
      await auth.currentUser.getIdToken(true);
      setCodeSent(false);
      setOtp('');
      confirmationRef.current = null;
      clearVerifier();
      updateVerified(true);
    } catch (err) {
      console.error('Confirm OTP failed:', err);
      setError(errorMessage(err));
    }
    setBusy(false);
  };

  if (verified) {
    return (
      <div
        role="status"
        className="flex items-center gap-2 text-sm text-green-700 dark:text-green-400 font-medium"
      >
        <BadgeCheck size={18} /> Phone number +91 {phone} verified
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-[#E8E1D4] dark:border-gray-700 p-4 space-y-3">
      <div className="flex items-center gap-2 text-sm font-semibold text-[#1C1A18] dark:text-[#FAF6EE]">
        <Smartphone size={16} /> Verify your phone for Cash on Delivery
      </div>

      {!codeSent ? (
        <>
          <p className="text-xs text-[#877F74]">
            We'll send a 6-digit OTP by SMS to +91 {phoneValid ? phone : '••••••••••'}.
          </p>
          <button
            type="button"
            onClick={sendOtp}
            disabled={busy || !phoneValid}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#C85A32] text-white text-sm font-semibold disabled:opacity-50"
          >
            {busy && <Loader2 size={14} className="animate-spin" />} Send OTP
          </button>
        </>
      ) : (
        <>
          <p className="text-xs text-[#877F74]">Enter the 6-digit OTP sent to +91 {phone}.</p>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={otp}
              onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder="123456"
              aria-label="OTP"
              className="w-32 px-3 py-2 rounded-lg border border-[#E8E1D4] dark:border-gray-700 bg-transparent tracking-widest text-center"
            />
            <button
              type="button"
              onClick={confirmOtp}
              disabled={busy || otp.length !== 6}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#C85A32] text-white text-sm font-semibold disabled:opacity-50"
            >
              {busy && <Loader2 size={14} className="animate-spin" />} Verify
            </button>
            <button
              type="button"
              onClick={sendOtp}
              disabled={busy || cooldown > 0}
              className="text-xs underline text-[#C85A32] disabled:opacity-50 disabled:no-underline"
            >
              {cooldown > 0 ? `Resend in ${cooldown}s` : 'Resend OTP'}
            </button>
          </div>
        </>
      )}

      {error && (
        <p role="alert" className="text-xs text-red-600">
          {error}
        </p>
      )}

      {/* invisible reCAPTCHA mounts here */}
      <div ref={holderRef} />
    </div>
  );
};

export default PhoneOtpVerify;
