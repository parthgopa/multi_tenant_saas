import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Check,
  Loader2,
  Package,
  Search,
  ShoppingCart,
  Sparkles,
  Store,
  Truck,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useCart } from '../context/CartContext';
import {
  ApiError,
  fetchStoreProducts,
  fetchStoreVendors,
} from '../lib/api';
import type { StoreProductItem, StoreVendorItem } from '../types/api';

export function StorefrontPage() {
  const { addItem, openCart } = useCart();
  const { role } = useAuth();

  const [vendors, setVendors] = useState<StoreVendorItem[]>([]);
  const [products, setProducts] = useState<StoreProductItem[]>([]);
  const [selectedVendor, setSelectedVendor] = useState<number | null>(null);
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [addedId, setAddedId] = useState<number | null>(null);

  const loadCatalog = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [vendorList, productList] = await Promise.all([
        fetchStoreVendors(),
        fetchStoreProducts(),
      ]);
      setVendors(vendorList);
      setProducts(productList);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Unable to load store catalog.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  const categories = useMemo(() => {
    const set = new Set<string>(['All']);
    products.forEach((p) => {
      if (!selectedVendor || p.vendor_id === selectedVendor) {
        set.add(p.category);
      }
    });
    return Array.from(set);
  }, [products, selectedVendor]);

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => {
      if (selectedVendor && p.vendor_id !== selectedVendor) return false;
      if (selectedCategory !== 'All' && p.category !== selectedCategory) return false;
      if (
        q &&
        !p.name.toLowerCase().includes(q) &&
        !p.description.toLowerCase().includes(q) &&
        !p.sku.toLowerCase().includes(q) &&
        !p.vendor_name.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [products, selectedVendor, selectedCategory, search]);

  const handleAddToCart = (product: StoreProductItem) => {
    addItem(product);
    setAddedId(product.id);
    setTimeout(() => setAddedId(null), 1200);
  };

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
      {/* Clean Commerce Hero */}
      <section className="relative overflow-hidden rounded-2xl bg-slate-900 px-6 py-10 text-white shadow-sm sm:px-10 sm:py-12">
        <div className="relative z-10 grid items-center gap-8 lg:grid-cols-12">
          <div className="lg:col-span-8">
            <div className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1 text-xs font-semibold text-indigo-200">
              <Sparkles className="h-3.5 w-3.5" />
              <span>Verified Multi-Vendor Marketplace • 24/7 AI Order Support</span>
            </div>
            <h1 className="mt-4 text-3xl font-bold tracking-tight sm:text-4xl">
              Shop Top Brands with Instant Checkout &amp; Smart Support
            </h1>
            <p className="mt-3 max-w-2xl text-sm leading-relaxed text-slate-300 sm:text-base">
              Discover electronics, apparel, and everyday essentials directly from
              independent sellers—with real-time 3-stage shipment tracking and an
              AI support assistant for instant returns and questions.
            </p>
            <div className="mt-6 flex flex-wrap items-center gap-3">
              <a
                href="#catalog"
                className="rounded-lg bg-indigo-500 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-indigo-400"
              >
                Browse Products
              </a>
              {role === 'vendor' ? (
                <Link
                  to="/vendor"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-white/10 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-white/20"
                >
                  <Store className="h-4 w-4" />
                  <span>Open Seller Dashboard</span>
                </Link>
              ) : (
                <Link
                  to="/register?role=vendor"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-white/10 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-white/20"
                >
                  <Store className="h-4 w-4" />
                  <span>Sell on NovaMarket</span>
                </Link>
              )}
            </div>
          </div>

          <div className="hidden grid-cols-1 gap-3 lg:col-span-4 lg:grid">
            <div className="rounded-xl border border-white/10 bg-white/5 p-4">
              <Truck className="h-5 w-5 text-indigo-300" />
              <p className="mt-2 text-sm font-semibold">Live 3-Stage Tracking</p>
              <p className="mt-0.5 text-xs text-slate-300">
                Follow every order from Confirmed → Shipped → Delivered.
              </p>
            </div>
            <div className="rounded-xl border border-white/10 bg-white/5 p-4">
              <Package className="h-5 w-5 text-emerald-300" />
              <p className="mt-2 text-sm font-semibold">Hassle-Free AI Refunds</p>
              <p className="mt-0.5 text-xs text-slate-300">
                Chat anytime to check store policies or request an instant refund.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Search & Store Filter Bar */}
      <section id="catalog" className="mt-8 space-y-4">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div className="relative flex-1 md:max-w-md">
            <Search className="pointer-events-none absolute top-2.5 left-3.5 h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search products, brands, or SKU..."
              className="w-full rounded-xl border border-slate-200 bg-white py-2.5 pr-4 pl-10 text-sm text-slate-900 shadow-2xs placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setSelectedVendor(null);
                setSelectedCategory('All');
              }}
              className={`cursor-pointer rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                selectedVendor === null
                  ? 'bg-slate-900 text-white'
                  : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
              }`}
            >
              All Stores
            </button>
            {vendors.map((v) => (
              <button
                key={v.id}
                type="button"
                onClick={() => {
                  setSelectedVendor(v.id);
                  setSelectedCategory('All');
                }}
                className={`cursor-pointer rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                  selectedVendor === v.id
                    ? 'bg-indigo-600 text-white'
                    : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                }`}
              >
                {v.name}
              </button>
            ))}
          </div>
        </div>

        {/* Category Filter Pills */}
        {categories.length > 1 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {categories.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setSelectedCategory(cat)}
                className={`cursor-pointer rounded-lg px-3 py-1 text-xs font-medium transition ${
                  selectedCategory === cat
                    ? 'bg-indigo-100 text-indigo-800'
                    : 'text-slate-600 hover:bg-slate-200/70'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>
        )}
      </section>

      {/* Product Grid */}
      <section className="mt-6">
        {loading ? (
          <div className="flex items-center justify-center py-20 text-sm text-slate-500">
            <Loader2 className="mr-2 h-5 w-5 animate-spin text-indigo-600" />
            Loading products...
          </div>
        ) : error ? (
          <div className="rounded-xl border border-rose-200 bg-rose-50 p-6 text-center text-sm text-rose-800">
            {error}
          </div>
        ) : filteredProducts.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white p-12 text-center">
            <p className="text-sm font-semibold text-slate-700">
              No matching products found.
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Try clearing your search or switching stores.
            </p>
          </div>
        ) : (
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {filteredProducts.map((product) => {
              const outOfStock = product.stock_quantity <= 0;
              const lowStock = product.stock_quantity > 0 && product.stock_quantity <= 5;
              const justAdded = addedId === product.id;

              return (
                <article
                  key={product.id}
                  className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs transition hover:border-indigo-200 hover:shadow-sm"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1 rounded-md bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700">
                        <Store className="h-3 w-3" />
                        {product.vendor_name}
                      </span>
                      <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                        {product.category}
                      </span>
                    </div>

                    <h3 className="mt-3 text-base font-bold text-slate-900">
                      {product.name}
                    </h3>
                    <p className="mt-1.5 line-clamp-3 text-xs leading-relaxed text-slate-600">
                      {product.description}
                    </p>
                  </div>

                  <div className="mt-5 border-t border-slate-100 pt-4">
                    <div className="flex items-end justify-between">
                      <div>
                        <span className="block text-xl font-bold text-slate-900">
                          ${Number(product.price).toFixed(2)}
                        </span>
                        <span
                          className={`text-[11px] font-medium ${
                            outOfStock
                              ? 'text-rose-600'
                              : lowStock
                                ? 'text-amber-600'
                                : 'text-emerald-600'
                          }`}
                        >
                          {outOfStock
                            ? 'Out of stock'
                            : lowStock
                              ? `Only ${product.stock_quantity} left`
                              : `In stock (${product.stock_quantity})`}
                        </span>
                      </div>

                      {role !== 'vendor' && (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={outOfStock}
                            onClick={() => handleAddToCart(product)}
                            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 ${
                              justAdded
                                ? 'bg-emerald-600 text-white'
                                : 'bg-indigo-600 text-white hover:bg-indigo-700'
                            }`}
                          >
                            {justAdded ? (
                              <>
                                <Check className="h-3.5 w-3.5" />
                                <span>Added</span>
                              </>
                            ) : (
                              <>
                                <ShoppingCart className="h-3.5 w-3.5" />
                                <span>Add to Cart</span>
                              </>
                            )}
                          </button>
                          {justAdded && (
                            <button
                              type="button"
                              onClick={openCart}
                              className="cursor-pointer rounded-lg border border-slate-200 px-2.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                            >
                              View
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
