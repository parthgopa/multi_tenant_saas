import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Bell,
  BellRing,
  CheckCheck,
  MessageSquare,
  Package,
  RotateCcw,
  TrendingDown,
  Truck,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  fetchCustomerNotifications,
  getNotificationsWsUrl,
  markAllNotificationsRead,
} from '../lib/api';
import type { NotificationItem } from '../types/api';

export function NotificationBell() {
  const { customerToken } = useAuth();
  const navigate = useNavigate();

  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [open, setOpen] = useState(false);
  const [toast, setToast] = useState<NotificationItem | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const loadNotifications = useCallback(async () => {
    if (!customerToken) return;
    try {
      const data = await fetchCustomerNotifications(customerToken);
      setNotifications(data.notifications);
      setUnreadCount(data.unread_count);
    } catch {
      // Silent retry via WebSocket/manual open
    }
  }, [customerToken]);

  useEffect(() => {
    void loadNotifications();
  }, [loadNotifications]);

  // Live WebSocket connection with automatic reconnect
  useEffect(() => {
    if (!customerToken) return;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let disposed = false;

    const connect = () => {
      if (disposed) return;
      ws = new WebSocket(getNotificationsWsUrl(customerToken));

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg?.type === 'notification' && msg.data) {
            const incoming = msg.data as NotificationItem;
            setNotifications((prev) => {
              if (prev.some((n) => n.id === incoming.id)) return prev;
              return [incoming, ...prev].slice(0, 30);
            });
            setUnreadCount((c) => c + 1);
            setToast(incoming);
            setTimeout(() => {
              setToast((curr) => (curr?.id === incoming.id ? null : curr));
            }, 5000);
            // Notify MyOrdersPage to refresh order statuses immediately
            window.dispatchEvent(new CustomEvent('ether:orders-updated'));
          }
        } catch {
          // Ignore malformed frames
        }
      };

      ws.onclose = () => {
        if (!disposed) {
          reconnectTimer = window.setTimeout(connect, 3500);
        }
      };
    };

    connect();

    return () => {
      disposed = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (ws && ws.readyState <= WebSocket.OPEN) ws.close();
    };
  }, [customerToken]);

  // Close dropdown on outside click
  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const handleMarkAllRead = async () => {
    if (!customerToken) return;
    await markAllNotificationsRead(customerToken);
    setUnreadCount(0);
    setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })));
  };

  const renderIcon = (eventType: string) => {
    if (eventType === 'order_refunded') {
      return <RotateCcw className="h-4 w-4 text-rose-600" />;
    }
    if (eventType === 'price_drop') {
      return <TrendingDown className="h-4 w-4 text-emerald-600" />;
    }
    if (eventType === 'back_in_stock') {
      return <BellRing className="h-4 w-4 text-indigo-600" />;
    }
    if (eventType === 'review_reply') {
      return <MessageSquare className="h-4 w-4 text-amber-600" />;
    }
    if (eventType === 'status_updated') {
      return <Truck className="h-4 w-4 text-indigo-600" />;
    }
    return <Package className="h-4 w-4 text-emerald-600" />;
  };

  return (
    <>
      <div ref={containerRef} className="relative">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-label="Order notifications"
          className="relative inline-flex cursor-pointer items-center justify-center rounded-lg border border-slate-200 bg-white p-2 text-slate-700 transition hover:bg-slate-50"
        >
          <Bell className="h-4 w-4" />
          {unreadCount > 0 && (
            <span className="absolute -top-1.5 -right-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] font-bold text-white">
              {unreadCount > 50 ? '50+' : unreadCount}
            </span>
          )}
        </button>

        {open && (
          <div className="absolute right-0 mt-2 w-[360px] max-w-[92vw] overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl sm:w-[440px]">
            <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
              <span className="text-xs font-bold text-slate-900">
                Order Updates
              </span>
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={handleMarkAllRead}
                  className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-semibold text-indigo-600 hover:text-indigo-700"
                >
                  <CheckCheck className="h-3.5 w-3.5" />
                  <span>Mark all read</span>
                </button>
              )}
            </div>

            <div className="max-h-80 divide-y divide-slate-100 overflow-y-auto">
              {notifications.length === 0 ? (
                <p className="px-4 py-8 text-center text-xs text-slate-400">
                  No notifications yet. Order confirmations and shipping updates
                  appear here live.
                </p>
              ) : (
                notifications.map((n) => (
                  <button
                    key={n.id}
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      navigate('/orders');
                    }}
                    className={`flex w-full cursor-pointer items-start gap-3 px-4 py-3 text-left transition hover:bg-slate-50 ${
                      !n.is_read ? 'bg-indigo-50/40' : 'bg-white'
                    }`}
                  >
                    <div className="mt-0.5 shrink-0">{renderIcon(n.event_type)}</div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <p className="truncate text-xs font-semibold text-slate-900">
                          {n.title}
                        </p>
                        {!n.is_read && (
                          <span className="h-2 w-2 shrink-0 rounded-full bg-indigo-600" />
                        )}
                      </div>
                      <p className="mt-0.5 text-xs text-slate-600">{n.message}</p>
                      <p className="mt-1 text-[10px] text-slate-400">
                        {new Date(n.created_at).toLocaleTimeString()}
                      </p>
                    </div>
                  </button>
                ))
              )}
            </div>
          </div>
        )}
      </div>

      {/* Live WebSocket Toast Banner (Top-Right below Navbar) */}
      {toast && (
        <div
          onClick={() => {
            setToast(null);
            navigate('/orders');
          }}
          className="fixed top-20 right-4 z-50 flex max-w-sm cursor-pointer items-start gap-3 rounded-xl border border-indigo-200 bg-white p-3.5 shadow-lg transition"
        >
          <div className="mt-0.5 shrink-0">{renderIcon(toast.event_type)}</div>
          <div className="min-w-0 flex-1">
            <p className="text-xs font-bold text-slate-900">{toast.title}</p>
            <p className="mt-0.5 text-xs text-slate-600">{toast.message}</p>
          </div>
        </div>
      )}
    </>
  );
}
