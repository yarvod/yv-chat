"""Replace a room's owner-editable settings."""

from dataclasses import dataclass
from datetime import datetime
from uuid import UUID

from messenger.application.call_rooms.authorization import load_owned_room
from messenger.application.call_rooms.dto import CallRoomView
from messenger.application.ports.call_rooms import CallRoomUnitOfWorkFactory
from messenger.application.ports.clock import Clock


@dataclass(frozen=True, slots=True)
class UpdateCallRoomSettingsCommand:
    actor_user_id: UUID
    room_id: UUID
    title: str | None
    max_participants: int
    expires_at: datetime | None


class UpdateCallRoomSettings:
    def __init__(self, *, unit_of_work: CallRoomUnitOfWorkFactory, clock: Clock) -> None:
        self._unit_of_work = unit_of_work
        self._clock = clock

    async def execute(self, command: UpdateCallRoomSettingsCommand) -> CallRoomView:
        now = self._clock.now()
        async with self._unit_of_work() as unit_of_work:
            room = await load_owned_room(
                unit_of_work,
                actor_user_id=command.actor_user_id,
                room_id=command.room_id,
                for_update=True,
            )
            updated = room.with_settings(
                title=command.title,
                max_participants=command.max_participants,
                expires_at=command.expires_at,
                now=now,
            )
            await unit_of_work.rooms.update(updated)
            await unit_of_work.commit()
        return CallRoomView.of(updated, now=now)
