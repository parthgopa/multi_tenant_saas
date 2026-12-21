import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  HiMiniCheckCircle,
  HiMiniExclamationTriangle,
  HiMiniPlus,
  HiMiniShieldCheck,
  HiMiniStar,
  HiMiniXMark,
} from 'react-icons/hi2'
import { TbClock, TbLoader2, TbMessageCircle, TbReplace } from 'react-icons/tb'
import { useAuth } from '../../context/AuthContext'
import { useCart } from '../../context/CartContext'
import { ApiError, apiRequest } from '../../lib/api'
import { formatEta, formatINR, formatRelativeTime } from '../../lib/format'
import type {
  Dish,
  DishReview,
  RestaurantMenuResponse,
  RestaurantReviewsResponse,
  SafeAlternative,
} from '../../types/api'
import {
  AllergenBadge,
  Badge,
  DietBadge,
  RatingBadge,
  SpiceBadge,
  VegIndicator,
} from '../ui/Badge'
import { Button } from '../ui/Button'
import { Chip } from '../ui/Chip'
import { FoodThumb } from '../ui/FoodThumb'

type MenuFilter = 'all' | 'safe' | 'veg' | 'jain'
type ActiveTab = 'menu' | 'reviews'

interface RestaurantMenuDrawerProps {
  restaurantId: string | null
  onClose: () => void
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void
}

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

export function RestaurantMenuDrawer({
  restaurantId,
  onClose,
  onToast,
}: RestaurantMenuDrawerProps) {
  const { user, token } = useAuth()
  const { addItem } = useCart()
  const navigate = useNavigate()

  const [tab, setTab] = useState<ActiveTab>('menu')
  const [filter, setFilter] = useState<MenuFilter>('all')
  const [menuData, setMenuData] = useState<RestaurantMenuResponse | null>(null)
  const [reviewsData, setReviewsData] = useState<RestaurantReviewsResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [addingDishId, setAddingDishId] = useState<string | null>(null)
  const [conflict, setConflict] = useState<ConflictState | null>(null)
  const [guardrailError, setGuardrailError] = useState<GuardrailState | null>(null)

  // Review form state
  const [reviewDishId, setReviewDishId] = useState<string>('')
  const [reviewRating, setReviewRating] = useState<number>(5)
  const [reviewComment, setReviewComment] = useState<string>('')
  const [submittingReview, setSubmittingReview] = useState(false)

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
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load restaurant menu.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!restaurantId) {
      setMenuData(null)
      setReviewsData(null)
      setTab('menu')
      setFilter('all')
      return
    }
    void loadData(restaurantId)
  }, [restaurantId, loadData])

  const filteredDishes = useMemo(() => {
    const dishes = menuData?.dishes ?? []
    if (filter === 'safe') return dishes.filter((d) => d.is_safe_for_user)
    if (filter === 'veg') return dishes.filter((d) => d.veg_type === 'veg')
    if (filter === 'jain') return dishes.filter((d) => d.jain_friendly && d.veg_type === 'veg')
    return dishes
  }, [menuData, filter])

  const handleAddDish = async (dish: Dish, replaceCart = false) => {
    if (!user || !token) {
      onToast('info', 'Please sign in to add dishes to your cart.')
      navigate('/auth')
      return
    }
    setAddingDishId(dish.id)
    setGuardrailError(null)
    try {
      await addItem(dish.id, 1, replaceCart)
      setConflict(null)
      onToast('success', `Added ${dish.name} to cart.`)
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
          onToast('error', err.message)
        } else {
          onToast('error', err.message)
        }
      } else {
        onToast('error', 'Failed to add dish to cart.')
      }
    } finally {
      setAddingDishId(null)
    }
  }

  const handleAddAlternative = async (alt: SafeAlternative) => {
    if (!user || !token) {
      navigate('/auth')
      return
    }
    setAddingDishId(alt.dish_id)
    try {
      await addItem(alt.dish_id, 1, alt.restaurant_id !== menuData?.restaurant.id)
      setGuardrailError(null)
      onToast('success', `Added safe alternative ${alt.name} to cart.`)
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Could not add alternative dish.')
    } finally {
      setAddingDishId(null)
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
      onToast('success', `Review posted (${created.sentiment} sentiment detected).`)
      const updated = await apiRequest<RestaurantReviewsResponse>(
        `/api/restaurants/${encodeURIComponent(restaurantId)}/reviews`,
      )
      setReviewsData(updated)
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Failed to submit review.')
    } finally {
      setSubmittingReview(false)
    }
  }

  if (!restaurantId) return null

  const restaurant = menuData?.restaurant
  const breakdown = reviewsData?.sentiment_breakdown ?? { positive: 0, neutral: 0, negative: 0 }
  const totalSentiment = breakdown.positive + breakdown.neutral + breakdown.negative
  const posPct = totalSentiment ? Math.round((breakdown.positive / totalSentiment) * 100) : 0
  const neuPct = totalSentiment ? Math.round((breakdown.neutral / totalSentiment) * 100) : 0
  const negPct = totalSentiment ? Math.max(0, 100 - posPct - neuPct) : 0

  return (
    <div className="fixed inset-0 z-[65] flex justify-end">
      <button
        type="button"
        aria-label="Close restaurant menu backdrop"
        onClick={onClose}
        className="absolute inset-0 bg-on-surface/35 backdrop-blur-[1px]"
      />
      <aside className="relative z-10 flex h-full w-full max-w-2xl flex-col border-l border-border-subtle bg-surface-elevated shadow-[var(--shadow-drawer)] animate-drawer-in">
        {/* Close Button Floating */}
        <button
          type="button"
          aria-label="Close menu drawer"
          onClick={onClose}
          className="absolute right-4 top-4 z-20 flex h-9 w-9 items-center justify-center rounded-full border border-border-subtle bg-surface-elevated/95 text-on-surface shadow-sm hover:bg-surface-oat"
        >
          <HiMiniXMark className="h-5 w-5" />
        </button>

        {loading ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8">
            <TbLoader2 className="h-7 w-7 animate-spin text-primary" />
            <p className="text-[13px] text-on-surface-muted">Loading menu &amp; safety checks…</p>
          </div>
        ) : error || !restaurant ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
            <HiMiniExclamationTriangle className="h-8 w-8 text-error" />
            <p className="font-headline text-[19px] font-semibold text-on-surface">
              Could not load kitchen
            </p>
            <p className="max-w-sm text-[13px] text-on-surface-muted">{error}</p>
            <Button variant="secondary" onClick={onClose}>
              Close
            </Button>
          </div>
        ) : (
          <>
            {/* Hero Image Header */}
            <div className="relative h-44 shrink-0 overflow-hidden bg-surface-oat">
              <FoodThumb
                src={restaurant.image_url}
                alt={restaurant.name}
                kind="restaurant"
                cuisine={restaurant.cuisine}
                className="h-full w-full object-cover"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-on-surface/80 via-on-surface/25 to-transparent" />
              <div className="absolute inset-x-0 bottom-0 p-5 text-white">
                <div className="flex flex-wrap items-center gap-2 mb-1.5">
                  <RatingBadge rating={restaurant.rating} />
                  <Badge variant={restaurant.is_open ? 'success' : 'error'}>
                    {restaurant.is_open ? 'Open Now' : 'Closed'}
                  </Badge>
                  <Badge variant="default" mono>
                    <TbClock className="h-3 w-3 text-primary" />
                    {formatEta(restaurant.estimated_eta_minutes)}
                  </Badge>
                </div>
                <h2 className="font-headline text-[24px] font-semibold leading-tight text-white">
                  {restaurant.name}
                </h2>
                <p className="mt-0.5 text-[12.5px] text-white/85">
                  {restaurant.cuisine} · {restaurant.city} · {menuData.safe_dish_count}/
                  {menuData.total_dishes} safe for your profile
                </p>
              </div>
            </div>

            {/* Tabs */}
            <div className="flex items-center gap-1 border-b border-border-subtle bg-surface px-5 py-2.5">
              <button
                type="button"
                onClick={() => setTab('menu')}
                className={`rounded-full px-4 py-1.5 text-[12.5px] font-semibold transition-colors ${
                  tab === 'menu'
                    ? 'bg-primary text-on-primary'
                    : 'text-on-surface-muted hover:bg-surface-oat hover:text-on-surface'
                }`}
              >
                Menu ({menuData.total_dishes})
              </button>
              <button
                type="button"
                onClick={() => setTab('reviews')}
                className={`rounded-full px-4 py-1.5 text-[12.5px] font-semibold transition-colors ${
                  tab === 'reviews'
                    ? 'bg-primary text-on-primary'
                    : 'text-on-surface-muted hover:bg-surface-oat hover:text-on-surface'
                }`}
              >
                Reviews &amp; Sentiment ({reviewsData?.total_reviews ?? 0})
              </button>
            </div>

            {/* Drawer Body */}
            <div className="flex-1 overflow-y-auto px-5 py-4 scrollbar-thin">
              {tab === 'menu' ? (
                <div className="space-y-4">
                  {/* Inline Different Restaurant Conflict Prompt */}
                  {conflict && (
                    <div className="flex flex-col gap-2.5 rounded-2xl border border-warning/40 bg-warning-container p-4 text-[12.5px] text-on-warning-container sm:flex-row sm:items-center sm:justify-between">
                      <div className="flex items-start gap-2">
                        <TbReplace className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                        <div>
                          <p className="font-semibold">Different restaurant in cart</p>
                          <p className="mt-0.5 opacity-90">{conflict.message}</p>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <Button variant="secondary" size="sm" onClick={() => setConflict(null)}>
                          Keep Cart
                        </Button>
                        <Button
                          variant="primary"
                          size="sm"
                          loading={addingDishId === conflict.dish.id}
                          onClick={() => void handleAddDish(conflict.dish, true)}
                        >
                          Switch Restaurant &amp; Add
                        </Button>
                      </div>
                    </div>
                  )}

                  {/* Inline Guardrail Error + Safe Alternatives */}
                  {guardrailError && (
                    <div className="space-y-2.5 rounded-2xl border border-error/30 bg-error-container p-4 text-[12.5px] text-on-error-container">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-2">
                          <HiMiniExclamationTriangle className="mt-0.5 h-4 w-4 shrink-0 text-error" />
                          <div>
                            <p className="font-semibold font-mono text-[11px]">{guardrailError.code}</p>
                            <p className="mt-0.5">{guardrailError.message}</p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => setGuardrailError(null)}
                          className="text-on-error-container/70 hover:text-on-error-container"
                        >
                          <HiMiniXMark className="h-4 w-4" />
                        </button>
                      </div>
                      {guardrailError.alternatives.length > 0 && (
                        <div className="rounded-xl border border-border-subtle bg-surface-elevated p-3 text-on-surface">
                          <p className="mb-2 flex items-center gap-1.5 text-[11.5px] font-semibold text-success">
                            <HiMiniShieldCheck className="h-4 w-4" />
                            Safe Alternatives
                          </p>
                          <div className="space-y-2">
                            {guardrailError.alternatives.map((alt) => (
                              <div
                                key={alt.dish_id}
                                className="flex items-center justify-between gap-2 border-b border-border-subtle/70 pb-2 last:border-b-0 last:pb-0"
                              >
                                <div className="min-w-0">
                                  <p className="truncate text-[12.5px] font-semibold">{alt.name}</p>
                                  <p className="text-[11px] text-on-surface-muted">
                                    {alt.restaurant_name} ·{' '}
                                    <span className="font-mono tabular-nums">
                                      {formatINR(alt.price)}
                                    </span>
                                  </p>
                                </div>
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  loading={addingDishId === alt.dish_id}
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

                  {/* Filter Pills */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        { id: 'all', label: 'All' },
                        { id: 'safe', label: 'Safe for Me' },
                        { id: 'veg', label: 'Veg' },
                        { id: 'jain', label: 'Jain' },
                      ] as Array<{ id: MenuFilter; label: string }>
                    ).map((f) => (
                      <Chip
                        key={f.id}
                        active={filter === f.id}
                        tone={f.id === 'safe' ? 'success' : 'default'}
                        onClick={() => setFilter(f.id)}
                      >
                        {f.label}
                      </Chip>
                    ))}
                  </div>

                  {/* Dish List */}
                  {filteredDishes.length === 0 ? (
                    <div className="rounded-2xl border border-border-subtle bg-surface p-8 text-center">
                      <p className="text-[14px] font-semibold text-on-surface">
                        No dishes match this filter
                      </p>
                      <p className="mt-1 text-[12.5px] text-on-surface-muted">
                        Try switching back to &ldquo;All&rdquo; to inspect the full menu.
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {filteredDishes.map((dish) => {
                        const unsafe = !dish.is_safe_for_user
                        return (
                          <div
                            key={dish.id}
                            className={`rounded-2xl border p-4 transition-colors ${
                              unsafe
                                ? 'border-error/25 bg-error-container/30'
                                : 'border-border-subtle bg-surface-elevated hover:border-border-strong'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-3">
                              <FoodThumb
                                src={dish.image_url}
                                alt={dish.name}
                                kind="dish"
                                cuisine={restaurant.cuisine}
                                className="h-16 w-16 shrink-0 rounded-xl object-cover border border-border-subtle"
                              />
                              <div className="min-w-0 flex-1 space-y-1.5">
                                <div className="flex flex-wrap items-center gap-2">
                                  <VegIndicator vegType={dish.veg_type} />
                                  <h3 className="text-[14.5px] font-semibold text-on-surface">
                                    {dish.name}
                                  </h3>
                                  {!dish.is_available && <Badge variant="oat">Sold Out</Badge>}
                                </div>

                                <div className="flex flex-wrap items-center gap-1.5">
                                  <DietBadge
                                    vegType={dish.veg_type}
                                    jainFriendly={dish.jain_friendly}
                                  />
                                  <SpiceBadge level={dish.spice_level} />
                                  <RatingBadge rating={dish.rating} />
                                  {unsafe &&
                                    dish.allergens.map((a) => (
                                      <AllergenBadge key={a} allergen={a} />
                                    ))}
                                </div>

                                {dish.blocked_reasons && dish.blocked_reasons.length > 0 && (
                                  <p className="text-[11.5px] font-medium text-on-error-container">
                                    {dish.blocked_reasons.join(' · ')}
                                  </p>
                                )}

                                <div className="flex flex-wrap items-center gap-3 pt-0.5 text-[12px] text-on-surface-muted">
                                  <span className="font-mono text-[14px] font-semibold text-on-surface tabular-nums">
                                    {formatINR(dish.price)}
                                  </span>
                                  {dish.estimated_total_amount != null && (
                                    <span className="font-mono text-[11px] tabular-nums">
                                      Est. all-in {formatINR(dish.estimated_total_amount)}
                                    </span>
                                  )}
                                  <span className="font-mono text-[11px] tabular-nums">
                                    {formatEta(dish.prep_minutes)} prep
                                  </span>
                                </div>
                              </div>

                              <Button
                                variant={unsafe ? 'secondary' : 'primary'}
                                size="sm"
                                disabled={!dish.is_available || !restaurant.is_open}
                                loading={addingDishId === dish.id}
                                onClick={() => void handleAddDish(dish, false)}
                                className="shrink-0"
                              >
                                <HiMiniPlus className="h-3.5 w-3.5" />
                                Add
                              </Button>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              ) : (
                /* Reviews & Sentiment Tab */
                <div className="space-y-5">
                  {/* Sentiment Breakdown */}
                  <div className="rounded-2xl border border-border-subtle bg-surface p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <div>
                        <h3 className="font-headline text-[17px] font-semibold text-on-surface">
                          Sentiment Breakdown
                        </h3>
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
                        <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-surface-oat">
                          <div
                            style={{ width: `${posPct}%` }}
                            className="bg-success transition-all"
                            title={`Positive ${posPct}%`}
                          />
                          <div
                            style={{ width: `${neuPct}%` }}
                            className="bg-warning transition-all"
                            title={`Neutral ${neuPct}%`}
                          />
                          <div
                            style={{ width: `${negPct}%` }}
                            className="bg-error transition-all"
                            title={`Negative ${negPct}%`}
                          />
                        </div>
                        <div className="flex flex-wrap gap-3 font-mono text-[11px] tabular-nums">
                          <span className="text-success font-semibold">
                            Positive {breakdown.positive} ({posPct}%)
                          </span>
                          <span className="text-on-warning-container font-semibold">
                            Neutral {breakdown.neutral} ({neuPct}%)
                          </span>
                          <span className="text-error font-semibold">
                            Negative {breakdown.negative} ({negPct}%)
                          </span>
                        </div>
                      </>
                    ) : (
                      <p className="text-[12.5px] text-on-surface-muted">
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

                  {/* Write a Review Form */}
                  <form
                    onSubmit={(e) => void handleSubmitReview(e)}
                    className="rounded-2xl border border-border-subtle bg-surface-elevated p-4 space-y-3 shadow-[var(--shadow-card)]"
                  >
                    <div className="flex items-center justify-between">
                      <h3 className="flex items-center gap-1.5 text-[14px] font-semibold text-on-surface">
                        <TbMessageCircle className="h-4 w-4 text-primary" />
                        Write a Review
                      </h3>
                      {!user && (
                        <button
                          type="button"
                          onClick={() => navigate('/auth')}
                          className="text-[12px] font-semibold text-primary hover:underline"
                        >
                          Sign in to post
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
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
                    </div>

                    <textarea
                      rows={3}
                      value={reviewComment}
                      onChange={(e) => setReviewComment(e.target.value)}
                      placeholder="Share taste, spice balance, packaging, or delivery notes…"
                      className="w-full rounded-xl border border-border-subtle bg-surface px-3 py-2.5 text-[13px] text-on-surface placeholder:text-on-surface-muted/70 focus:border-primary focus:outline-none"
                    />

                    <div className="flex justify-end">
                      <Button
                        type="submit"
                        variant="primary"
                        size="sm"
                        loading={submittingReview}
                        disabled={!user || !reviewDishId}
                      >
                        <HiMiniCheckCircle className="h-4 w-4" />
                        Post Review
                      </Button>
                    </div>
                  </form>

                  {/* Review Feed */}
                  <div className="space-y-3">
                    {(reviewsData?.reviews ?? []).length === 0 ? (
                      <p className="py-6 text-center text-[13px] text-on-surface-muted">
                        No reviews yet for this restaurant.
                      </p>
                    ) : (
                      reviewsData!.reviews.map((rev) => (
                        <article
                          key={rev.id}
                          className="rounded-2xl border border-border-subtle bg-surface-elevated p-4 space-y-2"
                        >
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
                          {rev.topics && rev.topics.length > 0 && (
                            <div className="flex flex-wrap gap-1">
                              {rev.topics.map((topic) => (
                                <Badge key={topic} variant="oat" mono>
                                  #{topic}
                                </Badge>
                              ))}
                            </div>
                          )}
                        </article>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>
          </>
        )}
      </aside>
    </div>
  )
}
