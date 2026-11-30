from datetime import timedelta

from django.utils import timezone
from drf_spectacular.utils import extend_schema
from rest_framework import mixins, serializers, viewsets
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts import rbac
from apps.audit import services as audit
from apps.core.viewsets import ScopedQuerysetMixin

from . import services
from .models import CheckInRecord


def _error(exc: services.AttendanceError) -> Response:
    return Response({"error": {"code": exc.code, "message": str(exc)}}, status=exc.status)


class TokenSerializer(serializers.Serializer):
    token = serializers.CharField(max_length=2000)
    method = serializers.ChoiceField(choices=CheckInRecord.Method.choices, default=CheckInRecord.Method.QR)


class RecordSerializer(serializers.ModelSerializer):
    customer = serializers.SerializerMethodField()
    branch_name = serializers.CharField(source="branch.name", read_only=True)
    checked_in_by_email = serializers.CharField(source="checked_in_by.email", default=None, read_only=True)

    class Meta:
        model = CheckInRecord
        fields = ["id", "kind", "subject_id", "branch", "branch_name", "customer", "seat_label", "checked_in_at",
                  "checked_out_at", "checked_in_by_email", "method"]

    def get_customer(self, obj):
        return {"id": str(obj.user_id), "full_name": obj.user.full_name, "email": obj.user.email}


def _subject_for_staff(request, token):
    """Resolve a pass and make sure the scanning staff member works at its branch (else 404)."""
    subject = services.resolve(token)
    if not rbac.has_perm(request.user, "bookings.checkin", subject.branch.organization_id, subject.branch.id):
        raise services.AttendanceError("This pass belongs to another branch.", "not_found", 404)
    return subject


class ScanView(APIView):
    """Verify a pass without changing anything: who, what, where and whether check-in is allowed now."""

    @extend_schema(request=TokenSerializer, responses={200: dict}, tags=["attendance"])
    def post(self, request):
        s = TokenSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        try:
            subject = _subject_for_staff(request, s.validated_data["token"])
        except services.AttendanceError as exc:
            return _error(exc)
        record = services.open_record(subject)
        return Response({**subject.as_dict(), "can_check_in": not subject.problem and record is None,
                         "open_record": RecordSerializer(record).data if record else None})


class CheckInView(APIView):
    @extend_schema(request=TokenSerializer, responses={201: RecordSerializer}, tags=["attendance"])
    def post(self, request):
        s = TokenSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        try:
            subject = _subject_for_staff(request, s.validated_data["token"])
            record = services.check_in(subject, request.user, s.validated_data["method"])
        except services.AttendanceError as exc:
            return _error(exc)
        audit.record(request, "check_in", record, {"kind": record.kind, "subject": str(record.subject_id)})
        return Response(RecordSerializer(record).data, status=201)


class CheckOutSerializer(serializers.Serializer):
    token = serializers.CharField(max_length=2000, required=False)
    record = serializers.UUIDField(required=False)

    def validate(self, attrs):
        if not attrs.get("token") and not attrs.get("record"):
            raise serializers.ValidationError({"token": ["Scan the pass or choose the record."]})
        return attrs


class CheckOutView(APIView):
    @extend_schema(request=CheckOutSerializer, responses={200: RecordSerializer}, tags=["attendance"])
    def post(self, request):
        s = CheckOutSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        try:
            if s.validated_data.get("record"):
                scope = rbac.scope_for(request.user, "bookings.checkin")
                record = CheckInRecord.objects.filter(pk=s.validated_data["record"]).filter(
                    scope.q("organization_id", "branch_id")).first()
            else:
                record = services.open_record(_subject_for_staff(request, s.validated_data["token"]))
            if record is None:
                raise services.AttendanceError("Not checked in.", "not_checked_in", 409)
            record = services.check_out(record, request.user)
        except services.AttendanceError as exc:
            return _error(exc)
        audit.record(request, "check_out", record)
        return Response(RecordSerializer(record).data)


class RecordViewSet(ScopedQuerysetMixin, mixins.ListModelMixin, viewsets.GenericViewSet):
    queryset = CheckInRecord.objects.select_related("user", "branch", "checked_in_by")
    serializer_class = RecordSerializer
    view_permission = "bookings.checkin"
    filterset_fields = ["branch", "kind", "method"]
    search_fields = ["user__email", "user__full_name", "seat_label"]

    def get_queryset(self):
        qs = super().get_queryset()
        p = self.request.query_params
        if p.get("open") in ("1", "true"):
            qs = qs.filter(checked_out_at__isnull=True)
        if p.get("date"):
            qs = qs.filter(checked_in_at__date=p["date"])
        elif p.get("today") in ("1", "true"):
            qs = qs.filter(checked_in_at__gte=timezone.now() - timedelta(hours=24))
        return qs


class MyPassesView(APIView):
    @extend_schema(responses={200: dict}, tags=["attendance"])
    def get(self, request):
        return Response(services.passes_for(request.user))
