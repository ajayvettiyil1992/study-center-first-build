from django.contrib.auth import authenticate, password_validation
from django.db import IntegrityError
from rest_framework import serializers

from apps.core.viewsets import ImmutableParentMixin, ScopedRelatedFieldsMixin

from .models import Role, StaffAssignment, User
from .roles import SCOPE_BRANCH, SCOPE_ORGANIZATION


class UserSerializer(serializers.ModelSerializer):
    class Meta:
        model = User
        fields = ["id", "email", "full_name", "phone", "is_superuser", "organization", "date_joined"]
        read_only_fields = ["id", "email", "is_superuser", "organization", "date_joined"]


def _site():
    from apps.tenancy.context import current_organization

    return current_organization()


class RegisterSerializer(serializers.ModelSerializer):
    password = serializers.CharField(write_only=True, style={"input_type": "password"})

    class Meta:
        model = User
        fields = ["id", "email", "full_name", "phone", "password"]
        read_only_fields = ["id"]

    def validate_email(self, value):
        # Accounts are per site (decision 3b): the same email may register with several organizations.
        value = value.strip().lower()
        site = _site()
        if User.objects.filter(email__iexact=value, organization=site).exists():
            raise serializers.ValidationError("An account with this email already exists. Sign in instead.")
        return value

    def validate(self, attrs):
        password_validation.validate_password(
            attrs["password"], User(email=attrs.get("email"), full_name=attrs.get("full_name", ""))
        )
        return attrs

    def create(self, validated_data):
        try:
            return User.objects.create_user(**validated_data, organization=_site())
        except IntegrityError as exc:  # race on the case-insensitive unique index
            raise serializers.ValidationError({"email": ["An account with this email already exists."]}) from exc


class LoginSerializer(serializers.Serializer):
    email = serializers.EmailField()
    password = serializers.CharField(style={"input_type": "password"})

    def validate(self, attrs):
        user = authenticate(self.context.get("request"), username=attrs["email"].lower(), password=attrs["password"])
        if user is None or not user.is_active:
            raise serializers.ValidationError({"non_field_errors": ["Invalid email or password."]})
        attrs["user"] = user
        return attrs


class ChangePasswordSerializer(serializers.Serializer):
    # Not needed by someone who has only ever signed in with Google: they are setting a first password.
    current_password = serializers.CharField(required=False, allow_blank=True)
    new_password = serializers.CharField()

    def validate(self, attrs):
        user = self.context["request"].user
        if user.has_usable_password() and not user.check_password(attrs.get("current_password") or ""):
            raise serializers.ValidationError({"current_password": ["Current password is incorrect."]})
        password_validation.validate_password(attrs["new_password"], user)
        return attrs


class RoleSerializer(serializers.ModelSerializer):
    permissions = serializers.SlugRelatedField(slug_field="codename", many=True, read_only=True)

    class Meta:
        model = Role
        fields = ["id", "code", "name", "scope", "is_system", "permissions"]


class _BriefUser(serializers.ModelSerializer):
    class Meta:
        model = User
        fields = ["id", "email", "full_name"]


class StaffAssignmentSerializer(ImmutableParentMixin, ScopedRelatedFieldsMixin, serializers.ModelSerializer):
    user_email = serializers.EmailField(write_only=True, required=False)
    user_detail = _BriefUser(source="user", read_only=True)
    role = serializers.SlugRelatedField(slug_field="code", queryset=Role.objects.all())
    role_name = serializers.CharField(source="role.name", read_only=True)
    organization_name = serializers.CharField(source="organization.name", read_only=True)
    branch_name = serializers.CharField(source="branch.name", read_only=True, default=None)

    scoped_related = {"organization": "staff.manage", "branch": "staff.manage"}
    immutable_fields = ("user", "organization", "branch", "role")

    class Meta:
        model = StaffAssignment
        fields = [
            "id", "user", "user_email", "user_detail", "organization", "organization_name", "branch",
            "branch_name", "role", "role_name", "is_active", "created_at",
        ]
        read_only_fields = ["id", "created_at"]
        extra_kwargs = {"user": {"required": False}}
        validators = []  # uniqueness handled below with a readable message

    def validate(self, attrs):
        email = attrs.pop("user_email", None)
        if self.instance is None:
            if email:
                # Prefer the organization's own account for this email, then a platform account.
                org = attrs.get("organization")
                candidates = User.objects.filter(email__iexact=email)
                user = (candidates.filter(organization=org).first() if org else None) or candidates.filter(
                    organization__isnull=True).first()
                if user is None:
                    raise serializers.ValidationError(
                        {"user_email": ["No account with this email. The person must register first."]}
                    )
                attrs["user"] = user
            if not attrs.get("user"):
                raise serializers.ValidationError({"user_email": ["Provide a user email."]})
        attrs = super().validate(attrs)

        role = attrs.get("role", getattr(self.instance, "role", None))
        branch = attrs.get("branch", getattr(self.instance, "branch", None))
        organization = attrs.get("organization", getattr(self.instance, "organization", None))
        if role.scope == SCOPE_BRANCH and branch is None:
            raise serializers.ValidationError({"branch": ["This role must be assigned to a specific branch."]})
        if role.scope == SCOPE_ORGANIZATION and branch is not None:
            raise serializers.ValidationError({"branch": ["This role applies to the whole organization."]})
        if branch is not None and branch.organization_id != organization.id:
            raise serializers.ValidationError({"branch": ["Branch does not belong to this organization."]})
        assignee = attrs.get("user", getattr(self.instance, "user", None))
        if assignee is not None and assignee.organization_id not in (None, organization.id):
            raise serializers.ValidationError({"user_email": ["That account belongs to another organization."]})
        if self.instance is None and StaffAssignment.objects.filter(
            user=attrs["user"], organization=organization, branch=branch, role=role
        ).exists():
            raise serializers.ValidationError({"non_field_errors": ["This assignment already exists."]})
        return attrs
