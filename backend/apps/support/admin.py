from django.contrib import admin

from .models import Ticket, TicketMessage


class MessageInline(admin.TabularInline):
    model = TicketMessage
    extra = 0
    fields = ["created_at", "author", "kind", "from_handler", "body"]
    readonly_fields = fields


@admin.register(Ticket)
class TicketAdmin(admin.ModelAdmin):
    list_display = ["reference", "kind", "subject", "organization", "status", "raised_by", "last_message_at"]
    list_filter = ["kind", "status", "category"]
    search_fields = ["reference", "subject", "raised_by__email"]
    raw_id_fields = ["organization", "branch", "booking", "raised_by"]
    inlines = [MessageInline]
