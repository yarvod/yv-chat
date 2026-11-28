"""Bounded in-process state machine for authorized one-to-one call signaling."""

import asyncio
import logging
from collections.abc import Sequence
from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from enum import StrEnum
from uuid import UUID, uuid4

from messenger.application.conversations.authorization import (
    require_active_actor,
    require_active_membership,
)
from messenger.application.errors import CallStateConflictError
from messenger.application.ports.clock import Clock
from messenger.application.ports.messages import MessagingUnitOfWorkFactory
from messenger.application.ports.push import PushEventType, PushNotification, PushNotifier
from messenger.application.ports.realtime import CallSignalNotifier
from messenger.application.push.publish import publish_push_best_effort
from messenger.domain.entities import ConversationType

logger = logging.getLogger(__name__)

# Reasons sent back to the signaling device instead of closing its socket.
# Existing clients treat ``reason`` as an opaque non-empty string.
REASON_NOT_ACTIVE = "not_active"
REASON_BUSY = "busy"
REASON_CONFLICT = "conflict"
REASON_REPLACED = "replaced"
REASON_CONNECTION_LOST = "connection_lost"
REASON_TIMEOUT = "timeout"
REASON_EXPIRED = "expired"


class CallSignalType(StrEnum):
    OFFER = "call_offer"
    ANSWER = "call_answer"
    ICE_CANDIDATE = "ice_candidate"
    REJECTED = "call_rejected"
    ENDED = "call_ended"


@dataclass(frozen=True, slots=True)
class CallSignalCommand:
    signal_type: CallSignalType
    actor_user_id: UUID
    actor_device_id: UUID
    conversation_id: UUID
    call_id: UUID
    sdp: str | None = None
    candidate: str | None = None
    reason: str | None = None
    identity_signature: str | None = None


@dataclass(frozen=True, slots=True)
class CallSignalNotification:
    user_id: UUID
    event_id: UUID
    signal_type: CallSignalType
    conversation_id: UUID
    call_id: UUID
    actor_user_id: UUID
    actor_device_id: UUID
    target_device_id: UUID | None = None
    excluded_device_id: UUID | None = None
    sdp: str | None = None
    candidate: str | None = None
    reason: str | None = None
    identity_signature: str | None = None


@dataclass(frozen=True, slots=True)
class ActiveCall:
    call_id: UUID
    conversation_id: UUID
    caller_user_id: UUID
    caller_device_id: UUID
    callee_user_id: UUID
    callee_device_id: UUID | None
    offer_sdp: str
    offer_identity_signature: str
    answer_sdp: str | None
    answer_identity_signature: str | None
    caller_candidates: tuple[str, ...]
    callee_candidates: tuple[str, ...]
    expires_at: datetime


Notifications = tuple[CallSignalNotification, ...]


class VoiceCallCoordinator:
    """Keep only short-lived signaling state; audio always stays in WebRTC.

    Call-state conflicts never close the signaling socket. The sending device
    receives an existing ``call_ended``/``call_rejected`` frame with a reason, and
    harmless stray signals (late ICE, a second device's duplicate) are dropped.
    Only authorization failures raise.
    """

    def __init__(
        self,
        *,
        unit_of_work: MessagingUnitOfWorkFactory,
        clock: Clock,
        realtime_notifier: CallSignalNotifier,
        push_notifier: PushNotifier,
        ringing_timeout: timedelta = timedelta(seconds=60),
        active_timeout: timedelta = timedelta(hours=8),
        maximum_candidates_per_side: int = 64,
        ringing_disconnect_grace: timedelta = timedelta(seconds=20),
        active_disconnect_grace: timedelta = timedelta(seconds=45),
        snapshot_minimum_ring: timedelta = timedelta(seconds=10),
    ) -> None:
        if ringing_disconnect_grace <= timedelta(0) or active_disconnect_grace <= timedelta(0):
            raise ValueError("call disconnect grace must be positive")
        self._unit_of_work = unit_of_work
        self._clock = clock
        self._realtime_notifier = realtime_notifier
        self._push_notifier = push_notifier
        self._ringing_timeout = ringing_timeout
        self._active_timeout = active_timeout
        self._maximum_candidates = maximum_candidates_per_side
        self._ringing_disconnect_grace = ringing_disconnect_grace
        self._active_disconnect_grace = active_disconnect_grace
        self._snapshot_minimum_ring = snapshot_minimum_ring
        self._calls: dict[UUID, ActiveCall] = {}
        self._conversation_calls: dict[UUID, UUID] = {}
        # Live signaling sockets per device and, for call participants only, the
        # moment their last socket closed. Both stay bounded by active calls.
        self._device_sockets: dict[UUID, int] = {}
        self._device_disconnected_at: dict[UUID, datetime] = {}
        self._lock = asyncio.Lock()

    async def execute(self, command: CallSignalCommand) -> None:
        participants = await self._authorize(command)
        notifications, push = await self._transition(command, participants)
        await self._publish(notifications)
        if push is not None:
            await publish_push_best_effort(self._push_notifier, (push,))

    async def snapshot(
        self,
        *,
        user_id: UUID,
        device_id: UUID,
    ) -> Notifications:
        now = self._clock.now()
        async with self._lock:
            purged = self._purge(now)
            calls = tuple(self._calls.values())
        await self._publish(purged)
        result: list[CallSignalNotification] = []
        for call in calls:
            if user_id == call.callee_user_id and call.callee_device_id in {None, device_id}:
                if (
                    call.callee_device_id is None
                    and call.expires_at - now < self._snapshot_minimum_ring
                ):
                    # Too little ring time remains to answer before the server
                    # forgets the call; replaying it would strand the callee.
                    continue
                result.append(
                    self._notification(
                        user_id=user_id,
                        signal_type=CallSignalType.OFFER,
                        call=call,
                        actor_user_id=call.caller_user_id,
                        actor_device_id=call.caller_device_id,
                        target_device_id=device_id,
                        sdp=call.offer_sdp,
                        identity_signature=call.offer_identity_signature,
                    )
                )
                for candidate in call.caller_candidates:
                    result.append(
                        self._notification(
                            user_id=user_id,
                            signal_type=CallSignalType.ICE_CANDIDATE,
                            call=call,
                            actor_user_id=call.caller_user_id,
                            actor_device_id=call.caller_device_id,
                            target_device_id=device_id,
                            candidate=candidate,
                        )
                    )
            elif (
                user_id == call.caller_user_id
                and device_id == call.caller_device_id
                and call.answer_sdp is not None
                and call.callee_device_id is not None
            ):
                result.append(
                    self._notification(
                        user_id=user_id,
                        signal_type=CallSignalType.ANSWER,
                        call=call,
                        actor_user_id=call.callee_user_id,
                        actor_device_id=call.callee_device_id,
                        target_device_id=device_id,
                        sdp=call.answer_sdp,
                        identity_signature=call.answer_identity_signature,
                    )
                )
                for candidate in call.callee_candidates:
                    result.append(
                        self._notification(
                            user_id=user_id,
                            signal_type=CallSignalType.ICE_CANDIDATE,
                            call=call,
                            actor_user_id=call.callee_user_id,
                            actor_device_id=call.callee_device_id,
                            target_device_id=device_id,
                            candidate=candidate,
                        )
                    )
        return tuple(result)

    async def device_connected(self, *, device_id: UUID) -> None:
        """Record one more live signaling socket of an authenticated device."""
        async with self._lock:
            self._device_sockets[device_id] = self._device_sockets.get(device_id, 0) + 1
            self._device_disconnected_at.pop(device_id, None)

    async def device_disconnected(self, *, device_id: UUID) -> None:
        """Record a closed socket; a participant without sockets starts its grace."""
        now = self._clock.now()
        async with self._lock:
            remaining = self._device_sockets.get(device_id, 0) - 1
            if remaining > 0:
                self._device_sockets[device_id] = remaining
                return
            self._device_sockets.pop(device_id, None)
            if any(device_id in self._participant_devices(call) for call in self._calls.values()):
                self._device_disconnected_at[device_id] = now

    async def sweep(self) -> None:
        """End expired or abandoned calls and tell the remaining participants."""
        now = self._clock.now()
        async with self._lock:
            purged = self._purge(now)
        await self._publish(purged)

    async def _publish(self, notifications: Notifications) -> None:
        if not notifications:
            return
        try:
            await self._realtime_notifier.publish(notifications)
        except Exception:
            logger.warning(
                "call signaling dispatch failed",
                extra={"notification_count": len(notifications)},
            )

    async def _authorize(self, command: CallSignalCommand) -> tuple[UUID, UUID]:
        async with self._unit_of_work() as unit_of_work:
            await require_active_actor(unit_of_work.users, command.actor_user_id)
            device = await unit_of_work.devices.get_owned_by_id(
                user_id=command.actor_user_id,
                device_id=command.actor_device_id,
            )
            if device is None or device.revoked_at is not None:
                raise CallStateConflictError("active owned call device required")
            conversation, _ = require_active_membership(
                await unit_of_work.conversations.get_by_id(command.conversation_id),
                command.actor_user_id,
            )
            if conversation.conversation_type is not ConversationType.DIRECT:
                raise CallStateConflictError("voice calls are limited to direct conversations")
            participants = tuple(
                sorted(
                    (member.user_id for member in conversation.members if member.is_active),
                    key=lambda value: value.int,
                )
            )
            if len(participants) != 2 or command.actor_user_id not in participants:
                raise CallStateConflictError("direct call participants are unavailable")
            return participants[0], participants[1]

    async def _transition(
        self,
        command: CallSignalCommand,
        participants: tuple[UUID, UUID],
    ) -> tuple[Notifications, PushNotification | None]:
        now = self._clock.now()
        other_user_id = (
            participants[1] if participants[0] == command.actor_user_id else participants[0]
        )
        async with self._lock:
            purged = self._purge(now)
            if command.signal_type is CallSignalType.OFFER:
                offered, push = self._offer(command, other_user_id, now)
                return (*purged, *offered), push
            call = self._calls.get(command.call_id)
            if call is None or call.conversation_id != command.conversation_id:
                if command.signal_type in {CallSignalType.ANSWER, CallSignalType.ICE_CANDIDATE}:
                    # The device still believes in a call the server no longer has.
                    return (
                        *purged,
                        self._reply(command, CallSignalType.ENDED, REASON_NOT_ACTIVE),
                    ), (None)
                # Ending/rejecting a call that is already gone needs no answer.
                return purged, None
            if command.actor_user_id not in {call.caller_user_id, call.callee_user_id}:
                raise CallStateConflictError("call participant mismatch")
            if command.signal_type is CallSignalType.ANSWER:
                return (*purged, *self._answer(call, command)), None
            if command.signal_type is CallSignalType.ICE_CANDIDATE:
                return (*purged, *self._candidate(call, command)), None
            if command.signal_type is CallSignalType.REJECTED:
                return (*purged, *self._finish(call, command, CallSignalType.REJECTED)), None
            if command.signal_type is CallSignalType.ENDED:
                return (*purged, *self._finish(call, command, CallSignalType.ENDED)), None
            raise CallStateConflictError("unsupported call transition")

    def _offer(
        self,
        command: CallSignalCommand,
        callee_user_id: UUID,
        now: datetime,
    ) -> tuple[Notifications, PushNotification | None]:
        if command.sdp is None or command.identity_signature is None:
            raise CallStateConflictError("call offer requires authenticated SDP")
        duplicate = self._calls.get(command.call_id)
        if duplicate is not None:
            if (
                duplicate.caller_device_id == command.actor_device_id
                and duplicate.conversation_id == command.conversation_id
            ):
                # Exact retry of an offer that is already ringing.
                return (), None
            return (self._reply(command, CallSignalType.REJECTED, REASON_CONFLICT),), None
        notifications: list[CallSignalNotification] = []
        active_call_id = self._conversation_calls.get(command.conversation_id)
        active = self._calls.get(active_call_id) if active_call_id is not None else None
        if active is not None:
            if active.caller_device_id != command.actor_device_id:
                # Glare, an answered call or another device of the caller: the
                # existing call keeps the conversation.
                return (self._reply(command, CallSignalType.REJECTED, REASON_BUSY),), None
            # The caller device moved on without a delivered hangup. A new offer
            # from that same device replaces its abandoned call.
            self._remove(active)
            notifications.append(
                self._notification(
                    user_id=active.callee_user_id,
                    signal_type=CallSignalType.ENDED,
                    call=active,
                    actor_user_id=active.caller_user_id,
                    actor_device_id=active.caller_device_id,
                    target_device_id=active.callee_device_id,
                    reason=REASON_REPLACED,
                )
            )
        call = ActiveCall(
            call_id=command.call_id,
            conversation_id=command.conversation_id,
            caller_user_id=command.actor_user_id,
            caller_device_id=command.actor_device_id,
            callee_user_id=callee_user_id,
            callee_device_id=None,
            offer_sdp=command.sdp,
            offer_identity_signature=command.identity_signature,
            answer_sdp=None,
            answer_identity_signature=None,
            caller_candidates=(),
            callee_candidates=(),
            expires_at=now + self._ringing_timeout,
        )
        self._calls[call.call_id] = call
        self._conversation_calls[call.conversation_id] = call.call_id
        notification = self._notification(
            user_id=callee_user_id,
            signal_type=CallSignalType.OFFER,
            call=call,
            actor_user_id=command.actor_user_id,
            actor_device_id=command.actor_device_id,
            sdp=command.sdp,
            identity_signature=command.identity_signature,
        )
        notifications.append(notification)
        return tuple(notifications), PushNotification(
            user_id=callee_user_id,
            event_id=notification.event_id,
            event_type=PushEventType.INCOMING_CALL,
            conversation_id=call.conversation_id,
            message_id=None,
            call_id=call.call_id,
        )

    def _answer(
        self,
        call: ActiveCall,
        command: CallSignalCommand,
    ) -> Notifications:
        if (
            command.actor_user_id != call.callee_user_id
            or command.sdp is None
            or command.identity_signature is None
        ):
            # Only the callee answers; a stray caller-side answer cannot change
            # the call and is dropped while the call continues.
            return ()
        if call.callee_device_id is not None and call.callee_device_id != command.actor_device_id:
            selected_device_id = call.callee_device_id
            return (
                self._notification(
                    user_id=call.callee_user_id,
                    signal_type=CallSignalType.ENDED,
                    call=call,
                    actor_user_id=call.callee_user_id,
                    actor_device_id=selected_device_id,
                    target_device_id=command.actor_device_id,
                    reason="answered_elsewhere",
                ),
            )
        updated = replace(
            call,
            callee_device_id=command.actor_device_id,
            answer_sdp=command.sdp,
            answer_identity_signature=command.identity_signature,
            expires_at=self._clock.now() + self._active_timeout,
        )
        self._calls[call.call_id] = updated
        return (
            self._notification(
                user_id=call.caller_user_id,
                signal_type=CallSignalType.ANSWER,
                call=updated,
                actor_user_id=command.actor_user_id,
                actor_device_id=command.actor_device_id,
                target_device_id=call.caller_device_id,
                sdp=command.sdp,
                identity_signature=command.identity_signature,
            ),
            self._notification(
                user_id=call.callee_user_id,
                signal_type=CallSignalType.ENDED,
                call=updated,
                actor_user_id=command.actor_user_id,
                actor_device_id=command.actor_device_id,
                excluded_device_id=command.actor_device_id,
                reason="answered_elsewhere",
            ),
        )

    def _candidate(
        self,
        call: ActiveCall,
        command: CallSignalCommand,
    ) -> Notifications:
        if command.candidate is None:
            return ()
        if command.actor_user_id == call.caller_user_id:
            if (
                command.actor_device_id != call.caller_device_id
                or len(call.caller_candidates) >= self._maximum_candidates
            ):
                # Another device of the caller is not in this call, and extra
                # candidates beyond the bound are redundant; neither ends it.
                return ()
            updated = replace(call, caller_candidates=(*call.caller_candidates, command.candidate))
            target_user_id = call.callee_user_id
            target_device_id = call.callee_device_id
        else:
            if (
                call.callee_device_id != command.actor_device_id
                or call.answer_sdp is None
                or len(call.callee_candidates) >= self._maximum_candidates
            ):
                # Callee ICE is only relayed from the device bound by the
                # authenticated answer; stray candidates are dropped.
                return ()
            updated = replace(call, callee_candidates=(*call.callee_candidates, command.candidate))
            target_user_id = call.caller_user_id
            target_device_id = call.caller_device_id
        self._calls[call.call_id] = updated
        return (
            self._notification(
                user_id=target_user_id,
                signal_type=CallSignalType.ICE_CANDIDATE,
                call=updated,
                actor_user_id=command.actor_user_id,
                actor_device_id=command.actor_device_id,
                target_device_id=target_device_id,
                candidate=command.candidate,
            ),
        )

    def _finish(
        self,
        call: ActiveCall,
        command: CallSignalCommand,
        signal_type: CallSignalType,
    ) -> Notifications:
        if command.actor_user_id == call.caller_user_id:
            if command.actor_device_id != call.caller_device_id:
                # Another device of the caller cannot end this device's call.
                return ()
            target_user_id = call.callee_user_id
            target_device_id = call.callee_device_id
        else:
            if signal_type is CallSignalType.REJECTED and command.reason == REASON_BUSY:
                return ()
            if call.callee_device_id not in {None, command.actor_device_id}:
                # A callee device that lost the answer race already got
                # answered_elsewhere; its late hangup must not end the call.
                return ()
            target_user_id = call.caller_user_id
            target_device_id = call.caller_device_id
        self._remove(call)
        notifications = [
            self._notification(
                user_id=target_user_id,
                signal_type=signal_type,
                call=call,
                actor_user_id=command.actor_user_id,
                actor_device_id=command.actor_device_id,
                target_device_id=target_device_id,
                reason=command.reason
                or ("rejected" if signal_type is CallSignalType.REJECTED else "ended"),
            ),
        ]
        if command.actor_user_id == call.callee_user_id and call.callee_device_id is None:
            notifications.append(
                self._notification(
                    user_id=call.callee_user_id,
                    signal_type=CallSignalType.ENDED,
                    call=call,
                    actor_user_id=command.actor_user_id,
                    actor_device_id=command.actor_device_id,
                    excluded_device_id=command.actor_device_id,
                    reason="declined_elsewhere",
                )
            )
        return tuple(notifications)

    def _reply(
        self,
        command: CallSignalCommand,
        signal_type: CallSignalType,
        reason: str,
    ) -> CallSignalNotification:
        """Address an outcome only to the device that sent the signal."""
        return CallSignalNotification(
            user_id=command.actor_user_id,
            event_id=uuid4(),
            signal_type=signal_type,
            conversation_id=command.conversation_id,
            call_id=command.call_id,
            actor_user_id=command.actor_user_id,
            actor_device_id=command.actor_device_id,
            target_device_id=command.actor_device_id,
            reason=reason,
        )

    def _notification(
        self,
        *,
        user_id: UUID,
        signal_type: CallSignalType,
        call: ActiveCall,
        actor_user_id: UUID,
        actor_device_id: UUID,
        target_device_id: UUID | None = None,
        excluded_device_id: UUID | None = None,
        sdp: str | None = None,
        candidate: str | None = None,
        reason: str | None = None,
        identity_signature: str | None = None,
    ) -> CallSignalNotification:
        return CallSignalNotification(
            user_id=user_id,
            event_id=uuid4(),
            signal_type=signal_type,
            conversation_id=call.conversation_id,
            call_id=call.call_id,
            actor_user_id=actor_user_id,
            actor_device_id=actor_device_id,
            target_device_id=target_device_id,
            excluded_device_id=excluded_device_id,
            sdp=sdp,
            candidate=candidate,
            reason=reason,
            identity_signature=identity_signature,
        )

    def _purge(self, now: datetime) -> Notifications:
        notifications: list[CallSignalNotification] = []
        for call in tuple(self._calls.values()):
            if call.expires_at <= now:
                self._remove(call)
                notifications.extend(self._expiry_notifications(call))
                continue
            lost = self._lost_devices(call, now)
            if lost:
                self._remove(call)
                notifications.extend(self._connection_lost_notifications(call, lost))
        horizon = max(self._ringing_disconnect_grace, self._active_disconnect_grace)
        for device_id, disconnected_at in tuple(self._device_disconnected_at.items()):
            if now - disconnected_at > horizon or not any(
                device_id in self._participant_devices(call) for call in self._calls.values()
            ):
                self._device_disconnected_at.pop(device_id, None)
        return tuple(notifications)

    def _lost_devices(self, call: ActiveCall, now: datetime) -> set[UUID]:
        grace = (
            self._ringing_disconnect_grace
            if call.callee_device_id is None
            else self._active_disconnect_grace
        )
        lost: set[UUID] = set()
        for device_id in self._participant_devices(call):
            if self._device_sockets.get(device_id, 0) > 0:
                continue
            disconnected_at = self._device_disconnected_at.get(device_id)
            if disconnected_at is not None and now - disconnected_at >= grace:
                lost.add(device_id)
        return lost

    @staticmethod
    def _participant_devices(call: ActiveCall) -> Sequence[UUID]:
        if call.callee_device_id is None:
            return (call.caller_device_id,)
        return (call.caller_device_id, call.callee_device_id)

    def _connection_lost_notifications(
        self,
        call: ActiveCall,
        lost: set[UUID],
    ) -> Notifications:
        notifications: list[CallSignalNotification] = []
        if call.caller_device_id in lost:
            notifications.append(
                self._notification(
                    user_id=call.callee_user_id,
                    signal_type=CallSignalType.ENDED,
                    call=call,
                    actor_user_id=call.caller_user_id,
                    actor_device_id=call.caller_device_id,
                    target_device_id=call.callee_device_id,
                    reason=REASON_CONNECTION_LOST,
                )
            )
        if call.callee_device_id is not None and call.callee_device_id in lost:
            notifications.append(
                self._notification(
                    user_id=call.caller_user_id,
                    signal_type=CallSignalType.ENDED,
                    call=call,
                    actor_user_id=call.callee_user_id,
                    actor_device_id=call.callee_device_id,
                    target_device_id=call.caller_device_id,
                    reason=REASON_CONNECTION_LOST,
                )
            )
        return tuple(notifications)

    def _expiry_notifications(self, call: ActiveCall) -> Notifications:
        reason = REASON_TIMEOUT if call.callee_device_id is None else REASON_EXPIRED
        callee_actor = call.callee_device_id or call.caller_device_id
        return (
            self._notification(
                user_id=call.callee_user_id,
                signal_type=CallSignalType.ENDED,
                call=call,
                actor_user_id=call.caller_user_id,
                actor_device_id=call.caller_device_id,
                target_device_id=call.callee_device_id,
                reason=reason,
            ),
            self._notification(
                user_id=call.caller_user_id,
                signal_type=CallSignalType.ENDED,
                call=call,
                actor_user_id=(
                    call.callee_user_id
                    if call.callee_device_id is not None
                    else call.caller_user_id
                ),
                actor_device_id=callee_actor,
                target_device_id=call.caller_device_id,
                reason=reason,
            ),
        )

    def _remove(self, call: ActiveCall) -> None:
        self._calls.pop(call.call_id, None)
        if self._conversation_calls.get(call.conversation_id) == call.call_id:
            self._conversation_calls.pop(call.conversation_id, None)
