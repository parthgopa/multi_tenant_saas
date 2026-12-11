import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  CreditCard,
  Image as ImageIcon,
  Loader2,
  Package,
  RefreshCw,
  RotateCcw,
  Search,
  Truck,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  ApiError,
  chargeOrderPayment,
  fetchOrders,
  fetchProducts,
  refundVendorOrder,
  updateOrderStatus,
} from '../../lib/api';
import { formatINR, formatOrderCode, resolveImageUrl } from '../../lib/format';
import type { Order, Product } from '../../types/api';

type StatusTab = 'all' | 'paid' | 'shipped' | 'delivered' | 'refunded' | 'pending';

const STATUS_META: Record<
  string,
  { label: string; badgeClass: string }
> = {
  pending: {
    label: 'Pending Payment',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  paid: {
    label: 'Confirmed',
    badgeClass: 'bg-sky-50 text-sky-800 border-sky-200',
  },
  shipped: {
    label: 'Shipped',
    badgeClass: 'bg-indigo-50 text-indigo-800 border-indigo-200',
  },
  delivered: {
    label: 'Delivered',
    badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  },
  refunded: {
    label: 'Refunded',
    badgeClass: 'bg-rose-50 text-rose-700 border-rose-200',
  },
};

export function VendorOrdersView() {
  const { token, refreshVendor } = useAuth();
  const [orders, setOrders] = useState<Order[]>([]);
  const [productsById, setProductsById] = useState<Record<number, Product>>({});
  const [productsBySku, setProductsBySku] = useState<Record<string, Product>>({});
  const [activeFilter, setActiveFilter] = useState<StatusTab>('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [busyOrderId, setBusyOrderId] = useState<number | null>(null);
  const [confirmRefundOrder, setConfirmRefundOrder] = useState<Order | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    setError(null);
    try {
      const [orderList, prodList] = await Promise.all([
        fetchOrders(token),
        fetchProducts(token).catch(() => [] as Product[]),
      ]);
      setOrders(orderList);
      const byId: Record<number, Product> = {};
      const bySku: Record<string, Product> = {};
      prodList.forEach((p) => {
        byId[p.id] = p;
        bySku[p.sku.toUpperCase()] = p;
      });
      setProductsById(byId);
      setProductsBySku(bySku);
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

  const visibleOrders = useMemo(() => {
    const q = search.trim().toLowerCase();
    return orders.filter((o) => {
      if (activeFilter !== 'all' && o.status !== activeFilter) return false;
      if (q) {
        const code = formatOrderCode(o.id).toLowerCase();
        const matchesOrder = code.includes(q) || String(o.id).includes(q);
        const matchesBuyer =
          o.customer_name.toLowerCase().includes(q) ||
          o.customer_email.toLowerCase().includes(q);
        const matchesItem = o.items?.some(
          (i) =>
            i.product_name.toLowerCase().includes(q) ||
            i.product_sku.toLowerCase().includes(q)
        );
        if (!matchesOrder && !matchesBuyer && !matchesItem) return false;
      }
      return true;
    });
  }, [orders, activeFilter, search]);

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
      setOrders((prev) => prev.map((o) => (o.id === orderId ? updated : o)));
      const label = nextStage === 'paid' ? 'Confirmed' : nextStage;
      flash(
        `${formatOrderCode(orderId)} updated to "${label}". Customer notified in real time.`
      );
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
      flash(`Payment captured for ${formatOrderCode(orderId)}.`);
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
    { id: 'paid', label: 'Confirmed' },
    { id: 'shipped', label: 'Shipped' },
    { id: 'delivered', label: 'Delivered' },
    { id: 'refunded', label: 'Refunded' },
    ...(counts.pending > 0
      ? [{ id: 'pending' as StatusTab, label: 'Pending' }]
      : []),
  ];

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            Orders &amp; Fulfillment
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            Track, ship, deliver, or refund orders. Every status change pushes a
            live WebSocket notification to the shopper.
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

      {/* Filter Tabs + Search Bar */}
      <div className="flex flex-col gap-3 border-b border-slate-200 pb-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap gap-1.5">
          {statusTabs.map((tab) => {
            const active = activeFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveFilter(tab.id)}
                className={`inline-flex cursor-pointer items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  active
                    ? 'bg-slate-900 text-white shadow-xs'
                    : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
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

        <div className="relative w-full lg:w-72">
          <Search className="pointer-events-none absolute top-2.5 left-3 h-3.5 w-3.5 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search NM-0001, buyer, SKU, item..."
            className="w-full rounded-lg border border-slate-200 bg-white py-2 pr-3 pl-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none"
          />
        </div>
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

      {/* Amazon / Meesho Seller Central Style Orders Table */}
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xs">
        {loading && orders.length === 0 ? (
          <div className="flex justify-center py-16 text-slate-400">
            <Loader2 className="h-5 w-5 animate-spin text-indigo-600" />
          </div>
        ) : visibleOrders.length === 0 ? (
          <div className="py-16 text-center">
            <Package className="mx-auto h-9 w-9 text-slate-300" />
            <p className="mt-2.5 text-sm font-semibold text-slate-700">
              No orders match this view
            </p>
            <p className="mt-1 text-xs text-slate-400">
              Switch status tabs above or place a new order from the public
              storefront to see it appear live.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
              <thead className="bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-4 py-3.5">Order ID &amp; Date</th>
                  <th className="px-4 py-3.5">Product Details</th>
                  <th className="px-4 py-3.5">Buyer</th>
                  <th className="px-4 py-3.5 text-right">Amount</th>
                  <th className="px-4 py-3.5">Status</th>
                  <th className="px-4 py-3.5 text-right">Fulfillment Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {visibleOrders.map((order) => {
                  const isBusy = busyOrderId === order.id;
                  const isPending = order.status === 'pending';
                  const isRefunded = order.status === 'refunded';
                  const meta = STATUS_META[order.status] || {
                    label: order.status,
                    badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
                  };

                  return (
                    <tr
                      key={order.id}
                      className="align-top transition hover:bg-slate-50/70"
                    >
                      {/* Col 1: Order Code & Date */}
                      <td className="whitespace-nowrap px-4 py-3.5">
                        <p className="font-mono text-xs font-bold text-slate-900">
                          {formatOrderCode(order.id)}
                        </p>
                        <p className="mt-0.5 text-[11px] text-slate-500">
                          {new Date(order.created_at).toLocaleDateString('en-IN', {
                            day: '2-digit',
                            month: 'short',
                            year: 'numeric',
                          })}
                        </p>
                        <p className="text-[10px] text-slate-400">
                          {order.quantity} unit{order.quantity === 1 ? '' : 's'}
                        </p>
                      </td>

                      {/* Col 2: Product Thumbnails + Names + SKUs */}
                      <td className="min-w-[260px] px-4 py-3.5">
                        <div className="space-y-2">
                          {order.items && order.items.length > 0 ? (
                            order.items.map((item) => {
                              const matchedProd =
                                (item.product_id
                                  ? productsById[item.product_id]
                                  : undefined) ||
                                productsBySku[item.product_sku.toUpperCase()];
                              const thumb = resolveImageUrl(matchedProd?.image_url);

                              return (
                                <div
                                  key={item.id}
                                  className="flex items-start gap-2.5"
                                >
                                  <div className="h-10 w-10 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
                                    {thumb ? (
                                      <img
                                        src={thumb}
                                        alt={item.product_name}
                                        className="h-full w-full object-cover"
                                      />
                                    ) : (
                                      <div className="flex h-full items-center justify-center text-slate-300">
                                        <ImageIcon className="h-4 w-4" />
                                      </div>
                                    )}
                                  </div>
                                  <div className="min-w-0 flex-1">
                                    <p className="font-semibold text-slate-900 leading-snug">
                                      {item.product_name}
                                    </p>
                                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                                      <span className="rounded bg-slate-100 px-1.5 py-0.2 font-mono text-[10px] font-semibold text-slate-600">
                                        {item.product_sku}
                                      </span>
                                      <span>
                                        Qty: <strong className="text-slate-700">{item.quantity}</strong>
                                      </span>
                                      <span>·</span>
                                      <span>{formatINR(item.unit_price)} each</span>
                                    </div>
                                  </div>
                                </div>
                              );
                            })
                          ) : (
                            <span className="text-slate-500">
                              {order.quantity} item(s)
                            </span>
                          )}
                          {order.notes && (
                            <p className="rounded bg-amber-50/70 px-2 py-1 text-[11px] text-amber-900">
                              Note: {order.notes}
                            </p>
                          )}
                        </div>
                      </td>

                      {/* Col 3: Buyer */}
                      <td className="px-4 py-3.5">
                        <p className="font-semibold text-slate-900">
                          {order.customer_name}
                        </p>
                        <p className="mt-0.5 text-[11px] text-slate-500">
                          {order.customer_email}
                        </p>
                      </td>

                      {/* Col 4: Amount */}
                      <td className="whitespace-nowrap px-4 py-3.5 text-right">
                        <p className="font-mono text-sm font-bold text-slate-900">
                          {formatINR(order.total_amount)}
                        </p>
                        <p className="mt-0.5 text-[10px] font-medium text-emerald-600">
                          {isRefunded ? 'Reversed' : 'Prepaid'}
                        </p>
                      </td>

                      {/* Col 5: Status */}
                      <td className="whitespace-nowrap px-4 py-3.5">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-bold ${meta.badgeClass}`}
                        >
                          {order.status === 'paid' && (
                            <CheckCircle2 className="h-3 w-3" />
                          )}
                          {order.status === 'shipped' && (
                            <Truck className="h-3 w-3" />
                          )}
                          {order.status === 'delivered' && (
                            <Package className="h-3 w-3" />
                          )}
                          {order.status === 'refunded' && (
                            <RotateCcw className="h-3 w-3" />
                          )}
                          <span>{meta.label}</span>
                        </span>
                      </td>

                      {/* Col 6: Actions */}
                      <td className="whitespace-nowrap px-4 py-3.5 text-right">
                        <div className="inline-flex flex-col items-end gap-1.5">
                          {isPending ? (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleCharge(order.id)}
                              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                            >
                              <CreditCard className="h-3.5 w-3.5" />
                              <span>Capture Payment</span>
                            </button>
                          ) : isRefunded ? (
                            <span className="text-[11px] font-medium text-slate-400">
                              Completed
                            </span>
                          ) : (
                            <div className="flex items-center gap-1.5">
                              {order.status === 'paid' && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() =>
                                    handleStageUpdate(order.id, 'shipped')
                                  }
                                  className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-indigo-700 disabled:opacity-50"
                                >
                                  <Truck className="h-3.5 w-3.5" />
                                  <span>Mark Shipped</span>
                                </button>
                              )}
                              {order.status === 'shipped' && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() =>
                                    handleStageUpdate(order.id, 'delivered')
                                  }
                                  className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                                >
                                  <Package className="h-3.5 w-3.5" />
                                  <span>Mark Delivered</span>
                                </button>
                              )}

                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => setConfirmRefundOrder(order)}
                                className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-rose-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                              >
                                <RotateCcw className="h-3 w-3" />
                                <span>Refund</span>
                              </button>
                            </div>
                          )}
                          {isBusy && (
                            <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-600" />
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Refund Confirmation Modal */}
      {confirmRefundOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-slate-900/45 backdrop-blur-xs"
            onClick={() =>
              busyOrderId !== confirmRefundOrder.id && setConfirmRefundOrder(null)
            }
          />
          <div className="relative z-10 w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-rose-100 text-rose-600">
                <RotateCcw className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-bold text-slate-900">
                  Confirm Full Order Refund?
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">
                  This will refund{' '}
                  <strong className="font-mono text-slate-900">
                    {formatINR(confirmRefundOrder.total_amount)}
                  </strong>{' '}
                  for{' '}
                  <strong className="font-mono text-slate-900">
                    {formatOrderCode(confirmRefundOrder.id)}
                  </strong>{' '}
                  ({confirmRefundOrder.customer_name}), deduct the amount from
                  your store balance, restore inventory stock, and notify the
                  buyer immediately.
                </p>

                {confirmRefundOrder.items && confirmRefundOrder.items.length > 0 && (
                  <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-2.5 text-xs">
                    {confirmRefundOrder.items.map((it) => (
                      <div
                        key={it.id}
                        className="flex items-center justify-between gap-2 py-0.5"
                      >
                        <span className="truncate font-medium text-slate-800">
                          {it.product_name} × {it.quantity}
                        </span>
                        <span className="shrink-0 font-mono font-semibold text-slate-700">
                          {formatINR(it.line_total)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={busyOrderId === confirmRefundOrder.id}
                onClick={() => setConfirmRefundOrder(null)}
                className="cursor-pointer rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyOrderId === confirmRefundOrder.id}
                onClick={async () => {
                  const targetId = confirmRefundOrder.id;
                  await handleRefund(targetId);
                  setConfirmRefundOrder(null);
                }}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-2 text-xs font-bold text-white shadow-xs hover:bg-rose-700 disabled:opacity-50"
              >
                {busyOrderId === confirmRefundOrder.id ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RotateCcw className="h-3.5 w-3.5" />
                )}
                <span>Confirm Full Refund</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
