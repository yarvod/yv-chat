"""Call-room owner settings and guest link-entry transport."""

from datetime import datetime
from typing import Literal
from uuid import UUID

from dishka.integrations.fastapi import DishkaRoute, FromDishka
from fastapi import APIRouter, HTTPException, Request, Response, status
from fastapi.responses import JSONResponse
from pydantic import AwareDatetime, BaseModel, Field

from messenger.application.call_rooms.create import CreateCallRoom, CreateCallRoomCommand
from messenger.application.call_rooms.delete import DeleteCallRoom, DeleteCallRoomCommand
from messenger.application.call_rooms.dto import (
    CallRoomGuestView,
    CallRoomView,
    CallRoomWithLink,
    GuestAccessView,
)
from messenger.application.call_rooms.get_guest_access import (
    GetCallRoomGuestAccess,
    GetCallRoomGuestAccessQuery,
)
from messenger.application.call_rooms.join_by_link import (
    JoinCallRoomByLink,
    JoinCallRoomByLinkCommand,
)
from messenger.application.call_rooms.list_guests import (
    ListCallRoomGuests,
    ListCallRoomGuestsQuery,
)
from messenger.application.call_rooms.list_mine import ListMyCallRooms, ListMyCallRoomsQuery
from messenger.application.call_rooms.revoke_guest import (
    RevokeCallRoomGuest,
    RevokeCallRoomGuestCommand,
)
from messenger.application.call_rooms.rotate_link import (
    RotateCallRoomLink,
    RotateCallRoomLinkCommand,
)
from messenger.application.call_rooms.update_settings import (
    UpdateCallRoomSettings,
    UpdateCallRoomSettingsCommand,
)
from messenger.application.errors import (
    CallRoomGuestAccessDeniedError,
    CallRoomGuestLimitError,
    CallRoomGuestNotFoundError,
    CallRoomLimitError,
    CallRoomNotFoundError,
    InvalidCallRoomLinkError,
    SessionNotAuthenticatedError,
)
from messenger.application.sessions.authenticate import AuthenticateSession
from messenger.bootstrap.settings import AppSettings
from messenger.domain.entities import MAX_CALL_ROOM_PARTICIPANTS, MIN_CALL_ROOM_PARTICIPANTS
from messenger.domain.exceptions import DomainValidationError
from messenger.presentation.http.auth import authenticate_request
from messenger.presentation.http.security import require_allowed_origin, require_csrf

router = APIRouter(prefix="/api/v1/call-rooms", tags=["call-rooms"], route_class=DishkaRoute)

LINK_SECRET_MIN_LENGTH = 32
LINK_SECRET_MAX_LENGTH = 128


class CallRoomSettingsRequest(BaseModel):
    title: str | None = Field(default=None, max_length=120)
    max_participants: int = Field(
        default=MIN_CALL_ROOM_PARTICIPANTS,
        ge=MIN_CALL_ROOM_PARTICIPANTS,
        le=MAX_CALL_ROOM_PARTICIPANTS,
    )
    expires_at: AwareDatetime | None = None


class RotateCallRoomLinkRequest(BaseModel):
    revoke_existing_guests: bool = False


class JoinCallRoomRequest(BaseModel):
    link_secret: str = Field(min_length=LINK_SECRET_MIN_LENGTH, max_length=LINK_SECRET_MAX_LENGTH)
    display_name: str = Field(min_length=1, max_length=64)


class CallRoomResponse(BaseModel):
    room_id: UUID
    title: str | None
    link_version: int
    max_participants: int
    status: Literal["active", "expired"]
    created_at: datetime
    updated_at: datetime
    expires_at: datetime | None


class CallRoomWithLinkResponse(BaseModel):
    room: CallRoomResponse
    link_secret: str


class CallRoomGuestResponse(BaseModel):
    guest_id: UUID
    display_name: str
    status: Literal["waiting", "admitted"]
    link_version: int
    created_at: datetime
    admitted_at: datetime | None
    expires_at: datetime


class GuestAccessResponse(BaseModel):
    guest_id: UUID
    room_id: UUID
    room_title: str | None
    display_name: str
    status: Literal["waiting", "admitted"]
    expires_at: datetime


def _room_response(view: CallRoomView) -> CallRoomResponse:
    return CallRoomResponse(
        room_id=view.room_id,
        title=view.title,
        link_version=view.link_version,
        max_participants=view.max_participants,
        status="expired" if view.status == "expired" else "active",
        created_at=view.created_at,
        updated_at=view.updated_at,
        expires_at=view.expires_at,
    )


def _room_with_link_response(result: CallRoomWithLink) -> CallRoomWithLinkResponse:
    return CallRoomWithLinkResponse(
        room=_room_response(result.room),
        link_secret=result.link_secret,
    )


def _guest_response(view: CallRoomGuestView) -> CallRoomGuestResponse:
    return CallRoomGuestResponse(
        guest_id=view.guest_id,
        display_name=view.display_name,
        status="admitted" if view.status == "admitted" else "waiting",
        link_version=view.link_version,
        created_at=view.created_at,
        admitted_at=view.admitted_at,
        expires_at=view.expires_at,
    )


def _guest_access_response(view: GuestAccessView) -> GuestAccessResponse:
    return GuestAccessResponse(
        guest_id=view.guest_id,
        room_id=view.room_id,
        room_title=view.room_title,
        display_name=view.display_name,
        status="admitted" if view.status == "admitted" else "waiting",
        expires_at=view.expires_at,
    )


def _set_guest_cookie(
    response: Response,
    settings: AppSettings,
    credential: str,
    expires_at: datetime,
) -> None:
    response.set_cookie(
        key=settings.call_room_guest_cookie_name,
        value=credential,
        expires=expires_at,
        secure=True,
        httponly=True,
        samesite="strict",
        path="/",
    )


def _delete_guest_cookie(response: Response, settings: AppSettings) -> None:
    response.delete_cookie(
        settings.call_room_guest_cookie_name,
        path="/",
        secure=True,
        httponly=True,
        samesite="strict",
    )


def _unauthorized() -> HTTPException:
    return HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="unauthorized")


def _not_found() -> HTTPException:
    return HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="not found")


def _invalid_settings() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        detail="invalid call room settings",
    )


# Guest routes are declared before "/{room_id}" routes so literal paths win.


@router.post("/join", response_model=GuestAccessResponse)
async def join_call_room(
    payload: JoinCallRoomRequest,
    request: Request,
    response: Response,
    settings: FromDishka[AppSettings],
    use_case: FromDishka[JoinCallRoomByLink],
) -> GuestAccessResponse:
    require_allowed_origin(request, settings)
    try:
        grant = await use_case.execute(
            JoinCallRoomByLinkCommand(
                link_secret=payload.link_secret,
                display_name=payload.display_name,
                existing_access_credential=request.cookies.get(
                    settings.call_room_guest_cookie_name
                ),
            )
        )
    except InvalidCallRoomLinkError as error:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="call room unavailable",
        ) from error
    except CallRoomGuestLimitError as error:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="too many guests are waiting",
        ) from error
    except DomainValidationError as error:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="invalid guest name",
        ) from error
    _set_guest_cookie(response, settings, grant.access_credential, grant.access.expires_at)
    return _guest_access_response(grant.access)


@router.get("/guest-access", response_model=GuestAccessResponse)
async def get_guest_access(
    request: Request,
    settings: FromDishka[AppSettings],
    use_case: FromDishka[GetCallRoomGuestAccess],
) -> GuestAccessResponse | Response:
    credential = request.cookies.get(settings.call_room_guest_cookie_name)
    if credential is None:
        raise _unauthorized()
    try:
        access = await use_case.execute(GetCallRoomGuestAccessQuery(access_credential=credential))
    except CallRoomGuestAccessDeniedError:
        # The browser forgets an unusable credential; the body stays uniform.
        denied = JSONResponse(
            status_code=status.HTTP_401_UNAUTHORIZED,
            content={"detail": "unauthorized"},
        )
        _delete_guest_cookie(denied, settings)
        return denied
    return _guest_access_response(access)


@router.get("", response_model=list[CallRoomResponse])
async def list_my_call_rooms(
    request: Request,
    response: Response,
    settings: FromDishka[AppSettings],
    authenticate_session: FromDishka[AuthenticateSession],
    use_case: FromDishka[ListMyCallRooms],
) -> list[CallRoomResponse]:
    principal = await authenticate_request(request, response, settings, authenticate_session)
    try:
        rooms = await use_case.execute(ListMyCallRoomsQuery(actor_user_id=principal.user_id))
    except SessionNotAuthenticatedError as error:
        raise _unauthorized() from error
    return [_room_response(room) for room in rooms]


@router.post("", response_model=CallRoomWithLinkResponse, status_code=status.HTTP_201_CREATED)
async def create_call_room(
    payload: CallRoomSettingsRequest,
    request: Request,
    response: Response,
    settings: FromDishka[AppSettings],
    authenticate_session: FromDishka[AuthenticateSession],
    use_case: FromDishka[CreateCallRoom],
) -> CallRoomWithLinkResponse:
    require_csrf(request, settings)
    principal = await authenticate_request(request, response, settings, authenticate_session)
    try:
        result = await use_case.execute(
            CreateCallRoomCommand(
                actor_user_id=principal.user_id,
                title=payload.title,
                max_participants=payload.max_participants,
                expires_at=payload.expires_at,
            )
        )
    except SessionNotAuthenticatedError as error:
        raise _unauthorized() from error
    except CallRoomLimitError as error:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="call room limit reached",
        ) from error
    except DomainValidationError as error:
        raise _invalid_settings() from error
    return _room_with_link_response(result)


@router.put("/{room_id}/settings", response_model=CallRoomResponse)
async def update_call_room_settings(
    room_id: UUID,
    payload: CallRoomSettingsRequest,
    request: Request,
    response: Response,
    settings: FromDishka[AppSettings],
    authenticate_session: FromDishka[AuthenticateSession],
    use_case: FromDishka[UpdateCallRoomSettings],
) -> CallRoomResponse:
    require_csrf(request, settings)
    principal = await authenticate_request(request, response, settings, authenticate_session)
    try:
        room = await use_case.execute(
            UpdateCallRoomSettingsCommand(
                actor_user_id=principal.user_id,
                room_id=room_id,
                title=payload.title,
                max_participants=payload.max_participants,
                expires_at=payload.expires_at,
            )
        )
    except SessionNotAuthenticatedError as error:
        raise _unauthorized() from error
    except CallRoomNotFoundError as error:
        raise _not_found() from error
    except DomainValidationError as error:
        raise _invalid_settings() from error
    return _room_response(room)


@router.post("/{room_id}/link", response_model=CallRoomWithLinkResponse)
async def rotate_call_room_link(
    room_id: UUID,
    payload: RotateCallRoomLinkRequest,
    request: Request,
    response: Response,
    settings: FromDishka[AppSettings],
    authenticate_session: FromDishka[AuthenticateSession],
    use_case: FromDishka[RotateCallRoomLink],
) -> CallRoomWithLinkResponse:
    require_csrf(request, settings)
    principal = await authenticate_request(request, response, settings, authenticate_session)
    try:
        result = await use_case.execute(
            RotateCallRoomLinkCommand(
                actor_user_id=principal.user_id,
                room_id=room_id,
                revoke_existing_guests=payload.revoke_existing_guests,
            )
        )
    except SessionNotAuthenticatedError as error:
        raise _unauthorized() from error
    except CallRoomNotFoundError as error:
        raise _not_found() from error
    return _room_with_link_response(result)


@router.delete("/{room_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_call_room(
    room_id: UUID,
    request: Request,
    response: Response,
    settings: FromDishka[AppSettings],
    authenticate_session: FromDishka[AuthenticateSession],
    use_case: FromDishka[DeleteCallRoom],
) -> None:
    require_csrf(request, settings)
    principal = await authenticate_request(request, response, settings, authenticate_session)
    try:
        await use_case.execute(
            DeleteCallRoomCommand(actor_user_id=principal.user_id, room_id=room_id)
        )
    except SessionNotAuthenticatedError as error:
        raise _unauthorized() from error
    except CallRoomNotFoundError as error:
        raise _not_found() from error


@router.get("/{room_id}/guests", response_model=list[CallRoomGuestResponse])
async def list_call_room_guests(
    room_id: UUID,
    request: Request,
    response: Response,
    settings: FromDishka[AppSettings],
    authenticate_session: FromDishka[AuthenticateSession],
    use_case: FromDishka[ListCallRoomGuests],
) -> list[CallRoomGuestResponse]:
    principal = await authenticate_request(request, response, settings, authenticate_session)
    try:
        guests = await use_case.execute(
            ListCallRoomGuestsQuery(actor_user_id=principal.user_id, room_id=room_id)
        )
    except SessionNotAuthenticatedError as error:
        raise _unauthorized() from error
    except CallRoomNotFoundError as error:
        raise _not_found() from error
    return [_guest_response(guest) for guest in guests]


@router.delete("/{room_id}/guests/{guest_id}", status_code=status.HTTP_204_NO_CONTENT)
async def revoke_call_room_guest(
    room_id: UUID,
    guest_id: UUID,
    request: Request,
    response: Response,
    settings: FromDishka[AppSettings],
    authenticate_session: FromDishka[AuthenticateSession],
    use_case: FromDishka[RevokeCallRoomGuest],
) -> None:
    require_csrf(request, settings)
    principal = await authenticate_request(request, response, settings, authenticate_session)
    try:
        await use_case.execute(
            RevokeCallRoomGuestCommand(
                actor_user_id=principal.user_id,
                room_id=room_id,
                guest_id=guest_id,
            )
        )
    except SessionNotAuthenticatedError as error:
        raise _unauthorized() from error
    except (CallRoomNotFoundError, CallRoomGuestNotFoundError) as error:
        raise _not_found() from error
