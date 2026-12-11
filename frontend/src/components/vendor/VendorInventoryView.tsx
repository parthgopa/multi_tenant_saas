import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Boxes,
  Building2,
  CheckCircle2,
  ClipboardList,
  Clock,
  Image as ImageIcon,
  IndianRupee,
  Loader2,
  Mail,
  MapPin,
  PackageCheck,
  Phone,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Truck,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  ApiError,
  cancelPurchaseOrder,
  createPurchaseOrder,
  createSupplier,
  fetchInventoryHealth,
  fetchPurchaseOrders,
  fetchSuppliers,
  receivePurchaseOrder,
  triggerRagReindex,
  updateInventorySettings,
} from '../../lib/api';
import { formatINR, resolveImageUrl } from '../../lib/format';
import type {
  InventoryHealthItem,
  InventoryHealthSummary,
  PurchaseOrderItem,
  SupplierItem,
} from '../../types/api';

interface Props {
  onAskAi?: (prompt: string) => void;
}

type InventoryTab = 'health' | 'pos' | 'suppliers';
type HealthFilter = 'all' | 'needs_reorder' | 'critical' | 'healthy';
type PoFilter = 'all' | 'ordered' | 'received' | 'cancelled';

const STATUS_PILL: Record<string, { label: string; cls: string }> = {
  out_of_stock: {
    label: 'Out of Stock',
    cls: 'border-rose-300 bg-rose-100 text-rose-800',
  },
  critical: {
    label: 'Critical',
    cls: 'border-rose-200 bg-rose-50 text-rose-700',
  },
  low: {
    label: 'Low Stock',
    cls: 'border-amber-200 bg-amber-50 text-amber-800',
  },
  healthy: {
    label: 'Healthy',
    cls: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  },
};

const PO_STATUS_PILL: Record<string, { label: string; cls: string }> = {
  ordered: {
    label: 'In Transit',
    cls: 'border-sky-200 bg-sky-50 text-sky-700',
  },
  received: {
    label: 'Received',
    cls: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  },
  cancelled: {
    label: 'Cancelled',
    cls: 'border-slate-200 bg-slate-100 text-slate-600',
  },
};

export function VendorInventoryView({ onAskAi }: Props) {
  const { token } = useAuth();

  const [tab, setTab] = useState<InventoryTab>('health');
  const [health, setHealth] = useState<InventoryHealthSummary | null>(null);
  const [suppliers, setSuppliers] = useState<SupplierItem[]>([]);
  const [pos, setPos] = useState<PurchaseOrderItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [healthFilter, setHealthFilter] = useState<HealthFilter>('all');
  const [poFilter, setPoFilter] = useState<PoFilter>('all');
  const [search, setSearch] = useState('');

  // Settings Modal
  const [settingsItem, setSettingsItem] = useState<InventoryHealthItem | null>(null);
  const [editReorderPt, setEditReorderPt] = useState('10');
  const [editCostPrice, setEditCostPrice] = useState('');
  const [editSupplierId, setEditSupplierId] = useState<string>('');
  const [savingSettings, setSavingSettings] = useState(false);

  // Create PO Modal
  const [poModalOpen, setPoModalOpen] = useState(false);
  const [poProductId, setPoProductId] = useState<string>('');
  const [poSupplierId, setPoSupplierId] = useState<string>('');
  const [poQuantity, setPoQuantity] = useState<string>('20');
  const [poUnitCost, setPoUnitCost] = useState<string>('');
  const [poNotes, setPoNotes] = useState<string>('');
  const [savingPo, setSavingPo] = useState(false);

  // Receive PO Confirmation Modal
  const [receiveTarget, setReceiveTarget] = useState<PurchaseOrderItem | null>(null);
  const [receiving, setReceiving] = useState(false);
  const [cancellingId, setCancellingId] = useState<number | null>(null);

  // Add Supplier Modal
  const [supModalOpen, setSupModalOpen] = useState(false);
  const [supName, setSupName] = useState('');
  const [supContact, setSupContact] = useState('');
  const [supEmail, setSupEmail] = useState('');
  const [supPhone, setSupPhone] = useState('');
  const [supCity, setSupCity] = useState('');
  const [supLeadDays, setSupLeadDays] = useState('4');
  const [supMoq, setSupMoq] = useState('10');
  const [supTerms, setSupTerms] = useState('Net 15');
  const [supNotes, setSupNotes] = useState('');
  const [savingSup, setSavingSup] = useState(false);

  const loadAll = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    setError(null);
    try {
      const [h, s, p] = await Promise.all([
        fetchInventoryHealth(token),
        fetchSuppliers(token),
        fetchPurchaseOrders(token),
      ]);
      setHealth(h);
      setSuppliers(s);
      setPos(p);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Unable to load inventory, suppliers, and purchase orders.'
      );
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const filteredItems = useMemo(() => {
    if (!health) return [];
    const q = search.trim().toLowerCase();
    return health.items.filter((item) => {
      if (healthFilter === 'needs_reorder' && item.stock_status === 'healthy') {
        return false;
      }
      if (
        healthFilter === 'critical' &&
        item.stock_status !== 'critical' &&
        item.stock_status !== 'out_of_stock'
      ) {
        return false;
      }
      if (healthFilter === 'healthy' && item.stock_status !== 'healthy') {
        return false;
      }
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.sku.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q) ||
        (item.preferred_supplier_name || '').toLowerCase().includes(q)
      );
    });
  }, [health, healthFilter, search]);

  const filteredPos = useMemo(() => {
    if (poFilter === 'all') return pos;
    return pos.filter((p) => p.status === poFilter);
  }, [pos, poFilter]);

  const openSettings = (item: InventoryHealthItem) => {
    setSettingsItem(item);
    setEditReorderPt(String(item.reorder_point));
    setEditCostPrice(String(Number(item.cost_price)));
    setEditSupplierId(item.preferred_supplier_id ? String(item.preferred_supplier_id) : '');
  };

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    if (!token || !settingsItem) return;
    setSavingSettings(true);
    setError(null);
    try {
      await updateInventorySettings(token, settingsItem.product_id, {
        reorder_point: Math.max(0, Number(editReorderPt) || 0),
        cost_price: Number(editCostPrice) > 0 ? Number(editCostPrice) : undefined,
        preferred_supplier_id: editSupplierId ? Number(editSupplierId) : undefined,
      });
      setSettingsItem(null);
      await loadAll();
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Unable to save inventory settings.'
      );
    } finally {
      setSavingSettings(false);
    }
  };

  const openCreatePo = (prefill?: InventoryHealthItem) => {
    const target = prefill || health?.items[0];
    setPoProductId(target ? String(target.product_id) : '');
    setPoSupplierId(
      target?.preferred_supplier_id
        ? String(target.preferred_supplier_id)
        : suppliers[0]
          ? String(suppliers[0].id)
          : ''
    );
    setPoQuantity(
      String(
        target && target.suggested_reorder_qty > 0
          ? target.suggested_reorder_qty
          : target?.min_order_qty || 15
      )
    );
    setPoUnitCost(target ? String(Number(target.cost_price)) : '');
    setPoNotes('');
    setPoModalOpen(true);
  };

  const handlePoProductChange = (prodIdStr: string) => {
    setPoProductId(prodIdStr);
    const matched = health?.items.find((i) => String(i.product_id) === prodIdStr);
    if (matched) {
      if (matched.preferred_supplier_id) {
        setPoSupplierId(String(matched.preferred_supplier_id));
      }
      setPoUnitCost(String(Number(matched.cost_price)));
      setPoQuantity(
        String(
          matched.suggested_reorder_qty > 0
            ? matched.suggested_reorder_qty
            : matched.min_order_qty
        )
      );
    }
  };

  const handleCreatePo = async (e: FormEvent) => {
    e.preventDefault();
    if (!token || !poProductId) return;
    setSavingPo(true);
    setError(null);
    try {
      await createPurchaseOrder(token, {
        product_id: Number(poProductId),
        quantity: Math.max(1, Number(poQuantity) || 1),
        supplier_id: poSupplierId ? Number(poSupplierId) : undefined,
        unit_cost: Number(poUnitCost) > 0 ? Number(poUnitCost) : undefined,
        notes: poNotes.trim() || undefined,
      });
      setPoModalOpen(false);
      setTab('pos');
      await loadAll();
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Unable to create purchase order.'
      );
    } finally {
      setSavingPo(false);
    }
  };

  const handleConfirmReceive = async () => {
    if (!token || !receiveTarget) return;
    setReceiving(true);
    setError(null);
    try {
      await receivePurchaseOrder(token, receiveTarget.id);
      setReceiveTarget(null);
      await loadAll();
      void triggerRagReindex();
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Unable to mark purchase order received.'
      );
    } finally {
      setReceiving(false);
    }
  };

  const handleCancelPo = async (poId: number) => {
    if (!token) return;
    setCancellingId(poId);
    setError(null);
    try {
      await cancelPurchaseOrder(token, poId);
      await loadAll();
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Unable to cancel purchase order.'
      );
    } finally {
      setCancellingId(null);
    }
  };

  const handleCreateSupplier = async (e: FormEvent) => {
    e.preventDefault();
    if (!token || !supName.trim() || !supContact.trim() || !supEmail.trim()) return;
    setSavingSup(true);
    setError(null);
    try {
      await createSupplier(token, {
        name: supName.trim(),
        contact_name: supContact.trim(),
        email: supEmail.trim(),
        phone: supPhone.trim(),
        city: supCity.trim() || 'India',
        lead_time_days: Math.max(1, Number(supLeadDays) || 5),
        min_order_qty: Math.max(1, Number(supMoq) || 10),
        payment_terms: supTerms.trim() || 'Net 15',
        notes: supNotes.trim() || undefined,
      });
      setSupModalOpen(false);
      setSupName('');
      setSupContact('');
      setSupEmail('');
      setSupPhone('');
      setSupCity('');
      setSupLeadDays('4');
      setSupMoq('10');
      setSupTerms('Net 15');
      setSupNotes('');
      await loadAll();
      void triggerRagReindex();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to add supplier.');
    } finally {
      setSavingSup(false);
    }
  };

  const urgentCount =
    (health?.out_of_stock_count ?? 0) +
    (health?.critical_count ?? 0) +
    (health?.low_count ?? 0);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            Inventory &amp; Restock
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            Monitor stockout risk, wholesale suppliers, and incoming restock Purchase Orders.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadAll()}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 shadow-2xs transition hover:bg-slate-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>

          {onAskAi && (
            <button
              type="button"
              onClick={() =>
                onAskAi(
                  'Analyze my inventory health for stockout risks and create purchase orders for all critical or low-stock products that do not already have incoming stock.'
                )
              }
              className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-bold text-white shadow-xs transition hover:bg-indigo-700"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>Ask AI Co-Pilot to Plan Restock →</span>
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
          <span>{error}</span>
        </div>
      )}

      {/* 4-KPI Inventory Strip */}
      {health && (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Stockout Alerts</span>
              <AlertTriangle
                className={`h-4 w-4 ${urgentCount > 0 ? 'text-rose-600' : 'text-emerald-600'}`}
              />
            </div>
            <p className="mt-2 text-2xl font-extrabold text-slate-900">
              {urgentCount}{' '}
              <span className="text-xs font-semibold text-slate-400">
                / {health.total_skus} SKUs
              </span>
            </p>
            <p className="mt-1 text-xs text-rose-600">
              {health.critical_count + health.out_of_stock_count} critical •{' '}
              {health.low_count} low stock
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Open Purchase Orders</span>
              <Truck className="h-4 w-4 text-sky-600" />
            </div>
            <p className="mt-2 text-2xl font-extrabold text-slate-900">
              {health.open_po_count}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              +{health.open_po_units} units in transit •{' '}
              {formatINR(health.open_po_value)}
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Inventory Valuation</span>
              <Boxes className="h-4 w-4 text-indigo-600" />
            </div>
            <p className="mt-2 text-2xl font-extrabold text-slate-900">
              {formatINR(health.total_inventory_cost_value)}
            </p>
            <p className="mt-1 text-xs text-emerald-700">
              Retail value: {formatINR(health.total_inventory_retail_value)}
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Est. Restock Budget</span>
              <IndianRupee className="h-4 w-4 text-amber-600" />
            </div>
            <p className="mt-2 text-2xl font-extrabold text-slate-900">
              {formatINR(health.estimated_restock_budget)}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Past PO spend: {formatINR(health.total_received_po_spend)}
            </p>
          </div>
        </div>
      )}

      {/* 3 Clean Sub-Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              {
                id: 'health',
                label: 'Stock Health & Reorder',
                icon: Boxes,
                badge: urgentCount > 0 ? urgentCount : undefined,
              },
              {
                id: 'pos',
                label: 'Purchase Orders',
                icon: ClipboardList,
                badge: health?.open_po_count || undefined,
              },
              {
                id: 'suppliers',
                label: 'Suppliers',
                icon: Building2,
                badge: suppliers.length || undefined,
              },
            ] as Array<{
              id: InventoryTab;
              label: string;
              icon: typeof Boxes;
              badge?: number;
            }>
          ).map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`inline-flex cursor-pointer items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold transition ${
                  active
                    ? 'bg-slate-900 text-white shadow-2xs'
                    : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{t.label}</span>
                {t.badge !== undefined && (
                  <span
                    className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] ${
                      active
                        ? 'bg-white/20 text-white'
                        : 'bg-slate-100 text-slate-700'
                    }`}
                  >
                    {t.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          {tab === 'pos' && (
            <>
              {onAskAi && (health?.open_po_count ?? 0) > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    onAskAi(
                      'Check all my open in-transit purchase orders and prepare to mark them as received so our storefront stock updates.'
                    )
                  }
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-bold text-indigo-700 hover:bg-indigo-100"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>AI Receive Pending POs</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => openCreatePo()}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-indigo-700"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>New Purchase Order</span>
              </button>
            </>
          )}
          {tab === 'suppliers' && (
            <button
              type="button"
              onClick={() => setSupModalOpen(true)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-indigo-700"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add Supplier</span>
            </button>
          )}
        </div>
      </div>

      {loading && !health ? (
        <div className="flex items-center justify-center py-20 text-sm text-slate-500">
          <Loader2 className="mr-2 h-5 w-5 animate-spin text-indigo-600" />
          Analyzing live stock levels and supplier lead times...
        </div>
      ) : (
        <>
          {/* TAB 1: STOCK HEALTH & REORDER */}
          {tab === 'health' && health && (
            <div className="space-y-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      { id: 'all', label: `All SKUs (${health.total_skus})` },
                      { id: 'needs_reorder', label: `Needs Reorder (${urgentCount})` },
                      {
                        id: 'critical',
                        label: `Critical (${health.critical_count + health.out_of_stock_count})`,
                      },
                      { id: 'healthy', label: `Healthy (${health.healthy_count})` },
                    ] as Array<{ id: HealthFilter; label: string }>
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setHealthFilter(f.id)}
                      className={`cursor-pointer rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                        healthFilter === f.id
                          ? 'bg-indigo-600 text-white'
                          : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>

                <div className="relative w-full sm:w-64">
                  <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search SKU, product, supplier..."
                    className="w-full rounded-xl border border-slate-200 bg-white py-1.5 pr-8 pl-8 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
                  />
                  {search && (
                    <button
                      type="button"
                      onClick={() => setSearch('')}
                      className="absolute top-1/2 right-2.5 -translate-y-1/2 cursor-pointer text-slate-400 hover:text-slate-600"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>

              <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-2xs">
                <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                  <thead className="bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    <tr>
                      <th className="px-4 py-3">Product</th>
                      <th className="px-4 py-3">Stock vs. Threshold</th>
                      <th className="px-4 py-3">Risk Status</th>
                      <th className="px-4 py-3">Preferred Supplier</th>
                      <th className="px-4 py-3">Cost &amp; Margin</th>
                      <th className="px-4 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredItems.map((item) => {
                      const pill = STATUS_PILL[item.stock_status] || STATUS_PILL.healthy;
                      const thumb = resolveImageUrl(item.image_url);
                      const fillPct = Math.min(
                        100,
                        Math.round(
                          (item.stock_quantity / Math.max(1, item.reorder_point * 2)) * 100
                        )
                      );
                      return (
                        <tr
                          key={item.product_id}
                          className="transition hover:bg-slate-50/70"
                        >
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-3">
                              <div className="h-11 w-11 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
                                {thumb ? (
                                  <img
                                    src={thumb}
                                    alt={item.name}
                                    className="h-full w-full object-cover"
                                  />
                                ) : (
                                  <div className="flex h-full items-center justify-center text-slate-300">
                                    <ImageIcon className="h-4 w-4" />
                                  </div>
                                )}
                              </div>
                              <div className="min-w-0">
                                <p className="max-w-[220px] truncate font-bold text-slate-900">
                                  {item.name}
                                </p>
                                <p className="font-mono text-[10px] text-slate-500">
                                  {item.sku} • {item.category}
                                </p>
                              </div>
                            </div>
                          </td>

                          <td className="px-4 py-3">
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-sm font-extrabold text-slate-900">
                                {item.stock_quantity}
                              </span>
                              <span className="text-[11px] text-slate-400">
                                / min {item.reorder_point}
                              </span>
                              {item.incoming_po_qty > 0 && (
                                <span className="rounded-full bg-sky-50 px-2 py-0.5 font-mono text-[10px] font-bold text-sky-700">
                                  +{item.incoming_po_qty} in transit
                                </span>
                              )}
                            </div>
                            <div className="mt-1.5 h-1.5 w-32 overflow-hidden rounded-full bg-slate-100">
                              <div
                                className={`h-full rounded-full ${
                                  item.stock_status === 'healthy'
                                    ? 'bg-emerald-500'
                                    : item.stock_status === 'low'
                                      ? 'bg-amber-400'
                                      : 'bg-rose-500'
                                }`}
                                style={{ width: `${fillPct}%` }}
                              />
                            </div>
                          </td>

                          <td className="px-4 py-3">
                            <span
                              className={`inline-flex rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${pill.cls}`}
                            >
                              {pill.label}
                            </span>
                            {item.suggested_reorder_qty > 0 && (
                              <p className="mt-1 text-[10px] font-semibold text-indigo-700">
                                Suggest +{item.suggested_reorder_qty} ({formatINR(item.estimated_restock_cost)})
                              </p>
                            )}
                          </td>

                          <td className="px-4 py-3">
                            <p className="font-semibold text-slate-800">
                              {item.preferred_supplier_name || 'Unassigned'}
                            </p>
                            <p className="text-[10px] text-slate-500">
                              Lead time: {item.lead_time_days}d • MOQ {item.min_order_qty}
                            </p>
                          </td>

                          <td className="px-4 py-3">
                            <p className="font-mono font-bold text-slate-900">
                              {formatINR(item.cost_price)}
                            </p>
                            <p className="text-[10px] font-semibold text-emerald-700">
                              {item.gross_margin_percent}% gross margin
                            </p>
                          </td>

                          <td className="px-4 py-3 text-right">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => openSettings(item)}
                                title="Edit threshold, wholesale cost & supplier"
                                className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-600 hover:bg-slate-50"
                              >
                                <SlidersHorizontal className="h-3 w-3" />
                                <span>Settings</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => openCreatePo(item)}
                                className={`inline-flex cursor-pointer items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-bold transition ${
                                  item.suggested_reorder_qty > 0
                                    ? 'bg-indigo-600 text-white hover:bg-indigo-700'
                                    : 'border border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100'
                                }`}
                              >
                                <Plus className="h-3 w-3" />
                                <span>Restock</span>
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 2: PURCHASE ORDERS */}
          {tab === 'pos' && (
            <div className="space-y-4">
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    { id: 'all', label: `All POs (${pos.length})` },
                    {
                      id: 'ordered',
                      label: `In Transit (${pos.filter((p) => p.status === 'ordered').length})`,
                    },
                    {
                      id: 'received',
                      label: `Received (${pos.filter((p) => p.status === 'received').length})`,
                    },
                    {
                      id: 'cancelled',
                      label: `Cancelled (${pos.filter((p) => p.status === 'cancelled').length})`,
                    },
                  ] as Array<{ id: PoFilter; label: string }>
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setPoFilter(f.id)}
                    className={`cursor-pointer rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                      poFilter === f.id
                        ? 'bg-indigo-600 text-white'
                        : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>

              {filteredPos.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-300 bg-white py-14 text-center">
                  <ClipboardList className="mx-auto h-8 w-8 text-slate-300" />
                  <p className="mt-3 text-sm font-bold text-slate-700">
                    No purchase orders in this view
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    Create one manually or let the AI Co-Pilot plan restocks automatically.
                  </p>
                </div>
              ) : (
                <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-2xs">
                  <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                    <thead className="bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      <tr>
                        <th className="px-4 py-3">PO #</th>
                        <th className="px-4 py-3">Product</th>
                        <th className="px-4 py-3">Supplier</th>
                        <th className="px-4 py-3">Qty &amp; Wholesale Total</th>
                        <th className="px-4 py-3">ETA / Status</th>
                        <th className="px-4 py-3 text-right">Fulfillment</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredPos.map((po) => {
                        const badge =
                          PO_STATUS_PILL[po.status] || PO_STATUS_PILL.ordered;
                        const thumb = resolveImageUrl(po.product_image_url);
                        return (
                          <tr key={po.id} className="hover:bg-slate-50/70">
                            <td className="px-4 py-3">
                              <span className="rounded-md bg-slate-100 px-2 py-1 font-mono text-xs font-extrabold text-slate-800">
                                {po.po_number}
                              </span>
                              <p className="mt-1 text-[10px] text-slate-400">
                                {new Date(po.created_at).toLocaleDateString('en-IN', {
                                  day: 'numeric',
                                  month: 'short',
                                })}
                              </p>
                            </td>

                            <td className="px-4 py-3">
                              <div className="flex items-center gap-2.5">
                                <div className="h-10 w-10 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
                                  {thumb ? (
                                    <img
                                      src={thumb}
                                      alt={po.product_name}
                                      className="h-full w-full object-cover"
                                    />
                                  ) : (
                                    <div className="flex h-full items-center justify-center text-slate-300">
                                      <ImageIcon className="h-4 w-4" />
                                    </div>
                                  )}
                                </div>
                                <div className="min-w-0">
                                  <p className="max-w-[200px] truncate font-bold text-slate-900">
                                    {po.product_name}
                                  </p>
                                  <p className="font-mono text-[10px] text-slate-500">
                                    {po.product_sku}
                                  </p>
                                </div>
                              </div>
                            </td>

                            <td className="px-4 py-3">
                              <p className="font-semibold text-slate-800">
                                {po.supplier_name}
                              </p>
                              {po.notes && (
                                <p className="max-w-[180px] truncate text-[10px] text-slate-500">
                                  {po.notes}
                                </p>
                              )}
                            </td>

                            <td className="px-4 py-3">
                              <p className="font-mono font-extrabold text-slate-900">
                                +{po.quantity} units • {formatINR(po.total_cost)}
                              </p>
                              <p className="text-[10px] text-slate-500">
                                @ {formatINR(po.unit_cost)} / unit
                              </p>
                            </td>

                            <td className="px-4 py-3">
                              <span
                                className={`inline-flex rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${badge.cls}`}
                              >
                                {badge.label}
                              </span>
                              <p className="mt-1 text-[10px] text-slate-500">
                                {po.status === 'received' && po.received_at
                                  ? `Received ${new Date(po.received_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}`
                                  : po.expected_delivery_date
                                    ? `ETA ${new Date(po.expected_delivery_date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}`
                                    : '—'}
                              </p>
                            </td>

                            <td className="px-4 py-3 text-right">
                              {po.status === 'ordered' ? (
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => setReceiveTarget(po)}
                                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-700"
                                  >
                                    <PackageCheck className="h-3.5 w-3.5" />
                                    <span>Mark Received</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={cancellingId === po.id}
                                    onClick={() => void handleCancelPo(po.id)}
                                    className="cursor-pointer rounded-lg border border-slate-200 px-2 py-1.5 text-[11px] font-semibold text-rose-600 hover:bg-rose-50 disabled:opacity-50"
                                  >
                                    {cancellingId === po.id ? '...' : 'Cancel'}
                                  </button>
                                </div>
                              ) : (
                                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-400">
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                  {po.status === 'received' ? 'Stocked' : 'Closed'}
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* TAB 3: SUPPLIERS */}
          {tab === 'suppliers' && (
            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
              {suppliers.map((s) => (
                <div
                  key={s.id}
                  className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-extrabold text-slate-900">
                          {s.name}
                        </h3>
                        <p className="mt-0.5 inline-flex items-center gap-1 text-xs text-slate-500">
                          <MapPin className="h-3 w-3 text-indigo-500" />
                          {s.city}
                        </p>
                      </div>
                      <span className="shrink-0 rounded-full bg-indigo-50 px-2.5 py-0.5 font-mono text-[10px] font-bold text-indigo-700">
                        {s.linked_product_count} SKUs
                      </span>
                    </div>

                    <div className="mt-3 grid grid-cols-3 gap-2 rounded-xl bg-slate-50 p-2.5 text-center">
                      <div>
                        <p className="text-[10px] text-slate-400">Lead Time</p>
                        <p className="mt-0.5 inline-flex items-center gap-1 text-xs font-bold text-slate-800">
                          <Clock className="h-3 w-3 text-indigo-500" />
                          {s.lead_time_days}d
                        </p>
                      </div>
                      <div>
                        <p className="text-[10px] text-slate-400">MOQ</p>
                        <p className="mt-0.5 text-xs font-bold text-slate-800">
                          {s.min_order_qty} units
                        </p>
                      </div>
                      <div>
                        <p className="text-[10px] text-slate-400">Terms</p>
                        <p className="mt-0.5 text-xs font-bold text-slate-800">
                          {s.payment_terms}
                        </p>
                      </div>
                    </div>

                    {s.notes && (
                      <p className="mt-3 text-xs leading-relaxed text-slate-600">
                        {s.notes}
                      </p>
                    )}
                  </div>

                  <div className="mt-4 space-y-1 border-t border-slate-100 pt-3 text-[11px] text-slate-500">
                    <p className="font-semibold text-slate-700">{s.contact_name}</p>
                    <p className="flex items-center gap-1.5">
                      <Mail className="h-3 w-3 text-slate-400" />
                      <span className="truncate">{s.email}</span>
                    </p>
                    {s.phone && (
                      <p className="flex items-center gap-1.5">
                        <Phone className="h-3 w-3 text-slate-400" />
                        <span>{s.phone}</span>
                      </p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {/* MODAL 1: EDIT REORDER SETTINGS */}
      {settingsItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleSaveSettings}
            className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                Inventory Settings
              </h3>
              <button
                type="button"
                onClick={() => setSettingsItem(null)}
                className="cursor-pointer rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mt-1 text-xs text-slate-500">
              {settingsItem.name} ({settingsItem.sku})
            </p>

            <div className="mt-4 space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Reorder Point (Low-Stock Threshold)
                </label>
                <input
                  type="number"
                  min={0}
                  required
                  value={editReorderPt}
                  onChange={(e) => setEditReorderPt(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Wholesale Cost Price (₹)
                </label>
                <input
                  type="number"
                  min={1}
                  step="0.01"
                  required
                  value={editCostPrice}
                  onChange={(e) => setEditCostPrice(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Preferred Supplier
                </label>
                <select
                  value={editSupplierId}
                  onChange={(e) => setEditSupplierId(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none"
                >
                  <option value="">Select supplier...</option>
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.lead_time_days}d lead time)
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setSettingsItem(null)}
                className="cursor-pointer rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingSettings}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                {savingSettings && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>Save Settings</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL 2: CREATE PURCHASE ORDER */}
      {poModalOpen && health && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleCreatePo}
            className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                Create Restock Purchase Order
              </h3>
              <button
                type="button"
                onClick={() => setPoModalOpen(false)}
                className="cursor-pointer rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Product
                </label>
                <select
                  required
                  value={poProductId}
                  onChange={(e) => handlePoProductChange(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs focus:border-indigo-500 focus:outline-none"
                >
                  {health.items.map((i) => (
                    <option key={i.product_id} value={i.product_id}>
                      {i.name} ({i.sku}) — Stock: {i.stock_quantity}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Supplier
                </label>
                <select
                  value={poSupplierId}
                  onChange={(e) => setPoSupplierId(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs focus:border-indigo-500 focus:outline-none"
                >
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.city} • {s.lead_time_days}d ETA)
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Quantity (Units)
                  </label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={poQuantity}
                    onChange={(e) => setPoQuantity(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Unit Cost (₹)
                  </label>
                  <input
                    type="number"
                    min={1}
                    step="0.01"
                    required
                    value={poUnitCost}
                    onChange={(e) => setPoUnitCost(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between rounded-xl bg-indigo-50 px-3.5 py-2.5 text-xs">
                <span className="font-semibold text-indigo-800">
                  Estimated PO Total
                </span>
                <span className="font-mono text-sm font-extrabold text-indigo-900">
                  {formatINR((Number(poQuantity) || 0) * (Number(poUnitCost) || 0))}
                </span>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Notes (Optional)
                </label>
                <input
                  type="text"
                  value={poNotes}
                  onChange={(e) => setPoNotes(e.target.value)}
                  placeholder="e.g. Priority restock before weekend sale"
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs focus:border-indigo-500 focus:outline-none"
                />
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPoModalOpen(false)}
                className="cursor-pointer rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingPo}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                {savingPo && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>Place Purchase Order</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL 3: CONFIRM RECEIVE PO */}
      {receiveTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-700">
                <PackageCheck className="h-5 w-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Receive {receiveTarget.po_number}?
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">
                  Confirm delivery of{' '}
                  <strong>+{receiveTarget.quantity} units</strong> of{' '}
                  <strong>{receiveTarget.product_name}</strong> ({receiveTarget.product_sku}) from{' '}
                  {receiveTarget.supplier_name}. Live storefront inventory will immediately increase
                  {receiveTarget.current_product_stock !== null
                    ? ` from ${receiveTarget.current_product_stock} to ${receiveTarget.current_product_stock + receiveTarget.quantity} units`
                    : ''}
                  .
                </p>
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReceiveTarget(null)}
                className="cursor-pointer rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={receiving}
                onClick={() => void handleConfirmReceive()}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {receiving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>Confirm &amp; Add to Stock</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 4: ADD SUPPLIER */}
      {supModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleCreateSupplier}
            className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                Add Wholesale Supplier
              </h3>
              <button
                type="button"
                onClick={() => setSupModalOpen(false)}
                className="cursor-pointer rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Company Name
                </label>
                <input
                  type="text"
                  required
                  value={supName}
                  onChange={(e) => setSupName(e.target.value)}
                  placeholder="e.g. Narmada Steel Cookware Pvt Ltd"
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs focus:border-indigo-500 focus:outline-none"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Contact Person
                  </label>
                  <input
                    type="text"
                    required
                    value={supContact}
                    onChange={(e) => setSupContact(e.target.value)}
                    placeholder="Account manager"
                    className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    City / Hub
                  </label>
                  <input
                    type="text"
                    value={supCity}
                    onChange={(e) => setSupCity(e.target.value)}
                    placeholder="e.g. Pune, MH"
                    className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs focus:border-indigo-500 focus:outline-none"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Email
                  </label>
                  <input
                    type="email"
                    required
                    value={supEmail}
                    onChange={(e) => setSupEmail(e.target.value)}
                    placeholder="orders@supplier.in"
                    className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Phone
                  </label>
                  <input
                    type="text"
                    value={supPhone}
                    onChange={(e) => setSupPhone(e.target.value)}
                    placeholder="+91 98..."
                    className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs focus:border-indigo-500 focus:outline-none"
                  />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Lead (Days)
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={supLeadDays}
                    onChange={(e) => setSupLeadDays(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    MOQ
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={supMoq}
                    onChange={(e) => setSupMoq(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Terms
                  </label>
                  <input
                    type="text"
                    value={supTerms}
                    onChange={(e) => setSupTerms(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs focus:border-indigo-500 focus:outline-none"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">
                  Specialties / Notes
                </label>
                <textarea
                  rows={2}
                  value={supNotes}
                  onChange={(e) => setSupNotes(e.target.value)}
                  placeholder="Categories supplied, packaging standards..."
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs focus:border-indigo-500 focus:outline-none"
                />
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setSupModalOpen(false)}
                className="cursor-pointer rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingSup}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                {savingSup && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>Save Supplier</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
