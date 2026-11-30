from django.contrib import admin

from .models import Branch, BranchSetting, OperatingHours

admin.site.register(Branch)
admin.site.register(BranchSetting)
admin.site.register(OperatingHours)
