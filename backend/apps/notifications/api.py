from django.db.models import Q
from django.shortcuts import get_object_or_404
from django.utils import timezone
from drf_spectacular.utils import extend_schema
from rest_framework import mixins, serializers, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response

from apps.accounts import rbac
from apps.core.viewsets import ScopedModelViewSet, ScopedRelatedFieldsMixin
from apps.spaces.api import CatalogViewSetMixin

from .models import Notification, NotificationTemplate
from .services import render


class NotificationSerializer(serializers.ModelSerializer):
    class Meta:
        model = Notification
        fields = ["id", "code", "channel", "title", "body", "status", "read_at", "sent_at", "link", "related_type",
                  "related_id", "created_at"]


class MyNotificationViewSet(mixins.ListModelMixin, viewsets.GenericViewSet):
    """The signed-in user's in-app notifications."""

    serializer_class = NotificationSerializer

    def get_queryset(self):
        if getattr(self, "swagger_fake_view", False):  # schema generation
            return Notification.objects.none()
        qs = Notification.objects.filter(user=self.request.user, channel="in_app")
        if self.request.query_params.get("unread") in ("1", "true"):
            qs = qs.filter(read_at__isnull=True)
        return qs

    @extend_schema(responses={200: dict})
    @action(detail=False, methods=["get"], url_path="unread-count")
    def unread_count(self, request):
        return Response({"unread": self.get_queryset().filter(read_at__isnull=True).count()})

    @extend_schema(request=None, responses={200: NotificationSerializer})
    @action(detail=True, methods=["post"])
    def read(self, request, pk=None):
        n = get_object_or_404(self.get_queryset(), pk=pk)
        if n.read_at is None:
            n.read_at = timezone.now()
            n.save(update_fields=["read_at", "updated_at"])
        return Response(NotificationSerializer(n).data)

    @extend_schema(request=None, responses={200: dict})
    @action(detail=False, methods=["post"], url_path="read-all")
    def read_all(self, request):
        return Response({"marked": self.get_queryset().filter(read_at__isnull=True).update(read_at=timezone.now())})


class TemplateSerializer(ScopedRelatedFieldsMixin, serializers.ModelSerializer):
    scoped_related = {"organization": "settings.manage"}
    is_system = serializers.SerializerMethodField()

    class Meta:
        model = NotificationTemplate
        fields = ["id", "organization", "code", "channel", "subject", "body", "is_active", "is_system", "updated_at"]
        validators = []

    def get_is_system(self, obj):
        return obj.organization_id is None

    def validate(self, attrs):
        for key in ("subject", "body"):
            if key in attrs:
                try:
                    render(attrs[key], {})
                except ValueError as exc:
                    raise serializers.ValidationError({key: [str(exc)]}) from exc
        org = attrs.get("organization", getattr(self.instance, "organization", None))
        code = attrs.get("code", getattr(self.instance, "code", None))
        channel = attrs.get("channel", getattr(self.instance, "channel", None))
        clash = NotificationTemplate.objects.filter(organization=org, code=code, channel=channel)
        if self.instance:
            clash = clash.exclude(pk=self.instance.pk)
        if clash.exists():
            raise serializers.ValidationError({"code": ["A template for this code and channel already exists."]})
        return attrs


class TemplateViewSet(CatalogViewSetMixin, ScopedModelViewSet):
    """Platform templates are read-only for organizations; create an override with the same code."""

    queryset = NotificationTemplate.objects.all()
    serializer_class = TemplateSerializer
    view_permission = "settings.manage"
    manage_permission = "settings.manage"
    filterset_fields = ["organization", "code", "channel", "is_active"]
    search_fields = ["code", "subject"]


class LogSerializer(serializers.ModelSerializer):
    user_email = serializers.CharField(source="user.email", read_only=True)
    logs = serializers.SerializerMethodField()

    class Meta:
        model = Notification
        fields = ["id", "user_email", "code", "channel", "title", "status", "attempts", "sent_at", "created_at",
                  "logs"]

    def get_logs(self, obj):
        return [{"attempt": x.attempt, "status": x.status, "provider": x.provider, "error": x.error,
                 "at": x.created_at} for x in obj.logs.all()]


class NotificationLogViewSet(mixins.ListModelMixin, viewsets.GenericViewSet):
    """Delivery log (email/WhatsApp) for notifications within the caller's organizations and branches."""

    serializer_class = LogSerializer
    filterset_fields = ["status", "channel", "code"]
    search_fields = ["user__email", "title"]

    def get_queryset(self):
        if getattr(self, "swagger_fake_view", False):  # schema generation
            return Notification.objects.none()
        scope = rbac.scope_for(self.request.user, "settings.manage")
        q = scope.q("organization_id", "branch_id")
        if not scope.all:
            q &= Q(organization__isnull=False)
        return (Notification.objects.filter(q).exclude(channel="in_app").select_related("user")
                .prefetch_related("logs").order_by("-created_at"))
