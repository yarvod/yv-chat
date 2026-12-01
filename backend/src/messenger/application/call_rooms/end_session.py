"""End a room's live call: revoke every active guest access and disconnect all."""

from dataclasses import dataclass
from uuid import UUID

from messenger.application.call_rooms.authorization import load_owned_room
from messenger.application.call_sessions.coordinator import CallRoomSessionCoordinator
from messenger.application.call_sessions.events import CallRemovalReason
from messenger.application.ports.call_rooms import CallRoomUnitOfWorkFactory
from messenger.application.ports.clock import Clock


@dataclass(frozen=True, slots=True)
class EndCallRoomSessionCommand:
    actor_user_id: UUID
    room_id: UUID


class EndCallRoomSession:
    """The room and its link stay; guests must ask for approval again."""

    def __init__(
        self,
        *,
        unit_of_work: CallRoomUnitOfWorkFactory,
        clock: Clock,
        sessions: CallRoomSessionCoordinator,
    ) -> None:
        self._unit_of_work = unit_of_work
        self._clock = clock
        self._sessions = sessions

    async def execute(self, command: EndCallRoomSessionCommand) -> None:
        now = self._clock.now()
        async with self._unit_of_work() as unit_of_work:
            room = await load_owned_room(
                unit_of_work,
                actor_user_id=command.actor_user_id,
                room_id=command.room_id,
                for_update=True,
            )
            await unit_of_work.guests.revoke_active(room.id, now=now)
            await unit_of_work.commit()
        await self._sessions.end(room.id, CallRemovalReason.ENDED)
