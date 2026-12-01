"""Process-local delivery boundary for live call-room events."""

from typing import Protocol
from uuid import UUID

from messenger.application.call_sessions.events import CallRoomDelivery, CallRoomEvent


class CallRoomConnection(Protocol):
    """One bounded connection inbox."""

    id: UUID

    async def receive(self) -> CallRoomEvent: ...


class CallRoomEventPublisher(Protocol):
    """Best-effort delivery; a slow connection is closed instead of buffered."""

    async def publish(self, deliveries: tuple[CallRoomDelivery, ...]) -> None: ...


class CallRoomConnectionHub(CallRoomEventPublisher, Protocol):
    async def register(self, connection_id: UUID) -> CallRoomConnection: ...

    async def unregister(self, connection_id: UUID) -> None: ...
