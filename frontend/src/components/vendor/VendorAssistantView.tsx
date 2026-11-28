import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Bot,
  Check,
  Loader2,
  MessageSquarePlus,
  Send,
  ShieldAlert,
  User,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  ApiError,
  fetchThreadState,
  sendChatMessage,
  submitApproval,
} from '../../lib/api';
import type { PendingAction } from '../../types/api';

interface UiMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  status?: string;
}

function makeThreadId(vendorId: number): string {
  return `seller_${vendorId}_${Math.random().toString(36).slice(2, 10)}`;
}

function formatActionLabel(toolName: string): string {
  return toolName
    .split('_')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

export function VendorAssistantView() {
  const { vendor, mcpKey, refreshVendor } = useAuth();
  const storageKey = vendor ? `novamarket_seller_thread_${vendor.id}` : '';

  const [threadId, setThreadId] = useState<string>(() => {
    if (!vendor) return '';
    const saved = localStorage.getItem(`novamarket_seller_thread_${vendor.id}`);
    if (saved) return saved;
    const fresh = makeThreadId(vendor.id);
    localStorage.setItem(`novamarket_seller_thread_${vendor.id}`, fresh);
    return fresh;
  });

  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [pendingActions, setPendingActions] = useState<PendingAction[]>([]);
  const [input, setInput] = useState('');
  const [declineNote, setDeclineNote] = useState('');
  const [sending, setSending] = useState(false);
  const [deciding, setDeciding] = useState(false);
  const [hydrating, setHydrating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!vendor) return;
    const key = `novamarket_seller_thread_${vendor.id}`;
    const saved = localStorage.getItem(key) || makeThreadId(vendor.id);
    localStorage.setItem(key, saved);
    setThreadId(saved);
  }, [vendor]);

  const hydrate = useCallback(async (tid: string) => {
    if (!tid) return;
    setHydrating(true);
    try {
      const state = await fetchThreadState(tid);
      if (state.status === 'not_found') {
        setMessages([]);
        setPendingActions([]);
        return;
      }
      const rebuilt: UiMessage[] = [];
      state.messages.forEach((m, idx) => {
        if (m.role === 'human') {
          rebuilt.push({ id: `h-${idx}`, role: 'user', content: m.content });
        } else if (m.role === 'ai' && (!m.tool_calls || m.tool_calls.length === 0) && m.content) {
          rebuilt.push({ id: `a-${idx}`, role: 'assistant', content: m.content });
        }
      });
      setMessages(rebuilt);
      setPendingActions(state.pending_actions || []);
    } catch {
      setMessages([]);
      setPendingActions([]);
    } finally {
      setHydrating(false);
    }
  }, []);

  useEffect(() => {
    if (threadId) void hydrate(threadId);
  }, [threadId, hydrate]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, pendingActions]);

  if (!vendor) return null;

  const handleNewChat = () => {
    const fresh = makeThreadId(vendor.id);
    localStorage.setItem(storageKey, fresh);
    setThreadId(fresh);
    setMessages([]);
    setPendingActions([]);
    setError(null);
  };

  const handleSend = async (promptText?: string) => {
    const text = (promptText ?? input).trim();
    if (!text || sending || pendingActions.length > 0) return;

    setError(null);
    setInput('');
    setMessages((prev) => [
      ...prev,
      { id: `u-${Date.now()}`, role: 'user', content: text },
    ]);
    setSending(true);

    try {
      const res = await sendChatMessage({
        message: text,
        vendor_id: vendor.id,
        thread_id: threadId,
        mcp_api_key: mcpKey?.api_key,
      });

      if (res.status === 'awaiting_approval') {
        setPendingActions(res.pending_actions);
        setMessages((prev) => [
          ...prev,
          {
            id: `sys-${Date.now()}`,
            role: 'system',
            status: 'awaiting_approval',
            content: res.response,
          },
        ]);
      } else {
        setPendingActions([]);
        setMessages((prev) => [
          ...prev,
          {
            id: `a-${Date.now()}`,
            role: res.status === 'blocked' ? 'system' : 'assistant',
            status: res.status,
            content: res.response,
          },
        ]);
      }
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Unable to reach your AI Assistant right now.'
      );
    } finally {
      setSending(false);
    }
  };

  const handleFormSubmit = (e: FormEvent) => {
    e.preventDefault();
    void handleSend();
  };

  const handleDecision = async (approved: boolean) => {
    setDeciding(true);
    setError(null);
    try {
      const res = await submitApproval(
        threadId,
        approved,
        approved ? undefined : declineNote.trim() || 'Declined by store manager.'
      );
      setPendingActions(res.pending_actions || []);
      setDeclineNote('');
      setMessages((prev) => [
        ...prev,
        {
          id: `dec-${Date.now()}`,
          role: 'assistant',
          status: res.status,
          content: res.response,
        },
      ]);
      if (approved) void refreshVendor();
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Unable to complete action.'
      );
    } finally {
      setDeciding(false);
    }
  };

  const quickPrompts = [
    'Summarize our sales revenue and low-stock products.',
    'What is our return policy for customers?',
    'Change product #1 price to $1449.00 and update its description.',
    'Check our latest confirmed order and mark it as shipped.',
    'Check order #1 and refund the entire order.',
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            Store AI Operations Assistant
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            Ask questions about sales, inventory, and policies — or delegate
            order updates and refunds with manager approval.
          </p>
        </div>
        <button
          type="button"
          onClick={handleNewChat}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
        >
          <MessageSquarePlus className="h-4 w-4" />
          <span>New Conversation</span>
        </button>
      </div>

      <div className="grid gap-6 lg:grid-cols-12">
        {/* Chat Panel */}
        <div className="flex h-[560px] flex-col rounded-2xl border border-slate-200 bg-white shadow-2xs lg:col-span-8">
          <div className="flex-1 space-y-4 overflow-y-auto p-5">
            {hydrating && (
              <div className="flex items-center justify-center py-8 text-xs text-slate-400">
                <Loader2 className="mr-2 h-4 w-4 animate-spin text-indigo-600" />
                Loading conversation history...
              </div>
            )}

            {!hydrating && messages.length === 0 && (
              <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 p-6 text-center">
                <Bot className="mx-auto h-9 w-9 text-indigo-600" />
                <p className="mt-2.5 text-sm font-bold text-slate-900">
                  How can I help run {vendor.name} today?
                </p>
                <p className="mx-auto mt-1 max-w-md text-xs text-slate-500">
                  I can inspect orders, answer policy questions, update shipment
                  statuses, manage inventory, and process refunds once you
                  approve them.
                </p>
                <div className="mt-4 flex flex-wrap justify-center gap-2">
                  {quickPrompts.map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => handleSend(p)}
                      className="cursor-pointer rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:border-indigo-400 hover:text-indigo-700"
                    >
                      {p}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((m) => (
              <div
                key={m.id}
                className={`flex gap-2.5 ${
                  m.role === 'user' ? 'justify-end' : 'justify-start'
                }`}
              >
                {m.role !== 'user' && (
                  <div
                    className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${
                      m.status === 'blocked'
                        ? 'bg-rose-100 text-rose-700'
                        : m.status === 'awaiting_approval'
                          ? 'bg-amber-100 text-amber-700'
                          : 'bg-indigo-100 text-indigo-700'
                    }`}
                  >
                    {m.status === 'blocked' ? (
                      <ShieldAlert className="h-4 w-4" />
                    ) : m.status === 'awaiting_approval' ? (
                      <AlertTriangle className="h-4 w-4" />
                    ) : (
                      <Bot className="h-4 w-4" />
                    )}
                  </div>
                )}

                <div
                  className={`max-w-[85%] rounded-xl px-4 py-2.5 text-sm leading-relaxed whitespace-pre-wrap ${
                    m.role === 'user'
                      ? 'bg-indigo-600 text-white'
                      : m.status === 'blocked'
                        ? 'border border-rose-200 bg-rose-50 text-rose-900'
                        : m.status === 'awaiting_approval'
                          ? 'border border-amber-200 bg-amber-50 text-amber-900'
                          : 'border border-slate-200 bg-slate-50 text-slate-900'
                  }`}
                >
                  {m.content}
                </div>

                {m.role === 'user' && (
                  <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-slate-200 text-slate-700">
                    <User className="h-4 w-4" />
                  </div>
                )}
              </div>
            ))}

            {sending && (
              <div className="flex items-center gap-2 text-xs text-slate-500">
                <Loader2 className="h-4 w-4 animate-spin text-indigo-600" />
                <span>Assistant is working on your request...</span>
              </div>
            )}
            <div ref={bottomRef} />
          </div>

          {error && (
            <div className="mx-4 mb-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
              {error}
            </div>
          )}

          <form
            onSubmit={handleFormSubmit}
            className="flex items-center gap-2 border-t border-slate-200 p-3.5"
          >
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              disabled={sending || pendingActions.length > 0}
              placeholder={
                pendingActions.length > 0
                  ? 'Review and approve or decline the pending request on the right...'
                  : 'Ask your store assistant...'
              }
              className="flex-1 rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none disabled:bg-slate-100"
            />
            <button
              type="submit"
              disabled={sending || !input.trim() || pendingActions.length > 0}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              <Send className="h-4 w-4" />
              <span className="hidden sm:inline">Send</span>
            </button>
          </form>
        </div>

        {/* Manager Approval Panel */}
        <div className="lg:col-span-4">
          <div
            className={`rounded-2xl border p-5 shadow-2xs ${
              pendingActions.length > 0
                ? 'border-amber-400 bg-amber-50/70 ring-2 ring-amber-400/20'
                : 'border-slate-200 bg-white'
            }`}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <AlertTriangle
                  className={`h-5 w-5 ${
                    pendingActions.length > 0 ? 'text-amber-600' : 'text-slate-400'
                  }`}
                />
                <h2 className="text-sm font-bold text-slate-900">
                  Pending Approvals
                </h2>
              </div>
              <span
                className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${
                  pendingActions.length > 0
                    ? 'bg-amber-200 text-amber-900'
                    : 'bg-slate-100 text-slate-500'
                }`}
              >
                {pendingActions.length}
              </span>
            </div>

            {pendingActions.length > 0 ? (
              <div className="mt-4 space-y-4">
                <p className="text-xs leading-relaxed text-amber-900">
                  Your assistant is ready to make a change to your store. Review
                  the details below before confirming:
                </p>

                {pendingActions.map((act) => (
                  <div
                    key={act.tool_call_id}
                    className="rounded-xl border border-amber-200 bg-white p-3.5"
                  >
                    <span className="text-xs font-bold text-slate-900">
                      {formatActionLabel(act.tool_name)}
                    </span>
                    <div className="mt-2 space-y-1 rounded-lg bg-slate-50 p-2.5 text-xs">
                      {Object.entries(act.arguments).map(([k, v]) => (
                        <div key={k} className="flex justify-between gap-2">
                          <span className="font-medium text-slate-500">{k}</span>
                          <span className="font-mono font-semibold text-slate-900">
                            {String(v)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}

                <input
                  type="text"
                  value={declineNote}
                  onChange={(e) => setDeclineNote(e.target.value)}
                  placeholder="Optional note if declining..."
                  className="w-full rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs focus:border-amber-500 focus:outline-none"
                />

                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    disabled={deciding}
                    onClick={() => handleDecision(true)}
                    className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2.5 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                  >
                    {deciding ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Check className="h-4 w-4" />
                    )}
                    <span>Approve</span>
                  </button>
                  <button
                    type="button"
                    disabled={deciding}
                    onClick={() => handleDecision(false)}
                    className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-rose-600 px-3 py-2.5 text-xs font-bold text-white hover:bg-rose-700 disabled:opacity-50"
                  >
                    <X className="h-4 w-4" />
                    <span>Decline</span>
                  </button>
                </div>
              </div>
            ) : (
              <p className="mt-3 text-xs leading-relaxed text-slate-500">
                No actions waiting for approval. Read-only checks run instantly,
                while sensitive store changes (refunds, status updates, inventory
                edits) always ask for your confirmation here first.
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
