import React, { createContext, useCallback, useContext, useEffect, useState } from 'react'
import { apiRequest } from '../lib/api'
import type { Cart, Order, OrderPreview } from '../types/api'
import { useAuth } from './AuthContext'

const EMPTY_CART: Cart = {
  user_id: '',
  item_count: 0,
  items: [],
  subtotal: 0,
  delivery_fee: 0,
  taxes: 0,
  total_amount: 0,
  requires_high_value_confirm: false,
  warnings: [],
}

interface CartContextValue {
  cart: Cart
  isDrawerOpen: boolean
  openDrawer: () => void
  closeDrawer: () => void
  loading: boolean
  refreshCart: () => Promise<Cart>
  setCartDirect: (next: Cart) => void
  addItem: (dishId: string, quantity?: number, replaceCart?: boolean) => Promise<Cart>
  updateItemQty: (dishId: string, quantity: number) => Promise<Cart>
  removeItem: (dishId: string) => Promise<Cart>
  clearCart: () => Promise<Cart>
  previewOrder: () => Promise<OrderPreview>
  placeOrder: (confirmationId: string, highValueConfirmed?: boolean) => Promise<Order>
}

const CartContext = createContext<CartContextValue | null>(null)

export function CartProvider({ children }: { children: React.ReactNode }) {
  const { user, token } = useAuth()
  const [cart, setCart] = useState<Cart>(EMPTY_CART)
  const [isDrawerOpen, setIsDrawerOpen] = useState(false)
  const [loading, setLoading] = useState(false)

  const refreshCart = useCallback(async (): Promise<Cart> => {
    if (!token || !user || user.role === 'partner') {
      setCart(EMPTY_CART)
      return EMPTY_CART
    }
    setLoading(true)
    try {
      const data = await apiRequest<Cart>('/api/cart')
      setCart(data)
      return data
    } catch {
      return EMPTY_CART
    } finally {
      setLoading(false)
    }
  }, [token, user])

  useEffect(() => {
    void refreshCart()
  }, [refreshCart])

  const addItem = useCallback(
    async (dishId: string, quantity = 1, replaceCart = false): Promise<Cart> => {
      const data = await apiRequest<Cart>('/api/cart/items', {
        method: 'POST',
        body: { dish_id: dishId, quantity, replace_cart: replaceCart },
      })
      setCart(data)
      return data
    },
    [],
  )

  const updateItemQty = useCallback(async (dishId: string, quantity: number): Promise<Cart> => {
    const data = await apiRequest<Cart>(`/api/cart/items/${encodeURIComponent(dishId)}`, {
      method: 'PATCH',
      body: { quantity },
    })
    setCart(data)
    return data
  }, [])

  const removeItem = useCallback(async (dishId: string): Promise<Cart> => {
    const data = await apiRequest<Cart>(`/api/cart/items/${encodeURIComponent(dishId)}`, {
      method: 'DELETE',
    })
    setCart(data)
    return data
  }, [])

  const clearCart = useCallback(async (): Promise<Cart> => {
    const data = await apiRequest<Cart>('/api/cart', { method: 'DELETE' })
    setCart(data)
    return data
  }, [])

  const previewOrder = useCallback(async (): Promise<OrderPreview> => {
    return await apiRequest<OrderPreview>('/api/orders/preview', { method: 'POST' })
  }, [])

  const placeOrder = useCallback(
    async (confirmationId: string, highValueConfirmed = false): Promise<Order> => {
      const order = await apiRequest<Order>('/api/orders', {
        method: 'POST',
        body: { confirmation_id: confirmationId, high_value_confirmed: highValueConfirmed },
      })
      setCart(EMPTY_CART)
      return order
    },
    [],
  )

  return (
    <CartContext.Provider
      value={{
        cart,
        isDrawerOpen,
        openDrawer: () => setIsDrawerOpen(true),
        closeDrawer: () => setIsDrawerOpen(false),
        loading,
        refreshCart,
        setCartDirect: setCart,
        addItem,
        updateItemQty,
        removeItem,
        clearCart,
        previewOrder,
        placeOrder,
      }}
    >
      {children}
    </CartContext.Provider>
  )
}

export function useCart(): CartContextValue {
  const ctx = useContext(CartContext)
  if (!ctx) throw new Error('useCart must be used inside CartProvider')
  return ctx
}
