import pytest

from apps.audit.models import AuditLog
from apps.spaces.models import Floor, Room, Seat, SeatCategory
from apps.spaces.numbering import NumberingPattern, generate_grid, row_letters

from .conftest import client_for

pytestmark = pytest.mark.django_db


# ── numbering (pure) ──────────────────────────────────────────────────────
@pytest.mark.parametrize("i,label", [(0, "A"), (25, "Z"), (26, "AA"), (27, "AB"), (701, "ZZ"), (702, "AAA")])
def test_row_letters(i, label):
    assert row_letters(i) == label


def test_numbering_schemes():
    assert [x[2] for x in generate_grid(2, 3, NumberingPattern("row_letter"))] == [
        "A01", "A02", "A03", "B01", "B02", "B03"]
    assert [x[2] for x in generate_grid(2, 2, NumberingPattern("sequential", padding=3))] == [
        "001", "002", "003", "004"]
    assert [x[2] for x in generate_grid(1, 2, NumberingPattern("row_number", prefix="P"))] == ["P1-01", "P1-02"]
    assert generate_grid(1, 1, NumberingPattern("row_letter", start_row=1))[0][2] == "B01"


# ── workflow 1: study center setup via API ────────────────────────────────
def test_full_setup_workflow(world):
    c = client_for(world["org_admin_a"])
    br = c.post("/api/v1/branches/", {"organization": str(world["org_a"].id), "name": "Lake View",
                                      "city": "Pune", "status": "active"})
    assert br.status_code == 201, br.content
    fl = c.post("/api/v1/floors/", {"branch": br.data["id"], "name": "First", "level": 1})
    assert fl.status_code == 201, fl.content
    rm = c.post("/api/v1/rooms/", {"floor": fl.data["id"], "name": "Silent Hall", "number": "1A",
                                   "length": "12.5", "width": "8", "unit": "m", "capacity": 40})
    assert rm.status_code == 201, rm.content
    assert rm.data["branch"] == br.data["id"]  # denormalised from floor
    st = c.post("/api/v1/seats/", {"room": rm.data["id"], "category": str(world["category"].id),
                                   "seat_number": "A01", "has_power_socket": True})
    assert st.status_code == 201, st.content
    assert st.data["floor"] == fl.data["id"]

    hours = c.put(f"/api/v1/branches/{br.data['id']}/operating-hours/", [
        {"weekday": 0, "opens_at": "06:00", "closes_at": "22:00"},
        {"weekday": 6, "is_closed": True},
    ], format="json")
    assert hours.status_code == 200, hours.content
    assert len(hours.data) == 2

    detail = c.get(f"/api/v1/branches/{br.data['id']}/")
    assert detail.data["floor_count"] == 1 and detail.data["room_count"] == 1


def test_duplicate_seat_number_rejected_and_reusable_after_soft_delete(world):
    c = client_for(world["manager_a1"])
    room = world["room_a1"]
    payload = {"room": str(room.id), "category": str(world["category"].id), "seat_number": "A01"}
    dup = c.post("/api/v1/seats/", payload)
    assert dup.status_code == 400 and "seat_number" in dup.data["error"]["fields"]

    assert c.delete(f"/api/v1/seats/{world['seat_a1'].id}/").status_code == 204
    assert Seat.all_objects.get(pk=world["seat_a1"].pk).deleted_at is not None
    assert c.post("/api/v1/seats/", payload).status_code == 201


def test_duplicate_room_number_and_floor_level(world):
    c = client_for(world["manager_a1"])
    r = c.post("/api/v1/rooms/", {"floor": str(world["floor_a1"].id), "name": "Dup", "number": "101",
                                  "length": "5", "width": "5"})
    assert r.status_code == 400 and "number" in r.data["error"]["fields"]
    f = c.post("/api/v1/floors/", {"branch": str(world["branch_a1"].id), "name": "Dup", "level": 0})
    assert f.status_code == 400 and "level" in f.data["error"]["fields"]


def test_room_validation(world):
    c = client_for(world["manager_a1"])
    r = c.post("/api/v1/rooms/", {"floor": str(world["floor_a1"].id), "name": "Bad", "number": "X",
                                  "length": "0", "width": "5"})
    assert r.status_code == 400 and "length" in r.data["error"]["fields"]


def test_parent_is_immutable(world):
    c = client_for(world["org_admin_a"])
    r = c.patch(f"/api/v1/rooms/{world['room_a1'].id}/", {"floor": str(world["floor_a2"].id)})
    assert r.status_code == 400 and "floor" in r.data["error"]["fields"]


def test_soft_delete_cascades_from_floor(world):
    c = client_for(world["manager_a1"])
    assert c.delete(f"/api/v1/floors/{world['floor_a1'].id}/").status_code == 204
    assert not Room.objects.filter(pk=world["room_a1"].pk).exists()
    assert not Seat.objects.filter(pk=world["seat_a1"].pk).exists()
    assert Room.all_objects.filter(pk=world["room_a1"].pk).exists()  # retained for history
    assert Floor.objects.filter(pk=world["floor_a2"].pk).exists()


def test_bulk_generate_seats(world):
    c = client_for(world["manager_a1"])
    room = world["room_a1"]
    body = {"room": str(room.id), "category": str(world["category"].id), "rows": 3, "columns": 4,
            "scheme": "row_letter", "start_row": 1, "origin_x": "100", "origin_y": "100",
            "seat_width": "60", "seat_height": "50", "spacing_x": "20", "spacing_y": "40"}
    r = c.post("/api/v1/seats/bulk-generate/", body)
    assert r.status_code == 201, r.content
    assert len(r.data) == 12
    by_no = {s["seat_number"]: s for s in r.data}
    assert set(by_no) >= {"B01", "B04", "D04"}
    assert float(by_no["B02"]["x"]) == 180.0 and float(by_no["C01"]["y"]) == 190.0
    assert by_no["B01"]["layout_key"] == "seat-b01"

    again = c.post("/api/v1/seats/bulk-generate/", body)
    assert again.status_code == 409
    assert Seat.objects.filter(room=room).count() == 13  # 12 + the original A01, nothing partial

    assert AuditLog.objects.filter(action="bulk_generate_seats", entity_id=str(room.id)).count() == 1


def test_bulk_generate_out_of_scope_room_is_404(world):
    r = client_for(world["manager_a1"]).post("/api/v1/seats/bulk-generate/", {
        "room": str(world["room_b1"].id), "category": str(world["category"].id), "rows": 1, "columns": 1})
    assert r.status_code == 404


def test_seat_category_catalog(world):
    admin = client_for(world["org_admin_a"])
    listed = admin.get("/api/v1/seat-categories/?page_size=100")
    codes = {row["code"] for row in listed.data["results"]}
    assert {"standard", "premium", "examination"} <= codes
    created = admin.post("/api/v1/seat-categories/", {"organization": str(world["org_a"].id), "code": "silent",
                                                      "name": "Silent zone", "color": "#123abc"})
    assert created.status_code == 201
    # system categories are read-only for non-superusers
    sysc = SeatCategory.objects.get(organization=None, code="standard")
    assert admin.patch(f"/api/v1/seat-categories/{sysc.id}/", {"name": "Hacked"}).status_code == 403
    # org B admin cannot see org A's custom category
    from .conftest import assign, make_user

    admin_b = make_user("orgadmin.b@example.test")
    assign(admin_b, world["org_b"], "org_admin")
    codes_b = {row["code"] for row in client_for(admin_b).get("/api/v1/seat-categories/?page_size=100").data["results"]}
    assert "silent" not in codes_b
    # in-use category cannot be deleted
    assert client_for(world["superuser"]).delete(f"/api/v1/seat-categories/{sysc.id}/").status_code == 409


def test_mutations_are_audited(world):
    c = client_for(world["manager_a1"])
    c.patch(f"/api/v1/rooms/{world['room_a1'].id}/", {"capacity": 55})
    log = AuditLog.objects.filter(action="update", entity_id=str(world["room_a1"].id)).get()
    assert log.changes["capacity"] == {"from": 0, "to": 55}
    assert log.actor == world["manager_a1"] and log.branch_id == world["branch_a1"].id

    visible = client_for(world["manager_a1"]).get("/api/v1/audit-logs/")
    assert any(row["id"] == str(log.id) for row in visible.data["results"])
    assert client_for(world["reception_a1"]).get("/api/v1/audit-logs/").data["results"] == []


def test_pagination_and_search(world):
    c = client_for(world["superuser"])
    r = c.get("/api/v1/rooms/?page_size=2")
    assert r.data["count"] == 4 and len(r.data["results"]) == 2 and r.data["next"]
    from apps.branches.models import Branch

    Branch.objects.filter(pk=world["branch_a1"].pk).update(city="Nashik")
    s = c.get("/api/v1/branches/?search=nashik")
    assert [b["name"] for b in s.data["results"]] == ["A Branch 1"]
    o = c.get("/api/v1/rooms/?ordering=-number&page_size=100")
    assert o.status_code == 200
