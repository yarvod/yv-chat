"""Resolve who may enter a room's live call: its owner or one of its guests."""

from dataclasses import dataclass
from uuid import UUID

from messenger.application.call_rooms.authorization import is_room_usable
from messenger.application.call_sessions.events import CallParticipantRole, CallRoomEntry
from messenger.application.errors import CallRoomEntryDeniedError
from messenger.application.ports.call_room_secrets import CallRoomSecretService
from messenger.application.ports.call_rooms import CallRoomUnitOfWorkFactory
from messenger.application.ports.clock import Clock


@dataclass(frozen=True, slots=True)
class AuthorizeCallRoomEntryQuery:
    room_id: UUID
    user_id: UUID | None
    guest_access_credential: str | None
    require_approved: bool = False


class AuthorizeCallRoomEntry:
    """The owner always enters; a guest only with active access to this exact room."""

    def __init__(
        self,
        *,
        unit_of_work: CallRoomUnitOfWorkFactory,
        clock: Clock,
        secrets: CallRoomSecretService,
    ) -> None:
        self._unit_of_work = unit_of_work
        self._clock = clock
        self._secrets = secrets

    async def execute(self, query: AuthorizeCallRoomEntryQuery) -> CallRoomEntry:
        now = self._clock.now()
        async with self._unit_of_work() as unit_of_work:
            room = await unit_of_work.rooms.get_by_id(query.room_id)
            if room is None or not await is_room_usable(unit_of_work, room, now):
                raise CallRoomEntryDeniedError("call room entry denied")
            if query.user_id is not None and query.user_id == room.owner_user_id:
                owner = await unit_of_work.users.get_by_id(query.user_id)
                if owner is not None and owner.is_active:
                    return CallRoomEntry(
                        room_id=room.id,
                        identity=f"host:{owner.id}",
                        role=CallParticipantRole.HOST,
                        display_name=owner.display_name,
                        approved=True,
                        max_participants=room.max_participants,
                    )
            if query.guest_access_credential is not None:
                guest = await unit_of_work.guests.get_by_access_hash(
                    self._secrets.digest(query.guest_access_credential)
                )
                if (
                    guest is not None
                    and guest.room_id == room.id
                    and guest.is_active(now)
                    and (guest.is_admitted or not query.require_approved)
                ):
                    return CallRoomEntry(
                        room_id=room.id,
                        identity=f"guest:{guest.id}",
                        role=CallParticipantRole.GUEST,
                        display_name=guest.display_name,
                        approved=guest.is_admitted,
                        max_participants=room.max_participants,
                        guest_id=guest.id,
                    )
        raise CallRoomEntryDeniedError("call room entry denied")
