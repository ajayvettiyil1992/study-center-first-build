import { Loader2 } from "lucide-react";
import * as React from "react";
import { createBrowserRouter } from "react-router-dom";
import { ProfilePage } from "@/features/account/AccountPages";
import { AuditLogsPage } from "@/features/audit/AuditLogsPage";
import { landingFor, LoginPage, RegisterPage } from "@/features/auth/AuthPages";
import { AuthCompletePage } from "@/features/auth/GoogleSignIn";
import { BranchesPage } from "@/features/branches/BranchesPage";
import { OrganizationsPage } from "@/features/organizations/OrganizationsPage";
import { OverviewPage } from "@/features/overview/OverviewPage";
import { AboutPage, BranchDetailPage, CentersPage, HomePage, NotFoundPage } from "@/features/public/PublicPages";
import { EventDetailPage, EventsPage } from "@/features/public/PublicEvents";
import { FloorsPage } from "@/features/spaces/FloorsPage";
import { RoomsPage } from "@/features/spaces/RoomsPage";
import { ParkingPage } from "@/features/spaces/ParkingPage";
import { BillingPage } from "@/features/billing/BillingPage";
import { PlatformBillingPage } from "@/features/billing/PlatformBillingPage";
import { SeatCategoriesPage } from "@/features/spaces/SeatCategoriesPage";
import { SeatsPage } from "@/features/spaces/SeatsPage";
import { StaffPage } from "@/features/staff/StaffPage";
import { AccountLayout } from "@/layouts/AccountLayout";
import { AdminLayout } from "@/layouts/AdminLayout";
import { PublicLayout } from "@/layouts/PublicLayout";
import { RequireAuth, RequireStaff } from "./guards";
import { ACCOUNT_VENUES, VenueBaseContext } from "@/features/public/venue-base";

const lazy = <T, K extends keyof T>(load: () => Promise<T>, name: K) =>
  React.lazy(() => load().then((m) => ({ default: m[name] as unknown as React.ComponentType })));

// Heavy screens are code-split: Konva (designer), three.js (3D), recharts (reports), jsQR (check-in).
const DesignerIndexPage = lazy(() => import("@/features/designer/DesignerIndexPage"), "DesignerIndexPage");
const RoomDesignerPage = lazy(() => import("@/features/designer/RoomDesignerPage"), "RoomDesignerPage");
const SeatingTemplatesPage = lazy(() => import("@/features/templates/SeatingTemplatesPage"), "SeatingTemplatesPage");
const TemplateDesignerPage = lazy(() => import("@/features/templates/TemplateDesignerPage"), "TemplateDesignerPage");
const Preview3DPage = lazy(() => import("@/features/preview3d/Preview3DPage"), "Preview3DPage");
const AccountDashboardPage = lazy(() => import("@/features/account/AccountExtras"), "AccountDashboardPage");
const MyMembershipsPage = lazy(() => import("@/features/account/AccountExtras"), "MyMembershipsPage");
const MyEventsPage = lazy(() => import("@/features/account/AccountExtras"), "MyEventsPage");
const MyPaymentsPage = lazy(() => import("@/features/account/AccountExtras"), "MyPaymentsPage");
const NotificationsPage = lazy(() => import("@/features/account/AccountExtras"), "NotificationsPage");
const MyBookingsPage = lazy(() => import("@/features/account/MyBookings"), "MyBookingsPage");
const BookingDetailPage = lazy(() => import("@/features/account/MyBookings"), "BookingDetailPage");
const MySupportPage = lazy(() => import("@/features/support/SupportPages"), "MySupportPage");
const MyTicketPage = lazy(() => import("@/features/support/SupportPages"), "MyTicketPage");
const AdminTicketsPage = lazy(() => import("@/features/support/SupportPages"), "AdminTicketsPage");
const HelpDeskPage = lazy(() => import("@/features/support/SupportPages"), "HelpDeskPage");
const PlatformTicketsPage = lazy(() => import("@/features/support/SupportPages"), "PlatformTicketsPage");
const AdminTicketPage = lazy(() => import("@/features/support/SupportPages"), "AdminTicketPage");
const RoomBookingPage = lazy(() => import("@/features/booking/RoomBookingPage"), "RoomBookingPage");
const BookingsPage = lazy(() => import("@/features/admin-bookings/BookingsPage"), "BookingsPage");
const PricingPage = lazy(() => import("@/features/pricing/PricingPage"), "PricingPage");
const PaymentsPage = lazy(() => import("@/features/payments/PaymentsPage"), "PaymentsPage");
const MembershipsAdminPage = lazy(() => import("@/features/memberships/MembershipsAdminPage"), "MembershipsAdminPage");
const EventsAdminPage = lazy(() => import("@/features/events/EventsAdminPage"), "EventsAdminPage");
const EventTemplatesPage = lazy(() => import("@/features/events/EventsAdminPage"), "EventTemplatesPage");
const NotificationsAdminPage = lazy(() => import("@/features/notifications/NotificationsAdminPage"), "NotificationsAdminPage");
const ReportsPage = lazy(() => import("@/features/reports/ReportsPage"), "ReportsPage");
const CustomersPage = lazy(() => import("@/features/customers/CustomersPage"), "CustomersPage");
const CheckInPage = lazy(() => import("@/features/checkin/CheckInPage"), "CheckInPage");
const SiteAdminPage = lazy(() => import("@/features/site/SiteAdminPage"), "SiteAdminPage");
const SettingsPage = lazy(() => import("@/features/settings/SettingsPage"), "SettingsPage");
const OrganisationPage = lazy(() => import("@/features/onboarding/OrganisationPage"), "OrganisationPage");
const OrganisationRequestsPage = lazy(() => import("@/features/onboarding/OrganisationRequestsPage"), "OrganisationRequestsPage");
const PaymentsSetupPage = lazy(() => import("@/features/payments/PaymentsSetupPage"), "PaymentsSetupPage");

function Lazy({ children }: { children: React.ReactNode }) {
  return (
    <React.Suspense fallback={<div className="flex h-64 items-center justify-center text-muted-foreground"><Loader2 className="h-5 w-5 animate-spin" /></div>}>
      {children}
    </React.Suspense>
  );
}

const auth = (el: React.ReactNode) => <RequireAuth><Lazy>{el}</Lazy></RequireAuth>;

export const router = createBrowserRouter([
  {
    element: <PublicLayout />,
    children: [
      { path: "/", element: <HomePage /> },
      { path: "/about", element: <AboutPage /> },
      { path: "/centers", element: <CentersPage /> },
      { path: "/centers/:id", element: <BranchDetailPage /> },
      { path: "/centers/:branchId/rooms/:roomId", element: <Lazy><RoomBookingPage /></Lazy> },
      { path: "/events", element: <EventsPage /> },
      { path: "/events/:id", element: <EventDetailPage /> },
      { path: "/login", element: <LoginPage /> },
      { path: "/register", element: <RegisterPage /> },
      { path: "/auth/complete", element: <AuthCompletePage landing={landingFor} /> },
      {
        element: <RequireAuth><AccountLayout /></RequireAuth>,
        children: [
          { path: "/account", element: auth(<AccountDashboardPage />) },
          { path: "/account/profile", element: auth(<ProfilePage />) },
          { path: "/account/book", element: auth(<VenueBaseContext.Provider value={ACCOUNT_VENUES}><CentersPage /></VenueBaseContext.Provider>) },
          { path: "/account/book/:id", element: auth(<VenueBaseContext.Provider value={ACCOUNT_VENUES}><BranchDetailPage /></VenueBaseContext.Provider>) },
          { path: "/account/bookings", element: auth(<MyBookingsPage />) },
          { path: "/account/bookings/:id", element: auth(<BookingDetailPage />) },
          { path: "/account/memberships", element: auth(<MyMembershipsPage />) },
          { path: "/account/events", element: auth(<MyEventsPage />) },
          { path: "/account/payments", element: auth(<MyPaymentsPage />) },
          { path: "/account/notifications", element: auth(<NotificationsPage />) },
          { path: "/account/organisation", element: auth(<OrganisationPage />) },
          { path: "/account/support", element: auth(<MySupportPage />) },
          { path: "/account/support/:id", element: auth(<MyTicketPage />) },
        ],
      },
      { path: "*", element: <NotFoundPage /> },
    ],
  },
  // Full-screen editors (outside the admin chrome)
  { path: "/admin/designer/:roomId", element: <RequireStaff><Lazy><RoomDesignerPage /></Lazy></RequireStaff> },
  { path: "/admin/seating-templates/:templateId/design", element: <RequireStaff><Lazy><TemplateDesignerPage /></Lazy></RequireStaff> },
  {
    path: "/admin",
    element: <RequireStaff><AdminLayout /></RequireStaff>,
    children: [
      { index: true, element: <OverviewPage /> },
      { path: "organizations", element: <OrganizationsPage /> },
      { path: "branches", element: <BranchesPage /> },
      { path: "floors", element: <FloorsPage /> },
      { path: "rooms", element: <RoomsPage /> },
      { path: "parking", element: <ParkingPage /> },
      { path: "billing", element: <BillingPage /> },
      { path: "platform-billing", element: <PlatformBillingPage /> },
      { path: "seats", element: <SeatsPage /> },
      { path: "seat-categories", element: <SeatCategoriesPage /> },
      { path: "staff", element: <StaffPage /> },
      { path: "audit-logs", element: <AuditLogsPage /> },
      { path: "designer", element: <Lazy><DesignerIndexPage /></Lazy> },
      { path: "seating-templates", element: <Lazy><SeatingTemplatesPage /></Lazy> },
      { path: "preview-3d", element: <Lazy><Preview3DPage /></Lazy> },
      { path: "bookings", element: <Lazy><BookingsPage /></Lazy> },
      { path: "pricing", element: <Lazy><PricingPage /></Lazy> },
      { path: "payments", element: <Lazy><PaymentsPage /></Lazy> },
      { path: "memberships", element: <Lazy><MembershipsAdminPage /></Lazy> },
      { path: "events", element: <Lazy><EventsAdminPage /></Lazy> },
      { path: "event-templates", element: <Lazy><EventTemplatesPage /></Lazy> },
      { path: "notifications", element: <Lazy><NotificationsAdminPage /></Lazy> },
      { path: "reports", element: <Lazy><ReportsPage /></Lazy> },
      { path: "customers", element: <Lazy><CustomersPage /></Lazy> },
      { path: "check-in", element: <Lazy><CheckInPage /></Lazy> },
      { path: "settings", element: <Lazy><SettingsPage /></Lazy> },
      { path: "site", element: <Lazy><SiteAdminPage /></Lazy> },
      { path: "payments-setup", element: <Lazy><PaymentsSetupPage /></Lazy> },
      { path: "organisation-requests", element: <Lazy><OrganisationRequestsPage /></Lazy> },
      { path: "tickets", element: <Lazy><AdminTicketsPage /></Lazy> },
      { path: "tickets/:id", element: <Lazy><AdminTicketPage /></Lazy> },
      { path: "help", element: <Lazy><HelpDeskPage /></Lazy> },
      { path: "platform-tickets", element: <Lazy><PlatformTicketsPage /></Lazy> },
      { path: "*", element: <NotFoundPage /> },
    ],
  },
]);
