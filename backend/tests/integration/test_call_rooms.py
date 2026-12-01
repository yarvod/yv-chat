"""PostgreSQL-backed call-room persistence, locking and cleanup."""

import asyncio
import os
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from sqlalchemy import delete, select

from messenger.application.call_rooms.cleanup import CleanupCallRooms
from messenger.application.call_rooms.create import CreateCallRoom, CreateCallRoomCommand
from messenger.application.call_rooms.delete import DeleteCallRoom, DeleteCallRoomCommand
from messenger.application.call_rooms.get_guest_access import (
    GetCallRoomGuestAccess,
    GetCallRoomGuestAccessQuery,
)
from messenger.application.call_rooms.join_by_link import (
    JoinCallRoomByLink,
    JoinCallRoomByLinkCommand,
)
from messenger.application.call_rooms.policy import CallRoomPolicy
from messenger.application.call_rooms.rotate_link import (
    RotateCallRoomLink,
    RotateCallRoomLinkCommand,
)
from messenger.application.call_sessions.coordinator import CallRoomSessionCoordinator
from messenger.application.errors import (
    CallRoomGuestAccessDeniedError,
    CallRoomGuestLimitError,
)
from messenger.domain.entities import User
from messenger.infrastructure.auth.call_room_secrets import SecureCallRoomSecretService
from messenger.infrastructure.persistence.call_room_uow import SqlAlchemyCallRoomUnitOfWorkFactory
from messenger.infrastructure.persistence.database import create_engine, create_session_factory
from messenger.infrastructure.persistence.models import (
    CallRoomGuestModel,
    CallRoomModel,
    UserModel,
)
from messenger.infrastructure.persistence.repositories import SqlAlchemyUserRepository
from tests.application.fakes import RecordingCallRoomPublisher
from tests.test_auth_http import MutableClock

NOW = datetime(2026, 12, 1, 12, 0, tzinfo=UTC)


def configured_database_url() -> str:
    database_url = os.getenv("TEST_DATABASE_URL")
    if database_url is None:
        pytest.skip("TEST_DATABASE_URL is not configured")
    return database_url


async def test_call_room_lifecycle_against_postgresql() -> None:
    engine = create_engine(configured_database_url())
    session_factory = create_session_factory(engine)
    unit_of_work = SqlAlchemyCallRoomUnitOfWorkFactory(session_factory)
    clock = MutableClock(NOW)
    secrets = SecureCallRoomSecretService()
    policy = CallRoomPolicy(max_waiting_guests_per_room=1)
    sessions = CallRoomSessionCoordinator(clock=clock, publisher=RecordingCallRoomPublisher())
    owner = User.create(username=f"rooms-{uuid4().hex[:12]}", display_name="Owner", now=NOW)

    try:
        async with session_factory.begin() as session:
            await SqlAlchemyUserRepository(session).add_active(owner, "$argon2id$fake-hash")

        created = await CreateCallRoom(
            unit_of_work=unit_of_work, clock=clock, secrets=secrets, policy=policy
        ).execute(CreateCallRoomCommand(actor_user_id=owner.id, title="Daily", max_participants=2))
        room_id = created.room.room_id
        join = JoinCallRoomByLink(
            unit_of_work=unit_of_work, clock=clock, secrets=secrets, policy=policy
        )

        # The room row lock serializes concurrent joins against the waiting bound.
        outcomes = await asyncio.gather(
            *(
                join.execute(
                    JoinCallRoomByLinkCommand(link_secret=created.link_secret, display_name=name)
                )
                for name in ("A", "B", "C")
            ),
            return_exceptions=True,
        )
        grants = [outcome for outcome in outcomes if not isinstance(outcome, BaseException)]
        assert len(grants) == 1
        assert all(
            isinstance(outcome, CallRoomGuestLimitError)
            for outcome in outcomes
            if isinstance(outcome, BaseException)
        )

        async with session_factory() as session:
            stored_hash = await session.scalar(
                select(CallRoomGuestModel.access_hash).where(CallRoomGuestModel.room_id == room_id)
            )
        assert stored_hash == secrets.digest(grants[0].access_credential)

        await RotateCallRoomLink(
            unit_of_work=unit_of_work, clock=clock, secrets=secrets, sessions=sessions
        ).execute(
            RotateCallRoomLinkCommand(
                actor_user_id=owner.id,
                room_id=room_id,
                revoke_existing_guests=True,
            )
        )
        with pytest.raises(CallRoomGuestAccessDeniedError):
            await GetCallRoomGuestAccess(
                unit_of_work=unit_of_work, clock=clock, secrets=secrets
            ).execute(GetCallRoomGuestAccessQuery(access_credential=grants[0].access_credential))

        clock.instant = NOW + timedelta(hours=13)
        cleaned = await CleanupCallRooms(
            unit_of_work=unit_of_work, clock=clock, policy=policy
        ).execute()
        assert cleaned.deleted_guests >= 1

        await DeleteCallRoom(unit_of_work=unit_of_work, sessions=sessions).execute(
            DeleteCallRoomCommand(actor_user_id=owner.id, room_id=room_id)
        )
        async with session_factory() as session:
            assert (
                await session.scalar(select(CallRoomModel.id).where(CallRoomModel.id == room_id))
                is None
            )
    finally:
        async with session_factory.begin() as session:
            await session.execute(
                delete(CallRoomModel).where(CallRoomModel.owner_user_id == owner.id)
            )
            await session.execute(delete(UserModel).where(UserModel.id == owner.id))
        await engine.dispose()
