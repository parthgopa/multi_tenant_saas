import React, { useEffect, useState } from 'react'
import { NavLink, useNavigate } from 'react-router-dom'
import {
  HiMiniArrowRightOnRectangle,
  HiMiniChevronDown,
  HiMiniMapPin,
  HiMiniShoppingBag,
  HiMiniSparkles,
  HiMiniUserGroup,
} from 'react-icons/hi2'
import { TbCompass, TbReceipt, TbSun, TbCloudRain, TbTemperature } from 'react-icons/tb'
import { useAuth } from '../../context/AuthContext'
import { useCart } from '../../context/CartContext'
import { apiRequest } from '../../lib/api'
import { formatDietLabel, formatINR } from '../../lib/format'
import type { ContextSuggestionResponse } from '../../types/api'
import { BrandLogo } from '../ui/BrandLogo'
import { NotificationBell, type AppNotificationItem } from '../ui/NotificationBell'
import { Toast, type ToastMessage } from '../ui/Toast'
import { CartDrawer } from './CartDrawer'

interface CustomerShellProps {
  children: React.ReactNode
  toast?: ToastMessage | null
  onDismissToast?: () => void
  onShowToast?: (tone: 'success' | 'error' | 'info', text: string) => void
  fullHeight?: boolean
}

export function CustomerShell({
  children,
  toast: externalToast,
  onDismissToast,
  onShowToast,
  fullHeight = false,
}: CustomerShellProps) {
  const { user, logout } = useAuth()
  const { cart, openDrawer } = useCart()
  const navigate = useNavigate()
  const [menuOpen, setMenuOpen] = useState(false)
  const [localToast, setLocalToast] = useState<ToastMessage | null>(null)
  const [weatherCtx, setWeatherCtx] = useState<ContextSuggestionResponse | null>(null)

  const activeToast = externalToast ?? localToast
  const handleDismiss = onDismissToast ?? (() => setLocalToast(null))
  const handleShowToast =
    onShowToast ??
    ((tone: 'success' | 'error' | 'info', text: string) =>
      setLocalToast({ id: String(Date.now()), tone, text }))

  useEffect(() => {
    if (!user?.city) return
    let cancelled = false
    apiRequest<ContextSuggestionResponse>(
      `/api/suggestions/context?city=${encodeURIComponent(user.city)}&limit=3`,
    )
      .then((res) => {
        if (!cancelled) setWeatherCtx(res)
      })
      .catch(() => {
        // graceful silent fallback
      })
    return () => {
      cancelled = true
    }
  }, [user?.city])

  const navItems = [
    { to: '/explore', label: 'Explore', icon: TbCompass, end: false },
    { to: '/genie', label: 'Genie', icon: HiMiniSparkles, end: false },
    { to: '/orders', label: 'Orders', icon: TbReceipt, end: false },
    { to: '/group', label: 'Group Order', icon: HiMiniUserGroup, end: false },
  ]

  const initials = (user?.full_name || user?.email || 'U')
    .split(/\s+/)
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase()

  return (
    <div className={`min-h-screen bg-surface text-on-surface flex flex-col ${fullHeight ? 'h-screen overflow-hidden' : ''}`}>
      {/* Clean Unified Top Navigation Bar — ZERO permanent sidebars */}
      <header className="sticky top-0 z-50 border-b border-border-subtle bg-surface/95 backdrop-blur-md">
        <div className="mx-auto flex md:grid h-14 sm:h-16 max-w-7xl md:grid-cols-[auto_1fr_auto] items-center justify-between gap-2 sm:gap-3 px-3 sm:px-6">
          <div className="flex items-center gap-2 sm:gap-3.5 min-w-0 shrink-0">
            <button
              type="button"
              onClick={() => navigate('/explore')}
              className="flex shrink-0 items-center focus-visible:outline-none"
            >
              <span className="sm:hidden">
                <BrandLogo compact />
              </span>
              <span className="hidden sm:inline-flex">
                <BrandLogo />
              </span>
            </button>

            {user && (
              <div className="hidden xl:flex items-center gap-1.5 rounded-full border border-border-subtle bg-surface-oat/80 px-3 py-1.5 text-[12px] text-on-surface-muted whitespace-nowrap">
                <HiMiniMapPin className="h-3.5 w-3.5 text-primary shrink-0" />
                <span className="font-semibold text-on-surface">{user.city}</span>
                {weatherCtx?.weather && (
                  <>
                    <span className="text-border-strong">·</span>
                    {weatherCtx.weather.is_rainy ? (
                      <TbCloudRain className="h-3.5 w-3.5 text-primary shrink-0" />
                    ) : weatherCtx.weather.condition === 'hot' ? (
                      <TbTemperature className="h-3.5 w-3.5 text-warning shrink-0" />
                    ) : (
                      <TbSun className="h-3.5 w-3.5 text-warning shrink-0" />
                    )}
                    <span className="font-mono text-[11px] tabular-nums">
                      {Math.round(weatherCtx.weather.temperature_c)}°C
                    </span>
                  </>
                )}
              </div>
            )}
          </div>

          {/* Balanced Centered Nav Pills */}
          <nav className="hidden md:flex items-center justify-self-center gap-1 rounded-full border border-border-subtle bg-surface-elevated p-1 shadow-[var(--shadow-card)]">
            {navItems.map(({ to, label, icon: Icon, end }) => (
              <NavLink
                key={to}
                to={to}
                end={end}
                className={({ isActive }) =>
                  `inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-[13px] font-semibold transition-all duration-150 whitespace-nowrap ${
                    isActive
                      ? 'bg-primary text-on-primary shadow-sm'
                      : 'text-on-surface-muted hover:bg-surface-oat hover:text-on-surface'
                  }`
                }
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{label}</span>
              </NavLink>
            ))}
          </nav>

          {/* Right Actions: Cart Pill + Notification Bell + User Menu */}
          <div className="flex items-center justify-self-end gap-1.5 sm:gap-2">
            {user && user.role !== 'partner' && (
              <NotificationBell
                onToast={handleShowToast}
                onSelectNotification={(item: AppNotificationItem) => {
                  const groupCode =
                    typeof item.payload?.code === 'string'
                      ? item.payload.code
                      : typeof item.payload?.group_code === 'string'
                        ? item.payload.group_code
                        : null
                  if (groupCode && item.event_type.includes('group')) {
                    navigate(`/group/${encodeURIComponent(groupCode)}`)
                  } else if (item.order_id || item.event_type.includes('order')) {
                    navigate('/orders')
                  }
                }}
              />
            )}
            {user && user.role !== 'partner' && (
              <button
                type="button"
                onClick={openDrawer}
                className="inline-flex items-center gap-1.5 rounded-full border border-border-subtle bg-surface-elevated px-3.5 py-2 text-[12px] font-semibold text-on-surface shadow-xs transition hover:border-primary/40 hover:bg-surface-tint"
              >
                <HiMiniShoppingBag className="h-4 w-4 text-primary" />
                <span>Cart</span>
                {cart.item_count > 0 && (
                  <>
                    <span className="text-border-strong">·</span>
                    <span className="font-mono tabular-nums">{cart.item_count}</span>
                    <span className="hidden sm:inline text-border-strong">·</span>
                    <span className="hidden sm:inline font-mono tabular-nums text-primary">
                      {formatINR(cart.total_amount)}
                    </span>
                  </>
                )}
              </button>
            )}

            {user ? (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setMenuOpen((v) => !v)}
                  className="inline-flex items-center gap-2 rounded-full border border-border-subtle bg-surface-elevated py-1 pl-1 pr-2.5 text-[12px] font-semibold text-on-surface hover:bg-surface-oat"
                >
                  <span className="flex h-7 w-7 items-center justify-center rounded-full bg-surface-oat font-mono text-[11px] font-semibold text-on-surface">
                    {initials}
                  </span>
                  <span className="hidden sm:inline max-w-[100px] truncate">{user.full_name.split(' ')[0]}</span>
                  <HiMiniChevronDown className="h-3.5 w-3.5 text-on-surface-muted" />
                </button>
                {menuOpen && (
                  <>
                    <button
                      type="button"
                      aria-label="Close profile menu"
                      onClick={() => setMenuOpen(false)}
                      className="fixed inset-0 z-40"
                    />
                    <div className="absolute right-0 z-50 mt-2 w-60 rounded-2xl border border-border-subtle bg-surface-elevated p-2 shadow-[var(--shadow-float)]">
                      <div className="border-b border-border-subtle px-3 py-2.5">
                        <p className="truncate text-[13px] font-semibold text-on-surface">
                          {user.full_name}
                        </p>
                        <p className="truncate text-[11px] text-on-surface-muted">{user.email}</p>
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          <span className="rounded-full bg-success-container px-2 py-0.5 text-[10px] font-semibold text-on-success-container">
                            {formatDietLabel(user.diet)}
                          </span>
                          <span className="rounded-full bg-surface-oat px-2 py-0.5 text-[10px] font-semibold text-on-surface-muted">
                            {user.city}
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setMenuOpen(false)
                          navigate('/orders')
                        }}
                        className="mt-1 flex w-full items-center gap-2 rounded-xl px-3 py-2 text-[13px] text-on-surface hover:bg-surface-oat"
                      >
                        <TbReceipt className="h-4 w-4 text-on-surface-muted" />
                        Orders &amp; Guardrails
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setMenuOpen(false)
                          logout()
                          navigate('/auth')
                        }}
                        className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-[13px] text-error hover:bg-error-container"
                      >
                        <HiMiniArrowRightOnRectangle className="h-4 w-4" />
                        Sign Out
                      </button>
                    </div>
                  </>
                )}
              </div>
            ) : (
              <button
                type="button"
                onClick={() => navigate('/auth')}
                className="rounded-full bg-primary px-4 py-2 text-[12px] font-semibold text-on-primary hover:bg-primary-hover"
              >
                Sign In
              </button>
            )}
          </div>
        </div>

        {/* Mobile Nav Strip */}
        <nav className="flex md:hidden items-center justify-around border-t border-border-subtle bg-surface-elevated px-2 py-1.5">
          {navItems.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) =>
                `inline-flex flex-col items-center gap-0.5 rounded-xl px-3 py-1 text-[10px] font-semibold ${
                  isActive ? 'bg-surface-tint text-primary' : 'text-on-surface-muted'
                }`
              }
            >
              <Icon className="h-4 w-4" />
              <span>{label}</span>
            </NavLink>
          ))}
        </nav>
      </header>

      <main className={`flex-1 ${fullHeight ? 'min-h-0 flex flex-col overflow-hidden' : ''}`}>
        {children}
      </main>

      <CartDrawer onToast={handleShowToast} />
      <Toast toast={activeToast} onDismiss={handleDismiss} />
    </div>
  )
}
