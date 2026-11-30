"""Websocket middleware: organization site resolution, same-origin check and optional JWT (`?token=`)."""

from urllib.parse import parse_qs, urlparse

from channels.db import database_sync_to_async
from django.contrib.auth.models import AnonymousUser


@database_sync_to_async
def _user_for(token: str):
    from rest_framework_simplejwt.authentication import JWTAuthentication
    from rest_framework_simplejwt.exceptions import InvalidToken, TokenError

    auth = JWTAuthentication()
    try:
        return auth.get_user(auth.get_validated_token(token))
    except (InvalidToken, TokenError):
        return AnonymousUser()


@database_sync_to_async
def _resolve(host: str):
    from apps.tenancy.resolver import resolve

    return resolve(host)


def _header(scope, name: bytes) -> str:
    for key, value in scope.get("headers", []):
        if key == name:
            return value.decode("latin-1")
    return ""


class JWTQueryAuthMiddleware:
    def __init__(self, inner):
        self.inner = inner

    async def __call__(self, scope, receive, send):
        host = _header(scope, b"host")
        origin = _header(scope, b"origin")
        # Browsers always send Origin: it must be this very site (no cross-site subscriptions).
        if origin and urlparse(origin).netloc.lower() != host.lower():
            return await _deny(send)
        result = await _resolve(host)
        if not result.known:
            return await _deny(send)
        token = parse_qs(scope.get("query_string", b"").decode()).get("token", [None])[0]
        scope = dict(scope, user=await _user_for(token) if token else AnonymousUser(), tenant=result.organization)
        return await self.inner(scope, receive, send)


async def _deny(send):
    await send({"type": "websocket.close", "code": 4403})
