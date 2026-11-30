from django.core.management.base import BaseCommand

from apps.accounts.models import Permission, Role
from apps.accounts.roles import sync_roles


class Command(BaseCommand):
    help = "Create or update the system roles and permission matrix."

    def handle(self, *args, **options):
        sync_roles(Role, Permission)
        msg = f"Synced {Role.objects.count()} roles, {Permission.objects.count()} permissions."
        self.stdout.write(self.style.SUCCESS(msg))
