import mimetypes
from pathlib import Path

from django.db import transaction
from django.http import FileResponse
from django.db.models import Count, Q
from django.shortcuts import get_object_or_404
from drf_spectacular.utils import extend_schema
from rest_framework import mixins, serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import NotFound, PermissionDenied
from rest_framework.parsers import FormParser, MultiPartParser
from rest_framework.permissions import AllowAny
from rest_framework.response import Response

from apps.accounts import rbac
from apps.audit import services as audit
from apps.core.exceptions import Conflict
from apps.core.viewsets import ImmutableParentMixin, ScopedModelViewSet, ScopedRelatedFieldsMixin
from apps.spaces.models import Room
from apps.tenancy.accounts import OptionalSiteJWTAuthentication

from . import services
from .document import validate_structure
from .models import Layout, LayoutVersion, SeatingTemplate, TemplateVersion


def _report_response(report, http_status=status.HTTP_400_BAD_REQUEST):
    return Response(
        {"error": {"code": "invalid_layout", "message": "The layout has problems that must be fixed.",
                   "fields": {"document": report.messages()}, "report": report.as_dict()}},
        status=http_status,
    )


def _translate(exc):
    """Map domain errors to API responses."""
    if isinstance(exc, services.LayoutValidationError):
        return _report_response(exc.report)
    if isinstance(exc, services.RevisionConflict):
        return Response({"error": {"code": "revision_conflict", "message": str(exc),
                                   "current_revision": exc.current_revision}}, status=409)
    if isinstance(exc, services.InUseConflict):
        raise Conflict(str(exc))
    raise exc


# ── serializers ─────────────────────────────────────────────────────────


class LayoutVersionSerializer(serializers.ModelSerializer):
    created_by_email = serializers.CharField(source="created_by.email", default=None, read_only=True)
    source_template = serializers.SerializerMethodField()

    class Meta:
        model = LayoutVersion
        fields = ["id", "version_number", "notes", "seat_count", "object_count", "created_at", "created_by_email",
                  "source_template"]

    def get_source_template(self, obj):
        tv = obj.source_template_version
        if tv is None:
            return None
        return {"template_id": str(tv.template_id), "name": tv.template.name, "version_number": tv.version_number}


class LayoutVersionDetailSerializer(LayoutVersionSerializer):
    class Meta(LayoutVersionSerializer.Meta):
        fields = LayoutVersionSerializer.Meta.fields + ["document"]


class DraftWriteSerializer(serializers.Serializer):
    document = serializers.JSONField()
    base_revision = serializers.IntegerField(min_value=0)


class PublishSerializer(serializers.Serializer):
    notes = serializers.CharField(max_length=255, required=False, allow_blank=True, default="")


class ApplyTemplateSerializer(serializers.Serializer):
    template = serializers.UUIDField()
    version_number = serializers.IntegerField(min_value=1, required=False)
    base_revision = serializers.IntegerField(min_value=0)
    keep_room_size = serializers.BooleanField(default=False)


class RestoreSerializer(serializers.Serializer):
    base_revision = serializers.IntegerField(min_value=0)


class SaveAsTemplateSerializer(serializers.Serializer):
    name = serializers.CharField(max_length=150)
    description = serializers.CharField(required=False, allow_blank=True, default="")
    arrangement_type = serializers.ChoiceField(choices=SeatingTemplate.Arrangement.choices,
                                               default=SeatingTemplate.Arrangement.CUSTOM)
    source = serializers.ChoiceField(choices=["draft", "published"], default="draft")
    branch_only = serializers.BooleanField(default=False, help_text="Limit the template to this room's branch")


BACKGROUND_SUFFIXES = {".png", ".jpg", ".jpeg", ".webp"}


def _room_payload(room: Room) -> dict:
    return {
        "id": str(room.id), "number": room.number, "name": room.name, "branch": str(room.branch_id),
        "branch_name": room.branch.name, "organization": str(room.branch.organization_id),
        "floor_name": room.floor.name, "length": str(room.length), "width": str(room.width), "unit": room.unit,
        "capacity": room.capacity, "category": room.category,
    }


def layout_payload(room: Room, layout: Layout | None) -> dict:
    if layout is None:  # never saved: computed draft, nothing persisted yet
        return {"room": _room_payload(room), "draft": {
            "document": services.document_from_room(room), "revision": 0, "updated_at": None,
            "updated_by_email": None, "source_template": None}, "published": None, "has_unpublished_changes": True,
            "has_background": False}
    tv = layout.draft_source_template_version
    published = layout.published_version
    return {
        "room": _room_payload(room),
        "draft": {
            "document": layout.draft_document,
            "revision": layout.draft_revision,
            "updated_at": layout.updated_at,
            "updated_by_email": layout.draft_updated_by.email if layout.draft_updated_by_id else None,
            "source_template": (
                {"template_id": str(tv.template_id), "name": tv.template.name, "version_number": tv.version_number}
                if tv else None
            ),
        },
        "published": LayoutVersionSerializer(published).data if published else None,
        "has_unpublished_changes": published is None or published.document != layout.draft_document,
        "has_background": bool(layout.background_image),
    }


# ── layouts (keyed by room id) ──────────────────────────────────────────


class LayoutViewSet(viewsets.ViewSet):
    """`/layouts/{room_id}/…` — the floor plan of one room."""

    lookup_field = "room_id"

    def _room(self, room_id, codename="spaces.view") -> Room:
        scope = rbac.scope_for(self.request.user, codename)
        qs = Room.objects.select_related("branch", "floor").filter(
            scope.q(Room.scope_org_field, Room.scope_branch_field))
        return get_object_or_404(qs, pk=room_id)

    def _require_manage(self, room: Room) -> None:
        if not rbac.has_perm(self.request.user, "layouts.manage", *room.get_scope_ids()):
            raise PermissionDenied("You do not have permission to edit this room's layout.")

    def _layout(self, room: Room) -> Layout | None:
        return (Layout.objects.select_related("published_version__created_by", "draft_updated_by",
                                              "draft_source_template_version__template")
                .filter(room=room).first())

    def _manageable_layout(self, room_id) -> tuple[Room, Layout]:
        room = self._room(room_id)
        self._require_manage(room)
        return room, services.get_or_create_layout(room)

    @extend_schema(responses={200: dict}, tags=["layouts"])
    def retrieve(self, request, room_id=None):
        room = self._room(room_id)
        return Response(layout_payload(room, self._layout(room)))

    @extend_schema(request=DraftWriteSerializer, responses={200: dict}, tags=["layouts"])
    @action(detail=True, methods=["put"])
    def draft(self, request, room_id=None):
        s = DraftWriteSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        room, layout = self._manageable_layout(room_id)
        base = s.validated_data["base_revision"] or layout.draft_revision  # 0 = first save of a computed draft
        if s.validated_data["base_revision"] == 0 and layout.versions.exists():
            base = -1  # a computed draft can never overwrite a real one
        try:
            layout = services.save_draft(layout, s.validated_data["document"], base, request.user)
        except services.LayoutError as exc:
            return _translate(exc)
        audit.record(request, "save_layout_draft", layout, {"revision": layout.draft_revision})
        return Response(layout_payload(room, self._layout(room)))

    @extend_schema(request=None, responses={200: dict}, tags=["layouts"])
    @action(detail=True, methods=["get", "post", "delete"], parser_classes=[MultiPartParser, FormParser])
    def background(self, request, room_id=None):
        """The floor-plan picture traced in the designer: GET downloads it, POST (`file`: PNG, JPEG or WebP,
        up to 10 MB) replaces it, DELETE removes it."""
        if request.method == "GET":
            room = self._room(room_id)
            layout = self._layout(room)
            if layout is None or not layout.background_image:
                raise NotFound("This room has no floor-plan image.")
            name = layout.background_image.name
            kind = mimetypes.guess_type(name)[0] or "application/octet-stream"
            return FileResponse(layout.background_image.open("rb"), content_type=kind)
        room, layout = self._manageable_layout(room_id)
        old = layout.background_image.name if layout.background_image else ""
        if request.method == "DELETE":
            layout.background_image = None
            layout.save(update_fields=["background_image", "updated_at"])
        else:
            upload = request.FILES.get("file")
            if upload is None:
                return Response({"error": {"code": "validation_error", "message": "Choose an image.",
                                           "fields": {"file": ["Choose an image."]}}}, status=400)
            if Path(upload.name).suffix.lower() not in BACKGROUND_SUFFIXES:
                return Response({"error": {"code": "validation_error", "message": "Use a PNG, JPEG or WebP image.",
                                           "fields": {"file": ["Use a PNG, JPEG or WebP image. Export a PDF page "
                                                               "as an image first."]}}}, status=400)
            if upload.size > 10 * 1024 * 1024:
                return Response({"error": {"code": "validation_error", "message": "The image is larger than 10 MB.",
                                           "fields": {"file": ["The image is larger than 10 MB."]}}}, status=400)
            layout.background_image.save(upload.name, upload, save=False)
            layout.save(update_fields=["background_image", "updated_at"])
        if old:
            layout.background_image.storage.delete(old)
        audit.record(request, "remove_layout_background" if request.method == "DELETE" else "upload_layout_background",
                     layout, {})
        return Response({"has_background": bool(layout.background_image)})

    @extend_schema(request=None, responses={200: dict}, tags=["layouts"])
    @action(detail=True, methods=["post"])
    def validate(self, request, room_id=None):
        """Full publish validation of a document (or of the saved draft) without publishing."""
        room = self._room(room_id)
        layout = self._layout(room) or Layout(room=room, draft_document=services.document_from_room(room))
        document = request.data.get("document") if isinstance(request.data, dict) else None
        return Response(services.validate_layout_document(layout, document).as_dict())

    @extend_schema(request=PublishSerializer, responses={201: dict}, tags=["layouts"])
    @action(detail=True, methods=["post"])
    def publish(self, request, room_id=None):
        s = PublishSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        room, layout = self._manageable_layout(room_id)
        try:
            version, summary = services.publish(layout, request.user, s.validated_data["notes"])
        except services.LayoutError as exc:
            return _translate(exc)
        audit.record(request, "publish_layout", layout, {"version": version.version_number, **summary})
        return Response({"version": LayoutVersionSerializer(version).data, "summary": summary,
                         "layout": layout_payload(room, self._layout(room))}, status=201)

    @extend_schema(responses={200: LayoutVersionSerializer(many=True)}, tags=["layouts"])
    @action(detail=True, methods=["get"])
    def versions(self, request, room_id=None):
        room = self._room(room_id)
        layout = self._layout(room)
        if layout is None:
            return Response([])
        qs = layout.versions.select_related("created_by", "source_template_version__template")
        return Response(LayoutVersionSerializer(qs, many=True).data)

    @extend_schema(responses={200: LayoutVersionDetailSerializer}, tags=["layouts"])
    @action(detail=True, methods=["get"], url_path=r"versions/(?P<number>\d+)")
    def version_detail(self, request, room_id=None, number=None):
        room = self._room(room_id)
        version = get_object_or_404(LayoutVersion, layout__room=room, version_number=number)
        return Response(LayoutVersionDetailSerializer(version).data)

    @extend_schema(request=RestoreSerializer, responses={200: dict}, tags=["layouts"])
    @action(detail=True, methods=["post"], url_path=r"versions/(?P<number>\d+)/restore")
    def restore(self, request, room_id=None, number=None):
        s = RestoreSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        room, layout = self._manageable_layout(room_id)
        version = get_object_or_404(LayoutVersion, layout=layout, version_number=number)
        try:
            layout = services.restore_version(layout, version, s.validated_data["base_revision"], request.user)
        except services.LayoutError as exc:
            return _translate(exc)
        audit.record(request, "restore_layout_version", layout, {"version": version.version_number})
        return Response(layout_payload(room, self._layout(room)))

    @extend_schema(request=ApplyTemplateSerializer, responses={200: dict}, tags=["layouts"])
    @action(detail=True, methods=["post"], url_path="apply-template")
    def apply_template(self, request, room_id=None):
        s = ApplyTemplateSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        room, layout = self._manageable_layout(room_id)
        template = get_object_or_404(visible_templates(request.user), pk=s.validated_data["template"])
        if template.branch_id and template.branch_id != room.branch_id:
            raise NotFound()
        if template.organization_id and template.organization_id != room.branch.organization_id:
            raise NotFound()
        number = s.validated_data.get("version_number")
        tv = template.versions.get(version_number=number) if number else template.current_version
        base = s.validated_data["base_revision"] or layout.draft_revision
        try:
            layout = services.apply_template(layout, tv, base, request.user, s.validated_data["keep_room_size"])
        except services.LayoutError as exc:
            return _translate(exc)
        audit.record(request, "apply_template", layout, {"template": str(template.id), "version": tv.version_number})
        return Response(layout_payload(room, self._layout(room)))

    @extend_schema(request=SaveAsTemplateSerializer, responses={201: dict}, tags=["layouts"])
    @action(detail=True, methods=["post"], url_path="save-as-template")
    def save_as_template(self, request, room_id=None):
        s = SaveAsTemplateSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        room = self._room(room_id)
        d = s.validated_data
        org_id = room.branch.organization_id
        branch = room.branch if d["branch_only"] else None
        if not rbac.has_perm(request.user, "templates.manage", org_id, branch.id if branch else None):
            raise PermissionDenied("You need template permissions for the whole organization "
                                   "(or choose 'this branch only').")
        layout = self._layout(room)
        if d["source"] == "published":
            if layout is None or layout.published_version is None:
                raise serializers.ValidationError({"source": ["This room has no published layout yet."]})
            document = layout.published_version.document
        else:
            document = layout.draft_document if layout else services.document_from_room(room)
        if SeatingTemplate.objects.filter(organization_id=org_id, branch=branch, name=d["name"]).exists():
            raise serializers.ValidationError({"name": ["A template with this name already exists."]})
        try:
            template = services.create_template(
                organization=room.branch.organization, branch=branch, name=d["name"], description=d["description"],
                arrangement_type=d["arrangement_type"], document=document, user=request.user,
                notes=f"Saved from room {room.number} ({d['source']})",
            )
        except services.LayoutError as exc:
            return _translate(exc)
        audit.record(request, "create_template", template, {"from_room": str(room.id)})
        return Response(SeatingTemplateSerializer(template, context={"request": request}).data, status=201)


# ── seating templates ───────────────────────────────────────────────────


def visible_templates(user):
    """System templates + org-wide templates of member orgs + branch templates within scope."""
    scope = rbac.scope_for(user, "spaces.view")
    qs = SeatingTemplate.objects.select_related("current_version", "organization", "branch")
    if scope.all:
        return qs
    return qs.filter(
        Q(organization__isnull=True)
        | Q(organization_id__in=scope.member_org_ids, branch__isnull=True)
        | Q(organization_id__in=scope.org_ids)
        | Q(branch_id__in=scope.branch_ids)
    )


class TemplateVersionSerializer(serializers.ModelSerializer):
    created_by_email = serializers.CharField(source="created_by.email", default=None, read_only=True)

    class Meta:
        model = TemplateVersion
        fields = ["id", "version_number", "notes", "seat_count", "created_at", "created_by_email", "document"]
        read_only_fields = fields


class SeatingTemplateSerializer(ImmutableParentMixin, ScopedRelatedFieldsMixin, serializers.ModelSerializer):
    document = serializers.JSONField(write_only=True, required=False)
    current = TemplateVersionSerializer(source="current_version", read_only=True)
    is_system = serializers.BooleanField(read_only=True)
    usage_count = serializers.IntegerField(read_only=True, default=0)
    organization_name = serializers.CharField(source="organization.name", default=None, read_only=True)
    branch_name = serializers.CharField(source="branch.name", default=None, read_only=True)

    scoped_related = {"organization": "templates.manage", "branch": "templates.manage"}
    immutable_fields = ("organization", "branch")

    class Meta:
        model = SeatingTemplate
        fields = ["id", "organization", "organization_name", "branch", "branch_name", "name", "description",
                  "arrangement_type", "is_system", "current", "document", "usage_count", "created_at", "updated_at"]
        read_only_fields = ["id", "created_at", "updated_at"]
        extra_kwargs = {"organization": {"required": True, "allow_null": False}}
        validators = []

    def validate(self, attrs):
        attrs = super().validate(attrs)
        org = attrs.get("organization", getattr(self.instance, "organization", None))
        branch = attrs.get("branch", getattr(self.instance, "branch", None))
        name = attrs.get("name", getattr(self.instance, "name", None))
        if branch is not None and org is not None and branch.organization_id != org.id:
            raise serializers.ValidationError({"branch": ["Branch does not belong to this organization."]})
        clash = SeatingTemplate.objects.filter(organization=org, branch=branch, name=name)
        if self.instance:
            clash = clash.exclude(pk=self.instance.pk)
        if clash.exists():
            raise serializers.ValidationError({"name": ["A template with this name already exists."]})
        if self.instance is None:
            document = attrs.get("document")
            if document is None:
                raise serializers.ValidationError({"document": ["A layout document is required."]})
            report = validate_structure(document)
            if not report.valid:
                raise serializers.ValidationError({"document": report.messages()})
        elif "document" in attrs:
            raise serializers.ValidationError({"document": ["Create a new version to change the layout."]})
        return attrs

    def create(self, validated_data):
        return services.create_template(
            organization=validated_data["organization"], branch=validated_data.get("branch"),
            name=validated_data["name"], description=validated_data.get("description", ""),
            arrangement_type=validated_data.get("arrangement_type", SeatingTemplate.Arrangement.CUSTOM),
            document=validated_data["document"], user=self.context["request"].user,
        )


class NewVersionSerializer(serializers.Serializer):
    document = serializers.JSONField()
    notes = serializers.CharField(max_length=255, required=False, allow_blank=True, default="")


class DuplicateSerializer(serializers.Serializer):
    name = serializers.CharField(max_length=150)
    organization = serializers.UUIDField(required=False)


class SeatingTemplateViewSet(ScopedModelViewSet):
    queryset = SeatingTemplate.objects.select_related("current_version__created_by", "organization", "branch")
    serializer_class = SeatingTemplateSerializer
    view_permission = "spaces.view"
    manage_permission = "templates.manage"
    filterset_fields = ["organization", "branch", "arrangement_type"]
    search_fields = ["name", "description"]
    ordering_fields = ["name", "created_at", "updated_at"]

    def get_queryset(self):
        usage = Count("versions__layout_versions", distinct=True)
        return visible_templates(self.request.user).annotate(usage_count=usage).order_by("organization_id", "name")

    def _require_editable(self, template):
        if template.is_system and not self.request.user.is_superuser:
            raise PermissionDenied("Platform templates are read-only. Duplicate it to customise.")
        self.require(self.manage_permission, *template.get_scope_ids())

    def target_from_data(self, data, instance=None):
        if instance is not None:
            return instance.get_scope_ids()
        branch = data.get("branch")
        return data["organization"].id, branch.id if branch else None

    def perform_update(self, serializer):
        self._require_editable(serializer.instance)
        super().perform_update(serializer)

    @transaction.atomic
    def perform_destroy(self, instance):
        self._require_editable(instance)
        try:
            services.delete_template(instance)
        except services.InUseConflict as exc:
            raise Conflict(str(exc)) from exc
        audit.record(self.request, "delete", instance)

    @extend_schema(request=NewVersionSerializer,
                   responses={201: TemplateVersionSerializer, 200: TemplateVersionSerializer(many=True)})
    @action(detail=True, methods=["get", "post"])
    def versions(self, request, pk=None):
        template = self.get_object()
        if request.method == "GET":
            return Response(TemplateVersionSerializer(template.versions.select_related("created_by"), many=True).data)
        self._require_editable(template)
        s = NewVersionSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        try:
            version = services.add_template_version(template, s.validated_data["document"], request.user,
                                                    s.validated_data["notes"])
        except services.LayoutError as exc:
            return _translate(exc)
        audit.record(request, "new_template_version", template, {"version": version.version_number})
        return Response(TemplateVersionSerializer(version).data, status=201)

    @extend_schema(request=DuplicateSerializer, responses={201: SeatingTemplateSerializer})
    @action(detail=True, methods=["post"])
    def duplicate(self, request, pk=None):
        template = self.get_object()
        s = DuplicateSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        from apps.organizations.models import Organization

        org_id = s.validated_data.get("organization") or template.organization_id
        if org_id is None:
            raise serializers.ValidationError({"organization": ["Choose the organization that will own the copy."]})
        org = get_object_or_404(Organization, pk=org_id)
        branch = template.branch if template.organization_id == org.id else None
        self.require(self.manage_permission, org.id, branch.id if branch else None)
        if SeatingTemplate.objects.filter(organization=org, branch=branch, name=s.validated_data["name"]).exists():
            raise serializers.ValidationError({"name": ["A template with this name already exists."]})
        copy = services.duplicate_template(template, name=s.validated_data["name"], organization=org, branch=branch,
                                           user=request.user)
        audit.record(request, "duplicate_template", copy, {"source": str(template.id)})
        return Response(self.get_serializer(copy).data, status=201)


# ── public: published layout for customers (seat map, 3D) ───────────────


class PublicRoomLayoutViewSet(mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    permission_classes = [AllowAny]
    authentication_classes = [OptionalSiteJWTAuthentication]
    lookup_field = "room_id"

    @extend_schema(responses={200: dict}, tags=["layouts"])
    def retrieve(self, request, room_id=None):
        from apps.billing.services import blocked_rooms_q
        from apps.tenancy.context import site_filter

        layout = get_object_or_404(
            Layout.objects.select_related("published_version", "room__branch__organization").filter(
                site_filter("room__branch__organization_id")).exclude(
                room__in=Room.objects.filter(blocked_rooms_q(request.user))),
            room_id=room_id, published_version__isnull=False, room__deleted_at__isnull=True,
            room__status=Room.Status.ACTIVE, room__branch__status="active", room__branch__is_public=True,
            room__branch__deleted_at__isnull=True,
        )
        v = layout.published_version
        return Response({"room": _room_payload(layout.room), "version_number": v.version_number,
                         "published_at": v.created_at, "document": v.document})
