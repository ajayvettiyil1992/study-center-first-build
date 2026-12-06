from django.contrib import admin

from .models import AllowedUser, BillingTerms, FeeEntry, FeeStatement, SpaceBillingPlan

admin.site.register(BillingTerms)
admin.site.register(SpaceBillingPlan)
admin.site.register(AllowedUser)
admin.site.register(FeeStatement)
admin.site.register(FeeEntry)
