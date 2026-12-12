"""How an organization collects payments (platform or own gateway) and where the platform settles to.

* `GET|PUT /organizations/<id>/payment-profile/`          — the collection mode
* `GET|POST /organizations/<id>/payout-accounts/`         — bank accounts (account numbers never returned)
* `DELETE /organizations/<id>/payout-accounts/<acc>/`
* `POST /organizations/<id>/payout-accounts/<acc>/activate/`
* `GET /payments/ifsc/<code>/`                            — bank and branch for an IFSC (Razorpay's free API)
* `GET /payments/payout-overview/`                        — platform administrators: every organization's set-up
"""

from __future__ import annotations

import json
import re
import urllib.error
import urllib.request

from django.core.cache import cache
from django.db import transaction
from drf_spectacular.utils import extend_schema
from rest_framework import serializers, status
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.audit import services as audit

from .api import _managed_organization
from .models import OrganizationPaymentSettings, PaymentProfile, PayoutBankAccount

IFSC_RE = re.compile(r"^[A-Z]{4}0[A-Z0-9]{6}$")
IFSC_URL = "https://ifsc.razorpay.com/{code}"
NOT_FOUND = {"detail": "Not found."}


class IfscError(Exception):
    pass


def lookup_ifsc(code: str) -> dict | None:
    """Bank details for an IFSC; None if the code does not exist. Raises IfscError if the service is unreachable."""
    code = (code or "").strip().upper()
    if not IFSC_RE.match(code):
        return None
    key = f"ifsc:{code}"
    hit = cache.get(key)
    if hit is not None:
        return hit or None
    try:
        with urllib.request.urlopen(IFSC_URL.format(code=code), timeout=6) as resp:  # noqa: S310 (fixed https host)
            raw = json.loads(resp.read().decode())
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            cache.set(key, {}, 24 * 3600)
            return None
        raise IfscError("The IFSC lookup service is not available right now.") from exc
    except (urllib.error.URLError, TimeoutError, ValueError) as exc:
        raise IfscError("The IFSC lookup service is not available right now.") from exc
    data = {"ifsc": code, "bank": raw.get("BANK", ""), "branch": raw.get("BRANCH", ""),
            "address": raw.get("ADDRESS", ""), "city": raw.get("CITY", "") or raw.get("DISTRICT", ""),
            "state": raw.get("STATE", ""), "micr": raw.get("MICR") or "", "upi": bool(raw.get("UPI")),
            "neft": bool(raw.get("NEFT")), "imps": bool(raw.get("IMPS")), "rtgs": bool(raw.get("RTGS"))}
    cache.set(key, data, 7 * 24 * 3600)
    return data


def account_payload(acc: PayoutBankAccount) -> dict:
    return {"id": str(acc.id), "nickname": acc.nickname, "holder_name": acc.holder_name,
            "account_masked": f"•••• {acc.account_last4}", "account_last4": acc.account_last4,
            "account_type": acc.account_type, "ifsc": acc.ifsc, "bank_name": acc.bank_name,
            "branch_name": acc.branch_name, "address": acc.address, "city": acc.city, "state": acc.state,
            "micr": acc.micr, "is_active": acc.is_active, "created_at": acc.created_at.isoformat()}


def profile_payload(org) -> dict:
    from apps.billing.services import terms_for

    individual = org.tenant_kind == "individual"
    profile = PaymentProfile.objects.filter(organization=org).first()
    own = OrganizationPaymentSettings.objects.filter(organization=org).first()
    active = PayoutBankAccount.objects.filter(organization=org, is_active=True).first()
    terms = terms_for(org)
    if individual:
        mode = "platform"
    elif profile:
        mode = profile.collection_mode
    else:
        mode = "own" if own and own.is_active else "platform"
    return {
        "organization": str(org.id), "tenant_kind": org.tenant_kind, "collection_mode": mode,
        "chosen": individual or profile is not None, "can_use_own_gateway": not individual,
        "own_gateway_ready": bool(own and own.is_active), "has_active_account": active is not None,
        "active_account": account_payload(active) if active else None,
        "rates": {"platform": str(terms.platform_gateway_rate), "own": str(terms.own_gateway_rate)},
    }


class ProfileSerializer(serializers.Serializer):
    collection_mode = serializers.ChoiceField(choices=PaymentProfile.Collection.choices)


class PaymentProfileView(APIView):
    @extend_schema(responses={200: dict}, tags=["payments"])
    def get(self, request, pk):
        org = _managed_organization(request, pk)
        if org is None:
            return Response(NOT_FOUND, status=404)
        return Response(profile_payload(org))

    @extend_schema(request=ProfileSerializer, responses={200: dict}, tags=["payments"])
    def put(self, request, pk):
        org = _managed_organization(request, pk)
        if org is None:
            return Response(NOT_FOUND, status=404)
        s = ProfileSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        mode = s.validated_data["collection_mode"]
        if mode == "own":
            if org.tenant_kind == "individual":
                raise serializers.ValidationError({"collection_mode": [
                    "Private individuals are paid through the platform's gateway."]})
            if not OrganizationPaymentSettings.objects.filter(organization=org, is_active=True).exists():
                raise serializers.ValidationError({"collection_mode": [
                    "Save and switch on your own Razorpay keys first."]})
        elif not PayoutBankAccount.objects.filter(organization=org, is_active=True).exists():
            raise serializers.ValidationError({"collection_mode": [
                "Add a bank account first: payments collected by the platform are settled to it."]})
        profile, _ = PaymentProfile.objects.get_or_create(organization=org)
        before = profile.collection_mode
        profile.collection_mode, profile.updated_by = mode, request.user
        profile.save()
        audit.record(request, "update", profile, {"collection_mode": [before, mode]})
        return Response(profile_payload(org))


class AccountSerializer(serializers.Serializer):
    nickname = serializers.CharField(max_length=60, required=False, allow_blank=True)
    holder_name = serializers.CharField(max_length=120)
    account_number = serializers.CharField(max_length=18, write_only=True)
    confirm_account_number = serializers.CharField(max_length=18, write_only=True)
    account_type = serializers.ChoiceField(choices=PayoutBankAccount.AccountType.choices, default="savings")
    ifsc = serializers.CharField(max_length=11)
    bank_name = serializers.CharField(max_length=120, required=False, allow_blank=True)
    branch_name = serializers.CharField(max_length=160, required=False, allow_blank=True)

    def validate_account_number(self, v):
        v = re.sub(r"\s", "", v)
        if not v.isdigit() or not 9 <= len(v) <= 18:
            raise serializers.ValidationError("Enter the account number: 9 to 18 digits.")
        return v

    def validate_ifsc(self, v):
        v = v.strip().upper()
        if not IFSC_RE.match(v):
            raise serializers.ValidationError("An IFSC has 11 characters, like SBIN0001234.")
        return v

    def validate(self, attrs):
        if re.sub(r"\s", "", attrs["confirm_account_number"]) != attrs["account_number"]:
            raise serializers.ValidationError({"confirm_account_number": ["The account numbers do not match."]})
        return attrs


class PayoutAccountListView(APIView):
    @extend_schema(responses={200: dict}, tags=["payments"])
    def get(self, request, pk):
        org = _managed_organization(request, pk)
        if org is None:
            return Response(NOT_FOUND, status=404)
        return Response([account_payload(a) for a in PayoutBankAccount.objects.filter(organization=org)])

    @extend_schema(request=AccountSerializer, responses={201: dict}, tags=["payments"])
    @transaction.atomic
    def post(self, request, pk):
        from apps.core.crypto import encrypt

        org = _managed_organization(request, pk)
        if org is None:
            return Response(NOT_FOUND, status=404)
        s = AccountSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        d = s.validated_data
        try:
            bank = lookup_ifsc(d["ifsc"])
        except IfscError:
            bank = {}  # service down: keep what the form sent, the format is already checked
        if bank is None:
            raise serializers.ValidationError({"ifsc": ["No bank branch has this IFSC."]})
        if PayoutBankAccount.objects.filter(organization=org).count() >= 10:
            raise serializers.ValidationError({"non_field_errors": ["At most 10 bank accounts can be saved."]})
        first = not PayoutBankAccount.objects.filter(organization=org, is_active=True).exists()
        acc = PayoutBankAccount.objects.create(
            organization=org, nickname=d.get("nickname", ""), holder_name=d["holder_name"].strip(),
            account_number_encrypted=encrypt(d["account_number"]), account_last4=d["account_number"][-4:],
            account_type=d["account_type"], ifsc=d["ifsc"],
            bank_name=(bank.get("bank") or d.get("bank_name", ""))[:120],
            branch_name=(bank.get("branch") or d.get("branch_name", ""))[:160],
            address=bank.get("address", "")[:300], city=bank.get("city", "")[:80], state=bank.get("state", "")[:80],
            micr=bank.get("micr", "")[:12], is_active=first, created_by=request.user)
        audit.record(request, "create", acc, {"ifsc": acc.ifsc, "account": f"••{acc.account_last4}",
                                              "is_active": acc.is_active})
        return Response(account_payload(acc), status=status.HTTP_201_CREATED)


class PayoutAccountDetailView(APIView):
    @extend_schema(responses={204: None}, tags=["payments"])
    @transaction.atomic
    def delete(self, request, pk, account_id):
        org = _managed_organization(request, pk)
        acc = PayoutBankAccount.objects.filter(organization=org, pk=account_id).first() if org else None
        if acc is None:
            return Response(NOT_FOUND, status=404)
        if acc.is_active and profile_payload(org)["collection_mode"] == "platform":
            raise serializers.ValidationError({"non_field_errors": [
                "This is the account payments are settled to. Make another account active first."]})
        audit.record(request, "delete", acc, {"account": f"••{acc.account_last4}", "ifsc": acc.ifsc})
        acc.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class PayoutAccountActivateView(APIView):
    @extend_schema(responses={200: dict}, tags=["payments"])
    @transaction.atomic
    def post(self, request, pk, account_id):
        org = _managed_organization(request, pk)
        acc = PayoutBankAccount.objects.select_for_update().filter(organization=org, pk=account_id).first() \
            if org else None
        if acc is None:
            return Response(NOT_FOUND, status=404)
        PayoutBankAccount.objects.filter(organization=org, is_active=True).exclude(pk=acc.pk).update(is_active=False)
        if not acc.is_active:
            acc.is_active = True
            acc.save(update_fields=["is_active", "updated_at"])
            audit.record(request, "update", acc, {"is_active": [False, True]})
        return Response(account_payload(acc))


class IfscLookupView(APIView):
    permission_classes = [IsAuthenticated]

    @extend_schema(responses={200: dict}, tags=["payments"])
    def get(self, request, code):
        code = code.strip().upper()
        if not IFSC_RE.match(code):
            return Response({"detail": "An IFSC has 11 characters, like SBIN0001234."}, status=400)
        try:
            data = lookup_ifsc(code)
        except IfscError as exc:
            return Response({"detail": str(exc)}, status=503)
        if data is None:
            return Response({"detail": "No bank branch has this IFSC."}, status=404)
        return Response(data)


class PayoutOverviewView(APIView):
    """Platform administrators: each organization's collection mode and the account to settle to."""

    @extend_schema(responses={200: dict}, tags=["payments"])
    def get(self, request):
        from apps.organizations.models import Organization

        if not request.user.is_superuser:
            return Response({"detail": "Only platform administrators can see this."}, status=403)
        rows = []
        for org in Organization.objects.order_by("name"):
            p = profile_payload(org)
            rows.append({"id": str(org.id), "name": org.name, "tenant_kind": org.tenant_kind,
                         "collection_mode": p["collection_mode"], "chosen": p["chosen"],
                         "own_gateway_ready": p["own_gateway_ready"], "active_account": p["active_account"],
                         "rates": p["rates"]})
        return Response(rows)
