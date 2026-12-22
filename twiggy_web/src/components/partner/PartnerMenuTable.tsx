import React, { useCallback, useEffect, useState } from 'react'
import {
  HiMiniChevronLeft,
  HiMiniChevronRight,
  HiMiniMagnifyingGlass,
  HiMiniPencilSquare,
  HiMiniPhoto,
  HiMiniPlus,
  HiMiniTrash,
  HiMiniXMark,
} from 'react-icons/hi2'
import { TbRefresh, TbToolsKitchen2 } from 'react-icons/tb'
import { ApiError, apiRequest } from '../../lib/api'
import { formatAllergenLabel, formatEta, formatINR } from '../../lib/format'
import { ALLERGENS, type Dish, type PartnerDishPageResponse } from '../../types/api'
import { Badge, RatingBadge, SpiceBadge, VegIndicator } from '../ui/Badge'
import { Button } from '../ui/Button'
import { Chip } from '../ui/Chip'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { FoodThumb } from '../ui/FoodThumb'

interface PartnerMenuTableProps {
  cuisine?: string | null
  refreshKey: number
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void
  onStatsChange?: (stats: { inStock: number; outOfStock: number; total: number }) => void
}

interface DishFormState {
  name: string
  veg_type: 'veg' | 'egg' | 'nonveg'
  jain_friendly: boolean
  spice_level: number
  prep_minutes: number
  price: number
  allergens: string[]
  is_available: boolean
  image_url: string
}

const EMPTY_FORM: DishFormState = {
  name: '',
  veg_type: 'veg',
  jain_friendly: false,
  spice_level: 2,
  prep_minutes: 15,
  price: 199,
  allergens: [],
  is_available: true,
  image_url: '',
}

export function PartnerMenuTable({
  cuisine,
  refreshKey,
  onToast,
  onStatsChange,
}: PartnerMenuTableProps) {
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [availability, setAvailability] = useState<'all' | 'in_stock' | 'out_of_stock'>('all')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(10)
  const [sortBy, setSortBy] = useState<'id' | 'name' | 'price' | 'rating' | 'prep_minutes'>('id')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')

  const [data, setData] = useState<PartnerDishPageResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [togglingId, setTogglingId] = useState<string | null>(null)

  // Add / Edit modal state
  const [modalMode, setModalMode] = useState<'create' | 'edit' | null>(null)
  const [editingDish, setEditingDish] = useState<Dish | null>(null)
  const [form, setForm] = useState<DishFormState>(EMPTY_FORM)
  const [saving, setSaving] = useState(false)
  const [uploadingImage, setUploadingImage] = useState(false)
  const [pendingImageFile, setPendingImageFile] = useState<File | null>(null)
  const [pendingPreviewUrl, setPendingPreviewUrl] = useState<string | null>(null)

  // Delete confirmation modal
  const [deleteTarget, setDeleteTarget] = useState<Dish | null>(null)
  const [deleting, setDeleting] = useState(false)

  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedSearch(search.trim())
      setPage(1)
    }, 250)
    return () => window.clearTimeout(t)
  }, [search])

  const loadDishes = useCallback(async () => {
    setLoading(true)
    try {
      const qs = new URLSearchParams({
        availability,
        sort_by: sortBy,
        sort_dir: sortDir,
        page: String(page),
        page_size: String(pageSize),
      })
      if (debouncedSearch) qs.set('search', debouncedSearch)
      const res = await apiRequest<PartnerDishPageResponse>(`/api/partner/dishes?${qs.toString()}`)
      setData(res)
      onStatsChange?.({
        inStock: res.in_stock_count,
        outOfStock: res.out_of_stock_count,
        total: res.in_stock_count + res.out_of_stock_count,
      })
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Unable to load menu table.')
    } finally {
      setLoading(false)
    }
  }, [availability, sortBy, sortDir, page, pageSize, debouncedSearch, onToast, onStatsChange])

  useEffect(() => {
    void loadDishes()
  }, [loadDishes, refreshKey])

  const handleToggleStock = async (dish: Dish) => {
    setTogglingId(dish.id)
    const next = !dish.is_available
    try {
      await apiRequest(`/api/partner/dishes/${encodeURIComponent(dish.id)}/availability`, {
        method: 'PATCH',
        body: { is_available: next },
      })
      onToast('success', `${dish.name} marked ${next ? 'In Stock' : 'Out of Stock'}.`)
      await loadDishes()
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Failed to update stock status.')
    } finally {
      setTogglingId(null)
    }
  }

  const openCreateModal = () => {
    setEditingDish(null)
    setForm(EMPTY_FORM)
    setPendingImageFile(null)
    if (pendingPreviewUrl) URL.revokeObjectURL(pendingPreviewUrl)
    setPendingPreviewUrl(null)
    setModalMode('create')
  }

  const openEditModal = (dish: Dish) => {
    setEditingDish(dish)
    setForm({
      name: dish.name,
      veg_type: dish.veg_type,
      jain_friendly: dish.jain_friendly,
      spice_level: dish.spice_level,
      prep_minutes: dish.prep_minutes,
      price: dish.price,
      allergens: [...(dish.allergens ?? [])],
      is_available: dish.is_available,
      image_url: dish.image_url ?? '',
    })
    setPendingImageFile(null)
    if (pendingPreviewUrl) URL.revokeObjectURL(pendingPreviewUrl)
    setPendingPreviewUrl(null)
    setModalMode('edit')
  }

  const closeModal = () => {
    setModalMode(null)
    setEditingDish(null)
    setPendingImageFile(null)
    if (pendingPreviewUrl) URL.revokeObjectURL(pendingPreviewUrl)
    setPendingPreviewUrl(null)
  }

  const uploadDishPhoto = async (dishId: string, file: File): Promise<Dish> => {
    const fd = new FormData()
    fd.append('image', file)
    return apiRequest<Dish>(`/api/partner/dishes/${encodeURIComponent(dishId)}/image`, {
      method: 'POST',
      body: fd,
    })
  }

  const handleSaveForm = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!form.name.trim() || form.price <= 0) {
      onToast('error', 'Dish name and positive price are required.')
      return
    }
    setSaving(true)
    try {
      let saved: Dish
      if (modalMode === 'create') {
        saved = await apiRequest<Dish>('/api/partner/dishes', {
          method: 'POST',
          body: {
            name: form.name.trim(),
            veg_type: form.veg_type,
            jain_friendly: form.veg_type === 'veg' ? form.jain_friendly : false,
            spice_level: form.spice_level,
            prep_minutes: form.prep_minutes,
            price: Math.round(form.price),
            allergens: form.allergens,
            is_available: form.is_available,
            image_url: form.image_url.trim() || null,
          },
        })
      } else if (editingDish) {
        saved = await apiRequest<Dish>(
          `/api/partner/dishes/${encodeURIComponent(editingDish.id)}`,
          {
            method: 'PATCH',
            body: {
              name: form.name.trim(),
              veg_type: form.veg_type,
              jain_friendly: form.veg_type === 'veg' ? form.jain_friendly : false,
              spice_level: form.spice_level,
              prep_minutes: form.prep_minutes,
              price: Math.round(form.price),
              allergens: form.allergens,
              is_available: form.is_available,
              image_url: form.image_url.trim() || null,
            },
          },
        )
      } else {
        return
      }

      if (pendingImageFile) {
        setUploadingImage(true)
        await uploadDishPhoto(saved.id, pendingImageFile)
      }

      onToast(
        'success',
        modalMode === 'create'
          ? `Added "${saved.name}" to your menu.`
          : `Saved updates to "${saved.name}".`,
      )
      closeModal()
      await loadDishes()
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Failed to save dish.')
    } finally {
      setSaving(false)
      setUploadingImage(false)
    }
  }

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return
    setDeleting(true)
    try {
      await apiRequest(
        `/api/partner/dishes/${encodeURIComponent(deleteTarget.id)}?confirm=true`,
        { method: 'DELETE' },
      )
      onToast('info', `Deleted "${deleteTarget.name}" (${deleteTarget.id}).`)
      setDeleteTarget(null)
      await loadDishes()
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Unable to delete dish.')
      setDeleteTarget(null)
    } finally {
      setDeleting(false)
    }
  }

  const toggleAllergen = (allergen: string) => {
    setForm((prev) => ({
      ...prev,
      allergens: prev.allergens.includes(allergen)
        ? prev.allergens.filter((a) => a !== allergen)
        : [...prev.allergens, allergen],
    }))
  }

  const handlePickImage = (file: File | undefined) => {
    if (!file) return
    if (file.size > 5 * 1024 * 1024) {
      onToast('error', 'Image must be 5 MB or smaller.')
      return
    }
    if (pendingPreviewUrl) URL.revokeObjectURL(pendingPreviewUrl)
    setPendingImageFile(file)
    setPendingPreviewUrl(URL.createObjectURL(file))
  }

  const rows = data?.items ?? []
  const totalPages = data?.total_pages ?? 1
  const totalMatching = data?.total ?? 0

  return (
    <div className="space-y-5 animate-fade-up">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-primary">
            <TbToolsKitchen2 className="h-3.5 w-3.5" />
            Live Menu Table · WebP DB Media · AI-Editable
          </span>
          <h1 className="mt-1 font-display text-3xl font-semibold tracking-tight text-on-surface">
            Menu Availability &amp; Catalog
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => void loadDishes()}>
            <TbRefresh className="h-3.5 w-3.5" />
            Refresh
          </Button>
          <Button variant="primary" size="sm" onClick={openCreateModal}>
            <HiMiniPlus className="h-4 w-4" />
            Add Dish
          </Button>
        </div>
      </div>

      {/* Filters & Search Toolbar */}
      <div className="flex flex-col gap-3 rounded-2xl border border-border-subtle bg-surface-elevated p-4 shadow-[var(--shadow-card)] lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-1.5">
          <Chip
            active={availability === 'all'}
            tone="primary"
            onClick={() => {
              setAvailability('all')
              setPage(1)
            }}
          >
            All ({(data?.in_stock_count ?? 0) + (data?.out_of_stock_count ?? 0)})
          </Chip>
          <Chip
            active={availability === 'in_stock'}
            tone="success"
            onClick={() => {
              setAvailability('in_stock')
              setPage(1)
            }}
          >
            In Stock ({data?.in_stock_count ?? 0})
          </Chip>
          <Chip
            active={availability === 'out_of_stock'}
            tone="primary"
            onClick={() => {
              setAvailability('out_of_stock')
              setPage(1)
            }}
          >
            Out of Stock ({data?.out_of_stock_count ?? 0})
          </Chip>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative flex-1 sm:w-60">
            <HiMiniMagnifyingGlass className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-on-surface-muted" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search dish name or ID…"
              className="h-9 w-full rounded-xl border border-border-subtle bg-surface pl-9 pr-3 text-[13px] focus:border-primary focus:outline-none"
            />
          </div>
          <select
            aria-label="Sort menu"
            value={`${sortBy}:${sortDir}`}
            onChange={(e) => {
              const [col, dir] = e.target.value.split(':')
              setSortBy(col as typeof sortBy)
              setSortDir(dir as typeof sortDir)
              setPage(1)
            }}
            className="h-9 rounded-xl border border-border-subtle bg-surface px-3 text-[12.5px] font-semibold focus:border-primary focus:outline-none"
          >
            <option value="id:asc">ID (Default)</option>
            <option value="name:asc">Name (A → Z)</option>
            <option value="price:asc">Price (Low → High)</option>
            <option value="price:desc">Price (High → Low)</option>
            <option value="rating:desc">Top Rated</option>
            <option value="prep_minutes:asc">Fastest Prep</option>
          </select>
        </div>
      </div>

      {/* Paginated Menu Table */}
      <div className="overflow-hidden rounded-2xl border border-border-subtle bg-surface-elevated shadow-[var(--shadow-card)]">
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-border-subtle text-left text-[13px]">
            <thead className="bg-surface-oat/60 text-[11px] font-semibold uppercase tracking-[0.06em] text-on-surface-muted">
              <tr>
                <th className="px-4 py-3">Dish</th>
                <th className="px-4 py-3">Type / Spice</th>
                <th className="px-4 py-3">Price</th>
                <th className="px-4 py-3">Prep</th>
                <th className="px-4 py-3">Rating</th>
                <th className="px-4 py-3">Availability</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle/80">
              {loading && !data ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <tr key={i} className="animate-pulse">
                    <td colSpan={7} className="px-4 py-4">
                      <div className="h-10 rounded-lg bg-surface-oat" />
                    </td>
                  </tr>
                ))
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-12 text-center text-on-surface-muted">
                    No dishes match your filter.
                  </td>
                </tr>
              ) : (
                rows.map((dish) => (
                  <tr
                    key={dish.id}
                    className={`transition-colors hover:bg-surface-oat/30 ${
                      !dish.is_available ? 'bg-surface-oat/35' : ''
                    }`}
                  >
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3">
                        <FoodThumb
                          src={dish.image_url}
                          alt={dish.name}
                          kind="dish"
                          cuisine={cuisine}
                          className={`h-12 w-14 shrink-0 rounded-xl object-cover border border-border-subtle ${
                            !dish.is_available ? 'grayscale opacity-70' : ''
                          }`}
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <VegIndicator vegType={dish.veg_type} />
                            <p className="truncate font-semibold text-on-surface max-w-[240px]">
                              {dish.name}
                            </p>
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                            <span className="font-mono text-[10.5px] text-on-surface-muted">
                              {dish.id}
                            </span>
                            {dish.allergens && dish.allergens.length > 0 && (
                              <span className="text-[10.5px] text-error/85">
                                · {dish.allergens.map(formatAllergenLabel).join(', ')}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </td>

                    <td className="px-4 py-3">
                      <div className="flex flex-wrap items-center gap-1">
                        {dish.jain_friendly && <Badge variant="success">Jain</Badge>}
                        <SpiceBadge level={dish.spice_level} />
                      </div>
                    </td>

                    <td className="px-4 py-3 font-mono font-semibold tabular-nums text-on-surface">
                      {formatINR(dish.price)}
                    </td>

                    <td className="px-4 py-3 font-mono text-[12px] tabular-nums text-on-surface-muted">
                      {formatEta(dish.prep_minutes)}
                    </td>

                    <td className="px-4 py-3">
                      <RatingBadge rating={dish.rating} />
                    </td>

                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2.5">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={dish.is_available}
                          aria-label={`Toggle stock for ${dish.name}`}
                          disabled={togglingId === dish.id}
                          onClick={() => void handleToggleStock(dish)}
                          className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
                            dish.is_available ? 'bg-success' : 'bg-border-strong'
                          }`}
                        >
                          <span
                            className={`inline-block h-4.5 w-4.5 transform rounded-full bg-white shadow-sm transition-transform ${
                              dish.is_available ? 'translate-x-5.5' : 'translate-x-1'
                            }`}
                          />
                        </button>
                        <span
                          className={`text-[11px] font-semibold whitespace-nowrap ${
                            dish.is_available
                              ? 'text-on-success-container'
                              : 'text-on-surface-muted'
                          }`}
                        >
                          {dish.is_available ? 'In Stock' : 'Out of Stock'}
                        </span>
                      </div>
                    </td>

                    <td className="px-4 py-3">
                      <div className="flex justify-end gap-1.5">
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => openEditModal(dish)}
                          aria-label={`Edit ${dish.name}`}
                        >
                          <HiMiniPencilSquare className="h-3.5 w-3.5" />
                          Edit
                        </Button>
                        <Button
                          variant="danger"
                          size="sm"
                          onClick={() => setDeleteTarget(dish)}
                          aria-label={`Delete ${dish.name}`}
                        >
                          <HiMiniTrash className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle bg-surface px-4 py-3 text-[12px] text-on-surface-muted">
          <div className="flex items-center gap-2">
            <span>
              Showing <span className="font-mono font-semibold text-on-surface">{rows.length}</span> of{' '}
              <span className="font-mono font-semibold text-on-surface">{totalMatching}</span> dishes
            </span>
            <select
              aria-label="Rows per page"
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value))
                setPage(1)
              }}
              className="rounded-lg border border-border-subtle bg-surface-elevated px-2 py-1 font-mono text-[11.5px] font-semibold text-on-surface"
            >
              {[10, 20, 50].map((n) => (
                <option key={n} value={n}>
                  {n} / page
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              <HiMiniChevronLeft className="h-4 w-4" />
              Prev
            </Button>
            <span className="px-2 font-mono font-semibold tabular-nums text-on-surface">
              Page {page} / {totalPages}
            </span>
            <Button
              variant="secondary"
              size="sm"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            >
              Next
              <HiMiniChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </div>

      {/* Add / Edit Dish Modal (with Image Upload to PostgreSQL WebP) */}
      {modalMode && (
        <div
          className="fixed inset-0 z-[85] flex items-center justify-center bg-on-surface/45 p-4 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
        >
          <div className="flex max-h-[90vh] w-full max-w-xl animate-fade-up flex-col overflow-hidden rounded-2xl border border-border-subtle bg-surface-elevated shadow-[var(--shadow-float)]">
            <div className="flex shrink-0 items-center justify-between border-b border-border-subtle bg-surface px-5 py-4">
              <div>
                <h2 className="font-headline text-[20px] font-semibold text-on-surface">
                  {modalMode === 'create' ? 'Add New Dish' : `Edit ${editingDish?.name ?? 'Dish'}`}
                </h2>
                <p className="text-[12px] text-on-surface-muted">
                  {modalMode === 'create'
                    ? 'New dishes start as "New" (unrated) until customers review them.'
                    : 'Changes sync instantly to customer menus, MCP tools & Genie AI.'}
                </p>
              </div>
              <button
                type="button"
                onClick={closeModal}
                aria-label="Close dish modal"
                className="rounded-lg p-1.5 text-on-surface-muted hover:bg-surface-oat hover:text-on-surface"
              >
                <HiMiniXMark className="h-5 w-5" />
              </button>
            </div>

            <form
              onSubmit={(e) => void handleSaveForm(e)}
              className="flex-1 overflow-y-auto px-5 py-4 space-y-4 scrollbar-thin"
            >
              {/* Image Preview + Upload */}
              <div className="flex flex-col gap-3 rounded-xl border border-border-subtle bg-surface p-3.5 sm:flex-row sm:items-center">
                {pendingPreviewUrl ? (
                  <img
                    src={pendingPreviewUrl}
                    alt="New preview"
                    className="h-20 w-28 shrink-0 rounded-xl object-cover border border-primary/30"
                  />
                ) : (
                  <FoodThumb
                    src={form.image_url || null}
                    alt={form.name || 'Dish photo'}
                    kind="dish"
                    cuisine={cuisine}
                    className="h-20 w-28 shrink-0 rounded-xl object-cover border border-border-subtle"
                  />
                )}
                <div className="min-w-0 flex-1 space-y-2">
                  <p className="text-[12px] font-semibold text-on-surface">Dish Photograph</p>
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-border-strong bg-surface-elevated px-3 py-1.5 text-[12px] font-semibold text-on-surface hover:bg-surface-oat">
                    <HiMiniPhoto className="h-4 w-4 text-primary" />
                    {pendingImageFile ? 'Change Selected Photo' : 'Upload Photo (WebP ≤5 MB)'}
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      className="sr-only"
                      onChange={(e) => handlePickImage(e.target.files?.[0])}
                    />
                  </label>
                  <p className="text-[11px] text-on-surface-muted">
                    Auto-cropped to 560×420 WebP and stored inside PostgreSQL.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block text-[12px] font-semibold text-on-surface-muted sm:col-span-2">
                  Dish Name
                  <input
                    type="text"
                    required
                    value={form.name}
                    onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                    className="mt-1 h-9 w-full rounded-xl border border-border-subtle bg-surface px-3 text-[13px] font-normal text-on-surface focus:border-primary focus:outline-none"
                  />
                </label>

                <label className="block text-[12px] font-semibold text-on-surface-muted">
                  Price (₹)
                  <input
                    type="number"
                    min={1}
                    max={50000}
                    required
                    value={form.price}
                    onChange={(e) => setForm((f) => ({ ...f, price: Number(e.target.value) || 1 }))}
                    className="mt-1 h-9 w-full rounded-xl border border-border-subtle bg-surface px-3 font-mono text-[13px] text-on-surface focus:border-primary focus:outline-none"
                  />
                </label>

                <label className="block text-[12px] font-semibold text-on-surface-muted">
                  Prep Time (min)
                  <input
                    type="number"
                    min={1}
                    max={240}
                    required
                    value={form.prep_minutes}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, prep_minutes: Number(e.target.value) || 15 }))
                    }
                    className="mt-1 h-9 w-full rounded-xl border border-border-subtle bg-surface px-3 font-mono text-[13px] text-on-surface focus:border-primary focus:outline-none"
                  />
                </label>

                <label className="block text-[12px] font-semibold text-on-surface-muted">
                  Dietary Type
                  <select
                    value={form.veg_type}
                    onChange={(e) =>
                      setForm((f) => ({
                        ...f,
                        veg_type: e.target.value as DishFormState['veg_type'],
                        jain_friendly: e.target.value === 'veg' ? f.jain_friendly : false,
                      }))
                    }
                    className="mt-1 h-9 w-full rounded-xl border border-border-subtle bg-surface px-3 text-[13px] font-normal text-on-surface focus:border-primary focus:outline-none"
                  >
                    <option value="veg">Vegetarian</option>
                    <option value="egg">Eggetarian</option>
                    <option value="nonveg">Non-Vegetarian</option>
                  </select>
                </label>

                <label className="block text-[12px] font-semibold text-on-surface-muted">
                  Spice Level (0–5)
                  <input
                    type="number"
                    min={0}
                    max={5}
                    value={form.spice_level}
                    onChange={(e) =>
                      setForm((f) => ({
                        ...f,
                        spice_level: Math.max(0, Math.min(5, Number(e.target.value) || 0)),
                      }))
                    }
                    className="mt-1 h-9 w-full rounded-xl border border-border-subtle bg-surface px-3 font-mono text-[13px] text-on-surface focus:border-primary focus:outline-none"
                  />
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-4">
                <label className="inline-flex cursor-pointer items-center gap-2 text-[12.5px] font-semibold text-on-surface">
                  <input
                    type="checkbox"
                    checked={form.is_available}
                    onChange={(e) => setForm((f) => ({ ...f, is_available: e.target.checked }))}
                    className="h-4 w-4 accent-success"
                  />
                  In Stock (Orderable)
                </label>

                {form.veg_type === 'veg' && (
                  <label className="inline-flex cursor-pointer items-center gap-2 text-[12.5px] font-semibold text-on-surface">
                    <input
                      type="checkbox"
                      checked={form.jain_friendly}
                      onChange={(e) => setForm((f) => ({ ...f, jain_friendly: e.target.checked }))}
                      className="h-4 w-4 accent-success"
                    />
                    Jain Friendly
                  </label>
                )}
              </div>

              <div>
                <span className="mb-1.5 block text-[12px] font-semibold text-on-surface-muted">
                  Allergens
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {ALLERGENS.map((allergen) => (
                    <Chip
                      key={allergen}
                      active={form.allergens.includes(allergen)}
                      tone="primary"
                      onClick={() => toggleAllergen(allergen)}
                    >
                      {formatAllergenLabel(allergen)}
                    </Chip>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-border-subtle pt-4">
                <Button type="button" variant="secondary" size="sm" onClick={closeModal} disabled={saving}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary" size="sm" loading={saving || uploadingImage}>
                  {modalMode === 'create' ? 'Create Dish' : 'Save Changes'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation Dialog */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={`Delete "${deleteTarget?.name ?? 'dish'}"?`}
        description={
          deleteTarget
            ? `This removes ${deleteTarget.name} (${deleteTarget.id}) from your menu permanently. Dishes that appear in past customer orders cannot be deleted (mark them Out of Stock instead).`
            : ''
        }
        confirmLabel="Yes, Delete Dish"
        tone="danger"
        loading={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void handleConfirmDelete()}
      />
    </div>
  )
}
