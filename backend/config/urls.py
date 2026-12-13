from django.conf import settings
from django.contrib import admin
from django.urls import include, path
from drf_spectacular.views import SpectacularAPIView, SpectacularSwaggerView
from rest_framework.routers import DefaultRouter

from apps.accounts import google as google_auth
from apps.accounts import views as accounts
from apps.analytics.api import OverviewView, ReportView
from apps.attendance import api as attendance
from apps.audit.api import AuditLogViewSet
from apps.availability.api import MaintenanceBlockViewSet, RoomAvailabilityView, RoomBookingOptionsView
from apps.billing import api as billing
from apps.bookings import api as bookings
from apps.branches.api import BranchViewSet, PublicBranchViewSet
from apps.core import views as core
from apps.events import api as events
from apps.layouts.api import LayoutViewSet, PublicRoomLayoutViewSet, SeatingTemplateViewSet
from apps.memberships import api as memberships
from apps.notifications import api as notifications
from apps.organizations.api import OrganizationViewSet
from apps.payments import api as payments
from apps.pricing.api import PricingRuleViewSet, PromoCodeViewSet
from apps.onboarding import api as onboarding
from apps.payments import payouts
from apps.support import api as support_api
from apps.spaces import api as spaces
from apps.tenancy import api as tenancy

router = DefaultRouter(trailing_slash=True)
router.register("organizations", OrganizationViewSet, basename="organization")
router.register("branches", BranchViewSet, basename="branch")
router.register("floors", spaces.FloorViewSet, basename="floor")
router.register("rooms", spaces.RoomViewSet, basename="room")
router.register("zones", spaces.StudyZoneViewSet, basename="zone")
router.register("seats", spaces.SeatViewSet, basename="seat")
router.register("seat-categories", spaces.SeatCategoryViewSet, basename="seat-category")
router.register("facilities", spaces.FacilityViewSet, basename="facility")
router.register("roles", accounts.RoleViewSet, basename="role")
router.register("staff-assignments", accounts.StaffAssignmentViewSet, basename="staff-assignment")
router.register("audit-logs", AuditLogViewSet, basename="audit-log")
router.register("public/branches", PublicBranchViewSet, basename="public-branch")
router.register("public/room-layouts", PublicRoomLayoutViewSet, basename="public-room-layout")
router.register("layouts", LayoutViewSet, basename="layout")
router.register("seating-templates", SeatingTemplateViewSet, basename="seating-template")
router.register("availability/blocks", MaintenanceBlockViewSet, basename="maintenance-block")
router.register("pricing-rules", PricingRuleViewSet, basename="pricing-rule")
router.register("support/tickets", support_api.TicketViewSet, basename="support-ticket")
router.register("promo-codes", PromoCodeViewSet, basename="promo-code")
router.register("my/bookings", bookings.MyBookingViewSet, basename="my-booking")
router.register("bookings", bookings.BookingViewSet, basename="booking")
router.register("customers", bookings.CustomerViewSet, basename="customer")
router.register("my/payments", payments.MyPaymentViewSet, basename="my-payment")
router.register("payments", payments.PaymentViewSet, basename="payment")
router.register("refunds", payments.RefundViewSet, basename="refund")
router.register("membership-plans", memberships.PlanViewSet, basename="membership-plan")
router.register("public/membership-plans", memberships.PublicPlanViewSet, basename="public-membership-plan")
router.register("my/memberships", memberships.MyMembershipViewSet, basename="my-membership")
router.register("memberships", memberships.MembershipViewSet, basename="membership")
router.register("event-categories", events.CategoryViewSet, basename="event-category")
router.register("event-templates", events.EventTemplateViewSet, basename="event-template")
router.register("events", events.EventViewSet, basename="event")
router.register("event-registrations", events.RegistrationViewSet, basename="event-registration")
router.register("public/events", events.PublicEventViewSet, basename="public-event")
router.register("my/event-registrations", events.MyRegistrationViewSet, basename="my-event-registration")
router.register("my/notifications", notifications.MyNotificationViewSet, basename="my-notification")
router.register("notification-templates", notifications.TemplateViewSet, basename="notification-template")
router.register("notification-logs", notifications.NotificationLogViewSet, basename="notification-log")
router.register("attendance/records", attendance.RecordViewSet, basename="attendance-record")
router.register("billing/plans", billing.PlanViewSet, basename="billing-plan")
router.register("billing/statements", billing.StatementViewSet, basename="billing-statement")

auth_patterns = [
    path("register/", accounts.RegisterView.as_view(), name="auth-register"),
    path("login/", accounts.LoginView.as_view(), name="auth-login"),
    path("refresh/", accounts.RefreshView.as_view(), name="auth-refresh"),
    path("logout/", accounts.LogoutView.as_view(), name="auth-logout"),
    path("me/", accounts.MeView.as_view(), name="auth-me"),
    path("change-password/", accounts.ChangePasswordView.as_view(), name="auth-change-password"),
    path("google/start/", google_auth.GoogleStartView.as_view(), name="auth-google-start"),
    path("google/callback/", google_auth.GoogleCallbackView.as_view(), name="auth-google-callback"),
    path("google/finish/", google_auth.GoogleFinishView.as_view(), name="auth-google-finish"),
]

onboarding_patterns = [
    path("me/", onboarding.MyOnboardingView.as_view(), name="onboarding-me"),
    path("requests/", onboarding.MyRequestsView.as_view(), name="onboarding-requests"),
    path("requests/<uuid:pk>/cancel/", onboarding.CancelRequestView.as_view(), name="onboarding-cancel"),
    path("subdomain-check/", onboarding.SubdomainCheckView.as_view(), name="onboarding-subdomain-check"),
    path("organizations/", onboarding.JoinableOrganizationsView.as_view(), name="onboarding-organizations"),
    path("individual-workspace/", onboarding.IndividualWorkspaceView.as_view(), name="onboarding-individual"),
    path("admin/requests/", onboarding.AdminRequestListView.as_view(), name="onboarding-admin-requests"),
    path("admin/requests/<uuid:pk>/<slug:action>/", onboarding.AdminDecisionView.as_view(),
         name="onboarding-admin-decision"),
]

api_v1 = [
    path("auth/", include(auth_patterns)),
    path("onboarding/", include(onboarding_patterns)),
    path("admin/overview/", OverviewView.as_view(), name="admin-overview"),
    path("reports/<slug:name>/", ReportView.as_view(), name="report"),
    path("availability/rooms/<uuid:room_id>/", RoomAvailabilityView.as_view(), name="room-availability"),
    path("availability/rooms/<uuid:room_id>/booking-options/", RoomBookingOptionsView.as_view(),
         name="room-booking-options"),
    path("quotes/", bookings.QuoteView.as_view(), name="quote"),
    path("payments/config/", payments.PaymentConfigView.as_view(), name="payment-config"),
    path("payments/orders/", payments.CreateOrderView.as_view(), name="payment-orders"),
    path("payments/verify/", payments.VerifyView.as_view(), name="payment-verify"),
    path("payments/simulate/", payments.SimulateView.as_view(), name="payment-simulate"),
    path("payments/webhooks/razorpay/", payments.RazorpayWebhookView.as_view(), name="payment-webhook"),
    path("payments/webhooks/razorpay/<slug:org_slug>/", payments.RazorpayWebhookView.as_view(),
         name="payment-webhook-org"),
    path("organizations/<uuid:pk>/payment-settings/", payments.OrganizationPaymentSettingsView.as_view(),
         name="org-payment-settings"),
    path("organizations/<uuid:pk>/payment-settings/test/", payments.TestPaymentSettingsView.as_view(),
         name="org-payment-settings-test"),
    path("organizations/<uuid:pk>/payment-profile/", payouts.PaymentProfileView.as_view(), name="org-payment-profile"),
    path("organizations/<uuid:pk>/payout-accounts/", payouts.PayoutAccountListView.as_view(),
         name="org-payout-accounts"),
    path("organizations/<uuid:pk>/payout-accounts/<uuid:account_id>/", payouts.PayoutAccountDetailView.as_view(),
         name="org-payout-account"),
    path("organizations/<uuid:pk>/payout-accounts/<uuid:account_id>/activate/",
         payouts.PayoutAccountActivateView.as_view(), name="org-payout-account-activate"),
    path("payments/ifsc/<str:code>/", payouts.IfscLookupView.as_view(), name="ifsc-lookup"),
    path("payments/payout-overview/", payouts.PayoutOverviewView.as_view(), name="payout-overview"),
    path("site/", tenancy.SiteView.as_view(), name="site"),
    path("support/attachments/<uuid:pk>/", support_api.AttachmentDownloadView.as_view(), name="support-attachment"),
    path("tenancy/domain-check/", tenancy.DomainCheckView.as_view(), name="domain-check"),
    path("organizations/<uuid:pk>/domains/", tenancy.DomainListView.as_view(), name="org-domains"),
    path("domains/<uuid:domain_id>/", tenancy.DomainDetailView.as_view(), name="domain-detail"),
    path("domains/<uuid:domain_id>/<slug:action>/", tenancy.DomainDetailView.as_view(), name="domain-action"),
    path("organizations/<uuid:pk>/site-settings/", tenancy.SiteSettingsView.as_view(), name="org-site-settings"),
    path("organizations/<uuid:pk>/booking-policy/", tenancy.OrganizationBookingPolicyView.as_view(),
         name="org-booking-policy"),
    path("billing/terms/<uuid:organization_id>/", billing.TermsView.as_view(), name="billing-terms"),
    path("billing/spaces/", billing.SpacesView.as_view(), name="billing-spaces"),
    path("billing/estimate/", billing.EstimateView.as_view(), name="billing-estimate"),
    path("invoices/<uuid:pk>/pdf/", payments.InvoicePdfView.as_view(), name="invoice-pdf"),
    path("attendance/scan/", attendance.ScanView.as_view(), name="attendance-scan"),
    path("attendance/check-in/", attendance.CheckInView.as_view(), name="attendance-check-in"),
    path("attendance/check-out/", attendance.CheckOutView.as_view(), name="attendance-check-out"),
    path("attendance/my-passes/", attendance.MyPassesView.as_view(), name="attendance-my-passes"),
    path("health/", core.liveness, name="health"),
    path("health/ready/", core.readiness, name="health-ready"),
    path("", include(router.urls)),
]

urlpatterns = [
    path("django-admin/", admin.site.urls),
    path("api/v1/", include(api_v1)),
    path("api/schema/", SpectacularAPIView.as_view(), name="schema"),
    path("api/docs/", SpectacularSwaggerView.as_view(url_name="schema"), name="swagger-ui"),
]

if settings.DEBUG:  # uploaded branding (logos) in development; Nginx serves /media/ in production
    from django.conf.urls.static import static

    urlpatterns += static(settings.MEDIA_URL, document_root=settings.MEDIA_ROOT)
