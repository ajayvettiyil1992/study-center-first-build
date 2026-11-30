from django.contrib import admin

from .models import Facility, Floor, Room, Seat, SeatCategory, StudyZone

for model in (Facility, SeatCategory, Floor, Room, StudyZone, Seat):
    admin.site.register(model)
