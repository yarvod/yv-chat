"""Exchange a room link secret for room-scoped guest access."""

from dataclasses import dataclass

from messenger.application.call_rooms.authorization import is_room_usable
from messenger.application.call_rooms.dto import GuestAccessGrant, GuestAccessView
from messenger.application.call_rooms.policy import CallRoomPolicy
from messenger.application.errors import CallRoomGuestLimitError, InvalidCallRoomLinkError
from messenger.application.ports.call_room_secrets import CallRoomSecretService
from messenger.application.ports.call_rooms import CallRoomUnitOfWorkFactory
from messenger.application.ports.clock import Clock
from messenger.domain.entities import CallRoomGuest


@dataclass(frozen=True, slots=True)
class JoinCallRoomByLinkCommand:
    link_secret: str
    display_name: str
    existing_access_credential: str | None = None


class JoinCallRoomByLink:
    """Reopening the link with live access keeps the existing (admitted) guest."""

    def __init__(
        self,
        *,
        unit_of_work: CallRoomUnitOfWorkFactory,
        clock: Clock,
        secrets: CallRoomSecretService,
        policy: CallRoomPolicy,
    ) -> None:
        self._unit_of_work = unit_of_work
        self._clock = clock
        self._secrets = secrets
        self._policy = policy

    async def execute(self, command: JoinCallRoomByLinkCommand) -> GuestAccessGrant:
        now = self._clock.now()
        link_hash = self._secrets.digest(command.link_secret)
        async with self._unit_of_work() as unit_of_work:
            # The row lock serializes joins of one room, so the waiting-guest
            # bound holds under concurrent requests.
            room = await unit_of_work.rooms.get_by_link_hash_for_update(link_hash)
            if room is None or not await is_room_usable(unit_of_work, room, now):
                raise InvalidCallRoomLinkError("call room link is unavailable")
            if command.existing_access_credential is not None:
                existing = await unit_of_work.guests.get_by_access_hash(
                    self._secrets.digest(command.existing_access_credential)
                )
                if existing is not None and existing.room_id == room.id and existing.is_active(now):
                    return GuestAccessGrant(
                        access=GuestAccessView.of(existing, room),
                        access_credential=command.existing_access_credential,
                    )
            waiting = await unit_of_work.guests.count_active_waiting(room.id, now=now)
            if waiting >= self._policy.max_waiting_guests_per_room:
                raise CallRoomGuestLimitError("too many guests are waiting")
            access = self._secrets.generate()
            guest = CallRoomGuest.create(
                room_id=room.id,
                access_hash=access.digest,
                display_name=command.display_name,
                link_version=room.link_version,
                now=now,
                expires_at=room.guest_access_expiry(
                    now=now,
                    access_ttl=self._policy.guest_access_ttl,
                ),
            )
            await unit_of_work.guests.add(guest)
            await unit_of_work.commit()
        return GuestAccessGrant(
            access=GuestAccessView.of(guest, room),
            access_credential=access.plaintext,
        )
