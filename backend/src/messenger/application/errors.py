"""Typed errors exposed by identity use cases."""


class ApplicationError(Exception):
    """Base for expected application-level failures."""


class MessagePinLimitError(ApplicationError):
    """A conversation already contains the maximum number of active pins."""


class AuthorizationDeniedError(ApplicationError):
    """The current principal cannot perform the requested operation."""


class DuplicateUsernameError(ApplicationError):
    """A normalized username is already in use."""


class InvalidRegistrationInvitationError(ApplicationError):
    """A registration invitation is unknown or no longer redeemable."""


class RegistrationInvitationNotFoundError(ApplicationError):
    """An administrator referenced an invitation that does not exist."""


class RegistrationInvitationStateError(ApplicationError):
    """An invitation cannot perform the requested lifecycle transition."""


class InvalidActivationSecretError(ApplicationError):
    """The supplied activation credential is unknown."""


class ActivationExpiredError(ApplicationError):
    """The supplied activation credential has expired."""


class ActivationAlreadyUsedError(ApplicationError):
    """The supplied activation credential was already consumed."""


class AccountAlreadyActiveError(ApplicationError):
    """The invited account has already been activated."""


class WeakPasswordError(ApplicationError):
    """The supplied password violates the bounded password policy."""


class BootstrapAlreadyCompletedError(ApplicationError):
    """At least one user exists, so initial admin bootstrap is closed."""


class InvalidCredentialsError(ApplicationError):
    """Login failed without disclosing which credential was incorrect."""


class SessionNotAuthenticatedError(ApplicationError):
    """The presented session cannot authenticate a request."""


class SessionCredentialReplayError(SessionNotAuthenticatedError):
    """An expired previous credential was replayed and the session was revoked."""


class OwnedDeviceNotFoundError(ApplicationError):
    """The requested device is absent or owned by another user."""


class DevicePairingNotFoundError(ApplicationError):
    """The pairing is absent or cannot be disclosed to this actor."""


class DevicePairingStateError(ApplicationError):
    """The pairing cannot perform the requested monotonic transition."""


class DeviceHistorySyncCancelledError(ApplicationError):
    """The authorized pairing history relay was stopped by either bound device."""


class DevicePairingProofError(ApplicationError):
    """A scan token or candidate proof does not match the pairing commitment."""


class DeviceCryptoIdentityNotFoundError(ApplicationError):
    """The current device has no registered public cryptographic identity."""


class DeviceCryptoIdentityConflictError(ApplicationError):
    """Registration does not exactly match the immutable device identity."""


class DeviceKeyPackageUnavailableError(ApplicationError):
    """No authorized unclaimed KeyPackage can satisfy the request."""


class DeviceKeyPackageConflictError(ApplicationError):
    """A KeyPackage or claim idempotency key conflicts with durable state."""


class ConversationCryptoConflictError(ApplicationError):
    """An MLS generation request conflicts with its immutable durable binding."""


class ConversationCryptoNotFoundError(ApplicationError):
    """No authorized current MLS generation exists for this device."""


class ConversationCryptoNotReadyError(ApplicationError):
    """The current MLS generation cannot accept this lifecycle transition."""


class InvalidConversationCryptoUpdateBoundsError(ApplicationError):
    """Ordered MLS update pagination bounds are invalid."""


class CurrentDeviceRevocationError(ApplicationError):
    """The current device must be terminated through logout, not remote revoke."""


class ManagedUserNotFoundError(ApplicationError):
    """The requested managed user does not exist."""


class SelfDeactivationError(ApplicationError):
    """An administrator cannot deactivate the current account through admin API."""


class AccountActivationRequiredError(ApplicationError):
    """An invited account must complete activation before it can become active."""


class InvalidPasswordResetSecretError(ApplicationError):
    """A reset credential is unknown, expired, consumed or revoked."""


class SelfPasswordResetError(ApplicationError):
    """An admin must use the authenticated step-up flow for its own password."""


class DuplicateDirectConversationError(ApplicationError):
    """A direct conversation already exists for the unordered user pair."""


class InvalidStepUpCredentialsError(ApplicationError):
    """Sensitive current-account confirmation failed without extra disclosure."""


class ConversationNotFoundError(ApplicationError):
    """A conversation is absent or inaccessible to the current actor."""


class ConversationParticipantNotFoundError(ApplicationError):
    """A requested active participant account does not exist."""


class ConversationMembershipConflictError(ApplicationError):
    """A requested membership transition conflicts with current state."""


class InvalidMessageEnvelopeError(ApplicationError):
    """An opaque message envelope violates supported version or size bounds."""


class MessageIdempotencyConflictError(ApplicationError):
    """A client message ID was reused for different immutable envelope data."""


class MessageNotFoundError(ApplicationError):
    """A message is absent or outside the authorized conversation."""


class InvalidAttachmentError(ApplicationError):
    """Encrypted attachment metadata or bytes violate the bounded policy."""


class AttachmentTooLargeError(InvalidAttachmentError):
    """Encrypted attachment bytes exceed the configured media-kind limit."""


class AttachmentConflictError(ApplicationError):
    """An attachment id was reused or committed with incompatible scope."""


class AttachmentNotFoundError(ApplicationError):
    """An attachment is absent, expired, uncommitted or unauthorized."""


class RealtimeSubscriptionClosedError(ApplicationError):
    """A realtime connection was removed because its bounded inbox closed."""


class CallStateConflictError(ApplicationError):
    """A voice-call signaling transition conflicts with current ephemeral state."""


class InvalidReadSequenceError(ApplicationError):
    """A read cursor does not identify an existing authorized message."""


class InvalidDeliverySequenceError(ApplicationError):
    """A delivery cursor does not identify an existing authorized message."""


class PushSubscriptionConflictError(ApplicationError):
    """A browser push endpoint is already bound to another device."""


class CallRoomNotFoundError(ApplicationError):
    """The room does not exist or does not belong to the current account."""


class CallRoomLimitError(ApplicationError):
    """The owner already has the maximum number of rooms."""


class InvalidCallRoomLinkError(ApplicationError):
    """A room link is unknown, rotated, expired or its owner is unavailable."""


class CallRoomGuestLimitError(ApplicationError):
    """The room already has the maximum number of guests waiting for approval."""


class CallRoomGuestNotFoundError(ApplicationError):
    """The guest access does not exist in the owner's room."""


class CallRoomGuestAccessDeniedError(ApplicationError):
    """A guest credential is unknown, revoked, expired or its room is unusable."""


class CallRoomConnectionClosedError(ApplicationError):
    """A live call-room connection inbox was closed (slow consumer or shutdown)."""


class CallRoomEntryDeniedError(ApplicationError):
    """No valid owner session or guest access for this room's live call."""
