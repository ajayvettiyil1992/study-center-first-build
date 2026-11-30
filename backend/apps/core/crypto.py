"""Symmetric encryption for secrets stored in the database (e.g. an organization's gateway keys).

Uses Fernet (AES-128-CBC + HMAC-SHA256). The key comes from FIELD_ENCRYPTION_KEY; if unset it is
derived from SECRET_KEY, which means rotating SECRET_KEY would make stored secrets unreadable:
set FIELD_ENCRYPTION_KEY explicitly in production (see docs/deployment).
"""

import base64
import hashlib

from cryptography.fernet import Fernet, InvalidToken
from django.conf import settings


def _fernet() -> Fernet:
    key = settings.FIELD_ENCRYPTION_KEY
    if not key:
        key = base64.urlsafe_b64encode(hashlib.sha256(("scp-fields:" + settings.SECRET_KEY).encode()).digest())
    return Fernet(key)


def encrypt(value: str) -> str:
    return _fernet().encrypt(value.encode()).decode() if value else ""


def decrypt(value: str) -> str:
    if not value:
        return ""
    try:
        return _fernet().decrypt(value.encode()).decode()
    except InvalidToken as exc:
        raise ValueError("Stored secret cannot be decrypted (was FIELD_ENCRYPTION_KEY changed?)") from exc
