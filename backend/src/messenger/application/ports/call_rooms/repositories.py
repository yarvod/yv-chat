"""Call-room and guest-access persistence ports."""

from datetime import datetime
from typing import Protocol
from uuid import UUID

from messenger.domain.entities import CallRoom, CallRoomGuest


class CallRoomRepository(Protocol):
    async def add(self, room: CallRoom) -> None: ...

    async def get_by_id(self, room_id: UUID, *, for_update: bool = False) -> CallRoom | None: ...

    async def get_by_link_hash_for_update(self, link_secret_hash: str) -> CallRoom | None: ...

    async def list_by_owner(self, owner_user_id: UUID) -> list[CallRoom]: ...

    async def count_by_owner(self, owner_user_id: UUID) -> int: ...

    async def update(self, room: CallRoom) -> None: ...

    async def delete(self, room_id: UUID) -> None: ...

    async def delete_expired(self, *, now: datetime, limit: int) -> int: ...


class CallRoomGuestRepository(Protocol):
    async def add(self, guest: CallRoomGuest) -> None: ...

    async def get_by_access_hash(self, access_hash: str) -> CallRoomGuest | None: ...

    async def get_by_id_for_update(self, guest_id: UUID) -> CallRoomGuest | None: ...

    async def list_active_by_room(
        self,
        room_id: UUID,
        *,
        now: datetime,
    ) -> list[CallRoomGuest]: ...

    async def count_active_waiting(self, room_id: UUID, *, now: datetime) -> int: ...

    async def update(self, guest: CallRoomGuest) -> None: ...

    async def revoke_before_link_version(
        self,
        room_id: UUID,
        *,
        link_version: int,
        now: datetime,
    ) -> int: ...

    async def delete_expired(self, *, now: datetime, limit: int) -> int: ...
