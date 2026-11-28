"""MLS conversation coordination use-case bindings."""

from dishka import Provider, Scope, provide

from messenger.application.conversation_crypto import (
    AcknowledgeConversationCryptoWelcome,
    BeginConversationCrypto,
    ConversationCryptoPolicy,
    FinalizeConversationCrypto,
    GetCurrentConversationCrypto,
    ListConversationCryptoUpdates,
)
from messenger.bootstrap.settings import AppSettings


class ConversationCryptoUseCaseProvider(Provider):
    @provide(scope=Scope.APP)
    def conversation_crypto_policy(self, settings: AppSettings) -> ConversationCryptoPolicy:
        return settings.conversation_crypto_policy

    begin = provide(BeginConversationCrypto, scope=Scope.REQUEST)
    finalize = provide(FinalizeConversationCrypto, scope=Scope.REQUEST)
    get_current = provide(GetCurrentConversationCrypto, scope=Scope.REQUEST)
    list_updates = provide(ListConversationCryptoUpdates, scope=Scope.REQUEST)
    acknowledge_welcome = provide(
        AcknowledgeConversationCryptoWelcome,
        scope=Scope.REQUEST,
    )
