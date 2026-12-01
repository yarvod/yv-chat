"""Call room and guest access domain invariants."""

from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest

from messenger.domain.entities import CallRoom, CallRoomGuest
from messenger.domain.exceptions import DomainValidationError

NOW = datetime(2026, 12, 1, 12, 0, tzinfo=UTC)
OWNER_ID = UUID("8a4f0c3e-5f1b-4d7a-9a51-1f3c5c2d7e10")


def make_room(**overrides: object) -> CallRoom:
    values: dict[str, object] = {
        "owner_user_id": OWNER_ID,
        "title": "  Daily  ",
        "link_secret_hash": "a" * 64,
        "max_participants": 2,
        "now": NOW,
    }
    values.update(overrides)
    return CallRoom.create(**values)  # type: ignore[arg-type]


def make_guest(room: CallRoom, **overrides: object) -> CallRoomGuest:
    values: dict[str, object] = {
        "room_id": room.id,
        "access_hash": "b" * 64,
        "display_name": " Bob ",
        "link_version": room.link_version,
        "now": NOW,
        "expires_at": NOW + timedelta(hours=12),
    }
    values.update(overrides)
    return CallRoomGuest.create(**values)  # type: ignore[arg-type]


def test_room_normalizes_title_and_starts_at_first_link_version() -> None:
    room = make_room()

    assert room.title == "Daily"
    assert room.link_version == 1
    assert make_room(title="   ").title is None


@pytest.mark.parametrize("limit", [1, 5])
def test_room_rejects_participant_limit_outside_mesh_bounds(limit: int) -> None:
    with pytest.raises(DomainValidationError):
        make_room(max_participants=limit)


def test_room_rejects_past_or_naive_expiry() -> None:
    with pytest.raises(DomainValidationError):
        make_room(expires_at=NOW)
    with pytest.raises(DomainValidationError):
        make_room(expires_at=datetime(2027, 1, 1, 12, 0))  # noqa: DTZ001


def test_rotation_increments_version_and_replaces_digest() -> None:
    room = make_room()

    rotated = room.rotate_link(link_secret_hash="c" * 64, now=NOW + timedelta(minutes=1))

    assert rotated.link_version == 2
    assert rotated.link_secret_hash == "c" * 64
    assert rotated.updated_at == NOW + timedelta(minutes=1)


def test_settings_replace_editable_fields_and_reject_past_expiry() -> None:
    room = make_room()
    later = NOW + timedelta(hours=1)

    updated = room.with_settings(
        title="Team",
        max_participants=4,
        expires_at=later + timedelta(days=1),
        now=later,
    )

    assert (updated.title, updated.max_participants) == ("Team", 4)
    with pytest.raises(DomainValidationError):
        room.with_settings(title=None, max_participants=2, expires_at=later, now=later)


def test_expiry_boundary_and_guest_access_never_outlives_room() -> None:
    room = make_room(expires_at=NOW + timedelta(hours=2))

    assert not room.is_expired(NOW + timedelta(hours=2) - timedelta(seconds=1))
    assert room.is_expired(NOW + timedelta(hours=2))
    assert room.guest_access_expiry(now=NOW, access_ttl=timedelta(hours=12)) == room.expires_at
    assert make_room().guest_access_expiry(
        now=NOW,
        access_ttl=timedelta(hours=12),
    ) == NOW + timedelta(hours=12)


def test_guest_name_is_trimmed_bounded_and_free_of_control_characters() -> None:
    room = make_room()

    assert make_guest(room).display_name == "Bob"
    for name in ["", "x" * 41, "Bob\nAdmin", "‮boB", "Bo​b"]:
        with pytest.raises(DomainValidationError):
            make_guest(room, display_name=name)


def test_guest_admission_and_revocation_are_idempotent() -> None:
    guest = make_guest(make_room())
    later = NOW + timedelta(minutes=5)

    admitted = guest.admit(later)
    revoked = admitted.revoke(later)

    assert admitted.admit(later + timedelta(minutes=1)).admitted_at == later
    assert revoked.revoke(later + timedelta(minutes=1)).revoked_at == later
    assert not revoked.is_active(later)
    with pytest.raises(DomainValidationError):
        revoked.admit(later)


def test_guest_expires_at_boundary() -> None:
    guest = make_guest(make_room())

    assert guest.is_active(guest.expires_at - timedelta(seconds=1))
    assert not guest.is_active(guest.expires_at)
