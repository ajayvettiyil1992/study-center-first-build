"""Creates clearly-labelled DEMO data for local exploration. Never run against production.

Usage:
    python manage.py seed_demo --admin-email you@example.test --admin-password '...'
"""

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from apps.accounts.models import Role, StaffAssignment, User
from apps.branches.models import Branch, OperatingHours
from apps.organizations.models import Organization
from apps.spaces.models import Floor, Room, Seat, SeatCategory
from apps.spaces.numbering import NumberingPattern, generate_grid


class Command(BaseCommand):
    help = "Seed DEMO organization/branch/rooms/seats and a platform admin (development only)."

    def add_arguments(self, parser):
        parser.add_argument("--admin-email", required=True)
        parser.add_argument("--admin-password", required=True)
        parser.add_argument("--force", action="store_true", help="Allow when DEBUG is False")

    @transaction.atomic
    def handle(self, *args, **opts):
        if not settings.DEBUG and not opts["force"]:
            raise CommandError("Refusing to seed demo data with DEBUG=False (use --force if you really mean it).")

        admin, created = User.objects.get_or_create(
            email=opts["admin_email"].lower(),
            defaults={"full_name": "Platform Admin", "is_superuser": True, "is_staff": True},
        )
        if created:
            admin.set_password(opts["admin_password"])
            admin.save()

        org, _ = Organization.objects.get_or_create(slug="demo-study-org", defaults={"name": "[DEMO] Sample Study Org"})
        StaffAssignment.objects.get_or_create(
            user=admin, organization=org, branch=None, role=Role.objects.get(code="org_admin")
        )
        branch, _ = Branch.objects.get_or_create(
            organization=org, slug="demo-branch",
            defaults={"name": "[DEMO] Sample Branch", "city": "Demo City", "status": Branch.Status.ACTIVE,
                      "description": "Demonstration data — not a real venue."},
        )
        for weekday in range(7):
            OperatingHours.objects.get_or_create(
                branch=branch, weekday=weekday, defaults={"opens_at": "07:00", "closes_at": "22:00"}
            )
        floor, _ = Floor.objects.get_or_create(branch=branch, level=0, defaults={"name": "Ground floor"})
        std = SeatCategory.objects.get(organization=None, code="standard")
        premium = SeatCategory.objects.get(organization=None, code="premium")
        rooms = [
            ("G01", "[DEMO] Silent Reading Hall", Room.Category.READING_HALL, 4, 8, std),
            ("G02", "[DEMO] Premium Cubicles", Room.Category.CUBICLE_ROOM, 2, 5, premium),
        ]
        for number, name, category, rows, cols, seat_cat in rooms:
            room, made = Room.objects.get_or_create(
                floor=floor, number=number,
                defaults={"name": name, "category": category, "length": 12, "width": 8, "capacity": rows * cols},
            )
            if made:
                Seat.objects.bulk_create(
                    Seat(room=room, branch_id=room.branch_id, floor_id=room.floor_id, category=seat_cat,
                         seat_number=label, layout_key=f"seat-{label.lower()}",
                         x=60 + c * 90, y=60 + r * 120, tier="premium" if seat_cat.is_premium else "standard")
                    for r, c, label in generate_grid(rows, cols, NumberingPattern("row_letter"))
                )
        self._seed_operations(org, branch, admin)
        self.stdout.write(self.style.SUCCESS(f"Demo data ready. Admin: {admin.email}"))

    def _seed_operations(self, org, branch, admin):
        """[DEMO] floor plans, prices, membership plans and an event, so booking flows can be tried."""
        from datetime import timedelta
        from decimal import Decimal

        from django.utils import timezone

        from apps.events import services as event_services
        from apps.events.models import Event, EventCategory
        from apps.layouts import services as layout_services
        from apps.layouts.models import Layout
        from apps.memberships.models import MembershipPlan
        from apps.pricing.models import PricingRule

        for room in Room.objects.filter(branch=branch):
            if not Layout.objects.filter(room=room, published_version__isnull=False).exists():
                layout = layout_services.get_or_create_layout(room)
                document = layout_services.document_from_room(room)
                layout_services.save_draft(layout, document, layout.draft_revision, admin)
                layout_services.publish(layout, admin, "[DEMO] initial layout")
        premium = SeatCategory.objects.get(organization=None, code="premium")
        rules = [
            ("[DEMO] Hourly", "hour", "40", None), ("[DEMO] Premium hourly", "hour", "70", premium),
            ("[DEMO] Day pass", "day", "250", None), ("[DEMO] Premium day pass", "day", "400", premium),
            ("[DEMO] Weekly", "week", "1500", None), ("[DEMO] Monthly", "month", "5000", None),
            ("[DEMO] Quarterly", "quarter", "14000", None), ("[DEMO] Half-yearly", "halfyear", "27000", None),
        ]
        for name, unit, price, category in rules:
            PricingRule.objects.get_or_create(organization=org, name=name, defaults={
                "duration_unit": unit, "price": Decimal(price), "seat_category": category,
                "tax_percent": Decimal("18")})
        MembershipPlan.objects.get_or_create(organization=org, name="[DEMO] Flexi month", defaults={
            "description": "Book any standard seat, up to 6 hours a day.", "price": Decimal("3000"),
            "tax_percent": Decimal("18"), "daily_hours_limit": 6, "max_pause_days": 7})
        MembershipPlan.objects.get_or_create(organization=org, name="[DEMO] Reserved premium seat", defaults={
            "description": "Your own premium cubicle for a month.", "seat_mode": "assigned", "seat_category": premium,
            "price": Decimal("7000"), "tax_percent": Decimal("18"), "branch": branch})
        if not Event.objects.filter(branch=branch, title__startswith="[DEMO]").exists():
            room = Room.objects.filter(branch=branch, number="G02").first()
            if room:
                start = (timezone.now() + timedelta(days=7)).replace(hour=5, minute=30, second=0, microsecond=0)
                event = event_services.create_event(room=room, user=admin, data={
                    "title": "[DEMO] Mock exam practice", "description": "Demonstration event.",
                    "category": EventCategory.objects.filter(organization=None, code="mock_exam").first(),
                    "starts_at": start, "ends_at": start + timedelta(hours=3), "capacity": 10, "price": Decimal("150"),
                    "seat_selection": "choose"})
                event_services.publish(event, admin)
