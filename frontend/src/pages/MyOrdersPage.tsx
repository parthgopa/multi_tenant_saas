import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Check,
  CheckCircle2,
  ChevronRight,
  Image as ImageIcon,
  Loader2,
  MessageCircle,
  Package,
  RefreshCw,
  RotateCcw,
  Search,
  ShoppingBag,
  Store,
  Truck,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  ApiError,
  fetchCustomerOrders,
  fetchStoreProducts,
} from '../lib/api';
import { formatINR, formatOrderCode, resolveImageUrl } from '../lib/format';
import type { CustomerOrderItem, StoreProductItem } from '../types/api';

type OrderFilter = 'all' | 'paid' | 'shipped' | 'delivered' | 'refunded';

const TIMELINE_STOPS = [
  {
    key: 'paid',
    title: 'Order Confirmed',
    subtitle: 'Payment verified and order accepted by seller',
    icon: CheckCircle2,
  },
  {
    key: 'shipped',
    title: 'Shipped & In Transit',
    subtitle: 'Packed securely and dispatched with express courier',
    icon: Truck,
  },
  {
    key: 'delivered',
    title: 'Delivered',
    subtitle: 'Package handed over at delivery address',
    icon: Package,
  },
] as const;

const STATUS_STYLE: Record<
  string,
  { label: string; dot: string; badge: string }
> = {
  paid: {
    label: 'Confirmed',
    dot: 'bg-sky-500',
    badge: 'bg-sky-50 text-sky-800 border-sky-200',
  },
  shipped: {
    label: 'Shipped',
    dot: 'bg-indigo-500',
    badge: 'bg-indigo-50 text-indigo-800 border-indigo-200',
  },
  delivered: {
    label: 'Delivered',
    dot: 'bg-emerald-500',
    badge: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  },
  refunded: {
    label: 'Refunded',
    dot: 'bg-rose-500',
    badge: 'bg-rose-50 text-rose-700 border-rose-200',
  },
};

function getStageIdx(status: string): number {
  if (status === 'delivered') return 2;
  if (status === 'shipped') return 1;
  if (status === 'paid') return 0;
  return -1;
}

export function MyOrdersPage() {
  const { customerToken } = useAuth();
  const [orders, setOrders] = useState<CustomerOrderItem[]>([]);
  const [productsById, setProductsById] = useState<Record<number, StoreProductItem>>(
    {}
  );
  const [productsBySku, setProductsBySku] = useState<
    Record<string, StoreProductItem>
  >({});
  const [selectedOrderId, setSelectedOrderId] = useState<number | null>(null);
  const [filter, setFilter] = useState<OrderFilter>('all');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadOrders = useCallback(async () => {
    if (!customerToken) return;
    setLoading(true);
    setError(null);
    try {
      const [orderData, catalogData] = await Promise.all([
        fetchCustomerOrders(customerToken),
        fetchStoreProducts().catch(() => [] as StoreProductItem[]),
      ]);
      setOrders(orderData);
      const byId: Record<number, StoreProductItem> = {};
      const bySku: Record<string, StoreProductItem> = {};
      catalogData.forEach((p) => {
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
  }, [customerToken]);

  useEffect(() => {
    void loadOrders();
  }, [loadOrders]);

  useEffect(() => {
    const onUpdated = () => void loadOrders();
    window.addEventListener('novamarket:orders-updated', onUpdated);
    return () => window.removeEventListener('novamarket:orders-updated', onUpdated);
  }, [loadOrders]);

  const counts = useMemo(() => {
    const c = { all: orders.length, paid: 0, shipped: 0, delivered: 0, refunded: 0 };
    orders.forEach((o) => {
      if (o.status === 'paid') c.paid += 1;
      else if (o.status === 'shipped') c.shipped += 1;
      else if (o.status === 'delivered') c.delivered += 1;
      else if (o.status === 'refunded') c.refunded += 1;
    });
    return c;
  }, [orders]);

  const filteredOrders = useMemo(() => {
    const q = query.trim().toLowerCase();
    return orders.filter((o) => {
      if (filter !== 'all' && o.status !== filter) return false;
      if (q) {
        const code = formatOrderCode(o.id).toLowerCase();
        const matchesId = code.includes(q) || String(o.id).includes(q);
        const matchesVendor = o.vendor_name.toLowerCase().includes(q);
        const matchesItem = o.items.some(
          (i) =>
            i.product_name.toLowerCase().includes(q) ||
            i.product_sku.toLowerCase().includes(q)
        );
        if (!matchesId && !matchesVendor && !matchesItem) return false;
      }
      return true;
    });
  }, [orders, filter, query]);

  const selectedOrder = useMemo(
    () => orders.find((o) => o.id === selectedOrderId) ?? null,
    [orders, selectedOrderId]
  );

  const getItemThumb = (productId: number | null, sku: string) => {
    const prod =
      (productId ? productsById[productId] : undefined) ||
      productsBySku[sku.toUpperCase()];
    return resolveImageUrl(prod?.image_url);
  };

  const handleAskSupportForOrder = (order: CustomerOrderItem) => {
    const firstItem = order.items[0]?.product_name || 'my order';
    setSelectedOrderId(null);
    window.dispatchEvent(
      new CustomEvent('novamarket:ask-support', {
        detail: {
          prompt: `Help me with my ${firstItem} order (${formatOrderCode(order.id)}) from ${order.vendor_name}.`,
        },
      })
    );
  };

  const filterTabs: Array<{ id: OrderFilter; label: string }> = [
    { id: 'all', label: 'All Orders' },
    { id: 'paid', label: 'Confirmed' },
    { id: 'shipped', label: 'Shipped' },
    { id: 'delivered', label: 'Delivered' },
    { id: 'refunded', label: 'Refunded' },
  ];

  return (
    <div className="mx-auto max-w-5xl px-4 py-7 pb-24 sm:px-6 lg:px-8">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-slate-900">
            My Orders
          </h1>
          <p className="mt-0.5 text-xs text-slate-500">
            Click any order below to open live step-by-step delivery tracking.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={loadOrders}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
          >
            <ShoppingBag className="h-3.5 w-3.5" />
            <span>Continue Shopping</span>
          </Link>
        </div>
      </div>

      {/* Filters & Search */}
      <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap gap-1.5">
          {filterTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                filter === tab.id
                  ? 'bg-slate-900 text-white'
                  : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
              }`}
            >
              <span>{tab.label}</span>
              <span
                className={`rounded-full px-1.5 py-0.2 text-[10px] ${
                  filter === tab.id
                    ? 'bg-white/20 text-white'
                    : 'bg-slate-100 text-slate-500'
                }`}
              >
                {counts[tab.id]}
              </span>
            </button>
          ))}
        </div>

        <div className="relative sm:w-72">
          <Search className="pointer-events-none absolute top-2.5 left-3 h-3.5 w-3.5 text-slate-400" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by product, SKU, or order ID..."
            className="w-full rounded-lg border border-slate-200 bg-white py-2 pr-3 pl-8 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
          />
        </div>
      </div>

      {/* Amazon / Flipkart Style Stacked Order List */}
      <div className="mt-5 space-y-4">
        {loading && orders.length === 0 ? (
          <div className="flex items-center justify-center rounded-2xl border border-slate-200 bg-white py-16 text-sm text-slate-500">
            <Loader2 className="mr-2 h-5 w-5 animate-spin text-indigo-600" />
            Loading your orders...
          </div>
        ) : error ? (
          <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
            {error}
          </div>
        ) : filteredOrders.length === 0 ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-14 text-center">
            <Package className="mx-auto h-10 w-10 text-slate-300" />
            <p className="mt-3 text-sm font-bold text-slate-700">
              No orders found
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {orders.length === 0
                ? 'Place an order from the storefront to track live delivery progress here.'
                : 'Try another filter tab or clear your search.'}
            </p>
          </div>
        ) : (
          filteredOrders.map((order) => {
            const st = STATUS_STYLE[order.status] || {
              label: order.status,
              dot: 'bg-slate-400',
              badge: 'bg-slate-100 text-slate-700 border-slate-200',
            };
            const isSelected = selectedOrderId === order.id;

            return (
              <article
                key={order.id}
                onClick={() => setSelectedOrderId(order.id)}
                className={`cursor-pointer overflow-hidden rounded-2xl border bg-white shadow-2xs transition hover:border-indigo-300 hover:shadow-sm ${
                  isSelected
                    ? 'border-indigo-500 ring-2 ring-indigo-500/15'
                    : 'border-slate-200'
                }`}
              >
                {/* Amazon-Style Top Order Metadata Strip */}
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-slate-50/80 px-5 py-3 text-xs">
                  <div className="flex flex-wrap items-center gap-x-6 gap-y-1.5">
                    <div>
                      <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-400">
                        Order Placed
                      </span>
                      <span className="font-semibold text-slate-800">
                        {new Date(order.created_at).toLocaleDateString('en-IN', {
                          day: '2-digit',
                          month: 'short',
                          year: 'numeric',
                        })}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-400">
                        Total
                      </span>
                      <span className="font-mono font-bold text-slate-900">
                        {formatINR(order.total_amount)}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-400">
                        Sold By
                      </span>
                      <span className="inline-flex items-center gap-1 font-semibold text-indigo-700">
                        <Store className="h-3 w-3" />
                        {order.vendor_name}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-3">
                    <span className="font-mono text-[11px] font-semibold text-slate-500">
                      {formatOrderCode(order.id)}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${st.badge}`}
                    >
                      <span className={`h-1.5 w-1.5 rounded-full ${st.dot}`} />
                      {st.label}
                    </span>
                  </div>
                </div>

                {/* Order Items Body */}
                <div className="flex flex-col gap-4 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0 flex-1 space-y-3">
                    {order.items.map((item) => {
                      const thumb = getItemThumb(item.product_id, item.product_sku);
                      return (
                        <div key={item.id} className="flex items-center gap-3.5">
                          <div className="h-14 w-14 shrink-0 overflow-hidden rounded-xl border border-slate-200 bg-slate-50">
                            {thumb ? (
                              <img
                                src={thumb}
                                alt={item.product_name}
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <div className="flex h-full items-center justify-center text-slate-300">
                                <ImageIcon className="h-5 w-5" />
                              </div>
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-bold text-slate-900">
                              {item.product_name}
                            </p>
                            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-600">
                                {item.product_sku}
                              </span>
                              <span>Qty: {item.quantity}</span>
                              <span>·</span>
                              <span className="font-mono font-semibold text-slate-700">
                                {formatINR(item.line_total)}
                              </span>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Right Track CTA */}
                  <div className="flex shrink-0 items-center justify-end sm:border-l sm:border-slate-100 sm:pl-5">
                    <span className="inline-flex items-center gap-1 rounded-xl border border-indigo-200 bg-indigo-50/70 px-3.5 py-2 text-xs font-bold text-indigo-700 transition hover:bg-indigo-100">
                      <span>Track Order</span>
                      <ChevronRight className="h-4 w-4" />
                    </span>
                  </div>
                </div>
              </article>
            );
          })
        )}
      </div>

      {/* RIGHT SLIDE-OVER VERTICAL "TRAIN-TRACK" ORDER TRACKING DRAWER */}
      {selectedOrder && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div
            className="fixed inset-0 bg-slate-900/40 backdrop-blur-xs"
            onClick={() => setSelectedOrderId(null)}
          />

          <aside className="relative z-10 flex h-full w-full max-w-md flex-col bg-white shadow-2xl">
            {/* Drawer Header */}
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-extrabold text-slate-900">
                    Order Tracking
                  </h2>
                  <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-xs font-bold text-slate-700">
                    {formatOrderCode(selectedOrder.id)}
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-slate-500">
                  Sold by {selectedOrder.vendor_name} •{' '}
                  {new Date(selectedOrder.created_at).toLocaleDateString('en-IN', {
                    day: '2-digit',
                    month: 'short',
                    year: 'numeric',
                  })}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedOrderId(null)}
                className="cursor-pointer rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 space-y-6 overflow-y-auto p-5">
              {/* Vertical Train-Track Progress Timeline */}
              <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-5">
                <p className="mb-4 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  Live Delivery Timeline
                </p>

                {selectedOrder.status === 'refunded' ? (
                  <div className="relative pl-8">
                    {/* Vertical rail */}
                    <div className="absolute top-3 bottom-3 left-3 w-0.5 bg-rose-300" />

                    <div className="relative pb-6">
                      <span className="absolute -left-8 flex h-6 w-6 items-center justify-center rounded-full bg-emerald-500 text-white ring-4 ring-white">
                        <Check className="h-3.5 w-3.5" />
                      </span>
                      <p className="text-xs font-bold text-slate-900">
                        Order Placed &amp; Confirmed
                      </p>
                      <p className="mt-0.5 text-[11px] text-slate-500">
                        Payment of {formatINR(selectedOrder.total_amount)} received
                      </p>
                    </div>

                    <div className="relative">
                      <span className="absolute -left-8 flex h-6 w-6 items-center justify-center rounded-full bg-rose-600 text-white ring-4 ring-rose-100">
                        <RotateCcw className="h-3.5 w-3.5" />
                      </span>
                      <p className="text-xs font-bold text-rose-700">
                        Full Order Refunded
                      </p>
                      <p className="mt-0.5 text-[11px] text-rose-600">
                        {formatINR(selectedOrder.total_amount)} has been refunded to
                        your original payment method.
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="relative pl-9">
                    {TIMELINE_STOPS.map((stop, idx) => {
                      const stageIdx = getStageIdx(selectedOrder.status);
                      const isCompleted = stageIdx > idx;
                      const isCurrent = stageIdx === idx;
                      const isLast = idx === TIMELINE_STOPS.length - 1;
                      const Icon = stop.icon;

                      return (
                        <div
                          key={stop.key}
                          className={`relative ${isLast ? '' : 'pb-7'}`}
                        >
                          {/* Train-Track Connector Line to Next Station */}
                          {!isLast && (
                            <div
                              className={`absolute top-6 bottom-0 -left-6 w-0.5 ${
                                isCompleted ? 'bg-emerald-500' : 'bg-slate-200'
                              }`}
                            />
                          )}

                          {/* Station Node */}
                          <span
                            className={`absolute top-0 -left-9 flex h-7 w-7 items-center justify-center rounded-full transition ${
                              isCompleted
                                ? 'bg-emerald-500 text-white ring-4 ring-emerald-50'
                                : isCurrent
                                  ? 'bg-indigo-600 text-white ring-4 ring-indigo-100'
                                  : 'border-2 border-slate-300 bg-white text-slate-400'
                            }`}
                          >
                            {isCompleted ? (
                              <Check className="h-3.5 w-3.5" />
                            ) : (
                              <Icon className="h-3.5 w-3.5" />
                            )}
                          </span>

                          {/* Station Details */}
                          <div>
                            <div className="flex items-center gap-2">
                              <p
                                className={`text-xs font-bold ${
                                  isCompleted || isCurrent
                                    ? 'text-slate-900'
                                    : 'text-slate-400'
                                }`}
                              >
                                {stop.title}
                              </p>
                              {isCurrent && (
                                <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-bold text-indigo-700">
                                  Current Stage
                                </span>
                              )}
                            </div>
                            <p
                              className={`mt-0.5 text-[11px] leading-relaxed ${
                                isCompleted || isCurrent
                                  ? 'text-slate-600'
                                  : 'text-slate-400'
                              }`}
                            >
                              {stop.subtitle}
                            </p>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Order Items Receipt */}
              <div>
                <p className="mb-2.5 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  Items in This Shipment ({selectedOrder.items.length})
                </p>
                <div className="divide-y divide-slate-100 rounded-2xl border border-slate-200 bg-white">
                  {selectedOrder.items.map((item) => {
                    const thumb = getItemThumb(item.product_id, item.product_sku);
                    return (
                      <div key={item.id} className="flex items-center gap-3 p-3.5">
                        <div className="h-12 w-12 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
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
                          <p className="truncate text-xs font-bold text-slate-900">
                            {item.product_name}
                          </p>
                          <p className="mt-0.5 text-[11px] text-slate-500">
                            {item.product_sku} · Qty {item.quantity}
                          </p>
                        </div>
                        <span className="font-mono text-xs font-bold text-slate-900">
                          {formatINR(item.line_total)}
                        </span>
                      </div>
                    );
                  })}

                  <div className="flex items-center justify-between bg-slate-50 px-4 py-3 text-xs">
                    <span className="font-semibold text-slate-600">
                      Order Total
                    </span>
                    <span className="font-mono text-sm font-extrabold text-slate-900">
                      {formatINR(selectedOrder.total_amount)}
                    </span>
                  </div>
                </div>

                {selectedOrder.transaction_id && (
                  <p className="mt-2 flex items-center justify-between px-1 text-[11px] text-slate-400">
                    <span>Payment Reference</span>
                    <span className="font-mono">{selectedOrder.transaction_id}</span>
                  </p>
                )}
              </div>
            </div>

            {/* Footer Support CTA */}
            <div className="border-t border-slate-200 bg-slate-50 p-4">
              <button
                type="button"
                onClick={() => handleAskSupportForOrder(selectedOrder)}
                className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-bold text-white shadow-xs transition hover:bg-indigo-700"
              >
                <MessageCircle className="h-4 w-4" />
                <span>Need Help or Refund? Ask AI Support</span>
              </button>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
