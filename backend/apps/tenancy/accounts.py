"""Accounts are separate per organization (decision 3b).

* A *customer* account belongs to one organization (`User.organization`) and only works on that
  organization's site. The same email may register separately with several organizations.
* A *platform* account (`organization` NULL) works on the platform's main site. On an organization's
  site it works only for super admins and for people holding an active staff role in that organization
  (so existing staff can manage the organization from its own address).
"""

from __future__ import annotations

from django.contrib.auth.backends import ModelBackend
from django.db.models import Case, IntegerField, Q, Value, When
from rest_framework import exceptions
from rest_framework_simplejwt.authentication import JWTAuthentication

from .context import current_organization


def can_use_site(user, organization) -> bool:
    if user is None or not user.is_active:
        return False
    if organization is None:
        return user.organization_id is None
    if user.organization_id == organization.id:
        return True
    if user.organization_id is None:
        if user.is_superuser:
            return True
        from apps.accounts.models import StaffAssignment

        return StaffAssignment.objects.filter(user=user, organization=organization, is_active=True).exists()
    return False


def may_transact_with(user, organization_id) -> bool:
    """An organization's customer account only books, buys and registers with that organization."""
    return user.organization_id is None or user.organization_id == organization_id


def accounts_for_email(email: str, organization):
    """Login candidates for this site, the site's own accounts first."""
    from apps.accounts.models import User

    qs = User.objects.filter(email__iexact=(email or "").strip())
    if organization is None:
        return qs.filter(organization__isnull=True)
    return qs.filter(Q(organization=organization) | Q(organization__isnull=True)).annotate(
        own=Case(When(organization=organization, then=Value(0)), default=Value(1), output_field=IntegerField())
    ).order_by("own")


class SiteEmailBackend(ModelBackend):
    """Email + password, looked up among the accounts allowed on the current site."""

    def authenticate(self, request, username=None, password=None, **kwargs):
        email = username or kwargs.get("email")
        if not email or password is None:
            return None
        organization = getattr(request, "tenant", None) if request is not None else current_organization()
        for user in accounts_for_email(email, organization):
            if user.check_password(password) and self.user_can_authenticate(user) and can_use_site(user, organization):
                return user
        return None


class SiteJWTAuthentication(JWTAuthentication):
    """Rejects a valid token presented on a site its account may not use (e.g. another organization's)."""

    def authenticate(self, request):
        result = super().authenticate(request)
        if result is None:
            return None
        user, token = result
        if not can_use_site(user, getattr(request, "tenant", current_organization())):
            raise exceptions.AuthenticationFailed("This account cannot be used on this site.", code="wrong_site")
        return user, token


class OptionalSiteJWTAuthentication(SiteJWTAuthentication):
    """For public pages: knows who a signed-in visitor is, but treats a bad or expired token as signed out
    instead of refusing the page."""

    def authenticate(self, request):
        try:
            return super().authenticate(request)
        except exceptions.AuthenticationFailed:
            return None
