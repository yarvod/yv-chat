"""Replace a room link; optionally revoke guests who used older links."""

from dataclasses import dataclass
from uuid import UUID

from messenger.application.call_rooms.authorization import load_owned_room
from messenger.application.call_rooms.dto import CallRoomView, CallRoomWithLink
from messenger.application.call_sessions.coordinator import CallRoomSessionCoordinator
from messenger.application.call_sessions.events import CallRemovalReason
from messenger.application.ports.call_room_secrets import CallRoomSecretService
from messenger.application.ports.call_rooms import CallRoomUnitOfWorkFactory
from messenger.application.ports.clock import Clock


@dataclass(frozen=True, slots=True)
class RotateCallRoomLinkCommand:
    actor_user_id: UUID
    room_id: UUID
    revoke_existing_guests: bool = False


class RotateCallRoomLink:
    def __init__(
        self,
        *,
        unit_of_work: CallRoomUnitOfWorkFactory,
        clock: Clock,
        secrets: CallRoomSecretService,
        sessions: CallRoomSessionCoordinator,
    ) -> None:
        self._unit_of_work = unit_of_work
        self._clock = clock
        self._secrets = secrets
        self._sessions = sessions

    async def execute(self, command: RotateCallRoomLinkCommand) -> CallRoomWithLink:
        now = self._clock.now()
        link = self._secrets.generate()
        async with self._unit_of_work() as unit_of_work:
            room = await load_owned_room(
                unit_of_work,
                actor_user_id=command.actor_user_id,
                room_id=command.room_id,
                for_update=True,
            )
            rotated = room.rotate_link(link_secret_hash=link.digest, now=now)
            await unit_of_work.rooms.update(rotated)
            revoked: list[UUID] = []
            if command.revoke_existing_guests:
                revoked = await unit_of_work.guests.revoke_before_link_version(
                    rotated.id,
                    link_version=rotated.link_version,
                    now=now,
                )
            await unit_of_work.commit()
        if revoked:
            await self._sessions.remove_guests(
                rotated.id,
                frozenset(revoked),
                CallRemovalReason.REVOKED,
            )
        return CallRoomWithLink(room=CallRoomView.of(rotated, now=now), link_secret=link.plaintext)
