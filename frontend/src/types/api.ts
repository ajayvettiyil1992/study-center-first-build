export type UUID = string;

export interface Paginated<T> {
  count: number;
  next: string | null;
  previous: string | null;
  results: T[];
}

export interface ApiErrorBody {
  error: { code: string; message: string; fields?: Record<string, string[] | Record<string, unknown>> };
}

export interface Assignment {
  id: UUID;
  role: string;
  role_name: string;
  organization: { id: UUID; name: string };
  branch: { id: UUID; name: string } | null;
  permissions: string[];
}

export interface Me {
  id: UUID;
  email: string;
  full_name: string;
  phone: string;
  is_superuser: boolean;
  date_joined: string;
  is_staff_member: boolean;
  /** False for an account that has only ever signed in with Google. */
  has_password?: boolean;
  assignments: Assignment[];
  /** individual (default on sign-up), organization (works in an organisation) or platform_admin. */
  account_type?: "individual" | "organization" | "platform_admin";
}

/** An organization's main kind of business: it picks the illustrations on its site. */
export type BusinessType = "study_center" | "parking" | "event_venue" | "other";

export interface Organization {
  id: UUID;
  name: string;
  slug: string;
  legal_name: string;
  email: string;
  phone: string;
  website: string;
  tax_id: string;
  status: "active" | "suspended";
  business_type: BusinessType;
  tenant_kind: "organization" | "individual";
  branch_count: number;
  created_at: string;
  updated_at: string;
}

export interface Branch {
  id: UUID;
  organization: UUID;
  organization_name: string;
  name: string;
  slug: string;
  description: string;
  address_line1: string;
  address_line2: string;
  city: string;
  state: string;
  postal_code: string;
  country: string;
  latitude: string | null;
  longitude: string | null;
  phone: string;
  email: string;
  timezone: string;
  status: "draft" | "active" | "inactive";
  is_public: boolean;
  facilities: UUID[];
  floor_count: number;
  room_count: number;
  created_at: string;
}

export interface OperatingHours {
  weekday: number;
  weekday_name?: string;
  opens_at: string | null;
  closes_at: string | null;
  is_closed: boolean;
}

export interface Floor {
  id: UUID;
  branch: UUID;
  branch_name: string;
  name: string;
  level: number;
  description: string;
  /** Booking types this floor takes, in display order. */
  booking_units: import("./domain").BookingUnit[];
  room_count: number;
  created_at: string;
}

export type RoomCategory =
  | "reading_hall"
  | "cubicle_room"
  | "group_study"
  | "exam_hall"
  | "classroom"
  | "conference"
  | "parking"
  | "other";

export interface Room {
  id: UUID;
  branch: UUID;
  branch_name: string;
  floor: UUID;
  floor_name: string;
  name: string;
  number: string;
  category: RoomCategory;
  length: string;
  width: string;
  height: string;
  unit: "m" | "ft" | "cm";
  capacity: number;
  status: "active" | "inactive" | "maintenance";
  description: string;
  facilities: UUID[];
  seat_count: number;
  has_layout: boolean;
  layout_version: number | null;
  created_at: string;
}

export interface StudyZone {
  id: UUID;
  room: UUID;
  room_name: string;
  code: string;
  name: string;
  description: string;
  color: string;
}

export interface Seat {
  id: UUID;
  branch: UUID;
  floor: UUID;
  room: UUID;
  room_number: string;
  zone: UUID | null;
  category: UUID;
  category_name: string;
  seat_number: string;
  layout_key: string;
  x: string;
  y: string;
  width: string;
  height: string;
  rotation: string;
  tier: "standard" | "premium";
  has_power_socket: boolean;
  is_active: boolean;
  maintenance_status: "ok" | "under_maintenance";
  notes: string;
  facilities: UUID[];
  created_at: string;
}

export interface SeatCategory {
  id: UUID;
  organization: UUID | null;
  /** Null: every branch of the organisation. */
  branch?: UUID | null;
  branch_name?: string | null;
  seat_count?: number;
  code: string;
  name: string;
  description: string;
  is_premium: boolean;
  color: string;
  sort_order: number;
}

export interface Facility {
  id: UUID;
  organization: UUID | null;
  code: string;
  name: string;
  icon: string;
  applies_to: "any" | "branch" | "room" | "seat";
}

export interface Role {
  id: UUID;
  code: string;
  name: string;
  scope: "organization" | "branch" | "any";
  permissions: string[];
}

export interface StaffAssignment {
  id: UUID;
  user: UUID;
  user_detail: { id: UUID; email: string; full_name: string };
  organization: UUID;
  organization_name: string;
  branch: UUID | null;
  branch_name: string | null;
  role: string;
  role_name: string;
  is_active: boolean;
  created_at: string;
}

export interface AuditLog {
  id: UUID;
  actor: UUID | null;
  actor_email: string | null;
  organization: UUID | null;
  branch: UUID | null;
  action: string;
  entity_type: string;
  entity_id: string;
  entity_repr: string;
  changes: Record<string, unknown>;
  ip_address: string | null;
  created_at: string;
}

export interface Overview {
  organizations: number;
  branches: number;
  floors: number;
  rooms: number;
  seats: number;
  bookable_seats: number;
  seats_under_maintenance: number;
  occupied_seats: number | null;
  todays_bookings: number | null;
  monthly_bookings: number | null;
  upcoming_events: number | null;
  active_memberships: number | null;
  revenue: string | null;
  revenue_period?: string;
  pending_payments: number | null;
  pending_bookings?: number | null;
}

export interface PublicRoom {
  id: UUID;
  name: string;
  number: string;
  category: RoomCategory;
  length: string;
  width: string;
  unit: string;
  capacity: number;
  description: string;
  facilities: Pick<Facility, "id" | "code" | "name" | "icon">[];
  seat_count: number;
  has_seat_map: boolean;
}

export interface PublicBranch {
  id: UUID;
  organization: UUID;
  organization_name: string;
  name: string;
  slug: string;
  description: string;
  address_line1: string;
  address_line2: string;
  city: string;
  state: string;
  postal_code: string;
  country: string;
  phone: string;
  email: string;
  timezone: string;
  facilities: Pick<Facility, "id" | "code" | "name" | "icon">[];
  /** Platform main site only: the organization's own site, where its customers book. */
  organization_site_url?: string | null;
  floors?: { id: UUID; name: string; level: number; rooms: PublicRoom[] }[];
  operating_hours?: OperatingHours[];
}
