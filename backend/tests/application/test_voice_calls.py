"""Authorized one-to-one call signaling state-machine specifications."""

from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest

from messenger.application.calls import (
    CallSignalCommand,
    CallSignalNotification,
    CallSignalType,
    VoiceCallCoordinator,
)
from messenger.application.errors import CallStateConflictError, ConversationNotFoundError
from messenger.application.ports.clock import Clock
from messenger.domain.entities import Conversation, Device, User
from tests.application.fakes import (
    FakeMessagingUnitOfWorkFactory,
    FixedClock,
    IdentityState,
    RecordingPushNotifier,
)

NOW = datetime(2026, 8, 19, 12, 0, tzinfo=UTC)
OFFER_SIGNATURE = "a" * 128
ANSWER_SIGNATURE = "b" * 128


@dataclass(slots=True)
class RecordingCallNotifier:
    notifications: list[CallSignalNotification] = field(default_factory=list)

    async def publish(self, notifications: tuple[CallSignalNotification, ...]) -> None:
        self.notifications.extend(notifications)


@dataclass(slots=True)
class MutableClock:
    instant: datetime = NOW

    def now(self) -> datetime:
        return self.instant

    def advance(self, seconds: float) -> None:
        self.instant += timedelta(seconds=seconds)


def fixture(
    clock: Clock | None = None,
    maximum_candidates_per_side: int = 64,
) -> tuple[
    VoiceCallCoordinator,
    RecordingCallNotifier,
    RecordingPushNotifier,
    User,
    Device,
    User,
    Device,
    User,
    IdentityState,
    Conversation,
]:
    alice = User.create(username="alice", display_name="Alice", now=NOW)
    bob = User.create(username="bob", display_name="Bob", now=NOW)
    mallory = User.create(username="mallory", display_name="Mallory", now=NOW)
    alice_device = Device.create(user_id=alice.id, name="Alice phone", now=NOW)
    bob_device = Device.create(user_id=bob.id, name="Bob phone", now=NOW)
    conversation = Conversation.create_direct(
        created_by=alice.id,
        other_user_id=bob.id,
        now=NOW,
    )
    state = IdentityState(
        users={item.id: item for item in (alice, bob, mallory)},
        devices={item.id: item for item in (alice_device, bob_device)},
        conversations={conversation.id: conversation},
    )
    realtime = RecordingCallNotifier()
    push = RecordingPushNotifier()
    coordinator = VoiceCallCoordinator(
        unit_of_work=FakeMessagingUnitOfWorkFactory(state),
        clock=clock or FixedClock(NOW),
        realtime_notifier=realtime,
        push_notifier=push,
        maximum_candidates_per_side=maximum_candidates_per_side,
    )
    return (
        coordinator,
        realtime,
        push,
        alice,
        alice_device,
        bob,
        bob_device,
        mallory,
        state,
        conversation,
    )


async def test_offer_answer_candidate_and_end_are_device_scoped() -> None:
    coordinator, realtime, push, alice, alice_device, bob, bob_device, _, _, conversation = (
        fixture()
    )
    call_id = uuid4()

    await coordinator.execute(
        CallSignalCommand(
            CallSignalType.OFFER,
            alice.id,
            alice_device.id,
            conversation.id,
            call_id,
            sdp="offer-sdp",
            identity_signature=OFFER_SIGNATURE,
        )
    )
    offer = realtime.notifications.pop()
    assert offer.user_id == bob.id
    assert offer.target_device_id is None
    assert offer.sdp == "offer-sdp"
    assert offer.identity_signature == OFFER_SIGNATURE
    snapshot = await coordinator.snapshot(user_id=bob.id, device_id=bob_device.id)
    assert snapshot[0].identity_signature == OFFER_SIGNATURE
    assert push.notifications[0].event_type == "incoming_call"
    assert push.notifications[0].message_id is None
    assert push.notifications[0].call_id == call_id

    await coordinator.execute(
        CallSignalCommand(
            CallSignalType.ANSWER,
            bob.id,
            bob_device.id,
            conversation.id,
            call_id,
            sdp="answer-sdp",
            identity_signature=ANSWER_SIGNATURE,
        )
    )
    answer, answered_elsewhere = realtime.notifications
    assert answer.user_id == alice.id
    assert answer.target_device_id == alice_device.id
    assert answer.identity_signature == ANSWER_SIGNATURE
    assert answered_elsewhere.excluded_device_id == bob_device.id

    realtime.notifications.clear()
    await coordinator.execute(
        CallSignalCommand(
            CallSignalType.ICE_CANDIDATE,
            bob.id,
            bob_device.id,
            conversation.id,
            call_id,
            candidate='{"candidate":"candidate:1"}',
        )
    )
    assert realtime.notifications[0].target_device_id == alice_device.id

    await coordinator.execute(
        CallSignalCommand(
            CallSignalType.ENDED,
            alice.id,
            alice_device.id,
            conversation.id,
            call_id,
            reason="hangup",
        )
    )
    assert realtime.notifications[-1].user_id == bob.id
    assert realtime.notifications[-1].target_device_id == bob_device.id
    assert await coordinator.snapshot(user_id=bob.id, device_id=bob_device.id) == ()


async def test_callee_candidate_is_dropped_until_authenticated_answer_is_bound() -> None:
    coordinator, realtime, _, alice, alice_device, bob, bob_device, _, _, conversation = fixture()
    call_id = uuid4()
    await coordinator.execute(offer(alice.id, alice_device.id, conversation.id, call_id))
    realtime.notifications.clear()

    await coordinator.execute(
        CallSignalCommand(
            CallSignalType.ICE_CANDIDATE,
            bob.id,
            bob_device.id,
            conversation.id,
            call_id,
            candidate='{"candidate":"candidate:early"}',
        )
    )

    assert realtime.notifications == []
    snapshot = await coordinator.snapshot(user_id=bob.id, device_id=bob_device.id)
    assert [item.signal_type for item in snapshot] == [CallSignalType.OFFER]


async def test_outsider_and_group_calls_are_rejected() -> None:
    coordinator, _, _, alice, alice_device, bob, _, mallory, state, conversation = fixture()
    mallory_device = Device.create(user_id=mallory.id, name="Mallory phone", now=NOW)
    state.devices[mallory_device.id] = mallory_device
    with pytest.raises(ConversationNotFoundError):
        await coordinator.execute(
            CallSignalCommand(
                CallSignalType.OFFER,
                mallory.id,
                mallory_device.id,
                conversation.id,
                uuid4(),
                sdp="offer",
                identity_signature=OFFER_SIGNATURE,
            )
        )

    group = Conversation.create_group(
        created_by=alice.id,
        title="Group",
        now=NOW,
    ).add_member(bob.id, NOW)
    state.conversations[group.id] = group
    with pytest.raises(CallStateConflictError):
        await coordinator.execute(
            CallSignalCommand(
                CallSignalType.OFFER,
                alice.id,
                alice_device.id,
                group.id,
                uuid4(),
                sdp="offer",
                identity_signature=OFFER_SIGNATURE,
            )
        )


async def test_first_answer_device_wins_and_later_device_is_ended_without_conflict() -> None:
    coordinator, realtime, _, alice, alice_device, bob, bob_device, _, state, conversation = (
        fixture()
    )
    bob_tablet = Device.create(user_id=bob.id, name="Bob tablet", now=NOW)
    state.devices[bob_tablet.id] = bob_tablet
    call_id = uuid4()
    await coordinator.execute(
        CallSignalCommand(
            CallSignalType.OFFER,
            alice.id,
            alice_device.id,
            conversation.id,
            call_id,
            sdp="offer-sdp",
            identity_signature=OFFER_SIGNATURE,
        )
    )
    await coordinator.execute(
        CallSignalCommand(
            CallSignalType.ANSWER,
            bob.id,
            bob_device.id,
            conversation.id,
            call_id,
            sdp="phone-answer",
            identity_signature=ANSWER_SIGNATURE,
        )
    )
    realtime.notifications.clear()

    await coordinator.execute(
        CallSignalCommand(
            CallSignalType.ANSWER,
            bob.id,
            bob_tablet.id,
            conversation.id,
            call_id,
            sdp="tablet-answer",
            identity_signature="c" * 128,
        )
    )

    assert len(realtime.notifications) == 1
    answered_elsewhere = realtime.notifications[0]
    assert answered_elsewhere.signal_type is CallSignalType.ENDED
    assert answered_elsewhere.target_device_id == bob_tablet.id
    assert answered_elsewhere.reason == "answered_elsewhere"

    realtime.notifications.clear()
    await coordinator.execute(
        CallSignalCommand(
            CallSignalType.REJECTED,
            bob.id,
            bob_tablet.id,
            conversation.id,
            call_id,
            reason="busy",
        )
    )
    assert realtime.notifications == []


async def test_busy_device_does_not_end_ringing_call_for_another_device() -> None:
    coordinator, realtime, _, alice, alice_device, bob, bob_device, _, state, conversation = (
        fixture()
    )
    bob_tablet = Device.create(user_id=bob.id, name="Bob tablet", now=NOW)
    state.devices[bob_tablet.id] = bob_tablet
    call_id = uuid4()
    await coordinator.execute(
        CallSignalCommand(
            CallSignalType.OFFER,
            alice.id,
            alice_device.id,
            conversation.id,
            call_id,
            sdp="offer-sdp",
            identity_signature=OFFER_SIGNATURE,
        )
    )
    realtime.notifications.clear()

    await coordinator.execute(
        CallSignalCommand(
            CallSignalType.REJECTED,
            bob.id,
            bob_device.id,
            conversation.id,
            call_id,
            reason="busy",
        )
    )

    assert realtime.notifications == []
    snapshot = await coordinator.snapshot(user_id=bob.id, device_id=bob_tablet.id)
    assert [item.signal_type for item in snapshot] == [CallSignalType.OFFER]

    await coordinator.execute(
        CallSignalCommand(
            CallSignalType.ANSWER,
            bob.id,
            bob_tablet.id,
            conversation.id,
            call_id,
            sdp="tablet-answer",
            identity_signature=ANSWER_SIGNATURE,
        )
    )
    assert realtime.notifications[0].signal_type is CallSignalType.ANSWER
    assert realtime.notifications[0].target_device_id == alice_device.id


async def test_explicit_decline_stops_ringing_on_other_callee_devices() -> None:
    coordinator, realtime, _, alice, alice_device, bob, bob_device, _, state, conversation = (
        fixture()
    )
    bob_tablet = Device.create(user_id=bob.id, name="Bob tablet", now=NOW)
    state.devices[bob_tablet.id] = bob_tablet
    call_id = uuid4()
    await coordinator.execute(
        CallSignalCommand(
            CallSignalType.OFFER,
            alice.id,
            alice_device.id,
            conversation.id,
            call_id,
            sdp="offer-sdp",
            identity_signature=OFFER_SIGNATURE,
        )
    )
    realtime.notifications.clear()

    await coordinator.execute(
        CallSignalCommand(
            CallSignalType.REJECTED,
            bob.id,
            bob_device.id,
            conversation.id,
            call_id,
            reason="declined",
        )
    )

    rejected, declined_elsewhere = realtime.notifications
    assert rejected.user_id == alice.id
    assert rejected.target_device_id == alice_device.id
    assert declined_elsewhere.user_id == bob.id
    assert declined_elsewhere.excluded_device_id == bob_device.id
    assert declined_elsewhere.reason == "declined_elsewhere"
    assert await coordinator.snapshot(user_id=bob.id, device_id=bob_tablet.id) == ()


def offer(
    user_id: UUID,
    device_id: UUID,
    conversation_id: UUID,
    call_id: UUID,
) -> CallSignalCommand:
    return CallSignalCommand(
        CallSignalType.OFFER,
        user_id,
        device_id,
        conversation_id,
        call_id,
        sdp="offer-sdp",
        identity_signature=OFFER_SIGNATURE,
    )


def answer(
    user_id: UUID,
    device_id: UUID,
    conversation_id: UUID,
    call_id: UUID,
) -> CallSignalCommand:
    return CallSignalCommand(
        CallSignalType.ANSWER,
        user_id,
        device_id,
        conversation_id,
        call_id,
        sdp="answer-sdp",
        identity_signature=ANSWER_SIGNATURE,
    )


def candidate(
    user_id: UUID,
    device_id: UUID,
    conversation_id: UUID,
    call_id: UUID,
    value: str = '{"candidate":"candidate:1"}',
) -> CallSignalCommand:
    return CallSignalCommand(
        CallSignalType.ICE_CANDIDATE,
        user_id,
        device_id,
        conversation_id,
        call_id,
        candidate=value,
    )


async def test_signal_for_unknown_call_is_answered_with_not_active_to_sender_only() -> None:
    coordinator, realtime, _, alice, alice_device, bob, bob_device, _, _, conversation = fixture()
    missing_call_id = uuid4()

    await coordinator.execute(candidate(bob.id, bob_device.id, conversation.id, missing_call_id))
    await coordinator.execute(answer(bob.id, bob_device.id, conversation.id, missing_call_id))

    assert [item.reason for item in realtime.notifications] == ["not_active", "not_active"]
    for reply in realtime.notifications:
        assert reply.signal_type is CallSignalType.ENDED
        assert reply.user_id == bob.id
        assert reply.target_device_id == bob_device.id
        assert reply.call_id == missing_call_id
        assert reply.conversation_id == conversation.id

    realtime.notifications.clear()
    await coordinator.execute(
        CallSignalCommand(
            CallSignalType.ENDED,
            alice.id,
            alice_device.id,
            conversation.id,
            missing_call_id,
            reason="hangup",
        )
    )
    assert realtime.notifications == []


async def test_late_answer_after_ring_expiry_gets_not_active_and_ringing_devices_stop() -> None:
    clock = MutableClock()
    coordinator, realtime, _, alice, alice_device, bob, bob_device, _, _, conversation = fixture(
        clock
    )
    call_id = uuid4()
    await coordinator.execute(offer(alice.id, alice_device.id, conversation.id, call_id))
    realtime.notifications.clear()
    clock.advance(61)

    await coordinator.execute(answer(bob.id, bob_device.id, conversation.id, call_id))

    expired_callee, expired_caller, late = realtime.notifications
    assert expired_callee.user_id == bob.id
    assert expired_callee.target_device_id is None
    assert expired_callee.reason == "timeout"
    assert expired_caller.target_device_id == alice_device.id
    assert expired_caller.reason == "timeout"
    assert late.signal_type is CallSignalType.ENDED
    assert late.target_device_id == bob_device.id
    assert late.reason == "not_active"


async def test_glare_offer_is_rejected_busy_and_existing_call_survives() -> None:
    coordinator, realtime, _, alice, alice_device, bob, bob_device, _, _, conversation = fixture()
    alice_call = uuid4()
    await coordinator.execute(offer(alice.id, alice_device.id, conversation.id, alice_call))
    realtime.notifications.clear()
    bob_call = uuid4()

    await coordinator.execute(offer(bob.id, bob_device.id, conversation.id, bob_call))

    (busy,) = realtime.notifications
    assert busy.signal_type is CallSignalType.REJECTED
    assert busy.reason == "busy"
    assert busy.call_id == bob_call
    assert busy.target_device_id == bob_device.id
    snapshot = await coordinator.snapshot(user_id=bob.id, device_id=bob_device.id)
    assert [item.call_id for item in snapshot] == [alice_call]


async def test_answered_call_rejects_new_offer_from_another_caller_device_as_busy() -> None:
    coordinator, realtime, _, alice, alice_device, bob, bob_device, _, state, conversation = (
        fixture()
    )
    alice_laptop = Device.create(user_id=alice.id, name="Alice laptop", now=NOW)
    state.devices[alice_laptop.id] = alice_laptop
    call_id = uuid4()
    await coordinator.execute(offer(alice.id, alice_device.id, conversation.id, call_id))
    await coordinator.execute(answer(bob.id, bob_device.id, conversation.id, call_id))
    realtime.notifications.clear()

    await coordinator.execute(offer(alice.id, alice_laptop.id, conversation.id, uuid4()))

    (busy,) = realtime.notifications
    assert busy.reason == "busy"
    assert busy.target_device_id == alice_laptop.id


async def test_same_caller_device_reoffer_replaces_its_abandoned_call() -> None:
    coordinator, realtime, push, alice, alice_device, bob, bob_device, _, _, conversation = (
        fixture()
    )
    first = uuid4()
    await coordinator.execute(offer(alice.id, alice_device.id, conversation.id, first))
    await coordinator.execute(answer(bob.id, bob_device.id, conversation.id, first))
    realtime.notifications.clear()
    second = uuid4()

    await coordinator.execute(offer(alice.id, alice_device.id, conversation.id, second))

    replaced, new_offer = realtime.notifications
    assert replaced.signal_type is CallSignalType.ENDED
    assert replaced.call_id == first
    assert replaced.reason == "replaced"
    assert replaced.user_id == bob.id
    assert replaced.target_device_id == bob_device.id
    assert new_offer.signal_type is CallSignalType.OFFER
    assert new_offer.call_id == second
    assert push.notifications[-1].call_id == second
    snapshot = await coordinator.snapshot(user_id=bob.id, device_id=bob_device.id)
    assert [item.call_id for item in snapshot] == [second]


async def test_exact_offer_retry_is_idempotent_and_foreign_call_id_reuse_conflicts() -> None:
    coordinator, realtime, _, alice, alice_device, bob, bob_device, _, _, conversation = fixture()
    call_id = uuid4()
    await coordinator.execute(offer(alice.id, alice_device.id, conversation.id, call_id))
    realtime.notifications.clear()

    await coordinator.execute(offer(alice.id, alice_device.id, conversation.id, call_id))
    assert realtime.notifications == []

    await coordinator.execute(offer(bob.id, bob_device.id, conversation.id, call_id))
    (conflict,) = realtime.notifications
    assert conflict.signal_type is CallSignalType.REJECTED
    assert conflict.reason == "conflict"
    assert conflict.target_device_id == bob_device.id


async def test_candidates_over_the_bound_are_dropped_without_ending_the_call() -> None:
    coordinator, realtime, _, alice, alice_device, bob, bob_device, _, _, conversation = fixture(
        maximum_candidates_per_side=2
    )
    call_id = uuid4()
    await coordinator.execute(offer(alice.id, alice_device.id, conversation.id, call_id))
    realtime.notifications.clear()

    for index in range(3):
        await coordinator.execute(
            candidate(
                alice.id,
                alice_device.id,
                conversation.id,
                call_id,
                f'{{"candidate":"candidate:{index}"}}',
            )
        )

    assert len(realtime.notifications) == 2
    snapshot = await coordinator.snapshot(user_id=bob.id, device_id=bob_device.id)
    assert [item.signal_type for item in snapshot] == [
        CallSignalType.OFFER,
        CallSignalType.ICE_CANDIDATE,
        CallSignalType.ICE_CANDIDATE,
    ]


async def test_stray_signals_from_devices_outside_the_call_are_dropped() -> None:
    coordinator, realtime, _, alice, alice_device, bob, bob_device, _, state, conversation = (
        fixture()
    )
    alice_laptop = Device.create(user_id=alice.id, name="Alice laptop", now=NOW)
    bob_tablet = Device.create(user_id=bob.id, name="Bob tablet", now=NOW)
    state.devices[alice_laptop.id] = alice_laptop
    state.devices[bob_tablet.id] = bob_tablet
    call_id = uuid4()
    await coordinator.execute(offer(alice.id, alice_device.id, conversation.id, call_id))
    await coordinator.execute(answer(bob.id, bob_device.id, conversation.id, call_id))
    realtime.notifications.clear()

    await coordinator.execute(candidate(alice.id, alice_laptop.id, conversation.id, call_id))
    await coordinator.execute(candidate(bob.id, bob_tablet.id, conversation.id, call_id))
    await coordinator.execute(answer(alice.id, alice_device.id, conversation.id, call_id))
    for actor_user, actor_device in ((alice.id, alice_laptop.id), (bob.id, bob_tablet.id)):
        await coordinator.execute(
            CallSignalCommand(
                CallSignalType.ENDED,
                actor_user,
                actor_device,
                conversation.id,
                call_id,
                reason="hangup",
            )
        )

    assert realtime.notifications == []
    snapshot = await coordinator.snapshot(user_id=alice.id, device_id=alice_device.id)
    assert [item.signal_type for item in snapshot] == [CallSignalType.ANSWER]


async def test_vanished_caller_ends_ringing_call_after_grace_and_frees_conversation() -> None:
    clock = MutableClock()
    coordinator, realtime, _, alice, alice_device, bob, bob_device, _, _, conversation = fixture(
        clock
    )
    await coordinator.device_connected(device_id=alice_device.id)
    call_id = uuid4()
    await coordinator.execute(offer(alice.id, alice_device.id, conversation.id, call_id))
    realtime.notifications.clear()
    await coordinator.device_disconnected(device_id=alice_device.id)

    clock.advance(19)
    await coordinator.sweep()
    assert realtime.notifications == []

    clock.advance(1)
    await coordinator.sweep()
    (lost,) = realtime.notifications
    assert lost.signal_type is CallSignalType.ENDED
    assert lost.reason == "connection_lost"
    assert lost.user_id == bob.id
    assert lost.target_device_id is None
    assert lost.call_id == call_id

    realtime.notifications.clear()
    await coordinator.execute(offer(bob.id, bob_device.id, conversation.id, uuid4()))
    assert [item.signal_type for item in realtime.notifications] == [CallSignalType.OFFER]


async def test_vanished_callee_ends_answered_call_for_the_caller() -> None:
    clock = MutableClock()
    coordinator, realtime, _, alice, alice_device, bob, bob_device, _, _, conversation = fixture(
        clock
    )
    await coordinator.device_connected(device_id=alice_device.id)
    await coordinator.device_connected(device_id=bob_device.id)
    call_id = uuid4()
    await coordinator.execute(offer(alice.id, alice_device.id, conversation.id, call_id))
    await coordinator.execute(answer(bob.id, bob_device.id, conversation.id, call_id))
    realtime.notifications.clear()
    await coordinator.device_disconnected(device_id=bob_device.id)

    clock.advance(44)
    await coordinator.sweep()
    assert realtime.notifications == []

    clock.advance(1)
    await coordinator.sweep()
    (lost,) = realtime.notifications
    assert lost.reason == "connection_lost"
    assert lost.user_id == alice.id
    assert lost.target_device_id == alice_device.id
    assert await coordinator.snapshot(user_id=alice.id, device_id=alice_device.id) == ()


async def test_reconnect_within_grace_and_extra_socket_keep_the_call() -> None:
    clock = MutableClock()
    coordinator, realtime, _, alice, alice_device, bob, bob_device, _, _, conversation = fixture(
        clock
    )
    await coordinator.device_connected(device_id=alice_device.id)
    await coordinator.device_connected(device_id=alice_device.id)
    call_id = uuid4()
    await coordinator.execute(offer(alice.id, alice_device.id, conversation.id, call_id))
    realtime.notifications.clear()

    # One of two sockets closing does not start the grace period.
    await coordinator.device_disconnected(device_id=alice_device.id)
    clock.advance(25)
    await coordinator.sweep()
    assert realtime.notifications == []

    await coordinator.device_disconnected(device_id=alice_device.id)
    clock.advance(5)
    await coordinator.device_connected(device_id=alice_device.id)
    clock.advance(16)
    await coordinator.sweep()

    # 46 s after the offer: past the 20 s grace of the earlier disconnect, but
    # the device is back, and 14 s of ring time remain for the snapshot.
    assert realtime.notifications == []
    snapshot = await coordinator.snapshot(user_id=bob.id, device_id=bob_device.id)
    assert [item.call_id for item in snapshot] == [call_id]


async def test_snapshot_does_not_replay_an_offer_that_cannot_be_answered_in_time() -> None:
    clock = MutableClock()
    coordinator, _, _, alice, alice_device, bob, bob_device, _, _, conversation = fixture(clock)
    call_id = uuid4()
    await coordinator.execute(offer(alice.id, alice_device.id, conversation.id, call_id))
    await coordinator.execute(candidate(alice.id, alice_device.id, conversation.id, call_id))

    clock.advance(45)
    replayed = await coordinator.snapshot(user_id=bob.id, device_id=bob_device.id)
    assert [item.signal_type for item in replayed] == [
        CallSignalType.OFFER,
        CallSignalType.ICE_CANDIDATE,
    ]

    clock.advance(6)
    assert await coordinator.snapshot(user_id=bob.id, device_id=bob_device.id) == ()


async def test_revoked_device_and_outsider_still_raise_authorization_errors() -> None:
    coordinator, _, _, alice, alice_device, _, _, mallory, state, conversation = fixture()
    mallory_device = Device.create(user_id=mallory.id, name="Mallory phone", now=NOW)
    state.devices[mallory_device.id] = mallory_device
    with pytest.raises(ConversationNotFoundError):
        await coordinator.execute(
            candidate(mallory.id, mallory_device.id, conversation.id, uuid4())
        )
    state.devices[alice_device.id] = alice_device.revoke(NOW)
    with pytest.raises(CallStateConflictError, match="active owned call device required"):
        await coordinator.execute(offer(alice.id, alice_device.id, conversation.id, uuid4()))
