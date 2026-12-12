"""Support ticket endpoints. One resource for every role; what a caller may do follows their role on each
ticket (see services). Uploads are multipart: `body` plus any number of `files` (up to MAX_FILES)."""

from django.db.models import Count, Q
from django.http import FileResponse, Http404
from drf_spectacular.utils import extend_schema
from rest_framework import mixins, serializers, viewsets
from rest_framework.decorators import action
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.audit import services as audit

from . import services
from .models import Ticket, TicketAttachment, TicketMessage


def _error(exc: services.SupportError) -> Response:
    return Response({"error": {"code": "validation_error" if exc.status == 400 else "forbidden"
                               if exc.status == 403 else "conflict", "message": str(exc),
                               "fields": {exc.field: [str(exc)]}}}, status=exc.status)


class AttachmentSerializer(serializers.ModelSerializer):
    class Meta:
        model = TicketAttachment
        fields = ["id", "name", "size", "content_type"]


class MessageSerializer(serializers.ModelSerializer):
    author_name = serializers.CharField(source="author.full_name", default="", read_only=True)
    attachments = AttachmentSerializer(many=True, read_only=True)
    mine = serializers.SerializerMethodField()

    class Meta:
        model = TicketMessage
        fields = ["id", "kind", "body", "from_handler", "author_name", "mine", "attachments", "created_at"]

    def get_mine(self, obj):
        return obj.author_id == self.context["request"].user.id


class TicketListSerializer(serializers.ModelSerializer):
    organization_name = serializers.CharField(source="organization.name", read_only=True)
    branch_name = serializers.CharField(source="branch.name", default=None, read_only=True)
    booking_reference = serializers.CharField(source="booking.reference", default=None, read_only=True)
    raised_by_name = serializers.CharField(source="raised_by.full_name", read_only=True)
    raised_by_email = serializers.CharField(source="raised_by.email", read_only=True)
    category_label = serializers.CharField(source="get_category_display", read_only=True)
    status_label = serializers.CharField(source="get_status_display", read_only=True)
    message_count = serializers.IntegerField(read_only=True, default=0)
    awaiting_me = serializers.SerializerMethodField()

    class Meta:
        model = Ticket
        fields = ["id", "reference", "kind", "subject", "category", "category_label", "status", "status_label",
                  "organization", "organization_name", "branch", "branch_name", "booking", "booking_reference",
                  "raised_by_name", "raised_by_email", "last_message_at", "last_reply_by_handler", "message_count",
                  "awaiting_me", "created_at"]

    def get_awaiting_me(self, obj):
        """Whether the caller's side owes the next reply on an open ticket."""
        if obj.status in services.CLOSED_STATES:
            return False
        role = services.role_of(self.context["request"].user, obj)
        return (role == "handler" and not obj.last_reply_by_handler) or (
            role == "requester" and obj.last_reply_by_handler)


class TicketDetailSerializer(TicketListSerializer):
    messages = serializers.SerializerMethodField()
    role = serializers.SerializerMethodField()
    booking_summary = serializers.SerializerMethodField()
    refund = serializers.SerializerMethodField()

    class Meta(TicketListSerializer.Meta):
        fields = [*TicketListSerializer.Meta.fields, "messages", "role", "booking_summary", "refund"]

    def get_messages(self, obj):
        msgs = obj.messages.select_related("author").prefetch_related("attachments")
        return MessageSerializer(msgs, many=True, context=self.context).data

    def get_role(self, obj):
        return services.role_of(self.context["request"].user, obj)

    def get_booking_summary(self, obj):
        b = obj.booking
        if b is None:
            return None
        seats = ", ".join(i.seat.seat_number for i in b.items.select_related("seat") if i.seat_id)
        return {"id": str(b.id), "reference": b.reference, "status": b.status, "starts_at": b.starts_at,
                "ends_at": b.ends_at, "branch": b.branch.name, "seats": seats, "total": str(b.total),
                "currency": getattr(b, "currency", "INR"), "vehicle_number": b.vehicle_number}

    def get_refund(self, obj):
        """Payments for the booking that went through the app, and what can still be refunded on each."""
        user = self.context["request"].user
        if not services.can_refund(user, obj):
            return None
        return {"payments": [{
            "id": str(p.id), "reference": p.reference, "amount": str(p.amount), "currency": p.currency,
            "refunded_amount": str(p.refunded_amount), "refundable": str(p.refundable_amount),
            "captured_at": p.captured_at, "status": p.status,
        } for p in services.booking_payments(obj)]}


class TicketViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, mixins.CreateModelMixin,
                    viewsets.GenericViewSet):
    """`GET /support/tickets/?kind=customer|platform&status=open&mine=1&search=…`"""

    parser_classes = [MultiPartParser, FormParser, JSONParser]
    serializer_class = TicketListSerializer

    def get_queryset(self):
        qs = (services.visible_tickets(self.request.user)
              .select_related("organization", "branch", "booking", "raised_by")
              .annotate(message_count=Count("messages", filter=Q(messages__kind=TicketMessage.Kind.MESSAGE))))
        p = self.request.query_params
        if p.get("kind") in Ticket.Kind.values:
            qs = qs.filter(kind=p["kind"])
        if p.get("status") == "active":
            qs = qs.exclude(status__in=services.CLOSED_STATES)
        elif p.get("status") in Ticket.Status.values:
            qs = qs.filter(status=p["status"])
        if p.get("mine") == "1" and p.get("kind") != Ticket.Kind.PLATFORM:  # platform tickets belong to the venue
            qs = qs.filter(raised_by=self.request.user)
        if p.get("organization"):
            qs = qs.filter(organization_id=p["organization"])
        if p.get("branch"):
            qs = qs.filter(branch_id=p["branch"])
        if p.get("booking"):
            qs = qs.filter(booking_id=p["booking"])
        if p.get("search"):
            s = p["search"].strip()
            qs = qs.filter(Q(reference__icontains=s) | Q(subject__icontains=s) | Q(raised_by__email__icontains=s)
                           | Q(raised_by__full_name__icontains=s) | Q(booking__reference__icontains=s))
        return qs.order_by("-last_message_at", "-created_at")

    def get_serializer_class(self):
        return TicketDetailSerializer if self.action != "list" else TicketListSerializer

    @extend_schema(tags=["support"])
    def create(self, request, *args, **kwargs):
        data, files = request.data, request.FILES.getlist("files")
        kind = data.get("kind") or Ticket.Kind.CUSTOMER
        booking = organization = None
        if kind == Ticket.Kind.CUSTOMER:
            booking = services.customer_bookings(request.user).filter(pk=data.get("booking") or None).first() \
                if _is_uuid(data.get("booking")) else None
        else:
            organization = _organization_for(request, data.get("organization"))
        category = data.get("category") if data.get("category") in Ticket.Category.values else Ticket.Category.OTHER
        try:
            ticket = services.open_ticket(request.user, kind=kind, subject=data.get("subject", ""),
                                          body=data.get("body", ""), category=category, files=files,
                                          booking=booking, organization=organization)
        except services.SupportError as exc:
            return _error(exc)
        audit.record(request, "create", ticket, {"kind": kind, "subject": ticket.subject})
        ticket = self.get_queryset().get(pk=ticket.pk)
        return Response(TicketDetailSerializer(ticket, context={"request": request}).data, status=201)

    @extend_schema(tags=["support"])
    @action(detail=True, methods=["post"])
    def messages(self, request, pk=None):
        ticket = self.get_object()
        try:
            message = services.post_message(request.user, ticket, request.data.get("body", ""),
                                            request.FILES.getlist("files"))
        except services.SupportError as exc:
            return _error(exc)
        return Response(MessageSerializer(message, context={"request": request}).data, status=201)

    @extend_schema(tags=["support"])
    @action(detail=True, methods=["post"])
    def status(self, request, pk=None):
        ticket = self.get_object()
        try:
            services.set_status(request.user, ticket, request.data.get("status", ""), request.data.get("note", ""))
        except services.SupportError as exc:
            return _error(exc)
        audit.record(request, "update", ticket, {"status": ticket.status})
        return Response(TicketDetailSerializer(self.get_queryset().get(pk=ticket.pk),
                                               context={"request": request}).data)

    @extend_schema(tags=["support"])
    @action(detail=True, methods=["post"])
    def refund(self, request, pk=None):
        ticket = self.get_object()
        try:
            r = services.refund(request.user, ticket, request.data.get("payment"), request.data.get("amount"),
                                request.data.get("reason", ""))
        except services.SupportError as exc:
            return _error(exc)
        audit.record(request, "refund", ticket, {"refund": str(r.id), "amount": str(r.amount)})
        return Response(TicketDetailSerializer(self.get_queryset().get(pk=ticket.pk),
                                               context={"request": request}).data)

    @extend_schema(tags=["support"])
    @action(detail=False, methods=["get"])
    def options(self, request):
        """What the "new ticket" form offers: the caller's bookings, the organizations they may raise platform
        tickets for, and the categories."""
        from apps.organizations.models import Organization

        bookings = [{
            "id": str(b.id), "reference": b.reference, "branch": b.branch.name, "status": b.status,
            "starts_at": b.starts_at, "ends_at": b.ends_at,
        } for b in services.customer_bookings(request.user)[:100]]
        scope = services.rbac.scope_for(request.user, "support.platform")
        site = getattr(request, "tenant", None)
        orgs = Organization.objects.all() if scope.all else Organization.objects.filter(id__in=scope.org_ids)
        if site is not None:
            orgs = orgs.filter(id=site.id)
        customer = [Ticket.Category.BOOKING, Ticket.Category.PAYMENT, Ticket.Category.FACILITY,
                    Ticket.Category.SERVICE, Ticket.Category.OTHER]
        platform = [Ticket.Category.BILLING, Ticket.Category.TECHNICAL, Ticket.Category.ACCOUNT,
                    Ticket.Category.PAYMENT, Ticket.Category.OTHER]
        label = dict(Ticket.Category.choices)
        return Response({
            "bookings": bookings,
            "organizations": [{"id": str(o.id), "name": o.name} for o in orgs.order_by("name")[:200]]
            if not request.user.is_superuser or site is not None else [],
            "categories": {"customer": [{"value": c, "label": label[c]} for c in customer],
                           "platform": [{"value": c, "label": label[c]} for c in platform]},
            "limits": {"files": services.MAX_FILES, "file_bytes": services.MAX_FILE_BYTES,
                       "types": sorted(services.ALLOWED_SUFFIXES)},
        })


def _is_uuid(value) -> bool:
    import uuid

    try:
        uuid.UUID(str(value))
        return True
    except (TypeError, ValueError):
        return False


def _organization_for(request, org_id):
    """The organization a platform ticket is about: the site's own, else the one named."""
    from apps.organizations.models import Organization

    site = getattr(request, "tenant", None)
    if site is not None:
        return site
    if _is_uuid(org_id):
        return Organization.objects.filter(pk=org_id).first()
    scope = services.rbac.scope_for(request.user, "support.platform")
    if len(scope.org_ids) == 1:
        return Organization.objects.filter(pk=next(iter(scope.org_ids))).first()
    return None


class AttachmentDownloadView(APIView):
    """`GET /support/attachments/<id>/`: the file, for anyone who can see its ticket."""

    @extend_schema(tags=["support"], responses={200: bytes})
    def get(self, request, pk):
        att = TicketAttachment.objects.select_related("message__ticket").filter(pk=pk).first()
        if att is None or not services.visible_tickets(request.user).filter(pk=att.message.ticket_id).exists():
            raise Http404
        try:
            handle = att.file.open("rb")
        except FileNotFoundError as exc:
            raise Http404 from exc
        inline = (att.content_type or "").startswith("image/") or att.content_type == "application/pdf"
        response = FileResponse(handle, as_attachment=not inline, filename=att.name,
                                content_type=att.content_type or "application/octet-stream")
        response["X-Content-Type-Options"] = "nosniff"
        response["Cache-Control"] = "private, max-age=300"
        return response

