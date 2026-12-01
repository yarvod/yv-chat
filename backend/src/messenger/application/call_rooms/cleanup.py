"""Delete expired guest access and expired rooms in bounded batches."""

from dataclasses import dataclass

from messenger.application.call_rooms.policy import CallRoomPolicy
from messenger.application.ports.call_rooms import CallRoomUnitOfWorkFactory
from messenger.application.ports.clock import Clock


@dataclass(frozen=True, slots=True)
class CleanupCallRoomsResult:
    deleted_guests: int
    deleted_rooms: int


class CleanupCallRooms:
    """Idempotent and safe to retry; rooms cascade their remaining guests."""

    def __init__(
        self,
        *,
        unit_of_work: CallRoomUnitOfWorkFactory,
        clock: Clock,
        policy: CallRoomPolicy,
    ) -> None:
        self._unit_of_work = unit_of_work
        self._clock = clock
        self._policy = policy

    async def execute(self) -> CleanupCallRoomsResult:
        now = self._clock.now()
        async with self._unit_of_work() as unit_of_work:
            deleted_guests = await unit_of_work.guests.delete_expired(
                now=now,
                limit=self._policy.cleanup_batch_size,
            )
            deleted_rooms = await unit_of_work.rooms.delete_expired(
                now=now,
                limit=self._policy.cleanup_batch_size,
            )
            await unit_of_work.commit()
        return CleanupCallRoomsResult(deleted_guests=deleted_guests, deleted_rooms=deleted_rooms)
