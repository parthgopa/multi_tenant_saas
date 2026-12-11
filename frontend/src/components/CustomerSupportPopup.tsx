import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useLocation } from 'react-router-dom';
import {
  AlertTriangle,
  Bot,
  Check,
  Loader2,
  Maximize2,
  MessageCircle,
  Minimize2,
  RotateCcw,
  Send,
  User,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  ApiError,
  confirmCustomerRefund,
  sendCustomerSupportMessage,
} from '../lib/api';
import { formatINR } from '../lib/format';
import type { AiTelemetry, PendingCustomerRefund } from '../types/api';
import { AiTraceBadge } from './AiTraceBadge';
import { MarkdownMessage } from './MarkdownMessage';

interface ChatMsg {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  telemetry?: AiTelemetry | null;
}

export function CustomerSupportPopup() {
  const { customer, customerToken } = useAuth();
  const location = useLocation();

  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [messages, setMessages] = useState<ChatMsg[]>([
    {
      id: 'welcome',
      role: 'assistant',
      content:
        'Hi! Ask me about store return policies, product warranties, live order tracking, or full-order refunds in ₹.',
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
        const res = await sendCustomerSupportMessage(
          customerToken,
          text,
          nextList
            .filter((m) => m.id !== 'welcome')
            .slice(0, -1)
            .map((m) => ({ role: m.role, content: m.content }))
        );
        setMessages((prev) => [
          ...prev,
          {
            id: `a-${Date.now()}`,
            role: 'assistant',
            content: res.response,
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
                : 'Support assistant is temporarily unavailable.',
          },
        ]);
      } finally {
        setLoading(false);
      }
    },
    [customerToken, input, loading, pendingRefund]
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

  const quickChips = [
    'Track my orders',
    'HomeCraft Kitchen return policy',
    'Warranty on HK-APP-002 Air Fryer',
  ];

  return (
    <div className="fixed right-5 bottom-5 z-40">
      {open ? (
        <div
          className={`flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl transition-all duration-200 ${
            expanded
              ? 'h-[80vh] w-[92vw] sm:w-[640px] md:w-[740px]'
              : 'h-[500px] w-[360px] sm:w-[400px]'
          }`}
        >
          {/* Header */}
          <div className="flex items-center justify-between bg-indigo-600 px-4 py-3 text-white">
            <div className="flex items-center gap-2">
              <div className="flex h-7 w-7 items-center justify-center rounded-full bg-white/15">
                <Bot className="h-4 w-4" />
              </div>
              <div>
                <p className="text-xs font-bold leading-tight">
                  Ether AI Support
                </p>
                <p className="text-[10px] text-indigo-100">
                  Order tracking • Policies • Refunds
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1">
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
          <div className="flex-1 space-y-3 overflow-y-auto bg-slate-50/50 p-3.5">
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
                  className={`max-w-[84%] rounded-xl px-3 py-2 text-xs leading-relaxed ${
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
                <span>Checking your account...</span>
              </div>
            )}
            <div ref={endRef} />
          </div>

          {/* Quick Chips */}
          <div className="flex flex-wrap gap-1.5 border-t border-slate-100 bg-white px-3 pt-2">
            {quickChips.map((chip) => (
              <button
                key={chip}
                type="button"
                disabled={loading || Boolean(pendingRefund)}
                onClick={() => sendPrompt(chip)}
                className="cursor-pointer rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700 disabled:opacity-50"
              >
                {chip}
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
                  : 'Ask about orders, SKUs, or policies...'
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
          <span>AI Support Assistant</span>
        </button>
      )}
    </div>
  );
}
