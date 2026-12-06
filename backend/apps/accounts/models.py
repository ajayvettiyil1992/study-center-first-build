from django.contrib.auth.base_user import AbstractBaseUser, BaseUserManager
from django.contrib.auth.models import PermissionsMixin
from django.core.exceptions import ValidationError
from django.db import models
from django.db.models.functions import Lower
from django.utils import timezone

from apps.core.models import TimeStampedModel, UUIDModel

from .roles import SCOPE_ANY, SCOPE_BRANCH, SCOPE_ORGANIZATION


class UserManager(BaseUserManager):
    use_in_migrations = True

    def _create_user(self, email, password, **extra):
        if not email:
            raise ValueError("Email is required")
        email = self.normalize_email(email).lower()
        user = self.model(email=email, **extra)
        user.set_password(password)
        user.save(using=self._db)
        return user

    def create_user(self, email, password=None, **extra):
        extra.setdefault("is_staff", False)
        extra.setdefault("is_superuser", False)
        return self._create_user(email, password, **extra)

    def create_superuser(self, email, password=None, **extra):
        extra["is_staff"] = True
        extra["is_superuser"] = True
        return self._create_user(email, password, **extra)

    def get_by_natural_key(self, username):
        # Natural keys (createsuperuser, fixtures) refer to platform accounts.
        return self.get(email__iexact=username, organization__isnull=True)


class User(UUIDModel, AbstractBaseUser, PermissionsMixin):
    """Platform user. `is_superuser` = Super Admin. Staff roles come from StaffAssignment."""

    email = models.EmailField(max_length=254)
    # Customer accounts belong to one organization's site; NULL = platform account (see apps.tenancy.accounts).
    organization = models.ForeignKey("organizations.Organization", on_delete=models.CASCADE, null=True, blank=True,
                                     related_name="accounts")
    full_name = models.CharField(max_length=150)
    phone = models.CharField(max_length=20, blank=True)
    is_active = models.BooleanField(default=True)
    is_staff = models.BooleanField(default=False, help_text="Can log into the Django admin site.")
    date_joined = models.DateTimeField(default=timezone.now)
    updated_at = models.DateTimeField(auto_now=True)

    objects = UserManager()

    USERNAME_FIELD = "email"
    EMAIL_FIELD = "email"
    REQUIRED_FIELDS = ["full_name"]

    class Meta:
        constraints = [
            models.UniqueConstraint(Lower("email"), models.F("organization"), name="user_email_ci_unique_per_org",
                                    nulls_distinct=False),
        ]
        ordering = ["full_name"]

    def __str__(self) -> str:
        return self.email

    def clean(self):
        super().clean()
        self.email = self.__class__.objects.normalize_email(self.email).lower()


class Permission(UUIDModel):
    codename = models.CharField(max_length=64, unique=True)
    description = models.CharField(max_length=255, blank=True)

    class Meta:
        ordering = ["codename"]

    def __str__(self) -> str:
        return self.codename


class Role(UUIDModel):
    SCOPE_CHOICES = [
        (SCOPE_ORGANIZATION, "Organization-wide"),
        (SCOPE_BRANCH, "Branch"),
        (SCOPE_ANY, "Organization or branch"),
    ]
    code = models.SlugField(max_length=64, unique=True)
    name = models.CharField(max_length=100)
    scope = models.CharField(max_length=20, choices=SCOPE_CHOICES)
    is_system = models.BooleanField(default=False)
    permissions = models.ManyToManyField(Permission, related_name="roles", blank=True)

    class Meta:
        ordering = ["name"]

    def __str__(self) -> str:
        return self.name


class StaffAssignment(TimeStampedModel):
    """Grants `role` to `user` within an organization, optionally narrowed to one branch."""

    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="assignments")
    organization = models.ForeignKey(
        "organizations.Organization", on_delete=models.CASCADE, related_name="staff_assignments"
    )
    branch = models.ForeignKey(
        "branches.Branch", on_delete=models.CASCADE, null=True, blank=True, related_name="staff_assignments"
    )
    role = models.ForeignKey(Role, on_delete=models.PROTECT, related_name="assignments")
    is_active = models.BooleanField(default=True)
    created_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")

    scope_org_field = "organization_id"
    scope_branch_field = "branch_id"

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["user", "organization", "branch", "role"],
                name="staff_assignment_unique",
                nulls_distinct=False,
            )
        ]
        indexes = [models.Index(fields=["user", "is_active"])]
        ordering = ["-created_at"]

    def __str__(self) -> str:
        where = self.branch.name if self.branch_id else "all branches"
        return f"{self.user} · {self.role} · {where}"

    def clean(self):
        if self.role_id:
            if self.role.scope == SCOPE_BRANCH and not self.branch_id:
                raise ValidationError({"branch": "This role must be assigned to a specific branch."})
            if self.role.scope == SCOPE_ORGANIZATION and self.branch_id:
                raise ValidationError({"branch": "This role applies to the whole organization."})
        if self.branch_id and self.organization_id and self.branch.organization_id != self.organization_id:
            raise ValidationError({"branch": "Branch does not belong to the selected organization."})

    def get_scope_ids(self):
        return self.organization_id, self.branch_id


class ExternalLogin(TimeStampedModel):
    """An outside identity (e.g. a Google account) that signs in as `user`.

    Keyed on the provider's stable subject id, so a later change of the Google address still finds the
    account. One Google account may sign in to several organizations' sites, each with its own account.
    """

    GOOGLE = "google"

    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="external_logins")
    provider = models.CharField(max_length=20)
    subject = models.CharField(max_length=255)
    email = models.EmailField(max_length=254, blank=True)
    last_used_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["provider", "subject", "user"], name="external_login_unique")]
        indexes = [models.Index(fields=["provider", "subject"])]

    def __str__(self) -> str:
        return f"{self.provider}:{self.email or self.subject} → {self.user}"
