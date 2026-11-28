"""Liveness policy for MLS generation coordination."""

from dataclasses import dataclass
from datetime import timedelta

MIN_PENDING_TAKEOVER = timedelta(seconds=30)
MAX_PENDING_TAKEOVER = timedelta(days=1)


@dataclass(frozen=True, slots=True)
class ConversationCryptoPolicy:
    """How long one coordinator may hold an unfinished generation reservation.

    A PENDING generation blocks new direct messages for every participant. When
    its coordinator disappears before finalize, a confirmed leaf of the latest
    READY generation may supersede the reservation after this interval.
    """

    pending_takeover_after: timedelta = timedelta(seconds=120)

    def __post_init__(self) -> None:
        if not MIN_PENDING_TAKEOVER <= self.pending_takeover_after <= MAX_PENDING_TAKEOVER:
            raise ValueError("pending takeover interval must be between 30 seconds and one day")
