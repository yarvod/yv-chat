"""Secure call-room link and guest-access credential generation."""

import hashlib
import secrets

from messenger.application.ports.call_room_secrets import GeneratedCallRoomSecret


class SecureCallRoomSecretService:
    """Generate 256-bit URL-safe secrets and SHA-256 lookup digests."""

    def generate(self) -> GeneratedCallRoomSecret:
        plaintext = secrets.token_urlsafe(32)
        return GeneratedCallRoomSecret(plaintext=plaintext, digest=self.digest(plaintext))

    def digest(self, plaintext: str) -> str:
        return hashlib.sha256(plaintext.encode("utf-8")).hexdigest()
