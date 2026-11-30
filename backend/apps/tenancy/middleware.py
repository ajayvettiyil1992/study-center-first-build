"""Resolves the organization for each request from its Host header.

Runs before everything else. It is also the host gatekeeper: Django's ALLOWED_HOSTS is `*` so that
verified custom domains work without a redeploy, and this middleware refuses any host that is not a
platform host, a platform subdomain or a verified custom domain.
"""

from django.http import JsonResponse

from .context import reset_current_organization, set_current_organization
from .resolver import resolve

ALWAYS_ALLOWED = ("/api/v1/health/",)


class TenantMiddleware:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        if request.path.startswith(ALWAYS_ALLOWED):  # load-balancer probes use IPs or internal names
            request.tenant = None
            return self.get_response(request)
        result = resolve(request.get_host())
        if not result.known:
            return JsonResponse({"error": {"code": "unknown_site", "message": result.reason}}, status=404)
        org = result.organization
        if org is not None and (org.status != "active" or org.deleted_at is not None):
            return JsonResponse({"error": {"code": "site_unavailable",
                                           "message": "This site is currently unavailable."}}, status=403)
        request.tenant = org
        token = set_current_organization(org)
        try:
            return self.get_response(request)
        finally:
            reset_current_organization(token)
