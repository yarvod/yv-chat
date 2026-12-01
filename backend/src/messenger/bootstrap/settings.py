"""Typed application configuration."""

from base64 import b64decode, urlsafe_b64decode
from binascii import Error as Base64Error
from datetime import timedelta
from enum import StrEnum
from ipaddress import ip_network
from pathlib import Path
from urllib.parse import urlsplit

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec, rsa
from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from messenger.application.accounts.password_reset_policy import PasswordResetPolicy
from messenger.application.attachments.policy import AttachmentPolicy
from messenger.application.call_rooms.policy import CallRoomPolicy
from messenger.application.conversation_crypto.policy import ConversationCryptoPolicy
from messenger.application.device_pairings.policy import DevicePairingPolicy
from messenger.application.messaging.retention import MessageRetentionPolicy
from messenger.application.security_events.policy import SecurityEventPolicy
from messenger.application.sessions.policy import SessionPolicy
from messenger.application.sync.policy import SyncPolicy


def missing_database_url() -> str:
    """Fail fast when persistence configuration is absent."""
    raise ValueError("DATABASE_URL is required")


def missing_bootstrap_text() -> str:
    """Fail fast when required bootstrap identity configuration is absent."""
    raise ValueError("bootstrap admin identity settings are required")


def missing_bootstrap_password() -> SecretStr:
    """Fail fast without exposing a missing or supplied password."""
    raise ValueError("bootstrap admin password is required")


class AppEnvironment(StrEnum):
    """Supported runtime environments."""

    DEVELOPMENT = "development"
    TEST = "test"
    PRODUCTION = "production"


class AppSettings(BaseSettings):
    """Validate environment variables at the bootstrap boundary."""

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    app_env: AppEnvironment = AppEnvironment.DEVELOPMENT
    database_url: str = Field(default_factory=missing_database_url)
    allowed_origins: list[str] = Field(default_factory=lambda: ["http://localhost:8080"])
    trusted_proxy_cidrs: list[str] = Field(default_factory=list)
    session_cookie_name: str = Field(default="__Host-yv_session", pattern=r"^__Host-")
    csrf_cookie_name: str = Field(default="__Host-yv_csrf", pattern=r"^__Host-")
    csrf_header_name: str = Field(default="X-CSRF-Token", min_length=1)
    activation_token_ttl_seconds: int = Field(default=86_400, gt=0, le=604_800)
    password_reset_token_ttl_seconds: int = Field(default=3_600, gt=0, le=86_400)
    session_idle_timeout_seconds: int = Field(default=2_592_000, gt=0)
    session_absolute_lifetime_seconds: int = Field(default=7_776_000, gt=0)
    session_rotation_interval_seconds: int = Field(default=86_400, gt=0)
    session_previous_token_grace_seconds: int = Field(default=60, gt=0)
    session_touch_interval_seconds: int = Field(default=300, gt=0)
    device_pairing_ttl_seconds: int = Field(default=600, ge=60, le=1_800)
    device_pairing_retention_seconds: int = Field(default=86_400, ge=3_600, le=604_800)
    conversation_crypto_pending_takeover_seconds: int = Field(default=120, ge=30, le=86_400)
    security_event_retention_seconds: int = Field(default=7_776_000, gt=0, le=31_536_000)
    sync_event_retention_seconds: int = Field(default=2_592_000, gt=0, le=31_536_000)
    message_ciphertext_retention_seconds: int = Field(default=2_592_000, gt=0, le=31_536_000)
    message_tombstone_retention_seconds: int = Field(default=7_776_000, gt=0, le=63_072_000)
    message_cleanup_batch_size: int = Field(default=200, ge=1, le=1_000)
    message_cleanup_interval_seconds: int = Field(default=300, ge=10, le=86_400)
    media_root: Path = Path("/data/media")
    media_image_max_bytes: int = Field(default=12 * 1024 * 1024, gt=0, le=209_715_200)
    media_video_max_bytes: int = Field(default=100 * 1024 * 1024, gt=0, le=209_715_200)
    media_file_max_bytes: int = Field(default=25 * 1024 * 1024, gt=0, le=209_715_200)
    media_user_quota_bytes: int = Field(
        default=5 * 1024 * 1024 * 1024,
        gt=0,
        le=10_737_418_240,
    )
    media_pending_retention_seconds: int = Field(default=86_400, ge=600, le=604_800)
    media_cleanup_batch_size: int = Field(default=100, ge=1, le=1_000)
    realtime_queue_size: int = Field(default=64, ge=1, le=1_024)
    realtime_heartbeat_seconds: int = Field(default=25, ge=5, le=120)
    realtime_revalidation_seconds: int = Field(default=30, ge=5, le=300)
    calls_enabled: bool = True
    call_stun_urls: list[str] = Field(default_factory=list)
    call_turn_urls: list[str] = Field(default_factory=list)
    call_turn_shared_secret: SecretStr | None = None
    call_turn_credential_ttl_seconds: int = Field(default=3_600, ge=300, le=86_400)
    call_ringing_disconnect_grace_seconds: int = Field(default=20, ge=5, le=60)
    call_active_disconnect_grace_seconds: int = Field(default=45, ge=10, le=600)
    call_room_guest_cookie_name: str = Field(default="__Host-yv_call_guest", pattern=r"^__Host-")
    call_room_guest_access_ttl_seconds: int = Field(default=43_200, ge=600, le=604_800)
    call_room_max_rooms_per_owner: int = Field(default=20, ge=1, le=100)
    call_room_max_waiting_guests: int = Field(default=10, ge=1, le=50)
    call_room_heartbeat_seconds: int = Field(default=10, ge=5, le=60)
    call_room_disconnect_grace_seconds: int = Field(default=45, ge=10, le=600)
    call_room_lone_guest_timeout_seconds: int = Field(default=1_800, ge=60, le=86_400)
    call_room_revalidation_seconds: int = Field(default=30, ge=5, le=300)
    call_room_queue_size: int = Field(default=64, ge=8, le=1_024)
    vapid_public_key: str | None = None
    vapid_private_key: SecretStr | None = None
    vapid_contact: str | None = None
    apns_key_id: str | None = Field(default=None, pattern=r"^[A-Z0-9]{10}$")
    apns_team_id: str | None = Field(default=None, pattern=r"^[A-Z0-9]{10}$")
    apns_bundle_id: str | None = Field(default=None, min_length=3, max_length=255)
    apns_private_key_b64: SecretStr | None = None
    apns_use_sandbox: bool = False
    fcm_project_id: str | None = Field(default=None, min_length=1, max_length=255)
    fcm_client_email: str | None = Field(default=None, min_length=3, max_length=320)
    fcm_private_key_b64: SecretStr | None = None
    push_ttl_seconds: int = Field(default=300, ge=0, le=86_400)
    push_timeout_seconds: float = Field(default=5.0, gt=0, le=30)

    @field_validator(
        "vapid_public_key",
        "vapid_private_key",
        "vapid_contact",
        "apns_key_id",
        "apns_team_id",
        "apns_bundle_id",
        "apns_private_key_b64",
        "fcm_project_id",
        "fcm_client_email",
        "fcm_private_key_b64",
        mode="before",
    )
    @classmethod
    def normalize_optional_vapid_value(cls, value: object) -> object:
        return None if value == "" else value

    @field_validator("call_turn_shared_secret", mode="before")
    @classmethod
    def normalize_optional_turn_secret(cls, value: object) -> object:
        return None if value == "" else value

    @field_validator("call_stun_urls")
    @classmethod
    def validate_stun_urls(cls, urls: list[str]) -> list[str]:
        return cls._validate_ice_urls(urls, {"stun", "stuns"})

    @field_validator("call_turn_urls")
    @classmethod
    def validate_turn_urls(cls, urls: list[str]) -> list[str]:
        return cls._validate_ice_urls(urls, {"turn", "turns"})

    @staticmethod
    def _validate_ice_urls(urls: list[str], schemes: set[str]) -> list[str]:
        if len(urls) > 8:
            raise ValueError("too many ICE URLs")
        normalized: list[str] = []
        for url in urls:
            scheme = url.partition(":")[0].lower()
            if scheme not in schemes or len(url) > 512 or "@" in url:
                raise ValueError("invalid ICE server URL")
            normalized.append(url)
        if len(set(normalized)) != len(normalized):
            raise ValueError("ICE server URLs must be unique")
        return normalized

    @field_validator("allowed_origins")
    @classmethod
    def validate_allowed_origins(cls, origins: list[str]) -> list[str]:
        if not origins:
            raise ValueError("at least one allowed origin is required")
        normalized: list[str] = []
        for origin in origins:
            parsed = urlsplit(origin)
            if (
                parsed.scheme not in {"http", "https", "capacitor"}
                or not parsed.netloc
                or parsed.path not in {"", "/"}
                or parsed.query
                or parsed.fragment
                or parsed.username
                or parsed.password
                or "*" in parsed.netloc
            ):
                raise ValueError("allowed origins must be exact HTTP(S) or Capacitor origins")
            normalized.append(f"{parsed.scheme}://{parsed.netloc}")
        if len(set(normalized)) != len(normalized) or "*" in normalized:
            raise ValueError("allowed origins must be unique and cannot contain wildcard")
        return normalized

    @field_validator("trusted_proxy_cidrs")
    @classmethod
    def validate_proxy_cidrs(cls, cidrs: list[str]) -> list[str]:
        return [str(ip_network(cidr, strict=False)) for cidr in cidrs]

    @model_validator(mode="after")
    def require_https_origins_in_production(self) -> "AppSettings":
        if self.app_env is AppEnvironment.PRODUCTION and any(
            not origin.startswith(("https://", "capacitor://")) for origin in self.allowed_origins
        ):
            raise ValueError("production allowed origins must use HTTPS or Capacitor")
        if self.message_tombstone_retention_seconds <= max(
            self.message_ciphertext_retention_seconds,
            self.sync_event_retention_seconds,
        ):
            raise ValueError(
                "message tombstone retention must exceed ciphertext and sync retention"
            )
        if self.media_user_quota_bytes < max(
            self.media_image_max_bytes,
            self.media_video_max_bytes,
            self.media_file_max_bytes,
        ):
            raise ValueError("media user quota must fit one maximum attachment")
        if self.device_pairing_retention_seconds <= self.device_pairing_ttl_seconds:
            raise ValueError("device pairing retention must exceed its TTL")
        vapid_values = (self.vapid_public_key, self.vapid_private_key, self.vapid_contact)
        if any(value is not None for value in vapid_values) and not all(
            value is not None for value in vapid_values
        ):
            raise ValueError(
                "VAPID public key, private key and contact must be configured together"
            )
        if self.vapid_public_key is not None:
            private_setting = self.vapid_private_key
            if private_setting is None:
                raise ValueError("VAPID private key is required")
            try:
                public_key = urlsafe_b64decode(
                    self.vapid_public_key + "=" * (-len(self.vapid_public_key) % 4)
                )
                private_value = private_setting.get_secret_value()
                private_key = urlsafe_b64decode(private_value + "=" * (-len(private_value) % 4))
            except ValueError as error:
                raise ValueError("VAPID keys must use base64url encoding") from error
            if (
                len(public_key) != 65
                or public_key[0] != 4
                or not (len(private_key) == 32 or 64 <= len(private_key) <= 256)
            ):
                raise ValueError("VAPID keys have invalid P-256 lengths")
            contact = self.vapid_contact or ""
            if not (contact.startswith("mailto:") or contact.startswith("https://")):
                raise ValueError("VAPID contact must use mailto: or https://")
        apns_values = (
            self.apns_key_id,
            self.apns_team_id,
            self.apns_bundle_id,
            self.apns_private_key_b64,
        )
        if any(value is not None for value in apns_values) and not all(
            value is not None for value in apns_values
        ):
            raise ValueError(
                "APNs key ID, team ID, bundle ID and private key are required together"
            )
        if self.apns_private_key_b64 is not None:
            key = self._decode_secret(self.apns_private_key_b64, "APNs private key")
            loaded = self._load_private_key(key, "APNs private key")
            if not isinstance(loaded, ec.EllipticCurvePrivateKey) or not isinstance(
                loaded.curve, ec.SECP256R1
            ):
                raise ValueError("APNs private key must be a P-256 private key")
        fcm_values = (self.fcm_project_id, self.fcm_client_email, self.fcm_private_key_b64)
        if any(value is not None for value in fcm_values) and not all(
            value is not None for value in fcm_values
        ):
            raise ValueError("FCM project ID, client email and private key are required together")
        if self.fcm_client_email is not None and "@" not in self.fcm_client_email:
            raise ValueError("FCM client email is invalid")
        if self.fcm_private_key_b64 is not None:
            key = self._decode_secret(self.fcm_private_key_b64, "FCM private key")
            loaded = self._load_private_key(key, "FCM private key")
            if not isinstance(loaded, rsa.RSAPrivateKey):
                raise ValueError("FCM private key must be an RSA private key")
        if bool(self.call_turn_urls) != (self.call_turn_shared_secret is not None):
            raise ValueError("TURN URLs and shared secret must be configured together")
        return self

    @property
    def push_enabled(self) -> bool:
        return self.vapid_public_key is not None

    @property
    def apns_enabled(self) -> bool:
        return self.apns_private_key_b64 is not None

    @property
    def fcm_enabled(self) -> bool:
        return self.fcm_private_key_b64 is not None

    @staticmethod
    def _decode_secret(setting: SecretStr, name: str) -> str:
        try:
            return b64decode(setting.get_secret_value(), validate=True).decode("utf-8")
        except (Base64Error, UnicodeDecodeError) as error:
            raise ValueError(f"{name} must use base64-encoded UTF-8") from error

    @staticmethod
    def _load_private_key(value: str, name: str) -> object:
        try:
            return serialization.load_pem_private_key(value.encode("utf-8"), password=None)
        except (TypeError, ValueError) as error:
            raise ValueError(f"{name} must contain a valid unencrypted PKCS8 PEM") from error

    @property
    def apns_private_key_value(self) -> str:
        if self.apns_private_key_b64 is None:
            raise RuntimeError("APNs is disabled")
        return self._decode_secret(self.apns_private_key_b64, "APNs private key")

    @property
    def fcm_private_key_value(self) -> str:
        if self.fcm_private_key_b64 is None:
            raise RuntimeError("FCM is disabled")
        return self._decode_secret(self.fcm_private_key_b64, "FCM private key")

    @property
    def vapid_private_key_value(self) -> str:
        if self.vapid_private_key is None:
            raise RuntimeError("Web Push is disabled")
        return self.vapid_private_key.get_secret_value()

    @property
    def vapid_contact_value(self) -> str:
        if self.vapid_contact is None:
            raise RuntimeError("Web Push is disabled")
        return self.vapid_contact

    @property
    def expose_api_schema(self) -> bool:
        """Keep interactive API documentation out of production."""
        return self.app_env is not AppEnvironment.PRODUCTION

    @property
    def activation_token_ttl(self) -> timedelta:
        """Return the validated activation lifetime."""
        return timedelta(seconds=self.activation_token_ttl_seconds)

    @property
    def password_reset_policy(self) -> PasswordResetPolicy:
        """Build the bounded password-reset credential policy."""
        return PasswordResetPolicy(ttl=timedelta(seconds=self.password_reset_token_ttl_seconds))

    @property
    def call_room_policy(self) -> CallRoomPolicy:
        """Build call-room lifetime and resource bounds."""
        return CallRoomPolicy(
            guest_access_ttl=timedelta(seconds=self.call_room_guest_access_ttl_seconds),
            max_rooms_per_owner=self.call_room_max_rooms_per_owner,
            max_waiting_guests_per_room=self.call_room_max_waiting_guests,
            cleanup_batch_size=self.message_cleanup_batch_size,
        )

    @property
    def session_policy(self) -> SessionPolicy:
        """Build one validated timing policy from environment values."""
        return SessionPolicy(
            idle_timeout=timedelta(seconds=self.session_idle_timeout_seconds),
            absolute_lifetime=timedelta(seconds=self.session_absolute_lifetime_seconds),
            rotation_interval=timedelta(seconds=self.session_rotation_interval_seconds),
            previous_token_grace=timedelta(seconds=self.session_previous_token_grace_seconds),
            touch_interval=timedelta(seconds=self.session_touch_interval_seconds),
        )

    @property
    def device_pairing_policy(self) -> DevicePairingPolicy:
        return DevicePairingPolicy(
            ttl=timedelta(seconds=self.device_pairing_ttl_seconds),
            retention=timedelta(seconds=self.device_pairing_retention_seconds),
        )

    @property
    def conversation_crypto_policy(self) -> ConversationCryptoPolicy:
        """Build the MLS generation reservation liveness policy."""
        return ConversationCryptoPolicy(
            pending_takeover_after=timedelta(
                seconds=self.conversation_crypto_pending_takeover_seconds
            )
        )

    @property
    def security_event_policy(self) -> SecurityEventPolicy:
        """Build the bounded account security-event policy."""
        return SecurityEventPolicy(
            retention=timedelta(seconds=self.security_event_retention_seconds)
        )

    @property
    def sync_policy(self) -> SyncPolicy:
        return SyncPolicy(retention=timedelta(seconds=self.sync_event_retention_seconds))

    @property
    def message_retention_policy(self) -> MessageRetentionPolicy:
        return MessageRetentionPolicy(
            ciphertext_retention=timedelta(seconds=self.message_ciphertext_retention_seconds),
            tombstone_retention=timedelta(seconds=self.message_tombstone_retention_seconds),
            cleanup_batch_size=self.message_cleanup_batch_size,
        )

    @property
    def attachment_policy(self) -> AttachmentPolicy:
        return AttachmentPolicy(
            image_max_bytes=self.media_image_max_bytes,
            video_max_bytes=self.media_video_max_bytes,
            file_max_bytes=self.media_file_max_bytes,
            user_quota_bytes=self.media_user_quota_bytes,
            pending_retention=timedelta(seconds=self.media_pending_retention_seconds),
            cleanup_batch_size=self.media_cleanup_batch_size,
        )


class AdminBootstrapSettings(BaseSettings):
    """Explicit one-time credentials for the initial admin CLI."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_prefix="BOOTSTRAP_",
        extra="ignore",
    )

    admin_username: str = Field(default_factory=missing_bootstrap_text)
    admin_display_name: str = Field(default_factory=missing_bootstrap_text)
    admin_password: SecretStr = Field(default_factory=missing_bootstrap_password)
