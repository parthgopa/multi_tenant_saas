import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Image as ImageIcon,
  Loader2,
  Package,
  Pencil,
  Plus,
  Trash2,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  ApiError,
  createProduct,
  deleteProduct,
  fetchProducts,
  triggerRagReindex,
  updateProduct,
} from '../../lib/api';
import { formatINR, resolveImageUrl } from '../../lib/format';
import type {
  Product,
  ProductCreatePayload,
  ProductUpdatePayload,
} from '../../types/api';
import { ProductFormModal } from './ProductFormModal';

export function VendorProductsView() {
  const { token } = useAuth();
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Separate Modal Entry Form state
  const [modalOpen, setModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState<'create' | 'edit'>('create');
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<Product | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    setError(null);
    try {
      setProducts(await fetchProducts(token));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load products.');
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  const flashNotice = (msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice(null), 4000);
  };

  const openCreateModal = () => {
    setModalMode('create');
    setEditingProduct(null);
    setModalOpen(true);
  };

  const openEditModal = (p: Product) => {
    setModalMode('edit');
    setEditingProduct(p);
    setModalOpen(true);
  };

  const handleCreate = async (payload: ProductCreatePayload) => {
    if (!token) return;
    const created = await createProduct(token, payload);
    await load();
    void triggerRagReindex();
    flashNotice(
      `Published "${created.name}" (${formatINR(created.price)}) to storefront & synced AI search.`
    );
  };

  const handleUpdate = async (
    productId: number,
    payload: ProductUpdatePayload
  ) => {
    if (!token) return;
    const updated = await updateProduct(token, productId, payload);
    await load();
    void triggerRagReindex();
    flashNotice(
      `Updated "${updated.name}" (${formatINR(updated.price)}) & refreshed AI search.`
    );
  };

  const handleDelete = async () => {
    if (!token || !confirmDelete) return;
    setDeleting(true);
    setError(null);
    const target = confirmDelete;
    try {
      await deleteProduct(token, target.id);
      setConfirmDelete(null);
      await load();
      void triggerRagReindex();
      flashNotice(`Deleted "${target.name}" (${target.sku}) and synced AI search.`);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Unable to delete product.'
      );
      setConfirmDelete(null);
    } finally {
      setDeleting(false);
    }
  };

  const suggestedSku = `HK-KIT-${String(products.length + 1).padStart(3, '0')}`;

  return (
    <div className="space-y-6">
      {/* Clean Header + Dedicated Separate Entry Button */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            Products &amp; Inventory
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            Manage catalog photos, MRP, discounts, and stock — or let your Store
            AI Assistant propose updates with HITL approval.
          </p>
        </div>
        <button
          type="button"
          onClick={openCreateModal}
          className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-bold text-white shadow-xs transition hover:bg-indigo-700"
        >
          <Plus className="h-4 w-4" />
          <span>Add New Product</span>
        </button>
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

      {/* Catalog List */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-sm font-bold text-slate-900">
            Store Catalog ({products.length})
          </h2>
          <span className="text-xs text-slate-400">
            All prices displayed in INR (₹)
          </span>
        </div>

        {loading ? (
          <div className="flex justify-center py-12 text-slate-400">
            <Loader2 className="h-5 w-5 animate-spin text-indigo-600" />
          </div>
        ) : products.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 py-14 text-center">
            <Package className="mx-auto h-9 w-9 text-slate-300" />
            <p className="mt-2.5 text-sm font-semibold text-slate-700">
              No products in this store yet
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Click “Add New Product” above to publish your first item with photo,
              MRP, and discount.
            </p>
            <button
              type="button"
              onClick={openCreateModal}
              className="mt-4 inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add First Product</span>
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            {products.map((p) => {
              const mrpNum = p.mrp ? Number(p.mrp) : 0;
              const priceNum = Number(p.price);
              const showDiscount = mrpNum > priceNum && p.discount_percent > 0;

              return (
                <div
                  key={p.id}
                  className="flex flex-col gap-4 rounded-xl border border-slate-200 bg-slate-50/50 p-3.5 transition hover:border-indigo-200 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex min-w-0 flex-1 items-start gap-3.5">
                    {/* Thumbnail */}
                    <div className="relative h-16 w-16 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-white">
                      {p.image_url ? (
                        <img
                          src={resolveImageUrl(p.image_url) || undefined}
                          alt={p.name}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="flex h-full items-center justify-center text-slate-300">
                          <ImageIcon className="h-5 w-5" />
                        </div>
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded bg-slate-200/70 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-slate-700">
                          {p.sku}
                        </span>
                        <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700">
                          {p.category}
                        </span>
                        {showDiscount && (
                          <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold text-rose-700">
                            {p.discount_percent}% OFF
                          </span>
                        )}
                      </div>
                      <p className="mt-1 truncate text-sm font-bold text-slate-900">
                        {p.name}
                      </p>
                      <p className="mt-0.5 line-clamp-2 text-xs text-slate-600">
                        {p.description}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-4 sm:justify-end">
                    <div className="text-left sm:text-right">
                      <div className="flex items-baseline gap-1.5 sm:justify-end">
                        <span className="font-mono text-base font-extrabold text-slate-900">
                          {formatINR(p.price)}
                        </span>
                        {showDiscount && (
                          <span className="font-mono text-xs text-slate-400 line-through">
                            {formatINR(p.mrp)}
                          </span>
                        )}
                      </div>
                      <p
                        className={`text-[11px] font-semibold ${
                          p.stock_quantity <= 5
                            ? 'text-amber-600'
                            : 'text-emerald-600'
                        }`}
                      >
                        {p.stock_quantity} in stock
                      </p>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <a
                        href={`/product/${p.public_id}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="Preview on Storefront"
                        className="inline-flex items-center justify-center rounded-lg border border-slate-200 bg-white p-2 text-slate-500 transition hover:border-indigo-300 hover:text-indigo-700"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                      <button
                        type="button"
                        onClick={() => openEditModal(p)}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:border-indigo-300 hover:text-indigo-700"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                        <span>Edit</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDelete(p)}
                        title="Delete Product"
                        className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-rose-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-rose-600 transition hover:bg-rose-50 hover:text-rose-700"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span className="hidden sm:inline">Delete</span>
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Dedicated Modal Form */}
      <ProductFormModal
        open={modalOpen}
        mode={modalMode}
        initialProduct={editingProduct}
        suggestedSku={suggestedSku}
        onClose={() => setModalOpen(false)}
        onCreate={handleCreate}
        onUpdate={handleUpdate}
      />

      {/* Delete Product Confirmation Modal */}
      {confirmDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-slate-900/45 backdrop-blur-xs"
            onClick={() => !deleting && setConfirmDelete(null)}
          />
          <div className="relative z-10 w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-rose-100 text-rose-600">
                <Trash2 className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-bold text-slate-900">
                  Delete this product?
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">
                  This permanently removes the product from your storefront and AI
                  search index. Historical orders remain intact.
                </p>

                <div className="mt-3 flex items-center gap-3 rounded-xl border border-slate-200 bg-slate-50 p-2.5">
                  <div className="h-12 w-12 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-white">
                    {confirmDelete.image_url ? (
                      <img
                        src={resolveImageUrl(confirmDelete.image_url) || undefined}
                        alt={confirmDelete.name}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full items-center justify-center text-slate-300">
                        <ImageIcon className="h-4 w-4" />
                      </div>
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <span className="rounded bg-slate-200/80 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-700">
                      {confirmDelete.sku}
                    </span>
                    <p className="mt-0.5 truncate text-xs font-bold text-slate-900">
                      {confirmDelete.name}
                    </p>
                    <p className="font-mono text-[11px] font-semibold text-slate-600">
                      {formatINR(confirmDelete.price)} • {confirmDelete.stock_quantity} in stock
                    </p>
                  </div>
                </div>
              </div>
            </div>

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setConfirmDelete(null)}
                className="cursor-pointer rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleDelete}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-2 text-xs font-bold text-white shadow-xs hover:bg-rose-700 disabled:opacity-50"
              >
                {deleting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" />
                )}
                <span>Delete Product</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
