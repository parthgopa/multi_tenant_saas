import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  CheckCircle2,
  Image as ImageIcon,
  Loader2,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { ApiError, uploadProductImage } from '../../lib/api';
import { formatINR, resolveImageUrl } from '../../lib/format';
import type {
  Product,
  ProductCreatePayload,
  ProductUpdatePayload,
} from '../../types/api';

const CATEGORIES = [
  'Cookware',
  'Small Appliances',
  'Coffee & Tea',
  'Cutlery & Prep',
  'Dining & Serveware',
  'Storage & Org',
  'Bakeware',
  'Home & Kitchen',
];

interface Props {
  open: boolean;
  mode: 'create' | 'edit';
  initialProduct?: Product | null;
  suggestedSku?: string;
  onClose: () => void;
  onCreate: (payload: ProductCreatePayload) => Promise<void>;
  onUpdate: (productId: number, payload: ProductUpdatePayload) => Promise<void>;
}

export function ProductFormModal({
  open,
  mode,
  initialProduct,
  suggestedSku = 'HK-KIT-011',
  onClose,
  onCreate,
  onUpdate,
}: Props) {
  const { token } = useAuth();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [name, setName] = useState('');
  const [sku, setSku] = useState(suggestedSku);
  const [category, setCategory] = useState('Cookware');
  const [imageUrl, setImageUrl] = useState<string>('');
  const [localPreview, setLocalPreview] = useState<string | null>(null);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [uploadedName, setUploadedName] = useState<string | null>(null);
  const [mrp, setMrp] = useState('2499');
  const [discountPercent, setDiscountPercent] = useState('20');
  const [price, setPrice] = useState('1999');
  const [stock, setStock] = useState('25');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setFormError(null);
    setLocalPreview(null);
    setUploadedName(null);
    setUploadingImage(false);

    if (mode === 'edit' && initialProduct) {
      const pPrice = Number(initialProduct.price);
      const pMrp = initialProduct.mrp ? Number(initialProduct.mrp) : pPrice;
      const pDisc =
        initialProduct.discount_percent ??
        (pMrp > pPrice ? Math.round(((pMrp - pPrice) / pMrp) * 100) : 0);

      setName(initialProduct.name);
      setSku(initialProduct.sku);
      setCategory(initialProduct.category || 'Cookware');
      setImageUrl(initialProduct.image_url || '');
      setMrp(String(Math.round(pMrp)));
      setDiscountPercent(String(pDisc));
      setPrice(String(Math.round(pPrice)));
      setStock(String(initialProduct.stock_quantity));
      setDescription(initialProduct.description);
    } else {
      setName('');
      setSku(suggestedSku);
      setCategory('Cookware');
      setImageUrl('');
      setMrp('2499');
      setDiscountPercent('20');
      setPrice('1999');
      setStock('25');
      setDescription('');
    }
  }, [open, mode, initialProduct, suggestedSku]);

  if (!open) return null;

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !token) return;

    if (!file.type.startsWith('image/')) {
      setFormError('Please select a valid image file (JPG, PNG, or WebP).');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setFormError('Image must be smaller than 5 MB.');
      return;
    }

    setFormError(null);
    setLocalPreview(URL.createObjectURL(file));
    setUploadingImage(true);
    try {
      const uploaded = await uploadProductImage(token, file);
      setImageUrl(uploaded.image_url);
      setUploadedName(uploaded.filename);
    } catch (err) {
      setFormError(
        err instanceof ApiError ? err.message : 'Failed to upload image to database.'
      );
      setLocalPreview(null);
    } finally {
      setUploadingImage(false);
    }
  };

  const handleMrpChange = (val: string) => {
    setMrp(val);
    const m = Number(val);
    const d = Math.min(95, Math.max(0, Number(discountPercent) || 0));
    if (m > 0) {
      setPrice(String(Math.max(1, Math.round(m * (1 - d / 100)))));
    }
  };

  const handleDiscountChange = (val: string) => {
    setDiscountPercent(val);
    const m = Number(mrp);
    const d = Math.min(95, Math.max(0, Number(val) || 0));
    if (m > 0) {
      setPrice(String(Math.max(1, Math.round(m * (1 - d / 100)))));
    }
  };

  const handlePriceChange = (val: string) => {
    setPrice(val);
    const p = Number(val);
    const m = Number(mrp);
    if (p > 0 && m > 0) {
      if (p >= m) {
        setMrp(String(Math.round(p)));
        setDiscountPercent('0');
      } else {
        setDiscountPercent(String(Math.round(((m - p) / m) * 100)));
      }
    }
  };

  const numericMrp = Number(mrp) || 0;
  const numericPrice = Number(price) || 0;
  const numericDiscount = Math.min(
    95,
    Math.max(0, Math.round(Number(discountPercent) || 0))
  );

  const previewSrc = localPreview || resolveImageUrl(imageUrl);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (uploadingImage) {
      setFormError('Please wait for the image upload to finish.');
      return;
    }
    if (name.trim().length < 2) {
      setFormError('Please enter a product name.');
      return;
    }
    if (numericPrice <= 0) {
      setFormError('Display price must be greater than ₹0.');
      return;
    }
    if (description.trim().length < 5) {
      setFormError('Please enter a short product description (at least 5 characters).');
      return;
    }

    const effectiveMrp = numericMrp >= numericPrice ? numericMrp : numericPrice;
    const effectiveDiscount =
      effectiveMrp > numericPrice
        ? Math.round(((effectiveMrp - numericPrice) / effectiveMrp) * 100)
        : 0;

    setSubmitting(true);
    try {
      if (mode === 'create') {
        await onCreate({
          sku: sku.trim().toUpperCase(),
          name: name.trim(),
          category: category.trim(),
          image_url: imageUrl.trim() || null,
          mrp: effectiveMrp,
          discount_percent: effectiveDiscount,
          price: numericPrice,
          stock_quantity: Math.max(0, Math.round(Number(stock) || 0)),
          description: description.trim(),
        });
      } else if (initialProduct) {
        await onUpdate(initialProduct.id, {
          name: name.trim(),
          category: category.trim(),
          image_url: imageUrl.trim() || null,
          mrp: effectiveMrp,
          discount_percent: effectiveDiscount,
          price: numericPrice,
          stock_quantity: Math.max(0, Math.round(Number(stock) || 0)),
          description: description.trim(),
        });
      }
      onClose();
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'Unable to save product.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs"
        onClick={() => !submitting && !uploadingImage && onClose()}
      />

      <div className="relative z-10 max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-slate-200 bg-white px-6 py-4">
          <div>
            <h2 className="text-lg font-bold text-slate-900">
              {mode === 'create' ? 'Add New Product' : `Edit Product · ${sku}`}
            </h2>
            <p className="text-xs text-slate-500">
              Product photo is saved directly in PostgreSQL so it persists across
              deployments.
            </p>
          </div>
          <button
            type="button"
            disabled={submitting || uploadingImage}
            onClick={onClose}
            className="cursor-pointer rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-5 p-6">
          {formError && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-800">
              {formError}
            </div>
          )}

          {/* Product Image Upload & Core Details */}
          <div className="grid gap-5 sm:grid-cols-12">
            <div className="sm:col-span-5">
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                Product Photo
              </label>

              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,image/gif"
                onChange={handleFileChange}
                className="hidden"
              />

              <div
                onClick={() => !uploadingImage && fileInputRef.current?.click()}
                className="group relative flex aspect-square cursor-pointer flex-col items-center justify-center overflow-hidden rounded-xl border-2 border-dashed border-slate-300 bg-slate-50 transition hover:border-indigo-400 hover:bg-indigo-50/30"
              >
                {previewSrc ? (
                  <>
                    <img
                      src={previewSrc}
                      alt={name || 'Product preview'}
                      className="h-full w-full object-cover"
                    />
                    <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-900/50 opacity-0 transition group-hover:opacity-100">
                      <Upload className="h-6 w-6 text-white" />
                      <span className="mt-1 text-xs font-bold text-white">
                        Change Photo
                      </span>
                    </div>
                  </>
                ) : (
                  <div className="px-4 text-center">
                    <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-indigo-50 text-indigo-600">
                      <ImageIcon className="h-5 w-5" />
                    </div>
                    <p className="mt-2.5 text-xs font-bold text-slate-800">
                      Click to upload photo
                    </p>
                    <p className="mt-0.5 text-[11px] text-slate-500">
                      JPG, PNG, or WebP (max 5 MB)
                    </p>
                  </div>
                )}

                {uploadingImage && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center bg-white/85 backdrop-blur-xs">
                    <Loader2 className="h-6 w-6 animate-spin text-indigo-600" />
                    <span className="mt-1.5 text-xs font-semibold text-indigo-700">
                      Saving to database...
                    </span>
                  </div>
                )}

                {numericDiscount > 0 && previewSrc && !uploadingImage && (
                  <span className="absolute top-2 left-2 rounded-md bg-rose-600 px-2 py-0.5 text-[10px] font-bold text-white shadow-xs">
                    {numericDiscount}% OFF
                  </span>
                )}
              </div>

              <div className="mt-2 flex items-center justify-between gap-2">
                <button
                  type="button"
                  disabled={uploadingImage}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:border-indigo-300 hover:text-indigo-700"
                >
                  <Upload className="h-3 w-3" />
                  <span>{previewSrc ? 'Upload New Image' : 'Browse File'}</span>
                </button>
                {uploadedName && (
                  <span className="inline-flex items-center gap-1 truncate text-[10px] font-semibold text-emerald-700">
                    <CheckCircle2 className="h-3 w-3 shrink-0" />
                    <span className="truncate">Saved in DB</span>
                  </span>
                )}
              </div>
            </div>

            <div className="space-y-3.5 sm:col-span-7">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Product Name
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Tri-Ply Stainless Steel Kadhai 24cm"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    Category
                  </label>
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none"
                  >
                    {CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    SKU Code
                  </label>
                  <input
                    type="text"
                    required
                    disabled={mode === 'edit'}
                    value={sku}
                    onChange={(e) => setSku(e.target.value)}
                    placeholder="HK-CKW-011"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm uppercase text-slate-900 focus:border-indigo-500 focus:outline-none disabled:bg-slate-100 disabled:text-slate-500"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Product Highlights &amp; Description
                </label>
                <textarea
                  rows={4}
                  required
                  minLength={5}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Key materials, dimensions, induction compatibility, care instructions..."
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none"
                />
              </div>
            </div>
          </div>

          {/* Pricing Block: MRP, Discount %, Display Price, Stock */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
                Pricing &amp; Inventory (INR ₹)
              </span>
              <div className="flex items-baseline gap-2 text-xs">
                <span className="text-slate-500">Storefront Price:</span>
                <span className="text-base font-extrabold text-slate-900">
                  {formatINR(numericPrice)}
                </span>
                {numericMrp > numericPrice && (
                  <>
                    <span className="text-slate-400 line-through">
                      {formatINR(numericMrp)}
                    </span>
                    <span className="font-bold text-emerald-700">
                      Save {numericDiscount}%
                    </span>
                  </>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                  MRP (₹)
                </label>
                <input
                  type="number"
                  min="1"
                  step="1"
                  required
                  value={mrp}
                  onChange={(e) => handleMrpChange(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm font-semibold text-slate-900 focus:border-indigo-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                  Discount (%)
                </label>
                <input
                  type="number"
                  min="0"
                  max="95"
                  step="1"
                  value={discountPercent}
                  onChange={(e) => handleDiscountChange(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm font-semibold text-emerald-700 focus:border-indigo-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                  Display Price (₹)
                </label>
                <input
                  type="number"
                  min="1"
                  step="1"
                  required
                  value={price}
                  onChange={(e) => handlePriceChange(e.target.value)}
                  className="w-full rounded-lg border border-indigo-300 bg-white px-3 py-2 font-mono text-sm font-bold text-indigo-700 focus:border-indigo-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                  Stock Units
                </label>
                <input
                  type="number"
                  min="0"
                  step="1"
                  required
                  value={stock}
                  onChange={(e) => setStock(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm font-semibold text-slate-900 focus:border-indigo-500 focus:outline-none"
                />
              </div>
            </div>
          </div>

          {/* Footer Actions */}
          <div className="flex items-center justify-between border-t border-slate-100 pt-4">
            <span className="inline-flex items-center gap-1.5 text-[11px] text-slate-500">
              <Sparkles className="h-3.5 w-3.5 text-indigo-500" />
              Auto-indexed into pgvector Hybrid Search
            </span>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                disabled={submitting || uploadingImage}
                onClick={onClose}
                className="cursor-pointer rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting || uploadingImage}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-indigo-600 px-5 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-700 disabled:opacity-50"
              >
                {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>
                  {mode === 'create' ? 'Publish Product' : 'Save Changes'}
                </span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
