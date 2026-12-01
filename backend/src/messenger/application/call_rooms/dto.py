"""Call-room application results; secrets and digests never appear in views."""

from dataclasses import dataclass
from datetime import datetime
from enum import StrEnum
from uuid import UUID

from messenger.domain.entities import CallRoom, CallRoomGuest


class CallRoomStatus(StrEnum):
    ACTIVE = "active"
    EXPIRED = "expired"


class CallRoomGuestStatus(StrEnum):
    WAITING = "waiting"
    ADMITTED = "admitted"


@dataclass(frozen=True, slots=True)
class CallRoomView:
    room_id: UUID
    title: str | None
    link_version: int
    max_participants: int
    status: CallRoomStatus
    created_at: datetime
    updated_at: datetime
    expires_at: datetime | None

    @classmethod
    def of(cls, room: CallRoom, *, now: datetime) -> "CallRoomView":
        return cls(
            room_id=room.id,
            title=room.title,
            link_version=room.link_version,
            max_participants=room.max_participants,
            status=CallRoomStatus.EXPIRED if room.is_expired(now) else CallRoomStatus.ACTIVE,
            created_at=room.created_at,
            updated_at=room.updated_at,
            expires_at=room.expires_at,
        )


@dataclass(frozen=True, slots=True)
class CallRoomWithLink:
    """The plaintext link secret is returned only on create and rotation."""

    room: CallRoomView
    link_secret: str


@dataclass(frozen=True, slots=True)
class CallRoomGuestView:
    guest_id: UUID
    display_name: str
    status: CallRoomGuestStatus
    link_version: int
    created_at: datetime
    admitted_at: datetime | None
    expires_at: datetime

    @classmethod
    def of(cls, guest: CallRoomGuest) -> "CallRoomGuestView":
        return cls(
            guest_id=guest.id,
            display_name=guest.display_name,
            status=_guest_status(guest),
            link_version=guest.link_version,
            created_at=guest.created_at,
            admitted_at=guest.admitted_at,
            expires_at=guest.expires_at,
        )


@dataclass(frozen=True, slots=True)
class GuestAccessView:
    """What a guest may learn about their own access and room."""

    guest_id: UUID
    room_id: UUID
    room_title: str | None
    display_name: str
    status: CallRoomGuestStatus
    expires_at: datetime

    @classmethod
    def of(cls, guest: CallRoomGuest, room: CallRoom) -> "GuestAccessView":
        return cls(
            guest_id=guest.id,
            room_id=room.id,
            room_title=room.title,
            display_name=guest.display_name,
            status=_guest_status(guest),
            expires_at=guest.expires_at,
        )


@dataclass(frozen=True, slots=True)
class GuestAccessGrant:
    """Access credential for the HttpOnly cookie; never rendered in a body."""

    access: GuestAccessView
    access_credential: str


def _guest_status(guest: CallRoomGuest) -> CallRoomGuestStatus:
    return CallRoomGuestStatus.ADMITTED if guest.is_admitted else CallRoomGuestStatus.WAITING
