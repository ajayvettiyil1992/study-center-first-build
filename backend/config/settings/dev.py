from .base import *  # noqa: F401,F403
from .base import env

DEBUG = env.bool("DJANGO_DEBUG", default=True)
AUTH_REFRESH_COOKIE["secure"] = env.bool("AUTH_COOKIE_SECURE", default=False)  # noqa: F405

# Daphne's `runserver` speaks ASGI, so websockets (/ws/...) work in development too.
INSTALLED_APPS = ["daphne", *INSTALLED_APPS]  # noqa: F405
PUBLIC_URL_SCHEME = env("PUBLIC_URL_SCHEME", default="http")
PUBLIC_URL_PORT = env("PUBLIC_URL_PORT", default="5173")  # acme.localhost:5173 in development
