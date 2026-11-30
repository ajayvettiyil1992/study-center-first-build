"""Check-in records. One open (not checked-out) record per subject at a time — enforced in the DB."""

from django.conf import settings
from django.db import models

from apps.core.models import TimeStampedModel


class CheckInRecord(TimeStampedModel):
    class Kind(models.TextChoices):
        BOOKING = "booking", "Booking"
        MEMBERSHIP = "membership", "Membership"
        EVENT = "event", "Event registration"

    class Method(models.TextChoices):
        QR = "qr", "QR scan"
        MANUAL = "manual", "Manual (code typed in)"

    organization = models.ForeignKey("organizations.Organization", on_delete=models.PROTECT, related_name="+")
    branch = models.ForeignKey("branches.Branch", on_delete=models.PROTECT, related_name="check_ins")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="check_ins")
    kind = models.CharField(max_length=12, choices=Kind.choices)
    booking_item = models.ForeignKey("bookings.BookingItem", on_delete=models.PROTECT, null=True, blank=True,
                                     related_name="check_ins")
    membership = models.ForeignKey("memberships.Membership", on_delete=models.PROTECT, null=True, blank=True,
                                   related_name="check_ins")
    registration = models.ForeignKey("events.EventRegistration", on_delete=models.PROTECT, null=True, blank=True,
                                     related_name="check_ins")
    subject_id = models.UUIDField(help_text="booking item, membership or registration id")
    seat_label = models.CharField(max_length=60, blank=True)
    checked_in_at = models.DateTimeField()
    checked_out_at = models.DateTimeField(null=True, blank=True)
    checked_in_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True,
                                      related_name="+")
    checked_out_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
                                       related_name="+")
    method = models.CharField(max_length=8, choices=Method.choices, default=Method.QR)

    scope_org_field = "organization_id"
    scope_branch_field = "branch_id"

    class Meta:
        ordering = ["-checked_in_at"]
        indexes = [models.Index(fields=["branch", "checked_in_at"])]
        constraints = [
            models.UniqueConstraint(fields=["kind", "subject_id"], condition=models.Q(checked_out_at__isnull=True),
                                    name="one_open_checkin_per_subject"),
        ]

    def __str__(self) -> str:
        return f"{self.kind} {self.subject_id} @ {self.checked_in_at:%Y-%m-%d %H:%M}"

    def get_scope_ids(self):
        return self.organization_id, self.branch_id
