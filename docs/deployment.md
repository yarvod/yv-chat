# Production deployment

Production origins: `chat.yoowee.ru` and `chat.yoowee.com.de` on `ru1`. The VPS also
runs unrelated services.
yv-chat is isolated as Docker Compose project `yv-chat` and must never manage
containers, networks, volumes or vhosts belonging to another project.

The chat vhost CSP must retain `script-src 'wasm-unsafe-eval'`: the browser
OpenMLS adapter is WebAssembly. This narrowly enables WASM compilation and must
not be replaced with the broader JavaScript `unsafe-eval`. Without it, public
crypto assets still return HTTP 200 but device provisioning stops before the
`PUT /api/v1/devices/current/crypto-identity` registration request.

## Latest rollout — minimized room call

- Deployed on 2026-12-25 from `6cd061b2910d6220d8fc2a4ad7e7497193983016` (frontend only:
  `WP-167`). PWA only: no Android release, native work is on hold.
  [Production workflow 51759356717](https://github.com/yarvod/yv-chat/actions/runs/51759356717)
  passed verification and both image builds; CI `51759356558` passed.
- The first rollout attempt stopped at `compose pull`: the VPS got a TLS handshake timeout
  from `auth.docker.io` for the pinned PostgreSQL image. Nothing had been changed at that
  point. Rerunning only the failed job succeeded.
- No migration, Nginx or coturn change. API, frontend and PostgreSQL are healthy, cleanup runs.
- Production probes on both origins: `/chat`, `/rooms`, `/login`, `/call`, manifest, `sw.js`
  and API health 200; anonymous conversation list 401; the served CSS has the call bar.

## Prior rollout — v1.1.1: date labels, jump button, reply swipe on files

- Deployed on 2026-12-25 from `6450eebbd08eaf63ed38eb046c5d8f6ca96884f1` (frontend only:
  `WP-166`, `BUG-186`–`BUG-188`).
  [Production workflow 51698860713](https://github.com/yarvod/yv-chat/actions/runs/51698860713)
  passed verification, both image builds and rollout; CI `51698860676` passed.
  No migration, Nginx or coturn change; neighboring container IDs are unchanged.
- [Android `v1.1.1`](https://github.com/yarvod/yv-chat/releases/tag/v1.1.1) (versionCode 5)
  published by workflow `51698860581`: package, version and v2 signature verified there; the
  signer certificate is the same as in `v1.1.0`. Not yet installed on a physical device.
- Production probes on both origins: `/chat`, `/rooms`, `/login`, `/call`, manifest and
  `sw.js` 200; anonymous conversation list 401; the served CSS has the day sections.

## Prior rollout — v1.1.0: Android look and feel, chat loading, field focus

- Deployed on 2026-12-25 from `8121ded735f49b12ea20c5d1d9daa1486d1e2522` (frontend only:
  `WP-164` and `WP-165`, `BUG-179`–`BUG-185`).
  [Production workflow 51694464211](https://github.com/yarvod/yv-chat/actions/runs/51694464211)
  passed verification, both image builds and rollout; CI `51694464112` passed.
  No migration, Nginx or coturn change; neighboring container IDs are unchanged.
- [Android `v1.1.0`](https://github.com/yarvod/yv-chat/releases/tag/v1.1.0) (versionCode 4)
  published by workflow `51694464277`: package, version and v2 signature verified there; the
  signing secrets are unchanged since `v1.0.0`. Not yet installed over `v1.0.2` on a device.
- Production probes on both origins: `/chat`, `/rooms`, `/login`, `/call`, manifest and
  `sw.js` 200; anonymous conversation list 401; the served CSS has the new loading styles.

## Earlier rollout — WP-163 remembered call room and people picker

- Deployed on 2026-12-25 from `25896a68b8528ae778d1a06fe5c6f0a2dd277bbc` (frontend
  only: the open room lives in `/rooms?room=`, people picker for new chats, groups and
  added members, `BUG-177`, `BUG-178`).
  [Production workflow 51685605549](https://github.com/yarvod/yv-chat/actions/runs/51685605549)
  passed verification, both image builds and rollout; CI `51685605440` passed.
  No migration, Nginx or coturn change; neighboring container IDs are unchanged.
- Production probes on both origins: health, `/chat`, `/rooms`, `/call`, `/login`,
  manifest and `sw.js` 200; anonymous room list 401; unauthenticated realtime upgrade
  403; `/share-target` 303; the served CSS has the people picker styles.

## Earlier rollout — WP-162 steadier room calls, share target and install prompt

- Deployed on 2026-12-25 from `962b6afba886ee23f1b03a1e035961f818512b51` (room call
  resume without rebuilding media, microphone recovery, Web Share Target, install
  suggestion, `BUG-172`–`BUG-176`).
  [Production workflow 51681418737](https://github.com/yarvod/yv-chat/actions/runs/51681418737)
  passed verification, both image builds and rollout; CI `51681418812` passed.
  No migration or coturn change; neighboring container IDs are unchanged.
- Production probes on both origins: health, `/chat`, `/call`, `/login`, manifest with
  `share_target`, `sw.js`, `sw-share.js` and screenshots 200; anonymous room list 401;
  unauthenticated realtime upgrade 403.
- Host Nginx, applied after the rollout with backup
  `snippets/yv-chat-server.conf.before-share-target-962b6af`: `location = /share-target`
  for both origins; `nginx -t` passed, reload done. `POST /share-target` returns 303 to
  `/chat?share=unavailable` from Nginx itself.
- Physical checks pending: backgrounding and a Wi-Fi/LTE switch during a room call,
  sharing text and a file into the installed Android app, installation from Chrome and
  Edge on Windows, the iOS instruction.

## Prior rollout — BUG-171 chat header overflow on phones

- Deployed on 2026-12-09 from `7b1d5f7` (frontend only: the conversation pane stays
  within the screen when the header status or chat name is long; direct-chat typing
  status is just "печатает").
  [Production workflow 48297402528](https://github.com/yarvod/yv-chat/actions/runs/48297402528)
  passed verification, both image builds and rollout; CI `48297402498` passed.
- Production probes: health 200 and `/chat` 200 on both origins; the served CSS has
  `.message-panel` and the mobile `.messenger-shell` on `minmax(0,1fr)`.

## Prior rollout — WP-161 rooms page, call screen and room audio fix (BL-086)

- Deployed on 2026-12-08 from `95233efac00b2d6f17493ad61e8d50c1a82e17bb` (frontend
  only: `/rooms` in the messenger shell, new call screen and host panel, `BUG-169`
  remote audio without camera, `BUG-170` design pass).
  [Production workflow 48021702267](https://github.com/yarvod/yv-chat/actions/runs/48021702267)
  passed verification, both image builds and rollout; CI `48021702259` passed.
  No migration, Nginx or coturn change.
- Production probes: health 200, `/call` 200 and anonymous room list 401 on both
  origins.
- Physical checks pending: remote audio heard with the camera off between two real
  devices (including iOS Safari), permission prompt on the join click, knock toasts
  and the host panel on a phone.

## Prior rollout — WP-160 link-based call rooms (BL-086)

- Deployed on 2026-12-08 from `13028701610a4632ddd715b38dafd92f7dd4d48e` (rooms slices
  `WP-155`–`WP-158` plus the pre-release review fixes `BUG-168`).
  [Production workflow 47937060289](https://github.com/yarvod/yv-chat/actions/runs/47937060289)
  passed verification with PostgreSQL (including the room repository and concurrent
  join tests), dependency audit, both image builds and rollout; CI `47937060311` passed.
- Migration `0031_call_rooms` is `head`. Frontend, API and cleanup run `sha-1302870`.
- Host Nginx, applied before the rollout with backups `*.before-rooms-1302870`:
  zone `yv_chat_call_room_join_per_ip` (10 r/m) in `conf.d/chat.yoowee.ru.conf` and
  `location = /api/v1/call-rooms/join` (burst 5, `client_max_body_size 4k`) in
  `snippets/yv-chat-server.conf` for both origins; `nginx -t` passed, reload done.
- Production probes: health 200 on both origins, `/call` 200, anonymous room list and
  guest access 401, join without Origin 403, unknown link 404, join burst returns 429
  after the budget, room socket without Origin 403, with Origin and no credential
  `101` followed by close `4401`; the messenger realtime socket is unchanged.
- Physical checks pending: owner creates a room, a guest without an account opens the
  link on a phone, approval, audio/video/screen share both ways, reload and network
  switch recovery.

## Prior rollout — WP-159 call audio, ringback, mobile chat selection and TURN quota

- Deployed on 2026-12-06 from `4d8d989143ba53f0ee1ec55eddff696b19399aa3` (includes
  `1c91f83`).
  [Production workflow 47649794189](https://github.com/yarvod/yv-chat/actions/runs/47649794189)
  passed repository verification, dependency audit, both image builds and rollout;
  CI run `47649794356` also passed. The first attempt (`47648804242`, `1c91f83`)
  stopped at the dependency audit before building, so production stayed unchanged
  until the `tar` override and lockfile refresh (BUG-167).
- Both public origins returned API health 200; frontend, API and cleanup run
  `sha-4d8d989`.
- coturn `user-quota` raised from 4 to 16 on the host before the rollout (backup
  `/opt/yv-chat-coturn/turnserver.conf.bak-20261206-114501`); `verify.sh` passes
  after the restart. Listeners, secret parity and the TLS certificate (valid until
  2027-01-10) were checked read-only.
- Physical checks pending: call between a computer and a phone answered from a
  notification (audio both ways, ringback loudness), and chat selection by tap on a
  cold start.

## Prior rollout — WP-153 MLS delivery stability and WP-154 call reliability

- Deployed on 2026-11-28 from `d69fa57e4ba11c6adecfcfce6e02423691a14e3c`
  (includes `267cac7`).
  [Production workflow 46165084393](https://github.com/yarvod/yv-chat/actions/runs/46165084393)
  passed repository verification with PostgreSQL, dependency audit, both image
  builds and rollout health checks; the separate CI run also passed.
- Both public origins returned API health 200. The published Service Worker
  precaches OpenMLS v11; the served v11 WASM SHA-256
  `4e08acf83a73208eb3dd36c104e8838c541269ffeca6ea5e6be92256132f9fbd` matches the
  release asset on both origins. v10 remains served for rolling compatibility.
- New settings use their defaults: `CONVERSATION_CRYPTO_PENDING_TAKEOVER_SECONDS=120`,
  `CALL_RINGING_DISCONNECT_GRACE_SECONDS=20`, `CALL_ACTIVE_DISCONNECT_GRACE_SECONDS=45`.
- Physical two-device checks (direct messages, QR enrollment, call answered from a
  notification) are pending.

## Prior rollout — WP-152 MLS enrollment and legacy history recovery

- Deployed on 2026-11-12 from `fb3b70d9f2b1369b9b61710222c8e451980e9f7a`.
  [Production workflow 43227051774](https://github.com/yarvod/yv-chat/actions/runs/43227051774)
  passed repository verification with PostgreSQL, dependency audit and
  rollout health checks.
- Both public origins served the PWA, API health and the same OpenMLS v10
  WASM. The Service Worker includes the v10 module and the worker that loads it.
- Physical device checks are tracked separately.

## Prior rollout — WP-151 MLS state recovery and device archive isolation

- Deployed on 2026-11-12 from `7a72beb4b6a719f00c1f8c6fa5ddd1e5e8966a99`.
  [Production workflow 43126631119](https://github.com/yarvod/yv-chat/actions/runs/43126631119)
  passed full repository verification, migrations on a fresh database,
  dependency audit, both image builds and rollout health checks.
- Both production origins returned the PWA, API health and OpenMLS v9. The
  published Service Worker precaches the v9 worker and module. The WASM
  SHA-256 matches the release asset on both origins.
- Physical two-device acceptance remains pending.

## Prior rollout — WP-146 mobile back history and visible-message reads

- Commit: `6afafd47777e5b993e62bb000f1d203d7374ddf4`.
- Production workflow: `33964442194` (success); CI workflow: `33964442195`
  (success).
- Deployed image tag: `sha-6afafd47777e5b993e62bb000f1d203d7374ddf4` on frontend,
  API and cleanup; full repository verification, fresh-database migrations,
  dependency audit, immutable image builds and isolated rollout health checks passed.
- Public acceptance: both origins returned frontend and `/api/v1/health` HTTP `200`
  with successful TLS verification.
- Docker Browser acceptance covered mobile Back/Forward, offscreen messages staying
  unread until scroll and sender read labels surviving reload. Automated tests cover
  inactive/hidden/covered timelines and read receipt authorization. Physical Android/iOS
  predictive Back animation and foreground/focus acceptance remain device-bound;
  no native package release was performed.

## Prior rollout — WP-145 incoming-call notification resume

- Commit: `37fb89fb2e4f5c0bbfc7b803b950549f8c71c779`.
- Production workflow: `33907283441` (success); CI workflow: `33907283494`
  (success).
- Deployed image tag: `sha-37fb89fb2e4f5c0bbfc7b803b950549f8c71c779` on frontend,
  API and cleanup; repository verification, immutable image builds, migrations and
  isolated rollout health checks passed.
- Public acceptance: both origins returned frontend and `/api/v1/health` HTTP `200`
  with successful TLS verification and serve the new `sw-push.js` live-client ACK
  navigation path.
- Automated acceptance covers live-client SPA navigation without document teardown,
  bounded no-ACK fallback and discarded-client cold start. Physical PWA/native
  notification-to-WebRTC media acceptance remains device-bound.

## Prior rollout — WP-143 native and performant photo flow

- Commit: `67abecb797b8b450e8fb340abb8f21faa55a0704` (photo implementation
  `bf2c7208410107b77f3995ba7e99fa2fdab76de8`).
- Production workflow: `33751357406` (success); CI workflow: `33751357577`
  (success). Initial runs `33751001341`/`33751001315` stopped before rollout when
  newly published advisories rejected two locked transitive dependencies.
- Deployed image tag: `sha-67abecb797b8b450e8fb340abb8f21faa55a0704` on frontend,
  API and cleanup; fresh-database migrations, full repository verification, clean
  dependency audit, immutable image builds and isolated rollout health checks passed.
- Public acceptance: both origins and `/api/v1/health` returned `200` with successful
  TLS verification; unauthenticated WebSocket upgrade returned expected `403`.
- Browser acceptance loaded the fresh PWA bundle and login shell without console
  errors. Authenticated desktop/mobile Docker Browser acceptance for 50-photo bounded
  preview concurrency, focal pinch, close/Back and exact gallery picker ran before
  rollout.

## Prior rollout — WP-142 persistent synchronized audio controls

- Commit: `35ae4af55954dd7e956b96c79e90dc98894db7b5`.
- Production workflow: `33444841533` (success); CI workflow: `33444841531`
  (success).
- Deployed image tag: `sha-35ae4af55954dd7e956b96c79e90dc98894db7b5` on frontend,
  API and cleanup; fresh-database migrations, repository verification, dependency
  audit, immutable image builds and isolated rollout health checks passed.
- Public acceptance: both origins and `/api/v1/health` returned `200` with
  successful TLS verification.
- Automated Docker Browser acceptance covered synchronized card/compact/fullscreen
  pause-resume, route persistence and 390×844 mobile touch/overflow behavior.

## Prior rollout — WP-141 conversation audio player

- Commit: `460e4702cf6166006c66be44dfbef1bcb86f6c77`.
- Production workflow: `33437977509` (success); CI workflow: `33437977497`
  (success).
- Deployed image tag: `sha-460e4702cf6166006c66be44dfbef1bcb86f6c77` on frontend,
  API and cleanup; fresh-database migrations, repository verification, dependency
  audit, image builds and isolated rollout health checks passed.
- Public acceptance: both origins and `/api/v1/health` returned `200` with
  successful TLS verification.
- Automated user-facing acceptance covers desktop and 390×844 mobile layouts;
  final PWA background/media-notification behavior remains browser/OS-dependent.

## Prior rollout — WP-140 screen-share anti-recursion guard

- Commit: `e2246c7c92e75dc11ba3ec8282e8f44ebfe34b67`.
- Production workflow: `33337315506` (success); CI workflow: `33337315513`
  (backend/frontend/crypto/Compose success).
- Deployed image tag: `sha-e2246c7c92e75dc11ba3ec8282e8f44ebfe34b67` on frontend,
  API and cleanup; migration and isolated rollout health checks passed.
- Public acceptance: both origins and `/api/v1/health` returned `200` with successful
  TLS verification.
- User-facing acceptance: physical two-device simultaneous screen sharing remains a
  manual check because browser/OS capture permission requires explicit user choice.

## Prior rollout — WP-138/WP-139 image actions, previews and reply navigation

- Commits: `381a397746817d877315c4b70dfb339c3633c1c8` and
  `b536c7714f1887915a81179efc6bfc7665c90013`.
- Production workflow: `33281342997` (success); CI workflow: `33281342979`
  (backend/frontend/crypto/Compose success).
- Deployed image tag: `sha-b536c7714f1887915a81179efc6bfc7665c90013` on frontend,
  API and cleanup; rollout health checks passed.
- Public acceptance: both origins and `/api/v1/health` returned `200` with successful
  TLS verification.
- User-facing acceptance: the image card menu now exposes exact-image copy/download;
  composer and reply previews are bounded thumbnails, and repeat reply navigation is
  imperative. Final macOS clipboard and perceived-latency checks remain user-device
  acceptance because they require the native clipboard and a real large photo.

## Prior rollout — WP-137 screen sharing

- Commit: `3c0d3a781adaa8695b4522697f40bcc82fb23181`.
- Production workflow: `33268526660` (success); CI workflow: `33268526683`
  (backend/frontend/crypto/Compose success).
- Deployed image tag: `sha-3c0d3a781adaa8695b4522697f40bcc82fb23181` on frontend,
  API and cleanup; frontend/API/PostgreSQL reported healthy.
- Public acceptance: both origins and `/api/v1/health` returned `200`, TLS
  verification passed, and unauthenticated `/api/v1/calls/config` returned the
  expected `401`.
- Physical desktop ↔ second-device screen packet acceptance remains user-bound:
  the browser/system picker requires a real user choice and automation must not
  grant screen-capture permission on the user's behalf.

## Prior rollout — WP-132 KeepAlive viewport reactivation

- Commit: `5f6643d23e2ada5831cffc0959e3df58045c34a4`.
- Production workflow: `32987332840` (manual dispatch success). GitHub did not
  register the ordinary push runs for this commit, so the exact remote `main` SHA was
  dispatched explicitly; its verify job ran the complete repository CI before build.
- Deployed image tag: `sha-5f6643d23e2ada5831cffc0959e3df58045c34a4` on frontend,
  API and cleanup; frontend/API/PostgreSQL healthy.
- Public acceptance: both origins and health endpoints `200`, unauthenticated
  WebSocket upgrade expected `403`, `nginx -t` successful.
- Docker Browser acceptance used a production image with 1000 rows and five actual
  Nuxt KeepAlive route round-trips, forcing the detached scroller to zero each time;
  every activation restored distance from bottom `0`, last row visible and no arrow.
  Temporary QA containers, volumes, images and routes were removed afterward.

## Prior rollout — WP-131 live-tail restoration and bounded history completion

- Commit: `a85bb3bb7f7458a9ac520ee3ca2ee7526a33070a`.
- Production workflow: `32977268412` (success after failed-job rerun); CI workflow:
  `32977268334` (success). The first backend image job stopped before rollout on an
  external GHCR login timeout; the repeated job and dependent rollout succeeded.
- Deployed image tag: `sha-a85bb3bb7f7458a9ac520ee3ca2ee7526a33070a` on frontend,
  API and cleanup; frontend/API/PostgreSQL reported healthy.
- Public acceptance: both origins and `/api/v1/health` returned `200`, unauthenticated
  `/api/v1/realtime` upgrade returned expected `403`, `nginx -t` successful.
- Browser stress kept the live tail through five Settings round-trips over a real
  1000-row MessagePanel. Mixed-history stress converged all 1000 records with 40
  unique direct-relay chunks and complete ACK; exhausted attempts now remain paused
  until explicit retry. Physical encrypted two-device acceptance remains user-bound.

## Prior rollout — WP-130 authoritative recovery and pairing pacing

- Commit: `a31e81b77998cf5a44ecacf8cb3cbfc7ebbb6832`.
- Production workflow: `32972440117` (success); CI workflow: `32972440177`
  (backend/frontend/crypto/Compose success).
- Deployed image tag: `sha-a31e81b77998cf5a44ecacf8cb3cbfc7ebbb6832` on frontend,
  API and cleanup; frontend/API/PostgreSQL reported healthy.
- Public acceptance: frontend `200`, `/api/v1/health` `200`, unauthenticated
  `/api/v1/realtime` upgrade `403` as expected, `nginx -t` successful.
- Nginx pairing limits remain `120r/m`, `burst=40`; two-peer relay is paced client-side
  below the existing per-IP budget. Physical encrypted two-device acceptance remains
  a user-device check because the automation browser has no authenticated admin session.

## Topology

```text
Internet
  → system Nginx :80/:443 + system Certbot
      ├─ /api/ and /api/v1/realtime → 127.0.0.1:18081 → api:8000
      └─ /                         → 127.0.0.1:18082 → frontend:3000

api ───────────────┐
cleanup ───────────┼→ PostgreSQL on internal private network
                   └→ private media volume (API writes/reads, cleanup deletes)
```

Production has no Nginx container. The Nginx service in root `compose.yml` is only
for local same-origin integration at
`http://localhost:${YV_CHAT_LOCAL_BIND_PORT:-8080}`; matching origin must be present
in `ALLOWED_ORIGINS`.

Only API/frontend loopback ports are published:

- `127.0.0.1:18081` → FastAPI `8000`;
- `127.0.0.1:18082` → Nuxt `3000`.

PostgreSQL and cleanup have no host ports. API joins the project-owned non-internal
`172.30.243.0/24` ingress network and internal `172.30.242.0/24` private network;
frontend joins only ingress, PostgreSQL/cleanup only private. Non-internal ingress is
required for active Docker loopback port publishing in the target runtime. Re-check
both subnets for conflicts before deploying to another host.

### coturn для голосовых звонков

WebRTC сначала пробует direct ICE path, но production обязан иметь TURN fallback для
carrier-grade NAT, mobile networks и restrictive Wi-Fi. coturn работает отдельным
root-managed Docker Compose project `yv-chat-coturn`: он не входит в application
Compose, не подключается к PostgreSQL/media volume/application networks и не имеет
доступа к session/VAPID secrets. Образ закреплён immutable digest, host networking
избавляет relay UDP range от Docker NAT, а `64 MiB` limit ограничивает влияние на
маленький VPS.

1. Проверить, что public `3478/udp`, `3478/tcp`, `5349/tcp` и UDP relay range
   `49160:49200` свободны и разрешены provider firewall/security group. Nginx не
   меняется и продолжает единолично владеть `80/443`.
2. Как root скопировать `deploy/coturn` во временный каталог и выполнить:

   ```bash
   TURN_PUBLIC_IP=31.192.110.84 ./install.sh
   ```

   Installer создаёт `/opt/yv-chat-coturn`, генерирует secret без вывода, копирует
   только certificate/key `chat.yoowee.ru` с доступом для container user, атомарно
   добавляет `CALL_*` в `/home/devuser/yv-chat/.env` и запускает отдельный Compose.
3. Installer также ставит root-owned Certbot deploy hook в
   `/etc/letsencrypt/renewal-hooks/deploy/yv-chat-coturn`. Hook реагирует только на
   lineage `chat.yoowee.ru`, обновляет отдельную TLS-копию и перезапускает coturn.
4. Обычным immutable application rollout перезапустить API и проверить authenticated
   `/api/v1/calls/config`: browser должен получить short-lived username/credential,
   но не shared secret.

TURN relay переносит DTLS-SRTP ciphertext и не записывает audio. Nginx не проксирует
TURN: это отдельные UDP/TCP listeners. Если `CALL_TURN_URLS=[]`, UI остаётся доступен,
но звонок за NAT считается best-effort и production acceptance не пройден. Проверка
после rollout выполняется между двумя реальными сетями (например, домашний Wi-Fi и
LTE), затем через browser WebRTC internals подтверждается `relay` candidate pair.

Operational check отдельного сервиса:

```bash
docker compose -p yv-chat-coturn -f /opt/yv-chat-coturn/compose.yml ps
TURN_PUBLIC_IP=31.192.110.84 /opt/yv-chat-coturn/verify.sh
ss -lntup | grep -E ':(3478|5349|4916[0-9]|491[7-9][0-9]|49200) '
docker inspect yv-chat-coturn-coturn-1 --format '{{.HostConfig.Memory}}'
```

Host-to-container traffic was observed from bridge gateway `172.30.243.1`; production
`TRUSTED_PROXY_CIDRS` contains only `172.30.243.1/32`. Client IP, User-Agent and
network changes remain metadata and never revoke an otherwise valid session.

## GitHub configuration

The protected `production` environment/repository contains one secret:

- `DEPLOY_KEY` — private key for unprivileged `devuser@chat.yoowee.ru:22`.

The matching public key belongs in the server user's `authorized_keys`. The server
ED25519 host key is pinned in `deploy/ssh_known_hosts`; never replace pinning with
`StrictHostKeyChecking=no`. `GITHUB_TOKEN` publishes/pulls repository-scoped GHCR
images. The remote script receives it over SSH stdin, uses an isolated temporary
Docker config and removes that config on exit.

On push to `main` or manual dispatch, `.github/workflows/deploy.yml`:

1. runs migration-aware repository verification;
2. builds backend/frontend images in Actions;
3. publishes immutable `sha-<commit>` and convenience `latest` tags;
4. copies the production Compose and application deployment scripts;
5. starts PostgreSQL and applies Alembic migrations with the new backend image;
6. rolls out PostgreSQL/media-init/API/cleanup and waits for container health;
7. validates the pre-provisioned `devuser`-owned `/var/www/yv-chat`, then atomically
   prepares its `current` link from the current and two previous immutable images,
   retaining older files for no more than seven days;
8. checks the direct API loopback, then rolls out the frontend and waits for health;
9. checks the frontend loopback and records the deployed immutable tag.

The VPS does not build images. Normal application rollout does not reload system
Nginx because its stable loopback upstream addresses do not change.
Keeping the previous frontend alive until the replacement API is healthy prevents
an auto-updating PWA from reloading into the expected API recreation/502 window.
Keeping recent content-hashed `/_nuxt` files behind the exact Nginx alias
`/var/www/yv-chat/current` also lets a prompt-mode installed PWA finish running its
previous shell or display the explicit update prompt after rollout. The directory
contains public regular build artifacts only, removes symlinks before publication,
and is bounded by both release count and age. Nginx never exposes the parent as a
generic filesystem root.

## Server secrets and non-secret runtime settings

`/home/devuser/yv-chat/.env` exists only on the server, belongs to `devuser` and has
mode `0600`. Never print, copy back or commit it. Initial setup as `devuser`:

```bash
cd /home/devuser/yv-chat
chmod 700 deploy/bootstrap-server.sh
./deploy/bootstrap-server.sh
```

The script uses `openssl rand` without printing values and creates `.env` plus a
one-time `.bootstrap-admin.env`. The first deploy consumes the latter and renames it
to `.initial-admin-credential`; retrieve it over trusted SSH, sign in, change the
password, then delete the file.

The same bootstrap generates one P-256 VAPID pair with OpenSSL. `.env` stores
`VAPID_PUBLIC_KEY`, secret `VAPID_PRIVATE_KEY`, `VAPID_CONTACT`, bounded push TTL and
provider timeout. Compose requires all three identity values before API rollout. Never
print or copy the private value; rotating it invalidates existing browser subscriptions,
so rotation requires users to enable notifications again on each device.

Native push включается независимо для каждого provider. APNs требует server-only key
ID, team ID, bundle ID и base64 полного `.p8` PEM; FCM требует project ID,
service-account email и base64 private-key PEM. Эти значения добавляются в mode-0600
`.env` вручную и никогда не генерируются/печатаются deploy workflow. Неполный комплект
fail-fast отклоняется settings validation; пустой комплект оставляет provider disabled,
не влияя на Web Push. Полный setup и physical rollout gate описаны в
[native.md](native.md).

Production FCM был включён 2026-08-22 без замены application images: три `FCM_*`
значения атомарно добавлены в mode-0600 `.env` с timestamped server-side backup,
затем пересоздан только `api` на immutable
`sha-57c75332a408a1339eeb6d7d0989d6c3ac57c2d6`. Settings validation, container
health, public health/frontend, expected unauthenticated WebSocket `403` и реальный
Google OAuth2 token exchange прошли. Token и private key при проверке не выводились.
Полный delivery acceptance остаётся device-bound: signed APK должен получить runtime
notification permission и зарегистрировать настоящий FCM installation token.

Relevant non-secret ingress values are:

```text
ALLOWED_ORIGINS=["https://chat.yoowee.ru","https://chat.yoowee.com.de","https://app.yvchat.local","capacitor://app.yvchat.local"]
TRUSTED_PROXY_CIDRS=["172.30.243.1/32"]
YV_CHAT_API_BIND_PORT=18081
YV_CHAT_FRONTEND_BIND_PORT=18082
```

Production Compose передаёт exact JSON `ALLOWED_ORIGINS` frontend-контейнеру как
`NUXT_PUBLIC_DEVICE_PAIRING_ORIGINS`. Это позволяет QR scanner-у принимать pairing
между двумя официальными chat origins, не создавая cross-origin HTTP/cookie flow.
Если runtime value отсутствует, malformed или не содержит current origin, frontend
fail-closed принимает QR только своего текущего origin.

Capacitor release получает тот же exact набор во время native build. Его HTTP bridge
передаёт local app origin через `X-YV-Native-Origin`; API учитывает этот header только
когда стандартный browser `Origin` отсутствует. Оба варианта проходят одну exact
allowlist, поэтому native support не добавляет wildcard и не меняет PWA cookie flow.

Do not inspect the rest of `.env` during routine deployment. To validate without
revealing values:

```bash
test "$(stat -c '%a' /home/devuser/yv-chat/.env)" = 600
docker compose -p yv-chat \
  --env-file /home/devuser/yv-chat/.env \
  -f /home/devuser/yv-chat/compose.prod.yml config --quiet
```

Message retention settings and constraints are documented in `.env.example`.
Media defaults are 12 MiB per image, 100 MiB per video, 25 MiB per generic file and
5 GiB active uploader quota; host Nginx keeps `client_max_body_size 150m` above the
largest admitted request. Cleanup uses the same immutable backend image but a
separate bounded process; it has no public port and mounts the media volume only to
delete expired opaque storage keys.

## Host Nginx ownership

The existing system Nginx is the only public listener on `80/443` and system Certbot
owns the certificates. Production Nginx configuration is host infrastructure and is
managed manually under `/etc/nginx` by the server administrator. This repository and
the GitHub application deployment do not contain, copy, install, validate, reload,
restart or back up production Nginx configuration. `deploy/nginx/local.conf` is only
the disposable same-origin proxy used by local `compose.yml`; it is not a source for
the server configuration.

The manually maintained production ingress must preserve this application contract:

- `chat.yoowee.ru` and `chat.yoowee.com.de` terminate HTTPS and redirect HTTP;
- `/api/` and WebSocket traffic proxy to `127.0.0.1:18081` with upgrade and trusted
  forwarding headers; long-lived WebSockets must not use short ordinary HTTP timeouts;
- `/` proxies to `127.0.0.1:18082`;
- if retained cross-release assets are enabled, `/_nuxt/` serves only the public
  `/var/www/yv-chat/current/` tree;
- the device-pairing route accepts the bounded encrypted history envelope (currently
  `704k`) while the overall body limit remains compatible with application media limits;
- camera/microphone permissions, CSP, rate limits and TLS policy are reviewed manually;
- the exact location `/api/v1/call-rooms/join` (ADR-0007, `BL-086`) keeps its own
  per-IP `limit_req` zone `yv_chat_call_room_join_per_ip` (10 requests/minute,
  burst 5) and a `4k` body limit (applied 2026-12-08). It is the public guest entry
  and must not share the general API budget.
- `location = /share-target { return 303 /chat?share=unavailable; }` (`WP-162`,
  applied 2026-12-25). The installed PWA's Service Worker answers this POST on the device; the
  rule only drops the plaintext body if the worker is missing. Without it the request
  would reach the frontend container, which also redirects without reading the body, but
  Nginx could buffer the upload to disk first.

Browser cookies, Service Worker, IndexedDB and E2EE device state remain origin-scoped:
signing in on the second domain creates a separate browser session/device and does not
copy local crypto state from the first domain.

`Permissions-Policy` allows `camera`, `microphone` and `display-capture` only for the
top-level same-origin PWA because group video notes call `getUserMedia`, while call
screen sharing calls `getDisplayMedia`, after an explicit user gesture. All three
capabilities remain unavailable to cross-origin content; geolocation remains disabled.
Setting a required capture capability to an empty allowlist blocks the browser
permission prompt entirely; this is part of manual ingress acceptance, not an
application deploy check.

Never run Certbot/Nginx in the yv-chat production Compose. Never edit neighboring
`yoowee.ru` or `s3.yoowee.ru` vhosts as part of chat deployment.

Before enabling cross-release assets, the host administrator creates the public-only
asset parent without granting `devuser` general Nginx/root access:

```bash
install -d -o devuser -g www-data -m 0755 /var/www/yv-chat
```

The normal GitHub deployment has no `sudo`; it fails closed unless this directory
exists and belongs to `devuser`.

When adding or restoring a production name, manually make its ACME webroot reachable.
Issue each certificate through the existing webroot without letting Certbot rewrite
unrelated Nginx configs:

```bash
certbot certonly --webroot --webroot-path /var/www/html \
  --cert-name chat.yoowee.ru --non-interactive -d chat.yoowee.ru
certbot certonly --webroot --webroot-path /var/www/html \
  --cert-name chat.yoowee.com.de --non-interactive -d chat.yoowee.com.de
certbot certificates
nginx -t
systemctl reload nginx
```

Each resulting renewal file must contain only its own domain and the `webroot`
authenticator. A combined SAN lineage couples renewal availability and is not the
steady-state configuration.

## Safe vhost change

Record the baseline before any host-level change:

```bash
docker ps --filter name=infra- --format '{{.ID}}|{{.Names}}|{{.Status}}'
ss -lntp
nginx -t
curl --fail http://127.0.0.1:18081/api/v1/health
curl --fail http://127.0.0.1:18082/
```

Edit only the server-owned chat files with unique backups and test before reload:

```bash
cp -p /etc/nginx/conf.d/chat.yoowee.ru.conf \
  /etc/nginx/conf.d/chat.yoowee.ru.conf.before-change-YYYYMMDD-HHMMSS
cp -p /etc/nginx/snippets/yv-chat-server.conf \
  /etc/nginx/snippets/yv-chat-server.conf.before-change-YYYYMMDD-HHMMSS
# Edit only these /etc/nginx files as root.
nginx -t
systemctl reload nginx
```

After a graceful reload, use a bounded retry: an old worker can briefly serve the
previous upstream. Acceptance must cover both paths and WebSocket routing:

```bash
curl --fail --resolve chat.yoowee.ru:443:127.0.0.1 \
  https://chat.yoowee.ru/api/v1/health
curl --fail --resolve chat.yoowee.ru:443:127.0.0.1 \
  https://chat.yoowee.ru/
curl --fail --resolve chat.yoowee.com.de:443:127.0.0.1 \
  https://chat.yoowee.com.de/api/v1/health
curl --fail --resolve chat.yoowee.com.de:443:127.0.0.1 \
  https://chat.yoowee.com.de/
curl --http1.1 --include --resolve chat.yoowee.ru:443:127.0.0.1 \
  -H 'Origin: https://chat.yoowee.ru' \
  -H 'Connection: Upgrade' -H 'Upgrade: websocket' \
  -H 'Sec-WebSocket-Version: 13' \
  -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' \
  https://chat.yoowee.ru/api/v1/realtime
```

Without a valid session the last check should reach the application and return
`403`, not gateway `502`.

If acceptance fails, restore only the chat vhost, run `nginx -t`, reload and diagnose
before retrying. Do not touch other vhosts.

## Operational checks

```bash
cd /home/devuser/yv-chat
docker compose -p yv-chat --env-file .env -f compose.prod.yml ps
curl --fail http://127.0.0.1:18081/api/v1/health
curl --fail http://127.0.0.1:18082/
curl --fail https://chat.yoowee.ru/api/v1/health
ss -lntp | grep -E ':(80|443|18081|18082) '
```

Expected state:

- public `80/443` belong only to system Nginx;
- `18081/18082` listen only on `127.0.0.1`;
- no `yv-chat-*` Nginx container and no listener on `18080`;
- yv-chat PostgreSQL/API/frontend healthy and cleanup running;
- neighboring `infra-*` container IDs/statuses remain unchanged.

### Browser TLS failure and VPN/proxy fake IP

Если browser показывает `PR_END_OF_FILE_ERROR`, `ERR_SSL_PROTOCOL_ERROR` или TLS
handshake timeout, отделите origin failure от client network interception:

1. На сервере проверьте `nginx -t`, listener `:443`, SNI certificate и origin health.
2. Сравните public `A/AAAA` с адресом проблемного client. Synthetic адрес из
   `198.18.0.0/15` часто означает fake-IP DNS режима Clash/Mihomo/sing-box и не
   является адресом VPS.
3. Если proxy выдал fake-IP, но не построил tunnel, исправьте domain routing или
   добавьте `chat.yoowee.ru` в direct/fake-IP exclusion на affected device.
4. Очистите client DNS cache/reconnect proxy и повторите HTTPS health.

Нельзя отключать TLS verification, принимать подменный certificate или менять
server certificate ради client-side fake-IP. Docker container/bridge IP — отдельные
внутренние адреса и никогда не должны попадать в public DNS.

## Rollback

The remote script records the last successful tag in `.deployed-image-tag`. Failed
application rollout attempts to restore previous API/cleanup/frontend images.
Migrations must remain backward-compatible because downgrade is not automatic.

Manual image rollback stays scoped to yv-chat:

```bash
cd /home/devuser/yv-chat
IMAGE_TAG=sha-<known-good-commit> \
docker compose -p yv-chat --env-file .env -f compose.prod.yml \
  up -d --wait postgres api cleanup frontend
```

Do not reintroduce the production gateway to rollback an application image. For a
vhost regression restore only its immediate backup. Never use `docker system prune`,
`docker compose down`, `--remove-orphans` or another project's Compose files.

## Rollout records

`WP-136` asymmetric empty-target QR history sync deployed 2026-08-27 workflow
`33020753561` for commit `365e4dd`; separate CI `33020753526` also passed. Docker
stress transferred `1 000` mixed records and real Browser QR moved `100/100` MLS
messages to an empty target with `3/3` relay ACK. Both production origins returned
frontend/health HTTP `200` and expose the same exact build-time pairing allowlist
containing `chat.yoowee.ru` and `chat.yoowee.com.de`; API/frontend are healthy and
`nginx -t` succeeded. Immutable production tag is
`sha-365e4dd07224181707699f69c2d2878b7ec8c20e`.

`WP-129` retry-safe device history sync и bounded iOS date separator deployed
2026-08-26 workflow `32961867768` for commit `9d08b10`; отдельный CI
`32961867712` также прошёл. Full repository verify, dependency audit, immutable
backend/frontend builds, migrations и isolated rollout успешны. `chat.yoowee.ru` и
`chat.yoowee.com.de` вернули frontend/health HTTP `200`, корректный unauthenticated
WebSocket upgrade достиг FastAPI с ожидаемым `403`, `nginx -t` успешен, production
containers healthy. Immutable production tag —
`sha-9d08b10b6d2768eca68e218c3c996cce3de883b7`.

`WP-128` photo/sticker message gestures deployed 2026-08-26 workflow
`32902619863` for commit `e384a36`. Full repository verify, dependency audit,
immutable backend/frontend builds, migrations and isolated rollout passed.
`chat.yoowee.ru` and `chat.yoowee.com.de` returned frontend/health HTTP `200`,
unauthenticated WebSocket upgrade reached FastAPI with expected `403`, and
`nginx -t` remained successful. API, cleanup and frontend containers are healthy.
Immutable production tag is
`sha-e384a36f2bd48299fa228f226c8a788ab672b9b2`.

`WP-127` stable cached-media geometry и recoverable local history deployed
2026-08-25 workflow `32897318703` for commit `66ad43f`. Full repository verify,
dependency audit, immutable backend/frontend builds, migrations и isolated rollout
прошли. `chat.yoowee.ru` и `chat.yoowee.com.de` вернули frontend/health HTTP `200`,
unauthenticated WebSocket upgrade достиг FastAPI с ожидаемым `403`, nginx config
остался valid. Immutable production tag —
`sha-66ad43f7b192b881b169a025fb8b0ee5173de625`.

`WP-124` responsive mention suggestions deployed 2026-08-24 in workflow
`32757622621` (successful attempt 3) for commit `97ef4cd`. Repository verification,
dependency audit, immutable backend/frontend builds, migrations and isolated rollout
passed. The first two deploy attempts stopped during image pull because the VPS timed
out against GHCR; cached layers made the third retry complete without code or runtime
configuration changes. Both `chat.yoowee.ru` and `chat.yoowee.com.de` returned
health/frontend HTTP `200`. Immutable production tag is
`sha-97ef4cdde6336fb89992aa0af70d1285ee8bcc51`.

`WP-110` reaction delight, animated GIF/WebP stickers and iOS composer polish
deployed 2026-08-20 workflow `32355715677` for commit `bc083d9`; parallel CI
`32355715710` also passed. Repository verification, dependency audit, immutable
backend/frontend builds, migrations and isolated rollout completed successfully.
Both `chat.yoowee.ru` and `chat.yoowee.com.de` returned frontend and health HTTP
`200`. Immutable production tag is
`sha-bc083d99cbe5d2b6e1ab3311f1f13fbbac84e7a6`.

`WP-109` unified QR routing across trusted production origins deployed 2026-08-20
workflow `32317318386` for commit `575b1a2`. Full repository CI, dependency audit,
image builds, migration and rollout checks passed. Both public origins returned
frontend HTTP `200` and exposed the same exact runtime pairing allowlist containing
`https://chat.yoowee.ru` and `https://chat.yoowee.com.de`. Immutable production tag
is `sha-575b1a24cb0e65f972d0d64067b73354c044af10`.

`WP-108` installed-PWA zoom policy и reply-swipe overflow containment deployed
2026-08-20 workflow `32315884198` for commit `ac92a32`; отдельный CI workflow
`32315884207` также прошёл. Оба public origin вернули frontend и health HTTP `200`,
immutable production tag — `sha-ac92a32ed571c20d3b31f7a34cfc0ab39bd7ecc4`.
System Nginx и соседние сервисы не изменялись.

`WP-113` multi-device call busy race fix deployed 2026-08-20 UTC in workflow
`32417561086` for commit `c581131`. API/cleanup/frontend use immutable tag
`sha-c58113185b8b2b79dd42debbf35ce7d33f0716e0`; PostgreSQL, API and frontend are
healthy, and both production origins returned health `200`. coturn listeners on
UDP/TCP `3478` and TLS `5349` remained available. Nginx and coturn configuration
were not changed.

`WP-104` MLS-authenticated WebRTC identity и `WP-105` opt-in video calls deployed
2026-08-19 workflow `32282897389` for commit `8cabf4e`; обычный CI
`32282897451` также прошёл. Оба public origin вернули health/frontend `200`,
unauthenticated WebSocket upgrade достиг FastAPI с ожидаемым `403`, call config
сохранил `401`, а `/crypto/v8/yv_chat_openmls_provider_bg.wasm` вернул `200`,
`application/wasm` и `2214992` bytes. API/frontend запущены с exact immutable
`sha-8cabf4e76804ce334a95323aa27c842d36515a4c`, PostgreSQL/API/frontend healthy,
cleanup и отдельный coturn работают. Nginx/coturn configuration не менялась.
Physical two-device comparison-code/video acceptance остаётся обязательной.

`WP-100` voice calls were first deployed 2026-08-19 in workflow `32253791036` for
commit `67b179d`; strict post-rollout verification hardening `69d8d72` passed workflow
`32254630466`.
The separate `yv-chat-coturn` project uses pinned coturn `4.16.0-r0-alpine`, host
networking, an unprivileged process, read-only root, `64 MiB` memory/64 PID limits
and the bounded `49160:49200` relay range. External UDP STUN, TURN TLS certificate,
strict authenticated client-to-client relay self-test, both public origin health
checks and unauthenticated `calls/config` rejection passed. System Nginx and all
pre-existing `infra-*` services remained unchanged. A physical browser call between
two user devices on different real networks remains the final manual acceptance.

Initial production rollout completed 2026-08-11 in workflow `31452613018` for
commit `dffae45`: immutable images, migrations, TLS, opaque-session acceptance and
all eight pre-existing `infra-*` containers were verified.

`WP-038` migrated ingress on 2026-08-11 after container
`ca1386492b46` (`yv-chat-gateway-1`) interfered with the shared host ingress:

- API/frontend were first recreated with direct loopback binds and checked before
  Nginx reload;
- system Nginx vhost passed syntax test and public acceptance;
- observed API peer `172.30.243.1` exactly matches trusted `/32`;
- an unauthenticated valid WebSocket upgrade reached FastAPI and returned `403`;
- 40 parallel HTTPS health requests succeeded;
- old gateway was removed only after success;
- `yoowee.ru` remained `301/302`, `s3.yoowee.ru` retained its `403` response, and
  every baseline `infra-*` container kept the same ID and remained `Up`.
