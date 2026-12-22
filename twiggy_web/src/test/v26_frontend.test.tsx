import '@testing-library/jest-dom/vitest'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import {
  formatAllergenLabel,
  formatDietLabel,
  formatEta,
  formatINR,
  formatOrderStatus,
  getOrderStepIndex,
} from '../lib/format'
import {
  ALL_LOCAL_IMAGES,
  AUTH_HERO_IMAGE,
  getCuisineImage,
  resolveDishImage,
  resolveRestaurantImage,
} from '../lib/images'
import { ApiError, apiRequest } from '../lib/api'
import {
  __resetRealtimeConnectionsForTest,
  subscribeOrdersRealtime,
} from '../lib/realtime'
import { CUISINES, type OrderPreview } from '../types/api'
import { Badge, DietBadge, AllergenBadge, SafeVerifiedBadge } from '../components/ui/Badge'
import { FoodThumb } from '../components/ui/FoodThumb'
import { ToolTracePill } from '../components/genie/ToolTracePill'
import { OrderPreviewCard } from '../components/genie/OrderPreviewCard'

describe('format helpers', () => {
  it('formats INR currency with Indian numbering', () => {
    expect(formatINR(0)).toBe('₹0')
    expect(formatINR(343)).toBe('₹343')
    expect(formatINR(2450)).toBe('₹2,450')
    expect(formatINR(125000)).toBe('₹1,25,000')
    expect(formatINR(null)).toBe('₹0')
  })

  it('formats ETA, diet, allergen, and order status steps', () => {
    expect(formatEta(25)).toBe('25 min')
    expect(formatEta(null)).toBe('—')
    expect(formatDietLabel('veg')).toBe('100% Veg')
    expect(formatDietLabel('jain')).toBe('Jain')
    expect(formatAllergenLabel('tree_nut')).toBe('Tree Nut')
    expect(formatOrderStatus('OUT_FOR_DELIVERY')).toBe('Out for Delivery')
    expect(getOrderStepIndex('PLACED')).toBe(0)
    expect(getOrderStepIndex('PREPARING')).toBe(2)
    expect(getOrderStepIndex('DELIVERED')).toBe(4)
  })
})

describe('local Stitch image mapping (zero hotlinks)', () => {
  it('maps every official dataset cuisine strictly to local /images/*.jpg assets', () => {
    expect(AUTH_HERO_IMAGE).toBe('/images/auth_culinary_hero.jpg')
    for (const cuisine of CUISINES) {
      const path = getCuisineImage(cuisine)
      expect(path.startsWith('/images/')).toBe(true)
      expect(path.endsWith('.jpg')).toBe(true)
      expect(ALL_LOCAL_IMAGES).toContain(path)
      expect(path).not.toMatch(/^https?:\/\//)
    }
    expect(getCuisineImage('Unknown Fusion')).toBe('/images/food_north_thali.jpg')
  })

  it('prefers real PostgreSQL /api/media WebP URLs and falls back on error', () => {
    expect(resolveRestaurantImage('/api/media/rest_R001', 'South Indian')).toBe(
      '/api/media/rest_R001',
    )
    expect(resolveRestaurantImage(null, 'South Indian')).toBe('/images/food_dosa_junction.jpg')
    expect(resolveDishImage('/api/media/dish_masala_dosa', 'South Indian')).toBe(
      '/api/media/dish_masala_dosa',
    )
    expect(resolveDishImage('', 'Biryani')).toBe('/images/food_biryani_house.jpg')

    render(
      <FoodThumb
        src="/api/media/rest_MISSING"
        alt="Fallback Kitchen"
        kind="restaurant"
        cuisine="Chinese"
      />,
    )
    const img = screen.getByRole('img', { name: 'Fallback Kitchen' })
    expect(img).toHaveAttribute('src', '/api/media/rest_MISSING')
    fireEvent.error(img)
    expect(img).toHaveAttribute('src', '/images/food_asian_wok.jpg')
  })
})

describe('apiRequest & GuardrailError parsing', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.restoreAllMocks()
  })

  it('injects Authorization Bearer token and parses GuardrailError with safe_alternatives', async () => {
    localStorage.setItem('twiggy_genie_jwt', 'tok_abc123')
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error_code: 'ALLERGEN_BLOCKED',
          message: 'Contains peanut.',
          details: {
            matched_allergens: ['peanut'],
            safe_alternatives: [
              {
                dish_id: 'D0001',
                name: 'Mysore Masala Dosa',
                restaurant_id: 'R001',
                restaurant_name: 'Chaat Hub 1',
                price: 343,
                veg_type: 'veg',
                jain_friendly: false,
                spice_level: 4,
                rating: 4.1,
              },
            ],
          },
        }),
        { status: 400, headers: { 'Content-Type': 'application/json' } },
      ),
    )

    await expect(
      apiRequest('/api/cart/items', { method: 'POST', body: { dish_id: 'D0003', quantity: 1 } }),
    ).rejects.toMatchObject({
      name: 'ApiError',
      status: 400,
      errorCode: 'ALLERGEN_BLOCKED',
    })

    const sentHeaders = fetchSpy.mock.calls[0]?.[1]?.headers as Headers
    expect(sentHeaders.get('Authorization')).toBe('Bearer tok_abc123')

    const err = new ApiError(400, 'Blocked', 'ALLERGEN_BLOCKED', {
      safe_alternatives: [
        {
          dish_id: 'D0001',
          name: 'Mysore Masala Dosa',
          restaurant_id: 'R001',
          restaurant_name: 'Chaat Hub 1',
          price: 343,
          veg_type: 'veg',
          jain_friendly: false,
          spice_level: 4,
          rating: 4.1,
        },
      ],
    })
    expect(err.safeAlternatives).toHaveLength(1)
    expect(err.safeAlternatives[0].dish_id).toBe('D0001')
  })
})

describe('Stitch UI components', () => {
  it('renders semantic Badge, DietBadge, AllergenBadge, and SafeVerifiedBadge', () => {
    render(
      <div>
        <Badge variant="primary">Featured</Badge>
        <DietBadge vegType="veg" jainFriendly />
        <AllergenBadge allergen="peanut" />
        <SafeVerifiedBadge />
      </div>,
    )
    expect(screen.getByText('Featured')).toBeInTheDocument()
    expect(screen.getByText('Jain')).toBeInTheDocument()
    expect(screen.getByText('Peanut')).toBeInTheDocument()
    expect(screen.getByText('Allergen Safe')).toBeInTheDocument()
  })

  it('expands ToolTracePill to display tool latency and status', () => {
    render(
      <ToolTracePill
        traces={[
          { tool: 'search_restaurants', ok: true, latency_ms: 42.5, args: { city: 'Bengaluru' } },
          { tool: 'add_to_cart', ok: false, error_code: 'ALLERGEN_BLOCKED', latency_ms: 18.2 },
        ]}
      />,
    )
    const trigger = screen.getByRole('button')
    expect(trigger.textContent).toContain('2')
    fireEvent.click(trigger)
    expect(screen.getByText('43 ms')).toBeInTheDocument()
    expect(screen.getByText('18 ms')).toBeInTheDocument()
    expect(screen.getByText('ALLERGEN_BLOCKED')).toBeInTheDocument()
  })

  it('enforces two-step confirmation UI for > ₹2,000 orders in OrderPreviewCard', () => {
    const onConfirm = vi.fn()
    const hvPreview: OrderPreview = {
      confirmation_id: 'conf_hv_test_123',
      expires_at: new Date(Date.now() + 300_000).toISOString(),
      restaurant_id: 'R001',
      restaurant_name: 'Chaat Hub 1',
      items: [
        {
          dish_id: 'D0001',
          dish_name: 'Mysore Masala Dosa',
          veg_type: 'veg',
          jain_friendly: false,
          spice_level: 4,
          allergens: [],
          unit_price: 343,
          quantity: 10,
          line_total: 3430,
          prep_minutes: 10,
        },
      ],
      subtotal: 3430,
      delivery_fee: 29,
      taxes: 172,
      total_amount: 3631,
      eta_minutes: 28,
      delivery_address: '100 Feet Road, Indiranagar, Bengaluru',
      requires_high_value_confirm: true,
      high_value_threshold_inr: 2000,
      warnings: [],
    }

    const { rerender } = render(
      <OrderPreviewCard preview={hvPreview} highValuePrompted={false} onConfirm={onConfirm} />,
    )
    const firstBtn = screen.getByRole('button', { name: /Continue to Final Confirm/i })
    fireEvent.click(firstBtn)
    expect(onConfirm).toHaveBeenCalledWith(false)

    rerender(
      <OrderPreviewCard preview={hvPreview} highValuePrompted={true} onConfirm={onConfirm} />,
    )
    const secondBtn = screen.getByRole('button', { name: /Yes, Confirm & Place/i })
    fireEvent.click(secondBtn)
    expect(onConfirm).toHaveBeenCalledWith(true)
  })
})

describe('shared auto-reconnecting orders WebSocket manager', () => {
  beforeEach(() => {
    __resetRealtimeConnectionsForTest()
    vi.useFakeTimers()
  })

  it('reuses one WebSocket across multiple subscribers and auto-reconnects after drops', () => {
    const sockets: FakeSocket[] = []
    class FakeSocket {
      static CONNECTING = 0
      static OPEN = 1
      static CLOSING = 2
      static CLOSED = 3
      readyState = FakeSocket.CONNECTING
      onopen: (() => void) | null = null
      onmessage: ((e: { data: string }) => void) | null = null
      onerror: (() => void) | null = null
      onclose: (() => void) | null = null
      sent: string[] = []
      url: string
      constructor(url: string) {
        this.url = url
        sockets.push(this)
      }
      send(data: string) {
        this.sent.push(data)
      }
      close() {
        this.readyState = FakeSocket.CLOSED
        this.onclose?.()
      }
      triggerOpen() {
        this.readyState = FakeSocket.OPEN
        this.onopen?.()
      }
      triggerMessage(obj: unknown) {
        this.onmessage?.({ data: JSON.stringify(obj) })
      }
      triggerUnexpectedDrop() {
        this.readyState = FakeSocket.CLOSED
        this.onclose?.()
      }
    }

    vi.stubGlobal('WebSocket', FakeSocket)

    const receivedA: unknown[] = []
    const receivedB: unknown[] = []
    const statuses: boolean[] = []
    const reconnectSpy = vi.fn()

    const unsubA = subscribeOrdersRealtime('tok-shared', {
      onStatusChange: (c) => statuses.push(c),
      onMessage: (m) => receivedA.push(m),
      onReconnect: reconnectSpy,
    })
    const unsubB = subscribeOrdersRealtime('tok-shared', {
      onMessage: (m) => receivedB.push(m),
    })

    // Only ONE underlying socket opened for both subscribers
    expect(sockets).toHaveLength(1)
    sockets[0].triggerOpen()
    expect(statuses.at(-1)).toBe(true)
    expect(reconnectSpy).not.toHaveBeenCalled()

    // Fan-out to both subscribers
    sockets[0].triggerMessage({
      type: 'order_status_updated',
      data: { id: 101, order_id: 'ORD-1', payload: { status: 'PREPARING' } },
    })
    expect(receivedA).toHaveLength(1)
    expect(receivedB).toHaveLength(1)

    // Simulate backend reload / unexpected socket drop -> auto-reconnects after backoff
    sockets[0].triggerUnexpectedDrop()
    expect(statuses.at(-1)).toBe(false)

    vi.advanceTimersByTime(1100)
    expect(sockets).toHaveLength(2)
    sockets[1].triggerOpen()
    expect(statuses.at(-1)).toBe(true)
    expect(reconnectSpy).toHaveBeenCalledTimes(1)

    // Unsubscribing first keeps socket open; unsubscribing last closes cleanly
    unsubA()
    expect(sockets[1].readyState).toBe(FakeSocket.OPEN)
    unsubB()
    expect(sockets[1].readyState).toBe(FakeSocket.CLOSED)

    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
})
