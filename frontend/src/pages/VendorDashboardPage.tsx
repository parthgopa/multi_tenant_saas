import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Bot,
  Boxes,
  Cpu,
  LayoutDashboard,
  LogOut,
  Menu,
  Package,
  Shield,
  ShoppingBag,
  ShoppingCart,
  Star,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { formatINR } from '../lib/format';
import { VendorOverviewView } from '../components/vendor/VendorOverviewView';
import { VendorProductsView } from '../components/vendor/VendorProductsView';
import { VendorInventoryView } from '../components/vendor/VendorInventoryView';
import { VendorOrdersView } from '../components/vendor/VendorOrdersView';
import { VendorReviewsView } from '../components/vendor/VendorReviewsView';
import { VendorAssistantView } from '../components/vendor/VendorAssistantView';
import { VendorGovernanceView } from '../components/vendor/VendorGovernanceView';
import { SellerNotificationBell } from '../components/vendor/SellerNotificationBell';

type SellerSection =
  | 'overview'
  | 'products'
  | 'inventory'
  | 'orders'
  | 'reviews'
  | 'assistant'
  | 'governance';

const NAV_ITEMS: Array<{
  id: SellerSection;
  label: string;
  icon: typeof LayoutDashboard;
}> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'products', label: 'Products', icon: Package },
  { id: 'inventory', label: 'Inventory & Restock', icon: Boxes },
  { id: 'orders', label: 'Orders', icon: ShoppingCart },
  { id: 'reviews', label: 'Reviews & Sentiment', icon: Star },
  { id: 'assistant', label: 'AI Operations Co-Pilot', icon: Bot },
  { id: 'governance', label: 'MCP & AI Governance', icon: Shield },
];

export function VendorDashboardPage() {
  const { vendor, logout } = useAuth();
  const navigate = useNavigate();

  const [section, setSection] = useState<SellerSection>('overview');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [pendingAiPrompt, setPendingAiPrompt] = useState<string | null>(null);

  const handleAskAi = (prompt: string) => {
    setPendingAiPrompt(prompt);
    setSection('assistant');
  };

  if (!vendor) return null;

  const handleLogout = () => {
    logout();
    navigate('/');
  };

  const sidebarContent = (
    <div className="flex h-full flex-col bg-slate-900 text-slate-200">
      {/* Brand Header */}
      <div className="flex h-16 items-center justify-between border-b border-slate-800 px-5">
        <div className="flex items-center gap-2.5">
          <img
            src="/ether-icon.jpg"
            alt="Ether"
            className="h-8 w-8 rounded-lg object-cover ring-1 ring-white/15"
          />
          <div className="leading-tight">
            <span className="block text-sm font-extrabold tracking-tight text-white">
              Ether
            </span>
            <span className="block text-[11px] text-slate-400">Seller Hub</span>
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
        <div className="flex items-center justify-between gap-2">
          <p className="truncate text-sm font-bold text-white">{vendor.name}</p>
          <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-indigo-300">
            Tenant #{vendor.id}
          </span>
        </div>
        <p className="mt-0.5 truncate text-xs text-slate-400">
          {vendor.contact_email}
        </p>
        <div className="mt-2.5 flex items-center justify-between rounded-lg bg-slate-800/80 px-3 py-2 text-xs">
          <span className="text-slate-400">Balance</span>
          <span className="font-mono font-bold text-emerald-400">
            {formatINR(vendor.balance)}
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

      {/* Bottom Utilities */}
      <div className="space-y-1.5 border-t border-slate-800 p-4">
        <Link
          to="/ai-architecture"
          className="flex w-full items-center gap-2.5 rounded-lg bg-indigo-500/15 px-3 py-2 text-xs font-semibold text-indigo-300 transition hover:bg-indigo-500/25 hover:text-white"
        >
          <Cpu className="h-4 w-4" />
          <span>AI Architecture Showcase</span>
        </Link>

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
      {/* Desktop Sticky Left Sidebar */}
      <aside className="sticky top-0 hidden h-screen w-64 shrink-0 lg:block">
        {sidebarContent}
      </aside>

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
        {/* Sticky Seller Top Bar (Mobile + Desktop Notification Bell) */}
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between border-b border-slate-200 bg-white/95 px-4 backdrop-blur sm:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              className="cursor-pointer rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 lg:hidden"
            >
              <Menu className="h-5 w-5" />
            </button>
            <span className="text-sm font-bold text-slate-900">
              {NAV_ITEMS.find((n) => n.id === section)?.label || vendor.name}
            </span>
          </div>

          <div className="flex items-center gap-3">
            <span className="hidden font-mono text-xs font-bold text-emerald-700 sm:inline-block lg:hidden">
              {formatINR(vendor.balance)}
            </span>
            <SellerNotificationBell onNavigate={setSection} />
          </div>
        </header>

        <main
          key={vendor.id}
          className={`flex-1 ${section === 'assistant' ? 'p-3 sm:p-5' : 'p-5 sm:p-8'}`}
        >
          <div className={section === 'assistant' ? 'mx-auto max-w-7xl' : 'mx-auto max-w-6xl'}>
            {section === 'overview' && (
              <VendorOverviewView onNavigate={setSection} />
            )}
            {section === 'products' && <VendorProductsView />}
            {section === 'inventory' && <VendorInventoryView onAskAi={handleAskAi} />}
            {section === 'orders' && <VendorOrdersView />}
            {section === 'reviews' && <VendorReviewsView onAskAi={handleAskAi} />}
            {section === 'assistant' && (
              <VendorAssistantView
                initialPrompt={pendingAiPrompt}
                onInitialPromptConsumed={() => setPendingAiPrompt(null)}
              />
            )}
            {section === 'governance' && <VendorGovernanceView />}
          </div>
        </main>
      </div>
    </div>
  );
}
