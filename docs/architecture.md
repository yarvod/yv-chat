# Architecture

Этот документ описывает целевую архитектуру `yv-chat`, действующие границы ответственности и правила её изменения. Он восстановлен из исходной полной спецификации `README.md` (`b8350e7`) и согласован с обязательными инструкциями `AGENTS.md`.

`AGENTS.md` остаётся нормативным источником для coding agents и security-инвариантов. Этот документ объясняет устройство системы и причины решений. Текущая реализация планируется через `workplan.md`, будущие результаты — через `backlog.md`.

## 1. Назначение и ограничения

`yv-chat` — закрытый self-hosted мессенджер примерно для 10–15 доверенных пользователей.

Приоритеты:

1. correctness;
2. security;
3. maintainability;
4. simplicity;
5. низкое потребление ресурсов небольшого VPS.

Система должна поддержать:

- Nuxt PWA для desktop/mobile browser;
- закрытое admin-controlled создание пользователей;
- несколько устройств на пользователя;
- text/images/video/files как E2EE ciphertext;
- realtime delivery, offline sync и локальную историю;
- server TTL для сообщений/медиа;
- Web Push;
- production deployment через Docker Compose + Nginx;
- позже — WebRTC calls с coturn fallback.

Проект намеренно не рассчитан на гипотетический большой scale. Kafka, RabbitMQ, Redis, Celery, Kubernetes, MinIO, Elasticsearch, service mesh, отдельный API gateway и microservices запрещены без доказанной текущей потребности и отдельного архитектурного решения.

## 2. System context

```text
┌──────────────────────────────────────┐
│ Nuxt PWA                             │
│ Vue / TypeScript                     │
│ UI → services → API/crypto/storage   │
│ IndexedDB + OPFS + Service Worker    │
└──────────────────┬───────────────────┘
                   │ HTTPS / WSS
                   ▼
┌──────────────────────────────────────┐
│ Nginx                               │
│ TLS, reverse proxy, upload limits,  │
│ security headers, trusted forwarding│
└──────────────────┬───────────────────┘
                   ▼
┌──────────────────────────────────────┐
│ Single FastAPI application          │
│ REST, auth, sync, WS, push dispatch │
└──────────────┬───────────────┬───────┘
               │               │
               ▼               ▼
┌──────────────────────┐  ┌─────────────────────┐
│ PostgreSQL           │  │ LocalMediaStorage   │
│ server sync truth    │  │ /data/media         │
│ within retention     │  │ encrypted blobs only│
└──────────────────────┘  └─────────────────────┘
               ▲               ▲
               └──── cleanup ──┘
```

Future calls:

```text
FastAPI/WebSocket signaling
             │
             ▼
WebRTC peer ←────────→ WebRTC peer
             └─ TURN/coturn fallback
```

FastAPI никогда не проксирует call media как обычный HTTP/WebSocket payload.

## 3. Deployment model

MVP production topology:

```text
nginx
api
postgres
cleanup
```

Позже допускается `coturn`. Снаружи публикуются только HTTPS/WSS и необходимые TURN ports. PostgreSQL не публикуется в интернет.

Первичное media storage — локальный volume `/data/media`. MinIO на том же VPS не создаёт независимый failure domain и не используется. Внешний S3-compatible storage добавляется только при реальной потребности: несколько backend hosts, недостаток диска, durable media, отдельный failure domain или lifecycle/replication.

Целевой VPS мал: ориентир 2 GB RAM и 30–40 GB диска. Любая новая инфраструктура оценивается по idle RAM, disk overhead и operational complexity.

## 4. Backend dependency direction

```text
presentation ─────→ application ─────→ domain
                         ▲
                         │ implements ports
infrastructure ──────────┘

bootstrap/composition root wires all layers
```

Backend package layout следует capabilities и dependency rule:

```text
application/
├── accounts/          # bootstrap, invitation, activation/recovery operations
├── sessions/          # login/authenticate/logout + session policy
├── devices/           # list/rename/revoke/event queries
├── security_events/   # cross-capability retention policy
└── ports/
    ├── identity/      # user/token/device/session/event/UoW protocols
    └── conversations/ # aggregate repository and transaction protocols

infrastructure/persistence/
├── models/            # one ORM model per module
├── repositories/      # one adapter per aggregate + pure mappers
├── identity_uow.py    # transaction assembly only
├── conversation_uow.py
└── database.py        # engine/session factory

bootstrap/providers/
├── settings.py
├── persistence.py
├── adapters.py
├── accounts.py
├── sessions.py
└── devices.py
```

`import-linter` исполняет dependency rule в CI: domain не знает другие слои, application не знает infrastructure/presentation/bootstrap, infrastructure не знает delivery/composition.

### Domain

Содержит entities, value objects, invariants и domain errors.

Domain не зависит от FastAPI, Pydantic transport DTO, SQLAlchemy, PostgreSQL, HTTP, WebSocket, Docker, filesystem/S3 SDK или конкретного crypto provider. Время, идентификаторы и state transitions передаются явно. Загруженная из БД entity проходит те же инварианты, что новая.

### Application

Содержит один use case на одну операцию, typed Command/Query/Result, ports и orchestration.

Application может зависеть от domain, но не от concrete infrastructure. Transaction boundary соответствует application operation. Authorization и business policy выполняются здесь или в domain, а не в route/repository.

Порты узкие и выражают потребности use case: `Clock`, password/session credential services, repositories, `MediaStorage`, push provider. Generic CRUD escape hatch не используется.

### Infrastructure

Содержит SQLAlchemy repositories/UoW, PostgreSQL adapters, password hashing, filesystem/S3 adapters, push sender и другие внешние реализации.

ORM models не выходят наружу. Repository маппит ORM ↔ domain/application DTO. Infrastructure не переносит business authorization в SQL helper только ради удобства.

### Presentation

FastAPI route:

1. валидирует untrusted transport input;
2. получает authenticated principal;
3. создаёт Command/Query;
4. вызывает один use case;
5. переводит typed result/error в HTTP/WS response.

Route не выполняет SQL, TTL calculation, membership business rules, crypto operations или push dispatch.

### Bootstrap

Единственный composition root читает typed settings, а Dishka явно связывает ports с concrete adapters и управляет lifecycle. `os.getenv()` не разбрасывается по модулям. Runtime dependencies constructor-injected; скрытых mutable globals и service locator через `request.app.state` нет.

Scope contract:

```text
Dishka APP scope
├── AppSettings
├── AsyncEngine / async_sessionmaker
├── IdentityUnitOfWorkFactory
├── Clock / password / credential adapters
└── immutable timing policies

Dishka REQUEST scope
└── typed application use cases

application operation
└── fresh UnitOfWork created by the use case
```

FastAPI handlers получают только нужные им зависимости через `FromDishka`; агрегат «все сервисы приложения» не передаётся. Dishka остаётся bootstrap/presentation detail: domain и application не импортируют DI framework. Request scope не заменяет transaction boundary — каждый use case сам открывает отдельный UoW, поэтому authentication и последующая command в одном HTTP request не делят скрытую транзакцию. HTTP app и bootstrap-admin CLI используют один production graph; отдельной ручной CLI-сборки adapters нет.

## 5. Code design contract

- transport DTO, application DTO, domain entity и ORM model — разные понятия;
- explicit types вместо unstructured dictionaries;
- typed application/domain errors вместо stringly `Exception`;
- async только для настоящего async I/O, blocking password hashing вынесен из event loop;
- timezone-aware UTC и `Clock` для expiry/TTL/cleanup;
- repository не делает скрытый commit;
- методы чтения не имеют неожиданных writes/notifications;
- нет junk-drawer `utils.py`/`helpers.py`;
- абстракция создаётся для существующей boundary/двух consumers, не «на будущее»;
- happy path use case читается сверху вниз;
- tests проверяют публичное поведение и security invariants.

Schema change всегда включает domain/application impact, ORM mapping, repository behavior, новую Alembic migration и tests. Уже применённые production migrations не переписываются.

## 6. Frontend architecture

```text
presentation (Nuxt pages/layouts/components/composables)
                         ↓
application (operations/state coordinators/ports)
                         ↓
domain (account, device, conversation, message models/invariants)

infrastructure (HTTP, browser capabilities, IndexedDB, OPFS, crypto, push)
                         └──────── implements application ports

plugins / composition root → creates app-scoped implementations and injects ports
```

Vue components отвечают за rendering и interaction. Они не реализуют crypto primitives, raw fetch, IndexedDB migrations, OPFS access, sync reconciliation или push protocol.

Рекомендуемая физическая структура развивается по реальным capabilities, а не
по одному giant service-файлу:

```text
app/
├── domain/
│   ├── accounts/
│   ├── devices/
│   └── messaging/
├── application/
│   ├── auth/              # operations + app state
│   ├── accounts/          # admin/profile operations
│   ├── conversations/     # focused group/member operations
│   ├── messaging/         # sync/send orchestration
│   └── ports/             # http-agnostic browser/storage/capability contracts
├── infrastructure/
│   ├── http/              # DTO, parsers, same-origin adapters
│   ├── browser/           # device info, theme, haptics, clipboard
│   └── persistence/       # IndexedDB/OPFS adapters when implemented
├── presentation/
│   └── composables/       # Vue/Nuxt bindings to application operations
├── layouts/
├── pages/
├── components/
└── plugins/               # Nuxt app-scoped composition root
```

`domain` не импортирует Vue/Nuxt/browser API. `application` может импортировать
domain и объявляет узкие ports. Infrastructure импортирует contracts/models,
но presentation не создаёт concrete adapters самостоятельно. Nuxt plugin —
единственный composition boundary; state не хранится module-global singleton,
который мог бы пересекать SSR requests.

Проект является browser-first installed PWA с будущими IndexedDB/OPFS и WASM
crypto dependencies, поэтому client rendering задаётся явно. Route middleware
опирается только на app-scoped auth state: logged-out routes не открывают private
screens, admin UI скрывается для обычного пользователя, но backend authorization
всегда остаётся authoritative.

Production build prerender-ит `/` и включает этот exact HTML вместе с hashed client
chunks в Workbox precache; navigation fallback никогда не должен ссылаться на shell,
которого нет в precache manifest. Поэтому установленная PWA может выполнить cold
reload любого same-origin client route без доступного frontend container.

Последний подтверждённый `CurrentAccount` является bounded offline projection, а не
auth credential. Он хранится в отдельной IndexedDB под non-extractable AES-256-GCM
key и открывает только уже локально доступные encrypted snapshot/archive/media после
transient network failure. Успешные login/`/me`/profile/device operations обновляют
projection; authoritative `401`, logout, session expiry и security reset очищают её.
Opaque HttpOnly session cookie по-прежнему не читается и не копируется JavaScript.
Offline UI не разрешает server-only действия и не обещает наличие media, которое
устройство никогда не загрузило или уже evict-нуло из bounded cache.

### Messenger viewport и interaction model

Authenticated `product-shell` ограничен ровно `100dvh` и не отдаёт высоту длинному
content. Обычные settings/admin pages скроллят `.product-content`, а chat workspace
получает `height: 100%`, `min-height: 0` и `overflow: hidden` на каждом grid boundary.
Внутри messenger скроллятся только `.conversation-list` и `.message-timeline`;
desktop rail/sidebar, conversation header, security state и composer остаются в
своих grid rows. `overscroll-behavior: contain` не передаёт scroll наружу.

Desktop использует split view с bounded sidebar. Mobile использует master/detail:
выбранный conversation хранится как несекретный UUID в query `/chat?conversation=…`.
Первый переход из list создаёт history entry, переключение между разговорами заменяет
его, browser Back возвращает list. На list global bottom tabs занимают отдельный
safe-area-aware viewport slot; внутри conversation они скрываются, поэтому composer
остаётся у visual viewport и при уменьшении высоты software keyboard.
Пока app layout жив, переход на Settings сохраняет exact последний chat query как
target вкладки «Чаты». `/chat` является kept-alive page: message-relative anchor
flush-ится при route deactivation, а cached `MessagePanel` при activation явно
восстанавливает его после возврата DOM. Это обязательно даже без нового page instance,
поскольку WebKit может сбросить `scrollTop` отсоединённого container. Singleton
snapshot store дополнительно сериализует save/load для cold page recreation.

Компонент не вычисляет grouping inline: pure typed `buildTimelineLayout` создаёт day
separators и объединяет соседние сообщения одного sender только в пятиминутном окне.
Scroll coordinator проверяет позицию до DOM update: initial load и собственная отправка
следуют вниз, но входящее сообщение во время чтения истории сохраняет `scrollTop` и
показывает explicit scroll-to-latest action. Composer ограниченно растёт до 128 px;
Enter отправляет, Shift+Enter добавляет строку, IME composition никогда не вызывает
преждевременную отправку.

Message-relative viewport является durable local intent, а не абсолютным `scrollTop`.
Cold reload читает из encrypted IndexedDB bounded окно `49 before + target + 50 after`;
при archive miss тот же window запрашивается у server. Timeline скрыт до первой exact
расстановки и programmatic restore всегда использует instant scroll. Hidden mobile
pane с нулевой высотой не имеет права вычислять или сохранять anchor. Push/deep-link
остаётся pending, пока target row не появился в DOM с небольшим контекстом с обеих
сторон, поэтому sparse latest cache не считается готовым target window.
`atLatest=true` является отдельным live-tail intent: при mount или KeepAlive activation
он всегда открывает текущий конец, даже если сохранённый message ID уже не последний.
Exact `messageId + offset` применяется только при `atLatest=false`. На route boundary
фактическая DOM-позиция приоритетнее более раннего debounced capture; последний живой
capture остаётся fallback для уже скрытого/deactivated pane.

History size не определяет стоимость initial render: latest/anchored fetch содержит не
более 100 rows, reactive timeline ограничен 300 rows, encrypted archive — 2000 rows.
Pagination расширяет окно по требованию; Vue никогда не монтирует lifetime history
целиком. Уже подготовленные неизменившиеся envelopes переиспользуются, чтобы merge
local/server window не запускал повторную дешифровку тех же ciphertext.

Reusable typed SVG icons, local conversation search, circular avatars, time/unread/
presence metadata и compact grouped bubbles являются presentation деталями. Они не
добавляют network state или crypto logic в Vue components. Physical acceptance для
`WP-041` проверяет desktop `1440×900`, mobile `390×844`, keyboard-sized `390×500`,
long sidebar/timeline и неизменные координаты header/composer после internal scroll.

Multi-message selection также остаётся transient presentation state. В clipboard
formatter разрешены только уже подготовленные `contentState=available` timeline
views: display name участника, локальная дата/время, `displayBody` и безопасные
видимые labels вложений/звонков. Formatter не читает ciphertext, attachment secrets
или unavailable placeholders; selection не сохраняется в IndexedDB/localStorage,
не синхронизируется и очищается при смене разговора. Forward/delete selected требуют
отдельных application/server contracts и не выводятся как неработающие UI actions.

Reaction actor details входят в существующее message context menu, а не создают
отдельный profile/directory surface. Presentation разворачивает authorized aggregate
в строки `emoji + display name + username + avatar initial` через уже загруженный
conversation roster. Длинный footer имеет собственную bounded высоту и vertical
scroll; menu остаётся внутри desktop/mobile viewport. Для сообщения без реакций
footer отсутствует, а quick/expanded reaction palettes и остальные actions не
меняют поведение.

Conversation profile открывается по всей identity-зоне header в отдельной responsive
panel, а не разрастается внутри `MessagePanel`: desktop использует bounded side sheet,
mobile — full-height surface с safe-area и собственным scroll. Direct profile
показывает только уже доступные conversation-member metadata и best-effort presence;
group дополнительно получает intent callbacks rename/add/remove/leave, а реализации
остаются в `application/conversations` и вызывают typed `MessagingGateway`. После
successful mutation `useMessenger` заменяет authoritative conversation DTO и сохраняет
encrypted snapshot; другой device сходится через durable `conversation_updated` +
cursor catch-up.

Общая медиатека является client-side projection доступной retained history, а не
новым server metadata index. `ConversationHistory` bounded-сканирует до 2 000
последних envelopes, обогащает server rows сохранённым внутри encrypted archive
`localPlaintext`, затем protocol adapter декодирует attachment metadata. Поэтому
direct filename/MIME/kind и file secret не раскрываются backend. При offline failure
допустим bounded fallback на encrypted local archive; download всё равно проходит
через существующие media cache, TTL, membership и direct attachment cipher boundaries.
Каждый media item хранит source message ID/sequence только в transient view state;
переход использует обычный bounded target history window и highlight, не lifetime
timeline render.

Transport flow разделён явно:

```text
HTTP response (`unknown`)
→ infrastructure runtime parser / transport DTO
→ application result
→ domain model or bounded view state
→ presentation
```

Theme, haptics, clipboard и device detection — browser capabilities, а не
component helpers. Для них допустимы маленькие ports, потому что уже существуют
реальные production/non-browser-test implementations. Theme/haptics preferences
не являются secrets и могут храниться в `localStorage`; auth credentials,
passwords, activation/reset tokens и crypto material там запрещены.

Копирование изображения также проходит через clipboard port: presentation передаёт
pending blob из существующего authorized attachment-loading boundary, чтобы browser
мог вызвать `Clipboard.write()` в пределах user activation. Infrastructure локально
создаёт portable PNG representation для non-PNG media; plaintext не отправляется на
server и не сохраняется как новый cache или durable state.

Device label вычисляется автоматически и остаётся только best-effort metadata:
browser family + OS family + device class, bounded до API limit. User-Agent и
Client Hints не дают authorization claims и не являются доказательством модели
устройства. Exact model может быть неизвестна; settings позволяют дать понятное
display name вручную уже после входа.

Semantic haptic intent (`selection`, `success`, `warning`, `error`, `sent`)
отделён от конкретного механизма. Web adapter может использовать
`navigator.vibrate` при поддержке и включённой preference, иначе обязан быть
no-op. Web/PWA не утверждает, что получил прямой доступ к Apple Taptic Engine.
Частые message interactions могут вызывать тот же semantic port, но не
обходят preference и не вызывают raw browser API из component.

Capacitor wrapper сохраняет тот же Nuxt application/presentation код и выбирает
platform adapters только в composition root. Production native shell всегда грузит
локальный versioned web bundle; Capacitor `server.url` не является deployment
механизмом. Native bundle обращается к explicit HTTPS API origin через native
HTTP/cookie bridge, сохраняя revocable opaque `HttpOnly` session и double-submit
CSRF, а realtime использует тот же remote WSS endpoint. Android WebView не может
приложить `SameSite=Strict` API cookie к cross-site JavaScript WebSocket из
`https://app.yvchat.local`, поэтому Android composition root выбирает отдельный
native realtime adapter. Он читает matching cookie только внутри CookieManager,
разрешает только `wss` exact `/api/v1/realtime` без query/credentials/fragment,
передаёт exact local app `Origin` и никогда не возвращает cookie JavaScript. Web/PWA
оставляют browser WebSocket, пустой API origin и relative same-origin transport;
iOS требует эквивалентный native cookie-aware adapter до production realtime
acceptance. Backend разрешает только exact configured
browser/native origins; wildcard, bearer в URL и WebSocket query token запрещены.
Для native HTTP bridge composition root передаёт local WebView origin в
`X-YV-Native-Origin`, потому что bridge не гарантирует browser `Origin`. Сервер
рассматривает этот header только когда стандартный `Origin` отсутствует; стандартный
header имеет приоритет, а выбранное значение всё равно сравнивается с exact allowlist.
Web/PWA не отправляют native header и сохраняют прежнюю same-origin boundary.

Native installation identity зафиксирована как `de.com.yoowee.chat` для Capacitor,
Android package/namespace и iOS Bundle ID. Identity не является network origin и не
выбирает API host. Signed Android update совместим с существующей installation только
при неизменных application ID + signing certificate и строго большем versionCode;
эти значения являются release governance state, а не runtime config. Self-managed
private signing key существует вне repository/CI artifacts, workflow получает его
только как encrypted GitHub Secret и публикует проверенный APK + checksum по exact
SemVer tag из `main`. Debug certificate не входит в production signing lineage.

Native haptics/system bars/keyboard/app lifecycle реализуются маленькими adapters.
На Android отступы системных панелей задаёт только `SystemBars` (CSS insets), поэтому
`Keyboard.resizeOnFullScreen` не включается. Тему окна, WebView и панелей приложение
передаёт через `CapacitorSystemUi`: `SystemBars` меняет значки, собственный plugin
`AppSurface` — фон, и он же снимает заставку по готовности первого экрана или через 2,5 с.
Цвета `values*/colors.xml` повторяют `SYSTEM_BAR_COLORS`; это проверяет тест `capacitor`.
APNs/FCM transport использует provider-specific device destinations и generic opaque
routing payload, не подменяя sync или E2EE. CallKit/PushKit VoIP и Android Telecom
остаются отдельной capability: обычный incoming-call notification не считается
полноценным системным звонковым surface и не разрешает server-readable call metadata.

Native call-audio adapter владеет только platform audio session/focus, системным
receiver/speaker route и proximity lifecycle. Его port не принимает API/session/
device/call IDs, SDP, media, crypto state или plaintext. `RTCPeerConnection`, TURN,
signaling и MLS call identity остаются общими WebView services; plugin активируется
только после разрешённого microphone capture и освобождается во всех terminal paths.
На web/PWA этот port отсутствует, поэтому browser `setSinkId` path и Service Worker
не получают native side effects.

Native WebView storage является отдельным origin-scoped device store. MLS provider
state, conversation crypto checkpoints, archive/outbox/snapshot keys и encrypted
records остаются в IndexedDB с non-extractable WebCrypto keys внутри application
sandbox; PWA storage с ними не объединяется. OPFS используется capability-first,
а existing encrypted bounded IndexedDB blob store остаётся fallback. Android cloud
backup выключен, чтобы OS restore не разрывал lifecycle ciphertext и origin keys.
Uninstall/clear-data считается потерей локального device state и восстанавливается
trusted-device protocol, а не скрытым копированием signer/provider/wrapping keys.

Invite/reset secret разрешён в URL только после `#`: fragment не отправляется
серверу. Activation/reset page извлекает его один раз, немедленно вызывает
`history.replaceState` для очистки address bar и хранит значение только в памяти
до submit/unmount. Query parameters для credentials запрещены.

TypeScript strict. Не использовать необоснованные `any`, `@ts-ignore`, broad casts или non-null assertions. API response остаётся untrusted до parsing/validation на boundary.

Auth credential никогда не хранится в `localStorage`/IndexedDB: browser session находится в `Secure`, `HttpOnly`, `SameSite=Strict`, `Path=/`, no-`Domain` cookie.

Реализованный frontend transport состоит из трёх явных boundaries:

```text
Vue app → useAuth state machine → auth service → same-origin API adapter
                                              └→ runtime response parsers
```

API adapter всегда использует относительный `/api/v1/...` URL и `credentials: include`. Для state-changing HTTP вызовов он читает только публичный CSRF cookie `__Host-yv_csrf` и передаёт его в `X-CSRF-Token`; opaque session cookie остаётся недоступной JavaScript. Ошибки HTTP, сети и malformed JSON различаются typed error kind. Runtime parsers допускают в reactive state только явно проверенные account fields. Password очищается из component state до ожидания network response и не попадает в persistent storage или rendered error.

Auth composable моделирует только конечные состояния `booting`, `signed-out`,
`submitting`, `authenticated`, `offline`. `401` означает signed-out/revoked
credential, network failure даёт retry без ложного logout. Явный logout очищает
authenticated client state только после успешного server response; при потере сети
UI остаётся authenticated и честно сообщает, что session/device не были отозваны.
Следующие conversation/sync services используют тот же transport и собственные
typed parsers вместо raw `fetch` в components.

iOS Home Screen Web App является отдельной browser installation: начиная с iOS 17.2
она может получить копию Safari auth cookie при установке, но не Safari IndexedDB.
Поэтому наличие valid session и server crypto identity не доказывает наличие
device-local MLS vault в текущем storage container. При registered identity + missing
vault client fail-closed предлагает password-confirmed re-enrollment: обычный login
создаёт новую device/session и заменяет cookie только текущего Web App container,
не вызывая logout/revoke старой Safari session. Silent regeneration public identity
под прежним `device_id` запрещена. Origin storage запрашивает persistence
best-effort, но correctness не полагается на предоставление этой platform guarantee.

Foreground realtime также отделён от Vue components. `BrowserRealtimeGateway`
создаёт только same-origin `/api/v1/realtime` URL без query credential, строго
разбирает закрытый набор frames и отвечает на application-level ping. Application
`RealtimeSyncService` владеет единственным connection lifecycle, bounded
deterministic reconnect и редким 30-секундным fallback poll. Любой `hello`,
durable hint или reconnect вызывает тот же cursor catch-up; повторные wake-ups
coalesce, но не заменяют `/sync`. `ChatWorkspace` только запускает/останавливает
service вместе со своим lifecycle.

Messaging UI разделён на typed transport parsers/services, application-level
message protection, `useMessenger` orchestration и небольшие chat components.
Authenticated `GET /api/v1/users` проходит через отдельный `ListUserDirectory` use
case и `UserRepository.list_active`; наружу выходят только `user_id`, `username`,
`display_name`. SQLAlchemy, admin status, activation/password/session fields не
пересекают boundary.

Frontend initial catch-up использует race-free порядок:

```text
capture stream cursor baseline
→ fetch directory/conversations/active timeline snapshot
→ poll events strictly after baseline
```

Событие, появившееся до baseline, уже покрывается последующим snapshot; событие после baseline будет применено poll. `reset_required` аналогично фиксирует server cursor до full resource reload. Timeline объединяет messages по stable ID и сортирует только по authoritative server `sequence`.

Hydrated cache paint не доказывает полноту archive относительно сохранённого cursor:
browser может сохранить snapshot DB и частично потерять либо временно заблокировать
отдельную message DB. Поэтому active latest window всегда сверяется через history API,
а non-latest viewport — через exact server window вокруг message anchor, до cursor
catch-up. Server page добавляет/заменяет stable rows, но отсутствие старой local row в
текущем retention page не является удалением без tombstone. Если archive временно
недоступен, fallback cursor poll повторяет ту же authoritative reconciliation; cursor
snapshot сохраняется только после успешного archive состояния.

Frontend message protection boundary асинхронный, чтобы Rust/WASM adapter не менял
application/UI contract. Application policy выбирает outgoing version только по
authoritative conversation type: `direct → 2`, `group → 1`.
`ProtocolMessageProtection` затем выбирает adapter только по точному
`protocol_version`: unknown versions запрещены, duplicate registrations ошибочны,
а недоступный MLS v2 завершается `provider-unavailable`. Silent fallback
v2/unknown/corrupt envelope в v1 отсутствует. Outbox сохраняет уже выбранную version
и exact crypto binding; retry не может сменить protocol.

Текущий временный group protocol v1 кодирует UTF-8 в canonical base64
для совместимости с transport, но это **не шифрование и не E2EE**: backend может
прочитать содержимое group message. Group UI показывает постоянное предупреждение.
Adapter возвращает typed corruption error при
malformed base64/UTF-8. Application готовит отдельный `TimelineMessage`: Vue видит
только `available/deleted/unavailable`, bounded display text и protection metadata,
не импортирует crypto adapter и не декодирует ciphertext. Decrypted content живёт
только в reactive in-memory timeline; transport/domain DTO и persistence остаются
opaque DTO shape. Synthetic adapter остаётся только для groups и historical rows до
`BL-051`; E2EE claim относится исключительно к direct v2 conversations.

## 7. Identity, devices и sessions

`User` и `Device` — разные сущности. Один пользователь имеет несколько browser installations/physical devices. Device-specific state включает session, crypto identity, push subscription и last-seen metadata.

Public registration отсутствует:

```text
initial admin bootstrap
        ↓
admin creates standalone invitation (no pseudo-user)
        ↓
one-time hashed registration secret
        ↓
user chooses unique username/display name + Argon2id password
        ↓
account + device + opaque session are committed atomically
```

Versioned account lifecycle transport:

```text
active admin session
  ├── /api/v1/admin/invitations
      ├── create standalone invitation → plaintext secret returned once
      ├── list safe metadata/status without secret or digest
      └── revoke active invitation immediately
  └── /api/v1/admin/users
      ├── list bounded activated/legacy account state
      ├── reissue → previous unconsumed secrets revoked atomically
      ├── deactivate → all target sessions/devices revoked atomically
      └── password-reset → target sessions/devices revoked + secret returned once

invited user
  ├── /api/v1/auth/register → one-time secret + chosen identity + new password
  │   └── protected session cookies returned without a second login
  └── /api/v1/auth/activate → legacy user-bound invitation compatibility

activated user after admin recovery action
  └── /api/v1/auth/reset-password → separate one-time secret + new password
```

`registration_invitations` существует отдельно от `users`: label/creator/TTL и
взаимоисключающие `used_at`/`revoked_at` управляются администратором, а
`registered_user_id` появляется только при успешном consume. Plaintext secret
возвращается только один раз; persistence и list DTO содержат только digest либо
безопасную metadata соответственно. URL использует fragment, который PWA удаляет из
address bar и держит только в памяти до HTTPS body; token input в DOM отсутствует.
Case-insensitive username uniqueness обеспечивается PostgreSQL и transaction: conflict
не потребляет invitation. Token/state проверяются до Argon2id, поэтому invalid abuse
не запускает дорогой password hash. Exact Nginx location `/api/v1/auth/register`
имеет отдельный per-IP rate limit/малый body limit и не влияет на другие API routes или
virtual hosts; volumetric DDoS всё равно требует upstream filtering.

Legacy activation-token persistence различает `used_at` и `revoked_at`; уже выпущенная
user-bound ссылка может быть принята новым экраном с выбранной пользователем identity
либо прежним `/auth/activate` до compatibility cleanup. List/update DTO не содержат
password hash или activation digest. Reactivation через admin API разрешена только
account с уже настроенным password; первоначальное приглашение нельзя обойти
выставлением `is_active`.

Password recovery purpose-bound и не переиспользует activation credential. `password_reset_tokens` хранит только SHA-256 digest, TTL и взаимоисключающие `used_at`/`revoked_at`; row lock делает consume single-use при concurrent requests. Admin не задаёт чужой пароль: выдача reset-link немедленно завершает все target sessions/devices, пользователь сам задаёт новый Argon2id password, а blocked account не активируется скрыто. Admin self-reset запрещён этим transport и выполняется через authenticated step-up current-account flow. Typed `password_reset_issued`/`password_reset_completed` events не содержат secret или password.

Browser auth использует opaque random credential + server-side state, потому что продукту нужны instant revoke, active-device list и logout-all-others. JWT не добавляется без реальной distributed/resource-server причины.

Сервер хранит только SHA-256 lookup digest 256-bit session credential. Session связана с user + device и имеет:

- idle expiry;
- immutable absolute expiry;
- revocation;
- throttled `last_seen_at`/idle touch;
- atomic credential rotation;
- short previous-token grace для concurrent requests;
- revoke при replay предыдущего credential после grace.

IP, GeoIP, User-Agent, Client Hints, OS/browser version и device model — только approximate/risk metadata. Их изменение само по себе не отзывает session и не даёт authorization. Client IP берётся только из socket peer/trusted reverse-proxy chain.

Cookie-authenticated writes требуют exact allowed `Origin` и CSRF protection. Credential не принимается из URL, body, `Authorization`, `localStorage` или WebSocket query string.

Active-device API выводит только non-revoked/non-expired sessions текущего пользователя, сервером отмечает current session и позволяет rename, revoke одной не-current device-bound session или atomic revoke-all-others. Ownership всегда ограничивается authenticated `user_id`; guessed foreign UUID возвращает тот же not-found outcome. Typed security events (`login`, `logout`, credential replay и device actions) содержат только opaque IDs/timestamps, имеют configurable bounded retention и не принимают free-form payload.

Frontend security center реализует те же операции через отдельный
`AccountSecurityGateway`: infrastructure runtime-validates device/event/profile
DTO, application предоставляет небольшие intent-level use cases, а settings
components отвечают только за формы и подтверждения. Current device помечается
сервером и не получает revoke action. Rename/revoke/revoke-others обновляют
authoritative list после response. IP показывается только как приблизительный
контекст. Event UI принимает закрытый набор typed event names и не ожидает
free-form payload.

QR device linking — отдельный passwordless bootstrap поверх того же opaque-session
model. Для new-device enrollment он не переносит существующую session/device identity;
для explicit existing-device sync он лишь связывает две уже существующие boundaries.
`device_pairings` хранит
durable monotonic state, exact trusted session/device binding, TTL и только SHA-256
digests двух независимых 256-bit values: scan capability из QR и candidate proof,
который в QR не попадает. Request создаёт новый компьютер, который показывает QR
доверенному телефону; offer создаёт доверенный компьютер, чей QR сканирует новый или
уже авторизованный телефон. Anonymous offer scanner использует proof-preimage и после
approval создаёт новую Device/Session. Authenticated same-account scanner определяется
server-side по HttpOnly session, сохраняет exact existing candidate session/device и
после approval не создаёт новую identity. До explicit approval exact active trusted
session и candidate binding не авторизуются. Для нового candidate proof одноразово
становится первым opaque session credential; потерянный HTTP response можно повторить
без хранения plaintext credential на server и без duplicate device. Browser держит
proof только в памяти/`sessionStorage` незавершённого flow и удаляет после установки
HttpOnly cookie; `localStorage`/IndexedDB/URL запрещены. Подробнее: ADR-0003.

QR pairing bootstrap не копирует signer, provider state или archive/storage key. New
device flow создаёт независимую authenticated device boundary; existing-device flow
сохраняет обе существующие boundaries и только выдаёт bounded relay authorization.
Следующий background slice
добавляет leaf стандартным MLS Commit/Welcome, а history slice переносит только
доступные canonical records стандартными MLS application `PrivateMessage`.
PostgreSQL state переживает API restart; polling является latency mechanism, а не
источником correctness. Компьютер всегда display, телефон scanner; камера внутри PWA
имеет paste/manual fallback, а обычная iOS Camera landing не получает trust сама.

History synchronization имеет server-arbitrated single-flight boundary по
`(user_id, least(device_a, device_b), greatest(device_a, device_b))`. Частичный
unique index разрешает только один authorized и не отменённый relay для такой пары,
а advisory transaction lock сериализует approval, supersede, relay access и cancel
до проверки этого инварианта. Новый approved QR атомарно помечает предыдущий relay
той же пары отменённым; migration сохраняет старые pairing rows как audit trail, но
оставляет active только latest. Это не global worker queue: PostgreSQL хранит
coordination state, а каждый client выполняет не более одной локальной MLS/history
pipeline одновременно и дедуплицирует legacy jobs по owner/current/target device.

Любая из двух exact bound active sessions может идемпотентно установить
`history_sync_cancelled_at`. После этого все relay endpoints возвращают terminal
`410`, поэтому peer прекращает transfer при следующем poll; guessed third device
получает indistinguishable not-found. Cancel не отзывает session/device, не удаляет
уже импортированную encrypted history и не может оживляться stale client. Если
server временно недоступен, client сохраняет cancel intent и повторяет только cancel,
а не history transfer.

Выход с текущего устройства является security operation, а не обычной навигацией:
он требует отдельного confirm step в Settings и backend атомарно отзывает current
session вместе с device identity. Локальные записи не стираются физически при
logout. Новый login получает новый backend device ID и не открывает старые MLS
keys, архив сообщений или cursor: ключи и записи архива и snapshot выбираются по
точной паре user/device. История QR переносится только между явно авторизованными
устройствами через `BL-015`. Старые записи архива и snapshot, созданные по одному
user ID, не позволяют доказать привязку к устройству. Клиент сохраняет их на
диске и использует зашифрованные сообщения как кандидатов на восстановление.
Копия попадает в архив текущего устройства только после успешной расшифровки
через его собственный MLS vault. Старый курсор и сохранённые открытые тела
не импортируются. Записи, для которых у устройства нет ключей, остаются
недоступными до авторизованного переноса истории.

Восстановление запечатанного MLS состояния не зависит от текущего срока действия
начального KeyPackage. OpenMLS по-прежнему проверяет подписи и привязку к
идентичности, а клиент сверяет SHA-256 исходного пакета с неизменяемой регистрацией.
Для новых предложений о добавлении устройства OpenMLS проверяет срок как обычно.

Current-account API получает identity исключительно из authenticated principal. `GET/PATCH /api/v1/me` возвращает/изменяет только bounded profile fields. Password change и explicit security reset используют текущий пароль как step-up factor внутри row-locked identity transaction; IP/GeoIP/User-Agent не участвуют. Password change обновляет Argon2id hash и отзывает все остальные sessions/devices, сохраняя current session. Security reset отзывает все sessions/devices, включая current, после чего transport удаляет auth/CSRF cookies. Обе операции создают typed bounded audit events без password/token payload. E2EE identity/key reset в эту account-операцию не входит и проектируется только после protocol ADR.

Password inputs существуют только в локальных refs соответствующей формы:
значения копируются в краткоживущие параметры вызова, UI refs очищаются до
ожидания network response и повторно на unmount. Успешный profile update заменяет
current-account DTO в auth state без reload; успешный security reset очищает
auth state и переводит приложение на login. Это не является E2EE key reset.

PWA замыкает закрытый onboarding без public registration: admin-only panel вызывает отдельные list/invite/reissue/block/reset use cases, а logged-out формы — `ActivateAccount` и `ResetPassword`. Admin list использует server-side bounded search/pagination и batch session summary без N+1. Plaintext activation/reset secret существует в frontend state только в момент ввода или одноразового admin response, находится в URL только после fragment marker, не попадает в HTTP/referrer, localStorage, IndexedDB или logs и удаляется при success/скрытии/unmount/reload. Новый password и confirmation очищаются до ожидания response. Опасные admin actions требуют явного UI confirmation; видимость controls остаётся только UX, серверная `require_active_admin` — authorization boundary.

## 8. Conversation и authorization model

Целевые core entities:

```text
User ──< Device ──< Session
  │
  └──< ConversationMember >── Conversation
                                  │
                                  └──< Message ──< Attachment
                                           ├──< Receipt
                                           ├──< MessagePin
                                           └──< SyncEvent/Tombstone
```

Conversation имеет type `direct|group`, creator и membership lifecycle. Реализованный aggregate не зависит от FastAPI/SQLAlchemy и валидирует timezone-aware timestamps, уникальность members, direct shape, bounded/normalized group title, максимум 50 active members и ровно одного active creator-owner группы. Membership не удаляется при выходе: фиксируется `left_at`, чтобы последующие sync/audit операции могли отличить бывшего участника от никогда не состоявшего. Повторное добавление реактивирует ту же запись с новым `joined_at`, ролью `member` и `left_at = null`; active duplicate остаётся конфликтом.

Persistence хранит unordered direct pair в канонических `direct_user_low_id`/`direct_user_high_id`; unique index `uq_conversations_direct_pair` закрывает race двух одновременных create. `conversation_members` имеет составной primary key `(conversation_id, user_id)`, bounded role и `left_at >= joined_at`. Удаление conversation каскадирует membership, а ссылки на users используют `RESTRICT`. Repository возвращает domain aggregate с явно загруженными members; ORM наружу infrastructure не выходит.

Versioned `/api/v1/conversations` transport получает actor только из opaque-session principal. List/get возвращают DTO с безопасными user profile fields и membership metadata; ORM не выходит из infrastructure. Unknown UUID, inactive membership и removed member дают одинаковый not-found outcome. Direct membership/title immutable. В группе owner/admin может переименовать conversation и добавлять active accounts; owner управляет member↔admin и любыми non-owner memberships, admin удаляет только ordinary members и не меняет роли. Owner не может выйти или быть удалён без отдельного ownership-transfer дизайна. Все writes используют row lock, одну transaction и Origin+CSRF; title/add/remove/leave публикуют recipient-specific `conversation_updated`, причём remove/leave включает бывшего участника для удаления доступа через catch-up.

List загружает members через SQLAlchemy `selectinload` и все referenced users одним bulk lookup, не выполняя user query на каждую conversation. Client-supplied `user_id`, role, device, conversation или resource ID никогда не считается доказательством доступа.

Database constraints защищают concurrency invariants: normalized unique usernames, idempotency keys, stable sequences, ownership pairs и uniqueness там, где одной application-проверки недостаточно.

## 9. Messaging, ordering и sync

Серверный message envelope versioned и не зависит от UI plaintext schema:

```text
id
conversation_id
sender_user_id / sender_device_id
protocol_version
sequence
ciphertext | null
ciphertext_digest
created_at / expires_at
deletion_reason / deleted_at / tombstone_expires_at
```

Active row содержит bounded opaque `ciphertext`; tombstone содержит ту же immutable
routing/order metadata, но `ciphertext = NULL`. `ciphertext_digest` — SHA-256 только
от opaque ciphertext: он нужен для проверки exact idempotent retry после scrub,
никогда не выходит через HTTP/sync/logs и не является message key. HTTP принимает
ciphertext как strict base64, декодирует в opaque bytes и не эхоит content в create
response. Application повторно проверяет active conversation membership и active
owned device текущей session; sender user/device не принимаются как свободные client
claims. PostgreSQL ограничивает ciphertext 1 MiB, application policy — 64 KiB и
transport version `1`.

Это только non-E2EE transport foundation: version `1` не определяет криптографический протокол, backend ничего не шифрует/дешифрует и secure messaging milestone нельзя считать завершённым до отдельного protocol ADR и client crypto adapter.

Колонки `text`, `plaintext`, `decrypted_body`, `message_key` запрещены.

Message creation idempotent по client-generated UUID в scope sender device. Exact retry возвращает исходные `message_id/sequence` даже после scrub, сравнивая retained digest; повтор ключа с иным immutable envelope даёт conflict. Под row lock conversation backend атомарно увеличивает `conversations.last_message_sequence`, а unique `(conversation_id, sequence)` страхует invariant в БД. Физическое удаление старого tombstone не уменьшает high-water и не разрешает reuse sequence. List API выдаёт bounded ascending page `sequence > after_sequence`; client timestamp не участвует. Message и recipient-specific sync events записываются одной транзакцией.

Delete-for-everyone — отдельный application use case. Sender удаляет собственное
сообщение; active group owner/admin может модерировать чужое. Direct peer и ordinary
group member не могут удалить чужой ciphertext. Conversation блокируется до message,
membership и message/conversation binding проверяются server-side, поэтому foreign
message ID даёт not-found, а не existence oracle. Первая операция атомарно scrubs
ciphertext, записывает manual tombstone и recipient-specific `message_deleted`;
duplicate retry возвращает `advanced=false` без commit/event. Уже просмотренную,
скопированную или экспортированную remote copy система уничтожить не обещает.

Multiple pins хранятся отдельно в `message_pins` как opaque reference
`(conversation_id, message_id, pinned_by_user_id, pinned_at)` без ciphertext,
plaintext preview или key material. Active direct participant может pin/unpin;
в group mutation разрешена только owner/admin, ordinary member получает read-only
list. Conversation row lock сериализует bounded limit 50, unique message reference
делает write idempotent, а list возвращает active messages newest-first. Delete и
expiry cleanup удаляют pin в той же messaging transaction. Каждое изменение создаёт
recipient-specific `message_pin_updated`; WebSocket остаётся hint, а canonical
состояние восстанавливается list API после cursor catch-up. Preview вычисляется
только frontend из уже локально расшифрованного timeline message.

Message reaction list остаётся conversation-scoped authorized read. Каждая aggregate
возвращает emoji, count, признак реакции текущего actor-а и bounded deterministic
`actor_user_ids`, полученные только из persisted reaction rows exact message.
Application сначала проверяет active actor и membership, поэтому endpoint не является
global activity/directory oracle. Frontend сопоставляет IDs с уже authorized
conversation members; отдельный profile lookup, plaintext сообщения, crypto material
и изменения durable sync/realtime contracts для показа списка не требуются.

PostgreSQL — source of truth для server-side sync state только в retention window. WebSocket — notification channel. После reconnect/sleep/lost events клиент выполняет cursor catch-up:

```text
GET /api/v1/sync?after=<cursor>
→ events, next_cursor, has_more
```

Реализованный durable stream использует независимый monotonic cursor каждого пользователя: `sync_streams(user_id, last_cursor)` и recipient-specific `sync_events(user_id, cursor)`. Atomic PostgreSQL upsert выделяет cursor, сохраняя event order внутри user stream и стабильный user lock order между recipients. Visibility фиксируется при записи события, поэтому удалённый member получает финальный `conversation_updated`, хотя последующий conversation GET уже возвращает not-found.

Message row, sender read cursor и recipient-specific `message_created` +
`read_receipt` events коммитятся одним Messaging UoW; отправка означает, что sender
прочитал timeline до выделенной sequence, поэтому собственное сообщение не становится
ложно unread. Exact retry не создаёт повторных rows/events. Sync payload содержит
только stable event/conversation/message/actor IDs, read/delivery sequences и timestamps, без
ciphertext/plaintext/key data. Cleanup удаляет expired events, но сохраняет stream
high-water mark; `/api/v1/sync` сравнивает `after`, oldest retained cursor и stream
cursor и выставляет `reset_required`, когда нужен полный resource resync.

Shared read state хранится в `conversation_read_states` по ключу
`(user_id, conversation_id)`, то есть принадлежит аккаунту, а не отдельному device.
Отсутствующая row означает cursor `0`; persisted cursor всегда positive, ссылается на
существующую server sequence и может только увеличиваться. `MarkConversationRead`
сериализуется conversation row lock, atomic upsert защищён PK/check/FK и lower/equal
retry является no-op без нового receipt. Batch repository одним set-based query
возвращает `last_read_sequence`, persistent conversation high-water как
`latest_sequence` и count только active ciphertext rows после cursor — без N+1 и без
арифметики `latest - read`, которая сломалась бы после delete/TTL gaps.

Frontend получает read summaries через отдельный typed gateway и application use
cases. `WP-146` отделяет загрузку от прочтения: presentation observer после render и
viewport restoration проверяет available message bubbles в пределах scroll/visual
viewport, document visibility, window focus, KeepAlive activation и перекрывающий UI
через hit testing. Scroll, resize, новые messages и focus запускают проверку на
ближайшем animation frame; clipped pixel не считается просмотром, высокому вложению
достаточно видимого участка. `useMessenger` принимает exact conversation/sequence,
проверяет наличие available message и отправляет только этот cursor. Hidden mobile
pane и Settings не подтверждают прочтение. Запросы сериализованы на observer,
дедуплицированы и допускают retry; частичный unread count перечитывается с сервера.
Cursor означает «прочитано до sequence включительно», отдельные per-message holes
не моделируются. Потерянный/duplicate hint восстанавливается `/sync` и snapshot reload.

Delivery state намеренно отделён от read state. Таблица
`conversation_delivery_states` хранит monotonic cursor по ключу
`(device_id, conversation_id)`: delivery означает, что конкретная active installation
успешно получила bounded message page, но не обещает decrypt, foreground/read или
вечное локальное хранение. `MarkConversationDelivered` берёт user/device только из
opaque-session principal, проверяет active owned device, active membership и наличие
server sequence. Future sequence отклоняется, lower/equal retry является no-op.

Публичный participant summary агрегирует `max(last_delivered_sequence)` по active
devices каждого active member. Поэтому UI трактует его как «доставлено хотя бы на
одно устройство получателя»; revoked devices и покинувшие conversation участники не
считаются. `WP-146` аддитивно расширяет
`GET /api/v1/conversation-delivery-states` полем `read_sequence`: shared user cursor
из существующей read-state таблицы. Single set-based query объединяет read и delivery
и фильтрует active membership. Read сам доказывает получение, поэтому public
`delivered_sequence` не ниже read cursor и остаётся positive для старых PWA clients.
Read cursor сохраняется после device revoke, поскольку он принадлежит user.
Frontend различает «Отправлено», «Доставлено» и «Прочитано» (для group — число
прочитавших); read receipt также обновляет participant snapshot через cursor sync.
Encrypted local snapshots сохраняют read sequence; старое отсутствующее поле читается
как `0`. Новая migration не нужна: таблицы и persistence invariants не меняются.
API/sync/realtime не раскрывают device ID или metadata другим участникам —
durable `delivery_receipt` содержит только conversation, actor user и sequence.
Cursor и recipient-specific events коммитятся в одном Messaging UoW, realtime
публикуется best-effort после commit. Send также атомарно двигает delivery cursor
устройства отправителя, не создавая новые rows/events при exact retry.

Frontend использует отдельные DTO/gateway/use cases для delivery, подтверждает
последнюю sequence после успешного merge message page независимо от visibility и
дедуплицирует submit по conversation. `delivery_receipt` лишь будит cursor catch-up и
set-based summary reload; компонент получает готовый aggregate и показывает статус
только у собственных сообщений. Это transport-level receipt, а не часть ещё не
выбранного E2EE protocol.

`/api/v1/realtime` принимает WebSocket только после exact Origin и opaque-cookie
handshake. Handshake может выполнить throttled session touch, но не вращает cookie
credential; heartbeat/pong не касается session state. Уже установленное соединение
пассивно проверяет logical session/user/device и expiry, поэтому последующая HTTP
credential rotation не превращает старый socket credential в ложный replay.
Process-local `InMemoryRealtimeHub` держит bounded queue на connection и удаляет
slow consumer. После durable commit application публикует только `event_id`,
`conversation_id`, optional `message_id` и typed `new_message`,
`conversation_updated`, `message_deleted`, durable `read_receipt` либо
`delivery_receipt`; failure notifier
логируется без content и не меняет committed result. Это сознательно single-process
решение без Redis. Presence идёт отдельным ephemeral path и не становится durable
truth.

Typing использует отдельный ephemeral path поверх того же authenticated WebSocket.
Client frame имеет exact форму `typing(conversation_id, active)` и не может задавать
actor, recipients или expiry. `PublishTyping` повторно проверяет active actor и
membership через Messaging UoW, исключает actor из recipients, назначает server TTL
и публикует hint без commit, DB row или `sync_event`. Transport дедуплицирует слишком
частые одинаковые transitions и ограничивает число active conversation keys на
connection; stop transition не задерживается throttle.

Frontend строго отделяет durable frames от typing: `RealtimeSyncService` запускает
cursor catch-up только для durable hints, а typing передаёт в
`TypingIndicatorService`. Сервис keyed по conversation+actor, заменяет expiry timer
при renew, удаляет state по stop/expiry/socket disconnect, а собственный publisher
renew-ит active draft раз в три секунды и отправляет stop при очистке/switch/unmount.
Vue-компонент сообщает только intent о непустом draft и отображает готовый transient
state; draft content никогда не покидает client UI/message-codec boundary.

Presence также остаётся process-local и ephemeral. Hub атомарно отмечает `0 → 1`
subscription как `became_online`, а удаление последней из нескольких user sessions —
как `became_offline`; закрытый slow consumer перестаёт считаться online и будит
transport cleanup. Authorized snapshot пересекает active conversation members с
`hub.online_user_ids`, поэтому не существует global online-directory endpoint.
Transition отправляется отдельно для каждой общей conversation, без session/device/IP
metadata и без DB/sync write. Если новая session появляется во время offline publish,
transport выполняет post-publish reconciliation и повторяет online, сохраняя верное
итоговое best-effort состояние. После durable `conversation_updated` transport заново
вычисляет authorized snapshot для конкретного получателя: это закрывает race, когда
оба пользователя были online до создания общего conversation, и не превращает
presence в global directory.

Frontend хранит presence keyed по conversation+user в отдельном application service.
Initial snapshot и последующие transitions применяются идемпотентно; socket close
немедленно очищает весь ephemeral state. Presence frame не запускает `/sync`, не
продлевает auth session и используется только для UI-индикатора, не авторизации.
Отдельный typed connection lifecycle
`connecting/connected/reconnecting/stopped` управляет visual connection indicator;
зелёное состояние устанавливается только фактическим WebSocket `onopen`.

Глобальный application-level `ConnectionMonitor` отдельно отражает достижимость
same-origin backend на всех authenticated страницах. Browser `online/offline` events
дают немедленный network signal, но `online` считается только поводом для health
probe, а не доказательством связи с сервером. Initial/periodic probes coalesce,
ошибка запускает bounded backoff, teardown удаляет listeners/timers. UI получает
только typed `checking/connected/updating/reconnecting/offline` state; raw fetch и
browser APIs остаются в infrastructure adapters. Узкая safe-area-aware status row
занимает собственную grid-строку и не перекрывает chat header или mobile controls.

Правильность любой realtime-фичи проверяется при отключённом WebSocket. Duplicate WebSocket/Push/sync delivery применяется идемпотентно.

## 10. E2EE trust boundary

Обязательный invariant для direct conversations:

```text
plaintext exists only on authorized client devices
```

Backend хранит direct ciphertext, public protocol data, IDs/timestamps/membership и
минимальную metadata. Он не хранит direct plaintext, decrypted attachments, message
keys или device private identity keys и не имеет `decrypt_message()` для E2EE
content. Временные group v1 bytes являются осознанным исключением: это server-readable
content, хотя transport DTO/DB column по-прежнему называется `ciphertext`.

Protocol decision принят в [ADR-0001](adr/0001-e2ee-mls.md): MLS 1.0 по RFC
9420, один independent MLS client на device и один MLS group на conversation,
включая direct. Выбранный ciphersuite — mandatory-to-implement
`MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519`; TreeKEM, HPKE, signatures,
ratchets и key schedule не реализуются project code. ADR фиксирует AS/DS threat
model, metadata leakage, KeyPackage/Welcome lifecycle, v2 framing, multi-device,
recovery и provider release gates.

Локальный partial-loss recovery и отсутствие permanent primary device уточнены в
[ADR-0002](adr/0002-local-mls-checkpoint-recovery.md).

OpenMLS core + minimal Rust/WASM adapter развёрнут для direct v2 после browser
persistence/corruption, CSP/build и production-like acceptance. KAT/interop,
Safari/storage-denial и independent binding review остаются hardening gates. Group
MLS lifecycle реализован, но operational policy `WP-050` временно не использует его
для новых group messages до `BL-051`. Synthetic v1 явно insecure и не имеет права
становиться fallback для direct.

Первый provider proof находится в `crypto/openmls-provider`. Это отдельный pinned
Rust workspace: Rust `1.91.0`, OpenMLS `0.8.1`, `openmls_rust_crypto 0.5.1` и exact
lockfile. Crate создаёт BasicCredential identity фиксированной длины
`schema_version(1 byte) || user UUID(16) || device UUID(16)`, отдельную Ed25519
signature key и one-time KeyPackage только для принятого AES-128-GCM ciphersuite.
Он заново валидирует TLS bytes через OpenMLS и выдаёт наружу только public identity,
signature key, KeyPackage и SHA-256 public fingerprint. Provider/signature/init
private state удерживается opaque object без serialization/getter/debug API.

Provider подключён к `ProtocolMessageProtection` как exact adapter v2 и получает
E2EE badge только для ready direct conversation. Release WASM и generated TypeScript
glue собираются из exact lockfile; CI отдельно проверяет, что public binding содержит
только sealed state API и не экспортирует private snapshot entrypoints. Physical
Safari и storage-denial/update acceptance остаются отдельными gates.

Внутри Rust crate существует private unsealed snapshot prerequisite. Формат имеет
fixed magic, format/provider versions, monotonic non-zero revision, canonical
identity/public KeyPackage anchors и bounded deterministic sorted storage records.
Restore exact-сверяет ожидаемые user/device UUID, повторно валидирует public
KeyPackage и находит Ed25519 signer только в restored OpenMLS storage. Private
one-time KeyPackage bundle обязателен до claim/join, но OpenMLS намеренно удаляет
его после принятия Welcome; его отсутствие после этого не делает сохранённые group
state и ratchets повреждёнными. Unsupported/truncated/trailing/duplicate/oversized
или inconsistent state переводится в typed fail-closed error.

Native conversation core создаёт deterministic `GroupId` из 16 bytes conversation
UUID, фиксирует exact ciphersuite и `PURE_CIPHERTEXT_WIRE_FORMAT_POLICY`, принимает
только TLS-валидированные one-time KeyPackages, выдаёт opaque Commit/Welcome/ratchet
tree и присоединяет recipient через staged Welcome с повторной сверкой group/suite.
Application AAD имеет точный формат
`"yv-chat-mls-v2" || 0x00 || conversation UUID || client-message UUID`; mismatch,
не-application record, trailing/corrupt wire data и replay закрываются без plaintext
наружу. Native Alice/Bob tests доказывают round-trip и продолжение sender/receiver
ratchets после sealed snapshot restore. Initial create/add/Welcome и
protect/unprotect экспортированы в versioned WASM v3 без private getters; production
transport не переключается до Worker atomic checkpoint и frontend reconciliation.

Unsealed snapshot содержит private MLS material. Он не является public API, не имеет
`wasm_bindgen` export и не может записываться в IndexedDB/файл или логироваться.
WASM `sealState` передаёт snapshot прямо WebCrypto `SubtleCrypto.encrypt`, затем
best-effort очищает временный byte buffer; `restoreSealedState` расшифровывает и
валидирует snapshot внутри Rust/WASM boundary. AES-256-GCM использует новый CSPRNG
96-bit IV и exact AAD
`format-label || canonical-user-UUID || canonical-device-UUID || revision`.
Outer revision обязан совпасть с authenticated inner revision. Wrong key, changed
identity/revision/IV/tag и malformed/bounded envelope дают typed fail-closed error;
fallback или silent identity regeneration отсутствуют.

Browser infrastructure adapter `IndexedDbCryptoVault` владеет versioned базой
`yv-chat-crypto-v1`. Для каждого device она хранит только structured-clone
non-extractable AES-GCM `CryptoKey` и sealed `{schema, user, device, revision,
fingerprint, iv, ciphertext}`. Первичный key+state commit выполняется одной
read-write transaction. Updates требуют ровно `current + 1`, неизменный public
fingerprint и optimistic revision match в transaction; partial key/state, rollback,
conflict и storage failure различаются typed errors и никогда не вызывают reset.
Этот adapter является внутренней зависимостью crypto Worker, а не
application port: намеренно нельзя передавать `CryptoKey`, nonce или ciphertext в
Vue/application DTO. Fake IndexedDB + Node WebCrypto tests фиксируют transaction и
metadata semantics. Physical Chromium и чистый Firefox подтверждены; Safari и
storage-denial scenarios всё ещё release-gated.

Repository хранит текущий generated package под immutable asset path `/crypto/v11/`:
JS glue, TypeScript declaration и WASM производятся exact `Rust 1.91.0` /
`wasm-bindgen 0.2.127`; CI пересобирает их и отклоняет tracked drift и private
snapshot exports. Nuxt production build обязан выпустить отдельный module Worker
chunk, скопировать WASM и включить оба versioned crypto assets и Worker в Workbox
precache. Версия URL меняется вместе с несовместимой binding/schema revision, чтобы
active service worker не смешивал новые JS bindings со старым WASM.
Старые `/crypto/v1/`–`/crypto/v10/` временно остаются только rolling-compatibility
assets для уже открытых Worker, не используются новым runtime и не входят в новый
precache (`globIgnores`). v11 открывает sealed snapshots v8–v10 без изменения формата;
старый v10 Worker на state с pending Commit fail-closed отклоняет mutations. Import,
binding-shape, WASM init,
Worker crash/protocol/timeout имеют разные bounded error codes без raw exception.

`DeviceCryptoRuntime` существует только внутри dedicated Worker. Он различает
explicit `provision` и `restore`, после конкурентного bootstrap всегда восстанавливает
именно победивший atomic record и освобождает candidate/replaced WASM objects.
`checkpoint` допускает только следующий revision. Closed Worker protocol валидирует
exact поля/UUID/bounds и возвращает main thread только public credential identity,
signature key, KeyPackage, fingerprint и revision; raw exception, `CryptoKey`, IV,
ciphertext и vault record в response schema невозможны. Main-thread client добавляет
request correlation, bounded timeout, sanitized error taxonomy и deterministic
dispose. Composition root предоставляет один lazy authenticated
`DeviceCryptoSession`: layout и messenger делят один Worker/runtime, concurrent
same-device initialize сходятся в один promise и не имеют права предварительно
dispose-ить общий runtime; logout/unmount либо фактическая смена device binding
детерминированно dispose-ят старый scope. Worker не стартует на public
login/activation page.

Runtime v7 также реализует intent-level bounded KeyPackage generation,
read-only public conversation inspection и
create/join/rejoin/update/apply-commit/protect/unprotect. Каждая state-changing операция
считается успешной
только после следующего optimistic vault revision и
atomic sealed-state commit. Commit/Welcome/ciphertext/plaintext копируются наружу
только после durability barrier. Любая ошибка MLS mutation, sealing или IndexedDB
уничтожает потенциально продвинутый in-memory instance и сразу пытается восстановить
последний подтверждённый sealed snapshot. Ошибка конкретной операции возвращается
caller-у, но нерасшифровываемый historical ciphertext не оставляет весь device в
скрытом `not-provisioned`; если durable restore тоже невалиден/недоступен, runtime
остаётся fail-closed. Это предотвращает ratchet/epoch
rollback после частичного сбоя и повторное использование неподтверждённого state.
Main-thread gateway достигает этих операций только через exact Worker envelopes
`mls-inspect`, `mls-bootstrap`, `mls-join`, `mls-rejoin`, `mls-update`,
`mls-apply-commit`, `mls-protect`,
`mls-unprotect`. Каждый command/result
variant имеет закрытый набор полей, canonical UUID, bounded binary sizes и safe
integer epoch/revision. Лишнее поле делает весь envelope invalid; private state не
является допустимым типом. Commit/Welcome/tree/ciphertext/plaintext передаются как
transferable buffers, а malformed response завершает все pending calls fail-closed.

Node 24 integration tests исполняют настоящий release WASM с WebCrypto и fake
IndexedDB, включая reload, concurrent provision и tamper. Отдельный physical Chromium
smoke подтвердил production Worker asset, same-origin module/WASM fetch,
non-extractable key structured clone, exact restore и revision `1 → 2`. Чистый
Firefox smoke под production CSP отдельно подтвердил import, WASM compilation и
OpenMLS bootstrap. Production-like browser acceptance дополнительно подтвердил два
чистых origin/device, initial `GET 404 → PUT 200 → GET 200`, KeyPackage pool,
двусторонний MLS v2 exchange и decrypt из encrypted cache после reload обоих
devices. Production rollout v2 завершён для direct; `WP-050` отключает outgoing MLS
для groups без изменения сохранённых v2 rows. Safari,
storage-denial/update tests и MLS KAT/interop всё ещё обязательны.

Backend registry хранит только public device anchors. `PUT/GET
/api/v1/devices/current/crypto-identity` получает owner исключительно из validated
opaque-session principal. Credential bytes обязаны иметь exact layout
`1 || user UUID || device UUID`; fingerprint сервер пересчитывает как SHA-256 от
protocol label, credential и Ed25519 public key. Client fingerprint не принимается.
Identity immutable: под row lock exact retry идемпотентен, любое изменение public key,
credential или initial KeyPackage даёт typed conflict. Revoked/cross-owner device
отклоняется.

PostgreSQL разделяет `device_crypto_identities` и `device_key_packages`. Первичная
identity и initial package создаются одной transaction и удаляются cascade только
вместе с device. KeyPackage reference — server-derived SHA-256, globally unique;
bytes bounded до 1 MiB. Current device поддерживает inventory через отдельные
`ListDeviceKeyPackageInventory`/`ReplenishDeviceKeyPackages` use cases: batch имеет
1–16 элементов и aggregate limit 4 MiB, а duplicate bytes отклоняются по ref.

`ClaimDeviceKeyPackage` выдаёт package только active claiming device для другого
active target device, если оба пользователя — active members одного conversation.
Use case сначала блокирует claiming device (сериализуя exact retries одного
устройства), затем проверяет idempotency key, membership, target identity и выбирает
один available row через `FOR UPDATE SKIP LOCKED`. Claim metadata атомарно связывает
package с claimant user/device, conversation, request UUID и server time. Composite
owner FK, complete-metadata/self-claim checks, unique `(claiming_device,
claim_request_id)` и partial available index являются database backstop. Exact retry
с той же binding возвращает тот же public result только после повторной проверки
актуальных membership/device/identity; изменение target/conversation для того же
request UUID закрывается conflict. Очередь детерминирована
`created_at, id`, но FIFO конкретных bytes не является внешним контрактом.

HTTP transport разделён на identity registry и KeyPackage inventory/claim routers.
Он принимает canonical base64 и возвращает KeyPackage только вместе с immutable
target identity anchors; session/CSRF/Origin остаются обязательны для mutation.
Frontend имеет собственный typed port, strict response parser и list/replenish/claim
use cases. После identity initialization он держит foreground target восемь
available packages: недостающие пакеты генерируются внутри Rust/OpenMLS, их private
init keys сначала входят в следующий sealed provider revision, а наружу Worker
возвращает только bounded public TLS bytes для upload. HTTP failure не откатывает
provider и может лишь оставить невыданные локальные init keys; следующий inventory
retry создаёт новый уникальный batch без reuse. `claim_request_id` создаётся и
сохраняется caller/outbox, чтобы retry не
создавал новую выдачу. После `WP-045` server-delivered KeyPackage проходит pinned
OpenMLS validation внутри isolated Worker: exact TLS bytes должны иметь valid
signature, MLS 1.0, выбранный ciphersuite и leaf binding с canonical
user/device credential, Ed25519 public key, fingerprint и SHA-256 package ref.
TypeScript не разбирает MLS wire format и получает только bounded success/error.
Pool refresh также single-flight выполняется перед reconciliation новой conversation:
это восполняет packages, которые другие online coordinators израсходовали после
первичного login, не требуя перезапуска PWA.

Conversation MLS coordination использует отдельный Unit of Work и три server-side
типа opaque records: current generation, immutable required-device snapshot и
адресный Welcome. `POST /api/v1/conversations/{id}/crypto/bootstrap` блокирует
conversation/device rows в едином порядке `conversation → actor device → generation /
packages / required rows`, проверяет active membership, исключает отозванные
устройства и устройства с истёкшими сессиями и атомарно claim-ит по одному KeyPackage для каждого
target кроме coordinator. Отсутствие identity/package создаёт `blocked` generation
без частичного secure group и без расходования package. Retry привязан к
`(coordinator_device_id, bootstrap_request_id)`; database uniqueness и conversation
row lock закрывают concurrent duplicate generations. Единый порядок блокировок
обязателен для всех roster mutations: FK-проверка required devices может читать
несколько device rows, поэтому обратный порядок создаёт PostgreSQL deadlock при
одновременном reconciliation разных leaves.

При изменении active device roster backend создаёт следующую generation. Он сохраняет
предыдущие листья без повторного KeyPackage claim и получает новые one-time packages
только для добавленных устройств. Новый device без состояния предыдущей READY
generation не может назначить себя coordinator и claim-ить собственный KeyPackage:
его первый запрос создаёт идемпотентную `blocked/device_roster_changed` generation без
расходования packages и durable `conversation_updated` для всех участников. Первое
доступное прежнее leaf, подтвердившее свой Welcome, supersede-ит announcement,
становится фактическим coordinator и claim-ит packages новых leaves от собственного
device identity. Поэтому новый и старый device не обязаны быть online одновременно:
после публикации KeyPackage новый device может забрать сохранённый Welcome позже;
если offline все прежние leaves, ждёт только enrollment нового device.
Клиент применяет предыдущий Welcome даже во время ожидания нового состава.
Подтверждённое устройство может заменить оставшуюся от старой версии резервацию
неподтверждённого координатора с новыми пакетами. Резервацию подтверждённого
координатора, который не выполнил finalize за
`CONVERSATION_CRYPTO_PENDING_TAKEOVER_SECONDS` (120 s по умолчанию, 30 s – 1 day),
перехватывает подтверждённый лист последней READY generation с тем же составом:
pending generation блокирует отправку всем участникам. Вытесненный координатор
получает durable `conversation_updated`, его finalize получает not-current, а
staged Commit отбрасывается на клиенте. На приёме Welcome v10 проверяет
подписи и привязку дерева к группе, но допускает исторические листья с истёкшим
сроком в дереве. На отправке нового Add проверка срока остаётся обязательной.

Pending generation создаёт durable/realtime wake-up для coordinator, а успешный
finalize — для всех active participant users. Delivery остаётся correctness-механизмом
через sync: потерянный WebSocket hint не теряет roster update. Coordination generation
numbers могут содержать blocked announcement между двумя READY состояниями; frontend
применяет следующий Commit по монотонному номеру, но MLS epoch меняется только самим
Commit. Rust/OpenMLS coordinator строит один Commit с remove/add proposals;
существующие листья применяют и проверяют Commit, новые получают Welcome. Removed
leaf не входит в новый required snapshot и реальный WASM тест подтверждает, что он
не расшифровывает future epoch.

Только coordinator текущей pending generation может загрузить bounded opaque
Commit, ratchet tree и точный набор per-device Welcome. Welcome требуется ровно для
строк с claimed KeyPackage; существующие листья не получают фиктивный Welcome.
Ready retry обязан совпасть
побайтно, лишний/пропущенный target отклоняется. `GET .../crypto` возвращает Welcome
только текущему device из required snapshot, а `welcome-ack` идемпотентно отмечает
доставку до expiry. Server не получает signer/init/group/application secrets,
message plaintext или attachment key. Frontend typed gateway и
`ReconcileConversationCrypto` соединяют coordination с Worker. Coordinator только
стадирует Commit (`stageInitialMembers`/`stageMembersUpdate`): локальная эпоха не
меняется до authoritative finalize. Перед finalize он шифрованно checkpoint-ит точные
Commit/Welcome/post-commit tree bytes и базовую READY generation для crash retry,
после успешного finalize выполняет drain и `confirmPendingCommit`. Если finalize
отклонён (404/409) или после рестарта текущей стала другая generation, клиент ищет
свою среди READY после базы: найдена — confirm, иначе `discardPendingCommit`,
возврат к базовой READY (staged initial group удаляется) и обычный catch-up.
Merge Commit до принятия сервером запрещён: вытесненный координатор иначе остаётся
в эпохе, которой нет у других листьев. Checkpoint старого клиента с уже merge-нутым
вытесненным Commit даёт явный `local-state-lost`, восстановление — перелогин;
target checkpoint-ит join/apply-commit до Welcome ack/ready. Group mutations и
conversation sync invalidates cached reconciliation. Durable `conversation_updated`
запускает reconciliation для изменившегося direct даже когда он не открыт; cold
startup и sync reset bounded последовательно проверяют все direct conversations.
Поэтому любой online previous leaf может автоматически стать coordinator вместо
случайного ожидания, пока peer вручную откроет тот же чат. Stable READY result
кэшируется до такого explicit sync invalidation: protect всегда требует READY,
а unprotect никогда сам не запускает bootstrap/reconciliation. Иначе сама попытка
прочитать retained ciphertext могла бы сначала применить roster Commit и удалить
нужный previous-epoch secret.
Backend exact-current-generation gate остаётся authoritative для stale send.
Outgoing router использует v2, а v1 остаётся только read-only historical adapter.

`coordinator_device_id` — временный author одной membership generation, а не
account-level primary device. Любой сохранившийся active leaf из предыдущей READY
generation может координировать следующий Commit; logout coordinator не передаёт
особый master key и не делает остальные устройства зависимыми от его online status.
После revoke/logout backend публикует roster drift, а следующее подходящее устройство
становится coordinator обычным deterministic election в use case.

Conversation control checkpoint и sealed OpenMLS group хранятся раздельно. Если
control IndexedDB record потерян, но sealed group осталась, runtime v7 read-only
возвращает только её epoch и canonical public device roster. Reconciliation получает
ordered READY generations и восстанавливает `ready` checkpoint исключительно при
единственном exact совпадении conversation + epoch + полного roster, после чего
применяет последующие Commit/Welcome штатно. Inspection не меняет ratchet/revision и
не экспортирует tree/private state. Отсутствующий group, неоднозначное совпадение или
roster mismatch дают typed `local-state-lost`; direct остаётся fail-closed без v1
fallback. Реальная потеря sealed vault требует explicit re-enrollment новой device
identity, а старая история может вернуться только отдельным encrypted device-to-device
transfer flow.

Перед cold-start, sync-reset и durable roster-change reconciliation каждый
direct conversation выполняет retention drain: client читает server envelopes
по возрастанию authoritative sequence, расшифровывает всё, что ещё доступно
его current/past MLS state, и сразу сохраняет content в encrypted device-local vault.
Только после окончания drain разрешён Commit/Welcome advance. Drain начинается с
сохранённого per `(device scope, conversation)` курсора непрерывно обработанной
последовательности (только номера sequence в localStorage), пропускает записи с уже
сохранённым content и не переписывает неизменённые. Курсор не проходит мимо
временной ошибки. Все проходы расшифровки одного чата (drain, последняя страница,
старые страницы, окно вокруг сообщения) сериализованы общим lock, а разрыв между
локальным хвостом и загружаемым окном расшифровывается по возрастанию до окна.
Новые OpenMLS
groups и joins дополнительно хранят count-bounded 128 past epochs: это страховка
от delivery/Commit ordering для OpenMLS 0.8, а не unlimited key archive и не замена
configured server TTL (365 days in production). Legacy groups с нулевым window
защищает drain: OpenMLS 0.8.1 задаёт размер past-epoch store только при create/join,
поэтому поднятый в config `max_past_epochs` для них не действует; уже
удалённые в прошлом secrets server восстановить не может.

Sender ratchet настроен `SenderRatchetConfiguration(1000, 5000)`: сообщение одного
отправителя расшифровывается, пока оно отстаёт от уже открытого не больше чем на
1000 generations в той же эпохе (default OpenMLS было 5). Окно нужно, потому что
история, переход к сообщению и QR history relay используют тот же sender ratchet и
приходят не в порядке отправки. Skipped keys хранятся только для пропущенных
сообщений (~150 B каждый, полный window ~150 KB) и удаляются после использования —
тот же forward-secrecy компромисс, что skipped message keys в Signal. Существующие
группы получают эту конфигурацию через `set_configuration` в следующей
state-changing операции; read-only inspection её не меняет.

Каждый v2 message transport содержит `crypto_generation_id` и `crypto_epoch`,
полученные от того же reconciliation/protect operation. Backend под conversation
row lock принимает новый message только для exact current READY generation и если
sender device входит в required roster. Эти поля входят в immutable outbox,
idempotency comparison, HTTP response, domain entity и PostgreSQL row. Поэтому
зашифрованная до membership change очередь не может быть принята после rotation.
Exact retry уже сохранённого envelope возвращает исходный receipt даже после
перехода на следующую generation; новый client message со старой binding получает
conflict. Non-v2 rows обязаны иметь оба поля `NULL`.

`GET .../crypto/updates?after_generation_number=N` авторизует current active device
и возвращает по возрастанию только READY generations, immutable roster которых
содержит этот device. Client применяет каждый Commit последовательно; Welcome после
generation gap означает remove/re-add и вызывает отдельный `rejoin`, а не попытку
перезаписать group неявно. OpenMLS удаляет старую persisted group перед join только
внутри state-changing runtime operation. Invalid Welcome уничтожает mutated runtime,
поэтому durable vault остаётся на последнем подтверждённом snapshot. Welcome ack
resume идемпотентен после crash и выполняется до перехода к следующей generation.

Каждый новый v2 send дополнительно сравнивает current required-device snapshot с
фактическими non-revoked MLS-capable devices всех active conversation members.
Capability означает наличие зарегистрированной immutable crypto identity; legacy
device без identity не является MLS leaf и не блокирует READY roster, если у его
владельца уже есть хотя бы один active capable device. Единая application projection
используется bootstrap и message gate, поэтому после provisioning нового identity
этот device немедленно создаёт roster drift и требует следующую generation. READY
generation со stale capable roster не создаёт окно отправки старому leaf. Explicit
device revoke и logout в одной transaction добавляют durable `conversation_updated`
для каждого active recipient; realtime остаётся только wake-up, cursor stream —
source of truth. Следующий reconciliation создаёт Commit и rotation.

После target-verified READY enrollment `device_history_chunks` служит durable
TTL-bounded почтовым ящиком для opaque MLS application messages. Row привязан к exact
authorized pairing, sender/target devices и direct conversation; direction имеет
жёсткий лимит 20 data chunks плюс completion marker, retry использует stable client chunk ID, target ACK-ит row
только после durable local import. PostgreSQL restart не теряет relay, а HTTP/WS не
получают plaintext, archive key, signer или epoch secret. Оба devices экспортируют
доступные records, поэтому merge образует union и не назначает primary archive.

History union допускает terminal partial result только для доказуемо недоступного
conversation crypto state. Current `blocked / missing_identity` и terminal
`protocol_failure` становятся explicit skipped IDs; `pending`, network failure,
malformed response, missing KeyPackage и roster transition продолжают retry/fail и
не маскируются как успех. Skipped IDs передаются counterpart-у внутри bounded version
3 completion manifest, зашифрованного обычным MLS `PrivateMessage` доступного READY
direct. Relay server не получает новый plaintext control field. UI отдельно считает
`synchronized` и `skipped`, а будущая pairing может повторить ранее skipped chat после
восстановления capable participant device.

Data payload version 4 остаётся тем же MLS `PrivateMessage`, но page формируется по
двум bounds: не более 100 records и не более 190 KiB records JSON. Это уменьшает
число full OpenMLS/vault mutations для обычной истории, не поднимая server limit и не
добавляя plaintext server field. Completion не объединяется с data page: отдельный
stable v3 marker обязан остаться неизменным, когда partial import расширил локальный
union и поменял границы следующего v4 page.

Canonical content хранится как optional local-only поле рядом с immutable server
envelope внутри существующей non-extractable AES-GCM archive key. Успешный decrypt и
исходящий encrypted outbox выполняют write-through; одинаковый server refresh не
стирает local copy, tombstone стирает её, contradictory immutable record fail-closed.
Transfer job содержит в `localStorage` только несекретные UUID/expiry и bounded
resume state. Пока одна попытка активна, transient failures повторяются с backoff и
stable IDs. После исчерпания peer polling либо retry budget job сохраняется как
`automaticResumeBlocked` и больше не запускается 30-секундным runtime tick; Settings
предлагают explicit «Повторить» или двустороннюю остановку. Новый QR заменяет старый
job той же local/target пары. Job истекает вместе с relay retention; формат и
ограничения зафиксированы в ADR-0004.

History relay применяет ту же централизованную transport-failure policy, что и
остальные durable client pipelines: network, `408`, `429`, malformed response и
`5xx` сохраняют exact job и повторяют тот же idempotent pairing/chunk IDs. Для `429`
используется bounded exponential backoff с device-derived stagger, потому что два
устройства за одним public Wi-Fi IP делят Nginx pairing bucket. Authorization,
binding и остальные permanent `4xx` остаются terminal fail-closed и не превращаются
в retry loop.
Каждый history upload/list/ACK предваряется `1250 ms` pacing, а между peer poll
проходами остаётся bounded `4–6s` device-staggered interval. Два peers создают не
более 96 relay requests/minute за общим NAT и остаются ниже `120r/m` per-IP зоны;
Nginx limit, authenticated binding и server chunk bounds ради этого не повышаются и
не отключаются. MLS preparation проверяет server-side cancellation один раз до
внутреннего conversation loop; дальнейшие relay operations снова являются
authoritative cancellation boundary, поэтому activity guard не создаёт GET burst.

Первая immutable identity registration вместе с initial KeyPackage теперь в той же
PostgreSQL transaction добавляет `conversation_updated` каждому active participant
каждого conversation пользователя. Exact registration retry не дублирует события.
Это закрывает промежуток между созданием HTTP `Device` и появлением MLS-capable leaf:
restart API или потерянный WebSocket не оставляют previous leaves со stale READY
cache. Во время QR linking approving leaf дополнительно запускает bounded background
pass по всем direct и инвалидирует cache. Conversation считается готовым к history
relay только когда server current generation имеет `status=ready`, содержит exact
candidate device, а каждый участвующий local leaf — approving/display,
authenticated scanner или новый passwordless candidate — успешно reconciled к тому
же exact generation ID/number.
Server roster без local checkpoint обеих relay sides недостаточен: другой active
coordinator мог уже finalized следующий Commit, пока одна сторона всё ещё шифрует
или расшифровывает старым epoch. Перед каждым таким Commit используется тот же
retention drain, что и chat workspace.
Authenticated app-layout выполняет безопасный all-direct foreground pass даже на
Settings, поэтому открытие конкретного чата не является trigger correctness.

Подготовка history page параллельна, поэтому `DeviceCryptoSession` применяет
single-flight по conversation: concurrent decrypt делят одну reconciliation, а
только результат `ready` кэшируется на срок жизни authenticated runtime. Blocked,
pending и error не кэшируются навсегда. Membership/device sync обязан invalidation-ить
этот cache перед следующим generation check; dispose очищает все entries.

Authenticated app layout автоматически запускает current-device lifecycle:

```text
GET immutable server registration
  ├─ exists → restore exact sealed local identity (никакой regeneration)
  └─ absent → durable local provision → idempotent public registration
                         ↓
exact local/server public comparison
                         ↓
OpenMLS validate initial KeyPackage + server anchors
                         ↓
inventory target 8 → generate/seal unique packages → upload public bytes → ready
```

Если registered server identity существует, но local vault отсутствует/повреждён,
клиент fail closed и показывает unavailable state: password/login не восстанавливает
private signer. Substitution/malformed package/Worker/storage failure не получают
synthetic fallback для secure operations. Private key, wrapping key и sealed state
остаются исключительно client-side. Initial bootstrap/Welcome lifecycle, pool
replenishment, existing-member Commit, ordered catch-up и same-device rejoin
реализованы. Fork/KAT review, browser + PostgreSQL production-like acceptance и
финальный log/security audit остаются release gates.

UI не вызывает concrete crypto adapter: application-facing async operations
`protectText/unprotectText` получают intent DTO с conversation/client-message
binding и возвращают versioned result. Exact-version router fail closed; tombstone
обходит decrypt полностью, а unavailable/corrupt content становится безопасным
per-message placeholder без raw bytes/error. По мере реализации boundary расширяется
на `encryptAttachment/decryptAttachment` и MLS membership operations, сохраняя то же
направление зависимостей.

Для direct plaintext существует в RAM только пока нужен. Group v1 content является
server-readable исключением до `BL-051`. Persistent local archive дополнительно
шифруется device-local storage key. MLS/WebCrypto/IndexedDB находятся за dedicated
adapter/worker boundary; worker и non-extractable wrapping key уменьшают accidental
exposure, но не защищают от arbitrary same-origin XSS. Потеря всех device states не
восстанавливается password reset: это visible identity reset и потеря недоступной
server history.

### 10.1 Current conversation protocol policy

Backend применяет policy после authorization и exact historical idempotency lookup,
но до создания нового message:

```text
new direct message  → protocol_version=2 + current READY generation/epoch/roster
new group message   → protocol_version=1 + no crypto generation/epoch
historical retry    → exact stored envelope may be returned idempotently
history/sync read   → dispatch by protocol_version stored on each row
```

Такой порядок сохраняет безопасный retry старого direct v1 сообщения, но не позволяет
создать новое direct v1. Group v2 отклоняется, а клиент вообще не вызывает для group
bootstrap/Welcome/Commit reconciliation. Уже сохранённые rows никогда не
decrypt/re-encrypt массово: v1 остаётся помеченным non-E2EE, v2 требует локального
MLS state. Потеря локального state не включает fallback.

Direct multi-device topology остаётся MLS group из независимых leaves всех active
devices обоих пользователей. Новое device получает Welcome и читает future epochs;
история до enrollment доступна только через будущий explicit device-to-device
transfer `BL-015`, а не через выдачу keys сервером. Revoked device исключается
следующим Commit и не получает future messages.

## 11. Attachments и media storage

Вложения имеют два разных security flow и не маскируются одним названием.

Текущий group v1 flow:

```text
client validates type/size and computes SHA-256
→ streams original bytes to an authenticated group-only endpoint
→ server verifies membership, limits, digest and quota
→ server stores server-readable bytes under an opaque storage key
→ group v1 message carries up to 10 ordered display metadata/attachment IDs
→ every download rechecks active membership, committed message and expiry
```

Это сознательно **не E2EE**: server видит group message, filename metadata и media
bytes. UI обязан обозначать это; direct MLS v2 принимает только locally encrypted
opaque bytes/metadata и server не создаёт plaintext fallback для личного чата.

Direct MLS attachment flow (`WP-087`) имеет другую границу:

```text
client validates type/size
→ creates random file key
→ encrypts locally
→ streams encrypted bytes
→ server stores opaque blob
→ encrypted message carries attachment metadata/key material
```

Первый production-oriented slice использует bounded whole-file WebCrypto вместо
самодельного streaming crypto framing: AES-256-GCM, random independent 256-bit key и
96-bit nonce на attachment, 128-bit tag и AAD
`schema + conversation_id + client_attachment_id + original kind/MIME/byte size`.
Обычный direct media/file ограничен ciphertext ceiling 25 MiB, video note — 8 MiB и
60 секундами. Key/nonce, original filename/MIME/kind/size находятся только внутри
MLS v2 application content и encrypted local message archive/outbox; Vue получает
display projection без key material. Malformed metadata, changed AAD и corrupt bytes
fail closed. Resumable/chunked attachment encryption требует отдельного
стандартизованного framing review и не имитируется в этом slice.

Direct upload принудительно использует server metadata `file` и
`application/octet-stream`; сервер видит ciphertext size/digest, conversation,
uploader device и opaque IDs, но не исходный media kind/MIME/name/size или file key.
Attachment commit разрешён только exact direct MLS v2 generation/epoch. Group v1
сохраняет прежний server-readable contract и предупреждение без E2EE.

В обоих flow server-generated `storage_key` — opaque logical key. Client filename
никогда не используется как filesystem path и сейчас хранится только внутри
versioned group message envelope. Application зависит от `MediaStorage`, default
adapter — `LocalMediaStorage(/data/media)`. Upload/download streaming и bounded;
server-side thumbnail/transcoding отсутствуют. Typed `image` и `video` принимаются
только по bounded allowlist browser-safe MIME и могут возвращаться inline с
`nosniff`; generic `file` принимает любое bounded MIME/расширение, но всегда
возвращается как `application/octet-stream` attachment. Это не позволяет HTML, SVG
или другому active content исполняться как документ внутри application origin.
Sticker presentation не вводит новый transport/storage flow: клиент принимает только
bounded `image/gif` или `image/webp`, передаёт их через существующий attachment upload
и хранит presentation metadata внутри versioned message envelope. Direct v2 metadata
остаётся под MLS-защитой, group v1 остаётся явно server-readable. Внешний GIF/sticker
provider отсутствует, поэтому search query, IP и conversation context ему не уходят;
TGS/Lottie и удалённые sticker packs требуют отдельного формата и security review.
HTTP gateway считает upload SHA-256 инкрементально по `Blob.stream()` через небольшой
audited hash adapter. Direct first slice сначала выполняет отдельно описанную bounded
whole-file WebCrypto operation; group flow не материализует видео вторым buffer.

Frontend никогда не навигирует browser/PWA напрямую на protected media URL и не
открывает его через `_blank`: standalone PWA и внешний browser могут иметь разный
cookie context. Download infrastructure gateway выполняет same-origin binary `fetch`
с `credentials: include`. Upload использует same-origin `XMLHttpRequest` только в
этом binary adapter, поскольку стандартный browser `fetch` не предоставляет upload
progress events; `withCredentials`, CSRF header, status/error mapping и strict JSON
receipt остаются теми же. Typed application callback получает только монотонные
bounded `uploadedBytes/totalBytes`, composable агрегирует sequential batch по сумме
байтов, а Vue лишь отображает общий и per-item progress. Application сверяет
conversation/attachment metadata и bounded byte size, а presentation создаёт только
краткоживущий Blob URL. Image/video
URL лениво создаётся около viewport, отзывается при удалении/unmount и открывается во
встроенном fullscreen viewer с keyboard/swipe navigation; для image timeline получает
bounded 512 px preview, а full-resolution Blob читается только по явному open/download.
Тяжёлая client-side preview generation ограничена двумя concurrent jobs. Видео
использует native browser controls, а unsupported codec получает безопасный download
fallback. File Blob скачивается без выхода из приложения. Composer разделяет media picker с
`accept="image/*,video/*"` и unrestricted file picker: конкретный системный UI
галереи остаётся ответственностью OS/browser.

Original image File остаётся upload source и не используется как уменьшенный DOM
preview. App-scoped `ImageThumbnailPort` один раз декодирует его, сохраняет original
pixel dimensions для message metadata, рисует локальный PNG maximum edge 160 px и
немедленно освобождает full-resolution bitmap. Reply на доступное image message
лениво проходит через тот же adapter с maximum edge 96 px только около viewport и
показывает compact 40×40 crop. Direct blob до этого получается через обычный
authorized client-side decrypt boundary. Оба thumbnail transient: server/persistent
cache/schema не меняются, object URL отзывается при remove/unmount.

`WP-073` добавляет `video_note` как presentation metadata поверх того же group v1
`video` attachment, не как новый storage/media kind. Старый клиент игнорирует
необязательные metadata и показывает обычное видео. Browser adapter после user
gesture запрашивает camera/microphone, runtime-negotiates MP4/WebM, записывает
квадратный 720×720 поток с bounded 30 fps / 900 Kbit video / 96 Kbit mono speech
audio и
останавливает все tracks при stop/cancel/error/background/unmount. Client maximum —
60 секунд и 8 MiB; обычный group video сохраняет общий 100 MiB limit. Camera switch
меняет только client capture source; crop/composition с high-quality canvas smoothing
и throttled 30-fps draw loop выполняется локально там, где доступен
`canvas.captureStream`, с direct MediaRecorder
fallback. Camera resolution/FPS остаются ideal constraints без hard minimum, поэтому
low-end device может выбрать меньший поддерживаемый профиль. Target aggregate bitrate
даёт около 7.47 MB за 60 секунд до container overhead и остаётся ниже 8 MiB admission;
итоговый Blob всё равно fail closed проверяется по exact byte size. Server не получает
отдельный camera signal и не делает thumbnail, crop или transcoding. Hold/release,
swipe-left cancel и swipe-up lock являются presentation interaction; authorized
upload, message idempotency, TTL, cleanup и download/cache correctness не меняются.

После `WP-071` group v1 download проходит через отдельный encrypted device cache.
`yv-chat-media-cache-v1` хранит только non-extractable per-user-device AES-256-GCM
key и bounded operational index; bytes пишутся 1 MiB authenticated chunks в opaque
OPFS objects, а browser без OPFS использует отдельный fallback object store той же
media DB. AAD связывает owner user/device, conversation, attachment, kind, MIME,
размер, server expiry и chunk index. Existing message/snapshot/outbox/conversation
crypto/MLS vault databases не мигрируются и вообще не открываются этим adapter.

Persistent LRU ceiling — 2 GiB на user+device; expired entries удаляются независимо
от server cleanup. Это application maximum, а не обещание quota: browser/OS может
дать меньше или evict origin storage. Cache failure является miss и возвращает поток
к authenticated server download. Bounded 128 MiB hot RAM LRU убирает OPFS read при
A → B → A; он очищается при messenger unmount/logout. Local cache не является backup
и не продлевает server TTL. Group v1 original bytes защищаются device-local cache
key; direct v2 cache принимает только уже client-encrypted ciphertext и расшифровывает
его в application memory после чтения.

`WP-143` добавляет отдельный `timeline-preview-v1` cache variant для image.
Preview шифруется тем же non-extractable device cache key, имеет собственный opaque
storage key и AAD, включающий original attachment metadata, expiry, variant, preview
размер/MIME и chunk index. Он учитывается в том же 2 GiB LRU и удаляется общим
device-cache clear. `WP-144` расширяет encrypted variant на direct image после
client-side attachment decrypt: OPFS/IndexedDB содержит только device-key AES-GCM
ciphertext, а отдельная original direct entry остаётся исключительно server
attachment ciphertext. После restart preview читается до original и не требует
повторного attachment decrypt/image resize. Full-resolution URL создаётся отдельно
только в viewer/download path. Fullscreen viewer кладёт transient same-URL history entry,
поэтому browser/Android Back сначала закрывает viewer; pinch сохраняет content point
под текущим centroid, а transformed image не перекрывает controls.

`WP-072` добавляет settings operations поверх того же `MediaCache` port: inspect
возвращает только aggregate plaintext byte count, entry count и application ceiling,
а clear принимает exact current `user_id + device_id`. Clear сначала invalidates
decrypted hot LRU generation, затем удаляет только принадлежащие scope media entries,
opaque OPFS/IDB objects и отдельный media key. Message archive, snapshot, outbox,
session/device identity, conversation checkpoints и MLS vault не открываются этой
операцией. In-flight download со старой generation может завершить UI request, но не
имеет права снова положить bytes в persistent/hot cache после clear.

Message text URL presentation выполняется только client-side после decrypt. Typed
segmenter принимает `http://`, `https://` и shorthand `www.`, валидирует URL через
browser `URL`, trim-ит только внешнюю punctuation и выдаёт обычный escaped Vue anchor
с `target="_blank"` и `rel="noopener noreferrer external"`. `javascript:`, `data:`,
`file:` и HTML-looking text остаются inert text. Unfurl/network preview отсутствует:
server и third-party endpoint не узнают ссылку до явного click пользователя.
Мобильная PWA не может гарантированно открыть HTTP(S) в отдельном browser app:
Chrome управляет Custom Tab и перехватывает даже intent к собственному package.
Не добавлять недоказанный intent workaround или обещание force external launch;
см. https://web.dev/learn/pwa/windows#force_a_browsers_navigation и Chromium
`components/external_intents/.../ExternalNavigationHandler.java:isNavigationToSelf`.
`WP-149` вместо автоматического открытия внешнего message-link в Android standalone
показывает native HTML dialog с copy/share/explicit open/cancel. `ExternalLinks`
port изолирует capability и system share; UI сохраняет canonical href и использует
существующий `ClipboardPort`. Menu не делает network requests, не сохраняет URL,
не перехватывает modified clicks и не распространяется на native/desktop/iOS.
Обычный open остаётся browser-controlled; системное share требует отдельного клика.


Authentication может ротировать opaque credential на любом authenticated GET.
Поэтому attachment route обязан перенести каждый `Set-Cookie` из injected auth
response в фактически возвращаемый `StreamingResponse`; иначе database уже примет
новый digest, а browser останется со старым credential и после grace получит replay
revocation.

Committed group media наследует server-side `Message.expires_at` (production 365 days),
uncommitted upload живёт не больше 24 часов. Bounded cleanup блокирует expiry batch
через persistence adapter, терпит already-missing blob и удаляет metadata. Default
limits: 12 MiB image, 100 MiB video, 25 MiB generic file, 5 GiB active media per
uploader и 10 attachment IDs на message; UI отправляет ordered batch до 10 элементов
одним сообщением и повторяет partial failure с теми же client attachment IDs.

Production использует persistent Compose volume, общий для API и cleanup, с
one-shot permission init; он не публикует port и не добавляет container nginx.
Переход на внешний S3 требует реализации `S3MediaStorage`, копирования существующих
opaque keys и проверяемого cutover/rollback. Domain, use cases, HTTP message schema и
таблица metadata при сохранении key-space не меняются; MinIO на том же VPS не нужен.

## 12. Server retention и local-first storage

Server и device выполняют разные роли:

```text
server ciphertext = delivery/sync mailbox within TTL
device encrypted archive = long-term local history after sync
```

Целевая схема IndexedDB хранит conversation index, encrypted local messages, sync
cursor, read state, crypto state, attachment metadata и outbox. Большие encrypted
media blobs предпочтительно хранятся в OPFS/origin-private storage.

Device-local archive не является безусловным backup: site data/PWA может быть удалена. Новый device получает только server retention window; старая история переносится отдельным authenticated encrypted device-to-device flow.

Device-to-device history relay остаётся best-effort переносом только тех записей,
которые источник ещё может authenticated расшифровать. Source gaps считаются и не
маскируются. На приёмнике unreadable/corrupt encrypted chunk карантинит только свой
conversation: chunk подтверждается, conversation явно попадает в skipped и остальные
чаты продолжают sync. Decrypted mismatch pairing/sender/target/conversation binding
не является «битой историей», не подтверждается и завершает попытку fail-closed.

Local text retention может быть longer/forever. Media cache byte-bounded, LRU и имеет explicit pinned policy.

Message archive, messenger snapshot и media cache освобождают открытые IndexedDB
connections на `versionchange` и при `pagehide`, чтобы новая PWA version могла
выполнить schema upgrade без зависшей старой вкладки. Transient open/read failure
сбрасывает cached connection promise и допускает bounded retry в следующей операции;
отказ отдельного messenger snapshot не помечает message archive потерянным. Наличие
media bytes в origin storage не доказывает доступность encrypted message archive:
это независимые stores с разными keys и recovery boundaries.

Локальная immutable identity сообщения состоит из routing/order metadata,
`created_at`, protocol envelope и ciphertext, но не из server retention projection.
`expires_at` может extension-only измениться после reconciliation или прийти позже с
peer archive; одинаковые envelopes объединяют его монотонно через более поздний
timestamp и не теряют существующий local plaintext projection. Более старая копия не
может сократить уже сохранённый срок. Несовпадение ciphertext, sender, sequence,
message/conversation ID или иных immutable полей по-прежнему считается corruption и
обрабатывается fail-closed.

Message retention задаётся typed bootstrap settings. Code/development defaults
остаются короткими, а production `.env` использует принятую годовую policy:

```text
ciphertext TTL        30 days code default / 365 days production
sync event retention  30 days
tombstone retention   90 days code default / 730 days production
cleanup batch         200 rows
cleanup cadence       5 minutes
```

`expires_at` вычисляется server-side при создании. Отдельный low-memory `cleanup`
process из того же backend image сначала purges bounded expired tombstones, затем
берёт bounded active expiry batch через `FOR UPDATE SKIP LOCKED`, scrubs ciphertext и
атомарно пишет те же recipient-specific `message_deleted` events. Повторный или
concurrent run безопасен; process пишет только structured counts без IDs/content.
Automatic tombstone получает `deleted_at = expires_at`, поэтому retention считается
от server expiry, а не от случайной задержки worker. Cleanup — отдельный process и не
имеет общего in-memory WebSocket hub с API: он не симулирует realtime publish.
Durable sync/reconnect и 30-секундный frontend fallback poll являются correctness
path; WebSocket нужен только для уменьшения latency ручного удаления в API process.

После tombstone retention row удаляется физически, но conversation high-water остаётся.
В течение tombstone window full message resync возвращает deletion marker даже после
истечения ordinary sync events. После этого новый device не получает более старую
server history — она возможна только через будущий secure device-to-device transfer.
Backup retention не должна сохранять TTL-deleted ciphertext бесконечно.

`ADR-0006` фиксирует extension-only смену production policy. Migration поднимает
сохранившиеся active messages до `max(expires_at, created_at + 365 days)` и
выравнивает committed attachment expiry. После healthy API rollout deployment
повторяет reconciliation с фактической typed configuration, закрывая окно записи
старым API между migration и container replacement. Повтор безопасен и пишет только
aggregate counts. Tombstones/pending uploads не продлеваются; уменьшение config
меняет только новые messages и не сокращает существующие rows задним числом.

Attachment cleanup реализован тем же low-memory process: pending blobs имеют
24-hour TTL, committed blobs наследуют message expiry и удаляются bounded/idempotent
через `MediaStorage`; direct encrypted blob использует тот же opaque storage и cleanup,
не раскрывая key/plaintext.

## 13. PWA, realtime и Web Push

Install surface является частью versioned frontend: HTML явно подключает
`/manifest.webmanifest` (не полагается на implicit module injection), manifest имеет стабильные
`id=/`, `scope=/`, `start_url=/`, отдельные прозрачные `any` и full-bleed opaque
`maskable` PNG 192/512, а Apple получает 152/167/180 touch icons и media-matched
portrait startup images. Канонический знак хранится как SVG без baked platform
shape; deterministic `sharp` script генерирует все raster derivatives. Критическое
содержимое maskable icon находится в центральной W3C safe-zone radius 40%, поэтому
circle/squircle применяет сама ОС. Android-generated splash не использует Apple
startup PNG: Chrome/ОС строят его из manifest `background_color` и install icon.
Поэтому `icon-v3-maskable-*` имеет однотонный full-bleed canvas, пиксельно совпадающий
с `#07111f`, а прозрачный `icon-v3-any-*` остаётся отдельным ресурсом. Install
candidates только 192/512; favicon 32 не участвует в WebAPK. Новое поколение меняет
URL, но Android launcher всё равно может удерживать icon уже установленной PWA до
uninstall/reinstall.
Большие startup PNG не precache-ятся все вместе: браузер выбирает только подходящий
media resource, тогда как app shell, standard icons и crypto WASM остаются в
согласованном Workbox release.

`WP-162`: приложение само предлагает установку. `AppInstaller` перехватывает
`beforeinstallprompt` (Chrome и Edge на Android, Windows, macOS) и показывает системный
диалог по кнопке; на iOS такого API нет, поэтому показывается инструкция «Поделиться» →
«На экран „Домой“». Отказ запоминается на 30 дней (`localStorage`, не секрет), кнопка
остаётся в настройках. В native сборке предложение не показывается.

Web Share Target (`/share-target` в manifest) принимает текст и файлы из системного меню
«Поделиться» на Android и настольных Chromium. POST обрабатывает `public/sw-share.js`
на устройстве: содержимое живёт только в памяти worker-а до 60 секунд, выдаётся странице
один раз по случайному id и не пишется в Cache Storage, IndexedDB или логи. Дальше
человек сам выбирает чат, содержимое попадает в черновик и отправляется обычным путём
этого чата; автоматической отправки нет, поэтому чужая страница, отправившая форму на
этот адрес, может лишь открыть выбор чата. Без активного worker-а сервер отвечает
редиректом, не читая body. iOS не поддерживает share target у PWA: там нужен
Share Extension в native приложении.

Service Worker использует `autoUpdate`: compatible waiting worker выполняет
`skipWaiting`/`clientsClaim`, после activation controlled page автоматически
перезагружается. Application coordinator проверяет registration при старте, при
возврате visible page в foreground и bounded раз в минуту; concurrent checks
coalesce, transient failure не ломает работающую версию и не создаёт reload loop.
Активация не удаляет IndexedDB, device-local ключ или локальный архив. Миграции
локальной схемы обязаны оставаться совместимыми с установленной версией до
активации нового app shell; очистка site data не является штатным способом
обновления, потому что она уничтожит локальные ключи и архив.

Root `html/body` не является scroll container и использует
`overscroll-behavior: none`: это выключает Chrome pull-to-refresh, но не запрещает
`overflow: auto` у bounded conversation list и timeline. На narrow viewport mobile
tabs используют пару `safe-area-inset-bottom`/`safe-area-max-inset-bottom`: maximum
inset задаёт стабильную высоту и padding, а fixed bottom смещается на разницу dynamic
и maximum inset. Непрозрачный `surface-solid` продолжается под Android gesture pill;
theme-color синхронизируется с выбранной light/dark темой.

Реализованная после `WP-043` PWA startup схема:

```text
encrypted snapshot + cached latest envelopes
              ↓
render local conversation list/timeline
              ↓
sync(persisted cursor) → apply delta → atomically persist a coherent snapshot

no snapshot / corrupt snapshot / reset-required
              ↓
authoritative full bootstrap → persist new snapshot
```

Offline mutation path после `WP-044`:

```text
protect once + allocate client_message_id
              ↓
durable encrypted enqueue (до HTTP)
              ↓
pending → sending → server exact-idempotent POST → sent
              ↓                                      ↓
retryable error + bounded backoff          authoritative local reconcile
              ↓                                      ↓
same immutable envelope                    remove queue entry
```

Permanent 4xx остаётся `failed` до explicit manual retry. Network/408/429/5xx и
malformed acknowledgement считаются retryable; они не создают новый ID/envelope.

Состояние после `WP-042`: backend имеет отдельный authorized latest/exclusive-before
history use case и SQL adapter. Page возвращается ascending, `has_more` вычисляется
bounded чтением `limit + 1`, поэтому TTL gaps не считаются концом истории. Старый
forward `after_sequence` contract сохранён для realtime catch-up.

Browser history orchestration сосредоточена в application service
`ConversationHistory`: он выбирает network/cache fallback, не позволяет stale
локальному cursor перескочить через ещё не загруженную server page и ограничивает
reactive window. Сам archive — отдельный application port; infrastructure разделена
на IndexedDB adapter `yv-chat-messages-v1`, crypto/validation codec и общие typed
transaction primitives. Для каждого account в browser installation создаётся
non-extractable AES-256-GCM key. Каждый transport envelope шифруется с random 96-bit
IV и AAD `schema + owner + conversation + sequence`; scope/sequence mismatch,
изменённый ciphertext и malformed payload fail closed. Adapter сериализует только
явную проекцию `OpaqueMessage`: `TimelineMessage.displayBody` и другой decrypted UI
state не попадают в storage. Archive ограничен 2000 envelopes на conversation.

Клиент сначала пробует encrypted cached latest page, затем reconciles её с server
cursor catch-up. `load older` использует exclusive cursor и сохраняет scroll anchor.
Reactive/DOM window ограничен 300 envelopes; при уходе в более ранний диапазон UI
показывает явный возврат к latest. IndexedDB denial/corruption отключает archive на
текущую сессию и показывает non-blocking warning, не ломая online sync.

Повторное A → B → A внутри живого app instance не перечитывает тот же decrypted
window: messenger держит bounded LRU из 12 последних reactive windows только в RAM и
рисует его до cursor catch-up. Это не persistent plaintext cache и не источник
authoritative ordering. Cold start/saved anchor по-прежнему читается из encrypted
IndexedDB; server reconciliation идёт после local paint, а поздний async result не
может примениться к уже другому active conversation. Viewport anchor захватывается в
момент scroll и flush-ится до смены conversation, поэтому debounce не перепривязывает
позицию к новому chat.

Durable `message_deleted` event не вызывает грубый timeline reset: клиент через
отдельный authorized `GetMessage` use case получает конкретный tombstone, заменяет
loaded item и идемпотентно перезаписывает encrypted archive record, в том числе для
неактивного conversation. Foreign conversation/message binding возвращает 404.

Conversation/directory/read/delivery/sync snapshot находится за отдельным application
port и в отдельной versioned БД `yv-chat-messenger-snapshot-v1`. Запись содержит
только строго валидируемые transport/application DTO, ограничена 1 MiB и шифруется
AES-256-GCM под отдельным per-account non-extractable key с AAD
`schema + owner`. Snapshot не содержит message bodies, session credentials или
private protocol state. Cursor сохраняется только после успешного применения sync
page и только если encrypted message archive доступен: cursor не может обогнать
локально сохранённые envelopes. Повреждение ciphertext/key/schema fail closed и
переводит startup на network bootstrap.

Message outbox находится за отдельным application port в
`yv-chat-message-outbox-v1`. Raw record открывает только owner/sender-device/client
IDs для bounded indexing; immutable envelope и status DTO находятся внутри
AES-256-GCM ciphertext с random 96-bit IV и AAD
`schema + owner + sender_device_id + client_message_id`. Per-account key
non-extractable. Queue ограничена 250 entries на account, codec ограничивает
record/envelope, проверяет scope/state/date/base64 и fail closed при
tamper/schema/key mismatch.
`QueueOutgoingMessage` сначала защищает текст и durable-enqueue-ит exact envelope;
никакого fallback direct POST при storage/quota failure нет, поэтому composer draft
не очищается. `DeliverOutboxMessage` durable-переводит запись в `sending` до HTTP,
проверяет typed receipt на owner/device/conversation/client/protocol binding и только потом
помечает `sent`. Crash до/после server commit оставляет `sending`/`sent`; следующий
startup повторяет тот же request, а backend uniqueness
`(sender_device_id, client_message_id)` возвращает тот же message или 409 при попытке
изменить immutable envelope.

Current `/api/v1/me` возвращает безопасный `device_id` именно authenticated session.
Он нужен только как local storage/idempotency scope, не принимается backend от
клиента при send и не становится authorization factor. Login создаёт новый backend
device, поэтому outbox adapter читает и изменяет только записи текущей пары
`(owner_user_id, sender_device_id)`: stale envelope предыдущего login-device не может
быть повторён под новой uniqueness pair и создать логический duplicate. Старые записи
не удаляются молча; явный lifecycle/cleanup orphaned device queues остаётся hardening
item, а общий account limit не даёт им расти без границ.

Для active conversation receipt преобразуется обратно в authoritative
`OpaqueMessage`, записывается в encrypted history и заменяет optimistic bubble до
удаления outbox entry. Для неактивного conversation server sync event остаётся
correctness path. Startup, успешный WebSocket `onOpen`, durable realtime hints и
30-секундный fallback poll запускают flush. Service Worker Background Sync пока не
включён: он должен появиться только вместе с проверенной cross-release совместимостью
IndexedDB и MLS protocol-state transaction. Параллельные вкладки могут сделать
лишний exact retry, но server duplicate не создаётся; cross-tab lease остаётся
hardening item.

MLS v2 application content имеет отдельный replay-safe local read path. OpenMLS
receive replay protection не ослабляется ради повторного UI render. При первом
protect/unprotect Worker шифрует bounded plaintext тем же non-extractable device
wrapping key и одной IndexedDB transaction записывает одновременно новый sealed
provider revision и keyed `device + conversation + client_message` content record.
Повторный render/reload читает этот encrypted record и не передаёт старый
PrivateMessage в OpenMLS второй раз. Transaction failure откатывает обе записи и
runtime уничтожает потенциально продвинутый in-memory state.

Это ещё не полный local-first: protocol state уже хранится в sealed atomic
IndexedDB crypto vault, но attachment metadata/media/drafts, IndexedDB/OPFS
cross-version upgrade compatibility, Background Sync ownership и secure
device-to-device history transfer остаются в `BL-024`, `BL-025` и `BL-015`.
Workbox по-прежнему кэширует только executable app shell/assets, а user-data БД
принадлежат application adapters и не попадают в Cache Storage Service Worker.

WebSocket обслуживает foreground realtime и передаёт только wake-up hints. Web Push будит background Service Worker. Sync восстанавливает correctness. Current implementation сохраняет редкий HTTP fallback poll, поэтому недоступный WebSocket ухудшает latency, но не correctness.

Push subscription принадлежит device/install, не User целиком. Provider явно равен
`web`, `apns` или `fcm`; один exact device имеет один текущий destination. VAPID,
APNs signing key и FCM service-account key — production secrets. Payload содержит
только opaque routing hint (`event_id`, `conversation_id`, `message_id`/`call_id`,
`sync_required`), никогда plaintext preview. Permanent invalid subscriptions
отключаются; push failure не откатывает committed message.

Foreground/background policy и stable event IDs предотвращают двойные notifications/unread increments.

`WP-061`/`WP-117` реализуют этот boundary через `push_subscriptions`: строка принадлежит exact
`device_id + user_id`, удаляется каскадно при revoke/logout и никогда не возвращает
endpoint, native token или browser keys в status API. Current-device API предоставляет public VAPID
configuration и authenticated `GET/PUT/DELETE /api/v1/push/subscription`; state-changing
operations сохраняют обычные cookie/CSRF проверки. Provider-aware migration переводит
existing rows в `web` без изменения endpoint/keys. Infrastructure notifier получает
только typed delivery configuration из composition root, ограничивает четыре
одновременных calls, использует bounded HTTP timeout и удаляет subscription только
после provider-specific permanent-invalid ответа.

Message use case сначала commit-ит message/sync state, затем best-effort отправляет push
только другим participant users. Service Worker валидирует versioned opaque payload,
подавляет system notification при видимом app window, использует stable event tag для
deduplication и по click фокусирует/открывает exact conversation. Mobile lifecycle не
считается надёжным: worker предпочитает visible/focused window, но перебирает clients,
сначала восстанавливает task через focus, затем выполняет exact URL navigation, а при
discarded task использует `openWindow`. После восстановления активный client получает
дополнительный typed route signal с validated opaque conversation/message UUID; Nuxt
router повторно применяет его без plaintext данных. Generic title/body не содержат
sender, message или attachment metadata. WebSocket и Push остаются wake-up каналами;
authoritative cursor sync не меняется.

`WP-149` связывает confirmed read state с Web Push tray через `DeliveredNotifications`
port и `DismissReadNotifications` use case. Browser adapter перечисляет только
`yv-message-*` с validated opaque conversation/message UUID; dismiss повторно
проверяет exact tag + IDs, чтобы не удалить новое уведомление. Application сравнивает
sequence с confirmed lastReadSequence, используя уже известные timeline metadata
или существующий authorized getMessage без crypto decrypt для off-window items.
Viewport receipt, startup (включая encrypted snapshot) и read sync запускают best-effort
cleanup вне critical read path; быстрые updates coalesced без очереди запросов.
Unread count не используется как разрешение очистить весь conversation. Calls,
непрочитанные, чужие и неизвестные items сохраняются; недоступная OS/network
reconciliation повторяется при следующем startup/read sync. Закрытие по click остаётся
в Service Worker до navigation. FCM/APNs tray и background remote-device silent read
не включены: этот slice относится к Web/PWA и не меняет push payload/server contracts.


## 14. Calls

Calls появляются только после стабильных messaging, sync и E2EE.

- FastAPI/WebSocket: signaling state;
- WebRTC: audio/video media plane;
- STUN/TURN/coturn: connectivity fallback;
- Push: только wake-up hint;
- SDP/media keys не попадают в notification preview;
- PWA platform limitations документируются до обещаний native-like incoming calls.

`WP-100` реализует voice-only direct-call vertical slice. Один app-scoped
`VoiceCallCoordinator` держит bounded ephemeral state только в памяти single backend:
call/conversation/participant/device IDs, offer/answer SDP и до 64 trickle ICE
candidates на сторону. Состояние не входит в PostgreSQL/sync retention и исчезает
при restart; WebSocket reconnect получает snapshot ещё активного call. Каждый client
frame заново проверяет active account, owned non-revoked device, active membership и
`direct` conversation type. Первый ответивший callee device становится единственным
media endpoint; остальные устройства получают `answered_elsewhere`.

`WP-113` уточняет multi-device terminal semantics. Busy является локальным состоянием
конкретного device и не может завершить общий ringing call до выбора callee endpoint;
legacy `call_rejected(reason=busy)` игнорируется coordinator-ом. Явный decline остаётся
user-level действием, но sibling devices получают terminal notification и очищают
ringing UI. Answer проигравшего device после first-answer race получает device-targeted
`answered_elsewhere`, а не state conflict с закрытием всего WebSocket transport.

`WP-154` распространяет это на все call-state conflicts: WebSocket закрывается только
при ошибке авторизации (4403) или malformed payload (4400). Отправитель получает
device-targeted существующий кадр: `call_ended reason="not_active"` на answer/ICE
отсутствующего, истёкшего или завершённого звонка, `call_rejected reason="busy"` на
offer при уже существующем звонке другого участника или отвеченном звонке,
`call_rejected reason="conflict"` на чужой reused call ID. Лишние или
несвоевременные ICE и поздние terminal signals отбрасываются без завершения звонка.
Новые типы кадров и поля не вводятся: строгий parser старого клиента закрыл бы сокет;
новые клиенты игнорируют неизвестный тип кадра.

Повторный offer того же caller device завершает его прежний звонок
(`reason="replaced"`). Coordinator считает живые сокеты устройств-участников; звонок,
caller device которого (или отвеченный callee device) без сокета дольше
`CALL_RINGING_DISCONNECT_GRACE_SECONDS` (20 s) при вызове либо
`CALL_ACTIVE_DISCONNECT_GRACE_SECONDS` (45 s) после ответа, завершается с
`reason="connection_lost"`. Истечение вызова и активного звонка тоже уведомляет
стороны (`timeout`, `expired`). Очистка идёт при каждом сигнале и snapshot, а также
на heartbeat каждого соединения; уведомления публикуются вне lock. Snapshot не
отдаёт ringing offer, которому осталось меньше 10 s.

Client открывает realtime до загрузки мессенджера и после неё выполняет один catch-up,
поэтому оффер после холодного старта из уведомления приходит сразу. Call identity
операции ждут инициализации `DeviceCryptoSession` до 20 s и затем fail-closed.
`call_ended`/`call_rejected`, не отправленные из-за закрытого сокета, ждут в bounded
очереди (8 звонков, TTL 60 s) и уходят при следующем open. Отказ одного
`addIceCandidate` не завершает звонок. ICE restart при смене сети не реализован: он
требует повторной signed offer/answer negotiation.

Browser создаёт `RTCPeerConnection`, запрашивает только microphone с echo
cancellation/noise suppression/auto gain и добавляет только audio tracks. WebRTC
шифрует media стандартным DTLS-SRTP. При прямом пути audio идёт peer-to-peer; при
relay пути coturn видит routing metadata и DTLS-SRTP ciphertext, но не media keys или
plaintext. FastAPI/WebSocket никогда не становится media proxy. Это transport/media
encryption браузерного WebRTC; UI не выдаёт его за отдельный самодельный crypto
protocol и не показывает неподтверждённый safety number.

Authenticated `GET /api/v1/calls/config` возвращает только ICE configuration.
Долгоживущий `CALL_TURN_SHARED_SECRET` остаётся на backend/coturn; browser получает
HMAC-derived coturn REST credential примерно на час. Production coturn работает
отдельным root-managed Docker Compose project с host network, immutable image digest,
`64 MiB` memory limit и bounded relay ports `49160:49200`. Он получает отдельную
read-only копию TLS certificate/key, quotas и TURN shared secret, но не подключается
к application networks, PostgreSQL, media volume или Nginx и не имеет
storage/recording path. `incoming_call` Push не содержит SDP, ICE, display name или
message/media content — только version/event/conversation/call IDs.

Public STUN/TURN listeners неизбежно доступны для scan/flood traffic, но успешная
relay allocation требует short-lived HMAC credential. Coturn дополнительно имеет
per-user/global allocation quotas, per-allocation и aggregate bandwidth caps,
bounded relay-port range, stateless challenge nonces и per-source UDP `401`
rate-limit. Это ограничивает abuse/reflection и ущерб от временно утёкшей browser
credential; обычный STUN Binding остаётся публичным для NAT discovery и сам по себе
не может создать application call или получить доступ к chat/session state.

`WP-101` добавляет только client-side UX поверх этого media/signaling boundary.
Foreground ringtone и ringback синтезируются локальным Web Audio adapter и
останавливаются вместе с call state; background Service Worker может запросить
generic notification/vibration, но конкретный sound и delivery остаются политикой
browser/OS. После terminal transition caller один раз создаёт typed call summary
(`completed/missed/declined/busy/cancelled/failed`, bounded duration) через обычный
direct MLS v2 outbox. Поэтому summary синхронизируется и хранится как opaque message
ciphertext; ephemeral SDP/ICE call coordinator при этом не становится durable call
database.

Remote audio output выбирается только через standard secure-context
`HTMLMediaElement.setSinkId()` и `audiooutput` devices, обновляемые по `devicechange`.
`WP-103` показывает в fullscreen call UI системный маршрут и только реально
enumerated speaker/earpiece/headphones/Bluetooth sinks. Если browser поддерживает
`MediaDevices.selectAudioOutput()`, отдельное прямое user action открывает его native
picker; выданный устройству permission sink добавляется в список и применяется через
тот же `setSinkId()`. Отключение выбранной гарнитуры атомарно возвращает remote audio
на system default (`sinkId = ""`). Device IDs и labels остаются только в browser и не
передаются backend, signaling или coturn.
Если browser не раскрывает отдельный earpiece/speaker/Bluetooth sink, routing остаётся
за системой. Web PWA не использует камеру или другие эвристики как fake proximity:
текущий Proximity Sensor draft не реализован browser engines, а web API для
принудительного выключения дисплея нет. Phone audio-session и proximity screen-off
реализуются только Capacitor call-audio adapter и не обещаются PWA. Native
incoming-call surface по-прежнему требует отдельные CallKit/PushKit и Android
Telecom capabilities.

`WP-102` добавляет локальное presentation-состояние `callMinimized` в chat
workspace, не создавая второй media/signaling owner. Полноэкранный call dialog может
уступить место компактной строке над conversation list/workspace; она получает тот
же immutable `VoiceCallState` и вызывает те же accept/reject/mute/hangup operations
единственного `BrowserVoiceCallService`. Смена active conversation не меняет peer
текущего звонка, не пересоздаёт `RTCPeerConnection` и не останавливает microphone.
Новый `call_id`, `ended` или `error` сбрасывают compact state и снова открывают
полный call UI.

Криптографическая аутентификация WebRTC endpoint не смешивается с этим UI slice.
`BL-078` отдельно требует versioned DTLS fingerprint binding к MLS device identity,
anti-replay call context, verification-code UX, ADR и negative MITM tests до любых
заявлений о защите от compromised signaling backend.

`WP-104` реализует эту границу по ADR-0005 и отдельному call threat model. Sealed
Rust/OpenMLS runtime подписывает canonical SHA-256 DTLS fingerprint credential key
текущего MLS leaf; remote key ищется исключительно в локальном MLS roster. Call
signaling v2 связывает signature с role, conversation/call UUID и обеими сторонами,
а answer также с конкретным ответившим device. SDP применяется только после
успешной проверки. Одинаковый comparison code выводится из обоих локально
проверенных bindings и не принимается от signaling. V1 не является fallback.

`WP-105` добавляет opt-in video без второго signaling/key lifecycle. Caller и callee
заранее согласуют bidirectional video transceiver в offer/answer с тем же
MLS-authenticated DTLS fingerprint, а явное user action позднее устанавливает или
убирает camera track через `RTCRtpSender.replaceTrack()`. Camera capture не начинается
автоматически; local track останавливается на camera-off и любом terminal cleanup.
Remote video state следует browser track mute/unmute/ended, а не доверенному server
флагу. Bounded 720p/24–30fps capture и sender bitrate работают вместе со стандартным
WebRTC congestion control; fixed HD/fps не гарантируются. FastAPI/coturn остаются
storage-free encrypted packet path, Nginx и call signaling schema не меняются.
Signaling relay всё ещё может испортить media sections и сорвать/понизить video как
DoS, но не может незаметно заменить DTLS media endpoint без ошибки MLS binding.

На caller video transceiver создаётся до offer. Callee не создаёт конкурирующий media
section в browser с `getTransceivers()`: после verified remote offer он выбирает
negotiated remote video transceiver, выставляет `sendrecv` до `createAnswer()` и
сохраняет именно его sender для последующего `replaceTrack()`. Это делает позднее
включение камеры симметричным, не добавляя renegotiation или новый trust source.

`WP-106` фиксирует transport ordering как явный client invariant: trickle ICE,
сгенерированный после `setLocalDescription()`, остаётся в bounded local buffer до
успешной отправки соответствующего MLS-authenticated offer/answer. Это сохраняет
fail-closed backend state machine, где callee candidate не принимается до device-bound
answer, и устраняет timing race между WebRTC ICE gathering и async MLS signing.
После verified answer initial connection ограничен 30 секундами, а временный
`disconnected` — 15 секундами; timeout завершает только ephemeral call и не меняет
MLS/session/message state. SDP всё так же применяется лишь после device signature
verification, поэтому ordering/timeout не создают новый источник crypto trust.

Remote video sink существует весь negotiated call lifecycle независимо от текущего
track mute state; browser track остаётся единственным источником camera visibility.
Fullscreen overlay является app-scoped sibling route workspace, поэтому смена или
скрытие active conversation не прячет текущий звонок и не создаёт второй call owner.
Remote media заполняет viewport через `cover` при близком aspect ratio, но использует
`contain` при сильном несовпадении decoded stream и viewport, чтобы portrait video не
обрезалось на landscape screen и наоборот. Local camera остаётся corner PiP, а
audio-output selector открывается только явным user action.

`WP-137` добавляет screen capture как ещё один локальный источник уже согласованного
video sender. Только явное нажатие вызывает `getDisplayMedia()`; browser/OS picker
владеет перечислением и выбором всего экрана, конкретного монитора, окна или вкладки.
Приложение не получает права заранее и не подменяет picker собственным списком.
Выбранный track получает `contentHint=detail`, default target/ceiling 15 fps,
1920×1080 и sender cap 1.8 Mbit/s (выбор профиля расширен в `WP-148`) с `maintain-resolution`, чтобы при ограниченном TURN budget
сохранять читаемость текста раньше плавности анимации. Capture заменяет camera track
через `RTCRtpSender.replaceTrack()` без renegotiation и без изменения подписанного
SDP/DTLS identity binding.

При начале share предыдущая camera capture освобождается. Если камера была включена,
ее intent запоминается только в памяти и после UI stop либо browser `ended` camera
запрашивается заново; отмена picker не выключает действующую камеру. Любой
hangup/error/reset останавливает screen track и очищает listener. Screen bytes идут
только через WebRTC DTLS-SRTP direct/TURN media plane: FastAPI/WebSocket не получает,
не пишет и не логирует изображение. System audio capture и одновременные отдельные
camera+screen tracks не входят в этот slice. На platform без `getDisplayMedia()`
capability остаётся disabled, а native WebView screen capture не обещается.

`WP-140` добавляет обязательный local anti-recursion invariant. Перед заменой sender
track sharing client перестаёт рисовать remote video в call surface и никогда не
присоединяет screen stream к local preview element; remote WebRTC track при этом
остаётся подключённым и audio не меняется. Поэтому захваченный monitor/window не содержит
screen-derived call video даже при одновременном share обоих участников. Picker
получает `selfBrowserSurface=exclude` и `surfaceSwitching=exclude`, но эти значения —
только browser preferences и не считаются единственной защитой: user agent вправе их
игнорировать. После stop обычный remote video rendering и camera restore возвращаются.

`WP-147` сериализует входящие signaling frames внутри call adapter: async MLS
verification не позволяет ICE обогнать offer/answer. Повторный offer/answer из
reconnect snapshot не пересоздаёт peer и не возвращает active call в connecting.
Verified answer публикует identity state перед применением remote SDP, чтобы быстрый
`connected` event не вызвал ложный identity failure; invalid binding по-прежнему
не достигает `setRemoteDescription`. Async media/signing completion проверяет
поколение lifecycle, а события закрытого peer не меняют следующий звонок. Pending
remote ICE ограничен 64 entries. Это локальное упорядочивание; wire protocol и
server authorization не меняются, ICE restart/renegotiation не добавляются.

Default capture envelope ограничен 1080p/15fps уже при запросе экрана, а не только
encoder sender cap; `WP-148` добавляет явный выбор более высокого/низкого профиля. На время share remote video element отсоединён от stream, включая
повторный mount overlay; после stop он подключается снова. Audio playback получает
отдельный audio-only MediaStream и не содержит video track. Сам WebRTC receiver
остаётся активным; это сокращает playback/render work, но не обещает остановку
сетевого приёма или всех decoder затрат браузера.

Каждое явное повторное нажатие «Показать экран» синхронно вызывает новый
`getDisplayMedia` до любого await: transient user activation сохраняется, denial
не кэшируется и capability не отключается. `NotAllowedError` не позволяет отличить
отмену picker от постоянного OS denial; UI предлагает повторить и поясняет системные
настройки, `NotReadableError` также показывает recovery guidance. Web/PWA не может
сбросить macOS TCC permission или гарантировать повтор системного prompt; разрешение
может потребовать ручного изменения и перезапуска browser/PWA. Основания:
[W3C Screen Capture](https://www.w3.org/TR/screen-capture/),
[Apple screen recording permissions](https://support.apple.com/en-euro/guide/mac-help/mchld6aa7d23/mac).

`WP-148` добавляет typed `ScreenShareQuality`: resolution 720/1080/1440 и frameRate
15/30/60. Это только локальный intent, в RAM call adapter; default 1080p/15, reset
возвращает default. Никакого runtime benchmark/автоматического включения 60fps нет;
выбранный профиль остаётся только в памяти текущего call service до его reset.
Capture max/ideal width/height/fps и sender bitrate/framerate следуют одному профилю:

| Resolution | Capture envelope | 15 fps cap | 30 fps cap | 60 fps cap |
| --- | --- | --- | --- | --- |
| 720p | 1280×720 | 1.2 Mbit/s | 2.4 Mbit/s | 4.8 Mbit/s |
| 1080p | 1920×1080 | 1.8 Mbit/s | 3.6 Mbit/s | 7.2 Mbit/s |
| 1440p | 2560×1440 | 3 Mbit/s | 6 Mbit/s | 12 Mbit/s |

При active share `track.applyConstraints` меняет profile без нового permission picker,
peer или renegotiation, затем обновляются sender limits. Rejected constraints
оставляют прежний profile/capture и не завершают audio call. Операции сериализованы
с camera/share lifecycle; hangup не допускает stale completion, system `ended`
во время apply ждёт completion и завершает sharing с обычным camera restore.
`getDisplayMedia` при явном start вызывается до await даже из quality panel.
Capability/congestion/negotiated codec/source limits могут понизить фактический FPS
или resolution; UI показывает выбранный режим, а не измеренный FPS. Profile не
снимает TURN quotas: существующий example `max-bps=262144` ограничивает relay,
высокий профиль не обещает 1440p/60 на этом маршруте. Эти quotas не меняются.
Поведение основано на [Screen Capture](https://www.w3.org/TR/screen-capture/) и
[WebRTC sender parameters](https://www.w3.org/TR/webrtc/).

Fullscreen presentation после 3 секунд idle в active remote-video состоянии делает
opacity=0 у topbar/actions/scrim и прячет cursor. Remote video sink не размонтируется
и media не останавливается. Pointer move/down, touch и keyboard/focus возвращают
controls; открытые audio/quality panels, controls hover, keyboard focus, camera busy,
notice и любой не-active phase запрещают auto-hide. Focusable controls остаются
доступны клавиатуре: focusin немедленно раскрывает их. Overlay принимает initial
focus и возвращает предыдущий connected element при unmount; timer освобождается.
Reduced-motion отключает fade transition. Это не новый remote screen signal:
прозрачный idle viewing применяется и к входящему camera video, и к screen share.

### Комнаты звонков по ссылке (ADR-0007)

`BL-086` добавляет комнаты рядом с direct-звонками, не меняя `VoiceCallCoordinator`,
signaling v2 и кадры `/api/v1/realtime`. Код личных звонков на backend и frontend
(включая `BrowserVoiceCallService`) комнаты не редактируют и не рефакторят: их медиа
и соединения пишутся в новых файлах; объединение — только отдельным решением.
Две части разделены:

```text
call_rooms     durable вход и настройки (PostgreSQL)
call_sessions  живой звонок: присутствие, ожидание, сигналинг (память одного процесса)
```

Координатор живого звонка не знает про комнаты, владельцев и базу: допуск решают use
cases и передают ему участника и лимит. Команды, меняющие durable состояние, идут
через HTTP с exact `Origin` и CSRF; присутствие и WebRTC-сигналинг — через отдельный
WebSocket комнаты (следующий slice).

`WP-155` реализует durable часть. `call_rooms` хранит владельца, необязательное
название (метаданные, видимые серверу), SHA-256 секрета ссылки, `link_version`,
`max_participants` 2..4 (CHECK) и необязательный срок. `call_room_guests` хранит
гостевой доступ: имя 1..40 без управляющих/format-символов, digest 256-битного
credential, версию ссылки, срок, `admitted_at`, `revoked_at`; удаление комнаты
каскадирует гостей.

Ссылка — `/call#token=<secret>`: секрет только во fragment и в HTTPS body
`POST /api/v1/call-rooms/join` (exact `Origin`, отдельный Nginx rate limit). Вход
блокирует строку комнаты, поэтому лимит ожидающих гостей держится при конкуренции.
Гость получает только `__Host-yv_call_guest` (`Secure`, `HttpOnly`,
`SameSite=Strict`, `Path=/`); этот credential не принимается ни одним endpoint
мессенджера, только `GET /api/v1/call-rooms/guest-access` и будущим сокетом комнаты.
Повторный вход по ссылке с живым доступом той же комнаты возвращает того же гостя,
сохраняя одобрение. Неверная, перевыпущенная, просроченная ссылка или неактивный
владелец дают одинаковый ответ. Перевыпуск увеличивает `link_version`, по флагу
отзывает гостей старых версий. Чужая комната неотличима от несуществующей.

`WP-156` добавляет живой звонок. `CallRoomSessionCoordinator` (APP scope, один на
процесс) держит в памяти участников, ожидающих, места и поколения подключений и
публикует типизированные события через порт в ограниченные очереди
`InMemoryCallRoomConnectionHub`; переполненная очередь закрывает соединение.
`AuthorizeCallRoomEntry` пускает владельца по сессии или гостя по cookie этой
комнаты; WebSocket `/api/v1/call-sessions/rooms/{room_id}` проверяет exact `Origin`
и доступ до accept, перепроверяет сессию и доступ периодически, ограничивает размер и
частоту сигналов. Одобрение, отзыв, завершение и удаление сначала фиксируются в
PostgreSQL, затем применяются к живому звонку. Состояние звонка не переживает
рестарт процесса: клиенты переподключаются, а одобрение гостей хранится в базе.
`GET /api/v1/call-rooms/{room_id}/ice-config` выдаёт короткоживущий TURN credential
только владельцу и одобренному гостю; direct `GET /api/v1/calls/config` не меняется.

`WP-157` добавляет frontend без изменения личных звонков: `HttpCallRoomGateway` и
строгие парсеры, отдельный `BrowserCallRoomSessionGateway` (неизвестный кадр
игнорируется, битый известный закрывает сокет) и `CallRoomSessionService` — один
сокет комнаты с переподключением 0.5/1/2/4/5 s, сразу при `online`, без повторов после
`removed`/`4401`. Раздел `/rooms` управляет комнатами через HTTP; секрет ссылки
живёт только в памяти вкладки после создания/перевыпуска. Страница `/call` работает
без auth-middleware и app-layout мессенджера (MLS, IndexedDB не поднимаются): гость
читает `#token` один раз, отправляет его в body и ждёт одобрения; владелец по
`?room=` видит ожидающих из `session_state`/`waiting_changed` и впускает их HTTP-
командой.

`WP-158` добавляет медиа комнат в отдельных файлах. Чистый `planPeerLinks` держит одно
соединение на каждого подключённого участника и пересоздаёт его при смене поколения
любой стороны; offer шлёт сторона с большим поколением, поэтому negotiation не
сталкивается. `RoomCallService` (application) маршрутизирует сигналы только к
текущему поколению, буферизует опередившие кадры, меняет треки без renegotiation и
останавливает медиа при завершении; без микрофона участник продолжает слушать.
`BrowserRoomPeer` заранее согласует audio/video transceivers, буферизует ICE до remote
description и делает ICE restart со стороны инициатора при `failed` или долгом
`disconnected`. `BrowserRoomLocalMedia` захватывает микрофон, камеру и экран только по
явному действию.

`WP-167` отвязывает звонок комнаты от страницы. Им владеет контроллер `useRoomCall`,
созданный в `app.vue`; сервисы появляются при первом звонке, звук участников играет в
`RoomCallAudio` в корне приложения. Страница `/call` — только вход: проверка устройств,
ожидание и итог. В раскладке мессенджера `RoomCallDock` показывает панель, а развёрнутый
звонок открывает поверх текущей страницы без смены адреса; переход на другой адрес его
сворачивает. Панель остаётся в вёрстке под развёрнутым звонком (`inert`), чтобы лента чата
не сдвигалась. Сворачивание доступно организатору и гостю с аккаунтом в этом браузере:
гостю без аккаунта мессенджер недоступен. В ожидании одобрения свернуть нельзя, поэтому
микрофон не включается незаметно. Уход с `/call` до допуска освобождает место, раскладка
`auth` завершает звонок. Созвон и личный звонок не идут одновременно: исходящий личный
отклоняется, принятый входящий закрывает созвон; код личных звонков при этом не меняется,
правило применяет `ChatWorkspace`.

`WP-161` фиксирует правила медиа комнат. Так как video transceiver есть всегда,
удалённый поток содержит video-трек и при выключенной камере; элемент с таким треком
не начинает воспроизведение до первого кадра. Поэтому `BrowserRoomPeer` отдаёт звук и
видео отдельными потоками (`RoomRemoteMedia`, новый объект на каждое изменение),
звук играет в отдельном `<audio>` на участника, плитки видео всегда muted. Клик
«Войти» первым действием вызывает `primePermissions`: разрешение запрашивается внутри
жеста (iOS, WebView), устройства сразу освобождаются, в зале ожидания ничего не
захвачено. Захват после допуска ждёт окончания этого запроса и начинается, только
когда участник в звонке и хост присутствует (`roomCallReady`); соединения строятся,
не дожидаясь захвата, трек микрофона добавляется через `replaceTrack`. `/rooms`
использует раскладку чатов (`messenger-shell`); хост управляет комнатой и впускает
гостей из панели звонка теми же HTTP-командами.

Открытые чат и комната живут в адресе (`/chat?conversation=`, `/rooms?room=`), это данные
маршрутизации, а не секрет. Последний адрес каждого раздела хранит `useSectionTargets` в
состоянии приложения, а не раскладки: экран звонка заменяет раскладку целиком. Состояние
живёт только в памяти и привязано к `user_id`.

`WP-162` отделяет жизнь медиа от жизни сокета. При обрыве сокета клиент возвращается с
`?resume=<generation>`, и пока сервер держит место участника (grace), поколение не
меняется: соединения между участниками не пересоздаются. Обрыв клиент замечает сам: при
возврате страницы или сети сокет без недавних кадров закрывается сразу, рукопожатие
ограничено 10 секундами. `BrowserRoomPeer` обрабатывает сигналы строго по очереди и
повторяет ICE restart каждые 10 секунд, пока участник в звонке, со свежими TURN
credentials; `offer_id` отбрасывает ответы на устаревшие offer. `BrowserRoomLocalMedia`
следит за `mute`/`ended` дорожек: `mute` в фоне означает, что ОС забрала микрофон, это
показывается человеку, а после возврата страницы дорожка захватывается заново с тем же
состоянием кнопки. Экран во время звонка удерживает Screen Wake Lock. Работу микрофона в
фоне браузер на iOS не гарантирует; это возможно только в native приложении.

Срок гостя не превышает срок комнаты; просроченные гостевые доступы и комнаты удаляет
существующий cleanup-процесс пакетами. Звонки в комнатах — только DTLS-SRTP без
MLS-привязки: UI обязан писать «собеседник не проверен» и не называть их E2EE.
Групповые звонки позже добавляются как `ConversationScope` поверх того же
координатора; больше 4 участников требует SFU и отдельного решения.

## 15. Security и trust boundaries

Никогда не логировать passwords, activation/session credentials, Authorization headers, private keys, plaintext messages или decrypted attachments. Structured logs используют opaque IDs, sizes и event types.

Любой внешний input валидируется. API не возвращает ORM, SQL/internal paths/stack traces/secrets. Admin authorization и resource ownership проверяются application/server logic.

Production ingress: HTTPS only, HTTP redirect, reviewed CSP, secure cookies, upload limits, `X-Content-Type-Options`, `Referrer-Policy`; HSTS включается только после подтверждённого TLS/domain setup.

При disk pressure запрещаются новые большие uploads; unexpired permanent data не удаляется молча.

## 16. Transactions и side effects

Transaction boundary совпадает с use case. Пример send:

```text
check membership
assign sequence
persist message
persist sync event
commit
then best-effort WebSocket/Push
```

Push/realtime failure не откатывает durable state. Если позже потребуется более надёжная dispatch semantics, outbox добавляется по доказанной необходимости, а не заранее.

## 17. Configuration, quality и operations

Backend dependency/environment manager — только `uv`; source of truth: `backend/pyproject.toml` + `backend/uv.lock`. Lockfile не редактируется вручную. Docker/CI используют frozen lock.

Минимальные проверки:

```text
backend: Ruff check/format, mypy, pytest, PostgreSQL migrations/integration
frontend: ESLint, TypeScript/Nuxt typecheck, Vitest, production build
repository: Docker Compose config
```

Async tests выполняются pytest + pytest-asyncio (`asyncio_mode=auto`) и используют обычные `async def`/`await`; test functions не создают event loop через `asyncio.run()`. Production Dishka graph имеет отдельную executable specification, которая резолвит все зарегистрированные application operations в REQUEST scope.

Operational signals: HTTP 5xx, failed logins, active WebSockets, push failures, cleanup counts, DB/media size и free disk. Тяжёлый observability stack не добавляется без необходимости.

Production images non-root, reproducible и не содержат secrets. GitHub Actions строит/publishes images; слабый VPS выполняет pull, intentional migration, rollout и healthcheck.

Production runtime изолирован explicit Compose project `yv-chat`. Единственный public ingress — уже установленный на VPS системный Nginx: `/api/` и WebSocket он проксирует в loopback-only `127.0.0.1:18081` API, остальные пути — в loopback-only `127.0.0.1:18082` Nuxt. Production Compose не содержит Nginx-контейнера. Контейнерный Nginx остаётся только в локальном integrated `compose.yml`, где нужен разработческий same-origin smoke.

API подключён одновременно к non-internal project-owned ingress network `172.30.243.0/24` (иначе Docker published loopback port не активируется в проверенном runtime) и к internal private network `172.30.242.0/24` с PostgreSQL. Frontend подключён только к ingress network, cleanup и PostgreSQL — только к private. Host proxy приходит в API от фактически проверенного bridge gateway `172.30.243.1`; backend доверяет forwarding chain только от этого exact `/32`, не доверяет произвольному клиентскому `X-Forwarded-For` и выбирает первый справа untrusted address. Оба subnet обязательно проверяются на конфликт при переносе на другой host.

Host Nginx владеет TLS/Certbot, HTTP→HTTPS, security headers и WebSocket upgrade для
двух production origins — `chat.yoowee.ru` и `chat.yoowee.com.de` — в двух exact
HTTPS server blocks с отдельной Certbot lineage на каждый domain; backend strict
Origin allowlist содержит оба имени. Вся production Nginx configuration является
ручной host infrastructure под `/etc/nginx`: application repository и GitHub deploy
не содержат, не копируют, не устанавливают, не валидируют и не перезагружают её.
Репозиторий фиксирует только ingress contract (loopback upstreams, WebSocket upgrade,
body/time limits и retained public assets), а его реализация и проверка принадлежат
host administrator.
Cookies с `__Host-`, Service Worker, IndexedDB и E2EE device state не разделяются
между origins, поэтому вход через второе имя создаёт отдельную browser session/device,
не копируя local crypto state. Это не запрещает явно подтверждённый QR pairing между
двумя exact production origins: frontend получает тот же `ALLOWED_ORIGINS` как
non-secret public runtime allowlist и принимает QR alias только из этого списка.
QR origin не выбирает API host и не переносит cookie: scanner обращается к своему
same-origin backend, а server остаётся authoritative для one-time token, expiry,
purpose, account/session/device binding и authentication code. Arbitrary origin,
wildcard и URL с path/query/credentials отклоняются client-side до запроса.
Соседние `yoowee.ru`/`s3.yoowee.ru` vhost не изменяются. Server-owned chat vhost
редактируется вручную с backup, `nginx -t`, reload
и acceptance обоих upstream; graceful reload проверяется bounded retry, потому что
старые workers короткое время могут обслуживать прежнюю конфигурацию. Workflow
использует immutable `sha-<commit>` GHCR tags, выполняет migration новым backend
image до health-checked rollout и не запускает Docker build на VPS. Runtime `.env`
и одноразовая initial-admin credential существуют только на сервере с mode `0600`;
deploy artifacts не содержат secrets. Полный runbook: [deployment.md](deployment.md).

Rollout пересоздаёт и дожидается healthcheck `postgres/media-init/api/cleanup`, затем
проверяет API через loopback ingress и только после этого обновляет frontend. Это не
позволяет auto-update PWA активировать новый app shell в заранее созданном API `502`
окне. На клиенте transport/408/429/5xx при `/me` являются временной недоступностью;
только `401` доказывает недействительность opaque session и разрешает очистить account.

Prompt-mode PWA может продолжать исполнять предыдущий shell до явного подтверждения
update. Поэтому system Nginx обслуживает только `/_nuxt/**` из deployment-owned
`/var/www/yv-chat/current`, который remote deploy атомарно переключает на union
текущего и двух предыдущих immutable GHCR images, сохраняя ранее собранные files не
дольше семи дней. App shell и Service Worker требуют network revalidation, а hashed
chunks получают годовой cache TTL. Перед публикацией удаляются symlinks; каталог
содержит только публичные regular build artifacts и не является user/media storage.
Server-owned `/etc/nginx` configuration меняется host admin через backup, `nginx -t`,
graceful reload и rollback. Normal GitHub deployment остаётся unprivileged, требует заранее созданный
`devuser`-owned asset parent и fail-closed проверяет его owner.

## 18. Documentation-driven workflow

Каждая фича проходит один и тот же lifecycle:

```text
docs/backlog.md
      ↓ выбрать один item
docs/workplan.md
      ↓ detailed scope, invariants, steps, exclusions, checks
implementation + tests + migrations
      ↓ найденные дефекты
docs/bugs.md
      ↓ full verification
focused git commit
      ↓
следующий backlog item
```

Правила:

- `workplan.md` содержит ровно одну текущую фичу;
- backlog остаётся полным: выполненный item переносится в `Completed`, а не удаляется;
- bugs — только воспроизводимые дефекты, не feature ideas;
- architecture обновляется при изменении boundaries/trust model/deployment/data ownership;
- README остаётся короткой точкой входа и ссылается на эти документы;
- один завершённый workplan — один сфокусированный commit;
- перед commit: diff/secret review, relevant checks, migration verification и intentional-files check;
- shell-команды выполняются через `rtk`; Python workflow — только через `uv`.

## 19. Изменение архитектуры

Обычная реализация выбирает самый простой вариант, совместимый с этим документом и существующими patterns.

Отдельный ADR/design review обязателен, если меняются:

- E2EE protocol/key establishment/device identity/recovery;
- opaque-session model или browser credential transport;
- server/local retention semantics и tombstones;
- authoritative ordering/sync cursor;
- media storage class (local → external S3);
- single-backend deployment topology;
- trust reverse proxy/CORS/Origin/CSRF boundary;
- backup guarantees или public API compatibility.

Архитектурное изменение должно описать concrete requirement, alternatives, security/data-migration impact, resource cost, rollout/rollback и tests. «Может пригодиться», «так принято enterprise» или «для будущего scale» не являются достаточной причиной.

## 20. Definition of Done

Фича завершена, когда:

- happy path и важные failure/security paths реализованы;
- dependency direction и authorization сохранены;
- sensitive data не появляется в DB/API/logs;
- schema change имеет новую migration и PostgreSQL verification;
- realtime correctness сохраняется после reconnect/retry;
- docs/config/OpenAPI обновлены;
- relevant backend/frontend/Compose checks зелёные;
- `workplan.md`, `backlog.md`, `bugs.md` синхронизированы;
- изменения зафиксированы отдельным commit;
- непроверенное явно указано, а не предполагается.

### WP-146: mobile history capture

`ChatWorkspace` записывает conversation route до изменения mobile pane и запуска
history loading. Источник выбора pane — route, а pending tap лишь блокирует duplicate
interaction. Это оставляет список на outgoing history surface в момент `pushState`;
OS/browser predictive animation остаётся платформенной функцией, требующей physical
acceptance. Kept-alive workspace и encrypted history при переходах сохраняются.
