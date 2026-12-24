"""Live call-room coordinator specifications."""

from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

from messenger.application.call_sessions.coordinator import CallRoomSessionCoordinator
from messenger.application.call_sessions.events import (
    CallLeaveReason,
    CallParticipantRole,
    CallParticipantStatus,
    CallRemovalReason,
    CallRoomEntry,
    CallRoomEvent,
    CallSignalKind,
    ParticipantJoinedEvent,
    ParticipantLeftEvent,
    ParticipantReconnectingEvent,
    RemovedEvent,
    SessionStateEvent,
    SignalEvent,
    WaitingChangedEvent,
)
from tests.application.fakes import RecordingCallRoomPublisher
from tests.test_auth_http import MutableClock

NOW = datetime(2026, 12, 1, 12, 0, tzinfo=UTC)
ROOM_ID = UUID("4c8d1f0e-2b6a-4f3e-9d7c-0a1b2c3d4e5f")


class Harness:
    def __init__(self, *, max_participants: int = 2) -> None:
        self.clock = MutableClock(NOW)
        self.publisher = RecordingCallRoomPublisher()
        self.coordinator = CallRoomSessionCoordinator(
            clock=self.clock,
            publisher=self.publisher,
            disconnect_grace=timedelta(seconds=45),
            lone_guest_timeout=timedelta(minutes=30),
        )
        self.max_participants = max_participants

    def host(self) -> CallRoomEntry:
        return CallRoomEntry(
            room_id=ROOM_ID,
            identity="host:owner",
            role=CallParticipantRole.HOST,
            display_name="Alice",
            approved=True,
            max_participants=self.max_participants,
        )

    def guest(self, guest_id: UUID, *, approved: bool, name: str = "Bob") -> CallRoomEntry:
        return CallRoomEntry(
            room_id=ROOM_ID,
            identity=f"guest:{guest_id}",
            role=CallParticipantRole.GUEST,
            display_name=name,
            approved=approved,
            max_participants=self.max_participants,
            guest_id=guest_id,
        )

    def take(self, connection_id: UUID) -> list[CallRoomEvent]:
        events = [d.event for d in self.publisher.deliveries if d.connection_id == connection_id]
        self.publisher.deliveries = [
            d for d in self.publisher.deliveries if d.connection_id != connection_id
        ]
        return events

    def last_state(self, connection_id: UUID) -> SessionStateEvent:
        states = [e for e in self.take(connection_id) if isinstance(e, SessionStateEvent)]
        assert states, "expected a session_state"
        return states[-1]


async def test_guest_waits_for_approval_before_the_host_arrives() -> None:
    h = Harness()
    guest_id, guest_conn, host_conn = uuid4(), uuid4(), uuid4()

    await h.coordinator.connect(h.guest(guest_id, approved=False), guest_conn)
    guest_state = h.last_state(guest_conn)
    await h.coordinator.connect(h.host(), host_conn)
    host_state = h.last_state(host_conn)

    assert guest_state.status is CallParticipantStatus.WAITING_APPROVAL
    assert guest_state.participants == ()
    assert guest_state.waiting == ()
    assert host_state.status is CallParticipantStatus.JOINED
    assert [item.guest_id for item in host_state.waiting] == [guest_id]
    assert host_state.participants == ()


async def test_grant_seats_waiting_guest_and_tells_everyone() -> None:
    h = Harness()
    guest_id, guest_conn, host_conn = uuid4(), uuid4(), uuid4()
    await h.coordinator.connect(h.host(), host_conn)
    await h.coordinator.connect(h.guest(guest_id, approved=False), guest_conn)
    h.take(host_conn)
    h.take(guest_conn)

    await h.coordinator.grant(ROOM_ID, guest_id)

    guest_state = h.last_state(guest_conn)
    host_events = h.take(host_conn)
    assert guest_state.status is CallParticipantStatus.JOINED
    assert [p.role for p in guest_state.participants] == [CallParticipantRole.HOST]
    joined = [e for e in host_events if isinstance(e, ParticipantJoinedEvent)]
    assert [e.participant.display_name for e in joined] == ["Bob"]
    assert WaitingChangedEvent(waiting=()) in host_events


async def test_new_connection_replaces_old_and_bumps_generation() -> None:
    h = Harness()
    guest_id, first, second, host_conn = uuid4(), uuid4(), uuid4(), uuid4()
    await h.coordinator.connect(h.host(), host_conn)
    await h.coordinator.connect(h.guest(guest_id, approved=True), first)
    first_state = h.last_state(first)
    h.take(host_conn)

    await h.coordinator.connect(h.guest(guest_id, approved=True), second)

    assert h.take(first) == [RemovedEvent(CallRemovalReason.REPLACED)]
    second_state = h.last_state(second)
    assert second_state.you.participant_id == first_state.you.participant_id
    assert second_state.you.generation > first_state.you.generation
    rejoined = [e for e in h.take(host_conn) if isinstance(e, ParticipantJoinedEvent)]
    assert rejoined[-1].participant.generation == second_state.you.generation
    # The replaced transport closing later must not disturb the live connection.
    await h.coordinator.disconnect(first)
    assert h.take(host_conn) == []


async def test_resuming_transport_keeps_generation_so_live_media_survives() -> None:
    h = Harness()
    guest_id, first, second, host_conn = uuid4(), uuid4(), uuid4(), uuid4()
    await h.coordinator.connect(h.host(), host_conn)
    await h.coordinator.connect(h.guest(guest_id, approved=True), first)
    joined = h.last_state(first).you
    await h.coordinator.disconnect(first)
    h.take(host_conn)

    await h.coordinator.connect(
        h.guest(guest_id, approved=True), second, resume_generation=joined.generation
    )

    assert h.last_state(second).you == joined
    # The others still learn that signaling is back, with the unchanged generation.
    assert h.take(host_conn) == [ParticipantJoinedEvent(joined)]


async def test_resume_joins_afresh_when_the_generation_is_not_the_live_one() -> None:
    h = Harness()
    guest_id, first, second, third = uuid4(), uuid4(), uuid4(), uuid4()
    await h.coordinator.connect(h.host(), uuid4())
    await h.coordinator.connect(h.guest(guest_id, approved=True), first)
    stale = h.last_state(first).you.generation
    # Another tab took over, so the first page's peer connections are obsolete.
    await h.coordinator.connect(h.guest(guest_id, approved=True), second)
    taken_over = h.last_state(second).you

    await h.coordinator.connect(h.guest(guest_id, approved=True), third, resume_generation=stale)
    current = h.last_state(third).you.generation
    assert current > taken_over.generation

    # After the grace period the seat is gone: a new participant, not a resumed one.
    await h.coordinator.disconnect(third)
    h.clock.instant = NOW + timedelta(seconds=46)
    late = uuid4()
    await h.coordinator.connect(h.guest(guest_id, approved=True), late, resume_generation=current)
    rejoined = h.last_state(late).you
    assert rejoined.participant_id != taken_over.participant_id
    assert rejoined.generation > current


async def test_waiting_guest_cannot_resume_into_a_seat() -> None:
    h = Harness()
    guest_id, first, second = uuid4(), uuid4(), uuid4()
    await h.coordinator.connect(h.guest(guest_id, approved=False), first)
    generation = h.last_state(first).you.generation

    await h.coordinator.connect(
        h.guest(guest_id, approved=False), second, resume_generation=generation
    )

    state = h.last_state(second)
    assert state.status is CallParticipantStatus.WAITING_APPROVAL
    assert state.you.generation > generation


async def test_signals_reach_only_the_current_generation_of_joined_participants() -> None:
    h = Harness(max_participants=3)
    host_conn, guest_conn, waiting_conn = uuid4(), uuid4(), uuid4()
    await h.coordinator.connect(h.host(), host_conn)
    await h.coordinator.connect(h.guest(uuid4(), approved=True), guest_conn)
    await h.coordinator.connect(h.guest(uuid4(), approved=False, name="Eve"), waiting_conn)
    host = h.last_state(host_conn).you
    guest = h.last_state(guest_conn).you
    waiting = h.last_state(waiting_conn).you

    delivered = await h.coordinator.relay(
        guest_conn,
        to_participant_id=host.participant_id,
        to_generation=host.generation,
        kind=CallSignalKind.OFFER,
        payload="v=0",
    )
    stale = await h.coordinator.relay(
        guest_conn,
        to_participant_id=host.participant_id,
        to_generation=host.generation - 1,
        kind=CallSignalKind.ICE,
        payload="candidate",
    )
    to_waiting = await h.coordinator.relay(
        host_conn,
        to_participant_id=waiting.participant_id,
        to_generation=waiting.generation,
        kind=CallSignalKind.OFFER,
        payload="v=0",
    )
    from_waiting = await h.coordinator.relay(
        waiting_conn,
        to_participant_id=host.participant_id,
        to_generation=host.generation,
        kind=CallSignalKind.OFFER,
        payload="v=0",
    )

    assert (delivered, stale, to_waiting, from_waiting) == (True, False, False, False)
    signals = [e for e in h.take(host_conn) if isinstance(e, SignalEvent)]
    assert signals == [
        SignalEvent(
            from_participant_id=guest.participant_id,
            from_generation=guest.generation,
            kind=CallSignalKind.OFFER,
            payload="v=0",
        )
    ]


async def test_guests_exchange_signals_only_while_host_is_connected() -> None:
    h = Harness(max_participants=3)
    host_conn, first_conn, second_conn = uuid4(), uuid4(), uuid4()
    await h.coordinator.connect(h.host(), host_conn)
    await h.coordinator.connect(h.guest(uuid4(), approved=True), first_conn)
    await h.coordinator.connect(h.guest(uuid4(), approved=True, name="Eve"), second_conn)
    second = h.last_state(second_conn).you

    async def guest_to_guest() -> bool:
        return await h.coordinator.relay(
            first_conn,
            to_participant_id=second.participant_id,
            to_generation=second.generation,
            kind=CallSignalKind.OFFER,
            payload="v=0",
        )

    assert await guest_to_guest()
    await h.coordinator.disconnect(host_conn)
    assert not await guest_to_guest()


async def test_host_seat_is_reserved_and_freed_seat_goes_to_waiting_guest() -> None:
    h = Harness(max_participants=2)
    first_conn, second_conn, host_conn = uuid4(), uuid4(), uuid4()
    await h.coordinator.connect(h.guest(uuid4(), approved=True), first_conn)
    await h.coordinator.connect(h.guest(uuid4(), approved=True, name="Eve"), second_conn)
    await h.coordinator.connect(h.host(), host_conn)

    assert h.last_state(first_conn).status is CallParticipantStatus.JOINED
    assert h.last_state(second_conn).status is CallParticipantStatus.WAITING_SEAT
    assert h.last_state(host_conn).status is CallParticipantStatus.JOINED

    await h.coordinator.leave(first_conn)

    assert h.last_state(second_conn).status is CallParticipantStatus.JOINED
    host_events = h.take(host_conn)
    assert any(
        isinstance(e, ParticipantLeftEvent) and e.reason is CallLeaveReason.LEFT
        for e in host_events
    )
    assert any(isinstance(e, ParticipantJoinedEvent) for e in host_events)


async def test_joined_participant_keeps_identity_within_grace_then_leaves() -> None:
    h = Harness()
    guest_id, guest_conn, again_conn, host_conn = uuid4(), uuid4(), uuid4(), uuid4()
    await h.coordinator.connect(h.host(), host_conn)
    await h.coordinator.connect(h.guest(guest_id, approved=True), guest_conn)
    participant_id = h.last_state(guest_conn).you.participant_id
    h.take(host_conn)

    await h.coordinator.disconnect(guest_conn)
    assert h.take(host_conn) == [ParticipantReconnectingEvent(participant_id)]
    h.clock.instant = NOW + timedelta(seconds=30)
    await h.coordinator.connect(h.guest(guest_id, approved=True), again_conn)
    assert h.last_state(again_conn).you.participant_id == participant_id

    await h.coordinator.disconnect(again_conn)
    h.take(host_conn)
    h.clock.instant = NOW + timedelta(seconds=30 + 45)
    await h.coordinator.sweep()
    assert h.take(host_conn) == [
        ParticipantLeftEvent(participant_id, CallLeaveReason.CONNECTION_LOST)
    ]


async def test_waiting_guest_disconnect_is_dropped_immediately() -> None:
    h = Harness()
    host_conn, guest_conn = uuid4(), uuid4()
    await h.coordinator.connect(h.host(), host_conn)
    await h.coordinator.connect(h.guest(uuid4(), approved=False), guest_conn)
    h.take(host_conn)

    await h.coordinator.disconnect(guest_conn)

    assert h.take(host_conn) == [WaitingChangedEvent(waiting=())]


async def test_lone_guests_are_removed_after_host_timeout() -> None:
    h = Harness()
    guest_conn = uuid4()
    await h.coordinator.connect(h.guest(uuid4(), approved=True), guest_conn)
    h.take(guest_conn)

    h.clock.instant = NOW + timedelta(minutes=29)
    await h.coordinator.sweep()
    assert h.take(guest_conn) == []
    h.clock.instant = NOW + timedelta(minutes=30)
    await h.coordinator.sweep()
    assert h.take(guest_conn) == [RemovedEvent(CallRemovalReason.HOST_TIMEOUT)]


async def test_host_presence_resets_lone_guest_timer() -> None:
    h = Harness()
    guest_conn, host_conn = uuid4(), uuid4()
    await h.coordinator.connect(h.guest(uuid4(), approved=True), guest_conn)
    h.clock.instant = NOW + timedelta(minutes=20)
    await h.coordinator.connect(h.host(), host_conn)
    await h.coordinator.disconnect(host_conn)
    h.take(guest_conn)

    h.clock.instant = NOW + timedelta(minutes=45)
    await h.coordinator.sweep()

    assert RemovedEvent(CallRemovalReason.HOST_TIMEOUT) not in h.take(guest_conn)


async def test_revocation_and_end_remove_live_participants() -> None:
    h = Harness(max_participants=3)
    guest_id, guest_conn, other_conn, host_conn = uuid4(), uuid4(), uuid4(), uuid4()
    await h.coordinator.connect(h.host(), host_conn)
    await h.coordinator.connect(h.guest(guest_id, approved=True), guest_conn)
    await h.coordinator.connect(h.guest(uuid4(), approved=True, name="Eve"), other_conn)
    guest_participant = h.last_state(guest_conn).you.participant_id
    h.take(host_conn)
    h.take(other_conn)

    await h.coordinator.remove_guests(ROOM_ID, frozenset({guest_id}), CallRemovalReason.REVOKED)

    assert h.take(guest_conn) == [RemovedEvent(CallRemovalReason.REVOKED)]
    assert ParticipantLeftEvent(guest_participant, CallLeaveReason.REVOKED) in h.take(host_conn)
    assert h.take(other_conn) == [ParticipantLeftEvent(guest_participant, CallLeaveReason.REVOKED)]

    await h.coordinator.end(ROOM_ID, CallRemovalReason.ENDED)
    assert h.take(host_conn) == [RemovedEvent(CallRemovalReason.ENDED)]
    assert h.take(other_conn) == [RemovedEvent(CallRemovalReason.ENDED)]
    assert not await h.coordinator.relay(
        host_conn,
        to_participant_id=guest_participant,
        to_generation=1,
        kind=CallSignalKind.OFFER,
        payload="v=0",
    )
