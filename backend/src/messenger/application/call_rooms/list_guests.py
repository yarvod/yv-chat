"""List active guest access of an owned room."""

from dataclasses import dataclass
from uuid import UUID

from messenger.application.call_rooms.authorization import load_owned_room
from messenger.application.call_rooms.dto import CallRoomGuestView
from messenger.application.ports.call_rooms import CallRoomUnitOfWorkFactory
from messenger.application.ports.clock import Clock


@dataclass(frozen=True, slots=True)
class ListCallRoomGuestsQuery:
    actor_user_id: UUID
    room_id: UUID


class ListCallRoomGuests:
    def __init__(self, *, unit_of_work: CallRoomUnitOfWorkFactory, clock: Clock) -> None:
        self._unit_of_work = unit_of_work
        self._clock = clock

    async def execute(self, query: ListCallRoomGuestsQuery) -> tuple[CallRoomGuestView, ...]:
        now = self._clock.now()
        async with self._unit_of_work() as unit_of_work:
            room = await load_owned_room(
                unit_of_work,
                actor_user_id=query.actor_user_id,
                room_id=query.room_id,
            )
            guests = await unit_of_work.guests.list_active_by_room(room.id, now=now)
        return tuple(CallRoomGuestView.of(guest) for guest in guests)
