from django.contrib import admin

from .models import Organization, OrganizationSetting

admin.site.register(Organization)
admin.site.register(OrganizationSetting)
