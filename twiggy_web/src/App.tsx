import React from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { BrandLogo } from './components/ui/BrandLogo'
import { useAuth } from './context/AuthContext'
import { AuthPage } from './pages/AuthPage'
import ExplorePage from './pages/ExplorePage'
import GeniePage from './pages/GeniePage'
import GroupOrderPage from './pages/GroupOrderPage'
import { OrdersProfilePage } from './pages/OrdersProfilePage'
import { PartnerHubPage } from './pages/PartnerHubPage'
import RestaurantDetailPage from './pages/RestaurantDetailPage'

function WarmLoadingSplash() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-surface px-6 text-center">
      <BrandLogo subtitle="Food Concierge" />
      <div className="mt-5 h-1.5 w-36 overflow-hidden rounded-full bg-surface-oat">
        <div className="h-full w-1/2 animate-pulse rounded-full bg-primary" />
      </div>
      <p className="mt-3 text-[12px] font-medium text-on-surface-muted">
        Warming up your dining guardrails…
      </p>
    </div>
  )
}

function CustomerRoute({ children }: { children: React.ReactElement }) {
  const { user, loading } = useAuth()
  const location = useLocation()

  if (loading) return <WarmLoadingSplash />
  if (!user) {
    const next = encodeURIComponent(`${location.pathname}${location.search}`)
    return <Navigate to={`/auth?next=${next}`} replace />
  }
  if (user.role === 'partner') {
    return <Navigate to="/partner" replace />
  }
  return children
}

function PartnerRoute({ children }: { children: React.ReactElement }) {
  const { user, loading } = useAuth()

  if (loading) return <WarmLoadingSplash />
  if (!user || user.role !== 'partner') {
    return <Navigate to="/auth" replace />
  }
  return children
}

function AuthRoute() {
  const { user, loading } = useAuth()
  const location = useLocation()

  if (loading) return <WarmLoadingSplash />
  if (user) {
    if (user.role === 'partner') return <Navigate to="/partner" replace />
    const params = new URLSearchParams(location.search)
    const rawNext = params.get('next')
    const safeNext =
      rawNext && rawNext.startsWith('/') && !rawNext.startsWith('//') && !rawNext.startsWith('/auth')
        ? rawNext
        : '/explore'
    return <Navigate to={safeNext} replace />
  }
  return <AuthPage />
}

export function App() {
  return (
    <Routes>
      <Route path="/auth" element={<AuthRoute />} />
      <Route path="/" element={<Navigate to="/explore" replace />} />
      <Route
        path="/explore"
        element={
          <CustomerRoute>
            <ExplorePage />
          </CustomerRoute>
        }
      />
      <Route
        path="/restaurants/:restaurantId"
        element={
          <CustomerRoute>
            <RestaurantDetailPage />
          </CustomerRoute>
        }
      />
      <Route
        path="/genie"
        element={
          <CustomerRoute>
            <GeniePage />
          </CustomerRoute>
        }
      />
      <Route
        path="/orders"
        element={
          <CustomerRoute>
            <OrdersProfilePage />
          </CustomerRoute>
        }
      />
      <Route path="/group" element={<GroupOrderPage />} />
      <Route path="/group/:code" element={<GroupOrderPage />} />
      <Route
        path="/partner"
        element={
          <PartnerRoute>
            <PartnerHubPage />
          </PartnerRoute>
        }
      />
      <Route path="*" element={<Navigate to="/explore" replace />} />
    </Routes>
  )
}

export default App
