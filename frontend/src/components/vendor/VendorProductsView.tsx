import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  Pencil,
  Plus,
  Save,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  ApiError,
  createProduct,
  fetchProducts,
  triggerRagReindex,
  updateProduct,
} from '../../lib/api';
import type { Product } from '../../types/api';

interface EditDraft {
  name: string;
  description: string;
  category: string;
  price: string;
  stock_quantity: string;
}

export function VendorProductsView() {
  const { token } = useAuth();
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Add form
  const [sku, setSku] = useState('');
  const [name, setName] = useState('');
  const [category, setCategory] = useState('General');
  const [price, setPrice] = useState('79.00');
  const [stock, setStock] = useState('15');
  const [description, setDescription] = useState('');
  const [creating, setCreating] = useState(false);

  // Full inline edit state (name, description, price, category, stock)
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState<EditDraft | null>(null);
  const [savingId, setSavingId] = useState<number | null>(null);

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
    setTimeout(() => setNotice(null), 3500);
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setCreating(true);
    setError(null);
    try {
      const created = await createProduct(token, {
        sku: sku.trim().toUpperCase(),
        name: name.trim(),
        category: category.trim(),
        price: Number(price),
        stock_quantity: Number(stock),
        description: description.trim(),
      });
      setSku('');
      setName('');
      setDescription('');
      await load();
      void triggerRagReindex();
      flashNotice(`Added "${created.name}" to your live storefront catalog.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to add product.');
    } finally {
      setCreating(false);
    }
  };

  const startEdit = (p: Product) => {
    setEditingId(p.id);
    setEditDraft({
      name: p.name,
      description: p.description,
      category: p.category,
      price: String(Number(p.price)),
      stock_quantity: String(p.stock_quantity),
    });
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditDraft(null);
  };

  const handleSaveEdit = async (productId: number) => {
    if (!token || !editDraft) return;
    setSavingId(productId);
    setError(null);
    try {
      const updated = await updateProduct(token, productId, {
        name: editDraft.name.trim(),
        description: editDraft.description.trim(),
        category: editDraft.category.trim(),
        price: Number(editDraft.price),
        stock_quantity: Number(editDraft.stock_quantity),
      });
      cancelEdit();
      await load();
      void triggerRagReindex();
      flashNotice(`Updated "${updated.name}" ($${Number(updated.price).toFixed(2)}).`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to update product.');
    } finally {
      setSavingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Products &amp; Inventory</h1>
        <p className="mt-1 text-sm text-slate-500">
          Add new items or edit product name, description, price, and stock
          directly — or ask your Store AI Assistant to update them with approval.
        </p>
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

      {/* Add Product Form */}
      <form
        onSubmit={handleCreate}
        className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs"
      >
        <h2 className="text-sm font-bold text-slate-900">Add New Product</h2>
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <input
            type="text"
            required
            placeholder="SKU (e.g. APX-CAM-01)"
            value={sku}
            onChange={(e) => setSku(e.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs focus:border-indigo-500 focus:outline-none"
          />
          <input
            type="text"
            required
            placeholder="Product Name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-indigo-500 focus:outline-none"
          />
          <input
            type="text"
            required
            placeholder="Category"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-indigo-500 focus:outline-none"
          />
          <input
            type="number"
            step="0.01"
            min="0.01"
            required
            placeholder="Price (USD)"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-indigo-500 focus:outline-none"
          />
          <input
            type="number"
            min="0"
            required
            placeholder="Stock Qty"
            value={stock}
            onChange={(e) => setStock(e.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-indigo-500 focus:outline-none"
          />
          <input
            type="text"
            required
            minLength={5}
            placeholder="Product description and key highlights..."
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-indigo-500 focus:outline-none sm:col-span-2 lg:col-span-4"
          />
          <button
            type="submit"
            disabled={creating}
            className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-indigo-700 disabled:opacity-50"
          >
            {creating ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Plus className="h-4 w-4" />
            )}
            <span>Publish Product</span>
          </button>
        </div>
      </form>

      {/* Catalog List with Inline Full Edit */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
        <h2 className="mb-4 text-sm font-bold text-slate-900">
          Store Catalog ({products.length})
        </h2>

        {loading ? (
          <div className="flex justify-center py-10 text-slate-400">
            <Loader2 className="h-5 w-5 animate-spin text-indigo-600" />
          </div>
        ) : (
          <div className="space-y-3">
            {products.map((p) => {
              const isEditing = editingId === p.id && editDraft !== null;

              if (isEditing && editDraft) {
                return (
                  <div
                    key={p.id}
                    className="rounded-xl border border-indigo-300 bg-indigo-50/40 p-4"
                  >
                    <div className="mb-3 flex items-center justify-between">
                      <span className="font-mono text-xs font-bold text-indigo-700">
                        Editing #{p.id} · {p.sku}
                      </span>
                      <button
                        type="button"
                        onClick={cancelEdit}
                        className="cursor-pointer rounded p-1 text-slate-500 hover:bg-white"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                      <div className="sm:col-span-2">
                        <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                          Product Name
                        </label>
                        <input
                          type="text"
                          value={editDraft.name}
                          onChange={(e) =>
                            setEditDraft({ ...editDraft, name: e.target.value })
                          }
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs focus:border-indigo-500 focus:outline-none"
                        />
                      </div>

                      <div>
                        <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                          Price (USD)
                        </label>
                        <input
                          type="number"
                          step="0.01"
                          min="0.01"
                          value={editDraft.price}
                          onChange={(e) =>
                            setEditDraft({ ...editDraft, price: e.target.value })
                          }
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs focus:border-indigo-500 focus:outline-none"
                        />
                      </div>

                      <div>
                        <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                          Stock Qty
                        </label>
                        <input
                          type="number"
                          min="0"
                          value={editDraft.stock_quantity}
                          onChange={(e) =>
                            setEditDraft({
                              ...editDraft,
                              stock_quantity: e.target.value,
                            })
                          }
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs focus:border-indigo-500 focus:outline-none"
                        />
                      </div>

                      <div className="sm:col-span-2 lg:col-span-3">
                        <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                          Description
                        </label>
                        <textarea
                          rows={2}
                          value={editDraft.description}
                          onChange={(e) =>
                            setEditDraft({
                              ...editDraft,
                              description: e.target.value,
                            })
                          }
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs focus:border-indigo-500 focus:outline-none"
                        />
                      </div>

                      <div>
                        <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                          Category
                        </label>
                        <input
                          type="text"
                          value={editDraft.category}
                          onChange={(e) =>
                            setEditDraft({
                              ...editDraft,
                              category: e.target.value,
                            })
                          }
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs focus:border-indigo-500 focus:outline-none"
                        />
                      </div>
                    </div>

                    <div className="mt-3 flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={cancelEdit}
                        className="cursor-pointer rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={savingId === p.id}
                        onClick={() => handleSaveEdit(p.id)}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                      >
                        {savingId === p.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Save className="h-3.5 w-3.5" />
                        )}
                        <span>Save Changes</span>
                      </button>
                    </div>
                  </div>
                );
              }

              return (
                <div
                  key={p.id}
                  className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[11px] font-semibold text-slate-500">
                        #{p.id} · {p.sku}
                      </span>
                      <span className="rounded bg-slate-200/70 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700">
                        {p.category}
                      </span>
                    </div>
                    <p className="mt-1 text-sm font-bold text-slate-900">
                      {p.name}
                    </p>
                    <p className="mt-0.5 text-xs text-slate-600">
                      {p.description}
                    </p>
                  </div>

                  <div className="flex items-center gap-4">
                    <div className="text-right">
                      <p className="font-mono text-sm font-bold text-slate-900">
                        ${Number(p.price).toFixed(2)}
                      </p>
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
                    <button
                      type="button"
                      onClick={() => startEdit(p)}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:border-indigo-300 hover:text-indigo-700"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      <span>Edit</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
