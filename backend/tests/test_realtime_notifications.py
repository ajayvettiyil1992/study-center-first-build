"""Milestone 8: real-time seat status and notifications (WF9)."""

from datetime import timedelta

import pytest
from asgiref.sync import async_to_sync
from channels.testing import WebsocketCommunicator
from django.core import mail
from django.test import override_settings
from django.utils import timezone

from apps.availability import services as availability
from apps.bookings.models import Booking
from apps.notifications import handlers
from apps.notifications.models import Notification, NotificationTemplate

from .conftest import client_for
from .test_bookings import book, tomorrow_at
from .test_payments import pay

pytestmark = pytest.mark.django_db


def test_wf9_paid_booking_sends_in_app_and_email(shop, django_capture_on_commit_callbacks):
    c = client_for(shop["customer"])
    with django_capture_on_commit_callbacks(execute=True):
        b = book(c, [shop["seats"]["A01"]], tomorrow_at(10)).data
    with django_capture_on_commit_callbacks(execute=True):
        pay(c, b["id"])
    codes = sorted(Notification.objects.filter(user=shop["customer"]).values_list("code", "channel"))
    assert codes == [("booking_confirmed", "email"), ("booking_confirmed", "in_app"),
                     ("payment_received", "email"), ("payment_received", "in_app")]
    assert all(n.status == "sent" for n in Notification.objects.all())
    subjects = sorted(m.subject for m in mail.outbox)
    assert subjects[0].startswith(f"Booking {b['reference']} confirmed") and "Payment received" in subjects[1]
    assert "A01" in mail.outbox[0].body or "A01" in mail.outbox[1].body

    r = c.get("/api/v1/my/notifications/unread-count/")
    assert r.data["unread"] == 2
    first = c.get("/api/v1/my/notifications/").data["results"][0]
    assert c.post(f"/api/v1/my/notifications/{first['id']}/read/").data["read_at"]
    assert c.post("/api/v1/my/notifications/read-all/").data["marked"] == 1
    # Delivery logs are visible to the branch manager (settings.manage), not to the customer.
    logs = client_for(shop["manager_a1"]).get("/api/v1/notification-logs/").data["results"]
    assert {x["code"] for x in logs} == {"booking_confirmed", "payment_received"}
    assert client_for(shop["customer"]).get("/api/v1/notification-logs/").data["count"] == 0


def test_no_notification_when_the_transaction_rolls_back(shop, django_capture_on_commit_callbacks):
    from django.db import transaction

    from apps.bookings import services
    with django_capture_on_commit_callbacks(execute=True), pytest.raises(RuntimeError):
        with transaction.atomic():
            b = Booking.objects.get(pk=book(client_for(shop["customer"]), [shop["seats"]["A01"]],
                                            tomorrow_at(10)).data["id"])
            services.confirm_booking(b)
            raise RuntimeError("boom")
    assert not Notification.objects.filter(code="booking_confirmed").exists()


def test_organization_template_overrides_platform_default(shop, django_capture_on_commit_callbacks):
    admin = client_for(shop["org_admin_a"])
    r = admin.post("/api/v1/notification-templates/", {
        "organization": str(shop["org_a"].id), "code": "booking_confirmed", "channel": "email",
        "subject": "See you at {{ branch }}!", "body": "Seat {{ seats }} is yours, {{ user.full_name }}."},
        format="json")
    assert r.status_code == 201, r.content
    bad = admin.patch(f"/api/v1/notification-templates/{r.data['id']}/", {"body": "{% if %}"}, format="json")
    assert bad.status_code == 400
    system = NotificationTemplate.objects.get(organization=None, code="booking_confirmed", channel="email")
    assert admin.patch(f"/api/v1/notification-templates/{system.id}/", {"subject": "x"},
                       format="json").status_code == 403
    from apps.pricing.models import PromoCode
    PromoCode.objects.create(organization=shop["org_a"], code="FREE", discount_type="percent", value=100)
    with django_capture_on_commit_callbacks(execute=True):
        book(client_for(shop["customer"]), [shop["seats"]["A01"]], tomorrow_at(10), promo_code="FREE")
    assert [m.subject for m in mail.outbox] == ["See you at A Branch 1!"]


@override_settings(NOTIFICATION_CHANNELS=["in_app", "email", "whatsapp"])
def test_whatsapp_without_provider_is_recorded_as_skipped(shop, django_capture_on_commit_callbacks):
    NotificationTemplate.objects.create(code="booking_confirmed", channel="whatsapp", subject="Booked",
                                        body="Booking {{ reference }} confirmed")
    from apps.pricing.models import PromoCode
    PromoCode.objects.create(organization=shop["org_a"], code="FREE", discount_type="percent", value=100)
    with django_capture_on_commit_callbacks(execute=True):
        book(client_for(shop["customer"]), [shop["seats"]["A01"]], tomorrow_at(10), promo_code="FREE")
    wa = Notification.objects.get(channel="whatsapp")
    assert wa.status == "skipped" and "No WhatsApp provider" in wa.logs.get().error


def test_reminders_are_sent_once(shop, django_capture_on_commit_callbacks):
    from apps.bookings import services
    b = Booking.objects.get(pk=book(client_for(shop["customer"]), [shop["seats"]["A01"]], tomorrow_at(10)).data["id"])
    services.confirm_booking(b)
    Booking.objects.filter(pk=b.pk).update(starts_at=timezone.now() + timedelta(minutes=30))
    with django_capture_on_commit_callbacks(execute=True):
        assert handlers.send_reminders()["bookings"] == 1
        assert handlers.send_reminders()["bookings"] == 0
    assert Notification.objects.filter(code="booking_reminder").count() == 2  # in-app + email


@pytest.mark.django_db(transaction=True, serialized_rollback=True)
def test_websocket_receives_seat_status_after_a_claim(world):
    from config.asgi import application

    room = world["room_a1"]
    seat = world["seat_a1"]

    async def scenario():
        from channels.db import database_sync_to_async

        ws = WebsocketCommunicator(application, f"/ws/rooms/{room.id}/availability/",
                                   headers=[(b"host", b"localhost"), (b"origin", b"http://localhost")])
        connected, _ = await ws.connect()
        assert connected
        assert (await ws.receive_json_from())["type"] == "hello"
        start = tomorrow_at(10)
        await database_sync_to_async(availability.claim)(
            [availability.ClaimRequest(seat, start, start + timedelta(hours=1))], "booking")
        msg = await ws.receive_json_from(timeout=3)
        assert msg["type"] == "seat.status" and msg["room"] == str(room.id)
        await ws.send_json_to({"type": "ping"})
        assert (await ws.receive_json_from())["type"] == "pong"
        await ws.disconnect()

        # Rooms in non-public branches are refused for anonymous clients.
        from apps.branches.models import Branch
        await database_sync_to_async(Branch.objects.filter(pk=room.branch_id).update)(is_public=False)
        ws2 = WebsocketCommunicator(application, f"/ws/rooms/{room.id}/availability/",
                                    headers=[(b"host", b"localhost"), (b"origin", b"http://localhost")])
        connected, code = await ws2.connect()
        assert not connected

    async_to_sync(scenario)()
