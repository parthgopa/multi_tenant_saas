import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  CheckCircle2,
  CreditCard,
  Loader2,
  Minus,
  Plus,
  ShoppingBag,
  Trash2,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useCart } from '../context/CartContext';
import { ApiError, checkoutCustomerCart } from '../lib/api';
import { formatINR, resolveImageUrl } from '../lib/format';

export function CartDrawer() {
  const { items, isOpen, subtotal, closeCart, updateQty, removeItem, clearCart } =
    useCart();
  const { customer, customerToken } = useAuth();
  const navigate = useNavigate();

  const [notes, setNotes] = useState('');
  const [paying, setPaying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleCheckout = async (e: FormEvent) => {
    e.preventDefault();
    if (!customerToken || items.length === 0) return;

    setPaying(true);
    setError(null);
    try {
      const res = await checkoutCustomerCart(
        customerToken,
        items.map((i) => ({ product_id: i.product.id, quantity: i.quantity })),
        notes.trim() || undefined
      );
      clearCart();
      setNotes('');
      setReceipt(res.message);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Checkout failed. Please try again.'
      );
    } finally {
      setPaying(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-slate-900/40 backdrop-blur-xs"
        onClick={() => {
          setReceipt(null);
          closeCart();
        }}
      />

      {/* Slide-Over Panel */}
      <aside className="relative z-10 flex h-full w-full max-w-md flex-col bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div className="flex items-center gap-2">
            <ShoppingBag className="h-5 w-5 text-indigo-600" />
            <h2 className="text-base font-bold text-slate-900">Your Cart</h2>
          </div>
          <button
            type="button"
            onClick={() => {
              setReceipt(null);
              closeCart();
            }}
            className="cursor-pointer rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5">
          {receipt ? (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-6 text-center">
              <CheckCircle2 className="mx-auto h-10 w-10 text-emerald-600" />
              <h3 className="mt-3 text-base font-bold text-emerald-900">
                Order Placed Successfully!
              </h3>
              <p className="mt-1.5 text-sm text-emerald-800">{receipt}</p>
              <button
                type="button"
                onClick={() => {
                  setReceipt(null);
                  closeCart();
                  navigate('/orders');
                }}
                className="mt-5 inline-flex w-full cursor-pointer items-center justify-center rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700"
              >
                Track My Orders
              </button>
            </div>
          ) : items.length === 0 ? (
            <div className="py-16 text-center">
              <ShoppingBag className="mx-auto h-10 w-10 text-slate-300" />
              <p className="mt-3 text-sm font-semibold text-slate-700">
                Your cart is empty
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Browse the marketplace and add items to place an order.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {items.map(({ product, quantity }) => (
                <div
                  key={product.id}
                  className="flex items-start justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5"
                >
                  <div className="flex min-w-0 flex-1 items-start gap-2.5">
                    {product.image_url && (
                      <img
                        src={resolveImageUrl(product.image_url) || undefined}
                        alt={product.name}
                        className="h-12 w-12 shrink-0 rounded-lg border border-slate-200 bg-white object-cover"
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-indigo-600">
                        {product.vendor_name}
                      </p>
                      <p className="truncate text-sm font-semibold text-slate-900">
                        {product.name}
                      </p>
                      <p className="mt-0.5 text-xs font-medium text-slate-600">
                        {formatINR(product.price)} each
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-col items-end gap-2">
                    <div className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-1 py-0.5">
                      <button
                        type="button"
                        onClick={() => updateQty(product.id, quantity - 1)}
                        className="cursor-pointer rounded p-1 text-slate-600 hover:bg-slate-100"
                      >
                        <Minus className="h-3 w-3" />
                      </button>
                      <span className="min-w-5 text-center text-xs font-semibold">
                        {quantity}
                      </span>
                      <button
                        type="button"
                        onClick={() => updateQty(product.id, quantity + 1)}
                        disabled={quantity >= product.stock_quantity}
                        className="cursor-pointer rounded p-1 text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                      >
                        <Plus className="h-3 w-3" />
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeItem(product.id)}
                      className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-rose-600 hover:text-rose-700"
                    >
                      <Trash2 className="h-3 w-3" />
                      <span>Remove</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Checkout Footer */}
        {!receipt && items.length > 0 && (
          <form
            onSubmit={handleCheckout}
            className="border-t border-slate-200 bg-slate-50 p-5"
          >
            {error && (
              <div className="mb-3 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                <span>{error}</span>
              </div>
            )}

            <div className="mb-3 flex items-center justify-between text-sm">
              <span className="font-medium text-slate-600">Order Total</span>
              <span className="text-lg font-bold text-slate-900">
                {formatINR(subtotal)}
              </span>
            </div>

            {customer ? (
              <div className="space-y-3">
                {/* Clean Simulated Card Box */}
                <div className="rounded-lg border border-slate-200 bg-white p-3">
                  <div className="flex items-center justify-between text-xs font-semibold text-slate-700">
                    <span className="inline-flex items-center gap-1.5">
                      <CreditCard className="h-4 w-4 text-indigo-600" />
                      Instant Express Pay
                    </span>
                    <span className="font-mono text-slate-500">•••• 4242</span>
                  </div>
                  <p className="mt-1 text-[11px] text-slate-500">
                    Billing to {customer.full_name} ({customer.email})
                  </p>
                </div>

                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Optional delivery instructions..."
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800 focus:border-indigo-500 focus:outline-none"
                />

                <button
                  type="submit"
                  disabled={paying}
                  className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-3 text-sm font-semibold text-white shadow-xs transition hover:bg-indigo-700 disabled:opacity-60"
                >
                  {paying && <Loader2 className="h-4 w-4 animate-spin" />}
                  <span>Pay {formatINR(subtotal)} &amp; Place Order</span>
                </button>
              </div>
            ) : (
              <div className="space-y-2.5 text-center">
                <p className="text-xs text-slate-600">
                  Sign in with your shopper account to complete checkout.
                </p>
                <Link
                  to="/login"
                  onClick={closeCart}
                  className="flex w-full items-center justify-center rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700"
                >
                  Sign In to Checkout
                </Link>
              </div>
            )}
          </form>
        )}
      </aside>
    </div>
  );
}
