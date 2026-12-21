import {
  HiMiniCheckCircle,
  HiMiniExclamationTriangle,
  HiMiniMapPin,
  HiMiniShieldCheck,
} from 'react-icons/hi2'
import { TbClock, TbReceipt } from 'react-icons/tb'
import { formatEta, formatINR } from '../../lib/format'
import type { OrderPreview } from '../../types/api'
import { Badge, VegIndicator } from '../ui/Badge'
import { Button } from '../ui/Button'
import { FoodThumb } from '../ui/FoodThumb'

interface OrderPreviewCardProps {
  preview: OrderPreview
  loading?: boolean
  confirmed?: boolean
  highValuePrompted?: boolean
  onConfirm: (highValue: boolean) => void
  onEdit?: () => void
}

export function OrderPreviewCard({
  preview,
  loading = false,
  confirmed = false,
  highValuePrompted = false,
  onConfirm,
  onEdit,
}: OrderPreviewCardProps) {
  const needsDouble = Boolean(preview.requires_high_value_confirm)
  const threshold = preview.high_value_threshold_inr || 2000

  const buttonLabel = needsDouble
    ? highValuePrompted
      ? 'Yes, Confirm & Place'
      : 'Continue to Final Confirm'
    : 'Yes, Place Order'

  return (
    <div className="mt-3 overflow-hidden rounded-2xl border border-border-subtle bg-surface-elevated shadow-[var(--shadow-card)]">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle bg-surface px-4 py-3">
        <div className="flex items-center gap-2.5 min-w-0">
          {preview.restaurant_image_url ? (
            <FoodThumb
              src={preview.restaurant_image_url}
              alt={preview.restaurant_name}
              kind="restaurant"
              className="h-9 w-9 shrink-0 rounded-lg object-cover border border-border-subtle"
            />
          ) : (
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-surface-tint text-primary">
              <TbReceipt className="h-4 w-4" />
            </span>
          )}
          <div className="min-w-0">
            <p className="truncate text-[13.5px] font-semibold text-on-surface">
              {preview.restaurant_name}
            </p>
            <p className="text-[11px] text-on-surface-muted">Verified Order Preview</p>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <Badge variant="oat" mono>
            {preview.confirmation_id}
          </Badge>
          {confirmed && (
            <Badge variant="success">
              <HiMiniCheckCircle className="h-3 w-3" />
              Confirmed
            </Badge>
          )}
        </div>
      </div>

      <div className="space-y-3 p-4">
        {/* High-Value Warning Banner */}
        {needsDouble && !confirmed && (
          <div className="flex items-start gap-2.5 rounded-xl border border-warning/40 bg-warning-container p-3 text-[12px] text-on-warning-container">
            <HiMiniExclamationTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
            <div>
              <p className="font-semibold">
                {highValuePrompted
                  ? `Final confirmation required for ${formatINR(preview.total_amount)}`
                  : `High-value order (> ${formatINR(threshold)})`}
              </p>
              <p className="mt-0.5 leading-relaxed opacity-90">
                {highValuePrompted
                  ? 'Click "Yes, Confirm & Place" to complete your second code-enforced confirmation.'
                  : 'For your protection, Twiggy Genie enforces a two-step confirmation rule whenever an order exceeds ₹2,000.'}
              </p>
            </div>
          </div>
        )}

        {/* Itemized List */}
        <div className="divide-y divide-border-subtle/70">
          {preview.items.map((item) => (
            <div key={item.dish_id} className="flex items-center justify-between gap-3 py-2 text-[13px]">
              <div className="flex min-w-0 items-center gap-2">
                <FoodThumb
                  src={item.image_url}
                  alt={item.dish_name}
                  kind="dish"
                  className="h-9 w-9 shrink-0 rounded-lg object-cover border border-border-subtle"
                />
                <VegIndicator vegType={item.veg_type} />
                <span className="font-mono text-[12px] font-semibold text-on-surface-muted">
                  {item.quantity}×
                </span>
                <span className="truncate font-medium text-on-surface">{item.dish_name}</span>
              </div>
              <span className="shrink-0 font-mono text-[12.5px] tabular-nums text-on-surface">
                {formatINR(item.line_total)}
              </span>
            </div>
          ))}
        </div>

        {/* Bill Summary */}
        <div className="space-y-1 rounded-xl border border-border-subtle/80 bg-surface-oat/55 p-3 text-[12.5px]">
          <div className="flex justify-between text-on-surface-muted">
            <span>Subtotal</span>
            <span className="font-mono tabular-nums">{formatINR(preview.subtotal)}</span>
          </div>
          <div className="flex justify-between text-on-surface-muted">
            <span>Delivery fee</span>
            <span className="font-mono tabular-nums">{formatINR(preview.delivery_fee)}</span>
          </div>
          <div className="flex justify-between text-on-surface-muted">
            <span>GST (5%)</span>
            <span className="font-mono tabular-nums">{formatINR(preview.taxes)}</span>
          </div>
          <div className="flex justify-between border-t border-border-strong pt-2 text-[14px] font-semibold text-on-surface">
            <span>Total</span>
            <span className="font-mono tabular-nums">{formatINR(preview.total_amount)}</span>
          </div>
        </div>

        {/* Locked Address + ETA */}
        <div className="flex flex-col gap-1.5 rounded-xl border border-border-subtle bg-surface px-3 py-2.5 text-[12px]">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5 text-on-surface">
              <HiMiniMapPin className="h-3.5 w-3.5 shrink-0 text-primary" />
              <span className="truncate font-medium">{preview.delivery_address}</span>
            </div>
            <Badge variant="success" className="shrink-0">
              <HiMiniShieldCheck className="h-3 w-3" />
              Locked
            </Badge>
          </div>
          <div className="flex items-center gap-1.5 text-on-surface-muted">
            <TbClock className="h-3.5 w-3.5 shrink-0 text-primary" />
            <span>
              ETA{' '}
              <span className="font-mono font-semibold text-on-surface tabular-nums">
                {formatEta(preview.eta_minutes)}
              </span>
            </span>
          </div>
        </div>

        {/* Warnings */}
        {preview.warnings && preview.warnings.length > 0 && (
          <div className="space-y-1">
            {preview.warnings.map((w) => (
              <p key={w} className="text-[11.5px] text-on-warning-container">
                • {w}
              </p>
            ))}
          </div>
        )}

        {/* Actions */}
        {!confirmed && (
          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            {onEdit && (
              <Button variant="secondary" size="sm" onClick={onEdit} disabled={loading}>
                Edit Cart
              </Button>
            )}
            <Button
              variant="primary"
              size="sm"
              loading={loading}
              onClick={() => onConfirm(needsDouble && highValuePrompted)}
            >
              {buttonLabel}
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}
