"""Call room settings and guest-access specifications."""

from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest

from messenger.application.call_rooms.admit_guest import (
    AdmitCallRoomGuest,
    AdmitCallRoomGuestCommand,
)
from messenger.application.call_rooms.cleanup import CleanupCallRooms
from messenger.application.call_rooms.create import CreateCallRoom, CreateCallRoomCommand
from messenger.application.call_rooms.delete import DeleteCallRoom, DeleteCallRoomCommand
from messenger.application.call_rooms.dto import CallRoomGuestStatus, CallRoomStatus
from messenger.application.call_rooms.end_session import (
    EndCallRoomSession,
    EndCallRoomSessionCommand,
)
from messenger.application.call_rooms.get_guest_access import (
    GetCallRoomGuestAccess,
    GetCallRoomGuestAccessQuery,
)
from messenger.application.call_rooms.join_by_link import (
    JoinCallRoomByLink,
    JoinCallRoomByLinkCommand,
)
from messenger.application.call_rooms.list_guests import (
    ListCallRoomGuests,
    ListCallRoomGuestsQuery,
)
from messenger.application.call_rooms.list_mine import ListMyCallRooms, ListMyCallRoomsQuery
from messenger.application.call_rooms.policy import CallRoomPolicy
from messenger.application.call_rooms.revoke_guest import (
    RevokeCallRoomGuest,
    RevokeCallRoomGuestCommand,
)
from messenger.application.call_rooms.rotate_link import (
    RotateCallRoomLink,
    RotateCallRoomLinkCommand,
)
from messenger.application.call_rooms.update_settings import (
    UpdateCallRoomSettings,
    UpdateCallRoomSettingsCommand,
)
from messenger.application.call_sessions.coordinator import CallRoomSessionCoordinator
from messenger.application.errors import (
    CallRoomGuestAccessDeniedError,
    CallRoomGuestLimitError,
    CallRoomGuestNotFoundError,
    CallRoomLimitError,
    CallRoomNotFoundError,
    InvalidCallRoomLinkError,
    SessionNotAuthenticatedError,
)
from messenger.domain.entities import User
from messenger.domain.exceptions import DomainValidationError
from tests.application.fakes import (
    FakeCallRoomUnitOfWorkFactory,
    IdentityState,
    RecordingCallRoomPublisher,
    SequentialCallRoomSecrets,
)
from tests.test_auth_http import MutableClock

NOW = datetime(2026, 12, 1, 12, 0, tzinfo=UTC)


@dataclass(slots=True)
class Rooms:
    state: IdentityState
    clock: MutableClock
    secrets: SequentialCallRoomSecrets
    owner: User
    other: User
    create: CreateCallRoom
    list_mine: ListMyCallRooms
    update: UpdateCallRoomSettings
    rotate: RotateCallRoomLink
    delete: DeleteCallRoom
    list_guests: ListCallRoomGuests
    revoke_guest: RevokeCallRoomGuest
    join: JoinCallRoomByLink
    guest_access: GetCallRoomGuestAccess
    cleanup: CleanupCallRooms
    admit: AdmitCallRoomGuest
    end: EndCallRoomSession
    publisher: RecordingCallRoomPublisher


def build(policy: CallRoomPolicy | None = None) -> Rooms:
    owner = User.create(username="alice", display_name="Alice", now=NOW)
    other = User.create(username="mallory", display_name="Mallory", now=NOW)
    state = IdentityState(users={owner.id: owner, other.id: other})
    clock = MutableClock(NOW)
    secrets = SequentialCallRoomSecrets()
    unit_of_work = FakeCallRoomUnitOfWorkFactory(state)
    resolved = policy or CallRoomPolicy()
    publisher = RecordingCallRoomPublisher()
    sessions = CallRoomSessionCoordinator(clock=clock, publisher=publisher)
    return Rooms(
        state=state,
        clock=clock,
        secrets=secrets,
        owner=owner,
        other=other,
        create=CreateCallRoom(
            unit_of_work=unit_of_work, clock=clock, secrets=secrets, policy=resolved
        ),
        list_mine=ListMyCallRooms(unit_of_work=unit_of_work, clock=clock),
        update=UpdateCallRoomSettings(unit_of_work=unit_of_work, clock=clock),
        rotate=RotateCallRoomLink(
            unit_of_work=unit_of_work, clock=clock, secrets=secrets, sessions=sessions
        ),
        delete=DeleteCallRoom(unit_of_work=unit_of_work, sessions=sessions),
        list_guests=ListCallRoomGuests(unit_of_work=unit_of_work, clock=clock),
        revoke_guest=RevokeCallRoomGuest(unit_of_work=unit_of_work, clock=clock, sessions=sessions),
        join=JoinCallRoomByLink(
            unit_of_work=unit_of_work, clock=clock, secrets=secrets, policy=resolved
        ),
        guest_access=GetCallRoomGuestAccess(
            unit_of_work=unit_of_work, clock=clock, secrets=secrets
        ),
        cleanup=CleanupCallRooms(unit_of_work=unit_of_work, clock=clock, policy=resolved),
        admit=AdmitCallRoomGuest(unit_of_work=unit_of_work, clock=clock, sessions=sessions),
        end=EndCallRoomSession(unit_of_work=unit_of_work, clock=clock, sessions=sessions),
        publisher=publisher,
    )


async def create_room(rooms: Rooms, **overrides: object) -> tuple[str, str]:
    values: dict[str, object] = {
        "actor_user_id": rooms.owner.id,
        "title": "Daily",
        "max_participants": 2,
    }
    values.update(overrides)
    result = await rooms.create.execute(CreateCallRoomCommand(**values))  # type: ignore[arg-type]
    return str(result.room.room_id), result.link_secret


async def test_create_returns_link_once_and_persists_only_digest() -> None:
    rooms = build()

    room_id, link = await create_room(rooms)

    stored = next(iter(rooms.state.call_rooms.values()))
    assert str(stored.id) == room_id
    assert stored.link_secret_hash == rooms.secrets.digest(link)
    assert link not in repr(stored)
    listed = await rooms.list_mine.execute(ListMyCallRoomsQuery(actor_user_id=rooms.owner.id))
    assert [view.status for view in listed] == [CallRoomStatus.ACTIVE]
    assert not hasattr(listed[0], "link_secret")


async def test_owner_room_limit_is_enforced() -> None:
    rooms = build(CallRoomPolicy(max_rooms_per_owner=1))
    await create_room(rooms)

    with pytest.raises(CallRoomLimitError):
        await create_room(rooms)


async def test_inactive_owner_cannot_manage_rooms() -> None:
    rooms = build()
    rooms.state.users[rooms.owner.id] = replace(rooms.owner, is_active=False)

    with pytest.raises(SessionNotAuthenticatedError):
        await create_room(rooms)


async def test_foreign_room_is_indistinguishable_from_missing() -> None:
    rooms = build()
    room_id, _ = await create_room(rooms)
    room_uuid = next(iter(rooms.state.call_rooms))

    for operation in (
        rooms.update.execute(
            UpdateCallRoomSettingsCommand(
                actor_user_id=rooms.other.id,
                room_id=room_uuid,
                title="Hijack",
                max_participants=2,
                expires_at=None,
            )
        ),
        rooms.rotate.execute(
            RotateCallRoomLinkCommand(actor_user_id=rooms.other.id, room_id=room_uuid)
        ),
        rooms.delete.execute(
            DeleteCallRoomCommand(actor_user_id=rooms.other.id, room_id=room_uuid)
        ),
        rooms.list_guests.execute(
            ListCallRoomGuestsQuery(actor_user_id=rooms.other.id, room_id=room_uuid)
        ),
        rooms.delete.execute(DeleteCallRoomCommand(actor_user_id=rooms.owner.id, room_id=uuid4())),
    ):
        with pytest.raises(CallRoomNotFoundError):
            await operation
    assert str(next(iter(rooms.state.call_rooms))) == room_id
    assert rooms.state.call_rooms[room_uuid].title == "Daily"


async def test_settings_update_validates_bounds() -> None:
    rooms = build()
    await create_room(rooms)
    room_uuid = next(iter(rooms.state.call_rooms))

    updated = await rooms.update.execute(
        UpdateCallRoomSettingsCommand(
            actor_user_id=rooms.owner.id,
            room_id=room_uuid,
            title="Team",
            max_participants=4,
            expires_at=NOW + timedelta(days=7),
        )
    )

    assert (updated.title, updated.max_participants) == ("Team", 4)
    with pytest.raises(DomainValidationError):
        await rooms.update.execute(
            UpdateCallRoomSettingsCommand(
                actor_user_id=rooms.owner.id,
                room_id=room_uuid,
                title=None,
                max_participants=9,
                expires_at=None,
            )
        )


async def test_guest_joins_waiting_with_digest_only_credential() -> None:
    rooms = build()
    _, link = await create_room(rooms)

    grant = await rooms.join.execute(
        JoinCallRoomByLinkCommand(link_secret=link, display_name="Bob")
    )

    guest = next(iter(rooms.state.call_room_guests.values()))
    assert grant.access.status == CallRoomGuestStatus.WAITING
    assert grant.access.room_title == "Daily"
    assert guest.access_hash == rooms.secrets.digest(grant.access_credential)
    assert guest.expires_at == NOW + timedelta(hours=12)
    view = await rooms.guest_access.execute(
        GetCallRoomGuestAccessQuery(access_credential=grant.access_credential)
    )
    assert view.guest_id == guest.id


async def test_reopening_link_with_live_access_keeps_the_same_guest() -> None:
    rooms = build()
    _, link = await create_room(rooms)
    first = await rooms.join.execute(
        JoinCallRoomByLinkCommand(link_secret=link, display_name="Bob")
    )
    guest_id = first.access.guest_id
    rooms.state.call_room_guests[guest_id] = rooms.state.call_room_guests[guest_id].admit(NOW)

    again = await rooms.join.execute(
        JoinCallRoomByLinkCommand(
            link_secret=link,
            display_name="Bob",
            existing_access_credential=first.access_credential,
        )
    )

    assert again.access.guest_id == guest_id
    assert again.access.status == CallRoomGuestStatus.ADMITTED
    assert len(rooms.state.call_room_guests) == 1


async def test_existing_access_of_another_room_does_not_carry_over() -> None:
    rooms = build()
    _, first_link = await create_room(rooms)
    _, second_link = await create_room(rooms, title="Other")
    first = await rooms.join.execute(
        JoinCallRoomByLinkCommand(link_secret=first_link, display_name="Bob")
    )

    second = await rooms.join.execute(
        JoinCallRoomByLinkCommand(
            link_secret=second_link,
            display_name="Bob",
            existing_access_credential=first.access_credential,
        )
    )

    assert second.access.guest_id != first.access.guest_id
    assert second.access.room_title == "Other"


@pytest.mark.parametrize("case", ["unknown", "expired", "inactive_owner"])
async def test_unusable_link_is_rejected_uniformly(case: str) -> None:
    rooms = build()
    _, link = await create_room(rooms, expires_at=NOW + timedelta(hours=1))
    if case == "unknown":
        link = "x" * 43
    elif case == "expired":
        rooms.clock.instant = NOW + timedelta(hours=1)
    else:
        rooms.state.users[rooms.owner.id] = replace(rooms.owner, is_active=False)

    with pytest.raises(InvalidCallRoomLinkError):
        await rooms.join.execute(JoinCallRoomByLinkCommand(link_secret=link, display_name="Bob"))
    assert not rooms.state.call_room_guests


async def test_waiting_guest_limit_bounds_link_spam() -> None:
    rooms = build(CallRoomPolicy(max_waiting_guests_per_room=2))
    _, link = await create_room(rooms)
    for name in ("A", "B"):
        await rooms.join.execute(JoinCallRoomByLinkCommand(link_secret=link, display_name=name))

    with pytest.raises(CallRoomGuestLimitError):
        await rooms.join.execute(JoinCallRoomByLinkCommand(link_secret=link, display_name="C"))


async def test_guest_access_is_capped_by_room_expiry() -> None:
    rooms = build()
    _, link = await create_room(rooms, expires_at=NOW + timedelta(hours=1))

    grant = await rooms.join.execute(
        JoinCallRoomByLinkCommand(link_secret=link, display_name="Bob")
    )

    assert grant.access.expires_at == NOW + timedelta(hours=1)


async def test_rotation_invalidates_old_link_and_optionally_revokes_guests() -> None:
    rooms = build()
    _, link = await create_room(rooms)
    room_uuid = next(iter(rooms.state.call_rooms))
    kept = await rooms.join.execute(JoinCallRoomByLinkCommand(link_secret=link, display_name="A"))

    rotated = await rooms.rotate.execute(
        RotateCallRoomLinkCommand(actor_user_id=rooms.owner.id, room_id=room_uuid)
    )

    with pytest.raises(InvalidCallRoomLinkError):
        await rooms.join.execute(JoinCallRoomByLinkCommand(link_secret=link, display_name="B"))
    assert rotated.room.link_version == 2
    assert await rooms.guest_access.execute(
        GetCallRoomGuestAccessQuery(access_credential=kept.access_credential)
    )
    fresh = await rooms.join.execute(
        JoinCallRoomByLinkCommand(link_secret=rotated.link_secret, display_name="C")
    )

    await rooms.rotate.execute(
        RotateCallRoomLinkCommand(
            actor_user_id=rooms.owner.id,
            room_id=room_uuid,
            revoke_existing_guests=True,
        )
    )

    for credential in (kept.access_credential, fresh.access_credential):
        with pytest.raises(CallRoomGuestAccessDeniedError):
            await rooms.guest_access.execute(
                GetCallRoomGuestAccessQuery(access_credential=credential)
            )


async def test_owner_revokes_one_guest_but_not_through_another_room() -> None:
    rooms = build()
    _, link = await create_room(rooms)
    _, other_link = await create_room(rooms, title="Other")
    room_uuid = next(room.id for room in rooms.state.call_rooms.values() if room.title == "Daily")
    target = await rooms.join.execute(JoinCallRoomByLinkCommand(link_secret=link, display_name="A"))
    foreign = await rooms.join.execute(
        JoinCallRoomByLinkCommand(link_secret=other_link, display_name="B")
    )

    with pytest.raises(CallRoomGuestNotFoundError):
        await rooms.revoke_guest.execute(
            RevokeCallRoomGuestCommand(
                actor_user_id=rooms.owner.id,
                room_id=room_uuid,
                guest_id=foreign.access.guest_id,
            )
        )
    await rooms.revoke_guest.execute(
        RevokeCallRoomGuestCommand(
            actor_user_id=rooms.owner.id,
            room_id=room_uuid,
            guest_id=target.access.guest_id,
        )
    )

    listed = await rooms.list_guests.execute(
        ListCallRoomGuestsQuery(actor_user_id=rooms.owner.id, room_id=room_uuid)
    )
    assert listed == ()
    with pytest.raises(CallRoomGuestAccessDeniedError):
        await rooms.guest_access.execute(
            GetCallRoomGuestAccessQuery(access_credential=target.access_credential)
        )
    assert await rooms.guest_access.execute(
        GetCallRoomGuestAccessQuery(access_credential=foreign.access_credential)
    )


async def test_guest_access_denied_after_room_deletion_or_owner_deactivation() -> None:
    rooms = build()
    _, link = await create_room(rooms)
    room_uuid = next(iter(rooms.state.call_rooms))
    grant = await rooms.join.execute(JoinCallRoomByLinkCommand(link_secret=link, display_name="A"))
    query = GetCallRoomGuestAccessQuery(access_credential=grant.access_credential)

    rooms.state.users[rooms.owner.id] = replace(rooms.owner, is_active=False)
    with pytest.raises(CallRoomGuestAccessDeniedError):
        await rooms.guest_access.execute(query)

    rooms.state.users[rooms.owner.id] = rooms.owner
    await rooms.delete.execute(
        DeleteCallRoomCommand(actor_user_id=rooms.owner.id, room_id=room_uuid)
    )
    assert not rooms.state.call_room_guests
    with pytest.raises(CallRoomGuestAccessDeniedError):
        await rooms.guest_access.execute(query)


async def test_cleanup_deletes_only_expired_guests_and_rooms_and_is_idempotent() -> None:
    rooms = build()
    _, permanent_link = await create_room(rooms)
    await create_room(rooms, title="Short", expires_at=NOW + timedelta(hours=1))
    await rooms.join.execute(
        JoinCallRoomByLinkCommand(link_secret=permanent_link, display_name="A")
    )
    rooms.clock.instant = NOW + timedelta(hours=13)

    first = await rooms.cleanup.execute()
    second = await rooms.cleanup.execute()

    assert (first.deleted_guests, first.deleted_rooms) == (1, 1)
    assert (second.deleted_guests, second.deleted_rooms) == (0, 0)
    assert [room.title for room in rooms.state.call_rooms.values()] == ["Daily"]


async def test_admission_is_owner_only_and_requires_active_access() -> None:
    rooms = build()
    _, link = await create_room(rooms)
    room_uuid = next(iter(rooms.state.call_rooms))
    grant = await rooms.join.execute(JoinCallRoomByLinkCommand(link_secret=link, display_name="A"))
    guest_id = grant.access.guest_id

    with pytest.raises(CallRoomNotFoundError):
        await rooms.admit.execute(
            AdmitCallRoomGuestCommand(
                actor_user_id=rooms.other.id, room_id=room_uuid, guest_id=guest_id
            )
        )
    admitted = await rooms.admit.execute(
        AdmitCallRoomGuestCommand(
            actor_user_id=rooms.owner.id, room_id=room_uuid, guest_id=guest_id
        )
    )
    assert admitted.status == CallRoomGuestStatus.ADMITTED
    assert rooms.state.call_room_guests[guest_id].admitted_at == NOW

    await rooms.revoke_guest.execute(
        RevokeCallRoomGuestCommand(
            actor_user_id=rooms.owner.id, room_id=room_uuid, guest_id=guest_id
        )
    )
    with pytest.raises(DomainValidationError):
        await rooms.admit.execute(
            AdmitCallRoomGuestCommand(
                actor_user_id=rooms.owner.id, room_id=room_uuid, guest_id=guest_id
            )
        )


async def test_ending_the_call_revokes_every_active_guest_but_keeps_the_room() -> None:
    rooms = build()
    _, link = await create_room(rooms)
    room_uuid = next(iter(rooms.state.call_rooms))
    grants = [
        await rooms.join.execute(JoinCallRoomByLinkCommand(link_secret=link, display_name=name))
        for name in ("A", "B")
    ]

    await rooms.end.execute(
        EndCallRoomSessionCommand(actor_user_id=rooms.owner.id, room_id=room_uuid)
    )

    assert room_uuid in rooms.state.call_rooms
    for grant in grants:
        with pytest.raises(CallRoomGuestAccessDeniedError):
            await rooms.guest_access.execute(
                GetCallRoomGuestAccessQuery(access_credential=grant.access_credential)
            )
    fresh = await rooms.join.execute(JoinCallRoomByLinkCommand(link_secret=link, display_name="C"))
    assert fresh.access.status == CallRoomGuestStatus.WAITING
