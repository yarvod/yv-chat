"""SQLAlchemy repository adapters grouped by aggregate responsibility."""

from messenger.infrastructure.persistence.repositories.activation_tokens import (
    SqlAlchemyActivationTokenRepository,
)
from messenger.infrastructure.persistence.repositories.attachments import (
    SqlAlchemyAttachmentRepository,
)
from messenger.infrastructure.persistence.repositories.call_rooms import (
    SqlAlchemyCallRoomGuestRepository,
    SqlAlchemyCallRoomRepository,
)
from messenger.infrastructure.persistence.repositories.conversation_crypto import (
    SqlAlchemyConversationCryptoGenerationRepository,
    SqlAlchemyConversationCryptoRequiredDeviceRepository,
    SqlAlchemyConversationCryptoWelcomeRepository,
)
from messenger.infrastructure.persistence.repositories.conversation_delivery_states import (
    SqlAlchemyConversationDeliveryStateRepository,
)
from messenger.infrastructure.persistence.repositories.conversation_read_states import (
    SqlAlchemyConversationReadStateRepository,
)
from messenger.infrastructure.persistence.repositories.conversations import (
    SqlAlchemyConversationRepository,
)
from messenger.infrastructure.persistence.repositories.device_crypto import (
    SqlAlchemyDeviceCryptoIdentityRepository,
    SqlAlchemyDeviceKeyPackageRepository,
)
from messenger.infrastructure.persistence.repositories.device_history_chunks import (
    SqlAlchemyDeviceHistoryChunkRepository,
)
from messenger.infrastructure.persistence.repositories.device_pairings import (
    SqlAlchemyDevicePairingRepository,
)
from messenger.infrastructure.persistence.repositories.devices import SqlAlchemyDeviceRepository
from messenger.infrastructure.persistence.repositories.message_pins import (
    SqlAlchemyMessagePinRepository,
)
from messenger.infrastructure.persistence.repositories.message_reactions import (
    SqlAlchemyMessageReactionRepository,
)
from messenger.infrastructure.persistence.repositories.messages import SqlAlchemyMessageRepository
from messenger.infrastructure.persistence.repositories.password_reset_tokens import (
    SqlAlchemyPasswordResetTokenRepository,
)
from messenger.infrastructure.persistence.repositories.push_subscriptions import (
    SqlAlchemyPushSubscriptionRepository,
)
from messenger.infrastructure.persistence.repositories.registration_invitations import (
    SqlAlchemyRegistrationInvitationRepository,
)
from messenger.infrastructure.persistence.repositories.security_events import (
    SqlAlchemySecurityEventRepository,
)
from messenger.infrastructure.persistence.repositories.sessions import SqlAlchemySessionRepository
from messenger.infrastructure.persistence.repositories.sync import SqlAlchemySyncRepository
from messenger.infrastructure.persistence.repositories.users import SqlAlchemyUserRepository

__all__ = [
    "SqlAlchemyActivationTokenRepository",
    "SqlAlchemyAttachmentRepository",
    "SqlAlchemyCallRoomGuestRepository",
    "SqlAlchemyCallRoomRepository",
    "SqlAlchemyConversationRepository",
    "SqlAlchemyConversationCryptoGenerationRepository",
    "SqlAlchemyConversationCryptoRequiredDeviceRepository",
    "SqlAlchemyConversationCryptoWelcomeRepository",
    "SqlAlchemyConversationDeliveryStateRepository",
    "SqlAlchemyConversationReadStateRepository",
    "SqlAlchemyDeviceCryptoIdentityRepository",
    "SqlAlchemyDeviceKeyPackageRepository",
    "SqlAlchemyDeviceRepository",
    "SqlAlchemyDevicePairingRepository",
    "SqlAlchemyDeviceHistoryChunkRepository",
    "SqlAlchemyMessageRepository",
    "SqlAlchemyMessagePinRepository",
    "SqlAlchemyMessageReactionRepository",
    "SqlAlchemyPasswordResetTokenRepository",
    "SqlAlchemyPushSubscriptionRepository",
    "SqlAlchemyRegistrationInvitationRepository",
    "SqlAlchemySecurityEventRepository",
    "SqlAlchemySessionRepository",
    "SqlAlchemySyncRepository",
    "SqlAlchemyUserRepository",
]
