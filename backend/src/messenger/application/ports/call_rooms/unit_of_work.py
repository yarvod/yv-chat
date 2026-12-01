"""Call-room transaction boundary port."""

from types import TracebackType
from typing import Protocol, Self

from messenger.application.ports.call_rooms.repositories import (
    CallRoomGuestRepository,
    CallRoomRepository,
)
from messenger.application.ports.identity import UserRepository


class CallRoomUnitOfWork(Protocol):
    users: UserRepository
    rooms: CallRoomRepository
    guests: CallRoomGuestRepository

    async def __aenter__(self) -> Self: ...

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc_value: BaseException | None,
        traceback: TracebackType | None,
    ) -> None: ...

    async def commit(self) -> None: ...


class CallRoomUnitOfWorkFactory(Protocol):
    def __call__(self) -> CallRoomUnitOfWork: ...
