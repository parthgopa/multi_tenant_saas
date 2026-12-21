import { useState } from 'react'
import {
  HiMiniExclamationTriangle,
  HiMiniMapPin,
  HiMiniShieldCheck,
  HiMiniXMark,
} from 'react-icons/hi2'
import { TbClock, TbReceipt } from 'react-icons/tb'
import { formatINR } from '../../lib/format'
import type { OrderPreview } from '../../types/api'
import { Badge } from '../ui/Badge'
import { Button } from '../ui/Button'
import { FoodThumb } from '../ui/FoodThumb'

interface OrderConfirmModalProps {
  preview: OrderPreview
  loading?: boolean
  onClose: () => void
  onConfirm: (highValueConfirmed: boolean) => Promise<void> | void
}

export function OrderConfirmModal({
  preview,
  loading = false,
  onClose,
  onConfirm,
}: OrderConfirmModalProps) {
  const [secondConfirmStep, setSecondConfirmStep] = useState(false)
  const needsDoubleConfirm = preview.requires_high_value_confirm

  const handlePrimaryClick = async () => {
    if (needsDoubleConfirm && !secondConfirmStep) {
      setSecondConfirmStep(true)
      return
    }
    await onConfirm(needsDoubleConfirm && secondConfirmStep)
  }

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-on-surface/40 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-order-title"
    >
      <div className="w-full max-w-lg animate-fade-up overflow-hidden rounded-2xl border border-border-subtle bg-surface-elevated shadow-[var(--shadow-float)]">
        <div className="flex items-start justify-between border-b border-border-subtle bg-surface px-6 py-4">
          <div>
            <div className="flex items-center gap-2">
              <TbReceipt className="h-5 w-5 text-primary" />
              <h2 id="confirm-order-title" className="font-headline text-[20px] font-semibold text-on-surface">
                {secondConfirmStep ? 'Final High-Value Confirmation' : 'Confirm Your Order'}
              </h2>
            </div>
            <p className="mt-1 text-[13px] text-on-surface-muted">
              {preview.restaurant_name} ·{' '}
              <span className="font-mono text-[11px]">{preview.confirmation_id}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close confirmation modal"
            className="rounded-lg p-1 text-on-surface-muted hover:bg-surface-oat hover:text-on-surface"
          >
            <HiMiniXMark className="h-5 w-5" />
          </button>
        </div>

        <div className="max-h-[65vh] overflow-y-auto px-6 py-5 space-y-4 scrollbar-thin">
          {needsDoubleConfirm && (
            <div className="rounded-xl border border-warning/40 bg-warning-container p-3.5 text-[13px] text-on-warning-container">
              <div className="flex items-center gap-2 font-semibold">
                <HiMiniExclamationTriangle className="h-4 w-4 text-warning shrink-0" />
                {secondConfirmStep
                  ? `Confirm once more to place ${formatINR(preview.total_amount)} order`
                  : `Order exceeds ${formatINR(preview.high_value_threshold_inr)}`}
              </div>
              <p className="mt-1 text-[12px] leading-relaxed">
                {secondConfirmStep
                  ? 'This is your second and final confirmation. Clicking the button below submits this order immediately.'
                  : 'For your safety, Twiggy Genie enforces a code-verified two-step confirmation for orders above ₹2,000.'}
              </p>
            </div>
          )}

          <div className="space-y-2">
            {preview.items.map((item) => (
              <div
                key={item.dish_id}
                className="flex items-center justify-between gap-3 border-b border-border-subtle/70 pb-2 text-[13px]"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <FoodThumb
                    src={item.image_url}
                    alt={item.dish_name}
                    kind="dish"
                    className="h-9 w-9 shrink-0 rounded-lg object-cover border border-border-subtle"
                  />
                  <div className="min-w-0">
                    <span className="font-semibold text-on-surface">{item.quantity}×</span>{' '}
                    <span className="text-on-surface">{item.dish_name}</span>
                  </div>
                </div>
                <span className="shrink-0 font-mono tabular-nums text-on-surface">
                  {formatINR(item.line_total)}
                </span>
              </div>
            ))}
          </div>

          <div className="space-y-1.5 rounded-xl bg-surface-oat/60 p-3.5 text-[13px]">
            <div className="flex justify-between text-on-surface-muted">
              <span>Subtotal</span>
              <span className="font-mono tabular-nums">{formatINR(preview.subtotal)}</span>
            </div>
            <div className="flex justify-between text-on-surface-muted">
              <span>Delivery fee</span>
              <span className="font-mono tabular-nums">{formatINR(preview.delivery_fee)}</span>
            </div>
            <div className="flex justify-between text-on-surface-muted">
              <span>Taxes (5% GST)</span>
              <span className="font-mono tabular-nums">{formatINR(preview.taxes)}</span>
            </div>
            <div className="flex justify-between border-t border-border-strong pt-2 text-[15px] font-semibold text-on-surface">
              <span>Total Amount</span>
              <span className="font-mono tabular-nums">{formatINR(preview.total_amount)}</span>
            </div>
          </div>

          <div className="flex flex-col gap-2 rounded-xl border border-border-subtle bg-surface p-3.5 text-[12px] text-on-surface-muted">
            <div className="flex items-center gap-2">
              <HiMiniMapPin className="h-4 w-4 text-primary shrink-0" />
              <span className="text-on-surface font-medium">{preview.delivery_address}</span>
              <Badge variant="success" className="ml-auto">
                <HiMiniShieldCheck className="h-3 w-3" />
                Locked
              </Badge>
            </div>
            <div className="flex items-center gap-2">
              <TbClock className="h-4 w-4 text-primary shrink-0" />
              <span>Estimated arrival in {preview.eta_minutes} minutes</span>
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2.5 border-t border-border-subtle bg-surface px-6 py-4">
          <Button variant="secondary" onClick={onClose} disabled={loading}>
            Cancel
          </Button>
          <Button variant="primary" loading={loading} onClick={handlePrimaryClick}>
            {needsDoubleConfirm && !secondConfirmStep
              ? 'Continue to Final Confirm'
              : needsDoubleConfirm
                ? `Yes, Confirm & Pay ${formatINR(preview.total_amount)}`
                : `Yes, Place Order · ${formatINR(preview.total_amount)}`}
          </Button>
        </div>
      </div>
    </div>
  )
}
