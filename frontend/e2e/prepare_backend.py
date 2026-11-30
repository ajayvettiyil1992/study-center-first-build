"""Prepares the dedicated E2E database: create if missing, migrate, seed [DEMO] data + E2E admin.

Run with the backend directory as the working directory (Playwright's webServer does this).
"""

import os
import sys
from urllib.parse import urlparse

import psycopg

sys.path.insert(0, os.getcwd())
os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings.dev")

url = urlparse(os.environ["DATABASE_URL"])
name = url.path.lstrip("/")
if not name.endswith("_e2e"):
    sys.exit(f"Refusing to prepare non-E2E database {name!r}")
with psycopg.connect(dbname="postgres", user=url.username, password=url.password, host=url.hostname,
                     port=url.port, autocommit=True) as conn:
    if not conn.execute("SELECT 1 FROM pg_database WHERE datname = %s", [name]).fetchone():
        conn.execute(f'CREATE DATABASE "{name}"')
        print(f"Created database {name}")

import django  # noqa: E402

django.setup()
from django.core.management import call_command  # noqa: E402

call_command("migrate", interactive=False, verbosity=0)
call_command("seed_demo", admin_email=os.environ["E2E_ADMIN_EMAIL"], admin_password=os.environ["E2E_ADMIN_PASSWORD"])
