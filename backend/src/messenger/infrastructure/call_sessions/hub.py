"""Bounded single-process inboxes for live call-room connections."""

import asyncio
from dataclasses import dataclass, field
from uuid import UUID

from messenger.application.call_sessions.events import CallRoomDelivery, CallRoomEvent
from messenger.application.errors import CallRoomConnectionClosedError


@dataclass(slots=True, eq=False)
class InMemoryCallRoomConnection:
    id: UUID
    queue: asyncio.Queue[CallRoomEvent]
    closed: asyncio.Event = field(default_factory=asyncio.Event)

    async def receive(self) -> CallRoomEvent:
        receive_task = asyncio.create_task(self.queue.get())
        close_task = asyncio.create_task(self.closed.wait())
        tasks = {receive_task, close_task}
        try:
            done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            if receive_task in done:
                return receive_task.result()
            raise CallRoomConnectionClosedError
        finally:
            for task in tasks:
                if not task.done():
                    task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)


class InMemoryCallRoomConnectionHub:
    """Deliver events to connection inboxes; a full inbox closes that connection."""

    def __init__(self, *, queue_size: int = 64) -> None:
        if not 1 <= queue_size <= 1_024:
            raise ValueError("call room queue size is out of bounds")
        self._queue_size = queue_size
        self._connections: dict[UUID, InMemoryCallRoomConnection] = {}
        self._lock = asyncio.Lock()

    async def register(self, connection_id: UUID) -> InMemoryCallRoomConnection:
        connection = InMemoryCallRoomConnection(
            id=connection_id,
            queue=asyncio.Queue(maxsize=self._queue_size),
        )
        async with self._lock:
            self._connections[connection_id] = connection
        return connection

    async def unregister(self, connection_id: UUID) -> None:
        async with self._lock:
            connection = self._connections.pop(connection_id, None)
        if connection is not None:
            connection.closed.set()

    async def publish(self, deliveries: tuple[CallRoomDelivery, ...]) -> None:
        async with self._lock:
            for delivery in deliveries:
                connection = self._connections.get(delivery.connection_id)
                if connection is None or connection.closed.is_set():
                    continue
                try:
                    connection.queue.put_nowait(delivery.event)
                except asyncio.QueueFull:
                    connection.closed.set()

    async def active_count(self) -> int:
        async with self._lock:
            return sum(not item.closed.is_set() for item in self._connections.values())
