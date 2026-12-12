import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useLocation } from 'react-router-dom';
import {
  AlertTriangle,
  Bell,
  BellRing,
  Bot,
  Check,
  ExternalLink,
  Globe,
  Image as ImageIcon,
  Loader2,
  Maximize2,
  MessageCircle,
  Minimize2,
  RotateCcw,
  Send,
  ShoppingCart,
  Sparkles,
  Star,
  User,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useCart } from '../context/CartContext';
import {
  ApiError,
  confirmCustomerRefund,
  createCustomerAlert,
  sendCustomerSupportMessage,
} from '../lib/api';
import { formatINR, resolveImageUrl } from '../lib/format';
import type {
  AiTelemetry,
  CustomerCartAction,
  PendingCustomerRefund,
  StoreProductItem,
} from '../types/api';
import { AiTraceBadge } from './AiTraceBadge';
import { MarkdownMessage } from './MarkdownMessage';

interface ChatMsg {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  recommendedProducts?: StoreProductItem[];
  cartActions?: CustomerCartAction[];
  telemetry?: AiTelemetry | null;
}

const LANGUAGE_OPTIONS = [
  { code: 'auto', label: 'Auto' },
  { code: 'en', label: 'EN' },
  { code: 'hi', label: 'हिंदी' },
  { code: 'hinglish', label: 'Hinglish' },
  { code: 'gu', label: 'ગુજરાતી' },
  { code: 'mr', label: 'मराठी' },
] as const;

const QUICK_CHIPS: Array<{ label: string; prompt: string }> = [
  {
    label: '🔍 Picks under ₹2,500',
    prompt: 'Find the best rated kitchen products under ₹2,500',
  },
  {
    label: '⚖️ Compare products',
    prompt: 'Compare the Digital Air Fryer Pro and Cast Iron Skillet',
  },
  {
    label: '🛒 Add French Press',
    prompt: 'Add 1 Double-Wall French Press to my cart',
  },
  {
    label: '🔔 Price-drop alert',
    prompt: 'Notify me if the Cast Iron Skillet drops in price',
  },
  {
    label: '📦 Track my orders',
    prompt: 'Track my orders',
  },
];

export function CustomerSupportPopup() {
  const { customer, customerToken } = useAuth();
  const { items: cartItems, subtotal: cartSubtotal, addItem, removeItem, openCart } =
    useCart();
  const location = useLocation();

  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [language, setLanguage] = useState<string>('auto');
  const [addedCardId, setAddedCardId] = useState<number | null>(null);
  const [alertedCardIds, setAlertedCardIds] = useState<Record<number, boolean>>({});
  const [messages, setMessages] = useState<ChatMsg[]>([
    {
      id: 'welcome',
      role: 'assistant',
      content:
        'Hi! I\'m your **Ether Shopping Concierge**. Ask me in **English, Hindi, Hinglish, Gujarati, or Marathi** to:\n\n- 🔍 **Discover & compare** products by budget or ratings\n- 🛒 **Add or remove** items straight from your cart\n- 🔔 Set live **price-drop** or **back-in-stock** alerts\n- 📦 **Track orders**, check reviews & policies, or request refunds',
    },
  ]);
  const [pendingRefund, setPendingRefund] =
    useState<PendingCustomerRefund | null>(null);
  const [confirmingRefund, setConfirmingRefund] = useState(false);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const endRef = useRef<HTMLDivElement | null>(null);
  const messagesRef = useRef<ChatMsg[]>(messages);
  messagesRef.current = messages;
  const cartRef = useRef(cartItems);
  cartRef.current = cartItems;

  useEffect(() => {
    if (open) endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, pendingRefund, open]);

  const sendPrompt = useCallback(
    async (textOverride?: string) => {
      if (!customerToken) return;
      const text = (textOverride ?? input).trim();
      if (!text || loading || pendingRefund) return;

      const userMsg: ChatMsg = {
        id: `u-${Date.now()}`,
        role: 'user',
        content: text,
      };
      const nextList = [...messagesRef.current, userMsg];
      setMessages(nextList);
      setInput('');
      setLoading(true);

      try {
        const cartSnapshot = cartRef.current.map((c) => ({
          product_id: c.product.id,
          name: c.product.name,
          sku: c.product.sku,
          price: Number(c.product.price),
          quantity: c.quantity,
        }));

        const res = await sendCustomerSupportMessage(
          customerToken,
          text,
          nextList
            .filter((m) => m.id !== 'welcome')
            .slice(0, -1)
            .map((m) => ({ role: m.role, content: m.content })),
          {
            cartItems: cartSnapshot,
            language,
          }
        );

        // Execute live conversational cart actions against CartContext
        if (res.cart_actions && res.cart_actions.length > 0) {
          for (const act of res.cart_actions) {
            if (act.action === 'add' && act.product) {
              addItem(act.product, act.quantity || 1);
            } else if (act.action === 'remove' && act.product_id) {
              removeItem(act.product_id);
            }
          }
        }

        setMessages((prev) => [
          ...prev,
          {
            id: `a-${Date.now()}`,
            role: 'assistant',
            content: res.response,
            recommendedProducts: res.recommended_products || [],
            cartActions: res.cart_actions || [],
            telemetry: res.telemetry,
          },
        ]);

        if (res.status === 'awaiting_confirmation' && res.pending_refund) {
          setPendingRefund(res.pending_refund);
        }
        if (res.actions_taken.includes('refund_my_order')) {
          window.dispatchEvent(new CustomEvent('ether:orders-updated'));
        }
      } catch (err) {
        setMessages((prev) => [
          ...prev,
          {
            id: `e-${Date.now()}`,
            role: 'assistant',
            content:
              err instanceof ApiError
                ? err.message
                : 'Shopping assistant is temporarily unavailable.',
          },
        ]);
      } finally {
        setLoading(false);
      }
    },
    [customerToken, input, loading, pendingRefund, language, addItem, removeItem]
  );

  const handleRefundDecision = async (confirmed: boolean) => {
    if (!customerToken || !pendingRefund || confirmingRefund) return;
    setConfirmingRefund(true);
    const targetOrderId = pendingRefund.order_id;
    try {
      const res = await confirmCustomerRefund(
        customerToken,
        targetOrderId,
        confirmed
      );
      setPendingRefund(null);
      setMessages((prev) => [
        ...prev,
        {
          id: `r-${Date.now()}`,
          role: 'assistant',
          content: res.response,
          telemetry: res.telemetry,
        },
      ]);
      if (res.actions_taken.includes('refund_my_order')) {
        window.dispatchEvent(new CustomEvent('ether:orders-updated'));
      }
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          id: `re-${Date.now()}`,
          role: 'assistant',
          content:
            err instanceof ApiError
              ? err.message
              : 'Unable to complete refund request.',
        },
      ]);
    } finally {
      setConfirmingRefund(false);
    }
  };

  const handleQuickAddCard = (p: StoreProductItem) => {
    addItem(p, 1);
    setAddedCardId(p.id);
    setTimeout(() => {
      setAddedCardId((curr) => (curr === p.id ? null : curr));
    }, 1500);
  };

  const handleQuickAlertCard = async (p: StoreProductItem) => {
    if (!customerToken) return;
    const alertType = p.stock_quantity <= 0 ? 'back_in_stock' : 'price_drop';
    try {
      await createCustomerAlert(customerToken, {
        product_id: p.id,
        alert_type: alertType,
      });
      setAlertedCardIds((prev) => ({ ...prev, [p.id]: true }));
    } catch {
      // silent
    }
  };

  // Listen for "Ask AI Support" triggers from Product Detail & My Orders pages
  useEffect(() => {
    const handler = (e: Event) => {
      const custom = e as CustomEvent<{ prompt?: string }>;
      setOpen(true);
      if (custom.detail?.prompt) {
        void sendPrompt(custom.detail.prompt);
      }
    };
    window.addEventListener('ether:ask-support', handler);
    return () => window.removeEventListener('ether:ask-support', handler);
  }, [sendPrompt]);

  if (!customer || !customerToken || location.pathname.startsWith('/vendor')) {
    return null;
  }

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void sendPrompt();
  };

  return (
    <div className="fixed right-5 bottom-5 z-40">
      {open ? (
        <div
          className={`flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl transition-all duration-200 ${
            expanded
              ? 'h-[82vh] w-[94vw] sm:w-[660px] md:w-[760px]'
              : 'h-[540px] w-[370px] sm:w-[420px]'
          }`}
        >
          {/* Header */}
          <div className="flex items-center justify-between gap-2 bg-indigo-600 px-3.5 py-3 text-white">
            <div className="flex min-w-0 items-center gap-2">
              <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white/15">
                <Sparkles className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <p className="truncate text-xs font-bold leading-tight">
                  Ether Shopping Concierge
                </p>
                <p className="truncate text-[10px] text-indigo-100">
                  Discover • Cart • Alerts • Orders
                </p>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {/* Multi-Language Switcher */}
              <div
                title="Choose reply language"
                className="inline-flex items-center gap-1 rounded-lg bg-white/15 px-1.5 py-1 text-[10px] font-semibold text-white"
              >
                <Globe className="h-3 w-3 shrink-0 text-indigo-100" />
                <select
                  aria-label="Chat language"
                  value={language}
                  onChange={(e) => setLanguage(e.target.value)}
                  className="cursor-pointer bg-transparent text-[10px] font-bold text-white focus:outline-none"
                >
                  {LANGUAGE_OPTIONS.map((opt) => (
                    <option
                      key={opt.code}
                      value={opt.code}
                      className="text-slate-900"
                    >
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                title={expanded ? 'Switch to compact view' : 'Expand chat window'}
                className="inline-flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-[10px] font-semibold text-indigo-100 hover:bg-white/15 hover:text-white"
              >
                {expanded ? (
                  <>
                    <Minimize2 className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">Small</span>
                  </>
                ) : (
                  <>
                    <Maximize2 className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">Big</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="cursor-pointer rounded-lg p-1 text-indigo-100 hover:bg-white/15 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Messages */}
          <div className="flex-1 space-y-3 overflow-y-auto bg-slate-50/60 p-3.5">
            {messages.map((m) => (
              <div
                key={m.id}
                className={`flex gap-2 ${
                  m.role === 'user' ? 'justify-end' : 'justify-start'
                }`}
              >
                {m.role === 'assistant' && (
                  <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-indigo-100 text-indigo-700">
                    <Bot className="h-3.5 w-3.5" />
                  </div>
                )}

                <div
                  className={`max-w-[86%] space-y-2 ${
                    m.role === 'user' ? '' : 'min-w-0 flex-1'
                  }`}
                >
                  <div
                    className={`rounded-xl px-3 py-2 text-xs leading-relaxed ${
                      m.role === 'user'
                        ? 'whitespace-pre-wrap bg-indigo-600 text-white'
                        : 'border border-slate-200 bg-white text-slate-800'
                    }`}
                  >
                    {m.role === 'user' ? (
                      <div>{m.content}</div>
                    ) : (
                      <MarkdownMessage content={m.content} compact />
                    )}
                    {m.role === 'assistant' && m.telemetry && (
                      <AiTraceBadge telemetry={m.telemetry} compact />
                    )}
                  </div>

                  {/* Interactive Product Discovery Cards inside Chat */}
                  {m.role === 'assistant' &&
                    m.recommendedProducts &&
                    m.recommendedProducts.length > 0 && (
                      <div
                        className={`grid gap-2 ${
                          expanded ? 'sm:grid-cols-2' : 'grid-cols-1'
                        }`}
                      >
                        {m.recommendedProducts.slice(0, 4).map((prod) => {
                          const thumb = resolveImageUrl(prod.image_url);
                          const outOfStock = prod.stock_quantity <= 0;
                          const justAdded = addedCardId === prod.id;
                          const alerted = Boolean(alertedCardIds[prod.id]);
                          return (
                            <div
                              key={`${m.id}-p-${prod.id}`}
                              className="flex gap-2.5 rounded-xl border border-slate-200 bg-white p-2.5 shadow-2xs"
                            >
                              <a
                                href={`/product/${prod.public_id}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="h-14 w-14 shrink-0 overflow-hidden rounded-lg border border-slate-100 bg-slate-50"
                              >
                                {thumb ? (
                                  <img
                                    src={thumb}
                                    alt={prod.name}
                                    className="h-full w-full object-cover"
                                  />
                                ) : (
                                  <div className="flex h-full items-center justify-center text-slate-300">
                                    <ImageIcon className="h-4 w-4" />
                                  </div>
                                )}
                              </a>

                              <div className="min-w-0 flex-1">
                                <a
                                  href={`/product/${prod.public_id}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="line-clamp-1 text-[11px] font-bold text-slate-900 hover:text-indigo-700"
                                >
                                  {prod.name}
                                </a>

                                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px]">
                                  <span className="font-mono font-extrabold text-slate-900">
                                    {formatINR(prod.price)}
                                  </span>
                                  {prod.discount_percent > 0 && (
                                    <span className="rounded bg-rose-50 px-1 py-0.2 font-bold text-rose-600">
                                      -{prod.discount_percent}%
                                    </span>
                                  )}
                                  {prod.review_count && prod.review_count > 0 ? (
                                    <span className="inline-flex items-center gap-0.5 font-semibold text-amber-600">
                                      <Star className="h-2.5 w-2.5 fill-amber-400 text-amber-400" />
                                      {(prod.avg_rating ?? 0).toFixed(1)}
                                    </span>
                                  ) : null}
                                </div>

                                <div className="mt-1.5 flex flex-wrap items-center gap-1">
                                  {!outOfStock ? (
                                    <button
                                      type="button"
                                      onClick={() => handleQuickAddCard(prod)}
                                      className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-bold transition ${
                                        justAdded
                                          ? 'bg-emerald-600 text-white'
                                          : 'bg-amber-400 text-slate-950 hover:bg-amber-500'
                                      }`}
                                    >
                                      {justAdded ? (
                                        <>
                                          <Check className="h-2.5 w-2.5" />
                                          <span>Added</span>
                                        </>
                                      ) : (
                                        <>
                                          <ShoppingCart className="h-2.5 w-2.5" />
                                          <span>+ Add</span>
                                        </>
                                      )}
                                    </button>
                                  ) : (
                                    <span className="rounded bg-rose-50 px-1.5 py-0.5 text-[10px] font-bold text-rose-600">
                                      Out of stock
                                    </span>
                                  )}

                                  <button
                                    type="button"
                                    onClick={() => void handleQuickAlertCard(prod)}
                                    className={`inline-flex cursor-pointer items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-semibold transition ${
                                      alerted
                                        ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                                        : 'border-slate-200 bg-slate-50 text-slate-600 hover:border-indigo-300 hover:text-indigo-700'
                                    }`}
                                  >
                                    {alerted ? (
                                      <>
                                        <BellRing className="h-2.5 w-2.5" />
                                        <span>Alert Set</span>
                                      </>
                                    ) : (
                                      <>
                                        <Bell className="h-2.5 w-2.5" />
                                        <span>
                                          {outOfStock ? 'Notify Me' : 'Price Alert'}
                                        </span>
                                      </>
                                    )}
                                  </button>

                                  <a
                                    href={`/product/${prod.public_id}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-0.5 rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 hover:border-indigo-300 hover:text-indigo-700"
                                  >
                                    <span>View</span>
                                    <ExternalLink className="h-2.5 w-2.5" />
                                  </a>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                  {/* Conversational Cart Confirmation Strip */}
                  {m.role === 'assistant' &&
                    m.cartActions &&
                    m.cartActions.length > 0 && (
                      <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px]">
                        <span className="inline-flex items-center gap-1.5 font-bold text-emerald-800">
                          <ShoppingCart className="h-3.5 w-3.5" />
                          <span>
                            Cart updated • Subtotal {formatINR(cartSubtotal)}
                          </span>
                        </span>
                        <button
                          type="button"
                          onClick={openCart}
                          className="shrink-0 cursor-pointer rounded-lg bg-emerald-600 px-2.5 py-1 text-[10px] font-bold text-white hover:bg-emerald-700"
                        >
                          Open Cart →
                        </button>
                      </div>
                    )}
                </div>

                {m.role === 'user' && (
                  <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-slate-200 text-slate-700">
                    <User className="h-3.5 w-3.5" />
                  </div>
                )}
              </div>
            ))}

            {/* Inline Shopper Refund Confirmation Card */}
            {pendingRefund && (
              <div className="flex gap-2">
                <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-700">
                  <AlertTriangle className="h-3.5 w-3.5" />
                </div>
                <div className="w-full max-w-[88%] overflow-hidden rounded-xl border-2 border-amber-300 bg-white shadow-sm">
                  <div className="flex items-center justify-between border-b border-amber-200 bg-amber-50 px-3 py-2">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-extrabold text-amber-950">
                      <RotateCcw className="h-3.5 w-3.5 text-amber-700" />
                      Confirm Full Order Refund
                    </span>
                    <span className="rounded bg-white px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-700">
                      {pendingRefund.order_code}
                    </span>
                  </div>

                  <div className="space-y-2 p-3 text-xs">
                    <p className="text-[11px] text-slate-500">
                      Store:{' '}
                      <strong className="text-slate-800">
                        {pendingRefund.vendor_name}
                      </strong>
                    </p>

                    <div className="divide-y divide-slate-100 rounded-lg border border-slate-100 bg-slate-50 px-2.5 py-1.5">
                      {pendingRefund.items.map((it) => (
                        <div
                          key={it.id}
                          className="flex items-center justify-between gap-2 py-1 text-[11px]"
                        >
                          <span className="truncate font-medium text-slate-800">
                            {it.product_name} × {it.quantity}
                          </span>
                          <span className="shrink-0 font-mono font-semibold text-slate-700">
                            {formatINR(it.line_total)}
                          </span>
                        </div>
                      ))}
                    </div>

                    <div className="flex items-center justify-between pt-1">
                      <span className="text-[11px] font-semibold text-slate-600">
                        Total Refund Amount
                      </span>
                      <span className="font-mono text-sm font-extrabold text-rose-700">
                        {formatINR(pendingRefund.total_amount)}
                      </span>
                    </div>

                    <p className="text-[10px] text-slate-400">
                      Refunds apply to the entire order and cannot be undone.
                    </p>

                    <div className="grid grid-cols-2 gap-2 pt-1">
                      <button
                        type="button"
                        disabled={confirmingRefund}
                        onClick={() => handleRefundDecision(false)}
                        className="inline-flex cursor-pointer items-center justify-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-[11px] font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                      >
                        <X className="h-3.5 w-3.5" />
                        <span>Cancel</span>
                      </button>
                      <button
                        type="button"
                        disabled={confirmingRefund}
                        onClick={() => handleRefundDecision(true)}
                        className="inline-flex cursor-pointer items-center justify-center gap-1 rounded-lg bg-rose-600 px-3 py-2 text-[11px] font-bold text-white shadow-xs hover:bg-rose-700 disabled:opacity-50"
                      >
                        {confirmingRefund ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Check className="h-3.5 w-3.5" />
                        )}
                        <span>Confirm Refund</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {loading && (
              <div className="flex items-center gap-1.5 text-xs text-slate-500">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-600" />
                <span>Searching catalog &amp; account...</span>
              </div>
            )}
            <div ref={endRef} />
          </div>

          {/* Capability Quick-Start Chips */}
          <div className="flex flex-wrap gap-1.5 border-t border-slate-100 bg-white px-3 pt-2">
            {QUICK_CHIPS.map((chip) => (
              <button
                key={chip.label}
                type="button"
                disabled={loading || Boolean(pendingRefund)}
                onClick={() => sendPrompt(chip.prompt)}
                className="cursor-pointer rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-700 transition hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700 disabled:opacity-50"
              >
                {chip.label}
              </button>
            ))}
          </div>

          {/* Composer */}
          <form onSubmit={handleSubmit} className="flex items-center gap-1.5 bg-white p-2.5">
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              disabled={loading || Boolean(pendingRefund)}
              placeholder={
                pendingRefund
                  ? 'Confirm or cancel the refund above to continue...'
                  : 'Ask in English, Hindi, Hinglish... (e.g. "Picks under ₹2500")'
              }
              className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none disabled:bg-slate-100"
            />
            <button
              type="submit"
              disabled={loading || !input.trim() || Boolean(pendingRefund)}
              className="inline-flex cursor-pointer items-center justify-center rounded-lg bg-indigo-600 p-2 text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
            </button>
          </form>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="inline-flex cursor-pointer items-center gap-2 rounded-full bg-indigo-600 px-4 py-3 text-xs font-bold text-white shadow-lg transition hover:bg-indigo-700"
        >
          <MessageCircle className="h-4 w-4" />
          <span>AI Shopping Concierge</span>
        </button>
      )}
    </div>
  );
}
