import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  Cpu,
  Home,
  LogOut,
  Package,
  ShoppingBag,
  ShoppingCart,
  Store,
  User,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useCart } from '../context/CartContext';
import { NotificationBell } from './NotificationBell';

export function Navbar() {
  const { role, vendor, customer, logout } = useAuth();
  const { itemCount, openCart } = useCart();
  const navigate = useNavigate();
  const location = useLocation();

  // Vendor dashboard renders its own dedicated left sidebar layout
  if (location.pathname.startsWith('/vendor')) {
    return null;
  }

  const handleLogout = () => {
    logout();
    navigate('/');
  };

  return (
    <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-2 px-4 sm:px-6 lg:px-8">
        <div className="flex items-center gap-3 sm:gap-5">
          <Link to="/" className="flex items-center gap-2 text-slate-900">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-xs">
              <ShoppingBag className="h-5 w-5" />
            </div>
            <div className="leading-tight">
              <span className="block text-base font-bold tracking-tight sm:text-lg">
                NovaMarket
              </span>
              <span className="hidden text-[10px] font-medium text-slate-400 sm:block">
                AI-Powered Home &amp; Kitchen
              </span>
            </div>
          </Link>

          <nav className="flex items-center gap-1">
            <Link
              to="/"
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition sm:px-3 sm:text-sm ${
                location.pathname === '/'
                  ? 'bg-indigo-50 text-indigo-700'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <Home className="h-4 w-4" />
              <span>Home</span>
            </Link>

            <Link
              to="/ai-architecture"
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition sm:px-3 sm:text-sm ${
                location.pathname === '/ai-architecture'
                  ? 'bg-slate-900 text-white shadow-xs'
                  : 'border border-indigo-200 bg-indigo-50/70 text-indigo-700 hover:bg-indigo-100'
              }`}
            >
              <Cpu className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">AI Architecture</span>
              <span className="sm:hidden">AI Lab</span>
            </Link>

            {role === 'customer' && (
              <Link
                to="/orders"
                className={`hidden items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition md:inline-flex ${
                  location.pathname === '/orders'
                    ? 'bg-indigo-50 text-indigo-700'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Package className="h-4 w-4" />
                <span>My Orders</span>
              </Link>
            )}

            {role === 'vendor' && (
              <Link
                to="/vendor"
                className="hidden items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800 md:inline-flex"
              >
                <Store className="h-4 w-4" />
                <span>Seller Dashboard</span>
              </Link>
            )}
          </nav>
        </div>

        <div className="flex items-center gap-2 sm:gap-2.5">
          {role !== 'vendor' && (
            <button
              type="button"
              onClick={openCart}
              className="relative inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 sm:px-3 sm:text-sm"
            >
              <ShoppingCart className="h-4 w-4 text-indigo-600" />
              <span className="hidden sm:inline">Cart</span>
              {itemCount > 0 && (
                <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-indigo-600 px-1.5 text-xs font-bold text-white">
                  {itemCount}
                </span>
              )}
            </button>
          )}

          {customer ? (
            <div className="flex items-center gap-2">
              <NotificationBell />
              <Link
                to="/orders"
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 sm:px-3 sm:text-sm"
              >
                <User className="h-4 w-4 text-indigo-600" />
                <span className="hidden sm:inline">{customer.full_name}</span>
                <span className="sm:hidden">Orders</span>
              </Link>
              <button
                type="button"
                onClick={handleLogout}
                className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-2 text-xs font-medium text-white hover:bg-slate-800 sm:px-3 sm:text-sm"
              >
                <LogOut className="h-4 w-4" />
                <span className="hidden sm:inline">Sign Out</span>
              </button>
            </div>
          ) : vendor ? (
            <div className="flex items-center gap-2">
              <Link
                to="/vendor"
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-700 sm:text-sm"
              >
                <Store className="h-4 w-4" />
                <span>{vendor.name}</span>
              </Link>
              <button
                type="button"
                onClick={handleLogout}
                className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <LogOut className="h-4 w-4" />
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <Link
                to="/login"
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 sm:text-sm"
              >
                Sign In
              </Link>
              <Link
                to="/register"
                className="rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-700 sm:text-sm"
              >
                Register
              </Link>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
