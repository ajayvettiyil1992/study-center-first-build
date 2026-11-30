import pytest

from apps.branches.models import Branch
from apps.spaces.models import Room

pytestmark = pytest.mark.django_db


def test_public_catalogue_lists_only_active_public_branches(api, world):
    Branch.objects.filter(pk=world["branch_a2"].pk).update(status=Branch.Status.DRAFT)
    Branch.objects.filter(pk=world["branch_b2"].pk).update(is_public=False)
    r = api.get("/api/v1/public/branches/")
    assert r.status_code == 200
    names = {b["name"] for b in r.data["results"]}
    assert names == {"A Branch 1", "B Branch 1"}


def test_public_branch_detail_includes_structure_without_inactive_rooms(api, world):
    Room.objects.create(floor=world["floor_a1"], name="Closed", number="102", length=5, width=5,
                        status=Room.Status.INACTIVE)
    r = api.get(f"/api/v1/public/branches/{world['branch_a1'].id}/")
    assert r.status_code == 200
    [floor] = r.data["floors"]
    assert [room["number"] for room in floor["rooms"]] == ["101"]
    assert floor["rooms"][0]["seat_count"] == 1


def test_public_draft_branch_detail_is_404(api, world):
    Branch.objects.filter(pk=world["branch_a1"].pk).update(status=Branch.Status.DRAFT)
    assert api.get(f"/api/v1/public/branches/{world['branch_a1'].id}/").status_code == 404


def test_health(api):
    assert api.get("/api/v1/health/").data == {"status": "ok"}
    r = api.get("/api/v1/health/ready/")
    assert r.status_code == 200 and r.data["checks"]["database"] == "ok"


def test_overview_counts_are_scoped(world):
    from .conftest import client_for

    r = client_for(world["manager_a1"]).get("/api/v1/admin/overview/")
    assert r.status_code == 200
    assert (r.data["organizations"], r.data["branches"], r.data["rooms"], r.data["seats"]) == (1, 1, 1, 1)
    # Real figures only: no payments yet means zero revenue, not an invented number.
    assert r.data["revenue"] == "0.00" and r.data["monthly_bookings"] == 0


def test_openapi_schema_builds(api):
    r = api.get("/api/schema/?format=json")
    assert r.status_code == 200
