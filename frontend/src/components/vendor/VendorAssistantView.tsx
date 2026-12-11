import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Bot,
  Check,
  Code2,
  Cpu,
  Database,
  ExternalLink,
  Image as ImageIcon,
  Loader2,
  MessageSquare,
  PanelLeft,
  PanelRightClose,
  Plus,
  Send,
  ShieldAlert,
  Sparkles,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  ApiError,
  deleteChatSession,
  fetchChatSessions,
  fetchOrders,
  fetchProducts,
  fetchPurchaseOrders,
  fetchSuppliers,
  fetchThreadState,
  fetchVendorReviews,
  sendChatMessage,
  submitApproval,
} from '../../lib/api';
import { formatINR, formatOrderCode, resolveImageUrl } from '../../lib/format';
import type {
  AiTelemetry,
  Order,
  PendingAction,
  Product,
  PurchaseOrderItem,
  SupplierItem,
  VendorReviewItem,
} from '../../types/api';
import { AiTraceBadge } from '../AiTraceBadge';
import { MarkdownMessage } from '../MarkdownMessage';

interface UiMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  status?: string;
  telemetry?: AiTelemetry | null;
}

interface ChatSessionMeta {
  threadId: string;
  title: string;
  updatedAt: string;
}

interface InspectorPayload {
  kind: 'approval' | 'telemetry';
  actions?: PendingAction[];
  telemetry?: AiTelemetry | null;
  messageSnippet?: string;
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

function loadSessions(vendorId: number): ChatSessionMeta[] {
  try {
    const raw =
      localStorage.getItem(`ether_seller_sessions_${vendorId}`) ||
      localStorage.getItem(`novamarket_seller_sessions_${vendorId}`);
    if (raw) {
      const parsed = JSON.parse(raw) as ChatSessionMeta[];
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch {
    // ignore storage errors
  }
  const legacy = localStorage.getItem(`novamarket_seller_thread_${vendorId}`);
  const initial: ChatSessionMeta = {
    threadId: legacy || makeThreadId(vendorId),
    title: 'New Conversation',
    updatedAt: new Date().toISOString(),
  };
  localStorage.setItem(
    `ether_seller_sessions_${vendorId}`,
    JSON.stringify([initial])
  );
  return [initial];
}

function saveSessions(vendorId: number, list: ChatSessionMeta[]) {
  try {
    localStorage.setItem(
      `ether_seller_sessions_${vendorId}`,
      JSON.stringify(list)
    );
  } catch {
    // ignore storage errors
  }
}

interface VendorAssistantProps {
  initialPrompt?: string | null;
  onInitialPromptConsumed?: () => void;
}

export function VendorAssistantView({
  initialPrompt,
  onInitialPromptConsumed,
}: VendorAssistantProps = {}) {
  const { vendor, token, mcpKey, refreshVendor } = useAuth();

  const [sessions, setSessions] = useState<ChatSessionMeta[]>(() =>
    vendor ? loadSessions(vendor.id) : []
  );
  const [threadId, setThreadId] = useState<string>(() =>
    vendor ? loadSessions(vendor.id)[0].threadId : ''
  );
  const [historyOpen, setHistoryOpen] = useState(true);

  // Live store catalog, orders, reviews, suppliers & POs for rich human-readable HITL previews
  const [products, setProducts] = useState<Product[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [reviews, setReviews] = useState<VendorReviewItem[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierItem[]>([]);
  const [purchaseOrders, setPurchaseOrders] = useState<PurchaseOrderItem[]>([]);

  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [pendingActions, setPendingActions] = useState<PendingAction[]>([]);
  const [latestTelemetry, setLatestTelemetry] = useState<AiTelemetry | null>(null);
  const [inspector, setInspector] = useState<InspectorPayload | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<ChatSessionMeta | null>(null);

  const [input, setInput] = useState('');
  const [declineNote, setDeclineNote] = useState('');
  const [showDeclineBox, setShowDeclineBox] = useState(false);
  const [sending, setSending] = useState(false);
  const [deciding, setDeciding] = useState(false);
  const [hydrating, setHydrating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const skipNextHydrateRef = useRef<string | null>(null);
  const activePromptThreadRef = useRef<string | null>(null);

  const loadStoreContext = useCallback(async () => {
    if (!token) return;
    try {
      const [pList, oList, rList, sList, poList] = await Promise.all([
        fetchProducts(token).catch(() => [] as Product[]),
        fetchOrders(token).catch(() => [] as Order[]),
        fetchVendorReviews(token, { limit: 100 }).catch(() => [] as VendorReviewItem[]),
        fetchSuppliers(token).catch(() => [] as SupplierItem[]),
        fetchPurchaseOrders(token).catch(() => [] as PurchaseOrderItem[]),
      ]);
      setProducts(pList);
      setOrders(oList);
      setReviews(rList);
      setSuppliers(sList);
      setPurchaseOrders(poList);
    } catch {
      // non-fatal
    }
  }, [token]);

  useEffect(() => {
    void loadStoreContext();
  }, [loadStoreContext]);

  useEffect(() => {
    if (!vendor) return;
    let active = true;
    const localList = loadSessions(vendor.id);
    setSessions(localList);
    setThreadId(localList[0].threadId);

    // Sync authoritative session list from PostgreSQL (persists across localhost, hosted site & devices)
    fetchChatSessions(vendor.id)
      .then((remoteRows) => {
        if (!active || !remoteRows || remoteRows.length === 0) return;
        const mapped: ChatSessionMeta[] = remoteRows.map((r) => ({
          threadId: r.thread_id,
          title: r.title,
          updatedAt: r.updated_at || new Date().toISOString(),
        }));
        setSessions((prev) => {
          const pinnedTid = activePromptThreadRef.current;
          const pinned = pinnedTid
            ? prev.find((s) => s.threadId === pinnedTid)
            : undefined;
          const merged =
            pinned && !mapped.some((m) => m.threadId === pinned.threadId)
              ? [pinned, ...mapped]
              : mapped;
          saveSessions(vendor.id, merged);
          return merged;
        });
        setThreadId((curr) => {
          if (activePromptThreadRef.current && curr === activePromptThreadRef.current) {
            return curr;
          }
          return mapped.some((m) => m.threadId === curr) ? curr : mapped[0].threadId;
        });
      })
      .catch(() => {
        // Keep local fallback silently if agent_api is temporarily unreachable
      });

    return () => {
      active = false;
    };
  }, [vendor]);

  const productsById = useMemo(() => {
    const m: Record<number, Product> = {};
    products.forEach((p) => {
      m[p.id] = p;
    });
    return m;
  }, [products]);

  const productsBySku = useMemo(() => {
    const m: Record<string, Product> = {};
    products.forEach((p) => {
      m[p.sku.toUpperCase()] = p;
    });
    return m;
  }, [products]);

  const ordersById = useMemo(() => {
    const m: Record<number, Order> = {};
    orders.forEach((o) => {
      m[o.id] = o;
    });
    return m;
  }, [orders]);

  const reviewsById = useMemo(() => {
    const m: Record<number, VendorReviewItem> = {};
    reviews.forEach((r) => {
      m[r.id] = r;
    });
    return m;
  }, [reviews]);

  const suppliersById = useMemo(() => {
    const m: Record<number, SupplierItem> = {};
    suppliers.forEach((s) => {
      m[s.id] = s;
    });
    return m;
  }, [suppliers]);

  const posById = useMemo(() => {
    const m: Record<number, PurchaseOrderItem> = {};
    purchaseOrders.forEach((p) => {
      m[p.id] = p;
    });
    return m;
  }, [purchaseOrders]);

  const hydrate = useCallback(async (tid: string) => {
    if (!tid) return;
    setHydrating(true);
    setError(null);
    setInspector(null);
    setShowDeclineBox(false);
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
        } else if (
          m.role === 'ai' &&
          (!m.tool_calls || m.tool_calls.length === 0) &&
          m.content
        ) {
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
    if (!threadId) return;
    if (skipNextHydrateRef.current === threadId) {
      skipNextHydrateRef.current = null;
      return;
    }
    void hydrate(threadId);
  }, [threadId, hydrate]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, pendingActions, sending]);

  const consumedPromptRef = useRef<string | null>(null);

  useEffect(() => {
    if (!initialPrompt || !vendor || consumedPromptRef.current === initialPrompt) {
      return;
    }
    consumedPromptRef.current = initialPrompt;
    const freshTid = makeThreadId(vendor.id);
    skipNextHydrateRef.current = freshTid;
    activePromptThreadRef.current = freshTid;
    const fresh: ChatSessionMeta = {
      threadId: freshTid,
      title:
        initialPrompt.slice(0, 42) + (initialPrompt.length > 42 ? '…' : ''),
      updatedAt: new Date().toISOString(),
    };
    setSessions((prev) => {
      const next = [fresh, ...prev];
      saveSessions(vendor.id, next);
      return next;
    });
    setThreadId(freshTid);
    setMessages([]);
    setPendingActions([]);
    setInspector(null);
    setError(null);
    onInitialPromptConsumed?.();

    void (async () => {
      setMessages([{ id: `u-${Date.now()}`, role: 'user', content: initialPrompt }]);
      setSending(true);
      try {
        const res = await sendChatMessage({
          message: initialPrompt,
          vendor_id: vendor.id,
          thread_id: freshTid,
          mcp_api_key: mcpKey?.api_key,
        });
        if (res.telemetry) setLatestTelemetry(res.telemetry);
        if (res.status === 'awaiting_approval') {
          void loadStoreContext();
          setPendingActions(res.pending_actions);
          setMessages((prev) => [
            ...prev,
            {
              id: `sys-${Date.now()}`,
              role: 'system',
              status: 'awaiting_approval',
              content: res.response,
              telemetry: res.telemetry,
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
              telemetry: res.telemetry,
            },
          ]);
        }
      } catch (err) {
        setError(
          err instanceof ApiError
            ? err.message
            : 'Unable to reach your AI Co-Pilot right now.'
        );
      } finally {
        setSending(false);
      }
    })();
  }, [initialPrompt, vendor, mcpKey, loadStoreContext, onInitialPromptConsumed]);

  if (!vendor) return null;

  const updateSessionTitle = (tid: string, firstPrompt: string) => {
    setSessions((prev) => {
      const next = prev.map((s) =>
        s.threadId === tid
          ? {
              ...s,
              title:
                s.title === 'New Conversation'
                  ? firstPrompt.slice(0, 42) + (firstPrompt.length > 42 ? '…' : '')
                  : s.title,
              updatedAt: new Date().toISOString(),
            }
          : s
      );
      saveSessions(vendor.id, next);
      return next;
    });
  };

  const handleNewChat = () => {
    const fresh: ChatSessionMeta = {
      threadId: makeThreadId(vendor.id),
      title: 'New Conversation',
      updatedAt: new Date().toISOString(),
    };
    const next = [fresh, ...sessions];
    setSessions(next);
    saveSessions(vendor.id, next);
    setThreadId(fresh.threadId);
    setMessages([]);
    setPendingActions([]);
    setInspector(null);
    setError(null);
  };

  const handleDeleteSession = (tid: string) => {
    void deleteChatSession(tid, vendor.id).catch(() => {});
    const remaining = sessions.filter((s) => s.threadId !== tid);
    if (remaining.length === 0) {
      const fresh: ChatSessionMeta = {
        threadId: makeThreadId(vendor.id),
        title: 'New Conversation',
        updatedAt: new Date().toISOString(),
      };
      setSessions([fresh]);
      saveSessions(vendor.id, [fresh]);
      setThreadId(fresh.threadId);
      setMessages([]);
      setPendingActions([]);
      setInspector(null);
      return;
    }
    setSessions(remaining);
    saveSessions(vendor.id, remaining);
    if (tid === threadId) {
      setThreadId(remaining[0].threadId);
    }
  };

  const handleSend = async (promptText?: string) => {
    const text = (promptText ?? input).trim();
    if (!text || sending || pendingActions.length > 0) return;

    setError(null);
    setInput('');
    updateSessionTitle(threadId, text);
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

      if (res.telemetry) setLatestTelemetry(res.telemetry);

      if (res.status === 'awaiting_approval') {
        void loadStoreContext();
        setPendingActions(res.pending_actions);
        setMessages((prev) => [
          ...prev,
          {
            id: `sys-${Date.now()}`,
            role: 'system',
            status: 'awaiting_approval',
            content: res.response,
            telemetry: res.telemetry,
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
            telemetry: res.telemetry,
          },
        ]);
      }
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Unable to reach your AI Co-Pilot right now.'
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
      setShowDeclineBox(false);
      if (inspector?.kind === 'approval') setInspector(null);
      if (res.telemetry) setLatestTelemetry(res.telemetry);
      setMessages((prev) => [
        ...prev,
        {
          id: `dec-${Date.now()}`,
          role: 'assistant',
          status: res.status,
          content: res.response,
          telemetry: res.telemetry,
        },
      ]);
      if (approved) {
        void refreshVendor();
        void loadStoreContext();
      }
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Unable to complete action.'
      );
    } finally {
      setDeciding(false);
    }
  };

  // Resolve a PendingAction into a human-friendly entity summary (with product image / order details)
  const describeAction = (act: PendingAction) => {
    const args = act.arguments || {};
    const tool = act.tool_name;
    const isDestructive =
      tool.includes('delete') || tool.includes('refund') || tool.includes('cancel');

    // Purchase Order lookup
    const rawPoId = Number(args.id ?? args.po_id);
    const po: PurchaseOrderItem | undefined =
      tool.includes('purchase_order') &&
      tool !== 'create_purchase_order' &&
      !Number.isNaN(rawPoId)
        ? posById[rawPoId]
        : undefined;

    // Review lookup
    const rawReviewId = Number(args.review_id ?? args.id);
    const rev: VendorReviewItem | undefined =
      tool.includes('review') && !Number.isNaN(rawReviewId)
        ? reviewsById[rawReviewId]
        : undefined;

    // Product lookup (also resolved from PO, review, or inventory settings)
    const rawProdId = Number(args.product_id ?? args.id);
    const prod: Product | undefined =
      (po?.product_id ? productsById[po.product_id] : undefined) ||
      (rev ? productsById[rev.product_id] : undefined) ||
      ((tool.includes('product') ||
        tool === 'create_purchase_order' ||
        tool === 'update_inventory_settings') &&
      !Number.isNaN(rawProdId)
        ? productsById[rawProdId]
        : undefined) ||
      (typeof args.sku === 'string'
        ? productsBySku[args.sku.toUpperCase()]
        : undefined);

    // Order lookup (customer orders only, never purchase orders)
    const rawOrderId = Number(args.order_id ?? args.id);
    const ord: Order | undefined =
      !tool.includes('purchase_order') &&
      (tool.includes('order') || tool.includes('payment') || tool.includes('refund'))
        ? !Number.isNaN(rawOrderId)
          ? ordersById[rawOrderId]
          : undefined
        : undefined;

    // Order first item product thumbnail
    const firstOrderItem = ord?.items?.[0];
    const orderProd = firstOrderItem
      ? (firstOrderItem.product_id
          ? productsById[firstOrderItem.product_id]
          : undefined) || productsBySku[firstOrderItem.product_sku.toUpperCase()]
      : undefined;

    const thumbUrl = resolveImageUrl(
      prod?.image_url ||
        po?.product_image_url ||
        rev?.product_image_url ||
        orderProd?.image_url
    );

    // Build clear change rows
    const changes: Array<{ label: string; before?: string; after: string }> = [];
    if (tool === 'create_purchase_order') {
      const supId = Number(args.supplier_id);
      const sup = !Number.isNaN(supId) ? suppliersById[supId] : undefined;
      const qty = Number(args.quantity) || 0;
      const unitCost =
        args.unit_cost !== undefined
          ? Number(args.unit_cost)
          : prod
            ? Number(prod.price) * 0.6
            : 0;
      if (sup) {
        changes.push({
          label: 'Supplier',
          after: `${sup.name} (${sup.lead_time_days}d lead time)`,
        });
      }
      if (qty > 0) {
        changes.push({
          label: 'Restock Quantity',
          before: prod ? `${prod.stock_quantity} units` : undefined,
          after: prod
            ? `+${qty} units (→ ${prod.stock_quantity + qty} total)`
            : `+${qty} units`,
        });
      }
      if (unitCost > 0 && qty > 0) {
        changes.push({
          label: 'Est. Wholesale Cost',
          after: `${formatINR(unitCost * qty)} (@ ${formatINR(unitCost)}/unit)`,
        });
      }
      if (args.notes) {
        changes.push({ label: 'Notes', after: String(args.notes) });
      }
    } else if (tool === 'receive_purchase_order') {
      changes.push({
        label: 'Shipment Delivery',
        after: po
          ? `Receive ${po.po_number} (+${po.quantity} units from ${po.supplier_name})`
          : 'Mark Purchase Order received & add units to stock',
      });
      if (po && prod) {
        changes.push({
          label: 'Live Stock Update',
          before: `${prod.stock_quantity} units`,
          after: `${prod.stock_quantity + po.quantity} units`,
        });
      }
    } else if (tool === 'cancel_purchase_order') {
      changes.push({
        label: 'Action',
        after: po
          ? `Cancel open PO ${po.po_number} (${po.quantity} units of ${po.product_name})`
          : 'Cancel open Purchase Order',
      });
    } else if (tool === 'update_inventory_settings') {
      if (args.reorder_point !== undefined) {
        changes.push({
          label: 'Reorder Point',
          after: `${args.reorder_point} units`,
        });
      }
      if (args.cost_price !== undefined) {
        changes.push({
          label: 'Wholesale Cost',
          after: formatINR(Number(args.cost_price)),
        });
      }
      if (args.preferred_supplier_id !== undefined) {
        const sup = suppliersById[Number(args.preferred_supplier_id)];
        changes.push({
          label: 'Preferred Supplier',
          after: sup ? sup.name : `Supplier #${args.preferred_supplier_id}`,
        });
      }
    } else if (tool === 'reply_to_review') {
      if (rev) {
        changes.push({
          label: 'Customer Review',
          after: `${rev.customer_name} (${rev.rating}★) — "${rev.title}: ${rev.comment.slice(0, 120)}${rev.comment.length > 120 ? '…' : ''}"`,
        });
      }
      if (args.reply !== undefined) {
        changes.push({
          label: 'Proposed Official Reply',
          after: String(args.reply),
        });
      }
    } else if (tool === 'moderate_review') {
      if (rev) {
        changes.push({
          label: 'Customer Review',
          after: `${rev.customer_name} (${rev.rating}★) — "${rev.title}"`,
        });
      }
      if (args.is_visible !== undefined) {
        changes.push({
          label: 'Storefront Visibility',
          before: rev ? (rev.is_visible ? 'Visible' : 'Hidden') : undefined,
          after: args.is_visible ? 'Visible' : 'Hidden',
        });
      }
    } else if (tool === 'delete_review') {
      changes.push({
        label: 'Action',
        after: rev
          ? `Permanently delete ${rev.customer_name}'s ${rev.rating}★ review on "${rev.product_name}"`
          : 'Permanently delete customer review from storefront',
      });
    } else if (tool === 'delete_product' && prod) {
      changes.push({
        label: 'Action',
        after: `Permanently remove "${prod.name}" (${prod.sku}) from storefront`,
      });
    } else if (tool.includes('product')) {
      if (args.price !== undefined) {
        changes.push({
          label: 'Selling Price',
          before: prod ? formatINR(prod.price) : undefined,
          after: formatINR(Number(args.price)),
        });
      }
      if (args.mrp !== undefined) {
        changes.push({
          label: 'MRP',
          before: prod?.mrp ? formatINR(prod.mrp) : undefined,
          after: formatINR(Number(args.mrp)),
        });
      }
      if (args.stock_quantity !== undefined) {
        changes.push({
          label: 'Stock',
          before: prod ? `${prod.stock_quantity} units` : undefined,
          after: `${args.stock_quantity} units`,
        });
      }
      if (args.name !== undefined && (!prod || args.name !== prod.name)) {
        changes.push({
          label: 'Name',
          before: prod?.name,
          after: String(args.name),
        });
      }
      if (args.description !== undefined) {
        changes.push({
          label: 'Description',
          after: String(args.description),
        });
      }
    } else if (tool === 'update_order_status') {
      changes.push({
        label: 'Fulfillment Status',
        before: ord ? (ord.status === 'paid' ? 'Confirmed' : ord.status) : undefined,
        after: String(args.status || '').toUpperCase(),
      });
    } else if (tool === 'refund_order') {
      changes.push({
        label: 'Refund Amount',
        after: ord ? `${formatINR(ord.total_amount)} (Full Order)` : 'Full Order Refund',
      });
    }

    // Fallback for any other arguments
    if (changes.length === 0) {
      Object.entries(args).forEach(([k, v]) => {
        if (k === 'id' || k === 'product_id' || k === 'order_id') return;
        changes.push({ label: formatActionLabel(k), after: String(v) });
      });
    }

    return {
      isDestructive,
      prod,
      ord,
      rev,
      po,
      thumbUrl,
      changes,
    };
  };

  const quickPrompts = [
    {
      title: 'AI Restock Planner',
      prompt:
        'Analyze my inventory health for stockout risks and create purchase orders for all critical or low-stock products that do not already have incoming stock.',
    },
    {
      title: 'Sentiment & Review Replies',
      prompt:
        'Summarize customer sentiment across our store and draft replies to the 3 most recent unanswered negative reviews.',
    },
    {
      title: 'Store Performance',
      prompt: 'Summarize our sales revenue and low-stock products.',
    },
    {
      title: 'Hybrid RAG Policy',
      prompt: 'What is our return policy for opened air fryers?',
    },
  ];

  const activeSession = sessions.find((s) => s.threadId === threadId);

  return (
    <div className="relative flex h-[calc(100vh-5rem)] min-h-[600px] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      {/* 1. LEFT GEMINI-STYLE CHAT HISTORY SIDEBAR */}
      {historyOpen && (
        <aside className="flex w-64 shrink-0 flex-col border-r border-slate-200 bg-slate-50/80">
          <div className="flex items-center justify-between border-b border-slate-200/80 px-3.5 py-3">
            <button
              type="button"
              onClick={handleNewChat}
              className="flex flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl bg-indigo-600 px-3 py-2 text-xs font-bold text-white shadow-2xs transition hover:bg-indigo-700"
            >
              <Plus className="h-4 w-4" />
              <span>New Chat</span>
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-2.5 py-3">
            <p className="mb-2 px-2 text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Recent Conversations
            </p>
            <div className="space-y-1">
              {sessions.map((s) => {
                const isActive = s.threadId === threadId;
                return (
                  <div
                    key={s.threadId}
                    className={`group flex items-center justify-between gap-1 rounded-xl px-2.5 py-2 text-xs transition ${
                      isActive
                        ? 'bg-indigo-50 font-semibold text-indigo-800'
                        : 'text-slate-600 hover:bg-slate-200/60 hover:text-slate-900'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setThreadId(s.threadId)}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                    >
                      <MessageSquare
                        className={`h-3.5 w-3.5 shrink-0 ${
                          isActive ? 'text-indigo-600' : 'text-slate-400'
                        }`}
                      />
                      <span className="truncate">{s.title}</span>
                    </button>
                    <button
                      type="button"
                      title="Delete chat"
                      onClick={() => setConfirmDelete(s)}
                      className="cursor-pointer rounded p-1 text-slate-400 opacity-0 transition hover:bg-rose-50 hover:text-rose-600 group-hover:opacity-100"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="border-t border-slate-200/80 px-3.5 py-2.5 text-[10px] text-slate-400">
            <div className="flex items-center gap-1.5 font-mono">
              <Database className="h-3 w-3 text-indigo-500" />
              <span>PostgreSQL Checkpointed</span>
            </div>
          </div>
        </aside>
      )}

      {/* 2. CENTER FULL-WIDTH GEMINI-STYLE CHAT CANVAS */}
      <div className="flex min-w-0 flex-1 flex-col bg-white">
        {/* Clean Top Bar */}
        <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => setHistoryOpen((v) => !v)}
              title={historyOpen ? 'Hide chat sidebar' : 'Show chat sidebar'}
              className="cursor-pointer rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
            >
              <PanelLeft className="h-4 w-4" />
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="truncate text-sm font-bold text-slate-900">
                  {activeSession?.title || 'Store AI Co-Pilot'}
                </h1>
                <span className="hidden rounded-full bg-indigo-50 px-2 py-0.5 font-mono text-[10px] font-semibold text-indigo-700 sm:inline-block">
                  MCP + HITL Co-Pilot
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {pendingActions.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  setInspector({
                    kind: 'approval',
                    actions: pendingActions,
                    telemetry: latestTelemetry,
                  })
                }
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[11px] font-bold text-amber-800 hover:bg-amber-100"
              >
                <AlertTriangle className="h-3.5 w-3.5" />
                <span>
                  {pendingActions.length} Pending Approval
                  {pendingActions.length === 1 ? '' : 's'}
                </span>
              </button>
            )}
            {latestTelemetry && (
              <button
                type="button"
                onClick={() =>
                  setInspector((cur) =>
                    cur
                      ? null
                      : {
                          kind:
                            pendingActions.length > 0 ? 'approval' : 'telemetry',
                          actions: pendingActions,
                          telemetry: latestTelemetry,
                        }
                  )
                }
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:border-indigo-300 hover:text-indigo-700"
              >
                <Code2 className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Inspector</span>
              </button>
            )}
          </div>
        </div>

        {/* Chat Message Stream */}
        <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-8">
          <div className="mx-auto max-w-3xl space-y-5">
            {hydrating && (
              <div className="flex items-center justify-center py-12 text-xs text-slate-400">
                <Loader2 className="mr-2 h-4 w-4 animate-spin text-indigo-600" />
                Restoring conversation from PostgreSQL checkpoint...
              </div>
            )}

            {/* Gemini-Style Centered Greeting */}
            {!hydrating && messages.length === 0 && (
              <div className="py-10 text-center">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-500 to-violet-600 text-white shadow-md">
                  <Sparkles className="h-6 w-6" />
                </div>
                <h2 className="mt-4 bg-gradient-to-r from-indigo-600 via-violet-600 to-slate-900 bg-clip-text text-2xl font-extrabold text-transparent sm:text-3xl">
                  Hello, {vendor.name}
                </h2>
                <p className="mx-auto mt-2 max-w-lg text-sm text-slate-500">
                  Ask me about sales, stock, or store policies — or ask me to
                  update prices, ship orders, or process refunds with inline
                  approval right here in chat.
                </p>

                <div className="mt-7 grid gap-2.5 text-left sm:grid-cols-2">
                  {quickPrompts.map((item) => (
                    <button
                      key={item.title}
                      type="button"
                      onClick={() => handleSend(item.prompt)}
                      className="group cursor-pointer rounded-2xl border border-slate-200 bg-slate-50/60 p-4 transition hover:border-indigo-300 hover:bg-indigo-50/40"
                    >
                      <p className="text-[11px] font-bold uppercase tracking-wider text-indigo-600">
                        {item.title}
                      </p>
                      <p className="mt-1 text-xs font-medium text-slate-700 group-hover:text-slate-900">
                        {item.prompt}
                      </p>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Messages */}
            {messages.map((m) => (
              <div
                key={m.id}
                className={`flex gap-3 ${
                  m.role === 'user' ? 'justify-end' : 'justify-start'
                }`}
              >
                {m.role !== 'user' && (
                  <div
                    className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${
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
                  className={`max-w-[84%] rounded-2xl px-4 py-3 text-sm leading-relaxed ${
                    m.role === 'user'
                      ? 'whitespace-pre-wrap bg-indigo-600 text-white shadow-2xs'
                      : m.status === 'blocked'
                        ? 'border border-rose-200 bg-rose-50 text-rose-900'
                        : m.status === 'awaiting_approval'
                          ? 'border border-amber-200 bg-amber-50/70 text-amber-950'
                          : 'border border-slate-200 bg-slate-50/70 text-slate-900'
                  }`}
                >
                  {m.role === 'user' ? (
                    <div>{m.content}</div>
                  ) : (
                    <MarkdownMessage content={m.content} />
                  )}
                  {m.role !== 'user' && m.telemetry && (
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex-1">
                        <AiTraceBadge telemetry={m.telemetry} />
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setInspector({
                            kind: 'telemetry',
                            telemetry: m.telemetry,
                            messageSnippet: m.content.slice(0, 140),
                          })
                        }
                        className="mt-2 shrink-0 cursor-pointer text-[10px] font-semibold text-indigo-600 hover:underline"
                      >
                        Details →
                      </button>
                    </div>
                  )}
                </div>

                {m.role === 'user' && (
                  <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-200 text-slate-700">
                    <User className="h-4 w-4" />
                  </div>
                )}
              </div>
            ))}

            {/* INLINE HITL APPROVAL CARD RIGHT INSIDE THE CHAT STREAM */}
            {pendingActions.length > 0 && (
              <div className="flex gap-3">
                <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-700">
                  <AlertTriangle className="h-4 w-4" />
                </div>

                <div className="w-full max-w-[88%] overflow-hidden rounded-2xl border-2 border-amber-300 bg-white shadow-md">
                  {/* Top Approval Banner */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-200 bg-amber-50 px-4 py-3">
                    <div className="flex items-center gap-2">
                      <span className="inline-flex h-2 w-2 rounded-full bg-amber-500" />
                      <span className="text-xs font-extrabold text-amber-950">
                        Manager Approval Required
                      </span>
                      <span className="rounded bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-300">
                        {pendingActions.length}{' '}
                        {pendingActions.length === 1 ? 'Action' : 'Actions'} • HITL Paused
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={() =>
                        setInspector({
                          kind: 'approval',
                          actions: pendingActions,
                          telemetry: latestTelemetry,
                        })
                      }
                      className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-bold text-amber-900 transition hover:bg-amber-100"
                    >
                      <Code2 className="h-3.5 w-3.5" />
                      <span>View Technical Details</span>
                      <ArrowRight className="h-3 w-3" />
                    </button>
                  </div>

                  {/* Rich Visual Preview of Each Proposed Action */}
                  <div className="space-y-3 p-4">
                    {pendingActions.map((act) => {
                      const info = describeAction(act);

                      return (
                        <div
                          key={act.tool_call_id}
                          className={`rounded-xl border p-3.5 ${
                            info.isDestructive
                              ? 'border-rose-200 bg-rose-50/40'
                              : 'border-slate-200 bg-slate-50/60'
                          }`}
                        >
                          <div className="flex items-start gap-3.5">
                            {/* Product / Order Thumbnail */}
                            <div className="h-16 w-16 shrink-0 overflow-hidden rounded-xl border border-slate-200 bg-white">
                              {info.thumbUrl ? (
                                <img
                                  src={info.thumbUrl}
                                  alt="Affected item"
                                  className="h-full w-full object-cover"
                                />
                              ) : (
                                <div className="flex h-full items-center justify-center text-slate-300">
                                  <ImageIcon className="h-6 w-6" />
                                </div>
                              )}
                            </div>

                            {/* Human-Readable Title & Diff */}
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span
                                  className={`rounded-md px-2 py-0.5 text-[11px] font-extrabold ${
                                    info.isDestructive
                                      ? 'bg-rose-600 text-white'
                                      : 'bg-indigo-600 text-white'
                                  }`}
                                >
                                  {formatActionLabel(act.tool_name)}
                                </span>
                                {info.prod && (
                                  <span className="rounded bg-slate-200/80 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-700">
                                    {info.prod.sku}
                                  </span>
                                )}
                                {info.ord && (
                                  <span className="rounded bg-slate-200/80 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-700">
                                    {formatOrderCode(info.ord.id)}
                                  </span>
                                )}
                                {info.po && (
                                  <span className="rounded bg-sky-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-sky-800">
                                    {info.po.po_number}
                                  </span>
                                )}
                                {info.rev && (
                                  <span className="rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-800">
                                    {info.rev.rating}★ • {info.rev.sentiment}
                                  </span>
                                )}
                              </div>

                              {info.prod && (
                                <p className="mt-1 text-sm font-bold text-slate-900">
                                  {info.prod.name}
                                </p>
                              )}
                              {!info.prod && info.po && (
                                <p className="mt-1 text-sm font-bold text-slate-900">
                                  {info.po.product_name}
                                </p>
                              )}
                              {!info.prod && !info.po && info.rev && (
                                <p className="mt-1 text-sm font-bold text-slate-900">
                                  {info.rev.product_name}
                                </p>
                              )}
                              {info.ord && (
                                <p className="mt-1 text-sm font-bold text-slate-900">
                                  {info.ord.customer_name} •{' '}
                                  {formatINR(info.ord.total_amount)} (
                                  {info.ord.quantity} item
                                  {info.ord.quantity === 1 ? '' : 's'})
                                </p>
                              )}

                              {/* Clean Before -> After Pills */}
                              <div className="mt-2 space-y-1">
                                {info.changes.map((c) => (
                                  <div
                                    key={c.label}
                                    className="flex flex-wrap items-center gap-1.5 text-xs"
                                  >
                                    <span className="font-semibold text-slate-500">
                                      {c.label}:
                                    </span>
                                    {c.before && (
                                      <>
                                        <span className="font-mono text-slate-400 line-through">
                                          {c.before}
                                        </span>
                                        <ArrowRight className="h-3 w-3 text-slate-400" />
                                      </>
                                    )}
                                    <span className="font-mono font-bold text-slate-900">
                                      {c.after}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })}

                    {/* Optional Decline Reason */}
                    {showDeclineBox && (
                      <input
                        type="text"
                        value={declineNote}
                        onChange={(e) => setDeclineNote(e.target.value)}
                        placeholder="Optional reason for declining (sent back to the AI)..."
                        className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs focus:border-rose-500 focus:outline-none"
                      />
                    )}

                    {/* Inline Approve / Decline Buttons */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setShowDeclineBox((v) => !v)}
                        className="cursor-pointer text-[11px] font-semibold text-slate-500 hover:text-slate-800"
                      >
                        {showDeclineBox ? 'Hide note' : '+ Add decline note'}
                      </button>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={deciding}
                          onClick={() => handleDecision(false)}
                          className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2 text-xs font-bold text-rose-700 transition hover:bg-rose-100 disabled:opacity-50"
                        >
                          <X className="h-3.5 w-3.5" />
                          <span>Decline</span>
                        </button>
                        <button
                          type="button"
                          disabled={deciding}
                          onClick={() => handleDecision(true)}
                          className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-emerald-600 px-5 py-2 text-xs font-bold text-white shadow-xs transition hover:bg-emerald-700 disabled:opacity-50"
                        >
                          {deciding ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Check className="h-3.5 w-3.5" />
                          )}
                          <span>
                            Approve &amp; Execute
                            {pendingActions.length > 1
                              ? ` (${pendingActions.length})`
                              : ''}
                          </span>
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {sending && (
              <div className="flex items-center gap-2.5 text-xs text-slate-500">
                <div className="flex h-7 w-7 items-center justify-center rounded-full bg-indigo-50 text-indigo-600">
                  <Loader2 className="h-4 w-4 animate-spin" />
                </div>
                <span>Thinking &amp; invoking MCP tools...</span>
              </div>
            )}

            <div ref={bottomRef} />
          </div>
        </div>

        {/* Error Strip */}
        {error && (
          <div className="mx-auto mb-2 w-full max-w-3xl px-4">
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs text-rose-800">
              {error}
            </div>
          </div>
        )}

        {/* Gemini-Style Centered Floating Prompt Composer */}
        <div className="border-t border-slate-100 bg-white px-4 py-3.5 sm:px-8">
          <form
            onSubmit={handleFormSubmit}
            className="mx-auto flex max-w-3xl items-center gap-2 rounded-2xl border border-slate-300 bg-slate-50/70 p-1.5 shadow-2xs focus-within:border-indigo-500 focus-within:bg-white focus-within:ring-2 focus-within:ring-indigo-500/15"
          >
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              disabled={sending || pendingActions.length > 0}
              placeholder={
                pendingActions.length > 0
                  ? 'Approve or decline the pending action above to continue...'
                  : `Ask ${vendor.name} AI Co-Pilot anything...`
              }
              className="flex-1 bg-transparent px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none disabled:opacity-60"
            />
            <button
              type="submit"
              disabled={sending || !input.trim() || pendingActions.length > 0}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-bold text-white transition hover:bg-indigo-700 disabled:opacity-40"
            >
              <Send className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Send</span>
            </button>
          </form>
        </div>
      </div>

      {/* 3. RIGHT SLIDE-OVER TECHNICAL INSPECTOR (OPENS ONLY ON CLICKING "DETAILS") */}
      {inspector && (
        <aside className="flex w-80 shrink-0 flex-col border-l border-slate-200 bg-slate-50 sm:w-96">
          <div className="flex items-center justify-between border-b border-slate-200 bg-white px-4 py-3">
            <div className="flex items-center gap-2">
              <Cpu className="h-4 w-4 text-indigo-600" />
              <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-800">
                AI Engineering Inspector
              </h3>
            </div>
            <button
              type="button"
              onClick={() => setInspector(null)}
              className="cursor-pointer rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            >
              <PanelRightClose className="h-4 w-4" />
            </button>
          </div>

          <div className="flex-1 space-y-4 overflow-y-auto p-4 text-xs">
            {/* LangGraph Checkpoint Info */}
            <div className="rounded-xl border border-slate-200 bg-white p-3.5">
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                Session State
              </p>
              <div className="mt-2 space-y-1.5 font-mono text-[11px]">
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">thread_id</span>
                  <span className="truncate font-semibold text-slate-900">
                    {threadId}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">checkpointer</span>
                  <span className="font-semibold text-indigo-700">
                    AsyncPostgresSaver
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">tenant_scope</span>
                  <span className="font-semibold text-emerald-700">
                    vendor_id={vendor.id}
                  </span>
                </div>
              </div>
            </div>

            {/* Raw MCP Tool Call Payload (when inspecting an Approval) */}
            {inspector.actions && inspector.actions.length > 0 && (
              <div className="rounded-xl border border-amber-200 bg-white p-3.5">
                <p className="text-[10px] font-bold uppercase tracking-wider text-amber-700">
                  Paused MCP Write Tool Payload (JSON)
                </p>
                <p className="mt-1 text-[11px] text-slate-500">
                  This exact JSON-RPC call is frozen in PostgreSQL and will only
                  be forwarded to the MCP Gateway if you click Approve.
                </p>
                <pre className="mt-2.5 max-h-60 overflow-auto rounded-xl bg-slate-900 p-3 font-mono text-[11px] leading-relaxed text-emerald-300">
                  {JSON.stringify(inspector.actions, null, 2)}
                </pre>
              </div>
            )}

            {/* Pipeline Telemetry */}
            {inspector.telemetry && (
              <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Execution Summary
                </p>
                <div className="mt-2 space-y-1.5 text-[11px]">
                  <div className="flex justify-between">
                    <span className="text-slate-500">End-to-End Latency</span>
                    <span className="font-mono font-bold text-indigo-700">
                      {inspector.telemetry.latency_ms} ms
                    </span>
                  </div>
                </div>

                {inspector.telemetry.tools_invoked.length > 0 && (
                  <div className="mt-3 border-t border-slate-100 pt-2.5">
                    <p className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      Functions Executed
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {inspector.telemetry.tools_invoked.map((t) => (
                        <span
                          key={t.name}
                          className="rounded-md border border-indigo-200 bg-indigo-50 px-2 py-0.5 font-mono text-[10px] font-semibold text-indigo-800"
                        >
                          {t.name} ({t.type})
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                <a
                  href="https://langfuse.merishiksha.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-[11px] font-bold text-white hover:bg-slate-800"
                >
                  <span>Inspect Live Trace in Langfuse</span>
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              </div>
            )}
          </div>
        </aside>
      )}

      {/* Delete Chat Confirmation Popup Modal */}
      {confirmDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-slate-900/45 backdrop-blur-xs"
            onClick={() => setConfirmDelete(null)}
          />
          <div className="relative z-10 w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-rose-100 text-rose-600">
                <Trash2 className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-bold text-slate-900">
                  Delete this conversation?
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">
                  &ldquo;<span className="font-semibold text-slate-800">{confirmDelete.title}</span>&rdquo;
                  will be removed from your recent chats sidebar.
                </p>
              </div>
            </div>
            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDelete(null)}
                className="cursor-pointer rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const targetId = confirmDelete.threadId;
                  setConfirmDelete(null);
                  handleDeleteSession(targetId);
                }}
                className="cursor-pointer rounded-lg bg-rose-600 px-4 py-2 text-xs font-bold text-white shadow-xs hover:bg-rose-700"
              >
                Delete Chat
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
