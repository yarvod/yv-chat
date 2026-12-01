"""Validated call-room resource and lifetime bounds."""

from dataclasses import dataclass
from datetime import timedelta


@dataclass(frozen=True, slots=True)
class CallRoomPolicy:
    guest_access_ttl: timedelta = timedelta(hours=12)
    max_rooms_per_owner: int = 20
    max_waiting_guests_per_room: int = 10
    cleanup_batch_size: int = 200

    def __post_init__(self) -> None:
        if self.guest_access_ttl <= timedelta(0):
            raise ValueError("guest access TTL must be positive")
        if self.max_rooms_per_owner < 1:
            raise ValueError("room limit must be positive")
        if self.max_waiting_guests_per_room < 1:
            raise ValueError("waiting guest limit must be positive")
        if self.cleanup_batch_size < 1:
            raise ValueError("cleanup batch size must be positive")
