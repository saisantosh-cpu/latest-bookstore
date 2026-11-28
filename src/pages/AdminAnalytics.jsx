import React, { useMemo, useState } from 'react';
import { ArrowLeft, IndianRupee, ShoppingBag, TrendingUp, CalendarDays, BarChart3, Trophy, PackageCheck, Activity } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useOrders } from '../context/OrderContext';

const STATUS_META = {
  pending: { color: '#D97706', label: 'Pending' },
  pending_payment: { color: '#D97706', label: 'Awaiting payment' },
  confirmed: { color: '#2563EB', label: 'Confirmed' },
  shipped: { color: '#7C3AED', label: 'Shipped' },
  delivered: { color: '#15803D', label: 'Delivered' },
  cancelled: { color: '#DC2626', label: 'Cancelled' },
};

const dayKey = (date) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};
const money = (value) => `₹${Math.round(Number(value) || 0).toLocaleString('en-IN')}`;

const MetricCard = ({ icon: Icon, label, value, note, tone = 'terracotta' }) => {
  const tones = {
    terracotta: 'bg-[#C85A32]/10 text-[#C85A32]',
    blue: 'bg-blue-50 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300',
    green: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300',
    purple: 'bg-violet-50 text-violet-700 dark:bg-violet-950/50 dark:text-violet-300',
  };
  return (
    <div className="min-w-0 rounded-2xl border border-[#E9E1D7] bg-white p-5 shadow-sm transition-shadow hover:shadow-md dark:border-[#302E35] dark:bg-[#1A1A20]">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-bold uppercase tracking-[0.13em] text-[#82796F] dark:text-[#A8A29E]">{label}</p>
          <p className="mt-3 break-words text-2xl font-black tracking-tight text-[#211E1B] dark:text-[#F5F3EF] sm:text-3xl">{value}</p>
        </div>
        <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${tones[tone]}`}><Icon size={20} /></span>
      </div>
      {note && <p className="mt-3 text-xs text-[#8A8177] dark:text-[#A8A29E]">{note}</p>}
    </div>
  );
};

const Panel = ({ title, subtitle, icon: Icon, children, className = '' }) => (
  <section className={`min-w-0 rounded-2xl border border-[#E9E1D7] bg-white p-5 shadow-sm dark:border-[#302E35] dark:bg-[#1A1A20] sm:p-6 ${className}`}>
    <div className="mb-5 flex items-start gap-3">
      {Icon && <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#FAF1E9] text-[#C85A32] dark:bg-[#3A2823]"><Icon size={19} /></span>}
      <div><h2 className="font-bold text-[#211E1B] dark:text-[#F5F3EF]">{title}</h2>{subtitle && <p className="mt-1 text-xs text-[#8A8177] dark:text-[#A8A29E]">{subtitle}</p>}</div>
    </div>
    {children}
  </section>
);

const AdminAnalytics = () => {
  const { orders = [], ordersLoading } = useOrders();
  const todayKey = dayKey(new Date());
  const defaultStart = dayKey(new Date(Date.now() - 29 * 24 * 60 * 60 * 1000));
  const [fromDate, setFromDate] = useState(defaultStart);
  const [toDate, setToDate] = useState(todayKey);
  const [dateError, setDateError] = useState('');

  const stats = useMemo(() => {
    // Filter orders by the selected local date range. End date is inclusive.
    const start = fromDate ? new Date(`${fromDate}T00:00:00`) : null;
    const end = toDate ? new Date(`${toDate}T23:59:59.999`) : null;
    const reportOrders = orders.filter((order) => {
      if (!order.createdAt?.toDate) return false;
      const created = order.createdAt.toDate();
      return (!start || created >= start) && (!end || created <= end);
    });
    // Keep the existing revenue definition: confirmed orders only.
    const confirmedOrders = reportOrders.filter((order) => order.status === 'confirmed');
    const totalRevenue = confirmedOrders.reduce((sum, order) => sum + (Number(order.total) || 0), 0);
    const totalBooksSold = confirmedOrders.reduce((sum, order) => sum + (order.items || []).reduce((qty, item) => qty + (Number(item.quantity) || 0), 0), 0);
    const avgOrderValue = confirmedOrders.length ? totalRevenue / confirmedOrders.length : 0;
    const now = new Date();
    const today = dayKey(now);
    const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const ordersToday = reportOrders.filter((order) => order.createdAt?.toDate && dayKey(order.createdAt.toDate()) === today);
    const ordersThisMonth = reportOrders.filter((order) => {
      if (!order.createdAt?.toDate) return false;
      const date = order.createdAt.toDate();
      return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}` === month;
    });
    const revenueToday = ordersToday.filter((order) => order.status === 'confirmed').reduce((sum, order) => sum + (Number(order.total) || 0), 0);
    const revenueThisMonth = ordersThisMonth.filter((order) => order.status === 'confirmed').reduce((sum, order) => sum + (Number(order.total) || 0), 0);
    const statusCounts = {};
    reportOrders.forEach((order) => {
      const status = order.status || 'pending';
      statusCounts[status] = (statusCounts[status] || 0) + 1;
    });
    const bookTotals = {};
    confirmedOrders.forEach((order) => (order.items || []).forEach((item) => {
      const title = item.title || 'Untitled item';
      if (!bookTotals[title]) bookTotals[title] = { title, qty: 0, revenue: 0 };
      bookTotals[title].qty += Number(item.quantity) || 0;
      bookTotals[title].revenue += (Number(item.price) || 0) * (Number(item.quantity) || 0);
    }));
    const topBooks = Object.values(bookTotals).sort((a, b) => b.qty - a.qty).slice(0, 5);
    const days = [];
    const rangeEnd = end && end < now ? end : now;
    for (let i = 13; i >= 0; i--) {
      const date = new Date(rangeEnd);
      date.setDate(date.getDate() - i);
      days.push({ key: dayKey(date), label: date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }), revenue: 0 });
    }
    const dayMap = Object.fromEntries(days.map((day) => [day.key, day]));
    confirmedOrders.forEach((order) => {
      if (!order.createdAt?.toDate) return;
      const key = dayKey(order.createdAt.toDate());
      if (dayMap[key]) dayMap[key].revenue += Number(order.total) || 0;
    });
    return { totalRevenue, totalOrders: reportOrders.length, totalBooksSold, avgOrderValue, statusCounts, topBooks, days, ordersToday: ordersToday.length, ordersThisMonth: ordersThisMonth.length, revenueToday, revenueThisMonth, reportOrdersCount: reportOrders.length };
  }, [orders, fromDate, toDate]);

  const maxDayRevenue = Math.max(1, ...stats.days.map((day) => day.revenue));
  const maxStatusCount = Math.max(1, ...Object.values(stats.statusCounts));

  if (ordersLoading) {
    return <div className="space-y-6 pb-12" aria-label="Loading analytics">
      <div className="h-28 animate-pulse rounded-2xl bg-[#EEE7DE] dark:bg-[#2A2A33]" />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">{[1, 2, 3, 4].map((item) => <div key={item} className="h-36 animate-pulse rounded-2xl bg-[#EEE7DE] dark:bg-[#2A2A33]" />)}</div>
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2"><div className="h-72 animate-pulse rounded-2xl bg-[#EEE7DE] dark:bg-[#2A2A33]" /><div className="h-72 animate-pulse rounded-2xl bg-[#EEE7DE] dark:bg-[#2A2A33]" /></div>
    </div>;
  }

  return (
    <div className="min-w-0 space-y-6 pb-14 font-roboto">
      <div className="overflow-hidden rounded-3xl bg-[#211E1B] px-5 py-6 text-white shadow-sm sm:px-8 sm:py-8">
        <div className="flex flex-col justify-between gap-5 sm:flex-row sm:items-end">
          <div>
            <Link to="/profile" className="mb-5 inline-flex items-center gap-2 text-sm font-semibold text-white/65 transition hover:text-white"><ArrowLeft size={16} /> Back to account</Link>
            <div className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-[0.18em] text-[#E8A184]"><BarChart3 size={15} /> Store insights</div>
            <h1 className="text-3xl font-black tracking-tight sm:text-4xl">Analytics overview</h1>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-white/65">A clear view of sales, order activity and your best-selling products.</p>
          </div>
          <div className="flex w-fit items-center gap-2 rounded-xl border border-white/10 bg-white/[0.07] px-3 py-2 text-xs font-medium text-white/75"><CalendarDays size={15} /> Updated from available orders</div>
        </div>
      </div>

      <section className="rounded-2xl border border-[#E9E1D7] bg-white p-5 shadow-sm dark:border-[#302E35] dark:bg-[#1A1A20] sm:p-6">
        <div className="mb-4 flex flex-col gap-1">
          <h2 className="font-bold text-[#211E1B] dark:text-[#F5F3EF]">Report date range</h2>
          <p className="text-xs text-[#8A8177] dark:text-[#A8A29E]">Choose the start and end dates to filter your analytics report.</p>
        </div>
        <div className="flex flex-col items-end gap-3 sm:flex-row">
          <label className="w-full flex-1 text-sm font-semibold text-[#554D45] dark:text-[#D6CEC5]">From date
            <input type="date" value={fromDate} max={toDate || undefined} onChange={(event) => { setFromDate(event.target.value); setDateError(''); }} className="mt-2 block w-full rounded-xl border border-[#DDD3C8] bg-white px-3 py-2.5 text-sm outline-none focus:border-[#C85A32] focus:ring-2 focus:ring-[#C85A32]/15 dark:border-[#403D45] dark:bg-white" style={{ color: "#211E1B", colorScheme: "light", backgroundColor: "#FFFFFF" }} />
          </label>
          <label className="w-full flex-1 text-sm font-semibold text-[#554D45] dark:text-[#D6CEC5]">To date
            <input type="date" value={toDate} min={fromDate || undefined} max={todayKey} onChange={(event) => { setToDate(event.target.value); setDateError(''); }} className="mt-2 block w-full rounded-xl border border-[#DDD3C8] bg-white px-3 py-2.5 text-sm outline-none focus:border-[#C85A32] focus:ring-2 focus:ring-[#C85A32]/15 dark:border-[#403D45] dark:bg-white" style={{ color: "#211E1B", colorScheme: "light", backgroundColor: "#FFFFFF" }} />
          </label>
          <button type="button" onClick={() => { setFromDate(defaultStart); setToDate(todayKey); setDateError(''); }} className="w-full rounded-xl border border-[#DDD3C8] px-4 py-2.5 text-sm font-bold text-[#554D45] transition hover:bg-[#FAF6F0] dark:border-[#403D45] dark:text-[#D6CEC5] dark:hover:bg-[#24232A] sm:w-auto">Last 30 days</button>
        </div>
        {dateError && <p className="mt-3 text-sm text-red-600">{dateError}</p>}
        <p className="mt-3 text-xs text-[#8A8177] dark:text-[#A8A29E]">Showing {stats.reportOrdersCount} orders in the selected period. The end date is included.</p>
      </section>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard icon={IndianRupee} label="Confirmed revenue" value={money(stats.totalRevenue)} note="From confirmed orders" tone="terracotta" />
        <MetricCard icon={ShoppingBag} label="Total orders" value={stats.totalOrders.toLocaleString('en-IN')} note={`${stats.ordersToday} placed today`} tone="blue" />
        <MetricCard icon={TrendingUp} label="Average order value" value={money(stats.avgOrderValue)} note="Average confirmed order" tone="purple" />
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="flex items-center justify-between gap-4 rounded-2xl border border-[#E9E1D7] bg-[#FFF9F3] p-5 dark:border-[#302E35] dark:bg-[#211E1B]">
          <div><p className="text-xs font-bold uppercase tracking-[0.14em] text-[#8A8177] dark:text-[#A8A29E]">Today</p><p className="mt-2 text-2xl font-black text-[#211E1B] dark:text-[#F5F3EF]">{money(stats.revenueToday)}</p><p className="mt-1 text-xs text-[#8A8177] dark:text-[#A8A29E]">{stats.ordersToday} orders placed</p></div>
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white text-[#C85A32] shadow-sm dark:bg-[#302E35]"><Activity size={22} /></span>
        </div>
        <div className="flex items-center justify-between gap-4 rounded-2xl border border-[#E9E1D7] bg-[#F5F8FF] p-5 dark:border-[#302E35] dark:bg-[#1C2432]">
          <div><p className="text-xs font-bold uppercase tracking-[0.14em] text-[#7A8498] dark:text-[#A8B5CA]">This month</p><p className="mt-2 text-2xl font-black text-[#211E1B] dark:text-[#F5F3EF]">{money(stats.revenueThisMonth)}</p><p className="mt-1 text-xs text-[#7A8498] dark:text-[#A8B5CA]">{stats.ordersThisMonth} orders placed</p></div>
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white text-blue-700 shadow-sm dark:bg-[#252D3A] dark:text-blue-300"><CalendarDays size={22} /></span>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-5">
        <Panel title="Revenue trend" subtitle="Daily confirmed sales in the selected period (latest 14 days)" icon={BarChart3} className="xl:col-span-3">
          <div className="mb-4 flex items-center justify-between"><span className="text-xs text-[#8A8177] dark:text-[#A8A29E]">Daily revenue</span><span className="rounded-lg bg-[#FAF1E9] px-2.5 py-1 text-xs font-bold text-[#C85A32] dark:bg-[#3A2823]">Latest 14 days</span></div>
          <div className="flex h-48 items-end gap-1.5 sm:gap-2">
            {stats.days.map((day, index) => {
              const height = day.revenue > 0 ? Math.max(5, (day.revenue / maxDayRevenue) * 100) : 2;
              return <div key={day.key} className="group relative flex h-full min-w-0 flex-1 flex-col items-center justify-end">
                <div className="pointer-events-none absolute bottom-full z-10 mb-2 hidden whitespace-nowrap rounded-lg bg-[#211E1B] px-2.5 py-1.5 text-[11px] font-semibold text-white shadow-lg group-hover:block">{day.label}: {money(day.revenue)}</div>
                <div className={`w-full rounded-t-md transition-all duration-200 group-hover:brightness-110 ${day.revenue > 0 ? 'bg-[#C85A32]' : 'bg-[#E9E1D7] dark:bg-[#302E35]'}`} style={{ height: `${height}%` }} aria-label={`${day.label}: ${money(day.revenue)}`} />
                {(index === 0 || index === 6 || index === 13) && <span className="mt-2 whitespace-nowrap text-[10px] text-[#8A8177] dark:text-[#A8A29E]">{day.label}</span>}
                {!(index === 0 || index === 6 || index === 13) && <span className="mt-2 text-[10px] text-transparent">.</span>}
              </div>;
            })}
          </div>
          {stats.totalRevenue === 0 && <p className="mt-3 text-center text-xs text-[#8A8177] dark:text-[#A8A29E]">Revenue activity will appear here after confirmed sales.</p>}
        </Panel>

        <Panel title="Order status" subtitle="Current distribution of all orders" icon={PackageCheck} className="xl:col-span-2">
          {Object.keys(stats.statusCounts).length === 0 ? <div className="flex min-h-40 flex-col items-center justify-center text-center"><PackageCheck size={28} className="mb-2 text-[#B8ADA0]" /><p className="text-sm font-semibold text-[#554D45] dark:text-[#D6CEC5]">No orders yet</p><p className="mt-1 text-xs text-[#8A8177] dark:text-[#A8A29E]">Order statuses will appear here.</p></div> : <div className="space-y-5">
            {Object.entries(stats.statusCounts).sort((a, b) => b[1] - a[1]).map(([status, count]) => {
              const meta = STATUS_META[status] || { color: '#9CA3AF', label: status.replace(/_/g, ' ') };
              return <div key={status}>
                <div className="mb-2 flex items-center justify-between gap-3"><div className="flex min-w-0 items-center gap-2"><span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: meta.color }} /><span className="truncate text-sm font-semibold capitalize text-[#554D45] dark:text-[#D6CEC5]">{meta.label}</span></div><span className="text-sm font-bold text-[#211E1B] dark:text-[#F5F3EF]">{count} <span className="text-xs font-normal text-[#8A8177]">({Math.round((count / stats.totalOrders) * 100)}%)</span></span></div>
                <div className="h-2 overflow-hidden rounded-full bg-[#F0EBE5] dark:bg-[#302E35]"><div className="h-full rounded-full transition-all" style={{ width: `${(count / maxStatusCount) * 100}%`, backgroundColor: meta.color }} /></div>
              </div>;
            })}
          </div>}
        </Panel>
      </div>

      <Panel title="Best-selling products" subtitle="Ranked by units sold in confirmed orders" icon={Trophy}>
        {stats.topBooks.length === 0 ? <div className="flex min-h-36 flex-col items-center justify-center text-center"><p className="text-sm font-semibold text-[#554D45] dark:text-[#D6CEC5]">No sales to rank yet</p><p className="mt-1 text-xs text-[#8A8177] dark:text-[#A8A29E]">Products will appear here once orders are confirmed.</p></div> : <div className="space-y-1">
          {stats.topBooks.map((book, index) => <div key={book.title} className="flex items-center gap-3 rounded-xl px-2 py-3 transition-colors hover:bg-[#FAF6F0] dark:hover:bg-[#24232A] sm:px-3">
            <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-sm font-black ${index === 0 ? 'bg-[#F9E7B8] text-[#8A5A00]' : 'bg-[#F1ECE6] text-[#776D63] dark:bg-[#302E35] dark:text-[#D6CEC5]'}`}>{String(index + 1).padStart(2, '0')}</span>
            <div className="min-w-0 flex-1"><p className="truncate text-sm font-bold text-[#211E1B] dark:text-[#F5F3EF]">{book.title}</p><p className="mt-1 text-xs text-[#8A8177] dark:text-[#A8A29E]">{book.qty.toLocaleString('en-IN')} units sold</p></div>
            <div className="shrink-0 text-right"><p className="text-sm font-black text-[#211E1B] dark:text-[#F5F3EF]">{money(book.revenue)}</p><p className="mt-1 text-[10px] uppercase tracking-wider text-[#8A8177] dark:text-[#A8A29E]">Item revenue</p></div>
          </div>)}
        </div>}
      </Panel>
      <p className="px-1 text-xs leading-5 text-[#8A8177] dark:text-[#A8A29E]">Reporting note: revenue and items sold are calculated from orders with status <strong>confirmed</strong>. Total orders and order-status distribution include all orders.</p>
    </div>
  );
};

export default AdminAnalytics;
