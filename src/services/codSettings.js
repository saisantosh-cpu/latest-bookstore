import { useEffect, useState } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import { db, isFirebaseConfigured } from '../firebase/config';

// Must match api/_lib/codSettings.js — the server enforces these again.
export const COD_DEFAULTS = {
  enabled: true,
  requirePhoneOtp: true,
  maxOrderValue: 3000,
  maxOrdersPerDay: 3,
};

const normalise = (d = {}) => ({
  enabled: typeof d.enabled === 'boolean' ? d.enabled : COD_DEFAULTS.enabled,
  requirePhoneOtp:
    typeof d.requirePhoneOtp === 'boolean' ? d.requirePhoneOtp : COD_DEFAULTS.requirePhoneOtp,
  maxOrderValue: Number.isFinite(Number(d.maxOrderValue)) ? Number(d.maxOrderValue) : COD_DEFAULTS.maxOrderValue,
  maxOrdersPerDay: Number.isFinite(Number(d.maxOrdersPerDay)) ? Number(d.maxOrdersPerDay) : COD_DEFAULTS.maxOrdersPerDay,
});

/** Live COD settings (settings/cod). Falls back to safe defaults. */
export function useCodSettings() {
  const [settings, setSettings] = useState(COD_DEFAULTS);

  useEffect(() => {
    if (!isFirebaseConfigured) return undefined;
    const unsub = onSnapshot(
      doc(db, 'settings', 'cod'),
      (snap) => setSettings(snap.exists() ? normalise(snap.data()) : COD_DEFAULTS),
      () => setSettings(COD_DEFAULTS)
    );
    return unsub;
  }, []);

  return settings;
}

export { normalise as normaliseCodSettings };
