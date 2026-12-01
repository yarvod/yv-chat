"""Durable link-based call room and its bounded guest access."""

import unicodedata
from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from uuid import UUID, uuid4

from messenger.domain.entities._validation import normalize_bounded_text, require_aware_datetime
from messenger.domain.entities.activation_token import TOKEN_HASH_PATTERN
from messenger.domain.exceptions import DomainValidationError

MIN_CALL_ROOM_PARTICIPANTS = 2
MAX_CALL_ROOM_PARTICIPANTS = 4
CALL_ROOM_TITLE_MAX_LENGTH = 80
CALL_ROOM_GUEST_NAME_MAX_LENGTH = 40


def _require_digest(value: str, field_name: str) -> None:
    if TOKEN_HASH_PATTERN.fullmatch(value) is None:
        raise DomainValidationError(f"{field_name} must be a lowercase SHA-256 digest")


def _normalize_title(value: str | None) -> str | None:
    if value is None or not value.strip():
        return None
    return normalize_bounded_text(
        value,
        field_name="title",
        maximum_length=CALL_ROOM_TITLE_MAX_LENGTH,
    )


def _normalize_guest_name(value: str) -> str:
    normalized = normalize_bounded_text(
        value,
        field_name="display_name",
        maximum_length=CALL_ROOM_GUEST_NAME_MAX_LENGTH,
    )
    # Anonymous names are shown to the owner; control and format characters
    # (newlines, bidi overrides, zero-width joiners) would let a guest spoof UI.
    if any(unicodedata.category(character) in {"Cc", "Cf"} for character in normalized):
        raise DomainValidationError("display_name must not contain control characters")
    return normalized


def _require_participant_limit(value: int) -> None:
    if not MIN_CALL_ROOM_PARTICIPANTS <= value <= MAX_CALL_ROOM_PARTICIPANTS:
        raise DomainValidationError(
            f"max_participants must be between {MIN_CALL_ROOM_PARTICIPANTS} "
            f"and {MAX_CALL_ROOM_PARTICIPANTS}"
        )


@dataclass(frozen=True, slots=True)
class CallRoom:
    """Owner-controlled entry point; live call state never lives here."""

    id: UUID
    owner_user_id: UUID
    title: str | None
    link_secret_hash: str
    link_version: int
    max_participants: int
    created_at: datetime
    updated_at: datetime
    expires_at: datetime | None = None

    def __post_init__(self) -> None:
        _require_digest(self.link_secret_hash, "link_secret_hash")
        if self.title is not None and self.title != _normalize_title(self.title):
            raise DomainValidationError("title must be trimmed and non-empty")
        if self.link_version < 1:
            raise DomainValidationError("link_version must be positive")
        _require_participant_limit(self.max_participants)
        require_aware_datetime(self.created_at, "created_at")
        require_aware_datetime(self.updated_at, "updated_at")
        if self.updated_at < self.created_at:
            raise DomainValidationError("updated_at must not be before created_at")
        if self.expires_at is not None:
            require_aware_datetime(self.expires_at, "expires_at")
            if self.expires_at <= self.created_at:
                raise DomainValidationError("expires_at must be after created_at")

    @classmethod
    def create(
        cls,
        *,
        owner_user_id: UUID,
        title: str | None,
        link_secret_hash: str,
        max_participants: int,
        now: datetime,
        expires_at: datetime | None = None,
        room_id: UUID | None = None,
    ) -> "CallRoom":
        timestamp = require_aware_datetime(now, "now")
        if expires_at is not None:
            require_aware_datetime(expires_at, "expires_at")
            if expires_at <= timestamp:
                raise DomainValidationError("expires_at must be in the future")
        return cls(
            id=room_id or uuid4(),
            owner_user_id=owner_user_id,
            title=_normalize_title(title),
            link_secret_hash=link_secret_hash,
            link_version=1,
            max_participants=max_participants,
            created_at=timestamp,
            updated_at=timestamp,
            expires_at=expires_at,
        )

    def is_expired(self, now: datetime) -> bool:
        """Treat the expiry instant itself as expired."""
        timestamp = require_aware_datetime(now, "now")
        return self.expires_at is not None and timestamp >= self.expires_at

    def with_settings(
        self,
        *,
        title: str | None,
        max_participants: int,
        expires_at: datetime | None,
        now: datetime,
    ) -> "CallRoom":
        timestamp = self._touch(now)
        if expires_at is not None:
            require_aware_datetime(expires_at, "expires_at")
            if expires_at <= timestamp:
                raise DomainValidationError("expires_at must be in the future")
        return replace(
            self,
            title=_normalize_title(title),
            max_participants=max_participants,
            expires_at=expires_at,
            updated_at=timestamp,
        )

    def rotate_link(self, *, link_secret_hash: str, now: datetime) -> "CallRoom":
        """Invalidate the previous link for new joins."""
        timestamp = self._touch(now)
        return replace(
            self,
            link_secret_hash=link_secret_hash,
            link_version=self.link_version + 1,
            updated_at=timestamp,
        )

    def guest_access_expiry(self, *, now: datetime, access_ttl: timedelta) -> datetime:
        """Guest access never outlives the room."""
        timestamp = require_aware_datetime(now, "now")
        candidate = timestamp + access_ttl
        if self.expires_at is not None and self.expires_at < candidate:
            return self.expires_at
        return candidate

    def _touch(self, now: datetime) -> datetime:
        timestamp = require_aware_datetime(now, "now")
        if timestamp < self.created_at:
            raise DomainValidationError("room cannot change before it was created")
        return max(timestamp, self.updated_at)


@dataclass(frozen=True, slots=True)
class CallRoomGuest:
    """Room-scoped principal that is never a user or a device."""

    id: UUID
    room_id: UUID
    access_hash: str
    display_name: str
    link_version: int
    created_at: datetime
    expires_at: datetime
    admitted_at: datetime | None = None
    revoked_at: datetime | None = None

    def __post_init__(self) -> None:
        _require_digest(self.access_hash, "access_hash")
        if self.display_name != _normalize_guest_name(self.display_name):
            raise DomainValidationError("display_name must be trimmed")
        if self.link_version < 1:
            raise DomainValidationError("link_version must be positive")
        require_aware_datetime(self.created_at, "created_at")
        require_aware_datetime(self.expires_at, "expires_at")
        if self.expires_at <= self.created_at:
            raise DomainValidationError("expires_at must be after created_at")
        if self.admitted_at is not None:
            require_aware_datetime(self.admitted_at, "admitted_at")
            if self.admitted_at < self.created_at:
                raise DomainValidationError("admitted_at must not be before created_at")
        if self.revoked_at is not None:
            require_aware_datetime(self.revoked_at, "revoked_at")
            if self.revoked_at < self.created_at:
                raise DomainValidationError("revoked_at must not be before created_at")

    @classmethod
    def create(
        cls,
        *,
        room_id: UUID,
        access_hash: str,
        display_name: str,
        link_version: int,
        now: datetime,
        expires_at: datetime,
        guest_id: UUID | None = None,
    ) -> "CallRoomGuest":
        timestamp = require_aware_datetime(now, "now")
        return cls(
            id=guest_id or uuid4(),
            room_id=room_id,
            access_hash=access_hash,
            display_name=_normalize_guest_name(display_name),
            link_version=link_version,
            created_at=timestamp,
            expires_at=expires_at,
        )

    @property
    def is_admitted(self) -> bool:
        return self.admitted_at is not None

    def is_active(self, now: datetime) -> bool:
        timestamp = require_aware_datetime(now, "now")
        return self.revoked_at is None and timestamp < self.expires_at

    def admit(self, now: datetime) -> "CallRoomGuest":
        """Owner approval; repeating it keeps the first admission instant."""
        timestamp = require_aware_datetime(now, "now")
        if not self.is_active(timestamp):
            raise DomainValidationError("inactive guest access cannot be admitted")
        if self.admitted_at is not None:
            return self
        return replace(self, admitted_at=max(timestamp, self.created_at))

    def revoke(self, now: datetime) -> "CallRoomGuest":
        """Revocation is idempotent and keeps the first revocation instant."""
        timestamp = require_aware_datetime(now, "now")
        if self.revoked_at is not None:
            return self
        return replace(self, revoked_at=max(timestamp, self.created_at))
