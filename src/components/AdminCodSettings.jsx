import React, { useEffect, useState } from 'react';
import { doc, getDoc, setDoc, serverTimestamp } from 'firebase/firestore';
import { db } from '../firebase/config';
import { useToast } from '../context/ToastContext';
import { COD_DEFAULTS, normaliseCodSettings } from '../services/codSettings';

const Toggle = ({ label, hint, checked, onChange }) => (
  <label className="flex items-start justify-between gap-4 py-3 cursor-pointer">
    <span>
      <span className="block text-sm font-bold text-gray-900 dark:text-white">{label}</span>
      {hint && <span className="block text-xs text-gray-500 mt-0.5">{hint}</span>}
    </span>
    <input
      type="checkbox"
      checked={checked}
      onChange={(e) => onChange(e.target.checked)}
      className="mt-1 h-5 w-5 accent-[#C85A32]"
    />
  </label>
);

const AdminCodSettings = () => {
  const toast = useToast();
  const [form, setForm] = useState(COD_DEFAULTS);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const snap = await getDoc(doc(db, 'settings', 'cod'));
        if (snap.exists()) setForm(normaliseCodSettings(snap.data()));
      } catch (err) {
        console.error('Failed to load COD settings:', err);
        toast?.show('Could not load COD settings.', 'error');
      }
      setLoading(false);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const save = async (e) => {
    e.preventDefault();
    const maxOrderValue = Number(form.maxOrderValue);
    const maxOrdersPerDay = Number(form.maxOrdersPerDay);
    if (!(maxOrderValue >= 0 && maxOrderValue <= 1000000)) {
      toast?.show('Max COD order value must be between 0 and 10,00,000.', 'error');
      return;
    }
    if (!(Number.isInteger(maxOrdersPerDay) && maxOrdersPerDay >= 0 && maxOrdersPerDay <= 100)) {
      toast?.show('Max COD orders per day must be a whole number from 0 to 100.', 'error');
      return;
    }
    setSaving(true);
    try {
      await setDoc(doc(db, 'settings', 'cod'), {
        enabled: Boolean(form.enabled),
        requirePhoneOtp: Boolean(form.requirePhoneOtp),
        maxOrderValue,
        maxOrdersPerDay,
        updatedAt: serverTimestamp(),
      });
      toast?.show('COD settings saved.', 'success');
    } catch (err) {
      console.error('Failed to save COD settings:', err);
      toast?.show('Could not save COD settings.', 'error');
    }
    setSaving(false);
  };

  if (loading) return <p className="text-sm text-gray-500">Loading…</p>;

  return (
    <div>
      <div className="mb-6">
        <h2 className="text-xl font-black text-gray-900 dark:text-white tracking-tight">COD Settings</h2>
        <p className="text-gray-500 dark:text-gray-400 mt-0.5 text-sm font-medium">
          Control Cash on Delivery at checkout. Limits are enforced on the server too.
        </p>
      </div>

      <form
        onSubmit={save}
        className="bg-white dark:bg-darkZincAlt rounded-2xl border border-gray-100 dark:border-gray-800 p-5 max-w-xl space-y-2"
      >
        <Toggle
          label="Cash on Delivery enabled"
          hint="Turn off to hide/block COD; online payment keeps working."
          checked={form.enabled}
          onChange={(v) => setForm({ ...form, enabled: v })}
        />
        <Toggle
          label="Require phone OTP"
          hint="Customer must sign in and verify the order's phone number by SMS OTP."
          checked={form.requirePhoneOtp}
          onChange={(v) => setForm({ ...form, requirePhoneOtp: v })}
        />

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-gray-500 mb-1.5">
              Max COD order value (₹, 0 = no limit)
            </label>
            <input
              type="number"
              min="0"
              max="1000000"
              value={form.maxOrderValue}
              onChange={(e) => setForm({ ...form, maxOrderValue: e.target.value })}
              className="w-full p-3 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-darkZinc dark:text-white"
            />
          </div>
          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-gray-500 mb-1.5">
              Max COD orders / day (0 = no limit)
            </label>
            <input
              type="number"
              min="0"
              max="100"
              step="1"
              value={form.maxOrdersPerDay}
              onChange={(e) => setForm({ ...form, maxOrdersPerDay: e.target.value })}
              className="w-full p-3 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-darkZinc dark:text-white"
            />
          </div>
        </div>

        <div className="pt-3">
          <button
            type="submit"
            disabled={saving}
            className="px-5 py-2.5 rounded-xl bg-[#C85A32] text-white font-bold text-sm disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Save settings'}
          </button>
        </div>
      </form>
    </div>
  );
};

export default AdminCodSettings;
