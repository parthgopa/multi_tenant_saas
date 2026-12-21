import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  HiMiniArrowRightOnRectangle,
  HiMiniBars3,
  HiMiniChatBubbleLeftRight,
  HiMiniCheckCircle,
  HiMiniChevronDown,
  HiMiniChevronUp,
  HiMiniExclamationTriangle,
  HiMiniPaperAirplane,
  HiMiniPlus,
  HiMiniSparkles,
  HiMiniStar,
  HiMiniTrash,
  HiMiniWrenchScrewdriver,
  HiMiniXCircle,
  HiMiniXMark,
} from 'react-icons/hi2'
import {
  TbBuildingWarehouse,
  TbFlame,
  TbPackage,
  TbReceipt,
  TbRefresh,
  TbToolsKitchen2,
  TbTruckDelivery,
} from 'react-icons/tb'
import { Badge, RatingBadge } from '../components/ui/Badge'
import { BrandLogo } from '../components/ui/BrandLogo'
import { Button } from '../components/ui/Button'
import { Chip } from '../components/ui/Chip'
import { FoodThumb } from '../components/ui/FoodThumb'
import { PartnerMenuTable } from '../components/partner/PartnerMenuTable'
import { Toast, type ToastMessage } from '../components/ui/Toast'
import { useAuth } from '../context/AuthContext'
import { ApiError, GENIE_BASE_URL, apiRequest } from '../lib/api'
import {
  formatINR,
  formatOrderStatus,
  formatRelativeTime,
  formatTimeShort,
} from '../lib/format'
import type {
  GenieToolTrace,
  InventoryItem,
  Order,
  PartnerCopilotResponse,
  PartnerMessageItem,
  PartnerPendingAction,
  PartnerRestaurant,
  PartnerReviewsSummary,
  PartnerSessionSummary,
  PurchaseOrder,
  Supplier,
} from '../types/api'

type PartnerTab = 'orders' | 'copilot' | 'inventory' | 'reviews' | 'menu'

interface CopilotMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  tool_calls?: GenieToolTrace[]
  drafted_pos?: PurchaseOrder[]
  pending_actions?: PartnerPendingAction[]
  token_usage?: Record<string, number>
  latency_ms?: number
  created_at: string
}

interface PartnerPraisedDish {
  dish_id: string
  dish_name: string
  image_url?: string | null
  avg_rating: number
  review_count?: number
  total_reviews?: number
  positive_reviews?: number
}

interface PartnerReviewsSummaryPayload extends Omit<PartnerReviewsSummary, 'top_praised_dishes'> {
  top_praised_dishes: PartnerPraisedDish[]
}

const COPILOT_QUICK_PROMPTS = [
  'Check low stock ingredients',
  'Summarize review sentiment',
  'Show my menu items',
  'Draft restock PO for lowest item',
] as const

const PO_STATUS_VARIANT: Record<
  PurchaseOrder['status'],
  'warning' | 'success' | 'error' | 'oat'
> = {
  DRAFT: 'oat',
  PENDING_APPROVAL: 'warning',
  APPROVED: 'success',
  REJECTED: 'error',
  RECEIVED: 'success',
}

function getOrderStatusVariant(
  status: string,
): 'primary' | 'success' | 'warning' | 'error' | 'oat' {
  if (status === 'DELIVERED') return 'success'
  if (status === 'CANCELLED') return 'error'
  if (status === 'OUT_FOR_DELIVERY') return 'warning'
  return 'primary'
}

export function PartnerHubPage() {
  const { user, logout } = useAuth()
  const navigate = useNavigate()

  const [activeTab, setActiveTab] = useState<PartnerTab>('orders')
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  const [toast, setToast] = useState<ToastMessage | null>(null)
  const showToast = useCallback((tone: ToastMessage['tone'], text: string) => {
    setToast({ id: String(Date.now()), tone, text })
  }, [])

  // Restaurant profile & status
  const [restaurant, setRestaurant] = useState<PartnerRestaurant | null>(null)
  const [togglingRestaurant, setTogglingRestaurant] = useState(false)

  // Live Orders
  const [orders, setOrders] = useState<Order[]>([])
  const [loadingOrders, setLoadingOrders] = useState(false)

  // Inventory, POs, Suppliers
  const [inventory, setInventory] = useState<InventoryItem[]>([])
  const [lowStockCount, setLowStockCount] = useState(0)
  const [purchaseOrders, setPurchaseOrders] = useState<PurchaseOrder[]>([])
  const [pendingPoCount, setPendingPoCount] = useState(0)
  const [suppliers, setSuppliers] = useState<Supplier[]>([])
  const [loadingInventory, setLoadingInventory] = useState(false)
  const [editingItem, setEditingItem] = useState<InventoryItem | null>(null)
  const [editStockVal, setEditStockVal] = useState('')
  const [editReorderVal, setEditReorderVal] = useState('')
  const [savingStock, setSavingStock] = useState(false)

  const [draftPoItem, setDraftPoItem] = useState<InventoryItem | null>(null)
  const [draftPoQty, setDraftPoQty] = useState('10')
  const [draftPoNotes, setDraftPoNotes] = useState('')
  const [creatingPo, setCreatingPo] = useState(false)

  const [decidingPoId, setDecidingPoId] = useState<string | null>(null)

  const [showAddSupplier, setShowAddSupplier] = useState(false)
  const [supName, setSupName] = useState('')
  const [supEmail, setSupEmail] = useState('')
  const [supPhone, setSupPhone] = useState('')
  const [supLeadDays, setSupLeadDays] = useState('2')
  const [supCategories, setSupCategories] = useState('')
  const [savingSupplier, setSavingSupplier] = useState(false)

  // Reviews & Sentiment
  const [reviewsSummary, setReviewsSummary] = useState<PartnerReviewsSummaryPayload | null>(null)
  const [loadingReviews, setLoadingReviews] = useState(false)

  // Menu Table refresh signal (triggers refetch on AI edits or tab switch)
  const [menuRefreshKey, setMenuRefreshKey] = useState(0)

  // AI Ops Co-Pilot (Persistent DB Sessions + HITL POs & Delete Gates)
  const [copilotSessions, setCopilotSessions] = useState<PartnerSessionSummary[]>([])
  const [copilotSessionId, setCopilotSessionId] = useState<string | null>(null)
  const [copilotSessionTitle, setCopilotSessionTitle] = useState<string>('New Ops Chat')
  const [copilotChatsOpen, setCopilotChatsOpen] = useState(false)
  const [copilotMessages, setCopilotMessages] = useState<CopilotMessage[]>([])
  const [copilotInput, setCopilotInput] = useState('')
  const [copilotBusy, setCopilotBusy] = useState(false)
  const [expandedTraceIds, setExpandedTraceIds] = useState<Record<string, boolean>>({})
  const [poDecisionsMap, setPoDecisionsMap] = useState<Record<string, PurchaseOrder>>({})
  const [actionDecisionsMap, setActionDecisionsMap] = useState<Record<string, PartnerPendingAction>>({})
  const [decidingActionId, setDecidingActionId] = useState<string | null>(null)
  const copilotEndRef = useRef<HTMLDivElement | null>(null)
  const restoredSessionRef = useRef(false)

  const loadRestaurant = useCallback(async () => {
    try {
      const rest = await apiRequest<PartnerRestaurant>('/api/partner/restaurant')
      setRestaurant(rest)
    } catch (err) {
      showToast('error', err instanceof ApiError ? err.message : 'Unable to load kitchen details.')
    }
  }, [showToast])

  const loadOrders = useCallback(async () => {
    setLoadingOrders(true)
    try {
      const data = await apiRequest<Order[]>('/api/partner/orders')
      setOrders(Array.isArray(data) ? data : [])
    } catch (err) {
      showToast('error', err instanceof ApiError ? err.message : 'Unable to load live orders.')
    } finally {
      setLoadingOrders(false)
    }
  }, [showToast])

  const loadInventoryBundle = useCallback(async () => {
    setLoadingInventory(true)
    try {
      const [invRes, poRes, supRes] = await Promise.all([
        apiRequest<{ items: InventoryItem[]; low_stock_count: number }>('/api/partner/inventory'),
        apiRequest<{ purchase_orders: PurchaseOrder[]; pending_count: number }>(
          '/api/partner/purchase-orders',
        ),
        apiRequest<{ suppliers: Supplier[] }>('/api/partner/suppliers'),
      ])
      setInventory(Array.isArray(invRes.items) ? invRes.items : [])
      setLowStockCount(invRes.low_stock_count ?? 0)
      setPurchaseOrders(Array.isArray(poRes.purchase_orders) ? poRes.purchase_orders : [])
      setPendingPoCount(poRes.pending_count ?? 0)
      setSuppliers(Array.isArray(supRes.suppliers) ? supRes.suppliers : [])
    } catch (err) {
      showToast(
        'error',
        err instanceof ApiError ? err.message : 'Unable to load inventory & purchase orders.',
      )
    } finally {
      setLoadingInventory(false)
    }
  }, [showToast])

  const loadReviews = useCallback(async () => {
    setLoadingReviews(true)
    try {
      const data = await apiRequest<PartnerReviewsSummaryPayload>('/api/partner/reviews/summary')
      setReviewsSummary(data)
    } catch (err) {
      showToast('error', err instanceof ApiError ? err.message : 'Unable to load review sentiment.')
    } finally {
      setLoadingReviews(false)
    }
  }, [showToast])

  const selectCopilotSession = useCallback(
    async (sid: string, knownTitle?: string) => {
      try {
        const msgs = await apiRequest<PartnerMessageItem[]>(
          `${GENIE_BASE_URL}/api/partner/copilot/sessions/${encodeURIComponent(sid)}/messages`,
        )
        setCopilotSessionId(sid)
        if (knownTitle) setCopilotSessionTitle(knownTitle)
        setCopilotMessages(
          msgs.map((m) => ({
            id: String(m.id),
            role: m.role,
            content: m.content,
            tool_calls: Array.isArray(m.tool_calls) ? m.tool_calls : [],
            drafted_pos: Array.isArray(m.meta?.drafted_pos)
              ? (m.meta.drafted_pos as PurchaseOrder[])
              : [],
            pending_actions: Array.isArray(m.meta?.pending_actions)
              ? (m.meta.pending_actions as PartnerPendingAction[])
              : [],
            token_usage:
              m.meta?.token_usage && typeof m.meta.token_usage === 'object'
                ? (m.meta.token_usage as Record<string, number>)
                : undefined,
            latency_ms:
              typeof m.meta?.latency_ms === 'number' ? m.meta.latency_ms : undefined,
            created_at: m.created_at,
          })),
        )
      } catch (err) {
        showToast('error', err instanceof ApiError ? err.message : 'Unable to load chat session.')
      }
    },
    [showToast],
  )

  const loadCopilotSessions = useCallback(
    async (autoRestore = false) => {
      try {
        const list = await apiRequest<PartnerSessionSummary[]>(
          `${GENIE_BASE_URL}/api/partner/copilot/sessions`,
        )
        const safeList = Array.isArray(list) ? list : []
        setCopilotSessions(safeList)
        if (autoRestore && !restoredSessionRef.current && safeList.length > 0) {
          restoredSessionRef.current = true
          await selectCopilotSession(safeList[0].id, safeList[0].title)
        }
      } catch {
        // silent fallback if agent service is warming up
      }
    },
    [selectCopilotSession],
  )

  const handleNewCopilotChat = () => {
    setCopilotSessionId(null)
    setCopilotSessionTitle('New Ops Chat')
    setCopilotMessages([])
    setCopilotChatsOpen(false)
  }

  const handleDeleteCopilotSession = async (sid: string) => {
    try {
      await apiRequest(`${GENIE_BASE_URL}/api/partner/copilot/sessions/${encodeURIComponent(sid)}`, {
        method: 'DELETE',
      })
      setCopilotSessions((prev) => prev.filter((s) => s.id !== sid))
      if (copilotSessionId === sid) {
        handleNewCopilotChat()
      }
      showToast('info', 'Chat deleted.')
    } catch (err) {
      showToast('error', err instanceof ApiError ? err.message : 'Failed to delete chat.')
    }
  }

  const handlePendingActionDecision = async (
    actionId: string,
    decision: 'confirm' | 'cancel',
  ) => {
    setDecidingActionId(actionId)
    try {
      const updated = await apiRequest<PartnerPendingAction>(
        `${GENIE_BASE_URL}/api/partner/copilot/actions/${encodeURIComponent(actionId)}/${decision}`,
        { method: 'POST' },
      )
      setActionDecisionsMap((prev) => ({ ...prev, [actionId]: updated }))
      if (decision === 'confirm') {
        showToast('success', 'Dish deleted from menu.')
        setMenuRefreshKey((k) => k + 1)
      } else {
        showToast('info', 'Deletion cancelled. Dish kept on menu.')
      }
    } catch (err) {
      showToast('error', err instanceof ApiError ? err.message : `Failed to ${decision} action.`)
    } finally {
      setDecidingActionId(null)
    }
  }

  useEffect(() => {
    void loadRestaurant()
    void loadOrders()
    void loadInventoryBundle()
    void loadCopilotSessions(true)
  }, [loadRestaurant, loadOrders, loadInventoryBundle, loadCopilotSessions])

  // Live cross-tab sync: keep dashboard fresh on tab switches, window focus & every 20s (never touches chat)
  useEffect(() => {
    if (activeTab === 'orders') void loadOrders()
    if (activeTab === 'inventory') void loadInventoryBundle()
    if (activeTab === 'reviews') void loadReviews()
    if (activeTab === 'menu') setMenuRefreshKey((k) => k + 1)
  }, [activeTab, loadOrders, loadInventoryBundle, loadReviews])

  useEffect(() => {
    const syncLive = () => {
      void loadRestaurant()
      if (activeTab === 'orders') void loadOrders()
      if (activeTab === 'menu') setMenuRefreshKey((k) => k + 1)
    }
    window.addEventListener('focus', syncLive)
    const timer = window.setInterval(syncLive, 20000)
    return () => {
      window.removeEventListener('focus', syncLive)
      window.clearInterval(timer)
    }
  }, [activeTab, loadRestaurant, loadOrders])

  useEffect(() => {
    if (activeTab === 'copilot') {
      copilotEndRef.current?.scrollIntoView({ behavior: 'smooth' })
    }
  }, [copilotMessages, activeTab])

  const handleToggleRestaurantStatus = async () => {
    if (!restaurant) return
    setTogglingRestaurant(true)
    try {
      const next = !restaurant.is_open
      await apiRequest('/api/partner/restaurant/status', {
        method: 'PATCH',
        body: { is_open: next },
      })
      setRestaurant((prev) => (prev ? { ...prev, is_open: next } : prev))
      showToast(
        'success',
        `${restaurant.name} is now ${next ? 'Open for Business' : 'Closed for Business'}.`,
      )
    } catch (err) {
      showToast('error', err instanceof ApiError ? err.message : 'Could not update kitchen status.')
    } finally {
      setTogglingRestaurant(false)
    }
  }

  const handleSaveStockEdit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!editingItem) return
    const stockNum = Number(editStockVal)
    const reorderNum = Number(editReorderVal)
    if (!Number.isFinite(stockNum) || stockNum < 0 || !Number.isFinite(reorderNum) || reorderNum < 0) {
      showToast('error', 'Enter valid non-negative numbers for stock and reorder point.')
      return
    }
    setSavingStock(true)
    try {
      await apiRequest(`/api/partner/inventory/${editingItem.id}`, {
        method: 'PATCH',
        body: { current_stock: stockNum, reorder_point: reorderNum },
      })
      showToast('success', `Updated stock for ${editingItem.ingredient_name}.`)
      setEditingItem(null)
      await loadInventoryBundle()
    } catch (err) {
      showToast('error', err instanceof ApiError ? err.message : 'Failed to update inventory item.')
    } finally {
      setSavingStock(false)
    }
  }

  const handleCreateDraftPo = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!draftPoItem) return
    const qty = Number(draftPoQty)
    if (!Number.isFinite(qty) || qty <= 0) {
      showToast('error', 'Quantity must be greater than zero.')
      return
    }
    setCreatingPo(true)
    try {
      const po = await apiRequest<PurchaseOrder>('/api/partner/purchase-orders', {
        method: 'POST',
        body: {
          inventory_item_id: draftPoItem.id,
          quantity: qty,
          notes: draftPoNotes.trim(),
          created_by: 'partner',
        },
      })
      showToast('success', `Drafted ${po.id} pending partner approval.`)
      setDraftPoItem(null)
      setDraftPoQty('10')
      setDraftPoNotes('')
      await loadInventoryBundle()
    } catch (err) {
      showToast('error', err instanceof ApiError ? err.message : 'Failed to draft purchase order.')
    } finally {
      setCreatingPo(false)
    }
  }

  const handlePoDecision = async (
    poId: string,
    action: 'approve' | 'reject',
    viaCopilotProxy: boolean,
  ) => {
    setDecidingPoId(poId)
    try {
      const endpoint = viaCopilotProxy
        ? `${GENIE_BASE_URL}/api/partner/copilot/po/${encodeURIComponent(poId)}/${action}`
        : `/api/partner/purchase-orders/${encodeURIComponent(poId)}/${action}`

      const updated = await apiRequest<PurchaseOrder & { new_stock?: number }>(endpoint, {
        method: 'POST',
      })
      setPoDecisionsMap((prev) => ({ ...prev, [poId]: updated }))
      if (action === 'approve') {
        const stockNote =
          updated.new_stock != null
            ? ` Stock updated to ${updated.new_stock} ${updated.unit ?? ''}.`
            : ''
        showToast('success', `Approved ${poId}.${stockNote}`)
      } else {
        showToast('info', `Rejected ${poId}. Kitchen stock unchanged.`)
      }
      await loadInventoryBundle()
    } catch (err) {
      showToast('error', err instanceof ApiError ? err.message : `Failed to ${action} PO.`)
    } finally {
      setDecidingPoId(null)
    }
  }

  const handleAddSupplier = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!supName.trim() || !supEmail.trim()) {
      showToast('error', 'Supplier name and contact email are required.')
      return
    }
    setSavingSupplier(true)
    try {
      const categories = supCategories
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean)
      await apiRequest('/api/partner/suppliers', {
        method: 'POST',
        body: {
          name: supName.trim(),
          contact_email: supEmail.trim(),
          phone: supPhone.trim(),
          lead_time_days: Math.max(0, Number(supLeadDays) || 2),
          categories,
        },
      })
      showToast('success', `Added supplier ${supName.trim()}.`)
      setShowAddSupplier(false)
      setSupName('')
      setSupEmail('')
      setSupPhone('')
      setSupLeadDays('2')
      setSupCategories('')
      await loadInventoryBundle()
    } catch (err) {
      showToast('error', err instanceof ApiError ? err.message : 'Unable to add supplier.')
    } finally {
      setSavingSupplier(false)
    }
  }

  const sendCopilotMessage = async (rawText: string) => {
    const text = rawText.trim()
    if (!text || copilotBusy) return

    const userMsg: CopilotMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: text,
      created_at: new Date().toISOString(),
    }
    const history = copilotMessages.slice(-8).map((m) => ({
      role: m.role,
      content: m.content,
    }))

    setCopilotMessages((prev) => [...prev, userMsg])
    setCopilotInput('')
    setCopilotBusy(true)

    try {
      const res = await apiRequest<PartnerCopilotResponse>(
        `${GENIE_BASE_URL}/api/partner/copilot/chat`,
        {
          method: 'POST',
          body: { message: text, session_id: copilotSessionId, history },
        },
      )
      if (res.session_id) setCopilotSessionId(res.session_id)
      if (res.title) setCopilotSessionTitle(res.title)

      const assistantMsg: CopilotMessage = {
        id: `a-${Date.now()}`,
        role: 'assistant',
        content: res.reply,
        tool_calls: Array.isArray(res.tool_calls) ? res.tool_calls : [],
        drafted_pos: Array.isArray(res.drafted_pos) ? res.drafted_pos : [],
        pending_actions: Array.isArray(res.pending_actions) ? res.pending_actions : [],
        token_usage: res.token_usage,
        latency_ms: res.latency_ms,
        created_at: new Date().toISOString(),
      }
      setCopilotMessages((prev) => [...prev, assistantMsg])

      // Live dashboard sync for ANY state changed by AI Co-Pilot (zero manual refresh needed!)
      const changed = new Set(res.state_changed ?? [])
      if (changed.has('restaurant_status')) void loadRestaurant()
      if (changed.has('menu')) setMenuRefreshKey((k) => k + 1)
      if (changed.has('purchase_orders') || (assistantMsg.drafted_pos?.length ?? 0) > 0) {
        void loadInventoryBundle()
      }
      void loadCopilotSessions(false)
    } catch (err) {
      const errText =
        err instanceof ApiError
          ? err.message
          : 'Partner AI Co-Pilot is temporarily unreachable. Please try again.'
      setCopilotMessages((prev) => [
        ...prev,
        {
          id: `e-${Date.now()}`,
          role: 'assistant',
          content: errText,
          created_at: new Date().toISOString(),
        },
      ])
      showToast('error', errText)
    } finally {
      setCopilotBusy(false)
    }
  }

  const activeOrderCount = useMemo(
    () => orders.filter((o) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED').length,
    [orders],
  )
  const totalRevenue = useMemo(
    () =>
      orders
        .filter((o) => o.status !== 'CANCELLED')
        .reduce((sum, o) => sum + (o.total_amount || 0), 0),
    [orders],
  )

  const navItems: Array<{
    id: PartnerTab
    label: string
    icon: React.ComponentType<{ className?: string }>
    badge?: number
  }> = [
    { id: 'orders', label: 'Live Orders', icon: TbFlame, badge: activeOrderCount || undefined },
    { id: 'copilot', label: 'AI Ops Co-Pilot', icon: HiMiniSparkles },
    {
      id: 'inventory',
      label: 'Kitchen Inventory & POs',
      icon: TbPackage,
      badge: lowStockCount + pendingPoCount || undefined,
    },
    { id: 'reviews', label: 'Dish Reviews & Sentiment', icon: HiMiniStar },
    { id: 'menu', label: 'Menu Availability', icon: TbToolsKitchen2 },
  ]

  const selectTab = (tab: PartnerTab) => {
    setActiveTab(tab)
    setMobileNavOpen(false)
  }

  const sidebarContent = (
    <div className="flex h-full flex-col">
      <div className="border-b border-border-subtle px-5 py-5">
        <BrandLogo subtitle="Partner Ops Hub" />

        {/* Restaurant Identity Badge & Open/Closed Toggle */}
        <div className="mt-5 rounded-2xl border border-border-subtle bg-surface-elevated p-3.5 shadow-xs">
          <div className="flex items-center gap-3">
            <FoodThumb
              src={restaurant?.image_url}
              alt={restaurant?.name ?? 'Partner kitchen'}
              kind="restaurant"
              cuisine={restaurant?.cuisine}
              className="h-11 w-11 shrink-0 rounded-xl object-cover border border-border-subtle"
            />
            <div className="min-w-0">
              <p className="truncate font-display text-[15px] font-semibold text-on-surface">
                {restaurant?.name ?? user?.partner_restaurant_id ?? 'Kitchen'}
              </p>
              <p className="truncate text-[11px] text-on-surface-muted">
                {restaurant ? `${restaurant.city} · ${restaurant.cuisine}` : 'Loading kitchen…'}
              </p>
            </div>
          </div>

          <div className="mt-3 flex items-center justify-between border-t border-border-subtle/70 pt-2.5">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold">
              <span
                className={`h-2 w-2 rounded-full ${
                  restaurant?.is_open ? 'bg-success' : 'bg-error'
                }`}
              />
              {restaurant?.is_open ? 'Open for Business' : 'Closed for Business'}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={Boolean(restaurant?.is_open)}
              disabled={!restaurant || togglingRestaurant}
              onClick={() => void handleToggleRestaurantStatus()}
              className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors disabled:opacity-50 ${
                restaurant?.is_open ? 'bg-success' : 'bg-border-strong'
              }`}
            >
              <span
                className={`inline-block h-4.5 w-4.5 transform rounded-full bg-white shadow-sm transition-transform ${
                  restaurant?.is_open ? 'translate-x-5.5' : 'translate-x-1'
                }`}
              />
            </button>
          </div>
        </div>
      </div>

      {/* Navigation Tabs */}
      <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-4 scrollbar-thin">
        {navItems.map(({ id, label, icon: Icon, badge }) => {
          const active = activeTab === id
          return (
            <button
              key={id}
              type="button"
              onClick={() => selectTab(id)}
              className={`flex w-full items-center justify-between gap-2 rounded-xl px-3.5 py-2.5 text-left text-[13px] font-semibold transition-colors ${
                active
                  ? 'bg-primary text-on-primary shadow-xs'
                  : 'text-on-surface-muted hover:bg-surface-elevated hover:text-on-surface'
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <Icon className="h-4.5 w-4.5 shrink-0" />
                <span className="truncate">{label}</span>
              </span>
              {badge != null && badge > 0 && (
                <span
                  className={`shrink-0 rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums ${
                    active
                      ? 'bg-white/25 text-on-primary'
                      : 'bg-surface-tint text-primary border border-primary/20'
                  }`}
                >
                  {badge}
                </span>
              )}
            </button>
          )
        })}
      </nav>

      {/* Partner Footer */}
      <div className="border-t border-border-subtle p-4">
        <div className="mb-3 px-1">
          <p className="truncate text-[13px] font-semibold text-on-surface">
            {user?.full_name || 'Partner Admin'}
          </p>
          <p className="truncate text-[11px] text-on-surface-muted">{user?.email}</p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            logout()
            navigate('/auth')
          }}
          className="w-full"
        >
          <HiMiniArrowRightOnRectangle className="h-4 w-4" />
          Sign Out
        </Button>
      </div>
    </div>
  )

  return (
    <div className="flex min-h-screen bg-surface text-on-surface">
      {/* Desktop Left Sidebar — ONLY screen in Twiggy Genie with a left sidebar */}
      <aside className="hidden w-64 shrink-0 border-r border-border-subtle bg-surface-oat lg:sticky lg:top-0 lg:flex lg:h-screen lg:flex-col">
        {sidebarContent}
      </aside>

      {/* Mobile Collapsible Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <button
            type="button"
            aria-label="Close navigation menu"
            onClick={() => setMobileNavOpen(false)}
            className="fixed inset-0 bg-[#1A1614]/45 backdrop-blur-[2px]"
          />
          <aside className="relative z-10 flex h-full w-72 max-w-[85vw] flex-col border-r border-border-subtle bg-surface-oat shadow-[var(--shadow-float)]">
            <button
              type="button"
              aria-label="Close sidebar"
              onClick={() => setMobileNavOpen(false)}
              className="absolute right-3 top-4 rounded-lg p-1.5 text-on-surface-muted hover:bg-surface-elevated"
            >
              <HiMiniXMark className="h-5 w-5" />
            </button>
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main Operations Canvas */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Mobile Header Strip */}
        <header className="sticky top-0 z-30 flex items-center justify-between border-b border-border-subtle bg-surface-elevated/95 px-4 py-3 backdrop-blur-md lg:hidden">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              aria-label="Open partner menu"
              onClick={() => setMobileNavOpen(true)}
              className="rounded-lg border border-border-subtle bg-surface p-2 text-on-surface"
            >
              <HiMiniBars3 className="h-5 w-5" />
            </button>
            <BrandLogo compact />
            <span className="truncate font-display text-[16px] font-semibold">
              {restaurant?.name ?? 'Partner Hub'}
            </span>
          </div>
          <Badge variant={restaurant?.is_open ? 'success' : 'error'}>
            {restaurant?.is_open ? 'Open' : 'Closed'}
          </Badge>
        </header>

        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          {/* TAB 1: LIVE ORDERS */}
          {activeTab === 'orders' && (
            <div className="space-y-6 animate-fade-up">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-primary">
                    <TbReceipt className="h-3.5 w-3.5" />
                    Tenant-Isolated Live Feed
                  </span>
                  <h1 className="mt-1 font-display text-3xl font-semibold tracking-tight text-on-surface">
                    Live Orders
                  </h1>
                </div>
                <Button variant="secondary" size="sm" onClick={() => void loadOrders()}>
                  <TbRefresh className="h-3.5 w-3.5" />
                  Refresh Orders
                </Button>
              </div>

              {/* KPI Strip */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-2xl border border-border-subtle bg-surface-elevated p-4 shadow-[var(--shadow-card)]">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-on-surface-muted">
                    Active Orders
                  </p>
                  <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-on-surface">
                    {activeOrderCount}
                  </p>
                </div>
                <div className="rounded-2xl border border-border-subtle bg-surface-elevated p-4 shadow-[var(--shadow-card)]">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-on-surface-muted">
                    Total Revenue
                  </p>
                  <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-on-surface">
                    {formatINR(totalRevenue)}
                  </p>
                </div>
                <div className="rounded-2xl border border-border-subtle bg-surface-elevated p-4 shadow-[var(--shadow-card)]">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-on-surface-muted">
                    Restaurant Rating
                  </p>
                  <p className="mt-1.5 flex items-center gap-1.5 font-mono text-2xl font-semibold tabular-nums text-on-surface">
                    <HiMiniStar className="h-5 w-5 text-warning" />
                    {restaurant?.rating ? restaurant.rating.toFixed(1) : '—'}
                  </p>
                </div>
                <div className="rounded-2xl border border-border-subtle bg-surface-elevated p-4 shadow-[var(--shadow-card)]">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-on-surface-muted">
                    Low-Stock / POs
                  </p>
                  <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-primary">
                    {lowStockCount} / {pendingPoCount}
                  </p>
                </div>
              </div>

              {loadingOrders ? (
                <div className="space-y-3">
                  {[1, 2, 3].map((k) => (
                    <div
                      key={k}
                      className="h-28 animate-pulse rounded-2xl border border-border-subtle bg-surface-elevated"
                    />
                  ))}
                </div>
              ) : orders.length === 0 ? (
                <div className="rounded-2xl border border-border-subtle bg-surface-elevated p-10 text-center shadow-[var(--shadow-card)]">
                  <TbReceipt className="mx-auto h-8 w-8 text-on-surface-muted" />
                  <h2 className="mt-3 font-display text-xl font-semibold text-on-surface">
                    No orders yet for this kitchen
                  </h2>
                  <p className="mt-1 text-[13px] text-on-surface-muted">
                    Orders placed by customers for {restaurant?.name ?? 'your restaurant'} appear
                    here automatically.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  {orders.map((order) => (
                    <article
                      key={order.order_id}
                      className="rounded-2xl border border-border-subtle bg-surface-elevated p-5 shadow-[var(--shadow-card)]"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="font-mono text-[13px] font-semibold text-on-surface">
                            {order.order_id}
                          </p>
                          <p className="mt-0.5 text-[11px] text-on-surface-muted">
                            {formatTimeShort(order.created_at)} ·{' '}
                            {formatRelativeTime(order.created_at)}
                          </p>
                        </div>
                        <Badge variant={getOrderStatusVariant(order.status)}>
                          {formatOrderStatus(order.status)}
                        </Badge>
                      </div>

                      <ul className="mt-3 divide-y divide-border-subtle/70 border-y border-border-subtle/70 text-[13px]">
                        {order.items.map((it) => (
                          <li
                            key={`${order.order_id}-${it.dish_id}`}
                            className="flex items-center justify-between gap-2 py-1.5"
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <FoodThumb
                                src={it.image_url}
                                alt={it.dish_name}
                                kind="dish"
                                cuisine={restaurant?.cuisine}
                                className="h-8 w-8 shrink-0 rounded-lg object-cover border border-border-subtle"
                              />
                              <span className="truncate">
                                <span className="font-mono text-[12px] font-semibold text-on-surface-muted">
                                  {it.quantity}×
                                </span>{' '}
                                {it.dish_name}
                              </span>
                            </div>
                            <span className="shrink-0 font-mono text-[12px] tabular-nums text-on-surface-muted">
                              {formatINR(it.line_total)}
                            </span>
                          </li>
                        ))}
                      </ul>

                      <div className="mt-3 flex items-center justify-between text-[12px]">
                        <span className="truncate pr-3 text-on-surface-muted">
                          {order.delivery_address}
                        </span>
                        <span className="shrink-0 font-mono text-[14px] font-semibold tabular-nums text-on-surface">
                          {formatINR(order.total_amount)}
                        </span>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TAB 2: AI OPS CO-PILOT (HITL) */}
          {activeTab === 'copilot' && (
            <div className="flex h-[calc(100vh-8rem)] flex-col animate-fade-up lg:h-[calc(100vh-4rem)]">
              <div className="flex flex-wrap items-end justify-between gap-3 pb-4">
                <div>
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-primary">
                    <HiMiniSparkles className="h-3.5 w-3.5" />
                    Isolated /partner/mcp · Persistent DB Chats · HITL Safety
                  </span>
                  <h1 className="mt-1 font-display text-3xl font-semibold tracking-tight text-on-surface">
                    AI Ops Co-Pilot
                  </h1>
                  <p className="mt-0.5 truncate text-[12px] text-on-surface-muted max-w-md">
                    {copilotSessionTitle}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      void loadCopilotSessions(false)
                      setCopilotChatsOpen(true)
                    }}
                  >
                    <HiMiniChatBubbleLeftRight className="h-4 w-4 text-primary" />
                    Chats ({copilotSessions.length})
                  </Button>
                  <Button variant="secondary" size="sm" onClick={handleNewCopilotChat}>
                    <HiMiniPlus className="h-4 w-4" />
                    New Chat
                  </Button>
                  <Badge variant="oat">
                    {pendingPoCount} PO(s) awaiting approval
                  </Badge>
                </div>
              </div>

              <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-border-subtle bg-surface-elevated shadow-[var(--shadow-card)]">
                {/* Message Thread */}
                <div className="flex-1 space-y-4 overflow-y-auto p-5 scrollbar-thin">
                  {copilotMessages.length === 0 ? (
                    <div className="flex h-full flex-col items-center justify-center py-8 text-center">
                      <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-surface-tint text-primary">
                        <HiMiniSparkles className="h-6 w-6" />
                      </span>
                      <h2 className="mt-4 font-display text-xl font-semibold text-on-surface">
                        Your Kitchen Operations Analyst
                      </h2>
                      <p className="mt-1.5 max-w-md text-[13px] text-on-surface-muted">
                        Inspect low-stock ingredients, analyze negative dish reviews, or draft
                        supplier purchase orders. Every PO requires your explicit approval before
                        stock is updated.
                      </p>
                      <div className="mt-5 flex flex-wrap justify-center gap-2">
                        {COPILOT_QUICK_PROMPTS.map((prompt) => (
                          <Chip
                            key={prompt}
                            tone="primary"
                            onClick={() => void sendCopilotMessage(prompt)}
                          >
                            {prompt}
                          </Chip>
                        ))}
                      </div>
                    </div>
                  ) : (
                    copilotMessages.map((msg) => {
                      const isUser = msg.role === 'user'
                      const traceOpen = Boolean(expandedTraceIds[msg.id])
                      return (
                        <div
                          key={msg.id}
                          className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
                        >
                          <div
                            className={`max-w-[88%] rounded-2xl px-4 py-3 text-[13.5px] leading-relaxed ${
                              isUser
                                ? 'bg-primary text-on-primary shadow-xs whitespace-pre-wrap'
                                : 'border border-border-subtle bg-surface text-on-surface'
                            }`}
                          >
                            {isUser ? (
                              msg.content
                            ) : (
                              <div className="prose prose-sm max-w-none text-[13.5px] leading-relaxed text-on-surface [&_p]:my-1.5 [&_ul]:my-1.5 [&_ol]:my-1.5 [&_li]:my-0.5 [&_strong]:font-semibold [&_strong]:text-on-surface [&_code]:rounded [&_code]:bg-surface-oat [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[11.5px] [&_code]:text-on-surface [&_table]:w-full [&_table]:border-collapse [&_th]:border-b [&_th]:border-border-strong [&_th]:py-1 [&_th]:text-left [&_td]:border-b [&_td]:border-border-subtle [&_td]:py-1">
                                <ReactMarkdown remarkPlugins={[remarkGfm]}>
                                  {msg.content}
                                </ReactMarkdown>
                              </div>
                            )}
                          </div>

                          {/* Token usage & Tool Trace Pills */}
                          {!isUser && (msg.tool_calls?.length || msg.token_usage?.total_tokens) ? (
                            <div className="mt-2 flex flex-wrap items-center gap-2 max-w-[88%]">
                              {msg.tool_calls && msg.tool_calls.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedTraceIds((prev) => ({
                                      ...prev,
                                      [msg.id]: !prev[msg.id],
                                    }))
                                  }
                                  className="inline-flex items-center gap-1.5 rounded-full border border-border-subtle bg-surface-oat/80 px-2.5 py-1 font-mono text-[11px] font-medium text-on-surface-muted hover:text-on-surface"
                                >
                                  <HiMiniWrenchScrewdriver className="h-3.5 w-3.5 text-primary" />
                                  {msg.tool_calls.length} MCP tool call(s)
                                  {msg.latency_ms ? ` · ${Math.round(msg.latency_ms)}ms` : ''}
                                  {traceOpen ? (
                                    <HiMiniChevronUp className="h-3.5 w-3.5" />
                                  ) : (
                                    <HiMiniChevronDown className="h-3.5 w-3.5" />
                                  )}
                                </button>
                              )}
                              {msg.token_usage && msg.token_usage.total_tokens ? (
                                <span className="rounded-full border border-border-subtle bg-surface-elevated px-2 py-0.5 font-mono text-[10px] text-on-surface-muted tabular-nums">
                                  {msg.token_usage.total_tokens} tok
                                </span>
                              ) : null}
                            </div>
                          ) : null}

                          {!isUser && msg.tool_calls && msg.tool_calls.length > 0 && traceOpen && (
                            <div className="mt-2 w-full max-w-[88%] space-y-1.5 rounded-xl border border-border-subtle bg-surface-elevated p-3">
                              {msg.tool_calls.map((tc, i) => (
                                <div
                                  key={`${msg.id}-tc-${i}`}
                                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-surface-oat/50 px-2.5 py-1.5 font-mono text-[11px]"
                                >
                                  <span className="font-semibold text-on-surface">{tc.tool}</span>
                                  <span
                                    className={
                                      tc.ok === false ? 'text-error' : 'text-on-success-container'
                                    }
                                  >
                                    {tc.ok === false ? tc.error_code ?? 'error' : 'ok'}
                                    {tc.latency_ms != null ? ` · ${Math.round(tc.latency_ms)}ms` : ''}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}

                          {/* Inline LangGraph HITL Delete-Dish Confirmation Cards */}
                          {!isUser && msg.pending_actions && msg.pending_actions.length > 0 && (
                            <div className="mt-2.5 w-full max-w-md space-y-2.5">
                              {msg.pending_actions.map((rawAction) => {
                                const act = actionDecisionsMap[rawAction.action_id] ?? rawAction
                                const pending = act.status === 'PENDING_APPROVAL'
                                return (
                                  <div
                                    key={act.action_id}
                                    className="rounded-2xl border border-error/30 bg-error-container/55 p-4 shadow-xs"
                                  >
                                    <div className="flex items-start justify-between gap-2">
                                      <div>
                                        <span className="text-[10px] font-semibold uppercase tracking-[0.1em] text-error">
                                          LangGraph HITL Confirmation Required
                                        </span>
                                        <h3 className="mt-0.5 font-display text-base font-semibold text-on-surface">
                                          {act.summary}
                                        </h3>
                                        <p className="font-mono text-[11px] text-on-surface-muted">
                                          {act.action_id} · {act.action_type}
                                        </p>
                                      </div>
                                      <Badge
                                        variant={
                                          act.status === 'CONFIRMED'
                                            ? 'error'
                                            : act.status === 'CANCELLED'
                                              ? 'oat'
                                              : 'warning'
                                        }
                                      >
                                        {act.status.replace(/_/g, ' ')}
                                      </Badge>
                                    </div>
                                    {pending && (
                                      <div className="mt-3 flex items-center gap-2">
                                        <Button
                                          variant="danger"
                                          size="sm"
                                          loading={decidingActionId === act.action_id}
                                          onClick={() =>
                                            void handlePendingActionDecision(act.action_id, 'confirm')
                                          }
                                          className="flex-1"
                                        >
                                          <HiMiniTrash className="h-3.5 w-3.5" />
                                          Confirm Delete
                                        </Button>
                                        <Button
                                          variant="secondary"
                                          size="sm"
                                          loading={decidingActionId === act.action_id}
                                          onClick={() =>
                                            void handlePendingActionDecision(act.action_id, 'cancel')
                                          }
                                          className="flex-1"
                                        >
                                          Cancel
                                        </Button>
                                      </div>
                                    )}
                                  </div>
                                )
                              })}
                            </div>
                          )}

                          {/* Inline HITL Purchase Order Approval Cards */}
                          {!isUser && msg.drafted_pos && msg.drafted_pos.length > 0 && (
                            <div className="mt-2.5 w-full max-w-md space-y-2.5">
                              {msg.drafted_pos.map((rawPo) => {
                                const po = poDecisionsMap[rawPo.id] ?? rawPo
                                const isPending = po.status === 'PENDING_APPROVAL'
                                return (
                                  <div
                                    key={po.id}
                                    className="rounded-2xl border border-warning/35 bg-warning-container/60 p-4 shadow-xs"
                                  >
                                    <div className="flex items-start justify-between gap-2">
                                      <div>
                                        <span className="text-[10px] font-semibold uppercase tracking-[0.1em] text-on-warning-container">
                                          HITL Approval Required
                                        </span>
                                        <h3 className="mt-0.5 font-display text-base font-semibold text-on-surface">
                                          {po.ingredient_name ?? `Item #${po.inventory_item_id}`}
                                        </h3>
                                        <p className="font-mono text-[11px] text-on-surface-muted">
                                          {po.id} · {po.supplier_name ?? 'Assigned Supplier'}
                                        </p>
                                      </div>
                                      <Badge variant={PO_STATUS_VARIANT[po.status]}>
                                        {po.status.replace(/_/g, ' ')}
                                      </Badge>
                                    </div>

                                    <div className="mt-3 grid grid-cols-2 gap-2 rounded-xl bg-surface-elevated/80 p-2.5 font-mono text-[12px]">
                                      <div>
                                        <p className="text-[10px] text-on-surface-muted">Quantity</p>
                                        <p className="font-semibold tabular-nums text-on-surface">
                                          {po.quantity} {po.unit ?? ''}
                                        </p>
                                      </div>
                                      <div>
                                        <p className="text-[10px] text-on-surface-muted">
                                          Total Cost
                                        </p>
                                        <p className="font-semibold tabular-nums text-on-surface">
                                          {formatINR(po.total_cost)}
                                        </p>
                                      </div>
                                    </div>

                                    {po.notes && (
                                      <p className="mt-2 text-[11px] text-on-surface-muted">
                                        {po.notes}
                                      </p>
                                    )}

                                    {isPending && (
                                      <div className="mt-3 flex items-center gap-2">
                                        <Button
                                          variant="success"
                                          size="sm"
                                          loading={decidingPoId === po.id}
                                          onClick={() => void handlePoDecision(po.id, 'approve', true)}
                                          className="flex-1"
                                        >
                                          <HiMiniCheckCircle className="h-4 w-4" />
                                          Approve PO
                                        </Button>
                                        <Button
                                          variant="danger"
                                          size="sm"
                                          loading={decidingPoId === po.id}
                                          onClick={() => void handlePoDecision(po.id, 'reject', true)}
                                          className="flex-1"
                                        >
                                          <HiMiniXCircle className="h-4 w-4" />
                                          Reject
                                        </Button>
                                      </div>
                                    )}
                                  </div>
                                )
                              })}
                            </div>
                          )}
                        </div>
                      )
                    })
                  )}
                  {copilotBusy && (
                    <div className="inline-flex items-center gap-2 rounded-2xl border border-border-subtle bg-surface px-4 py-2.5 text-[12px] text-on-surface-muted">
                      <HiMiniSparkles className="h-4 w-4 animate-pulse text-primary" />
                      Querying /partner/mcp tools…
                    </div>
                  )}
                  <div ref={copilotEndRef} />
                </div>

                {/* Quick Chips & Composer */}
                <div className="border-t border-border-subtle bg-surface-oat/40 p-3.5">
                  {copilotMessages.length > 0 && (
                    <div className="mb-2.5 flex flex-wrap gap-1.5">
                      {COPILOT_QUICK_PROMPTS.map((prompt) => (
                        <Chip
                          key={prompt}
                          disabled={copilotBusy}
                          onClick={() => void sendCopilotMessage(prompt)}
                        >
                          {prompt}
                        </Chip>
                      ))}
                    </div>
                  )}
                  <form
                    onSubmit={(e) => {
                      e.preventDefault()
                      void sendCopilotMessage(copilotInput)
                    }}
                    className="flex items-center gap-2"
                  >
                    <input
                      type="text"
                      value={copilotInput}
                      onChange={(e) => setCopilotInput(e.target.value)}
                      placeholder="Ask about stock levels, negative reviews, or draft a restock PO…"
                      disabled={copilotBusy}
                      className="h-11 flex-1 rounded-xl border border-border-subtle bg-surface-elevated px-4 text-[13px] text-on-surface placeholder:text-on-surface-muted/70 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                    />
                    <Button
                      type="submit"
                      size="lg"
                      loading={copilotBusy}
                      disabled={!copilotInput.trim()}
                    >
                      <HiMiniPaperAirplane className="h-4 w-4" />
                      Send
                    </Button>
                  </form>
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: KITCHEN INVENTORY & POs */}
          {activeTab === 'inventory' && (
            <div className="space-y-7 animate-fade-up">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-primary">
                    <TbBuildingWarehouse className="h-3.5 w-3.5" />
                    Supply Chain &amp; Approvals
                  </span>
                  <h1 className="mt-1 font-display text-3xl font-semibold tracking-tight text-on-surface">
                    Kitchen Inventory &amp; POs
                  </h1>
                </div>
                <Button variant="secondary" size="sm" onClick={() => void loadInventoryBundle()}>
                  <TbRefresh className="h-3.5 w-3.5" />
                  Refresh
                </Button>
              </div>

              {/* Inventory Table */}
              <section className="overflow-hidden rounded-2xl border border-border-subtle bg-surface-elevated shadow-[var(--shadow-card)]">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle px-5 py-4">
                  <h2 className="font-display text-lg font-semibold text-on-surface">
                    Ingredient Stock Levels
                  </h2>
                  <Badge variant={lowStockCount > 0 ? 'error' : 'success'}>
                    {lowStockCount} Low Stock
                  </Badge>
                </div>

                {loadingInventory && inventory.length === 0 ? (
                  <div className="p-6 text-[13px] text-on-surface-muted">Loading inventory…</div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[680px] text-left text-[13px]">
                      <thead className="border-b border-border-subtle bg-surface-oat/50 text-[11px] font-semibold uppercase tracking-[0.06em] text-on-surface-muted">
                        <tr>
                          <th className="px-5 py-3">Ingredient</th>
                          <th className="px-4 py-3">Stock</th>
                          <th className="px-4 py-3">Reorder Pt.</th>
                          <th className="px-4 py-3">Unit Cost</th>
                          <th className="px-4 py-3">Supplier</th>
                          <th className="px-5 py-3 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border-subtle/70">
                        {inventory.map((item) => {
                          const isEditingRow = editingItem?.id === item.id
                          const isDraftingRow = draftPoItem?.id === item.id
                          return (
                            <React.Fragment key={item.id}>
                              <tr
                                className={
                                  isEditingRow || isDraftingRow
                                    ? 'bg-surface-tint/45'
                                    : item.is_low_stock
                                      ? 'bg-error-container/25'
                                      : ''
                                }
                              >
                                <td className="px-5 py-3">
                                  <div className="flex items-center gap-2">
                                    <span className="font-semibold text-on-surface">
                                      {item.ingredient_name}
                                    </span>
                                    {item.is_low_stock && (
                                      <Badge variant="error">
                                        <HiMiniExclamationTriangle className="h-3 w-3" />
                                        Low
                                      </Badge>
                                    )}
                                  </div>
                                  <p className="font-mono text-[10px] text-on-surface-muted">
                                    {item.sku}
                                  </p>
                                </td>
                                <td className="px-4 py-3 font-mono tabular-nums text-on-surface">
                                  {item.current_stock} {item.unit}
                                </td>
                                <td className="px-4 py-3 font-mono tabular-nums text-on-surface-muted">
                                  {item.reorder_point} {item.unit}
                                </td>
                                <td className="px-4 py-3 font-mono tabular-nums text-on-surface-muted">
                                  {formatINR(item.unit_cost)}
                                </td>
                                <td className="px-4 py-3 text-on-surface-muted">
                                  {item.supplier_name ?? '—'}
                                </td>
                                <td className="px-5 py-3">
                                  <div className="flex justify-end gap-1.5">
                                    <Button
                                      variant={isEditingRow ? 'ghost' : 'secondary'}
                                      size="sm"
                                      onClick={() => {
                                        if (isEditingRow) {
                                          setEditingItem(null)
                                          return
                                        }
                                        setDraftPoItem(null)
                                        setEditingItem(item)
                                        setEditStockVal(String(item.current_stock))
                                        setEditReorderVal(String(item.reorder_point))
                                      }}
                                    >
                                      {isEditingRow ? 'Close' : 'Adjust'}
                                    </Button>
                                    <Button
                                      variant={isDraftingRow ? 'secondary' : 'primary'}
                                      size="sm"
                                      onClick={() => {
                                        if (isDraftingRow) {
                                          setDraftPoItem(null)
                                          return
                                        }
                                        setEditingItem(null)
                                        setDraftPoItem(item)
                                        const suggested = Math.max(
                                          5,
                                          Math.ceil(item.reorder_point * 2 - item.current_stock),
                                        )
                                        setDraftPoQty(String(suggested))
                                        setDraftPoNotes(`Restock for ${item.ingredient_name}`)
                                      }}
                                    >
                                      {isDraftingRow ? 'Close' : 'Draft Restock PO'}
                                    </Button>
                                  </div>
                                </td>
                              </tr>

                              {isEditingRow && (
                                <tr className="bg-surface-oat/65">
                                  <td colSpan={6} className="px-5 py-3.5">
                                    <form
                                      onSubmit={handleSaveStockEdit}
                                      className="flex flex-wrap items-end gap-3"
                                    >
                                      <div className="min-w-[160px] flex-1">
                                        <p className="text-[12px] font-semibold text-on-surface">
                                          Edit Stock — {item.ingredient_name}
                                        </p>
                                        <p className="font-mono text-[10px] text-on-surface-muted">
                                          Updates apply directly to this SKU ({item.sku})
                                        </p>
                                      </div>
                                      <div>
                                        <label
                                          htmlFor={`adj-stock-${item.id}`}
                                          className="mb-1 block text-[10px] font-semibold uppercase text-on-surface-muted"
                                        >
                                          Current ({item.unit})
                                        </label>
                                        <input
                                          id={`adj-stock-${item.id}`}
                                          type="number"
                                          step="0.5"
                                          min="0"
                                          autoFocus
                                          value={editStockVal}
                                          onChange={(e) => setEditStockVal(e.target.value)}
                                          className="h-9 w-28 rounded-xl border border-border-strong bg-surface-elevated px-3 font-mono text-[13px] tabular-nums focus:border-primary focus:outline-none"
                                        />
                                      </div>
                                      <div>
                                        <label
                                          htmlFor={`adj-reorder-${item.id}`}
                                          className="mb-1 block text-[10px] font-semibold uppercase text-on-surface-muted"
                                        >
                                          Reorder Pt ({item.unit})
                                        </label>
                                        <input
                                          id={`adj-reorder-${item.id}`}
                                          type="number"
                                          step="0.5"
                                          min="0"
                                          value={editReorderVal}
                                          onChange={(e) => setEditReorderVal(e.target.value)}
                                          className="h-9 w-28 rounded-xl border border-border-strong bg-surface-elevated px-3 font-mono text-[13px] tabular-nums focus:border-primary focus:outline-none"
                                        />
                                      </div>
                                      <Button type="submit" size="sm" loading={savingStock}>
                                        Save
                                      </Button>
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        onClick={() => setEditingItem(null)}
                                      >
                                        Cancel
                                      </Button>
                                    </form>
                                  </td>
                                </tr>
                              )}

                              {isDraftingRow && (
                                <tr className="bg-warning-container/60">
                                  <td colSpan={6} className="px-5 py-3.5">
                                    <form
                                      onSubmit={handleCreateDraftPo}
                                      className="flex flex-wrap items-end gap-3"
                                    >
                                      <div className="min-w-[160px] flex-1">
                                        <p className="text-[12px] font-semibold text-on-surface">
                                          Draft Restock PO — {item.ingredient_name}
                                        </p>
                                        <p className="font-mono text-[11px] text-on-surface-muted">
                                          Unit cost {formatINR(item.unit_cost)} / {item.unit}
                                        </p>
                                      </div>
                                      <div>
                                        <label
                                          htmlFor={`po-qty-${item.id}`}
                                          className="mb-1 block text-[10px] font-semibold uppercase text-on-surface-muted"
                                        >
                                          Qty ({item.unit})
                                        </label>
                                        <input
                                          id={`po-qty-${item.id}`}
                                          type="number"
                                          step="0.5"
                                          min="0.5"
                                          autoFocus
                                          value={draftPoQty}
                                          onChange={(e) => setDraftPoQty(e.target.value)}
                                          className="h-9 w-24 rounded-xl border border-border-strong bg-surface-elevated px-3 font-mono text-[13px] tabular-nums focus:border-primary focus:outline-none"
                                        />
                                      </div>
                                      <div className="flex-1 min-w-[160px]">
                                        <label
                                          htmlFor={`po-notes-${item.id}`}
                                          className="mb-1 block text-[10px] font-semibold uppercase text-on-surface-muted"
                                        >
                                          Notes
                                        </label>
                                        <input
                                          id={`po-notes-${item.id}`}
                                          type="text"
                                          value={draftPoNotes}
                                          onChange={(e) => setDraftPoNotes(e.target.value)}
                                          className="h-9 w-full rounded-xl border border-border-strong bg-surface-elevated px-3 text-[13px] focus:border-primary focus:outline-none"
                                        />
                                      </div>
                                      <Button type="submit" size="sm" loading={creatingPo}>
                                        Create Pending PO
                                      </Button>
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        onClick={() => setDraftPoItem(null)}
                                      >
                                        Cancel
                                      </Button>
                                    </form>
                                  </td>
                                </tr>
                              )}
                            </React.Fragment>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              {/* Purchase Orders Table */}
              <section className="overflow-hidden rounded-2xl border border-border-subtle bg-surface-elevated shadow-[var(--shadow-card)]">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle px-5 py-4">
                  <h2 className="font-display text-lg font-semibold text-on-surface">
                    Purchase Orders
                  </h2>
                  <Badge variant={pendingPoCount > 0 ? 'warning' : 'oat'}>
                    {pendingPoCount} Pending Approval
                  </Badge>
                </div>

                {purchaseOrders.length === 0 ? (
                  <p className="p-6 text-[13px] text-on-surface-muted">
                    No purchase orders yet. Draft one from any ingredient above or ask the AI Ops
                    Co-Pilot.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[700px] text-left text-[13px]">
                      <thead className="border-b border-border-subtle bg-surface-oat/50 text-[11px] font-semibold uppercase tracking-[0.06em] text-on-surface-muted">
                        <tr>
                          <th className="px-5 py-3">PO ID</th>
                          <th className="px-4 py-3">Ingredient</th>
                          <th className="px-4 py-3">Quantity</th>
                          <th className="px-4 py-3">Total Cost</th>
                          <th className="px-4 py-3">Status</th>
                          <th className="px-5 py-3 text-right">HITL Decision</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border-subtle/70">
                        {purchaseOrders.map((po) => (
                          <tr key={po.id}>
                            <td className="px-5 py-3">
                              <p className="font-mono text-[12px] font-semibold text-on-surface">
                                {po.id}
                              </p>
                              <p className="text-[10px] text-on-surface-muted">
                                by {po.created_by === 'ai_copilot' ? 'AI Co-Pilot' : 'Partner'}
                              </p>
                            </td>
                            <td className="px-4 py-3">
                              <p className="font-semibold text-on-surface">
                                {po.ingredient_name ?? `Item #${po.inventory_item_id}`}
                              </p>
                              <p className="text-[11px] text-on-surface-muted">
                                {po.supplier_name ?? '—'}
                              </p>
                            </td>
                            <td className="px-4 py-3 font-mono tabular-nums text-on-surface">
                              {po.quantity} {po.unit ?? ''}
                            </td>
                            <td className="px-4 py-3 font-mono font-semibold tabular-nums text-on-surface">
                              {formatINR(po.total_cost)}
                            </td>
                            <td className="px-4 py-3">
                              <Badge variant={PO_STATUS_VARIANT[po.status]}>
                                {po.status.replace(/_/g, ' ')}
                              </Badge>
                            </td>
                            <td className="px-5 py-3">
                              {po.status === 'PENDING_APPROVAL' ? (
                                <div className="flex justify-end gap-1.5">
                                  <Button
                                    variant="success"
                                    size="sm"
                                    loading={decidingPoId === po.id}
                                    onClick={() => void handlePoDecision(po.id, 'approve', false)}
                                  >
                                    Approve
                                  </Button>
                                  <Button
                                    variant="danger"
                                    size="sm"
                                    loading={decidingPoId === po.id}
                                    onClick={() => void handlePoDecision(po.id, 'reject', false)}
                                  >
                                    Reject
                                  </Button>
                                </div>
                              ) : (
                                <span className="block text-right text-[11px] text-on-surface-muted">
                                  {formatRelativeTime(po.updated_at)}
                                </span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              {/* Suppliers Directory */}
              <section className="rounded-2xl border border-border-subtle bg-surface-elevated p-5 shadow-[var(--shadow-card)]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <TbTruckDelivery className="h-5 w-5 text-primary" />
                    <h2 className="font-display text-lg font-semibold text-on-surface">
                      Verified Suppliers ({suppliers.length})
                    </h2>
                  </div>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => setShowAddSupplier((v) => !v)}
                  >
                    <HiMiniPlus className="h-4 w-4" />
                    Add Supplier
                  </Button>
                </div>

                {showAddSupplier && (
                  <form
                    onSubmit={handleAddSupplier}
                    className="mt-4 grid grid-cols-1 gap-3 rounded-xl border border-border-subtle bg-surface-oat/50 p-4 sm:grid-cols-2 lg:grid-cols-3"
                  >
                    <input
                      type="text"
                      required
                      value={supName}
                      onChange={(e) => setSupName(e.target.value)}
                      placeholder="Supplier name"
                      className="h-9 rounded-xl border border-border-subtle bg-surface-elevated px-3 text-[13px]"
                    />
                    <input
                      type="email"
                      required
                      value={supEmail}
                      onChange={(e) => setSupEmail(e.target.value)}
                      placeholder="orders@supplier.in"
                      className="h-9 rounded-xl border border-border-subtle bg-surface-elevated px-3 text-[13px]"
                    />
                    <input
                      type="text"
                      value={supPhone}
                      onChange={(e) => setSupPhone(e.target.value)}
                      placeholder="Phone (optional)"
                      className="h-9 rounded-xl border border-border-subtle bg-surface-elevated px-3 text-[13px]"
                    />
                    <input
                      type="number"
                      min={0}
                      max={60}
                      value={supLeadDays}
                      onChange={(e) => setSupLeadDays(e.target.value)}
                      placeholder="Lead time (days)"
                      className="h-9 rounded-xl border border-border-subtle bg-surface-elevated px-3 font-mono text-[13px]"
                    />
                    <input
                      type="text"
                      value={supCategories}
                      onChange={(e) => setSupCategories(e.target.value)}
                      placeholder="Categories (spices, dairy)"
                      className="h-9 rounded-xl border border-border-subtle bg-surface-elevated px-3 text-[13px]"
                    />
                    <div className="flex items-center gap-2">
                      <Button type="submit" size="sm" loading={savingSupplier} className="flex-1">
                        Save Supplier
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setShowAddSupplier(false)}
                      >
                        Cancel
                      </Button>
                    </div>
                  </form>
                )}

                <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {suppliers.map((sup) => (
                    <div
                      key={sup.id}
                      className="rounded-xl border border-border-subtle bg-surface p-3.5"
                    >
                      <p className="font-semibold text-on-surface">{sup.name}</p>
                      <p className="mt-0.5 truncate text-[12px] text-on-surface-muted">
                        {sup.contact_email}
                      </p>
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        <Badge variant="oat" mono>
                          {sup.lead_time_days}d lead
                        </Badge>
                        {sup.categories.map((cat) => (
                          <Badge key={cat} variant="default">
                            {cat}
                          </Badge>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            </div>
          )}

          {/* TAB 4: DISH REVIEWS & SENTIMENT */}
          {activeTab === 'reviews' && (
            <div className="space-y-6 animate-fade-up">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-primary">
                    <HiMiniStar className="h-3.5 w-3.5" />
                    Deterministic Sentiment Analytics
                  </span>
                  <h1 className="mt-1 font-display text-3xl font-semibold tracking-tight text-on-surface">
                    Dish Reviews &amp; Sentiment
                  </h1>
                </div>
                <Button variant="secondary" size="sm" onClick={() => void loadReviews()}>
                  <TbRefresh className="h-3.5 w-3.5" />
                  Refresh
                </Button>
              </div>

              {loadingReviews && !reviewsSummary ? (
                <div className="h-48 animate-pulse rounded-2xl border border-border-subtle bg-surface-elevated" />
              ) : reviewsSummary ? (
                <>
                  {/* 3 KPI Cards */}
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                    <div className="rounded-2xl border border-border-subtle bg-surface-elevated p-5 shadow-[var(--shadow-card)]">
                      <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-on-surface-muted">
                        Avg Rating
                      </p>
                      <p className="mt-2 flex items-center gap-2 font-mono text-3xl font-semibold tabular-nums text-on-surface">
                        <HiMiniStar className="h-6 w-6 text-warning" />
                        {reviewsSummary.avg_rating.toFixed(2)}
                      </p>
                    </div>
                    <div className="rounded-2xl border border-border-subtle bg-surface-elevated p-5 shadow-[var(--shadow-card)]">
                      <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-on-surface-muted">
                        Sentiment Score
                      </p>
                      <p
                        className={`mt-2 font-mono text-3xl font-semibold tabular-nums ${
                          reviewsSummary.avg_sentiment_score >= 0
                            ? 'text-success'
                            : 'text-error'
                        }`}
                      >
                        {reviewsSummary.avg_sentiment_score >= 0 ? '+' : ''}
                        {reviewsSummary.avg_sentiment_score.toFixed(2)}
                      </p>
                    </div>
                    <div className="rounded-2xl border border-border-subtle bg-surface-elevated p-5 shadow-[var(--shadow-card)]">
                      <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-on-surface-muted">
                        Total Reviews
                      </p>
                      <p className="mt-2 font-mono text-3xl font-semibold tabular-nums text-on-surface">
                        {reviewsSummary.total_reviews}
                      </p>
                    </div>
                  </div>

                  {/* Proportional Sentiment Bar */}
                  <section className="rounded-2xl border border-border-subtle bg-surface-elevated p-5 shadow-[var(--shadow-card)]">
                    <h2 className="font-display text-lg font-semibold text-on-surface">
                      Sentiment Breakdown
                    </h2>
                    {(() => {
                      const pos = reviewsSummary.sentiment_breakdown.positive || 0
                      const neu = reviewsSummary.sentiment_breakdown.neutral || 0
                      const neg = reviewsSummary.sentiment_breakdown.negative || 0
                      const total = Math.max(1, pos + neu + neg)
                      const posPct = (pos / total) * 100
                      const neuPct = (neu / total) * 100
                      const negPct = (neg / total) * 100
                      return (
                        <>
                          <div className="mt-4 flex h-4 w-full overflow-hidden rounded-full bg-surface-oat">
                            {pos > 0 && (
                              <div className="bg-success transition-all" style={{ width: `${posPct}%` }} />
                            )}
                            {neu > 0 && (
                              <div className="bg-warning transition-all" style={{ width: `${neuPct}%` }} />
                            )}
                            {neg > 0 && (
                              <div className="bg-error transition-all" style={{ width: `${negPct}%` }} />
                            )}
                          </div>
                          <div className="mt-3 flex flex-wrap gap-4 text-[12px] font-medium">
                            <span className="inline-flex items-center gap-1.5 text-on-surface">
                              <span className="h-2.5 w-2.5 rounded-full bg-success" />
                              Positive:{' '}
                              <span className="font-mono tabular-nums">
                                {pos} ({Math.round(posPct)}%)
                              </span>
                            </span>
                            <span className="inline-flex items-center gap-1.5 text-on-surface">
                              <span className="h-2.5 w-2.5 rounded-full bg-warning" />
                              Neutral:{' '}
                              <span className="font-mono tabular-nums">
                                {neu} ({Math.round(neuPct)}%)
                              </span>
                            </span>
                            <span className="inline-flex items-center gap-1.5 text-on-surface">
                              <span className="h-2.5 w-2.5 rounded-full bg-error" />
                              Negative:{' '}
                              <span className="font-mono tabular-nums">
                                {neg} ({Math.round(negPct)}%)
                              </span>
                            </span>
                          </div>
                        </>
                      )
                    })()}
                  </section>

                  <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                    {/* Top Praised Dishes */}
                    <section className="rounded-2xl border border-border-subtle bg-surface-elevated p-5 shadow-[var(--shadow-card)]">
                      <h2 className="font-display text-lg font-semibold text-on-surface">
                        Top Praised Dishes
                      </h2>
                      {reviewsSummary.top_praised_dishes.length === 0 ? (
                        <p className="mt-3 text-[13px] text-on-surface-muted">
                          No positive dish highlights recorded yet.
                        </p>
                      ) : (
                        <ul className="mt-3 divide-y divide-border-subtle/70">
                          {reviewsSummary.top_praised_dishes.map((dish) => (
                            <li
                              key={dish.dish_id}
                              className="flex items-center justify-between gap-3 py-2.5"
                            >
                              <div className="flex min-w-0 items-center gap-2.5">
                                <FoodThumb
                                  src={dish.image_url}
                                  alt={dish.dish_name}
                                  kind="dish"
                                  cuisine={restaurant?.cuisine}
                                  className="h-10 w-10 shrink-0 rounded-lg object-cover border border-border-subtle"
                                />
                                <div className="min-w-0">
                                  <p className="truncate font-semibold text-on-surface">
                                    {dish.dish_name}
                                  </p>
                                  <p className="font-mono text-[11px] text-on-surface-muted">
                                    {dish.total_reviews ?? dish.review_count ?? 0} review(s)
                                  </p>
                                </div>
                              </div>
                              <RatingBadge rating={dish.avg_rating} />
                            </li>
                          ))}
                        </ul>
                      )}
                    </section>

                    {/* Top Complained Topics */}
                    <section className="rounded-2xl border border-border-subtle bg-surface-elevated p-5 shadow-[var(--shadow-card)]">
                      <h2 className="font-display text-lg font-semibold text-on-surface">
                        Top Complained Topics
                      </h2>
                      {reviewsSummary.top_complained_topics.length === 0 ? (
                        <p className="mt-3 text-[13px] text-on-surface-muted">
                          No complaint clusters detected across recent reviews.
                        </p>
                      ) : (
                        <div className="mt-3 flex flex-wrap gap-2">
                          {reviewsSummary.top_complained_topics.map((topic) => (
                            <Badge key={topic.topic} variant="error" mono>
                              {topic.topic} · {topic.count}
                            </Badge>
                          ))}
                        </div>
                      )}
                    </section>
                  </div>

                  {/* Recent Negative Reviews Feed */}
                  <section className="rounded-2xl border border-border-subtle bg-surface-elevated p-5 shadow-[var(--shadow-card)]">
                    <h2 className="font-display text-lg font-semibold text-on-surface">
                      Recent Negative Reviews
                    </h2>
                    {reviewsSummary.recent_negative_reviews.length === 0 ? (
                      <p className="mt-3 text-[13px] text-on-surface-muted">
                        Clean slate — zero recent negative reviews!
                      </p>
                    ) : (
                      <div className="mt-3 space-y-3">
                        {reviewsSummary.recent_negative_reviews.map((rev) => (
                          <article
                            key={rev.id}
                            className="flex gap-3 rounded-xl border border-error/20 bg-error-container/35 p-4"
                          >
                            <FoodThumb
                              src={rev.dish_image_url}
                              alt={rev.dish_name}
                              kind="dish"
                              cuisine={restaurant?.cuisine}
                              className="h-12 w-12 shrink-0 rounded-lg object-cover border border-error/20"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div>
                                  <p className="font-semibold text-on-surface">{rev.dish_name}</p>
                                  <p className="text-[11px] text-on-surface-muted">
                                    by {rev.author_name} · {formatRelativeTime(rev.created_at)}
                                  </p>
                                </div>
                                <Badge variant="error" mono>
                                  {rev.rating}/5
                                </Badge>
                              </div>
                              {rev.comment && (
                                <p className="mt-2 text-[13px] text-on-surface">{rev.comment}</p>
                              )}
                              {rev.topics.length > 0 && (
                                <div className="mt-2 flex flex-wrap gap-1.5">
                                  {rev.topics.map((t) => (
                                    <Badge key={t} variant="oat">
                                      {t}
                                    </Badge>
                                  ))}
                                </div>
                              )}
                            </div>
                          </article>
                        ))}
                      </div>
                    )}
                  </section>
                </>
              ) : null}
            </div>
          )}

          {/* TAB 5: MENU AVAILABILITY & CATALOG TABLE */}
          {activeTab === 'menu' && (
            <PartnerMenuTable
              cuisine={restaurant?.cuisine}
              refreshKey={menuRefreshKey}
              onToast={showToast}
            />
          )}
        </main>
      </div>

      {/* Persistent Seller Chat History Drawer */}
      {copilotChatsOpen && (
        <div className="fixed inset-0 z-[75] flex justify-end">
          <button
            type="button"
            aria-label="Close chat history backdrop"
            onClick={() => setCopilotChatsOpen(false)}
            className="absolute inset-0 bg-on-surface/35 backdrop-blur-[1px]"
          />
          <aside className="relative z-10 flex h-full w-full max-w-sm flex-col border-l border-border-subtle bg-surface-elevated shadow-[var(--shadow-drawer)] animate-drawer-in">
            <div className="flex items-center justify-between border-b border-border-subtle bg-surface px-5 py-4">
              <div>
                <h2 className="font-headline text-[19px] font-semibold text-on-surface">
                  Ops Co-Pilot Chats
                </h2>
                <p className="text-[11.5px] text-on-surface-muted">
                  Saved in PostgreSQL · resume anytime
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCopilotChatsOpen(false)}
                aria-label="Close chats drawer"
                className="rounded-lg p-1.5 text-on-surface-muted hover:bg-surface-oat"
              >
                <HiMiniXMark className="h-5 w-5" />
              </button>
            </div>
            <div className="p-3 border-b border-border-subtle">
              <Button variant="primary" size="sm" className="w-full" onClick={handleNewCopilotChat}>
                <HiMiniPlus className="h-4 w-4" />
                Start New Ops Chat
              </Button>
            </div>
            <div className="flex-1 overflow-y-auto p-3 space-y-2 scrollbar-thin">
              {copilotSessions.length === 0 ? (
                <p className="py-10 text-center text-[13px] text-on-surface-muted">
                  No saved seller conversations yet.
                </p>
              ) : (
                copilotSessions.map((sess) => {
                  const active = sess.id === copilotSessionId
                  return (
                    <div
                      key={sess.id}
                      className={`group flex items-start justify-between gap-2 rounded-xl border p-3 transition-colors ${
                        active
                          ? 'border-primary/40 bg-surface-tint'
                          : 'border-border-subtle bg-surface hover:bg-surface-oat/50'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          void selectCopilotSession(sess.id, sess.title)
                          setCopilotChatsOpen(false)
                        }}
                        className="min-w-0 flex-1 text-left"
                      >
                        <p className="truncate text-[13px] font-semibold text-on-surface">
                          {sess.title}
                        </p>
                        <p className="mt-0.5 text-[11px] text-on-surface-muted">
                          {formatRelativeTime(sess.updated_at)}
                        </p>
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete chat ${sess.title}`}
                        onClick={() => void handleDeleteCopilotSession(sess.id)}
                        className="rounded-lg p-1 text-on-surface-muted hover:bg-error-container hover:text-error"
                      >
                        <HiMiniTrash className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )
                })
              )}
            </div>
          </aside>
        </div>
      )}

      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </div>
  )
}
