"""List the current account's call rooms."""

from dataclasses import dataclass
from uuid import UUID

from messenger.application.call_rooms.dto import CallRoomView
from messenger.application.conversations.authorization import require_active_actor
from messenger.application.ports.call_rooms import CallRoomUnitOfWorkFactory
from messenger.application.ports.clock import Clock


@dataclass(frozen=True, slots=True)
class ListMyCallRoomsQuery:
    actor_user_id: UUID


class ListMyCallRooms:
    def __init__(self, *, unit_of_work: CallRoomUnitOfWorkFactory, clock: Clock) -> None:
        self._unit_of_work = unit_of_work
        self._clock = clock

    async def execute(self, query: ListMyCallRoomsQuery) -> tuple[CallRoomView, ...]:
        now = self._clock.now()
        async with self._unit_of_work() as unit_of_work:
            await require_active_actor(unit_of_work.users, query.actor_user_id)
            rooms = await unit_of_work.rooms.list_by_owner(query.actor_user_id)
        return tuple(CallRoomView.of(room, now=now) for room in rooms)
