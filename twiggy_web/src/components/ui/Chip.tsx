import React from 'react'

interface ChipProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  active?: boolean
  tone?: 'default' | 'success' | 'error' | 'primary'
}

export function Chip({
  children,
  active = false,
  tone = 'default',
  className = '',
  type = 'button',
  ...props
}: ChipProps) {
  let styles = 'bg-surface-elevated text-on-surface border border-border-subtle hover:bg-surface-oat'
  if (active) {
    if (tone === 'success') {
      styles = 'bg-success-container text-on-success-container border border-success/40'
    } else if (tone === 'error') {
      styles = 'bg-error-container text-on-error-container border border-error/40'
    } else if (tone === 'primary') {
      styles = 'bg-surface-tint text-primary border border-primary/40'
    } else {
      styles = 'bg-primary text-on-primary border border-primary shadow-xs'
    }
  }
  return (
    <button
      type={type}
      aria-pressed={active}
      className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] font-semibold transition-colors duration-150 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${styles} ${className}`}
      {...props}
    >
      {children}
    </button>
  )
}
