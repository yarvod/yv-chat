"""WebSocket handshake security tests."""

import base64
from datetime import timedelta
from typing import cast
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.testclient import WebSocketTestSession
from starlette.websockets import WebSocketDisconnect

from messenger.application.sessions.authenticate import AuthenticateSessionResult
from messenger.domain.entities import Conversation, User
from messenger.presentation.http.realtime import _parse_call_signal
from tests.application.fakes import IdentityState
from tests.test_auth_http import NOW, PASSWORD, MutableClock, build_test_application


def login(client: TestClient) -> None:
    login_as(client, "alice")


def login_as(client: TestClient, username: str) -> None:
    response = client.post(
        "/api/v1/auth/login",
        headers={"Origin": "https://test"},
        json={
            "username": username,
            "password": PASSWORD,
            "device_name": "Browser",
        },
    )
    assert response.status_code == 200


def authenticated_headers(client: TestClient, origin: str = "https://test") -> dict[str, str]:
    credential = client.cookies["__Host-yv_session"]
    return {
        "Origin": origin,
        "Cookie": f"__Host-yv_session={credential}",
    }


def receive_type(websocket: WebSocketTestSession, expected: str) -> dict[str, object]:
    for _ in range(8):
        payload = websocket.receive_json()
        if payload.get("type") == "ping":
            websocket.send_json({"type": "pong"})
            continue
        if payload.get("type") == expected:
            return cast(dict[str, object], payload)
    raise AssertionError(f"did not receive {expected}")


def test_call_parser_rejects_v1_and_missing_or_malformed_identity_binding() -> None:
    principal = AuthenticateSessionResult(
        user_id=uuid4(),
        session_id=uuid4(),
        device_id=uuid4(),
        rotated_session_credential=None,
        absolute_expires_at=NOW + timedelta(days=1),
    )
    base: dict[object, object] = {
        "type": "call_offer",
        "conversation_id": str(uuid4()),
        "call_id": str(uuid4()),
        "sdp": "v=0\r\n",
        "identity_signature": "a" * 128,
    }
    with pytest.raises(ValueError, match="shape"):
        _parse_call_signal({**base, "version": 1}, principal)
    with pytest.raises(ValueError, match="required"):
        _parse_call_signal({**base, "version": 2, "identity_signature": None}, principal)
    with pytest.raises(ValueError, match="identity signature"):
        _parse_call_signal({**base, "version": 2, "identity_signature": "A" * 128}, principal)


def test_realtime_requires_exact_origin_and_cookie() -> None:
    application, _, _ = build_test_application()
    with TestClient(application, base_url="https://test") as anonymous:
        with (
            pytest.raises(WebSocketDisconnect) as missing_cookie,
            anonymous.websocket_connect(
                "/api/v1/realtime",
                headers={"Origin": "https://test"},
            ),
        ):
            pass
        assert missing_cookie.value.code == 4401

    application, _, _ = build_test_application()
    with TestClient(application, base_url="https://test") as client:
        login(client)
        credential = client.cookies["__Host-yv_session"]
        with (
            pytest.raises(WebSocketDisconnect) as missing_origin,
            client.websocket_connect(
                "/api/v1/realtime",
                headers={"Cookie": f"__Host-yv_session={credential}"},
            ),
        ):
            pass
        assert missing_origin.value.code == 4403
        with (
            pytest.raises(WebSocketDisconnect) as wrong_origin,
            client.websocket_connect(
                "/api/v1/realtime",
                headers=authenticated_headers(client, "https://evil.example"),
            ),
        ):
            pass
        assert wrong_origin.value.code == 4403


def test_call_ice_config_requires_session_and_declares_standard_encryption() -> None:
    application, _, _ = build_test_application()
    with TestClient(application, base_url="https://test") as client:
        assert client.get("/api/v1/calls/config").status_code == 401
        login(client)
        response = client.get("/api/v1/calls/config")
        assert response.status_code == 200
        assert response.json() == {
            "enabled": True,
            "media_encryption": "DTLS-SRTP",
            "ice_servers": [],
        }


def test_realtime_hello_and_pong_do_not_expose_or_touch_credentials() -> None:
    application, state, _ = build_test_application()
    with TestClient(application, base_url="https://test") as client:
        login(client)
        session = next(iter(state.sessions.values()))
        device = state.devices[session.device_id]
        with client.websocket_connect(
            "/api/v1/realtime",
            headers=authenticated_headers(client),
        ) as websocket:
            assert websocket.receive_json() == {"type": "hello"}
            websocket.send_json({"type": "pong"})
        assert state.sessions[session.id].last_seen_at == session.last_seen_at
        assert state.devices[device.id].last_seen_at == device.last_seen_at

        with client.websocket_connect(
            "/api/v1/realtime",
            headers=authenticated_headers(client),
        ) as websocket:
            assert websocket.receive_json() == {"type": "hello"}
            websocket.send_json({"type": "unexpected", "credential": "ignored"})
            with pytest.raises(WebSocketDisconnect) as malformed:
                websocket.receive_json()
            assert malformed.value.code == 4400

        with client.websocket_connect(
            "/api/v1/realtime",
            headers=authenticated_headers(client),
        ) as websocket:
            assert websocket.receive_json() == {"type": "hello"}
            websocket.send_text("{malformed-json")
            with pytest.raises(WebSocketDisconnect) as malformed_json:
                websocket.receive_json()
            assert malformed_json.value.code == 4400


def test_committed_message_emits_only_an_opaque_wakeup_hint() -> None:
    application, state, clock = build_test_application()
    alice = next(iter(state.users.values()))
    bob = User.create(username="bob", display_name="Bob", now=clock.instant)
    conversation = Conversation.create_group(
        created_by=alice.id,
        title="Realtime group",
        now=clock.instant,
    ).add_member(bob.id, clock.instant)
    state.users[bob.id] = bob
    state.conversations[conversation.id] = conversation

    with TestClient(application, base_url="https://test") as client:
        login(client)
        with client.websocket_connect(
            "/api/v1/realtime",
            headers=authenticated_headers(client),
        ) as websocket:
            assert websocket.receive_json() == {"type": "hello"}
            csrf = client.cookies["__Host-yv_csrf"]
            response = client.post(
                f"/api/v1/conversations/{conversation.id}/messages",
                headers={"Origin": "https://test", "X-CSRF-Token": csrf},
                json={
                    "client_message_id": str(uuid4()),
                    "protocol_version": 1,
                    "ciphertext_base64": base64.b64encode(b"opaque").decode(),
                },
            )
            assert response.status_code == 201
            notification = websocket.receive_json()

    assert set(notification) == {"type", "event_id", "conversation_id", "message_id"}
    assert notification["type"] == "new_message"
    assert UUID(notification["event_id"])
    assert notification["conversation_id"] == str(conversation.id)
    assert notification["message_id"] == response.json()["message_id"]
    assert "ciphertext" not in notification


def test_typing_is_authorized_ephemeral_and_not_written_to_sync() -> None:
    application, state, clock = build_test_application()
    alice = next(iter(state.users.values()))
    bob = User.create(username="bob", display_name="Bob", now=clock.instant)
    charlie = User.create(username="charlie", display_name="Charlie", now=clock.instant)
    for user in (bob, charlie):
        state.users[user.id] = user
        state.password_hashes[user.id] = "$argon2id$fake-hash"
    conversation = Conversation.create_direct(
        created_by=alice.id,
        other_user_id=bob.id,
        now=clock.instant,
    )
    state.conversations[conversation.id] = conversation

    with (
        TestClient(application, base_url="https://test") as alice_client,
        TestClient(application, base_url="https://test") as bob_client,
        TestClient(application, base_url="https://test") as charlie_client,
    ):
        login_as(alice_client, "alice")
        login_as(bob_client, "bob")
        login_as(charlie_client, "charlie")
        with (
            bob_client.websocket_connect(
                "/api/v1/realtime",
                headers=authenticated_headers(bob_client),
            ) as bob_socket,
            alice_client.websocket_connect(
                "/api/v1/realtime",
                headers=authenticated_headers(alice_client),
            ) as alice_socket,
        ):
            assert bob_socket.receive_json() == {"type": "hello"}
            assert alice_socket.receive_json() == {"type": "hello"}
            alice_online = bob_socket.receive_json()
            assert alice_online["type"] == "presence"
            assert alice_online["actor_user_id"] == str(alice.id)
            assert alice_online["online"] is True
            bob_snapshot = alice_socket.receive_json()
            assert bob_snapshot["type"] == "presence"
            assert bob_snapshot["actor_user_id"] == str(bob.id)
            assert bob_snapshot["online"] is True
            alice_socket.send_json(
                {
                    "type": "typing",
                    "conversation_id": str(conversation.id),
                    "active": True,
                }
            )
            started = receive_type(bob_socket, "typing")
            assert set(started) == {
                "type",
                "event_id",
                "conversation_id",
                "message_id",
                "actor_user_id",
                "active",
                "expires_at",
            }
            assert started["type"] == "typing"
            assert started["actor_user_id"] == str(alice.id)
            assert started["active"] is True
            assert started["expires_at"] == (NOW + timedelta(seconds=5)).isoformat()
            alice_socket.send_json(
                {
                    "type": "typing",
                    "conversation_id": str(conversation.id),
                    "active": False,
                }
            )
            stopped = receive_type(bob_socket, "typing")
            assert stopped["active"] is False
            assert stopped["expires_at"] == NOW.isoformat()

        sync = bob_client.get("/api/v1/sync?after=0&limit=10")
        assert sync.status_code == 200
        assert sync.json()["events"] == []

        with charlie_client.websocket_connect(
            "/api/v1/realtime",
            headers=authenticated_headers(charlie_client),
        ) as foreign_socket:
            assert foreign_socket.receive_json() == {"type": "hello"}
            foreign_socket.send_json(
                {
                    "type": "typing",
                    "conversation_id": str(conversation.id),
                    "active": True,
                }
            )
            with pytest.raises(WebSocketDisconnect) as forbidden:
                foreign_socket.receive_json()
            assert forbidden.value.code == 4403


def test_new_conversation_refreshes_presence_for_already_connected_users() -> None:
    application, state, clock = build_test_application()
    alice = next(user for user in state.users.values() if user.username == "alice")
    bob = User.create(username="bob", display_name="Bob", now=clock.instant)
    state.users[bob.id] = bob
    state.password_hashes[bob.id] = "$argon2id$fake-hash"

    with (
        TestClient(application, base_url="https://test") as alice_client,
        TestClient(application, base_url="https://test") as bob_client,
    ):
        login_as(alice_client, "alice")
        login_as(bob_client, "bob")
        with (
            alice_client.websocket_connect(
                "/api/v1/realtime",
                headers=authenticated_headers(alice_client),
            ) as alice_socket,
            bob_client.websocket_connect(
                "/api/v1/realtime",
                headers=authenticated_headers(bob_client),
            ) as bob_socket,
        ):
            assert alice_socket.receive_json() == {"type": "hello"}
            assert bob_socket.receive_json() == {"type": "hello"}
            csrf = alice_client.cookies["__Host-yv_csrf"]
            created = alice_client.post(
                "/api/v1/conversations/direct",
                headers={"Origin": "https://test", "X-CSRF-Token": csrf},
                json={"other_user_id": str(bob.id)},
            )
            assert created.status_code == 201
            conversation_id = created.json()["conversation_id"]

            for socket, online_user_id in (
                (alice_socket, bob.id),
                (bob_socket, alice.id),
            ):
                durable = socket.receive_json()
                assert durable["type"] == "conversation_updated"
                assert durable["conversation_id"] == conversation_id
                presence = socket.receive_json()
                assert presence["type"] == "presence"
                assert presence["conversation_id"] == conversation_id
                assert presence["actor_user_id"] == str(online_user_id)
                assert presence["online"] is True


def test_one_device_disconnect_does_not_mark_multi_device_user_offline() -> None:
    application, state, clock = build_test_application()
    alice = next(user for user in state.users.values() if user.username == "alice")
    bob = User.create(username="bob", display_name="Bob", now=clock.instant)
    state.users[bob.id] = bob
    state.password_hashes[bob.id] = "$argon2id$fake-hash"
    conversation = Conversation.create_direct(
        created_by=alice.id,
        other_user_id=bob.id,
        now=clock.instant,
    )
    state.conversations[conversation.id] = conversation

    with (
        TestClient(application, base_url="https://test") as alice_first_client,
        TestClient(application, base_url="https://test") as alice_second_client,
        TestClient(application, base_url="https://test") as bob_client,
    ):
        login_as(alice_first_client, "alice")
        login_as(alice_second_client, "alice")
        login_as(bob_client, "bob")
        with (
            bob_client.websocket_connect(
                "/api/v1/realtime",
                headers=authenticated_headers(bob_client),
            ) as bob_socket,
            alice_first_client.websocket_connect(
                "/api/v1/realtime",
                headers=authenticated_headers(alice_first_client),
            ) as alice_first_socket,
            alice_second_client.websocket_connect(
                "/api/v1/realtime",
                headers=authenticated_headers(alice_second_client),
            ) as alice_second_socket,
        ):
            assert bob_socket.receive_json() == {"type": "hello"}
            assert alice_first_socket.receive_json() == {"type": "hello"}
            assert bob_socket.receive_json()["online"] is True
            assert alice_first_socket.receive_json()["actor_user_id"] == str(bob.id)
            assert alice_second_socket.receive_json() == {"type": "hello"}
            assert alice_second_socket.receive_json()["actor_user_id"] == str(bob.id)

            alice_first_socket.close()
            for active in (True, False):
                alice_second_socket.send_json(
                    {
                        "type": "typing",
                        "conversation_id": str(conversation.id),
                        "active": active,
                    }
                )
                next_frame = receive_type(bob_socket, "typing")
                assert next_frame["active"] is active


def test_typing_frame_rejects_client_claimed_actor_or_expiry() -> None:
    application, _, _ = build_test_application()
    with TestClient(application, base_url="https://test") as client:
        login(client)
        with client.websocket_connect(
            "/api/v1/realtime",
            headers=authenticated_headers(client),
        ) as websocket:
            assert websocket.receive_json() == {"type": "hello"}
            websocket.send_json(
                {
                    "type": "typing",
                    "conversation_id": str(uuid4()),
                    "active": True,
                    "actor_user_id": str(uuid4()),
                }
            )
            with pytest.raises(WebSocketDisconnect) as malformed:
                websocket.receive_json()
            assert malformed.value.code == 4400


def test_direct_call_signaling_is_authorized_and_device_routed() -> None:
    application, state, clock = build_test_application()
    alice = next(user for user in state.users.values() if user.username == "alice")
    bob = User.create(username="bob", display_name="Bob", now=clock.instant)
    state.users[bob.id] = bob
    state.password_hashes[bob.id] = "$argon2id$fake-hash"
    conversation = Conversation.create_direct(
        created_by=alice.id,
        other_user_id=bob.id,
        now=clock.instant,
    )
    state.conversations[conversation.id] = conversation
    call_id = uuid4()

    with (
        TestClient(application, base_url="https://test") as alice_client,
        TestClient(application, base_url="https://test") as bob_client,
    ):
        login_as(alice_client, "alice")
        login_as(bob_client, "bob")
        with (
            alice_client.websocket_connect(
                "/api/v1/realtime",
                headers=authenticated_headers(alice_client),
            ) as alice_socket,
            bob_client.websocket_connect(
                "/api/v1/realtime",
                headers=authenticated_headers(bob_client),
            ) as bob_socket,
        ):
            assert alice_socket.receive_json() == {"type": "hello"}
            assert bob_socket.receive_json() == {"type": "hello"}
            alice_socket.send_json(
                {
                    "type": "call_offer",
                    "version": 2,
                    "conversation_id": str(conversation.id),
                    "call_id": str(call_id),
                    "sdp": "v=0\r\n",
                    "identity_signature": "a" * 128,
                }
            )
            offer = receive_type(bob_socket, "call_offer")
            assert offer["call_id"] == str(call_id)
            assert offer["sdp"] == "v=0\r\n"
            assert offer["identity_signature"] == "a" * 128
            assert "token" not in str(offer)

            bob_socket.send_json(
                {
                    "type": "call_answer",
                    "version": 2,
                    "conversation_id": str(conversation.id),
                    "call_id": str(call_id),
                    "sdp": "v=0\r\na=answer",
                    "identity_signature": "b" * 128,
                }
            )
            answer = receive_type(alice_socket, "call_answer")
            assert answer["actor_user_id"] == str(bob.id)

            bob_socket.send_json(
                {
                    "type": "ice_candidate",
                    "version": 2,
                    "conversation_id": str(conversation.id),
                    "call_id": str(call_id),
                    "candidate": '{"candidate":"candidate:1"}',
                }
            )
            assert receive_type(alice_socket, "ice_candidate")["candidate"] == (
                '{"candidate":"candidate:1"}'
            )

            alice_socket.send_json(
                {
                    "type": "call_ended",
                    "version": 2,
                    "conversation_id": str(conversation.id),
                    "call_id": str(call_id),
                    "reason": "hangup",
                }
            )
            assert receive_type(bob_socket, "call_ended")["reason"] == "hangup"


def test_busy_callee_device_does_not_block_another_device_answer() -> None:
    application, state, clock = build_test_application()
    alice = next(user for user in state.users.values() if user.username == "alice")
    bob = User.create(username="bob", display_name="Bob", now=clock.instant)
    state.users[bob.id] = bob
    state.password_hashes[bob.id] = "$argon2id$fake-hash"
    conversation = Conversation.create_direct(
        created_by=alice.id,
        other_user_id=bob.id,
        now=clock.instant,
    )
    state.conversations[conversation.id] = conversation
    call_id = uuid4()

    with (
        TestClient(application, base_url="https://test") as alice_client,
        TestClient(application, base_url="https://test") as bob_phone_client,
        TestClient(application, base_url="https://test") as bob_tablet_client,
    ):
        login_as(alice_client, "alice")
        login_as(bob_phone_client, "bob")
        login_as(bob_tablet_client, "bob")
        with (
            alice_client.websocket_connect(
                "/api/v1/realtime",
                headers=authenticated_headers(alice_client),
            ) as alice_socket,
            bob_phone_client.websocket_connect(
                "/api/v1/realtime",
                headers=authenticated_headers(bob_phone_client),
            ) as bob_phone_socket,
            bob_tablet_client.websocket_connect(
                "/api/v1/realtime",
                headers=authenticated_headers(bob_tablet_client),
            ) as bob_tablet_socket,
        ):
            assert alice_socket.receive_json() == {"type": "hello"}
            assert bob_phone_socket.receive_json() == {"type": "hello"}
            assert bob_tablet_socket.receive_json() == {"type": "hello"}
            alice_socket.send_json(
                {
                    "type": "call_offer",
                    "version": 2,
                    "conversation_id": str(conversation.id),
                    "call_id": str(call_id),
                    "sdp": "v=0\r\n",
                    "identity_signature": "a" * 128,
                }
            )
            receive_type(bob_phone_socket, "call_offer")
            receive_type(bob_tablet_socket, "call_offer")

            bob_phone_socket.send_json(
                {
                    "type": "call_rejected",
                    "version": 2,
                    "conversation_id": str(conversation.id),
                    "call_id": str(call_id),
                    "reason": "busy",
                }
            )
            bob_tablet_socket.send_json(
                {
                    "type": "call_answer",
                    "version": 2,
                    "conversation_id": str(conversation.id),
                    "call_id": str(call_id),
                    "sdp": "v=0\r\na=tablet-answer",
                    "identity_signature": "b" * 128,
                }
            )

            answer = receive_type(alice_socket, "call_answer")
            assert answer["sdp"] == "v=0\r\na=tablet-answer"
            answered_elsewhere = receive_type(bob_phone_socket, "call_ended")
            assert answered_elsewhere["reason"] == "answered_elsewhere"

            alice_socket.send_json(
                {
                    "type": "call_ended",
                    "version": 2,
                    "conversation_id": str(conversation.id),
                    "call_id": str(call_id),
                    "reason": "hangup",
                }
            )
            assert receive_type(bob_tablet_socket, "call_ended")["reason"] == "hangup"


CALL_FRAME_KEYS = {
    "type",
    "version",
    "event_id",
    "conversation_id",
    "call_id",
    "actor_user_id",
    "actor_device_id",
    "sdp",
    "candidate",
    "reason",
    "identity_signature",
}


def direct_call_fixture() -> tuple[FastAPI, IdentityState, MutableClock, User, User, Conversation]:
    application, state, clock = build_test_application()
    alice = next(user for user in state.users.values() if user.username == "alice")
    bob = User.create(username="bob", display_name="Bob", now=clock.instant)
    state.users[bob.id] = bob
    state.password_hashes[bob.id] = "$argon2id$fake-hash"
    conversation = Conversation.create_direct(
        created_by=alice.id,
        other_user_id=bob.id,
        now=clock.instant,
    )
    state.conversations[conversation.id] = conversation
    return application, state, clock, alice, bob, conversation


def offer_frame(conversation: Conversation, call_id: UUID) -> dict[str, object]:
    return {
        "type": "call_offer",
        "version": 2,
        "conversation_id": str(conversation.id),
        "call_id": str(call_id),
        "sdp": "v=0\r\n",
        "identity_signature": "a" * 128,
    }


def test_call_state_conflicts_reply_to_sender_and_keep_the_socket_open() -> None:
    application, _, _, _, _, conversation = direct_call_fixture()
    with (
        TestClient(application, base_url="https://test") as alice_client,
        TestClient(application, base_url="https://test") as bob_client,
    ):
        login_as(alice_client, "alice")
        login_as(bob_client, "bob")
        with (
            alice_client.websocket_connect(
                "/api/v1/realtime",
                headers=authenticated_headers(alice_client),
            ) as alice_socket,
            bob_client.websocket_connect(
                "/api/v1/realtime",
                headers=authenticated_headers(bob_client),
            ) as bob_socket,
        ):
            assert alice_socket.receive_json() == {"type": "hello"}
            assert bob_socket.receive_json() == {"type": "hello"}
            missing_call = uuid4()
            bob_socket.send_json(
                {
                    "type": "ice_candidate",
                    "version": 2,
                    "conversation_id": str(conversation.id),
                    "call_id": str(missing_call),
                    "candidate": '{"candidate":"candidate:late"}',
                }
            )
            not_active = receive_type(bob_socket, "call_ended")
            assert set(not_active) == CALL_FRAME_KEYS
            assert not_active["call_id"] == str(missing_call)
            assert not_active["reason"] == "not_active"

            alice_call = uuid4()
            alice_socket.send_json(offer_frame(conversation, alice_call))
            assert receive_type(bob_socket, "call_offer")["call_id"] == str(alice_call)

            glare_call = uuid4()
            bob_socket.send_json(offer_frame(conversation, glare_call))
            busy = receive_type(bob_socket, "call_rejected")
            assert set(busy) == CALL_FRAME_KEYS
            assert busy["call_id"] == str(glare_call)
            assert busy["reason"] == "busy"

            # The same socket still carries the answer for the surviving call.
            bob_socket.send_json(
                {
                    "type": "call_answer",
                    "version": 2,
                    "conversation_id": str(conversation.id),
                    "call_id": str(alice_call),
                    "sdp": "v=0\r\na=answer",
                    "identity_signature": "b" * 128,
                }
            )
            assert receive_type(alice_socket, "call_answer")["call_id"] == str(alice_call)


def test_outsider_call_signal_still_closes_the_socket() -> None:
    application, state, clock, _, _, conversation = direct_call_fixture()
    mallory = User.create(username="mallory", display_name="Mallory", now=clock.instant)
    state.users[mallory.id] = mallory
    state.password_hashes[mallory.id] = "$argon2id$fake-hash"
    with TestClient(application, base_url="https://test") as mallory_client:
        login_as(mallory_client, "mallory")
        with mallory_client.websocket_connect(
            "/api/v1/realtime",
            headers=authenticated_headers(mallory_client),
        ) as mallory_socket:
            assert mallory_socket.receive_json() == {"type": "hello"}
            mallory_socket.send_json(offer_frame(conversation, uuid4()))
            with pytest.raises(WebSocketDisconnect) as forbidden:
                for _ in range(8):
                    mallory_socket.receive_json()
            assert forbidden.value.code == 4403


def test_disconnected_caller_frees_the_conversation_and_notifies_the_callee() -> None:
    application, _, clock, _, _, conversation = direct_call_fixture()
    with (
        TestClient(application, base_url="https://test") as alice_client,
        TestClient(application, base_url="https://test") as bob_client,
    ):
        login_as(alice_client, "alice")
        login_as(bob_client, "bob")
        call_id = uuid4()
        with alice_client.websocket_connect(
            "/api/v1/realtime",
            headers=authenticated_headers(alice_client),
        ) as alice_socket:
            assert alice_socket.receive_json() == {"type": "hello"}
            alice_socket.send_json(offer_frame(conversation, call_id))
            # Round-trip a second frame so the offer was processed before closing.
            alice_socket.send_json({"type": "pong"})
        clock.instant += timedelta(seconds=21)

        with bob_client.websocket_connect(
            "/api/v1/realtime",
            headers=authenticated_headers(bob_client),
        ) as bob_socket:
            assert bob_socket.receive_json() == {"type": "hello"}
            lost = receive_type(bob_socket, "call_ended")
            assert lost["call_id"] == str(call_id)
            assert lost["reason"] == "connection_lost"

            bob_call = uuid4()
            bob_socket.send_json(offer_frame(conversation, bob_call))
            with alice_client.websocket_connect(
                "/api/v1/realtime",
                headers=authenticated_headers(alice_client),
            ) as alice_again:
                assert alice_again.receive_json() == {"type": "hello"}
                assert receive_type(alice_again, "call_offer")["call_id"] == str(bob_call)
