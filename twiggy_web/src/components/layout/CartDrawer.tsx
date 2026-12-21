import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  HiMiniExclamationTriangle,
  HiMiniMinus,
  HiMiniPlus,
  HiMiniShoppingBag,
  HiMiniTrash,
  HiMiniXMark,
} from 'react-icons/hi2'
import { TbClock, TbReceipt } from 'react-icons/tb'
import { useCart } from '../../context/CartContext'
import { ApiError } from '../../lib/api'
import { formatINR } from '../../lib/format'
import type { OrderPreview } from '../../types/api'
import { Button } from '../ui/Button'
import { VegIndicator } from '../ui/Badge'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { FoodThumb } from '../ui/FoodThumb'
import { OrderConfirmModal } from './OrderConfirmModal'

export function CartDrawer({
  onToast,
}: {
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void
}) {
  const navigate = useNavigate()
  const {
    cart,
    isDrawerOpen,
    closeDrawer,
    updateItemQty,
    removeItem,
    clearCart,
    previewOrder,
    placeOrder,
  } = useCart()

  const [busyId, setBusyId] = useState<string | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [placeLoading, setPlaceLoading] = useState(false)
  const [activePreview, setActivePreview] = useState<OrderPreview | null>(null)
  const [confirmRemove, setConfirmRemove] = useState<{ dishId: string; dishName: string } | null>(null)
  const [confirmClearAll, setConfirmClearAll] = useState(false)

  if (!isDrawerOpen && !activePreview) return null

  const handleQty = async (dishId: string, nextQty: number) => {
    setBusyId(dishId)
    try {
      await updateItemQty(dishId, Math.max(0, nextQty))
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Failed to update quantity')
    } finally {
      setBusyId(null)
    }
  }

  const handlePreview = async () => {
    setPreviewLoading(true)
    try {
      const preview = await previewOrder()
      setActivePreview(preview)
    } catch (err) {
      onToast('error', err instanceof ApiError ? err.message : 'Could not preview order')
    } finally {
      setPreviewLoading(false)
    }
  }

  const handleConfirmPlace = async (highValueConfirmed: boolean) => {
    if (!activePreview) return
    setPlaceLoading(true)
    try {
      const order = await placeOrder(activePreview.confirmation_id, highValueConfirmed)
      setActivePreview(null)
      closeDrawer()
      onToast('success', `Order ${order.order_id} placed! Tracking live now.`)
      navigate('/orders')
    } catch (err) {
      if (err instanceof ApiError && err.errorCode === 'HIGH_VALUE_RECONFIRM_REQUIRED') {
        onToast('info', 'Please confirm once more — total exceeds ₹2,000.')
      } else {
        onToast('error', err instanceof ApiError ? err.message : 'Order placement failed')
      }
    } finally {
      setPlaceLoading(false)
    }
  }

  return (
    <>
      {isDrawerOpen && (
        <div className="fixed inset-0 z-[70] flex justify-end">
          <button
            type="button"
            aria-label="Close cart drawer backdrop"
            onClick={closeDrawer}
            className="absolute inset-0 bg-on-surface/30 backdrop-blur-[1px]"
          />
          <aside className="relative z-10 flex h-full w-full max-w-md flex-col border-l border-border-subtle bg-surface-elevated shadow-[var(--shadow-drawer)] animate-drawer-in">
            <div className="flex items-center justify-between border-b border-border-subtle bg-surface px-5 py-4">
              <div className="flex items-center gap-2.5">
                <HiMiniShoppingBag className="h-5 w-5 text-primary" />
                <div>
                  <h2 className="font-headline text-[19px] font-semibold text-on-surface">Your Cart</h2>
                  <p className="text-[12px] text-on-surface-muted">
                    {cart.restaurant_name ? cart.restaurant_name : 'Synced with Genie & MCP'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={closeDrawer}
                aria-label="Close cart drawer"
                className="rounded-lg p-1.5 text-on-surface-muted hover:bg-surface-oat hover:text-on-surface"
              >
                <HiMiniXMark className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-4 scrollbar-thin">
              {cart.items.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center text-center py-12">
                  <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-surface-oat text-on-surface-muted">
                    <HiMiniShoppingBag className="h-7 w-7" />
                  </div>
                  <p className="mt-4 font-headline text-[18px] font-semibold text-on-surface">
                    Your cart is empty
                  </p>
                  <p className="mt-1 max-w-xs text-[13px] text-on-surface-muted">
                    Ask Twiggy Genie to build a safe meal or explore kitchens to add dishes.
                  </p>
                  <Button
                    variant="secondary"
                    className="mt-5"
                    onClick={() => {
                      closeDrawer()
                      navigate('/explore')
                    }}
                  >
                    Explore Kitchens
                  </Button>
                </div>
              ) : (
                <div className="space-y-4">
                  {cart.estimated_eta_minutes != null && (
                    <div className="flex items-center gap-2 rounded-xl border border-border-subtle bg-surface px-3.5 py-2.5 text-[12px] text-on-surface-muted">
                      <TbClock className="h-4 w-4 text-primary shrink-0" />
                      <span>
                        Estimated delivery in{' '}
                        <span className="font-mono font-semibold text-on-surface">
                          {cart.estimated_eta_minutes} min
                        </span>
                      </span>
                    </div>
                  )}

                  {cart.warnings.map((w) => (
                    <div
                      key={w}
                      className="flex items-start gap-2 rounded-xl border border-warning/35 bg-warning-container p-3 text-[12px] text-on-warning-container"
                    >
                      <HiMiniExclamationTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                      <span>{w}</span>
                    </div>
                  ))}

                  <div className="divide-y divide-border-subtle rounded-2xl border border-border-subtle bg-surface">
                    {cart.items.map((item) => (
                      <div key={item.dish_id} className="flex items-start justify-between gap-3 p-3.5">
                        <FoodThumb
                          src={item.image_url}
                          alt={item.dish_name}
                          kind="dish"
                          className="h-12 w-12 shrink-0 rounded-xl object-cover border border-border-subtle"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <VegIndicator vegType={item.veg_type} />
                            <p className="truncate text-[13.5px] font-semibold text-on-surface">
                              {item.dish_name}
                            </p>
                          </div>
                          <p className="mt-1 font-mono text-[12px] tabular-nums text-on-surface-muted">
                            {formatINR(item.unit_price)} each
                          </p>
                        </div>
                        <div className="flex flex-col items-end gap-1.5">
                          <div className="inline-flex items-center rounded-lg border border-border-strong bg-surface-elevated">
                            <button
                              type="button"
                              aria-label={`Decrease quantity of ${item.dish_name}`}
                              disabled={busyId === item.dish_id}
                              onClick={() => {
                                if (item.quantity <= 1) {
                                  setConfirmRemove({ dishId: item.dish_id, dishName: item.dish_name })
                                } else {
                                  void handleQty(item.dish_id, item.quantity - 1)
                                }
                              }}
                              className="flex h-7 w-7 items-center justify-center text-on-surface hover:bg-surface-oat rounded-l-lg"
                            >
                              <HiMiniMinus className="h-3.5 w-3.5" />
                            </button>
                            <span className="w-6 text-center font-mono text-[12px] font-semibold tabular-nums">
                              {item.quantity}
                            </span>
                            <button
                              type="button"
                              aria-label={`Increase quantity of ${item.dish_name}`}
                              disabled={busyId === item.dish_id}
                              onClick={() => handleQty(item.dish_id, item.quantity + 1)}
                              className="flex h-7 w-7 items-center justify-center text-on-surface hover:bg-surface-oat rounded-r-lg"
                            >
                              <HiMiniPlus className="h-3.5 w-3.5" />
                            </button>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-[12px] font-semibold tabular-nums text-on-surface">
                              {formatINR(item.line_total)}
                            </span>
                            <button
                              type="button"
                              aria-label={`Remove ${item.dish_name}`}
                              disabled={busyId === item.dish_id}
                              onClick={() =>
                                setConfirmRemove({ dishId: item.dish_id, dishName: item.dish_name })
                              }
                              className="text-on-surface-muted hover:text-error"
                            >
                              <HiMiniTrash className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="space-y-1.5 rounded-2xl border border-border-subtle bg-surface p-4 text-[13px]">
                    <div className="flex justify-between text-on-surface-muted">
                      <span>Subtotal</span>
                      <span className="font-mono tabular-nums">{formatINR(cart.subtotal)}</span>
                    </div>
                    <div className="flex justify-between text-on-surface-muted">
                      <span>Delivery Fee</span>
                      <span className="font-mono tabular-nums">{formatINR(cart.delivery_fee)}</span>
                    </div>
                    <div className="flex justify-between text-on-surface-muted">
                      <span>Taxes (5% GST)</span>
                      <span className="font-mono tabular-nums">{formatINR(cart.taxes)}</span>
                    </div>
                    <div className="flex justify-between border-t border-border-strong pt-2.5 text-[15px] font-semibold text-on-surface">
                      <span>To Pay</span>
                      <span className="font-mono tabular-nums">{formatINR(cart.total_amount)}</span>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {cart.items.length > 0 && (
              <div className="space-y-2 border-t border-border-subtle bg-surface px-5 py-4">
                <Button
                  variant="primary"
                  size="lg"
                  className="w-full"
                  loading={previewLoading}
                  onClick={handlePreview}
                >
                  <TbReceipt className="h-4 w-4" />
                  Review &amp; Confirm · {formatINR(cart.total_amount)}
                </Button>
                <button
                  type="button"
                  onClick={() => setConfirmClearAll(true)}
                  className="w-full py-1 text-[12px] font-medium text-on-surface-muted hover:text-error"
                >
                  Clear Cart
                </button>
              </div>
            )}
          </aside>
        </div>
      )}

      {activePreview && (
        <OrderConfirmModal
          preview={activePreview}
          loading={placeLoading}
          onClose={() => setActivePreview(null)}
          onConfirm={handleConfirmPlace}
        />
      )}

      <ConfirmDialog
        open={Boolean(confirmRemove)}
        title={`Remove "${confirmRemove?.dishName ?? 'item'}"?`}
        description="This item will be removed from your cart."
        confirmLabel="Yes, Remove"
        tone="danger"
        loading={Boolean(confirmRemove && busyId === confirmRemove.dishId)}
        onCancel={() => setConfirmRemove(null)}
        onConfirm={() => {
          if (!confirmRemove) return
          const targetId = confirmRemove.dishId
          setBusyId(targetId)
          void removeItem(targetId)
            .then(() => {
              onToast('info', `Removed ${confirmRemove.dishName} from cart.`)
              setConfirmRemove(null)
            })
            .catch((err) =>
              onToast('error', err instanceof ApiError ? err.message : 'Failed to remove item'),
            )
            .finally(() => setBusyId(null))
        }}
      />

      <ConfirmDialog
        open={confirmClearAll}
        title="Clear your entire cart?"
        description={`This will remove all ${cart.item_count} item(s) from ${cart.restaurant_name ?? 'your cart'}.`}
        confirmLabel="Yes, Clear Cart"
        tone="danger"
        onCancel={() => setConfirmClearAll(false)}
        onConfirm={() => {
          void clearCart()
            .then(() => {
              onToast('info', 'Cart cleared.')
              setConfirmClearAll(false)
            })
            .catch((err) =>
              onToast('error', err instanceof ApiError ? err.message : 'Failed to clear cart'),
            )
        }}
      />
    </>
  )
}
