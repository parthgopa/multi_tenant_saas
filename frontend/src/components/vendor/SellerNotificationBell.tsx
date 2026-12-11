import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  CheckCheck,
  PackageCheck,
  Pencil,
  PlusCircle,
  ShoppingBag,
  Star,
  Trash2,
  Truck,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  fetchVendorNotifications,
  getVendorNotificationsWsUrl,
  markAllVendorNotificationsRead,
} from '../../lib/api';
import type { NotificationItem } from '../../types/api';

interface Props {
  onNavigate?: (
    section:
      | 'overview'
      | 'products'
      | 'inventory'
      | 'orders'
      | 'reviews'
      | 'assistant'
      | 'governance'
  ) => void;
}

export function SellerNotificationBell({ onNavigate }: Props) {
  const { token, vendor } = useAuth();
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [open, setOpen] = useState(false);
  const [toast, setToast] = useState<NotificationItem | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const loadNotifications = useCallback(async () => {
    if (!token) return;
    try {
      const data = await fetchVendorNotifications(token);
      setNotifications(data.notifications);
      setUnreadCount(data.unread_count);
    } catch {
      // silent retry
    }
  }, [token]);

  useEffect(() => {
    void loadNotifications();
  }, [loadNotifications, vendor?.id]);

  // Live WebSocket for seller notifications (new orders, low stock, product create/update)
  useEffect(() => {
    if (!token) return;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let disposed = false;

    const connect = () => {
      if (disposed) return;
      ws = new WebSocket(getVendorNotificationsWsUrl(token));

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg?.type === 'notification' && msg.data) {
            const incoming = msg.data as NotificationItem;
            setNotifications((prev) => {
              if (prev.some((n) => n.id === incoming.id)) return prev;
              return [incoming, ...prev].slice(0, 35);
            });
            setUnreadCount((c) => c + 1);
            setToast(incoming);
            setTimeout(() => {
              setToast((curr) => (curr?.id === incoming.id ? null : curr));
            }, 5000);
          }
        } catch {
          // ignore malformed frames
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
  }, [token]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const handleMarkAllRead = async () => {
    if (!token) return;
    await markAllVendorNotificationsRead(token);
    setUnreadCount(0);
    setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })));
  };

  const handleItemClick = (n: NotificationItem) => {
    setOpen(false);
    if (!onNavigate) return;
    if (n.event_type === 'new_order') onNavigate('orders');
    else if (
      n.event_type === 'po_created' ||
      n.event_type === 'po_received' ||
      n.event_type === 'low_stock'
    ) {
      onNavigate('inventory');
    } else if (
      n.event_type === 'new_review' ||
      n.event_type === 'negative_review'
    ) {
      onNavigate('reviews');
    } else onNavigate('products');
  };

  const renderIcon = (eventType: string) => {
    if (eventType === 'new_order') {
      return <ShoppingBag className="h-4 w-4 text-emerald-600" />;
    }
    if (eventType === 'po_created') {
      return <Truck className="h-4 w-4 text-sky-600" />;
    }
    if (eventType === 'po_received') {
      return <PackageCheck className="h-4 w-4 text-emerald-600" />;
    }
    if (eventType === 'new_review') {
      return <Star className="h-4 w-4 fill-amber-400 text-amber-500" />;
    }
    if (eventType === 'negative_review') {
      return <AlertTriangle className="h-4 w-4 text-rose-600" />;
    }
    if (eventType === 'low_stock') {
      return <AlertTriangle className="h-4 w-4 text-amber-600" />;
    }
    if (eventType === 'product_created') {
      return <PlusCircle className="h-4 w-4 text-indigo-600" />;
    }
    if (eventType === 'product_deleted') {
      return <Trash2 className="h-4 w-4 text-rose-600" />;
    }
    return <Pencil className="h-4 w-4 text-sky-600" />;
  };

  return (
    <>
      <div ref={containerRef} className="relative">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-label="Store alerts and notifications"
          className="relative inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
        >
          <Bell className="h-4 w-4 text-indigo-600" />
          <span className="hidden sm:inline">Alerts</span>
          {unreadCount > 0 && (
            <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] font-bold text-white">
              {unreadCount > 50 ? '50+' : unreadCount}
            </span>
          )}
        </button>

        {open && (
          <div className="absolute right-0 z-50 mt-2 w-[360px] max-w-[92vw] overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl sm:w-[440px]">
            <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
              <div>
                <span className="block text-xs font-bold text-slate-900">
                  Store Alerts
                </span>
                <span className="text-[10px] text-slate-400">
                  Orders • Restock POs • Reviews • Low stock
                </span>
              </div>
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

            <div className="max-h-96 divide-y divide-slate-100 overflow-y-auto">
              {notifications.length === 0 ? (
                <p className="px-4 py-10 text-center text-xs text-slate-400">
                  No store alerts yet. Incoming orders, low-stock warnings, and
                  catalog updates appear here live.
                </p>
              ) : (
                notifications.map((n) => (
                  <button
                    key={n.id}
                    type="button"
                    onClick={() => handleItemClick(n)}
                    className={`flex w-full cursor-pointer items-start gap-3 px-4 py-3 text-left transition hover:bg-slate-50 ${
                      !n.is_read ? 'bg-indigo-50/40' : 'bg-white'
                    }`}
                  >
                    <div className="mt-0.5 shrink-0">{renderIcon(n.event_type)}</div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <p className="truncate text-xs font-bold text-slate-900">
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

      {/* Live Seller Toast */}
      {toast && (
        <div
          onClick={() => {
            setToast(null);
            handleItemClick(toast);
          }}
          className="fixed top-16 right-5 z-50 flex max-w-md cursor-pointer items-start gap-3 rounded-xl border border-indigo-200 bg-white p-3.5 shadow-xl transition"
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
