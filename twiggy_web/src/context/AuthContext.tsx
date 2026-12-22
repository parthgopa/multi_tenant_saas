import React, { createContext, useCallback, useContext, useEffect, useState } from 'react'
import { apiRequest, getStoredToken, setStoredToken } from '../lib/api'
import type { AuthTokenResponse, DietType, UserProfile } from '../types/api'

export interface SignupPayload {
  email: string
  password: string
  full_name: string
  diet: DietType
  allergens: string[]
  city: string
  address?: string
  budget?: number
}

export interface PartnerSignupPayload {
  email: string
  password: string
  full_name: string
  restaurant_name: string
  city: string
  cuisine: string
  open_hours: string
  price_band: number
  description?: string
  address?: string
}

export interface ProfilePatchPayload {
  full_name?: string
  diet?: DietType
  allergens?: string[]
  city?: string
  address?: string
  budget?: number
}

export interface DemoPersona {
  id: string
  label: string
  sublabel: string
  diet: DietType
  allergens: string[]
  city: string
  budget?: number
  full_name: string
  address: string
}

export const DEMO_PERSONAS: DemoPersona[] = [
  {
    id: 'ananya',
    label: 'Ananya (Veg · No Peanut)',
    sublabel: 'Bengaluru · ₹500 budget',
    diet: 'veg',
    allergens: ['peanut'],
    city: 'Bengaluru',
    budget: 500,
    full_name: 'Ananya Rao',
    address: '100 Feet Road, Indiranagar, Bengaluru 560038',
  },
  {
    id: 'kabir',
    label: 'Kabir (Jain · ₹400)',
    sublabel: 'Mumbai · Dairy-free',
    diet: 'jain',
    allergens: ['dairy'],
    city: 'Mumbai',
    budget: 400,
    full_name: 'Kabir Mehta',
    address: 'Linking Road, Bandra West, Mumbai 400050',
  },
  {
    id: 'rohan',
    label: 'Rohan (Non-Veg)',
    sublabel: 'Hyderabad · No shellfish',
    diet: 'nonveg',
    allergens: ['shellfish'],
    city: 'Hyderabad',
    budget: 750,
    full_name: 'Rohan Reddy',
    address: 'Road No. 12, Banjara Hills, Hyderabad 500034',
  },
]

interface AuthContextValue {
  token: string | null
  user: UserProfile | null
  loading: boolean
  login: (email: string, password: string) => Promise<UserProfile>
  signup: (payload: SignupPayload) => Promise<UserProfile>
  signupPartner: (payload: PartnerSignupPayload) => Promise<UserProfile>
  updateProfile: (patch: ProfilePatchPayload) => Promise<UserProfile>
  switchDemoPersona: (persona: DemoPersona) => Promise<UserProfile>
  refreshMe: () => Promise<UserProfile | null>
  logout: () => void
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [token, setToken] = useState<string | null>(() => getStoredToken())
  const [user, setUser] = useState<UserProfile | null>(null)
  const [loading, setLoading] = useState<boolean>(() => Boolean(getStoredToken()))

  const logout = useCallback(() => {
    setStoredToken(null)
    setToken(null)
    setUser(null)
  }, [])

  const refreshMe = useCallback(async (): Promise<UserProfile | null> => {
    const t = getStoredToken()
    if (!t) {
      setUser(null)
      setLoading(false)
      return null
    }
    try {
      const me = await apiRequest<UserProfile>('/api/auth/me', { token: t })
      setUser(me)
      setToken(t)
      return me
    } catch {
      logout()
      return null
    } finally {
      setLoading(false)
    }
  }, [logout])

  useEffect(() => {
    void refreshMe()
  }, [refreshMe])

  const login = useCallback(async (email: string, password: string): Promise<UserProfile> => {
    const res = await apiRequest<AuthTokenResponse>('/api/auth/login', {
      method: 'POST',
      skipAuth: true,
      body: { email, password },
    })
    setStoredToken(res.token)
    setToken(res.token)
    setUser(res.user)
    return res.user
  }, [])

  const signup = useCallback(async (payload: SignupPayload): Promise<UserProfile> => {
    const res = await apiRequest<AuthTokenResponse>('/api/auth/signup', {
      method: 'POST',
      skipAuth: true,
      body: payload,
    })
    setStoredToken(res.token)
    setToken(res.token)
    setUser(res.user)
    return res.user
  }, [])

  const signupPartner = useCallback(async (payload: PartnerSignupPayload): Promise<UserProfile> => {
    const res = await apiRequest<AuthTokenResponse>('/api/auth/partner/signup', {
      method: 'POST',
      skipAuth: true,
      body: payload,
    })
    setStoredToken(res.token)
    setToken(res.token)
    setUser(res.user)
    return res.user
  }, [])

  const updateProfile = useCallback(async (patch: ProfilePatchPayload): Promise<UserProfile> => {
    const updated = await apiRequest<UserProfile>('/api/auth/me', {
      method: 'PATCH',
      body: patch,
    })
    setUser(updated)
    return updated
  }, [])

  const switchDemoPersona = useCallback(async (persona: DemoPersona): Promise<UserProfile> => {
    const res = await apiRequest<AuthTokenResponse>('/api/auth/demo-login', {
      method: 'POST',
      skipAuth: true,
      body: { persona: persona.id },
    })
    setStoredToken(res.token)
    setToken(res.token)
    setUser(res.user)
    return res.user
  }, [])

  return (
    <AuthContext.Provider
      value={{
        token,
        user,
        loading,
        login,
        signup,
        signupPartner,
        updateProfile,
        switchDemoPersona,
        refreshMe,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider')
  return ctx
}
