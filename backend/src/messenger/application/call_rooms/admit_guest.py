"""Approve one guest of an owned room and seat them if they wait live."""

from dataclasses import dataclass
from uuid import UUID

from messenger.application.call_rooms.authorization import load_owned_room
from messenger.application.call_rooms.dto import CallRoomGuestView
from messenger.application.call_sessions.coordinator import CallRoomSessionCoordinator
from messenger.application.errors import CallRoomGuestNotFoundError
from messenger.application.ports.call_rooms import CallRoomUnitOfWorkFactory
from messenger.application.ports.clock import Clock


@dataclass(frozen=True, slots=True)
class AdmitCallRoomGuestCommand:
    actor_user_id: UUID
    room_id: UUID
    guest_id: UUID


class AdmitCallRoomGuest:
    """Approval is durable first; the live call is updated after commit."""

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

    async def execute(self, command: AdmitCallRoomGuestCommand) -> CallRoomGuestView:
        now = self._clock.now()
        async with self._unit_of_work() as unit_of_work:
            room = await load_owned_room(
                unit_of_work,
                actor_user_id=command.actor_user_id,
                room_id=command.room_id,
            )
            guest = await unit_of_work.guests.get_by_id_for_update(command.guest_id)
            if guest is None or guest.room_id != room.id:
                raise CallRoomGuestNotFoundError("guest access not found")
            admitted = guest.admit(now)
            await unit_of_work.guests.update(admitted)
            await unit_of_work.commit()
        await self._sessions.grant(room.id, admitted.id)
        return CallRoomGuestView.of(admitted)
