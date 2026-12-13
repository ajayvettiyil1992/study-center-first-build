"""Quote engine. Callers describe what is being bought; this module decides what it costs.

A quote is a list of lines (seat × period × duration unit). For each line the most specific
active `PricingRule` is chosen. Lines may then be covered by a membership (M6 registers a coverage
provider), a promo code is applied to the remaining subtotal, and tax is added per line.
If no rule prices a line the quote fails: we never invent a price.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime
from decimal import ROUND_HALF_UP, Decimal

from django.db.models import Q
from django.utils import timezone

from .models import PricingRule, PromoCode, SpaceKind

CENT = Decimal("0.01")
ZERO = Decimal("0.00")


def money(value) -> Decimal:
    return Decimal(value).quantize(CENT, rounding=ROUND_HALF_UP)


class PricingError(Exception):
    def __init__(self, message: str, field: str = "non_field_errors"):
        super().__init__(message)
        self.field = field


@dataclass
class Coverage:
    kind: str  # "membership"
    id: str
    label: str


@dataclass
class QuoteLine:
    seat: object  # spaces.Seat
    start: datetime
    end: datetime
    unit: str
    units: int
    rule: PricingRule | None = None
    unit_price: Decimal = ZERO
    amount: Decimal = ZERO
    discount: Decimal = ZERO
    tax_percent: Decimal = ZERO
    tax: Decimal = ZERO
    coverage: Coverage | None = None

    @property
    def total(self) -> Decimal:
        return self.amount - self.discount + self.tax

    def as_dict(self) -> dict:
        return {
            "seat": str(self.seat.id), "seat_number": self.seat.seat_number, "room": str(self.seat.room_id),
            "start": self.start.isoformat(), "end": self.end.isoformat(), "unit": self.unit, "units": self.units,
            "rule": str(self.rule.id) if self.rule else None, "rule_name": self.rule.name if self.rule else None,
            "unit_price": str(self.unit_price), "amount": str(self.amount), "discount": str(self.discount),
            "tax_percent": str(self.tax_percent), "tax": str(self.tax), "total": str(money(self.total)),
            "covered_by": ({"kind": self.coverage.kind, "id": self.coverage.id, "label": self.coverage.label}
                           if self.coverage else None),
        }


@dataclass
class Quote:
    currency: str
    lines: list[QuoteLine]
    promo: PromoCode | None = None
    warnings: list[str] = field(default_factory=list)

    @property
    def subtotal(self) -> Decimal:
        return money(sum((line.amount for line in self.lines), ZERO))

    @property
    def discount(self) -> Decimal:
        return money(sum((line.discount for line in self.lines), ZERO))

    @property
    def tax(self) -> Decimal:
        return money(sum((line.tax for line in self.lines), ZERO))

    @property
    def total(self) -> Decimal:
        return money(self.subtotal - self.discount + self.tax)

    def as_dict(self) -> dict:
        return {
            "currency": self.currency, "lines": [line.as_dict() for line in self.lines],
            "subtotal": str(self.subtotal), "discount": str(self.discount), "tax": str(self.tax),
            "total": str(self.total),
            "promo": {"code": self.promo.code, "discount": str(self.discount)} if self.promo else None,
            "warnings": self.warnings,
        }


# ── extension points ─────────────────────────────────────────────────────
CoverageProvider = Callable[[object, list[QuoteLine], object], dict[int, Coverage]]
RedemptionCounter = Callable[[PromoCode, object], tuple[int, int]]  # (total, by this user)
_coverage_providers: list[CoverageProvider] = []
_redemption_counters: list[RedemptionCounter] = []


def register_coverage_provider(provider: CoverageProvider) -> None:
    if provider not in _coverage_providers:
        _coverage_providers.append(provider)


def register_redemption_counter(counter: RedemptionCounter) -> None:
    if counter not in _redemption_counters:
        _redemption_counters.append(counter)


# ── rule selection ───────────────────────────────────────────────────────
def candidate_rules(organization_id, unit: str, on_date=None):
    on_date = on_date or timezone.localdate()
    return PricingRule.objects.filter(organization_id=organization_id, duration_unit=unit, is_active=True).filter(
        Q(valid_from__isnull=True) | Q(valid_from__lte=on_date),
        Q(valid_until__isnull=True) | Q(valid_until__gte=on_date),
    )


def space_kind_of(seat) -> str:
    """Parking bays are priced by parking rules only; everything else by seat rules."""
    from apps.spaces.models import PARKING_CATEGORY_CODES, Room

    if seat.room.category == Room.Category.PARKING or seat.category.code in PARKING_CATEGORY_CODES:
        return SpaceKind.PARKING
    return SpaceKind.SEATS


def rule_for(seat, unit: str, rules: list[PricingRule]) -> PricingRule | None:
    kind = space_kind_of(seat)
    matching = [
        r for r in rules
        if r.space_kind == kind
        and (r.branch_id in (None, seat.branch_id))
        and (r.floor_id in (None, seat.floor_id))
        and (r.room_id in (None, seat.room_id))
        and (r.seat_category_id in (None, seat.category_id))
        and (not r.tier or r.tier == seat.tier)
    ]
    if not matching:
        return None
    return max(matching, key=lambda r: (r.specificity, r.priority, r.created_at))


def validate_promo(code: str, *, organization_id, branch_id, user, subtotal: Decimal) -> PromoCode:
    promo = PromoCode.objects.filter(organization_id=organization_id, code__iexact=code.strip()).first()
    now = timezone.now()
    if promo is None or not promo.is_active:
        raise PricingError("This promo code is not valid.", "promo_code")
    if promo.branch_id and promo.branch_id != branch_id:
        raise PricingError("This promo code is not valid at this branch.", "promo_code")
    if promo.valid_from and now < promo.valid_from:
        raise PricingError("This promo code is not active yet.", "promo_code")
    if promo.valid_until and now > promo.valid_until:
        raise PricingError("This promo code has expired.", "promo_code")
    if not is_eligible(promo, user):
        raise PricingError("This code isn't available on your account.", "promo_code")
    if promo.min_subtotal is not None and subtotal < promo.min_subtotal:
        raise PricingError(f"This promo code needs a minimum order of {promo.min_subtotal}.", "promo_code")
    total_used = by_user = 0
    for counter in _redemption_counters:
        t, u = counter(promo, user)
        total_used += t
        by_user += u
    if promo.max_redemptions is not None and total_used >= promo.max_redemptions:
        raise PricingError("This promo code has been fully redeemed.", "promo_code")
    if promo.per_user_limit is not None and by_user >= promo.per_user_limit:
        raise PricingError("You have already used this promo code.", "promo_code")
    return promo


def is_eligible(promo: PromoCode, user) -> bool:
    """Everyone may use an "everyone" code; a "selected" one only the customers on its list (by email) or in
    one of its segments."""
    if promo.audience == PromoCode.Audience.EVERYONE:
        return True
    if user is None or not getattr(user, "is_authenticated", False):
        return False
    email = (user.email or "").strip().lower()
    if email and promo.recipients.filter(email=email).exists():
        return True
    if promo.segment_new_customers or promo.segment_min_bookings:
        from apps.bookings.models import Booking

        done = Booking.objects.filter(user=user, organization_id=promo.organization_id, parent__isnull=True,
                                      status__in=[Booking.Status.CONFIRMED, Booking.Status.COMPLETED]).count()
        if promo.segment_new_customers and done == 0:
            return True
        if promo.segment_min_bookings and done >= promo.segment_min_bookings:
            return True
    plans = list(promo.segment_plans.values_list("id", flat=True))
    if plans:
        from apps.memberships.models import Membership

        if Membership.objects.filter(user=user, plan_id__in=plans, status=Membership.Status.ACTIVE,
                                     ends_at__gt=timezone.now()).exists():
            return True
    return False


def promo_discount(promo: PromoCode, base: Decimal) -> Decimal:
    if base <= 0:
        return ZERO
    discount = money(base * promo.value / 100) if promo.discount_type == PromoCode.DiscountType.PERCENT \
        else money(promo.value)
    if promo.max_discount is not None:
        discount = min(discount, promo.max_discount)
    return min(discount, base)


def available_vouchers(*, organization_id, branch_id, user, subtotal: Decimal) -> list[dict]:
    """Codes shown at checkout that this customer may use on this order right now, best saving first."""
    if user is None or not getattr(user, "is_authenticated", False):
        return []
    now = timezone.now()
    candidates = PromoCode.objects.filter(organization_id=organization_id, is_active=True, show_at_checkout=True).filter(
        Q(branch__isnull=True) | Q(branch_id=branch_id),
        Q(valid_from__isnull=True) | Q(valid_from__lte=now),
        Q(valid_until__isnull=True) | Q(valid_until__gt=now),
    )
    out = []
    for promo in candidates:
        try:
            validate_promo(promo.code, organization_id=organization_id, branch_id=branch_id, user=user,
                           subtotal=subtotal)
        except PricingError:
            continue
        out.append({"code": promo.code, "description": promo.description, "discount_type": promo.discount_type,
                    "value": str(promo.value), "max_discount": str(promo.max_discount) if promo.max_discount else None,
                    "valid_until": promo.valid_until.isoformat() if promo.valid_until else None,
                    "discount": str(promo_discount(promo, subtotal))})
    out.sort(key=lambda v: Decimal(v["discount"]), reverse=True)
    return out


def _apply_promo(lines: list[QuoteLine], promo: PromoCode) -> None:
    payable = [line for line in lines if line.amount > 0]
    base = sum((line.amount for line in payable), ZERO)
    if base <= 0:
        return
    discount = promo_discount(promo, base)
    # Spread proportionally; the last line absorbs rounding.
    remaining = discount
    for i, line in enumerate(payable):
        share = remaining if i == len(payable) - 1 else money(discount * line.amount / base)
        share = min(share, line.amount)
        line.discount = share
        remaining -= share


def quote(lines: list[QuoteLine], *, organization_id, branch_id, user=None, promo_code: str | None = None,
          currency: str = "INR", allow_coverage: bool = True) -> Quote:
    rules_by_unit: dict[str, list[PricingRule]] = {}
    for line in lines:
        rules = rules_by_unit.setdefault(line.unit, list(candidate_rules(organization_id, line.unit,
                                                                          timezone.localdate(line.start))))
        rule = rule_for(line.seat, line.unit, rules)
        if rule is None:
            raise PricingError(
                f"No price is configured for seat {line.seat.seat_number} for {line.unit}ly bookings. "
                "Please contact the venue."
            )
        line.rule = rule
        line.unit_price = money(rule.price)
        line.amount = money(rule.price * line.units)
        line.tax_percent = rule.tax_percent
    currencies = {line.rule.currency for line in lines if line.rule}
    if len(currencies) > 1:
        raise PricingError("Seats are priced in different currencies and cannot be booked together.")
    if currencies:
        currency = currencies.pop()

    if allow_coverage and user is not None and getattr(user, "is_authenticated", False):
        for provider in _coverage_providers:
            for index, cov in provider(user, lines, branch_id).items():
                if lines[index].coverage is None:
                    lines[index].coverage = cov
                    lines[index].amount = ZERO
                    lines[index].unit_price = ZERO

    promo = None
    if promo_code:
        subtotal = sum((line.amount for line in lines), ZERO)
        promo = validate_promo(promo_code, organization_id=organization_id, branch_id=branch_id, user=user,
                               subtotal=subtotal)
        _apply_promo(lines, promo)
    for line in lines:
        line.tax = money((line.amount - line.discount) * line.tax_percent / 100)
    return Quote(currency=currency, lines=lines, promo=promo)


# ── voucher recipients ───────────────────────────────────────────────────
@dataclass
class RecipientReport:
    added: int
    existing: int
    removed: int
    invalid: list[dict]


def add_recipients(promo: PromoCode, rows, *, replace: bool = False, first_row: int = 2) -> RecipientReport:
    """Add (email, name) rows to a voucher's list; bad emails are reported, duplicates kept once.
    `replace` drops everyone not in `rows`."""
    from django.core.exceptions import ValidationError
    from django.core.validators import validate_email
    from django.db import transaction

    from .models import PromoRecipient

    clean: dict[str, str] = {}
    invalid = []
    for line, (email, name) in enumerate(rows, start=first_row):
        email = (email or "").strip().lower()
        if not email and not (name or "").strip():
            continue
        try:
            validate_email(email)
        except ValidationError:
            invalid.append({"row": line, "email": email, "reason": "Not a valid email address"})
            continue
        clean.setdefault(email, (name or "").strip()[:150])
    with transaction.atomic():
        removed = 0
        if replace:
            removed, _ = promo.recipients.exclude(email__in=clean).delete()
        have = set(promo.recipients.values_list("email", flat=True))
        new = [PromoRecipient(promo=promo, email=e, name=n) for e, n in clean.items() if e not in have]
        PromoRecipient.objects.bulk_create(new)
    return RecipientReport(added=len(new), existing=len(clean) - len(new), removed=removed, invalid=invalid)
