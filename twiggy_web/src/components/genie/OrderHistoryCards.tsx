import { HiMiniUserGroup } from 'react-icons/hi2'
import { TbArrowRight, TbReceipt } from 'react-icons/tb'
import { formatINR, formatOrderStatus, formatRelativeTime } from '../../lib/format'
import { Badge } from '../ui/Badge'
import { FoodThumb } from '../ui/FoodThumb'

export interface HistoryCardItem {
  dish_id: string
  dish_name: string
  quantity: number
  line_total: number
  image_url?: string | null
  member_name?: string
}

export interface OrderHistoryCardData {
  kind: 'order' | 'group_order'
  id: string
  group_code?: string | null
  title: string
  restaurant_name: string
  restaurant_image_url?: string | null
  status: string
  total_amount: number
  placed_order_id?: string | null
  member_count?: number | null
  created_at?: string
  items: HistoryCardItem[]
}

interface OrderHistoryCardsProps {
  cards: OrderHistoryCardData[]
  onOpenOrders: () => void
  onOpenGroup: (code: string) => void
}

function statusVariant(status: string): 'success' | 'error' | 'warning' | 'primary' | 'oat' {
  const s = status.toUpperCase()
  if (s === 'DELIVERED' || s === 'PLACED') return 'success'
  if (s === 'CANCELLED') return 'error'
  if (s === 'OUT_FOR_DELIVERY' || s === 'PREVIEWED') return 'warning'
  return 'primary'
}

export function OrderHistoryCards({
  cards,
  onOpenOrders,
  onOpenGroup,
}: OrderHistoryCardsProps) {
  if (!cards || cards.length === 0) return null

  return (
    <div className="mt-3 space-y-2.5">
      {cards.map((card) => {
        const isGroup = card.kind === 'group_order'
        const groupCode = card.group_code || (isGroup ? card.id : null)
        return (
          <div
            key={`${card.kind}-${card.id}`}
            className="overflow-hidden rounded-2xl border border-border-subtle bg-surface shadow-[var(--shadow-card)]"
          >
            {/* Header with Real Restaurant Photo */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle/80 bg-surface-elevated px-3.5 py-2.5">
              <div className="flex min-w-0 items-center gap-2.5">
                <FoodThumb
                  src={card.restaurant_image_url}
                  alt={card.restaurant_name || card.title}
                  kind="restaurant"
                  className="h-10 w-10 shrink-0 rounded-xl object-cover border border-border-subtle"
                />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {isGroup ? (
                      <HiMiniUserGroup className="h-3.5 w-3.5 shrink-0 text-primary" />
                    ) : (
                      <TbReceipt className="h-3.5 w-3.5 shrink-0 text-primary" />
                    )}
                    <p className="truncate text-[13px] font-semibold text-on-surface">
                      {card.title || card.restaurant_name}
                    </p>
                  </div>
                  <p className="truncate text-[11px] text-on-surface-muted font-mono">
                    {card.id}
                    {card.restaurant_name && card.title !== card.restaurant_name
                      ? ` · ${card.restaurant_name}`
                      : ''}
                    {card.member_count ? ` · ${card.member_count} members` : ''}
                    {card.created_at ? ` · ${formatRelativeTime(card.created_at)}` : ''}
                  </p>
                </div>
              </div>
              <Badge variant={statusVariant(card.status)} mono>
                {formatOrderStatus(card.status)}
              </Badge>
            </div>

            {/* Itemized Thumbnails */}
            {card.items && card.items.length > 0 && (
              <div className="divide-y divide-border-subtle/60 px-3.5">
                {card.items.slice(0, 5).map((item, idx) => (
                  <div
                    key={`${card.id}-${item.dish_id}-${idx}`}
                    className="flex items-center justify-between gap-2.5 py-2 text-[12.5px]"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <FoodThumb
                        src={item.image_url}
                        alt={item.dish_name}
                        kind="dish"
                        className="h-8 w-8 shrink-0 rounded-lg object-cover border border-border-subtle"
                      />
                      <span className="truncate text-on-surface">
                        <span className="font-mono text-[11.5px] font-semibold text-on-surface-muted">
                          {item.quantity}×
                        </span>{' '}
                        {item.dish_name}
                        {item.member_name ? (
                          <span className="ml-1 text-[11px] text-on-surface-muted">
                            ({item.member_name.split(' ')[0]})
                          </span>
                        ) : null}
                      </span>
                    </div>
                    <span className="shrink-0 font-mono text-[12px] tabular-nums text-on-surface">
                      {formatINR(item.line_total)}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {/* Footer */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle/80 bg-surface-oat/45 px-3.5 py-2 text-[12px]">
              <span className="font-mono font-semibold text-on-surface tabular-nums">
                Total {formatINR(card.total_amount)}
              </span>
              <div className="flex items-center gap-3">
                {groupCode && (
                  <button
                    type="button"
                    onClick={() => onOpenGroup(groupCode)}
                    className="inline-flex items-center gap-1 font-semibold text-primary hover:underline"
                  >
                    Open Group
                    <TbArrowRight className="h-3.5 w-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={onOpenOrders}
                  className="inline-flex items-center gap-1 font-semibold text-primary hover:underline"
                >
                  View Orders
                  <TbArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>
        )
      })}
    </div>
  )
}
