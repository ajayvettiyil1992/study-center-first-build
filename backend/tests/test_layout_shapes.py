"""Free-form rooms: an outline with curved edges and rounded corners, bent walls, and a traced floor-plan image."""
import math

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile

from apps.layouts.document import validate_for_publish, validate_structure
from apps.layouts.geometry import flatten, point_in_polygon, signed_area

from .conftest import client_for
from .test_layouts import doc, load, save, seat, url

pytestmark = pytest.mark.django_db

# 10 m × 8 m with the bottom-right quarter cut out
L_SHAPE = [{"x": 0, "y": 0}, {"x": 1000, "y": 0}, {"x": 1000, "y": 400}, {"x": 500, "y": 400},
           {"x": 500, "y": 800}, {"x": 0, "y": 800}]
PNG = (b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15\xc4\x89"
       b"\x00\x00\x00\rIDATx\x9cc\xf8\x0f\x00\x00\x01\x01\x00\x05\x18\xd8N\x00\x00\x00\x00IEND\xaeB`\x82")


def shaped(*objects, outline=L_SHAPE, **room):
    d = doc(*objects)
    d["room"].update({"outline": outline, "wall": {"thickness": 20}, **room})
    return d


def codes(report):
    return [e.code for e in report.errors]


def test_old_documents_are_unchanged():
    assert validate_structure(doc(seat("s1", "A01"))).valid


def test_geometry_circle_and_rounded_corner():
    r = 400
    s = r * (1 - math.cos(math.pi / 4))
    circle = [{"x": r, "y": 0, "bend": s}, {"x": 2 * r, "y": r, "bend": s}, {"x": r, "y": 2 * r, "bend": s},
              {"x": 0, "y": r, "bend": s}]
    assert abs(signed_area(flatten(circle)) / (math.pi * r * r) - 1) < 0.01
    rounded = [{"x": 0, "y": 0, "r": 100}, {"x": 1000, "y": 0}, {"x": 1000, "y": 800}, {"x": 0, "y": 800}]
    pts = flatten(rounded)
    assert (0, 100) in [(round(x), round(y)) for x, y in pts] and not point_in_polygon(5, 5, pts)


def test_l_shaped_room_saves_publishes_and_checks_the_notch(world):
    c = client_for(world["manager_a1"])
    room = world["room_a1"]
    key = load(c, room)["draft"]["document"]["objects"][0]["id"]
    curved = {"id": "wall-c", "type": "wall", "x": 100, "y": 200, "width": 300, "height": 15, "rotation": 0,
              "properties": {"bend": 60}}
    good = shaped(seat(key, "A01", x=100, y=100), curved)
    r = save(c, room, good, 0)
    assert r.status_code == 200, r.content
    pub = c.post(url(room, "publish/"), {}, format="json")
    assert pub.status_code == 201, pub.content
    assert pub.data["version"]["version_number"] == 1

    notch = shaped(seat(key, "A01", x=100, y=100), seat("s2", "A02", x=800, y=600))
    report = validate_for_publish(notch, category_codes={"standard"}, zone_codes=set())
    assert "outside_room" in codes(report) and report.errors[0].object_ids == ["s2"]
    # a wall or door may sit on the boundary
    door = {"id": "d1", "type": "door", "x": 700, "y": 395, "width": 90, "height": 10, "rotation": 0}
    assert "outside_room" not in codes(validate_for_publish(shaped(seat(key, "A01"), door),
                                                            category_codes={"standard"}, zone_codes=set()))


@pytest.mark.parametrize("outline, words", [
    ([{"x": 0, "y": 0}, {"x": 1000, "y": 0}], "schema"),
    ([{"x": 0, "y": 0}, {"x": 1000, "y": 800}, {"x": 1000, "y": 0}, {"x": 0, "y": 800}], "crosses itself"),
    ([{"x": 0, "y": 0, "bend": 900}, {"x": 1000, "y": 0}, {"x": 500, "y": 800}], "half circle"),
    ([{"x": 0, "y": 0, "r": 900}, {"x": 1000, "y": 0}, {"x": 1000, "y": 800}, {"x": 0, "y": 800}], "rounding"),
    ([{"x": 0, "y": 0}, {"x": 1500, "y": 0}, {"x": 1500, "y": 800}, {"x": 0, "y": 800}], "beyond the room"),
    ([{"x": 0, "y": 0, "bend": 200}, {"x": 1000, "y": 0}, {"x": 1000, "y": 800}, {"x": 0, "y": 800}],
     "beyond the room"),  # bulges above y = 0
])
def test_bad_outlines_are_refused(outline, words):
    report = validate_structure(shaped(outline=outline))
    assert not report.valid
    assert words in " ".join(e.message for e in report.errors) or words in codes(report)


def test_floor_plan_image(world):
    room = world["room_a1"]
    manager, reception = client_for(world["manager_a1"]), client_for(world["reception_a1"])
    bg = url(room, "background/")
    assert manager.get(bg).status_code == 404
    up = manager.post(bg, {"file": SimpleUploadedFile("plan.png", PNG, content_type="image/png")}, format="multipart")
    assert up.status_code == 200, up.content
    assert load(manager, room)["has_background"] is True
    got = manager.get(bg)
    assert got.status_code == 200 and got["Content-Type"] == "image/png"
    assert b"".join(got.streaming_content) == PNG

    assert reception.post(bg, {"file": SimpleUploadedFile("p.png", PNG)}, format="multipart").status_code == 403
    assert client_for(world["org_admin_a"]).get(url(world["room_b1"], "background/")).status_code == 404
    bad = manager.post(bg, {"file": SimpleUploadedFile("plan.exe", b"MZ")}, format="multipart")
    assert bad.status_code == 400 and "PNG" in str(bad.data)

    placed = shaped()
    placed["background"] = {"x": 0, "y": 0, "width": 1000, "height": 800, "opacity": 0.4, "locked": True}
    assert validate_structure(placed).valid
    assert manager.delete(bg).status_code == 200 and manager.get(bg).status_code == 404


@pytest.fixture(autouse=True)
def _private_media(settings, tmp_path):
    settings.PRIVATE_MEDIA_ROOT = str(tmp_path / "private")


@pytest.mark.parametrize("cabin, ok", [
    ({"door": "back"}, True),
    ({"door": "left", "swing": "none", "height": 180}, True),
    ({"door": "front"}, False),  # the desk is at the front
    ({"swing": "left"}, False),  # where the door is must be said
    ({"door": "back", "height": 20}, False),
    ({"door": "back", "colour": "red"}, False),
])
def test_cabin_seats(cabin, ok):
    assert validate_structure(doc(seat("s1", "A01", cabin=cabin))).valid is ok
