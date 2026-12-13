/** DTOs for milestones 4–10 (availability, bookings, payments, memberships, events, notifications, reports). */
import type { UUID } from "./api";

/** What a customer picks when booking; each floor offers some of them. */
export type BookingUnit = "hour" | "day" | "week" | "month" | "quarter" | "halfyear";
export type PeriodUnit = Exclude<BookingUnit, "hour">;
export type DurationUnit = BookingUnit | "custom";
export type SeatAvailability = "available" | "occupied" | "held" | "unavailable" | "mine" | "event";

export interface AvailabilitySeat {
  id: UUID;
  layout_key: string;
  seat_number: string;
  status: SeatAvailability;
  category: string;
  category_name: string;
  is_premium: boolean;
  tier: "standard" | "premium";
  zone: string | null;
  has_power_socket: boolean;
}

export interface RoomAvailability {
  room: UUID;
  start: string;
  end: string;
  seats: AvailabilitySeat[];
  counts: Partial<Record<SeatAvailability, number>>;
}

export interface QuoteLine {
  seat: UUID;
  seat_number: string;
  start: string;
  end: string;
  unit: string;
  units: number;
  unit_price: string;
  amount: string;
  discount: string;
  tax: string;
  total: string;
  rule_name: string | null;
  covered_by: { kind: string; id: string; label: string } | null;
}

export interface Quote {
  currency: string;
  lines: QuoteLine[];
  subtotal: string;
  discount: string;
  tax: string;
  total: string;
  promo: { code: string; discount: string } | null;
  starts_at: string;
  ends_at: string;
  hold_minutes: number;
  vouchers?: QuoteVoucher[];
}

export type BookingStatus = "pending_payment" | "confirmed" | "cancelled" | "expired" | "completed";

export interface BookingItem {
  id: UUID;
  seat: UUID;
  seat_number: string;
  layout_key: string;
  room: UUID;
  room_number: string;
  room_name: string;
  category: string;
  starts_at: string;
  ends_at: string;
  units: number;
  unit_price: string;
  amount: string;
  discount: string;
  tax: string;
  covered_by: { kind?: string; id?: string; label?: string };
}

export interface Booking {
  id: UUID;
  reference: string;
  branch: UUID;
  branch_name: string;
  branch_timezone: string;
  customer: { id: UUID; email: string; full_name: string; phone: string };
  status: BookingStatus;
  payment_status: "unpaid" | "not_required" | "paid" | "partially_refunded" | "refunded";
  duration_unit: DurationUnit;
  quantity: number;
  starts_at: string;
  ends_at: string;
  subtotal: string;
  discount_total: string;
  tax_total: string;
  total: string;
  currency: string;
  promo: string | null;
  hold_expires_at: string | null;
  confirmed_at: string | null;
  cancelled_at: string | null;
  cancel_reason: string;
  relation: "" | "extension" | "renewal";
  parent: UUID | null;
  parent_reference: string | null;
  recurrence: { frequency?: string; count?: number };
  notes: string;
  /** Set when the booking holds a parking bay. */
  vehicle_number: string;
  items: BookingItem[];
  actions: { can_pay: boolean; can_cancel: boolean; refund_percent_if_cancelled: number; can_extend: boolean; can_renew: boolean };
  created_at: string;
  history?: { from: string; to: string; note: string; at: string; actor: string | null }[];
}

export interface Checkout {
  payment: UUID;
  reference: string;
  gateway: "razorpay" | "simulated";
  order_id: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  prefill: { name: string; email: string; contact: string };
  key_id: string;
  simulated?: boolean;
  checkout_script?: string;
}

export interface Refund {
  id: UUID;
  payment: UUID;
  payment_reference: string;
  amount: string;
  status: "pending" | "processed" | "failed";
  reason: string;
  processed_at: string | null;
  created_at: string;
}

export interface Payment {
  id: UUID;
  reference: string;
  branch: UUID;
  branch_name: string;
  customer: { id: UUID; email: string; full_name: string };
  payable_type: "booking" | "membership" | "event_registration";
  payable_id: UUID;
  description: string;
  amount: string;
  currency: string;
  status: "created" | "pending" | "captured" | "failed" | "partially_refunded" | "refunded";
  method: string;
  gateway: string;
  gateway_order_id: string | null;
  gateway_payment_id: string | null;
  failure_reason: string;
  captured_at: string | null;
  refunded_amount: string;
  verified_by_email: string | null;
  note: string;
  invoice: { id: UUID; number: string } | null;
  refunds: Refund[];
  created_at: string;
}

export interface PricingRule {
  id: UUID;
  organization: UUID;
  branch: UUID | null;
  branch_name: string | null;
  floor: UUID | null;
  floor_name: string | null;
  room: UUID | null;
  room_label: string | null;
  seat_category: UUID | null;
  seat_category_name: string | null;
  /** A rule prices seats or parking bays, never both. */
  space_kind: "seats" | "parking";
  tier: "" | "standard" | "premium";
  name: string;
  duration_unit: BookingUnit;
  price: string;
  currency: string;
  tax_percent: string;
  priority: number;
  is_active: boolean;
  valid_from: string | null;
  valid_until: string | null;
}

export interface PromoCode {
  id: UUID;
  organization: UUID;
  branch: UUID | null;
  branch_name: string | null;
  code: string;
  description: string;
  discount_type: "percent" | "fixed";
  value: string;
  max_discount: string | null;
  min_subtotal: string | null;
  valid_from: string | null;
  valid_until: string | null;
  max_redemptions: number | null;
  per_user_limit: number | null;
  is_active: boolean;
  times_redeemed: number;
  valid_days: number | null;
  audience: "everyone" | "selected";
  show_at_checkout: boolean;
  segment_plans: UUID[];
  segment_plan_names: string[];
  segment_min_bookings: number | null;
  segment_new_customers: boolean;
  recipient_count?: number;
}

/** A voucher the customer can use on the quoted order, offered at checkout. */
export interface QuoteVoucher {
  code: string;
  description: string;
  discount_type: "percent" | "fixed";
  value: string;
  max_discount: string | null;
  valid_until: string | null;
  discount: string;
}

export interface MembershipPlan {
  id: UUID;
  organization: UUID;
  branch: UUID | null;
  branch_name: string | null;
  name: string;
  description: string;
  seat_mode: "flexible" | "assigned";
  seat_category: UUID | null;
  seat_category_name: string | null;
  duration_unit: PeriodUnit;
  duration_count: number;
  price: string;
  currency: string;
  tax_percent: string;
  total: string;
  hours_quota: number | null;
  daily_hours_limit: number | null;
  max_pause_days: number;
  is_active: boolean;
  is_public: boolean;
  sort_order: number;
}

export interface Membership {
  id: UUID;
  reference: string;
  plan: UUID;
  plan_detail: MembershipPlan;
  branch: UUID;
  branch_name: string;
  customer: { id: UUID; email: string; full_name: string };
  status: "pending_payment" | "active" | "paused" | "expired" | "cancelled";
  starts_at: string;
  ends_at: string;
  assigned_seat: UUID | null;
  seat_number: string | null;
  seat_room: string | null;
  amount: string;
  tax: string;
  total: string;
  currency: string;
  hold_expires_at: string | null;
  paused_at: string | null;
  paused_days_used: number;
  renewed_from: UUID | null;
  usage: { hours_used: number; hours_quota: number | null; daily_hours_limit: number | null } | null;
  history: { action: string; from: string; to: string; note: string; at: string; actor: string | null; ends_at: string }[] | null;
  created_at: string;
}

export interface EventCategory {
  id: UUID;
  organization: UUID | null;
  code: string;
  name: string;
  color: string;
}

export type EventStatus = "draft" | "published" | "registration_closed" | "ongoing" | "completed" | "cancelled";
export type SeatSelection = "none" | "choose" | "auto";

export interface StudyEvent {
  id: UUID;
  reference: string;
  branch: UUID;
  branch_name: string;
  room: UUID;
  room_label: string;
  category: UUID | null;
  category_name: string | null;
  category_color: string | null;
  template: { id: UUID; name: string; version_number: number } | null;
  title: string;
  description: string;
  starts_at: string;
  ends_at: string;
  capacity: number;
  capacity_effective: number;
  registered: number;
  price: string;
  currency: string;
  tax_percent: string;
  total_price: string;
  seat_selection: SeatSelection;
  status: EventStatus;
  registration_opens_at: string | null;
  registration_closes_at: string | null;
  is_public: boolean;
  layout: { source: "room" | "template" | "none"; source_label: string; seat_count: number } | null;
  published_at: string | null;
  cancelled_at: string | null;
  cancel_reason: string;
}

export interface EventTemplateVersion {
  id: UUID;
  version_number: number;
  category: UUID | null;
  category_name: string | null;
  title: string;
  description: string;
  duration_minutes: number;
  capacity: number;
  price: string;
  currency: string;
  tax_percent: string;
  seat_selection: SeatSelection;
  seating_template_version: UUID | null;
  seating_template_name: string | null;
  registration_opens_days_before: number;
  registration_closes_minutes_before: number;
  notes: string;
  created_at: string;
}

export interface EventTemplate {
  id: UUID;
  organization: UUID;
  branch: UUID | null;
  branch_name: string | null;
  name: string;
  description: string;
  is_active: boolean;
  current: EventTemplateVersion | null;
  usage_count: number;
}

export interface EventRegistration {
  id: UUID;
  reference: string;
  event: UUID;
  event_title: string;
  event_starts_at: string;
  event_ends_at: string;
  event_status: EventStatus;
  branch_name: string;
  room_label: string;
  customer: { id: UUID; email: string; full_name: string };
  status: "pending_payment" | "confirmed" | "cancelled" | "expired";
  seat_object_id: string;
  seat_number: string;
  total: string;
  currency: string;
  hold_expires_at: string | null;
  created_at: string;
}

export interface Pass {
  kind: "booking" | "membership" | "event";
  id: UUID;
  reference: string;
  title: string;
  seat: string;
  branch: { id: UUID; name: string };
  window_start: string | null;
  window_end: string | null;
  problem: string;
  token: string;
  starts_at: string;
  ends_at: string;
}

export interface ScanResult extends Omit<Pass, "token" | "starts_at" | "ends_at"> {
  customer: { id: UUID; full_name: string; email: string; phone: string };
  can_check_in: boolean;
  open_record: CheckInRecord | null;
  /** Vouchers used on the booking and its extensions. */
  vouchers?: { code: string; description: string; discount: string; currency: string; booking: string; extension: boolean }[];
}

export interface CheckInRecord {
  id: UUID;
  kind: "booking" | "membership" | "event";
  subject_id: UUID;
  branch: UUID;
  branch_name: string;
  customer: { id: UUID; full_name: string; email: string };
  seat_label: string;
  checked_in_at: string;
  checked_out_at: string | null;
  checked_in_by_email: string | null;
  method: "qr" | "manual";
}

export interface AppNotification {
  id: UUID;
  code: string;
  channel: string;
  title: string;
  body: string;
  status: string;
  read_at: string | null;
  link: string;
  created_at: string;
}

export interface NotificationTemplate {
  id: UUID;
  organization: UUID | null;
  code: string;
  channel: "in_app" | "email" | "whatsapp";
  subject: string;
  body: string;
  is_active: boolean;
  is_system: boolean;
}

export interface Customer {
  id: UUID;
  email: string;
  full_name: string;
  phone: string;
  date_joined: string;
  booking_count: number;
}
