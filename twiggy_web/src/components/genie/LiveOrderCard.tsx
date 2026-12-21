import {
  HiMiniCheckCircle,
  HiMiniXCircle,
} from 'react-icons/hi2'
import { TbArrowRight, TbBike } from 'react-icons/tb'
import { formatOrderStatus, formatTimeShort, getOrderStepIndex, ORDER_STEPS } from '../../lib/format'
import type { GenieOrderEventData } from '../../types/api'
import { Badge } from '../ui/Badge'

interface LiveOrderCardProps {
  event: GenieOrderEventData
  onViewOrders?: () => void
}

const STEP_LABELS: Record<string, string> = {
  PLACED: 'Placed',
  ACCEPTED: 'Accepted',
  PREPARING: 'Preparing',
  OUT_FOR_DELIVERY: 'On the Way',
  DELIVERED: 'Delivered',
}

export function LiveOrderCard({ event, onViewOrders }: LiveOrderCardProps) {
  const isCancelled = event.status === 'CANCELLED'
  const isDelivered = event.status === 'DELIVERED'
  const activeIdx = getOrderStepIndex(event.status)

  return (
    <div className="my-1 overflow-hidden rounded-2xl border border-border-subtle bg-surface-elevated shadow-[var(--shadow-card)]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle bg-surface px-4 py-2.5">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
              isCancelled
                ? 'bg-error-container text-error'
                : isDelivered
                  ? 'bg-success-container text-success'
                  : 'bg-surface-tint text-primary'
            }`}
          >
            {isCancelled ? (
              <HiMiniXCircle className="h-4 w-4" />
            ) : isDelivered ? (
              <HiMiniCheckCircle className="h-4 w-4" />
            ) : (
              <TbBike className="h-4 w-4" />
            )}
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <p className="truncate text-[13px] font-semibold text-on-surface">
                {event.title || `Order ${formatOrderStatus(event.status)}`}
              </p>
              <span className="font-mono text-[10.5px] text-on-surface-muted tabular-nums">
                {event.order_id}
              </span>
            </div>
            {event.restaurant_name && (
              <p className="truncate text-[11px] text-on-surface-muted">{event.restaurant_name}</p>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2">
          {event.created_at && (
            <span className="font-mono text-[10.5px] text-on-surface-muted tabular-nums">
              {formatTimeShort(event.created_at)}
            </span>
          )}
          <Badge
            variant={isCancelled ? 'error' : isDelivered ? 'success' : 'primary'}
            mono
          >
            {formatOrderStatus(event.status)}
          </Badge>
        </div>
      </div>

      <div className="px-4 py-3 space-y-3">
        {event.message && (
          <p className="text-[12.5px] leading-relaxed text-on-surface-muted">{event.message}</p>
        )}

        {!isCancelled ? (
          <div className="flex items-center justify-between gap-1">
            {ORDER_STEPS.map((step, idx) => {
              const done = idx < activeIdx || (isDelivered && idx === activeIdx)
              const current = idx === activeIdx && !isDelivered
              return (
                <div key={step} className="flex flex-1 items-center last:flex-none">
                  <div className="flex flex-col items-center gap-1">
                    <span
                      className={`flex h-5 w-5 items-center justify-center rounded-full border text-[10px] font-semibold transition-colors ${
                        done
                          ? 'border-success bg-success text-on-success'
                          : current
                            ? 'border-primary bg-surface-tint text-primary ring-2 ring-primary/20'
                            : 'border-border-strong bg-surface text-on-surface-muted'
                      }`}
                    >
                      {done ? <HiMiniCheckCircle className="h-3.5 w-3.5" /> : idx + 1}
                    </span>
                    <span
                      className={`hidden sm:block text-[9.5px] font-semibold whitespace-nowrap ${
                        done || current ? 'text-on-surface' : 'text-on-surface-muted/70'
                      }`}
                    >
                      {STEP_LABELS[step]}
                    </span>
                  </div>
                  {idx < ORDER_STEPS.length - 1 && (
                    <div
                      className={`mx-1 h-0.5 flex-1 rounded-full ${
                        idx < activeIdx ? 'bg-success' : 'bg-border-subtle'
                      }`}
                    />
                  )}
                </div>
              )
            })}
          </div>
        ) : (
          <div className="rounded-xl border border-error/25 bg-error-container px-3 py-2 text-[12px] font-medium text-on-error-container">
            This order was cancelled. Any active tracking has stopped.
          </div>
        )}

        {onViewOrders && (
          <div className="flex justify-end">
            <button
              type="button"
              onClick={onViewOrders}
              className="inline-flex items-center gap-1 text-[12px] font-semibold text-primary hover:text-primary-hover"
            >
              View in Orders
              <TbArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
