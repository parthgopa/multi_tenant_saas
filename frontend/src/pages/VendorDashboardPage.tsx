import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Bot,
  LayoutDashboard,
  LogOut,
  Menu,
  Package,
  Shield,
  ShoppingBag,
  ShoppingCart,
  Store,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { VendorOverviewView } from '../components/vendor/VendorOverviewView';
import { VendorProductsView } from '../components/vendor/VendorProductsView';
import { VendorOrdersView } from '../components/vendor/VendorOrdersView';
import { VendorAssistantView } from '../components/vendor/VendorAssistantView';
import { VendorGovernanceView } from '../components/vendor/VendorGovernanceView';

type SellerSection = 'overview' | 'products' | 'orders' | 'assistant' | 'governance';

const NAV_ITEMS: Array<{
  id: SellerSection;
  label: string;
  icon: typeof LayoutDashboard;
}> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'products', label: 'Products', icon: Package },
  { id: 'orders', label: 'Orders', icon: ShoppingCart },
  { id: 'assistant', label: 'AI Assistant', icon: Bot },
  { id: 'governance', label: 'AI Access & Activity', icon: Shield },
];

export function VendorDashboardPage() {
  const { vendor, logout, loginAsVendor } = useAuth();
  const navigate = useNavigate();

  const [section, setSection] = useState<SellerSection>('overview');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [switching, setSwitching] = useState(false);

  if (!vendor) return null;

  const handleLogout = () => {
    logout();
    navigate('/');
  };

  const handleSwitchStore = async (email: string) => {
    setSwitching(true);
    try {
      await loginAsVendor(email, 'password123');
      setSidebarOpen(false);
    } finally {
      setSwitching(false);
    }
  };

  const sidebarContent = (
    <div className="flex h-full flex-col bg-slate-900 text-slate-200">
      {/* Brand Header */}
      <div className="flex h-16 items-center justify-between border-b border-slate-800 px-5">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-500 text-white">
            <Store className="h-4 w-4" />
          </div>
          <div className="leading-tight">
            <span className="block text-sm font-bold text-white">Seller Hub</span>
            <span className="block text-[11px] text-slate-400">NovaMarket</span>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setSidebarOpen(false)}
          className="cursor-pointer rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white lg:hidden"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* Active Store Summary */}
      <div className="border-b border-slate-800 px-5 py-4">
        <p className="truncate text-sm font-bold text-white">{vendor.name}</p>
        <p className="mt-0.5 truncate text-xs text-slate-400">
          {vendor.contact_email}
        </p>
        <div className="mt-2.5 flex items-center justify-between rounded-lg bg-slate-800/80 px-3 py-2 text-xs">
          <span className="text-slate-400">Balance</span>
          <span className="font-mono font-bold text-emerald-400">
            ${Number(vendor.balance).toFixed(2)}
          </span>
        </div>
      </div>

      {/* Navigation Links */}
      <nav className="flex-1 space-y-1 px-3 py-4">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = section === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setSection(item.id);
                setSidebarOpen(false);
              }}
              className={`flex w-full cursor-pointer items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm font-medium transition ${
                active
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'text-slate-300 hover:bg-slate-800 hover:text-white'
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Bottom Store Switcher + Storefront + Logout */}
      <div className="space-y-2 border-t border-slate-800 p-4">
        <div className="rounded-lg bg-slate-800/70 p-2.5">
          <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Switch Store
          </p>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              disabled={switching || vendor.id === 1}
              onClick={() => handleSwitchStore('admin@apexelectronics.example')}
              className={`cursor-pointer rounded-md px-2 py-1 text-[11px] font-semibold transition ${
                vendor.id === 1
                  ? 'bg-indigo-500 text-white'
                  : 'bg-slate-700 text-slate-200 hover:bg-slate-600'
              }`}
            >
              Apex
            </button>
            <button
              type="button"
              disabled={switching || vendor.id === 2}
              onClick={() => handleSwitchStore('admin@urbanthreads.example')}
              className={`cursor-pointer rounded-md px-2 py-1 text-[11px] font-semibold transition ${
                vendor.id === 2
                  ? 'bg-indigo-500 text-white'
                  : 'bg-slate-700 text-slate-200 hover:bg-slate-600'
              }`}
            >
              Urban
            </button>
          </div>
        </div>

        <Link
          to="/"
          className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium text-slate-300 transition hover:bg-slate-800 hover:text-white"
        >
          <ShoppingBag className="h-4 w-4" />
          <span>View Public Storefront</span>
        </Link>

        <button
          type="button"
          onClick={handleLogout}
          className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium text-rose-300 transition hover:bg-slate-800 hover:text-rose-200"
        >
          <LogOut className="h-4 w-4" />
          <span>Sign Out</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-slate-50">
      {/* Desktop Left Sidebar */}
      <aside className="hidden w-64 shrink-0 lg:block">{sidebarContent}</aside>

      {/* Mobile Slide-Over Sidebar */}
      {sidebarOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-900/50"
            onClick={() => setSidebarOpen(false)}
          />
          <aside className="relative z-10 w-64 max-w-[80vw]">
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Right Main Content Workspace */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Mobile Top Bar */}
        <header className="flex h-14 items-center justify-between border-b border-slate-200 bg-white px-4 lg:hidden">
          <button
            type="button"
            onClick={() => setSidebarOpen(true)}
            className="cursor-pointer rounded-lg p-1.5 text-slate-600 hover:bg-slate-100"
          >
            <Menu className="h-5 w-5" />
          </button>
          <span className="text-sm font-bold text-slate-900">{vendor.name}</span>
          <span className="font-mono text-xs font-bold text-emerald-700">
            ${Number(vendor.balance).toFixed(2)}
          </span>
        </header>

        <main key={vendor.id} className="flex-1 p-5 sm:p-8">
          <div className="mx-auto max-w-6xl">
            {section === 'overview' && (
              <VendorOverviewView onNavigate={setSection} />
            )}
            {section === 'products' && <VendorProductsView />}
            {section === 'orders' && <VendorOrdersView />}
            {section === 'assistant' && <VendorAssistantView />}
            {section === 'governance' && <VendorGovernanceView />}
          </div>
        </main>
      </div>
    </div>
  );
}
