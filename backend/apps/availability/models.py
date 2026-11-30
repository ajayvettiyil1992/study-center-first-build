"""The single ledger of seat time (architecture decision D4).

Every claim on a seat for a period is one `SeatAllocation` row: checkout holds, booking items,
event room blocks, assigned-seat memberships and maintenance blocks. The PostgreSQL exclusion
constraint `seat_no_overlap` makes two *active* overlapping claims on one seat impossible at the
database level, whatever code path tries it.

Only `apps.availability.services` creates or changes these rows (enforced by a test).
"""

from django.conf import settings
from django.contrib.postgres.constraints import ExclusionConstraint
from django.contrib.postgres.fields import DateTimeRangeField, RangeOperators
from django.contrib.postgres.indexes import GistIndex
from django.db import models

from apps.core.models import TimeStampedModel


class SeatAllocation(TimeStampedModel):
    class Kind(models.TextChoices):
        HOLD = "hold", "Checkout hold"
        BOOKING = "booking", "Booking"
        EVENT = "event", "Event"
        MEMBERSHIP = "membership", "Assigned-seat membership"
        MAINTENANCE = "maintenance", "Maintenance block"

    seat = models.ForeignKey("spaces.Seat", on_delete=models.PROTECT, related_name="allocations")
    room = models.ForeignKey("spaces.Room", on_delete=models.PROTECT, related_name="+", editable=False)
    branch = models.ForeignKey("branches.Branch", on_delete=models.PROTECT, related_name="+", editable=False)
    period = DateTimeRangeField(help_text="[start, end) in UTC")
    kind = models.CharField(max_length=12, choices=Kind.choices)
    is_active = models.BooleanField(default=True)
    expires_at = models.DateTimeField(null=True, blank=True, help_text="Holds only: released after this moment")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
                             related_name="+")
    # What owns the claim, e.g. ("booking", <booking id>), ("event", <event id>).
    source_type = models.CharField(max_length=32, blank=True)
    source_id = models.UUIDField(null=True, blank=True)
    note = models.CharField(max_length=255, blank=True)
    released_at = models.DateTimeField(null=True, blank=True)
    release_reason = models.CharField(max_length=32, blank=True)

    scope_org_field = "branch__organization_id"
    scope_branch_field = "branch_id"

    class Meta:
        ordering = ["seat", "period"]
        constraints = [
            ExclusionConstraint(
                name="seat_no_overlap",
                expressions=[("seat", RangeOperators.EQUAL), ("period", RangeOperators.OVERLAPS)],
                condition=models.Q(is_active=True),
            ),
            models.CheckConstraint(
                condition=~models.Q(kind="hold") | models.Q(expires_at__isnull=False), name="hold_has_expiry"
            ),
        ]
        indexes = [
            GistIndex(fields=["room", "period"], name="alloc_room_period_gist", condition=models.Q(is_active=True)),
            models.Index(fields=["source_type", "source_id"], name="alloc_source_idx"),
            models.Index(fields=["kind", "is_active", "expires_at"], name="alloc_hold_expiry_idx"),
        ]

    def __str__(self) -> str:
        return f"{self.kind} {self.seat_id} {self.period}"

    def get_scope_ids(self):
        return self.branch.organization_id, self.branch_id

    @property
    def start(self):
        return self.period.lower

    @property
    def end(self):
        return self.period.upper
