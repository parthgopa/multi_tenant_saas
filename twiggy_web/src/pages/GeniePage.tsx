import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  HiMiniArrowUp,
  HiMiniChatBubbleLeftRight,
  HiMiniMicrophone,
  HiMiniPlus,
  HiMiniSpeakerWave,
  HiMiniSpeakerXMark,
  HiMiniSparkles,
  HiMiniStop,
  HiMiniTrash,
  HiMiniUserGroup,
} from 'react-icons/hi2'
import { TbClock, TbCloudRain, TbLoader2, TbSun, TbTemperature, TbWand } from 'react-icons/tb'
import { CustomerShell } from '../components/layout/CustomerShell'
import { LiveOrderCard } from '../components/genie/LiveOrderCard'
import { OrderHistoryCards, type OrderHistoryCardData } from '../components/genie/OrderHistoryCards'
import { OrderPreviewCard } from '../components/genie/OrderPreviewCard'
import { RecentChatsDrawer } from '../components/genie/RecentChatsDrawer'
import { ToolTracePill } from '../components/genie/ToolTracePill'
import { Badge } from '../components/ui/Badge'
import { Button } from '../components/ui/Button'
import { ConfirmDialog } from '../components/ui/ConfirmDialog'
import { FoodThumb } from '../components/ui/FoodThumb'
import { useAuth } from '../context/AuthContext'
import { useCart } from '../context/CartContext'
import { ApiError, GENIE_BASE_URL, apiRequest, streamGenieSse } from '../lib/api'
import { buildWsUrl, formatRelativeTime } from '../lib/format'
import { subscribeOrdersRealtime } from '../lib/realtime'
import {
  createAudioRecorder,
  createVoiceListener,
  formatVoiceTimer,
  isMediaRecorderSupported,
  isSpeechRecognitionSupported,
  isSpeechSynthesisSupported,
  speakText,
  stopSpeaking,
  transcribeVoiceAudio,
  type AudioRecorderController,
  type VoiceListenerController,
  type VoiceLocale,
} from '../lib/voice'
import type {
  Cart,
  ContextSuggestionResponse,
  GenieMessageItem,
  GenieOrderEventData,
  GenieSessionSummary,
  GenieToolTrace,
  GroupOrder,
  Order,
  OrderPreview,
  OrderStatus,
} from '../types/api'
import type { ToastMessage } from '../components/ui/Toast'

const ORDER_STATUS_RANK: Record<string, number> = {
  PLACED: 1,
  ACCEPTED: 2,
  PREPARING: 3,
  OUT_FOR_DELIVERY: 4,
  DELIVERED: 5,
  CANCELLED: 6,
}

function isNonTerminalOrderStatus(status?: string): boolean {
  return status === 'PLACED' || status === 'ACCEPTED' || status === 'PREPARING' || status === 'OUT_FOR_DELIVERY'
}

function upsertOrderEventMessage(
  prev: GenieMessageItem[],
  data: GenieOrderEventData,
): GenieMessageItem[] {
  const existingIdx = prev.findIndex((m) => {
    if (m.role !== 'order_event') return false
    const ev = asOrderEvent(m)
    return ev?.order_id === data.order_id
  })
  if (existingIdx >= 0) {
    const existing = prev[existingIdx]
    const existingEv = asOrderEvent(existing)
    const oldRank = ORDER_STATUS_RANK[existingEv?.status ?? ''] ?? 0
    const newRank = ORDER_STATUS_RANK[data.status] ?? 0
    if (newRank < oldRank) return prev
    const updatedEv: GenieOrderEventData = {
      order_id: data.order_id,
      restaurant_id: data.restaurant_id ?? existingEv?.restaurant_id,
      restaurant_name: data.restaurant_name ?? existingEv?.restaurant_name,
      status: data.status,
      title: data.title || existingEv?.title || 'Order Update',
      message: data.message || existingEv?.message || '',
      event_type: data.event_type || existingEv?.event_type || 'order_status',
      created_at: data.created_at || existingEv?.created_at || new Date().toISOString(),
    }
    const next = [...prev]
    next[existingIdx] = {
      ...existing,
      content: updatedEv.message || updatedEv.title,
      meta: { ...existing.meta, order_event: updatedEv },
      created_at: updatedEv.created_at,
    }
    return next
  }

  return [
    ...prev,
    {
      id: `ws-${data.order_id}`,
      role: 'order_event',
      content: data.message || data.title || `Order ${data.status}`,
      tool_calls: [],
      meta: { order_event: data },
      created_at: data.created_at || new Date().toISOString(),
    },
  ]
}

const QUICK_PROMPTS = [
  'Spicy veg under ₹300',
  'Repeat my usual',
  'Quick lunch under 25 min',
  'Jain dinner options',
] as const

function getGreeting(): string {
  const hour = new Date().getHours()
  if (hour < 12) return 'Good morning'
  if (hour < 17) return 'Good afternoon'
  return 'Good evening'
}

function asOrderEvent(msg: GenieMessageItem): GenieOrderEventData | null {
  const raw = msg.meta as Record<string, unknown> | undefined
  if (raw && typeof raw === 'object') {
    const candidate = (raw.order_event ?? raw) as Partial<GenieOrderEventData>
    if (candidate.order_id && candidate.status) {
      return {
        order_id: String(candidate.order_id),
        restaurant_id: candidate.restaurant_id ? String(candidate.restaurant_id) : undefined,
        restaurant_name: candidate.restaurant_name ? String(candidate.restaurant_name) : undefined,
        status: candidate.status,
        title: candidate.title ? String(candidate.title) : msg.content || 'Order Update',
        message: candidate.message ? String(candidate.message) : msg.content,
        event_type: candidate.event_type ? String(candidate.event_type) : 'order_status',
        created_at: candidate.created_at ? String(candidate.created_at) : msg.created_at,
      }
    }
  }
  return null
}

function asOrderPreview(msg: GenieMessageItem): OrderPreview | null {
  const raw = msg.meta?.preview
  if (!raw || typeof raw !== 'object') return null
  const p = raw as Partial<OrderPreview>
  if (!p.confirmation_id || !Array.isArray(p.items)) return null
  return p as OrderPreview
}

export default function GeniePage() {
  const { user, token } = useAuth()
  const { setCartDirect, refreshCart, openDrawer } = useCart()
  const navigate = useNavigate()

  const [sessions, setSessions] = useState<GenieSessionSummary[]>([])
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [sessionTitle, setSessionTitle] = useState<string>('New Concierge Session')
  const [messages, setMessages] = useState<GenieMessageItem[]>([])
  const [chatsOpen, setChatsOpen] = useState(false)
  const [loadingSession, setLoadingSession] = useState(false)
  const [deleteChatTarget, setDeleteChatTarget] = useState<GenieSessionSummary | null>(null)
  const [deletingChat, setDeletingChat] = useState(false)

  const [weatherCtx, setWeatherCtx] = useState<ContextSuggestionResponse | null>(null)
  const [input, setInput] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [creatingGroup, setCreatingGroup] = useState(false)

  const [confirmedIds, setConfirmedIds] = useState<Record<string, boolean>>({})
  const [highValuePromptedIds, setHighValuePromptedIds] = useState<Record<string, boolean>>({})

  const [autoSpeak, setAutoSpeak] = useState(false)
  const [locale, setLocale] = useState<VoiceLocale>('en-IN')
  const [voiceActive, setVoiceActive] = useState(false)
  const [voiceMode, setVoiceMode] = useState<'idle' | 'speech' | 'gemini' | 'transcribing'>('idle')
  const [voiceSeconds, setVoiceSeconds] = useState(0)
  const [preferGeminiVoice, setPreferGeminiVoice] = useState(() => !isSpeechRecognitionSupported())
  const [speakingMsgId, setSpeakingMsgId] = useState<string | number | null>(null)
  const [toast, setToast] = useState<ToastMessage | null>(null)

  const streamAbortRef = useRef<AbortController | null>(null)
  const voiceListenerRef = useRef<VoiceListenerController | null>(null)
  const audioRecorderRef = useRef<AudioRecorderController | null>(null)
  const scrollEndRef = useRef<HTMLDivElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const inputModeRef = useRef<'text' | 'voice'>('text')
  const wsSeenRef = useRef<Set<string>>(new Set())

  const showToast = useCallback((tone: 'success' | 'error' | 'info', text: string) => {
    setToast({ id: String(Date.now()), tone, text })
  }, [])

  const firstName = useMemo(() => {
    const full = user?.full_name?.trim()
    if (full) return full.split(/\s+/)[0]
    if (user?.email) return user.email.split('@')[0]
    return 'Guest'
  }, [user])

  const loadSessions = useCallback(async () => {
    if (!token) return
    try {
      const data = await apiRequest<GenieSessionSummary[]>(`${GENIE_BASE_URL}/api/genie/sessions`)
      setSessions(data)
    } catch {
      // silent if sessions endpoint unavailable on first paint
    }
  }, [token])

  const selectSession = useCallback(
    async (id: string) => {
      if (!token) return
      setLoadingSession(true)
      try {
        const msgs = await apiRequest<GenieMessageItem[]>(
          `${GENIE_BASE_URL}/api/genie/sessions/${encodeURIComponent(id)}/messages`,
        )
        setSessionId(id)
        const found = sessions.find((s) => s.id === id)
        if (found) setSessionTitle(found.title || 'Genie Session')
        // Collapse repeated order_event rows for the same order_id into one live card
        let collapsed: GenieMessageItem[] = []
        for (const m of msgs) {
          if (m.role === 'order_event') {
            const ev = asOrderEvent(m)
            if (ev) {
              collapsed = upsertOrderEventMessage(collapsed, ev)
              continue
            }
          }
          collapsed.push(m)
        }
        setMessages(collapsed)

        const placedIds: Record<string, boolean> = {}
        const hvIds: Record<string, boolean> = {}
        wsSeenRef.current.clear()

        for (const m of collapsed) {
          if (m.role === 'order_event') {
            const ev = asOrderEvent(m)
            if (ev) wsSeenRef.current.add(`${ev.order_id}:${ev.status}`)
          }
          const ord = m.meta?.order as { confirmation_id?: string } | undefined
          if (ord?.confirmation_id) placedIds[ord.confirmation_id] = true
          if (m.meta?.high_value_prompted && m.meta?.preview) {
            const p = m.meta.preview as Partial<OrderPreview>
            if (p.confirmation_id) hvIds[p.confirmation_id] = true
          }
        }
        setConfirmedIds(placedIds)
        setHighValuePromptedIds(hvIds)
      } catch (err) {
        showToast('error', err instanceof ApiError ? err.message : 'Failed to load chat session')
      } finally {
        setLoadingSession(false)
      }
    },
    [token, sessions, showToast],
  )

  useEffect(() => {
    void loadSessions()
  }, [loadSessions])

  useEffect(() => {
    if (!user?.city) return
    let cancelled = false
    apiRequest<ContextSuggestionResponse>(
      `/api/suggestions/context?city=${encodeURIComponent(user.city)}&limit=4`,
    )
      .then((res) => {
        if (!cancelled) setWeatherCtx(res)
      })
      .catch(() => { })
    return () => {
      cancelled = true
    }
  }, [user?.city])

  // Auto-scroll on new messages / tokens
  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages, streaming])

  // Live Chat WebSocket Bridge (G3): pushes order_status_card events live
  useEffect(() => {
    if (!sessionId || !token) return

    let ws: WebSocket | null = null
    let pingTimer: number | null = null
    let closedByEffect = false

    const connect = () => {
      try {
        const wsUrl = buildWsUrl(
          `/ws/genie/chat/${encodeURIComponent(sessionId)}?token=${encodeURIComponent(token)}`,
        )
        ws = new WebSocket(wsUrl)

        ws.onopen = () => {
          pingTimer = window.setInterval(() => {
            if (ws && ws.readyState === WebSocket.OPEN) {
              ws.send('ping')
            }
          }, 25000)
        }

        ws.onmessage = (event) => {
          if (closedByEffect) return
          try {
            const parsed = JSON.parse(event.data) as {
              type?: string
              data?: GenieOrderEventData
            }
            if (parsed.type === 'order_status_card' && parsed.data?.order_id) {
              const data = parsed.data
              wsSeenRef.current.add(`${data.order_id}:${data.status}`)
              setMessages((prev) => upsertOrderEventMessage(prev, data))
            }
          } catch {
            // ignore pong / non-json keepalives
          }
        }

        ws.onerror = () => {
          // graceful silent fallback — UI keeps working over SSE
        }
      } catch {
        // ignore invalid WS construction in test environments
      }
    }

    connect()

    return () => {
      closedByEffect = true
      if (pingTimer !== null) window.clearInterval(pingTimer)
      if (ws) {
        try {
          ws.close()
        } catch {
          // ignore close errors
        }
      }
    }
  }, [sessionId, token])

  // Shared auto-reconnecting /ws/orders listener so LiveOrderCard updates in-place instantaneously
  useEffect(() => {
    if (!token || !user) return
    return subscribeOrdersRealtime(token, {
      onMessage: (parsed) => {
        const d = parsed.data
        const payload = d?.payload as { order_id?: string; status?: OrderStatus; restaurant_name?: string } | undefined
        const orderId = payload?.order_id ?? d?.order_id ?? undefined
        const status = payload?.status
        if (!orderId || !status) return

        const evData: GenieOrderEventData = {
          order_id: orderId,
          restaurant_name: payload?.restaurant_name,
          status,
          title: d?.title || `Order ${status}`,
          message: d?.message || '',
          event_type: d?.event_type || parsed.type || 'order_status',
          created_at: d?.created_at || new Date().toISOString(),
        }
        setMessages((prev) => {
          const hasCard = prev.some((m) => m.role === 'order_event' && asOrderEvent(m)?.order_id === orderId)
          if (!hasCard) return prev
          return upsertOrderEventMessage(prev, evData)
        })
      },
    })
  }, [token, user?.id])

  // Lightweight fallback sync while any order card in this chat is still active
  const activeCardOrderIds = useMemo(() => {
    const ids: string[] = []
    for (const m of messages) {
      if (m.role !== 'order_event') continue
      const ev = asOrderEvent(m)
      if (ev && isNonTerminalOrderStatus(ev.status)) {
        ids.push(ev.order_id)
      }
    }
    return ids.join(',')
  }, [messages])

  useEffect(() => {
    if (!token || !activeCardOrderIds) return
    const trackedIds = new Set(activeCardOrderIds.split(',').filter(Boolean))

    const syncActiveOrderCards = async () => {
      try {
        const list = await apiRequest<Order[]>('/api/orders')
        if (!Array.isArray(list)) return
        setMessages((prev) => {
          let next = prev
          for (const ord of list) {
            if (!trackedIds.has(ord.order_id)) continue
            const latestNote = ord.status_history?.length
              ? ord.status_history[ord.status_history.length - 1]?.note
              : undefined
            next = upsertOrderEventMessage(next, {
              order_id: ord.order_id,
              restaurant_id: ord.restaurant_id,
              restaurant_name: ord.restaurant_name,
              status: ord.status,
              title:
                ord.status === 'DELIVERED'
                  ? `Order Delivered — ${ord.restaurant_name}`
                  : ord.status === 'CANCELLED'
                    ? `Order Cancelled — ${ord.restaurant_name}`
                    : `${ord.restaurant_name}`,
              message:
                latestNote ||
                (ord.status === 'DELIVERED'
                  ? `Your order ${ord.order_id} has been delivered. Enjoy your meal!`
                  : `Live status updated to ${ord.status.replace(/_/g, ' ')}.`),
              event_type: `order_${ord.status.toLowerCase()}`,
              created_at: ord.updated_at || ord.created_at,
            })
          }
          return next
        })
      } catch {
        // silent fallback
      }
    }

    void syncActiveOrderCards()
    const timer = window.setInterval(() => void syncActiveOrderCards(), 5000)
    return () => window.clearInterval(timer)
  }, [token, activeCardOrderIds])

  // Cleanup voice/TTS/SSE on unmount
  useEffect(() => {
    return () => {
      streamAbortRef.current?.abort()
      voiceListenerRef.current?.abort()
      audioRecorderRef.current?.cancel()
      stopSpeaking()
    }
  }, [])

  // Live MM:SS voice timer while recording continuously
  useEffect(() => {
    if (!voiceActive) {
      setVoiceSeconds(0)
      return
    }
    const id = window.setInterval(() => setVoiceSeconds((s) => s + 1), 1000)
    return () => window.clearInterval(id)
  }, [voiceActive])

  // Auto-grow composer textarea so dictated/long messages remain fully visible on mobile
  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`
  }, [input])

  const handleNewChat = useCallback(() => {
    streamAbortRef.current?.abort()
    stopSpeaking()
    setSpeakingMsgId(null)
    setSessionId(null)
    setSessionTitle('New Concierge Session')
    setMessages([])
    setConfirmedIds({})
    setHighValuePromptedIds({})
    wsSeenRef.current.clear()
    setStreaming(false)
    textareaRef.current?.focus()
  }, [])

  const handleConfirmDeleteChat = useCallback(async () => {
    if (!deleteChatTarget) return
    setDeletingChat(true)
    try {
      await apiRequest(
        `${GENIE_BASE_URL}/api/genie/sessions/${encodeURIComponent(deleteChatTarget.id)}`,
        { method: 'DELETE' },
      )
      setSessions((prev) => prev.filter((s) => s.id !== deleteChatTarget.id))
      if (sessionId === deleteChatTarget.id) {
        handleNewChat()
      }
      showToast('info', 'Chat deleted.')
      setDeleteChatTarget(null)
    } catch (err) {
      showToast('error', err instanceof ApiError ? err.message : 'Unable to delete chat.')
    } finally {
      setDeletingChat(false)
    }
  }, [deleteChatTarget, sessionId, handleNewChat, showToast])

  const handleInviteFriends = async () => {
    if (!user) {
      navigate('/auth')
      return
    }
    setCreatingGroup(true)
    try {
      const group = await apiRequest<GroupOrder>('/api/group-orders', {
        method: 'POST',
        body: { title: `${firstName}'s Group Feast` },
      })
      showToast('success', `Group room ${group.code} created! Share the link.`)
      navigate(`/group/${group.code}`)
    } catch (err) {
      showToast('error', err instanceof ApiError ? err.message : 'Could not create group order')
    } finally {
      setCreatingGroup(false)
    }
  }

  const handleSpeakMessage = (id: string | number, text: string) => {
    if (!isSpeechSynthesisSupported()) return
    if (speakingMsgId === id) {
      stopSpeaking()
      setSpeakingMsgId(null)
      return
    }
    setSpeakingMsgId(id)
    speakText(text, {
      lang: locale,
      onEnd: () => setSpeakingMsgId(null),
    })
  }

  const sendMessage = useCallback(
    async (rawText: string, modeOverride?: 'text' | 'voice') => {
      const text = rawText.trim()
      if (!text || streaming) return
      if (!user || !token) {
        navigate('/auth')
        return
      }

      const inputMode = modeOverride ?? inputModeRef.current
      inputModeRef.current = 'text'

      stopSpeaking()
      setSpeakingMsgId(null)

      const nowIso = new Date().toISOString()
      const userMsgId = `u-${Date.now()}`
      const assistantMsgId = `a-${Date.now() + 1}`

      const userMsg: GenieMessageItem = {
        id: userMsgId,
        role: 'user',
        content: text,
        tool_calls: [],
        meta: {},
        created_at: nowIso,
      }
      const assistantPlaceholder: GenieMessageItem = {
        id: assistantMsgId,
        role: 'assistant',
        content: '',
        tool_calls: [],
        meta: {},
        created_at: nowIso,
      }

      setMessages((prev) => [...prev, userMsg, assistantPlaceholder])
      setInput('')
      setStreaming(true)

      const abortController = new AbortController()
      streamAbortRef.current = abortController

      let activePreviewConfId: string | null = null

      try {
        await streamGenieSse(
          {
            message: text,
            session_id: sessionId,
            input_mode: inputMode,
            locale,
          },
          ({ event, data }) => {
            if (event === 'session') {
              const sid = typeof data.session_id === 'string' ? data.session_id : null
              const title = typeof data.title === 'string' ? data.title : null
              if (sid) setSessionId(sid)
              if (title) setSessionTitle(title)
              return
            }

            if (event === 'tool_start') {
              const trace: GenieToolTrace = {
                tool: String(data.tool ?? 'tool'),
                args: (data.args as Record<string, unknown> | undefined) ?? {},
                call_id: typeof data.call_id === 'string' ? data.call_id : undefined,
                status: 'running',
              }
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantMsgId
                    ? { ...m, tool_calls: [...m.tool_calls, trace] }
                    : m,
                ),
              )
              return
            }

            if (event === 'tool_end') {
              const callId = typeof data.call_id === 'string' ? data.call_id : undefined
              const toolName = String(data.tool ?? '')
              const ok = Boolean(data.ok)
              const errCode = typeof data.error_code === 'string' ? data.error_code : null
              const latency = typeof data.latency_ms === 'number' ? data.latency_ms : undefined

              setMessages((prev) =>
                prev.map((m) => {
                  if (m.id !== assistantMsgId) return m
                  let updated = false
                  const nextTraces = m.tool_calls.map((tc) => {
                    if (updated) return tc
                    const matchById = callId && tc.call_id === callId
                    const matchByName = !callId && tc.tool === toolName && tc.status === 'running'
                    if (matchById || matchByName) {
                      updated = true
                      return {
                        ...tc,
                        ok,
                        status: (ok ? 'ok' : 'error') as GenieToolTrace['status'],
                        error_code: errCode,
                        latency_ms: latency,
                      }
                    }
                    return tc
                  })
                  return { ...m, tool_calls: nextTraces }
                }),
              )
              return
            }

            if (event === 'cart_updated') {
              const nextCart = data.cart as Cart | undefined
              if (nextCart && typeof nextCart === 'object') {
                setCartDirect(nextCart)
              }
              return
            }

            if (event === 'order_preview') {
              const preview = data.preview as OrderPreview | undefined
              if (preview?.confirmation_id) {
                activePreviewConfId = preview.confirmation_id
                setMessages((prev) =>
                  prev.map((m) =>
                    m.id === assistantMsgId
                      ? { ...m, meta: { ...m.meta, preview } }
                      : m,
                  ),
                )
              }
              return
            }

            if (event === 'order_placed') {
              const order = data.order as { confirmation_id?: string } | undefined
              if (order?.confirmation_id) {
                setConfirmedIds((prev) => ({ ...prev, [order.confirmation_id!]: true }))
              } else if (activePreviewConfId) {
                setConfirmedIds((prev) => ({ ...prev, [activePreviewConfId!]: true }))
              }
              void refreshCart()
              return
            }

            if (event === 'token') {
              const delta = typeof data.delta === 'string' ? data.delta : ''
              if (!delta) return
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantMsgId ? { ...m, content: m.content + delta } : m,
                ),
              )
              return
            }

            if (event === 'done') {
              const spoken = typeof data.spoken_reply === 'string' ? data.spoken_reply : null
              const finalReply = typeof data.reply === 'string' ? data.reply : null
              const finalTraces = Array.isArray(data.tool_calls)
                ? (data.tool_calls as GenieToolTrace[])
                : null
              const preview = data.preview as OrderPreview | undefined
              const order = data.order as { confirmation_id?: string } | undefined
              const historyCards = Array.isArray(data.history_cards)
                ? (data.history_cards as OrderHistoryCardData[])
                : undefined
              const hvPrompted = Boolean(data.high_value_prompted)
              const pendingConfId =
                typeof data.pending_confirmation_id === 'string'
                  ? data.pending_confirmation_id
                  : null

              if (order?.confirmation_id) {
                setConfirmedIds((prev) => ({ ...prev, [order.confirmation_id!]: true }))
              }
              if (hvPrompted && pendingConfId) {
                setHighValuePromptedIds((prev) => ({ ...prev, [pendingConfId]: true }))
              } else if (hvPrompted && preview?.confirmation_id) {
                setHighValuePromptedIds((prev) => ({ ...prev, [preview.confirmation_id]: true }))
              }

              setMessages((prev) =>
                prev.map((m) => {
                  if (m.id !== assistantMsgId) return m
                  return {
                    ...m,
                    content: m.content || finalReply || '',
                    spoken_reply: spoken ?? m.spoken_reply,
                    tool_calls: finalTraces ?? m.tool_calls,
                    meta: {
                      ...m.meta,
                      ...(preview ? { preview } : {}),
                      ...(historyCards && historyCards.length > 0 ? { history_cards: historyCards } : {}),
                    },
                  }
                }),
              )

              if (autoSpeak && spoken && isSpeechSynthesisSupported()) {
                setSpeakingMsgId(assistantMsgId)
                speakText(spoken, {
                  lang: locale,
                  onEnd: () => setSpeakingMsgId(null),
                })
              }
              void loadSessions()
              return
            }

            if (event === 'error') {
              const errMsg =
                typeof data.message === 'string' ? data.message : 'Genie encountered an error.'
              showToast('error', errMsg)
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantMsgId && !m.content
                    ? { ...m, content: `Sorry — ${errMsg}` }
                    : m,
                ),
              )
            }
          },
          abortController.signal,
        )
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          const msg = err instanceof ApiError ? err.message : 'Unable to reach Twiggy Genie.'
          showToast('error', msg)
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsgId && !m.content ? { ...m, content: `Sorry — ${msg}` } : m,
            ),
          )
        }
      } finally {
        setStreaming(false)
        streamAbortRef.current = null
      }
    },
    [
      streaming,
      user,
      token,
      navigate,
      sessionId,
      locale,
      setCartDirect,
      refreshCart,
      autoSpeak,
      loadSessions,
      showToast,
    ],
  )

  const handleConfirmPreview = useCallback(
    (isHighValueFinal: boolean) => {
      void sendMessage(isHighValueFinal ? 'yes confirm' : 'yes, confirm', 'text')
    },
    [sendMessage],
  )

  const startGeminiRecording = useCallback(async () => {
    if (!token) {
      navigate('/auth')
      return
    }
    if (!isMediaRecorderSupported()) {
      showToast('error', 'Microphone recording is not supported in this browser.')
      return
    }
    try {
      const recorder = createAudioRecorder()
      audioRecorderRef.current = recorder
      await recorder.start()
      setVoiceActive(true)
      setVoiceMode('gemini')
    } catch {
      showToast('error', 'Could not access microphone. Please allow mic permissions.')
      setVoiceActive(false)
      setVoiceMode('idle')
    }
  }, [token, navigate, showToast])

  const stopVoiceCapture = useCallback(async () => {
    if (voiceMode === 'speech' && voiceListenerRef.current) {
      voiceListenerRef.current.stop()
      voiceListenerRef.current = null
      setVoiceActive(false)
      setVoiceMode('idle')
      return
    }

    if (voiceMode === 'gemini' && audioRecorderRef.current) {
      const recorder = audioRecorderRef.current
      audioRecorderRef.current = null
      setVoiceActive(false)
      setVoiceMode('transcribing')
      try {
        const blob = await recorder.stop()
        if (!token) return
        const result = await transcribeVoiceAudio(blob, {
          apiBaseUrl: GENIE_BASE_URL,
          token,
          locale,
        })
        if (result.transcript?.trim()) {
          setInput((prev) => (prev ? `${prev} ${result.transcript.trim()}` : result.transcript.trim()))
          inputModeRef.current = 'voice'
          textareaRef.current?.focus()
          showToast('info', `Transcribed via ${result.provider || 'Gemini Flash'}`)
        } else {
          showToast('info', 'No speech detected — please try again.')
        }
      } catch (err) {
        showToast('error', err instanceof Error ? err.message : 'Audio transcription failed')
      } finally {
        setVoiceMode('idle')
      }
    }
  }, [voiceMode, token, locale, showToast])

  const handleToggleMic = useCallback(() => {
    if (voiceMode === 'transcribing') return
    if (voiceActive) {
      void stopVoiceCapture()
      return
    }
    if (!token) {
      navigate('/auth')
      return
    }

    // Use Web Speech API for live captions unless user prefers Gemini Flash or browser lacks Web Speech
    if (!preferGeminiVoice && isSpeechRecognitionSupported()) {
      try {
        const baseText = input.trim()
        const listener = createVoiceListener({
          locale,
          interimResults: true,
          continuous: true,
          onTranscript: (transcript, isFinal) => {
            const combined = baseText ? `${baseText} ${transcript}` : transcript
            setInput(combined)
            if (isFinal) {
              inputModeRef.current = 'voice'
            }
          },
          onError: (code) => {
            if (code === 'not-allowed' || code === 'service-not-allowed' || code === 'audio-capture') {
              setVoiceActive(false)
              setVoiceMode('idle')
              voiceListenerRef.current = null
              showToast('error', 'Microphone permission denied. Please allow mic access.')
              return
            }
            if (code !== 'aborted' && code !== 'no-speech' && isMediaRecorderSupported()) {
              setVoiceActive(false)
              setVoiceMode('idle')
              voiceListenerRef.current = null
              showToast('info', 'Switching to Gemini audio recorder for continuous capture.')
              void startGeminiRecording()
            }
          },
          onEnd: () => {
            setVoiceActive(false)
            setVoiceMode('idle')
            voiceListenerRef.current = null
          },
        })
        voiceListenerRef.current = listener
        listener.start()
        setVoiceActive(true)
        setVoiceMode('speech')
        return
      } catch {
        // Fallback directly to Gemini MediaRecorder
      }
    }

    void startGeminiRecording()
  }, [
    voiceMode,
    voiceActive,
    stopVoiceCapture,
    token,
    navigate,
    preferGeminiVoice,
    input,
    locale,
    showToast,
    startGeminiRecording,
  ])

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      void sendMessage(input)
    }
  }

  return (
    <CustomerShell
      fullHeight
      toast={toast}
      onDismissToast={() => setToast(null)}
      onShowToast={showToast}
    >
      <div className="mx-auto flex h-full w-full max-w-7xl gap-5 px-3 sm:px-6 pt-2.5 sm:pt-3 pb-3 sm:pb-4 min-h-0">
        {/* Desktop Persistent Left Recent Chats Rail (fills empty left area) */}
        <aside className="hidden lg:flex w-64 shrink-0 flex-col overflow-hidden rounded-2xl border border-border-subtle bg-surface-elevated shadow-[var(--shadow-card)]">
          <div className="flex items-center justify-between border-b border-border-subtle bg-surface px-4 py-3">
            <div className="flex items-center gap-2">
              <HiMiniChatBubbleLeftRight className="h-4 w-4 text-primary" />
              <h2 className="font-headline text-[15px] font-semibold text-on-surface">
                Previous Chats
              </h2>
            </div>
            <span className="rounded-full bg-surface-oat px-2 py-0.5 font-mono text-[10.5px] font-semibold tabular-nums text-on-surface-muted">
              {sessions.length}
            </span>
          </div>

          <div className="border-b border-border-subtle bg-surface/50 p-2.5">
            <Button
              variant="primary"
              size="sm"
              className="w-full"
              onClick={handleNewChat}
            >
              <HiMiniPlus className="h-4 w-4" />
              New Genie Chat
            </Button>
          </div>

          <div className="flex-1 overflow-y-auto p-2 scrollbar-thin">
            {sessions.length === 0 ? (
              <div className="px-3 py-10 text-center">
                <HiMiniChatBubbleLeftRight className="mx-auto h-6 w-6 text-on-surface-muted/45" />
                <p className="mt-2 text-[12px] font-semibold text-on-surface">No saved chats yet</p>
                <p className="mt-0.5 text-[11px] text-on-surface-muted">
                  Ask Genie anything to save conversations here.
                </p>
              </div>
            ) : (
              <ul className="space-y-1">
                {sessions.map((s) => {
                  const isActive = s.id === sessionId
                  return (
                    <li key={s.id}>
                      <div
                        className={`group flex items-start gap-1 rounded-xl border px-2.5 py-2 transition-colors ${
                          isActive
                            ? 'border-primary/40 bg-surface-tint text-on-surface'
                            : 'border-transparent hover:border-border-subtle hover:bg-surface-oat/65'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => void selectSession(s.id)}
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="flex items-start justify-between gap-1.5">
                            <p className="line-clamp-1 text-[12.5px] font-semibold text-on-surface">
                              {s.title || 'Untitled chat'}
                            </p>
                            {s.pending_confirmation_id && (
                              <Badge
                                variant={s.pending_high_value ? 'warning' : 'primary'}
                                className="shrink-0"
                              >
                                Pending
                              </Badge>
                            )}
                          </div>
                          <div className="mt-0.5 flex items-center gap-1 text-[10.5px] text-on-surface-muted">
                            <TbClock className="h-3 w-3 shrink-0" />
                            <span className="font-mono tabular-nums">
                              {formatRelativeTime(s.updated_at || s.created_at)}
                            </span>
                          </div>
                        </button>
                        <button
                          type="button"
                          aria-label={`Delete chat ${s.title || 'Untitled chat'}`}
                          onClick={(e) => {
                            e.stopPropagation()
                            setDeleteChatTarget(s)
                          }}
                          className="shrink-0 rounded-lg p-1 text-on-surface-muted opacity-65 transition hover:bg-error-container hover:text-error hover:opacity-100"
                        >
                          <HiMiniTrash className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </aside>

        {/* Main Chat Workspace */}
        <div className="flex min-w-0 flex-1 flex-col min-h-0">
          {/* Slim Responsive Context Bar */}
          <div className="mb-2.5 flex items-center justify-between gap-2 rounded-2xl border border-border-subtle bg-surface-elevated px-2.5 sm:px-3.5 py-2 shadow-[var(--shadow-card)]">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <button
                type="button"
                onClick={() => setChatsOpen(true)}
                className="inline-flex lg:hidden shrink-0 items-center gap-1.5 rounded-lg border border-border-subtle bg-surface px-2.5 py-1.5 text-[12px] font-semibold text-on-surface hover:bg-surface-oat"
              >
                <HiMiniChatBubbleLeftRight className="h-3.5 w-3.5 text-primary" />
                <span>Chats</span>
              </button>
            <p className="min-w-0 truncate text-[12.5px] sm:text-[13px] font-semibold text-on-surface">
              {sessionTitle}
            </p>
            {weatherCtx && (
              <Badge variant="oat" className="hidden md:inline-flex shrink-0">
                {weatherCtx.weather.is_rainy ? (
                  <TbCloudRain className="h-3.5 w-3.5 text-primary" />
                ) : weatherCtx.weather.condition === 'hot' ? (
                  <TbTemperature className="h-3.5 w-3.5 text-warning" />
                ) : (
                  <TbSun className="h-3.5 w-3.5 text-warning" />
                )}
                <span className="capitalize">{weatherCtx.meal_slot}</span>
                <span>·</span>
                <span className="font-mono tabular-nums">
                  {Math.round(weatherCtx.weather.temperature_c)}°C
                </span>
              </Badge>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleNewChat}
              className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[12px] font-semibold text-on-surface-muted hover:bg-surface-oat hover:text-on-surface"
            >
              <HiMiniPlus className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">New Chat</span>
            </button>
            <button
              type="button"
              disabled={creatingGroup}
              onClick={() => void handleInviteFriends()}
              className="inline-flex items-center gap-1 rounded-lg border border-border-subtle bg-surface px-2.5 py-1.5 text-[12px] font-semibold text-on-surface hover:border-primary/40 hover:bg-surface-tint"
            >
              {creatingGroup ? (
                <TbLoader2 className="h-3.5 w-3.5 animate-spin text-primary" />
              ) : (
                <HiMiniUserGroup className="h-3.5 w-3.5 text-primary" />
              )}
              <span className="hidden sm:inline">Invite Friends</span>
            </button>
            {isSpeechSynthesisSupported() && (
              <button
                type="button"
                aria-label={autoSpeak ? 'Disable auto-speak' : 'Enable auto-speak'}
                title={autoSpeak ? 'Voice replies on' : 'Voice replies off'}
                onClick={() => {
                  const next = !autoSpeak
                  setAutoSpeak(next)
                  if (!next) {
                    stopSpeaking()
                    setSpeakingMsgId(null)
                  }
                }}
                className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border transition-colors ${autoSpeak
                    ? 'border-primary/40 bg-surface-tint text-primary'
                    : 'border-border-subtle bg-surface text-on-surface-muted hover:text-on-surface'
                  }`}
              >
                {autoSpeak ? (
                  <HiMiniSpeakerWave className="h-4 w-4" />
                ) : (
                  <HiMiniSpeakerXMark className="h-4 w-4" />
                )}
              </button>
            )}
          </div>
        </div>

        {/* Message Stream */}
        <div className="flex-1 overflow-y-auto px-1 pb-4 scrollbar-thin min-h-0">
          {loadingSession ? (
            <div className="flex h-full items-center justify-center py-16">
              <TbLoader2 className="h-6 w-6 animate-spin text-primary" />
            </div>
          ) : messages.length === 0 ? (
            <div className="mx-auto flex h-full max-w-2xl flex-col items-center justify-center py-10 text-center">
              <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-primary/20 bg-surface-tint text-primary shadow-xs">
                <HiMiniSparkles className="h-6 w-6" />
              </div>
              <h1 className="font-display text-[32px] sm:text-[38px] font-semibold tracking-tight leading-tight text-on-surface">
                {getGreeting()}, {firstName}.
              </h1>
              <p className="mt-2.5 max-w-lg text-[14.5px] leading-relaxed text-on-surface-muted">
                {weatherCtx?.headline ||
                  'Your safety-verified AI food concierge. Tell me your craving, budget, or spice mood.'}
              </p>

              {weatherCtx?.suggested_cuisines && weatherCtx.suggested_cuisines.length > 0 && (
                <div className="mt-3 flex flex-wrap items-center justify-center gap-1.5">
                  {weatherCtx.suggested_cuisines.slice(0, 3).map((cuisine) => (
                    <Badge key={cuisine} variant="oat">
                      {cuisine}
                    </Badge>
                  ))}
                </div>
              )}

              {weatherCtx?.recommendations && weatherCtx.recommendations.length > 0 && (
                <div className="mt-6 grid w-full max-w-xl grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {weatherCtx.recommendations.slice(0, 4).map((rec) => (
                    <a
                      key={rec.dish_id}
                      href={`/restaurants/${encodeURIComponent(rec.restaurant_slug || rec.restaurant_id)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center gap-3 rounded-2xl border border-border-subtle bg-surface-elevated p-2.5 text-left shadow-xs transition hover:border-primary/45 hover:bg-surface-tint"
                    >
                      <FoodThumb
                        src={rec.image_url}
                        alt={rec.dish_name}
                        kind="dish"
                        cuisine={rec.cuisine}
                        className="h-12 w-12 shrink-0 rounded-xl object-cover border border-border-subtle"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13px] font-semibold text-on-surface">
                          {rec.dish_name}
                        </p>
                        <p className="truncate text-[11px] text-on-surface-muted">
                          {rec.restaurant_name} · ₹{rec.estimated_total_amount}
                        </p>
                      </div>
                    </a>
                  ))}
                </div>
              )}

              {sessions.length > 0 && (
                <button
                  type="button"
                  onClick={() => void selectSession(sessions[0].id)}
                  className="mt-4 inline-flex items-center gap-2 rounded-full border border-primary/30 bg-surface-tint px-4 py-1.5 text-[12.5px] font-semibold text-primary transition hover:bg-primary hover:text-on-primary"
                >
                  <HiMiniChatBubbleLeftRight className="h-3.5 w-3.5" />
                  Resume latest chat: <span className="max-w-[200px] truncate">{sessions[0].title}</span>
                </button>
              )}

              <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
                {QUICK_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => void sendMessage(prompt, 'text')}
                    className="rounded-full border border-border-subtle bg-surface-elevated px-4 py-2 text-[13px] font-semibold text-on-surface shadow-xs transition hover:border-primary/45 hover:bg-surface-tint"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="space-y-4 py-2">
              {messages.map((msg) => {
                if (msg.role === 'order_event') {
                  const ev = asOrderEvent(msg)
                  if (!ev) return null
                  return (
                    <div key={msg.id} className="max-w-xl animate-fade-up">
                      <LiveOrderCard event={ev} onViewOrders={() => navigate('/orders')} />
                    </div>
                  )
                }

                if (msg.role === 'user') {
                  return (
                    <div key={msg.id} className="flex justify-end animate-fade-up">
                      <div className="max-w-[82%] rounded-2xl rounded-br-sm border border-border-subtle bg-surface-oat px-4 py-2.5 text-[14px] leading-relaxed text-on-surface">
                        {msg.content}
                      </div>
                    </div>
                  )
                }

                const preview = asOrderPreview(msg)
                const isPreviewConfirmed = preview
                  ? Boolean(confirmedIds[preview.confirmation_id])
                  : false
                const isHvPrompted = preview
                  ? Boolean(highValuePromptedIds[preview.confirmation_id])
                  : false
                const speakableText = msg.spoken_reply || msg.content
                const isThisSpeaking = speakingMsgId === msg.id

                return (
                  <div key={msg.id} className="flex justify-start animate-fade-up">
                    <div className="w-full max-w-[92%] sm:max-w-[86%] rounded-2xl rounded-bl-sm border border-border-subtle bg-surface-elevated px-4 py-3 shadow-[var(--shadow-card)]">
                      {msg.tool_calls && msg.tool_calls.length > 0 && (
                        <ToolTracePill traces={msg.tool_calls} />
                      )}

                      {msg.content ? (
                        <div className="prose prose-sm max-w-none text-[14px] leading-relaxed text-on-surface [&_p]:my-1.5 [&_ul]:my-1.5 [&_ol]:my-1.5 [&_li]:my-0.5 [&_strong]:font-semibold [&_code]:rounded [&_code]:bg-surface-oat [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[12px] [&_table]:w-full [&_table]:border-collapse [&_th]:border-b [&_th]:border-border-strong [&_th]:py-1 [&_th]:text-left [&_td]:border-b [&_td]:border-border-subtle [&_td]:py-1">
                          <ReactMarkdown remarkPlugins={[remarkGfm]}>{msg.content}</ReactMarkdown>
                        </div>
                      ) : streaming ? (
                        <div className="flex items-center gap-2 py-1 text-[13px] text-on-surface-muted">
                          <TbLoader2 className="h-4 w-4 animate-spin text-primary" />
                          <span>Checking menus &amp; safety guardrails…</span>
                        </div>
                      ) : null}

                      {preview && (
                        <OrderPreviewCard
                          preview={preview}
                          loading={streaming}
                          confirmed={isPreviewConfirmed}
                          highValuePrompted={isHvPrompted}
                          onConfirm={handleConfirmPreview}
                          onEdit={openDrawer}
                        />
                      )}

                      {Array.isArray(msg.meta?.history_cards) &&
                        (msg.meta.history_cards as OrderHistoryCardData[]).length > 0 && (
                          <OrderHistoryCards
                            cards={msg.meta.history_cards as OrderHistoryCardData[]}
                            onOpenOrders={() => navigate('/orders')}
                            onOpenGroup={(code) => navigate(`/group/${encodeURIComponent(code)}`)}
                          />
                        )}

                      {msg.content && isSpeechSynthesisSupported() && (
                        <div className="mt-2 flex items-center justify-end border-t border-border-subtle/60 pt-1.5">
                          <button
                            type="button"
                            onClick={() => handleSpeakMessage(msg.id, speakableText)}
                            aria-label={isThisSpeaking ? 'Stop speaking' : 'Read reply aloud'}
                            className={`inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] font-semibold transition-colors ${isThisSpeaking
                                ? 'bg-surface-tint text-primary'
                                : 'text-on-surface-muted hover:bg-surface-oat hover:text-on-surface'
                              }`}
                          >
                            {isThisSpeaking ? (
                              <>
                                <HiMiniStop className="h-3.5 w-3.5" />
                                Stop
                              </>
                            ) : (
                              <>
                                <HiMiniSpeakerWave className="h-3.5 w-3.5" />
                                Listen
                              </>
                            )}
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                )
              })}
              <div ref={scrollEndRef} />
            </div>
          )}
        </div>

        {/* Floating Responsive Continuous Voice Composer (Gemini-style manual stop) */}
        <div className="shrink-0 pt-2">
          <div className="rounded-2xl border border-border-strong bg-surface-elevated p-2.5 sm:p-3 shadow-[var(--shadow-float)]">
            {voiceActive && (
              <div className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-primary/25 bg-surface-tint px-3 py-2 text-[12px] font-semibold text-primary">
                <span className="inline-flex min-w-0 items-center gap-2">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-error animate-pulse" />
                  <span className="truncate">
                    {voiceMode === 'gemini'
                      ? 'Recording continuously for Gemini Flash'
                      : `Listening (${locale}) — won’t auto-close`}
                  </span>
                </span>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="font-mono text-[11.5px] tabular-nums">
                    {formatVoiceTimer(voiceSeconds)}
                  </span>
                  <button
                    type="button"
                    onClick={() => void stopVoiceCapture()}
                    className="rounded-lg bg-error px-2.5 py-1 text-[11px] font-bold text-on-error hover:opacity-90"
                  >
                    Stop
                  </button>
                </div>
              </div>
            )}
            {voiceMode === 'transcribing' && (
              <div className="mb-2 flex items-center gap-2 rounded-xl bg-surface-oat px-3 py-2 text-[12px] font-semibold text-on-surface">
                <TbLoader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                <span>Transcribing your voice accurately with Gemini Flash…</span>
              </div>
            )}

            <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
              <textarea
                ref={textareaRef}
                rows={1}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={
                  locale === 'hi-IN'
                    ? 'Ask in Hindi or Hinglish (e.g. "spicy paneer under 300")…'
                    : 'Ask Anything'
                }
                disabled={streaming}
                className="min-h-[42px] max-h-[140px] w-full flex-1 resize-none overflow-y-auto bg-transparent px-2 py-2 text-[14px] leading-relaxed text-on-surface placeholder:text-on-surface-muted/75 focus:outline-none disabled:opacity-60"
              />

              <div className="flex shrink-0 items-center justify-between gap-1.5 border-t border-border-subtle/60 pt-2 sm:border-t-0 sm:pt-0 sm:justify-end">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setLocale((l) => (l === 'en-IN' ? 'hi-IN' : 'en-IN'))}
                    title="Switch voice locale"
                    className="rounded-xl border border-border-subtle bg-surface px-2.5 py-2 font-mono text-[11px] font-semibold text-on-surface hover:bg-surface-oat"
                  >
                    {locale}
                  </button>

                  {isSpeechRecognitionSupported() && isMediaRecorderSupported() && (
                    <button
                      type="button"
                      onClick={() => setPreferGeminiVoice((v) => !v)}
                      title={
                        preferGeminiVoice
                          ? 'Using Gemini 2.5 Flash audio transcription'
                          : 'Using live browser captions (click for Gemini Flash audio)'
                      }
                      className={`inline-flex items-center gap-1 rounded-xl border px-2 py-2 font-mono text-[10.5px] font-semibold transition-colors ${preferGeminiVoice
                          ? 'border-primary/40 bg-surface-tint text-primary'
                          : 'border-border-subtle bg-surface text-on-surface-muted hover:text-on-surface'
                        }`}
                    >
                      <TbWand className="h-3.5 w-3.5" />
                      {preferGeminiVoice ? 'AI' : 'Live'}
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleToggleMic}
                    disabled={voiceMode === 'transcribing' || streaming}
                    aria-label={voiceActive ? 'Stop recording' : 'Start voice input'}
                    className={`flex h-10 w-10 items-center justify-center rounded-xl border transition-colors ${voiceActive
                        ? 'border-error bg-error text-on-error shadow-sm ring-2 ring-error/25'
                        : 'border-border-subtle bg-surface text-on-surface hover:border-primary/40 hover:bg-surface-tint hover:text-primary'
                      } disabled:opacity-50`}
                  >
                    {voiceActive ? (
                      <HiMiniStop className="h-4.5 w-4.5" />
                    ) : (
                      <HiMiniMicrophone className="h-4.5 w-4.5" />
                    )}
                  </button>

                  <button
                    type="button"
                    disabled={!input.trim() || streaming}
                    onClick={() => void sendMessage(input)}
                    aria-label="Send message"
                    className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary text-on-primary shadow-xs transition hover:bg-primary-hover disabled:bg-surface-oat disabled:text-on-surface-muted"
                  >
                    {streaming ? (
                      <TbLoader2 className="h-4.5 w-4.5 animate-spin" />
                    ) : (
                      <HiMiniArrowUp className="h-4.5 w-4.5" />
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>
          <p className="mt-1.5 text-center text-[10.5px] sm:text-[11px] text-on-surface-muted">
            Allergens &amp; diet rules verified server-side via MCP · Orders &gt; ₹2,000 require double confirmation
          </p>
        </div>
        </div>
      </div>

      <RecentChatsDrawer
        open={chatsOpen}
        sessions={sessions}
        activeSessionId={sessionId}
        onSelect={(id) => void selectSession(id)}
        onNewChat={handleNewChat}
        onDelete={(s) => setDeleteChatTarget(s)}
        onClose={() => setChatsOpen(false)}
      />

      <ConfirmDialog
        open={deleteChatTarget !== null}
        title="Delete this conversation?"
        description={`"${deleteChatTarget?.title || 'Untitled chat'}" will be permanently removed from your saved Genie history.`}
        confirmLabel="Delete Chat"
        cancelLabel="Keep Chat"
        tone="danger"
        loading={deletingChat}
        onConfirm={() => void handleConfirmDeleteChat()}
        onCancel={() => {
          if (!deletingChat) setDeleteChatTarget(null)
        }}
      />
    </CustomerShell>
  )
}
