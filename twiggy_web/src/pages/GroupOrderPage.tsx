import React, { useCallback, useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import {
  HiMiniCheckCircle,
  HiMiniClipboardDocument,
  HiMiniExclamationTriangle,
  HiMiniPlus,
  HiMiniShieldCheck,
  HiMiniTrash,
  HiMiniUserGroup,
  HiMiniXCircle,
} from 'react-icons/hi2'
import { TbArrowRight, TbClock, TbLoader2, TbReceipt } from 'react-icons/tb'
import { CustomerShell } from '../components/layout/CustomerShell'
import { OrderConfirmModal } from '../components/layout/OrderConfirmModal'
import { Badge, DietBadge, VegIndicator } from '../components/ui/Badge'
import { Button } from '../components/ui/Button'
import { ConfirmDialog } from '../components/ui/ConfirmDialog'
import { FoodThumb } from '../components/ui/FoodThumb'
import type { ToastMessage } from '../components/ui/Toast'
import { useAuth } from '../context/AuthContext'
import { ApiError, apiRequest } from '../lib/api'
import {
  buildWsUrl,
  formatDietLabel,
  formatEta,
  formatINR,
  formatTimeShort,
} from '../lib/format'
import type {
  Dish,
  GroupOrder,
  GroupOrderPreview,
  Order,
  OrderPreview,
  RestaurantMenuResponse,
  RestaurantSearchResponse,
  RestaurantSummary,
  SafeAlternative,
} from '../types/api'

function mapGroupPreviewToOrderPreview(gp: GroupOrderPreview): OrderPreview {
  return {
    confirmation_id: gp.confirmation_id,
    expires_at: gp.expires_at,
    restaurant_id: gp.restaurant_id,
    restaurant_name: gp.restaurant_name,
    items: gp.items.map((it) => ({
      dish_id: it.dish_id,
      dish_name: `${it.dish_name} (${it.member_name.split(' ')[0]})`,
      veg_type: it.veg_type,
      jain_friendly: it.jain_friendly,
      spice_level: 0,
      allergens: it.member_allergens,
      unit_price: it.unit_price,
      quantity: it.quantity,
      line_total: it.line_total,
      prep_minutes: 0,
      image_url: it.image_url,
    })),
    subtotal: gp.subtotal,
    delivery_fee: gp.delivery_fee,
    taxes: gp.taxes,
    total_amount: gp.total_amount,
    eta_minutes: gp.eta_minutes,
    delivery_address: gp.delivery_address,
    requires_high_value_confirm: gp.requires_high_value_confirm,
    high_value_threshold_inr: gp.high_value_threshold_inr,
    warnings: gp.warnings,
    restaurant_image_url: gp.restaurant_image_url,
  }
}

export default function GroupOrderPage() {
  const { code: routeCode } = useParams<{ code?: string }>()
  const navigate = useNavigate()
  const { user, token } = useAuth()

  const [toast, setToast] = useState<ToastMessage | null>(null)
  const showToast = useCallback((tone: 'success' | 'error' | 'info', text: string) => {
    setToast({ id: String(Date.now()), tone, text })
  }, [])

  // Landing view state (/group)
  const [newTitle, setNewTitle] = useState('')
  const [joinCode, setJoinCode] = useState('')
  const [creating, setCreating] = useState(false)

  // Active room state (/group/:code)
  const [group, setGroup] = useState<GroupOrder | null>(null)
  const [loadingGroup, setLoadingGroup] = useState(false)
  const [groupError, setGroupError] = useState<string | null>(null)

  // Dish picker state
  const [restaurants, setRestaurants] = useState<RestaurantSummary[]>([])
  const [selectedRestId, setSelectedRestId] = useState<string>('')
  const [menuDishes, setMenuDishes] = useState<Dish[]>([])
  const [loadingDishes, setLoadingDishes] = useState(false)
  const [busyDishId, setBusyDishId] = useState<string | null>(null)
  const [busyItemId, setBusyItemId] = useState<number | null>(null)
  const [confirmRemoveItem, setConfirmRemoveItem] = useState<{ id: number; name: string } | null>(null)
  const [guardrailBlock, setGuardrailBlock] = useState<{
    code: string
    message: string
    alternatives: SafeAlternative[]
  } | null>(null)

  // Host preview/place state
  const [previewLoading, setPreviewLoading] = useState(false)
  const [placeLoading, setPlaceLoading] = useState(false)
  const [cancelLoading, setCancelLoading] = useState(false)
  const [activePreview, setActivePreview] = useState<OrderPreview | null>(null)

  const loadGroup = useCallback(async (code: string) => {
    setLoadingGroup(true)
    setGroupError(null)
    try {
      const data = await apiRequest<GroupOrder>(
        `/api/group-orders/${encodeURIComponent(code.trim().toUpperCase())}`,
      )
      setGroup(data)
      if (data.restaurant_id) {
        setSelectedRestId(data.restaurant_id)
      }
    } catch (err) {
      setGroupError(err instanceof ApiError ? err.message : 'Group order room not found.')
    } finally {
      setLoadingGroup(false)
    }
  }, [])

  useEffect(() => {
    if (!routeCode) {
      setGroup(null)
      setGroupError(null)
      return
    }
    void loadGroup(routeCode)
  }, [routeCode, loadGroup])

  // Live WebSocket auto-refresh for /ws/group/{code}
  useEffect(() => {
    if (!routeCode) return
    const normCode = routeCode.trim().toUpperCase()
    let ws: WebSocket | null = null
    let closedByEffect = false

    try {
      ws = new WebSocket(buildWsUrl(`/ws/group/${encodeURIComponent(normCode)}`))
      ws.onmessage = (event) => {
        if (closedByEffect) return
        try {
          const payload = JSON.parse(event.data) as { type?: string; event?: string }
          const kind = payload.type || payload.event || ''
          if (
            kind === 'group_updated' ||
            kind === 'group_order_placed' ||
            kind === 'group_cancelled'
          ) {
            void loadGroup(normCode)
            if (kind === 'group_order_placed') {
              showToast('success', 'Host placed the group order!')
            } else if (kind === 'group_cancelled') {
              showToast('info', 'This group order was cancelled.')
            }
          }
        } catch {
          // ignore non-json pings
        }
      }
      ws.onerror = () => {}
    } catch {
      // graceful fallback
    }

    return () => {
      closedByEffect = true
      if (ws) {
        try {
          ws.close()
        } catch {
          // ignore
        }
      }
    }
  }, [routeCode, loadGroup, showToast])

  // Load restaurants for room city
  useEffect(() => {
    if (!group?.city) return
    let cancelled = false
    apiRequest<RestaurantSearchResponse>(
      `/api/restaurants?city=${encodeURIComponent(group.city)}&open_only=true&limit=30`,
    )
      .then((res) => {
        if (cancelled) return
        setRestaurants(res.restaurants)
        if (!group.restaurant_id && res.restaurants.length > 0) {
          setSelectedRestId((prev) => prev || res.restaurants[0].id)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [group?.city, group?.restaurant_id])

  // Load dishes for locked restaurant or selected restaurant
  const effectiveRestId = group?.restaurant_id || selectedRestId
  useEffect(() => {
    if (!effectiveRestId) {
      setMenuDishes([])
      return
    }
    let cancelled = false
    setLoadingDishes(true)
    apiRequest<RestaurantMenuResponse>(
      `/api/restaurants/${encodeURIComponent(effectiveRestId)}/menu`,
    )
      .then((res) => {
        if (!cancelled) setMenuDishes(res.dishes)
      })
      .catch(() => {
        if (!cancelled) setMenuDishes([])
      })
      .finally(() => {
        if (!cancelled) setLoadingDishes(false)
      })
    return () => {
      cancelled = true
    }
  }, [effectiveRestId])

  const handleCreateRoom = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!user || !token) {
      navigate('/auth')
      return
    }
    setCreating(true)
    try {
      const created = await apiRequest<GroupOrder>('/api/group-orders', {
        method: 'POST',
        body: { title: newTitle.trim() || `${user.full_name.split(' ')[0]}'s Group Feast` },
      })
      showToast('success', `Room ${created.code} created!`)
      navigate(`/group/${created.code}`)
    } catch (err) {
      showToast('error', err instanceof ApiError ? err.message : 'Failed to create group room.')
    } finally {
      setCreating(false)
    }
  }

  const handleJoinRoom = (e: React.FormEvent) => {
    e.preventDefault()
    const cleaned = joinCode.trim().toUpperCase()
    if (!cleaned) return
    navigate(`/group/${cleaned}`)
  }

  const handleCopyInvite = async () => {
    if (!group) return
    const url = `${window.location.origin}/group/${group.code}`
    try {
      await navigator.clipboard.writeText(url)
      showToast('success', 'Invite link copied to clipboard!')
    } catch {
      showToast('info', `Share room code: ${group.code}`)
    }
  }

  const handleAddGroupDish = async (dishId: string) => {
    if (!group) return
    if (!user || !token) {
      showToast('info', 'Please sign in to add your safe dish.')
      navigate('/auth')
      return
    }
    setBusyDishId(dishId)
    setGuardrailBlock(null)
    try {
      const updated = await apiRequest<GroupOrder>(
        `/api/group-orders/${encodeURIComponent(group.code)}/items`,
        {
          method: 'POST',
          body: { dish_id: dishId, quantity: 1 },
        },
      )
      setGroup(updated)
      showToast('success', 'Added to group cart!')
    } catch (err) {
      if (err instanceof ApiError) {
        if (
          err.errorCode === 'ALLERGEN_BLOCKED' ||
          err.errorCode === 'DIET_VIOLATION' ||
          err.errorCode === 'SAFETY_BLOCKED'
        ) {
          setGuardrailBlock({
            code: err.errorCode,
            message: err.message,
            alternatives: err.safeAlternatives,
          })
        }
        showToast('error', err.message)
      } else {
        showToast('error', 'Could not add dish.')
      }
    } finally {
      setBusyDishId(null)
    }
  }

  const handleDeleteGroupItem = async (itemId: number) => {
    if (!group) return
    setBusyItemId(itemId)
    try {
      const updated = await apiRequest<GroupOrder>(
        `/api/group-orders/${encodeURIComponent(group.code)}/items/${itemId}`,
        { method: 'DELETE' },
      )
      setGroup(updated)
      showToast('info', 'Item removed from group order.')
    } catch (err) {
      showToast('error', err instanceof ApiError ? err.message : 'Failed to remove item.')
    } finally {
      setBusyItemId(null)
    }
  }

  const handleHostPreview = async () => {
    if (!group) return
    setPreviewLoading(true)
    try {
      const gp = await apiRequest<GroupOrderPreview>(
        `/api/group-orders/${encodeURIComponent(group.code)}/preview`,
        { method: 'POST' },
      )
      setActivePreview(mapGroupPreviewToOrderPreview(gp))
    } catch (err) {
      showToast('error', err instanceof ApiError ? err.message : 'Could not preview group order.')
    } finally {
      setPreviewLoading(false)
    }
  }

  const handleHostPlace = async (highValueConfirmed: boolean) => {
    if (!group || !activePreview) return
    setPlaceLoading(true)
    try {
      const placed = await apiRequest<Order>(
        `/api/group-orders/${encodeURIComponent(group.code)}/place`,
        {
          method: 'POST',
          body: {
            confirmation_id: activePreview.confirmation_id,
            high_value_confirmed: highValueConfirmed,
          },
        },
      )
      setActivePreview(null)
      showToast('success', `Group order ${placed.order_id} placed!`)
      await loadGroup(group.code)
      navigate('/orders')
    } catch (err) {
      showToast('error', err instanceof ApiError ? err.message : 'Failed to place group order.')
    } finally {
      setPlaceLoading(false)
    }
  }

  const handleHostCancel = async () => {
    if (!group) return
    setCancelLoading(true)
    try {
      const updated = await apiRequest<GroupOrder>(
        `/api/group-orders/${encodeURIComponent(group.code)}/cancel`,
        { method: 'POST' },
      )
      setGroup(updated)
      showToast('info', 'Group order cancelled.')
    } catch (err) {
      showToast('error', err instanceof ApiError ? err.message : 'Could not cancel group order.')
    } finally {
      setCancelLoading(false)
    }
  }

  // Landing view: /group
  if (!routeCode) {
    return (
      <CustomerShell
        toast={toast}
        onDismissToast={() => setToast(null)}
        onShowToast={showToast}
      >
        <div className="mx-auto max-w-3xl px-4 py-12 sm:px-6">
          <div className="text-center">
            <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-primary/20 bg-surface-tint text-primary">
              <HiMiniUserGroup className="h-6 w-6" />
            </div>
            <h1 className="font-display text-[34px] sm:text-[40px] font-semibold tracking-tight text-on-surface">
              Order Together, Safely.
            </h1>
            <p className="mx-auto mt-2 max-w-xl text-[14.5px] leading-relaxed text-on-surface-muted">
              Every friend picks dishes against their own verified diet and allergen profile in
              one shared real-time cart — one checkout, zero cross-allergen mistakes.
            </p>
          </div>

          <div className="mt-10 grid grid-cols-1 gap-5 md:grid-cols-2">
            <form
              onSubmit={(e) => void handleCreateRoom(e)}
              className="flex flex-col rounded-2xl border border-border-subtle bg-surface-elevated p-6 shadow-[var(--shadow-card)] space-y-4"
            >
              <div>
                <h2 className="font-headline text-[21px] font-semibold text-on-surface">
                  Create a New Group Order
                </h2>
                <p className="mt-1 text-[13px] text-on-surface-muted">
                  Host a live room in {user?.city || 'your city'} and share the link.
                </p>
              </div>
              <label className="block text-[12px] font-semibold text-on-surface-muted">
                Room Title
                <input
                  type="text"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="Friday Team Biryani"
                  className="mt-1.5 w-full rounded-xl border border-border-subtle bg-surface px-3.5 py-2.5 text-[14px] font-normal text-on-surface placeholder:text-on-surface-muted/70 focus:border-primary focus:outline-none"
                />
              </label>
              <Button type="submit" variant="primary" size="lg" loading={creating} className="mt-auto w-full">
                <HiMiniPlus className="h-4 w-4" />
                {user ? 'Start Group Room' : 'Sign In & Start Room'}
              </Button>
            </form>

            <form
              onSubmit={handleJoinRoom}
              className="flex flex-col rounded-2xl border border-border-subtle bg-surface-elevated p-6 shadow-[var(--shadow-card)] space-y-4"
            >
              <div>
                <h2 className="font-headline text-[21px] font-semibold text-on-surface">
                  Join by Room Code
                </h2>
                <p className="mt-1 text-[13px] text-on-surface-muted">
                  Paste the invite code shared by your host (e.g. GRP-A1B2C3).
                </p>
              </div>
              <label className="block text-[12px] font-semibold text-on-surface-muted">
                Room Code
                <input
                  type="text"
                  value={joinCode}
                  onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                  placeholder="GRP-XXXXXX"
                  className="mt-1.5 w-full rounded-xl border border-border-subtle bg-surface px-3.5 py-2.5 font-mono text-[14px] uppercase text-on-surface placeholder:text-on-surface-muted/70 focus:border-primary focus:outline-none"
                />
              </label>
              <Button
                type="submit"
                variant="secondary"
                size="lg"
                disabled={!joinCode.trim()}
                className="mt-auto w-full"
              >
                Open Room
                <TbArrowRight className="h-4 w-4" />
              </Button>
            </form>
          </div>
        </div>
      </CustomerShell>
    )
  }

  // Active room view: /group/:code
  const isHost = Boolean(user && group && user.id === group.host_user_id)
  const isMutable = Boolean(
    group && !group.is_expired && (group.status === 'OPEN' || group.status === 'PREVIEWED'),
  )
  const statusVariant =
    group?.status === 'PLACED'
      ? 'success'
      : group?.status === 'CANCELLED'
        ? 'error'
        : group?.status === 'PREVIEWED'
          ? 'warning'
          : 'primary'

  return (
    <CustomerShell
      toast={toast}
      onDismissToast={() => setToast(null)}
      onShowToast={showToast}
    >
      <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6 space-y-6">
        {loadingGroup && !group ? (
          <div className="flex flex-col items-center justify-center py-24 gap-3">
            <TbLoader2 className="h-7 w-7 animate-spin text-primary" />
            <p className="text-[13px] text-on-surface-muted">Loading group room…</p>
          </div>
        ) : groupError || !group ? (
          <div className="mx-auto max-w-md rounded-2xl border border-error/25 bg-error-container p-8 text-center">
            <HiMiniExclamationTriangle className="mx-auto h-8 w-8 text-error" />
            <h1 className="mt-3 font-headline text-[22px] font-semibold text-on-error-container">
              Room Not Found
            </h1>
            <p className="mt-1 text-[13px] text-on-error-container/85">
              {groupError || `Could not find group order ${routeCode}.`}
            </p>
            <Button variant="secondary" className="mt-5" onClick={() => navigate('/group')}>
              Back to Group Orders
            </Button>
          </div>
        ) : (
          <>
            {/* Room Header */}
            <header className="flex flex-col gap-4 rounded-2xl border border-border-subtle bg-surface-elevated p-5 shadow-[var(--shadow-card)] md:flex-row md:items-center md:justify-between">
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={statusVariant} mono>
                    {group.status}
                  </Badge>
                  <Badge variant="oat" mono>
                    {group.code}
                  </Badge>
                  {group.is_expired && <Badge variant="error">Expired</Badge>}
                  <span className="inline-flex items-center gap-1 text-[11.5px] text-on-surface-muted">
                    <TbClock className="h-3.5 w-3.5 text-primary" />
                    Expires {formatTimeShort(group.expires_at)}
                  </span>
                </div>
                <h1 className="font-display text-[28px] font-semibold leading-tight text-on-surface">
                  {group.title}
                </h1>
                <p className="text-[13px] text-on-surface-muted">
                  {group.city}
                  {group.restaurant_name ? ` · Locked to ${group.restaurant_name}` : ' · Pick any open kitchen'}
                  {' · '}
                  <span className="font-mono tabular-nums">{group.members.length}</span>{' '}
                  {group.members.length === 1 ? 'member' : 'members'}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button variant="secondary" size="sm" onClick={() => void handleCopyInvite()}>
                  <HiMiniClipboardDocument className="h-4 w-4 text-primary" />
                  Copy Invite Link
                </Button>
                {!user && (
                  <Button variant="primary" size="sm" onClick={() => navigate('/auth')}>
                    Sign In to Add Dishes
                  </Button>
                )}
              </div>
            </header>

            {!user && isMutable && (
              <div className="flex items-center justify-between gap-3 rounded-2xl border border-primary/25 bg-surface-tint px-4 py-3 text-[13px] text-on-surface">
                <span className="inline-flex items-center gap-2">
                  <HiMiniShieldCheck className="h-4 w-4 shrink-0 text-primary" />
                  Viewing public room preview. Sign in so Genie can enforce your personal diet &amp; allergen guardrails.
                </span>
                <Button variant="primary" size="sm" onClick={() => navigate('/auth')}>
                  Sign In
                </Button>
              </div>
            )}

            {/* 2-Column Responsive Layout */}
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              {/* Left Column: Member Breakdown + Quick Add Picker */}
              <div className="space-y-6 lg:col-span-7">
                {/* Member Breakdown */}
                <section className="rounded-2xl border border-border-subtle bg-surface-elevated p-5 shadow-[var(--shadow-card)] space-y-4">
                  <div className="flex items-center justify-between">
                    <h2 className="font-headline text-[20px] font-semibold text-on-surface">
                      Member Breakdown
                    </h2>
                    <Badge variant="oat" mono>
                      {group.item_count} {group.item_count === 1 ? 'item' : 'items'}
                    </Badge>
                  </div>

                  {group.members.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-border-strong bg-surface p-6 text-center">
                      <p className="text-[13.5px] font-semibold text-on-surface">
                        No dishes added yet
                      </p>
                      <p className="mt-1 text-[12.5px] text-on-surface-muted">
                        Pick a safe dish below or share the invite link with friends!
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {group.members.map((member) => {
                        const memberItems = group.items.filter(
                          (it) => it.member_user_id === member.member_user_id,
                        )
                        return (
                          <div
                            key={member.member_user_id}
                            className="overflow-hidden rounded-xl border border-border-subtle bg-surface"
                          >
                            <div className="flex items-center justify-between border-b border-border-subtle/70 bg-surface-oat/50 px-3.5 py-2">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-[13.5px] font-semibold text-on-surface">
                                  {member.member_name}
                                  {member.member_user_id === group.host_user_id && (
                                    <span className="ml-1.5 text-[10.5px] font-semibold text-primary">
                                      (Host)
                                    </span>
                                  )}
                                </span>
                                <Badge variant="success">{formatDietLabel(member.member_diet)}</Badge>
                              </div>
                              <span className="font-mono text-[13px] font-semibold tabular-nums text-on-surface">
                                {formatINR(member.subtotal)}
                              </span>
                            </div>
                            <ul className="divide-y divide-border-subtle/60">
                              {memberItems.map((item) => {
                                const canDelete =
                                  isMutable &&
                                  Boolean(
                                    user &&
                                      (user.id === item.member_user_id ||
                                        user.id === group.host_user_id),
                                  )
                                return (
                                  <li
                                    key={item.id}
                                    className="flex items-center justify-between gap-2 px-3.5 py-2.5 text-[13px]"
                                  >
                                    <div className="flex min-w-0 items-center gap-2">
                                      <FoodThumb
                                        src={item.image_url}
                                        alt={item.dish_name}
                                        kind="dish"
                                        className="h-9 w-9 shrink-0 rounded-lg object-cover border border-border-subtle"
                                      />
                                      <VegIndicator vegType={item.veg_type} />
                                      <span className="font-mono text-[12px] font-semibold text-on-surface-muted">
                                        {item.quantity}×
                                      </span>
                                      <span className="truncate font-medium text-on-surface">
                                        {item.dish_name}
                                      </span>
                                    </div>
                                    <div className="flex shrink-0 items-center gap-2.5">
                                      <span className="font-mono text-[12.5px] tabular-nums text-on-surface">
                                        {formatINR(item.line_total)}
                                      </span>
                                      {canDelete && (
                                        <button
                                          type="button"
                                          aria-label={`Remove ${item.dish_name}`}
                                          disabled={busyItemId === item.id}
                                          onClick={() =>
                                            setConfirmRemoveItem({ id: item.id, name: item.dish_name })
                                          }
                                          className="text-on-surface-muted hover:text-error disabled:opacity-50"
                                        >
                                          <HiMiniTrash className="h-4 w-4" />
                                        </button>
                                      )}
                                    </div>
                                  </li>
                                )
                              })}
                            </ul>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </section>

                {/* Quick Add Safe Dish Picker */}
                {isMutable && (
                  <section className="rounded-2xl border border-border-subtle bg-surface-elevated p-5 shadow-[var(--shadow-card)] space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h2 className="font-headline text-[20px] font-semibold text-on-surface">
                          Quick Add Safe Dish
                        </h2>
                        <p className="text-[12px] text-on-surface-muted">
                          {group.restaurant_name
                            ? `Locked to ${group.restaurant_name}`
                            : `Open kitchens in ${group.city}`}
                        </p>
                      </div>
                      {!group.restaurant_id && restaurants.length > 0 && (
                        <select
                          value={selectedRestId}
                          onChange={(e) => setSelectedRestId(e.target.value)}
                          className="rounded-xl border border-border-subtle bg-surface px-3 py-1.5 text-[12.5px] font-semibold text-on-surface focus:border-primary focus:outline-none"
                        >
                          {restaurants.map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.name} ({r.cuisine})
                            </option>
                          ))}
                        </select>
                      )}
                    </div>

                    {/* Inline Guardrail Error + Safe Alternatives */}
                    {guardrailBlock && (
                      <div className="space-y-2.5 rounded-xl border border-error/30 bg-error-container p-3.5 text-[12.5px] text-on-error-container">
                        <div className="flex items-start gap-2">
                          <HiMiniExclamationTriangle className="mt-0.5 h-4 w-4 shrink-0 text-error" />
                          <div>
                            <p className="font-mono text-[11px] font-semibold">
                              {guardrailBlock.code}
                            </p>
                            <p className="mt-0.5">{guardrailBlock.message}</p>
                          </div>
                        </div>
                        {guardrailBlock.alternatives.length > 0 && (
                          <div className="rounded-lg border border-border-subtle bg-surface-elevated p-2.5 text-on-surface space-y-1.5">
                            <p className="text-[11px] font-semibold text-success">
                              Safe Alternatives
                            </p>
                            {guardrailBlock.alternatives.map((alt) => (
                              <div
                                key={alt.dish_id}
                                className="flex items-center justify-between gap-2 text-[12px]"
                              >
                                <span className="truncate font-medium">
                                  {alt.name} · {formatINR(alt.price)}
                                </span>
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  loading={busyDishId === alt.dish_id}
                                  onClick={() => void handleAddGroupDish(alt.dish_id)}
                                >
                                  + Add
                                </Button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {loadingDishes ? (
                      <div className="flex justify-center py-6">
                        <TbLoader2 className="h-5 w-5 animate-spin text-primary" />
                      </div>
                    ) : (
                      <div className="space-y-2 max-h-96 overflow-y-auto pr-1 scrollbar-thin">
                        {menuDishes.map((dish) => (
                          <div
                            key={dish.id}
                            className={`flex items-center justify-between gap-3 rounded-xl border p-3 ${
                              !dish.is_safe_for_user
                                ? 'border-error/25 bg-error-container/30'
                                : 'border-border-subtle bg-surface'
                            }`}
                          >
                            <FoodThumb
                              src={dish.image_url}
                              alt={dish.name}
                              kind="dish"
                              className="h-12 w-12 shrink-0 rounded-xl object-cover border border-border-subtle"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <VegIndicator vegType={dish.veg_type} />
                                <span className="truncate text-[13.5px] font-semibold text-on-surface">
                                  {dish.name}
                                </span>
                                <DietBadge
                                  vegType={dish.veg_type}
                                  jainFriendly={dish.jain_friendly}
                                />
                              </div>
                              <p className="mt-0.5 font-mono text-[12px] tabular-nums text-on-surface-muted">
                                {formatINR(dish.price)}
                                {!dish.is_safe_for_user && dish.blocked_reasons.length > 0 && (
                                  <span className="ml-2 font-sans text-on-error-container">
                                    · {dish.blocked_reasons[0]}
                                  </span>
                                )}
                              </p>
                            </div>
                            <Button
                              variant={dish.is_safe_for_user ? 'primary' : 'secondary'}
                              size="sm"
                              disabled={!dish.is_available}
                              loading={busyDishId === dish.id}
                              onClick={() => void handleAddGroupDish(dish.id)}
                              className="shrink-0"
                            >
                              <HiMiniPlus className="h-3.5 w-3.5" />
                              Add
                            </Button>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                )}
              </div>

              {/* Right Column: Group Bill Summary + Host Controls */}
              <div className="lg:col-span-5">
                <div className="sticky top-24 rounded-2xl border border-border-subtle bg-surface-elevated p-5 shadow-[var(--shadow-card)] space-y-4">
                  <div className="flex items-center justify-between">
                    <h2 className="flex items-center gap-2 font-headline text-[20px] font-semibold text-on-surface">
                      <TbReceipt className="h-5 w-5 text-primary" />
                      Group Bill Summary
                    </h2>
                    {group.requires_high_value_confirm && (
                      <Badge variant="warning">&gt; ₹2,000</Badge>
                    )}
                  </div>

                  {group.requires_high_value_confirm && isMutable && (
                    <div className="flex items-start gap-2 rounded-xl border border-warning/35 bg-warning-container p-3 text-[12px] text-on-warning-container">
                      <HiMiniExclamationTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                      <span>
                        Group total exceeds ₹2,000 — host will complete double-confirmation before placement.
                      </span>
                    </div>
                  )}

                  <div className="space-y-2 rounded-xl bg-surface-oat/55 p-4 text-[13px]">
                    <div className="flex justify-between text-on-surface-muted">
                      <span>Subtotal</span>
                      <span className="font-mono tabular-nums">{formatINR(group.subtotal)}</span>
                    </div>
                    <div className="flex justify-between text-on-surface-muted">
                      <span>Delivery Fee</span>
                      <span className="font-mono tabular-nums">
                        {formatINR(group.delivery_fee)}
                      </span>
                    </div>
                    <div className="flex justify-between text-on-surface-muted">
                      <span>5% GST</span>
                      <span className="font-mono tabular-nums">{formatINR(group.taxes)}</span>
                    </div>
                    <div className="flex justify-between border-t border-border-strong pt-2.5 text-[16px] font-semibold text-on-surface">
                      <span>Total</span>
                      <span className="font-mono tabular-nums">
                        {formatINR(group.total_amount)}
                      </span>
                    </div>
                  </div>

                  {group.eta_minutes != null && (
                    <div className="flex items-center gap-2 rounded-xl border border-border-subtle bg-surface px-3.5 py-2.5 text-[12.5px] text-on-surface-muted">
                      <TbClock className="h-4 w-4 text-primary shrink-0" />
                      <span>
                        Estimated delivery:{' '}
                        <span className="font-mono font-semibold text-on-surface">
                          {formatEta(group.eta_minutes)}
                        </span>
                      </span>
                    </div>
                  )}

                  {group.status === 'PLACED' && group.placed_order_id && (
                    <div className="rounded-xl border border-success/30 bg-success-container p-4 space-y-2 text-[13px] text-on-success-container">
                      <p className="flex items-center gap-1.5 font-semibold">
                        <HiMiniCheckCircle className="h-4 w-4 text-success" />
                        Order Placed · {group.placed_order_id}
                      </p>
                      <Button
                        variant="success"
                        size="sm"
                        className="w-full"
                        onClick={() => navigate('/orders')}
                      >
                        Track Live Order
                      </Button>
                    </div>
                  )}

                  {group.status === 'CANCELLED' && (
                    <div className="rounded-xl border border-error/25 bg-error-container p-4 text-[13px] font-medium text-on-error-container flex items-center gap-2">
                      <HiMiniXCircle className="h-4 w-4 shrink-0 text-error" />
                      This group order has been cancelled.
                    </div>
                  )}

                  {/* Host Controls (only visible to host) */}
                  {isHost && isMutable && (
                    <div className="space-y-2 border-t border-border-subtle pt-4">
                      <Button
                        variant="primary"
                        size="lg"
                        className="w-full"
                        disabled={group.item_count === 0}
                        loading={previewLoading}
                        onClick={() => void handleHostPreview()}
                      >
                        <TbReceipt className="h-4 w-4" />
                        Preview &amp; Place Group Order
                      </Button>
                      <Button
                        variant="danger"
                        size="sm"
                        className="w-full"
                        loading={cancelLoading}
                        onClick={() => void handleHostCancel()}
                      >
                        Cancel Group
                      </Button>
                    </div>
                  )}

                  {!isHost && isMutable && (
                    <p className="text-center text-[12px] text-on-surface-muted">
                      Waiting for the group host to preview &amp; place the order.
                    </p>
                  )}
                </div>
              </div>
            </div>
          </>
        )}
      </div>

      {activePreview && (
        <OrderConfirmModal
          preview={activePreview}
          loading={placeLoading}
          onClose={() => setActivePreview(null)}
          onConfirm={handleHostPlace}
        />
      )}

      <ConfirmDialog
        open={Boolean(confirmRemoveItem)}
        title={`Remove "${confirmRemoveItem?.name ?? 'item'}"?`}
        description="This item will be removed from the shared group cart."
        confirmLabel="Yes, Remove"
        tone="danger"
        loading={Boolean(confirmRemoveItem && busyItemId === confirmRemoveItem.id)}
        onCancel={() => setConfirmRemoveItem(null)}
        onConfirm={() => {
          if (!confirmRemoveItem) return
          const targetId = confirmRemoveItem.id
          void handleDeleteGroupItem(targetId).finally(() => setConfirmRemoveItem(null))
        }}
      />
    </CustomerShell>
  )
}
