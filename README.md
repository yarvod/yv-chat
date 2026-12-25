# yv-chat

Небольшой закрытый self-hosted мессенджер для 10–15 доверенных пользователей.

Проект строится как Nuxt PWA + FastAPI + PostgreSQL и ориентирован на закрытую
регистрацию, несколько устройств на пользователя, надёжную offline-синхронизацию
и E2EE личных диалогов. Группы временно работают без E2EE и явно предупреждают об
этом до повторного включения стабилизированного MLS group lifecycle.

## Статус

Готовы закрытый standalone invitation/registration/session lifecycle, admin user management и
purpose-bound password recovery, authorized direct/group conversations,
ordered/idempotent transport, cursor sync и usable local-first PWA. История,
conversation index и offline outbox хранятся в bounded AES-GCM encrypted IndexedDB.
[ADR-0001](docs/adr/0001-e2ee-mls.md) принял MLS 1.0; `WP-047` внедрил и развернул
server generation/Welcome coordination, Rust/OpenMLS lifecycle и v2 protect/unprotect
через isolated browser Worker. Текущая server-enforced policy: direct — только MLS
v2 без fallback, group — только synthetic v1. Synthetic v1 — UTF-8/base64 transport,
он **не шифрует сообщения и не является E2EE**, поэтому содержимое групп доступно
серверу. Исторические v1/v2 записи не переписываются и читаются своей exact version.
Групповые чаты поддерживают до 10 ordered фото, видео или произвольных файлов на
сообщение: этот поток server-readable, не является E2EE и хранит media не дольше
server TTL. Поддерживаемые видео воспроизводятся внутри PWA, остальные форматы
безопасно скачиваются. Уже открытые group media сохраняются локально в отдельном
AES-GCM encrypted OPFS/IndexedDB cache с LRU ceiling 2 GiB на установку устройства;
browser может предоставить меньше quota или удалить evictable cache. Timeline для
group и direct photos повторно использует отдельные encrypted bounded thumbnails,
поэтому после первого открытия и restart не декодирует десятки full-resolution
файлов заново; original читается только для fullscreen/скачивания. Direct thumbnail
создаётся только после client-side attachment decrypt и сохраняется под
non-extractable device cache key, не как plaintext. Вложения в
личных MLS-чатах шифруются client-side отдельным random AES-256-GCM key/nonce до
upload; original filename/MIME/kind/size и file key доставляются только внутри MLS
v2 content. Сервер хранит `application/octet-stream` ciphertext и opaque routing
metadata, а расшифровка выполняется локально после authenticated download.
Аудиофайлы отображаются отдельной музыкальной карточкой и воспроизводятся одним
conversation-scoped HTML audio player: compact панель остаётся над authenticated
страницами PWA при навигации, fullscreen
mobile/desktop surface содержит seek, previous/next, repeat, скорость и плейлист
локально расшифрованных композиций текущего чата. Media Session добавляет системные
PWA controls там, где platform их поддерживает; explicit close, logout, начало
звонка или app unmount останавливают playback и освобождают локальный object URL.
Composer также записывает компактные видеокружки: hold/release отправляет,
swipe-left отменяет, swipe-up фиксирует запись, locked mode позволяет переключить
камеру. Запись ограничена 60 секундами и 8 MiB; bounded target profile использует
720×720, до 30 fps, 900 Kbit/s video и 96 Kbit/s mono speech audio с graceful
camera fallback на поддерживаемые устройством параметры;
по контуру live preview идёт минутный progress ring, а достигший лимита кружок
остаётся в локальном review до явного выбора «Отправить» или «Удалить»;
timeline автоматически воспроизводит muted только реально видимые кружки и ставит
их на pause сразу после выхода за viewport, не накапливая фоновые decoder-ы;
в group v1 это тот же явно server-readable flow, в direct v2 bytes и metadata E2EE;
в обоих случаях это attachment, а не WebRTC call.
Локальные GIF/WebP можно отправлять как frameless animated sticker: отдельный внешний
каталог не подключён, поэтому поиск не раскрывает переписку третьему провайдеру;
действующие media-лимиты и различие group v1/direct v2 сохраняются.
Личные чаты поддерживают аудио- и opt-in видеозвонки 1:1: authenticated WebSocket
переносит только короткоживущие SDP/ICE signaling frames, а media идёт напрямую
через WebRTC DTLS-SRTP либо как зашифрованный relay traffic через coturn. FastAPI
не получает audio/video и не записывает звонки. Камера включается только явным
действием после MLS-проверки устройства, использует bounded 720p/30fps profile и
немедленно освобождается при выключении или завершении звонка. Интерфейс показывает
remote video и локальное preview, входящий/исходящий звонок,
accept/reject, mute, duration, hangup, локальный ringtone/ringback и полноэкранный
выбор реально доступных browser/system speaker/earpiece/headset/Bluetooth outputs.
Полноэкранный звонок сворачивается
в компактную строку над чатами с актуальным status/timer и быстрыми действиями,
поэтому во время разговора можно переходить между диалогами; Web Push содержит generic
`incoming_call` wake-up с opaque IDs. Итог звонка появляется в direct timeline как
обычное MLS-зашифрованное typed-сообщение — server видит ciphertext, но не его outcome
или duration. Browser PWA не может гарантировать custom background ringtone,
разговорный динамик или автоматическое гашение экрана по датчику приближения там,
где OS не предоставляет эти возможности web-приложению; для них нужен native wrapper.
В desktop browser во время звонка можно через системный picker показать весь экран,
конкретный монитор, окно или вкладку. Демонстрация заменяет camera track в том же
DTLS-SRTP WebRTC соединении, не записывается сервером и прекращается из UI, системного
sharing indicator или вместе со звонком; platform без `getDisplayMedia()` её не обещает.
По умолчанию используется 1080p/15 fps. В настройках демонстрации доступны
720p, 1080p и 1440p с 15, 30 или 60 fps; режим можно менять во время показа.
Это запрошенные пределы: фактическое качество зависит от экрана, устройства и сети.
При просмотре remote video кнопки и затемнение исчезают через три секунды покоя;
движение мыши, касание или клавиатура возвращают их. Открытые меню, ошибки и
incoming/reconnecting call controls остаются видимыми.
При отказе кнопка повторно запрашивает демонстрацию;
сохранённый системный запрет macOS нужно снять в настройках записи экрана для
браузера/yv-chat, иногда с перезапуском приложения.
Пока пользователь показывает экран, call surface локально скрывает remote video и не
рисует preview захваченного экрана, чтобы захват окна/монитора не создавал рекурсивный
«зеркальный коридор», в том числе при одновременной демонстрации обоих участников.
В разделе «Комнаты» можно созвониться по ссылке до четырёх человек, в том числе с гостями
без аккаунта: организатор одобряет каждого. Созвон сворачивается в панель, и чатами можно
пользоваться параллельно. Соединение шифруется DTLS-SRTP, но собеседник не проверен через MLS.
Публичный coturn принимает обычный STUN для NAT discovery, но TURN relay требует
короткоживущую HMAC-учётку authenticated пользователя и ограничен allocation,
bandwidth, relay-port и unauthenticated-response квотами.
В Settings можно посмотреть размер и число локальных media-копий и после отдельного
подтверждения очистить только этот кэш: переписки, offline-очередь, session/device
identity и MLS keys не удаляются. `http/https` ссылки в тексте сообщений кликабельны;
в Android PWA сначала показывают меню «Скопировать / Поделиться / Открыть».
Открытием внешнего сайта управляет браузер: отдельное приложение вместо встроенной
вкладки PWA гарантировать не может. На остальных платформах остаётся обычное
browser/OS link handling; unsafe URL schemes inert.
Личные и групповые чаты поддерживают до 50 закреплённых сообщений: direct participant
и group owner/admin могут менять список, обычный group member видит его read-only.
Сервер хранит только opaque references и actor/timestamp; preview личного сообщения
строится после локальной расшифровки, а изменения восстанавливаются через cursor sync.
Reply на изображение показывает компактный квадратный client-side thumbnail; каждый
клик по reply заново центрирует и подсвечивает исходное сообщение. Composer также
держит только bounded thumbnail, оставляя full-resolution File исключительно для upload.
Из long-press меню можно включить локальный режим выбора нескольких сообщений и
скопировать их в хронологическом виде с именами и локальными датой/временем. Этот
режим использует только уже расшифрованные timeline views, не сохраняется и не меняет
server/sync/crypto contracts.
В том же меню reacted-сообщения показывают компактный список «кто какую реакцию
поставил»; длинный список прокручивается внутри bounded desktop/mobile surface.
Backend раскрывает actor IDs только участнику exact conversation, а имя и username
берутся из уже доступного conversation roster без отдельного global directory.

Нажатие на имя или аватар в заголовке личной/групповой переписки открывает responsive
профиль чата. В нём доступны сведения о собеседнике или участниках группы и общая
медиатека фото, видео и файлов: вложение можно просмотреть, скачать или открыть его
точное исходное сообщение. Для direct каталог строится только после client-side MLS
decrypt; server не получает filename/MIME/key, а TTL и authorization не обходятся.
Правый клик или long-press по фото в timeline открывает действия для копирования
изображения в системный clipboard и скачивания exact выбранного вложения.

Действующие group-media лимиты конфигурируемы: фото — 12 MiB, видео — 100 MiB,
произвольный файл — 25 MiB, до 10 вложений на сообщение и 5 GiB активных media
на пользователя. Квота считается по ещё не истёкшим server media, а не как lifetime
лимит. Полностью отключать admission/quota нельзя: deployment рассчитан на небольшой
диск; значения меняются через `MEDIA_*` environment settings в допустимых пределах.

Push включается отдельно на каждом устройстве после явного действия пользователя:
Web/PWA сохраняют VAPID + Service Worker, Capacitor iOS/Android используют отдельные
APNs/FCM device tokens. Системное уведомление содержит только generic wake-up text, а
payload — opaque event/conversation/message-or-call IDs; имя отправителя и текст
сообщения push provider-у не передаются. В Safari уведомления доступны установленной
Home Screen PWA; native setup и rollout gate описаны в `docs/native.md`.
Native identity зафиксирована как `de.com.yoowee.chat`; Android GitHub releases
используют tracked version и один внешний release signing certificate, поэтому APK
с большим versionCode обновляет прежнюю signed installation без очистки app sandbox.
Debug APK не является совместимым predecessor и не предназначен для пользователей.
`./scripts/release-android.sh X.Y.Z` готовит проверенные version commit/tag локально;
только explicit `--push` атомарно запускает production deployment и Android Release.

Capacitor Android открывает realtime через нативный cookie-aware WebSocket: локальный
WebView origin не может приложить API `SameSite=Strict` cookie к cross-site
JavaScript socket. Cookie остаётся внутри native boundary и не переносится в URL
или JavaScript. При device-to-device history sync нечитаемый transfer теперь
пропускает только повреждённый conversation, сохраняя fail-closed проверку pairing
и device binding; остальные доступные чаты продолжают синхронизацию.

Runtime v7 восстанавливает утраченный conversation control-checkpoint по exact
совпадению public local MLS epoch/roster с server generation без logout/login.
Permanent primary device нет: coordinator — временная роль одной MLS generation.
Перед roster epoch advance client последовательно кэширует всю ещё retained
history в encrypted local vault; новые groups также хранят bounded 128
past epochs. Logout/relogin одного device не должен ломать ранее доступную
history другого device.

Install assets адаптированы для Android circle/squircle и Apple Dock. После смены
launcher icon уже установленную Android PWA может потребоваться удалить и установить
заново: Chrome/launcher не гарантируют немедленное обновление install icon.

Приложение предлагает установку само: кнопкой в Chrome и Edge (Android, Windows, macOS),
инструкцией в Safari на iPhone/iPad; позже она доступна в настройках. Установленная PWA
на Android и компьютере появляется в системном меню «Поделиться» и принимает текст и
файлы в черновик выбранного чата. На iOS система не даёт этого веб-приложениям.

Прочтение входящих сообщений подтверждается при видимом timeline в активном окне,
после восстановления позиции прокрутки. Отправитель различает доставку и прочтение;
для группы показано число прочитавших участников. Скрытая вкладка, список на mobile
и экран настроек сами по себе не читают загруженные сообщения. Подтверждённое прочтение
убирает соответствующие Web Push уведомления из системной ленты; startup и sync
повторяют очистку. Уведомления о непрочитанных сообщениях, других чатах и звонках
сохраняются. Нажатое уведомление закрывается перед переходом в чат.

Текущая фича и подробный план находятся в [docs/workplan.md](docs/workplan.md). Полный продуктовый backlog — в [docs/backlog.md](docs/backlog.md), архитектура и правила её развития — в [docs/architecture.md](docs/architecture.md), найденные дефекты — в [docs/bugs.md](docs/bugs.md).

## Стек

- Backend: Python 3.13, FastAPI, Dishka, Pydantic, `uv`.
- Frontend: Nuxt 4, Vue 3, TypeScript, PWA.
- Client crypto core: Rust 1.91, OpenMLS 0.8.1, WebAssembly.
- Runtime: PostgreSQL, Docker Compose, Nginx.
- Quality: Ruff, mypy, pytest, ESLint, Vitest, Nuxt typecheck.

## Ключевые ограничения

- Сервер не получает plaintext личных E2EE-сообщений, direct-вложений или message
  keys; временные group v1 сообщения и media являются явно документированным
  server-readable исключением без E2EE.
- Публичной регистрации нет: пользователей создаёт администратор.
- Browser auth строится на revocable opaque sessions в `HttpOnly` cookie, а не на токенах в `localStorage`.
- PostgreSQL — источник истины для server sync window; WebSocket служит уведомительным каналом.
- Криптографический протокол не проектируется самостоятельно.
- Для MVP используется один backend, PostgreSQL и локальное media storage за
  `MediaStorage` port без лишних distributed systems; S3 остаётся сменным adapter.

Полные инженерные и security-инварианты закреплены в [AGENTS.md](AGENTS.md).

Production topology, GHCR workflow и безопасный runbook находятся в [docs/deployment.md](docs/deployment.md).
Capacitor storage/auth boundary и platform build workflow — в [docs/native.md](docs/native.md).

## Локальный запуск

```bash
cp .env.example .env
docker compose -f compose.dev.yml up -d postgres
make backend-install
make frontend-install
```

Запустить в отдельных терминалах:

```bash
make backend-dev
make frontend-dev
```

- Frontend: `http://localhost:3000`
- Backend: `http://localhost:8000`
- Healthcheck: `http://localhost:8000/api/v1/health`
- OpenAPI в development: `http://localhost:8000/docs`

Интегрированный локальный HTTP stack:

```bash
docker compose up --build
```

Он доступен на `http://localhost:${YV_CHAT_LOCAL_BIND_PORT:-8080}`; `ALLOWED_ORIGINS`
должен содержать выбранный origin. Это не production deployment с TLS.

## Проверки

```bash
make ci
```

Полный `make ci` также требует pinned Rust toolchain/targets из
`rust-toolchain.toml` и `wasm-bindgen-cli 0.2.127`; он пересобирает versioned browser
crypto package перед frontend tests/build. Public device crypto anchor регистрируется
идемпотентно через `/api/v1/devices/current/crypto-identity`; atomic one-time
KeyPackage inventory/replenishment/claim lifecycle уже реализован. Authenticated
device provisioning использует exact consumer-side OpenMLS validation и пополняет
bounded one-time package pool из того же sealed provider. MLS v2 transport прошёл
two-device browser reload acceptance и production rollout в `WP-047`.
Backend-команды используют только `uv`; Python dependency
source of truth — `backend/pyproject.toml` и `backend/uv.lock`, Rust —
`crypto/Cargo.toml` и `crypto/Cargo.lock`.

Применить migrations:

```bash
make migrate
```

Server retention задаётся в runtime environment. Production preset хранит active
message ciphertext и committed opaque media 365 дней, tombstones — 730 дней:

```dotenv
MESSAGE_CIPHERTEXT_RETENTION_SECONDS=31536000
MESSAGE_TOMBSTONE_RETENTION_SECONDS=63072000
```

Увеличение policy во время production deploy автоматически продлевает существующие
active rows и связанные media, но не восстанавливает уже очищенные данные. Pending
uploads сохраняют отдельный 24-часовой TTL. Уменьшение значения применяется только к
новым сообщениям; ретроактивное сокращение требует отдельной destructive операции.

Первый администратор создаётся ровно один раз. Перед запуском задайте `BOOTSTRAP_ADMIN_USERNAME`, `BOOTSTRAP_ADMIN_DISPLAY_NAME` и секретный `BOOTSTRAP_ADMIN_PASSWORD` в runtime environment, затем выполните:

```bash
make bootstrap-admin
```

Не храните bootstrap-пароль в репозитории и удалите его из runtime-конфигурации после успешного создания администратора.
