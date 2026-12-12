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
  avg_rating?: number;
  review_count?: number;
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

export interface CustomerCartAction {
  action: 'add' | 'remove';
  product?: StoreProductItem;
  product_id?: number;
  product_name?: string;
  quantity?: number;
}

export interface CustomerProductAlert {
  id: number;
  product_id: number;
  product_public_id: string;
  product_name: string;
  product_sku: string;
  current_price: string;
  current_stock: number;
  alert_type: 'price_drop' | 'back_in_stock' | string;
  target_price: string | null;
  baseline_price: string;
  is_active: boolean;
  triggered_at: string | null;
  created_at: string;
}

export interface CustomerChatResponse {
  status: string;
  response: string;
  actions_taken: string[];
  pending_refund?: PendingCustomerRefund | null;
  recommended_products?: StoreProductItem[];
  cart_actions?: CustomerCartAction[];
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

export interface StoreReviewItem {
  id: number;
  product_id: number;
  customer_name: string;
  rating: number;
  title: string;
  comment: string;
  sentiment: 'positive' | 'neutral' | 'negative' | string;
  sentiment_score: string;
  sentiment_tags: string[];
  verified_purchase: boolean;
  vendor_reply: string | null;
  vendor_replied_at: string | null;
  created_at: string;
}

export interface StoreProductReviewsResponse {
  product_id: number;
  product_public_id: string;
  product_name: string;
  avg_rating: number;
  total_reviews: number;
  star_distribution: Record<string, number>;
  sentiment_breakdown: Record<string, number>;
  top_tags: Array<{ tag: string; count: number }>;
  reviews: StoreReviewItem[];
}

export interface VendorReviewItem {
  id: number;
  vendor_id: number;
  product_id: number;
  product_name: string;
  product_sku: string;
  product_image_url: string | null;
  customer_name: string;
  customer_email: string;
  rating: number;
  title: string;
  comment: string;
  sentiment: 'positive' | 'neutral' | 'negative' | string;
  sentiment_score: string;
  sentiment_tags: string[];
  verified_purchase: boolean;
  is_visible: boolean;
  vendor_reply: string | null;
  vendor_replied_at: string | null;
  created_at: string;
}

export interface ProductRatingBreakdown {
  product_id: number;
  product_name: string;
  product_sku: string;
  avg_rating: number;
  review_count: number;
  negative_count: number;
}

export interface VendorReviewSummary {
  vendor_id: number;
  total_reviews: number;
  avg_rating: number;
  positive_count: number;
  neutral_count: number;
  negative_count: number;
  positive_percent: number;
  negative_percent: number;
  unanswered_count: number;
  unanswered_negative_count: number;
  star_distribution: Record<string, number>;
  top_aspect_tags: Array<{ tag: string; count: number }>;
  lowest_rated_products: ProductRatingBreakdown[];
  top_rated_products: ProductRatingBreakdown[];
}

export interface SupplierItem {
  id: number;
  vendor_id: number;
  name: string;
  contact_name: string;
  email: string;
  phone: string;
  city: string;
  lead_time_days: number;
  min_order_qty: number;
  payment_terms: string;
  notes: string | null;
  is_active: boolean;
  linked_product_count: number;
  created_at: string;
}

export interface SupplierCreatePayload {
  name: string;
  contact_name: string;
  email: string;
  phone?: string;
  city?: string;
  lead_time_days?: number;
  min_order_qty?: number;
  payment_terms?: string;
  notes?: string;
}

export interface InventoryHealthItem {
  product_id: number;
  sku: string;
  name: string;
  category: string;
  image_url: string | null;
  price: string;
  cost_price: string;
  gross_margin_percent: number;
  stock_quantity: number;
  reorder_point: number;
  incoming_po_qty: number;
  effective_stock: number;
  units_sold_30d: number;
  daily_velocity: number;
  days_of_cover: number | null;
  stock_status: 'out_of_stock' | 'critical' | 'low' | 'healthy';
  suggested_reorder_qty: number;
  estimated_restock_cost: string;
  preferred_supplier_id: number | null;
  preferred_supplier_name: string | null;
  lead_time_days: number;
  min_order_qty: number;
}

export interface InventoryHealthSummary {
  vendor_id: number;
  total_skus: number;
  out_of_stock_count: number;
  critical_count: number;
  low_count: number;
  healthy_count: number;
  open_po_count: number;
  open_po_units: number;
  open_po_value: string;
  total_inventory_cost_value: string;
  total_inventory_retail_value: string;
  total_received_po_spend: string;
  estimated_restock_budget: string;
  items: InventoryHealthItem[];
}

export interface PurchaseOrderItem {
  id: number;
  po_number: string;
  vendor_id: number;
  supplier_id: number | null;
  supplier_name: string;
  product_id: number | null;
  product_name: string;
  product_sku: string;
  product_image_url: string | null;
  current_product_stock: number | null;
  quantity: number;
  unit_cost: string;
  total_cost: string;
  status: 'ordered' | 'received' | 'cancelled' | string;
  expected_delivery_date: string | null;
  notes: string | null;
  received_at: string | null;
  created_at: string;
}

export interface PurchaseOrderCreatePayload {
  product_id: number;
  quantity: number;
  supplier_id?: number;
  unit_cost?: number;
  notes?: string;
}
