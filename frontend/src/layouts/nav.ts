import {
  Armchair,
  BarChart3,
  Bell,
  Box,
  Building,
  Building2,
  CalendarDays,
  CreditCard,
  DoorOpen,
  FileClock,
  Globe,
  Grid3x3,
  Layers,
  LifeBuoy,
  Headset,
  Inbox,
  LayoutDashboard,
  LayoutTemplate,
  type LucideIcon,
  PenTool,
  Receipt,
  ReceiptIndianRupee,
  Landmark,
  ScanLine,
  Settings,
  ShieldCheck,
  SquareParking,
  Ticket,
  UserCheck,
  UserSquare2,
  Users,
  Wallet,
} from "lucide-react";

export interface NavItem {
  label: string;
  to: string;
  icon: LucideIcon;
  /** Permission required to see the item (UI hint only; the API enforces it). */
  permission?: string;
  /** Extra words for the top-bar "jump to" search. */
  keywords?: string;
  /** Hidden from platform admins (it is the tenant's side of something they handle elsewhere). */
  tenantOnly?: boolean;
}

/** Admin navigation, grouped as in the Stitch admin designs. */
export const ADMIN_NAV: { section: string; items: NavItem[] }[] = [
  {
    section: "",
    items: [{ label: "Overview", to: "/admin", icon: LayoutDashboard, keywords: "dashboard home" }],
  },
  {
    section: "Operations",
    items: [
      { label: "Bookings", to: "/admin/bookings", icon: CalendarDays, permission: "bookings.view", keywords: "reservations seats" },
      { label: "Check-in", to: "/admin/check-in", icon: ScanLine, permission: "bookings.checkin", keywords: "qr scan front desk attendance" },
      { label: "Customers", to: "/admin/customers", icon: Users, permission: "customers.manage", keywords: "students crm members" },
      { label: "Memberships", to: "/admin/memberships", icon: UserSquare2, permission: "memberships.manage", keywords: "plans subscriptions passes" },
      { label: "Events", to: "/admin/events", icon: Ticket, permission: "events.view", keywords: "workshops exams calendar" },
      { label: "Event templates", to: "/admin/event-templates", icon: LayoutTemplate, permission: "templates.manage" },
      { label: "Support tickets", to: "/admin/tickets", icon: Inbox, permission: "support.view", keywords: "complaints tickets issues help refunds" },
    ],
  },
  {
    section: "Spaces",
    items: [
      { label: "Branches", to: "/admin/branches", icon: Building, permission: "branches.view", keywords: "centers locations" },
      { label: "Floors", to: "/admin/floors", icon: Layers, permission: "spaces.view" },
      { label: "Rooms", to: "/admin/rooms", icon: DoorOpen, permission: "spaces.view", keywords: "halls" },
      { label: "Parking", to: "/admin/parking", icon: SquareParking, permission: "spaces.view", keywords: "car bike two wheeler bays vehicles garage" },
      { label: "Seats", to: "/admin/seats", icon: Armchair, permission: "spaces.view" },
      { label: "Seat categories", to: "/admin/seat-categories", icon: Grid3x3, permission: "spaces.view", keywords: "premium standard" },
      { label: "Room designer", to: "/admin/designer", icon: PenTool, permission: "layouts.manage", keywords: "floor plan layout editor" },
      { label: "Seating templates", to: "/admin/seating-templates", icon: LayoutTemplate, permission: "templates.manage" },
      { label: "3D preview", to: "/admin/preview-3d", icon: Box, permission: "spaces.view" },
    ],
  },
  {
    section: "Money",
    items: [
      { label: "Pricing", to: "/admin/pricing", icon: Receipt, permission: "pricing.manage", keywords: "rates promo codes discounts tax" },
      { label: "Payments", to: "/admin/payments", icon: CreditCard, permission: "payments.view", keywords: "refunds invoices razorpay" },
      { label: "Payments setup", to: "/admin/payments-setup", icon: Wallet, permission: "organization.manage", keywords: "gateway bank account ifsc settlement payout razorpay keys" },
      { label: "Reports", to: "/admin/reports", icon: BarChart3, permission: "reports.view", keywords: "analytics revenue occupancy export" },
    ],
  },
  {
    section: "Setup",
    items: [
      { label: "Staff & roles", to: "/admin/staff", icon: ShieldCheck, permission: "staff.view", keywords: "permissions team users" },
      { label: "Notifications", to: "/admin/notifications", icon: Bell, permission: "settings.manage", keywords: "email sms whatsapp templates" },
      { label: "Site & branding", to: "/admin/site", icon: Globe, permission: "organization.manage", keywords: "domain subdomain logo colours" },
      { label: "Settings", to: "/admin/settings", icon: Settings, permission: "settings.manage", keywords: "booking rules policy" },
      { label: "Audit log", to: "/admin/audit-logs", icon: FileClock, permission: "audit.view", keywords: "history activity" },
      { label: "Plan & billing", to: "/admin/billing", icon: ReceiptIndianRupee, permission: "billing.view", keywords: "platform fees subscription allowed users list excel" },
      { label: "Platform billing", to: "/admin/platform-billing", icon: Landmark, permission: "platform.admin", keywords: "statements tenants fees invoices" },
      { label: "Organisation requests", to: "/admin/organisation-requests", icon: UserCheck, permission: "platform.admin", keywords: "approve reject join register onboarding" },
      { label: "Organizations", to: "/admin/organizations", icon: Building2, permission: "organization.view", keywords: "tenants platform" },
      { label: "Help & support", to: "/admin/help", icon: LifeBuoy, permission: "support.platform", tenantOnly: true, keywords: "contact platform team ticket" },
      { label: "Tenant tickets", to: "/admin/platform-tickets", icon: Headset, permission: "platform.admin", keywords: "support tenants complaints" },
    ],
  },
];
