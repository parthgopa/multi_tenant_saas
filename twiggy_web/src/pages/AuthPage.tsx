import React, { useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import {
  HiMiniBuildingStorefront,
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
import { ALLERGENS, CITIES, type DietType } from '../types/api'

type RoleTab = 'customer' | 'partner'
type CustomerMode = 'signin' | 'signup'

const DIET_OPTIONS: DietType[] = ['veg', 'jain', 'eggetarian', 'nonveg']

const PARTNER_DEMO_ACCOUNTS = [
  { code: 'R001', email: 'partner_r001@twiggy.app', label: 'Kitchen R001' },
  { code: 'R002', email: 'partner_r002@twiggy.app', label: 'Kitchen R002' },
  { code: 'R003', email: 'partner_r003@twiggy.app', label: 'Kitchen R003' },
] as const

const PARTNER_DEMO_PASSWORD = 'Partner@123'

function resolveSafeNextPath(rawNext: string | null, fallback: string): string {
  if (!rawNext) return fallback
  const trimmed = rawNext.trim()
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/auth')) {
    return fallback
  }
  return trimmed
}

export function AuthPage() {
  const { login, signup, switchDemoPersona } = useAuth()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()

  const nextParam = searchParams.get('next')
  const safeCustomerNext = useMemo(() => resolveSafeNextPath(nextParam, '/explore'), [nextParam])

  const [roleTab, setRoleTab] = useState<RoleTab>('customer')
  const [customerMode, setCustomerMode] = useState<CustomerMode>('signin')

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

  const handleCustomerModeSwitch = (nextMode: CustomerMode) => {
    setCustomerMode(nextMode)
    setError(null)
  }

  const handleAutofillPartner = (demoEmail: string) => {
    setEmail(demoEmail)
    setPassword(PARTNER_DEMO_PASSWORD)
    setError(null)
  }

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
      if (roleTab === 'customer' && customerMode === 'signup') {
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
        setError('Unable to sign in right now. Please try again.')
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

  return (
    <div className="grid min-h-screen grid-cols-1 bg-surface lg:grid-cols-2">
      {/* Editorial Culinary Hero Panel */}
      <section className="relative h-64 overflow-hidden bg-on-surface lg:h-auto lg:min-h-screen">
        <img
          src={AUTH_HERO_IMAGE}
          alt="Sunlit Indian dining table with freshly plated dishes"
          className="h-full w-full object-cover object-center"
        />
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-t from-[#1A1614]/90 via-[#1A1614]/45 to-[#1A1614]/20"
        />

        <div className="absolute inset-x-0 bottom-0 p-6 sm:p-8 lg:p-12">
          <div className="max-w-lg">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-white/25 bg-white/15 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-white backdrop-blur-md">
              <HiMiniSparkles className="h-3.5 w-3.5 text-[#FFBE9F]" />
              Sunlit AI Food Concierge
            </span>
            <h1 className="mt-3 font-display text-3xl font-semibold leading-tight tracking-tight text-white sm:text-4xl lg:text-5xl">
              Dine without guesswork.
            </h1>
            <p className="mt-2.5 hidden text-[15px] leading-relaxed text-white/85 sm:block">
              Allergy-safe, diet-verified AI dining concierge across 6 Indian cities. Every dish is
              checked against your Jain, veg, and allergen guardrails before it reaches your cart.
            </p>

            <div className="mt-5 flex flex-wrap gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-white/25 bg-white/15 px-3 py-1.5 text-[12px] font-medium text-white backdrop-blur-md">
                <TbChefHat className="h-3.5 w-3.5 text-[#FFBE9F]" />
                120 Kitchens
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-white/25 bg-white/15 px-3 py-1.5 text-[12px] font-medium text-white backdrop-blur-md">
                <TbSoup className="h-3.5 w-3.5 text-[#FFBE9F]" />
                3,000+ Dishes
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-white/25 bg-white/15 px-3 py-1.5 text-[12px] font-medium text-white backdrop-blur-md">
                <HiMiniShieldCheck className="h-3.5 w-3.5 text-[#9EE4C2]" />
                Code-Verified Guardrails
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* Editorial Auth Form Panel */}
      <section className="flex items-center justify-center bg-surface px-4 py-8 sm:px-8 lg:px-12">
        <div className="w-full max-w-md animate-fade-up rounded-2xl border border-border-subtle bg-surface-elevated p-6 shadow-[var(--shadow-card)] sm:p-8">
          <div className="flex items-center justify-between gap-3">
            <BrandLogo subtitle="Food Concierge" />
            {nextParam && safeCustomerNext.startsWith('/group/') && (
              <span className="rounded-full bg-surface-tint px-2.5 py-1 text-[11px] font-semibold text-primary">
                Group Invite
              </span>
            )}
          </div>

          <p className="mt-4 text-[13px] text-on-surface-muted">
            {roleTab === 'partner'
              ? 'Manage live kitchen orders, stock alerts, sentiment, and AI purchase orders.'
              : customerMode === 'signup'
                ? 'Set your dietary preferences once — Twiggy Genie enforces them across every search and order.'
                : 'Sign in to continue discovering safe meals tailored to your palate.'}
          </p>

          {/* Role Toggle Pills */}
          <div className="mt-5 grid grid-cols-2 gap-1.5 rounded-full border border-border-subtle bg-surface-oat/70 p-1">
            <button
              type="button"
              onClick={() => handleRoleSwitch('customer')}
              className={`inline-flex items-center justify-center gap-1.5 rounded-full px-3 py-2 text-[12px] font-semibold transition-all ${
                roleTab === 'customer'
                  ? 'bg-surface-elevated text-on-surface shadow-xs'
                  : 'text-on-surface-muted hover:text-on-surface'
              }`}
            >
              <HiMiniUser className="h-4 w-4" />
              Customer
            </button>
            <button
              type="button"
              onClick={() => handleRoleSwitch('partner')}
              className={`inline-flex items-center justify-center gap-1.5 rounded-full px-3 py-2 text-[12px] font-semibold transition-all ${
                roleTab === 'partner'
                  ? 'bg-surface-elevated text-on-surface shadow-xs'
                  : 'text-on-surface-muted hover:text-on-surface'
              }`}
            >
              <HiMiniBuildingStorefront className="h-4 w-4" />
              Restaurant Partner
            </button>
          </div>

          {/* Customer Mode Toggle */}
          {roleTab === 'customer' && (
            <div className="mt-4 flex items-center gap-4 border-b border-border-subtle">
              <button
                type="button"
                onClick={() => handleCustomerModeSwitch('signin')}
                className={`border-b-2 pb-2.5 text-[13px] font-semibold transition-colors ${
                  customerMode === 'signin'
                    ? 'border-primary text-on-surface'
                    : 'border-transparent text-on-surface-muted hover:text-on-surface'
                }`}
              >
                Sign In
              </button>
              <button
                type="button"
                onClick={() => handleCustomerModeSwitch('signup')}
                className={`border-b-2 pb-2.5 text-[13px] font-semibold transition-colors ${
                  customerMode === 'signup'
                    ? 'border-primary text-on-surface'
                    : 'border-transparent text-on-surface-muted hover:text-on-surface'
                }`}
              >
                Create Account
              </button>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="mt-4 flex items-start gap-2 rounded-xl border border-error/25 bg-error-container px-3.5 py-2.5 text-[12px] font-medium text-on-error-container"
            >
              <HiMiniExclamationTriangle className="mt-0.5 h-4 w-4 shrink-0 text-error" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            {roleTab === 'customer' && customerMode === 'signup' && (
              <div>
                <label
                  htmlFor="auth-full-name"
                  className="mb-1.5 block text-[12px] font-semibold text-on-surface"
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
                  className="h-10 w-full rounded-xl border border-border-subtle bg-surface px-3.5 text-[13px] text-on-surface placeholder:text-on-surface-muted/70 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                />
              </div>
            )}

            <div>
              <label
                htmlFor="auth-email"
                className="mb-1.5 block text-[12px] font-semibold text-on-surface"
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
                placeholder={roleTab === 'partner' ? 'partner_r001@twiggy.app' : 'you@example.com'}
                className="h-10 w-full rounded-xl border border-border-subtle bg-surface px-3.5 text-[13px] text-on-surface placeholder:text-on-surface-muted/70 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
              />
            </div>

            <div>
              <label
                htmlFor="auth-password"
                className="mb-1.5 block text-[12px] font-semibold text-on-surface"
              >
                Password
              </label>
              <input
                id="auth-password"
                type="password"
                required
                autoComplete={
                  roleTab === 'customer' && customerMode === 'signup'
                    ? 'new-password'
                    : 'current-password'
                }
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter your password"
                className="h-10 w-full rounded-xl border border-border-subtle bg-surface px-3.5 text-[13px] text-on-surface placeholder:text-on-surface-muted/70 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
              />
            </div>

            {/* Customer Dietary Onboarding Fields */}
            {roleTab === 'customer' && customerMode === 'signup' && (
              <div className="space-y-4 rounded-xl border border-border-subtle bg-surface-oat/40 p-3.5">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="auth-city"
                      className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.06em] text-on-surface-muted"
                    >
                      City
                    </label>
                    <select
                      id="auth-city"
                      value={city}
                      onChange={(e) => setCity(e.target.value)}
                      className="h-9 w-full rounded-xl border border-border-subtle bg-surface-elevated px-2.5 text-[13px] text-on-surface focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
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
                      className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.06em] text-on-surface-muted"
                    >
                      Meal Budget (₹)
                    </label>
                    <input
                      id="auth-budget"
                      type="number"
                      min={100}
                      max={10000}
                      step={50}
                      value={budget}
                      onChange={(e) => setBudget(e.target.value)}
                      className="h-9 w-full rounded-xl border border-border-subtle bg-surface-elevated px-3 font-mono text-[13px] tabular-nums text-on-surface focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="auth-address"
                    className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.06em] text-on-surface-muted"
                  >
                    Delivery Address (Optional)
                  </label>
                  <input
                    id="auth-address"
                    type="text"
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    placeholder="Street, neighborhood, landmark"
                    className="h-9 w-full rounded-xl border border-border-subtle bg-surface-elevated px-3 text-[13px] text-on-surface placeholder:text-on-surface-muted/70 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                  />
                </div>

                <div>
                  <span className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-on-surface-muted">
                    <TbLeaf className="h-3.5 w-3.5 text-success" />
                    Dietary Preference
                  </span>
                  <div className="flex flex-wrap gap-1.5">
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
                  <span className="mb-2 block text-[11px] font-semibold uppercase tracking-[0.06em] text-on-surface-muted">
                    Allergen Exclusions
                  </span>
                  <div className="flex flex-wrap gap-1.5">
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

            <Button type="submit" size="lg" loading={submitting} disabled={isBusy} className="w-full">
              {roleTab === 'partner'
                ? 'Enter Partner Ops Hub'
                : customerMode === 'signup'
                  ? 'Create Account & Start Dining'
                  : 'Sign In'}
            </Button>
          </form>

          {/* Customer Quick Demo Persona Switcher */}
          {roleTab === 'customer' && (
            <div className="mt-6 border-t border-border-subtle pt-5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-on-surface-muted">
                  Quick Demo Personas
                </span>
                <span className="font-mono text-[10px] text-on-surface-muted">1-click login</span>
              </div>
              <div className="mt-2.5 space-y-2">
                {DEMO_PERSONAS.map((persona) => (
                  <button
                    key={persona.id}
                    type="button"
                    disabled={isBusy}
                    onClick={() => void handlePersonaClick(persona)}
                    className="flex w-full items-center justify-between rounded-xl border border-border-subtle bg-surface px-3.5 py-2.5 text-left transition-colors hover:border-primary/40 hover:bg-surface-tint disabled:opacity-60"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-[13px] font-semibold text-on-surface">
                        {persona.label}
                      </p>
                      <p className="truncate text-[11px] text-on-surface-muted">{persona.sublabel}</p>
                    </div>
                    <span className="ml-3 shrink-0 rounded-full bg-surface-elevated px-2.5 py-1 text-[11px] font-semibold text-primary border border-border-subtle">
                      {switchingPersonaId === persona.id ? 'Loading…' : 'Launch'}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Partner Demo Autofill Hints */}
          {roleTab === 'partner' && (
            <div className="mt-6 border-t border-border-subtle pt-5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-on-surface-muted">
                  Demo Partner Accounts
                </span>
                <span className="font-mono text-[11px] text-on-surface-muted">
                  pw: {PARTNER_DEMO_PASSWORD}
                </span>
              </div>
              <div className="mt-2.5 grid grid-cols-3 gap-2">
                {PARTNER_DEMO_ACCOUNTS.map((acct) => (
                  <button
                    key={acct.code}
                    type="button"
                    onClick={() => handleAutofillPartner(acct.email)}
                    className="rounded-xl border border-border-subtle bg-surface px-2.5 py-2 text-center transition-colors hover:border-primary/40 hover:bg-surface-tint"
                  >
                    <p className="font-mono text-[12px] font-semibold text-on-surface">
                      {acct.code}
                    </p>
                    <p className="mt-0.5 text-[10px] text-on-surface-muted">Autofill</p>
                  </button>
                ))}
              </div>
              <p className="mt-2.5 text-[11px] leading-relaxed text-on-surface-muted">
                Tenant-isolated accounts:{' '}
                <span className="font-mono">partner_r001@twiggy.app</span> to{' '}
                <span className="font-mono">partner_r003@twiggy.app</span>.
              </p>
            </div>
          )}
        </div>
      </section>
    </div>
  )
}
