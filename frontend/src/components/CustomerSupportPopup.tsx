import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useLocation } from 'react-router-dom';
import {
  Bot,
  Loader2,
  Maximize2,
  MessageCircle,
  Minimize2,
  Send,
  User,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { ApiError, sendCustomerSupportMessage } from '../lib/api';
import type { AiTelemetry } from '../types/api';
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
        'Hi! Ask me about HomeCraft Kitchen return policies, product warranties, live order tracking, or full-order refunds in ₹.',
    },
  ]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const endRef = useRef<HTMLDivElement | null>(null);
  const messagesRef = useRef<ChatMsg[]>(messages);
  messagesRef.current = messages;

  useEffect(() => {
    if (open) endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, open]);

  const sendPrompt = useCallback(
    async (textOverride?: string) => {
      if (!customerToken) return;
      const text = (textOverride ?? input).trim();
      if (!text || loading) return;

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
        if (res.actions_taken.includes('refund_my_order')) {
          window.dispatchEvent(new CustomEvent('novamarket:orders-updated'));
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
    [customerToken, input, loading]
  );

  // Listen for "Ask AI Support" triggers from Product Detail pages
  useEffect(() => {
    const handler = (e: Event) => {
      const custom = e as CustomEvent<{ prompt?: string }>;
      setOpen(true);
      if (custom.detail?.prompt) {
        void sendPrompt(custom.detail.prompt);
      }
    };
    window.addEventListener('novamarket:ask-support', handler);
    return () => window.removeEventListener('novamarket:ask-support', handler);
  }, [sendPrompt]);

  // Only show for signed-in shoppers on storefront/product/orders pages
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
                  NovaMarket AI Support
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
            {loading && (
              <div className="flex items-center gap-1.5 text-xs text-slate-500">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-600" />
                <span>Querying Hybrid RAG &amp; order ledger...</span>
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
                disabled={loading}
                onClick={() => sendPrompt(chip)}
                className="cursor-pointer rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700"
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
              disabled={loading}
              placeholder="Ask about orders, SKUs, or policies..."
              className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={loading || !input.trim()}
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
