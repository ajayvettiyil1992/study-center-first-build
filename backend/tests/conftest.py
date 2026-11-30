import pytest
from rest_framework.test import APIClient

from apps.accounts.models import Role, StaffAssignment, User
from apps.branches.models import Branch
from apps.organizations.models import Organization
from apps.spaces.models import Floor, Room, Seat, SeatCategory

PASSWORD = "Str0ng-pass-123"


@pytest.fixture
def api():
    return APIClient()


def make_user(email, **extra):
    return User.objects.create_user(email=email, password=PASSWORD, full_name=extra.pop("full_name", email), **extra)


def assign(user, org, role_code, branch=None):
    return StaffAssignment.objects.create(
        user=user, organization=org, branch=branch, role=Role.objects.get(code=role_code)
    )


def client_for(user) -> APIClient:
    c = APIClient()
    c.force_authenticate(user)
    return c


@pytest.fixture
def world(db):
    """Two organizations, each with two branches, a floor, a room and a seat; plus staff of every role."""
    std = SeatCategory.objects.get(organization=None, code="standard")
    data = {"category": std}
    for key in ("a", "b"):
        org = Organization.objects.create(name=f"Org {key.upper()}", slug=f"org-{key}")
        data[f"org_{key}"] = org
        for n in (1, 2):
            br = Branch.objects.create(organization=org, name=f"{key.upper()} Branch {n}", slug=f"br-{n}",
                                       status=Branch.Status.ACTIVE)
            fl = Floor.objects.create(branch=br, name="Ground", level=0)
            rm = Room.objects.create(floor=fl, name="Hall", number="101", length=10, width=8)
            st = Seat.objects.create(room=rm, category=std, seat_number="A01")
            data.update({f"branch_{key}{n}": br, f"floor_{key}{n}": fl, f"room_{key}{n}": rm, f"seat_{key}{n}": st})

    data["superuser"] = User.objects.create_superuser(email="root@example.test", password=PASSWORD, full_name="Root")
    data["org_admin_a"] = make_user("orgadmin.a@example.test")
    assign(data["org_admin_a"], data["org_a"], "org_admin")
    data["manager_a1"] = make_user("manager.a1@example.test")
    assign(data["manager_a1"], data["org_a"], "branch_manager", data["branch_a1"])
    data["reception_a1"] = make_user("reception.a1@example.test")
    assign(data["reception_a1"], data["org_a"], "receptionist", data["branch_a1"])
    data["customer"] = make_user("customer@example.test")
    return data


# Shared fixtures defined next to their milestone tests.
from .test_bookings import shop  # noqa: E402,F401
from .test_memberships import plans  # noqa: E402,F401
