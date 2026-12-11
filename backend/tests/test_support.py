"""Support tickets: customers to their venue about a booking, venues to the platform; threads, attachments,
statuses, notifications and refunds from a ticket."""

from decimal import Decimal

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile

from apps.notifications.models import Notification
from apps.payments.models import Payment
from apps.support.models import Ticket

from .conftest import assign, client_for, make_user
from .test_bookings import book, tomorrow_at
from .test_payments import pay

pytestmark = pytest.mark.django_db
URL = "/api/v1/support/tickets/"


@pytest.fixture(autouse=True)
def _private_media(settings, tmp_path):
    settings.PRIVATE_MEDIA_ROOT = str(tmp_path / "private")


@pytest.fixture
def committed(django_capture_on_commit_callbacks):
    """Runs a call and then its after-commit work (notifications), as a real request would."""
    def run(fn, *args, **kwargs):
        with django_capture_on_commit_callbacks(execute=True):
            return fn(*args, **kwargs)
    return run


def file(name="photo.png", data=b"\x89PNG\r\n\x1a\n" + b"0" * 64, content_type="image/png"):
    return SimpleUploadedFile(name, data, content_type=content_type)


@pytest.fixture
def paid(shop):
    """The customer's booking at org A branch 1, paid ₹118 through the app."""
    c = client_for(shop["customer"])
    b = book(c, [shop["seats"]["A01"]], tomorrow_at(10)).data
    _, r = pay(c, b["id"])
    assert r.status_code == 200, r.content
    shop["booking_id"] = b["id"]
    shop["payment"] = Payment.objects.get(pk=r.data["id"])
    return shop


def open_customer_ticket(world, booking_id, **extra):
    data = {"kind": "customer", "booking": booking_id, "subject": "AC not working", "category": "facility",
            "body": "The air conditioning in the room was off all afternoon.", **extra}
    return client_for(world["customer"]).post(URL, data, format="multipart")


def test_a_customer_raises_a_ticket_about_their_booking_and_the_venue_sees_it(paid, committed):
    r = committed(open_customer_ticket, paid, paid["booking_id"], files=[file()])
    assert r.status_code == 201, r.content
    t = r.data
    assert t["kind"] == "customer" and t["status"] == "open" and t["role"] == "requester"
    assert t["booking_reference"] and t["branch_name"] == paid["branch_a1"].name
    assert t["messages"][0]["attachments"][0]["name"] == "photo.png"

    # the venue's staff for that branch see it and are notified; another venue's staff don't
    manager = client_for(paid["manager_a1"])
    inbox = manager.get(URL, {"kind": "customer"}).data["results"]
    assert [x["id"] for x in inbox] == [t["id"]] and inbox[0]["awaiting_me"] is True
    assert Notification.objects.filter(user=paid["manager_a1"], code="ticket_opened").exists()
    assert Notification.objects.filter(user=paid["org_admin_a"], code="ticket_opened").exists()
    outsider = make_user("admin.b@example.test")
    assign(outsider, paid["org_b"], "org_admin")
    assert client_for(outsider).get(URL).data["results"] == []
    assert client_for(outsider).get(f"{URL}{t['id']}/").status_code == 404


def test_a_customer_can_only_choose_their_own_booking(paid):
    other = make_user("other@example.test")
    r = client_for(other).post(URL, {"kind": "customer", "booking": paid["booking_id"], "subject": "x",
                                     "body": "y"}, format="multipart")
    assert r.status_code == 400 and "booking" in r.data["error"]["fields"]
    r = client_for(paid["customer"]).post(URL, {"kind": "customer", "subject": "x", "body": "y"}, format="multipart")
    assert r.status_code == 400


def test_the_thread_moves_the_status_and_notifies_the_other_side(paid, committed):
    t = open_customer_ticket(paid, paid["booking_id"]).data
    staff, customer = client_for(paid["manager_a1"]), client_for(paid["customer"])
    r = committed(staff.post, f"{URL}{t['id']}/messages/", {"body": "Sorry! A technician is on the way."},
                  format="multipart")
    assert r.status_code == 201 and r.data["from_handler"] is True
    assert Ticket.objects.get(pk=t["id"]).status == "in_progress"
    assert Notification.objects.filter(user=paid["customer"], code="ticket_reply").exists()

    assert committed(staff.post, f"{URL}{t['id']}/status/", {"status": "resolved"}, format="json").status_code == 200
    assert Notification.objects.filter(user=paid["customer"], code="ticket_status").exists()
    # the customer says it isn't fixed: replying reopens it
    customer.post(f"{URL}{t['id']}/messages/", {"body": "Still warm in here."}, format="multipart")
    assert Ticket.objects.get(pk=t["id"]).status == "open"
    # the customer may close, but not mark it resolved
    assert customer.post(f"{URL}{t['id']}/status/", {"status": "resolved"}, format="json").status_code == 403
    assert customer.post(f"{URL}{t['id']}/status/", {"status": "closed"}, format="json").status_code == 200
    r = customer.post(f"{URL}{t['id']}/messages/", {"body": "one more thing"}, format="multipart")
    assert r.status_code == 409


def test_staff_who_can_only_view_cannot_answer(paid):
    t = open_customer_ticket(paid, paid["booking_id"]).data
    viewer = make_user("viewer@example.test")
    from apps.accounts.models import Permission, Role, StaffAssignment

    role = Role.objects.create(code="support_reader", name="Support reader", scope="organization")
    role.permissions.set(Permission.objects.filter(codename="support.view"))
    StaffAssignment.objects.create(user=viewer, organization=paid["org_a"], role=role)
    c = client_for(viewer)
    assert c.get(f"{URL}{t['id']}/").data["role"] == "viewer"
    assert c.post(f"{URL}{t['id']}/messages/", {"body": "hi"}, format="multipart").status_code == 403


def test_attachments_are_private_and_checked(paid, settings):
    t = open_customer_ticket(paid, paid["booking_id"], files=[file("receipt.pdf", b"%PDF-1.4 test",
                                                                   "application/pdf")]).data
    att = t["messages"][0]["attachments"][0]
    path = f"/api/v1/support/attachments/{att['id']}/"
    got = client_for(paid["manager_a1"]).get(path)
    assert got.status_code == 200 and b"".join(got.streaming_content).startswith(b"%PDF")
    assert client_for(make_user("nosy@example.test")).get(path).status_code == 404
    assert settings.MEDIA_ROOT not in settings.PRIVATE_MEDIA_ROOT

    bad = open_customer_ticket(paid, paid["booking_id"], files=[file("run.exe", b"MZ", "application/octet-stream")])
    assert bad.status_code == 400 and "files" in bad.data["error"]["fields"]
    big = open_customer_ticket(paid, paid["booking_id"], files=[file("big.png", b"0" * (5 * 1024 * 1024 + 1))])
    assert big.status_code == 400


def test_the_venue_refunds_a_chosen_amount_from_the_ticket(paid):
    t = open_customer_ticket(paid, paid["booking_id"]).data
    assert t["refund"] is None  # the customer can't refund
    manager = client_for(paid["manager_a1"])
    detail = manager.get(f"{URL}{t['id']}/").data
    [p] = detail["refund"]["payments"]
    assert Decimal(p["refundable"]) == Decimal("118.00")

    too_much = manager.post(f"{URL}{t['id']}/refund/", {"payment": p["id"], "amount": "200"}, format="json")
    assert too_much.status_code == 400 and "amount" in too_much.data["error"]["fields"]
    r = manager.post(f"{URL}{t['id']}/refund/", {"payment": p["id"], "amount": "50", "reason": "AC was off"},
                     format="json")
    assert r.status_code == 200, r.content
    payment = Payment.objects.get(pk=p["id"])
    assert payment.refunded_amount == Decimal("50.00") and payment.status == "partially_refunded"
    assert Decimal(r.data["refund"]["payments"][0]["refundable"]) == Decimal("68.00")
    assert "refund of INR 50.00" in r.data["messages"][-1]["body"]
    # a receptionist (no payments.refund) cannot
    rec = client_for(paid["reception_a1"])
    assert rec.get(f"{URL}{t['id']}/").data["refund"] is None
    assert rec.post(f"{URL}{t['id']}/refund/", {"payment": p["id"], "amount": "1"}, format="json").status_code == 403


def test_desk_payments_are_not_refunded_from_a_ticket(shop):
    c = client_for(shop["customer"])
    b = book(c, [shop["seats"]["A02"]], tomorrow_at(15)).data
    staff = client_for(shop["reception_a1"])
    r = staff.post("/api/v1/payments/offline/", {"kind": "booking", "id": b["id"], "method": "cash"}, format="json")
    assert r.status_code in (200, 201), r.content
    t = open_customer_ticket(shop, b["id"]).data
    assert client_for(shop["manager_a1"]).get(f"{URL}{t['id']}/").data["refund"]["payments"] == []


def test_a_venue_raises_a_ticket_with_the_platform(world, committed):
    admin = client_for(world["org_admin_a"])
    r = committed(admin.post, URL, {"kind": "platform", "organization": str(world["org_a"].id), "subject": "Invoice question",
                         "category": "billing", "body": "Our November statement looks too high."}, format="multipart")
    assert r.status_code == 201, r.content
    t = r.data
    assert t["role"] == "requester" and t["kind"] == "platform"
    # super admins handle it and are notified
    root = client_for(world["superuser"])
    assert root.get(f"{URL}{t['id']}/").data["role"] == "handler"
    assert Notification.objects.filter(user=world["superuser"], code="ticket_opened").exists()
    committed(root.post, f"{URL}{t['id']}/messages/", {"body": "Checking it now."}, format="multipart")
    assert Notification.objects.filter(user=world["org_admin_a"], code="ticket_reply").exists()
    # branch staff can't raise or read platform tickets; another organization can't either
    m = client_for(world["manager_a1"])
    assert m.post(URL, {"kind": "platform", "organization": str(world["org_a"].id), "subject": "x", "body": "y"},
                  format="multipart").status_code == 403
    assert m.get(f"{URL}{t['id']}/").status_code == 404
