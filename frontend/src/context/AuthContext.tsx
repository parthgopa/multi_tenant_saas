import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import {
  ensureVendorMcpKey,
  fetchCustomerMe,
  fetchVendorMe,
  loginCustomer,
  loginVendor,
  registerCustomer,
  registerVendor,
} from '../lib/api';
import type {
  CustomerProfile,
  McpKeyInfo,
  VendorProfile,
  VendorRegisterPayload,
} from '../types/api';

const VENDOR_TOKEN_KEY = 'novamarket_vendor_jwt';
const CUSTOMER_TOKEN_KEY = 'novamarket_customer_jwt';

interface AuthContextValue {
  role: 'vendor' | 'customer' | null;
  token: string | null;
  vendor: VendorProfile | null;
  mcpKey: McpKeyInfo | null;
  customerToken: string | null;
  customer: CustomerProfile | null;
  isLoading: boolean;
  loginAsVendor: (email: string, password: string) => Promise<void>;
  registerAsVendor: (payload: VendorRegisterPayload) => Promise<void>;
  loginAsCustomer: (email: string, password: string) => Promise<void>;
  registerAsCustomer: (payload: {
    full_name: string;
    email: string;
    password: string;
  }) => Promise<void>;
  logout: () => void;
  refreshVendor: () => Promise<void>;
  refreshMcpKey: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [token, setToken] = useState<string | null>(() =>
    localStorage.getItem(VENDOR_TOKEN_KEY)
  );
  const [vendor, setVendor] = useState<VendorProfile | null>(null);
  const [mcpKey, setMcpKey] = useState<McpKeyInfo | null>(null);

  const [customerToken, setCustomerToken] = useState<string | null>(() =>
    localStorage.getItem(CUSTOMER_TOKEN_KEY)
  );
  const [customer, setCustomer] = useState<CustomerProfile | null>(null);

  const [isLoading, setIsLoading] = useState<boolean>(() =>
    Boolean(
      localStorage.getItem(VENDOR_TOKEN_KEY) ||
        localStorage.getItem(CUSTOMER_TOKEN_KEY)
    )
  );

  const hydrateVendor = useCallback(async (jwtToken: string) => {
    const profile = await fetchVendorMe(jwtToken);
    setVendor(profile);
    const keyInfo = await ensureVendorMcpKey(profile.id, profile.name);
    setMcpKey(keyInfo);
  }, []);

  useEffect(() => {
    let active = true;
    const savedVendor = localStorage.getItem(VENDOR_TOKEN_KEY);
    const savedCustomer = localStorage.getItem(CUSTOMER_TOKEN_KEY);

    async function init() {
      if (savedVendor) {
        try {
          await hydrateVendor(savedVendor);
        } catch {
          if (active) {
            localStorage.removeItem(VENDOR_TOKEN_KEY);
            setToken(null);
            setVendor(null);
            setMcpKey(null);
          }
        }
      } else if (savedCustomer) {
        try {
          const prof = await fetchCustomerMe(savedCustomer);
          if (active) setCustomer(prof);
        } catch {
          if (active) {
            localStorage.removeItem(CUSTOMER_TOKEN_KEY);
            setCustomerToken(null);
            setCustomer(null);
          }
        }
      }
      if (active) setIsLoading(false);
    }

    void init();
    return () => {
      active = false;
    };
  }, [hydrateVendor]);

  const clearCustomer = () => {
    localStorage.removeItem(CUSTOMER_TOKEN_KEY);
    setCustomerToken(null);
    setCustomer(null);
  };

  const clearVendor = () => {
    localStorage.removeItem(VENDOR_TOKEN_KEY);
    setToken(null);
    setVendor(null);
    setMcpKey(null);
  };

  const loginAsVendor = useCallback(
    async (email: string, password: string) => {
      const auth = await loginVendor(email, password);
      clearCustomer();
      localStorage.setItem(VENDOR_TOKEN_KEY, auth.access_token);
      setToken(auth.access_token);
      await hydrateVendor(auth.access_token);
    },
    [hydrateVendor]
  );

  const registerAsVendor = useCallback(
    async (payload: VendorRegisterPayload) => {
      const auth = await registerVendor(payload);
      clearCustomer();
      localStorage.setItem(VENDOR_TOKEN_KEY, auth.access_token);
      setToken(auth.access_token);
      await hydrateVendor(auth.access_token);
    },
    [hydrateVendor]
  );

  const loginAsCustomer = useCallback(async (email: string, password: string) => {
    const auth = await loginCustomer(email, password);
    clearVendor();
    localStorage.setItem(CUSTOMER_TOKEN_KEY, auth.access_token);
    setCustomerToken(auth.access_token);
    setCustomer(auth.customer);
  }, []);

  const registerAsCustomer = useCallback(
    async (payload: { full_name: string; email: string; password: string }) => {
      const auth = await registerCustomer(payload);
      clearVendor();
      localStorage.setItem(CUSTOMER_TOKEN_KEY, auth.access_token);
      setCustomerToken(auth.access_token);
      setCustomer(auth.customer);
    },
    []
  );

  const logout = useCallback(() => {
    clearVendor();
    clearCustomer();
  }, []);

  const refreshVendor = useCallback(async () => {
    if (!token) return;
    const profile = await fetchVendorMe(token);
    setVendor(profile);
  }, [token]);

  const refreshMcpKey = useCallback(async () => {
    if (!vendor) return;
    const keyInfo = await ensureVendorMcpKey(vendor.id, vendor.name);
    setMcpKey(keyInfo);
  }, [vendor]);

  const role: 'vendor' | 'customer' | null = vendor
    ? 'vendor'
    : customer
      ? 'customer'
      : null;

  return (
    <AuthContext.Provider
      value={{
        role,
        token,
        vendor,
        mcpKey,
        customerToken,
        customer,
        isLoading,
        loginAsVendor,
        registerAsVendor,
        loginAsCustomer,
        registerAsCustomer,
        logout,
        refreshVendor,
        refreshMcpKey,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}
