import React from 'react'
import { HiMiniCheckCircle, HiMiniExclamationTriangle, HiMiniStar, HiMiniShieldCheck } from 'react-icons/hi2'
import { TbLeaf, TbFlame } from 'react-icons/tb'
import { formatAllergenLabel } from '../../lib/format'

interface BadgeProps {
  children: React.ReactNode
  variant?: 'default' | 'oat' | 'success' | 'warning' | 'error' | 'primary'
  className?: string
  mono?: boolean
}

const VARIANT_MAP: Record<NonNullable<BadgeProps['variant']>, string> = {
  default: 'bg-surface-elevated text-on-surface border border-border-subtle',
  oat: 'bg-surface-oat text-on-surface-muted border border-border-subtle',
  success: 'bg-success-container text-on-success-container border border-success/20',
  warning: 'bg-warning-container text-on-warning-container border border-warning/25',
  error: 'bg-error-container text-on-error-container border border-error/20',
  primary: 'bg-surface-tint text-primary border border-primary/20',
}

export function Badge({ children, variant = 'default', className = '', mono = false }: BadgeProps) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold leading-4 whitespace-nowrap ${
        mono ? 'font-mono tabular-nums' : 'font-label'
      } ${VARIANT_MAP[variant]} ${className}`}
    >
      {children}
    </span>
  )
}

export function VegIndicator({ vegType }: { vegType: 'veg' | 'egg' | 'nonveg' | string }) {
  const isVeg = vegType === 'veg'
  const isEgg = vegType === 'egg'
  const borderClass = isVeg ? 'border-success' : isEgg ? 'border-warning' : 'border-error'
  const dotClass = isVeg ? 'bg-success' : isEgg ? 'bg-warning' : 'bg-error'
  const label = isVeg ? 'Vegetarian' : isEgg ? 'Contains Egg' : 'Non-Vegetarian'
  return (
    <span
      title={label}
      aria-label={label}
      className={`inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[3px] border ${borderClass}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${dotClass}`} />
    </span>
  )
}

export function DietBadge({ vegType, jainFriendly }: { vegType: string; jainFriendly?: boolean }) {
  if (jainFriendly && vegType === 'veg') {
    return (
      <Badge variant="success">
        <TbLeaf className="h-3 w-3" />
        Jain
      </Badge>
    )
  }
  if (vegType === 'veg') {
    return (
      <Badge variant="success">
        <HiMiniCheckCircle className="h-3 w-3" />
        Veg
      </Badge>
    )
  }
  if (vegType === 'egg') {
    return <Badge variant="warning">Egg</Badge>
  }
  return <Badge variant="error">Non-Veg</Badge>
}

export function AllergenBadge({ allergen }: { allergen: string }) {
  return (
    <Badge variant="error">
      <HiMiniExclamationTriangle className="h-3 w-3" />
      {formatAllergenLabel(allergen)}
    </Badge>
  )
}

export function SafeVerifiedBadge({ label = 'Allergen Safe' }: { label?: string }) {
  return (
    <Badge variant="success">
      <HiMiniShieldCheck className="h-3 w-3" />
      {label}
    </Badge>
  )
}

export function RatingBadge({ rating }: { rating: number }) {
  if (!rating || rating <= 0) {
    return (
      <Badge variant="oat">
        New
      </Badge>
    )
  }
  return (
    <Badge variant="warning" mono>
      <HiMiniStar className="h-3 w-3 text-warning" />
      {rating.toFixed(1)}
    </Badge>
  )
}

export function SpiceBadge({ level }: { level: number }) {
  if (level <= 0) return null
  return (
    <Badge variant={level >= 4 ? 'primary' : 'oat'} mono>
      <TbFlame className="h-3 w-3" />
      {level}/5
    </Badge>
  )
}
