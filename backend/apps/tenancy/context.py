"""Which organization's site the current request is on.

The tenancy middleware sets this once per request (or websocket connection). Querysets anywhere can
then scope themselves with `current_organization()` without passing the request around.
`None` means the platform's main site (or a single-site install with no domains configured).
"""

from __future__ import annotations

import contextvars
from contextlib import contextmanager

_current = contextvars.ContextVar("current_organization", default=None)


def current_organization():
    return _current.get()


def current_organization_id():
    org = _current.get()
    return org.id if org is not None else None


def set_current_organization(org):
    return _current.set(org)


def reset_current_organization(token) -> None:
    _current.reset(token)


def site_filter(org_field: str):
    """Q() limiting a public queryset to the current site.

    On an organization's site: only that organization. On the platform's main site: organizations
    that chose to be listed there.
    """
    from django.db.models import Q

    org = _current.get()
    if org is not None:
        return Q(**{org_field: org.id})
    return ~Q(**{f"{org_field.removesuffix('_id').removesuffix('__id')}__site_settings__list_on_platform": False})


@contextmanager
def use_organization(org):
    token = _current.set(org)
    try:
        yield org
    finally:
        _current.reset(token)
