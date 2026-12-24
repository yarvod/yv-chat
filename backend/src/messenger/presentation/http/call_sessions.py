"""Live call-room WebSocket: presence, approval updates and WebRTC signaling relay.

Separate from ``/api/v1/realtime``: room frames never reach the messenger socket and
direct-call signaling never reaches this one.
"""

import asyncio
import json
from contextlib import suppress
from dataclasses import dataclass
from time import monotonic
from typing import Annotated, cast
from uuid import UUID, uuid4

from dishka import Scope
from dishka.integrations.fastapi import FromDishka, inject
from fastapi import APIRouter, HTTPException, Query, WebSocket, WebSocketDisconnect

from messenger.application.call_rooms.authorize_entry import (
    AuthorizeCallRoomEntry,
    AuthorizeCallRoomEntryQuery,
)
from messenger.application.call_sessions.coordinator import CallRoomSessionCoordinator
from messenger.application.call_sessions.events import (
    CallLeaveReason,
    CallParticipantRole,
    CallParticipantView,
    CallRemovalReason,
    CallRoomEntry,
    CallRoomEvent,
    CallSignalKind,
    CallWaitingView,
    ParticipantJoinedEvent,
    ParticipantLeftEvent,
    ParticipantReconnectingEvent,
    RemovedEvent,
    SessionStateEvent,
    SignalEvent,
    WaitingChangedEvent,
)
from messenger.application.errors import (
    CallRoomConnectionClosedError,
    CallRoomEntryDeniedError,
    SessionNotAuthenticatedError,
)
from messenger.application.ports.call_sessions import CallRoomConnection, CallRoomConnectionHub
from messenger.application.sessions.authenticate import (
    AuthenticateSession,
    AuthenticateSessionCommand,
    AuthenticateSessionResult,
    SessionActivity,
)
from messenger.application.sessions.validate_active import (
    ValidateActiveSession,
    ValidateActiveSessionQuery,
)
from messenger.bootstrap.settings import AppSettings
from messenger.presentation.http.security import client_ip, require_allowed_origin

router = APIRouter(prefix="/api/v1/call-sessions", tags=["call-sessions"])

NORMAL_CLOSE = 1000
INVALID_PAYLOAD_CLOSE = 4400
UNAUTHORIZED_CLOSE = 4401
FORBIDDEN_CLOSE = 4403
HEARTBEAT_CLOSE = 4408
REPLACED_CLOSE = 4409
REMOVED_CLOSE = 4410
RATE_LIMIT_CLOSE = 4429

MAX_SIGNAL_PAYLOAD_LENGTH = 65_536
# Bound JSON parsing before any schema check; a signal frame stays well below this.
MAX_FRAME_LENGTH = 131_072
SIGNAL_WINDOW_SECONDS = 10.0
MAX_SIGNALS_PER_WINDOW = 400

JsonValue = str | int | bool | None | list["JsonValue"] | dict[str, "JsonValue"]


@dataclass(frozen=True, slots=True)
class _Principal:
    entry: CallRoomEntry
    session: AuthenticateSessionResult | None


@dataclass(slots=True)
class _ConnectionState:
    pong_seen_at: float
    window_started_at: float
    signals_in_window: int = 0


@dataclass(frozen=True, slots=True)
class _Signal:
    to_participant_id: UUID
    to_generation: int
    kind: CallSignalKind
    payload: str


async def _authorize(websocket: WebSocket, settings: AppSettings, room_id: UUID) -> _Principal:
    """The owner by session cookie, otherwise a guest of this room by guest cookie."""
    session: AuthenticateSessionResult | None = None
    session_credential = websocket.cookies.get(settings.session_cookie_name)
    async with websocket.state.dishka_container(scope=Scope.REQUEST) as request_container:
        if session_credential is not None:
            authenticate = cast(
                AuthenticateSession,
                await request_container.get(AuthenticateSession),
            )
            with suppress(SessionNotAuthenticatedError):
                session = await authenticate.execute(
                    AuthenticateSessionCommand(
                        session_credential=session_credential,
                        client_ip=client_ip(websocket, settings),
                        activity=SessionActivity.WEBSOCKET_HANDSHAKE,
                    )
                )
        authorize = cast(
            AuthorizeCallRoomEntry,
            await request_container.get(AuthorizeCallRoomEntry),
        )
        entry = await authorize.execute(
            AuthorizeCallRoomEntryQuery(
                room_id=room_id,
                user_id=session.user_id if session is not None else None,
                guest_access_credential=websocket.cookies.get(settings.call_room_guest_cookie_name),
            )
        )
    return _Principal(
        entry=entry,
        session=session if entry.role is CallParticipantRole.HOST else None,
    )


async def _revalidate(
    websocket: WebSocket,
    settings: AppSettings,
    principal: _Principal,
) -> CallRoomEntry:
    """Raise when the session, the room or the guest access is no longer valid."""
    async with websocket.state.dishka_container(scope=Scope.REQUEST) as request_container:
        user_id: UUID | None = None
        if principal.session is not None:
            validate = cast(
                ValidateActiveSession,
                await request_container.get(ValidateActiveSession),
            )
            await validate.execute(
                ValidateActiveSessionQuery(
                    user_id=principal.session.user_id,
                    session_id=principal.session.session_id,
                    device_id=principal.session.device_id,
                )
            )
            user_id = principal.session.user_id
        authorize = cast(
            AuthorizeCallRoomEntry,
            await request_container.get(AuthorizeCallRoomEntry),
        )
        entry = await authorize.execute(
            AuthorizeCallRoomEntryQuery(
                room_id=principal.entry.room_id,
                user_id=user_id,
                guest_access_credential=websocket.cookies.get(settings.call_room_guest_cookie_name),
            )
        )
    if entry.identity != principal.entry.identity:
        raise CallRoomEntryDeniedError("call room identity changed")
    return entry


async def _reconcile_access(
    websocket: WebSocket,
    settings: AppSettings,
    principal: _Principal,
    coordinator: CallRoomSessionCoordinator,
    connection_id: UUID,
    send_lock: asyncio.Lock,
) -> bool:
    """Re-read durable access; remove a revoked participant, seat a newly approved one.

    Runs right after connecting as well as periodically, so an admit or revoke that
    committed between the handshake check and `connect` is never missed.
    """
    try:
        entry = await _revalidate(websocket, settings, principal)
    except (CallRoomEntryDeniedError, SessionNotAuthenticatedError):
        await coordinator.leave(connection_id, reason=CallLeaveReason.REVOKED)
        async with send_lock:
            await websocket.send_json(event_payload(RemovedEvent(CallRemovalReason.REVOKED)))
            await websocket.close(code=REMOVED_CLOSE)
        return False
    if entry.role is CallParticipantRole.GUEST and entry.approved and entry.guest_id is not None:
        await coordinator.grant(entry.room_id, entry.guest_id)
    return True


def _participant(view: CallParticipantView) -> dict[str, JsonValue]:
    return {
        "participant_id": str(view.participant_id),
        "display_name": view.display_name,
        "role": view.role.value,
        "generation": view.generation,
        "connected": view.connected,
    }


def _waiting(view: CallWaitingView) -> dict[str, JsonValue]:
    return {
        "participant_id": str(view.participant_id),
        "guest_id": str(view.guest_id),
        "display_name": view.display_name,
        "status": view.status.value,
    }


def event_payload(event: CallRoomEvent) -> dict[str, JsonValue]:
    """Map one typed event to its versioned wire frame."""
    match event:
        case SessionStateEvent():
            return {
                "type": "session_state",
                "you": _participant(event.you),
                "status": event.status.value,
                "participants": [_participant(item) for item in event.participants],
                "waiting": [_waiting(item) for item in event.waiting],
                "max_participants": event.max_participants,
            }
        case ParticipantJoinedEvent():
            return {"type": "participant_joined", "participant": _participant(event.participant)}
        case ParticipantReconnectingEvent():
            return {
                "type": "participant_reconnecting",
                "participant_id": str(event.participant_id),
            }
        case ParticipantLeftEvent():
            return {
                "type": "participant_left",
                "participant_id": str(event.participant_id),
                "reason": event.reason.value,
            }
        case WaitingChangedEvent():
            return {
                "type": "waiting_changed",
                "waiting": [_waiting(item) for item in event.waiting],
            }
        case SignalEvent():
            return {
                "type": "signal",
                "from": str(event.from_participant_id),
                "from_generation": event.from_generation,
                "kind": event.kind.value,
                "payload": event.payload,
            }
        case RemovedEvent():
            return {"type": "removed", "reason": event.reason.value}


def parse_signal(payload: object) -> _Signal:
    """Accept only the exact client signal shape with bounded values."""
    if (
        not isinstance(payload, dict)
        or set(payload) != {"type", "to", "to_generation", "kind", "payload"}
        or payload["type"] != "signal"
    ):
        raise ValueError("invalid signal shape")
    to = payload["to"]
    generation = payload["to_generation"]
    body = payload["payload"]
    if not isinstance(to, str):
        raise ValueError("invalid signal target")
    if isinstance(generation, bool) or not isinstance(generation, int) or generation < 1:
        raise ValueError("invalid signal generation")
    if not isinstance(body, str) or not 1 <= len(body) <= MAX_SIGNAL_PAYLOAD_LENGTH:
        raise ValueError("invalid signal payload")
    return _Signal(
        to_participant_id=UUID(to),
        to_generation=generation,
        kind=CallSignalKind(payload["kind"]),
        payload=body,
    )


async def _send_events(
    websocket: WebSocket,
    connection: CallRoomConnection,
    send_lock: asyncio.Lock,
) -> None:
    while True:
        event = await connection.receive()
        async with send_lock:
            await websocket.send_json(event_payload(event))
            if isinstance(event, RemovedEvent):
                replaced = event.reason is CallRemovalReason.REPLACED
                await websocket.close(code=REPLACED_CLOSE if replaced else REMOVED_CLOSE)
                return


async def _receive_frames(
    websocket: WebSocket,
    coordinator: CallRoomSessionCoordinator,
    connection_id: UUID,
    state: _ConnectionState,
) -> None:
    while True:
        try:
            raw = await websocket.receive_text()
        except KeyError:
            # A binary frame has no text payload.
            await websocket.close(code=INVALID_PAYLOAD_CLOSE)
            return
        if len(raw) > MAX_FRAME_LENGTH:
            await websocket.close(code=INVALID_PAYLOAD_CLOSE)
            return
        try:
            payload = json.loads(raw)
        except (ValueError, RecursionError):
            await websocket.close(code=INVALID_PAYLOAD_CLOSE)
            return
        if payload == {"type": "pong"}:
            state.pong_seen_at = monotonic()
            continue
        if payload == {"type": "leave"}:
            await coordinator.leave(connection_id)
            await websocket.close(code=NORMAL_CLOSE)
            return
        try:
            signal = parse_signal(payload)
        except ValueError:
            await websocket.close(code=INVALID_PAYLOAD_CLOSE)
            return
        now = monotonic()
        if now - state.window_started_at >= SIGNAL_WINDOW_SECONDS:
            state.window_started_at = now
            state.signals_in_window = 0
        state.signals_in_window += 1
        if state.signals_in_window > MAX_SIGNALS_PER_WINDOW:
            await websocket.close(code=RATE_LIMIT_CLOSE)
            return
        await coordinator.relay(
            connection_id,
            to_participant_id=signal.to_participant_id,
            to_generation=signal.to_generation,
            kind=signal.kind,
            payload=signal.payload,
        )


async def _monitor_connection(
    websocket: WebSocket,
    settings: AppSettings,
    principal: _Principal,
    coordinator: CallRoomSessionCoordinator,
    connection_id: UUID,
    state: _ConnectionState,
    send_lock: asyncio.Lock,
) -> None:
    heartbeat_interval = settings.call_room_heartbeat_seconds
    validation_interval = settings.call_room_revalidation_seconds
    next_heartbeat = monotonic() + heartbeat_interval
    next_validation = monotonic() + validation_interval
    while True:
        await asyncio.sleep(max(0, min(next_heartbeat, next_validation) - monotonic()))
        now = monotonic()
        if now >= next_validation:
            if not await _reconcile_access(
                websocket, settings, principal, coordinator, connection_id, send_lock
            ):
                return
            next_validation = now + validation_interval
        if now >= next_heartbeat:
            if now - state.pong_seen_at >= heartbeat_interval * 2:
                await websocket.close(code=HEARTBEAT_CLOSE)
                return
            async with send_lock:
                await websocket.send_json({"type": "ping"})
            await coordinator.sweep()
            next_heartbeat = now + heartbeat_interval


@router.websocket("/rooms/{room_id}")
@inject
async def room_call_session(
    websocket: WebSocket,
    room_id: UUID,
    settings: FromDishka[AppSettings],
    hub: FromDishka[CallRoomConnectionHub],
    coordinator: FromDishka[CallRoomSessionCoordinator],
    resume: Annotated[int | None, Query(ge=1)] = None,
) -> None:
    """``resume`` is the caller's own live generation: routing data, not a credential."""
    try:
        require_allowed_origin(websocket, settings)
    except HTTPException:
        await websocket.close(code=FORBIDDEN_CLOSE)
        return
    # Denials after a valid Origin are sent after accept: a close before accept is an
    # HTTP 403 that browsers report as 1006, and the client would retry forever.
    if not settings.calls_enabled:
        await websocket.accept()
        await websocket.close(code=FORBIDDEN_CLOSE)
        return
    try:
        principal = await _authorize(websocket, settings, room_id)
    except CallRoomEntryDeniedError:
        await websocket.accept()
        await websocket.close(code=UNAUTHORIZED_CLOSE)
        return

    await websocket.accept()
    connection_id = uuid4()
    connection = await hub.register(connection_id)
    try:
        await coordinator.connect(principal.entry, connection_id, resume_generation=resume)
        now = monotonic()
        state = _ConnectionState(pong_seen_at=now, window_started_at=now)
        send_lock = asyncio.Lock()
        if not await _reconcile_access(
            websocket, settings, principal, coordinator, connection_id, send_lock
        ):
            return
        tasks = {
            asyncio.create_task(_send_events(websocket, connection, send_lock)),
            asyncio.create_task(_receive_frames(websocket, coordinator, connection_id, state)),
            asyncio.create_task(
                _monitor_connection(
                    websocket,
                    settings,
                    principal,
                    coordinator,
                    connection_id,
                    state,
                    send_lock,
                )
            ),
        }
        _, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for task in pending:
            task.cancel()
        for task in tasks:
            with suppress(
                asyncio.CancelledError,
                WebSocketDisconnect,
                CallRoomConnectionClosedError,
                RuntimeError,
            ):
                await task
        with suppress(RuntimeError):
            await websocket.close(code=NORMAL_CLOSE)
    finally:
        await coordinator.disconnect(connection_id)
        await hub.unregister(connection_id)
