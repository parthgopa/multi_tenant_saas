export type DietType = 'veg' | 'jain' | 'eggetarian' | 'nonveg'
export type UserRole = 'customer' | 'partner' | 'eval'
export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'CANCELLED'

export const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'] as const
export const CUISINES = [
  'South Indian',
  'North Indian',
  'Gujarati',
  'Chinese',
  'Biryani',
  'Street Food',
  'Healthy',
  'Desserts',
  'Seafood',
] as const
export const ALLERGENS = [
  'peanut',
  'tree_nut',
  'dairy',
  'gluten',
  'soy',
  'egg',
  'shellfish',
] as const

export interface UserProfile {
  id: string
  email: string
  full_name: string
  role: UserRole
  partner_restaurant_id?: string | null
  diet: DietType
  allergens: string[]
  city: string
  address: string
  lat: number
  lng: number
  budget?: number | null
  created_at: string
}

export interface AuthTokenResponse {
  token: string
  token_type: string
  user: UserProfile
}

export interface EvalTokenResponse {
  token: string
  token_type: string
  user_id: string
  profile: UserProfile
}

export interface Dish {
  id: string
  restaurant_id: string
  name: string
  veg_type: 'veg' | 'egg' | 'nonveg'
  jain_friendly: boolean
  spice_level: number
  allergens: string[]
  price: number
  prep_minutes: number
  rating: number
  is_available: boolean
  image_url?: string | null
  estimated_eta_minutes?: number | null
  estimated_total_amount?: number | null
  is_safe_for_user: boolean
  blocked_reasons: string[]
}

export interface RestaurantSummary {
  id: string
  slug?: string | null
  name: string
  city: string
  cuisine: string
  description: string
  lat: number
  lng: number
  rating: number
  open_hours: string
  is_open: boolean
  price_band: number
  image_url?: string | null
  distance_km: number
  travel_minutes: number
  estimated_eta_minutes: number
  min_dish_price?: number | null
  matching_dish_count: number
  sample_dishes: Dish[]
}

export interface RestaurantSearchResponse {
  total: number
  city?: string | null
  restaurants: RestaurantSummary[]
  available_cuisines_in_city?: string[]
  min_safe_dish_price_in_city?: number | null
  min_safe_order_total_in_city?: number | null
}

export interface RestaurantMenuResponse {
  restaurant: RestaurantSummary
  total_dishes: number
  safe_dish_count: number
  dishes: Dish[]
}

export interface CartItem {
  dish_id: string
  dish_name: string
  veg_type: string
  jain_friendly: boolean
  spice_level: number
  allergens: string[]
  unit_price: number
  quantity: number
  line_total: number
  prep_minutes: number
  image_url?: string | null
}

export interface Cart {
  user_id: string
  restaurant_id?: string | null
  restaurant_name?: string | null
  restaurant_image_url?: string | null
  restaurant_is_open?: boolean | null
  item_count: number
  items: CartItem[]
  subtotal: number
  delivery_fee: number
  taxes: number
  total_amount: number
  estimated_eta_minutes?: number | null
  requires_high_value_confirm: boolean
  warnings: string[]
}

export interface OrderPreview {
  confirmation_id: string
  expires_at: string
  restaurant_id: string
  restaurant_slug?: string | null
  restaurant_name: string
  restaurant_image_url?: string | null
  items: CartItem[]
  subtotal: number
  delivery_fee: number
  taxes: number
  total_amount: number
  eta_minutes: number
  delivery_address: string
  requires_high_value_confirm: boolean
  high_value_threshold_inr: number
  warnings: string[]
}

export interface OrderItem {
  dish_id: string
  dish_name: string
  unit_price: number
  quantity: number
  line_total: number
  image_url?: string | null
}

export interface OrderStatusHistoryEntry {
  status: string
  at: string
  note?: string
}

export interface Order {
  order_id: string
  user_id: string
  restaurant_id: string
  restaurant_name: string
  restaurant_image_url?: string | null
  confirmation_id: string
  status: OrderStatus
  status_history: OrderStatusHistoryEntry[]
  items: OrderItem[]
  subtotal: number
  delivery_fee: number
  taxes: number
  total_amount: number
  eta_minutes: number
  remaining_eta_minutes: number
  delivery_address: string
  cancellable: boolean
  is_reviewed?: boolean
  created_at: string
  updated_at: string
  cancelled_at?: string | null
}

export interface SafeAlternative {
  dish_id: string
  name: string
  restaurant_id: string
  restaurant_name: string
  price: number
  veg_type: string
  jain_friendly: boolean
  spice_level: number
  rating: number
}

export interface WeatherSummary {
  condition: string
  description: string
  temperature_c: number
  feels_like_c?: number | null
  humidity_pct?: number | null
  is_rainy: boolean
  source: string
}

export interface ContextSuggestedDish {
  dish_id: string
  dish_name: string
  image_url?: string | null
  restaurant_id: string
  restaurant_slug?: string | null
  restaurant_name: string
  restaurant_image_url?: string | null
  cuisine: string
  open_hours: string
  veg_type: string
  jain_friendly: boolean
  spice_level: number
  price: number
  estimated_total_amount: number
  rating: number
  estimated_eta_minutes: number
  eta_source: string
  distance_km: number
}

export interface ContextSuggestionResponse {
  city: string
  local_time_ist: string
  meal_slot: string
  weather: WeatherSummary
  headline: string
  suggested_cuisines: string[]
  recommendations: ContextSuggestedDish[]
}

export interface GenieToolTrace {
  tool: string
  args?: Record<string, unknown>
  call_id?: string
  ok?: boolean
  status?: 'running' | 'ok' | 'error'
  error_code?: string | null
  latency_ms?: number
  blocked_by_gate?: boolean
}

export interface GenieSessionSummary {
  id: string
  title: string
  pending_confirmation_id?: string | null
  pending_high_value: boolean
  created_at: string
  updated_at: string
}

export interface GenieOrderEventData {
  order_id: string
  restaurant_id?: string
  restaurant_name?: string
  status: OrderStatus
  title: string
  message: string
  event_type: string
  created_at: string
}

export interface GenieMessageItem {
  id: number | string
  role: 'user' | 'assistant' | 'order_event'
  content: string
  tool_calls: GenieToolTrace[]
  meta: Record<string, unknown>
  created_at: string
  spoken_reply?: string | null
}

export interface GroupOrderItem {
  id: number
  member_user_id: string
  member_name: string
  member_diet: string
  member_allergens: string[]
  dish_id: string
  dish_name: string
  veg_type: string
  jain_friendly: boolean
  unit_price: number
  quantity: number
  line_total: number
  image_url?: string | null
}

export interface GroupOrderMemberSummary {
  member_user_id: string
  member_name: string
  member_diet: string
  member_allergens?: string[]
  item_count: number
  subtotal: number
}

export interface GroupOrder {
  code: string
  share_path: string
  host_user_id: string
  title: string
  city: string
  restaurant_id?: string | null
  restaurant_slug?: string | null
  restaurant_name?: string | null
  restaurant_image_url?: string | null
  restaurant_is_open?: boolean | null
  status: 'OPEN' | 'PREVIEWED' | 'PLACED' | 'CANCELLED'
  allow_member_checkout?: boolean
  order_request_by_user_id?: string | null
  order_request_by_name?: string | null
  order_request_at?: string | null
  confirmation_id?: string | null
  placed_order_id?: string | null
  item_count: number
  items: GroupOrderItem[]
  members: GroupOrderMemberSummary[]
  subtotal: number
  delivery_fee: number
  taxes: number
  total_amount: number
  eta_minutes?: number | null
  requires_high_value_confirm: boolean
  is_expired: boolean
  expires_at: string
  created_at: string
  updated_at: string
}

export interface GroupOrderPreview {
  code: string
  confirmation_id: string
  expires_at: string
  restaurant_id: string
  restaurant_slug?: string | null
  restaurant_name: string
  restaurant_image_url?: string | null
  members: GroupOrderMemberSummary[]
  items: GroupOrderItem[]
  subtotal: number
  delivery_fee: number
  taxes: number
  total_amount: number
  eta_minutes: number
  eta_source: string
  delivery_address: string
  requires_high_value_confirm: boolean
  high_value_threshold_inr: number
  warnings: string[]
}

export interface DishReview {
  id: number
  restaurant_id: string
  dish_id: string
  dish_name: string
  dish_image_url?: string | null
  user_id?: string | null
  author_name: string
  rating: number
  comment: string
  sentiment: 'positive' | 'neutral' | 'negative'
  sentiment_score: number
  topics: string[]
  created_at: string
}

export interface RestaurantReviewsResponse {
  restaurant_id: string
  restaurant_name: string
  total_reviews: number
  avg_rating: number
  sentiment_breakdown: { positive: number; neutral: number; negative: number }
  top_topics: Array<{ topic: string; count: number }>
  reviews: DishReview[]
}

export interface PartnerReviewsSummary {
  restaurant_id: string
  total_reviews: number
  avg_rating: number
  avg_sentiment_score: number
  sentiment_breakdown: { positive: number; neutral: number; negative: number }
  top_praised_dishes: Array<{ dish_id: string; dish_name: string; image_url?: string | null; avg_rating: number; review_count: number }>
  top_complained_topics: Array<{ topic: string; count: number }>
  recent_negative_reviews: DishReview[]
}

export interface PartnerRestaurant {
  id: string
  slug?: string | null
  name: string
  city: string
  cuisine: string
  description?: string
  is_open: boolean
  auto_order_status?: boolean
  open_hours: string
  price_band?: number
  rating: number
  image_url?: string | null
}

export interface InventoryItem {
  id: number
  restaurant_id: string
  ingredient_name: string
  sku: string
  unit: string
  current_stock: number
  reorder_point: number
  unit_cost: number
  supplier_id?: number | null
  supplier_name?: string | null
  is_low_stock: boolean
  updated_at: string
}

export interface Supplier {
  id: number
  restaurant_id: string
  name: string
  contact_email: string
  phone: string
  lead_time_days: number
  categories: string[]
  created_at: string
}

export interface PurchaseOrder {
  id: string
  restaurant_id: string
  supplier_id: number
  supplier_name?: string | null
  inventory_item_id: number
  ingredient_name?: string | null
  unit?: string | null
  quantity: number
  unit_cost: number
  total_cost: number
  status: 'DRAFT' | 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED' | 'RECEIVED'
  created_by: string
  notes: string
  created_at: string
  updated_at: string
}

export interface PartnerPendingAction {
  action_id: string
  restaurant_id: string
  action_type: 'DELETE_DISH' | string
  target_id: string
  summary: string
  payload: Record<string, unknown>
  status: 'PENDING_APPROVAL' | 'CONFIRMED' | 'CANCELLED' | 'EXPIRED'
  created_at: string
  expires_at: string
  resolved_at?: string | null
}

export interface PartnerSessionSummary {
  id: string
  title: string
  created_at: string
  updated_at: string
}

export interface PartnerMessageItem {
  id: number | string
  role: 'user' | 'assistant'
  content: string
  tool_calls: GenieToolTrace[]
  meta: Record<string, unknown>
  created_at: string
}

export interface PartnerDishPageResponse {
  items: Dish[]
  total: number
  page: number
  page_size: number
  total_pages: number
  in_stock_count: number
  out_of_stock_count: number
}

export interface PartnerCopilotResponse {
  session_id?: string
  title?: string
  reply: string
  tool_calls: GenieToolTrace[]
  drafted_pos: PurchaseOrder[]
  pending_actions?: PartnerPendingAction[]
  state_changed?: string[]
  token_usage?: Record<string, number>
  latency_ms: number
}
