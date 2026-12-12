from datetime import timedelta

from django.conf import settings
from django.contrib.auth.models import update_last_login
from django.core.cache import cache
from django.utils import timezone
from drf_spectacular.utils import extend_schema, inline_serializer
from rest_framework import generics, mixins, serializers, status, viewsets
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework_simplejwt.backends import TokenBackend
from rest_framework_simplejwt.exceptions import TokenBackendError, TokenError
from rest_framework_simplejwt.serializers import TokenRefreshSerializer
from rest_framework_simplejwt.token_blacklist.models import BlacklistedToken
from rest_framework_simplejwt.tokens import RefreshToken

from apps.audit import services as audit
from apps.core.viewsets import ScopedModelViewSet

from . import rbac
from .models import Role, StaffAssignment, User
from .serializers import (
    ChangePasswordSerializer,
    LoginSerializer,
    RegisterSerializer,
    RoleSerializer,
    StaffAssignmentSerializer,
    UserSerializer,
)

COOKIE = settings.AUTH_REFRESH_COOKIE


def _set_refresh_cookie(response, refresh: str) -> None:
    response.set_cookie(
        COOKIE["name"],
        refresh,
        max_age=int(settings.SIMPLE_JWT["REFRESH_TOKEN_LIFETIME"].total_seconds()),
        path=COOKIE["path"],
        secure=COOKIE["secure"],
        httponly=COOKIE["httponly"],
        samesite=COOKIE["samesite"],
    )


def _clear_refresh_cookie(response) -> None:
    response.delete_cookie(COOKIE["name"], path=COOKIE["path"], samesite=COOKIE["samesite"])


def _site_allows(request, user) -> bool:
    from apps.tenancy.accounts import can_use_site

    return can_use_site(user, getattr(request, "tenant", None))


def account_type(user) -> str:
    from apps.onboarding.services import account_type as kind

    return kind(user)


def me_payload(user) -> dict:
    return {
        **UserSerializer(user).data,
        "is_staff_member": rbac.is_staff_member(user),
        "has_password": user.has_usable_password(),
        "assignments": rbac.effective_permissions(user),
        "account_type": account_type(user),
    }


AccessResponse = inline_serializer("AccessResponse", {"access": serializers.CharField()})


class RegisterView(generics.CreateAPIView):
    serializer_class = RegisterSerializer
    permission_classes = [AllowAny]
    authentication_classes: list = []
    throttle_scope = "auth"

    @extend_schema(tags=["auth"])
    def post(self, request, *args, **kwargs):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        user = serializer.save()
        audit.record(request, "register", user)
        refresh = RefreshToken.for_user(user)
        response = Response({"access": str(refresh.access_token), "user": me_payload(user)}, status=201)
        _set_refresh_cookie(response, str(refresh))
        return response


class LoginView(APIView):
    permission_classes = [AllowAny]
    authentication_classes: list = []
    throttle_scope = "auth"

    @extend_schema(request=LoginSerializer, responses={200: AccessResponse}, tags=["auth"])
    def post(self, request):
        serializer = LoginSerializer(data=request.data, context={"request": request})
        serializer.is_valid(raise_exception=True)
        user = serializer.validated_data["user"]
        refresh = RefreshToken.for_user(user)
        update_last_login(None, user)
        response = Response({"access": str(refresh.access_token), "user": me_payload(user)})
        _set_refresh_cookie(response, str(refresh))
        return response


def _revoked_key(jti: str) -> str:
    return f"auth:revoked:{jti}"


def _grace_reissue(token: str):
    """Re-issue a session for a refresh token rotated moments ago (see `RefreshView`); None if not eligible."""
    grace = settings.AUTH_REFRESH_REUSE_GRACE_SECONDS
    if grace <= 0:
        return None
    try:
        payload = TokenBackend(
            settings.SIMPLE_JWT.get("ALGORITHM", "HS256"), settings.SIMPLE_JWT.get("SIGNING_KEY") or settings.SECRET_KEY
        ).decode(token, verify=True)  # signature + expiry checked; blacklist deliberately not consulted here
    except TokenBackendError:
        return None
    jti = payload.get("jti")
    if payload.get("token_type") != "refresh" or not jti or cache.get(_revoked_key(jti)):
        return None
    rotated_recently = BlacklistedToken.objects.filter(
        token__jti=jti, blacklisted_at__gte=timezone.now() - timedelta(seconds=grace)
    ).exists()
    if not rotated_recently:
        return None
    user = User.objects.filter(pk=payload.get(settings.SIMPLE_JWT["USER_ID_CLAIM"]), is_active=True).first()
    return user


class RefreshView(APIView):
    """Rotates the refresh cookie and returns a new access token.

    Rotation blacklists the presented token. If the response is lost (tab closed, page reloaded while
    the request was in flight) the browser keeps the old cookie and would be logged out. To avoid that,
    a token rotated within AUTH_REFRESH_REUSE_GRACE_SECONDS may be exchanged again. Tokens revoked
    by logout are never accepted.
    """

    permission_classes = [AllowAny]
    authentication_classes: list = []
    throttle_scope = "auth_refresh"

    @extend_schema(request=None, responses={200: AccessResponse}, tags=["auth"])
    def post(self, request):
        token = request.COOKIES.get(COOKIE["name"])
        if not token:
            return Response(
                {"error": {"code": "not_authenticated", "message": "No refresh token."}},
                status=status.HTTP_401_UNAUTHORIZED,
            )
        serializer = TokenRefreshSerializer(data={"refresh": token})
        try:
            serializer.is_valid(raise_exception=True)
        except Exception:  # noqa: BLE001 - invalid, expired or blacklisted
            user = _grace_reissue(token)
            reissued = RefreshToken.for_user(user) if user is not None and _site_allows(request, user) else None
            if reissued is not None:
                response = Response({"access": str(reissued.access_token)})
                _set_refresh_cookie(response, str(reissued))
                return response
            response = Response(
                {"error": {"code": "not_authenticated", "message": "Session expired. Please sign in again."}},
                status=status.HTTP_401_UNAUTHORIZED,
            )
            _clear_refresh_cookie(response)
            return response
        data = serializer.validated_data
        # The cookie is per host, but check anyway: a session never crosses into another organization's site.
        try:
            user_id = RefreshToken(data.get("refresh", token), verify=False)[settings.SIMPLE_JWT["USER_ID_CLAIM"]]
        except TokenError:
            user_id = None
        owner = User.objects.filter(pk=user_id, is_active=True).first()
        if owner is None or not _site_allows(request, owner):
            response = Response({"error": {"code": "not_authenticated", "message": "Please sign in on this site."}},
                                status=status.HTTP_401_UNAUTHORIZED)
            _clear_refresh_cookie(response)
            return response
        response = Response({"access": data["access"]})
        if "refresh" in data:
            _set_refresh_cookie(response, data["refresh"])
        return response


class LogoutView(APIView):
    permission_classes = [AllowAny]
    authentication_classes: list = []

    @extend_schema(request=None, responses={204: None}, tags=["auth"])
    def post(self, request):
        token = request.COOKIES.get(COOKIE["name"])
        if token:
            try:
                refresh = RefreshToken(token)
                # Mark as revoked (not merely rotated) so the reuse grace window can never revive it.
                cache.set(_revoked_key(refresh["jti"]), True, timeout=settings.AUTH_REFRESH_REUSE_GRACE_SECONDS + 60)
                refresh.blacklist()
            except TokenError:
                pass
        response = Response(status=status.HTTP_204_NO_CONTENT)
        _clear_refresh_cookie(response)
        return response


class MeView(APIView):
    permission_classes = [IsAuthenticated]

    @extend_schema(responses={200: UserSerializer}, tags=["auth"])
    def get(self, request):
        return Response(me_payload(request.user))

    @extend_schema(request=UserSerializer, responses={200: UserSerializer}, tags=["auth"])
    def patch(self, request):
        serializer = UserSerializer(request.user, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response(me_payload(request.user))


class ChangePasswordView(APIView):
    permission_classes = [IsAuthenticated]
    throttle_scope = "auth"

    @extend_schema(request=ChangePasswordSerializer, responses={204: None}, tags=["auth"])
    def post(self, request):
        serializer = ChangePasswordSerializer(data=request.data, context={"request": request})
        serializer.is_valid(raise_exception=True)
        request.user.set_password(serializer.validated_data["new_password"])
        request.user.save(update_fields=["password", "updated_at"])
        audit.record(request, "change_password", request.user)
        return Response(status=status.HTTP_204_NO_CONTENT)


class RoleViewSet(mixins.ListModelMixin, viewsets.GenericViewSet):
    queryset = Role.objects.prefetch_related("permissions")
    serializer_class = RoleSerializer
    pagination_class = None

    def get_queryset(self):
        if not rbac.is_staff_member(self.request.user):
            return Role.objects.none()
        return super().get_queryset()


class StaffAssignmentViewSet(ScopedModelViewSet):
    queryset = StaffAssignment.objects.select_related("user", "organization", "branch", "role")
    serializer_class = StaffAssignmentSerializer
    view_permission = "staff.view"
    manage_permission = "staff.manage"
    filterset_fields = ["organization", "branch", "role__code", "is_active"]
    search_fields = ["user__email", "user__full_name"]
    ordering_fields = ["created_at", "user__full_name"]

    def extra_create_kwargs(self):
        return {"created_by": self.request.user}

    def perform_destroy(self, instance):
        if instance.user_id == self.request.user.id and not self.request.user.is_superuser:
            from rest_framework.exceptions import ValidationError

            raise ValidationError({"non_field_errors": ["You cannot revoke your own assignment."]})
        super().perform_destroy(instance)
