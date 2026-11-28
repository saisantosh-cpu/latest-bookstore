import React, { useEffect, useMemo, useState } from 'react';
import { collection, onSnapshot, orderBy, query, getDocs } from 'firebase/firestore';
import { RotateCcw, X, Plus, AlertTriangle, Eye, History } from 'lucide-react';
import { db, isFirebaseConfigured } from '../firebase/config';
import { useOrders } from '../context/OrderContext';
import { useToast } from '../context/ToastContext';
import { recordManualRefund, updateRefundStatus } from '../services/refunds';
import { TableSkeleton } from './Skeleton';

// Refunds are issued by hand in the payment gateway's dashboard. This tab only
// RECORDS them: what is owed, what the admin did, and what the gateway
// confirmed. Every rule is enforced again by /api/admin-refunds.

const STATUS_STYLE = {
  refund_requested: { label: 'Requested', cls: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-900/20 dark:text-amber-400 dark:border-amber-800/50' },
  refund_pending: { label: 'Pending at gateway', cls: 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-900/20 dark:text-blue-400 dark:border-blue-800/50' },
  refunded: { label: 'Refunded', cls: 'bg-green-50 text-green-700 border-green-200 dark:bg-green-900/20 dark:text-green-400 dark:border-green-800/50' },
  refund_failed: { label: 'Failed', cls: 'bg-red-50 text-red-700 border-red-200 dark:bg-red-900/20 dark:text-red-400 dark:border-red-800/50' },
};
// Mirrors api/_lib/refunds.js (convenience only — the server decides).
const NEXT = {
  refund_requested: ['refund_pending', 'refund_failed'],
  refund_pending: ['refunded', 'refund_failed'],
  refund_failed: ['refund_requested'],
  refunded: [],
};
const NEXT_LABEL = {
  refund_pending: 'Mark pending (I started it in the gateway)',
  refunded: 'Mark refunded (gateway confirmed)',
  refund_failed: 'Mark failed',
  refund_requested: 'Re-open',
};
const GATEWAY_LABEL = { cashfree: 'Cashfree', razorpay: 'Razorpay (historical)' };
const RECORDABLE = ['paid', 'paid_refund_failed', 'partially_refunded', 'refund_requested', 'refund_pending', 'refund_failed'];

const money = (n) => `₹${(Number(n) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmt = (ts, withTime = true) => (ts?.toDate ? ts.toDate().toLocaleString('en-IN', withTime ? { dateStyle: 'medium', timeStyle: 'short' } : { dateStyle: 'medium' }) : '—');
const maskEmail = (e) => (e ? e.replace(/^(.).*(@.*)$/, '$1•••$2') : '—');
const maskPhone = (p) => (p ? `${'•'.repeat(Math.max(0, String(p).length - 3))}${String(p).slice(-3)}` : '—');
const remainingOf = (o) => {
  const s = o.refundSummary || {};
  const legacyRefunded = !o.refundSummary && o.paymentStatus === 'refunded' ? o.total : 0;
  return Math.max(0, Math.round(((o.total || 0) - (s.requested || 0) - (s.pending || 0) - (s.refunded || 0) - legacyRefunded) * 100) / 100);
};

const StatusPill = ({ status }) => {
  const c = STATUS_STYLE[status] || { label: status, cls: 'bg-gray-50 text-gray-600 border-gray-200' };
  return <span className={`inline-flex font-bold uppercase tracking-wider rounded border text-[10px] px-2 py-0.5 ${c.cls}`}>{c.label}</span>;
};

const Modal = ({ title, onClose, children }) => (
  <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40" role="dialog" aria-modal="true">
    <div className="bg-white dark:bg-darkZincAlt rounded-2xl w-full max-w-lg max-h-[90vh] overflow-y-auto p-6 border border-gray-100 dark:border-gray-800">
      <div className="flex items-start justify-between mb-4">
        <h3 className="text-lg font-black text-gray-900 dark:text-white">{title}</h3>
        <button onClick={onClose} aria-label="Close" className="text-gray-400 hover:text-gray-700"><X size={18} /></button>
      </div>
      {children}
    </div>
  </div>
);

const inputCls = 'block w-full bg-gray-50 dark:bg-darkZinc border border-gray-200 dark:border-gray-700 text-gray-900 dark:text-white rounded-xl p-2.5 text-sm focus:ring-2 focus:ring-brandAccent focus:outline-none';
const Field = ({ label, children }) => (
  <label className="block mb-3">
    <span className="block text-xs font-bold uppercase tracking-wider text-gray-500 mb-1">{label}</span>
    {children}
  </label>
);

const AdminRefunds = () => {
  const { orders } = useOrders();
  const toast = useToast();
  const [refunds, setRefunds] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [filter, setFilter] = useState('open');
  const [modal, setModal] = useState(null); // { type: 'detail'|'status'|'record', refund?, order? }

  useEffect(() => {
    if (!isFirebaseConfigured) { setLoading(false); return undefined; }
    const q = query(collection(db, 'refunds'), orderBy('requestedAt', 'desc'));
    return onSnapshot(q, (snap) => {
      setRefunds(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
      setLoadError(null);
      setLoading(false);
    }, (err) => { console.error('Failed to load refunds:', err); setLoadError(err); setLoading(false); });
  }, []);

  const orderById = useMemo(() => new Map(orders.map((o) => [o.id, o])), [orders]);
  const rows = useMemo(() => refunds.filter((r) => (filter === 'all' ? true : filter === 'open' ? r.status !== 'refunded' : r.status === filter)), [refunds, filter]);
  const openCount = refunds.filter((r) => r.status !== 'refunded').length;

  // Paid orders cancelled by the OLD automatic-refund code that never got a record.
  const recorded = useMemo(() => new Set(refunds.map((r) => r.orderDocId)), [refunds]);
  const unrecorded = useMemo(() => orders.filter((o) => o.paymentStatus === 'paid_refund_failed' && !recorded.has(o.id)), [orders, recorded]);

  if (!isFirebaseConfigured) return <p className="text-sm text-gray-500">Connect Firebase to manage refunds.</p>;

  return (
    <div>
      <div className="flex flex-wrap justify-between items-start gap-3 mb-5">
        <div>
          <h2 className="text-xl font-black text-gray-900 dark:text-white tracking-tight">Refunds</h2>
          <p className="text-sm text-gray-500 mt-0.5 max-w-2xl">
            Refunds are never sent automatically. Refund the customer from the Cashfree (or, for old orders, Razorpay) dashboard, then record it here.
            A refund is only “Refunded” once you confirm the gateway processed it.
          </p>
        </div>
        <button onClick={() => setModal({ type: 'record' })} className="flex items-center gap-2 px-4 py-2 bg-brandAccent text-white rounded-xl text-sm font-bold">
          <Plus size={15} /> Record a manual refund
        </button>
      </div>

      {unrecorded.length > 0 && (
        <div className="mb-5 p-4 rounded-2xl border border-red-200 bg-red-50 dark:bg-red-900/10 dark:border-red-800/50">
          <p className="flex items-center gap-2 text-sm font-bold text-red-700 dark:text-red-400"><AlertTriangle size={16} /> {unrecorded.length} paid order{unrecorded.length === 1 ? '' : 's'} flagged for a refund but with no refund record</p>
          <ul className="mt-2 space-y-1">
            {unrecorded.map((o) => (
              <li key={o.id} className="flex flex-wrap items-center gap-3 text-xs text-gray-700 dark:text-gray-300">
                <span className="font-mono">{o.orderId}</span><span>{money(o.total)}</span>
                <button onClick={() => setModal({ type: 'record', order: o })} className="font-bold text-brandAccent">Record refund</button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="flex gap-2 mb-4 flex-wrap">
        {[['open', `Open (${openCount})`], ['refund_requested', 'Requested'], ['refund_pending', 'Pending'], ['refund_failed', 'Failed'], ['refunded', 'Refunded'], ['all', 'All']].map(([k, label]) => (
          <button key={k} onClick={() => setFilter(k)} className={`px-3 py-1.5 rounded-lg text-xs font-bold border ${filter === k ? 'bg-brandAccent text-white border-brandAccent' : 'border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300'}`}>{label}</button>
        ))}
      </div>

      <div className="bg-white dark:bg-darkZincAlt rounded-3xl border border-gray-100 dark:border-gray-800 overflow-x-auto">
        {loading ? <div className="p-5"><TableSkeleton rows={4} /></div>
          : loadError ? <p className="p-8 text-sm text-red-600">Could not load refunds. Make sure the latest Firestore rules are deployed.</p>
          : rows.length === 0 ? (
            <div className="p-14 text-center"><RotateCcw className="mx-auto mb-3 text-gray-400" size={26} /><p className="font-bold text-gray-900 dark:text-white">No refunds here.</p></div>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="text-gray-500 uppercase tracking-wider text-[10px]">
                <tr>{['Order', 'Customer', 'Gateway / payment ID', 'Amount', 'Status', 'Reason', 'Gateway refund ID', 'Requested', 'Processed', ''].map((h) => <th key={h} className="px-4 py-3 font-bold whitespace-nowrap">{h}</th>)}</tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                {rows.map((r) => {
                  const o = orderById.get(r.orderDocId);
                  return (
                    <tr key={r.id} className="align-top">
                      <td className="px-4 py-3 font-mono">{r.orderId || r.orderDocId}</td>
                      <td className="px-4 py-3">{o ? <>{o.name}<br /><span className="text-gray-400">{maskEmail(o.email)} · {maskPhone(o.phone)}</span></> : '—'}</td>
                      <td className="px-4 py-3">{GATEWAY_LABEL[r.gateway] || r.gateway}<br /><span className="font-mono text-gray-400">{r.originalPaymentId || '—'}</span></td>
                      <td className="px-4 py-3 font-bold whitespace-nowrap">{money(r.amount)}</td>
                      <td className="px-4 py-3"><StatusPill status={r.status} /></td>
                      <td className="px-4 py-3 max-w-[200px]">{r.reason}{r.status === 'refund_failed' && r.failureReason ? <span className="block text-red-600">Failed: {r.failureReason}</span> : null}</td>
                      <td className="px-4 py-3 font-mono">{r.gatewayRefundId || '—'}</td>
                      <td className="px-4 py-3 whitespace-nowrap">{fmt(r.requestedAt)}</td>
                      <td className="px-4 py-3 whitespace-nowrap">{fmt(r.processedAt, false)}</td>
                      <td className="px-4 py-3 whitespace-nowrap space-x-3">
                        <button onClick={() => setModal({ type: 'detail', refund: r })} className="font-bold text-gray-600 hover:text-brandAccent inline-flex items-center gap-1"><Eye size={12} /> View</button>
                        {NEXT[r.status].length > 0 && <button onClick={() => setModal({ type: 'status', refund: r })} className="font-bold text-brandAccent">Update</button>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
      </div>

      {modal?.type === 'record' && <RecordModal initialOrder={modal.order} orders={orders} onClose={() => setModal(null)} toast={toast} />}
      {modal?.type === 'status' && <StatusModal refund={modal.refund} onClose={() => setModal(null)} toast={toast} />}
      {modal?.type === 'detail' && <DetailModal refund={modal.refund} order={orderById.get(modal.refund.orderDocId)} onClose={() => setModal(null)} />}
    </div>
  );
};

const RecordModal = ({ initialOrder, orders, onClose, toast }) => {
  const candidates = useMemo(() => orders.filter((o) => o.paymentMethod && o.paymentMethod !== 'cod' && RECORDABLE.includes(o.paymentStatus)), [orders]);
  const [orderId, setOrderId] = useState(initialOrder?.id || '');
  const [amount, setAmount] = useState(initialOrder ? String(remainingOf(initialOrder)) : '');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  // One id per opening of the dialog: a double-click or retry can never create two records.
  const [requestKey] = useState(() => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `rk-${Date.now()}-${Math.random().toString(36).slice(2)}`));
  const selected = candidates.find((o) => o.id === orderId) || (initialOrder?.id === orderId ? initialOrder : null);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await recordManualRefund({ internalOrderId: orderId, amount: Number(amount), reason, requestKey });
      toast?.show('Refund recorded. Now process it in the gateway dashboard.', 'success');
      onClose();
    } catch (err) {
      toast?.show(err.message, 'error', 7000);
      setBusy(false);
    }
  };

  return (
    <Modal title="Record a manual refund" onClose={onClose}>
      <form onSubmit={submit}>
        <Field label="Order">
          <select required value={orderId} onChange={(e) => { setOrderId(e.target.value); const o = candidates.find((c) => c.id === e.target.value); if (o) setAmount(String(remainingOf(o))); }} className={inputCls}>
            <option value="">Select a paid order…</option>
            {initialOrder && !candidates.some((c) => c.id === initialOrder.id) && <option value={initialOrder.id}>{initialOrder.orderId}</option>}
            {candidates.map((o) => <option key={o.id} value={o.id}>{o.orderId} — {money(o.total)} ({GATEWAY_LABEL[o.paymentGateway || o.paymentMethod] || o.paymentMethod})</option>)}
          </select>
        </Field>
        {selected && <p className="text-xs text-gray-500 mb-3">Still refundable: <b>{money(remainingOf(selected))}</b></p>}
        <Field label="Refund amount (₹)"><input required type="number" min="0.01" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} className={inputCls} /></Field>
        <Field label="Reason"><textarea required minLength={3} maxLength={300} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} className={inputCls} /></Field>
        <button disabled={busy} className="w-full py-2.5 bg-brandAccent text-white rounded-xl text-sm font-bold disabled:opacity-50">{busy ? 'Saving…' : 'Record refund'}</button>
      </form>
    </Modal>
  );
};

const StatusModal = ({ refund, onClose, toast }) => {
  const options = NEXT[refund.status] || [];
  const [toStatus, setToStatus] = useState(options[0] || '');
  const [gatewayRefundId, setGatewayRefundId] = useState(refund.gatewayRefundId || '');
  const [processedAt, setProcessedAt] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [failureReason, setFailureReason] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await updateRefundStatus({
        refundId: refund.id, toStatus, expectedStatus: refund.status,
        ...(gatewayRefundId && ['refund_pending', 'refunded'].includes(toStatus) ? { gatewayRefundId } : {}),
        ...(toStatus === 'refunded' ? { processedAt, gatewayConfirmed: confirmed } : {}),
        ...(toStatus === 'refund_failed' ? { failureReason } : {}),
        ...(note ? { note } : {}),
      });
      toast?.show('Refund updated.', 'success');
      onClose();
    } catch (err) {
      toast?.show(err.message, 'error', 7000);
      setBusy(false);
    }
  };

  return (
    <Modal title={`Update refund — ${money(refund.amount)}`} onClose={onClose}>
      <p className="text-xs text-gray-500 mb-3">Current status: <StatusPill status={refund.status} /> · {GATEWAY_LABEL[refund.gateway]} · payment <span className="font-mono">{refund.originalPaymentId || '—'}</span></p>
      <form onSubmit={submit}>
        <Field label="New status">
          <select value={toStatus} onChange={(e) => setToStatus(e.target.value)} className={inputCls}>
            {options.map((s) => <option key={s} value={s}>{NEXT_LABEL[s]}</option>)}
          </select>
        </Field>
        {['refund_pending', 'refunded'].includes(toStatus) && (
          <Field label={`Gateway refund ID ${toStatus === 'refunded' ? '(required)' : '(optional now)'}`}>
            <input value={gatewayRefundId} onChange={(e) => setGatewayRefundId(e.target.value)} required={toStatus === 'refunded'} placeholder="From the gateway dashboard" className={`${inputCls} font-mono`} />
          </Field>
        )}
        {toStatus === 'refunded' && (
          <>
            <Field label="Date the gateway processed it"><input type="date" required value={processedAt} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setProcessedAt(e.target.value)} className={inputCls} /></Field>
            <label className="flex items-start gap-2 mb-3 text-sm text-gray-700 dark:text-gray-300">
              <input type="checkbox" required checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className="mt-1" />
              I checked the gateway dashboard and it shows this refund as processed.
            </label>
          </>
        )}
        {toStatus === 'refund_failed' && <Field label="Why did it fail?"><textarea required minLength={3} maxLength={300} rows={2} value={failureReason} onChange={(e) => setFailureReason(e.target.value)} className={inputCls} /></Field>}
        <Field label="Note (optional)"><input maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} className={inputCls} /></Field>
        <button disabled={busy || !toStatus} className="w-full py-2.5 bg-brandAccent text-white rounded-xl text-sm font-bold disabled:opacity-50">{busy ? 'Saving…' : 'Save'}</button>
      </form>
    </Modal>
  );
};

const DetailModal = ({ refund, order, onClose }) => {
  const [history, setHistory] = useState(null);
  useEffect(() => {
    let live = true;
    getDocs(query(collection(db, 'refunds', refund.id, 'history'), orderBy('at', 'asc')))
      .then((s) => { if (live) setHistory(s.docs.map((d) => ({ id: d.id, ...d.data() }))); })
      .catch(() => { if (live) setHistory([]); });
    return () => { live = false; };
  }, [refund.id]);

  const rowsList = [
    ['Order', refund.orderId], ['Status', <StatusPill key="s" status={refund.status} />], ['Amount', money(refund.amount)],
    ['Gateway', GATEWAY_LABEL[refund.gateway] || refund.gateway], ['Original payment ID', refund.originalPaymentId || '—'],
    ['Gateway refund ID', refund.gatewayRefundId || '—'], ['Reason', refund.reason], ['Raised by', refund.source],
    ['Requested', fmt(refund.requestedAt)], ['Processed', fmt(refund.processedAt, false)],
    ...(refund.failureReason ? [['Failure reason', refund.failureReason]] : []),
    // Full contact details only here, on an admin-only screen.
    ...(order ? [['Customer', order.name], ['Email', order.email], ['Phone', order.phone]] : []),
  ];
  return (
    <Modal title="Refund details" onClose={onClose}>
      <dl className="text-sm grid grid-cols-[9rem_1fr] gap-y-1.5 mb-5">
        {rowsList.map(([k, v]) => (<React.Fragment key={k}><dt className="text-gray-500">{k}</dt><dd className="font-semibold text-gray-900 dark:text-white break-all">{v}</dd></React.Fragment>))}
      </dl>
      <h4 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-gray-500 mb-2"><History size={13} /> History</h4>
      {history === null ? <p className="text-xs text-gray-400">Loading…</p> : history.length === 0 ? <p className="text-xs text-gray-400">No history.</p> : (
        <ol className="space-y-2">
          {history.map((h) => (
            <li key={h.id} className="text-xs border-l-2 border-gray-200 dark:border-gray-700 pl-3">
              <span className="font-bold">{h.action === 'created' ? 'Recorded' : `${h.fromStatus} → ${h.toStatus}`}</span> · {fmt(h.at)}
              <br />by {h.actor?.role}{h.actor?.email ? ` (${h.actor.email})` : ''}{h.note ? ` — ${h.note}` : ''}
            </li>
          ))}
        </ol>
      )}
    </Modal>
  );
};

export default AdminRefunds;
