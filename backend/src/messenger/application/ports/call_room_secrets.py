"""Call-room link and guest-access credential generation boundary."""

from dataclasses import dataclass
from typing import Protocol


@dataclass(frozen=True, slots=True)
class GeneratedCallRoomSecret:
    """Plaintext returned once and its persistent lookup digest."""

    plaintext: str
    digest: str


class CallRoomSecretService(Protocol):
    """Purpose-specific high-entropy secrets for room links and guest access."""

    def generate(self) -> GeneratedCallRoomSecret: ...

    def digest(self, plaintext: str) -> str: ...
