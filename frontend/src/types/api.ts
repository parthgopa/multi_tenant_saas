export interface VendorProfile {
  id: number;
  name: string;
  slug: string;
  contact_email: string;
  balance: string;
  created_at: string;
}

export interface AuthTokenResponse {
  access_token: string;
  token_type: string;
  vendor_id: number;
  vendor_name: string;
}

export interface VendorRegisterPayload {
  vendor_name: string;
  slug: string;
  contact_email: string;
  admin_name: string;
  password: string;
}

export interface CustomerProfile {
  id: number;
  full_name: string;
  email: string;
  created_at: string;
}

export interface CustomerAuthResponse {
  access_token: string;
  token_type: string;
  customer: CustomerProfile;
}

export interface StoreVendorItem {
  id: number;
  name: string;
  slug: string;
}

export interface StorePolicyItem {
  id: number;
  vendor_id: number;
  vendor_name: string;
  policy_type: string;
  title: string;
  content: string;
}

export interface StoreProductItem {
  id: number;
  public_id: string;
  vendor_id: number;
  vendor_name: string;
  sku: string;
  name: string;
  description: string;
  category: string;
  image_url: string | null;
  mrp: string | null;
  discount_percent: number;
  price: string;
  stock_quantity: number;
}

export interface StoreProductDetail extends StoreProductItem {
  policies: StorePolicyItem[];
}

export interface CartItem {
  product: StoreProductItem;
  quantity: number;
}

export interface OrderLineItem {
  id: number;
  product_id: number | null;
  product_name: string;
  product_sku: string;
  unit_price: string;
  quantity: number;
  line_total: string;
}

export interface CustomerOrderItem {
  id: number;
  vendor_id: number;
  vendor_name: string;
  quantity: number;
  total_amount: string;
  status: 'pending' | 'paid' | 'shipped' | 'delivered' | 'refunded' | 'cancelled' | string;
  transaction_id: string | null;
  notes: string | null;
  created_at: string;
  items: OrderLineItem[];
}

export interface NotificationItem {
  id: number;
  order_id: number | null;
  title: string;
  message: string;
  event_type: string;
  is_read: boolean;
  created_at: string;
}

export interface NotificationListResponse {
  unread_count: number;
  notifications: NotificationItem[];
}

export interface CheckoutResponse {
  orders: CustomerOrderItem[];
  total_charged: string;
  message: string;
}

export interface AiTelemetryTool {
  name: string;
  type: 'retriever' | 'read_tool' | 'write_tool' | 'tool' | string;
}

export interface AiTelemetry {
  model: string;
  latency_ms: number;
  vendor_id?: number | string;
  guardrail_status: 'passed' | 'blocked' | string;
  xml_sandboxed: boolean;
  hitl_checkpoint?: boolean;
  postgres_checkpointed?: boolean;
  langfuse_traced: boolean;
  tools_invoked: AiTelemetryTool[];
}

export interface PendingCustomerRefund {
  order_id: number;
  order_code: string;
  vendor_name: string;
  total_amount: string;
  status: string;
  items: OrderLineItem[];
}

export interface CustomerChatResponse {
  status: string;
  response: string;
  actions_taken: string[];
  pending_refund?: PendingCustomerRefund | null;
  telemetry?: AiTelemetry | null;
}

export interface McpKeyInfo {
  vendor_id: number;
  vendor_name: string;
  api_key: string;
  permission: 'read_only' | 'read_write';
  is_active: boolean;
}

export interface McpToolInfo {
  name: string;
  access_level: 'read' | 'write';
  http_method: string;
  http_path: string;
  summary: string;
  parameters: string[];
}

export interface Product {
  id: number;
  public_id: string;
  vendor_id: number;
  sku: string;
  name: string;
  description: string;
  category: string;
  image_url: string | null;
  mrp: string | null;
  discount_percent: number;
  price: string;
  stock_quantity: number;
  is_active: boolean;
  created_at: string;
}

export interface Order {
  id: number;
  vendor_id: number;
  product_id: number | null;
  customer_name: string;
  customer_email: string;
  quantity: number;
  total_amount: string;
  status: string;
  notes: string | null;
  created_at: string;
  items: OrderLineItem[];
}

export interface AnalyticsSummary {
  vendor_id: number;
  vendor_name: string;
  current_balance: string;
  gross_paid_revenue: string;
  total_refunded_amount: string;
  total_orders: number;
  paid_orders: number;
  pending_orders: number;
  refunded_orders: number;
  total_products: number;
  low_stock_products: number;
}

export interface AuditLog {
  id: number;
  vendor_id: number | null;
  tool_name: string;
  access_level: string;
  arguments: Record<string, unknown> | null;
  status: 'success' | 'denied' | 'error';
  latency_ms: number;
  error_message: string | null;
  created_at: string | null;
}

export interface PendingAction {
  tool_call_id: string;
  tool_name: string;
  arguments: Record<string, unknown>;
}

export interface ChatResponse {
  thread_id: string;
  status: 'completed' | 'awaiting_approval' | 'rejected' | 'blocked' | 'no_pending_approval';
  response: string;
  pending_actions: PendingAction[];
  tool_trace: PendingAction[];
  telemetry?: AiTelemetry | null;
}

export interface ThreadMessage {
  role: string;
  content: string;
  tool_calls?: Array<{ id?: string; name: string; args?: Record<string, unknown> }>;
}

export interface ThreadStateResponse {
  thread_id: string;
  status: string;
  response?: string;
  pending_actions: PendingAction[];
  tool_trace?: PendingAction[];
  messages: ThreadMessage[];
}

export interface ProductCreatePayload {
  sku: string;
  name: string;
  description: string;
  category: string;
  image_url?: string | null;
  mrp?: number;
  discount_percent?: number;
  price: number;
  stock_quantity: number;
}

export interface ProductUpdatePayload {
  name?: string;
  description?: string;
  category?: string;
  image_url?: string | null;
  mrp?: number;
  discount_percent?: number;
  price?: number;
  stock_quantity?: number;
}

export interface PaymentResponse {
  id: number;
  vendor_id: number;
  order_id: number;
  transaction_id: string;
  amount: string;
  currency: string;
  payment_method: string;
  status: string;
  created_at: string;
}

export interface RagStat {
  vendor_id: number | null;
  doc_type: string;
  doc_count: number;
}

export interface RagSearchHit {
  doc_type: string;
  source_key: string;
  title: string;
  content: string;
  metadata: Record<string, unknown>;
  semantic_score: number;
  keyword_score: number;
  hybrid_rrf_score: number;
}

export interface RagTestResponse {
  query: string;
  vendor_id: number | null;
  mode: 'knowledge' | 'tools';
  embedding_model: string;
  fusion: string;
  results: RagSearchHit[];
}

export interface ServiceHealth {
  name: string;
  port: number;
  url: string;
  online: boolean;
  latencyMs: number | null;
}
