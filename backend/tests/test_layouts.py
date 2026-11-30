"""Milestone 2: layout documents, draft/publish/versioning, seat sync, templates (WF2 2D part, WF3)."""

import copy

import pytest

from apps.layouts import hooks
from apps.layouts.document import validate_structure
from apps.layouts.models import Layout, LayoutObject, LayoutVersion, SeatingTemplate
from apps.spaces.models import Seat

from .conftest import assign, client_for, make_user

pytestmark = pytest.mark.django_db


def seat(obj_id, number, x=100, y=100, **props):
    return {"id": obj_id, "type": "seat", "seatNumber": number, "x": x, "y": y, "width": 60, "height": 60,
            "rotation": 0, "properties": {"category": "standard", **props}}


def doc(*objects, width=1000, height=800):
    return {"layout_version": 1, "unit": "cm", "room": {"width": width, "height": height}, "grid": {"size": 10},
            "objects": list(objects)}


def url(room, suffix=""):
    return f"/api/v1/layouts/{room.id}/{suffix}"


def load(c, room):
    r = c.get(url(room))
    assert r.status_code == 200, r.content
    return r.data


def save(c, room, document, revision):
    return c.put(url(room, "draft/"), {"document": document, "base_revision": revision}, format="json")


# ── document validation (pure) ───────────────────────────────────────────
def test_structure_validation_catches_schema_and_duplicates():
    assert validate_structure(doc(seat("s1", "A01"))).valid
    bad = validate_structure({"layout_version": 1, "unit": "cm", "room": {"width": 1000, "height": 800},
                              "objects": [{"id": "x", "type": "spaceship", "x": 0, "y": 0, "width": 1,
                                           "height": 1, "rotation": 0}]})
    assert not bad.valid and bad.errors[0].code == "schema"
    missing_number = copy.deepcopy(seat("s1", "A01"))
    del missing_number["seatNumber"]
    assert not validate_structure(doc(missing_number)).valid
    dup = validate_structure(doc(seat("s1", "A01"), seat("s2", "a01", x=300)))
    assert [e.code for e in dup.errors] == ["duplicate_seat_number"]
    assert set(dup.errors[0].object_ids) == {"s1", "s2"}
    ids = validate_structure(doc(seat("s1", "A01"), seat("s1", "A02", x=300)))
    assert "duplicate_id" in [e.code for e in ids.errors]
    extra = doc(seat("s1", "A01"))
    extra["hacker"] = True
    assert not validate_structure(extra).valid


# ── WF2: design → save → publish → seats ─────────────────────────────────
def test_first_open_is_computed_and_imports_existing_seats(world):
    c = client_for(world["manager_a1"])
    data = load(c, world["room_a1"])
    assert data["draft"]["revision"] == 0 and data["published"] is None
    assert not Layout.objects.filter(room=world["room_a1"]).exists()  # opening does not lock the room
    [obj] = data["draft"]["document"]["objects"]
    assert obj["seatNumber"] == "A01" and obj["type"] == "seat"
    world["seat_a1"].refresh_from_db()
    assert world["seat_a1"].layout_key == obj["id"]
    assert data["draft"]["document"]["room"] == {"width": 1000.0, "height": 800.0}  # 10 m × 8 m


def test_save_publish_syncs_seats_and_versions(world):
    c = client_for(world["manager_a1"])
    room = world["room_a1"]
    existing_key = load(c, room)["draft"]["document"]["objects"][0]["id"]
    document = doc(
        seat(existing_key, "A01", x=50, y=50, hasPowerSocket=True),
        seat("seat-new", "A02", x=150, y=50, category="premium"),
        {"id": "desk-1", "type": "desk", "x": 400, "y": 400, "width": 120, "height": 60, "rotation": 90},
        {"id": "wall-n", "type": "wall", "x": 0, "y": 0, "width": 1000, "height": 15, "rotation": 0},
        {"id": "door-1", "type": "door", "x": 800, "y": 790, "width": 90, "height": 10, "rotation": 0,
         "properties": {"swing": "left"}},
        width=1200, height=900,
    )
    saved = save(c, room, document, 0)
    assert saved.status_code == 200, saved.content
    assert saved.data["draft"]["revision"] == 2 and saved.data["has_unpublished_changes"]

    pub = c.post(url(room, "publish/"), {"notes": "First design"}, format="json")
    assert pub.status_code == 201, pub.content
    assert pub.data["summary"] == {"created": 1, "updated": 1, "removed": 0, "renumbered": 0}
    assert pub.data["version"]["version_number"] == 1
    assert pub.data["layout"]["has_unpublished_changes"] is False

    seats = {s.seat_number: s for s in Seat.objects.filter(room=room)}
    assert set(seats) == {"A01", "A02"}
    assert seats["A01"].pk == world["seat_a1"].pk  # identity preserved
    assert seats["A01"].has_power_socket and float(seats["A01"].x) == 50
    assert seats["A02"].category.code == "premium" and seats["A02"].tier == "premium"
    assert seats["A02"].layout_key == "seat-new"
    room.refresh_from_db()
    assert (float(room.length), float(room.width)) == (12.0, 9.0)  # room resized from the drawing (m)

    version = LayoutVersion.objects.get(layout__room=room)
    assert version.seat_count == 2 and version.object_count == 5
    linked = LayoutObject.objects.get(version=version, object_id="seat-new")
    assert linked.seat_id == seats["A02"].pk and linked.object_type == "seat"


def test_publish_renumber_swap_remove_and_history(world):
    c = client_for(world["manager_a1"])
    room = world["room_a1"]
    key = load(c, room)["draft"]["document"]["objects"][0]["id"]
    r = save(c, room, doc(seat(key, "A01"), seat("s2", "A02", x=200), seat("s3", "A03", x=300)), 0)
    c.post(url(room, "publish/"), {}, format="json")
    ids = {s.layout_key: s.pk for s in Seat.objects.filter(room=room)}

    # swap A01/A02 numbers and remove A03 in one publish
    r = save(c, room, doc(seat(key, "A02"), seat("s2", "A01", x=200)), r.data["draft"]["revision"])
    assert r.status_code == 200
    pub = c.post(url(room, "publish/"), {"notes": "swap"}, format="json")
    assert pub.status_code == 201, pub.content
    assert pub.data["summary"]["renumbered"] == 2 and pub.data["summary"]["removed"] == 1
    now = {s.layout_key: s for s in Seat.objects.filter(room=room)}
    assert now[key].seat_number == "A02" and now[key].pk == ids[key]
    assert now["s2"].seat_number == "A01"
    assert "s3" not in now and Seat.all_objects.get(pk=ids["s3"]).deleted_at is not None

    versions = c.get(url(room, "versions/")).data
    assert [v["version_number"] for v in versions] == [2, 1]
    v1 = c.get(url(room, "versions/1/")).data
    assert len(v1["document"]["objects"]) == 3  # immutable history

    restored = c.post(url(room, "versions/1/restore/"), {"base_revision": r.data["draft"]["revision"]}, format="json")
    assert restored.status_code == 200
    assert len(restored.data["draft"]["document"]["objects"]) == 3
    assert restored.data["has_unpublished_changes"] is True


def test_stale_revision_is_rejected(world):
    c = client_for(world["manager_a1"])
    room = world["room_a1"]
    r = save(c, room, doc(seat("s1", "A01")), 0)
    rev = r.data["draft"]["revision"]
    assert save(c, room, doc(seat("s1", "B01")), rev).status_code == 200
    stale = save(c, room, doc(seat("s1", "C01")), rev)
    assert stale.status_code == 409 and stale.data["error"]["code"] == "revision_conflict"
    # a computed draft (revision 0) cannot overwrite a room that already has published history
    c.post(url(room, "publish/"), {}, format="json")
    assert save(c, room, doc(), 0).status_code == 409


def test_draft_rejects_duplicates_and_publish_rejects_semantics(world):
    c = client_for(world["manager_a1"])
    room = world["room_a1"]
    dup = save(c, room, doc(seat("s1", "A01"), seat("s2", "A01", x=300)), 0)
    assert dup.status_code == 400 and dup.data["error"]["code"] == "invalid_layout"
    assert dup.data["error"]["report"]["errors"][0]["code"] == "duplicate_seat_number"

    r = save(c, room, doc(seat("s1", "A01", x=5000), seat("s2", "A02", category="nope")), 0)
    assert r.status_code == 200  # structurally fine as a draft
    report = c.post(url(room, "validate/"), {}, format="json").data
    assert {e["code"] for e in report["errors"]} == {"outside_room", "unknown_category"}
    pub = c.post(url(room, "publish/"), {}, format="json")
    assert pub.status_code == 400
    assert Seat.objects.get(pk=world["seat_a1"].pk)  # nothing changed
    assert not LayoutVersion.objects.filter(layout__room=room).exists()


def test_seat_removal_guard_blocks_publish(world):
    c = client_for(world["manager_a1"])
    room = world["room_a1"]
    r = save(c, room, doc(seat("s1", "A01"), seat("s2", "A02", x=300)), 0)
    c.post(url(room, "publish/"), {}, format="json")

    def guard(seats):
        return [f"{s.seat_number} has future bookings" for s in seats if s.seat_number == "A02"]

    hooks.register_seat_removal_guard(guard)
    try:
        save(c, room, doc(seat("s1", "A01")), r.data["draft"]["revision"])
        pub = c.post(url(room, "publish/"), {}, format="json")
        assert pub.status_code == 409 and "A02 has future bookings" in pub.data["error"]["message"]
        assert Seat.objects.filter(room=room, seat_number="A02").exists()
    finally:
        hooks._seat_removal_guards.remove(guard)


def test_designed_room_seats_are_owned_by_designer(world):
    c = client_for(world["manager_a1"])
    room = world["room_a1"]
    save(c, room, load(c, room)["draft"]["document"], 0)
    cat = str(world["category"].id)
    assert c.post("/api/v1/seats/", {"room": str(room.id), "category": cat, "seat_number": "Z1"}).status_code == 409
    assert c.post("/api/v1/seats/bulk-generate/", {"room": str(room.id), "category": cat, "rows": 1,
                                                   "columns": 1}).status_code == 409
    assert c.delete(f"/api/v1/seats/{world['seat_a1'].id}/").status_code == 409
    moved = c.patch(f"/api/v1/seats/{world['seat_a1'].id}/", {"x": "999"})
    assert moved.status_code == 400 and "x" in moved.data["error"]["fields"]
    ok = c.patch(f"/api/v1/seats/{world['seat_a1'].id}/", {"maintenance_status": "under_maintenance"})
    assert ok.status_code == 200  # operational fields remain editable


def test_layout_permissions_and_isolation(world):
    room = world["room_a1"]
    assert client_for(world["org_admin_a"]).get(url(world["room_b1"])).status_code == 404
    assert client_for(world["manager_a1"]).get(url(world["room_a2"])).status_code == 404
    rec = client_for(world["reception_a1"])
    assert rec.get(url(room)).status_code == 200  # can view
    assert save(rec, room, doc(), 0).status_code == 403
    assert rec.post(url(room, "publish/"), {}, format="json").status_code == 403
    assert client_for(world["customer"]).get(url(room)).status_code == 404


def test_public_layout_only_after_publish(api, world):
    room = world["room_a1"]
    assert api.get(f"/api/v1/public/room-layouts/{room.id}/").status_code == 404
    c = client_for(world["manager_a1"])
    rev = save(c, room, doc(seat("s1", "A01")), 0).data["draft"]["revision"]
    c.post(url(room, "publish/"), {}, format="json")
    changed = save(c, room, doc(seat("s1", "A01"), seat("s2", "A02", x=300)), rev)  # unpublished draft change
    assert changed.status_code == 200
    r = api.get(f"/api/v1/public/room-layouts/{room.id}/")
    assert r.status_code == 200 and len(r.data["document"]["objects"]) == 1  # customers see published only


# ── WF3: templates ───────────────────────────────────────────────────────
def test_system_templates_seeded_valid_and_read_only(world):
    c = client_for(world["org_admin_a"])
    rows = c.get("/api/v1/seating-templates/?page_size=100").data["results"]
    system = [t for t in rows if t["is_system"]]
    assert {t["arrangement_type"] for t in system} == {
        "standard_rows", "exam_hall", "group_study", "u_shape", "classroom", "premium_cubicles", "conference",
        "custom"}
    exam = next(t for t in system if t["arrangement_type"] == "exam_hall")
    assert exam["current"]["seat_count"] == 80
    assert c.patch(f"/api/v1/seating-templates/{exam['id']}/", {"name": "Mine"}).status_code == 403
    assert c.delete(f"/api/v1/seating-templates/{exam['id']}/").status_code == 403


def test_save_as_template_and_reuse_in_another_room(world):
    c = client_for(world["org_admin_a"])
    src, dst = world["room_a1"], world["room_a2"]
    save(c, src, doc(seat("s1", "A01"), seat("s2", "A02", x=300)), 0)
    t = c.post(url(src, "save-as-template/"), {"name": "Hall layout", "arrangement_type": "standard_rows"},
               format="json")
    assert t.status_code == 201, t.content
    assert t.data["current"]["seat_count"] == 2 and str(t.data["organization"]) == str(world["org_a"].id)

    applied = c.post(url(dst, "apply-template/"), {"template": t.data["id"], "base_revision": 0}, format="json")
    assert applied.status_code == 200, applied.content
    assert applied.data["draft"]["source_template"]["name"] == "Hall layout"
    pub = c.post(url(dst, "publish/"), {}, format="json")
    assert pub.status_code == 201
    assert set(Seat.objects.filter(room=dst).values_list("seat_number", flat=True)) == {"A01", "A02"}
    assert pub.data["version"]["source_template"]["version_number"] == 1


def test_editing_template_does_not_change_published_rooms(world):
    c = client_for(world["org_admin_a"])
    room = world["room_a2"]
    t = c.post("/api/v1/seating-templates/", {
        "organization": str(world["org_a"].id), "name": "Rows", "arrangement_type": "standard_rows",
        "document": doc(seat("s1", "A01")),
    }, format="json")
    assert t.status_code == 201, t.content
    c.post(url(room, "apply-template/"), {"template": t.data["id"], "base_revision": 0}, format="json")
    c.post(url(room, "publish/"), {}, format="json")

    v2 = c.post(f"/api/v1/seating-templates/{t.data['id']}/versions/",
                {"document": doc(seat("s1", "A01"), seat("s2", "A02", x=300)), "notes": "add seat"}, format="json")
    assert v2.status_code == 201 and v2.data["version_number"] == 2
    assert Seat.objects.filter(room=room).count() == 1  # room untouched
    assert len(load(c, room)["draft"]["document"]["objects"]) == 1
    versions = c.get(f"/api/v1/seating-templates/{t.data['id']}/versions/").data
    assert [v["version_number"] for v in versions] == [2, 1]
    # in use → cannot delete
    assert c.delete(f"/api/v1/seating-templates/{t.data['id']}/").status_code == 409


def test_duplicate_rename_delete_unused_template(world):
    c = client_for(world["org_admin_a"])
    system = SeatingTemplate.objects.get(organization=None, arrangement_type="classroom")
    dup = c.post(f"/api/v1/seating-templates/{system.id}/duplicate/",
                 {"name": "Our classroom", "organization": str(world["org_a"].id)}, format="json")
    assert dup.status_code == 201, dup.content
    assert dup.data["is_system"] is False and dup.data["current"]["seat_count"] == 36
    tid = dup.data["id"]
    assert c.patch(f"/api/v1/seating-templates/{tid}/", {"name": "Lecture room"}).data["name"] == "Lecture room"
    assert c.delete(f"/api/v1/seating-templates/{tid}/").status_code == 204
    assert not SeatingTemplate.objects.filter(pk=tid).exists()


def test_template_isolation_and_branch_templates(world):
    admin_a = client_for(world["org_admin_a"])
    t = admin_a.post("/api/v1/seating-templates/", {
        "organization": str(world["org_a"].id), "name": "Secret", "document": doc()}, format="json")
    assert t.status_code == 201
    admin_b = make_user("orgadmin.b@example.test")
    assign(admin_b, world["org_b"], "org_admin")
    names_b = {r["name"] for r in client_for(admin_b).get("/api/v1/seating-templates/?page_size=100").data["results"]}
    assert "Secret" not in names_b
    assert client_for(admin_b).post(url(world["room_b1"], "apply-template/"),
                                    {"template": t.data["id"], "base_revision": 0}, format="json").status_code == 404

    # branch manager: cannot create org-wide templates, can create branch-only ones from their room
    mgr = client_for(world["manager_a1"])
    org_wide = mgr.post(url(world["room_a1"], "save-as-template/"), {"name": "Mgr"}, format="json")
    assert org_wide.status_code == 403
    branch_only = mgr.post(url(world["room_a1"], "save-as-template/"), {"name": "Mgr", "branch_only": True},
                           format="json")
    assert branch_only.status_code == 201 and str(branch_only.data["branch"]) == str(world["branch_a1"].id)
    # org-wide template of their org is visible to the manager
    names_mgr = {r["name"] for r in mgr.get("/api/v1/seating-templates/?page_size=100").data["results"]}
    assert {"Secret", "Mgr"} <= names_mgr


def test_apply_template_keep_room_size(world):
    c = client_for(world["manager_a1"])
    room = world["room_a1"]
    exam = SeatingTemplate.objects.get(organization=None, arrangement_type="exam_hall")
    r = c.post(url(room, "apply-template/"), {"template": str(exam.id), "base_revision": 0, "keep_room_size": True},
               format="json")
    assert r.data["draft"]["document"]["room"] == {"width": 1000.0, "height": 800.0}
    report = c.post(url(room, "validate/"), {}, format="json").data
    assert "outside_room" in {e["code"] for e in report["errors"]}  # 12 m exam hall doesn't fit a 10 m room
    r2 = c.post(url(room, "apply-template/"), {"template": str(exam.id), "base_revision": r.data["draft"]["revision"]},
                format="json")
    assert r2.data["draft"]["document"]["room"] == {"width": 1200, "height": 1000}
    assert c.post(url(room, "validate/"), {}, format="json").data["valid"] is True
