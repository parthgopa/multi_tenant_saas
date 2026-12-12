import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Bell,
  BellRing,
  Bot,
  Check,
  CheckCircle2,
  Loader2,
  RotateCcw,
  ShieldCheck,
  ShoppingCart,
  Star,
  Store,
  TrendingDown,
  Truck,
  Zap,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useCart } from '../context/CartContext';
import {
  ApiError,
  createCustomerAlert,
  deleteCustomerAlert,
  fetchCustomerAlerts,
  fetchStoreProductDetail,
} from '../lib/api';
import { formatINR, resolveImageUrl } from '../lib/format';
import type { CustomerProductAlert, StoreProductDetail } from '../types/api';
import { ProductReviewsSection } from '../components/ProductReviewsSection';

export function ProductDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { addItem, openCart } = useCart();
  const { role, customerToken } = useAuth();

  const [product, setProduct] = useState<StoreProductDetail | null>(null);
  const [qty, setQty] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState(false);

  // Price-drop & back-in-stock live alert state
  const [priceAlert, setPriceAlert] = useState<CustomerProductAlert | null>(null);
  const [stockAlert, setStockAlert] = useState<CustomerProductAlert | null>(null);
  const [targetPriceInput, setTargetPriceInput] = useState('');
  const [showTargetBox, setShowTargetBox] = useState(false);
  const [alertBusy, setAlertBusy] = useState(false);

  useEffect(() => {
    let active = true;
    if (!id) {
      setError('Invalid product link.');
      setLoading(false);
      return;
    }

    setLoading(true);
    fetchStoreProductDetail(id)
      .then((data) => {
        if (active) setProduct(data);
      })
      .catch((err) => {
        if (active) {
          setError(
            err instanceof ApiError ? err.message : 'Unable to load product details.'
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [id]);

  // Load existing active product alerts for signed-in shopper
  useEffect(() => {
    if (!customerToken || !product?.id || role !== 'customer') return;
    let active = true;
    fetchCustomerAlerts(customerToken)
      .then((list) => {
        if (!active) return;
        setPriceAlert(
          list.find(
            (a) =>
              a.product_id === product.id &&
              a.alert_type === 'price_drop' &&
              a.is_active
          ) || null
        );
        setStockAlert(
          list.find(
            (a) =>
              a.product_id === product.id &&
              a.alert_type === 'back_in_stock' &&
              a.is_active
          ) || null
        );
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [customerToken, product?.id, role]);

  const handleToggleStockAlert = async () => {
    if (!customerToken || !product || alertBusy) return;
    setAlertBusy(true);
    try {
      if (stockAlert) {
        await deleteCustomerAlert(customerToken, stockAlert.id);
        setStockAlert(null);
      } else {
        const created = await createCustomerAlert(customerToken, {
          product_id: product.id,
          alert_type: 'back_in_stock',
        });
        setStockAlert(created);
      }
    } catch {
      // ignore
    } finally {
      setAlertBusy(false);
    }
  };

  const handleSavePriceAlert = async () => {
    if (!customerToken || !product || alertBusy) return;
    setAlertBusy(true);
    try {
      const parsedTarget = Number(targetPriceInput);
      const created = await createCustomerAlert(customerToken, {
        product_id: product.id,
        alert_type: 'price_drop',
        target_price:
          targetPriceInput.trim() && !Number.isNaN(parsedTarget) && parsedTarget > 0
            ? parsedTarget
            : undefined,
      });
      setPriceAlert(created);
      setShowTargetBox(false);
      setTargetPriceInput('');
    } catch {
      // ignore
    } finally {
      setAlertBusy(false);
    }
  };

  const handleRemovePriceAlert = async () => {
    if (!customerToken || !priceAlert || alertBusy) return;
    setAlertBusy(true);
    try {
      await deleteCustomerAlert(customerToken, priceAlert.id);
      setPriceAlert(null);
    } catch {
      // ignore
    } finally {
      setAlertBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center text-sm text-slate-500">
        <Loader2 className="mr-2 h-5 w-5 animate-spin text-indigo-600" />
        Loading product details...
      </div>
    );
  }

  if (error || !product) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-16 text-center">
        <p className="text-base font-bold text-slate-800">
          {error || 'Product not found.'}
        </p>
        <Link
          to="/"
          className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back to Home</span>
        </Link>
      </div>
    );
  }

  const mrpNum = Number(product.mrp ?? product.price);
  const priceNum = Number(product.price);
  const hasDiscount = mrpNum > priceNum && product.discount_percent > 0;
  const savings = Math.max(0, mrpNum - priceNum);
  const outOfStock = product.stock_quantity <= 0;

  const handleAdd = (openDrawerAfter = false) => {
    for (let i = 0; i < qty; i += 1) {
      addItem(product);
    }
    setAdded(true);
    setTimeout(() => setAdded(false), 1500);
    if (openDrawerAfter) {
      openCart();
    }
  };

  const handleAskAi = () => {
    window.dispatchEvent(
      new CustomEvent('ether:ask-support', {
        detail: {
          prompt: `Tell me the return policy and warranty for ${product.name} (SKU: ${product.sku}) from ${product.vendor_name}.`,
        },
      })
    );
  };

  return (
    <div className="mx-auto max-w-7xl px-4 py-6 pb-20 sm:px-6 lg:px-8">
      {/* Breadcrumb */}
      <nav className="mb-5 flex items-center gap-2 text-xs text-slate-500">
        <Link to="/" className="font-medium hover:text-indigo-600">
          Home
        </Link>
        <span>/</span>
        <span>{product.category}</span>
        <span>/</span>
        <span className="truncate font-semibold text-slate-800">
          {product.name}
        </span>
      </nav>

      {/* Amazon-Style 2-Column Product Showcase */}
      <div className="grid gap-8 lg:grid-cols-12">
        {/* Left: High-Res Studio Product Image */}
        <div className="lg:col-span-6">
          <div className="relative overflow-hidden rounded-2xl border border-slate-200 bg-white p-4 shadow-2xs">
            <div className="relative aspect-[4/3] overflow-hidden rounded-xl bg-slate-50">
              {product.image_url ? (
                <img
                  src={resolveImageUrl(product.image_url) || undefined}
                  alt={product.name}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full items-center justify-center text-sm text-slate-400">
                  No Image Available
                </div>
              )}
              {hasDiscount && (
                <span className="absolute top-3 left-3 rounded-lg bg-rose-600 px-2.5 py-1 text-xs font-bold text-white shadow-sm">
                  {product.discount_percent}% OFF
                </span>
              )}
            </div>

            <div className="mt-4 grid grid-cols-3 gap-2.5 text-center text-[11px] font-medium text-slate-600">
              <div className="rounded-xl bg-slate-50 p-2.5">
                <Truck className="mx-auto mb-1 h-4 w-4 text-indigo-600" />
                Free Express Delivery
              </div>
              <div className="rounded-xl bg-slate-50 p-2.5">
                <RotateCcw className="mx-auto mb-1 h-4 w-4 text-emerald-600" />
                30-Day Easy Returns
              </div>
              <div className="rounded-xl bg-slate-50 p-2.5">
                <ShieldCheck className="mx-auto mb-1 h-4 w-4 text-amber-600" />
                Verified Warranty
              </div>
            </div>
          </div>
        </div>

        {/* Right: Product Info & Amazon-Style Buy Box */}
        <div className="space-y-5 lg:col-span-6">
          <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-2xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-md bg-indigo-50 px-2.5 py-0.5 text-xs font-semibold text-indigo-700">
                <Store className="h-3.5 w-3.5" />
                {product.vendor_name}
              </span>
              <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">
                {product.category}
              </span>
              <span className="font-mono text-xs text-slate-400">
                SKU: {product.sku}
              </span>
            </div>

            <h1 className="mt-3 text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
              {product.name}
            </h1>

            <a
              href="#reviews"
              className="mt-2 inline-flex items-center gap-2 text-xs hover:underline"
            >
              <div className="flex items-center text-amber-400">
                {[1, 2, 3, 4, 5].map((n) => (
                  <Star
                    key={n}
                    className={`h-3.5 w-3.5 ${
                      n <= Math.round(product.avg_rating ?? 0)
                        ? 'fill-amber-400 text-amber-400'
                        : 'text-slate-200'
                    }`}
                  />
                ))}
              </div>
              <span className="font-bold text-slate-800">
                {product.review_count && product.review_count > 0
                  ? (product.avg_rating ?? 0).toFixed(1)
                  : 'New'}
              </span>
              <span className="text-slate-400">
                • {product.review_count ?? 0} verified rating
                {(product.review_count ?? 0) === 1 ? '' : 's'}
              </span>
            </a>

            {/* Pricing Section */}
            <div className="mt-5 border-y border-slate-100 py-4">
              <div className="flex flex-wrap items-baseline gap-3">
                {hasDiscount && (
                  <span className="text-xl font-semibold text-rose-600">
                    -{product.discount_percent}%
                  </span>
                )}
                <span className="text-3xl font-extrabold text-slate-900">
                  {formatINR(priceNum)}
                </span>
              </div>
              {hasDiscount && (
                <p className="mt-1 text-xs text-slate-500">
                  M.R.P.:{' '}
                  <span className="line-through">{formatINR(mrpNum)}</span>{' '}
                  <span className="ml-1.5 font-semibold text-emerald-700">
                    You Save {formatINR(savings)}
                  </span>
                </p>
              )}
              <p className="mt-1 text-[11px] text-slate-400">
                Inclusive of all taxes • Eligible for free delivery on orders
                above ₹999
              </p>
            </div>

            {/* About This Item */}
            <div className="mt-4">
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                About this item
              </h2>
              <p className="mt-1.5 text-sm leading-relaxed text-slate-700">
                {product.description}
              </p>
            </div>

            {/* Availability & Actions */}
            <div className="mt-5 space-y-3">
              <div className="flex items-center gap-2 text-sm font-semibold">
                <CheckCircle2
                  className={`h-4 w-4 ${
                    outOfStock ? 'text-rose-500' : 'text-emerald-600'
                  }`}
                />
                <span
                  className={outOfStock ? 'text-rose-600' : 'text-emerald-700'}
                >
                  {outOfStock
                    ? 'Currently Out of Stock'
                    : `In Stock (${product.stock_quantity} units ready to ship)`}
                </span>
              </div>

              {role !== 'vendor' && !outOfStock && (
                <>
                  <div className="flex items-center gap-3">
                    <label
                      htmlFor="qty-select"
                      className="text-xs font-semibold text-slate-700"
                    >
                      Quantity:
                    </label>
                    <select
                      id="qty-select"
                      value={qty}
                      onChange={(e) => setQty(Number(e.target.value))}
                      className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-900 focus:border-indigo-500 focus:outline-none"
                    >
                      {Array.from(
                        { length: Math.min(product.stock_quantity, 10) },
                        (_, i) => i + 1
                      ).map((n) => (
                        <option key={n} value={n}>
                          {n}
                        </option>
                      ))}
                    </select>
                    <span className="text-xs text-slate-500">
                      Subtotal:{' '}
                      <strong className="text-slate-900">
                        {formatINR(priceNum * qty)}
                      </strong>
                    </span>
                  </div>

                  <div className="grid gap-2.5 sm:grid-cols-2">
                    <button
                      type="button"
                      onClick={() => handleAdd(false)}
                      className={`inline-flex cursor-pointer items-center justify-center gap-2 rounded-xl px-5 py-3 text-sm font-bold transition ${
                        added
                          ? 'bg-emerald-600 text-white'
                          : 'bg-amber-400 text-slate-950 hover:bg-amber-500'
                      }`}
                    >
                      {added ? (
                        <>
                          <Check className="h-4 w-4" />
                          <span>Added to Cart</span>
                        </>
                      ) : (
                        <>
                          <ShoppingCart className="h-4 w-4" />
                          <span>Add to Cart</span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => handleAdd(true)}
                      className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-xl bg-orange-500 px-5 py-3 text-sm font-bold text-white shadow-xs transition hover:bg-orange-600"
                    >
                      <Zap className="h-4 w-4" />
                      <span>Buy Now</span>
                    </button>
                  </div>
                </>
              )}

              {role === 'customer' && (
                <div className="space-y-2">
                  {/* Out-of-stock Back-in-Stock Alert */}
                  {outOfStock && (
                    <button
                      type="button"
                      disabled={alertBusy}
                      onClick={() => void handleToggleStockAlert()}
                      className={`inline-flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold transition disabled:opacity-50 ${
                        stockAlert
                          ? 'border border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                          : 'bg-indigo-600 text-white hover:bg-indigo-700'
                      }`}
                    >
                      {stockAlert ? (
                        <>
                          <BellRing className="h-4 w-4" />
                          <span>
                            Back-in-Stock Alert Active (Click to cancel)
                          </span>
                        </>
                      ) : (
                        <>
                          <Bell className="h-4 w-4" />
                          <span>Notify Me When Back in Stock</span>
                        </>
                      )}
                    </button>
                  )}

                  {/* Price Drop Alert Control */}
                  {priceAlert ? (
                    <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs text-emerald-800">
                      <span className="inline-flex items-center gap-1.5 font-semibold">
                        <TrendingDown className="h-3.5 w-3.5 text-emerald-600" />
                        <span>
                          Price Drop Alert Active
                          {priceAlert.target_price
                            ? ` (target ≤ ${formatINR(priceAlert.target_price)})`
                            : ' (any drop)'}
                        </span>
                      </span>
                      <button
                        type="button"
                        disabled={alertBusy}
                        onClick={() => void handleRemovePriceAlert()}
                        className="cursor-pointer font-bold text-emerald-700 hover:underline"
                      >
                        Remove
                      </button>
                    </div>
                  ) : showTargetBox ? (
                    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 p-2.5">
                      <input
                        type="number"
                        min={1}
                        value={targetPriceInput}
                        onChange={(e) => setTargetPriceInput(e.target.value)}
                        placeholder={`Target ₹ (optional, current ${priceNum})`}
                        className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={alertBusy}
                        onClick={() => void handleSavePriceAlert()}
                        className="cursor-pointer rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-50"
                      >
                        Set Alert
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowTargetBox(false)}
                        className="cursor-pointer px-1.5 py-1 text-xs text-slate-500 hover:text-slate-800"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setShowTargetBox(true)}
                      className="inline-flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition hover:border-emerald-300 hover:bg-emerald-50/50 hover:text-emerald-700"
                    >
                      <TrendingDown className="h-3.5 w-3.5 text-emerald-600" />
                      <span>Track Price Drop (Live Alert)</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleAskAi}
                    className="inline-flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-2.5 text-xs font-semibold text-indigo-700 transition hover:bg-indigo-100"
                  >
                    <Bot className="h-4 w-4" />
                    <span>Ask AI Concierge About This Product</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
      {/* Customer Reviews & Ratings Section */}
      <ProductReviewsSection
        productPublicId={product.public_id}
        productName={product.name}
        vendorName={product.vendor_name}
        onRatingUpdated={(avg, total) =>
          setProduct((prev) => {
            if (!prev || (prev.avg_rating === avg && prev.review_count === total)) {
              return prev;
            }
            return { ...prev, avg_rating: avg, review_count: total };
          })
        }
      />
    </div>
  );
}
