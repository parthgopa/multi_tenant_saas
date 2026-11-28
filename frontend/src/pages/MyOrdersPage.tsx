import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CheckCircle2,
  Loader2,
  Package,
  RefreshCw,
  RotateCcw,
  Search,
  ShoppingBag,
  Truck,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { ApiError, fetchCustomerOrders } from '../lib/api';
import type { CustomerOrderItem } from '../types/api';

type OrderFilter = 'all' | 'paid' | 'shipped' | 'delivered' | 'refunded';

const STAGES = [
  { key: 'paid', label: 'Confirmed', icon: CheckCircle2 },
  { key: 'shipped', label: 'Shipped', icon: Truck },
  { key: 'delivered', label: 'Delivered', icon: Package },
] as const;

function getStageIdx(status: string): number {
  if (status === 'delivered') return 2;
  if (status === 'shipped') return 1;
  if (status === 'paid') return 0;
  return -1;
}

export function MyOrdersPage() {
  const { customerToken } = useAuth();
  const [orders, setOrders] = useState<CustomerOrderItem[]>([]);
  const [filter, setFilter] = useState<OrderFilter>('all');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadOrders = useCallback(async () => {
    if (!customerToken) return;
    setLoading(true);
    setError(null);
    try {
      setOrders(await fetchCustomerOrders(customerToken));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load orders.');
    } finally {
      setLoading(false);
    }
  }, [customerToken]);

  useEffect(() => {
    void loadOrders();
  }, [loadOrders]);

  // Auto-refresh whenever WebSocket notification or Support AI updates an order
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
        const matchesId = `#${o.id}`.includes(q) || String(o.id).includes(q);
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

  const filterTabs: Array<{ id: OrderFilter; label: string }> = [
    { id: 'all', label: 'All' },
    { id: 'paid', label: 'Confirmed' },
    { id: 'shipped', label: 'Shipped' },
    { id: 'delivered', label: 'Delivered' },
    { id: 'refunded', label: 'Refunded' },
  ];

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 pb-20 sm:px-6 lg:px-8">
      {/* Compact Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold text-slate-900 sm:text-2xl">
            My Orders
          </h1>
          <p className="text-xs text-slate-500">
            Track delivery progress in real time. Need help or a refund? Open
            the Support Assistant in the bottom-right corner.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={loadOrders}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
          >
            <ShoppingBag className="h-3.5 w-3.5" />
            <span>Shop</span>
          </Link>
        </div>
      </div>

      {/* Status Filters & Search */}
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

        <div className="relative sm:w-64">
          <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-slate-400" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search order #, item, or store..."
            className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pr-3 pl-8 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
          />
        </div>
      </div>

      {/* Compact Scalable Orders Grid */}
      <div className="mt-5">
        {loading && orders.length === 0 ? (
          <div className="flex items-center justify-center rounded-xl border border-slate-200 bg-white py-14 text-sm text-slate-500">
            <Loader2 className="mr-2 h-5 w-5 animate-spin text-indigo-600" />
            Loading your orders...
          </div>
        ) : error ? (
          <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
            {error}
          </div>
        ) : filteredOrders.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
            <Package className="mx-auto h-8 w-8 text-slate-300" />
            <p className="mt-2 text-sm font-semibold text-slate-700">
              No orders in this view
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {orders.length === 0
                ? 'Place an order from the storefront to track it here.'
                : 'Try another filter tab or clear your search.'}
            </p>
          </div>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {filteredOrders.map((order) => {
              const stageIdx = getStageIdx(order.status);
              const isRefunded = order.status === 'refunded';

              return (
                <article
                  key={order.id}
                  className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-4 shadow-2xs transition hover:border-indigo-200"
                >
                  {/* Top Row */}
                  <div>
                    <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs font-bold text-slate-900">
                          Order #{order.id}
                        </span>
                        <span className="rounded bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700">
                          {order.vendor_name}
                        </span>
                        <span className="text-[11px] text-slate-400">
                          {new Date(order.created_at).toLocaleDateString()}
                        </span>
                      </div>
                      <span className="text-sm font-bold text-slate-900">
                        ${Number(order.total_amount).toFixed(2)}
                      </span>
                    </div>

                    {/* Compact Line Items List */}
                    <ul className="mt-2.5 divide-y divide-slate-100 text-xs">
                      {order.items.map((item) => (
                        <li
                          key={item.id}
                          className="flex items-center justify-between gap-2 py-1.5"
                        >
                          <div className="min-w-0">
                            <span className="font-medium text-slate-800">
                              {item.product_name}
                            </span>
                            <span className="ml-1.5 text-[11px] text-slate-400">
                              × {item.quantity}
                            </span>
                          </div>
                          <span className="shrink-0 font-mono text-[11px] font-semibold text-slate-700">
                            ${Number(item.line_total).toFixed(2)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  {/* Compact 3-Stage Bar */}
                  <div className="mt-3 border-t border-slate-100 pt-2.5">
                    {isRefunded ? (
                      <div className="flex items-center gap-1.5 rounded-lg bg-rose-50 px-2.5 py-1.5 text-[11px] font-semibold text-rose-700">
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>Full Order Refunded</span>
                      </div>
                    ) : (
                      <div className="grid grid-cols-3 gap-1.5">
                        {STAGES.map((stage, idx) => {
                          const Icon = stage.icon;
                          const done = stageIdx >= idx;
                          const current = stageIdx === idx;
                          return (
                            <div
                              key={stage.key}
                              className={`flex items-center justify-center gap-1 rounded-md py-1 text-[11px] font-semibold ${
                                current
                                  ? 'bg-indigo-600 text-white'
                                  : done
                                    ? 'bg-emerald-50 text-emerald-700'
                                    : 'bg-slate-100 text-slate-400'
                              }`}
                            >
                              <Icon className="h-3 w-3" />
                              <span>{stage.label}</span>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {order.transaction_id && (
                      <p className="mt-1.5 flex items-center justify-between text-[10px] text-slate-400">
                        <span>
                          {order.items.length} item
                          {order.items.length === 1 ? '' : 's'} ({order.quantity}{' '}
                          unit{order.quantity === 1 ? '' : 's'})
                        </span>
                        <span className="font-mono">{order.transaction_id}</span>
                      </p>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
