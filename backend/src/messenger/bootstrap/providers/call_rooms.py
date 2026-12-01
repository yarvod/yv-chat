"""Call-room use-case bindings."""

from dishka import Provider, Scope, provide

from messenger.application.call_rooms.cleanup import CleanupCallRooms
from messenger.application.call_rooms.create import CreateCallRoom
from messenger.application.call_rooms.delete import DeleteCallRoom
from messenger.application.call_rooms.get_guest_access import GetCallRoomGuestAccess
from messenger.application.call_rooms.join_by_link import JoinCallRoomByLink
from messenger.application.call_rooms.list_guests import ListCallRoomGuests
from messenger.application.call_rooms.list_mine import ListMyCallRooms
from messenger.application.call_rooms.revoke_guest import RevokeCallRoomGuest
from messenger.application.call_rooms.rotate_link import RotateCallRoomLink
from messenger.application.call_rooms.update_settings import UpdateCallRoomSettings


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
