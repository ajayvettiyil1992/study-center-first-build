from django.db.models import Count, Q
from django.utils.text import slugify
from rest_framework import serializers
from rest_framework.exceptions import PermissionDenied

from apps.core.viewsets import ScopedModelViewSet

from .models import Organization


class OrganizationSerializer(serializers.ModelSerializer):
    slug = serializers.SlugField(required=False, max_length=80)
    branch_count = serializers.IntegerField(read_only=True)

    class Meta:
        model = Organization
        fields = [
            "id", "name", "slug", "legal_name", "email", "phone", "website", "tax_id", "status", "business_type",
            "tenant_kind",
            "branch_count", "created_at", "updated_at",
        ]
        read_only_fields = ["id", "created_at", "updated_at"]

    def validate(self, attrs):
        request = self.context.get("request")
        kind = attrs.get("tenant_kind")
        if kind and (self.instance is None or kind != self.instance.tenant_kind) and not (
                request and request.user.is_superuser):
            raise serializers.ValidationError({"tenant_kind": ["Only platform administrators can change this."]})
        if not attrs.get("slug") and not self.instance:
            attrs["slug"] = slugify(attrs.get("name", ""))[:80]
        slug = attrs.get("slug")
        if slug:
            clash = Organization.objects.filter(slug=slug)
            if self.instance:
                clash = clash.exclude(pk=self.instance.pk)
            if clash.exists():
                raise serializers.ValidationError({"slug": ["This slug is already in use."]})
        return attrs


class OrganizationViewSet(ScopedModelViewSet):
    queryset = Organization.objects.annotate(
        branch_count=Count("branches", filter=Q(branches__deleted_at__isnull=True))
    ).order_by("name")
    serializer_class = OrganizationSerializer
    view_permission = "organization.view"
    manage_permission = "organization.manage"
    filterset_fields = ["status"]
    search_fields = ["name", "legal_name", "slug"]
    ordering_fields = ["name", "created_at"]

    def target_from_data(self, data, instance=None):
        if instance is not None:
            return instance.get_scope_ids()
        return None, None

    def perform_create(self, serializer):
        # Organizations are provisioned by the platform (Super Admin) only.
        if not self.request.user.is_superuser:
            raise PermissionDenied("Only platform administrators can create organizations.")
        super().perform_create(serializer)

    def perform_destroy(self, instance):
        if not self.request.user.is_superuser:
            raise PermissionDenied("Only platform administrators can delete organizations.")
        super().perform_destroy(instance)
