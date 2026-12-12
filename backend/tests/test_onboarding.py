"""Individual and organisation accounts: individual workspaces without a subdomain, and requests the
platform administrator approves or rejects."""

import pytest
from django.core.cache import cache
from rest_framework.test import APIClient

from apps.accounts.models import StaffAssignment
from apps.notifications.models import Notification
from apps.onboarding.models import OrganizationRequest
from apps.organizations.models import Organization
from apps.tenancy import services as tenancy
from apps.tenancy.models import OrganizationDomain

from .conftest import client_for, make_user

pytestmark = pytest.mark.django_db


@pytest.fixture(autouse=True)
def _clear_cache():
    cache.clear()


def me(c):
    return c.get("/api/v1/auth/me/").data


def apply_create(c, **extra):
    return c.post("/api/v1/onboarding/requests/", {"kind": "create", "name": "Bright Minds", "subdomain": "bright",
                                                   "business_type": "study_center", **extra}, format="json")


def test_a_new_account_is_an_individual(world):
    u = make_user("solo@example.test")
    assert me(client_for(u))["account_type"] == "individual"
    assert me(client_for(world["org_admin_a"]))["account_type"] == "organization"
    assert me(client_for(world["superuser"]))["account_type"] == "platform_admin"


def test_an_individual_workspace_has_no_subdomain_or_custom_domain(world):
    u = make_user("solo@example.test")
    c = client_for(u)
    r = c.post("/api/v1/onboarding/individual-workspace/")
    assert r.status_code == 201, r.content
    org = Organization.objects.get(pk=r.data["id"])
    assert org.tenant_kind == "individual"
    assert not OrganizationDomain.objects.filter(organization=org).exists()
    # still an individual account, and the same workspace comes back
    assert me(c)["account_type"] == "individual"
    assert c.post("/api/v1/onboarding/individual-workspace/").data["id"] == str(org.id)
    with pytest.raises(tenancy.DomainError):
        tenancy.add_custom_domain(org, "solo.example.com")
    # the workspace's slug does not open a site
    assert APIClient(HTTP_HOST=f"{org.slug}.localhost").get("/api/v1/site/").status_code in (404, 400)


def test_turning_an_organisation_into_an_individual_drops_its_domains(world):
    org = world["org_b"]
    assert OrganizationDomain.objects.filter(organization=org).exists()
    org.tenant_kind = "individual"
    org.save()
    assert not OrganizationDomain.objects.filter(organization=org).exists()


def test_subdomain_check(world):
    c = client_for(make_user("solo@example.test"))
    assert c.get("/api/v1/onboarding/subdomain-check/", {"label": "bright"}).data["available"] is True
    assert c.get("/api/v1/onboarding/subdomain-check/", {"label": "org-a"}).data["reason"] == \
        "This address is already taken."
    assert c.get("/api/v1/onboarding/subdomain-check/", {"label": "www"}).data["available"] is False
    assert c.get("/api/v1/onboarding/subdomain-check/", {"label": "Bad_Name"}).data["available"] is False


def test_register_an_organisation_and_get_approved(world):
    u = make_user("solo@example.test")
    c = client_for(u)
    c.post("/api/v1/onboarding/individual-workspace/")  # spaces listed as an individual move along
    r = apply_create(c)
    assert r.status_code == 201, r.content
    assert r.data["status"] == "pending" and r.data["domain"] == "bright.localhost"
    assert apply_create(c, subdomain="other").status_code == 400  # one pending request at a time
    # the address is held while the request waits
    other = client_for(make_user("other@example.test"))
    assert apply_create(other).status_code == 400
    assert Notification.objects.filter(user=world["superuser"], code="org_request_new").exists()
    # only the platform administrator decides
    assert client_for(world["org_admin_a"]).post(
        f"/api/v1/onboarding/admin/requests/{r.data['id']}/approve/").status_code == 403
    admin = client_for(world["superuser"])
    assert admin.get("/api/v1/onboarding/admin/requests/", {"status": "pending"}).data["counts"]["pending"] == 1
    d = admin.post(f"/api/v1/onboarding/admin/requests/{r.data['id']}/approve/", {}, format="json")
    assert d.status_code == 200, d.content
    org = Organization.objects.get(pk=d.data["organization"])
    assert org.tenant_kind == "organization" and org.slug == "bright" and org.name == "Bright Minds"
    assert OrganizationDomain.objects.filter(organization=org, domain="bright.localhost").exists()
    assert StaffAssignment.objects.filter(user=u, organization=org, role__code="org_admin").exists()
    assert Organization.objects.filter(tenant_kind="individual", staff_assignments__user=u).count() == 0
    assert me(c)["account_type"] == "organization"
    # it kept being paid through the platform, as it was as an individual
    from apps.payments.models import PaymentProfile
    assert PaymentProfile.objects.get(organization=org).collection_mode == "platform"
    assert Notification.objects.filter(user=u, code="org_request_approved").exists()
    # decided once only
    assert admin.post(f"/api/v1/onboarding/admin/requests/{r.data['id']}/reject/", {"note": "x"},
                      format="json").status_code == 400


def test_reject_needs_a_reason_and_the_applicant_can_try_again(world):
    u = make_user("solo@example.test")
    c = client_for(u)
    rid = apply_create(c).data["id"]
    admin = client_for(world["superuser"])
    assert admin.post(f"/api/v1/onboarding/admin/requests/{rid}/reject/", {}, format="json").status_code == 400
    r = admin.post(f"/api/v1/onboarding/admin/requests/{rid}/reject/", {"note": "Add your GSTIN"}, format="json")
    assert r.status_code == 200 and r.data["status"] == "rejected"
    assert Notification.objects.filter(user=u, code="org_request_rejected").exists()
    assert me(c)["account_type"] == "individual"
    mine = c.get("/api/v1/onboarding/me/").data
    assert mine["requests"][0]["decision_note"] == "Add your GSTIN"
    assert apply_create(c, tax_id="29ABCDE1234F1Z5").status_code == 201


def test_join_an_organisation_with_the_role_the_admin_grants(world):
    u = make_user("solo@example.test")
    c = client_for(u)
    names = [o["name"] for o in c.get("/api/v1/onboarding/organizations/").data]
    assert "Org A" in names
    r = c.post("/api/v1/onboarding/requests/", {"kind": "join", "target_organization": str(world["org_a"].id),
                                                "message": "I run the front desk"}, format="json")
    assert r.status_code == 201, r.content
    admin = client_for(world["superuser"])
    url = f"/api/v1/onboarding/admin/requests/{r.data['id']}/approve/"
    # a branch role needs a branch of that organisation
    assert admin.post(url, {"role": "receptionist"}, format="json").status_code == 400
    assert admin.post(url, {"role": "receptionist", "branch": str(world["branch_b1"].id)},
                      format="json").status_code == 400
    d = admin.post(url, {"role": "receptionist", "branch": str(world["branch_a1"].id)}, format="json")
    assert d.status_code == 200, d.content
    assert StaffAssignment.objects.filter(user=u, organization=world["org_a"], branch=world["branch_a1"],
                                          role__code="receptionist").exists()
    assert me(c)["account_type"] == "organization"


def test_withdraw_a_pending_request(world):
    c = client_for(make_user("solo@example.test"))
    rid = apply_create(c).data["id"]
    assert c.post(f"/api/v1/onboarding/requests/{rid}/cancel/").data["status"] == "cancelled"
    assert OrganizationRequest.objects.get(pk=rid).status == "cancelled"
    assert apply_create(c).status_code == 201  # the address is free again
