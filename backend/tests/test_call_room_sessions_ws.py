"""Live call-room WebSocket, approval and room ICE configuration flow."""

from typing import Any

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from tests.test_auth_http import build_test_application
from tests.test_realtime_http import login

ORIGIN = "https://test"
GUEST_COOKIE = "__Host-yv_call_guest"
SESSION_COOKIE = "__Host-yv_session"


def csrf_headers(client: TestClient) -> dict[str, str]:
    return {"Origin": ORIGIN, "X-CSRF-Token": client.cookies["__Host-yv_csrf"]}


def owner_socket_headers(client: TestClient) -> dict[str, str]:
    return {"Origin": ORIGIN, "Cookie": f"{SESSION_COOKIE}={client.cookies[SESSION_COOKIE]}"}


def guest_socket_headers(client: TestClient) -> dict[str, str]:
    return {"Origin": ORIGIN, "Cookie": f"{GUEST_COOKIE}={client.cookies[GUEST_COOKIE]}"}


def create_room(owner: TestClient, max_participants: int = 2) -> tuple[str, str]:
    created = owner.post(
        "/api/v1/call-rooms",
        headers=csrf_headers(owner),
        json={"title": "Daily", "max_participants": max_participants},
    )
    assert created.status_code == 201
    return created.json()["room"]["room_id"], created.json()["link_secret"]


def join(guest: TestClient, link_secret: str, name: str = "Bob") -> None:
    joined = guest.post(
        "/api/v1/call-rooms/join",
        headers={"Origin": ORIGIN},
        json={"link_secret": link_secret, "display_name": name},
    )
    assert joined.status_code == 200


def receive(websocket: Any, expected: str) -> dict[str, Any]:
    for _ in range(8):
        payload: dict[str, Any] = websocket.receive_json()
        if payload["type"] == "ping":
            websocket.send_json({"type": "pong"})
            continue
        if payload["type"] == expected:
            return payload
    raise AssertionError(f"no {expected} frame")


def test_room_socket_requires_exact_origin_and_room_credential() -> None:
    application, _, _ = build_test_application()
    with (
        TestClient(application, base_url=ORIGIN) as owner,
        TestClient(application, base_url=ORIGIN) as guest,
    ):
        login(owner)
        room_id, link_secret = create_room(owner)
        other_room_id, _ = create_room(owner)
        join(guest, link_secret)
        path = f"/api/v1/call-sessions/rooms/{room_id}"

        cases = [
            ({"Cookie": guest_socket_headers(guest)["Cookie"]}, path, 4403),
            (
                {"Origin": "https://evil.example", "Cookie": guest_socket_headers(guest)["Cookie"]},
                path,
                4403,
            ),
            ({"Origin": ORIGIN}, path, 4401),
            (guest_socket_headers(guest), f"/api/v1/call-sessions/rooms/{other_room_id}", 4401),
        ]
        for headers, target, code in cases:
            with (
                pytest.raises(WebSocketDisconnect) as closed,
                guest.websocket_connect(target, headers=headers) as socket,
            ):
                socket.receive_json()
            assert closed.value.code == code

        # The guest credential never opens the messenger socket.
        with (
            pytest.raises(WebSocketDisconnect) as messenger,
            guest.websocket_connect(
                "/api/v1/realtime", headers=guest_socket_headers(guest)
            ) as socket,
        ):
            socket.receive_json()
        assert messenger.value.code == 4401


def test_guest_waits_is_admitted_relays_signals_and_is_removed_on_revoke() -> None:
    application, _, _ = build_test_application()
    with (
        TestClient(application, base_url=ORIGIN) as owner,
        TestClient(application, base_url=ORIGIN) as guest,
    ):
        login(owner)
        room_id, link_secret = create_room(owner)
        join(guest, link_secret)
        path = f"/api/v1/call-sessions/rooms/{room_id}"
        ice_path = f"/api/v1/call-rooms/{room_id}/ice-config"
        assert guest.get(ice_path).status_code == 401

        with guest.websocket_connect(path, headers=guest_socket_headers(guest)) as guest_ws:
            waiting = receive(guest_ws, "session_state")
            assert waiting["status"] == "waiting_approval"
            assert waiting["participants"] == []

            with owner.websocket_connect(path, headers=owner_socket_headers(owner)) as owner_ws:
                owner_state = receive(owner_ws, "session_state")
                assert owner_state["you"]["role"] == "host"
                assert [item["display_name"] for item in owner_state["waiting"]] == ["Bob"]
                guest_id = owner_state["waiting"][0]["guest_id"]
                assert "access_hash" not in str(owner_state)

                admitted = owner.post(
                    f"/api/v1/call-rooms/{room_id}/guests/{guest_id}/admit",
                    headers=csrf_headers(owner),
                )
                assert admitted.status_code == 200
                assert admitted.json()["status"] == "admitted"

                joined_state = receive(guest_ws, "session_state")
                assert joined_state["status"] == "joined"
                host = joined_state["participants"][0]
                assert host["role"] == "host"
                guest_participant = receive(owner_ws, "participant_joined")["participant"]
                assert receive(owner_ws, "waiting_changed")["waiting"] == []

                ice = guest.get(ice_path)
                assert ice.status_code == 200
                assert ice.json()["participant_verification"] == "none"

                guest_ws.send_json(
                    {
                        "type": "signal",
                        "to": host["participant_id"],
                        "to_generation": host["generation"],
                        "kind": "offer",
                        "payload": "v=0",
                    }
                )
                assert receive(owner_ws, "signal") == {
                    "type": "signal",
                    "from": guest_participant["participant_id"],
                    "from_generation": guest_participant["generation"],
                    "kind": "offer",
                    "payload": "v=0",
                }

                revoked = owner.delete(
                    f"/api/v1/call-rooms/{room_id}/guests/{guest_id}",
                    headers=csrf_headers(owner),
                )
                assert revoked.status_code == 204
                assert receive(guest_ws, "removed") == {"type": "removed", "reason": "revoked"}
                with pytest.raises(WebSocketDisconnect) as closed:
                    guest_ws.receive_json()
                assert closed.value.code == 4410
                left = receive(owner_ws, "participant_left")
                assert left["participant_id"] == guest_participant["participant_id"]
                assert left["reason"] == "revoked"

        assert guest.get(ice_path).status_code == 401


def test_owner_ends_call_and_malformed_signal_closes_only_sender() -> None:
    application, _, _ = build_test_application()
    with (
        TestClient(application, base_url=ORIGIN) as owner,
        TestClient(application, base_url=ORIGIN) as guest,
    ):
        login(owner)
        room_id, link_secret = create_room(owner)
        join(guest, link_secret)
        path = f"/api/v1/call-sessions/rooms/{room_id}"
        assert owner.get(f"/api/v1/call-rooms/{room_id}/ice-config").status_code == 200

        with owner.websocket_connect(path, headers=owner_socket_headers(owner)) as owner_ws:
            receive(owner_ws, "session_state")
            with guest.websocket_connect(path, headers=guest_socket_headers(guest)) as guest_ws:
                receive(guest_ws, "session_state")
                receive(owner_ws, "waiting_changed")
                guest_ws.send_json({"type": "signal", "to": "not-a-uuid"})
                with pytest.raises(WebSocketDisconnect) as malformed:
                    guest_ws.receive_json()
                assert malformed.value.code == 4400
            assert receive(owner_ws, "waiting_changed")["waiting"] == []

            ended = owner.post(f"/api/v1/call-rooms/{room_id}/end", headers=csrf_headers(owner))
            assert ended.status_code == 204
            assert receive(owner_ws, "removed") == {"type": "removed", "reason": "ended"}
            with pytest.raises(WebSocketDisconnect) as closed:
                owner_ws.receive_json()
            assert closed.value.code == 4410

        # Ending revoked the guest's access; the cookie no longer opens the room.
        with (
            pytest.raises(WebSocketDisconnect) as denied,
            guest.websocket_connect(path, headers=guest_socket_headers(guest)) as socket,
        ):
            socket.receive_json()
        assert denied.value.code == 4401


def test_oversized_or_binary_frames_close_only_the_sender() -> None:
    application, _, _ = build_test_application()
    with (
        TestClient(application, base_url=ORIGIN) as owner,
    ):
        login(owner)
        room_id, _ = create_room(owner)
        path = f"/api/v1/call-sessions/rooms/{room_id}"
        for frame in ("x" * 200_000, b"binary"):
            with owner.websocket_connect(path, headers=owner_socket_headers(owner)) as socket:
                receive(socket, "session_state")
                if isinstance(frame, bytes):
                    socket.send_bytes(frame)
                else:
                    socket.send_text(frame)
                with pytest.raises(WebSocketDisconnect) as closed:
                    socket.receive_json()
                assert closed.value.code == 4400


def test_reconnecting_socket_resumes_its_generation_only_when_it_names_it() -> None:
    application, _, _ = build_test_application()
    with TestClient(application, base_url=ORIGIN) as owner:
        login(owner)
        room_id, _ = create_room(owner)
        path = f"/api/v1/call-sessions/rooms/{room_id}"
        with owner.websocket_connect(path, headers=owner_socket_headers(owner)) as first:
            you = receive(first, "session_state")["you"]
            resumed_path = f"{path}?resume={you['generation']}"
            with owner.websocket_connect(
                resumed_path, headers=owner_socket_headers(owner)
            ) as second:
                assert receive(second, "session_state")["you"] == you
                assert receive(first, "removed")["reason"] == "replaced"
                with owner.websocket_connect(path, headers=owner_socket_headers(owner)) as third:
                    rejoined = receive(third, "session_state")["you"]
                    assert rejoined["participant_id"] == you["participant_id"]
                    assert rejoined["generation"] > you["generation"]
