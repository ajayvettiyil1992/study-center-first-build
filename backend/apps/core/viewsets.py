"""Scoped, audited CRUD base. All tenant-owned staff endpoints derive from `ScopedModelViewSet`.

Rules (docs/architecture/02-rbac.md):
* Reads are filtered to the caller's `view_permission` scope; out-of-scope rows are 404.
* Writes require `manage_permission` (or `create_permission`) on the *target* org/branch → 403.
* Deletes are soft deletes where the model supports it.
* Every mutation writes an AuditLog row in the same transaction.
"""

from django.db import transaction
from rest_framework import serializers, viewsets
from rest_framework.exceptions import PermissionDenied

from apps.accounts import rbac
from apps.audit import services as audit


class ScopedQuerysetMixin:
    view_permission: str = ""

    def get_model(self):
        return self.queryset.model

    def scope_filter(self, scope: rbac.Scope):
        model = self.get_model()
        return scope.q(model.scope_org_field, model.scope_branch_field)

    def get_queryset(self):
        qs = super().get_queryset()
        return qs.filter(self.scope_filter(rbac.scope_for(self.request.user, self.view_permission)))


class ScopedModelViewSet(ScopedQuerysetMixin, viewsets.ModelViewSet):
    manage_permission: str = ""
    create_permission: str | None = None  # defaults to manage_permission
    http_method_names = ["get", "post", "put", "patch", "delete", "head", "options"]

    # ── target resolution ─────────────────────────────────────────
    def target_from_data(self, data: dict, instance=None):
        """(organization_id, branch_id) a write would land in. Override for unusual models."""
        for key in ("room", "floor", "branch"):
            obj = data.get(key)
            if obj is not None:
                branch = obj if key == "branch" else obj.branch
                return branch.organization_id, branch.id
        organization = data.get("organization")
        if organization is not None:
            return organization.id, None
        if instance is not None:
            return instance.get_scope_ids()
        raise PermissionDenied("Cannot determine the organization or branch for this change.")

    def require(self, codename: str, organization_id, branch_id):
        if not rbac.has_perm(self.request.user, codename, organization_id, branch_id):
            raise PermissionDenied("You do not have permission to perform this action here.")

    # ── hooks ──────────────────────────────────────────────────────
    @transaction.atomic
    def perform_create(self, serializer):
        org_id, branch_id = self.target_from_data(serializer.validated_data)
        self.require(self.create_permission or self.manage_permission, org_id, branch_id)
        instance = serializer.save(**self.extra_create_kwargs())
        audit.record(self.request, "create", instance, audit.snapshot(instance))

    def extra_create_kwargs(self) -> dict:
        return {}

    @transaction.atomic
    def perform_update(self, serializer):
        instance = serializer.instance
        self.require(self.manage_permission, *instance.get_scope_ids())
        new_target = self.target_from_data(serializer.validated_data, instance)
        if new_target != instance.get_scope_ids():
            self.require(self.manage_permission, *new_target)
        before = audit.snapshot(instance)
        instance = serializer.save()
        changes = audit.diff(before, audit.snapshot(instance))
        if changes or serializer.validated_data:
            audit.record(self.request, "update", instance, changes)

    @transaction.atomic
    def perform_destroy(self, instance):
        self.require(self.manage_permission, *instance.get_scope_ids())
        audit.record(self.request, "delete", instance)
        if hasattr(instance, "soft_delete"):
            instance.soft_delete()
        else:
            instance.delete()


class ScopedRelatedFieldsMixin:
    """Restrict FK choices in a serializer to the caller's scope.

    Declare `scoped_related = {"floor": "spaces.view", ...}` on the serializer.
    """

    scoped_related: dict[str, str] = {}

    def get_fields(self):
        fields = super().get_fields()
        request = self.context.get("request")
        user = getattr(request, "user", None)
        for name, codename in self.scoped_related.items():
            field = fields.get(name)
            if field is None or getattr(field, "read_only", False):
                continue
            target = field.child_relation if isinstance(field, serializers.ManyRelatedField) else field
            if getattr(target, "queryset", None) is None:
                continue
            model = target.queryset.model
            scope = rbac.scope_for(user, codename)
            q = scope.q(model.scope_org_field, model.scope_branch_field)
            if model.scope_branch_field is None and hasattr(model, "organization_id"):
                from django.db.models import Q

                q = q | Q(organization__isnull=True)
            target.queryset = target.queryset.filter(q)
        return fields


class ImmutableParentMixin:
    """Parent FKs (e.g. Room.floor) may be set on create but not changed afterwards."""

    immutable_fields: tuple[str, ...] = ()

    def validate(self, attrs):
        attrs = super().validate(attrs)
        if self.instance is not None:
            for name in self.immutable_fields:
                if name in attrs and attrs[name] != getattr(self.instance, name):
                    raise serializers.ValidationError({name: "This field cannot be changed after creation."})
        return attrs
