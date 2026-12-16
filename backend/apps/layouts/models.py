"""Room layouts and seating templates.

* `Layout` (one per room) holds the editable **draft** document and points at the published version.
* `LayoutVersion` is an immutable snapshot created on every publish ("design history").
* `LayoutObject` indexes the objects of a published version relationally and links seat objects to `Seat`.
* `SeatingTemplate` / `TemplateVersion` are reusable arrangements. Applying one *copies* a pinned
  version, so editing a template never changes rooms or events that already used it.
"""

from django.conf import settings
from django.db import models

from apps.core.models import LIVE, SoftDeleteModel, TimeStampedModel

from apps.support.models import private_storage

from .document import empty_document


def background_path(instance, filename: str) -> str:
    import uuid
    from pathlib import Path

    return f"layouts/{instance.room_id}/{uuid.uuid4().hex}{Path(filename).suffix.lower()[:6]}"


class Layout(TimeStampedModel):
    room = models.OneToOneField("spaces.Room", on_delete=models.CASCADE, related_name="layout")
    branch = models.ForeignKey("branches.Branch", on_delete=models.CASCADE, related_name="+", editable=False)
    draft_document = models.JSONField(default=empty_document)
    draft_revision = models.PositiveIntegerField(default=1, help_text="Optimistic concurrency token for draft saves")
    draft_updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="+"
    )
    draft_source_template_version = models.ForeignKey(
        "layouts.TemplateVersion", on_delete=models.SET_NULL, null=True, blank=True, related_name="+"
    )
    published_version = models.ForeignKey(
        "layouts.LayoutVersion", on_delete=models.SET_NULL, null=True, blank=True, related_name="+"
    )
    # A floor-plan picture traced in the designer. Private: only staff who can see the room download it.
    background_image = models.FileField(storage=private_storage, upload_to=background_path, blank=True)

    scope_org_field = "branch__organization_id"
    scope_branch_field = "branch_id"

    def __str__(self) -> str:
        return f"Layout · {self.room}"

    def get_scope_ids(self):
        return self.branch.organization_id, self.branch_id

    def save(self, *args, **kwargs):
        self.branch_id = self.room.branch_id
        super().save(*args, **kwargs)


class LayoutVersion(TimeStampedModel):
    layout = models.ForeignKey(Layout, on_delete=models.CASCADE, related_name="versions")
    version_number = models.PositiveIntegerField()
    document = models.JSONField()
    notes = models.CharField(max_length=255, blank=True)
    seat_count = models.PositiveIntegerField(default=0)
    object_count = models.PositiveIntegerField(default=0)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, related_name="+")
    source_template_version = models.ForeignKey(
        "layouts.TemplateVersion", on_delete=models.SET_NULL, null=True, blank=True, related_name="layout_versions"
    )

    class Meta:
        ordering = ["-version_number"]
        constraints = [
            models.UniqueConstraint(fields=["layout", "version_number"], name="layout_version_unique")
        ]

    def __str__(self) -> str:
        return f"{self.layout.room} v{self.version_number}"

    def get_scope_ids(self):
        return self.layout.get_scope_ids()


class LayoutObject(models.Model):
    """Relational index of a published version's objects (for queries, 3D object details, seat linkage)."""

    id = models.BigAutoField(primary_key=True)
    version = models.ForeignKey(LayoutVersion, on_delete=models.CASCADE, related_name="layout_objects")
    object_id = models.CharField(max_length=64)
    object_type = models.CharField(max_length=20, db_index=True)
    seat = models.ForeignKey("spaces.Seat", on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    label = models.CharField(max_length=100, blank=True)
    x = models.FloatField()
    y = models.FloatField()
    width = models.FloatField()
    height = models.FloatField()
    rotation = models.FloatField(default=0)
    properties = models.JSONField(default=dict, blank=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["version", "object_id"], name="layout_object_unique")]

    def __str__(self) -> str:
        return f"{self.object_type}:{self.object_id}"


class SeatingTemplate(SoftDeleteModel):
    class Arrangement(models.TextChoices):
        STANDARD_ROWS = "standard_rows", "Standard rows"
        EXAM_HALL = "exam_hall", "Examination hall"
        GROUP_STUDY = "group_study", "Group study"
        U_SHAPE = "u_shape", "U-shaped"
        CLASSROOM = "classroom", "Classroom"
        PREMIUM_CUBICLES = "premium_cubicles", "Premium individual cubicles"
        CONFERENCE = "conference", "Conference"
        CUSTOM = "custom", "Custom"

    organization = models.ForeignKey(
        "organizations.Organization", on_delete=models.CASCADE, null=True, blank=True,
        related_name="seating_templates", help_text="NULL = platform template available to every organization",
    )
    branch = models.ForeignKey(
        "branches.Branch", on_delete=models.CASCADE, null=True, blank=True, related_name="seating_templates",
        help_text="Optional: restrict the template to one branch",
    )
    name = models.CharField(max_length=150)
    description = models.TextField(blank=True)
    arrangement_type = models.CharField(max_length=20, choices=Arrangement.choices, default=Arrangement.CUSTOM)
    current_version = models.ForeignKey(
        "layouts.TemplateVersion", on_delete=models.SET_NULL, null=True, blank=True, related_name="+"
    )
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, related_name="+")

    scope_org_field = "organization_id"
    scope_branch_field = "branch_id"

    class Meta:
        ordering = ["name"]
        constraints = [
            models.UniqueConstraint(
                fields=["organization", "branch", "name"], condition=LIVE, name="template_name_unique_live",
                nulls_distinct=False,
            )
        ]

    def __str__(self) -> str:
        return self.name

    @property
    def is_system(self) -> bool:
        return self.organization_id is None

    def get_scope_ids(self):
        return self.organization_id, self.branch_id


class TemplateVersion(TimeStampedModel):
    template = models.ForeignKey(SeatingTemplate, on_delete=models.CASCADE, related_name="versions")
    version_number = models.PositiveIntegerField()
    document = models.JSONField()
    notes = models.CharField(max_length=255, blank=True)
    seat_count = models.PositiveIntegerField(default=0)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, related_name="+")

    class Meta:
        ordering = ["-version_number"]
        constraints = [
            models.UniqueConstraint(fields=["template", "version_number"], name="template_version_unique")
        ]

    def __str__(self) -> str:
        return f"{self.template} v{self.version_number}"

    def get_scope_ids(self):
        return self.template.get_scope_ids()
