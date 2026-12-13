"""Physical infrastructure: Floor → Room → StudyZone → Seat, plus categories and facilities.

`branch` (and `floor` on Seat) are denormalised from the parent on save so that scoping and
availability queries never need multi-level joins. They are not writable through the API.
"""

from decimal import Decimal

from django.core.exceptions import ValidationError
from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models

from apps.core.models import LIVE, SoftDeleteModel, TimeStampedModel


class BranchScopedMixin:
    scope_org_field = "branch__organization_id"
    scope_branch_field = "branch_id"

    def get_scope_ids(self):
        return self.branch.organization_id, self.branch_id


class OrgCatalogMixin:
    """Org-owned catalogue rows; organization NULL means a platform-wide (system) entry."""

    scope_org_field = "organization_id"
    scope_branch_field = None

    def get_scope_ids(self):
        return self.organization_id, None


class Facility(OrgCatalogMixin, TimeStampedModel):
    class AppliesTo(models.TextChoices):
        ANY = "any", "Any"
        BRANCH = "branch", "Branch"
        ROOM = "room", "Room"
        SEAT = "seat", "Seat"

    organization = models.ForeignKey(
        "organizations.Organization", on_delete=models.CASCADE, null=True, blank=True, related_name="facilities"
    )
    code = models.SlugField(max_length=64)
    name = models.CharField(max_length=100)
    icon = models.CharField(max_length=64, blank=True, help_text="Lucide icon name")
    applies_to = models.CharField(max_length=10, choices=AppliesTo.choices, default=AppliesTo.ANY)

    class Meta:
        ordering = ["name"]
        verbose_name_plural = "facilities"
        constraints = [
            models.UniqueConstraint(
                fields=["organization", "code"], name="facility_code_unique", nulls_distinct=False
            )
        ]

    def __str__(self) -> str:
        return self.name


# Parking bays are seats too: each kind of vehicle is a system seat category, so availability, holds, pricing
# rules, memberships and check-in all work for bays unchanged. A layout's `parking_bay` objects carry the vehicle,
# and publishing gives each bay the matching category.
CAR_BAY = "car_bay"
TWO_WHEELER_BAY = "two_wheeler_bay"
VEHICLE_CATEGORY = {"car": CAR_BAY, "two_wheeler": TWO_WHEELER_BAY}
PARKING_CATEGORY_CODES = frozenset(VEHICLE_CATEGORY.values())


class SeatCategory(OrgCatalogMixin, TimeStampedModel):
    organization = models.ForeignKey(
        "organizations.Organization",
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="seat_categories",
    )
    branch = models.ForeignKey("branches.Branch", on_delete=models.CASCADE, null=True, blank=True,
                               related_name="seat_categories", help_text="Empty = every branch of the organization")
    code = models.SlugField(max_length=64)
    name = models.CharField(max_length=100)
    description = models.CharField(max_length=255, blank=True)
    is_premium = models.BooleanField(default=False)
    color = models.CharField(max_length=7, default="#64748b", help_text="Hex colour used in floor plans")
    sort_order = models.PositiveSmallIntegerField(default=100)

    class Meta:
        ordering = ["sort_order", "name"]
        verbose_name_plural = "seat categories"
        constraints = [
            models.UniqueConstraint(
                fields=["organization", "code"], name="seat_category_code_unique", nulls_distinct=False
            )
        ]

    def __str__(self) -> str:
        return self.name


# Booking types a customer can pick, in display order (see apps.bookings.policy).
BOOKING_UNITS = ("hour", "day", "week", "month", "quarter", "halfyear")


def all_booking_units() -> list[str]:
    return list(BOOKING_UNITS)


class Floor(BranchScopedMixin, SoftDeleteModel):
    branch = models.ForeignKey("branches.Branch", on_delete=models.PROTECT, related_name="floors")
    name = models.CharField(max_length=100)
    level = models.SmallIntegerField(help_text="0 = ground, negative = basement")
    description = models.TextField(blank=True)
    booking_units = models.JSONField(default=all_booking_units, blank=True,
                                     help_text="Booking types this floor takes: hour, day, week, month, quarter, halfyear")

    class Meta:
        ordering = ["branch", "level"]
        constraints = [
            models.UniqueConstraint(fields=["branch", "level"], condition=LIVE, name="floor_level_unique_live")
        ]

    def __str__(self) -> str:
        return f"{self.branch} · {self.name}"

    @property
    def offered_units(self) -> list[str]:
        chosen = set(self.booking_units or [])
        return [u for u in BOOKING_UNITS if u in chosen]

    def soft_delete_children(self, now) -> None:
        for room in self.rooms.all():
            room.soft_delete()


class Room(BranchScopedMixin, SoftDeleteModel):
    class Category(models.TextChoices):
        READING_HALL = "reading_hall", "Reading hall"
        CUBICLE_ROOM = "cubicle_room", "Private cubicles"
        GROUP_STUDY = "group_study", "Group study room"
        EXAM_HALL = "exam_hall", "Examination hall"
        CLASSROOM = "classroom", "Classroom"
        CONFERENCE = "conference", "Conference room"
        PARKING = "parking", "Parking area"
        OTHER = "other", "Other"

    class Unit(models.TextChoices):
        METRES = "m", "Metres"
        FEET = "ft", "Feet"
        CENTIMETRES = "cm", "Centimetres"

    class Status(models.TextChoices):
        ACTIVE = "active", "Active"
        INACTIVE = "inactive", "Inactive"
        MAINTENANCE = "maintenance", "Under maintenance"

    branch = models.ForeignKey("branches.Branch", on_delete=models.PROTECT, related_name="rooms", editable=False)
    floor = models.ForeignKey(Floor, on_delete=models.PROTECT, related_name="rooms")
    name = models.CharField(max_length=100)
    number = models.CharField(max_length=20)
    category = models.CharField(max_length=20, choices=Category.choices, default=Category.READING_HALL)
    length = models.DecimalField(max_digits=8, decimal_places=2, validators=[MinValueValidator(Decimal("0.01"))])
    width = models.DecimalField(max_digits=8, decimal_places=2, validators=[MinValueValidator(Decimal("0.01"))])
    height = models.DecimalField(
        max_digits=8, decimal_places=2, default=Decimal("3.00"), validators=[MinValueValidator(Decimal("0.01"))]
    )
    unit = models.CharField(max_length=2, choices=Unit.choices, default=Unit.METRES)
    capacity = models.PositiveIntegerField(default=0, help_text="Maximum occupancy")
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.ACTIVE)
    description = models.TextField(blank=True)
    facilities = models.ManyToManyField(Facility, blank=True, related_name="rooms")

    class Meta:
        ordering = ["floor__level", "number"]
        constraints = [
            models.UniqueConstraint(fields=["floor", "number"], condition=LIVE, name="room_number_unique_live"),
            models.CheckConstraint(
                condition=models.Q(length__gt=0, width__gt=0, height__gt=0), name="room_positive_dimensions"
            ),
        ]
        indexes = [models.Index(fields=["branch", "status"])]

    def __str__(self) -> str:
        return f"{self.number} · {self.name}"

    def save(self, *args, **kwargs):
        self.branch_id = self.floor.branch_id
        super().save(*args, **kwargs)

    def soft_delete_children(self, now) -> None:
        self.seats.all().soft_delete()
        self.zones.all().soft_delete()


class StudyZone(BranchScopedMixin, SoftDeleteModel):
    branch = models.ForeignKey("branches.Branch", on_delete=models.PROTECT, related_name="+", editable=False)
    room = models.ForeignKey(Room, on_delete=models.PROTECT, related_name="zones")
    code = models.SlugField(max_length=32)
    name = models.CharField(max_length=100)
    description = models.CharField(max_length=255, blank=True)
    color = models.CharField(max_length=7, default="#0ea5e9")

    class Meta:
        ordering = ["room", "code"]
        constraints = [
            models.UniqueConstraint(fields=["room", "code"], condition=LIVE, name="zone_code_unique_live")
        ]

    def __str__(self) -> str:
        return self.name

    def save(self, *args, **kwargs):
        self.branch_id = self.room.branch_id
        super().save(*args, **kwargs)


class Seat(BranchScopedMixin, SoftDeleteModel):
    class Tier(models.TextChoices):
        STANDARD = "standard", "Standard"
        PREMIUM = "premium", "Premium"

    class Maintenance(models.TextChoices):
        OK = "ok", "Operational"
        UNDER_MAINTENANCE = "under_maintenance", "Under maintenance"

    branch = models.ForeignKey("branches.Branch", on_delete=models.PROTECT, related_name="+", editable=False)
    floor = models.ForeignKey(Floor, on_delete=models.PROTECT, related_name="+", editable=False)
    room = models.ForeignKey(Room, on_delete=models.PROTECT, related_name="seats")
    zone = models.ForeignKey(StudyZone, on_delete=models.SET_NULL, null=True, blank=True, related_name="seats")
    category = models.ForeignKey(SeatCategory, on_delete=models.PROTECT, related_name="seats")
    seat_number = models.CharField(max_length=20)
    layout_key = models.CharField(
        max_length=64, blank=True, help_text="Stable object id shared by the 2D editor, 3D view and inventory."
    )
    # Canonical layout geometry: centimetres, origin top-left of room, degrees clockwise.
    x = models.DecimalField(max_digits=9, decimal_places=2, default=Decimal("0"))
    y = models.DecimalField(max_digits=9, decimal_places=2, default=Decimal("0"))
    width = models.DecimalField(max_digits=7, decimal_places=2, default=Decimal("60"),
                                validators=[MinValueValidator(Decimal("1"))])
    height = models.DecimalField(max_digits=7, decimal_places=2, default=Decimal("60"),
                                 validators=[MinValueValidator(Decimal("1"))])
    rotation = models.DecimalField(
        max_digits=6, decimal_places=2, default=Decimal("0"),
        validators=[MinValueValidator(Decimal("0")), MaxValueValidator(Decimal("359.99"))],
    )
    tier = models.CharField(max_length=10, choices=Tier.choices, default=Tier.STANDARD)
    has_power_socket = models.BooleanField(default=False)
    is_active = models.BooleanField(default=True)
    maintenance_status = models.CharField(max_length=20, choices=Maintenance.choices, default=Maintenance.OK)
    notes = models.CharField(max_length=255, blank=True)
    facilities = models.ManyToManyField(Facility, blank=True, related_name="seats")

    class Meta:
        ordering = ["room", "seat_number"]
        constraints = [
            models.UniqueConstraint(fields=["room", "seat_number"], condition=LIVE, name="seat_number_unique_live"),
            models.UniqueConstraint(
                fields=["room", "layout_key"],
                condition=LIVE & ~models.Q(layout_key=""),
                name="seat_layout_key_unique_live",
            ),
        ]
        indexes = [
            models.Index(fields=["branch", "is_active"]),
            models.Index(fields=["room", "category"]),
        ]

    def __str__(self) -> str:
        return f"{self.room.number}/{self.seat_number}"

    @property
    def is_bookable(self) -> bool:
        return self.is_active and self.maintenance_status == self.Maintenance.OK and self.deleted_at is None

    def clean(self):
        if self.zone_id and self.room_id and self.zone.room_id != self.room_id:
            raise ValidationError({"zone": "Zone belongs to a different room."})

    def save(self, *args, **kwargs):
        self.branch_id = self.room.branch_id
        self.floor_id = self.room.floor_id
        super().save(*args, **kwargs)
