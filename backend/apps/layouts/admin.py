from django.contrib import admin

from .models import Layout, LayoutVersion, SeatingTemplate, TemplateVersion

for model in (Layout, LayoutVersion, SeatingTemplate, TemplateVersion):
    admin.site.register(model)
