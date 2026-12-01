"""SQLAlchemy call-room and guest-access repositories."""

from datetime import datetime
from uuid import UUID

from sqlalchemy import ColumnElement, delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from messenger.domain.entities import CallRoom, CallRoomGuest
from messenger.infrastructure.persistence.models import CallRoomGuestModel, CallRoomModel
from messenger.infrastructure.persistence.repositories.mappers import (
    map_call_room,
    map_call_room_guest,
)


class SqlAlchemyCallRoomRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def add(self, room: CallRoom) -> None:
        self._session.add(
            CallRoomModel(
                id=room.id,
                owner_user_id=room.owner_user_id,
                title=room.title,
                link_secret_hash=room.link_secret_hash,
                link_version=room.link_version,
                max_participants=room.max_participants,
                created_at=room.created_at,
                updated_at=room.updated_at,
                expires_at=room.expires_at,
            )
        )
        await self._session.flush()

    async def get_by_id(self, room_id: UUID, *, for_update: bool = False) -> CallRoom | None:
        statement = select(CallRoomModel).where(CallRoomModel.id == room_id)
        if for_update:
            statement = statement.with_for_update()
        model = await self._session.scalar(statement)
        return map_call_room(model) if model is not None else None

    async def get_by_link_hash_for_update(self, link_secret_hash: str) -> CallRoom | None:
        model = await self._session.scalar(
            select(CallRoomModel)
            .where(CallRoomModel.link_secret_hash == link_secret_hash)
            .with_for_update()
        )
        return map_call_room(model) if model is not None else None

    async def list_by_owner(self, owner_user_id: UUID) -> list[CallRoom]:
        models = (
            await self._session.scalars(
                select(CallRoomModel)
                .where(CallRoomModel.owner_user_id == owner_user_id)
                .order_by(CallRoomModel.created_at.desc(), CallRoomModel.id)
            )
        ).all()
        return [map_call_room(model) for model in models]

    async def count_by_owner(self, owner_user_id: UUID) -> int:
        count = await self._session.scalar(
            select(func.count(CallRoomModel.id)).where(CallRoomModel.owner_user_id == owner_user_id)
        )
        return int(count or 0)

    async def update(self, room: CallRoom) -> None:
        model = await self._session.get(CallRoomModel, room.id)
        if model is None:
            raise RuntimeError("locked call room disappeared")
        model.title = room.title
        model.link_secret_hash = room.link_secret_hash
        model.link_version = room.link_version
        model.max_participants = room.max_participants
        model.updated_at = room.updated_at
        model.expires_at = room.expires_at
        await self._session.flush()

    async def delete(self, room_id: UUID) -> None:
        await self._session.execute(delete(CallRoomModel).where(CallRoomModel.id == room_id))

    async def delete_expired(self, *, now: datetime, limit: int) -> int:
        expired_ids = (
            select(CallRoomModel.id)
            .where(CallRoomModel.expires_at.is_not(None), CallRoomModel.expires_at <= now)
            .order_by(CallRoomModel.expires_at, CallRoomModel.id)
            .limit(limit)
            .with_for_update(skip_locked=True)
            .scalar_subquery()
        )
        result = await self._session.execute(
            delete(CallRoomModel)
            .where(CallRoomModel.id.in_(expired_ids))
            .returning(CallRoomModel.id)
        )
        return len(result.all())


class SqlAlchemyCallRoomGuestRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def add(self, guest: CallRoomGuest) -> None:
        self._session.add(
            CallRoomGuestModel(
                id=guest.id,
                room_id=guest.room_id,
                access_hash=guest.access_hash,
                display_name=guest.display_name,
                link_version=guest.link_version,
                created_at=guest.created_at,
                expires_at=guest.expires_at,
                admitted_at=guest.admitted_at,
                revoked_at=guest.revoked_at,
            )
        )
        await self._session.flush()

    async def get_by_access_hash(self, access_hash: str) -> CallRoomGuest | None:
        model = await self._session.scalar(
            select(CallRoomGuestModel).where(CallRoomGuestModel.access_hash == access_hash)
        )
        return map_call_room_guest(model) if model is not None else None

    async def get_by_id_for_update(self, guest_id: UUID) -> CallRoomGuest | None:
        model = await self._session.scalar(
            select(CallRoomGuestModel).where(CallRoomGuestModel.id == guest_id).with_for_update()
        )
        return map_call_room_guest(model) if model is not None else None

    async def list_active_by_room(
        self,
        room_id: UUID,
        *,
        now: datetime,
    ) -> list[CallRoomGuest]:
        models = (
            await self._session.scalars(
                select(CallRoomGuestModel)
                .where(
                    CallRoomGuestModel.room_id == room_id,
                    CallRoomGuestModel.revoked_at.is_(None),
                    CallRoomGuestModel.expires_at > now,
                )
                .order_by(CallRoomGuestModel.created_at, CallRoomGuestModel.id)
            )
        ).all()
        return [map_call_room_guest(model) for model in models]

    async def count_active_waiting(self, room_id: UUID, *, now: datetime) -> int:
        count = await self._session.scalar(
            select(func.count(CallRoomGuestModel.id)).where(
                CallRoomGuestModel.room_id == room_id,
                CallRoomGuestModel.revoked_at.is_(None),
                CallRoomGuestModel.admitted_at.is_(None),
                CallRoomGuestModel.expires_at > now,
            )
        )
        return int(count or 0)

    async def update(self, guest: CallRoomGuest) -> None:
        model = await self._session.get(CallRoomGuestModel, guest.id)
        if model is None:
            raise RuntimeError("locked call room guest disappeared")
        model.admitted_at = guest.admitted_at
        model.revoked_at = guest.revoked_at
        await self._session.flush()

    async def revoke_before_link_version(
        self,
        room_id: UUID,
        *,
        link_version: int,
        now: datetime,
    ) -> list[UUID]:
        return await self._revoke(
            now,
            CallRoomGuestModel.room_id == room_id,
            CallRoomGuestModel.link_version < link_version,
        )

    async def revoke_active(self, room_id: UUID, *, now: datetime) -> list[UUID]:
        return await self._revoke(
            now,
            CallRoomGuestModel.room_id == room_id,
            CallRoomGuestModel.expires_at > now,
        )

    async def _revoke(self, now: datetime, *conditions: ColumnElement[bool]) -> list[UUID]:
        result = await self._session.execute(
            update(CallRoomGuestModel)
            .where(CallRoomGuestModel.revoked_at.is_(None), *conditions)
            .values(revoked_at=func.greatest(now, CallRoomGuestModel.created_at))
            .returning(CallRoomGuestModel.id)
        )
        return list(result.scalars().all())

    async def delete_expired(self, *, now: datetime, limit: int) -> int:
        expired_ids = (
            select(CallRoomGuestModel.id)
            .where(CallRoomGuestModel.expires_at <= now)
            .order_by(CallRoomGuestModel.expires_at, CallRoomGuestModel.id)
            .limit(limit)
            .with_for_update(skip_locked=True)
            .scalar_subquery()
        )
        result = await self._session.execute(
            delete(CallRoomGuestModel)
            .where(CallRoomGuestModel.id.in_(expired_ids))
            .returning(CallRoomGuestModel.id)
        )
        return len(result.all())
