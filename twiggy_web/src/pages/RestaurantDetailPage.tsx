import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import {
  HiMiniArrowLeft,
  HiMiniCheckCircle,
  HiMiniExclamationTriangle,
  HiMiniMagnifyingGlass,
  HiMiniMapPin,
  HiMiniMinus,
  HiMiniPlus,
  HiMiniShieldCheck,
  HiMiniShoppingBag,
  HiMiniStar,
  HiMiniXMark,
} from 'react-icons/hi2'
import {
  TbArrowRight,
  TbClock,
  TbFlame,
  TbMessageCircle,
} from 'react-icons/tb'
import { CustomerShell } from '../components/layout/CustomerShell'
import {
  AllergenBadge,
  Badge,
  DietBadge,
  RatingBadge,
  SpiceBadge,
  VegIndicator,
} from '../components/ui/Badge'
import { Button } from '../components/ui/Button'
import { Chip } from '../components/ui/Chip'
import { ConfirmDialog } from '../components/ui/ConfirmDialog'
import { FoodThumb } from '../components/ui/FoodThumb'
import type { ToastMessage } from '../components/ui/Toast'
import { useAuth } from '../context/AuthContext'
import { useCart } from '../context/CartContext'
import { ApiError, apiRequest } from '../lib/api'
import { formatEta, formatINR, formatRelativeTime } from '../lib/format'
import type {
  Dish,
  DishReview,
  RestaurantMenuResponse,
  RestaurantReviewsResponse,
  SafeAlternative,
} from '../types/api'

type MenuFilter = 'all' | 'safe' | 'veg' | 'jain' | 'spicy'
type SortOption = 'recommended' | 'price_asc' | 'rating' | 'prep'
type ActiveTab = 'menu' | 'reviews'

interface ConflictState {
  dish: Dish
  message: string
}

interface GuardrailState {
  dishId: string
  code: string
  message: string
  alternatives: SafeAlternative[]
}

export default function RestaurantDetailPage() {
  const { restaurantId } = useParams<{ restaurantId: string }>()
  const navigate = useNavigate()
  const { user, token } = useAuth()
  const { cart, addItem, updateItemQty, openDrawer } = useCart()

  const [tab, setTab] = useState<ActiveTab>('menu')
  const [filter, setFilter] = useState<MenuFilter>('all')
  const [sortBy, setSortBy] = useState<SortOption>('recommended')
  const [searchQuery, setSearchQuery] = useState('')

  const [menuData, setMenuData] = useState<RestaurantMenuResponse | null>(null)
  const [reviewsData, setReviewsData] = useState<RestaurantReviewsResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const [busyDishId, setBusyDishId] = useState<string | null>(null)
  const [conflict, setConflict] = useState<ConflictState | null>(null)
  const [guardrailError, setGuardrailError] = useState<GuardrailState | null>(null)
  const [confirmRemoveDish, setConfirmRemoveDish] = useState<Dish | null>(null)
  const [toast, setToast] = useState<ToastMessage | null>(null)

  // Review form state
  const [reviewDishId, setReviewDishId] = useState('')
  const [reviewRating, setReviewRating] = useState(5)
  const [reviewComment, setReviewComment] = useState('')
  const [submittingReview, setSubmittingReview] = useState(false)

  const showToast = useCallback((tone: ToastMessage['tone'], text: string) => {
    setToast({ id: String(Date.now()), tone, text })
  }, [])

  const loadData = useCallback(async (id: string) => {
    setLoading(true)
    setError(null)
    setConflict(null)
    setGuardrailError(null)
    try {
      const [menuRes, revRes] = await Promise.all([
        apiRequest<RestaurantMenuResponse>(`/api/restaurants/${encodeURIComponent(id)}/menu`),
        apiRequest<RestaurantReviewsResponse>(
          `/api/restaurants/${encodeURIComponent(id)}/reviews`,
        ).catch(() => null),
      ])
      setMenuData(menuRes)
      setReviewsData(revRes)
      if (menuRes.dishes.length > 0) {
        setReviewDishId(menuRes.dishes[0].id)
      }
      document.title = `${menuRes.restaurant.name} — Twiggy Genie`
      // Canonicalize raw DB ID URL (e.g. /restaurants/R038) to clean SEO slug
      if (menuRes.restaurant.slug && id.toLowerCase() !== menuRes.restaurant.slug.toLowerCase()) {
        navigate(`/restaurants/${encodeURIComponent(menuRes.restaurant.slug)}`, { replace: true })
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load this restaurant.')
    } finally {
      setLoading(false)
    }
  }, [navigate])

  useEffect(() => {
    if (!restaurantId) {
      setError('Missing restaurant ID.')
      setLoading(false)
      return
    }
    void loadData(restaurantId)
  }, [restaurantId, loadData])

  const cartQtyMap = useMemo(() => {
    const map: Record<string, number> = {}
    for (const item of cart.items) {
      map[item.dish_id] = item.quantity
    }
    return map
  }, [cart.items])

  const filteredDishes = useMemo(() => {
    let list = [...(menuData?.dishes ?? [])]
    if (filter === 'safe') list = list.filter((d) => d.is_safe_for_user)
    if (filter === 'veg') list = list.filter((d) => d.veg_type === 'veg')
    if (filter === 'jain') list = list.filter((d) => d.jain_friendly && d.veg_type === 'veg')
    if (filter === 'spicy') list = list.filter((d) => d.spice_level >= 3)

    const q = searchQuery.trim().toLowerCase()
    if (q) {
      list = list.filter((d) => d.name.toLowerCase().includes(q))
    }

    if (sortBy === 'price_asc') {
      list.sort((a, b) => a.price - b.price || b.rating - a.rating)
    } else if (sortBy === 'rating') {
      list.sort((a, b) => b.rating - a.rating || a.price - b.price)
    } else if (sortBy === 'prep') {
      list.sort((a, b) => a.prep_minutes - b.prep_minutes || b.rating - a.rating)
    } else {
      list.sort(
        (a, b) =>
          Number(b.is_safe_for_user) - Number(a.is_safe_for_user) ||
          Number(b.is_available) - Number(a.is_available) ||
          b.rating - a.rating,
      )
    }
    return list
  }, [menuData, filter, searchQuery, sortBy])

  const handleAddDish = async (dish: Dish, replaceCart = false) => {
    if (!user || !token) {
      showToast('info', 'Please sign in to add dishes to your cart.')
      const next = restaurantId ? `?next=${encodeURIComponent(`/restaurants/${restaurantId}`)}` : ''
      navigate(`/auth${next}`)
      return
    }
    setBusyDishId(dish.id)
    setGuardrailError(null)
    try {
      await addItem(dish.id, 1, replaceCart)
      setConflict(null)
      showToast('success', `Added ${dish.name} to cart.`)
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.errorCode === 'DIFFERENT_RESTAURANT_IN_CART') {
          setConflict({ dish, message: err.message })
        } else if (
          err.errorCode === 'ALLERGEN_BLOCKED' ||
          err.errorCode === 'DIET_VIOLATION' ||
          err.errorCode === 'SAFETY_BLOCKED'
        ) {
          setGuardrailError({
            dishId: dish.id,
            code: err.errorCode,
            message: err.message,
            alternatives: err.safeAlternatives,
          })
          showToast('error', err.message)
        } else {
          showToast('error', err.message)
        }
      } else {
        showToast('error', 'Failed to add dish to cart.')
      }
    } finally {
      setBusyDishId(null)
    }
  }

  const handleUpdateQty = async (dishId: string, nextQty: number) => {
    setBusyDishId(dishId)
    try {
      await updateItemQty(dishId, Math.max(0, nextQty))
    } catch (err) {
      showToast('error', err instanceof ApiError ? err.message : 'Could not update quantity.')
    } finally {
      setBusyDishId(null)
    }
  }

  const handleAddAlternative = async (alt: SafeAlternative) => {
    if (!user || !token) {
      navigate('/auth')
      return
    }
    setBusyDishId(alt.dish_id)
    try {
      await addItem(alt.dish_id, 1, alt.restaurant_id !== menuData?.restaurant.id)
      setGuardrailError(null)
      showToast('success', `Added safe alternative ${alt.name}.`)
    } catch (err) {
      showToast('error', err instanceof ApiError ? err.message : 'Could not add alternative.')
    } finally {
      setBusyDishId(null)
    }
  }

  const handleSubmitReview = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!user || !token) {
      navigate('/auth')
      return
    }
    if (!reviewDishId || !restaurantId) return
    setSubmittingReview(true)
    try {
      const created = await apiRequest<DishReview>(
        `/api/dishes/${encodeURIComponent(reviewDishId)}/reviews`,
        {
          method: 'POST',
          body: { rating: reviewRating, comment: reviewComment.trim() },
        },
      )
      setReviewComment('')
      setReviewRating(5)
      showToast('success', `Review posted (${created.sentiment} sentiment detected).`)
      const updated = await apiRequest<RestaurantReviewsResponse>(
        `/api/restaurants/${encodeURIComponent(restaurantId)}/reviews`,
      )
      setReviewsData(updated)
    } catch (err) {
      showToast('error', err instanceof ApiError ? err.message : 'Failed to post review.')
    } finally {
      setSubmittingReview(false)
    }
  }

  const restaurant = menuData?.restaurant
  const breakdown = reviewsData?.sentiment_breakdown ?? { positive: 0, neutral: 0, negative: 0 }
  const totalSentiment = breakdown.positive + breakdown.neutral + breakdown.negative
  const posPct = totalSentiment ? Math.round((breakdown.positive / totalSentiment) * 100) : 0
  const neuPct = totalSentiment ? Math.round((breakdown.neutral / totalSentiment) * 100) : 0
  const negPct = totalSentiment ? Math.max(0, 100 - posPct - neuPct) : 0

  return (
    <CustomerShell
      toast={toast}
      onDismissToast={() => setToast(null)}
      onShowToast={showToast}
    >
      <div className="mx-auto max-w-7xl px-4 py-5 sm:px-6 pb-28 space-y-6">
        {/* Top Back Link */}
        <div className="flex items-center justify-between gap-3">
          <Link
            to="/explore"
            className="inline-flex items-center gap-1.5 rounded-full border border-border-subtle bg-surface-elevated px-3.5 py-1.5 text-[12.5px] font-semibold text-on-surface shadow-xs transition hover:border-primary/40 hover:bg-surface-tint"
          >
            <HiMiniArrowLeft className="h-4 w-4 text-primary" />
            Back to Explore
          </Link>
          {restaurant && (
            <span className="text-[12px] font-medium text-on-surface-muted">
              {restaurant.cuisine} · {restaurant.city}
            </span>
          )}
        </div>

        {loading ? (
          <div className="space-y-5">
            <div className="h-64 w-full animate-pulse rounded-3xl bg-surface-oat" />
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
              {Array.from({ length: 6 }).map((_, idx) => (
                <div
                  key={idx}
                  className="h-64 animate-pulse rounded-2xl border border-border-subtle bg-surface-elevated"
                />
              ))}
            </div>
          </div>
        ) : error || !restaurant ? (
          <div className="rounded-3xl border border-error/25 bg-error-container p-10 text-center">
            <HiMiniExclamationTriangle className="mx-auto h-9 w-9 text-error" />
            <h1 className="mt-3 font-display text-[26px] font-semibold text-on-error-container">
              Kitchen Not Found
            </h1>
            <p className="mt-1 text-[13.5px] text-on-error-container/85">{error}</p>
            <Button variant="primary" className="mt-5" onClick={() => navigate('/explore')}>
              Browse Kitchens
            </Button>
          </div>
        ) : (
          <>
            {/* Restaurant Hero Banner */}
            <section className="relative overflow-hidden rounded-3xl border border-border-subtle bg-surface-oat shadow-[var(--shadow-card)]">
              <div className="relative h-60 sm:h-72 w-full">
                <FoodThumb
                  src={restaurant.image_url}
                  alt={restaurant.name}
                  kind="restaurant"
                  cuisine={restaurant.cuisine}
                  loading="eager"
                  className="h-full w-full object-cover"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-[#1A1614]/88 via-[#1A1614]/40 to-transparent" />
                <div className="absolute inset-x-0 bottom-0 p-5 sm:p-8 text-white">
                  <div className="flex flex-wrap items-center gap-2 mb-2.5">
                    <RatingBadge rating={restaurant.rating} />
                    <Badge variant={restaurant.is_open ? 'success' : 'error'}>
                      {restaurant.is_open ? 'Open Now' : 'Closed'}
                    </Badge>
                    <Badge variant="default" mono>
                      <TbClock className="h-3 w-3 text-primary" />
                      {formatEta(restaurant.estimated_eta_minutes)}
                    </Badge>
                    <Badge variant="default" mono>
                      <HiMiniMapPin className="h-3 w-3 text-primary" />
                      {restaurant.distance_km.toFixed(1)} km · {restaurant.city}
                    </Badge>
                    <Badge variant="oat">{restaurant.open_hours}</Badge>
                  </div>

                  <h1 className="font-display text-[30px] sm:text-[40px] font-semibold leading-tight tracking-tight text-white">
                    {restaurant.name}
                  </h1>
                  <p className="mt-1.5 max-w-2xl text-[13.5px] sm:text-[14.5px] text-white/88">
                    {restaurant.cuisine} · {restaurant.description}
                  </p>
                  <div className="mt-3 flex flex-wrap items-center gap-2 text-[12px] text-white/90">
                    <span className="inline-flex items-center gap-1 rounded-full bg-white/15 px-3 py-1 backdrop-blur-xs font-semibold">
                      <HiMiniShieldCheck className="h-3.5 w-3.5 text-emerald-300" />
                      {menuData.safe_dish_count}/{menuData.total_dishes} dishes safe for your profile
                    </span>
                    {restaurant.min_dish_price != null && (
                      <span className="rounded-full bg-white/15 px-3 py-1 backdrop-blur-xs font-mono">
                        Starting {formatINR(restaurant.min_dish_price)}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </section>

            {/* Tabs */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle pb-3">
              <div className="inline-flex items-center gap-1 rounded-full border border-border-subtle bg-surface-elevated p-1 shadow-xs">
                <button
                  type="button"
                  onClick={() => setTab('menu')}
                  className={`rounded-full px-4 py-1.5 text-[13px] font-semibold transition-colors ${
                    tab === 'menu'
                      ? 'bg-primary text-on-primary shadow-xs'
                      : 'text-on-surface-muted hover:text-on-surface'
                  }`}
                >
                  Full Menu ({menuData.total_dishes})
                </button>
                <button
                  type="button"
                  onClick={() => setTab('reviews')}
                  className={`rounded-full px-4 py-1.5 text-[13px] font-semibold transition-colors ${
                    tab === 'reviews'
                      ? 'bg-primary text-on-primary shadow-xs'
                      : 'text-on-surface-muted hover:text-on-surface'
                  }`}
                >
                  Reviews &amp; Sentiment ({reviewsData?.total_reviews ?? 0})
                </button>
              </div>
            </div>

            {tab === 'menu' ? (
              <div className="space-y-5">
                {/* Guardrail Block + Safe Alternatives */}
                {guardrailError && (
                  <div className="space-y-3 rounded-2xl border border-error/30 bg-error-container p-4 text-[13px] text-on-error-container">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-2.5">
                        <HiMiniExclamationTriangle className="mt-0.5 h-5 w-5 shrink-0 text-error" />
                        <div>
                          <p className="text-[13px] font-semibold">
                            {guardrailError.code === 'ALLERGEN_BLOCKED'
                              ? 'Blocked for your allergen safety'
                              : guardrailError.code === 'DIET_VIOLATION'
                                ? 'Doesn’t match your dietary profile'
                                : 'Cannot add this dish'}
                          </p>
                          <p className="mt-0.5">{guardrailError.message}</p>
                        </div>
                      </div>
                      <button
                        type="button"
                        aria-label="Dismiss guardrail error"
                        onClick={() => setGuardrailError(null)}
                        className="text-on-error-container/70 hover:text-on-error-container"
                      >
                        <HiMiniXMark className="h-4 w-4" />
                      </button>
                    </div>
                    {guardrailError.alternatives.length > 0 && (
                      <div className="rounded-xl border border-border-subtle bg-surface-elevated p-3.5 text-on-surface">
                        <p className="mb-2.5 flex items-center gap-1.5 text-[12px] font-semibold text-success">
                          <HiMiniShieldCheck className="h-4 w-4" />
                          Verified Safe Alternatives
                        </p>
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                          {guardrailError.alternatives.map((alt) => (
                            <div
                              key={alt.dish_id}
                              className="flex items-center justify-between gap-2 rounded-xl border border-border-subtle bg-surface p-2.5"
                            >
                              <div className="min-w-0">
                                <p className="truncate text-[12.5px] font-semibold">{alt.name}</p>
                                <p className="font-mono text-[11px] text-on-surface-muted">
                                  {formatINR(alt.price)}
                                </p>
                              </div>
                              <Button
                                variant="secondary"
                                size="sm"
                                loading={busyDishId === alt.dish_id}
                                onClick={() => void handleAddAlternative(alt)}
                              >
                                + Add
                              </Button>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Search + Filter + Sort Toolbar */}
                <div className="flex flex-col gap-3 rounded-2xl border border-border-subtle bg-surface-elevated p-4 shadow-xs lg:flex-row lg:items-center lg:justify-between">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        { id: 'all', label: 'All Dishes' },
                        { id: 'safe', label: 'Safe for Me' },
                        { id: 'veg', label: 'Veg' },
                        { id: 'jain', label: 'Jain' },
                        { id: 'spicy', label: 'Spicy 3+' },
                      ] as Array<{ id: MenuFilter; label: string }>
                    ).map((f) => (
                      <Chip
                        key={f.id}
                        active={filter === f.id}
                        tone={f.id === 'safe' ? 'success' : 'primary'}
                        onClick={() => setFilter(f.id)}
                      >
                        {f.id === 'spicy' && <TbFlame className="h-3.5 w-3.5" />}
                        {f.label}
                      </Chip>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5">
                    <div className="relative flex-1 sm:w-56">
                      <HiMiniMagnifyingGlass className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-on-surface-muted" />
                      <input
                        type="search"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Search dishes…"
                        className="w-full rounded-xl border border-border-subtle bg-surface py-1.5 pl-9 pr-3 text-[13px] text-on-surface focus:border-primary focus:outline-none"
                      />
                    </div>
                    <select
                      aria-label="Sort dishes"
                      value={sortBy}
                      onChange={(e) => setSortBy(e.target.value as SortOption)}
                      className="rounded-xl border border-border-subtle bg-surface px-3 py-1.5 text-[12.5px] font-semibold text-on-surface focus:border-primary focus:outline-none"
                    >
                      <option value="recommended">Recommended</option>
                      <option value="rating">Top Rated</option>
                      <option value="price_asc">Price: Low → High</option>
                      <option value="prep">Fastest Prep</option>
                    </select>
                  </div>
                </div>

                {/* Dish Grid with Real DB Photographs */}
                {filteredDishes.length === 0 ? (
                  <div className="rounded-2xl border border-border-subtle bg-surface-elevated p-12 text-center">
                    <p className="font-headline text-[20px] font-semibold text-on-surface">
                      No dishes match your filter
                    </p>
                    <p className="mt-1 text-[13px] text-on-surface-muted">
                      Reset filters to explore all {menuData.total_dishes} dishes from {restaurant.name}.
                    </p>
                    <Button
                      variant="secondary"
                      size="sm"
                      className="mt-4"
                      onClick={() => {
                        setFilter('all')
                        setSearchQuery('')
                      }}
                    >
                      Reset Filters
                    </Button>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                    {filteredDishes.map((dish) => {
                      const unsafe = !dish.is_safe_for_user
                      const qtyInCart = cartQtyMap[dish.id] ?? 0
                      const disabled = !dish.is_available || !restaurant.is_open
                      return (
                        <article
                          key={dish.id}
                          className={`group flex flex-col overflow-hidden rounded-2xl border transition-all shadow-[var(--shadow-card)] ${
                            unsafe
                              ? 'border-error/25 bg-error-container/20'
                              : 'border-border-subtle bg-surface-elevated hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-[var(--shadow-float)]'
                          }`}
                        >
                          {/* Dish Photograph */}
                          <div className="relative aspect-[4/3] w-full overflow-hidden bg-surface-oat">
                            <FoodThumb
                              src={dish.image_url}
                              alt={dish.name}
                              kind="dish"
                              cuisine={restaurant.cuisine}
                              className={`h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03] ${
                                !dish.is_available ? 'grayscale opacity-70' : ''
                              }`}
                            />
                            <div className="absolute left-2.5 top-2.5 flex items-center gap-1.5">
                              <VegIndicator vegType={dish.veg_type} />
                              {!dish.is_available && <Badge variant="error">Sold Out</Badge>}
                            </div>
                            <div className="absolute right-2.5 top-2.5">
                              <RatingBadge rating={dish.rating} />
                            </div>
                            {unsafe && (
                              <div className="absolute bottom-2.5 left-2.5">
                                <Badge variant="error">
                                  <HiMiniExclamationTriangle className="h-3 w-3" />
                                  Blocked by Profile
                                </Badge>
                              </div>
                            )}
                          </div>

                          {/* Dish Body */}
                          <div className="flex flex-1 flex-col gap-2.5 p-4">
                            <div className="flex items-start justify-between gap-2">
                              <h2 className="font-headline text-[17px] font-semibold leading-snug text-on-surface">
                                {dish.name}
                              </h2>
                              <span className="shrink-0 font-mono text-[15px] font-semibold tabular-nums text-on-surface">
                                {formatINR(dish.price)}
                              </span>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5">
                              <DietBadge vegType={dish.veg_type} jainFriendly={dish.jain_friendly} />
                              <SpiceBadge level={dish.spice_level} />
                              {dish.allergens.map((a) => (
                                <AllergenBadge key={a} allergen={a} />
                              ))}
                            </div>

                            {dish.blocked_reasons.length > 0 && (
                              <p className="text-[11.5px] font-medium text-on-error-container">
                                {dish.blocked_reasons.join(' · ')}
                              </p>
                            )}

                            <div className="mt-auto flex items-center justify-between gap-2 border-t border-border-subtle/75 pt-3">
                              <div className="text-[11.5px] text-on-surface-muted font-mono tabular-nums">
                                <span className="inline-flex items-center gap-1">
                                  <TbClock className="h-3.5 w-3.5 text-primary" />
                                  {formatEta(dish.prep_minutes)} prep
                                </span>
                                {dish.estimated_total_amount != null && (
                                  <span className="block text-[10.5px]">
                                    All-in ~{formatINR(dish.estimated_total_amount)}
                                  </span>
                                )}
                              </div>

                              {qtyInCart > 0 ? (
                                <div className="inline-flex items-center rounded-xl border border-primary/35 bg-surface-tint">
                                  <button
                                    type="button"
                                    aria-label={`Decrease ${dish.name}`}
                                    disabled={busyDishId === dish.id}
                                    onClick={() => {
                                      if (qtyInCart <= 1) {
                                        setConfirmRemoveDish(dish)
                                      } else {
                                        void handleUpdateQty(dish.id, qtyInCart - 1)
                                      }
                                    }}
                                    className="flex h-8 w-8 items-center justify-center text-primary hover:bg-primary/10 rounded-l-xl"
                                  >
                                    <HiMiniMinus className="h-3.5 w-3.5" />
                                  </button>
                                  <span className="w-6 text-center font-mono text-[13px] font-bold text-primary tabular-nums">
                                    {qtyInCart}
                                  </span>
                                  <button
                                    type="button"
                                    aria-label={`Increase ${dish.name}`}
                                    disabled={busyDishId === dish.id || disabled}
                                    onClick={() => void handleUpdateQty(dish.id, qtyInCart + 1)}
                                    className="flex h-8 w-8 items-center justify-center text-primary hover:bg-primary/10 rounded-r-xl"
                                  >
                                    <HiMiniPlus className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              ) : (
                                <Button
                                  variant={unsafe ? 'secondary' : 'primary'}
                                  size="sm"
                                  disabled={disabled}
                                  loading={busyDishId === dish.id}
                                  onClick={() => void handleAddDish(dish, false)}
                                >
                                  <HiMiniPlus className="h-3.5 w-3.5" />
                                  Add
                                </Button>
                              )}
                            </div>
                          </div>
                        </article>
                      )
                    })}
                  </div>
                )}
              </div>
            ) : (
              /* Reviews & Sentiment Tab */
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
                <div className="space-y-5 lg:col-span-5">
                  <div className="rounded-2xl border border-border-subtle bg-surface-elevated p-5 shadow-[var(--shadow-card)] space-y-3">
                    <div className="flex items-center justify-between">
                      <div>
                        <h2 className="font-headline text-[20px] font-semibold text-on-surface">
                          Sentiment Breakdown
                        </h2>
                        <p className="text-[12px] text-on-surface-muted">
                          {reviewsData?.total_reviews ?? 0} verified dish reviews · avg{' '}
                          <span className="font-mono font-semibold text-on-surface">
                            {(reviewsData?.avg_rating ?? restaurant.rating).toFixed(1)}
                          </span>
                          /5
                        </p>
                      </div>
                      <RatingBadge rating={reviewsData?.avg_rating ?? restaurant.rating} />
                    </div>
                    {totalSentiment > 0 ? (
                      <>
                        <div className="flex h-3 w-full overflow-hidden rounded-full bg-surface-oat">
                          <div style={{ width: `${posPct}%` }} className="bg-success" />
                          <div style={{ width: `${neuPct}%` }} className="bg-warning" />
                          <div style={{ width: `${negPct}%` }} className="bg-error" />
                        </div>
                        <div className="flex flex-wrap gap-3 font-mono text-[11px] tabular-nums">
                          <span className="font-semibold text-success">
                            Positive {breakdown.positive} ({posPct}%)
                          </span>
                          <span className="font-semibold text-on-warning-container">
                            Neutral {breakdown.neutral} ({neuPct}%)
                          </span>
                          <span className="font-semibold text-error">
                            Negative {breakdown.negative} ({negPct}%)
                          </span>
                        </div>
                      </>
                    ) : (
                      <p className="text-[13px] text-on-surface-muted">
                        No reviews analyzed yet — be the first diner to review a dish!
                      </p>
                    )}
                    {reviewsData?.top_topics && reviewsData.top_topics.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {reviewsData.top_topics.map((t) => (
                          <Badge key={t.topic} variant="oat" mono>
                            #{t.topic} · {t.count}
                          </Badge>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Write Review Form */}
                  <form
                    onSubmit={(e) => void handleSubmitReview(e)}
                    className="rounded-2xl border border-border-subtle bg-surface-elevated p-5 shadow-[var(--shadow-card)] space-y-3"
                  >
                    <h3 className="flex items-center gap-1.5 text-[15px] font-semibold text-on-surface">
                      <TbMessageCircle className="h-4 w-4 text-primary" />
                      Write a Review
                    </h3>
                    <label className="block text-[12px] font-semibold text-on-surface-muted">
                      Dish
                      <select
                        value={reviewDishId}
                        onChange={(e) => setReviewDishId(e.target.value)}
                        className="mt-1 w-full rounded-xl border border-border-subtle bg-surface px-3 py-2 text-[13px] font-normal text-on-surface focus:border-primary focus:outline-none"
                      >
                        {menuData.dishes.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <div>
                      <span className="block text-[12px] font-semibold text-on-surface-muted">
                        Rating
                      </span>
                      <div className="mt-1 flex items-center gap-1">
                        {[1, 2, 3, 4, 5].map((star) => (
                          <button
                            key={star}
                            type="button"
                            aria-label={`Rate ${star} star`}
                            onClick={() => setReviewRating(star)}
                            className={`flex h-9 w-9 items-center justify-center rounded-lg border transition-colors ${
                              star <= reviewRating
                                ? 'border-warning/40 bg-warning-container text-warning'
                                : 'border-border-subtle bg-surface text-on-surface-muted/40'
                            }`}
                          >
                            <HiMiniStar className="h-4 w-4" />
                          </button>
                        ))}
                      </div>
                    </div>
                    <textarea
                      rows={3}
                      value={reviewComment}
                      onChange={(e) => setReviewComment(e.target.value)}
                      placeholder="Share taste, spice balance, packaging, or delivery notes…"
                      className="w-full rounded-xl border border-border-subtle bg-surface px-3 py-2.5 text-[13px] text-on-surface focus:border-primary focus:outline-none"
                    />
                    <Button
                      type="submit"
                      variant="primary"
                      size="sm"
                      loading={submittingReview}
                      disabled={!user || !reviewDishId}
                      className="w-full"
                    >
                      <HiMiniCheckCircle className="h-4 w-4" />
                      Post Review
                    </Button>
                  </form>
                </div>

                <div className="space-y-3 lg:col-span-7">
                  {(reviewsData?.reviews ?? []).length === 0 ? (
                    <div className="rounded-2xl border border-border-subtle bg-surface-elevated p-10 text-center text-[13.5px] text-on-surface-muted">
                      No reviews yet for this kitchen.
                    </div>
                  ) : (
                    reviewsData!.reviews.map((rev) => (
                      <article
                        key={rev.id}
                        className="flex gap-3.5 rounded-2xl border border-border-subtle bg-surface-elevated p-4 shadow-[var(--shadow-card)]"
                      >
                        <FoodThumb
                          src={rev.dish_image_url}
                          alt={rev.dish_name}
                          kind="dish"
                          cuisine={restaurant.cuisine}
                          className="h-14 w-14 shrink-0 rounded-xl object-cover border border-border-subtle"
                        />
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <p className="text-[13.5px] font-semibold text-on-surface">
                                {rev.author_name}
                              </p>
                              <p className="text-[11.5px] text-on-surface-muted">
                                {rev.dish_name} · {formatRelativeTime(rev.created_at)}
                              </p>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <RatingBadge rating={rev.rating} />
                              <Badge
                                variant={
                                  rev.sentiment === 'positive'
                                    ? 'success'
                                    : rev.sentiment === 'negative'
                                      ? 'error'
                                      : 'warning'
                                }
                              >
                                {rev.sentiment}
                              </Badge>
                            </div>
                          </div>
                          {rev.comment && (
                            <p className="text-[13px] leading-relaxed text-on-surface">
                              {rev.comment}
                            </p>
                          )}
                          {rev.topics.length > 0 && (
                            <div className="flex flex-wrap gap-1">
                              {rev.topics.map((topic) => (
                                <Badge key={topic} variant="oat" mono>
                                  #{topic}
                                </Badge>
                              ))}
                            </div>
                          )}
                        </div>
                      </article>
                    ))
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Floating Bottom Cart Bar */}
      {cart.item_count > 0 && (
        <div className="fixed inset-x-0 bottom-5 z-40 flex justify-center px-4 pointer-events-none">
          <button
            type="button"
            onClick={openDrawer}
            className="pointer-events-auto flex w-full max-w-lg items-center justify-between gap-3 rounded-2xl border border-primary/25 bg-primary px-5 py-3.5 text-on-primary shadow-[var(--shadow-float)] transition hover:bg-primary-hover"
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <HiMiniShoppingBag className="h-5 w-5 shrink-0" />
              <span className="truncate text-[13.5px] font-semibold">
                <span className="font-mono tabular-nums">{cart.item_count}</span>{' '}
                {cart.item_count === 1 ? 'item' : 'items'}
                {cart.restaurant_name ? ` · ${cart.restaurant_name}` : ''} ·{' '}
                <span className="font-mono tabular-nums">{formatINR(cart.total_amount)}</span>
              </span>
            </div>
            <span className="inline-flex shrink-0 items-center gap-1 text-[13px] font-bold">
              View Cart
              <TbArrowRight className="h-4 w-4" />
            </span>
          </button>
        </div>
      )}
      <ConfirmDialog
        open={Boolean(conflict)}
        title="Replace items in your cart?"
        description={
          conflict
            ? `Your cart currently contains items from ${cart.restaurant_name || 'another restaurant'}. Food orders come from one kitchen at a time so everything arrives fresh together. Replace your cart with ${conflict.dish.name} from ${restaurant?.name || 'this kitchen'}?`
            : ''
        }
        confirmLabel="Replace Cart & Add"
        cancelLabel="Keep Existing Cart"
        tone="primary"
        loading={Boolean(conflict && busyDishId === conflict.dish.id)}
        onCancel={() => setConflict(null)}
        onConfirm={() => {
          if (conflict) void handleAddDish(conflict.dish, true)
        }}
      />

      <ConfirmDialog
        open={Boolean(confirmRemoveDish)}
        title={`Remove "${confirmRemoveDish?.name ?? 'dish'}"?`}
        description="This will remove the last quantity of this dish from your cart."
        confirmLabel="Yes, Remove"
        tone="danger"
        loading={Boolean(confirmRemoveDish && busyDishId === confirmRemoveDish.id)}
        onCancel={() => setConfirmRemoveDish(null)}
        onConfirm={() => {
          if (!confirmRemoveDish) return
          const target = confirmRemoveDish
          void handleUpdateQty(target.id, 0).finally(() => {
            setConfirmRemoveDish(null)
            showToast('info', `Removed ${target.name} from cart.`)
          })
        }}
      />
    </CustomerShell>
  )
}
