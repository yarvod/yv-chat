"""Typed live-call entries, views and per-connection events."""

from dataclasses import dataclass
from enum import StrEnum
from uuid import UUID


class CallParticipantRole(StrEnum):
    HOST = "host"
    GUEST = "guest"


class CallParticipantStatus(StrEnum):
    WAITING_APPROVAL = "waiting_approval"
    WAITING_SEAT = "waiting_seat"
    JOINED = "joined"


class CallSignalKind(StrEnum):
    OFFER = "offer"
    ANSWER = "answer"
    ICE = "ice"


class CallLeaveReason(StrEnum):
    LEFT = "left"
    CONNECTION_LOST = "connection_lost"
    REVOKED = "revoked"
    HOST_TIMEOUT = "host_timeout"


class CallRemovalReason(StrEnum):
    REPLACED = "replaced"
    REVOKED = "revoked"
    ENDED = "ended"
    DELETED = "deleted"
    HOST_TIMEOUT = "host_timeout"


@dataclass(frozen=True, slots=True)
class CallRoomEntry:
    """An authorized principal allowed to connect to one room's live call."""

    room_id: UUID
    identity: str
    role: CallParticipantRole
    display_name: str
    approved: bool
    max_participants: int
    guest_id: UUID | None = None


@dataclass(frozen=True, slots=True)
class CallParticipantView:
    participant_id: UUID
    display_name: str
    role: CallParticipantRole
    generation: int
    connected: bool


@dataclass(frozen=True, slots=True)
class CallWaitingView:
    participant_id: UUID
    guest_id: UUID
    display_name: str
    status: CallParticipantStatus


@dataclass(frozen=True, slots=True)
class SessionStateEvent:
    you: CallParticipantView
    status: CallParticipantStatus
    participants: tuple[CallParticipantView, ...]
    waiting: tuple[CallWaitingView, ...]
    max_participants: int


@dataclass(frozen=True, slots=True)
class ParticipantJoinedEvent:
    participant: CallParticipantView


@dataclass(frozen=True, slots=True)
class ParticipantReconnectingEvent:
    participant_id: UUID


@dataclass(frozen=True, slots=True)
class ParticipantLeftEvent:
    participant_id: UUID
    reason: CallLeaveReason


@dataclass(frozen=True, slots=True)
class WaitingChangedEvent:
    waiting: tuple[CallWaitingView, ...]


@dataclass(frozen=True, slots=True)
class SignalEvent:
    from_participant_id: UUID
    from_generation: int
    kind: CallSignalKind
    payload: str


@dataclass(frozen=True, slots=True)
class RemovedEvent:
    """Terminal: the transport sends it and then closes the connection."""

    reason: CallRemovalReason


CallRoomEvent = (
    SessionStateEvent
    | ParticipantJoinedEvent
    | ParticipantReconnectingEvent
    | ParticipantLeftEvent
    | WaitingChangedEvent
    | SignalEvent
    | RemovedEvent
)


@dataclass(frozen=True, slots=True)
class CallRoomDelivery:
    connection_id: UUID
    event: CallRoomEvent
