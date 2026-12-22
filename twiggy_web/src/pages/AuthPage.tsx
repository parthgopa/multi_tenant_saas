import React, { useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import {
  HiMiniBuildingStorefront,
  HiMiniCheckCircle,
  HiMiniExclamationTriangle,
  HiMiniShieldCheck,
  HiMiniSparkles,
  HiMiniUser,
} from 'react-icons/hi2'
import { TbChefHat, TbLeaf, TbSoup } from 'react-icons/tb'
import { BrandLogo } from '../components/ui/BrandLogo'
import { Button } from '../components/ui/Button'
import { Chip } from '../components/ui/Chip'
import { DEMO_PERSONAS, useAuth, type DemoPersona } from '../context/AuthContext'
import { ApiError } from '../lib/api'
import { formatAllergenLabel, formatDietLabel } from '../lib/format'
import { AUTH_HERO_IMAGE } from '../lib/images'
import { ALLERGENS, CITIES, CUISINES, type DietType } from '../types/api'

type RoleTab = 'customer' | 'partner'
type AuthMode = 'signin' | 'signup'

const DIET_OPTIONS: DietType[] = ['veg', 'jain', 'eggetarian', 'nonveg']

const PARTNER_DEMO_ACCOUNTS = [
  { code: 'R001', email: 'partner_r001@twiggy.app', pw: 'Partner@123', label: 'Chaat Hub 1' },
  { code: 'R002', email: 'partner_r002@twiggy.app', pw: 'Partner@123', label: 'Dosa Express 2' },
  { code: 'R003', email: 'partner_r003@twiggy.app', pw: 'Partner@123', label: 'Royal Point 3' },
  { code: 'R121', email: 'parthrest1@gmail.com', pw: 'password', label: 'Parth Test 1' },
  { code: 'R122', email: 'parthrest2@gmail.com', pw: 'password', label: 'Parth Test 2' },
  { code: 'R123', email: 'parthrest3@gmail.com', pw: 'password', label: 'Parth Test 3' },
] as const

const PASSWORD_RULES = [
  { id: 'len', label: '8+ chars', test: (v: string) => v.length >= 8 },
  { id: 'upper', label: 'Uppercase (A-Z)', test: (v: string) => /[A-Z]/.test(v) },
  { id: 'lower', label: 'Lowercase (a-z)', test: (v: string) => /[a-z]/.test(v) },
  { id: 'num', label: 'Number (0-9)', test: (v: string) => /\d/.test(v) },
  { id: 'spec', label: 'Symbol (!@#$...)', test: (v: string) => /[^A-Za-z0-9]/.test(v) },
] as const

function resolveSafeNextPath(rawNext: string | null, fallback: string): string {
  if (!rawNext) return fallback
  const trimmed = rawNext.trim()
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/auth')) {
    return fallback
  }
  return trimmed
}

export function AuthPage() {
  const { login, signup, signupPartner, switchDemoPersona } = useAuth()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()

  const nextParam = searchParams.get('next')
  const safeCustomerNext = useMemo(() => resolveSafeNextPath(nextParam, '/explore'), [nextParam])

  const [roleTab, setRoleTab] = useState<RoleTab>('customer')
  const [authMode, setAuthMode] = useState<AuthMode>('signin')

  // Shared credentials
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')

  // Customer signup & dietary onboarding
  const [fullName, setFullName] = useState('')
  const [city, setCity] = useState<string>(CITIES[0])
  const [budget, setBudget] = useState<string>('500')
  const [address, setAddress] = useState('')
  const [diet, setDiet] = useState<DietType>('veg')
  const [allergens, setAllergens] = useState<string[]>([])

  // Restaurant Partner signup
  const [ownerName, setOwnerName] = useState('')
  const [restaurantName, setRestaurantName] = useState('')
  const [partnerCity, setPartnerCity] = useState<string>('Mumbai')
  const [partnerCuisine, setPartnerCuisine] = useState<string>(CUISINES[0])
  const [kitchenAddress, setKitchenAddress] = useState('')
  const [passwordFocused, setPasswordFocused] = useState(false)

  // Feedback
  const [submitting, setSubmitting] = useState(false)
  const [switchingPersonaId, setSwitchingPersonaId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const toggleAllergen = (allergen: string) => {
    setAllergens((prev) =>
      prev.includes(allergen) ? prev.filter((item) => item !== allergen) : [...prev, allergen],
    )
  }

  const handleRoleSwitch = (nextRole: RoleTab) => {
    setRoleTab(nextRole)
    setError(null)
  }

  const handleModeSwitch = (nextMode: AuthMode) => {
    setAuthMode(nextMode)
    setError(null)
  }

  const handleAutofillPartner = (demoEmail: string, demoPw: string) => {
    setAuthMode('signin')
    setEmail(demoEmail)
    setPassword(demoPw)
    setError(null)
  }

  const allPasswordRulesMet = useMemo(
    () => PASSWORD_RULES.every((rule) => rule.test(password)),
    [password],
  )

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    setError(null)

    const trimmedEmail = email.trim()
    if (!trimmedEmail || !password) {
      setError('Please enter both your email address and password.')
      return
    }

    setSubmitting(true)
    try {
      if (authMode === 'signup' && !allPasswordRulesMet) {
        setError('Please meet all password requirements below (8+ chars, upper, lower, number, symbol).')
        setPasswordFocused(true)
        setSubmitting(false)
        return
      }

      if (roleTab === 'customer' && authMode === 'signup') {
        if (!fullName.trim()) {
          setError('Please enter your full name to create your account.')
          setSubmitting(false)
          return
        }
        const parsedBudget = Number(budget)
        const user = await signup({
          full_name: fullName.trim(),
          email: trimmedEmail,
          password,
          city,
          diet,
          allergens,
          address: address.trim() || undefined,
          budget: Number.isFinite(parsedBudget) && parsedBudget > 0 ? Math.round(parsedBudget) : undefined,
        })
        navigate(user.role === 'partner' ? '/partner' : safeCustomerNext, { replace: true })
        return
      }

      if (roleTab === 'partner' && authMode === 'signup') {
        if (!ownerName.trim() || !restaurantName.trim()) {
          setError('Please enter both the owner name and restaurant name.')
          setSubmitting(false)
          return
        }
        await signupPartner({
          full_name: ownerName.trim(),
          restaurant_name: restaurantName.trim(),
          email: trimmedEmail,
          password,
          city: partnerCity,
          cuisine: partnerCuisine,
          open_hours: '10:00-23:00',
          price_band: 2,
          address: kitchenAddress.trim() || undefined,
        })
        navigate('/partner', { replace: true })
        return
      }

      const user = await login(trimmedEmail, password)
      if (user.role === 'partner') {
        navigate('/partner', { replace: true })
      } else if (roleTab === 'partner') {
        setError('This account is a customer profile. Switch to the Customer tab or use a Partner account.')
      } else {
        navigate(safeCustomerNext, { replace: true })
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message)
      } else {
        setError('Unable to continue right now. Please try again.')
      }
    } finally {
      setSubmitting(false)
    }
  }

  const handlePersonaClick = async (persona: DemoPersona) => {
    setError(null)
    setSwitchingPersonaId(persona.id)
    try {
      await switchDemoPersona(persona)
      navigate(safeCustomerNext, { replace: true })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not launch demo persona.')
    } finally {
      setSwitchingPersonaId(null)
    }
  }

  const isBusy = submitting || switchingPersonaId !== null
  const isSignup = authMode === 'signup'

  return (
    <div className="grid min-h-screen grid-cols-1 bg-surface lg:h-screen lg:grid-cols-2 lg:overflow-hidden">
      {/* Editorial Culinary Hero Panel */}
      <section className="relative h-48 overflow-hidden bg-on-surface sm:h-56 lg:h-screen">
        <img
          src={AUTH_HERO_IMAGE}
          alt="Sunlit Indian dining table with freshly plated dishes"
          className="h-full w-full object-cover object-center"
        />
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-t from-[#1A1614]/90 via-[#1A1614]/45 to-[#1A1614]/15"
        />

        <div className="absolute inset-x-0 bottom-0 p-5 sm:p-8 lg:p-10">
          <div className="max-w-lg">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-white/25 bg-white/15 px-3 py-1 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-white backdrop-blur-md">
              <HiMiniSparkles className="h-3.5 w-3.5 text-[#FFBE9F]" />
              AI Dining &amp; Kitchen Ops
            </span>
            <h1 className="mt-2.5 font-display text-2xl font-semibold leading-tight tracking-tight text-white sm:text-4xl lg:text-[42px]">
              Dine without guesswork.
            </h1>
            <p className="mt-2 hidden text-[14px] leading-relaxed text-white/85 sm:block">
              Allergy-safe, diet-verified ordering across 6 Indian cities — paired with a real-time
              Restaurant Partner Hub.
            </p>

            <div className="mt-3.5 hidden flex-wrap gap-2 sm:flex">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-white/25 bg-white/15 px-3 py-1 text-[11.5px] font-medium text-white backdrop-blur-md">
                <TbChefHat className="h-3.5 w-3.5 text-[#FFBE9F]" />
                123 Kitchens
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-white/25 bg-white/15 px-3 py-1 text-[11.5px] font-medium text-white backdrop-blur-md">
                <TbSoup className="h-3.5 w-3.5 text-[#FFBE9F]" />
                3,060+ Dishes
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-white/25 bg-white/15 px-3 py-1 text-[11.5px] font-medium text-white backdrop-blur-md">
                <HiMiniShieldCheck className="h-3.5 w-3.5 text-[#9EE4C2]" />
                Code-Verified Guardrails
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* Single-Viewport Auth Panel (zero page scroll on desktop) */}
      <section className="flex items-center justify-center bg-surface px-4 py-5 sm:px-8 lg:h-screen lg:overflow-y-auto lg:py-4">
        <div className="w-full max-w-[460px] animate-fade-up rounded-2xl border border-border-subtle bg-surface-elevated p-5 shadow-[var(--shadow-card)] sm:p-6">
          {/* Brand header — clean, no subtitle under Twiggy Genie */}
          <div className="flex items-center justify-between gap-3">
            <BrandLogo />
            {nextParam && safeCustomerNext.startsWith('/group/') && (
              <span className="rounded-full bg-surface-tint px-2.5 py-1 text-[11px] font-semibold text-primary">
                Group Invite
              </span>
            )}
          </div>

          <p className="mt-2 text-[12.5px] leading-snug text-on-surface-muted">
            {roleTab === 'partner'
              ? isSignup
                ? 'Launch your restaurant dashboard with live orders, inventory, and AI Ops.'
                : 'Manage live kitchen orders, stock alerts, sentiment, and AI purchase orders.'
              : isSignup
                ? 'Set your diet & allergens once — enforced on every search and order.'
                : 'Sign in to discover safe meals tailored to your palate.'}
          </p>

          {/* Role Toggle Pills */}
          <div className="mt-3.5 grid grid-cols-2 gap-1 rounded-full border border-border-subtle bg-surface-oat/70 p-1">
            <button
              type="button"
              onClick={() => handleRoleSwitch('customer')}
              className={`inline-flex items-center justify-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] font-semibold transition-all ${
                roleTab === 'customer'
                  ? 'bg-surface-elevated text-on-surface shadow-xs'
                  : 'text-on-surface-muted hover:text-on-surface'
              }`}
            >
              <HiMiniUser className="h-3.5 w-3.5" />
              Customer
            </button>
            <button
              type="button"
              onClick={() => handleRoleSwitch('partner')}
              className={`inline-flex items-center justify-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] font-semibold transition-all ${
                roleTab === 'partner'
                  ? 'bg-surface-elevated text-on-surface shadow-xs'
                  : 'text-on-surface-muted hover:text-on-surface'
              }`}
            >
              <HiMiniBuildingStorefront className="h-3.5 w-3.5" />
              Restaurant Partner
            </button>
          </div>

          {/* Mode Tabs (available for BOTH Customer and Partner) */}
          <div className="mt-3 flex items-center gap-5 border-b border-border-subtle">
            <button
              type="button"
              onClick={() => handleModeSwitch('signin')}
              className={`border-b-2 pb-2 text-[12.5px] font-semibold transition-colors ${
                authMode === 'signin'
                  ? 'border-primary text-on-surface'
                  : 'border-transparent text-on-surface-muted hover:text-on-surface'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => handleModeSwitch('signup')}
              className={`border-b-2 pb-2 text-[12.5px] font-semibold transition-colors ${
                authMode === 'signup'
                  ? 'border-primary text-on-surface'
                  : 'border-transparent text-on-surface-muted hover:text-on-surface'
              }`}
            >
              {roleTab === 'partner' ? 'Register Restaurant' : 'Create Account'}
            </button>
          </div>

          {error && (
            <div
              role="alert"
              className="mt-3 flex items-start gap-2 rounded-xl border border-error/25 bg-error-container px-3 py-2 text-[12px] font-medium text-on-error-container"
            >
              <HiMiniExclamationTriangle className="mt-0.5 h-4 w-4 shrink-0 text-error" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-3.5 space-y-2.5">
            {/* Customer Signup: compact grid */}
            {roleTab === 'customer' && isSignup && (
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label
                    htmlFor="auth-full-name"
                    className="mb-1 block text-[11.5px] font-semibold text-on-surface"
                  >
                    Full Name
                  </label>
                  <input
                    id="auth-full-name"
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="e.g. Ananya Rao"
                    className="h-9 w-full rounded-xl border border-border-subtle bg-surface px-3 text-[12.5px] text-on-surface placeholder:text-on-surface-muted/70 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                  />
                </div>
              </div>
            )}

            {/* Partner Signup: owner + restaurant names */}
            {roleTab === 'partner' && isSignup && (
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label
                    htmlFor="auth-owner-name"
                    className="mb-1 block text-[11.5px] font-semibold text-on-surface"
                  >
                    Owner Name
                  </label>
                  <input
                    id="auth-owner-name"
                    type="text"
                    required
                    value={ownerName}
                    onChange={(e) => setOwnerName(e.target.value)}
                    placeholder="e.g. Parth Shah"
                    className="h-9 w-full rounded-xl border border-border-subtle bg-surface px-3 text-[12.5px] text-on-surface placeholder:text-on-surface-muted/70 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                  />
                </div>
                <div>
                  <label
                    htmlFor="auth-rest-name"
                    className="mb-1 block text-[11.5px] font-semibold text-on-surface"
                  >
                    Restaurant Name
                  </label>
                  <input
                    id="auth-rest-name"
                    type="text"
                    required
                    value={restaurantName}
                    onChange={(e) => setRestaurantName(e.target.value)}
                    placeholder="e.g. Spice Route"
                    className="h-9 w-full rounded-xl border border-border-subtle bg-surface px-3 text-[12.5px] text-on-surface placeholder:text-on-surface-muted/70 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                  />
                </div>
              </div>
            )}

            {/* Email & Password — side-by-side in signup mode, stacked in signin mode */}
            <div className={isSignup ? 'grid grid-cols-1 gap-2.5 sm:grid-cols-2' : 'space-y-2.5'}>
              <div>
                <label
                  htmlFor="auth-email"
                  className="mb-1 block text-[11.5px] font-semibold text-on-surface"
                >
                  Email Address
                </label>
                <input
                  id="auth-email"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={roleTab === 'partner' ? 'partner_r121@twiggy.app' : 'you@example.com'}
                  className="h-9.5 w-full rounded-xl border border-border-subtle bg-surface px-3 text-[12.5px] text-on-surface placeholder:text-on-surface-muted/70 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                />
              </div>
              <div>
                <label
                  htmlFor="auth-password"
                  className="mb-1 block text-[11.5px] font-semibold text-on-surface"
                >
                  Password
                </label>
                <input
                  id="auth-password"
                  type="password"
                  required
                  minLength={isSignup ? 8 : 1}
                  autoComplete={isSignup ? 'new-password' : 'current-password'}
                  value={password}
                  onFocus={() => setPasswordFocused(true)}
                  onBlur={() => setPasswordFocused(false)}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={isSignup ? 'Strong password' : 'Enter your password'}
                  className="h-9.5 w-full rounded-xl border border-border-subtle bg-surface px-3 text-[12.5px] text-on-surface placeholder:text-on-surface-muted/70 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                />
              </div>
            </div>

            {/* Live Password Strength Checklist on Signup */}
            {isSignup && (passwordFocused || password.length > 0) && (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-2 gap-y-1 rounded-xl border border-border-subtle bg-surface px-3 py-2">
                {PASSWORD_RULES.map((rule) => {
                  const ok = rule.test(password)
                  return (
                    <span
                      key={rule.id}
                      className={`inline-flex items-center gap-1 text-[10.5px] font-medium ${
                        ok ? 'text-success' : 'text-on-surface-muted'
                      }`}
                    >
                      <HiMiniCheckCircle
                        className={`h-3.5 w-3.5 shrink-0 ${ok ? 'text-success' : 'text-border-strong'}`}
                      />
                      {rule.label}
                    </span>
                  )
                })}
              </div>
            )}

            {/* Customer Dietary Onboarding (compact 1-screen box) */}
            {roleTab === 'customer' && isSignup && (
              <div className="space-y-2.5 rounded-xl border border-border-subtle bg-surface-oat/40 p-3">
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label
                      htmlFor="auth-city"
                      className="mb-1 block text-[10px] font-semibold uppercase tracking-[0.06em] text-on-surface-muted"
                    >
                      City
                    </label>
                    <select
                      id="auth-city"
                      value={city}
                      onChange={(e) => setCity(e.target.value)}
                      className="h-8.5 w-full rounded-lg border border-border-subtle bg-surface-elevated px-2 text-[12px] text-on-surface focus:border-primary focus:outline-none"
                    >
                      {CITIES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label
                      htmlFor="auth-budget"
                      className="mb-1 block text-[10px] font-semibold uppercase tracking-[0.06em] text-on-surface-muted"
                    >
                      Budget (₹)
                    </label>
                    <input
                      id="auth-budget"
                      type="number"
                      min={100}
                      max={10000}
                      step={50}
                      value={budget}
                      onChange={(e) => setBudget(e.target.value)}
                      className="h-8.5 w-full rounded-lg border border-border-subtle bg-surface-elevated px-2.5 font-mono text-[12px] tabular-nums text-on-surface focus:border-primary focus:outline-none"
                    />
                  </div>
                </div>

                <input
                  id="auth-address"
                  type="text"
                  aria-label="Delivery Address (Optional)"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="Delivery address (optional)"
                  className="h-8.5 w-full rounded-lg border border-border-subtle bg-surface-elevated px-2.5 text-[12px] text-on-surface placeholder:text-on-surface-muted/70 focus:border-primary focus:outline-none"
                />

                <div>
                  <span className="mb-1 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-[0.06em] text-on-surface-muted">
                    <TbLeaf className="h-3 w-3 text-success" />
                    Diet
                  </span>
                  <div className="flex flex-wrap gap-1">
                    {DIET_OPTIONS.map((option) => (
                      <Chip
                        key={option}
                        active={diet === option}
                        tone={option === 'veg' || option === 'jain' ? 'success' : 'primary'}
                        onClick={() => setDiet(option)}
                      >
                        {formatDietLabel(option)}
                      </Chip>
                    ))}
                  </div>
                </div>

                <div>
                  <span className="mb-1 block text-[10px] font-semibold uppercase tracking-[0.06em] text-on-surface-muted">
                    Allergen Exclusions
                  </span>
                  <div className="flex flex-wrap gap-1">
                    {ALLERGENS.map((allergen) => (
                      <Chip
                        key={allergen}
                        active={allergens.includes(allergen)}
                        tone="error"
                        onClick={() => toggleAllergen(allergen)}
                      >
                        {formatAllergenLabel(allergen)}
                      </Chip>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* Restaurant Partner Onboarding (compact 1-screen box) */}
            {roleTab === 'partner' && isSignup && (
              <div className="space-y-2.5 rounded-xl border border-border-subtle bg-surface-oat/40 p-3">
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label
                      htmlFor="partner-city"
                      className="mb-1 block text-[10px] font-semibold uppercase tracking-[0.06em] text-on-surface-muted"
                    >
                      City
                    </label>
                    <select
                      id="partner-city"
                      value={partnerCity}
                      onChange={(e) => setPartnerCity(e.target.value)}
                      className="h-8.5 w-full rounded-lg border border-border-subtle bg-surface-elevated px-2 text-[12px] text-on-surface focus:border-primary focus:outline-none"
                    >
                      {CITIES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label
                      htmlFor="partner-cuisine"
                      className="mb-1 block text-[10px] font-semibold uppercase tracking-[0.06em] text-on-surface-muted"
                    >
                      Cuisine
                    </label>
                    <select
                      id="partner-cuisine"
                      value={partnerCuisine}
                      onChange={(e) => setPartnerCuisine(e.target.value)}
                      className="h-8.5 w-full rounded-lg border border-border-subtle bg-surface-elevated px-2 text-[12px] text-on-surface focus:border-primary focus:outline-none"
                    >
                      {CUISINES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <input
                  id="partner-address"
                  type="text"
                  aria-label="Kitchen Address (Optional)"
                  value={kitchenAddress}
                  onChange={(e) => setKitchenAddress(e.target.value)}
                  placeholder="Kitchen street address (optional)"
                  className="h-8.5 w-full rounded-lg border border-border-subtle bg-surface-elevated px-2.5 text-[12px] text-on-surface placeholder:text-on-surface-muted/70 focus:border-primary focus:outline-none"
                />
                <p className="text-[10.5px] leading-snug text-on-surface-muted">
                  Configure opening hours &amp; price tier anytime inside Partner Hub → Settings.
                  Your inventory starts completely empty.
                </p>
              </div>
            )}

            <Button type="submit" size="md" loading={submitting} disabled={isBusy} className="w-full h-10">
              {roleTab === 'partner'
                ? isSignup
                  ? 'Register Kitchen & Open Hub'
                  : 'Enter Partner Ops Hub'
                : isSignup
                  ? 'Create Account & Start Dining'
                  : 'Sign In'}
            </Button>

            {/* Clear Sign-In <-> Create Account inline link right under submit button */}
            <p className="pt-0.5 text-center text-[12px] text-on-surface-muted">
              {isSignup ? (
                <>
                  Already have an account?{' '}
                  <button
                    type="button"
                    onClick={() => handleModeSwitch('signin')}
                    className="font-semibold text-primary hover:underline"
                  >
                    Sign in
                  </button>
                </>
              ) : (
                <>
                  Don&apos;t have an account?{' '}
                  <button
                    type="button"
                    onClick={() => handleModeSwitch('signup')}
                    className="font-semibold text-primary hover:underline"
                  >
                    {roleTab === 'partner' ? 'Create restaurant account' : 'Create one'}
                  </button>
                </>
              )}
            </p>
          </form>

          {/* Compact Quick Demo Personas (Customer Sign In only so Signup fits cleanly) */}
          {roleTab === 'customer' && !isSignup && (
            <div className="mt-4 border-t border-border-subtle pt-3.5">
              <div className="flex items-center justify-between">
                <span className="text-[10.5px] font-semibold uppercase tracking-[0.08em] text-on-surface-muted">
                  Quick Demo Personas
                </span>
                <span className="font-mono text-[10px] text-on-surface-muted">1-click login</span>
              </div>
              <div className="mt-2 grid grid-cols-3 gap-1.5">
                {DEMO_PERSONAS.map((persona) => (
                  <button
                    key={persona.id}
                    type="button"
                    disabled={isBusy}
                    onClick={() => void handlePersonaClick(persona)}
                    className="rounded-xl border border-border-subtle bg-surface px-2 py-2 text-left transition-colors hover:border-primary/40 hover:bg-surface-tint disabled:opacity-60"
                  >
                    <p className="truncate text-[11.5px] font-semibold text-on-surface">
                      {persona.full_name.split(' ')[0]}
                    </p>
                    <p className="truncate text-[10px] text-on-surface-muted">
                      {switchingPersonaId === persona.id
                        ? 'Loading…'
                        : `${formatDietLabel(persona.diet)} · ${persona.city}`}
                    </p>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Compact Partner Demo Autofill (R001–R003 + R121–R123 Parth Testing) */}
          {roleTab === 'partner' && !isSignup && (
            <div className="mt-4 border-t border-border-subtle pt-3.5">
              <div className="flex items-center justify-between">
                <span className="text-[10.5px] font-semibold uppercase tracking-[0.08em] text-on-surface-muted">
                  Demo Partner Accounts
                </span>
                <span className="font-mono text-[10.5px] text-on-surface-muted">
                  1-click autofill
                </span>
              </div>
              <div className="mt-2 grid grid-cols-3 gap-1.5">
                {PARTNER_DEMO_ACCOUNTS.map((acct) => (
                  <button
                    key={acct.code}
                    type="button"
                    onClick={() => handleAutofillPartner(acct.email, acct.pw)}
                    className="rounded-xl border border-border-subtle bg-surface px-2 py-1.5 text-center transition-colors hover:border-primary/40 hover:bg-surface-tint"
                  >
                    <p className="font-mono text-[11.5px] font-semibold text-on-surface">
                      {acct.code}
                    </p>
                    <p className="truncate text-[9.5px] text-on-surface-muted">{acct.label}</p>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  )
}
