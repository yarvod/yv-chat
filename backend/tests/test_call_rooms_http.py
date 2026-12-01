"""Call-room HTTP security flow: owner settings and guest link entry."""

from datetime import timedelta

from httpx import ASGITransport, AsyncClient

from tests.test_auth_http import NOW, build_test_application, login

ORIGIN = "https://test"
GUEST_COOKIE = "__Host-yv_call_guest"


async def test_owner_creates_room_and_guest_joins_with_isolated_cookie() -> None:
    application, state, _ = build_test_application()
    transport = ASGITransport(app=application)
    async with (
        AsyncClient(transport=transport, base_url=ORIGIN) as owner,
        AsyncClient(transport=transport, base_url=ORIGIN) as guest,
    ):
        assert (await login(owner)).status_code == 200
        headers = {"Origin": ORIGIN, "X-CSRF-Token": owner.cookies["__Host-yv_csrf"]}
        body = {"title": "Daily", "max_participants": 2}

        assert (
            await owner.post("/api/v1/call-rooms", headers={"Origin": ORIGIN}, json=body)
        ).status_code == 403
        created = await owner.post("/api/v1/call-rooms", headers=headers, json=body)
        assert created.status_code == 201
        link_secret = created.json()["link_secret"]
        room_id = created.json()["room"]["room_id"]

        listed = await owner.get("/api/v1/call-rooms")
        assert listed.status_code == 200
        assert [room["room_id"] for room in listed.json()] == [room_id]
        assert link_secret not in listed.text
        assert "link_secret_hash" not in listed.text

        join = {"link_secret": link_secret, "display_name": "Bob"}
        assert (await guest.post("/api/v1/call-rooms/join", json=join)).status_code == 403
        joined = await guest.post("/api/v1/call-rooms/join", headers={"Origin": ORIGIN}, json=join)
        assert joined.status_code == 200
        assert joined.json()["status"] == "waiting"
        assert joined.json()["room_title"] == "Daily"
        cookie_header = next(
            header
            for header in joined.headers.get_list("set-cookie")
            if header.startswith(f"{GUEST_COOKIE}=")
        )
        for attribute in ("Secure", "HttpOnly", "SameSite=strict", "Path=/"):
            assert attribute in cookie_header
        assert "Domain=" not in cookie_header
        credential = guest.cookies[GUEST_COOKIE]
        assert credential not in joined.text
        assert next(iter(state.call_room_guests.values())).access_hash != credential

        access = await guest.get("/api/v1/call-rooms/guest-access")
        assert access.status_code == 200
        assert access.json()["room_id"] == room_id

        for path in (
            "/api/v1/me",
            "/api/v1/users",
            "/api/v1/conversations",
            "/api/v1/call-rooms",
            "/api/v1/calls/config",
            f"/api/v1/call-rooms/{room_id}/guests",
        ):
            assert (await guest.get(path)).status_code == 401, path

        guests = await owner.get(f"/api/v1/call-rooms/{room_id}/guests")
        assert guests.status_code == 200
        assert [item["display_name"] for item in guests.json()] == ["Bob"]
        assert "access_hash" not in guests.text
        guest_id = guests.json()[0]["guest_id"]

        revoked = await owner.delete(
            f"/api/v1/call-rooms/{room_id}/guests/{guest_id}",
            headers=headers,
        )
        assert revoked.status_code == 204
        denied = await guest.get("/api/v1/call-rooms/guest-access")
        assert denied.status_code == 401
        assert any(
            header.startswith(f"{GUEST_COOKIE}=") and "Max-Age=0" in header
            for header in denied.headers.get_list("set-cookie")
        )


async def test_rotation_settings_and_deletion_require_csrf_and_close_old_link() -> None:
    application, _, _ = build_test_application()
    transport = ASGITransport(app=application)
    async with (
        AsyncClient(transport=transport, base_url=ORIGIN) as owner,
        AsyncClient(transport=transport, base_url=ORIGIN) as guest,
    ):
        assert (await login(owner)).status_code == 200
        headers = {"Origin": ORIGIN, "X-CSRF-Token": owner.cookies["__Host-yv_csrf"]}
        created = await owner.post(
            "/api/v1/call-rooms",
            headers=headers,
            json={"title": None, "max_participants": 2},
        )
        room_id = created.json()["room"]["room_id"]
        old_link = created.json()["link_secret"]

        assert (await owner.post(f"/api/v1/call-rooms/{room_id}/link", json={})).status_code == 403
        rotated = await owner.post(
            f"/api/v1/call-rooms/{room_id}/link",
            headers=headers,
            json={"revoke_existing_guests": True},
        )
        assert rotated.status_code == 200
        assert rotated.json()["room"]["link_version"] == 2
        stale = await guest.post(
            "/api/v1/call-rooms/join",
            headers={"Origin": ORIGIN},
            json={"link_secret": old_link, "display_name": "Bob"},
        )
        assert stale.status_code == 404

        expires_at = (NOW + timedelta(days=1)).isoformat()
        settings = {"title": "Team", "max_participants": 4, "expires_at": expires_at}
        assert (
            await owner.put(f"/api/v1/call-rooms/{room_id}/settings", json=settings)
        ).status_code == 403
        updated = await owner.put(
            f"/api/v1/call-rooms/{room_id}/settings",
            headers=headers,
            json=settings,
        )
        assert updated.status_code == 200
        assert updated.json()["max_participants"] == 4
        invalid = await owner.put(
            f"/api/v1/call-rooms/{room_id}/settings",
            headers=headers,
            json={"title": "Team", "max_participants": 9},
        )
        assert invalid.status_code == 422
        naive = await owner.put(
            f"/api/v1/call-rooms/{room_id}/settings",
            headers=headers,
            json={"title": "Team", "max_participants": 2, "expires_at": "2030-01-01T00:00:00"},
        )
        assert naive.status_code == 422

        assert (await owner.delete(f"/api/v1/call-rooms/{room_id}")).status_code == 403
        deleted = await owner.delete(f"/api/v1/call-rooms/{room_id}", headers=headers)
        assert deleted.status_code == 204
        assert (
            await owner.delete(f"/api/v1/call-rooms/{room_id}", headers=headers)
        ).status_code == 404


async def test_invalid_guest_name_and_missing_credential_are_rejected() -> None:
    application, _, _ = build_test_application()
    transport = ASGITransport(app=application)
    async with (
        AsyncClient(transport=transport, base_url=ORIGIN) as owner,
        AsyncClient(transport=transport, base_url=ORIGIN) as guest,
    ):
        assert (await login(owner)).status_code == 200
        headers = {"Origin": ORIGIN, "X-CSRF-Token": owner.cookies["__Host-yv_csrf"]}
        created = await owner.post(
            "/api/v1/call-rooms",
            headers=headers,
            json={"max_participants": 2},
        )
        link_secret = created.json()["link_secret"]

        spoofed = await guest.post(
            "/api/v1/call-rooms/join",
            headers={"Origin": ORIGIN},
            json={"link_secret": link_secret, "display_name": "Alice‮"},
        )
        assert spoofed.status_code == 422
        assert GUEST_COOKIE not in guest.cookies
        assert (await guest.get("/api/v1/call-rooms/guest-access")).status_code == 401
