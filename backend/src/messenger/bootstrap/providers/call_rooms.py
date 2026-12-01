"""Call-room use-case and live-call bindings."""

from datetime import timedelta

from dishka import Provider, Scope, provide

from messenger.application.call_rooms.admit_guest import AdmitCallRoomGuest
from messenger.application.call_rooms.authorize_entry import AuthorizeCallRoomEntry
from messenger.application.call_rooms.cleanup import CleanupCallRooms
from messenger.application.call_rooms.create import CreateCallRoom
from messenger.application.call_rooms.delete import DeleteCallRoom
from messenger.application.call_rooms.end_session import EndCallRoomSession
from messenger.application.call_rooms.get_guest_access import GetCallRoomGuestAccess
from messenger.application.call_rooms.join_by_link import JoinCallRoomByLink
from messenger.application.call_rooms.list_guests import ListCallRoomGuests
from messenger.application.call_rooms.list_mine import ListMyCallRooms
from messenger.application.call_rooms.revoke_guest import RevokeCallRoomGuest
from messenger.application.call_rooms.rotate_link import RotateCallRoomLink
from messenger.application.call_rooms.update_settings import UpdateCallRoomSettings
from messenger.application.call_sessions.coordinator import CallRoomSessionCoordinator
from messenger.application.ports.call_sessions import CallRoomConnectionHub
from messenger.application.ports.clock import Clock
from messenger.bootstrap.settings import AppSettings
from messenger.infrastructure.call_sessions import InMemoryCallRoomConnectionHub


class CallRoomUseCaseProvider(Provider):
    """Create one call-room operation object per request/command scope."""

    create_call_room = provide(CreateCallRoom, scope=Scope.REQUEST)
    list_my_call_rooms = provide(ListMyCallRooms, scope=Scope.REQUEST)
    update_call_room_settings = provide(UpdateCallRoomSettings, scope=Scope.REQUEST)
    rotate_call_room_link = provide(RotateCallRoomLink, scope=Scope.REQUEST)
    delete_call_room = provide(DeleteCallRoom, scope=Scope.REQUEST)
    list_call_room_guests = provide(ListCallRoomGuests, scope=Scope.REQUEST)
    revoke_call_room_guest = provide(RevokeCallRoomGuest, scope=Scope.REQUEST)
    join_call_room_by_link = provide(JoinCallRoomByLink, scope=Scope.REQUEST)
    get_call_room_guest_access = provide(GetCallRoomGuestAccess, scope=Scope.REQUEST)
    cleanup_call_rooms = provide(CleanupCallRooms, scope=Scope.REQUEST)
    admit_call_room_guest = provide(AdmitCallRoomGuest, scope=Scope.REQUEST)
    end_call_room_session = provide(EndCallRoomSession, scope=Scope.REQUEST)
    authorize_call_room_entry = provide(AuthorizeCallRoomEntry, scope=Scope.REQUEST)


class CallRoomSessionProvider(Provider):
    """Single-process live call state; one coordinator and hub per process."""

    @provide(scope=Scope.APP)
    def in_memory_hub(self, settings: AppSettings) -> InMemoryCallRoomConnectionHub:
        return InMemoryCallRoomConnectionHub(queue_size=settings.call_room_queue_size)

    @provide(scope=Scope.APP)
    def hub(self, adapter: InMemoryCallRoomConnectionHub) -> CallRoomConnectionHub:
        return adapter

    @provide(scope=Scope.APP)
    def coordinator(
        self,
        settings: AppSettings,
        clock: Clock,
        hub: CallRoomConnectionHub,
    ) -> CallRoomSessionCoordinator:
        return CallRoomSessionCoordinator(
            clock=clock,
            publisher=hub,
            disconnect_grace=timedelta(seconds=settings.call_room_disconnect_grace_seconds),
            lone_guest_timeout=timedelta(seconds=settings.call_room_lone_guest_timeout_seconds),
        )
