"""Room ownership and guest-access authorization."""

from datetime import datetime
from uuid import UUID

from messenger.application.conversations.authorization import require_active_actor
from messenger.application.errors import CallRoomGuestAccessDeniedError, CallRoomNotFoundError
from messenger.application.ports.call_rooms import CallRoomUnitOfWork
from messenger.domain.entities import CallRoom, CallRoomGuest


async def load_owned_room(
    unit_of_work: CallRoomUnitOfWork,
    *,
    actor_user_id: UUID,
    room_id: UUID,
    for_update: bool = False,
) -> CallRoom:
    """A foreign room is indistinguishable from a missing one."""
    await require_active_actor(unit_of_work.users, actor_user_id)
    room = await unit_of_work.rooms.get_by_id(room_id, for_update=for_update)
    if room is None or room.owner_user_id != actor_user_id:
        raise CallRoomNotFoundError("call room not found")
    return room


async def is_room_usable(unit_of_work: CallRoomUnitOfWork, room: CallRoom, now: datetime) -> bool:
    """A room is usable while unexpired and owned by an active account."""
    if room.is_expired(now):
        return False
    owner = await unit_of_work.users.get_by_id(room.owner_user_id)
    return owner is not None and owner.is_active


async def load_guest_access(
    unit_of_work: CallRoomUnitOfWork,
    *,
    access_hash: str,
    now: datetime,
) -> tuple[CallRoomGuest, CallRoom]:
    """Resolve an active guest and its usable room or deny uniformly."""
    guest = await unit_of_work.guests.get_by_access_hash(access_hash)
    if guest is None or not guest.is_active(now):
        raise CallRoomGuestAccessDeniedError("guest access denied")
    room = await unit_of_work.rooms.get_by_id(guest.room_id)
    if room is None or not await is_room_usable(unit_of_work, room, now):
        raise CallRoomGuestAccessDeniedError("guest access denied")
    return guest, room
