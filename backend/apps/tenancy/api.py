"""Site configuration (public), organization domains, branding and organization-wide booking policy."""

from django.conf import settings
from django.shortcuts import get_object_or_404
from drf_spectacular.utils import extend_schema
from rest_framework import serializers
from rest_framework.exceptions import PermissionDenied
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts import rbac
from apps.audit import services as audit
from apps.organizations.models import Organization

from . import services
from .models import OrganizationDomain, SiteSettings

NOT_FOUND = {"error": {"code": "not_found", "message": "Not found."}}


def _error(exc: services.DomainError):
    return Response({"error": {"code": "validation_error", "message": "Invalid input.",
                               "fields": {exc.field: [str(exc)]}}}, status=400)


def google_enabled() -> bool:
    from apps.accounts.google import enabled

    return enabled()


def branding_payload(org, request=None) -> dict:
    site = SiteSettings.objects.filter(organization=org).first() or SiteSettings(organization=org)
    def url(f):
        if not f:
            return None
        return request.build_absolute_uri(f.url) if request is not None else f.url

    logo = url(site.logo)
    return {
        "name": site.name, "tagline": site.tagline, "hero_title": site.hero_title,
        "hero_subtitle": site.hero_subtitle, "logo_url": logo, "primary_color": site.primary_color,
        "support_email": site.support_email or org.email, "support_phone": site.support_phone or org.phone,
        "signin_photo_url": url(site.signin_photo),
    }


class SiteView(APIView):
    """`GET /site/`: which site this is, for the SPA to brand itself before anything else loads."""

    permission_classes = [AllowAny]
    authentication_classes: list = []

    @extend_schema(responses={200: dict}, tags=["site"])
    def get(self, request):
        org = getattr(request, "tenant", None)
        if org is None:
            return Response({"mode": "platform", "dedicated": False, "organization": None,
                             "branding": {"name": settings.PLATFORM_NAME, "tagline": "", "hero_title": "",
                                          "hero_subtitle": "", "logo_url": None, "primary_color": "#11105b",
                                          "support_email": "", "support_phone": "", "signin_photo_url": None},
                             "platform_domain": settings.PLATFORM_DOMAIN, "google_sign_in": google_enabled()})
        return Response({
            "mode": "organization", "dedicated": bool(settings.DEDICATED_ORGANIZATION),
            "organization": {"id": str(org.id), "name": org.name, "slug": org.slug, "business_type": org.business_type},
            "branding": branding_payload(org, request), "primary_url": services.primary_url(org),
            "platform_domain": settings.PLATFORM_DOMAIN, "google_sign_in": google_enabled(),
        })


class DomainCheckView(APIView):
    """For Caddy's on-demand TLS `ask` hook: 200 only for hosts this platform serves."""

    permission_classes = [AllowAny]
    authentication_classes: list = []
    throttle_classes: list = []

    @extend_schema(responses={200: dict, 404: dict}, tags=["site"])
    def get(self, request):
        from .resolver import platform_hosts, resolve

        domain = services.normalise_domain(request.query_params.get("domain", ""))
        if not domain:
            return Response(NOT_FOUND, status=404)
        if domain in platform_hosts():
            return Response({"ok": True})
        result = resolve(domain)
        return Response({"ok": True}) if result.known and result.organization else Response(NOT_FOUND, status=404)


# ── organization admin ───────────────────────────────────────────────────
def _org(request, pk, manage=True):
    org = Organization.objects.filter(pk=pk).filter(rbac.scope_for(request.user, "organization.view").q("id", None)
                                                    ).first()
    if org is None:
        return None
    if manage and not rbac.has_perm(request.user, "organization.manage", org.id, None):
        raise PermissionDenied("Only organization administrators can change the site.")
    return org


class DomainSerializer(serializers.ModelSerializer):
    is_verified = serializers.BooleanField(read_only=True)
    url = serializers.CharField(read_only=True)
    dns = serializers.SerializerMethodField()

    class Meta:
        model = OrganizationDomain
        fields = ["id", "domain", "kind", "is_primary", "is_verified", "verified_at", "last_checked_at",
                  "last_check_error", "url", "dns"]

    def get_dns(self, obj):
        if obj.kind == OrganizationDomain.Kind.SUBDOMAIN:
            return None
        return {
            "verification": {"type": "TXT", "name": obj.verification_record, "value": obj.verification_token},
            "routing": {"type": "CNAME", "name": obj.domain, "value": settings.CUSTOM_DOMAIN_TARGET,
                        "note": "For an apex domain (no www.) use an A/ALIAS record to the platform's IP instead."},
        }


class DomainListView(APIView):
    @extend_schema(responses={200: DomainSerializer(many=True)}, tags=["site"])
    def get(self, request, pk):
        org = _org(request, pk, manage=False)
        if org is None:
            return Response(NOT_FOUND, status=404)
        services.ensure_site(org)
        return Response(DomainSerializer(org.domains.all(), many=True).data)

    @extend_schema(request=dict, responses={201: DomainSerializer}, tags=["site"])
    def post(self, request, pk):
        org = _org(request, pk)
        if org is None:
            return Response(NOT_FOUND, status=404)
        try:
            row = services.add_custom_domain(org, str(request.data.get("domain", "")))
        except services.DomainError as exc:
            return _error(exc)
        except Exception as exc:  # noqa: BLE001 - model validation
            return _error(services.DomainError(getattr(exc, "messages", [str(exc)])[0]))
        audit.record(request, "add_domain", org, {"domain": row.domain})
        return Response(DomainSerializer(row).data, status=201)


class DomainDetailView(APIView):
    def _row(self, request, domain_id):
        row = get_object_or_404(OrganizationDomain.objects.select_related("organization"), pk=domain_id)
        if _org(request, row.organization_id) is None:
            return None
        return row

    @extend_schema(responses={204: None}, tags=["site"])
    def delete(self, request, domain_id):
        row = self._row(request, domain_id)
        if row is None:
            return Response(NOT_FOUND, status=404)
        try:
            services.remove_domain(row)
        except services.DomainError as exc:
            return _error(exc)
        audit.record(request, "remove_domain", row.organization, {"domain": row.domain})
        return Response(status=204)

    @extend_schema(request=None, responses={200: DomainSerializer}, tags=["site"])
    def post(self, request, domain_id, action):
        row = self._row(request, domain_id)
        if row is None:
            return Response(NOT_FOUND, status=404)
        try:
            if action == "verify":
                row = services.verify_domain(row)
            elif action == "make-primary":
                row = services.make_primary(row)
            else:
                return Response(NOT_FOUND, status=404)
        except services.DomainError as exc:
            return _error(exc)
        audit.record(request, f"domain_{action}", row.organization, {"domain": row.domain})
        return Response(DomainSerializer(row).data)


class SiteSettingsSerializer(serializers.ModelSerializer):
    logo_url = serializers.SerializerMethodField()
    remove_logo = serializers.BooleanField(write_only=True, required=False)
    signin_photo_url = serializers.SerializerMethodField()
    remove_signin_photo = serializers.BooleanField(write_only=True, required=False)

    class Meta:
        model = SiteSettings
        fields = ["display_name", "tagline", "hero_title", "hero_subtitle", "logo", "logo_url", "remove_logo",
                  "signin_photo", "signin_photo_url", "remove_signin_photo", "primary_color", "support_email", "support_phone", "default_timezone", "default_currency",
                  "list_on_platform"]
        extra_kwargs = {"logo": {"write_only": True, "required": False},
                        "signin_photo": {"write_only": True, "required": False}}

    def get_logo_url(self, obj):
        request = self.context.get("request")
        if not obj.logo:
            return None
        return request.build_absolute_uri(obj.logo.url) if request else obj.logo.url

    def get_signin_photo_url(self, obj):
        request = self.context.get("request")
        if not obj.signin_photo:
            return None
        return request.build_absolute_uri(obj.signin_photo.url) if request else obj.signin_photo.url

    def validate_signin_photo(self, value):
        if value and value.size > 5 * 1024 * 1024:
            raise serializers.ValidationError("The photo must be under 5 MB.")
        return value

    def validate_logo(self, value):
        if value and value.size > 1024 * 1024:
            raise serializers.ValidationError("The logo must be under 1 MB.")
        return value

    def validate_default_timezone(self, value):
        from apps.branches.models import validate_timezone

        validate_timezone(value)
        return value

    def validate_default_currency(self, value):
        if len(value) != 3 or not value.isalpha():
            raise serializers.ValidationError("Use a 3-letter ISO currency code.")
        return value.upper()


class SiteSettingsView(APIView):
    parser_classes = [JSONParser, MultiPartParser, FormParser]

    @extend_schema(responses={200: SiteSettingsSerializer}, tags=["site"])
    def get(self, request, pk):
        org = _org(request, pk, manage=False)
        if org is None:
            return Response(NOT_FOUND, status=404)
        services.ensure_site(org)
        return Response(SiteSettingsSerializer(org.site_settings, context={"request": request}).data)

    @extend_schema(request=SiteSettingsSerializer, responses={200: SiteSettingsSerializer}, tags=["site"])
    def patch(self, request, pk):
        org = _org(request, pk)
        if org is None:
            return Response(NOT_FOUND, status=404)
        services.ensure_site(org)
        site = org.site_settings
        s = SiteSettingsSerializer(site, data=request.data, partial=True, context={"request": request})
        s.is_valid(raise_exception=True)
        if s.validated_data.pop("remove_logo", False) and site.logo:
            site.logo.delete(save=False)
            site.logo = None
        if s.validated_data.pop("remove_signin_photo", False) and site.signin_photo:
            site.signin_photo.delete(save=False)
            site.signin_photo = None
        s.save()
        audit.record(request, "update_site_settings", org, {k: str(v) for k, v in s.validated_data.items()
                                                             if k not in ("logo", "signin_photo")})
        return Response(SiteSettingsSerializer(site, context={"request": request}).data)


class OrganizationBookingPolicyView(APIView):
    """Organization-wide booking policy defaults; each branch inherits them and may override."""

    @extend_schema(responses={200: dict}, tags=["site"])
    def get(self, request, pk):
        from apps.bookings.policy import DEFAULTS, organization_policy

        org = _org(request, pk, manage=False)
        if org is None:
            return Response(NOT_FOUND, status=404)
        return Response({"policy": organization_policy(org.id), "defaults": DEFAULTS})

    @extend_schema(request=dict, responses={200: dict}, tags=["site"])
    def put(self, request, pk):
        from apps.bookings.policy import DEFAULTS, clean_policy, organization_policy
        from apps.organizations.models import OrganizationSetting

        org = _org(request, pk)
        if org is None:
            return Response(NOT_FOUND, status=404)
        clean, errors = clean_policy(request.data.get("policy", request.data))
        if errors:
            raise serializers.ValidationError(errors)
        setting, _ = OrganizationSetting.objects.get_or_create(organization=org, key="booking_policy",
                                                               defaults={"value": {}})
        setting.value = {**(setting.value if isinstance(setting.value, dict) else {}), **clean}
        setting.save(update_fields=["value", "updated_at"])
        audit.record(request, "update_org_booking_policy", org, {"booking_policy": clean})
        return Response({"policy": organization_policy(org.id), "defaults": DEFAULTS})
