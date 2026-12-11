import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Bot,
  CreditCard,
  IndianRupee,
  Loader2,
  Package,
  ShoppingCart,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  ApiError,
  fetchAnalyticsSummary,
  fetchOrders,
} from '../../lib/api';
import { formatINR, formatOrderCode } from '../../lib/format';
import type { AnalyticsSummary, Order } from '../../types/api';

interface Props {
  onNavigate: (
    section:
      | 'overview'
      | 'products'
      | 'inventory'
      | 'orders'
      | 'reviews'
      | 'assistant'
      | 'governance'
  ) => void;
}

const STATUS_BADGE: Record<string, string> = {
  pending: 'bg-amber-100 text-amber-800',
  paid: 'bg-sky-100 text-sky-800',
  shipped: 'bg-indigo-100 text-indigo-800',
  delivered: 'bg-emerald-100 text-emerald-800',
  refunded: 'bg-rose-100 text-rose-800',
};

export function VendorOverviewView({ onNavigate }: Props) {
  const { token, vendor } = useAuth();
  const [summary, setSummary] = useState<AnalyticsSummary | null>(null);
  const [recentOrders, setRecentOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    setError(null);
    try {
      const [s, o] = await Promise.all([
        fetchAnalyticsSummary(token),
        fetchOrders(token),
      ]);
      setSummary(s);
      setRecentOrders(o.slice(0, 6));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load store metrics.');
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20 text-sm text-slate-500">
        <Loader2 className="mr-2 h-5 w-5 animate-spin text-indigo-600" />
        Loading store overview...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            Welcome back, {vendor?.name}
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            Here is your live store performance and recent customer activity.
          </p>
        </div>
        <button
          type="button"
          onClick={() => onNavigate('assistant')}
          className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-700"
        >
          <Bot className="h-4 w-4" />
          <span>Open Store AI Assistant</span>
          <ArrowRight className="h-3.5 w-3.5" />
        </button>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          <AlertCircle className="h-4 w-4 text-rose-600" />
          <span>{error}</span>
        </div>
      )}

      {summary && (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Available Balance</span>
              <IndianRupee className="h-4 w-4 text-emerald-600" />
            </div>
            <p className="mt-2 text-2xl font-bold text-slate-900">
              {formatINR(summary.current_balance)}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Refunded: {formatINR(summary.total_refunded_amount)}
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Total Sales Revenue</span>
              <CreditCard className="h-4 w-4 text-indigo-600" />
            </div>
            <p className="mt-2 text-2xl font-bold text-slate-900">
              {formatINR(summary.gross_paid_revenue)}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {summary.paid_orders} active paid order(s)
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Total Orders</span>
              <ShoppingCart className="h-4 w-4 text-sky-600" />
            </div>
            <p className="mt-2 text-2xl font-bold text-slate-900">
              {summary.total_orders}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {summary.pending_orders} pending • {summary.refunded_orders} refunded
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Catalog Inventory</span>
              <Package className="h-4 w-4 text-amber-600" />
            </div>
            <p className="mt-2 text-2xl font-bold text-slate-900">
              {summary.total_products}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {summary.low_stock_products} product(s) running low
            </p>
          </div>
        </div>
      )}

      {/* Recent Orders */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-base font-bold text-slate-900">Recent Orders</h2>
          <button
            type="button"
            onClick={() => onNavigate('orders')}
            className="cursor-pointer text-xs font-semibold text-indigo-600 hover:text-indigo-700"
          >
            Manage all orders →
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
            <thead className="bg-slate-50 text-slate-500">
              <tr>
                <th className="px-3 py-2.5 font-semibold">Order</th>
                <th className="px-3 py-2.5 font-semibold">Customer</th>
                <th className="px-3 py-2.5 font-semibold">Qty</th>
                <th className="px-3 py-2.5 font-semibold">Amount</th>
                <th className="px-3 py-2.5 font-semibold">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {recentOrders.map((o) => (
                <tr key={o.id} className="hover:bg-slate-50">
                  <td className="px-3 py-2.5 font-mono font-semibold text-slate-900">
                    {formatOrderCode(o.id)}
                  </td>
                  <td className="px-3 py-2.5">
                    <span className="font-medium text-slate-800">{o.customer_name}</span>
                    <span className="block text-[11px] text-slate-400">
                      {o.customer_email}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 text-slate-600">{o.quantity}</td>
                  <td className="px-3 py-2.5 font-semibold text-slate-900">
                    {formatINR(o.total_amount)}
                  </td>
                  <td className="px-3 py-2.5">
                    <span
                      className={`inline-block rounded-full px-2.5 py-0.5 text-[11px] font-semibold capitalize ${
                        STATUS_BADGE[o.status] || 'bg-slate-100 text-slate-700'
                      }`}
                    >
                      {o.status === 'paid' ? 'Confirmed' : o.status}
                    </span>
                  </td>
                </tr>
              ))}
              {recentOrders.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-3 py-8 text-center text-slate-400">
                    No customer orders placed yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
