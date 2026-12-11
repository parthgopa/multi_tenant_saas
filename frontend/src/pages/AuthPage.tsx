import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  Building2,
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
    <div className="mx-auto flex min-h-[calc(100vh-4.5rem)] max-w-md flex-col justify-center px-4 py-10 sm:px-6">
      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8">
        {/* Account Role Selector */}
        <div className="mb-5 grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => {
              setAccountType('customer');
              setError(null);
            }}
            className={`flex cursor-pointer items-center justify-center gap-2 rounded-xl border py-2.5 text-xs font-semibold transition ${
              accountType === 'customer'
                ? 'border-indigo-600 bg-indigo-50 text-indigo-700'
                : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
            }`}
          >
            <ShoppingBag className="h-4 w-4" />
            <span>Shopper Account</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setAccountType('vendor');
              setError(null);
            }}
            className={`flex cursor-pointer items-center justify-center gap-2 rounded-xl border py-2.5 text-xs font-semibold transition ${
              accountType === 'vendor'
                ? 'border-indigo-600 bg-indigo-50 text-indigo-700'
                : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
            }`}
          >
            <Store className="h-4 w-4" />
            <span>Seller / Vendor</span>
          </button>
        </div>

        <h1 className="text-xl font-bold text-slate-900">
          {mode === 'login'
            ? accountType === 'customer'
              ? 'Sign in to Shop'
              : 'Seller Hub Sign In'
            : accountType === 'customer'
              ? 'Create Shopper Account'
              : 'Open Your NovaMarket Store'}
        </h1>
        <p className="mt-1 text-xs text-slate-500">
          {accountType === 'customer'
            ? 'Checkout faster, track live order deliveries, and chat with Support.'
            : 'Manage products, fulfill orders, and run store operations with your AI Assistant.'}
        </p>

        {/* Clean Quick Access Accounts (Login Mode) */}
        {mode === 'login' && (
          <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3">
            <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Quick Demo Sign-In
            </p>
            {accountType === 'customer' ? (
              <button
                type="button"
                onClick={() =>
                  quickFill('customer', 'alex.shopper@example.com', 'password123')
                }
                className="w-full cursor-pointer rounded-lg border border-slate-200 bg-white px-3 py-2 text-left text-xs transition hover:border-indigo-400"
              >
                <span className="font-semibold text-slate-900">Alex Morgan</span>{' '}
                <span className="text-slate-500">(alex.shopper@example.com)</span>
              </button>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => quickFill('vendor', 'vendoraccount1@gmail.com')}
                  className="cursor-pointer rounded-lg border border-indigo-200 bg-white px-2.5 py-2 text-left text-xs transition hover:border-indigo-500"
                >
                  <span className="block font-semibold text-slate-900">
                    HomeCraft Kitchen
                  </span>
                  <span className="text-[11px] text-indigo-600">
                    Home &amp; Kitchen • 10 items
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    quickFill(
                      'vendor',
                      'admin@apexelectronics.example',
                      'password123'
                    )
                  }
                  className="cursor-pointer rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-left text-xs transition hover:border-indigo-400"
                >
                  <span className="block font-semibold text-slate-900">
                    Apex Electronics
                  </span>
                  <span className="text-[11px] text-slate-500">
                    Tenant Isolation Demo
                  </span>
                </button>
              </div>
            )}
          </div>
        )}

        {error && (
          <div className="mt-4 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2.5 text-xs text-rose-800">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-5 space-y-3.5">
          {mode === 'register' && accountType === 'vendor' && (
            <>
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
                    placeholder="e.g. Summit Outdoor Gear"
                    className="w-full rounded-lg border border-slate-300 py-2 pr-3 pl-9 text-sm focus:border-indigo-500 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Store URL Handle
                </label>
                <input
                  type="text"
                  required
                  value={slug}
                  onChange={(e) => {
                    setSlugManual(true);
                    setSlug(e.target.value.toLowerCase());
                  }}
                  placeholder="summit-outdoor-gear"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm focus:border-indigo-500 focus:outline-none"
                />
              </div>
            </>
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
                  className="w-full rounded-lg border border-slate-300 py-2 pr-3 pl-9 text-sm focus:border-indigo-500 focus:outline-none"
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
                className="w-full rounded-lg border border-slate-300 py-2 pr-3 pl-9 text-sm focus:border-indigo-500 focus:outline-none"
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
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full rounded-lg border border-slate-300 py-2 pr-3 pl-9 text-sm focus:border-indigo-500 focus:outline-none"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-indigo-700 disabled:opacity-60"
          >
            {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
            <span>
              {mode === 'login' ? 'Sign In' : 'Create Account'}
            </span>
          </button>
        </form>

        <p className="mt-5 text-center text-xs text-slate-500">
          {mode === 'login' ? (
            <>
              New to NovaMarket?{' '}
              <Link
                to={`/register?role=${accountType}`}
                className="font-semibold text-indigo-600 hover:text-indigo-700"
              >
                Create an account
              </Link>
            </>
          ) : (
            <>
              Already have an account?{' '}
              <Link
                to={`/login?role=${accountType}`}
                className="font-semibold text-indigo-600 hover:text-indigo-700"
              >
                Sign in
              </Link>
            </>
          )}
        </p>
      </div>
    </div>
  );
}
