# ADR-0007: Link-based call rooms with guest access

Status: accepted for local implementation (`BL-086`; first slice `WP-155`)

## Context

Current calls are one-to-one calls inside a `direct` conversation. Both parties are
active accounts with owned devices, and ADR-0005 binds each WebRTC DTLS fingerprint to
an MLS device leaf, so a compromised signaling relay cannot silently replace an
endpoint.

The owner of an account needs a persistent link that anyone, registered or not, can
open to join a call. A guest may arrive before the owner, the owner may reload or lose
the network, and the room must survive that. The same building blocks should later
support group calls in group conversations without rewriting the direct-call path.

Guests have no account, no device row and no MLS leaf. ADR-0005 verification is
therefore impossible for them, and guest access is a new unauthenticated entry point
next to a product without public registration.

## Decision

### Two modules: durable room, ephemeral call

- `call_rooms` stores the durable entry point and its settings in PostgreSQL.
- `call_sessions` (later slice) keeps the live call in memory of the single backend
  process: who is present, who waits, per-join generation and relay of signaling.
  The coordinator knows nothing about rooms, owners or the database. Use cases decide
  who may enter and pass an admitted or waiting principal and a participant limit.
- The existing `VoiceCallCoordinator`, signaling v2 and `/api/v1/realtime` frames do
  not change. Old clients close their socket on unknown frame types, so rooms never
  add frames to that socket. Rooms get their own WebSocket.
- Direct-call code is out of scope for every room slice, backend and frontend
  (`application/calls/`, the calls and realtime transports, `BrowserVoiceCallService`
  and its ports, call identity, the direct-call overlay). Room media and connection
  services are new files. They may import pure types and constants from direct-call
  modules without changing them, and accept some duplicated media logic in exchange.

Commands that change durable state (create, settings, rotate link, delete, revoke and,
later, admit/remove/end) are cookie-authenticated HTTP with exact `Origin` and CSRF.
Presence changes and WebRTC signaling flow over the room WebSocket.

### Room

A room has an owner, an optional title, the SHA-256 digest of its link secret, a
monotonic `link_version`, `max_participants` (2..4, also a database CHECK), an optional
expiry and timestamps. The title is server-visible metadata, not message content; the
UI says so.

The owner enters through the authenticated session and never needs the link. A
deactivated owner makes the room unusable: joining and guest-access lookup require an
active owner.

### Link

- The link is `/call#token=<secret>` with a 256-bit URL-safe random secret. Only its SHA-256
  digest is stored. The secret is returned once on create and on rotation.
- The secret lives after `#`, so browsers do not send it to the server, logs or
  referrers. The guest page reads it once, clears the address bar and posts it in an
  HTTPS body. Query-string credentials stay forbidden.
- Rotation increments `link_version`. The old link stops working for new joins. An
  explicit flag also revokes every guest who entered with an older version.

### Guest access

- A guest is a separate principal, never a `User` or `Device`. Joining stores a guest
  row with a bounded display name and the SHA-256 digest of a fresh 256-bit access
  credential.
- The credential is sent only as `__Host-yv_call_guest` with `Secure`, `HttpOnly`,
  `SameSite=Strict`, `Path=/` and no `Domain`. One guest cookie per browser: joining
  another room replaces it.
- Access lifetime is bounded (default 12 hours) and never exceeds the room expiry.
- In v1 approval is mandatory: a new guest waits until the owner admits them.
  Admission persists until revocation, room deletion, a revoking rotation or expiry,
  so a reload or backend restart does not require a second approval.
- The guest credential reaches only room-scoped guest endpoints and, later, the room
  socket. It never authorizes `/api/v1/realtime`, users, conversations, messages,
  sync, push or attachments. TURN credentials are issued only after admission.
- Registered users who open the link enter as guests in v1. Their display name is
  self-asserted, like any guest's.

### Call security

Room calls use browser WebRTC DTLS-SRTP only. There is no MLS endpoint binding and no
comparison code. The UI must label room calls "connection encrypted, participant not
verified" and must never present them as E2EE. Stronger options (a second secret in
the link fragment, or MLS group keys with SFrame) need their own ADR and threat model;
this ADR does not invent a protocol.

### Abuse and resource bounds

- Per-owner room limit, per-room pending-guest limit and exact `Origin` on join.
- A dedicated per-IP Nginx rate limit on `/api/v1/call-rooms/join`.
- Joins lock the room row, so concurrent joins cannot exceed the pending limit.
- Guests do not exchange media without the owner present (later slice), so a leaked
  link cannot turn the server's TURN relay into a free call service.

### Retention

The existing cleanup process deletes expired guest rows and expired rooms. Deleting a
room cascades its guests. No call content, SDP or history is persisted.

### Room session protocol v1

Socket: `/api/v1/call-sessions/rooms/{room_id}`. The room id is routing data, not a
credential. Exact `Origin` and authorization happen before accept: the owner by the
session cookie, otherwise a guest by the guest cookie of this room. Later scopes use
sibling paths (`/api/v1/call-sessions/conversations/{id}`) with the same frames.

Participants:

- `participant_id` is random per live call and stable across reconnects inside the
  disconnect grace; it never equals a user, device or guest id. Each connection gets
  a new monotonic `generation`, unless it resumes the previous one (below).
- A new connection of the same participant (owner account or guest access) replaces
  the old one, which receives `removed` (`replaced`) and close `4409`.
- Guest statuses: `waiting_approval`, `waiting_seat` (approved, room full),
  `joined`. The owner's seat is always reserved, so guests fill at most
  `max_participants - 1` seats; a freed seat goes to the oldest approved waiting guest.
- A joined participant who disconnects stays for the grace period
  (`participant_reconnecting`), then leaves (`participant_left`, `connection_lost`).
  A waiting guest who disconnects is dropped immediately.
- Guests without the owner for longer than the lone-guest timeout are removed
  (`host_timeout`) but keep their durable approval.

Resuming (`WP-162`): a client whose socket dropped reconnects with `?resume=<generation>`.
If that participant is still in its grace period and the generation is its latest one, the
server keeps the generation, so peers keep their `RTCPeerConnection` and media does not
stop. In every other case (replaced, left, backend restarted, unknown number) the
connection gets a new generation as before. The number is routing data and grants nothing:
authorization runs first and the participant is found by the authenticated principal.

Server frames: `session_state` (own view and status; joined participants only for a
joined receiver; the waiting list only for the owner), `participant_joined`,
`participant_reconnecting`, `participant_left`, `waiting_changed` (owner only),
`signal`, `removed` (followed by close), `ping`.

Client frames: `signal {to, to_generation, kind, payload}` with kind `offer`,
`answer` or `ice`, `leave`, `pong`.

Signaling rules: the server stamps `from` and `from_generation`; it relays only
between joined, connected participants of one room, drops frames whose
`to_generation` is stale, and drops guest-to-guest frames while the owner is not
connected. For each pair the participant with the higher generation sends the offer,
so whoever (re)joined later starts negotiation. Payload size and per-connection signal
rate are bounded.

The `offer` and `answer` payloads carry an optional `offer_id`, opaque to the server. The
answer repeats the id of its offer, so the initiator ignores an answer to an offer it has
already replaced by an ICE restart. Clients without the field keep working.

Owner commands stay HTTP with CSRF: admit a guest, revoke a guest, end the call
(revokes every active guest access), rotate with revocation, delete the room. Durable
changes commit first; live participants are updated after commit.

ICE configuration for rooms is a separate endpoint for the owner and approved guests
with a short-lived TURN credential, so the direct-call configuration endpoint stays
unchanged.

Close codes: `4400` invalid frame, `4401` no valid credential for the room, `4403`
origin, `4408` heartbeat timeout, `4409` replaced, `4410` removed or ended, `4429`
signal rate exceeded.

### Extension path

- The session core addresses signaling by session-scoped `participant_id` and per-join
  generation, never by caller/callee. Two people use one link; four in mesh use six;
  an SFU later uses participant-to-server links.
- The call scope is a closed union: `RoomScope` now, `ConversationScope` later for
  group calls. A group call adds a `JoinGroupCall` use case that checks membership and
  reuses the coordinator, socket protocol and client media services.
- Trust is per peer link: rooms are always unverified; a later group mesh may verify
  pairs that share a direct MLS conversation. Moving direct calls onto the same core
  with ADR-0005 verification, or sharing code between rooms and direct calls, is
  possible only as a separate backlog item explicitly approved by the product owner.
  More than four participants requires an SFU and a separate decision.

## Consequences

- A compromised server or signaling relay can man-in-the-middle a room call. Guests
  are told the participant is not verified.
- A leaked link lets strangers request entry; approval, revocation and rotation bound
  the damage.
- The server learns the room title, guest display names, timing and IP metadata.
  Guest rows expire and are deleted.
- Rooms are a new public surface. Join is rate limited, constant-shape on failure and
  checked before any expensive work.
- Two call coordinators coexist until direct calls migrate. This is deliberate,
  temporary debt with a defined removal path.
