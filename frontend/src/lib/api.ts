import type {
  AnalyticsSummary,
  AuditLog,
  AuthTokenResponse,
  ChatResponse,
  CheckoutResponse,
  CustomerAuthResponse,
  CustomerChatResponse,
  CustomerOrderItem,
  CustomerProductAlert,
  CustomerProfile,
  InventoryHealthSummary,
  McpKeyInfo,
  McpToolInfo,
  NotificationListResponse,
  Order,
  PaymentResponse,
  Product,
  ProductCreatePayload,
  ProductUpdatePayload,
  PurchaseOrderCreatePayload,
  PurchaseOrderItem,
  RagStat,
  RagTestResponse,
  ServiceHealth,
  StoreProductDetail,
  StoreProductItem,
  StoreProductReviewsResponse,
  StoreReviewItem,
  StoreVendorItem,
  SupplierCreatePayload,
  SupplierItem,
  ThreadStateResponse,
  VendorProfile,
  VendorRegisterPayload,
  VendorReviewItem,
  VendorReviewSummary,
} from '../types/api';

export const COMMERCE_API_URL =
  import.meta.env.VITE_COMMERCE_API_URL || 'http://localhost:8010';
export const MCP_GATEWAY_URL =
  import.meta.env.VITE_MCP_GATEWAY_URL || 'http://localhost:8011';
export const AGENT_API_URL =
  import.meta.env.VITE_AGENT_API_URL || 'http://localhost:8012';

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function parseError(res: Response): Promise<string> {
  try {
    const body = await res.json();
    if (typeof body?.detail === 'string') return body.detail;
    if (Array.isArray(body?.detail)) {
      return body.detail
        .map((item: { loc?: string[]; msg?: string }) => {
          const field = item.loc ? item.loc[item.loc.length - 1] : '';
          return field ? `${field}: ${item.msg}` : item.msg;
        })
        .join(' • ');
    }
    return `Request failed (${res.status})`;
  } catch {
    return `Request failed (${res.status})`;
  }
}

async function apiRequest<T>(url: string, options: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
    });
  } catch {
    throw new ApiError(
      'Unable to connect to the server right now. Please make sure the platform services are running.',
      0
    );
  }

  if (!res.ok) {
    throw new ApiError(await parseError(res), res.status);
  }
  return (await res.json()) as T;
}

function authHeaders(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

// ============================================================================
// PUBLIC STOREFRONT & SHOPPER ACCOUNT
// ============================================================================

export async function fetchStoreVendors(): Promise<StoreVendorItem[]> {
  return apiRequest<StoreVendorItem[]>(`${COMMERCE_API_URL}/api/store/vendors`);
}

export async function fetchStoreProducts(params?: {
  vendor_id?: number;
  category?: string;
  q?: string;
}): Promise<StoreProductItem[]> {
  const qs = new URLSearchParams();
  if (params?.vendor_id) qs.set('vendor_id', String(params.vendor_id));
  if (params?.category) qs.set('category', params.category);
  if (params?.q) qs.set('q', params.q);
  const query = qs.toString();
  return apiRequest<StoreProductItem[]>(
    `${COMMERCE_API_URL}/api/store/products${query ? `?${query}` : ''}`
  );
}

export async function fetchStoreProductDetail(
  identifier: string
): Promise<StoreProductDetail> {
  return apiRequest<StoreProductDetail>(
    `${COMMERCE_API_URL}/api/store/products/${encodeURIComponent(identifier)}`
  );
}

export async function fetchProductReviews(
  identifier: string,
  params?: { rating?: number; sentiment?: string; limit?: number; offset?: number }
): Promise<StoreProductReviewsResponse> {
  const qs = new URLSearchParams();
  if (params?.rating) qs.set('rating', String(params.rating));
  if (params?.sentiment) qs.set('sentiment', params.sentiment);
  if (params?.limit) qs.set('limit', String(params.limit));
  if (params?.offset) qs.set('offset', String(params.offset));
  const q = qs.toString();
  return apiRequest<StoreProductReviewsResponse>(
    `${COMMERCE_API_URL}/api/store/products/${encodeURIComponent(identifier)}/reviews${q ? `?${q}` : ''}`
  );
}

export async function createProductReview(
  customerToken: string,
  identifier: string,
  payload: { rating: number; title: string; comment: string }
): Promise<StoreReviewItem> {
  return apiRequest<StoreReviewItem>(
    `${COMMERCE_API_URL}/api/store/products/${encodeURIComponent(identifier)}/reviews`,
    {
      method: 'POST',
      headers: authHeaders(customerToken),
      body: JSON.stringify(payload),
    }
  );
}

export async function fetchVendorReviews(
  token: string,
  params?: {
    product_id?: number;
    sentiment?: string;
    max_rating?: number;
    unanswered_only?: boolean;
    limit?: number;
    offset?: number;
  }
): Promise<VendorReviewItem[]> {
  const qs = new URLSearchParams();
  if (params?.product_id) qs.set('product_id', String(params.product_id));
  if (params?.sentiment) qs.set('sentiment', params.sentiment);
  if (params?.max_rating) qs.set('max_rating', String(params.max_rating));
  if (params?.unanswered_only) qs.set('unanswered_only', 'true');
  if (params?.limit) qs.set('limit', String(params.limit));
  if (params?.offset) qs.set('offset', String(params.offset));
  const q = qs.toString();
  return apiRequest<VendorReviewItem[]>(
    `${COMMERCE_API_URL}/api/reviews${q ? `?${q}` : ''}`,
    { headers: authHeaders(token) }
  );
}

export async function fetchVendorReviewSummary(
  token: string
): Promise<VendorReviewSummary> {
  return apiRequest<VendorReviewSummary>(`${COMMERCE_API_URL}/api/reviews/summary`, {
    headers: authHeaders(token),
  });
}

export async function replyToVendorReview(
  token: string,
  reviewId: number,
  reply: string
): Promise<VendorReviewItem> {
  return apiRequest<VendorReviewItem>(
    `${COMMERCE_API_URL}/api/reviews/${reviewId}/reply`,
    {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({ reply }),
    }
  );
}

export async function moderateVendorReview(
  token: string,
  reviewId: number,
  isVisible: boolean
): Promise<VendorReviewItem> {
  return apiRequest<VendorReviewItem>(
    `${COMMERCE_API_URL}/api/reviews/${reviewId}/visibility`,
    {
      method: 'PATCH',
      headers: authHeaders(token),
      body: JSON.stringify({ is_visible: isVisible }),
    }
  );
}

export async function deleteVendorReview(
  token: string,
  reviewId: number
): Promise<{ deleted: boolean; review_id: number; message: string }> {
  return apiRequest(`${COMMERCE_API_URL}/api/reviews/${reviewId}`, {
    method: 'DELETE',
    headers: authHeaders(token),
  });
}

export async function loginCustomer(
  email: string,
  password: string
): Promise<CustomerAuthResponse> {
  return apiRequest<CustomerAuthResponse>(`${COMMERCE_API_URL}/api/store/auth/login`, {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
}

export async function registerCustomer(payload: {
  full_name: string;
  email: string;
  password: string;
}): Promise<CustomerAuthResponse> {
  return apiRequest<CustomerAuthResponse>(`${COMMERCE_API_URL}/api/store/auth/register`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function fetchCustomerMe(token: string): Promise<CustomerProfile> {
  return apiRequest<CustomerProfile>(`${COMMERCE_API_URL}/api/store/auth/me`, {
    headers: authHeaders(token),
  });
}

export async function checkoutCustomerCart(
  token: string,
  items: Array<{ product_id: number; quantity: number }>,
  notes?: string
): Promise<CheckoutResponse> {
  return apiRequest<CheckoutResponse>(`${COMMERCE_API_URL}/api/store/checkout`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify({
      items,
      payment_method: 'card_dummy',
      notes: notes || undefined,
    }),
  });
}

export async function fetchCustomerOrders(token: string): Promise<CustomerOrderItem[]> {
  return apiRequest<CustomerOrderItem[]>(`${COMMERCE_API_URL}/api/store/orders`, {
    headers: authHeaders(token),
  });
}

export async function fetchCustomerNotifications(
  token: string
): Promise<NotificationListResponse> {
  return apiRequest<NotificationListResponse>(
    `${COMMERCE_API_URL}/api/store/notifications`,
    { headers: authHeaders(token) }
  );
}

export async function markAllNotificationsRead(token: string): Promise<void> {
  await apiRequest(`${COMMERCE_API_URL}/api/store/notifications/read-all`, {
    method: 'POST',
    headers: authHeaders(token),
  });
}

export function getNotificationsWsUrl(token: string): string {
  if (
    COMMERCE_API_URL.startsWith('http://') ||
    COMMERCE_API_URL.startsWith('https://')
  ) {
    const wsBase = COMMERCE_API_URL.replace(/^http/, 'ws');
    return `${wsBase}/ws/notifications?token=${encodeURIComponent(token)}`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${COMMERCE_API_URL}/ws/notifications?token=${encodeURIComponent(token)}`;
}

export async function fetchVendorNotifications(
  vendorToken: string
): Promise<NotificationListResponse> {
  return apiRequest<NotificationListResponse>(
    `${COMMERCE_API_URL}/api/store/vendor-notifications`,
    { headers: authHeaders(vendorToken) }
  );
}

export async function markAllVendorNotificationsRead(
  vendorToken: string
): Promise<void> {
  await apiRequest(`${COMMERCE_API_URL}/api/store/vendor-notifications/read-all`, {
    method: 'POST',
    headers: authHeaders(vendorToken),
  });
}

export function getVendorNotificationsWsUrl(vendorToken: string): string {
  if (
    COMMERCE_API_URL.startsWith('http://') ||
    COMMERCE_API_URL.startsWith('https://')
  ) {
    const wsBase = COMMERCE_API_URL.replace(/^http/, 'ws');
    return `${wsBase}/ws/vendor-notifications?token=${encodeURIComponent(vendorToken)}`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${COMMERCE_API_URL}/ws/vendor-notifications?token=${encodeURIComponent(vendorToken)}`;
}

export async function sendCustomerSupportMessage(
  customerToken: string,
  message: string,
  history: Array<{ role: string; content: string }>,
  options?: {
    cartItems?: Array<{
      product_id: number;
      name: string;
      sku: string;
      price: number;
      quantity: number;
    }>;
    language?: string;
  }
): Promise<CustomerChatResponse> {
  return apiRequest<CustomerChatResponse>(`${AGENT_API_URL}/api/chat/customer`, {
    method: 'POST',
    headers: authHeaders(customerToken),
    body: JSON.stringify({
      message,
      history,
      cart_items: options?.cartItems || [],
      language: options?.language || 'auto',
    }),
  });
}

export async function fetchCustomerAlerts(
  customerToken: string
): Promise<CustomerProductAlert[]> {
  return apiRequest<CustomerProductAlert[]>(`${COMMERCE_API_URL}/api/store/alerts`, {
    headers: authHeaders(customerToken),
  });
}

export async function createCustomerAlert(
  customerToken: string,
  payload: {
    product_id: number;
    alert_type: 'price_drop' | 'back_in_stock';
    target_price?: number;
  }
): Promise<CustomerProductAlert> {
  return apiRequest<CustomerProductAlert>(`${COMMERCE_API_URL}/api/store/alerts`, {
    method: 'POST',
    headers: authHeaders(customerToken),
    body: JSON.stringify(payload),
  });
}

export async function deleteCustomerAlert(
  customerToken: string,
  alertId: number
): Promise<{ deleted: boolean; alert_id: number }> {
  return apiRequest(`${COMMERCE_API_URL}/api/store/alerts/${alertId}`, {
    method: 'DELETE',
    headers: authHeaders(customerToken),
  });
}

export async function confirmCustomerRefund(
  customerToken: string,
  orderId: number,
  confirmed: boolean
): Promise<CustomerChatResponse> {
  return apiRequest<CustomerChatResponse>(
    `${AGENT_API_URL}/api/chat/customer/confirm-refund`,
    {
      method: 'POST',
      headers: authHeaders(customerToken),
      body: JSON.stringify({ order_id: orderId, confirmed }),
    }
  );
}

// ============================================================================
// VENDOR AUTH & STORE OPERATIONS
// ============================================================================

export async function loginVendor(
  email: string,
  password: string
): Promise<AuthTokenResponse> {
  return apiRequest<AuthTokenResponse>(`${COMMERCE_API_URL}/api/auth/login`, {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
}

export async function registerVendor(
  payload: VendorRegisterPayload
): Promise<AuthTokenResponse> {
  return apiRequest<AuthTokenResponse>(`${COMMERCE_API_URL}/api/vendors/register`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function fetchVendorMe(token: string): Promise<VendorProfile> {
  return apiRequest<VendorProfile>(`${COMMERCE_API_URL}/api/vendors/me`, {
    headers: authHeaders(token),
  });
}

export async function fetchAnalyticsSummary(token: string): Promise<AnalyticsSummary> {
  return apiRequest<AnalyticsSummary>(`${COMMERCE_API_URL}/api/analytics/summary`, {
    headers: authHeaders(token),
  });
}

export async function fetchProducts(token: string): Promise<Product[]> {
  return apiRequest<Product[]>(`${COMMERCE_API_URL}/api/products`, {
    headers: authHeaders(token),
  });
}

export async function createProduct(
  token: string,
  payload: ProductCreatePayload
): Promise<Product> {
  return apiRequest<Product>(`${COMMERCE_API_URL}/api/products`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify(payload),
  });
}

export async function updateProduct(
  token: string,
  productId: number,
  payload: ProductUpdatePayload
): Promise<Product> {
  return apiRequest<Product>(`${COMMERCE_API_URL}/api/products/${productId}`, {
    method: 'PATCH',
    headers: authHeaders(token),
    body: JSON.stringify(payload),
  });
}

export async function deleteProduct(
  token: string,
  productId: number
): Promise<{ deleted: boolean; product_id: number; message: string }> {
  return apiRequest<{ deleted: boolean; product_id: number; message: string }>(
    `${COMMERCE_API_URL}/api/products/${productId}`,
    {
      method: 'DELETE',
      headers: authHeaders(token),
    }
  );
}

export async function uploadProductImage(
  token: string,
  file: File
): Promise<{ id: number; image_url: string; filename: string; size_bytes: number }> {
  const dataBase64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read selected image file.'));
    reader.readAsDataURL(file);
  });

  return apiRequest<{
    id: number;
    image_url: string;
    filename: string;
    size_bytes: number;
  }>(`${COMMERCE_API_URL}/api/images/upload`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify({
      filename: file.name,
      content_type: file.type || 'image/jpeg',
      data_base64: dataBase64,
    }),
  });
}

export async function updateProductStock(
  token: string,
  productId: number,
  stockQuantity: number
): Promise<Product> {
  return apiRequest<Product>(`${COMMERCE_API_URL}/api/products/${productId}/stock`, {
    method: 'PATCH',
    headers: authHeaders(token),
    body: JSON.stringify({ stock_quantity: stockQuantity }),
  });
}

export async function fetchOrders(token: string): Promise<Order[]> {
  return apiRequest<Order[]>(`${COMMERCE_API_URL}/api/orders`, {
    headers: authHeaders(token),
  });
}

export async function updateOrderStatus(
  token: string,
  orderId: number,
  status: 'paid' | 'shipped' | 'delivered'
): Promise<Order> {
  return apiRequest<Order>(`${COMMERCE_API_URL}/api/orders/${orderId}/status`, {
    method: 'PATCH',
    headers: authHeaders(token),
    body: JSON.stringify({ status }),
  });
}

export async function chargeOrderPayment(
  token: string,
  orderId: number
): Promise<PaymentResponse> {
  return apiRequest<PaymentResponse>(`${COMMERCE_API_URL}/api/payments/charge`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify({ order_id: orderId, payment_method: 'card_dummy' }),
  });
}

export async function refundVendorOrder(
  token: string,
  orderId: number
): Promise<{ order_id: number; status: string; message: string }> {
  return apiRequest(`${COMMERCE_API_URL}/api/orders/${orderId}/refund`, {
    method: 'POST',
    headers: authHeaders(token),
  });
}

// ============================================================================
// SMART INVENTORY, SUPPLIERS & PURCHASE ORDERS
// ============================================================================

export async function fetchInventoryHealth(
  token: string
): Promise<InventoryHealthSummary> {
  return apiRequest<InventoryHealthSummary>(
    `${COMMERCE_API_URL}/api/inventory/health`,
    { headers: authHeaders(token) }
  );
}

export async function fetchSuppliers(token: string): Promise<SupplierItem[]> {
  return apiRequest<SupplierItem[]>(`${COMMERCE_API_URL}/api/suppliers`, {
    headers: authHeaders(token),
  });
}

export async function createSupplier(
  token: string,
  payload: SupplierCreatePayload
): Promise<SupplierItem> {
  return apiRequest<SupplierItem>(`${COMMERCE_API_URL}/api/suppliers`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify(payload),
  });
}

export async function updateInventorySettings(
  token: string,
  productId: number,
  payload: {
    reorder_point?: number;
    cost_price?: number;
    preferred_supplier_id?: number;
  }
): Promise<Product> {
  return apiRequest<Product>(
    `${COMMERCE_API_URL}/api/inventory/products/${productId}/settings`,
    {
      method: 'PATCH',
      headers: authHeaders(token),
      body: JSON.stringify(payload),
    }
  );
}

export async function fetchPurchaseOrders(
  token: string,
  statusFilter?: string
): Promise<PurchaseOrderItem[]> {
  const qs = statusFilter ? `?status=${encodeURIComponent(statusFilter)}` : '';
  return apiRequest<PurchaseOrderItem[]>(
    `${COMMERCE_API_URL}/api/purchase-orders${qs}`,
    { headers: authHeaders(token) }
  );
}

export async function createPurchaseOrder(
  token: string,
  payload: PurchaseOrderCreatePayload
): Promise<PurchaseOrderItem> {
  return apiRequest<PurchaseOrderItem>(
    `${COMMERCE_API_URL}/api/purchase-orders`,
    {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify(payload),
    }
  );
}

export async function receivePurchaseOrder(
  token: string,
  poId: number
): Promise<PurchaseOrderItem> {
  return apiRequest<PurchaseOrderItem>(
    `${COMMERCE_API_URL}/api/purchase-orders/${poId}/receive`,
    {
      method: 'POST',
      headers: authHeaders(token),
    }
  );
}

export async function cancelPurchaseOrder(
  token: string,
  poId: number
): Promise<PurchaseOrderItem> {
  return apiRequest<PurchaseOrderItem>(
    `${COMMERCE_API_URL}/api/purchase-orders/${poId}/cancel`,
    {
      method: 'POST',
      headers: authHeaders(token),
    }
  );
}

// ============================================================================
// VENDOR AI ASSISTANT & PERMISSIONS
// ============================================================================

export async function ensureVendorMcpKey(
  vendorId: number,
  vendorName: string
): Promise<McpKeyInfo | null> {
  try {
    return await apiRequest<McpKeyInfo>(`${MCP_GATEWAY_URL}/admin/keys/ensure`, {
      method: 'POST',
      body: JSON.stringify({ vendor_id: vendorId, vendor_name: vendorName }),
    });
  } catch {
    return null;
  }
}

export async function fetchMcpTools(): Promise<{ count: number; tools: McpToolInfo[] }> {
  return apiRequest(`${MCP_GATEWAY_URL}/admin/tools`);
}

export async function updateVendorMcpPermission(
  vendorId: number,
  permission: 'read_only' | 'read_write'
): Promise<{ vendor_id: number; vendor_name: string; permission: 'read_only' | 'read_write' }> {
  return apiRequest(`${MCP_GATEWAY_URL}/admin/keys/${vendorId}/permission`, {
    method: 'PATCH',
    body: JSON.stringify({ permission }),
  });
}

export async function fetchAuditLogs(
  vendorId?: number | null,
  limit = 50
): Promise<AuditLog[]> {
  const params = new URLSearchParams({ limit: String(limit) });
  if (vendorId !== undefined && vendorId !== null) {
    params.set('vendor_id', String(vendorId));
  }
  return apiRequest<AuditLog[]>(`${MCP_GATEWAY_URL}/admin/audit-logs?${params.toString()}`);
}

export async function triggerRagReindex(): Promise<{
  total_documents: number;
  newly_embedded: number;
  skipped_unchanged: number;
} | null> {
  try {
    return await apiRequest(`${MCP_GATEWAY_URL}/admin/rag/reindex`, { method: 'POST' });
  } catch {
    return null;
  }
}

export async function fetchRagStats(): Promise<RagStat[]> {
  return apiRequest<RagStat[]>(`${MCP_GATEWAY_URL}/admin/rag/stats`);
}

export async function testHybridRag(payload: {
  query: string;
  vendor_id?: number | null;
  mode?: 'knowledge' | 'tools';
  top_k?: number;
}): Promise<RagTestResponse> {
  return apiRequest<RagTestResponse>(`${MCP_GATEWAY_URL}/admin/rag/test`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

async function pingService(
  name: string,
  port: number,
  baseUrl: string
): Promise<ServiceHealth> {
  const start = performance.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3000);
  try {
    const res = await fetch(`${baseUrl}/health`, { signal: controller.signal });
    clearTimeout(timeout);
    return {
      name,
      port,
      url: baseUrl,
      online: res.ok,
      latencyMs: Math.round(performance.now() - start),
    };
  } catch {
    clearTimeout(timeout);
    return { name, port, url: baseUrl, online: false, latencyMs: null };
  }
}

export async function checkAllServicesHealth(): Promise<ServiceHealth[]> {
  return Promise.all([
    pingService('Commerce API', 8010, COMMERCE_API_URL),
    pingService('MCP Gateway', 8011, MCP_GATEWAY_URL),
    pingService('LangGraph Agent', 8012, AGENT_API_URL),
  ]);
}

export async function sendChatMessage(payload: {
  message: string;
  vendor_id: number;
  thread_id: string;
  mcp_api_key?: string;
}): Promise<ChatResponse> {
  return apiRequest<ChatResponse>(`${AGENT_API_URL}/api/chat`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function submitApproval(
  threadId: string,
  approved: boolean,
  reason?: string
): Promise<ChatResponse> {
  return apiRequest<ChatResponse>(
    `${AGENT_API_URL}/api/chat/${encodeURIComponent(threadId)}/approve`,
    {
      method: 'POST',
      body: JSON.stringify({ approved, reason: reason || undefined }),
    }
  );
}

export async function fetchThreadState(threadId: string): Promise<ThreadStateResponse> {
  return apiRequest<ThreadStateResponse>(
    `${AGENT_API_URL}/api/chat/${encodeURIComponent(threadId)}/state`
  );
}

export async function fetchChatSessions(
  vendorId: number
): Promise<Array<{ thread_id: string; vendor_id: number; title: string; updated_at: string }>> {
  return apiRequest(
    `${AGENT_API_URL}/api/chat/sessions?vendor_id=${encodeURIComponent(String(vendorId))}`
  );
}

export async function deleteChatSession(
  threadId: string,
  vendorId: number
): Promise<{ deleted: boolean; thread_id?: string }> {
  return apiRequest(
    `${AGENT_API_URL}/api/chat/sessions/${encodeURIComponent(threadId)}?vendor_id=${encodeURIComponent(String(vendorId))}`,
    { method: 'DELETE' }
  );
}
