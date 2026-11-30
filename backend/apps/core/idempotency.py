"""`Idempotency-Key` support for mutating booking and payment endpoints.

A retried request with the same key (same user, same endpoint) gets the original response replayed
instead of creating a second booking or payment order.
"""

from collections.abc import Callable

from django.db import IntegrityError, transaction
from rest_framework.response import Response

HEADER = "HTTP_IDEMPOTENCY_KEY"


def idempotent(request, endpoint: str, handler: Callable[[], Response]) -> Response:
    key = (request.META.get(HEADER) or "").strip()[:80]
    user = request.user
    if not key or not user.is_authenticated:
        return handler()
    from apps.bookings.models import IdempotencyRecord

    found = IdempotencyRecord.objects.filter(user=user, key=key, endpoint=endpoint).first()
    if found:
        response = Response(found.response, status=found.status_code)
        response["Idempotent-Replayed"] = "true"
        return response
    response = handler()
    if response.status_code < 500:
        try:
            with transaction.atomic():
                IdempotencyRecord.objects.create(user=user, key=key, endpoint=endpoint,
                                                 status_code=response.status_code, response=_jsonable(response.data))
        except IntegrityError:  # a concurrent duplicate finished first; its response stands
            pass
    return response


def _jsonable(data):
    import json

    from rest_framework.utils.encoders import JSONEncoder

    return json.loads(json.dumps(data, cls=JSONEncoder))
