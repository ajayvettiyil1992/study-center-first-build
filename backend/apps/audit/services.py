import datetime
import decimal
import uuid

from django.db import models

from .models import AuditLog


def _jsonable(value):
    if isinstance(value, (uuid.UUID, decimal.Decimal)):
        return str(value)
    if isinstance(value, (datetime.date, datetime.time, datetime.datetime)):
        return value.isoformat()
    if isinstance(value, models.Model):
        return str(value.pk)
    if isinstance(value, (list, tuple, set)):
        return [_jsonable(v) for v in value]
    if isinstance(value, dict):
        return {k: _jsonable(v) for k, v in value.items()}
    return value


def snapshot(instance: models.Model) -> dict:
    """Concrete, non-M2M field values keyed by attname."""
    return {f.attname: _jsonable(getattr(instance, f.attname)) for f in instance._meta.concrete_fields}


def diff(before: dict, after: dict) -> dict:
    ignored = {"updated_at", "created_at"}
    return {
        k: {"from": before.get(k), "to": v}
        for k, v in after.items()
        if k not in ignored and before.get(k) != v
    }


def _client_ip(request):
    if request is None:
        return None
    forwarded = request.META.get("HTTP_X_FORWARDED_FOR")
    return (forwarded.split(",")[0].strip() if forwarded else request.META.get("REMOTE_ADDR")) or None


def record(request, action: str, instance: models.Model, changes: dict | None = None) -> AuditLog:
    org_id, branch_id = instance.get_scope_ids() if hasattr(instance, "get_scope_ids") else (None, None)
    user = getattr(request, "user", None)
    return AuditLog.objects.create(
        actor=user if user is not None and user.is_authenticated else None,
        organization_id=org_id,
        branch_id=branch_id,
        action=action,
        entity_type=instance._meta.label_lower,
        entity_id=str(instance.pk),
        entity_repr=str(instance)[:255],
        changes=changes or {},
        ip_address=_client_ip(request),
        user_agent=(request.META.get("HTTP_USER_AGENT", "")[:255] if request is not None else ""),
    )
