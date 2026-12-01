"""SQLAlchemy transaction boundary for call-room operations."""

from __future__ import annotations

from types import TracebackType

from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from messenger.application.ports.call_rooms import (
    CallRoomGuestRepository,
    CallRoomRepository,
    CallRoomUnitOfWork,
)
from messenger.application.ports.identity import UserRepository
from messenger.infrastructure.persistence.repositories import (
    SqlAlchemyCallRoomGuestRepository,
    SqlAlchemyCallRoomRepository,
    SqlAlchemyUserRepository,
)


class SqlAlchemyCallRoomUnitOfWork:
    def __init__(self, session_factory: async_sessionmaker[AsyncSession]) -> None:
        self._session_factory = session_factory
        self._session: AsyncSession | None = None
        self.users: UserRepository
        self.rooms: CallRoomRepository
        self.guests: CallRoomGuestRepository

    async def __aenter__(self) -> SqlAlchemyCallRoomUnitOfWork:
        self._session = self._session_factory()
        self.users = SqlAlchemyUserRepository(self._session)
        self.rooms = SqlAlchemyCallRoomRepository(self._session)
        self.guests = SqlAlchemyCallRoomGuestRepository(self._session)
        return self

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc_value: BaseException | None,
        traceback: TracebackType | None,
    ) -> None:
        if self._session is None:
            return
        if self._session.in_transaction():
            await self._session.rollback()
        await self._session.close()

    async def commit(self) -> None:
        if self._session is None:
            raise RuntimeError("unit of work has not been entered")
        await self._session.commit()


class SqlAlchemyCallRoomUnitOfWorkFactory:
    def __init__(self, session_factory: async_sessionmaker[AsyncSession]) -> None:
        self._session_factory = session_factory

    def __call__(self) -> CallRoomUnitOfWork:
        return SqlAlchemyCallRoomUnitOfWork(self._session_factory)
