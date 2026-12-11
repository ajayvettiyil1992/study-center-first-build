"""Support tickets: who may see and answer them, posting to the thread, status changes and refunds.

Roles on a ticket:
* requester — customer tickets: the customer who raised it. Platform tickets: anyone in that organization
  allowed to raise platform tickets (`support.platform`, organization-wide), so a colleague can follow up.
* handler — customer tickets: venue staff with `support.manage` on the ticket's branch.
  Platform tickets: super admins.
Staff with only `support.view` can read customer tickets but not answer them.
"""

from __future__ import annotations

from decimal import Decimal
from pathlib import Path

from django.db import transaction
from django.db.models import Q
from django.utils import timezone

from apps.accounts import rbac

from .models import Ticket, TicketAttachment, TicketMessage

MAX_FILES = 5
MAX_FILE_BYTES = 5 * 1024 * 1024
ALLOWED_SUFFIXES = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".heic", ".pdf", ".txt", ".csv", ".doc", ".docx",
                    ".xls", ".xlsx"}
CLOSED_STATES = (Ticket.Status.RESOLVED, Ticket.Status.CLOSED)


class SupportError(Exception):
    def __init__(self, message: str, field: str = "non_field_errors", status: int = 400):
        super().__init__(message)
        self.field = field
        self.status = status


# ── access ───────────────────────────────────────────────────────────────
def platform_scope(user) -> Q:
    """Platform tickets of the organizations `user` may raise them for (organization-wide grants only)."""
    scope = rbac.scope_for(user, "support.platform")
    if scope.all:
        return Q()
    return Q(organization_id__in=scope.org_ids) if scope.org_ids else Q(pk__in=[])


def visible_tickets(user):
    if not user.is_authenticated:
        return Ticket.objects.none()
    customer_scope = rbac.scope_for(user, "support.view").q("organization_id", "branch_id")
    q = Q(raised_by=user) | (Q(kind=Ticket.Kind.CUSTOMER) & customer_scope) | (
        Q(kind=Ticket.Kind.PLATFORM) & platform_scope(user))
    if user.is_superuser:
        q |= Q(kind=Ticket.Kind.PLATFORM)
    return Ticket.objects.filter(q)


def is_requester(user, ticket: Ticket) -> bool:
    if ticket.raised_by_id == user.id:
        return True
    return ticket.kind == Ticket.Kind.PLATFORM and not user.is_superuser and rbac.has_perm(
        user, "support.platform", ticket.organization_id, None)


def is_handler(user, ticket: Ticket) -> bool:
    if ticket.kind == Ticket.Kind.PLATFORM:
        return user.is_superuser
    return ticket.raised_by_id != user.id and rbac.has_perm(user, "support.manage", ticket.organization_id,
                                                             ticket.branch_id)


def role_of(user, ticket: Ticket) -> str:
    """'handler', 'requester' or 'viewer' (staff who can read but not answer)."""
    if is_handler(user, ticket):
        return "handler"
    if is_requester(user, ticket):
        return "requester"
    return "viewer"


def can_refund(user, ticket: Ticket) -> bool:
    return (ticket.kind == Ticket.Kind.CUSTOMER and ticket.booking_id is not None
            and rbac.has_perm(user, "payments.refund", ticket.organization_id, ticket.branch_id))


# ── attachments ──────────────────────────────────────────────────────────
def check_files(files) -> None:
    if len(files) > MAX_FILES:
        raise SupportError(f"Attach at most {MAX_FILES} files at a time.", "files")
    for f in files:
        if Path(f.name).suffix.lower() not in ALLOWED_SUFFIXES:
            raise SupportError(f"{f.name}: this type of file can't be attached. Use an image, PDF, text, Word or "
                               "Excel file.", "files")
        if f.size > MAX_FILE_BYTES:
            raise SupportError(f"{f.name} is larger than 5 MB.", "files")


def _attach(message: TicketMessage, files) -> None:
    for f in files:
        TicketAttachment.objects.create(message=message, file=f, name=Path(f.name).name[:200], size=f.size,
                                        content_type=(getattr(f, "content_type", "") or "")[:100])


# ── tickets and messages ─────────────────────────────────────────────────
def customer_bookings(user):
    """Bookings a customer may raise a ticket about: their own, newest first."""
    from apps.bookings.models import Booking

    return Booking.objects.filter(user=user).select_related("branch").order_by("-starts_at")


@transaction.atomic
def open_ticket(user, *, kind: str, subject: str, body: str, category: str, files=(), booking=None,
                organization=None) -> Ticket:
    subject, body = (subject or "").strip(), (body or "").strip()
    if not subject:
        raise SupportError("Add a subject.", "subject")
    if not body:
        raise SupportError("Describe the problem.", "body")
    check_files(files)
    if kind == Ticket.Kind.CUSTOMER:
        if booking is None or booking.user_id != user.id:
            raise SupportError("Choose one of your bookings.", "booking")
        ticket = Ticket(kind=kind, organization_id=booking.organization_id, branch_id=booking.branch_id,
                        booking=booking)
    elif kind == Ticket.Kind.PLATFORM:
        if organization is None or not rbac.has_perm(user, "support.platform", organization.id, None):
            raise SupportError("You can't raise platform tickets for this organization.", "organization", 403)
        ticket = Ticket(kind=kind, organization=organization)
    else:
        raise SupportError("Unknown ticket type.", "kind")
    now = timezone.now()
    ticket.raised_by, ticket.subject, ticket.category = user, subject[:160], category
    ticket.last_message_at = now
    ticket.save()
    message = TicketMessage.objects.create(ticket=ticket, author=user, body=body)
    _attach(message, files)
    transaction.on_commit(lambda: notify_handlers(ticket, message, opened=True))
    return ticket


@transaction.atomic
def post_message(user, ticket: Ticket, body: str, files=()) -> TicketMessage:
    role = role_of(user, ticket)
    if role == "viewer":
        raise SupportError("You can read this ticket but not answer it.", status=403)
    body = (body or "").strip()
    if not body and not files:
        raise SupportError("Write a message or attach a file.", "body")
    if ticket.status == Ticket.Status.CLOSED:
        raise SupportError("This ticket is closed. Open a new one if you need more help.", status=409)
    check_files(files)
    handler = role == "handler"
    message = TicketMessage.objects.create(ticket=ticket, author=user, body=body, from_handler=handler)
    _attach(message, files)
    fields = ["last_message_at", "last_reply_by_handler", "updated_at"]
    ticket.last_message_at, ticket.last_reply_by_handler = message.created_at, handler
    if handler and ticket.status == Ticket.Status.OPEN:
        ticket.status = Ticket.Status.IN_PROGRESS
        fields.append("status")
    elif not handler and ticket.status == Ticket.Status.RESOLVED:  # the requester says it isn't fixed
        ticket.status, ticket.resolved_at = Ticket.Status.OPEN, None
        fields += ["status", "resolved_at"]
    ticket.save(update_fields=fields)
    transaction.on_commit(
        lambda: notify_requester(ticket, message) if handler else notify_handlers(ticket, message))
    return message


STATUS_WORDS = {
    Ticket.Status.OPEN: "reopened the ticket",
    Ticket.Status.IN_PROGRESS: "marked the ticket in progress",
    Ticket.Status.RESOLVED: "marked the ticket resolved",
    Ticket.Status.CLOSED: "closed the ticket",
}


@transaction.atomic
def set_status(user, ticket: Ticket, status: str, note: str = "") -> Ticket:
    role = role_of(user, ticket)
    if status not in Ticket.Status.values:
        raise SupportError("Unknown status.", "status")
    if role == "viewer":
        raise SupportError("You can read this ticket but not change it.", status=403)
    if role == "requester" and status not in (Ticket.Status.CLOSED, Ticket.Status.OPEN):
        raise SupportError("You can close this ticket or reopen it.", "status", 403)
    if role == "requester" and status == Ticket.Status.OPEN and ticket.status != Ticket.Status.RESOLVED:
        raise SupportError("Only a resolved ticket can be reopened.", "status", 409)
    if ticket.status == status:
        return ticket
    now = timezone.now()
    ticket.status = status
    ticket.resolved_at = now if status == Ticket.Status.RESOLVED else (
        ticket.resolved_at if status == Ticket.Status.CLOSED else None)
    ticket.closed_at = now if status == Ticket.Status.CLOSED else None
    ticket.save(update_fields=["status", "resolved_at", "closed_at", "updated_at"])
    text = f"{user.full_name} {STATUS_WORDS[status]}." + (f"\n{note.strip()}" if note.strip() else "")
    event = TicketMessage.objects.create(ticket=ticket, author=user, kind=TicketMessage.Kind.EVENT, body=text,
                                         from_handler=role == "handler")
    if role == "handler":
        transaction.on_commit(lambda: notify_requester(ticket, event, status_changed=True))
    else:
        transaction.on_commit(lambda: notify_handlers(ticket, event))
    return ticket


# ── refunds ──────────────────────────────────────────────────────────────
def booking_payments(ticket: Ticket):
    """Payments for the ticket's booking and its extensions that went through the app's payment gateway."""
    from apps.bookings.models import Booking
    from apps.payments.models import Payment

    if ticket.booking_id is None:
        return Payment.objects.none()
    ids = [ticket.booking_id, *Booking.objects.filter(parent_id=ticket.booking_id).values_list("id", flat=True)]
    return (Payment.objects.filter(payable_type="booking", payable_id__in=ids).exclude(gateway="offline")
            .filter(status__in=[Payment.Status.CAPTURED, Payment.Status.PARTIALLY_REFUNDED,
                                Payment.Status.REFUNDED])
            .order_by("captured_at"))


def refund(user, ticket: Ticket, payment_id, amount, reason: str):
    from apps.payments import services as payments

    if not can_refund(user, ticket):
        raise SupportError("You can't issue refunds for this ticket.", status=403)
    payment = booking_payments(ticket).filter(pk=payment_id).first()
    if payment is None:
        raise SupportError("Choose a payment made through the app for this booking.", "payment")
    try:
        amount = Decimal(str(amount)).quantize(Decimal("0.01"))
    except Exception as exc:  # noqa: BLE001
        raise SupportError("Enter an amount.", "amount") from exc
    if amount <= 0:
        raise SupportError("Enter an amount above zero.", "amount")
    if amount > payment.refundable_amount:
        raise SupportError(f"At most {payment.currency} {payment.refundable_amount} can still be refunded on this "
                           "payment.", "amount")
    reason = (reason or "").strip() or f"Support ticket {ticket.reference}"
    try:
        r = payments.refund(payment, amount, reason=reason, actor=user)
    except payments.PaymentError as exc:
        raise SupportError(str(exc), "amount", exc.status if exc.status != 400 else 400) from exc
    with transaction.atomic():
        state = "issued" if r.status == "processed" else "started"
        event = TicketMessage.objects.create(
            ticket=ticket, author=user, kind=TicketMessage.Kind.EVENT, from_handler=True,
            body=f"{user.full_name} {state} a refund of {payment.currency} {amount} on payment {payment.reference}."
                 f"\nReason: {reason}")
        ticket.last_message_at, ticket.last_reply_by_handler = event.created_at, True
        ticket.save(update_fields=["last_message_at", "last_reply_by_handler", "updated_at"])
    transaction.on_commit(lambda: notify_requester(ticket, event))
    return r


# ── notifications ────────────────────────────────────────────────────────
def _link(ticket: Ticket, for_requester: bool) -> str:
    if for_requester and ticket.kind == Ticket.Kind.CUSTOMER:
        return f"/account/support/{ticket.id}"
    return f"/admin/tickets/{ticket.id}"


def _context(ticket: Ticket, message: TicketMessage) -> dict:
    excerpt = (message.body or "").strip()
    return {"reference": ticket.reference, "subject": ticket.subject, "status": ticket.get_status_display(),
            "author": message.author.full_name if message.author else "", "message": excerpt[:500],
            "branch": ticket.branch.name if ticket.branch_id else ""}


def handlers_for(ticket: Ticket):
    from apps.accounts.models import StaffAssignment, User

    if ticket.kind == Ticket.Kind.PLATFORM:
        return list(User.objects.filter(is_superuser=True, is_active=True))
    assignments = StaffAssignment.objects.filter(
        organization_id=ticket.organization_id, is_active=True, user__is_active=True,
        role__permissions__codename="support.manage").filter(Q(branch__isnull=True) | Q(branch_id=ticket.branch_id))
    return list(User.objects.filter(id__in=assignments.values("user_id")).exclude(id=ticket.raised_by_id))


def notify_handlers(ticket: Ticket, message: TicketMessage, *, opened: bool = False) -> None:
    from apps.notifications.services import notify

    code = "ticket_opened" if opened else "ticket_reply"
    org_id = ticket.organization_id if ticket.kind == Ticket.Kind.CUSTOMER else None
    for user in handlers_for(ticket):
        if message.author_id == user.id:
            continue
        notify(user, code, _context(ticket, message), organization_id=org_id, branch_id=ticket.branch_id,
               related=("ticket", ticket.id), link=_link(ticket, for_requester=False))


def notify_requester(ticket: Ticket, message: TicketMessage, *, status_changed: bool = False) -> None:
    from apps.notifications.services import notify

    if message.author_id == ticket.raised_by_id:
        return
    notify(ticket.raised_by, "ticket_status" if status_changed else "ticket_reply", _context(ticket, message),
           organization_id=ticket.organization_id, branch_id=ticket.branch_id, related=("ticket", ticket.id),
           link=_link(ticket, for_requester=True))
