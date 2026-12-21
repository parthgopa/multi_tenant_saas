import React from 'react'
import { TbLoader2 } from 'react-icons/tb'

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'success'
type ButtonSize = 'sm' | 'md' | 'lg'

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
  loading?: boolean
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'bg-primary hover:bg-primary-hover text-on-primary shadow-sm disabled:bg-surface-oat disabled:text-on-surface-muted disabled:border disabled:border-border-subtle',
  secondary:
    'bg-surface-elevated hover:bg-surface-oat text-on-surface border border-border-subtle disabled:opacity-50',
  ghost: 'bg-transparent hover:bg-surface-oat text-on-surface-muted hover:text-on-surface disabled:opacity-50',
  danger:
    'bg-error-container hover:bg-error text-on-error-container hover:text-on-error border border-error/25 disabled:opacity-50',
  success:
    'bg-success hover:bg-on-success-container text-on-success shadow-sm disabled:opacity-50',
}

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: 'h-8 px-3 text-[12px] rounded-md gap-1.5',
  md: 'h-10 px-4 text-[13px] rounded-xl gap-2',
  lg: 'h-11 px-5 text-[14px] rounded-xl gap-2',
}

export function Button({
  children,
  variant = 'primary',
  size = 'md',
  loading = false,
  disabled,
  className = '',
  type = 'button',
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled || loading}
      className={`inline-flex items-center justify-center font-label font-semibold transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-not-allowed ${VARIANT_CLASSES[variant]} ${SIZE_CLASSES[size]} ${className}`}
      {...props}
    >
      {loading && <TbLoader2 className="h-4 w-4 animate-spin" />}
      {children}
    </button>
  )
}
