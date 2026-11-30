"""Admin overview and reports, restricted to the caller's scope.

Reports: `/reports/<name>/?from=YYYY-MM-DD&to=YYYY-MM-DD&branch=<id>&format=csv`.
CSV exports the report's `rows`.
"""

import csv
import io
import zoneinfo
from datetime import timedelta
from decimal import Decimal

from django.db.models import Sum
from django.utils import timezone
from django.utils.dateparse import parse_date
from drf_spectacular.utils import OpenApiParameter, extend_schema
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.renderers import BaseRenderer, JSONRenderer
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts import rbac
from apps.availability.models import SeatAllocation
from apps.availability.services import live_q
from apps.bookings.models import Booking
from apps.branches.models import Branch
from apps.events.models import Event
from apps.memberships.models import Membership
from apps.organizations.models import Organization
from apps.payments.models import Payment
from apps.spaces.models import Floor, Room, Seat

from . import reports


def _scoped(model, scope):
    return model.objects.filter(scope.q(model.scope_org_field, model.scope_branch_field))


class OverviewView(APIView):
    @extend_schema(responses={200: dict}, tags=["analytics"])
    def get(self, request):
        scope = rbac.scope_for(request.user, "spaces.view")
        org_scope = rbac.scope_for(request.user, "organization.view")
        seats = _scoped(Seat, scope)
        bookable = seats.filter(is_active=True, maintenance_status=Seat.Maintenance.OK)
        now = timezone.now()
        day_start = now.replace(hour=0, minute=0, second=0, microsecond=0)
        month_start = day_start.replace(day=1)
        bscope = rbac.scope_for(request.user, "bookings.view")
        bookings_qs = _scoped(Booking, bscope)
        pscope = rbac.scope_for(request.user, "payments.view")
        payments_qs = _scoped(Payment, pscope)
        occupied = SeatAllocation.objects.filter(seat__in=bookable, period__contains=now).filter(live_q(now)).filter(
            kind__in=["booking", "membership", "event"]).values("seat").distinct().count()
        revenue = None
        if not pscope.is_empty:
            revenue = str(payments_qs.filter(captured_at__gte=month_start, status__in=[
                "captured", "partially_refunded", "refunded"]).aggregate(s=Sum("amount"))["s"] or Decimal("0.00"))
        return Response({
            "organizations": _scoped(Organization, org_scope).count(),
            "branches": _scoped(Branch, rbac.scope_for(request.user, "branches.view")).count(),
            "floors": _scoped(Floor, scope).count(),
            "rooms": _scoped(Room, scope).count(),
            "seats": seats.count(),
            "bookable_seats": bookable.count(),
            "seats_under_maintenance": seats.filter(maintenance_status=Seat.Maintenance.UNDER_MAINTENANCE).count(),
            "occupied_seats": occupied,
            "todays_bookings": None if bscope.is_empty else bookings_qs.filter(
                starts_at__lt=day_start + timedelta(days=1), ends_at__gt=day_start,
                status__in=["confirmed", "completed"]).count(),
            "monthly_bookings": None if bscope.is_empty else bookings_qs.filter(
                created_at__gte=month_start).exclude(status="expired").count(),
            "upcoming_events": _scoped(Event, rbac.scope_for(request.user, "events.view")).filter(
                starts_at__gt=now, status__in=["published", "registration_closed"]).count(),
            "active_memberships": _scoped(Membership, rbac.scope_for(request.user, "memberships.manage")).filter(
                status="active").count(),
            "revenue": revenue,
            "revenue_period": "this month",
            "pending_payments": None if pscope.is_empty else payments_qs.filter(status="pending").count(),
            "pending_bookings": None if bscope.is_empty else bookings_qs.filter(
                status="pending_payment", hold_expires_at__gt=now).count(),
        })


class CSVRenderer(BaseRenderer):
    media_type = "text/csv"
    format = "csv"
    charset = "utf-8"

    def render(self, data, accepted_media_type=None, renderer_context=None):
        rows = data.get("rows") if isinstance(data, dict) else None
        if rows is None:  # errors
            rows = [data.get("error", data)] if isinstance(data, dict) else []
        buf = io.StringIO()
        if rows:
            writer = csv.DictWriter(buf, fieldnames=list(rows[0].keys()), extrasaction="ignore")
            writer.writeheader()
            for row in rows:
                writer.writerow({k: v for k, v in row.items() if not isinstance(v, (dict, list))})
        return buf.getvalue().encode("utf-8")


REPORTS = {
    "revenue": reports.revenue,
    "occupancy": reports.occupancy,
    "bookings": reports.bookings,
    "memberships": reports.memberships,
    "events": reports.events,
    "branches": reports.branches_summary,
}
MAX_DAYS = 366


class ReportView(APIView):
    renderer_classes = [JSONRenderer, CSVRenderer]

    @extend_schema(parameters=[OpenApiParameter("from", str), OpenApiParameter("to", str),
                               OpenApiParameter("branch", str), OpenApiParameter("format", str)],
                   responses={200: dict}, tags=["analytics"])
    def get(self, request, name):
        fn = REPORTS.get(name)
        if fn is None:
            raise NotFound("Unknown report.")
        scope = rbac.scope_for(request.user, "reports.view")
        if scope.is_empty:
            raise PermissionDenied("You do not have access to reports.")
        branches = Branch.objects.filter(scope.q("organization_id", "id"))
        p = request.query_params
        if p.get("organization"):
            branches = branches.filter(organization_id=p["organization"])
        if p.get("branch"):
            branches = branches.filter(pk=p["branch"])
            if not branches.exists():
                raise NotFound("Branch not found.")
        today = timezone.now().date()
        end = parse_date(p.get("to") or "") or today
        start = parse_date(p.get("from") or "") or end - timedelta(days=29)
        if start > end:
            raise ValidationError({"from": ["'from' must be on or before 'to'."]})
        if (end - start).days >= MAX_DAYS:
            raise ValidationError({"from": [f"The range may be at most {MAX_DAYS} days."]})
        first = branches.first()
        tz = zoneinfo.ZoneInfo(p.get("tz") or (first.timezone if first else "UTC"))
        window = reports.Window(start, end, tz)
        body = {"report": name, "from": start.isoformat(), "to": end.isoformat(), "timezone": str(tz),
                "branches": branches.count(), **fn(branches, window)}
        response = Response(body)
        if getattr(request, "accepted_renderer", None) and request.accepted_renderer.format == "csv":
            response["Content-Disposition"] = f'attachment; filename="{name}-{start}-{end}.csv"'
        return response

