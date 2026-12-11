import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext';
import { CartProvider } from './context/CartContext';
import { Navbar } from './components/Navbar';
import { CartDrawer } from './components/CartDrawer';
import { CustomerSupportPopup } from './components/CustomerSupportPopup';
import {
  CustomerRoute,
  PublicOnlyRoute,
  VendorRoute,
} from './components/ProtectedRoute';
import { StorefrontPage } from './pages/StorefrontPage';
import { ProductDetailPage } from './pages/ProductDetailPage';
import { AiArchitecturePage } from './pages/AiArchitecturePage';
import { MyOrdersPage } from './pages/MyOrdersPage';
import { AuthPage } from './pages/AuthPage';
import { VendorDashboardPage } from './pages/VendorDashboardPage';

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <CartProvider>
          <div className="min-h-screen bg-slate-50 text-slate-900">
            <Navbar />
            <CartDrawer />
            <CustomerSupportPopup />
            <Routes>
              <Route path="/" element={<StorefrontPage />} />
              <Route path="/product/:id" element={<ProductDetailPage />} />
              <Route path="/ai-architecture" element={<AiArchitecturePage />} />
              <Route
                path="/orders"
                element={
                  <CustomerRoute>
                    <MyOrdersPage />
                  </CustomerRoute>
                }
              />
              <Route
                path="/login"
                element={
                  <PublicOnlyRoute>
                    <AuthPage mode="login" />
                  </PublicOnlyRoute>
                }
              />
              <Route
                path="/register"
                element={
                  <PublicOnlyRoute>
                    <AuthPage mode="register" />
                  </PublicOnlyRoute>
                }
              />
              <Route
                path="/vendor"
                element={
                  <VendorRoute>
                    <VendorDashboardPage />
                  </VendorRoute>
                }
              />
              <Route path="/dashboard" element={<Navigate to="/vendor" replace />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </div>
        </CartProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}
