"""Collection mode (platform or own gateway), payout bank accounts with IFSC lookup, and gateway choice."""

from unittest import mock

import pytest
from django.core.cache import cache

from apps.core.crypto import encrypt
from apps.payments import gateways, payouts
from apps.payments.models import OrganizationPaymentSettings, PaymentProfile, PayoutBankAccount

from .conftest import client_for

pytestmark = pytest.mark.django_db

SBI = {"ifsc": "SBIN0001234", "bank": "State Bank of India", "branch": "MG Road", "address": "1 MG Road",
       "city": "Kochi", "state": "Kerala", "micr": "682002001", "upi": True, "neft": True, "imps": True,
       "rtgs": True}


@pytest.fixture(autouse=True)
def _reset():
    cache.clear()
    gateways.reset_gateway_cache()
    yield
    gateways.reset_gateway_cache()


def add_account(c, org, number="123456789012", **extra):
    return c.post(f"/api/v1/organizations/{org.id}/payout-accounts/", {
        "holder_name": "Org A Pvt Ltd", "account_number": number, "confirm_account_number": number,
        "ifsc": "sbin0001234", "account_type": "current", **extra}, format="json")


def own_keys(org):
    return OrganizationPaymentSettings.objects.create(organization=org, key_id="rzp_test_x",
                                                      key_secret_encrypted=encrypt("secret"), is_active=True)


@mock.patch.object(payouts, "lookup_ifsc", return_value=SBI)
def test_bank_accounts_fill_in_from_the_ifsc_and_only_one_is_active(_lookup, world):
    org, c = world["org_a"], client_for(world["org_admin_a"])
    r = add_account(c, org)
    assert r.status_code == 201, r.content
    assert r.data["bank_name"] == "State Bank of India" and r.data["branch_name"] == "MG Road"
    assert r.data["is_active"] is True and r.data["account_masked"] == "•••• 9012"
    assert "account_number" not in r.data
    acc = PayoutBankAccount.objects.get(pk=r.data["id"])
    assert acc.account_number == "123456789012" and "123456789012" not in acc.account_number_encrypted
    second = add_account(c, org, number="987654321000").data
    assert second["is_active"] is False  # the first stays in use
    assert c.post(f"/api/v1/organizations/{org.id}/payout-accounts/{second['id']}/activate/").data["is_active"]
    active = PayoutBankAccount.objects.filter(organization=org, is_active=True)
    assert [str(a.id) for a in active] == [second["id"]]


@mock.patch.object(payouts, "lookup_ifsc", return_value=SBI)
def test_account_numbers_must_match_and_the_ifsc_must_look_right(_lookup, world):
    org, c = world["org_a"], client_for(world["org_admin_a"])
    r = add_account(c, org, confirm_account_number="123456789000")
    assert r.status_code == 400 and "confirm_account_number" in r.data["error"]["fields"]
    assert add_account(c, org, number="12ab").status_code == 400
    assert add_account(c, org, ifsc="SBI123").status_code == 400


@mock.patch.object(payouts, "lookup_ifsc", return_value=None)
def test_an_unknown_ifsc_is_refused(_lookup, world):
    r = add_account(client_for(world["org_admin_a"]), world["org_a"])
    assert r.status_code == 400 and r.data["error"]["fields"]["ifsc"] == ["No bank branch has this IFSC."]


def test_ifsc_lookup_endpoint_uses_the_razorpay_service(world):
    c = client_for(world["org_admin_a"])
    body = b'{"BANK":"HDFC Bank","BRANCH":"Kakkanad","ADDRESS":"x","CITY":"Kochi","STATE":"Kerala","MICR":null}'
    resp = mock.MagicMock()
    resp.__enter__.return_value.read.return_value = body
    with mock.patch("urllib.request.urlopen", return_value=resp) as urlopen:
        r = c.get("/api/v1/payments/ifsc/hdfc0000123/")
        c.get("/api/v1/payments/ifsc/HDFC0000123/")  # cached
    assert r.status_code == 200 and r.data["bank"] == "HDFC Bank" and r.data["ifsc"] == "HDFC0000123"
    assert urlopen.call_count == 1 and "ifsc.razorpay.com/HDFC0000123" in urlopen.call_args[0][0]
    assert c.get("/api/v1/payments/ifsc/BAD/").status_code == 400


@mock.patch.object(payouts, "lookup_ifsc", return_value=SBI)
def test_the_active_account_cannot_be_deleted_while_the_platform_settles_to_it(_lookup, world):
    org, c = world["org_a"], client_for(world["org_admin_a"])
    acc = add_account(c, org).data
    url = f"/api/v1/organizations/{org.id}/payout-accounts/{acc['id']}/"
    assert c.delete(url).status_code == 400
    other = add_account(c, org, number="987654321000").data
    c.post(f"/api/v1/organizations/{org.id}/payout-accounts/{other['id']}/activate/")
    assert c.delete(url).status_code == 204


@mock.patch.object(payouts, "lookup_ifsc", return_value=SBI)
def test_choosing_the_collection_mode(_lookup, world):
    org, c = world["org_a"], client_for(world["org_admin_a"])
    url = f"/api/v1/organizations/{org.id}/payment-profile/"
    assert c.put(url, {"collection_mode": "platform"}, format="json").status_code == 400  # no bank account yet
    assert c.put(url, {"collection_mode": "own"}, format="json").status_code == 400  # no keys yet
    add_account(c, org)
    r = c.put(url, {"collection_mode": "platform"}, format="json")
    assert r.status_code == 200 and r.data["collection_mode"] == "platform" and r.data["has_active_account"]
    own_keys(org)
    assert c.put(url, {"collection_mode": "own"}, format="json").data["collection_mode"] == "own"
    # receptionists cannot change it
    assert client_for(world["reception_a1"]).put(url, {"collection_mode": "platform"},
                                                 format="json").status_code in (403, 404)


@mock.patch.object(payouts, "lookup_ifsc", return_value=SBI)
def test_individuals_always_use_the_platform(_lookup, world):
    org = world["org_a"]
    org.tenant_kind = "individual"
    org.save()
    own_keys(org)
    c = client_for(world["org_admin_a"])
    url = f"/api/v1/organizations/{org.id}/payment-profile/"
    assert c.get(url).data["collection_mode"] == "platform"
    assert c.put(url, {"collection_mode": "own"}, format="json").status_code == 400
    assert gateways.select_gateway(org.id)[1] == "platform"


def test_gateway_follows_the_chosen_mode(world, settings):
    org = world["org_a"]
    own_keys(org)
    with mock.patch.object(gateways, "RazorpayGateway") as rz:
        rz.return_value.name = "razorpay"
        # not chosen yet: keys present → own account (as before)
        assert gateways.select_gateway(org.id)[1] == "own"
        PaymentProfile.objects.create(organization=org, collection_mode="platform")
        gw, account = gateways.select_gateway(org.id)
        assert account == "platform" and gw.name == "simulated"
        PaymentProfile.objects.filter(organization=org).update(collection_mode="own")
        OrganizationPaymentSettings.objects.filter(organization=org).update(is_active=False)
        gateways.reset_gateway_cache()
        with pytest.raises(gateways.GatewayUnavailable):
            gateways.select_gateway(org.id)


@mock.patch.object(payouts, "lookup_ifsc", return_value=SBI)
def test_platform_admin_sees_every_organisations_set_up(_lookup, world):
    add_account(client_for(world["org_admin_a"]), world["org_a"])
    assert client_for(world["org_admin_a"]).get("/api/v1/payments/payout-overview/").status_code == 403
    rows = {r["name"]: r for r in client_for(world["superuser"]).get("/api/v1/payments/payout-overview/").data}
    assert rows["Org A"]["active_account"]["account_last4"] == "9012"
    assert rows["Org B"]["active_account"] is None
