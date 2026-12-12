import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  ExternalLink,
  Loader2,
  Search,
  ShoppingCart,
  Star,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useCart } from '../context/CartContext';
import { ApiError, fetchStoreProducts } from '../lib/api';
import { formatINR, resolveImageUrl } from '../lib/format';
import type { StoreProductItem } from '../types/api';

export function StorefrontPage() {
  const { addItem, openCart } = useCart();
  const { role } = useAuth();

  const [products, setProducts] = useState<StoreProductItem[]>([]);
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [addedId, setAddedId] = useState<number | null>(null);

  const loadCatalog = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setProducts(await fetchStoreProducts());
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
    products.forEach((p) => set.add(p.category));
    return Array.from(set);
  }, [products]);

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => {
      if (selectedCategory !== 'All' && p.category !== selectedCategory) return false;
      if (
        q &&
        !p.name.toLowerCase().includes(q) &&
        !p.description.toLowerCase().includes(q) &&
        !p.sku.toLowerCase().includes(q) &&
        !p.category.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [products, selectedCategory, search]);

  const handleAddToCart = (product: StoreProductItem) => {
    addItem(product);
    setAddedId(product.id);
    setTimeout(() => setAddedId(null), 1200);
  };

  return (
    <div className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6 lg:px-8">
      {/* Amazon-Style Search & Category Filter Bar */}
      <section id="catalog" className="space-y-3">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <h1 className="text-xl font-bold text-slate-900 sm:text-2xl">
              Home &amp; Kitchen Essentials
            </h1>
            <p className="text-xs text-slate-500">
              Click any product to open full details in a new tab, or add
              directly to your cart.
            </p>
          </div>

          <div className="relative w-full md:max-w-sm">
            <Search className="pointer-events-none absolute top-2.5 left-3.5 h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search cookware, air fryer, kettle, SKU..."
              className="w-full rounded-xl border border-slate-200 bg-white py-2 pr-4 pl-10 text-sm text-slate-900 shadow-2xs placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {categories.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setSelectedCategory(cat)}
              className={`cursor-pointer rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                selectedCategory === cat
                  ? 'bg-slate-900 text-white'
                  : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>
      </section>

      {/* Amazon-Style Product Cards Grid */}
      <section className="mt-5 pb-14">
        {loading ? (
          <div className="flex items-center justify-center py-20 text-sm text-slate-500">
            <Loader2 className="mr-2 h-5 w-5 animate-spin text-indigo-600" />
            Loading Home &amp; Kitchen catalog...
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
              Try clearing your search or selecting &ldquo;All&rdquo; categories.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-5">
            {filteredProducts.map((product) => {
              const outOfStock = product.stock_quantity <= 0;
              const lowStock =
                product.stock_quantity > 0 && product.stock_quantity <= 5;
              const justAdded = addedId === product.id;
              const mrpNum = Number(product.mrp ?? product.price);
              const priceNum = Number(product.price);
              const hasDiscount = mrpNum > priceNum && product.discount_percent > 0;
              const savings = Math.max(0, mrpNum - priceNum);
              const detailHref = `/product/${product.public_id}`;

              return (
                <article
                  key={product.id}
                  className="group flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xs transition hover:-translate-y-0.5 hover:border-indigo-200 hover:shadow-md"
                >
                  {/* Product Image -> Opens Detail Page in New Tab */}
                  <a
                    href={detailHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="relative block aspect-[4/3] overflow-hidden bg-slate-50"
                  >
                    {product.image_url ? (
                      <img
                        src={resolveImageUrl(product.image_url) || undefined}
                        alt={product.name}
                        loading="lazy"
                        className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                      />
                    ) : (
                      <div className="flex h-full items-center justify-center text-xs text-slate-400">
                        No Image
                      </div>
                    )}

                    {hasDiscount && (
                      <span className="absolute top-2.5 left-2.5 rounded-md bg-rose-600 px-2 py-0.5 text-[11px] font-bold text-white shadow-xs">
                        {product.discount_percent}% OFF
                      </span>
                    )}

                    <span className="absolute right-2.5 bottom-2.5 inline-flex items-center gap-1 rounded-md bg-white/90 px-2 py-0.5 text-[10px] font-semibold text-slate-700 opacity-0 shadow-xs backdrop-blur transition group-hover:opacity-100">
                      <span>View details</span>
                      <ExternalLink className="h-2.5 w-2.5" />
                    </span>
                  </a>

                  {/* Product Card Body */}
                  <div className="flex flex-1 flex-col justify-between p-3.5">
                    <div>
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="font-semibold text-indigo-600">
                          {product.category}
                        </span>
                        <span className="inline-flex items-center gap-1 font-semibold text-amber-600">
                          <Star className="h-3 w-3 fill-amber-400 text-amber-400" />
                          {product.review_count && product.review_count > 0 ? (
                            <>
                              <span>{(product.avg_rating ?? 0).toFixed(1)}</span>
                              <span className="font-normal text-slate-400">
                                ({product.review_count})
                              </span>
                            </>
                          ) : (
                            <span className="text-slate-400">New</span>
                          )}
                        </span>
                      </div>

                      <a
                        href={detailHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-1.5 block line-clamp-2 text-sm font-bold text-slate-900 transition hover:text-indigo-700"
                      >
                        {product.name}
                      </a>

                      <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-slate-500">
                        {product.description}
                      </p>
                    </div>

                    <div className="mt-4 border-t border-slate-100 pt-3">
                      {/* Amazon-Style Pricing Block in INR */}
                      <div className="flex flex-wrap items-baseline gap-2">
                        <span className="text-lg font-extrabold text-slate-900">
                          {formatINR(priceNum)}
                        </span>
                        {hasDiscount && (
                          <>
                            <span className="text-xs text-slate-400 line-through">
                              {formatINR(mrpNum)}
                            </span>
                            <span className="text-[11px] font-semibold text-emerald-700">
                              Save {formatINR(savings)}
                            </span>
                          </>
                        )}
                      </div>

                      <div className="mt-1 flex items-center justify-between text-[11px]">
                        <span
                          className={`font-medium ${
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
                              : 'In stock • Free Delivery'}
                        </span>
                        <span className="font-mono text-[10px] text-slate-400">
                          {product.sku}
                        </span>
                      </div>

                      {role !== 'vendor' && (
                        <div className="mt-3 flex items-center gap-2">
                          <button
                            type="button"
                            disabled={outOfStock}
                            onClick={() => handleAddToCart(product)}
                            className={`flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-bold transition disabled:cursor-not-allowed disabled:opacity-40 ${
                              justAdded
                                ? 'bg-emerald-600 text-white'
                                : 'bg-amber-400 text-slate-950 hover:bg-amber-500'
                            }`}
                          >
                            {justAdded ? (
                              <>
                                <Check className="h-3.5 w-3.5" />
                                <span>Added to Cart</span>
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
                              className="cursor-pointer rounded-xl border border-slate-200 px-2.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                            >
                              Cart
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
