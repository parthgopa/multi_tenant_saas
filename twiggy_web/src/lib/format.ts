import type { OrderStatus } from '../types/api'

export function formatINR(amount: number | null | undefined): string {
  if (amount == null || Number.isNaN(amount)) return '₹0'
  return `₹${Math.round(amount).toLocaleString('en-IN')}`
}

export function formatEta(minutes: number | null | undefined): string {
  if (minutes == null || minutes <= 0) return '—'
  return `${Math.round(minutes)} min`
}

export function formatAllergenLabel(allergen: string): string {
  const map: Record<string, string> = {
    peanut: 'Peanut',
    tree_nut: 'Tree Nut',
    dairy: 'Dairy',
    gluten: 'Gluten',
    soy: 'Soy',
    egg: 'Egg',
    shellfish: 'Shellfish',
  }
  return map[allergen.toLowerCase()] ?? allergen.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
}

export function formatDietLabel(diet: string): string {
  const map: Record<string, string> = {
    veg: '100% Veg',
    jain: 'Jain',
    eggetarian: 'Eggetarian',
    nonveg: 'Non-Veg',
  }
  return map[diet.toLowerCase()] ?? diet
}

export function formatOrderStatus(status: OrderStatus | string): string {
  const map: Record<string, string> = {
    PLACED: 'Placed',
    ACCEPTED: 'Accepted',
    PREPARING: 'Preparing',
    OUT_FOR_DELIVERY: 'Out for Delivery',
    DELIVERED: 'Delivered',
    CANCELLED: 'Cancelled',
  }
  return map[status] ?? status.replace(/_/g, ' ')
}

export const ORDER_STEPS: OrderStatus[] = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
]

export function getOrderStepIndex(status: OrderStatus | string): number {
  const idx = ORDER_STEPS.indexOf(status as OrderStatus)
  return idx >= 0 ? idx : 0
}

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const diffSec = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000))
  if (diffSec < 60) return 'Just now'
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`
  return date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
}

export function formatTimeShort(iso: string | null | undefined): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })
}

export function buildWsUrl(path: string): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${protocol}//${window.location.host}${path.startsWith('/') ? path : `/${path}`}`
}

export function formatSpiceDots(level: number): string {
  const clamped = Math.max(0, Math.min(5, Math.round(level)))
  return '●'.repeat(clamped) + '○'.repeat(Math.max(0, 5 - clamped))
}
