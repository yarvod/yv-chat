"""Application specifications for atomic MLS generation coordination."""

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest

from messenger.application.conversation_crypto.acknowledge_welcome import (
    AcknowledgeConversationCryptoWelcome,
    AcknowledgeConversationCryptoWelcomeCommand,
)
from messenger.application.conversation_crypto.begin import (
    BeginConversationCrypto,
    BeginConversationCryptoCommand,
)
from messenger.application.conversation_crypto.dto import ConversationCryptoResult
from messenger.application.conversation_crypto.finalize import (
    DeviceWelcomeInput,
    FinalizeConversationCrypto,
    FinalizeConversationCryptoCommand,
)
from messenger.application.conversation_crypto.get_current import (
    GetCurrentConversationCrypto,
    GetCurrentConversationCryptoQuery,
)
from messenger.application.conversation_crypto.list_updates import (
    ListConversationCryptoUpdates,
    ListConversationCryptoUpdatesQuery,
)
from messenger.application.conversation_crypto.policy import ConversationCryptoPolicy
from messenger.application.errors import (
    ConversationCryptoConflictError,
    ConversationCryptoNotFoundError,
    ConversationNotFoundError,
    OwnedDeviceNotFoundError,
)
from messenger.application.sync import SyncEventType, SyncPolicy
from messenger.domain.entities import (
    Conversation,
    ConversationCryptoBlockReason,
    ConversationCryptoStatus,
    Device,
    DeviceCryptoIdentity,
    DeviceKeyPackage,
    Session,
)
from messenger.domain.entities.device_crypto_identity import expected_credential_identity
from tests.application.fakes import (
    FakeConversationCryptoUnitOfWorkFactory,
    FixedClock,
    IdentityState,
    RecordingRealtimeNotifier,
)

NOW = datetime(2026, 8, 11, 12, 0, tzinfo=UTC)
ALICE_ID = UUID("11111111-1111-4111-8111-111111111111")
BOB_ID = UUID("22222222-2222-4222-8222-222222222222")
ALICE_PHONE_ID = UUID("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1")
ALICE_LAPTOP_ID = UUID("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2")
BOB_PHONE_ID = UUID("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1")
BOB_LAPTOP_ID = UUID("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2")
ALICE_REPLACEMENT_ID = UUID("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3")
BOB_REPLACEMENT_ID = UUID("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3")
CONVERSATION_ID = UUID("cccccccc-cccc-4ccc-8ccc-cccccccccccc")
BOOTSTRAP_REQUEST_ID = UUID("dddddddd-dddd-4ddd-8ddd-dddddddddddd")
ROTATION_REQUEST_ID = UUID("dddddddd-0000-4000-8000-000000000002")
TAKEOVER_REQUEST_ID = UUID("dddddddd-0000-4000-8000-000000000003")
OUTSIDER_ID = UUID("33333333-3333-4333-8333-333333333333")
OUTSIDER_DEVICE_ID = UUID("cccccccc-0000-4000-8000-000000000001")
PENDING_TAKEOVER_AFTER = timedelta(seconds=120)
ROTATION_STARTED_AT = NOW + timedelta(seconds=3)


def crypto_identity(user_id: UUID, device_id: UUID, marker: int) -> DeviceCryptoIdentity:
    return DeviceCryptoIdentity.create(
        user_id=user_id,
        device_id=device_id,
        credential_identity=expected_credential_identity(user_id, device_id),
        signature_public_key=bytes([marker]) * 32,
        now=NOW,
    )


def bootstrap_state(*, omit_identity: UUID | None = None) -> IdentityState:
    conversation = Conversation.create_direct(
        created_by=ALICE_ID,
        other_user_id=BOB_ID,
        now=NOW,
        conversation_id=CONVERSATION_ID,
    )
    devices = {
        ALICE_PHONE_ID: Device.create(
            user_id=ALICE_ID,
            name="Alice phone",
            now=NOW,
            device_id=ALICE_PHONE_ID,
        ),
        ALICE_LAPTOP_ID: Device.create(
            user_id=ALICE_ID,
            name="Alice laptop",
            now=NOW,
            device_id=ALICE_LAPTOP_ID,
        ),
        BOB_PHONE_ID: Device.create(
            user_id=BOB_ID,
            name="Bob phone",
            now=NOW,
            device_id=BOB_PHONE_ID,
        ),
    }
    identities = {
        device_id: crypto_identity(device.user_id, device_id, index + 1)
        for index, (device_id, device) in enumerate(devices.items())
        if device_id != omit_identity
    }
    packages = tuple(
        DeviceKeyPackage.create(
            user_id=device.user_id,
            device_id=device_id,
            key_package=f"public-package-{device_id}".encode(),
            now=NOW,
        )
        for device_id, device in devices.items()
    )
    return IdentityState(
        devices=devices,
        device_crypto_identities=identities,
        device_key_packages={item.id: item for item in packages},
        conversations={CONVERSATION_ID: conversation},
    )


def begin_command() -> BeginConversationCryptoCommand:
    return BeginConversationCryptoCommand(
        user_id=ALICE_ID,
        device_id=ALICE_PHONE_ID,
        conversation_id=CONVERSATION_ID,
        bootstrap_request_id=BOOTSTRAP_REQUEST_ID,
    )


def begin_crypto(
    factory: FakeConversationCryptoUnitOfWorkFactory,
    now: datetime,
    notifier: RecordingRealtimeNotifier | None = None,
) -> BeginConversationCrypto:
    return BeginConversationCrypto(
        unit_of_work=factory,
        clock=FixedClock(now),
        sync_policy=SyncPolicy(),
        realtime_notifier=notifier or RecordingRealtimeNotifier(),
        policy=ConversationCryptoPolicy(pending_takeover_after=PENDING_TAKEOVER_AFTER),
    )


def finalize_crypto(
    factory: FakeConversationCryptoUnitOfWorkFactory,
    now: datetime,
    notifier: RecordingRealtimeNotifier | None = None,
) -> FinalizeConversationCrypto:
    return FinalizeConversationCrypto(
        unit_of_work=factory,
        clock=FixedClock(now),
        sync_policy=SyncPolicy(),
        realtime_notifier=notifier or RecordingRealtimeNotifier(),
    )


async def test_bootstrap_snapshots_all_active_devices_and_claims_each_target_once() -> None:
    state = bootstrap_state()
    factory = FakeConversationCryptoUnitOfWorkFactory(state)
    use_case = begin_crypto(factory, NOW)

    created = await use_case.execute(begin_command())
    retried = await use_case.execute(begin_command())

    assert retried == created
    assert created.generation.status is ConversationCryptoStatus.PENDING
    assert {item.device_id for item in created.required_devices} == {
        ALICE_PHONE_ID,
        ALICE_LAPTOP_ID,
        BOB_PHONE_ID,
    }
    coordinator = next(item for item in created.required_devices if item.is_coordinator)
    assert coordinator.device_id == ALICE_PHONE_ID
    assert coordinator.key_package is None
    targets = [item for item in created.required_devices if not item.is_coordinator]
    assert all(item.key_package is not None for item in targets)
    claimed = [item for item in state.device_key_packages.values() if item.is_claimed]
    assert {item.device_id for item in claimed} == {ALICE_LAPTOP_ID, BOB_PHONE_ID}
    assert all(item.claim_conversation_id == CONVERSATION_ID for item in claimed)
    assert state.commits == 1


async def test_member_without_any_capable_device_blocks_direct_conversation() -> None:
    state = bootstrap_state(omit_identity=BOB_PHONE_ID)
    factory = FakeConversationCryptoUnitOfWorkFactory(state)
    use_case = begin_crypto(factory, NOW)

    result = await use_case.execute(begin_command())

    assert result.generation.status is ConversationCryptoStatus.BLOCKED
    assert result.generation.block_reason is ConversationCryptoBlockReason.MISSING_IDENTITY
    assert {item.device_id for item in result.required_devices} == {
        ALICE_PHONE_ID,
        ALICE_LAPTOP_ID,
    }
    claimed = [item for item in state.device_key_packages.values() if item.is_claimed]
    assert claimed == []
    assert len(state.conversation_crypto_generations) == 1
    assert state.commits == 1


async def test_unenrolled_legacy_device_does_not_block_member_with_capable_device() -> None:
    state = bootstrap_state(omit_identity=ALICE_LAPTOP_ID)
    factory = FakeConversationCryptoUnitOfWorkFactory(state)
    result = await begin_crypto(factory, NOW).execute(begin_command())

    assert result.generation.status is ConversationCryptoStatus.PENDING
    assert {item.device_id for item in result.required_devices} == {
        ALICE_PHONE_ID,
        BOB_PHONE_ID,
    }
    claimed = [item for item in state.device_key_packages.values() if item.is_claimed]
    assert {item.device_id for item in claimed} == {BOB_PHONE_ID}


async def test_current_device_without_identity_is_blocked_without_consuming_packages() -> None:
    state = bootstrap_state(omit_identity=ALICE_PHONE_ID)
    factory = FakeConversationCryptoUnitOfWorkFactory(state)
    use_case = begin_crypto(factory, NOW)

    result = await use_case.execute(begin_command())
    retried = await use_case.execute(begin_command())

    assert retried == result
    assert result.generation.status is ConversationCryptoStatus.BLOCKED
    assert result.generation.block_reason is ConversationCryptoBlockReason.MISSING_IDENTITY
    assert not any(item.is_claimed for item in state.device_key_packages.values())
    assert len(state.conversation_crypto_generations) == 1
    assert state.commits == 1


async def test_finalize_routes_exact_welcomes_and_device_ack_is_idempotent() -> None:
    state = bootstrap_state()
    factory = FakeConversationCryptoUnitOfWorkFactory(state)
    generation = (await begin_crypto(factory, NOW).execute(begin_command())).generation
    welcomes = (
        DeviceWelcomeInput(ALICE_LAPTOP_ID, b"welcome-alice-laptop"),
        DeviceWelcomeInput(BOB_PHONE_ID, b"welcome-bob-phone"),
    )
    finalize_command = FinalizeConversationCryptoCommand(
        user_id=ALICE_ID,
        device_id=ALICE_PHONE_ID,
        conversation_id=CONVERSATION_ID,
        generation_id=generation.id,
        epoch=1,
        commit_message=b"opaque-commit",
        ratchet_tree=b"opaque-ratchet-tree",
        welcomes=welcomes,
    )
    ready = await finalize_crypto(factory, NOW + timedelta(seconds=1)).execute(finalize_command)
    retried = await finalize_crypto(factory, NOW + timedelta(seconds=2)).execute(finalize_command)

    assert retried == ready
    assert ready.generation.status is ConversationCryptoStatus.READY
    bob = await GetCurrentConversationCrypto(unit_of_work=factory).execute(
        GetCurrentConversationCryptoQuery(BOB_ID, BOB_PHONE_ID, CONVERSATION_ID)
    )
    assert bob.welcome is not None
    assert bob.welcome.target_device_id == BOB_PHONE_ID
    assert bob.welcome.welcome_message == b"welcome-bob-phone"

    ack = AcknowledgeConversationCryptoWelcome(
        unit_of_work=factory,
        clock=FixedClock(NOW + timedelta(minutes=1)),
    )
    ack_command = AcknowledgeConversationCryptoWelcomeCommand(
        BOB_ID,
        BOB_PHONE_ID,
        CONVERSATION_ID,
        generation.id,
    )
    await ack.execute(ack_command)
    await ack.execute(ack_command)
    stored = state.conversation_crypto_welcomes[(generation.id, BOB_PHONE_ID)]
    assert stored.acknowledged_at == NOW + timedelta(minutes=1)

    with pytest.raises(ConversationCryptoConflictError):
        await finalize_crypto(factory, NOW + timedelta(minutes=2)).execute(
            replace(
                finalize_command,
                welcomes=(
                    DeviceWelcomeInput(ALICE_LAPTOP_ID, b"changed"),
                    welcomes[1],
                ),
            )
        )

    state.conversation_crypto_generations[generation.id] = ready.generation.supersede(
        NOW + timedelta(minutes=3)
    )
    await ack.execute(ack_command)


async def test_ready_roster_drift_creates_incremental_generation_and_only_claims_new_leaf() -> None:
    state = bootstrap_state()
    factory = FakeConversationCryptoUnitOfWorkFactory(state)
    first = (await begin_crypto(factory, NOW).execute(begin_command())).generation
    await finalize_crypto(factory, NOW + timedelta(seconds=1)).execute(
        FinalizeConversationCryptoCommand(
            user_id=ALICE_ID,
            device_id=ALICE_PHONE_ID,
            conversation_id=CONVERSATION_ID,
            generation_id=first.id,
            epoch=1,
            commit_message=b"initial-commit",
            ratchet_tree=b"initial-tree",
            welcomes=(
                DeviceWelcomeInput(ALICE_LAPTOP_ID, b"welcome-alice-laptop"),
                DeviceWelcomeInput(BOB_PHONE_ID, b"welcome-bob-phone"),
            ),
        )
    )
    bob_laptop = Device.create(
        user_id=BOB_ID,
        name="Bob laptop",
        now=NOW + timedelta(seconds=2),
        device_id=BOB_LAPTOP_ID,
    )
    state.devices[BOB_LAPTOP_ID] = bob_laptop
    state.device_crypto_identities[BOB_LAPTOP_ID] = crypto_identity(
        BOB_ID,
        BOB_LAPTOP_ID,
        9,
    )
    new_package = DeviceKeyPackage.create(
        user_id=BOB_ID,
        device_id=BOB_LAPTOP_ID,
        key_package=b"public-package-bob-laptop",
        now=NOW + timedelta(seconds=2),
    )
    state.device_key_packages[new_package.id] = new_package

    second = await begin_crypto(factory, NOW + timedelta(seconds=3)).execute(
        replace(
            begin_command(),
            bootstrap_request_id=UUID("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"),
        )
    )

    assert second.generation.generation_number == 2
    assert second.generation.coordinator_device_id == ALICE_PHONE_ID
    assert second.generation.status is ConversationCryptoStatus.PENDING
    by_device = {item.device_id: item for item in second.required_devices}
    assert by_device[BOB_LAPTOP_ID].key_package is not None
    assert by_device[ALICE_LAPTOP_ID].key_package is None
    assert by_device[BOB_PHONE_ID].key_package is None
    assert state.conversation_crypto_generations[first.id].is_current is False

    ready = await finalize_crypto(factory, NOW + timedelta(seconds=4)).execute(
        FinalizeConversationCryptoCommand(
            user_id=ALICE_ID,
            device_id=ALICE_PHONE_ID,
            conversation_id=CONVERSATION_ID,
            generation_id=second.generation.id,
            epoch=2,
            commit_message=b"incremental-commit",
            ratchet_tree=b"incremental-tree",
            welcomes=(DeviceWelcomeInput(BOB_LAPTOP_ID, b"welcome-bob-laptop"),),
        )
    )
    assert ready.generation.status is ConversationCryptoStatus.READY
    assert (second.generation.id, BOB_LAPTOP_ID) in state.conversation_crypto_welcomes

    updates = ListConversationCryptoUpdates(unit_of_work=factory)
    alice_laptop_updates = await updates.execute(
        ListConversationCryptoUpdatesQuery(
            ALICE_ID,
            ALICE_LAPTOP_ID,
            CONVERSATION_ID,
            after_generation_number=0,
        )
    )
    assert [item.generation.generation_number for item in alice_laptop_updates] == [1, 2]
    assert alice_laptop_updates[0].welcome is not None
    assert alice_laptop_updates[1].welcome is None

    bob_laptop_updates = await updates.execute(
        ListConversationCryptoUpdatesQuery(
            BOB_ID,
            BOB_LAPTOP_ID,
            CONVERSATION_ID,
            after_generation_number=0,
        )
    )
    assert [item.generation.generation_number for item in bob_laptop_updates] == [2]
    assert bob_laptop_updates[0].welcome is not None


async def test_new_device_waits_for_any_existing_leaf_before_package_claim() -> None:
    state = bootstrap_state()
    factory = FakeConversationCryptoUnitOfWorkFactory(state)
    first = (await begin_crypto(factory, NOW).execute(begin_command())).generation
    await finalize_crypto(factory, NOW + timedelta(seconds=1)).execute(
        FinalizeConversationCryptoCommand(
            user_id=ALICE_ID,
            device_id=ALICE_PHONE_ID,
            conversation_id=CONVERSATION_ID,
            generation_id=first.id,
            epoch=1,
            commit_message=b"initial-commit",
            ratchet_tree=b"initial-tree",
            welcomes=(
                DeviceWelcomeInput(ALICE_LAPTOP_ID, b"welcome-alice-laptop"),
                DeviceWelcomeInput(BOB_PHONE_ID, b"welcome-bob-phone"),
            ),
        )
    )
    await AcknowledgeConversationCryptoWelcome(
        unit_of_work=factory, clock=FixedClock(NOW + timedelta(seconds=2))
    ).execute(
        AcknowledgeConversationCryptoWelcomeCommand(
            ALICE_ID, ALICE_LAPTOP_ID, CONVERSATION_ID, first.id
        )
    )
    new_phone = Device.create(
        user_id=ALICE_ID,
        name="Alice new phone",
        now=NOW + timedelta(seconds=2),
        device_id=ALICE_REPLACEMENT_ID,
    )
    state.devices[new_phone.id] = new_phone
    state.device_crypto_identities[new_phone.id] = crypto_identity(
        ALICE_ID,
        new_phone.id,
        12,
    )
    new_package = DeviceKeyPackage.create(
        user_id=ALICE_ID,
        device_id=new_phone.id,
        key_package=b"public-package-alice-new-phone",
        now=NOW + timedelta(seconds=2),
    )
    state.device_key_packages[new_package.id] = new_package
    begin_notifier = RecordingRealtimeNotifier()

    announced = await begin_crypto(
        factory,
        NOW + timedelta(seconds=5),
        begin_notifier,
    ).execute(
        BeginConversationCryptoCommand(
            user_id=ALICE_ID,
            device_id=new_phone.id,
            conversation_id=CONVERSATION_ID,
            bootstrap_request_id=UUID("abababab-abab-4bab-8bab-abababababab"),
        )
    )

    assert announced.generation.status is ConversationCryptoStatus.BLOCKED
    assert announced.generation.block_reason is ConversationCryptoBlockReason.DEVICE_ROSTER_CHANGED
    assert announced.generation.coordinator_device_id == new_phone.id
    assert state.device_key_packages[new_package.id].is_claimed is False
    assert {item.user_id for item in begin_notifier.notifications} == {ALICE_ID, BOB_ID}

    repeated = await begin_crypto(factory, NOW + timedelta(seconds=6)).execute(
        BeginConversationCryptoCommand(
            user_id=ALICE_ID,
            device_id=new_phone.id,
            conversation_id=CONVERSATION_ID,
            bootstrap_request_id=UUID("acacacac-acac-4cac-8cac-acacacacacac"),
        )
    )
    assert repeated.generation.id == announced.generation.id
    assert state.device_key_packages[new_package.id].is_claimed is False

    coordinator_notifier = RecordingRealtimeNotifier()
    pending = await begin_crypto(
        factory,
        NOW + timedelta(seconds=7),
        coordinator_notifier,
    ).execute(
        BeginConversationCryptoCommand(
            user_id=ALICE_ID,
            device_id=ALICE_LAPTOP_ID,
            conversation_id=CONVERSATION_ID,
            bootstrap_request_id=UUID("adadadad-adad-4dad-8dad-adadadadadad"),
        )
    )
    assert pending.generation.status is ConversationCryptoStatus.PENDING
    assert pending.generation.coordinator_device_id == ALICE_LAPTOP_ID
    stored_package = state.device_key_packages[new_package.id]
    assert stored_package.claimed_by_user_id == ALICE_ID
    assert stored_package.claimed_by_device_id == ALICE_LAPTOP_ID
    assert len(coordinator_notifier.notifications) == 1
    assert coordinator_notifier.notifications[0].user_id == ALICE_ID

    finalize_notifier = RecordingRealtimeNotifier()
    ready = await finalize_crypto(
        factory,
        NOW + timedelta(seconds=8),
        finalize_notifier,
    ).execute(
        FinalizeConversationCryptoCommand(
            user_id=ALICE_ID,
            device_id=ALICE_LAPTOP_ID,
            conversation_id=CONVERSATION_ID,
            generation_id=pending.generation.id,
            epoch=2,
            commit_message=b"add-new-phone-commit",
            ratchet_tree=b"add-new-phone-tree",
            welcomes=(DeviceWelcomeInput(new_phone.id, b"welcome-alice-new-phone"),),
        )
    )

    assert ready.generation.status is ConversationCryptoStatus.READY
    assert {item.user_id for item in finalize_notifier.notifications} == {ALICE_ID, BOB_ID}
    assert all(
        item.event_type.value == SyncEventType.CONVERSATION_UPDATED.value
        for item in finalize_notifier.notifications
    )
    joined = await GetCurrentConversationCrypto(unit_of_work=factory).execute(
        GetCurrentConversationCryptoQuery(ALICE_ID, new_phone.id, CONVERSATION_ID)
    )
    assert joined.welcome is not None
    assert joined.welcome.target_device_id == new_phone.id


async def test_multiple_new_devices_reuse_one_blocked_roster_snapshot() -> None:
    state = bootstrap_state()
    factory = FakeConversationCryptoUnitOfWorkFactory(state)
    first = (await begin_crypto(factory, NOW).execute(begin_command())).generation
    await finalize_crypto(factory, NOW + timedelta(seconds=1)).execute(
        FinalizeConversationCryptoCommand(
            user_id=ALICE_ID,
            device_id=ALICE_PHONE_ID,
            conversation_id=CONVERSATION_ID,
            generation_id=first.id,
            epoch=1,
            commit_message=b"initial-commit",
            ratchet_tree=b"initial-tree",
            welcomes=(
                DeviceWelcomeInput(ALICE_LAPTOP_ID, b"welcome-alice-laptop"),
                DeviceWelcomeInput(BOB_PHONE_ID, b"welcome-bob-phone"),
            ),
        )
    )
    await AcknowledgeConversationCryptoWelcome(
        unit_of_work=factory, clock=FixedClock(NOW + timedelta(seconds=2))
    ).execute(
        AcknowledgeConversationCryptoWelcomeCommand(
            ALICE_ID, ALICE_LAPTOP_ID, CONVERSATION_ID, first.id
        )
    )
    replacements = (
        Device.create(
            user_id=ALICE_ID,
            name="Alice replacement",
            now=NOW + timedelta(seconds=2),
            device_id=ALICE_REPLACEMENT_ID,
        ),
        Device.create(
            user_id=BOB_ID,
            name="Bob replacement",
            now=NOW + timedelta(seconds=2),
            device_id=BOB_REPLACEMENT_ID,
        ),
    )
    for marker, replacement in enumerate(replacements, start=20):
        state.devices[replacement.id] = replacement
        state.device_crypto_identities[replacement.id] = crypto_identity(
            replacement.user_id,
            replacement.id,
            marker,
        )
        package = DeviceKeyPackage.create(
            user_id=replacement.user_id,
            device_id=replacement.id,
            key_package=f"public-package-{replacement.id}".encode(),
            now=NOW + timedelta(seconds=2),
        )
        state.device_key_packages[package.id] = package

    announced = await begin_crypto(factory, NOW + timedelta(seconds=3)).execute(
        BeginConversationCryptoCommand(
            user_id=ALICE_ID,
            device_id=ALICE_REPLACEMENT_ID,
            conversation_id=CONVERSATION_ID,
            bootstrap_request_id=UUID("aeaeaeae-aeae-4eae-8eae-aeaeaeaeaeae"),
        )
    )
    repeated_from_other_new_device = await begin_crypto(
        factory,
        NOW + timedelta(seconds=4),
    ).execute(
        BeginConversationCryptoCommand(
            user_id=BOB_ID,
            device_id=BOB_REPLACEMENT_ID,
            conversation_id=CONVERSATION_ID,
            bootstrap_request_id=UUID("afafafaf-afaf-4faf-8faf-afafafafafaf"),
        )
    )

    assert announced.generation.status is ConversationCryptoStatus.BLOCKED
    assert repeated_from_other_new_device.generation.id == announced.generation.id
    assert len(state.conversation_crypto_generations) == 2

    pending = await begin_crypto(factory, NOW + timedelta(seconds=5)).execute(
        BeginConversationCryptoCommand(
            user_id=ALICE_ID,
            device_id=ALICE_LAPTOP_ID,
            conversation_id=CONVERSATION_ID,
            bootstrap_request_id=UUID("b0b0b0b0-b0b0-40b0-80b0-b0b0b0b0b0b0"),
        )
    )
    assert pending.generation.status is ConversationCryptoStatus.PENDING
    assert pending.generation.coordinator_device_id == ALICE_LAPTOP_ID
    assert len(state.conversation_crypto_generations) == 3


async def test_confirmed_leaf_can_replace_a_legacy_pending_reservation() -> None:
    state = bootstrap_state()
    factory = FakeConversationCryptoUnitOfWorkFactory(state)
    first = (await begin_crypto(factory, NOW).execute(begin_command())).generation
    await finalize_crypto(factory, NOW + timedelta(seconds=1)).execute(
        FinalizeConversationCryptoCommand(
            user_id=ALICE_ID,
            device_id=ALICE_PHONE_ID,
            conversation_id=CONVERSATION_ID,
            generation_id=first.id,
            epoch=1,
            commit_message=b"initial-commit",
            ratchet_tree=b"initial-tree",
            welcomes=(
                DeviceWelcomeInput(ALICE_LAPTOP_ID, b"welcome-alice-laptop"),
                DeviceWelcomeInput(BOB_PHONE_ID, b"welcome-bob-phone"),
            ),
        )
    )
    await AcknowledgeConversationCryptoWelcome(
        unit_of_work=factory, clock=FixedClock(NOW + timedelta(seconds=2))
    ).execute(
        AcknowledgeConversationCryptoWelcomeCommand(
            ALICE_ID, ALICE_LAPTOP_ID, CONVERSATION_ID, first.id
        )
    )
    state.devices[BOB_LAPTOP_ID] = Device.create(
        user_id=BOB_ID, name="Bob laptop", now=NOW, device_id=BOB_LAPTOP_ID
    )
    state.device_crypto_identities[BOB_LAPTOP_ID] = crypto_identity(BOB_ID, BOB_LAPTOP_ID, 10)
    for i in range(2):
        package = DeviceKeyPackage.create(
            user_id=BOB_ID, device_id=BOB_LAPTOP_ID, key_package=bytes([i + 1]), now=NOW
        )
        state.device_key_packages[package.id] = package
    old_request = replace(
        begin_command(),
        device_id=ALICE_LAPTOP_ID,
        bootstrap_request_id=UUID("aaaaaaaa-0000-4000-8000-000000000001"),
    )
    begin = begin_crypto(factory, NOW + timedelta(seconds=3))
    reserved = await begin.execute(old_request)
    phone_request = replace(
        begin_command(), bootstrap_request_id=UUID("aaaaaaaa-0000-4000-8000-000000000002")
    )
    assert (await begin.execute(phone_request)).generation.id == reserved.generation.id

    # Simulate a reservation written by the old implementation before its Welcome ACK.
    key = (first.id, ALICE_LAPTOP_ID)
    state.conversation_crypto_welcomes[key] = replace(
        state.conversation_crypto_welcomes[key], acknowledged_at=None
    )
    recovered = await begin.execute(phone_request)
    assert recovered.generation.status is ConversationCryptoStatus.PENDING
    assert recovered.generation.coordinator_device_id == ALICE_PHONE_ID
    assert recovered.generation.id != reserved.generation.id
    assert (await begin.execute(old_request)).generation.id == recovered.generation.id
    assert {
        item.key_package_ref for item in reserved.required_devices if item.key_package_ref
    }.isdisjoint(
        item.key_package_ref for item in recovered.required_devices if item.key_package_ref
    )


async def test_expired_session_is_excluded_but_offline_device_can_still_join() -> None:
    state = bootstrap_state()
    expired = Session.create(
        user_id=ALICE_ID,
        device_id=ALICE_LAPTOP_ID,
        token_hash="aa" * 32,
        now=NOW - timedelta(days=40),
        idle_timeout=timedelta(days=30),
        absolute_lifetime=timedelta(days=90),
    )
    offline = Session.create(
        user_id=BOB_ID,
        device_id=BOB_PHONE_ID,
        token_hash="bb" * 32,
        now=NOW - timedelta(days=10),
        idle_timeout=timedelta(days=30),
        absolute_lifetime=timedelta(days=90),
    )
    state.sessions = {expired.id: expired, offline.id: offline}
    generation = await begin_crypto(FakeConversationCryptoUnitOfWorkFactory(state), NOW).execute(
        begin_command()
    )
    assert {item.device_id for item in generation.required_devices} == {
        ALICE_PHONE_ID,
        BOB_PHONE_ID,
    }


async def test_full_roster_recovery_never_claims_coordinator_own_key_package() -> None:
    state = bootstrap_state()
    factory = FakeConversationCryptoUnitOfWorkFactory(state)
    first = (await begin_crypto(factory, NOW).execute(begin_command())).generation
    await finalize_crypto(factory, NOW + timedelta(seconds=1)).execute(
        FinalizeConversationCryptoCommand(
            user_id=ALICE_ID,
            device_id=ALICE_PHONE_ID,
            conversation_id=CONVERSATION_ID,
            generation_id=first.id,
            epoch=1,
            commit_message=b"initial-commit",
            ratchet_tree=b"initial-tree",
            welcomes=(
                DeviceWelcomeInput(ALICE_LAPTOP_ID, b"welcome-alice-laptop"),
                DeviceWelcomeInput(BOB_PHONE_ID, b"welcome-bob-phone"),
            ),
        )
    )
    rotation_time = NOW + timedelta(seconds=2)
    for device_id in (ALICE_PHONE_ID, ALICE_LAPTOP_ID, BOB_PHONE_ID):
        state.devices[device_id] = state.devices[device_id].revoke(rotation_time)

    replacement_packages: dict[UUID, DeviceKeyPackage] = {}
    for user_id, device_id, marker in (
        (ALICE_ID, ALICE_REPLACEMENT_ID, 10),
        (BOB_ID, BOB_REPLACEMENT_ID, 11),
    ):
        state.devices[device_id] = Device.create(
            user_id=user_id,
            name="Replacement device",
            now=rotation_time,
            device_id=device_id,
        )
        state.device_crypto_identities[device_id] = crypto_identity(user_id, device_id, marker)
        package = DeviceKeyPackage.create(
            user_id=user_id,
            device_id=device_id,
            key_package=f"replacement-package-{device_id}".encode(),
            now=rotation_time,
        )
        state.device_key_packages[package.id] = package
        replacement_packages[device_id] = package

    recovered = await begin_crypto(factory, NOW + timedelta(seconds=3)).execute(
        BeginConversationCryptoCommand(
            user_id=ALICE_ID,
            device_id=ALICE_REPLACEMENT_ID,
            conversation_id=CONVERSATION_ID,
            bootstrap_request_id=UUID("ffffffff-ffff-4fff-8fff-ffffffffffff"),
        )
    )

    assert recovered.generation.generation_number == 2
    assert recovered.generation.coordinator_device_id == ALICE_REPLACEMENT_ID
    assert recovered.generation.status is ConversationCryptoStatus.PENDING
    by_device = {item.device_id: item for item in recovered.required_devices}
    assert set(by_device) == {ALICE_REPLACEMENT_ID, BOB_REPLACEMENT_ID}
    assert by_device[ALICE_REPLACEMENT_ID].is_coordinator is True
    assert by_device[ALICE_REPLACEMENT_ID].key_package is None
    assert by_device[BOB_REPLACEMENT_ID].key_package is not None
    assert (
        state.device_key_packages[replacement_packages[ALICE_REPLACEMENT_ID].id].is_claimed is False
    )
    assert state.device_key_packages[replacement_packages[BOB_REPLACEMENT_ID].id].is_claimed is True


async def ready_with_pending_rotation(
    state: IdentityState,
    factory: FakeConversationCryptoUnitOfWorkFactory,
    *,
    acknowledged: tuple[tuple[UUID, UUID], ...],
    new_device_packages: int = 2,
) -> ConversationCryptoResult:
    """READY generation 1, then Alice phone reserves generation 2 for Bob laptop."""
    first = (await begin_crypto(factory, NOW).execute(begin_command())).generation
    await finalize_crypto(factory, NOW + timedelta(seconds=1)).execute(
        FinalizeConversationCryptoCommand(
            user_id=ALICE_ID,
            device_id=ALICE_PHONE_ID,
            conversation_id=CONVERSATION_ID,
            generation_id=first.id,
            epoch=1,
            commit_message=b"initial-commit",
            ratchet_tree=b"initial-tree",
            welcomes=(
                DeviceWelcomeInput(ALICE_LAPTOP_ID, b"welcome-alice-laptop"),
                DeviceWelcomeInput(BOB_PHONE_ID, b"welcome-bob-phone"),
            ),
        )
    )
    acknowledge = AcknowledgeConversationCryptoWelcome(
        unit_of_work=factory, clock=FixedClock(NOW + timedelta(seconds=2))
    )
    for user_id, device_id in acknowledged:
        await acknowledge.execute(
            AcknowledgeConversationCryptoWelcomeCommand(
                user_id, device_id, CONVERSATION_ID, first.id
            )
        )
    state.devices[BOB_LAPTOP_ID] = Device.create(
        user_id=BOB_ID, name="Bob laptop", now=NOW, device_id=BOB_LAPTOP_ID
    )
    state.device_crypto_identities[BOB_LAPTOP_ID] = crypto_identity(BOB_ID, BOB_LAPTOP_ID, 10)
    for index in range(new_device_packages):
        package = DeviceKeyPackage.create(
            user_id=BOB_ID,
            device_id=BOB_LAPTOP_ID,
            key_package=f"bob-laptop-package-{index}".encode(),
            now=NOW,
        )
        state.device_key_packages[package.id] = package
    pending = await begin_crypto(factory, ROTATION_STARTED_AT).execute(
        replace(begin_command(), bootstrap_request_id=ROTATION_REQUEST_ID)
    )
    assert pending.generation.status is ConversationCryptoStatus.PENDING
    assert pending.generation.coordinator_device_id == ALICE_PHONE_ID
    assert pending.generation.generation_number == 2
    return pending


def bob_phone_takeover_command() -> BeginConversationCryptoCommand:
    return BeginConversationCryptoCommand(
        user_id=BOB_ID,
        device_id=BOB_PHONE_ID,
        conversation_id=CONVERSATION_ID,
        bootstrap_request_id=TAKEOVER_REQUEST_ID,
    )


async def test_confirmed_leaf_takes_over_stale_pending_generation_only_after_interval() -> None:
    state = bootstrap_state()
    factory = FakeConversationCryptoUnitOfWorkFactory(state)
    pending = await ready_with_pending_rotation(
        state, factory, acknowledged=((BOB_ID, BOB_PHONE_ID),)
    )

    early = await begin_crypto(
        factory, ROTATION_STARTED_AT + PENDING_TAKEOVER_AFTER - timedelta(seconds=1)
    ).execute(bob_phone_takeover_command())
    assert early.generation.id == pending.generation.id
    assert len(state.conversation_crypto_generations) == 2

    takeover_at = ROTATION_STARTED_AT + PENDING_TAKEOVER_AFTER
    events_before = len(state.sync_events)
    notifier = RecordingRealtimeNotifier()
    taken = await begin_crypto(factory, takeover_at, notifier).execute(bob_phone_takeover_command())

    assert taken.generation.id != pending.generation.id
    assert taken.generation.generation_number == 3
    assert taken.generation.status is ConversationCryptoStatus.PENDING
    assert taken.generation.coordinator_device_id == BOB_PHONE_ID
    assert state.conversation_crypto_generations[pending.generation.id].is_current is False
    by_device = {item.device_id: item for item in taken.required_devices}
    assert set(by_device) == {item.device_id for item in pending.required_devices}
    assert by_device[BOB_PHONE_ID].is_coordinator is True
    assert by_device[BOB_PHONE_ID].key_package is None
    assert by_device[ALICE_PHONE_ID].key_package is None
    assert by_device[ALICE_LAPTOP_ID].key_package is None
    new_package = by_device[BOB_LAPTOP_ID].key_package_ref
    old_package = next(
        item.key_package_ref for item in pending.required_devices if item.device_id == BOB_LAPTOP_ID
    )
    assert new_package is not None and old_package is not None and new_package != old_package

    takeover_events = state.sync_events[events_before:]
    assert {item.user_id for item in takeover_events} == {ALICE_ID, BOB_ID}
    assert all(
        item.event_type is SyncEventType.CONVERSATION_UPDATED
        and item.conversation_id == CONVERSATION_ID
        for item in takeover_events
    )
    assert {item.user_id for item in notifier.notifications} == {ALICE_ID, BOB_ID}

    retried = await begin_crypto(factory, takeover_at + timedelta(seconds=1)).execute(
        bob_phone_takeover_command()
    )
    assert retried == taken

    with pytest.raises(ConversationCryptoNotFoundError):
        await finalize_crypto(factory, takeover_at + timedelta(seconds=2)).execute(
            FinalizeConversationCryptoCommand(
                user_id=ALICE_ID,
                device_id=ALICE_PHONE_ID,
                conversation_id=CONVERSATION_ID,
                generation_id=pending.generation.id,
                epoch=2,
                commit_message=b"late-commit",
                ratchet_tree=b"late-tree",
                welcomes=(DeviceWelcomeInput(BOB_LAPTOP_ID, b"late-welcome"),),
            )
        )
    delayed_retry = await begin_crypto(factory, takeover_at + timedelta(seconds=3)).execute(
        replace(begin_command(), bootstrap_request_id=ROTATION_REQUEST_ID)
    )
    assert delayed_retry.generation.id == taken.generation.id
    assert len(state.conversation_crypto_generations) == 3


async def test_takeover_without_fresh_package_blocks_and_wakes_superseded_coordinator() -> None:
    state = bootstrap_state()
    factory = FakeConversationCryptoUnitOfWorkFactory(state)
    pending = await ready_with_pending_rotation(
        state,
        factory,
        acknowledged=((BOB_ID, BOB_PHONE_ID),),
        new_device_packages=1,
    )
    events_before = len(state.sync_events)

    taken = await begin_crypto(factory, ROTATION_STARTED_AT + PENDING_TAKEOVER_AFTER).execute(
        bob_phone_takeover_command()
    )

    assert taken.generation.id != pending.generation.id
    assert taken.generation.status is ConversationCryptoStatus.BLOCKED
    assert taken.generation.block_reason is ConversationCryptoBlockReason.MISSING_KEY_PACKAGE
    assert {item.user_id for item in state.sync_events[events_before:]} == {ALICE_ID}


async def test_unconfirmed_new_revoked_or_outside_devices_cannot_take_over() -> None:
    state = bootstrap_state()
    factory = FakeConversationCryptoUnitOfWorkFactory(state)
    pending = await ready_with_pending_rotation(
        state, factory, acknowledged=((ALICE_ID, ALICE_LAPTOP_ID),)
    )
    late = ROTATION_STARTED_AT + PENDING_TAKEOVER_AFTER * 5
    begin = begin_crypto(factory, late)

    # Bob phone never acknowledged its Welcome from generation 1.
    unconfirmed = await begin.execute(bob_phone_takeover_command())
    assert unconfirmed.generation.id == pending.generation.id
    # Bob laptop is the newly enrolled target and has no previous READY state.
    enrolling = await begin.execute(
        BeginConversationCryptoCommand(
            user_id=BOB_ID,
            device_id=BOB_LAPTOP_ID,
            conversation_id=CONVERSATION_ID,
            bootstrap_request_id=TAKEOVER_REQUEST_ID,
        )
    )
    assert enrolling.generation.id == pending.generation.id

    state.devices[OUTSIDER_DEVICE_ID] = Device.create(
        user_id=OUTSIDER_ID, name="Outsider", now=NOW, device_id=OUTSIDER_DEVICE_ID
    )
    state.device_crypto_identities[OUTSIDER_DEVICE_ID] = crypto_identity(
        OUTSIDER_ID, OUTSIDER_DEVICE_ID, 20
    )
    with pytest.raises(ConversationNotFoundError):
        await begin.execute(
            BeginConversationCryptoCommand(
                user_id=OUTSIDER_ID,
                device_id=OUTSIDER_DEVICE_ID,
                conversation_id=CONVERSATION_ID,
                bootstrap_request_id=TAKEOVER_REQUEST_ID,
            )
        )

    state.devices[ALICE_LAPTOP_ID] = state.devices[ALICE_LAPTOP_ID].revoke(late)
    with pytest.raises(OwnedDeviceNotFoundError):
        await begin.execute(
            BeginConversationCryptoCommand(
                user_id=ALICE_ID,
                device_id=ALICE_LAPTOP_ID,
                conversation_id=CONVERSATION_ID,
                bootstrap_request_id=TAKEOVER_REQUEST_ID,
            )
        )

    assert state.conversation_crypto_generations[pending.generation.id].is_current is True
    assert len(state.conversation_crypto_generations) == 2


async def test_roster_change_still_supersedes_pending_generation_before_interval() -> None:
    state = bootstrap_state()
    factory = FakeConversationCryptoUnitOfWorkFactory(state)
    pending = await ready_with_pending_rotation(
        state, factory, acknowledged=((ALICE_ID, ALICE_LAPTOP_ID),)
    )
    changed_at = ROTATION_STARTED_AT + timedelta(seconds=10)
    state.devices[ALICE_REPLACEMENT_ID] = Device.create(
        user_id=ALICE_ID, name="Alice tablet", now=changed_at, device_id=ALICE_REPLACEMENT_ID
    )
    state.device_crypto_identities[ALICE_REPLACEMENT_ID] = crypto_identity(
        ALICE_ID, ALICE_REPLACEMENT_ID, 30
    )
    package = DeviceKeyPackage.create(
        user_id=ALICE_ID,
        device_id=ALICE_REPLACEMENT_ID,
        key_package=b"alice-tablet-package",
        now=changed_at,
    )
    state.device_key_packages[package.id] = package

    changed = await begin_crypto(factory, changed_at).execute(
        BeginConversationCryptoCommand(
            user_id=ALICE_ID,
            device_id=ALICE_LAPTOP_ID,
            conversation_id=CONVERSATION_ID,
            bootstrap_request_id=TAKEOVER_REQUEST_ID,
        )
    )

    assert changed.generation.id != pending.generation.id
    assert changed.generation.coordinator_device_id == ALICE_LAPTOP_ID
    assert changed.generation.status is ConversationCryptoStatus.PENDING
    assert ALICE_REPLACEMENT_ID in {item.device_id for item in changed.required_devices}
    assert state.conversation_crypto_generations[pending.generation.id].is_current is False
