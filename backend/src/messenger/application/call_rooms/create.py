"""Create one owner-controlled call room with a fresh link."""

from dataclasses import dataclass
from datetime import datetime
from uuid import UUID

from messenger.application.call_rooms.dto import CallRoomView, CallRoomWithLink
from messenger.application.call_rooms.policy import CallRoomPolicy
from messenger.application.conversations.authorization import require_active_actor
from messenger.application.errors import CallRoomLimitError
from messenger.application.ports.call_room_secrets import CallRoomSecretService
from messenger.application.ports.call_rooms import CallRoomUnitOfWorkFactory
from messenger.application.ports.clock import Clock
from messenger.domain.entities import CallRoom


@dataclass(frozen=True, slots=True)
class CreateCallRoomCommand:
    actor_user_id: UUID
    title: str | None
    max_participants: int
    expires_at: datetime | None = None


class CreateCallRoom:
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

    async def execute(self, command: CreateCallRoomCommand) -> CallRoomWithLink:
        now = self._clock.now()
        link = self._secrets.generate()
        room = CallRoom.create(
            owner_user_id=command.actor_user_id,
            title=command.title,
            link_secret_hash=link.digest,
            max_participants=command.max_participants,
            now=now,
            expires_at=command.expires_at,
        )
        async with self._unit_of_work() as unit_of_work:
            await require_active_actor(unit_of_work.users, command.actor_user_id)
            # A concurrent create by the same owner may overshoot by one; the
            # bound only limits resource use and is not a security boundary.
            existing = await unit_of_work.rooms.count_by_owner(command.actor_user_id)
            if existing >= self._policy.max_rooms_per_owner:
                raise CallRoomLimitError("call room limit reached")
            await unit_of_work.rooms.add(room)
            await unit_of_work.commit()
        return CallRoomWithLink(room=CallRoomView.of(room, now=now), link_secret=link.plaintext)
