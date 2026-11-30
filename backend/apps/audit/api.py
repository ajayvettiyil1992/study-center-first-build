from rest_framework import mixins, serializers, viewsets

from apps.core.viewsets import ScopedQuerysetMixin

from .models import AuditLog


class AuditLogSerializer(serializers.ModelSerializer):
    actor_email = serializers.CharField(source="actor.email", read_only=True, default=None)

    class Meta:
        model = AuditLog
        fields = [
            "id", "actor", "actor_email", "organization", "branch", "action", "entity_type", "entity_id",
            "entity_repr", "changes", "ip_address", "created_at",
        ]


class AuditLogViewSet(ScopedQuerysetMixin, mixins.ListModelMixin, mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    queryset = AuditLog.objects.select_related("actor")
    serializer_class = AuditLogSerializer
    view_permission = "audit.view"
    filterset_fields = ["organization", "branch", "action", "entity_type", "entity_id", "actor"]
    search_fields = ["entity_repr", "actor__email", "action"]
    ordering_fields = ["created_at"]
