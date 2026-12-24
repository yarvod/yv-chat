"""Bounded in-memory live call state for call rooms.

Durable approval lives in PostgreSQL; this coordinator only tracks who is connected,
who waits, seats and per-connection generations, and relays WebRTC signaling. It knows
nothing about rooms' owners or storage: callers pass an authorized ``CallRoomEntry``.
"""

import asyncio
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from uuid import UUID, uuid4

from messenger.application.call_sessions.events import (
    CallLeaveReason,
    CallParticipantRole,
    CallParticipantStatus,
    CallParticipantView,
    CallRemovalReason,
    CallRoomDelivery,
    CallRoomEntry,
    CallRoomEvent,
    CallSignalKind,
    CallWaitingView,
    ParticipantJoinedEvent,
    ParticipantLeftEvent,
    ParticipantReconnectingEvent,
    RemovedEvent,
    SessionStateEvent,
    SignalEvent,
    WaitingChangedEvent,
)
from messenger.application.ports.call_sessions import CallRoomEventPublisher
from messenger.application.ports.clock import Clock

Deliveries = list[CallRoomDelivery]


@dataclass(slots=True)
class _Participant:
    participant_id: UUID
    identity: str
    role: CallParticipantRole
    display_name: str
    guest_id: UUID | None
    status: CallParticipantStatus
    generation: int
    connection_id: UUID | None
    disconnected_at: datetime | None = None

    @property
    def is_host(self) -> bool:
        return self.role is CallParticipantRole.HOST

    @property
    def is_joined(self) -> bool:
        return self.status is CallParticipantStatus.JOINED

    def view(self) -> CallParticipantView:
        return CallParticipantView(
            participant_id=self.participant_id,
            display_name=self.display_name,
            role=self.role,
            generation=self.generation,
            connected=self.connection_id is not None,
        )


@dataclass(slots=True)
class _Room:
    room_id: UUID
    max_participants: int
    host_absent_since: datetime | None
    participants: dict[UUID, _Participant] = field(default_factory=dict)

    def by_identity(self, identity: str) -> _Participant | None:
        return next((p for p in self.participants.values() if p.identity == identity), None)

    def by_guest(self, guest_id: UUID) -> _Participant | None:
        return next((p for p in self.participants.values() if p.guest_id == guest_id), None)

    def host(self) -> _Participant | None:
        return next((p for p in self.participants.values() if p.is_host), None)

    def host_connected(self) -> bool:
        host = self.host()
        return host is not None and host.connection_id is not None

    def has_free_guest_seat(self) -> bool:
        # The owner's seat is always reserved.
        taken = sum(1 for p in self.participants.values() if p.is_joined and not p.is_host)
        return taken < self.max_participants - 1

    def waiting(self) -> list[_Participant]:
        return sorted(
            (p for p in self.participants.values() if not p.is_joined),
            key=lambda p: p.generation,
        )

    def waiting_views(self) -> tuple[CallWaitingView, ...]:
        return tuple(
            CallWaitingView(
                participant_id=p.participant_id,
                guest_id=p.guest_id,
                display_name=p.display_name,
                status=p.status,
            )
            for p in self.waiting()
            if p.guest_id is not None
        )


class CallRoomSessionCoordinator:
    """All transitions happen under one lock; deliveries are published after it."""

    def __init__(
        self,
        *,
        clock: Clock,
        publisher: CallRoomEventPublisher,
        disconnect_grace: timedelta = timedelta(seconds=45),
        lone_guest_timeout: timedelta = timedelta(minutes=30),
    ) -> None:
        if disconnect_grace <= timedelta(0) or lone_guest_timeout <= timedelta(0):
            raise ValueError("call room timeouts must be positive")
        self._clock = clock
        self._publisher = publisher
        self._disconnect_grace = disconnect_grace
        self._lone_guest_timeout = lone_guest_timeout
        self._rooms: dict[UUID, _Room] = {}
        self._connections: dict[UUID, tuple[UUID, UUID]] = {}
        self._generation = 0
        self._lock = asyncio.Lock()

    async def connect(
        self,
        entry: CallRoomEntry,
        connection_id: UUID,
        *,
        resume_generation: int | None = None,
    ) -> None:
        """Attach a transport; ``resume_generation`` says the same client came back.

        A client that still holds its live peer connections names the generation they
        belong to. While that seat exists the generation stays, so nobody rebuilds
        working media over a signaling blip. Any other value joins afresh.
        """
        now = self._clock.now()
        async with self._lock:
            out = self._sweep_locked(now)
            out += self._connect_locked(entry, connection_id, now, resume_generation)
        await self._publish(out)

    async def disconnect(self, connection_id: UUID) -> None:
        """Transport closed; a joined participant keeps its seat for the grace period."""
        now = self._clock.now()
        out: Deliveries = []
        async with self._lock:
            located = self._locate(connection_id)
            self._connections.pop(connection_id, None)
            if located is not None:
                room, participant = located
                participant.connection_id = None
                if participant.is_host and room.host_absent_since is None:
                    room.host_absent_since = now
                if participant.is_joined:
                    participant.disconnected_at = now
                    out += self._to_joined_others(
                        room,
                        participant,
                        ParticipantReconnectingEvent(participant.participant_id),
                    )
                else:
                    del room.participants[participant.participant_id]
                    out += self._waiting_changed(room)
                self._drop_if_empty(room)
        await self._publish(out)

    async def leave(
        self,
        connection_id: UUID,
        *,
        reason: CallLeaveReason = CallLeaveReason.LEFT,
        removal: CallRemovalReason | None = None,
    ) -> None:
        """Leave immediately; with ``removal`` the connection is told and closed."""
        now = self._clock.now()
        out: Deliveries = []
        async with self._lock:
            located = self._locate(connection_id)
            if located is not None:
                room, participant = located
                out += self._remove_locked(room, participant, reason, removal, now)
                self._drop_if_empty(room)
        await self._publish(out)

    async def relay(
        self,
        connection_id: UUID,
        *,
        to_participant_id: UUID,
        to_generation: int,
        kind: CallSignalKind,
        payload: str,
    ) -> bool:
        """Relay one signal; stale or unauthorized frames are dropped silently."""
        delivery: CallRoomDelivery | None = None
        async with self._lock:
            located = self._locate(connection_id)
            if located is not None:
                room, sender = located
                target = room.participants.get(to_participant_id)
                if (
                    sender.is_joined
                    and target is not None
                    and target is not sender
                    and target.is_joined
                    and target.connection_id is not None
                    and target.generation == to_generation
                    and (sender.is_host or target.is_host or room.host_connected())
                ):
                    delivery = CallRoomDelivery(
                        target.connection_id,
                        SignalEvent(
                            from_participant_id=sender.participant_id,
                            from_generation=sender.generation,
                            kind=kind,
                            payload=payload,
                        ),
                    )
        if delivery is None:
            return False
        await self._publish([delivery])
        return True

    async def grant(self, room_id: UUID, guest_id: UUID) -> None:
        """Apply a committed approval to a guest who is waiting live."""
        out: Deliveries = []
        async with self._lock:
            room = self._rooms.get(room_id)
            participant = room.by_guest(guest_id) if room is not None else None
            if room is not None and participant is not None and not participant.is_joined:
                participant.status = CallParticipantStatus.WAITING_SEAT
                out += self._seat_or_queue(room, participant)
        await self._publish(out)

    async def remove_guests(
        self,
        room_id: UUID,
        guest_ids: frozenset[UUID],
        reason: CallRemovalReason,
    ) -> None:
        now = self._clock.now()
        out: Deliveries = []
        async with self._lock:
            room = self._rooms.get(room_id)
            if room is not None:
                for participant in list(room.participants.values()):
                    if participant.guest_id in guest_ids:
                        out += self._remove_locked(
                            room, participant, CallLeaveReason.REVOKED, reason, now
                        )
                self._drop_if_empty(room)
        await self._publish(out)

    async def end(self, room_id: UUID, reason: CallRemovalReason) -> None:
        out: Deliveries = []
        async with self._lock:
            room = self._rooms.pop(room_id, None)
            if room is not None:
                for participant in room.participants.values():
                    if participant.connection_id is not None:
                        self._connections.pop(participant.connection_id, None)
                        out.append(
                            CallRoomDelivery(participant.connection_id, RemovedEvent(reason))
                        )
        await self._publish(out)

    async def sweep(self) -> None:
        now = self._clock.now()
        async with self._lock:
            out = self._sweep_locked(now)
        await self._publish(out)

    def _connect_locked(
        self,
        entry: CallRoomEntry,
        connection_id: UUID,
        now: datetime,
        resume_generation: int | None,
    ) -> Deliveries:
        out: Deliveries = []
        room = self._rooms.get(entry.room_id)
        if room is None:
            room = _Room(
                room_id=entry.room_id,
                max_participants=entry.max_participants,
                host_absent_since=now,
            )
            self._rooms[entry.room_id] = room
        room.max_participants = entry.max_participants
        self._generation += 1
        participant = room.by_identity(entry.identity)
        if participant is None:
            participant = _Participant(
                participant_id=uuid4(),
                identity=entry.identity,
                role=entry.role,
                display_name=entry.display_name,
                guest_id=entry.guest_id,
                status=CallParticipantStatus.WAITING_APPROVAL,
                generation=self._generation,
                connection_id=connection_id,
            )
            room.participants[participant.participant_id] = participant
        else:
            if participant.connection_id is not None:
                self._connections.pop(participant.connection_id, None)
                out.append(
                    CallRoomDelivery(
                        participant.connection_id,
                        RemovedEvent(CallRemovalReason.REPLACED),
                    )
                )
            participant.connection_id = connection_id
            participant.disconnected_at = None
            if not participant.is_joined or participant.generation != resume_generation:
                participant.generation = self._generation
            participant.display_name = entry.display_name
        self._connections[connection_id] = (room.room_id, participant.participant_id)

        if participant.is_host:
            participant.status = CallParticipantStatus.JOINED
            room.host_absent_since = None
        elif not participant.is_joined:
            if not entry.approved:
                participant.status = CallParticipantStatus.WAITING_APPROVAL
                out.append(CallRoomDelivery(connection_id, self._state(room, participant)))
                out += self._waiting_changed(room)
                return out
            participant.status = CallParticipantStatus.WAITING_SEAT
            return out + self._seat_or_queue(room, participant)

        out.append(CallRoomDelivery(connection_id, self._state(room, participant)))
        out += self._to_joined_others(room, participant, ParticipantJoinedEvent(participant.view()))
        return out

    def _seat_or_queue(self, room: _Room, participant: _Participant) -> Deliveries:
        out: Deliveries = []
        if room.has_free_guest_seat():
            participant.status = CallParticipantStatus.JOINED
            out += self._to_joined_others(
                room, participant, ParticipantJoinedEvent(participant.view())
            )
        if participant.connection_id is not None:
            out.append(CallRoomDelivery(participant.connection_id, self._state(room, participant)))
        return out + self._waiting_changed(room)

    def _remove_locked(
        self,
        room: _Room,
        participant: _Participant,
        reason: CallLeaveReason,
        removal: CallRemovalReason | None,
        now: datetime,
    ) -> Deliveries:
        out: Deliveries = []
        if participant.connection_id is not None:
            self._connections.pop(participant.connection_id, None)
            if removal is not None:
                out.append(CallRoomDelivery(participant.connection_id, RemovedEvent(removal)))
        room.participants.pop(participant.participant_id, None)
        if participant.is_host and room.host_absent_since is None:
            room.host_absent_since = now
        if participant.is_joined:
            out += self._to_joined_others(
                room,
                participant,
                ParticipantLeftEvent(participant.participant_id, reason),
            )
            if not participant.is_host:
                out += self._fill_seats(room)
        else:
            out += self._waiting_changed(room)
        return out

    def _fill_seats(self, room: _Room) -> Deliveries:
        out: Deliveries = []
        for candidate in room.waiting():
            if candidate.status is not CallParticipantStatus.WAITING_SEAT:
                continue
            if not room.has_free_guest_seat():
                break
            out += self._seat_or_queue(room, candidate)
        return out

    def _sweep_locked(self, now: datetime) -> Deliveries:
        out: Deliveries = []
        for room in list(self._rooms.values()):
            for participant in list(room.participants.values()):
                if (
                    participant.connection_id is None
                    and participant.disconnected_at is not None
                    and now - participant.disconnected_at >= self._disconnect_grace
                ):
                    out += self._remove_locked(
                        room, participant, CallLeaveReason.CONNECTION_LOST, None, now
                    )
            if (
                room.host_absent_since is not None
                and now - room.host_absent_since >= self._lone_guest_timeout
            ):
                for participant in list(room.participants.values()):
                    if not participant.is_host:
                        out += self._remove_locked(
                            room,
                            participant,
                            CallLeaveReason.HOST_TIMEOUT,
                            CallRemovalReason.HOST_TIMEOUT,
                            now,
                        )
            self._drop_if_empty(room)
        return out

    def _state(self, room: _Room, participant: _Participant) -> SessionStateEvent:
        return SessionStateEvent(
            you=participant.view(),
            status=participant.status,
            participants=(
                tuple(
                    other.view()
                    for other in room.participants.values()
                    if other is not participant and other.is_joined
                )
                if participant.is_joined
                else ()
            ),
            waiting=room.waiting_views() if participant.is_host else (),
            max_participants=room.max_participants,
        )

    def _to_joined_others(
        self,
        room: _Room,
        participant: _Participant,
        event: CallRoomEvent,
    ) -> Deliveries:
        return [
            CallRoomDelivery(other.connection_id, event)
            for other in room.participants.values()
            if other is not participant and other.is_joined and other.connection_id is not None
        ]

    def _waiting_changed(self, room: _Room) -> Deliveries:
        host = room.host()
        if host is None or host.connection_id is None:
            return []
        return [CallRoomDelivery(host.connection_id, WaitingChangedEvent(room.waiting_views()))]

    def _locate(self, connection_id: UUID) -> tuple[_Room, _Participant] | None:
        mapping = self._connections.get(connection_id)
        if mapping is None:
            return None
        room = self._rooms.get(mapping[0])
        participant = room.participants.get(mapping[1]) if room is not None else None
        if room is None or participant is None or participant.connection_id != connection_id:
            return None
        return room, participant

    def _drop_if_empty(self, room: _Room) -> None:
        if not room.participants:
            self._rooms.pop(room.room_id, None)

    async def _publish(self, deliveries: Deliveries) -> None:
        if deliveries:
            await self._publisher.publish(tuple(deliveries))
