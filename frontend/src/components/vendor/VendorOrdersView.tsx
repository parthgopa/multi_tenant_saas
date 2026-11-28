import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  CreditCard,
  Loader2,
  Package,
  RefreshCw,
  RotateCcw,
  Truck,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  ApiError,
  chargeOrderPayment,
  fetchOrders,
  refundVendorOrder,
  updateOrderStatus,
} from '../../lib/api';
import type { Order } from '../../types/api';

type StatusTab = 'all' | 'paid' | 'shipped' | 'delivered' | 'refunded' | 'pending';

const FULFILLMENT_STAGES: Array<{
  key: 'paid' | 'shipped' | 'delivered';
  label: string;
  icon: typeof CheckCircle2;
}> = [
  { key: 'paid', label: 'Confirmed', icon: CheckCircle2 },
  { key: 'shipped', label: 'Shipped', icon: Truck },
  { key: 'delivered', label: 'Delivered', icon: Package },
];

export function VendorOrdersView() {
  const { token, refreshVendor } = useAuth();
  const [orders, setOrders] = useState<Order[]>([]);
  const [activeFilter, setActiveFilter] = useState<StatusTab>('paid');
  const [loading, setLoading] = useState(true);
  const [busyOrderId, setBusyOrderId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    setError(null);
    try {
      setOrders(await fetchOrders(token));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load orders.');
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  const counts = useMemo(() => {
    const c: Record<StatusTab, number> = {
      all: orders.length,
      paid: 0,
      shipped: 0,
      delivered: 0,
      refunded: 0,
      pending: 0,
    };
    orders.forEach((o) => {
      if (o.status in c) {
        c[o.status as StatusTab] += 1;
      }
    });
    return c;
  }, [orders]);

  const visibleOrders = useMemo(
    () =>
      activeFilter === 'all'
        ? orders
        : orders.filter((o) => o.status === activeFilter),
    [orders, activeFilter]
  );

  const flash = (msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice(null), 3500);
  };

  const handleStageUpdate = async (
    orderId: number,
    nextStage: 'paid' | 'shipped' | 'delivered'
  ) => {
    if (!token) return;
    setBusyOrderId(orderId);
    setError(null);
    try {
      const updated = await updateOrderStatus(token, orderId, nextStage);
      // Immediately shift the card into its new status bucket
      setOrders((prev) => prev.map((o) => (o.id === orderId ? updated : o)));
      const label = nextStage === 'paid' ? 'Confirmed' : nextStage;
      flash(`Order #${orderId} moved to "${label}". Customer notified live.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to update order.');
    } finally {
      setBusyOrderId(null);
    }
  };

  const handleCharge = async (orderId: number) => {
    if (!token) return;
    setBusyOrderId(orderId);
    setError(null);
    try {
      await chargeOrderPayment(token, orderId);
      await Promise.all([load(), refreshVendor()]);
      flash(`Payment captured for Order #${orderId} — moved to Confirmed.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to process payment.');
    } finally {
      setBusyOrderId(null);
    }
  };

  const handleRefund = async (orderId: number) => {
    if (!token) return;
    setBusyOrderId(orderId);
    setError(null);
    try {
      const res = await refundVendorOrder(token, orderId);
      await Promise.all([load(), refreshVendor()]);
      flash(res.message);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to refund order.');
    } finally {
      setBusyOrderId(null);
    }
  };

  const statusTabs: Array<{ id: StatusTab; label: string }> = [
    { id: 'all', label: 'All Orders' },
    { id: 'paid', label: '1. Confirmed' },
    { id: 'shipped', label: '2. Shipped' },
    { id: 'delivered', label: '3. Delivered' },
    { id: 'refunded', label: 'Refunded' },
    ...(counts.pending > 0 ? [{ id: 'pending' as StatusTab, label: 'Pending Payment' }] : []),
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            Orders &amp; Fulfillment
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            Filter orders by status below. Updating an order shifts its card to
            the next stage and notifies the shopper in real time.
          </p>
        </div>
        <button
          type="button"
          onClick={load}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {/* Top Status Filter Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
        {statusTabs.map((tab) => {
          const active = activeFilter === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveFilter(tab.id)}
              className={`inline-flex cursor-pointer items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
                active
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
              }`}
            >
              <span>{tab.label}</span>
              <span
                className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                  active
                    ? 'bg-white/20 text-white'
                    : 'bg-slate-100 text-slate-600'
                }`}
              >
                {counts[tab.id]}
              </span>
            </button>
          );
        })}
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          <AlertCircle className="h-4 w-4 text-rose-600" />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          <span>{notice}</span>
        </div>
      )}

      {/* Filtered Order Cards Grid */}
      {loading && orders.length === 0 ? (
        <div className="flex justify-center rounded-2xl border border-slate-200 bg-white py-14 text-slate-400">
          <Loader2 className="h-5 w-5 animate-spin text-indigo-600" />
        </div>
      ) : visibleOrders.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white py-14 text-center">
          <Package className="mx-auto h-8 w-8 text-slate-300" />
          <p className="mt-2 text-sm font-semibold text-slate-600">
            No orders in this status
          </p>
          <p className="mt-0.5 text-xs text-slate-400">
            Select another filter tab above to inspect other fulfillment stages.
          </p>
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {visibleOrders.map((order) => {
            const isBusy = busyOrderId === order.id;
            const isRefunded = order.status === 'refunded';
            const isPending = order.status === 'pending';

            return (
              <article
                key={order.id}
                className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs transition hover:border-indigo-200"
              >
                <div>
                  <div className="flex items-start justify-between gap-2 border-b border-slate-100 pb-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-sm font-bold text-slate-900">
                          Order #{order.id}
                        </span>
                        <span className="text-[11px] text-slate-400">
                          {new Date(order.created_at).toLocaleDateString()}
                        </span>
                      </div>
                      <p className="mt-0.5 text-xs font-medium text-slate-700">
                        {order.customer_name}{' '}
                        <span className="text-slate-400">
                          ({order.customer_email})
                        </span>
                      </p>
                    </div>
                    <span className="text-base font-bold text-emerald-700">
                      ${Number(order.total_amount).toFixed(2)}
                    </span>
                  </div>

                  {/* Line Items Inside This Single Order */}
                  <ul className="mt-2.5 divide-y divide-slate-100 text-xs">
                    {order.items && order.items.length > 0 ? (
                      order.items.map((item) => (
                        <li
                          key={item.id}
                          className="flex items-center justify-between gap-2 py-1.5"
                        >
                          <div className="min-w-0">
                            <span className="font-medium text-slate-800">
                              {item.product_name}
                            </span>
                            <span className="ml-1.5 font-mono text-[10px] text-slate-400">
                              {item.product_sku} × {item.quantity}
                            </span>
                          </div>
                          <span className="shrink-0 font-mono text-[11px] font-semibold text-slate-700">
                            ${Number(item.line_total).toFixed(2)}
                          </span>
                        </li>
                      ))
                    ) : (
                      <li className="py-1.5 text-slate-500">
                        {order.quantity} unit(s)
                      </li>
                    )}
                  </ul>

                  {order.notes && (
                    <p className="mt-2 rounded-lg bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-600">
                      Note: {order.notes}
                    </p>
                  )}
                </div>

                {/* Stage Controls & Entire-Order Refund */}
                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
                  {isPending ? (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleCharge(order.id)}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                    >
                      <CreditCard className="h-3.5 w-3.5" />
                      <span>Capture Payment</span>
                    </button>
                  ) : isRefunded ? (
                    <span className="inline-flex items-center gap-1 rounded-lg bg-rose-100 px-2.5 py-1 text-xs font-semibold text-rose-700">
                      <RotateCcw className="h-3.5 w-3.5" />
                      Full Order Refunded
                    </span>
                  ) : (
                    <>
                      <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5">
                        {FULFILLMENT_STAGES.map((stage) => {
                          const Icon = stage.icon;
                          const active = order.status === stage.key;
                          return (
                            <button
                              key={stage.key}
                              type="button"
                              disabled={isBusy || active}
                              onClick={() =>
                                handleStageUpdate(order.id, stage.key)
                              }
                              className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold transition ${
                                active
                                  ? 'bg-indigo-600 text-white shadow-2xs'
                                  : 'text-slate-600 hover:bg-white'
                              } disabled:cursor-default`}
                            >
                              <Icon className="h-3 w-3" />
                              <span>{stage.label}</span>
                            </button>
                          );
                        })}
                      </div>

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleRefund(order.id)}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-rose-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                      >
                        <RotateCcw className="h-3 w-3" />
                        <span>Refund Entire Order</span>
                      </button>
                    </>
                  )}
                  {isBusy && (
                    <Loader2 className="h-4 w-4 animate-spin text-indigo-600" />
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
