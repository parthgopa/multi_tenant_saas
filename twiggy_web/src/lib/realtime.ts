import { buildWsUrl } from './format'

export interface RealtimeOrderMessage {
  type?: string
  channel?: string
  data?: {
    id?: number
    channel?: string
    order_id?: string | null
    title?: string
    message?: string
    event_type?: string
    payload?: Record<string, unknown>
    created_at?: string
  }
}

export interface RealtimeOrderHandlers {
  onMessage?: (msg: RealtimeOrderMessage) => void
  onStatusChange?: (connected: boolean) => void
  onReconnect?: () => void
}

interface SharedConnection {
  token: string
  ws: WebSocket | null
  connected: boolean
  hasConnectedOnce: boolean
  reconnectAttempt: number
  reconnectTimer: number | null
  pingTimer: number | null
  closedIntentionally: boolean
  subscribers: Set<RealtimeOrderHandlers>
}

const connections = new Map<string, SharedConnection>()

const BASE_RECONNECT_MS = 1000
const MAX_RECONNECT_MS = 10000
const PING_INTERVAL_MS = 25000

function notifyStatus(conn: SharedConnection, connected: boolean) {
  if (conn.connected === connected) return
  conn.connected = connected
  for (const sub of conn.subscribers) {
    try {
      sub.onStatusChange?.(connected)
    } catch {
      // isolate subscriber errors
    }
  }
}

function clearTimers(conn: SharedConnection) {
  if (conn.pingTimer !== null) {
    window.clearInterval(conn.pingTimer)
    conn.pingTimer = null
  }
  if (conn.reconnectTimer !== null) {
    window.clearTimeout(conn.reconnectTimer)
    conn.reconnectTimer = null
  }
}

function scheduleReconnect(conn: SharedConnection) {
  if (conn.closedIntentionally || conn.subscribers.size === 0) return
  if (conn.reconnectTimer !== null) return
  const delay = Math.min(MAX_RECONNECT_MS, BASE_RECONNECT_MS * 2 ** conn.reconnectAttempt)
  conn.reconnectAttempt = Math.min(conn.reconnectAttempt + 1, 6)
  conn.reconnectTimer = window.setTimeout(() => {
    conn.reconnectTimer = null
    openSocket(conn)
  }, delay)
}

function openSocket(conn: SharedConnection) {
  if (conn.closedIntentionally || conn.subscribers.size === 0) return
  if (
    conn.ws &&
    (conn.ws.readyState === WebSocket.OPEN || conn.ws.readyState === WebSocket.CONNECTING)
  ) {
    return
  }

  let ws: WebSocket
  try {
    ws = new WebSocket(buildWsUrl(`/ws/orders?token=${encodeURIComponent(conn.token)}`))
  } catch {
    scheduleReconnect(conn)
    return
  }

  conn.ws = ws

  ws.onopen = () => {
    if (conn.closedIntentionally || conn.ws !== ws) {
      try {
        ws.close()
      } catch {
        // ignore
      }
      return
    }
    const isReconnect = conn.hasConnectedOnce
    conn.hasConnectedOnce = true
    conn.reconnectAttempt = 0
    notifyStatus(conn, true)

    if (conn.pingTimer !== null) window.clearInterval(conn.pingTimer)
    conn.pingTimer = window.setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send('ping')
        } catch {
          // ignore send errors; onclose will trigger reconnect
        }
      }
    }, PING_INTERVAL_MS)

    if (isReconnect) {
      for (const sub of conn.subscribers) {
        try {
          sub.onReconnect?.()
        } catch {
          // isolate subscriber errors
        }
      }
    }
  }

  ws.onmessage = (event) => {
    if (conn.closedIntentionally || conn.ws !== ws) return
    try {
      const parsed = JSON.parse(event.data as string) as RealtimeOrderMessage
      if (parsed.type === 'connected' || parsed.type === 'pong') return
      for (const sub of conn.subscribers) {
        try {
          sub.onMessage?.(parsed)
        } catch {
          // isolate subscriber errors
        }
      }
    } catch {
      // ignore malformed frames
    }
  }

  ws.onerror = () => {
    // onclose always follows onerror and handles state + reconnect
  }

  ws.onclose = () => {
    if (conn.ws === ws) {
      conn.ws = null
    }
    if (conn.pingTimer !== null) {
      window.clearInterval(conn.pingTimer)
      conn.pingTimer = null
    }
    notifyStatus(conn, false)
    if (!conn.closedIntentionally && conn.subscribers.size > 0) {
      scheduleReconnect(conn)
    }
  }
}

/**
 * Subscribe to the shared, auto-reconnecting `/ws/orders` WebSocket for `token`.
 * Multiple components in the same tab reuse one underlying socket.
 */
export function subscribeOrdersRealtime(
  token: string,
  handlers: RealtimeOrderHandlers,
): () => void {
  let conn = connections.get(token)
  if (!conn) {
    conn = {
      token,
      ws: null,
      connected: false,
      hasConnectedOnce: false,
      reconnectAttempt: 0,
      reconnectTimer: null,
      pingTimer: null,
      closedIntentionally: false,
      subscribers: new Set(),
    }
    connections.set(token, conn)
  }

  conn.closedIntentionally = false
  conn.subscribers.add(handlers)
  handlers.onStatusChange?.(conn.connected)

  if (!conn.ws && conn.reconnectTimer === null) {
    openSocket(conn)
  }

  return () => {
    const active = connections.get(token)
    if (!active) return
    active.subscribers.delete(handlers)
    if (active.subscribers.size === 0) {
      active.closedIntentionally = true
      clearTimers(active)
      const sock = active.ws
      active.ws = null
      active.connected = false
      connections.delete(token)
      try {
        sock?.close()
      } catch {
        // ignore close errors
      }
    }
  }
}

/** Test-only helper to clear any lingering shared connections between Vitest cases. */
export function __resetRealtimeConnectionsForTest(): void {
  for (const conn of connections.values()) {
    conn.closedIntentionally = true
    clearTimers(conn)
    try {
      conn.ws?.close()
    } catch {
      // ignore
    }
  }
  connections.clear()
}
