import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowRight,
  Building2,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Mail,
  ShoppingBag,
  Store,
  User,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { ApiError } from '../lib/api';

interface AuthPageProps {
  mode: 'login' | 'register';
}

const SLUG_REGEX = /^[a-z0-9-]+$/;

function toSlug(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

export function AuthPage({ mode }: AuthPageProps) {
  const {
    loginAsCustomer,
    registerAsCustomer,
    loginAsVendor,
    registerAsVendor,
  } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [accountType, setAccountType] = useState<'customer' | 'vendor'>(() =>
    searchParams.get('role') === 'vendor' ? 'vendor' : 'customer'
  );

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [fullName, setFullName] = useState('');
  const [vendorName, setVendorName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugManual, setSlugManual] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleVendorNameChange = (val: string) => {
    setVendorName(val);
    if (!slugManual) setSlug(toSlug(val));
  };

  const quickFill = (
    type: 'customer' | 'vendor',
    demoEmail: string,
    demoPassword?: string
  ) => {
    setAccountType(type);
    setEmail(demoEmail);
    setPassword(demoPassword ?? '');
    setError(null);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (mode === 'register' && password.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }

    if (mode === 'register' && accountType === 'vendor') {
      if (vendorName.trim().length < 2) {
        setError('Store name must be at least 2 characters.');
        return;
      }
      if (!SLUG_REGEX.test(slug) || slug.length < 2) {
        setError('Store URL handle must use lowercase letters, digits, or hyphens.');
        return;
      }
    }

    setSubmitting(true);
    try {
      if (accountType === 'customer') {
        if (mode === 'login') {
          await loginAsCustomer(email.trim(), password);
        } else {
          await registerAsCustomer({
            full_name: fullName.trim(),
            email: email.trim(),
            password,
          });
        }
        navigate('/', { replace: true });
      } else {
        if (mode === 'login') {
          await loginAsVendor(email.trim(), password);
        } else {
          await registerAsVendor({
            vendor_name: vendorName.trim(),
            slug: slug.trim(),
            contact_email: email.trim(),
            admin_name: fullName.trim(),
            password,
          });
        }
        navigate('/vendor', { replace: true });
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto flex h-[calc(100vh-4rem)] max-w-6xl items-center px-4 py-4 sm:px-6 lg:px-8">
      <div className="grid max-h-full w-full overflow-hidden rounded-3xl border border-slate-200/90 bg-white shadow-lg lg:h-[min(600px,calc(100vh-6rem))] lg:grid-cols-12">
        {/* LEFT COLUMN: Compact Auth Form (Fits Cleanly in 1 Viewport) */}
        <div className="flex flex-col justify-center overflow-y-auto px-6 py-6 sm:px-10 lg:col-span-6 lg:px-11">
          <div className="mx-auto w-full max-w-sm">
            {/* Segmented Role Switcher */}
            <div className="mb-4 grid grid-cols-2 gap-1.5 rounded-xl bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => {
                  setAccountType('customer');
                  setError(null);
                }}
                className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-bold transition ${
                  accountType === 'customer'
                    ? 'bg-white text-indigo-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <ShoppingBag className="h-3.5 w-3.5" />
                <span>Shopper</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setAccountType('vendor');
                  setError(null);
                }}
                className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-bold transition ${
                  accountType === 'vendor'
                    ? 'bg-white text-indigo-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Store className="h-3.5 w-3.5" />
                <span>Seller / Vendor</span>
              </button>
            </div>

            <h1 className="text-xl font-extrabold tracking-tight text-slate-900 sm:text-2xl">
              {mode === 'login'
                ? accountType === 'customer'
                  ? 'Sign in to Ether'
                  : 'Sign in to Seller Hub'
                : accountType === 'customer'
                  ? 'Create your account'
                  : 'Open your Ether store'}
            </h1>
            <p className="mt-1 text-xs text-slate-500">
              {accountType === 'customer'
                ? 'Fast checkout, live order tracking, and effortless returns.'
                : 'Manage products, fulfill customer orders, and grow your store.'}
            </p>

            {/* Quick Access Accounts (Login Mode) */}
            {mode === 'login' && (
              <div className="mt-4 rounded-xl border border-slate-200/80 bg-slate-50/80 p-2.5">
                <p className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Quick Access
                </p>
                {accountType === 'customer' ? (
                  <button
                    type="button"
                    onClick={() =>
                      quickFill('customer', 'alex.shopper@example.com', 'password123')
                    }
                    className="flex w-full cursor-pointer items-center justify-between rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-left text-xs transition hover:border-indigo-400"
                  >
                    <div>
                      <span className="font-bold text-slate-900">Alex Morgan</span>
                      <span className="ml-1.5 text-[11px] text-slate-500">
                        alex.shopper@example.com
                      </span>
                    </div>
                    <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700">
                      Demo
                    </span>
                  </button>
                ) : (
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => quickFill('vendor', 'vendoraccount1@gmail.com')}
                      className="cursor-pointer rounded-lg border border-indigo-200/80 bg-white px-2.5 py-1.5 text-left text-xs transition hover:border-indigo-500"
                    >
                      <span className="block font-bold text-slate-900">
                        HomeCraft Kitchen
                      </span>
                      <span className="block truncate text-[10px] text-indigo-600">
                        vendoraccount1@gmail.com
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => quickFill('vendor', 'harshaccount@gmail.com')}
                      className="cursor-pointer rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-left text-xs transition hover:border-indigo-400"
                    >
                      <span className="block font-bold text-slate-900">
                        HarshCreation
                      </span>
                      <span className="block truncate text-[10px] text-slate-500">
                        harshaccount@gmail.com
                      </span>
                    </button>
                  </div>
                )}
              </div>
            )}

            {error && (
              <div className="mt-3 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-600" />
                <span>{error}</span>
              </div>
            )}

            <form onSubmit={handleSubmit} className="mt-4 space-y-3">
              {mode === 'register' && accountType === 'vendor' && (
                <div className="grid gap-2.5 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">
                      Store Name
                    </label>
                    <div className="relative">
                      <Building2 className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
                      <input
                        type="text"
                        required
                        value={vendorName}
                        onChange={(e) => handleVendorNameChange(e.target.value)}
                        placeholder="Studio Hearth"
                        className="w-full rounded-xl border border-slate-300 bg-slate-50/40 py-2 pr-3 pl-9 text-sm text-slate-900 transition focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/15"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">
                      Store Handle
                    </label>
                    <input
                      type="text"
                      required
                      value={slug}
                      onChange={(e) => {
                        setSlugManual(true);
                        setSlug(e.target.value.toLowerCase());
                      }}
                      placeholder="studio-hearth"
                      className="w-full rounded-xl border border-slate-300 bg-slate-50/40 px-3 py-2 font-mono text-sm text-slate-900 transition focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/15"
                    />
                  </div>
                </div>
              )}

              {mode === 'register' && (
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    Full Name
                  </label>
                  <div className="relative">
                    <User className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
                    <input
                      type="text"
                      required
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="Alex Morgan"
                      className="w-full rounded-xl border border-slate-300 bg-slate-50/40 py-2 pr-3 pl-9 text-sm text-slate-900 transition focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/15"
                    />
                  </div>
                </div>
              )}

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Email Address
                </label>
                <div className="relative">
                  <Mail className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    className="w-full rounded-xl border border-slate-300 bg-slate-50/40 py-2 pr-3 pl-9 text-sm text-slate-900 transition focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/15"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Password
                </label>
                <div className="relative">
                  <KeyRound className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={6}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full rounded-xl border border-slate-300 bg-slate-50/40 py-2 pr-10 pl-9 text-sm text-slate-900 transition focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/15"
                  />
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute top-2 right-2.5 cursor-pointer rounded p-0.5 text-slate-400 hover:text-slate-600"
                  >
                    {showPassword ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-indigo-700 disabled:opacity-60"
              >
                {submitting ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <>
                    <span>
                      {mode === 'login' ? 'Sign In' : 'Create Account'}
                    </span>
                    <ArrowRight className="h-4 w-4" />
                  </>
                )}
              </button>
            </form>

            <p className="mt-4 text-center text-xs text-slate-500">
              {mode === 'login' ? (
                <>
                  New to Ether?{' '}
                  <Link
                    to={`/register?role=${accountType}`}
                    className="font-bold text-indigo-600 hover:text-indigo-700"
                  >
                    Create an account
                  </Link>
                </>
              ) : (
                <>
                  Already have an account?{' '}
                  <Link
                    to={`/login?role=${accountType}`}
                    className="font-bold text-indigo-600 hover:text-indigo-700"
                  >
                    Sign in
                  </Link>
                </>
              )}
            </p>
          </div>
        </div>

        {/* RIGHT COLUMN: Clean Full-Bleed E-Commerce Editorial Photo */}
        <div className="relative hidden overflow-hidden bg-slate-900 lg:col-span-6 lg:block">
          <img
            src="/ether-auth-hero.jpg"
            alt="Ether Home & Kitchen essentials"
            className="absolute inset-0 h-full w-full object-cover object-center"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-slate-950/75 via-slate-950/15 to-transparent" />

          <div className="absolute inset-x-8 bottom-8 text-white">
            <h2 className="text-2xl font-extrabold leading-tight tracking-tight drop-shadow-xs">
              Thoughtfully crafted for everyday living.
            </h2>
            <p className="mt-2 max-w-md text-xs leading-relaxed text-slate-200/95">
              Discover trusted Home &amp; Kitchen brands with express pan-India
              delivery, transparent pricing, and 30-day easy returns.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
