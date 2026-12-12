"""Platform billing: which fee model applies where, the monthly ledger, and who may see a listed space.

Fee models (per branch, or per parking area inside it):
* revenue share: a percentage of every captured payment. The rate follows the account that took the money:
  the platform's Razorpay (5 % by default) or the tenant's own account, or the desk (2.5 % by default).
* subscription: a flat amount per space per month.
* per user: an amount per distinct customer who had a confirmed booking in the space that month.

Fees come out of the tenant's revenue. A month's statement is built by `close_month`; until it is issued it
can be rebuilt any number of times.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, time
from decimal import ROUND_HALF_UP, Decimal

from django.db import transaction
from django.db.models import Q, Sum
from django.utils import timezone

from .models import ALL_MODELS, AllowedUser, BillingTerms, FeeEntry, FeeStatement, Model, SpaceBillingPlan

CENT = Decimal("0.01")


def q2(value) -> Decimal:
    return Decimal(value).quantize(CENT, rounding=ROUND_HALF_UP)


# ── months ───────────────────────────────────────────────────────────────
def month_of(moment: datetime | date | None = None) -> date:
    if moment is None:
        moment = timezone.now()
    if isinstance(moment, datetime):
        moment = timezone.localtime(moment).date() if timezone.is_aware(moment) else moment.date()
    return moment.replace(day=1)


def month_bounds(month: date) -> tuple[datetime, datetime]:
    start = timezone.make_aware(datetime.combine(month, time.min))
    nxt = date(month.year + (month.month == 12), month.month % 12 + 1, 1)
    return start, timezone.make_aware(datetime.combine(nxt, time.min))


def previous_month(today: date | None = None) -> date:
    first = month_of(today or timezone.localdate())
    return date(first.year - (first.month == 1), (first.month - 2) % 12 + 1, 1)


# ── terms and plans ──────────────────────────────────────────────────────
def is_individual(organization) -> bool:
    return organization.tenant_kind == "individual"


def terms_for(organization) -> BillingTerms:
    terms, _ = BillingTerms.objects.get_or_create(
        organization_id=organization.id,
        defaults={"allowed_models": [Model.REVENUE_SHARE] if is_individual(organization) else list(ALL_MODELS)},
    )
    return terms


def allowed_models(organization, terms: BillingTerms | None = None) -> list[str]:
    """A private individual pays a share of revenue only; an organisation the models its terms allow."""
    if is_individual(organization):
        return [Model.REVENUE_SHARE.value]
    terms = terms or terms_for(organization)
    chosen = [m for m in ALL_MODELS if m in (terms.allowed_models or [])]
    return chosen or [Model.REVENUE_SHARE.value]


def plan_for(branch_id, room_id=None) -> SpaceBillingPlan | None:
    """A parking area's own plan, else its branch's plan."""
    if room_id:
        own = SpaceBillingPlan.objects.filter(room_id=room_id).first()
        if own is not None:
            return own
    return SpaceBillingPlan.objects.filter(branch_id=branch_id, room__isnull=True).first()


def model_for(branch_id, room_id=None) -> str:
    plan = plan_for(branch_id, room_id)
    return plan.model if plan else Model.REVENUE_SHARE.value


# ── revenue share ────────────────────────────────────────────────────────
def payment_room_id(payment):
    if payment.payable_type != "booking":
        return None
    from apps.bookings.models import BookingItem

    return BookingItem.objects.filter(booking_id=payment.payable_id).values_list("room_id", flat=True).first()


def took_on_own_account(payment) -> bool:
    """Money taken at the desk, or by the tenant's own Razorpay keys, never passed through the platform."""
    if payment.gateway == "offline":
        return True
    if payment.gateway_account:  # recorded when the order was made
        return payment.gateway_account == "own" and payment.gateway == "razorpay"
    if payment.gateway != "razorpay":
        return False  # the simulated gateway stands in for the platform's account
    from apps.payments.models import OrganizationPaymentSettings

    return OrganizationPaymentSettings.objects.filter(organization_id=payment.organization_id, is_active=True).exists()


def on_payment_captured(payment) -> FeeEntry | None:
    """Record the platform's share of a captured payment, when its space pays by share of revenue."""
    if payment.amount <= 0 or FeeEntry.objects.filter(payment=payment, kind=FeeEntry.Kind.REVENUE_SHARE).exists():
        return None
    room_id = payment_room_id(payment)
    if model_for(payment.branch_id, room_id) != Model.REVENUE_SHARE:
        return None
    organization = payment.organization
    terms = terms_for(organization)
    own = took_on_own_account(payment)
    rate = terms.own_gateway_rate if own and not is_individual(organization) else terms.platform_gateway_rate
    return FeeEntry.objects.create(
        organization_id=payment.organization_id, branch_id=payment.branch_id, room_id=room_id, payment=payment,
        month=month_of(payment.captured_at), kind=FeeEntry.Kind.REVENUE_SHARE, base_amount=payment.amount,
        rate=rate, amount=q2(payment.amount * rate / 100),
        description=f"{rate.normalize()}% of {payment.reference} ({'own account' if own else 'platform account'})",
    )


def on_refund(payment, amount: Decimal) -> FeeEntry | None:
    """Give back the share of a refunded amount, in the month the refund happens."""
    share = FeeEntry.objects.filter(payment=payment, kind=FeeEntry.Kind.REVENUE_SHARE).first()
    if share is None or amount <= 0:
        return None
    return FeeEntry.objects.create(
        organization_id=share.organization_id, branch_id=share.branch_id, room_id=share.room_id, payment=payment,
        month=month_of(), kind=FeeEntry.Kind.REFUND, base_amount=-amount, rate=share.rate,
        amount=-q2(amount * share.rate / 100), description=f"Refund of {amount} on {payment.reference}",
    )


# ── subscriptions and customers ──────────────────────────────────────────
def _space_label(plan: SpaceBillingPlan) -> str:
    return f"{plan.branch.name} · {plan.room.name}" if plan.room_id else plan.branch.name


def customers_in(plan: SpaceBillingPlan, month: date) -> int:
    """Distinct customers with a confirmed (or completed) booking starting in the month, in the plan's space.
    A branch plan leaves out parking areas that have a plan of their own."""
    from apps.bookings.models import Booking

    start, end = month_bounds(month)
    bookings = Booking.objects.filter(branch_id=plan.branch_id, starts_at__gte=start, starts_at__lt=end,
                                      status__in=[Booking.Status.CONFIRMED, Booking.Status.COMPLETED])
    if plan.room_id:
        bookings = bookings.filter(items__room_id=plan.room_id)
    else:
        own = SpaceBillingPlan.objects.filter(branch_id=plan.branch_id, room__isnull=False).values("room_id")
        bookings = bookings.exclude(items__room_id__in=own)
    return bookings.values("user_id").distinct().count()


def recurring_entries(organization, month: date) -> list[FeeEntry]:
    """The month's subscription and per-customer lines, unsaved."""
    terms = terms_for(organization)
    _, end = month_bounds(month)
    out = []
    plans = SpaceBillingPlan.objects.filter(organization_id=organization.id, created_at__lt=end,
                                            branch__deleted_at__isnull=True).select_related("branch", "room")
    for plan in plans:
        common = {"organization_id": organization.id, "branch_id": plan.branch_id, "room_id": plan.room_id,
                  "month": month}
        if plan.model == Model.SUBSCRIPTION:
            out.append(FeeEntry(**common, kind=FeeEntry.Kind.SUBSCRIPTION, base_amount=Decimal(1),
                                rate=terms.subscription_amount, amount=q2(terms.subscription_amount),
                                description=f"Subscription: {_space_label(plan)}"))
        elif plan.model == Model.PER_USER:
            n = customers_in(plan, month)
            if n:
                out.append(FeeEntry(**common, kind=FeeEntry.Kind.PER_USER, base_amount=Decimal(n),
                                    rate=terms.per_user_amount, amount=q2(terms.per_user_amount * n),
                                    description=f"{n} customer{'s' if n != 1 else ''}: {_space_label(plan)}"))
    return out


# ── statements ───────────────────────────────────────────────────────────
@dataclass
class Estimate:
    month: date
    entries: list[FeeEntry]
    total: Decimal
    currency: str


def estimate(organization, month: date | None = None) -> Estimate:
    """The month so far: its revenue-share lines plus what its recurring lines would be if it closed now."""
    month = month or month_of()
    saved = list(FeeEntry.objects.filter(organization_id=organization.id, month=month)
                 .exclude(kind__in=[FeeEntry.Kind.SUBSCRIPTION, FeeEntry.Kind.PER_USER]).select_related("branch", "room"))
    entries = saved + recurring_entries(organization, month)
    return Estimate(month, entries, q2(sum((e.amount for e in entries), Decimal(0))), terms_for(organization).currency)


@transaction.atomic
def close_month(organization, month: date) -> FeeStatement:
    """Build (or rebuild, while still open) the month's statement."""
    statement, _ = FeeStatement.objects.select_for_update().get_or_create(
        organization_id=organization.id, month=month, defaults={"currency": terms_for(organization).currency})
    if statement.status != FeeStatement.Status.OPEN:
        return statement
    FeeEntry.objects.filter(organization_id=organization.id, month=month,
                            kind__in=[FeeEntry.Kind.SUBSCRIPTION, FeeEntry.Kind.PER_USER]).delete()
    FeeEntry.objects.bulk_create(recurring_entries(organization, month))
    total = FeeEntry.objects.filter(organization_id=organization.id, month=month).aggregate(t=Sum("amount"))["t"]
    statement.total = q2(total or 0)
    statement.save(update_fields=["total", "updated_at"])
    return statement


def close_month_for_all(month: date) -> int:
    from apps.organizations.models import Organization

    n = 0
    for org in Organization.objects.filter(deleted_at__isnull=True):
        close_month(org, month)
        n += 1
    return n


def set_statement_status(statement: FeeStatement, status: str, note: str = "") -> FeeStatement:
    now = timezone.now()
    statement.status = status
    if status == FeeStatement.Status.ISSUED and not statement.issued_at:
        statement.issued_at = now
    if status == FeeStatement.Status.PAID:
        statement.paid_at = now
        statement.issued_at = statement.issued_at or now
    if note:
        statement.note = note[:255]
    statement.save(update_fields=["status", "issued_at", "paid_at", "note", "updated_at"])
    return statement


# ── listed spaces ────────────────────────────────────────────────────────
def _email(user) -> str:
    return (getattr(user, "email", "") or "").strip().lower() if getattr(user, "is_authenticated", False) else ""


def blocked_plans(user):
    """Plans open to a list of users that `user` (perhaps signed out) is not on."""
    listed = SpaceBillingPlan.objects.filter(model=Model.SUBSCRIPTION, access=SpaceBillingPlan.Access.LISTED)
    email = _email(user)
    if email:
        listed = listed.exclude(allowed_users__email=email)
    return listed


def blocked_branch_ids(user):
    """Branches `user` may not see at all: open to a list they are not on, with nothing else in them they
    may see. A parking area with a plan of its own follows that plan, so a public one keeps its branch
    visible (showing just that parking area)."""
    blocked = blocked_plans(user)
    visible_own = SpaceBillingPlan.objects.filter(room__isnull=False).exclude(id__in=blocked.values("id"))
    return (blocked.filter(room__isnull=True).exclude(branch_id__in=visible_own.values("branch_id"))
            .values("branch_id"))


def blocked_rooms_q(user, prefix: str = "") -> Q:
    """Rooms `user` may not see: those of a blocked branch that follow the branch's plan, and parking areas
    whose own plan blocks them."""
    blocked = blocked_plans(user)
    own_plan_rooms = SpaceBillingPlan.objects.filter(room__isnull=False).values("room_id")
    return ((Q(**{f"{prefix}branch_id__in": blocked.filter(room__isnull=True).values("branch_id")})
             & ~Q(**{f"{prefix}id__in": own_plan_rooms}))
            | Q(**{f"{prefix}id__in": blocked.filter(room__isnull=False).values("room_id")}))


def may_book(user, rooms) -> bool:
    from apps.spaces.models import Room

    ids = {r.id for r in rooms}
    return not Room.objects.filter(id__in=ids).filter(blocked_rooms_q(user)).exists()


# ── allowed users list ───────────────────────────────────────────────────
@dataclass
class ImportReport:
    added: int
    existing: int
    removed: int
    invalid: list[dict]


def import_allowed_users(plan: SpaceBillingPlan, rows: list[tuple[str, str]], *, replace: bool = False) -> ImportReport:
    """Rows are (email, name). Bad rows are reported with their line number, not saved."""
    from django.core.exceptions import ValidationError
    from django.core.validators import validate_email

    clean: dict[str, str] = {}
    invalid = []
    for line, (email, name) in enumerate(rows, start=2):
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
            removed, _ = plan.allowed_users.exclude(email__in=clean).delete()
        have = set(plan.allowed_users.values_list("email", flat=True))
        new = [AllowedUser(plan=plan, email=e, name=n) for e, n in clean.items() if e not in have]
        AllowedUser.objects.bulk_create(new)
    return ImportReport(added=len(new), existing=len(clean) - len(new), removed=removed, invalid=invalid)


def read_rows(upload) -> list[tuple[str, str]]:
    """Email and name columns from an .xlsx or .csv upload. The first row is a header: the columns are found
    by name ("email", "name"), falling back to the first two columns."""
    name = (getattr(upload, "name", "") or "").lower()
    if name.endswith(".xlsx"):
        from openpyxl import load_workbook

        sheet = load_workbook(upload, read_only=True, data_only=True).active
        table = [["" if c is None else str(c) for c in row] for row in sheet.iter_rows(values_only=True)]
    elif name.endswith(".csv"):
        import csv
        import io

        text = upload.read().decode("utf-8-sig", errors="replace")
        table = list(csv.reader(io.StringIO(text)))
    else:
        raise ValueError("Upload an Excel (.xlsx) or CSV file.")
    if not table:
        return []
    header = [h.strip().lower() for h in table[0]]
    e = next((i for i, h in enumerate(header) if "mail" in h), 0)
    n = next((i for i, h in enumerate(header) if "name" in h), 1 if len(header) > 1 else None)
    get = lambda row, i: row[i].strip() if i is not None and i < len(row) else ""  # noqa: E731
    return [(get(r, e), get(r, n)) for r in table[1:]]
