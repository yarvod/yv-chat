"""Delete a room together with every guest access."""

from dataclasses import dataclass
from uuid import UUID

from messenger.application.call_rooms.authorization import load_owned_room
from messenger.application.ports.call_rooms import CallRoomUnitOfWorkFactory


@dataclass(frozen=True, slots=True)
class DeleteCallRoomCommand:
    actor_user_id: UUID
    room_id: UUID


class DeleteCallRoom:
    def __init__(self, *, unit_of_work: CallRoomUnitOfWorkFactory) -> None:
        self._unit_of_work = unit_of_work

    async def execute(self, command: DeleteCallRoomCommand) -> None:
        async with self._unit_of_work() as unit_of_work:
            room = await load_owned_room(
                unit_of_work,
                actor_user_id=command.actor_user_id,
                room_id=command.room_id,
                for_update=True,
            )
            await unit_of_work.rooms.delete(room.id)
            await unit_of_work.commit()
