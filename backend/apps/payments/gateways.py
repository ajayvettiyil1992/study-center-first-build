"""Payment gateway adapters (D9). Razorpay is the first real implementation.

`SimulatedGateway` exists for development and tests: it signs payments with the same
HMAC-SHA256 scheme Razorpay uses (`order_id|payment_id`), so the *real* verification code path
runs end to end without network access or keys. It is refused in production unless explicitly
allowed with PAYMENT_ALLOW_SIMULATED=true.
"""

from __future__ import annotations

import hashlib
import hmac
import secrets
from typing import Protocol

from django.conf import settings
from django.core.exceptions import ImproperlyConfigured


class GatewayError(Exception):
    pass


class PaymentGateway(Protocol):
    name: str

    def public_config(self) -> dict: ...
    def create_order(self, *, amount_minor: int, currency: str, receipt: str, notes: dict) -> dict: ...
    def verify_payment_signature(self, order_id: str, payment_id: str, signature: str) -> bool: ...
    def verify_webhook_signature(self, body: bytes, signature: str) -> bool: ...
    def fetch_order_payments(self, order_id: str) -> list[dict]: ...
    def refund(self, payment_id: str, amount_minor: int, notes: dict) -> dict: ...


def _hmac(secret: str, message: bytes) -> str:
    return hmac.new(secret.encode(), message, hashlib.sha256).hexdigest()


def _safe_equal(a: str, b: str) -> bool:
    return bool(a) and bool(b) and hmac.compare_digest(a, b)


class RazorpayGateway:
    name = "razorpay"

    def __init__(self, key_id: str, key_secret: str, webhook_secret: str):
        import razorpay

        self.key_id, self.key_secret, self.webhook_secret = key_id, key_secret, webhook_secret
        self.client = razorpay.Client(auth=(key_id, key_secret))

    def public_config(self) -> dict:
        return {"key_id": self.key_id, "checkout_script": "https://checkout.razorpay.com/v1/checkout.js"}

    def create_order(self, *, amount_minor, currency, receipt, notes):
        try:
            return self.client.order.create({"amount": amount_minor, "currency": currency, "receipt": receipt,
                                             "notes": notes, "payment_capture": 1})
        except Exception as exc:  # noqa: BLE001 - SDK raises many types
            raise GatewayError(f"Could not create the payment order: {exc}") from exc

    def verify_payment_signature(self, order_id, payment_id, signature):
        return _safe_equal(_hmac(self.key_secret, f"{order_id}|{payment_id}".encode()), signature)

    def verify_webhook_signature(self, body, signature):
        return bool(self.webhook_secret) and _safe_equal(_hmac(self.webhook_secret, body), signature)

    def fetch_order_payments(self, order_id):
        try:
            return self.client.order.payments(order_id).get("items", [])
        except Exception as exc:  # noqa: BLE001
            raise GatewayError(str(exc)) from exc

    def refund(self, payment_id, amount_minor, notes):
        try:
            return self.client.payment.refund(payment_id, {"amount": amount_minor, "notes": notes})
        except Exception as exc:  # noqa: BLE001
            raise GatewayError(f"The gateway refused the refund: {exc}") from exc


class SimulatedGateway:
    """Local stand-in with Razorpay-compatible signatures. Never moves real money."""

    name = "simulated"

    def __init__(self, secret: str, webhook_secret: str):
        self.secret, self.webhook_secret = secret, webhook_secret

    def public_config(self) -> dict:
        return {"key_id": "sim_key", "simulated": True}

    def create_order(self, *, amount_minor, currency, receipt, notes):
        return {"id": "order_sim_" + secrets.token_hex(8), "amount": amount_minor, "currency": currency,
                "status": "created"}

    def sign(self, order_id: str, payment_id: str) -> str:
        return _hmac(self.secret, f"{order_id}|{payment_id}".encode())

    def sign_webhook(self, body: bytes) -> str:
        return _hmac(self.webhook_secret, body)

    def verify_payment_signature(self, order_id, payment_id, signature):
        return _safe_equal(self.sign(order_id, payment_id), signature)

    def verify_webhook_signature(self, body, signature):
        return _safe_equal(self.sign_webhook(body), signature)

    def fetch_order_payments(self, order_id):
        return []

    def refund(self, payment_id, amount_minor, notes):
        return {"id": "rfnd_sim_" + secrets.token_hex(8), "status": "processed", "amount": amount_minor}


class GatewayUnavailable(GatewayError):
    """Online payment is not set up (e.g. the organization has not entered its gateway keys)."""


_platform: PaymentGateway | None = None
_per_org: dict = {}


def platform_gateway() -> PaymentGateway:
    """The platform's own gateway: simulated in development, or platform Razorpay keys if configured."""
    global _platform
    if _platform is not None:
        return _platform
    name = settings.PAYMENT_GATEWAY
    if name == "razorpay":
        if not (settings.RAZORPAY_KEY_ID and settings.RAZORPAY_KEY_SECRET):
            raise ImproperlyConfigured("PAYMENT_GATEWAY=razorpay needs RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.")
        _platform = RazorpayGateway(settings.RAZORPAY_KEY_ID, settings.RAZORPAY_KEY_SECRET,
                                    settings.RAZORPAY_WEBHOOK_SECRET)
    elif name == "simulated":
        if not (settings.DEBUG or settings.PAYMENT_ALLOW_SIMULATED):
            raise ImproperlyConfigured("The simulated gateway is disabled outside development.")
        _platform = SimulatedGateway(settings.SIMULATED_GATEWAY_SECRET, settings.SIMULATED_GATEWAY_SECRET + ":wh")
    else:
        raise ImproperlyConfigured(f"Unknown PAYMENT_GATEWAY '{name}'.")
    return _platform


def organization_gateway(organization_id) -> PaymentGateway | None:
    """The organization's own Razorpay account, if it has entered active credentials."""
    from .models import OrganizationPaymentSettings

    creds = OrganizationPaymentSettings.objects.filter(organization_id=organization_id, is_active=True).first()
    if creds is None:
        return None
    key = (str(organization_id), creds.updated_at.isoformat())
    if key not in _per_org:
        _per_org.clear() if len(_per_org) > 500 else None
        _per_org[key] = RazorpayGateway(creds.key_id, creds.key_secret, creds.webhook_secret)
    return _per_org[key]


def collection_mode(organization_id) -> str | None:
    """'platform' or 'own' when the organization has chosen (individuals: always platform); None = not chosen."""
    if organization_id is None:
        return None
    from apps.organizations.models import Organization

    from .models import PaymentProfile

    org = Organization.objects.filter(pk=organization_id).only("tenant_kind").first()
    if org is not None and org.tenant_kind == "individual":
        return PaymentProfile.Collection.PLATFORM
    profile = PaymentProfile.objects.filter(organization_id=organization_id).only("collection_mode").first()
    return profile.collection_mode if profile else None


def select_gateway(organization_id=None) -> tuple[PaymentGateway, str]:
    """The gateway for a new payment and whose account it is: ('platform' | 'own')."""
    mode = collection_mode(organization_id)
    if mode == "own":
        own = organization_gateway(organization_id)
        if own is None:
            raise GatewayUnavailable("Online payment is set to this venue's own gateway, which is not set up yet. "
                                     "Please pay at the reception desk.")
        return own, "own"
    if mode == "platform":
        try:
            return platform_gateway(), "platform"
        except ImproperlyConfigured as exc:
            raise GatewayUnavailable("Online payment is not available.") from exc
    gateway = get_gateway(organization_id)
    own = organization_gateway(organization_id) if organization_id is not None else None
    return gateway, ("own" if own is not None and gateway is own else "platform")


def get_gateway(organization_id=None) -> PaymentGateway:
    """Gateway for new payments.

    Decision 1a: money goes to the organization's own account. Without its keys an organization can
    only use the simulated gateway (development) or, if PAYMENT_PLATFORM_FALLBACK is on, the
    platform's account. Otherwise online payment is unavailable for it.
    """
    if organization_id is not None:
        own = organization_gateway(organization_id)
        if own is not None:
            return own
    try:
        gateway = platform_gateway()
    except ImproperlyConfigured as exc:
        raise GatewayUnavailable("Online payment is not available.") from exc
    if organization_id is not None and gateway.name == "razorpay" and not settings.PAYMENT_PLATFORM_FALLBACK:
        raise GatewayUnavailable("Online payment has not been set up for this organization yet. "
                                 "Please pay at the reception desk.")
    return gateway


def gateway_for_payment(payment) -> PaymentGateway:
    """The gateway that took an existing payment (for verification, refunds and reconciliation)."""
    if payment.gateway == "simulated":
        return SimulatedGateway(settings.SIMULATED_GATEWAY_SECRET, settings.SIMULATED_GATEWAY_SECRET + ":wh")
    if getattr(payment, "gateway_account", "") == "platform":
        return platform_gateway()
    own = organization_gateway(payment.organization_id)
    if own is not None:
        return own
    return platform_gateway()


def reset_gateway_cache() -> None:
    global _platform
    _platform = None
    _per_org.clear()
