import { Navigate } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import type { ReactNode } from 'react';

function LoadingScreen() {
  return (
    <div className="flex min-h-[60vh] items-center justify-center">
      <div className="flex items-center gap-2.5 text-sm font-medium text-slate-600">
        <Loader2 className="h-5 w-5 animate-spin text-indigo-600" />
        <span>Loading your account...</span>
      </div>
    </div>
  );
}

export function VendorRoute({ children }: { children: ReactNode }) {
  const { vendor, isLoading } = useAuth();
  if (isLoading) return <LoadingScreen />;
  if (!vendor) return <Navigate to="/login?role=vendor" replace />;
  return <>{children}</>;
}

export function CustomerRoute({ children }: { children: ReactNode }) {
  const { customer, isLoading } = useAuth();
  if (isLoading) return <LoadingScreen />;
  if (!customer) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

export function PublicOnlyRoute({ children }: { children: ReactNode }) {
  const { role, isLoading } = useAuth();
  if (isLoading) return <LoadingScreen />;
  if (role === 'vendor') return <Navigate to="/vendor" replace />;
  if (role === 'customer') return <Navigate to="/" replace />;
  return <>{children}</>;
}
