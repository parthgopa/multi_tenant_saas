import { useCallback, useEffect, useState } from 'react'
import {
  HiMiniMagnifyingGlass,
  HiMiniMapPin,
  HiMiniShieldCheck,
  HiMiniShoppingBag,
  HiMiniSparkles,
} from 'react-icons/hi2'
import {
  TbArrowRight,
  TbClock,
  TbCloudRain,
  TbLoader2,
  TbSun,
  TbTemperature,
} from 'react-icons/tb'
import { CustomerShell } from '../components/layout/CustomerShell'
import { Badge, RatingBadge, VegIndicator } from '../components/ui/Badge'
import { Chip } from '../components/ui/Chip'
import { FoodThumb } from '../components/ui/FoodThumb'
import type { ToastMessage } from '../components/ui/Toast'
import { useAuth } from '../context/AuthContext'
import { useCart } from '../context/CartContext'
import { ApiError, apiRequest } from '../lib/api'
import { formatEta, formatINR } from '../lib/format'
import {
  CITIES,
  CUISINES,
  type ContextSuggestionResponse,
  type RestaurantSearchResponse,
} from '../types/api'

const BUDGET_PILLS: Array<{ label: string; value: number | null }> = [
  { label: 'Any', value: null },
  { label: '≤ ₹250', value: 250 },
  { label: '≤ ₹350', value: 350 },
  { label: '≤ ₹500', value: 500 },
]

export default function ExplorePage() {
  const { user } = useAuth()
  const { cart, openDrawer } = useCart()

  const [city, setCity] = useState<string>(user?.city || 'Bengaluru')
  const [query, setQuery] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [cuisine, setCuisine] = useState<string>('All')
  const [sortBy, setSortBy] = useState<'rating' | 'eta' | 'price'>('rating')
  const [maxTotal, setMaxTotal] = useState<number | null>(null)
  const [openOnly, setOpenOnly] = useState(true)

  const [data, setData] = useState<RestaurantSearchResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [weatherCtx, setWeatherCtx] = useState<ContextSuggestionResponse | null>(null)

  const [toast, setToast] = useState<ToastMessage | null>(null)

  const showToast = useCallback((tone: 'success' | 'error' | 'info', text: string) => {
    setToast({ id: String(Date.now()), tone, text })
  }, [])

  // Sync city when user profile loads
  useEffect(() => {
    if (user?.city) setCity(user.city)
  }, [user?.city])

  // Debounce search query
  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(query.trim()), 280)
    return () => window.clearTimeout(t)
  }, [query])

  // Live weather/meal-slot suggestions
  useEffect(() => {
    let cancelled = false
    apiRequest<ContextSuggestionResponse>(
      `/api/suggestions/context?city=${encodeURIComponent(city)}&limit=4`,
    )
      .then((res) => {
        if (!cancelled) setWeatherCtx(res)
      })
      .catch(() => {
        if (!cancelled) setWeatherCtx(null)
      })
    return () => {
      cancelled = true
    }
  }, [city])

  // Fetch restaurants from real API
  const fetchRestaurants = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const params = new URLSearchParams()
      params.set('city', city)
      if (cuisine !== 'All') params.set('cuisine', cuisine)
      if (debouncedQuery) params.set('query', debouncedQuery)
      if (maxTotal !== null) params.set('max_total', String(maxTotal))
      params.set('open_only', String(openOnly))
      params.set('sort_by', sortBy)
      params.set('limit', '60')

      const res = await apiRequest<RestaurantSearchResponse>(
        `/api/restaurants?${params.toString()}`,
      )
      setData(res)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load kitchens right now.')
    } finally {
      setLoading(false)
    }
  }, [city, cuisine, debouncedQuery, maxTotal, openOnly, sortBy])

  useEffect(() => {
    void fetchRestaurants()
  }, [fetchRestaurants])

  const restaurants = data?.restaurants ?? []

  return (
    <CustomerShell
      toast={toast}
      onDismissToast={() => setToast(null)}
      onShowToast={showToast}
    >
      <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 pb-28 space-y-6">
        {/* Editorial Header */}
        <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
          <div>
            <h1 className="font-display text-[32px] sm:text-[36px] font-semibold tracking-tight leading-tight text-on-surface">
              Explore Kitchens
            </h1>
            <p className="mt-1 text-[14px] text-on-surface-muted">
              {user
                ? `Filtered live for your ${user.diet.toUpperCase()} profile with real-time ETA & safety checks.`
                : 'Discover top-rated local kitchens with live delivery estimates and transparent pricing.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <label className="inline-flex items-center gap-1.5 rounded-xl border border-border-subtle bg-surface-elevated px-3 py-2 text-[13px] font-semibold text-on-surface shadow-xs">
              <HiMiniMapPin className="h-4 w-4 text-primary shrink-0" />
              <span className="sr-only">City</span>
              <select
                value={city}
                onChange={(e) => setCity(e.target.value)}
                className="bg-transparent focus:outline-none"
              >
                {CITIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </label>

            <div className="relative min-w-[220px] flex-1 sm:w-64">
              <HiMiniMagnifyingGlass className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-on-surface-muted" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search dishes or kitchens…"
                className="w-full rounded-xl border border-border-subtle bg-surface-elevated py-2 pl-9 pr-3 text-[13px] text-on-surface shadow-xs placeholder:text-on-surface-muted/75 focus:border-primary focus:outline-none"
              />
            </div>
          </div>
        </div>

        {/* Live Weather & Meal-Slot Recommendation Strip (High-Visibility Editorial Callout) */}
        {weatherCtx && (
          <section className="rounded-2xl border border-primary/30 bg-gradient-to-r from-surface-tint via-surface-elevated to-surface-elevated p-4 sm:p-5 shadow-[var(--shadow-card)]">
            <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex items-start gap-3.5">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-primary text-on-primary shadow-xs">
                  {weatherCtx.weather.is_rainy ? (
                    <TbCloudRain className="h-6 w-6" />
                  ) : weatherCtx.weather.condition === 'hot' ? (
                    <TbTemperature className="h-6 w-6" />
                  ) : (
                    <TbSun className="h-6 w-6" />
                  )}
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="primary">
                      <HiMiniSparkles className="h-3 w-3" />
                      Recommended Now
                    </Badge>
                    <span className="inline-flex items-center gap-1 text-[11.5px] font-semibold uppercase tracking-wide text-primary">
                      {weatherCtx.meal_slot} · {Math.round(weatherCtx.weather.temperature_c)}°C
                    </span>
                    <span className="text-[11.5px] text-on-surface-muted">
                      {weatherCtx.weather.description}
                    </span>
                  </div>
                  <p className="mt-1 font-headline text-[17px] font-semibold text-on-surface">
                    {weatherCtx.headline}
                  </p>
                </div>
              </div>

              {weatherCtx.recommendations.length > 0 && (
                <div className="flex gap-2.5 overflow-x-auto pb-1 scrollbar-thin">
                  {weatherCtx.recommendations.slice(0, 3).map((rec) => (
                    <a
                      key={rec.dish_id}
                      href={`/restaurants/${encodeURIComponent(rec.restaurant_slug || rec.restaurant_id)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex shrink-0 items-center gap-3 rounded-xl border border-primary/20 bg-surface-elevated px-3 py-2 text-left shadow-xs transition hover:-translate-y-0.5 hover:border-primary/50 hover:shadow-[var(--shadow-card)]"
                    >
                      <FoodThumb
                        src={rec.image_url}
                        alt={rec.dish_name}
                        kind="dish"
                        cuisine={rec.cuisine}
                        className="h-11 w-11 shrink-0 rounded-lg object-cover border border-border-subtle"
                      />
                      <div className="min-w-0">
                        <p className="max-w-[155px] truncate text-[12.5px] font-semibold text-on-surface">
                          {rec.dish_name}
                        </p>
                        <p className="max-w-[155px] truncate text-[11px] text-on-surface-muted">
                          {rec.restaurant_name}
                        </p>
                        <p className="text-[11px] text-on-surface-muted">
                          <span className="font-mono font-semibold tabular-nums text-on-surface">
                            {formatINR(rec.estimated_total_amount)}
                          </span>{' '}
                          ·{' '}
                          <span className="font-mono tabular-nums">
                            {formatEta(rec.estimated_eta_minutes)}
                          </span>
                        </p>
                      </div>
                    </a>
                  ))}
                </div>
              )}
            </div>
          </section>
        )}

        {/* Filter Controls */}
        <div className="space-y-3">
          {/* Cuisine Chips */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-thin">
            {(['All', ...CUISINES] as const).map((c) => (
              <Chip
                key={c}
                active={cuisine === c}
                tone="primary"
                onClick={() => setCuisine(c)}
              >
                {c}
              </Chip>
            ))}
          </div>

          {/* Budget, Sort, Open Only */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border-subtle bg-surface-elevated px-4 py-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-[11.5px] font-semibold text-on-surface-muted">
                All-in budget:
              </span>
              {BUDGET_PILLS.map((pill) => (
                <Chip
                  key={pill.label}
                  active={maxTotal === pill.value}
                  onClick={() => setMaxTotal(pill.value)}
                >
                  {pill.label}
                </Chip>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <label className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-border-subtle bg-surface px-3 py-1.5 text-[12px] font-semibold text-on-surface">
                <input
                  type="checkbox"
                  checked={openOnly}
                  onChange={(e) => setOpenOnly(e.target.checked)}
                  className="h-3.5 w-3.5 accent-primary"
                />
                Open Only
              </label>

              <label className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-on-surface-muted">
                Sort:
                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as 'rating' | 'eta' | 'price')}
                  className="rounded-lg border border-border-subtle bg-surface px-2.5 py-1.5 text-[12px] font-semibold text-on-surface focus:border-primary focus:outline-none"
                >
                  <option value="rating">Top Rated</option>
                  <option value="eta">Fastest ETA</option>
                  <option value="price">Lowest Price</option>
                </select>
              </label>
            </div>
          </div>
        </div>

        {/* Restaurant Grid */}
        {loading ? (
          <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 6 }).map((_, idx) => (
              <div
                key={idx}
                className="overflow-hidden rounded-2xl border border-border-subtle bg-surface-elevated animate-pulse"
              >
                <div className="aspect-[16/10] bg-surface-oat" />
                <div className="space-y-2.5 p-4">
                  <div className="h-5 w-2/3 rounded bg-surface-oat" />
                  <div className="h-3.5 w-1/2 rounded bg-surface-oat" />
                  <div className="h-8 w-full rounded bg-surface-oat" />
                </div>
              </div>
            ))}
          </div>
        ) : error ? (
          <div className="rounded-2xl border border-error/25 bg-error-container p-8 text-center">
            <p className="font-headline text-[20px] font-semibold text-on-error-container">
              Could not load kitchens
            </p>
            <p className="mt-1 text-[13px] text-on-error-container/85">{error}</p>
            <button
              type="button"
              onClick={() => void fetchRestaurants()}
              className="mt-4 rounded-xl bg-surface-elevated px-4 py-2 text-[13px] font-semibold text-on-surface hover:bg-surface-oat"
            >
              Retry
            </button>
          </div>
        ) : restaurants.length === 0 ? (
          <div className="rounded-2xl border border-border-subtle bg-surface-elevated p-12 text-center shadow-[var(--shadow-card)]">
            <p className="font-headline text-[22px] font-semibold text-on-surface">
              No matching kitchens in {city}
            </p>
            <p className="mt-1.5 text-[13.5px] text-on-surface-muted">
              {data?.min_safe_order_total_in_city
                ? `Lowest safe all-in order in ${city} starts at ${formatINR(data.min_safe_order_total_in_city)}. Try relaxing your budget or cuisine filter.`
                : 'Try adjusting your search query, cuisine chip, or Open Only filter.'}
            </p>
            <button
              type="button"
              onClick={() => {
                setCuisine('All')
                setMaxTotal(null)
                setQuery('')
                setOpenOnly(false)
              }}
              className="mt-5 rounded-xl bg-primary px-4 py-2 text-[13px] font-semibold text-on-primary hover:bg-primary-hover"
            >
              Reset Filters
            </button>
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between text-[12.5px] text-on-surface-muted">
              <span>
                Showing <span className="font-mono font-semibold text-on-surface">{restaurants.length}</span>{' '}
                {restaurants.length === 1 ? 'kitchen' : 'kitchens'} in {city}
              </span>
              {loading && <TbLoader2 className="h-4 w-4 animate-spin text-primary" />}
            </div>

            <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">
              {restaurants.map((rest) => (
                <a
                  key={rest.id}
                  href={`/restaurants/${encodeURIComponent(rest.slug || rest.id)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="group flex flex-col overflow-hidden rounded-2xl border border-border-subtle bg-surface-elevated text-left shadow-[var(--shadow-card)] transition-all hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-[var(--shadow-float)]"
                >
                  <div className="relative aspect-[16/10] w-full overflow-hidden bg-surface-oat">
                    <FoodThumb
                      src={rest.image_url}
                      alt={rest.name}
                      kind="restaurant"
                      cuisine={rest.cuisine}
                      loading="lazy"
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                    />
                    <div className="absolute left-3 top-3 flex items-center gap-1.5">
                      <Badge variant={rest.is_open ? 'success' : 'error'}>
                        {rest.is_open ? 'Open' : 'Closed'}
                      </Badge>
                    </div>
                    <div className="absolute right-3 top-3">
                      <RatingBadge rating={rest.rating} />
                    </div>
                    <div className="absolute bottom-3 left-3">
                      <Badge variant="default" mono className="shadow-xs">
                        <TbClock className="h-3 w-3 text-primary" />
                        {formatEta(rest.estimated_eta_minutes)}
                      </Badge>
                    </div>
                  </div>

                  <div className="flex flex-1 flex-col gap-2.5 p-4">
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <h2 className="line-clamp-1 font-headline text-[19px] font-semibold text-on-surface group-hover:text-primary transition-colors">
                          {rest.name}
                        </h2>
                        {rest.min_dish_price != null && (
                          <span className="shrink-0 font-mono text-[12px] font-semibold tabular-nums text-on-surface-muted">
                            from {formatINR(rest.min_dish_price)}
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-[12.5px] text-on-surface-muted">
                        {rest.cuisine} · {rest.distance_km.toFixed(1)} km
                      </p>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <Badge variant="success" mono>
                        <HiMiniShieldCheck className="h-3 w-3" />
                        {rest.matching_dish_count}{' '}
                        {rest.matching_dish_count === 1 ? 'safe dish' : 'safe dishes'}
                      </Badge>
                    </div>

                    {rest.sample_dishes && rest.sample_dishes.length > 0 && (
                      <div className="mt-auto space-y-1.5 border-t border-border-subtle/80 pt-2.5">
                        {rest.sample_dishes.slice(0, 2).map((dish) => (
                          <div
                            key={dish.id}
                            className="flex items-center justify-between gap-2 text-[12px]"
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <FoodThumb
                                src={dish.image_url}
                                alt={dish.name}
                                kind="dish"
                                cuisine={rest.cuisine}
                                className="h-7 w-7 shrink-0 rounded-md object-cover border border-border-subtle"
                              />
                              <VegIndicator vegType={dish.veg_type} />
                              <span className="truncate text-on-surface">{dish.name}</span>
                            </div>
                            <span className="shrink-0 font-mono tabular-nums text-on-surface-muted">
                              {formatINR(dish.price)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </a>
              ))}
            </div>
          </>
        )}
      </div>

      {/* Floating Bottom Cart Bar (ONLY shown when cart.item_count > 0) */}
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
    </CustomerShell>
  )
}
