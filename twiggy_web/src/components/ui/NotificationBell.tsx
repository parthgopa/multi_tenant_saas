import { useCallback, useEffect, useRef, useState } from 'react'
import {
  HiMiniBell,
  HiMiniCheck,
  HiMiniExclamationTriangle,
  HiMiniStar,
  HiMiniTrash,
  HiMiniUserGroup,
  HiMiniXMark,
} from 'react-icons/hi2'
import { TbPackage, TbReceipt, TbToolsKitchen2 } from 'react-icons/tb'
import { useAuth } from '../../context/AuthContext'
import { apiRequest } from '../../lib/api'
import { formatRelativeTime } from '../../lib/format'
import { subscribeOrdersRealtime } from '../../lib/realtime'
import { Badge } from './Badge'
import { Chip } from './Chip'

export interface AppNotificationItem {
  id: number
  channel: string
  order_id?: string | null
  title: string
  message: string
  event_type: string
  payload: Record<string, unknown>
  is_read: boolean
  created_at: string
}

interface NotificationListResponse {
  channel: string
  unread_count: number
  items: AppNotificationItem[]
}

interface NotificationBellProps {
  /** Called when a user taps a notification (used to navigate to orders, group room, or partner tab). */
  onSelectNotification?: (item: AppNotificationItem) => void
  /** Optional toast callback when a real-time WS notification arrives. */
  onToast?: (tone: 'success' | 'error' | 'info', text: string) => void
  /** Optional real-time push callback (lets dashboards react immediately without polling). */
  onRealtimeEvent?: (item: AppNotificationItem) => void
  /** Optional compact styling for mobile headers or sidebars. */
  className?: string
  showLabel?: boolean
  panelAlign?: 'right' | 'left'
}

function getNotifIcon(eventType: string) {
  const et = (eventType || '').toLowerCase()
  if (et.includes('group')) return <HiMiniUserGroup className="h-4 w-4 text-primary" />
  if (et.includes('low_stock') || et.includes('delete_pending')) {
    return <HiMiniExclamationTriangle className="h-4 w-4 text-warning" />
  }
  if (et.includes('inventory') || et.includes('po_')) {
    return <TbPackage className="h-4 w-4 text-primary" />
  }
  if (et.includes('review')) return <HiMiniStar className="h-4 w-4 text-warning" />
  if (et.includes('menu') || et.includes('restaurant_status')) {
    return <TbToolsKitchen2 className="h-4 w-4 text-success" />
  }
  return <TbReceipt className="h-4 w-4 text-primary" />
}

export function NotificationBell({
  onSelectNotification,
  onToast,
  onRealtimeEvent,
  className = '',
  showLabel = false,
  panelAlign = 'right',
}: NotificationBellProps) {
  const { user, token } = useAuth()
  const [open, setOpen] = useState(false)
  const [filter, setFilter] = useState<'all' | 'unread'>('all')
  const [items, setItems] = useState<AppNotificationItem[]>([])
  const [unreadCount, setUnreadCount] = useState(0)
  const [loading, setLoading] = useState(false)
  const wrapperRef = useRef<HTMLDivElement | null>(null)
  const toastSeenRef = useRef<Set<number>>(new Set())
  const onToastRef = useRef(onToast)
  const onRealtimeRef = useRef(onRealtimeEvent)
  useEffect(() => {
    onToastRef.current = onToast
  }, [onToast])
  useEffect(() => {
    onRealtimeRef.current = onRealtimeEvent
  }, [onRealtimeEvent])

  // Close popover cleanly on outside click or Escape without blocking page interaction
  useEffect(() => {
    if (!open) return
    const handlePointerDown = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Node | null
      if (wrapperRef.current && target && !wrapperRef.current.contains(target)) {
        setOpen(false)
      }
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('touchstart', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('touchstart', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [open])

  const fetchNotifications = useCallback(async () => {
    if (!token) return
    setLoading(true)
    try {
      const data = await apiRequest<NotificationListResponse>('/api/notifications?limit=40')
      setItems(Array.isArray(data.items) ? data.items : [])
      setUnreadCount(Number(data.unread_count || 0))
    } catch {
      // silent fallback
    } finally {
      setLoading(false)
    }
  }, [token])

  useEffect(() => {
    if (!token || !user) return
    void fetchNotifications()
  }, [token, user, fetchNotifications])

  // Shared auto-reconnecting WebSocket push on /ws/orders (customers -> user:<id>, partners -> partner:<rid>)
  useEffect(() => {
    if (!token || !user) return
    return subscribeOrdersRealtime(token, {
      onReconnect: () => {
        void fetchNotifications()
      },
      onMessage: (msg) => {
        const d = msg.data
        if (!d || typeof d.id !== 'number') {
          void fetchNotifications()
          return
        }
        const incoming: AppNotificationItem = {
          id: d.id,
          channel: d.channel ?? '',
          order_id: d.order_id ?? null,
          title: d.title ?? 'New Update',
          message: d.message ?? '',
          event_type: d.event_type ?? msg.type ?? 'info',
          payload: (d.payload as Record<string, unknown>) ?? {},
          is_read: false,
          created_at: d.created_at ?? new Date().toISOString(),
        }
        setItems((prev) => {
          if (prev.some((x) => x.id === incoming.id)) return prev
          return [incoming, ...prev].slice(0, 40)
        })
        setUnreadCount((c) => (toastSeenRef.current.has(incoming.id) ? c : c + 1))

        if (!toastSeenRef.current.has(incoming.id)) {
          toastSeenRef.current.add(incoming.id)
          const tone =
            incoming.event_type.includes('cancel') ||
            incoming.event_type.includes('low_stock') ||
            incoming.event_type.includes('rejected')
              ? 'error'
              : incoming.event_type.includes('delivered') ||
                  incoming.event_type.includes('placed') ||
                  incoming.event_type.includes('approved')
                ? 'success'
                : 'info'
          onToastRef.current?.(tone, incoming.title)
          onRealtimeRef.current?.(incoming)
        }
      },
    })
  }, [token, user?.id, fetchNotifications])

  const handleMarkRead = async (item: AppNotificationItem) => {
    if (!item.is_read) {
      try {
        await apiRequest(`/api/notifications/${item.id}/read`, { method: 'POST' })
        setItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, is_read: true } : x)))
        setUnreadCount((c) => Math.max(0, c - 1))
      } catch {
        // silent
      }
    }
    setOpen(false)
    onSelectNotification?.(item)
  }

  const handleMarkAllRead = async () => {
    try {
      await apiRequest('/api/notifications/read-all', { method: 'POST' })
      setItems((prev) => prev.map((x) => ({ ...x, is_read: true })))
      setUnreadCount(0)
    } catch {
      // silent
    }
  }

  const handleClearRead = async () => {
    try {
      await apiRequest('/api/notifications/clear-read', { method: 'DELETE' })
      setItems((prev) => prev.filter((x) => !x.is_read))
    } catch {
      // silent
    }
  }

  if (!user) return null

  const visibleItems = filter === 'unread' ? items.filter((i) => !i.is_read) : items

  return (
    <div ref={wrapperRef} className={`relative ${className}`}>
      <button
        type="button"
        aria-label={`Notifications${unreadCount > 0 ? ` (${unreadCount} unread)` : ''}`}
        onClick={() => {
          const next = !open
          setOpen(next)
          if (next) void fetchNotifications()
        }}
        className={`relative inline-flex items-center justify-center gap-2 rounded-full border border-border-subtle bg-surface-elevated text-on-surface shadow-xs transition hover:border-primary/40 hover:bg-surface-tint ${
          showLabel ? 'w-full px-3.5 py-2 text-[12.5px] font-semibold' : 'h-9 w-9'
        }`}
      >
        <HiMiniBell className="h-4.5 w-4.5 text-primary shrink-0" />
        {showLabel && <span className="flex-1 text-left">Notifications</span>}
        {unreadCount > 0 && (
          <span
            className={`${
              showLabel ? '' : 'absolute -right-1 -top-1'
            } flex min-w-[18px] h-[18px] items-center justify-center rounded-full bg-primary px-1 font-mono text-[10px] font-bold text-on-primary shadow-xs`}
          >
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Notifications panel"
          className={`fixed inset-x-3 top-16 z-[80] sm:inset-x-auto sm:absolute sm:top-auto sm:mt-2 ${
            panelAlign === 'left' ? 'sm:left-0' : 'sm:right-0'
          } sm:w-96 overflow-hidden rounded-2xl border border-border-subtle bg-surface-elevated shadow-[var(--shadow-float)] animate-fade-up`}
        >
            {/* Header */}
            <div className="flex items-center justify-between border-b border-border-subtle bg-surface px-4 py-3">
              <div className="flex items-center gap-2">
                <HiMiniBell className="h-4 w-4 text-primary" />
                <h3 className="font-headline text-[16px] font-semibold text-on-surface">
                  Notifications
                </h3>
                {unreadCount > 0 && (
                  <Badge variant="primary" mono>
                    {unreadCount} new
                  </Badge>
                )}
              </div>
              <button
                type="button"
                aria-label="Close notifications"
                onClick={() => setOpen(false)}
                className="rounded-lg p-1 text-on-surface-muted hover:bg-surface-oat"
              >
                <HiMiniXMark className="h-4.5 w-4.5" />
              </button>
            </div>

            {/* Filter & Bulk Actions */}
            <div className="flex items-center justify-between gap-2 border-b border-border-subtle/70 bg-surface-oat/35 px-3.5 py-2">
              <div className="flex items-center gap-1">
                <Chip active={filter === 'all'} onClick={() => setFilter('all')}>
                  All
                </Chip>
                <Chip active={filter === 'unread'} tone="primary" onClick={() => setFilter('unread')}>
                  Unread ({unreadCount})
                </Chip>
              </div>
              <div className="flex items-center gap-2 text-[11px] font-semibold">
                {unreadCount > 0 && (
                  <button
                    type="button"
                    onClick={() => void handleMarkAllRead()}
                    className="inline-flex items-center gap-1 text-primary hover:underline"
                  >
                    <HiMiniCheck className="h-3.5 w-3.5" />
                    Read all
                  </button>
                )}
                {items.some((i) => i.is_read) && (
                  <button
                    type="button"
                    aria-label="Clear read notifications"
                    onClick={() => void handleClearRead()}
                    className="inline-flex items-center gap-1 text-on-surface-muted hover:text-error"
                  >
                    <HiMiniTrash className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>

            {/* List */}
            <div className="max-h-[65vh] sm:max-h-96 overflow-y-auto divide-y divide-border-subtle/70 scrollbar-thin">
              {loading && items.length === 0 ? (
                <div className="py-10 text-center text-[12.5px] text-on-surface-muted">
                  Loading updates…
                </div>
              ) : visibleItems.length === 0 ? (
                <div className="py-10 px-6 text-center">
                  <HiMiniBell className="mx-auto h-7 w-7 text-on-surface-muted/50" />
                  <p className="mt-2 text-[13px] font-semibold text-on-surface">
                    All caught up! No {filter === 'unread' ? 'unread ' : ''}alerts right now.
                  </p>
                  <p className="mt-0.5 text-[11.5px] text-on-surface-muted">
                    Order updates, group activity, and stock alerts appear here live.
                  </p>
                </div>
              ) : (
                visibleItems.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => void handleMarkRead(item)}
                    className={`flex w-full items-start gap-3 px-4 py-3 text-left transition hover:bg-surface-oat/45 ${
                      !item.is_read ? 'bg-surface-tint/60' : ''
                    }`}
                  >
                    <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-border-subtle bg-surface-elevated">
                      {getNotifIcon(item.event_type)}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-[12.5px] font-semibold leading-snug text-on-surface">
                          {item.title}
                        </p>
                        {!item.is_read && (
                          <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-primary" />
                        )}
                      </div>
                      <p className="mt-0.5 text-[12px] leading-relaxed text-on-surface-muted">
                        {item.message}
                      </p>
                      <p className="mt-1 font-mono text-[10.5px] text-on-surface-muted/80">
                        {formatRelativeTime(item.created_at)}
                      </p>
                    </div>
                  </button>
                ))
              )}
            </div>
          </div>
      )}
    </div>
  )
}
