"""Resolve the current guest's own access from its credential."""

from dataclasses import dataclass

from messenger.application.call_rooms.authorization import load_guest_access
from messenger.application.call_rooms.dto import GuestAccessView
from messenger.application.ports.call_room_secrets import CallRoomSecretService
from messenger.application.ports.call_rooms import CallRoomUnitOfWorkFactory
from messenger.application.ports.clock import Clock


@dataclass(frozen=True, slots=True)
class GetCallRoomGuestAccessQuery:
    access_credential: str


class GetCallRoomGuestAccess:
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

    async def execute(self, query: GetCallRoomGuestAccessQuery) -> GuestAccessView:
        now = self._clock.now()
        async with self._unit_of_work() as unit_of_work:
            guest, room = await load_guest_access(
                unit_of_work,
                access_hash=self._secrets.digest(query.access_credential),
                now=now,
            )
        return GuestAccessView.of(guest, room)
