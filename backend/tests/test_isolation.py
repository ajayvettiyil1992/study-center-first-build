"""Organization- and branch-level isolation across every Milestone 1 endpoint."""

import pytest

from apps.branches.models import Branch
from apps.spaces.models import Floor, Room, Seat

from .conftest import client_for

pytestmark = pytest.mark.django_db

LIST_ENDPOINTS = ["branches", "floors", "rooms", "seats", "staff-assignments", "audit-logs"]


def ids(resp):
    assert resp.status_code == 200, resp.content
    return {row["id"] for row in resp.data["results"]}


@pytest.mark.parametrize("endpoint", ["branches", "floors", "rooms", "seats"])
def test_org_admin_sees_only_own_org(world, endpoint):
    c = client_for(world["org_admin_a"])
    got = ids(c.get(f"/api/v1/{endpoint}/"))
    key = {"branches": "branch", "floors": "floor", "rooms": "room", "seats": "seat"}[endpoint]
    assert got == {str(world[f"{key}_a1"].id), str(world[f"{key}_a2"].id)}


@pytest.mark.parametrize("endpoint", ["branches", "floors", "rooms", "seats"])
def test_branch_manager_sees_only_assigned_branch(world, endpoint):
    c = client_for(world["manager_a1"])
    key = {"branches": "branch", "floors": "floor", "rooms": "room", "seats": "seat"}[endpoint]
    assert ids(c.get(f"/api/v1/{endpoint}/")) == {str(world[f"{key}_a1"].id)}


@pytest.mark.parametrize("endpoint", ["branches", "floors", "rooms", "seats"])
def test_superuser_sees_everything(world, endpoint):
    assert len(ids(client_for(world["superuser"]).get(f"/api/v1/{endpoint}/"))) == 4


@pytest.mark.parametrize("endpoint", LIST_ENDPOINTS + ["organizations"])
def test_customer_sees_nothing(world, endpoint):
    assert ids(client_for(world["customer"]).get(f"/api/v1/{endpoint}/")) == set()


def test_other_tenant_objects_are_404(world):
    c = client_for(world["org_admin_a"])
    for path in (f"branches/{world['branch_b1'].id}", f"rooms/{world['room_b1'].id}",
                 f"seats/{world['seat_b1'].id}", f"organizations/{world['org_b'].id}"):
        assert c.get(f"/api/v1/{path}/").status_code == 404
        assert c.patch(f"/api/v1/{path}/", {"name": "hijack"}).status_code == 404
        assert c.delete(f"/api/v1/{path}/").status_code == 404


def test_manager_cannot_touch_sibling_branch(world):
    c = client_for(world["manager_a1"])
    assert c.patch(f"/api/v1/rooms/{world['room_a2'].id}/", {"name": "x"}).status_code == 404
    # Creating a floor in a sibling branch: FK is outside scope → validation error, nothing created.
    r = c.post("/api/v1/floors/", {"branch": str(world["branch_a2"].id), "name": "Roof", "level": 5})
    assert r.status_code == 400 and "branch" in r.data["error"]["fields"]
    assert not Floor.objects.filter(level=5).exists()


def test_cannot_create_room_on_other_tenant_floor(world):
    r = client_for(world["org_admin_a"]).post("/api/v1/rooms/", {
        "floor": str(world["floor_b1"].id), "name": "Sneaky", "number": "999", "length": "5", "width": "5",
    })
    assert r.status_code == 400
    assert not Room.objects.filter(number="999").exists()


def test_cannot_create_seat_with_other_tenant_room(world):
    r = client_for(world["manager_a1"]).post("/api/v1/seats/", {
        "room": str(world["room_b1"].id), "category": str(world["category"].id), "seat_number": "Z9",
    })
    assert r.status_code == 400
    assert not Seat.objects.filter(seat_number="Z9").exists()


def test_branch_manager_cannot_create_or_delete_branches(world):
    c = client_for(world["manager_a1"])
    r = c.post("/api/v1/branches/", {"organization": str(world["org_a"].id), "name": "New"})
    assert r.status_code == 403
    assert c.delete(f"/api/v1/branches/{world['branch_a1'].id}/").status_code == 403
    # but may edit their own branch
    assert c.patch(f"/api/v1/branches/{world['branch_a1'].id}/", {"description": "Quiet"}).status_code == 200


def test_receptionist_can_view_but_not_manage_spaces(world):
    c = client_for(world["reception_a1"])
    assert ids(c.get("/api/v1/rooms/")) == {str(world["room_a1"].id)}
    assert c.patch(f"/api/v1/rooms/{world['room_a1'].id}/", {"name": "x"}).status_code == 403
    r = c.post("/api/v1/floors/", {"branch": str(world["branch_a1"].id), "name": "F1", "level": 1})
    assert r.status_code in (400, 403)
    assert not Floor.objects.filter(level=1).exists()


def test_customer_cannot_create(world):
    c = client_for(world["customer"])
    r = c.post("/api/v1/floors/", {"branch": str(world["branch_a1"].id), "name": "F1", "level": 1})
    assert r.status_code in (400, 403)
    assert c.post("/api/v1/organizations/", {"name": "Mine"}).status_code == 403


def test_only_superuser_creates_organizations(world):
    assert client_for(world["org_admin_a"]).post("/api/v1/organizations/", {"name": "X"}).status_code == 403
    r = client_for(world["superuser"]).post("/api/v1/organizations/", {"name": "Brand New Org"})
    assert r.status_code == 201 and r.data["slug"] == "brand-new-org"


def test_org_admin_creates_branch_in_own_org_only(world):
    c = client_for(world["org_admin_a"])
    ok = c.post("/api/v1/branches/", {"organization": str(world["org_a"].id), "name": "Central"})
    assert ok.status_code == 201
    bad = c.post("/api/v1/branches/", {"organization": str(world["org_b"].id), "name": "Central"})
    assert bad.status_code == 400
    assert Branch.objects.filter(name="Central").count() == 1


def test_staff_assignment_scoping(world):
    from apps.accounts.models import StaffAssignment

    from .conftest import make_user

    newbie = make_user("newbie@example.test")
    admin = client_for(world["org_admin_a"])
    ok = admin.post("/api/v1/staff-assignments/", {
        "user_email": "newbie@example.test", "organization": str(world["org_a"].id),
        "branch": str(world["branch_a2"].id), "role": "receptionist",
    })
    assert ok.status_code == 201, ok.content
    # branch-scoped role without branch
    assert admin.post("/api/v1/staff-assignments/", {
        "user_email": "newbie@example.test", "organization": str(world["org_a"].id), "role": "branch_manager",
    }).status_code == 400
    # cross-tenant grant
    assert admin.post("/api/v1/staff-assignments/", {
        "user_email": "newbie@example.test", "organization": str(world["org_b"].id),
        "branch": str(world["branch_b1"].id), "role": "receptionist",
    }).status_code == 400
    # manager can view, not grant
    mgr = client_for(world["manager_a1"])
    assert mgr.post("/api/v1/staff-assignments/", {
        "user_email": "newbie@example.test", "organization": str(world["org_a"].id),
        "branch": str(world["branch_a1"].id), "role": "receptionist",
    }).status_code in (400, 403)
    assert StaffAssignment.objects.filter(user=newbie).count() == 1

    # newly granted receptionist now sees only branch a2
    assert ids(client_for(newbie).get("/api/v1/rooms/")) == {str(world["room_a2"].id)}
