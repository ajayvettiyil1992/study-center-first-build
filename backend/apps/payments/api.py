from django.http import HttpResponse
from django.shortcuts import get_object_or_404
from drf_spectacular.utils import extend_schema
from rest_framework import mixins, serializers, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts import rbac
from apps.audit import services as audit
from apps.core.idempotency import idempotent
from apps.core.viewsets import ScopedQuerysetMixin

from . import payables, services
from .gateways import SimulatedGateway, gateway_for_payment, get_gateway
from .models import Invoice, Payment, Refund
from .pdf import render_invoice


def _error(exc: services.PaymentError) -> Response:
    if exc.code == "validation_error":
        return Response({"error": {"code": "validation_error", "message": "Invalid input.",
                                   "fields": {"non_field_errors": [str(exc)]}}}, status=400)
    return Response({"error": {"code": exc.code, "message": str(exc)}}, status=exc.status)


class RefundSerializer(serializers.ModelSerializer):
    payment_reference = serializers.CharField(source="payment.reference", read_only=True)

    class Meta:
        model = Refund
        fields = ["id", "payment", "payment_reference", "amount", "status", "reason", "gateway_refund_id",
                  "processed_at", "created_at"]


class PaymentSerializer(serializers.ModelSerializer):
    customer = serializers.SerializerMethodField()
    branch_name = serializers.CharField(source="branch.name", read_only=True)
    invoice = serializers.SerializerMethodField()
    refunds = RefundSerializer(many=True, read_only=True)
    verified_by_email = serializers.CharField(source="verified_by.email", default=None, read_only=True)

    class Meta:
        model = Payment
        fields = ["id", "reference", "branch", "branch_name", "customer", "payable_type", "payable_id",
                  "description", "amount", "currency", "status", "method", "gateway", "gateway_order_id",
                  "gateway_payment_id", "failure_reason", "captured_at", "refunded_amount", "verified_by_email",
                  "note", "invoice", "refunds", "created_at"]

    def get_customer(self, obj):
        return {"id": str(obj.user_id), "email": obj.user.email, "full_name": obj.user.full_name}

    def get_invoice(self, obj):
        inv = getattr(obj, "invoice", None)
        return {"id": str(inv.id), "number": inv.number} if inv else None


PAYMENT_QS = Payment.objects.select_related("user", "branch", "verified_by", "invoice").prefetch_related(
    "refunds__payment")


class OrderSerializer(serializers.Serializer):
    kind = serializers.CharField()
    id = serializers.UUIDField()


class VerifySerializer(serializers.Serializer):
    order_id = serializers.CharField(max_length=64)
    payment_id = serializers.CharField(max_length=64)
    signature = serializers.CharField(max_length=128)


class SimulateSerializer(serializers.Serializer):
    order_id = serializers.CharField(max_length=64)
    outcome = serializers.ChoiceField(choices=["success", "failure"], default="success")


class OfflineSerializer(serializers.Serializer):
    kind = serializers.CharField()
    id = serializers.UUIDField()
    method = serializers.ChoiceField(choices=[m for m, _ in Payment.Method.choices if m != "online"])
    note = serializers.CharField(required=False, allow_blank=True, max_length=255, default="")


class RefundRequestSerializer(serializers.Serializer):
    amount = serializers.DecimalField(max_digits=12, decimal_places=2)
    reason = serializers.CharField(max_length=255)


class CreateOrderView(APIView):
    @extend_schema(request=OrderSerializer, responses={201: dict}, tags=["payments"])
    def post(self, request):
        s = OrderSerializer(data=request.data)
        s.is_valid(raise_exception=True)

        def run():
            try:
                payment, checkout = services.create_order(request.user, s.validated_data["kind"],
                                                          s.validated_data["id"])
            except payables.PayableError as exc:
                return Response({"error": {"code": "validation_error", "message": str(exc),
                                           "fields": {"kind": [str(exc)]}}}, status=400)
            except services.PaymentError as exc:
                return _error(exc)
            return Response(checkout, status=201)

        return idempotent(request, "payments.orders", run)


class VerifyView(APIView):
    @extend_schema(request=VerifySerializer, responses={200: PaymentSerializer}, tags=["payments"])
    def post(self, request):
        s = VerifySerializer(data=request.data)
        s.is_valid(raise_exception=True)
        try:
            payment = services.verify_checkout(request.user, **s.validated_data)
        except services.PaymentError as exc:
            return _error(exc)
        return Response(PaymentSerializer(PAYMENT_QS.get(pk=payment.pk)).data)


class SimulateView(APIView):
    """Development only: stands in for the gateway's checkout popup."""

    @extend_schema(request=SimulateSerializer, responses={200: dict}, tags=["payments"])
    def post(self, request):
        s = SimulateSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        payment = get_object_or_404(Payment, gateway_order_id=s.validated_data["order_id"], user=request.user)
        gateway = gateway_for_payment(payment)
        if not isinstance(gateway, SimulatedGateway):
            return Response({"error": {"code": "not_found", "message": "Not available."}}, status=404)
        if s.validated_data["outcome"] == "failure":
            services.mark_failed(payment, "Declined (simulated)")
            return Response({"status": "failed"})
        import secrets

        payment_id = "pay_sim_" + secrets.token_hex(8)
        return Response({"order_id": payment.gateway_order_id, "payment_id": payment_id,
                         "signature": gateway.sign(payment.gateway_order_id, payment_id)})


class RazorpayWebhookView(APIView):
    """`/payments/webhooks/razorpay/` (platform keys) or `/payments/webhooks/razorpay/<org slug>/`
    (an organization's own Razorpay account, verified with that organization's webhook secret)."""

    permission_classes = [AllowAny]
    authentication_classes: list = []
    throttle_classes: list = []

    @extend_schema(request=None, responses={200: dict}, tags=["payments"])
    def post(self, request, org_slug=None):
        organization = None
        if org_slug:
            from apps.organizations.models import Organization

            organization = get_object_or_404(Organization, slug=org_slug)
        status_code, message = services.handle_webhook(
            request.body, request.META.get("HTTP_X_RAZORPAY_SIGNATURE", ""),
            request.META.get("HTTP_X_RAZORPAY_EVENT_ID", ""), organization=organization,
        )
        return Response({"status": message}, status=status_code)


class PaymentConfigView(APIView):
    """Whether online payment works on this site (`?organization=` on the platform's main site)."""

    permission_classes = [AllowAny]

    @extend_schema(responses={200: dict}, tags=["payments"])
    def get(self, request):
        tenant = getattr(request, "tenant", None)
        org_id = tenant.id if tenant is not None else (request.query_params.get("organization") or None)
        try:
            gateway = get_gateway(org_id)
            return Response({"online": True, "gateway": gateway.name, **gateway.public_config()})
        except Exception:  # noqa: BLE001 - not set up: online payment unavailable
            return Response({"online": False, "gateway": None})


class PaymentSettingsSerializer(serializers.Serializer):
    mode = serializers.ChoiceField(choices=["test", "live"], default="test")
    key_id = serializers.CharField(max_length=64)
    key_secret = serializers.CharField(max_length=128, required=False, allow_blank=True, write_only=True)
    webhook_secret = serializers.CharField(max_length=128, required=False, allow_blank=True, write_only=True)
    is_active = serializers.BooleanField(default=True)

    def validate(self, attrs):
        key_id = attrs["key_id"].strip()
        prefix = "rzp_live_" if attrs.get("mode") == "live" else "rzp_test_"
        if not key_id.startswith(prefix):
            raise serializers.ValidationError({"key_id": [f"In this mode the key id must start with {prefix}."]})
        attrs["key_id"] = key_id
        return attrs


def payment_settings_payload(org, creds) -> dict:
    from django.conf import settings as dj

    port = f":{dj.PUBLIC_URL_PORT}" if dj.PUBLIC_URL_PORT else ""
    base = f"{dj.PUBLIC_URL_SCHEME}://{dj.PLATFORM_DOMAIN}{port}"
    return {
        "configured": creds is not None,
        "provider": "razorpay",
        "mode": creds.mode if creds else "test",
        "key_id": creds.key_id if creds else "",
        "has_key_secret": bool(creds and creds.key_secret_encrypted),
        "has_webhook_secret": bool(creds and creds.webhook_secret_encrypted),
        "is_active": creds.is_active if creds else False,
        "webhook_url": f"{base}/api/v1/payments/webhooks/razorpay/{org.slug}/",
        "webhook_events": ["payment.captured", "payment.failed", "order.paid", "refund.processed", "refund.failed"],
        "last_test_at": creds.last_test_at if creds else None,
        "last_test_ok": creds.last_test_ok if creds else None,
        "last_test_message": creds.last_test_message if creds else "",
    }


def _managed_organization(request, pk):
    """The organization if the caller may manage it; None (404) if out of view; PermissionDenied if view-only."""
    from apps.organizations.models import Organization

    org = Organization.objects.filter(pk=pk).filter(
        rbac.scope_for(request.user, "organization.view").q("id", None)).first()
    if org is None:
        return None
    if not rbac.has_perm(request.user, "organization.manage", org.id, None):
        raise PermissionDenied("Only organization administrators can manage this.")
    return org


NOT_FOUND = {"error": {"code": "not_found", "message": "Not found."}}


class OrganizationPaymentSettingsView(APIView):
    """`/organizations/<id>/payment-settings/`: the organization's own Razorpay account (secrets write-only)."""

    @extend_schema(responses={200: dict}, tags=["payments"])
    def get(self, request, pk):
        from .models import OrganizationPaymentSettings

        org = _managed_organization(request, pk)
        if org is None:
            return Response(NOT_FOUND, status=404)
        return Response(payment_settings_payload(org, OrganizationPaymentSettings.objects.filter(
            organization=org).first()))

    @extend_schema(request=PaymentSettingsSerializer, responses={200: dict}, tags=["payments"])
    def put(self, request, pk):
        from apps.core.crypto import encrypt

        from .gateways import reset_gateway_cache
        from .models import OrganizationPaymentSettings

        org = _managed_organization(request, pk)
        if org is None:
            return Response(NOT_FOUND, status=404)
        s = PaymentSettingsSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        d = s.validated_data
        creds = OrganizationPaymentSettings.objects.filter(organization=org).first()
        if creds is None and not d.get("key_secret"):
            raise serializers.ValidationError({"key_secret": ["Enter the key secret."]})
        creds = creds or OrganizationPaymentSettings(organization=org)
        creds.mode, creds.key_id, creds.is_active = d["mode"], d["key_id"], d["is_active"]
        creds.updated_by = request.user
        if d.get("key_secret"):
            creds.key_secret_encrypted = encrypt(d["key_secret"].strip())
        if d.get("webhook_secret"):
            creds.webhook_secret_encrypted = encrypt(d["webhook_secret"].strip())
        creds.last_test_at = creds.last_test_ok = None
        creds.last_test_message = ""
        creds.save()
        reset_gateway_cache()
        audit.record(request, "update_payment_settings", org, {"mode": creds.mode, "key_id": creds.key_id,
                                                                "is_active": creds.is_active})
        return Response(payment_settings_payload(org, creds))

    @extend_schema(responses={204: None}, tags=["payments"])
    def delete(self, request, pk):
        from .gateways import reset_gateway_cache
        from .models import OrganizationPaymentSettings

        org = _managed_organization(request, pk)
        if org is None:
            return Response(NOT_FOUND, status=404)
        OrganizationPaymentSettings.objects.filter(organization=org).delete()
        reset_gateway_cache()
        audit.record(request, "delete_payment_settings", org)
        return Response(status=204)


class TestPaymentSettingsView(APIView):
    """Checks the stored keys by asking Razorpay for one order (no money moves)."""

    @extend_schema(request=None, responses={200: dict}, tags=["payments"])
    def post(self, request, pk):
        from django.utils import timezone

        from .gateways import organization_gateway
        from .models import OrganizationPaymentSettings

        org = _managed_organization(request, pk)
        creds = OrganizationPaymentSettings.objects.filter(organization=org).first() if org else None
        if creds is None:
            return Response({"error": {"code": "not_found", "message": "No payment settings saved."}}, status=404)
        try:
            organization_gateway(org.id).client.order.all({"count": 1})
            ok, message = True, "Connected to Razorpay."
        except Exception as exc:  # noqa: BLE001 - authentication or network errors
            ok, message = False, f"Razorpay rejected the keys or could not be reached: {exc}"[:255]
        creds.last_test_at, creds.last_test_ok, creds.last_test_message = timezone.now(), ok, message
        creds.save(update_fields=["last_test_at", "last_test_ok", "last_test_message"])
        return Response(payment_settings_payload(org, creds))


class MyPaymentViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    serializer_class = PaymentSerializer
    filterset_fields = ["status", "payable_type", "payable_id"]

    def get_queryset(self):
        if getattr(self, "swagger_fake_view", False):  # schema generation
            return Payment.objects.none()
        return PAYMENT_QS.filter(user=self.request.user)


class PaymentViewSet(ScopedQuerysetMixin, mixins.ListModelMixin, mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    queryset = PAYMENT_QS
    serializer_class = PaymentSerializer
    view_permission = "payments.view"
    filterset_fields = ["status", "branch", "method", "gateway", "payable_type", "payable_id", "user"]
    search_fields = ["reference", "gateway_order_id", "gateway_payment_id", "user__email", "user__full_name"]
    ordering_fields = ["created_at", "amount", "captured_at"]

    @extend_schema(request=OfflineSerializer, responses={201: PaymentSerializer})
    @action(detail=False, methods=["post"])
    def offline(self, request):
        s = OfflineSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        d = s.validated_data
        try:
            adapter = payables.get(d["kind"])
        except payables.PayableError as exc:
            return Response({"error": {"code": "validation_error", "message": str(exc),
                                       "fields": {"kind": [str(exc)]}}}, status=400)
        obj = adapter.load(d["id"])
        info = adapter.describe(obj) if obj is not None else None
        if info is None or not rbac.scope_for(request.user, "payments.view").allows(info.organization_id,
                                                                                     info.branch_id):
            return Response({"error": {"code": "not_found", "message": "Not found."}}, status=404)
        if not rbac.has_perm(request.user, "payments.verify", info.organization_id, info.branch_id):
            raise PermissionDenied("You cannot record payments at this branch.")

        def run():
            try:
                payment = services.record_offline(request.user, d["kind"], d["id"], d["method"], d["note"])
            except services.PaymentError as exc:
                return _error(exc)
            audit.record(request, "record_offline_payment", payment, {"method": d["method"],
                                                                       "amount": str(payment.amount)})
            return Response(PaymentSerializer(PAYMENT_QS.get(pk=payment.pk)).data, status=201)

        return idempotent(request, "payments.offline", run)

    @extend_schema(request=RefundRequestSerializer, responses={201: RefundSerializer})
    @action(detail=True, methods=["post"])
    def refund(self, request, pk=None):
        payment = self.get_object()
        if not rbac.has_perm(request.user, "payments.refund", *payment.get_scope_ids()):
            raise PermissionDenied("You cannot issue refunds at this branch.")
        s = RefundRequestSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        try:
            r = services.refund(payment, s.validated_data["amount"], reason=s.validated_data["reason"],
                                actor=request.user)
        except services.PaymentError as exc:
            return _error(exc)
        audit.record(request, "refund", payment, {"amount": str(r.amount), "reason": r.reason})
        return Response(RefundSerializer(r).data, status=201)


class RefundViewSet(ScopedQuerysetMixin, mixins.ListModelMixin, viewsets.GenericViewSet):
    queryset = Refund.objects.select_related("payment")
    serializer_class = RefundSerializer
    view_permission = "payments.view"
    filterset_fields = ["status", "payment"]

    def scope_filter(self, scope):
        return scope.q("payment__organization_id", "payment__branch_id")


class InvoicePdfView(APIView):
    @extend_schema(responses={(200, "application/pdf"): bytes}, tags=["payments"])
    def get(self, request, pk):
        invoice = get_object_or_404(Invoice.objects.select_related("payment__user"), pk=pk)
        p = invoice.payment
        if p.user_id != request.user.id and not rbac.scope_for(request.user, "payments.view").allows(
                p.organization_id, p.branch_id):
            return Response({"error": {"code": "not_found", "message": "Not found."}}, status=404)
        response = HttpResponse(render_invoice(invoice), content_type="application/pdf")
        disposition = "attachment" if request.query_params.get("download") else "inline"
        response["Content-Disposition"] = f'{disposition}; filename="{invoice.number}.pdf"'
        return response
