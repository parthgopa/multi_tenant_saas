import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  HiMiniArrowPath,
  HiMiniCheckCircle,
  HiMiniChevronDown,
  HiMiniChevronUp,
  HiMiniClock,
  HiMiniMapPin,
  HiMiniShieldCheck,
  HiMiniShoppingBag,
  HiMiniSparkles,
  HiMiniStar,
  HiMiniXCircle,
  HiOutlineStar,
} from 'react-icons/hi2'
import { TbLeaf, TbReceipt, TbRefresh, TbWifi, TbWifiOff } from 'react-icons/tb'
import { CustomerShell } from '../components/layout/CustomerShell'
import { Badge } from '../components/ui/Badge'
import { Button } from '../components/ui/Button'
import { Chip } from '../components/ui/Chip'
import { FoodThumb } from '../components/ui/FoodThumb'
import type { ToastMessage } from '../components/ui/Toast'
import { DEMO_PERSONAS, useAuth, type DemoPersona } from '../context/AuthContext'
import { useCart } from '../context/CartContext'
import { ApiError, apiRequest } from '../lib/api'
import {
  ORDER_STEPS,
  buildWsUrl,
  formatAllergenLabel,
  formatDietLabel,
  formatEta,
  formatINR,
  formatOrderStatus,
  formatRelativeTime,
  formatTimeShort,
  getOrderStepIndex,
} from '../lib/format'
import { ALLERGENS, CITIES, type DietType, type Order, type OrderStatus } from '../types/api'

const DIET_OPTIONS: DietType[] = ['veg', 'jain', 'eggetarian', 'nonveg']

function isActiveOrder(status: OrderStatus): boolean {
  return status !== 'DELIVERED' && status !== 'CANCELLED'
}

function getOrderStatusBadgeVariant(
  status: OrderStatus,
): 'primary' | 'success' | 'warning' | 'error' | 'oat' {
  if (status === 'DELIVERED') return 'success'
  if (status === 'CANCELLED') return 'error'
  if (status === 'OUT_FOR_DELIVERY') return 'warning'
  return 'primary'
}

interface ReviewTarget {
  orderId: string
  dishId: string
  dishName: string
}

export function OrdersProfilePage() {
  const { user, token, updateProfile, switchDemoPersona } = useAuth()
  const { addItem, refreshCart, openDrawer } = useCart()
  const navigate = useNavigate()

  const [orders, setOrders] = useState<Order[]>([])
  const [loadingOrders, setLoadingOrders] = useState(true)
  const [ordersError, setOrdersError] = useState<string | null>(null)
  const [wsConnected, setWsConnected] = useState(false)
  const [cancellingId, setCancellingId] = useState<string | null>(null)
  const [reorderingId, setReorderingId] = useState<string | null>(null)
  const [expandedHistoryIds, setExpandedHistoryIds] = useState<Record<string, boolean>>({})

  // Inline dish review state
  const [reviewTarget, setReviewTarget] = useState<ReviewTarget | null>(null)
  const [reviewRating, setReviewRating] = useState(5)
  const [reviewComment, setReviewComment] = useState('')
  const [submittingReview, setSubmittingReview] = useState(false)

  // Guardrails profile editor state
  const [diet, setDiet] = useState<DietType>(user?.diet ?? 'veg')
  const [allergens, setAllergens] = useState<string[]>(user?.allergens ?? [])
  const [city, setCity] = useState<string>(user?.city ?? CITIES[0])
  const [budget, setBudget] = useState<string>(user?.budget ? String(user.budget) : '')
  const [address, setAddress] = useState<string>(user?.address ?? '')
  const [savingProfile, setSavingProfile] = useState(false)
  const [switchingPersonaId, setSwitchingPersonaId] = useState<string | null>(null)

  const [toast, setToast] = useState<ToastMessage | null>(null)
  const showToast = useCallback((tone: ToastMessage['tone'], text: string) => {
    setToast({ id: String(Date.now()), tone, text })
  }, [])

  // Sync editor whenever user profile changes (e.g. persona switch or initial fetch)
  useEffect(() => {
    if (!user) return
    setDiet(user.diet)
    setAllergens(Array.isArray(user.allergens) ? user.allergens : [])
    setCity(user.city)
    setBudget(user.budget != null ? String(user.budget) : '')
    setAddress(user.address ?? '')
  }, [user])

  const loadOrders = useCallback(async (quiet = false) => {
    if (!quiet) setLoadingOrders(true)
    setOrdersError(null)
    try {
      const data = await apiRequest<Order[]>('/api/orders')
      setOrders(Array.isArray(data) ? data : [])
    } catch (err) {
      setOrdersError(err instanceof ApiError ? err.message : 'Unable to load orders.')
    } finally {
      if (!quiet) setLoadingOrders(false)
    }
  }, [])

  useEffect(() => {
    if (!token) return
    void loadOrders()
  }, [token, loadOrders])

  // Real-time WebSocket updates for live order progress
  const wsRef = useRef<WebSocket | null>(null)
  useEffect(() => {
    if (!token) return
    let closedByCleanup = false
    let pingTimer: number | undefined

    const wsUrl = buildWsUrl(`/ws/orders?token=${encodeURIComponent(token)}`)
    const ws = new WebSocket(wsUrl)
    wsRef.current = ws

    ws.onopen = () => {
      if (closedByCleanup) return
      setWsConnected(true)
      pingTimer = window.setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send('ping')
        }
      }, 25000)
    }

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data as string) as {
          type?: string
          data?: {
            order_id?: string
            title?: string
            message?: string
            payload?: { order_id?: string; status?: OrderStatus }
          }
        }
        if (msg.type === 'connected' || msg.type === 'pong') return

        const payloadOrderId = msg.data?.payload?.order_id ?? msg.data?.order_id
        const payloadStatus = msg.data?.payload?.status

        if (payloadOrderId && payloadStatus) {
          setOrders((prev) =>
            prev.map((order) =>
              order.order_id === payloadOrderId
                ? {
                    ...order,
                    status: payloadStatus,
                    cancellable:
                      payloadStatus === 'PLACED' ||
                      payloadStatus === 'ACCEPTED' ||
                      payloadStatus === 'PREPARING',
                  }
                : order,
            ),
          )
        }
        if (msg.data?.message) {
          showToast('info', msg.data.message)
        }
        // Refresh full server-authoritative order list for ETA & status_history
        void loadOrders(true)
      } catch {
        // ignore malformed frames
      }
    }

    ws.onclose = () => {
      if (!closedByCleanup) setWsConnected(false)
      if (pingTimer) window.clearInterval(pingTimer)
    }

    ws.onerror = () => {
      if (!closedByCleanup) setWsConnected(false)
    }

    return () => {
      closedByCleanup = true
      if (pingTimer) window.clearInterval(pingTimer)
      ws.close()
      wsRef.current = null
      setWsConnected(false)
    }
  }, [token, loadOrders, showToast])

  const activeOrders = useMemo(
    () => orders.filter((order) => isActiveOrder(order.status)),
    [orders],
  )
  const pastOrders = useMemo(
    () => orders.filter((order) => !isActiveOrder(order.status)),
    [orders],
  )

  const handleCancelOrder = async (orderId: string) => {
    setCancellingId(orderId)
    try {
      const updated = await apiRequest<Order>(`/api/orders/${encodeURIComponent(orderId)}/cancel`, {
        method: 'POST',
      })
      setOrders((prev) => prev.map((o) => (o.order_id === updated.order_id ? updated : o)))
      showToast('info', `Order ${updated.order_id} cancelled.`)
    } catch (err) {
      showToast('error', err instanceof ApiError ? err.message : 'Unable to cancel order.')
      void loadOrders(true)
    } finally {
      setCancellingId(null)
    }
  }

  const handleReorderSafeItems = async (order: Order) => {
    if (order.items.length === 0) return
    setReorderingId(order.order_id)
    let addedCount = 0
    let blockedCount = 0
    try {
      for (let i = 0; i < order.items.length; i += 1) {
        const item = order.items[i]
        try {
          await addItem(item.dish_id, item.quantity, i === 0)
          addedCount += 1
        } catch {
          blockedCount += 1
        }
      }
      await refreshCart()
      if (addedCount > 0) {
        openDrawer()
        showToast(
          blockedCount > 0 ? 'info' : 'success',
          blockedCount > 0
            ? `Added ${addedCount} safe item(s). ${blockedCount} item(s) blocked by current guardrails.`
            : `Added ${addedCount} item(s) from ${order.restaurant_name} to your cart.`,
        )
      } else {
        showToast(
          'error',
          'None of those dishes passed your current dietary guardrails or availability.',
        )
      }
    } finally {
      setReorderingId(null)
    }
  }

  const handleSubmitReview = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!reviewTarget) return
    setSubmittingReview(true)
    try {
      await apiRequest(`/api/dishes/${encodeURIComponent(reviewTarget.dishId)}/reviews`, {
        method: 'POST',
        body: {
          rating: reviewRating,
          comment: reviewComment.trim(),
        },
      })
      showToast('success', `Review saved for ${reviewTarget.dishName}.`)
      setReviewTarget(null)
      setReviewRating(5)
      setReviewComment('')
    } catch (err) {
      showToast('error', err instanceof ApiError ? err.message : 'Unable to submit review.')
    } finally {
      setSubmittingReview(false)
    }
  }

  const toggleAllergen = (allergen: string) => {
    setAllergens((prev) =>
      prev.includes(allergen) ? prev.filter((item) => item !== allergen) : [...prev, allergen],
    )
  }

  const handleSaveGuardrails = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    setSavingProfile(true)
    try {
      const parsedBudget = Number(budget)
      await updateProfile({
        diet,
        allergens,
        city,
        address: address.trim(),
        budget: Number.isFinite(parsedBudget) && parsedBudget > 0 ? Math.round(parsedBudget) : undefined,
      })
      await refreshCart()
      showToast('success', 'Dietary guardrails & delivery defaults saved.')
    } catch (err) {
      showToast('error', err instanceof ApiError ? err.message : 'Could not save guardrails.')
    } finally {
      setSavingProfile(false)
    }
  }

  const handleSwitchPersona = async (persona: DemoPersona) => {
    setSwitchingPersonaId(persona.id)
    try {
      await switchDemoPersona(persona)
      await refreshCart()
      await loadOrders()
      showToast('success', `Switched to ${persona.label}.`)
    } catch (err) {
      showToast('error', err instanceof ApiError ? err.message : 'Unable to switch persona.')
    } finally {
      setSwitchingPersonaId(null)
    }
  }

  const toggleHistoryExpanded = (orderId: string) => {
    setExpandedHistoryIds((prev) => ({ ...prev, [orderId]: !prev[orderId] }))
  }

  return (
    <CustomerShell
      toast={toast}
      onDismissToast={() => setToast(null)}
      onShowToast={showToast}
    >
      <div className="mx-auto max-w-7xl px-4 py-7 sm:px-6 lg:py-9">
        {/* Page Header */}
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-border-subtle pb-5">
          <div>
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-primary">
              <TbReceipt className="h-3.5 w-3.5" />
              Live Tracking &amp; Safety Profile
            </span>
            <h1 className="mt-1 font-display text-3xl font-semibold tracking-tight text-on-surface sm:text-4xl">
              My Orders &amp; Dietary Guardrails
            </h1>
          </div>

          <div className="flex items-center gap-2">
            <Badge variant={wsConnected ? 'success' : 'oat'}>
              {wsConnected ? (
                <>
                  <TbWifi className="h-3 w-3" />
                  Live Feed Connected
                </>
              ) : (
                <>
                  <TbWifiOff className="h-3 w-3" />
                  Reconnecting
                </>
              )}
            </Badge>
            <Button variant="secondary" size="sm" onClick={() => void loadOrders()}>
              <TbRefresh className="h-3.5 w-3.5" />
              Refresh
            </Button>
          </div>
        </div>

        {/* Main 2-Column Editorial Layout */}
        <div className="mt-7 grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Left Column: Active & Past Orders */}
          <div className="space-y-7 lg:col-span-7">
            {/* Active Live Orders */}
            <section>
              <div className="mb-3 flex items-center justify-between">
                <h2 className="font-display text-xl font-semibold text-on-surface">
                  Active Live Orders
                </h2>
                <span className="font-mono text-[12px] tabular-nums text-on-surface-muted">
                  {activeOrders.length} active
                </span>
              </div>

              {loadingOrders ? (
                <div className="space-y-3">
                  {[1, 2].map((skeleton) => (
                    <div
                      key={skeleton}
                      className="h-44 animate-pulse rounded-2xl border border-border-subtle bg-surface-elevated p-5"
                    />
                  ))}
                </div>
              ) : ordersError ? (
                <div className="rounded-2xl border border-error/25 bg-error-container p-5 text-[13px] text-on-error-container">
                  <p className="font-semibold">{ordersError}</p>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void loadOrders()}
                    className="mt-3"
                  >
                    Try Again
                  </Button>
                </div>
              ) : activeOrders.length === 0 ? (
                <div className="rounded-2xl border border-border-subtle bg-surface-elevated p-7 text-center shadow-[var(--shadow-card)]">
                  <span className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-surface-oat text-on-surface-muted">
                    <HiMiniShoppingBag className="h-5 w-5" />
                  </span>
                  <h3 className="mt-3 font-display text-lg font-semibold text-on-surface">
                    No active orders right now
                  </h3>
                  <p className="mt-1 text-[13px] text-on-surface-muted">
                    Ask Twiggy Genie for allergy-safe recommendations or browse nearby kitchens.
                  </p>
                  <div className="mt-4 flex flex-wrap justify-center gap-2">
                    <Button size="sm" onClick={() => navigate('/genie')}>
                      <HiMiniSparkles className="h-4 w-4" />
                      Ask Genie
                    </Button>
                    <Button variant="secondary" size="sm" onClick={() => navigate('/explore')}>
                      Explore Kitchens
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  {activeOrders.map((order) => {
                    const stepIndex = getOrderStepIndex(order.status)
                    return (
                      <article
                        key={order.order_id}
                        className="animate-fade-up rounded-2xl border border-border-subtle bg-surface-elevated p-5 shadow-[var(--shadow-card)]"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="flex items-start gap-3">
                            <FoodThumb
                              src={order.restaurant_image_url}
                              alt={order.restaurant_name}
                              kind="restaurant"
                              className="h-12 w-12 shrink-0 rounded-xl object-cover border border-border-subtle"
                            />
                            <div>
                              <div className="flex flex-wrap items-center gap-2">
                                <h3 className="font-display text-lg font-semibold text-on-surface">
                                  {order.restaurant_name}
                                </h3>
                                <Badge variant={getOrderStatusBadgeVariant(order.status)}>
                                  {formatOrderStatus(order.status)}
                                </Badge>
                              </div>
                              <p className="mt-0.5 font-mono text-[11px] tabular-nums text-on-surface-muted">
                                {order.order_id} · Placed {formatRelativeTime(order.created_at)}
                              </p>
                            </div>
                          </div>

                          <div className="flex flex-col items-end gap-1">
                            <Badge variant="warning" mono>
                              <HiMiniClock className="h-3 w-3" />
                              ETA {formatEta(order.remaining_eta_minutes)}
                            </Badge>
                            <span className="font-mono text-[15px] font-semibold tabular-nums text-on-surface">
                              {formatINR(order.total_amount)}
                            </span>
                          </div>
                        </div>

                        {/* 5-Stage Visual Progress Stepper */}
                        <div className="mt-5">
                          <div className="grid grid-cols-5 gap-1.5">
                            {ORDER_STEPS.map((step, idx) => {
                              const done = idx < stepIndex
                              const current = idx === stepIndex
                              return (
                                <div key={step} className="flex flex-col gap-1.5">
                                  <div
                                    className={`h-1.5 rounded-full transition-colors ${
                                      done
                                        ? 'bg-success'
                                        : current
                                          ? 'bg-primary'
                                          : 'bg-surface-oat'
                                    }`}
                                  />
                                  <span
                                    className={`text-[10px] font-semibold leading-tight ${
                                      current
                                        ? 'text-primary'
                                        : done
                                          ? 'text-on-success-container'
                                          : 'text-on-surface-muted/80'
                                    }`}
                                  >
                                    {step === 'OUT_FOR_DELIVERY'
                                      ? 'On Way'
                                      : formatOrderStatus(step)}
                                  </span>
                                </div>
                              )
                            })}
                          </div>
                        </div>

                        {/* Locked Delivery Address */}
                        <div className="mt-4 flex items-center gap-2 rounded-xl bg-surface-oat/55 px-3 py-2 text-[12px] text-on-surface-muted">
                          <HiMiniMapPin className="h-4 w-4 shrink-0 text-primary" />
                          <span className="truncate font-medium text-on-surface">
                            {order.delivery_address}
                          </span>
                        </div>

                        {/* Itemized Summary */}
                        <ul className="mt-3.5 divide-y divide-border-subtle/70 border-y border-border-subtle/70">
                          {order.items.map((item) => (
                            <li
                              key={`${order.order_id}-${item.dish_id}`}
                              className="flex items-center justify-between gap-3 py-2 text-[13px]"
                            >
                              <div className="flex min-w-0 items-center gap-2.5">
                                <FoodThumb
                                  src={item.image_url}
                                  alt={item.dish_name}
                                  kind="dish"
                                  className="h-9 w-9 shrink-0 rounded-lg object-cover border border-border-subtle"
                                />
                                <span className="truncate text-on-surface">
                                  <span className="font-mono text-[12px] font-semibold text-on-surface-muted">
                                    {item.quantity}×
                                  </span>{' '}
                                  {item.dish_name}
                                </span>
                              </div>
                              <span className="shrink-0 font-mono text-[12px] tabular-nums text-on-surface-muted">
                                {formatINR(item.line_total)}
                              </span>
                            </li>
                          ))}
                        </ul>

                        {/* Footer Actions */}
                        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                          <div className="text-[11px] text-on-surface-muted">
                            Subtotal {formatINR(order.subtotal)} · Delivery{' '}
                            {formatINR(order.delivery_fee)} · Taxes {formatINR(order.taxes)}
                          </div>
                          {order.cancellable ? (
                            <Button
                              variant="danger"
                              size="sm"
                              loading={cancellingId === order.order_id}
                              onClick={() => void handleCancelOrder(order.order_id)}
                            >
                              <HiMiniXCircle className="h-3.5 w-3.5" />
                              Cancel Order
                            </Button>
                          ) : (
                            <span className="text-[11px] font-medium text-on-surface-muted">
                              Out for delivery — cancellation locked
                            </span>
                          )}
                        </div>
                      </article>
                    )
                  })}
                </div>
              )}
            </section>

            {/* Past & Cancelled Orders */}
            <section>
              <div className="mb-3 flex items-center justify-between">
                <h2 className="font-display text-xl font-semibold text-on-surface">
                  Past &amp; Cancelled Orders
                </h2>
                <span className="font-mono text-[12px] tabular-nums text-on-surface-muted">
                  {pastOrders.length} total
                </span>
              </div>

              {pastOrders.length === 0 ? (
                <div className="rounded-2xl border border-border-subtle bg-surface-elevated px-5 py-6 text-center text-[13px] text-on-surface-muted">
                  Completed and cancelled orders will appear here with 1-click safe reordering.
                </div>
              ) : (
                <div className="space-y-3">
                  {pastOrders.map((order) => {
                    const isExpanded = Boolean(expandedHistoryIds[order.order_id])
                    return (
                      <article
                        key={order.order_id}
                        className="rounded-2xl border border-border-subtle bg-surface-elevated p-4 shadow-[var(--shadow-card)]"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="flex min-w-0 flex-1 items-center gap-3">
                            <FoodThumb
                              src={order.restaurant_image_url}
                              alt={order.restaurant_name}
                              kind="restaurant"
                              className="h-11 w-11 shrink-0 rounded-xl object-cover border border-border-subtle"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <h3 className="truncate font-display text-base font-semibold text-on-surface">
                                  {order.restaurant_name}
                                </h3>
                                <Badge variant={getOrderStatusBadgeVariant(order.status)}>
                                  {order.status === 'DELIVERED' ? (
                                    <HiMiniCheckCircle className="h-3 w-3" />
                                  ) : (
                                    <HiMiniXCircle className="h-3 w-3" />
                                  )}
                                  {formatOrderStatus(order.status)}
                                </Badge>
                              </div>
                              <p className="mt-0.5 font-mono text-[11px] tabular-nums text-on-surface-muted">
                                {order.order_id} · {formatTimeShort(order.created_at)} ·{' '}
                                {formatRelativeTime(order.created_at)} · {order.items.length} item(s)
                              </p>
                            </div>
                          </div>

                          <div className="flex items-center gap-2">
                            <span className="font-mono text-[14px] font-semibold tabular-nums text-on-surface">
                              {formatINR(order.total_amount)}
                            </span>
                            <button
                              type="button"
                              aria-label={isExpanded ? 'Collapse order details' : 'Expand order details'}
                              onClick={() => toggleHistoryExpanded(order.order_id)}
                              className="flex h-8 w-8 items-center justify-center rounded-lg border border-border-subtle text-on-surface-muted hover:bg-surface-oat hover:text-on-surface"
                            >
                              {isExpanded ? (
                                <HiMiniChevronUp className="h-4 w-4" />
                              ) : (
                                <HiMiniChevronDown className="h-4 w-4" />
                              )}
                            </button>
                          </div>
                        </div>

                        {/* Actions row */}
                        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle/70 pt-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              variant="secondary"
                              size="sm"
                              loading={reorderingId === order.order_id}
                              onClick={() => void handleReorderSafeItems(order)}
                            >
                              <HiMiniArrowPath className="h-3.5 w-3.5" />
                              Reorder Safe Items
                            </Button>

                            {order.status === 'DELIVERED' && order.items.length > 0 && (
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => {
                                  const firstDish = order.items[0]
                                  setReviewTarget({
                                    orderId: order.order_id,
                                    dishId: firstDish.dish_id,
                                    dishName: firstDish.dish_name,
                                  })
                                  setReviewRating(5)
                                  setReviewComment('')
                                }}
                              >
                                <HiMiniStar className="h-3.5 w-3.5 text-warning" />
                                Rate Dish
                              </Button>
                            )}
                          </div>

                          <span className="truncate text-[11px] text-on-surface-muted max-w-[200px]">
                            {order.delivery_address}
                          </span>
                        </div>

                        {isExpanded && (
                          <div className="mt-3 rounded-xl bg-surface-oat/45 p-3">
                            <ul className="divide-y divide-border-subtle/70">
                              {order.items.map((item) => (
                                <li
                                  key={`${order.order_id}-hist-${item.dish_id}`}
                                  className="flex flex-wrap items-center justify-between gap-2 py-2 text-[12px]"
                                >
                                  <div className="flex min-w-0 items-center gap-2">
                                    <FoodThumb
                                      src={item.image_url}
                                      alt={item.dish_name}
                                      kind="dish"
                                      className="h-8 w-8 shrink-0 rounded-lg object-cover border border-border-subtle"
                                    />
                                    <span className="truncate text-on-surface">
                                      <span className="font-mono font-semibold text-on-surface-muted">
                                        {item.quantity}×
                                      </span>{' '}
                                      {item.dish_name}
                                    </span>
                                  </div>
                                  <div className="flex items-center gap-2">
                                    <span className="font-mono tabular-nums text-on-surface-muted">
                                      {formatINR(item.line_total)}
                                    </span>
                                    {order.status === 'DELIVERED' && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setReviewTarget({
                                            orderId: order.order_id,
                                            dishId: item.dish_id,
                                            dishName: item.dish_name,
                                          })
                                          setReviewRating(5)
                                          setReviewComment('')
                                        }}
                                        className="rounded-full bg-surface-elevated px-2 py-0.5 text-[11px] font-semibold text-primary border border-border-subtle hover:bg-surface-tint"
                                      >
                                        Rate
                                      </button>
                                    )}
                                  </div>
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}

                        {/* Inline Rate Dish Popover */}
                        {reviewTarget && reviewTarget.orderId === order.order_id && (
                          <form
                            onSubmit={handleSubmitReview}
                            className="mt-3 animate-fade-up rounded-xl border border-warning/30 bg-warning-container/60 p-3.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <p className="text-[12px] font-semibold text-on-surface">
                                Rate <span className="text-primary">{reviewTarget.dishName}</span>
                              </p>
                              <button
                                type="button"
                                onClick={() => setReviewTarget(null)}
                                className="text-[11px] font-semibold text-on-surface-muted hover:text-on-surface"
                              >
                                Close
                              </button>
                            </div>
                            <div className="mt-2 flex items-center gap-1">
                              {[1, 2, 3, 4, 5].map((star) => (
                                <button
                                  key={star}
                                  type="button"
                                  aria-label={`Rate ${star} stars`}
                                  onClick={() => setReviewRating(star)}
                                  className="p-0.5 text-warning transition-transform hover:scale-110"
                                >
                                  {star <= reviewRating ? (
                                    <HiMiniStar className="h-5 w-5" />
                                  ) : (
                                    <HiOutlineStar className="h-5 w-5" />
                                  )}
                                </button>
                              ))}
                              <span className="ml-2 font-mono text-[11px] font-semibold text-on-surface-muted">
                                {reviewRating}/5
                              </span>
                            </div>
                            <textarea
                              rows={2}
                              value={reviewComment}
                              onChange={(e) => setReviewComment(e.target.value)}
                              placeholder="How was the taste, spice balance, and packaging?"
                              className="mt-2.5 w-full rounded-xl border border-border-subtle bg-surface-elevated px-3 py-2 text-[12px] text-on-surface placeholder:text-on-surface-muted/70 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                            />
                            <div className="mt-2.5 flex justify-end gap-2">
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={() => setReviewTarget(null)}
                              >
                                Cancel
                              </Button>
                              <Button type="submit" size="sm" loading={submittingReview}>
                                Submit Review
                              </Button>
                            </div>
                          </form>
                        )}
                      </article>
                    )
                  })}
                </div>
              )}
            </section>
          </div>

          {/* Right Column: Dietary Guardrails Editor + Quick Demo Switcher */}
          <div className="space-y-6 lg:col-span-5">
            <section className="rounded-2xl border border-border-subtle bg-surface-elevated p-5 shadow-[var(--shadow-card)] sm:p-6">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-[0.1em] text-success">
                    <HiMiniShieldCheck className="h-3.5 w-3.5" />
                    Code-Verified Profile
                  </span>
                  <h2 className="mt-1 font-display text-xl font-semibold text-on-surface">
                    My Dietary &amp; Safety Guardrails
                  </h2>
                </div>
              </div>
              <p className="mt-1.5 text-[12px] leading-relaxed text-on-surface-muted">
                Changes apply instantly across Explore, AI Genie chat, Group Orders, and cart
                checkout validation.
              </p>

              <form onSubmit={handleSaveGuardrails} className="mt-5 space-y-5">
                <div>
                  <span className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-on-surface-muted">
                    <TbLeaf className="h-3.5 w-3.5 text-success" />
                    Diet Preference
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {DIET_OPTIONS.map((option) => (
                      <Chip
                        key={option}
                        active={diet === option}
                        tone={option === 'veg' || option === 'jain' ? 'success' : 'primary'}
                        onClick={() => setDiet(option)}
                      >
                        {formatDietLabel(option)}
                      </Chip>
                    ))}
                  </div>
                </div>

                <div>
                  <span className="mb-2 block text-[11px] font-semibold uppercase tracking-[0.06em] text-on-surface-muted">
                    Allergen Exclusions ({allergens.length} active)
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {ALLERGENS.map((allergen) => (
                      <Chip
                        key={allergen}
                        active={allergens.includes(allergen)}
                        tone="error"
                        onClick={() => toggleAllergen(allergen)}
                      >
                        {formatAllergenLabel(allergen)}
                      </Chip>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="profile-city"
                      className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.06em] text-on-surface-muted"
                    >
                      City
                    </label>
                    <select
                      id="profile-city"
                      value={city}
                      onChange={(e) => setCity(e.target.value)}
                      className="h-10 w-full rounded-xl border border-border-subtle bg-surface px-3 text-[13px] text-on-surface focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                    >
                      {CITIES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="profile-budget"
                      className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.06em] text-on-surface-muted"
                    >
                      Default Budget (₹)
                    </label>
                    <input
                      id="profile-budget"
                      type="number"
                      min={100}
                      max={10000}
                      step={50}
                      value={budget}
                      onChange={(e) => setBudget(e.target.value)}
                      placeholder="500"
                      className="h-10 w-full rounded-xl border border-border-subtle bg-surface px-3 font-mono text-[13px] tabular-nums text-on-surface focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="profile-address"
                    className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.06em] text-on-surface-muted"
                  >
                    Locked Delivery Address
                  </label>
                  <textarea
                    id="profile-address"
                    rows={2}
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    placeholder="Your verified delivery street, area & pincode"
                    className="w-full rounded-xl border border-border-subtle bg-surface px-3 py-2 text-[13px] text-on-surface placeholder:text-on-surface-muted/70 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                  />
                </div>

                <Button type="submit" loading={savingProfile} className="w-full">
                  <HiMiniShieldCheck className="h-4 w-4" />
                  Save Guardrails
                </Button>
              </form>
            </section>

            {/* Quick Demo Persona Switcher */}
            <section className="rounded-2xl border border-border-subtle bg-surface-oat/60 p-5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display text-lg font-semibold text-on-surface">
                  Quick Demo Persona Switcher
                </h2>
                <Badge variant="oat">Instant</Badge>
              </div>
              <p className="mt-1 text-[12px] text-on-surface-muted">
                Test Jain, peanut-free, and non-veg safety guardrails with one click.
              </p>

              <div className="mt-3.5 space-y-2">
                {DEMO_PERSONAS.map((persona) => {
                  const isCurrent =
                    user?.diet === persona.diet &&
                    user?.city === persona.city &&
                    user?.full_name === persona.full_name
                  return (
                    <button
                      key={persona.id}
                      type="button"
                      disabled={switchingPersonaId !== null}
                      onClick={() => void handleSwitchPersona(persona)}
                      className={`flex w-full items-center justify-between rounded-xl border px-3.5 py-2.5 text-left transition-colors disabled:opacity-60 ${
                        isCurrent
                          ? 'border-primary/40 bg-surface-tint'
                          : 'border-border-subtle bg-surface-elevated hover:border-primary/35 hover:bg-surface-tint/60'
                      }`}
                    >
                      <div className="min-w-0">
                        <p className="truncate text-[13px] font-semibold text-on-surface">
                          {persona.label}
                        </p>
                        <p className="truncate text-[11px] text-on-surface-muted">
                          {persona.sublabel}
                        </p>
                      </div>
                      <span
                        className={`ml-3 shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                          isCurrent
                            ? 'bg-primary text-on-primary'
                            : 'border border-border-subtle bg-surface text-on-surface-muted'
                        }`}
                      >
                        {switchingPersonaId === persona.id
                          ? 'Switching…'
                          : isCurrent
                            ? 'Active'
                            : 'Switch'}
                      </span>
                    </button>
                  )
                })}
              </div>
            </section>
          </div>
        </div>
      </div>
    </CustomerShell>
  )
}
