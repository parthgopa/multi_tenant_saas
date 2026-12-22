import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import {
  HiMiniBellAlert,
  HiMiniCheckCircle,
  HiMiniClipboardDocument,
  HiMiniExclamationTriangle,
  HiMiniMinus,
  HiMiniPlus,
  HiMiniShieldCheck,
  HiMiniTrash,
  HiMiniUserGroup,
  HiMiniXCircle,
} from 'react-icons/hi2'
import { TbArrowRight, TbClock, TbExternalLink, TbLoader2, TbReceipt } from 'react-icons/tb'
import { CustomerShell } from '../components/layout/CustomerShell'
import { OrderConfirmModal } from '../components/layout/OrderConfirmModal'
import { AllergenBadge, Badge, DietBadge, VegIndicator } from '../components/ui/Badge'
import { Button } from '../components/ui/Button'
import { Chip } from '../components/ui/Chip'
import { ConfirmDialog } from '../components/ui/ConfirmDialog'
import { FoodThumb } from '../components/ui/FoodThumb'
import type { ToastMessage } from '../components/ui/Toast'
import { useAuth } from '../context/AuthContext'
import { ApiError, apiRequest } from '../lib/api'
import {
  buildWsUrl,
  formatAllergenLabel,
  formatDietLabel,
  formatEta,
  formatINR,
  formatRelativeTime,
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
    restaurant_image_url: gp.restaurant_image_url,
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
  }
}

/** Extract GRP-XXXXXX whether the user pasted a bare room code or a full invite URL. */
function extractRoomCode(raw: string): string {
  const trimmed = raw.trim().toUpperCase()
  const urlMatch = trimmed.match(/GRP-[A-Z0-9]{4,12}/)
  if (urlMatch) return urlMatch[0]
  return trimmed
}

function friendlyGuardrailTitle(code: string): string {
  if (code === 'ALLERGEN_BLOCKED') return 'Blocked for your allergen safety'
  if (code === 'DIET_VIOLATION') return 'Doesn’t match your dietary profile'
  if (code === 'DIFFERENT_RESTAURANT_IN_CART') return 'Locked to another restaurant'
  if (code === 'RESTAURANT_CLOSED') return 'Restaurant is currently closed'
  return 'Couldn’t add this dish'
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
  const [allowMemberCheckout, setAllowMemberCheckout] = useState(true)
  const [joinCode, setJoinCode] = useState('')
  const [creating, setCreating] = useState(false)
  const [myGroups, setMyGroups] = useState<GroupOrder[]>([])
  const [loadingMyGroups, setLoadingMyGroups] = useState(false)

  // Active room state (/group/:code)
  const [group, setGroup] = useState<GroupOrder | null>(null)
  const [loadingGroup, setLoadingGroup] = useState(false)
  const [groupError, setGroupError] = useState<string | null>(null)

  // Dish picker state
  const [restaurants, setRestaurants] = useState<RestaurantSummary[]>([])
  const [selectedRestId, setSelectedRestId] = useState<string>('')
  const [menuDishes, setMenuDishes] = useState<Dish[]>([])
  const [dishFilter, setDishFilter] = useState<'all' | 'safe'>('all')
  const [loadingDishes, setLoadingDishes] = useState(false)
  const [busyDishId, setBusyDishId] = useState<string | null>(null)
  const [busyItemId, setBusyItemId] = useState<number | null>(null)
  const [confirmRemoveItem, setConfirmRemoveItem] = useState<{ id: number; name: string } | null>(null)
  const [guardrailBlock, setGuardrailBlock] = useState<{
    code: string
    message: string
    alternatives: SafeAlternative[]
  } | null>(null)

  // Host/member checkout & permission state
  const [previewLoading, setPreviewLoading] = useState(false)
  const [placeLoading, setPlaceLoading] = useState(false)
  const [cancelLoading, setCancelLoading] = useState(false)
  const [permLoading, setPermLoading] = useState(false)
  const [requestOrderLoading, setRequestOrderLoading] = useState(false)
  const [activePreview, setActivePreview] = useState<OrderPreview | null>(null)

  const redirectToAuthWithNext = useCallback(
    (targetPath?: string) => {
      const next = targetPath || (routeCode ? `/group/${routeCode.trim().toUpperCase()}` : '/group')
      navigate(`/auth?next=${encodeURIComponent(next)}`)
    },
    [navigate, routeCode],
  )

  const loadMyGroups = useCallback(async () => {
    if (!token) {
      setMyGroups([])
      return
    }
    setLoadingMyGroups(true)
    try {
      const list = await apiRequest<GroupOrder[]>('/api/group-orders')
      setMyGroups(Array.isArray(list) ? list : [])
    } catch {
      setMyGroups([])
    } finally {
      setLoadingMyGroups(false)
    }
  }, [token])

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
      void loadMyGroups()
      return
    }
    void loadGroup(routeCode)
  }, [routeCode, loadGroup, loadMyGroups])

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
          const payload = JSON.parse(event.data) as {
            type?: string
            event?: string
            data?: { message?: string; event_type?: string }
          }
          const kind = payload.data?.event_type || payload.type || payload.event || ''
          if (
            kind === 'group_updated' ||
            kind === 'group_order_placed' ||
            kind === 'group_cancelled' ||
            kind === 'group_order_requested'
          ) {
            void loadGroup(normCode)
            if (kind === 'group_order_placed') {
              showToast('success', 'The group order has been placed!')
            } else if (kind === 'group_cancelled') {
              showToast('info', 'This group order was cancelled.')
            } else if (kind === 'group_order_requested' && payload.data?.message) {
              showToast('info', payload.data.message)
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

  const visibleDishes = useMemo(() => {
    if (dishFilter === 'safe') return menuDishes.filter((d) => d.is_safe_for_user)
    return menuDishes
  }, [menuDishes, dishFilter])

  const handleCreateRoom = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!user || !token) {
      redirectToAuthWithNext('/group')
      return
    }
    setCreating(true)
    try {
      const created = await apiRequest<GroupOrder>('/api/group-orders', {
        method: 'POST',
        body: {
          title: newTitle.trim() || `${user.full_name.split(' ')[0]}'s Group Feast`,
          allow_member_checkout: allowMemberCheckout,
        },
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
    const cleaned = extractRoomCode(joinCode)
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
      redirectToAuthWithNext(`/group/${group.code}`)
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
          // Only show alternatives strictly from this locked restaurant (defense-in-depth)
          const safeAlts = group.restaurant_id
            ? err.safeAlternatives.filter((a) => a.restaurant_id === group.restaurant_id)
            : err.safeAlternatives
          setGuardrailBlock({
            code: err.errorCode,
            message: err.message,
            alternatives: safeAlts,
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

  const handleUpdateGroupItemQty = async (itemId: number, nextQty: number) => {
    if (!group) return
    setBusyItemId(itemId)
    try {
      const updated = await apiRequest<GroupOrder>(
        `/api/group-orders/${encodeURIComponent(group.code)}/items/${itemId}`,
        {
          method: 'PATCH',
          body: { quantity: Math.max(0, Math.min(20, nextQty)) },
        },
      )
      setGroup(updated)
    } catch (err) {
      showToast('error', err instanceof ApiError ? err.message : 'Failed to update quantity.')
    } finally {
      setBusyItemId(null)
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

  const handleToggleMemberCheckout = async () => {
    if (!group) return
    setPermLoading(true)
    const next = !(group.allow_member_checkout ?? true)
    try {
      const updated = await apiRequest<GroupOrder>(
        `/api/group-orders/${encodeURIComponent(group.code)}/permissions`,
        {
          method: 'PATCH',
          body: { allow_member_checkout: next },
        },
      )
      setGroup(updated)
      showToast(
        'success',
        next
          ? 'Any member can now place this group order.'
          : 'Checkout is now restricted to host only.',
      )
    } catch (err) {
      showToast('error', err instanceof ApiError ? err.message : 'Could not update permission.')
    } finally {
      setPermLoading(false)
    }
  }

  const handleRequestHostToOrder = async () => {
    if (!group) return
    if (!user || !token) {
      redirectToAuthWithNext(`/group/${group.code}`)
      return
    }
    setRequestOrderLoading(true)
    try {
      const updated = await apiRequest<GroupOrder>(
        `/api/group-orders/${encodeURIComponent(group.code)}/request-order`,
        { method: 'POST' },
      )
      setGroup(updated)
      showToast('success', 'Request sent! The host has been notified.')
    } catch (err) {
      showToast('error', err instanceof ApiError ? err.message : 'Could not send request.')
    } finally {
      setRequestOrderLoading(false)
    }
  }

  const handlePreviewOrder = async () => {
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

  const handlePlaceOrder = async (highValueConfirmed: boolean) => {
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
    const activeRooms = myGroups.filter(
      (g) => !g.is_expired && (g.status === 'OPEN' || g.status === 'PREVIEWED'),
    )
    const pastRooms = myGroups.filter(
      (g) => g.is_expired || g.status === 'PLACED' || g.status === 'CANCELLED',
    )

    return (
      <CustomerShell
        toast={toast}
        onDismissToast={() => setToast(null)}
        onShowToast={showToast}
      >
        <div className="mx-auto max-w-4xl px-4 py-10 sm:px-6 space-y-10">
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

          <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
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

              <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-border-subtle bg-surface px-3.5 py-2.5 text-[12.5px]">
                <input
                  type="checkbox"
                  checked={allowMemberCheckout}
                  onChange={(e) => setAllowMemberCheckout(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-primary"
                />
                <span>
                  <span className="font-semibold text-on-surface">
                    Allow members to place the order
                  </span>
                  <span className="block text-[11.5px] text-on-surface-muted">
                    When off, only you (host) can place the order and friends can click &ldquo;Ask Host to Order&rdquo;.
                  </span>
                </span>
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
                  Join by Room Code or Link
                </h2>
                <p className="mt-1 text-[13px] text-on-surface-muted">
                  Paste the invite code (e.g. GRP-A1B2C3) or the full group link shared by your host.
                </p>
              </div>
              <label className="block text-[12px] font-semibold text-on-surface-muted">
                Room Code or Invite URL
                <input
                  type="text"
                  value={joinCode}
                  onChange={(e) => setJoinCode(e.target.value)}
                  placeholder="GRP-XXXXXX or https://.../group/GRP-XXXXXX"
                  className="mt-1.5 w-full rounded-xl border border-border-subtle bg-surface px-3.5 py-2.5 font-mono text-[13.5px] text-on-surface placeholder:text-on-surface-muted/70 focus:border-primary focus:outline-none"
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

          {/* Saved PostgreSQL Group Orders (fixes missing rooms after login/logout!) */}
          {user && (
            <section className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="font-headline text-[22px] font-semibold text-on-surface">
                  My Group Orders
                </h2>
                <span className="font-mono text-[12px] text-on-surface-muted">
                  {myGroups.length} saved
                </span>
              </div>

              {loadingMyGroups ? (
                <div className="flex justify-center py-8">
                  <TbLoader2 className="h-5 w-5 animate-spin text-primary" />
                </div>
              ) : myGroups.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-border-strong bg-surface-elevated p-8 text-center text-[13px] text-on-surface-muted">
                  No group orders yet. Create a room or paste an invite link above to get started!
                </div>
              ) : (
                <div className="space-y-5">
                  {activeRooms.length > 0 && (
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                      {activeRooms.map((g) => (
                        <button
                          key={g.code}
                          type="button"
                          onClick={() => navigate(`/group/${g.code}`)}
                          className="group flex flex-col gap-2 rounded-2xl border border-primary/25 bg-surface-elevated p-4 text-left shadow-[var(--shadow-card)] transition hover:-translate-y-0.5 hover:border-primary/50"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5">
                              <Badge variant="primary" mono>
                                {g.status}
                              </Badge>
                              <Badge variant="oat" mono>
                                {g.code}
                              </Badge>
                            </div>
                            <Badge variant={g.host_user_id === user.id ? 'success' : 'default'}>
                              {g.host_user_id === user.id ? 'Host' : 'Joined'}
                            </Badge>
                          </div>
                          <h3 className="font-headline text-[18px] font-semibold text-on-surface group-hover:text-primary">
                            {g.title}
                          </h3>
                          <p className="text-[12.5px] text-on-surface-muted">
                            {g.restaurant_name || 'Pick a kitchen'} · {g.members.length}{' '}
                            {g.members.length === 1 ? 'member' : 'members'} · {g.item_count} item(s)
                          </p>
                          <div className="mt-1 flex items-center justify-between border-t border-border-subtle/70 pt-2 text-[12px]">
                            <span className="font-mono font-semibold text-on-surface tabular-nums">
                              {formatINR(g.total_amount)}
                            </span>
                            <span className="inline-flex items-center gap-1 font-semibold text-primary">
                              Open Room
                              <TbArrowRight className="h-3.5 w-3.5" />
                            </span>
                          </div>
                        </button>
                      ))}
                    </div>
                  )}

                  {pastRooms.length > 0 && (
                    <div className="space-y-2">
                      <p className="text-[12px] font-semibold uppercase tracking-[0.06em] text-on-surface-muted">
                        Past &amp; Expired Rooms
                      </p>
                      <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                        {pastRooms.map((g) => (
                          <button
                            key={g.code}
                            type="button"
                            onClick={() => navigate(`/group/${g.code}`)}
                            className="flex items-center justify-between gap-3 rounded-xl border border-border-subtle bg-surface-elevated px-4 py-3 text-left transition hover:border-border-strong"
                          >
                            <div className="min-w-0">
                              <p className="truncate text-[13.5px] font-semibold text-on-surface">
                                {g.title}
                              </p>
                              <p className="text-[11.5px] text-on-surface-muted">
                                {g.code} · {g.restaurant_name || g.city} · {formatRelativeTime(g.updated_at)}
                              </p>
                            </div>
                            <Badge
                              variant={
                                g.status === 'PLACED'
                                  ? 'success'
                                  : g.status === 'CANCELLED'
                                    ? 'error'
                                    : 'oat'
                              }
                            >
                              {g.is_expired && g.status === 'OPEN' ? 'EXPIRED' : g.status}
                            </Badge>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </section>
          )}
        </div>
      </CustomerShell>
    )
  }

  // Active room view: /group/:code
  const isHost = Boolean(user && group && user.id === group.host_user_id)
  const memberCheckoutAllowed = Boolean(group?.allow_member_checkout ?? true)
  const canCheckout = Boolean(user && (isHost || memberCheckoutAllowed))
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
                <div className="flex flex-wrap items-center gap-1.5 text-[13px] text-on-surface-muted">
                  <span>{group.city}</span>
                  <span>·</span>
                  {group.restaurant_name ? (
                    <a
                      href={`/restaurants/${encodeURIComponent(group.restaurant_slug || group.restaurant_id || '')}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-semibold text-primary hover:underline"
                    >
                      Locked to {group.restaurant_name}
                      <TbExternalLink className="h-3.5 w-3.5" />
                    </a>
                  ) : (
                    <span>Pick any open kitchen</span>
                  )}
                  <span>·</span>
                  <span className="font-mono tabular-nums">{group.members.length}</span>
                  <span>{group.members.length === 1 ? 'member' : 'members'}</span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button variant="secondary" size="sm" onClick={() => void handleCopyInvite()}>
                  <HiMiniClipboardDocument className="h-4 w-4 text-primary" />
                  Copy Invite Link
                </Button>
                {!user && (
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => redirectToAuthWithNext(`/group/${group.code}`)}
                  >
                    Sign In to Add Dishes
                  </Button>
                )}
              </div>
            </header>

            {/* Live "Ask Host to Order" Notification Banner */}
            {isHost && isMutable && group.order_request_by_name && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-primary/35 bg-surface-tint px-4 py-3 text-[13px] text-on-surface">
                <span className="inline-flex items-center gap-2 font-semibold">
                  <HiMiniBellAlert className="h-4.5 w-4.5 text-primary shrink-0" />
                  {group.order_request_by_name} is ready and asked you to place the order!
                </span>
                <Button variant="primary" size="sm" onClick={() => void handlePreviewOrder()}>
                  Review &amp; Place Now
                </Button>
              </div>
            )}

            {!user && isMutable && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-primary/25 bg-surface-tint px-4 py-3 text-[13px] text-on-surface">
                <span className="inline-flex items-center gap-2">
                  <HiMiniShieldCheck className="h-4 w-4 shrink-0 text-primary" />
                  Viewing public room preview. Sign in to return straight to this room with your personal diet &amp; allergen guardrails.
                </span>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => redirectToAuthWithNext(`/group/${group.code}`)}
                >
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
                            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle/70 bg-surface-oat/50 px-3.5 py-2">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-[13.5px] font-semibold text-on-surface">
                                  {member.member_name}
                                  {member.member_user_id === group.host_user_id && (
                                    <span className="ml-1.5 text-[10.5px] font-semibold text-primary">
                                      (Host)
                                    </span>
                                  )}
                                </span>
                                <Badge variant="success">{formatDietLabel(member.member_diet)}</Badge>
                                {(member.member_allergens ?? []).map((a) => (
                                  <AllergenBadge key={a} allergen={a} />
                                ))}
                              </div>
                              <span className="font-mono text-[13px] font-semibold tabular-nums text-on-surface">
                                {formatINR(member.subtotal)}
                              </span>
                            </div>
                            <ul className="divide-y divide-border-subtle/60">
                              {memberItems.map((item) => {
                                const canEditItem =
                                  isMutable &&
                                  Boolean(
                                    user &&
                                      (user.id === item.member_user_id ||
                                        user.id === group.host_user_id ||
                                        memberCheckoutAllowed),
                                  )
                                return (
                                  <li
                                    key={item.id}
                                    className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-[13px]"
                                  >
                                    <div className="flex min-w-0 flex-1 items-center gap-2">
                                      <FoodThumb
                                        src={item.image_url}
                                        alt={item.dish_name}
                                        kind="dish"
                                        className="h-9 w-9 shrink-0 rounded-lg object-cover border border-border-subtle"
                                      />
                                      <VegIndicator vegType={item.veg_type} />
                                      {!canEditItem && (
                                        <span className="font-mono text-[12px] font-semibold text-on-surface-muted">
                                          {item.quantity}×
                                        </span>
                                      )}
                                      <span className="truncate font-medium text-on-surface">
                                        {item.dish_name}
                                      </span>
                                    </div>
                                    <div className="flex shrink-0 items-center gap-2.5">
                                      {canEditItem && (
                                        <div className="inline-flex items-center rounded-lg border border-border-strong bg-surface-elevated">
                                          <button
                                            type="button"
                                            aria-label={`Decrease quantity of ${item.dish_name}`}
                                            disabled={busyItemId === item.id}
                                            onClick={() => {
                                              if (item.quantity <= 1) {
                                                setConfirmRemoveItem({
                                                  id: item.id,
                                                  name: item.dish_name,
                                                })
                                              } else {
                                                void handleUpdateGroupItemQty(
                                                  item.id,
                                                  item.quantity - 1,
                                                )
                                              }
                                            }}
                                            className="flex h-7 w-7 items-center justify-center rounded-l-lg text-on-surface hover:bg-surface-oat disabled:opacity-50"
                                          >
                                            <HiMiniMinus className="h-3.5 w-3.5" />
                                          </button>
                                          <span className="w-6 text-center font-mono text-[12px] font-semibold tabular-nums">
                                            {item.quantity}
                                          </span>
                                          <button
                                            type="button"
                                            aria-label={`Increase quantity of ${item.dish_name}`}
                                            disabled={busyItemId === item.id || item.quantity >= 20}
                                            onClick={() =>
                                              void handleUpdateGroupItemQty(
                                                item.id,
                                                item.quantity + 1,
                                              )
                                            }
                                            className="flex h-7 w-7 items-center justify-center rounded-r-lg text-on-surface hover:bg-surface-oat disabled:opacity-50"
                                          >
                                            <HiMiniPlus className="h-3.5 w-3.5" />
                                          </button>
                                        </div>
                                      )}
                                      <span className="w-16 text-right font-mono text-[12.5px] tabular-nums text-on-surface">
                                        {formatINR(item.line_total)}
                                      </span>
                                      {canEditItem && (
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

                    {/* Personal Active Guardrails Strip (unique per logged-in profile!) */}
                    {user && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-success/25 bg-success-container/40 px-3.5 py-2.5">
                        <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
                          <HiMiniShieldCheck className="h-4 w-4 text-success shrink-0" />
                          <span className="font-semibold text-on-surface">Your guardrails:</span>
                          <Badge variant="success">{formatDietLabel(user.diet)}</Badge>
                          {user.allergens && user.allergens.length > 0 ? (
                            user.allergens.map((a) => (
                              <AllergenBadge key={a} allergen={a} />
                            ))
                          ) : (
                            <span className="text-[11.5px] text-on-surface-muted">No allergen blocks</span>
                          )}
                        </div>
                        <div className="flex items-center gap-1">
                          <Chip
                            active={dishFilter === 'all'}
                            onClick={() => setDishFilter('all')}
                          >
                            All
                          </Chip>
                          <Chip
                            active={dishFilter === 'safe'}
                            tone="success"
                            onClick={() => setDishFilter('safe')}
                          >
                            Safe for Me
                          </Chip>
                        </div>
                      </div>
                    )}

                    {/* Friendly Guardrail Block + Same-Restaurant Safe Alternatives */}
                    {guardrailBlock && (
                      <div className="space-y-2.5 rounded-xl border border-error/30 bg-error-container p-3.5 text-[12.5px] text-on-error-container">
                        <div className="flex items-start gap-2">
                          <HiMiniExclamationTriangle className="mt-0.5 h-4 w-4 shrink-0 text-error" />
                          <div>
                            <p className="font-semibold">
                              {friendlyGuardrailTitle(guardrailBlock.code)}
                            </p>
                            <p className="mt-0.5">{guardrailBlock.message}</p>
                          </div>
                        </div>
                        {guardrailBlock.alternatives.length > 0 ? (
                          <div className="rounded-lg border border-border-subtle bg-surface-elevated p-2.5 text-on-surface space-y-1.5">
                            <p className="text-[11px] font-semibold text-success">
                              Safe alternatives at {group.restaurant_name || 'this restaurant'}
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
                        ) : (
                          group.restaurant_name && (
                            <p className="text-[11.5px] opacity-90">
                              No other dishes from {group.restaurant_name} match your exact diet/allergen profile.
                            </p>
                          )
                        )}
                      </div>
                    )}

                    {loadingDishes ? (
                      <div className="flex justify-center py-6">
                        <TbLoader2 className="h-5 w-5 animate-spin text-primary" />
                      </div>
                    ) : visibleDishes.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-border-strong bg-surface p-6 text-center text-[13px] text-on-surface-muted">
                        No dishes from this kitchen match your {user ? formatDietLabel(user.diet) : ''} filter.
                      </div>
                    ) : (
                      <div className="space-y-2 max-h-96 overflow-y-auto pr-1 scrollbar-thin">
                        {visibleDishes.map((dish) => (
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
                                {dish.allergens.map((a) => (
                                  <span
                                    key={a}
                                    className="rounded-full bg-surface-oat px-1.5 py-0.5 text-[10px] font-medium text-on-surface-muted"
                                  >
                                    {formatAllergenLabel(a)}
                                  </span>
                                ))}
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

              {/* Right Column: Group Bill Summary + Permissions + Checkout Controls */}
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
                        Group total exceeds ₹2,000 — double-confirmation is required before placement.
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

                  {/* Host Permission Toggle */}
                  {isHost && isMutable && (
                    <label className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-border-subtle bg-surface px-3.5 py-2.5 text-[12.5px]">
                      <div>
                        <p className="font-semibold text-on-surface">Allow members to place order</p>
                        <p className="text-[11px] text-on-surface-muted">
                          Let joined friends check out when ready
                        </p>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={memberCheckoutAllowed}
                        disabled={permLoading}
                        onClick={() => void handleToggleMemberCheckout()}
                        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
                          memberCheckoutAllowed ? 'bg-success' : 'bg-border-strong'
                        }`}
                      >
                        <span
                          className={`inline-block h-4.5 w-4.5 transform rounded-full bg-white shadow-sm transition-transform ${
                            memberCheckoutAllowed ? 'translate-x-5.5' : 'translate-x-1'
                          }`}
                        />
                      </button>
                    </label>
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

                  {/* Checkout / Ask-Host Controls */}
                  {isMutable && canCheckout && (
                    <div className="space-y-2 border-t border-border-subtle pt-4">
                      <Button
                        variant="primary"
                        size="lg"
                        className="w-full"
                        disabled={group.item_count === 0}
                        loading={previewLoading}
                        onClick={() => void handlePreviewOrder()}
                      >
                        <TbReceipt className="h-4 w-4" />
                        Preview &amp; Place Group Order
                      </Button>
                      {isHost && (
                        <Button
                          variant="danger"
                          size="sm"
                          className="w-full"
                          loading={cancelLoading}
                          onClick={() => void handleHostCancel()}
                        >
                          Cancel Group
                        </Button>
                      )}
                    </div>
                  )}

                  {isMutable && !canCheckout && user && (
                    <div className="space-y-2 border-t border-border-subtle pt-4 text-center">
                      <p className="text-[12px] text-on-surface-muted">
                        Only the host can place this order right now.
                      </p>
                      <Button
                        variant="secondary"
                        size="md"
                        className="w-full"
                        disabled={group.item_count === 0}
                        loading={requestOrderLoading}
                        onClick={() => void handleRequestHostToOrder()}
                      >
                        <HiMiniBellAlert className="h-4 w-4 text-primary" />
                        Ask Host to Order
                      </Button>
                    </div>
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
          onConfirm={handlePlaceOrder}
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
