# Backlog

Полный упорядоченный backlog продукта, восстановленный из исходной большой спецификации `README.md` (`b8350e7`) и уточнённый действующими правилами `AGENTS.md` и [architecture.md](architecture.md).

В работу одновременно берётся одна фича. Для неё создаётся подробный `docs/workplan.md`; после реализации, проверок и отдельного коммита пункт переносится в `Completed`. Архитектурные правила не считаются задачами и не дублируются здесь без конкретного проверяемого результата.

## Приоритет исполнения после ревизии 2026-08-12

Порядок ниже является единственной активной очередью. Категории дальше по документу
сохраняют полные требования, но не задают порядок реализации.

### Release gate — сначала закрыть уже реализованное

1. Завершить и развернуть текущий `WP-069`: existing MLS leaves должны автоматически
   reconciled-ить inactive direct roster; rollout также включает готовые `WP-067/068`.
2. Production-проверить `BUG-063`: serial history decrypt должен сохранить MLS
   ratchet и позволить reply после reload.
3. Исправить `BUG-059`: cache-first startup обязан reconciled-ить directory после
   активации нового пользователя. Это bounded correctness fix, а не новая platform-фича.

### P0 — безопасность истории и сохранность production-данных

1. `BL-031` — encrypted offsite backup + проверяемый restore. Local browser archive
   не заменяет backup account, membership и server sync state.
2. `BL-019` — global quota, low-disk admission и storage visibility. Group media уже
   доступно production, поэтому disk-full защита нужна до дальнейшего роста media UX.

### P1 — настоящее local-first приложение и безопасные вложения

1. `BL-025` — IndexedDB/Service Worker compatibility gate и cross-release tests;
   schema/update safety должна появиться до новых persistent stores.
2. `BL-024` — remaining persisted drafts/attachment metadata, pinning и retention
controls. Encrypted OPFS cache, byte-bounded eviction и safe device clear уже готовы.
3. `BL-043` — оставшийся offline draft, cancel/retry и polished
   attachment UX поверх уже готовых secure storage boundaries.
4. `BL-015` — QR linking, trusted-device MLS enrollment и двусторонний
   device-to-device history transfer; `WP-082` объединяет new/existing-device offer.
5. `BL-051` — возврат group MLS только после multi-epoch и multi-device acceptance.

### P2 — assurance, product controls и эксплуатация

1. Оставшийся cross-browser/tamper/interop audit `BL-013` и configurable retention
   policy `BL-018`.
2. `BL-032` observability/runbooks, затем `BL-033` release E2E/security checklist.
3. Остатки `BL-028` notification controls и `BL-041` accessibility/visual gate.

### P3 — после стабильного messaging/E2EE

`BL-034` → `BL-035` → `BL-078` → `BL-036` → `BL-084`: signaling, audio,
authenticated call identity, video calls, затем screen sharing. Эти задачи не должны
вытеснять recovery, backup, local storage или attachment security.

`BL-086` — комнаты звонков по ссылке с гостями — развернут 2026-12-08 по прямому
запросу владельца продукта (`WP-155`–`WP-160`). Он не меняет существующие direct-звонки.

## Frontend application и administration

### BL-FIX-082 — Звук в звонке, громкие гудки и выбор чата на мобильном

Статус: **развернуто** 2026-12-06 (`WP-159`, `4d8d989`, `BUG-163`–`BUG-167`); проверка
на физических устройствах ожидается.
Соединённый звонок не должен оставаться беззвучным: звук собеседника разблокируется в
нажатии, подсказка о заблокированном звуке не пропадает, тишина в звонке
диагностируется по статистике WebRTC. Гудки у звонящего на телефоне идут в обычный
динамик и звучат чисто. Касание чата в списке открывает именно этот чат.

### BL-FIX-081 — Надёжная установка звонков

Статус: **развернуто** (`WP-154`, `d69fa57`, `BUG-157`–`BUG-162`); проверка звонка из
уведомления на двух физических устройствах и разных сетях ещё ожидается.
Realtime открывается сразу при запуске, проверка устройства звонящего ждёт
криптомодуль. Конфликт состояния звонка не разрывает WebSocket: отправитель получает
`call_ended`/`call_rejected` с причиной. Зависший звонок не блокирует новый,
завершающие сигналы доставляются после переподключения, ошибка одного ICE-кандидата
не завершает звонок. ICE restart при смене сети вне scope.

### BL-FIX-080 — Стабильная доставка MLS: staged Commit, окно out-of-order, перехват pending

Статус: **развернуто** (`WP-153`, `267cac7`, `BUG-152`–`BUG-156`).
Координатор фиксирует Commit только после принятия сервером и откатывает его при
вытеснении generation. Окно расшифровки сообщений одного отправителя не по порядку
расширено и применяется к существующим группам. Подтверждённое устройство
перехватывает зависшую pending generation. Сообщение, зашифрованное под устаревшую
generation, перешифровывается вместо окончательной ошибки. Retention drain идёт с
сохранённого курсора, расшифровка одного чата сериализована и идёт по порядку.
Восстановление уже отколовшегося устройства без перелогина вне scope.

### BL-FIX-079 — Подключение к старому диалогу и восстановление истории v9

Статус: **развернуто** (`WP-152`, `BUG-148`–`BUG-151`).
Устранить зависание резервации, принимать действительный Welcome из старого
подписанного дерева и восстановить записи архива, доступные текущим MLS ключам.

### BL-FIX-078 — Восстановление MLS и изоляция локального архива

Статус: **развернуто** (`WP-151`, `BUG-146`, `BUG-147`).
Запечатанное состояние открывается после истечения срока первого пакета.
Повторный вход получает собственный архив и курсор. Проверка на двух
физических устройствах ожидается.

### BL-FIX-077 — Обновление зависимостей для прохождения production audit

Статус: **развернуто** (`WP-150`, `BUG-145`).
Обновлены зависимости frontend и тестовое окружение. Чистая установка,
lint, проверка типов, тесты и production build проходят. Действующий npm audit
проходит с 0 high и 0 critical.

### BL-FIX-076 — Внешние ссылки Android PWA и прочитанные уведомления

Статус: **completed locally; physical Android acceptance and production pending**
(`WP-149`, `BUG-143`, `BUG-144`).

- Android standalone PWA предлагает menu перед внешней ссылкой: copy, системное
  share, explicit ordinary open, cancel. URL остаётся copyable; modified clicks и
  остальные browser/native platforms сохраняют обычный link handling.
- Force external browser launch не обещается: Chrome перехватывает и intent к себе;
  исходный browser-owned Custom Tab/Back дефект остаётся platform limitation.
- Web Push notifications удаляются по exact conversation/message и confirmed read
  sequence при viewport read, startup и read-state catch-up. Partial read не
  удаляет новые сообщения, другие чаты или calls; metadata вне timeline проверяется
  через существующий authorized API без decrypt.
- Notification click закрывает выбранный item до focus/navigation; эта гарантия
  покрыта regression assertions. Нет bulk clear-all, plaintext или новых permissions.
- Frontend 79 files / 526 tests, lint/typecheck/build и docs/Compose passed;
  browser fixture 390×844 подтверждает menu layout, copy status и Escape/focus.
  Physical Android notification-tray/share acceptance и production rollout pending.

### BL-FIX-075 — Выбор качества экрана и исчезающие controls

Статус: **implemented locally; production and physical acceptance pending**
(`WP-148`, `BUG-142`).

- 720p/1080p/1440p × 15/30/60 fps; экономичный default 1080p/15.
- Выбор до начала и изменение во время демонстрации с capture/sender caps.
- Ошибка смены профиля не завершает звонок; качество зависит от source/device/network.
- При active remote video controls, scrim и cursor скрываются после паузы и
  возвращаются по движению мыши, касанию или клавиатуре; меню и errors остаются видимыми.
- Frontend 512 tests, lint/typecheck/build passed; browser preview на desktop/mobile
  подтвердил режимы и auto-hide. Physical CPU/network/OS acceptance и rollout pending.

### BL-FIX-074 — Надёжные звонки и экономичная демонстрация

Статус: **completed locally; production and physical acceptance pending**
(`WP-147`, `BUG-139`–`BUG-141`).

- Сохранить ICE при async MLS verification и peer при повторном snapshot.
- Исключить fast-connected и отменённый media setup races.
- Ограничить capture 1080p/15 fps и убрать ненужный video playback при share.
- Повторный user click снова запрашивает экран; OS denial объясняет настройки.
- Физические CPU/network/permission acceptance не подменяются mock tests.
- `dfedb28`: 75 files / 484 frontend tests, lint/typecheck/build и docs/Compose
  passed; 13 timing/media regressions. Full backend/Rust CI не запускался,
  production rollout не выполнялся; CPU, OS permissions и реальные сети pending.

### BL-FIX-073 — Мобильный возврат и прочтение видимых сообщений

Статус: **production deployed; physical gesture acceptance pending** (`WP-146`,
`6afafd4`, workflow `33964442194`, CI `33964442195`; `BUG-137`, `BUG-138`).

- Route/history сохраняет список до открытия mobile conversation; Back/Forward
  проверены в browser 412×915. Точная predictive OS animation требует устройства.
- Read подтверждается по реально видимому сообщению активного timeline после
  restoration; hidden/offscreen/inactive/occluded views не читают tail. Scroll,
  focus, resize/new render используют bounded retry и monotonic coalescing.
- Sender отображает read отдельно от delivery; membership и существующий user
  sequence cursor сохранены. Новых schema/crypto contracts нет.
- Frontend 471 tests, lint/typecheck/build; backend 295 passed + 17 relevant
  PostgreSQL/application/HTTP, fresh migration, Ruff/mypy/import-linter прошли.
  Полный CI и deployed public origins проверены; physical focus/gesture pending.

### BL-FIX-072 — Web Push открывает входящий звонок без teardown

Статус: **production deployed** (`WP-145`, `BUG-136`, `37fb89f`, workflow
`33907283441`; CI `33907283494`).

- живой background PWA client получает validated notification target через
  `postMessage` и делает SPA navigation без document reload;
- одноразовый `MessageChannel` подтверждает, что Nuxt listener принял route, поэтому
  pending incoming call не проходит через `calls.dispose()`/`call_rejected`;
- unresponsive/discarded client сохраняет bounded hard-navigation/open-window
  fallback для настоящего cold start;
- push остаётся privacy-safe: только opaque UUID routing IDs, без SDP/ICE/content.

### BL-FIX-071 — Encrypted direct-photo previews переживают restart

Статус: **production deployed** (`WP-144`, `BUG-134`, `03f946d`, workflow
`33763879833`; CI `33763879822`).

- direct thumbnail после client-side attachment decrypt сохраняется только как
  AES-GCM encrypted `timeline-preview-v1` device-cache variant;
- новый application instance читает маленький preview до original ciphertext и не
  повторяет attachment decrypt/image resize для уже показанной фотографии;
- серия из 50 direct-фото после reload обслуживается preview cache без server reads;
- preview остаётся bounded, TTL/LRU/clear-aware и никогда не хранится plaintext.

### BL-FIX-070 — Нативный и производительный photo flow

Статус: **production deployed** (`WP-143`, `BUG-132`, commit `67abecb`, workflow
`33751357406`; CI `33751357577`).

- timeline использует bounded client-side thumbnails вместо одновременного DOM decode
  десятков full-resolution фотографий;
- group thumbnails повторно используются из encrypted device cache после reload;
  direct original cache остаётся server ciphertext, а отдельный device-encrypted
  direct thumbnail добавлен последующим `BL-FIX-071`;
- тяжёлая preview generation имеет bounded concurrency, а full resolution читается
  только по явному open/download;
- fullscreen pinch zoom следует centroid жеста, controls и system Back закрывают viewer
  при любом масштабе;
- mobile media action вызывает exact photo/video picker, arbitrary/audio files остаются
  в отдельном unrestricted file action.

### BL-079 — Capacitor native clients

Статус: **platform foundation, native push and foreground native call audio completed
locally; system call surfaces and physical platform/provider acceptance pending**
(`WP-116`, `WP-117`, `WP-118`).

Результат: iOS/Android используют тот же Nuxt UI и application layer через
Capacitor, но platform APIs остаются адаптерами, а web/PWA не получают native-only
side effects. Первый slice добавляет reproducible shells, explicit remote API
transport с opaque cookie session, system UI/keyboard/deep links и native semantic
haptics. Второй добавляет provider-aware Web/APNs/FCM subscriptions, native token
lifecycle и privacy-safe server delivery без изменения browser VAPID. CallKit/
PushKit VoIP и Android Telecom surfaces остаются отдельным rollout slice после
нативной аудиосессии/route/proximity runtime; существующий browser Web Push и
WebRTC остаются рабочими на каждом этапе.

### BL-080 — Multi-select и копирование сообщений

Статус: **completed locally** (`WP-119`).

Результат: existing long-press/context menu включает transient selection mode для
нескольких уже локально расшифрованных сообщений. Пользователь видит circular
markers, количество и может скопировать chronological Telegram-подобные blocks с
display name и локальными датой/временем. Selection не становится persistence или
sync state, не читает ciphertext и очищается при смене разговора. Forward/delete
selected требуют отдельных application/server contracts и не входят в этот slice.

Проверено: long-press/context-menu entry, touch/click/keyboard toggle, circular
markers, clipboard failure retention и exact chronological copy format; полный
frontend suite `379 passed`, lint, typecheck и production/PWA build зелёные.

### BL-081 — Подписанные Android releases

Статус: **v1.0.2 published; native login/origin, QR, edge-to-edge и signed update accepted on Pixel 9 AVD**
(`WP-120`, `WP-121`).

Результат: окончательная native identity `de.com.yoowee.chat`, единый tracked
version source, long-lived signing certificate и tag-triggered GitHub Release APK.
Одинаковые application ID/certificate и возрастающий versionCode позволяют Android
обновлять установленный release без очистки app sandbox. Keystore и provider files
остаются вне Git; debug APK не объявляется совместимым production predecessor.
Guarded release command синхронизирует Android/iOS версии, выполняет checks и только
по explicit `--push` атомарно отправляет `main` + tag, запуская prod deploy и APK CI.
Подписанные releases `v1.0.0`, `v1.0.1` и `v1.0.2` опубликованы в GitHub,
скачанные APK независимо проверены, Firebase app/certificate зарегистрированы, а
production FCM sender успешно проходит Google OAuth. `v1.0.1` установлен поверх
`v1.0.0` на Pixel 9 AVD: versionCode вырос `1 -> 2`, `firstInstallTime` сохранился,
native login дошёл до ожидаемого `401`, safe-area не перекрыта. Оставшийся внешний
gate — background/terminated push delivery и update на физическом Android.

### BL-082 — Android realtime и устойчивый history sync

Статус: **production deployed and Android `v1.0.2` published; authenticated native WSS acceptance pending** (`WP-122`).

Результат: Capacitor Android использует cookie-aware native WebSocket для exact
realtime endpoint, потому что WebView с локальным app origin не может приложить
API `SameSite=Strict` cookie к cross-site JavaScript socket. Cookie остаётся внутри
native boundary, не возвращается JavaScript, не попадает в URL и не требует
ослабления browser session policy. Web/PWA сохраняют browser WebSocket.

Повреждённый или нечитаемый history transfer теперь quarantines только свой
conversation: relay chunk подтверждается, chat отмечается skipped, а остальные
доступные разговоры продолжают синхронизацию. Несовпадение pairing/device/
conversation binding остаётся terminal fail-closed. Native auth и product shell
рисуют theme-aligned background под edge-to-edge Android status bar, сохраняя
safe inset для controls. Debug APK собран и проверен на headless Pixel 9 AVD;
финальная accepted production handshake требует существующей authenticated
release session и не подменяется тестовой учётной записью. Production stack
работает на immutable image `sha-99cecb7e072563a5a6944261cf917e158465e51b`.

### BL-083 — Профиль переписки и общая медиатека

Статус: **implemented locally** (`WP-123`).

Результат: нажатие на имя/аватар в header личного или группового чата открывает
responsive profile panel. Direct показывает доступную identity/presence информацию,
group сохраняет rename/member/leave controls. Отдельные вкладки собирают фото, видео
и файлы из последних 2 000 retained сообщений после client-side decode, позволяют
просмотреть/скачать вложение существующим authorized path и перейти к exact source
message через bounded target window. Для direct server не получает filename/MIME/key:
индекс строится после MLS decrypt, а offline fallback использует encrypted local
archive. TTL, tombstones, quota и membership authorization не меняются.

### BL-041 — Visual system, accessibility и PWA polish

Статус: **remaining accessibility/visual gate**. Реализованные shell, responsive
timeline, mobile viewport, install assets, update UX и stable media geometry
перенесены в `Completed` как `BL-041A`/`BL-FIX-056`; здесь перечислено только
незавершённое.

Результат: ключевые desktop/mobile состояния проходят воспроизводимый accessibility
и visual-regression gate, а не только ручной happy-path smoke.

- attachment/emoji-ready composer slots после secure attachment boundary;
- полный focus-visible, keyboard navigation, ARIA/live regions и contrast audit;
- remaining non-media skeleton/empty/error/offline states без layout shift;
- user-facing install/update education; schema compatibility принадлежит `BL-025`;
- repository-owned visual regression screenshots для short/long timeline,
  empty/loading/error, keyboard-sized mobile viewport и основных desktop states.

## Messaging foundation

Conversations, ordered/idempotent messages, cursor sync, multiple pins,
receipts/presence/typing и authenticated WebSocket перенесены в `Completed`.

## E2EE и multi-device history

### BL-064 — Retention-aligned multi-epoch offline recovery

Статус: **implemented and full-CI verified in `WP-077`; production rollout pending**.
Исправление закрывает `BUG-073` и дополняет deployed serial-ratchet prerequisite
`BUG-063`.

Результат: уже авторизованный MLS device с сохранённым sealed local state после
долгого offline периода последовательно догоняет все пропущенные generations и
расшифровывает каждый ещё хранящийся на server ciphertext, который был отправлен,
пока device входил в соответствующий epoch/roster.

- зафиксировать единый retention contract для ciphertext, sync events, READY
  Commit/Welcome и необходимых client epoch secrets;
- восстанавливать историю epoch-by-epoch: получить ordered Commit/message ranges,
  расшифровать и сохранить сообщения старого epoch до необратимого продвижения;
- выбрать и обосновать bounded OpenMLS past-epoch policy; не включать unlimited
  `max_past_epochs` и не хранить key material на server;
- сохранять crash-safe checkpoint после каждого применённого epoch и продолжать
  idempotently после reload, sleep, network loss или duplicate delivery;
- устройство, добавленное позже, revoked/removed leaf и устройство без прежнего
  sealed state не получают pre-membership history или чужие epoch secrets;
- если server retention gap уже наступил, показывать точную неполноту истории и
  предлагать отдельный authenticated device-to-device transfer, а не silent loss;
- regression matrix: несколько сообщений и rotations за offline период, более 100
  generations, out-of-order/duplicate Commit, reload между epochs, expiry boundary,
  removal/re-add и отсутствие downgrade или plaintext/key logging.

### BL-013 — Frontend crypto adapter и device identity

Статус: **attachment boundary completed in `WP-087`; assurance remains**. Text protection, sealed vault,
Worker runtime, device identity и KeyPackage lifecycle перенесены в `Completed` как
`BL-013A`.

Результат: оставшийся crypto surface получает attachment API и независимые
cross-browser/security assurance gates.

- `encryptAttachment/decryptAttachment` и MLS-bound encrypted metadata contract
  реализованы вместе с `BL-017` без вывода file keys в Vue;
- seal/restore/tamper/storage-denial acceptance в Firefox и Safari;
- migration/update lifecycle покрывается совместно с `BL-025`;
- memory/plaintext lifecycle audit и log-redaction gate полного Worker flow;
- known-answer/interop vectors реального MLS provider и pinned dependency review.

### BL-051 — Возврат group MLS после multi-device stabilization

Статус: **planned after protocol/media stabilization**.

Результат: groups снова переходят с явно non-E2EE v1 на OpenMLS v2 только после
устранения generation divergence и прохождения реальной browser/device matrix.

- новая cutover sequence без переписывания historical v1 rows;
- add/remove/re-add, revoke/relogin и несколько devices на каждого участника;
- offline generation catch-up и exhausted KeyPackage recovery;
- Chrome/Firefox/Safari + Android installed-PWA acceptance;
- отсутствие silent fallback: blocked MLS означает blocked send;
- отдельный security review и production rollout gate.

### BL-015 — Secure QR device linking, MLS enrollment и двусторонняя history sync

Статус: **in progress; `WP-079` durable pairing/session bootstrap, `WP-080`
background MLS enrollment и `WP-081` bidirectional encrypted text/tombstone archive
merge развернуты; `WP-082` automatic existing-device pairing, `WP-083` ACK-gated
observable MLS/history union и `WP-084` single-flight/server cancellation развернуты;
`WP-085` закрывает найденный после rollout остаточный defect: server cancel
останавливал relay, но не уже запущенный peer MLS enrollment; `WP-086`
реализует partial completion, чтобы proof-backed `missing_identity` одного direct не
блокировал доступные чаты; оба исправления развернуты workflow `31761641522` в image
`sha-5db642f`. `WP-109` исправляет unified scanner routing между двумя exact
production origins без cross-origin cookies/API и развернут workflow
`32317318386`. `WP-111` добавляет обязательный exact local/server MLS generation
barrier перед history relay и устраняет stale-epoch race при третьем и последующих
active devices. `WP-112` добавляет безопасный user-dismissible completed banner без
cancel/revoke/data deletion. `WP-114` закрывает обнаруженную production-матрицей
  асимметрию: scanner flow — и existing-device, и новый passwordless candidate —
  тоже обязан пройти exact local/server generation barrier перед relay; исправление
  проверено на двух local origins и новом passwordless origin, production rollout
  pending**.
`BL-064` и первый deployment-safe slice `BL-025` завершены; pairing реализуется
итерациями с отдельным security/ADR review до изменения MLS membership semantics.
Это не UI-задача «нарисовать QR»: `WP-079` не менял MLS roster, `WP-080` добавил
durable wake-up + automatic add-leaf, `WP-081` добавил MLS application-message
relay/local canonical-content write-through, а `WP-083` устраняет false completion:
trusted side сначала проверяет exact target roster, обе стороны обмениваются
encrypted per-conversation completion markers/ACK и показывают общий progress вне
Settings.

Результат: пользователь связывает компьютер и телефон без камеры на компьютере,
подтверждает новое crypto-device уже доверенным устройством, автоматически получает
доступ к будущим сообщениям во всех MLS direct и двусторонне объединяет доступную
локальную историю. Компьютер всегда **показывает** QR, телефон всегда **сканирует**;
после pairing устройства равноправны, permanent primary phone/device не появляется.
Открытие конкретного чата, одновременный online собеседника, logout/login и ручной
crypto reset не являются частью нормального flow.

#### Два обязательных пользовательских flow

**A. Доверенный телефон подключает или восстанавливает компьютер.**

1. Новый компьютер на login page выбирает `Войти с помощью телефона` и показывает
   `enrollment_request` QR. Уже авторизованный компьютер с отсутствующей/повреждённой
   локальной crypto identity показывает тот же тип request через
   `Настройки → Устройства → Восстановить E2EE`, без обязательного logout.
2. Уже доверенная телефонная PWA открывает
   `Настройки → Устройства → Сканировать QR`, сканирует request и показывает origin,
   candidate device name/type, время и короткий authentication code.
3. Пользователь явно подтверждает компьютер на телефоне; компьютер одновременно
   показывает тот же короткий code и ожидаемый approving device. Несовпадение
   останавливает pairing.
4. Компьютер доказывает владение ephemeral private key из pairing request, получает
   собственную opaque HttpOnly session без передачи пароля и регистрирует **новую**
   independent device crypto identity/KeyPackages. Телефон не передаёт свой signer,
   session credential или device-local storage key.
5. Доверенное устройство авторизует новый device, запускает enrollment во все
   доступные direct и затем двустороннюю archive sync. Если компьютер уже был
   HTTP-авторизован, pairing восстанавливает только trust/crypto/history boundary;
   потерянная immutable identity не перезаписывается: создаётся replacement device,
   а прежняя отзывается только после crash-safe cutover.

Для этого flow основным scanner является камера **внутри уже авторизованной PWA**:
только этот install владеет нужной session, device identity и MLS state. Сканирование
обычной камерой iOS может открыть URL в Safari, который является отдельным storage /
crypto-device; web landing не получает право одобрить компьютер и предлагает открыть
телефонную PWA либо ввести там bounded one-time code.

**B. Доверенный компьютер подключает новый телефон.**

1. Компьютер открывает `Настройки → Устройства → Подключить телефон` и показывает
   `enrollment_offer` QR плюс короткий ручной code и TTL.
2. Телефон сканирует QR из pre-auth экрана установленной PWA. Обычная камера может
   открыть onboarding URL, но пользователь явно выбирает, является ли Safari
   самостоятельным device или pairing должен продолжиться в установленной PWA;
   нельзя молча зарегистрировать Safari вместо Home Screen PWA.
3. Телефон генерирует собственную identity и ephemeral proof, после чего оба экрана
   показывают account/device details и одинаковый authentication code. Подтверждение
   требуется на доверенном компьютере до выдачи телефонной session и crypto trust.
4. Компьютер авторизует телефон, enroll-ит его в доступные direct и начинает
   двустороннюю archive sync. Камера компьютеру не требуется ни на одном шаге.

Оба flow используют одну versioned pairing state machine, но разные начальные роли:
`enrollment_request` означает «QR показывает candidate computer», а
`enrollment_offer` — «QR показывает trusted computer». После взаимной аутентификации
роль scanner/display не определяет направление history transfer.

#### Pairing и account-level device trust

- Candidate device генерирует локально ephemeral key pair; QR содержит только
  HTTPS origin, version, purpose/role, opaque one-time pairing ID, ephemeral public
  key/fingerprint, expiry и anti-replay binding. Password, cookie/session bearer,
  archive key, MLS signer, sealed provider, plaintext и постоянный private key в QR
  или URL не попадают.
- Pairing имеет короткий configurable TTL, одноразовое использование, explicit
  cancel и durable состояния вроде `created → scanned → confirmation_pending →
  approved → authorized → crypto_enrolling → history_syncing → ready`, а также
  `expired/cancelled/revoked/failed`. Все переходы idempotent и monotonic.
- До `approved` ни сканирование QR, ни знание manual code не создают session/device.
  Approval привязан к exact account, candidate ephemeral proof, approving active
  device, requested role и normalized origin. Cross-account approval запрещён.
- У каждого связанного device остаётся собственная immutable device identity.
  Доверенное устройство подписывает bounded authorization нового device; server
  хранит проверяемый versioned linked-device roster/public attestations, но не может
  незаметно добавить device без обнаружимого изменения trust state. Exact account
  trust model, verification code/key-transparency semantics и credential format
  фиксируются отдельным ADR до реализации, без самодельных crypto primitives.
- Settings показывают все linked/pending devices, кто и когда одобрил pairing,
  последний activity и состояние `auth / crypto enrollment / history sync`. Можно
  отозвать candidate во время pairing и любое linked device после него. Revocation
  прекращает transfer, отзывает server session и исключает leaf из будущих epochs.
- Если доступного trusted device/recovery secret нет, password login может создать
  обычную account session, но сам по себе не раскрывает прежнюю E2EE-историю и не
  считается скрытым подтверждением новой identity. Нужен explicit secure-identity
  reset с изменением verification state либо отдельный recovery design.
- Endpoints остаются `/api/v1`, state-changing операции требуют обычные
  cookie/CSRF/strict-Origin проверки, rate limits и authorization. Pairing IDs,
  codes и ephemeral material не логируются целиком.

#### MLS enrollment без остановки существующих устройств

- Связанный account device и активный MLS leaf — разные состояния. Новый login /
  pending crypto-device **не должен немедленно менять roster каждого direct и
  переводить все текущие conversations в `blocked/device_roster_changed`**.
- Новая identity сначала публикует bounded validated KeyPackages как pending. Для
  каждого conversation enrollment становится видимым в authoritative roster только
  атомарно вместе с валидным Commit/Welcome и готовностью новой generation. Пока
  конкретный direct ещё не enroll-нут, прежняя READY generation продолжает принимать
  сообщения от прежних leaves; новый device честно показывает per-chat progress и
  не делает insecure fallback.
- Доверенное approving device в фоне, независимо от active route/chat, проходит все
  direct, где оно владеет подходящим sealed MLS state, создаёт standard Commit и
  адресный Welcome. Собеседник может быть offline: server хранит opaque Commit,
  Welcome и sync events до catch-up/ACK; открывать чат на его device не требуется.
- Enrollment crash-safe и resumable на уровне conversation: completed direct не
  повторяет membership change, failed direct не откатывает уже completed, а один
  повреждённый/утраченный local group не блокирует все остальные. UI показывает
  точные `pending/ready/needs another trusted leaf/recovery required` состояния.
- Отдельный ADR/security spike сравнивает два стандартизованных продолжения для
  direct, где approving device не владеет current group: сохранённый Commit/Welcome
  от другого previous leaf и MLS 1.0 External Commit по актуальному signed GroupInfo.
  External Commit не включается только ради UX до проверки OpenMLS support,
  application-level authorization, resync/remove attack surface, ordering и
  compatibility. Переход на Signal-style pairwise sessions также возможен только
  отдельной versioned protocol migration, не внутри QR PR.
- Global crypto sync worker живёт вне chat component и запускается после auth/crypto
  bootstrap, cold start, reconnect, visibility resume, push/sync hint и cursor reset.
  WebSocket остаётся необязательным wake-up; correctness обеспечивают PostgreSQL и
  cursor catch-up. Ни authorizer, ни candidate не обязаны оставаться online
  одновременно после сохранённого pairing/enrollment checkpoint.
- Старые ciphertext и epochs не перешифровываются. Новый leaf читает сообщения только
  после своего membership epoch; доступная прежняя история приходит через отдельный
  authenticated archive transfer. Historical v1/v2 rows не переписываются.

#### Двусторонняя local-history sync

- После crypto enrollment оба устройства обмениваются authenticated bounded
  manifests: conversation IDs, server message ID/sequence ranges, protocol/epoch
  metadata, tombstones, attachment availability и archive schema/capabilities.
- Transfer строит union: scanner может передавать данные display-у и получать
  отсутствующие данные обратно в той же pairing session. Уже частично заполненные
  телефон и компьютер синхронизируют mutually missing ranges, а не выбирают один
  authoritative archive и не затирают второй.
- Historical message content, которое source уже может расшифровать, передаётся
  chunks внутри mutually authenticated E2EE channel и на target заново шифруется его
  независимым device-local storage key. Общий private MLS signer, sealed current/past
  group state, session credential и storage key между устройствами не копируются.
- Server-retained ciphertext догружается обычным sync; данные за retention window
  могут дополняться device archive. Если ни server, ни одно paired device больше не
  имеют запись, UI показывает gap, а не создаёт вымышленную полноту истории.
- Conflict resolution основан на authenticated server message IDs/sequences,
  immutable envelope metadata и tombstones. Duplicate chunks/imports идемпотентны;
  incompatible payload, signature/authentication failure или contradictory immutable
  record останавливает затронутый range fail-closed без удаления исправного архива.
- Transfer chunked, byte/time bounded, backpressured, cancellable и resumable.
  Checkpoint содержит manifest version, range/chunk IDs, hashes и ACK, но не plaintext.
  Relay на VPS при необходимости хранит только TTL-bounded opaque ciphertext; прямое
  одновременное соединение не является условием корректности.
- Локальные attachments передаются только если source действительно хранит их
  encrypted/plaintext-resolvable representation и действуют quota/size policies;
  missing/expired media обозначается отдельно. Read/archive/preferences sync не
  может отменить более новый authenticated tombstone.

#### Устойчивость к restart, deploy и PWA update

- Pairing/enrollment/relay metadata, idempotency bindings, TTL, Commit/Welcome,
  durable events и ACK хранятся в PostgreSQL либо другом явно утверждённом durable
  adapter, а не только в process memory. Backend restart теряет лишь WebSocket и
  ephemeral caches.
- Ephemeral/private device keys, sealed MLS state, encrypted archive и local progress
  остаются в persistent storage конкретного browser install. Service Worker update,
  frontend bundle activation и IndexedDB migration не меняют `device_id`, не стирают
  keys и не создают новую identity; это обеспечивается `BL-025` compatibility gate.
- После API/container restart клиенты reconnect-ятся, делают cursor catch-up и
  продолжают exact durable state. Retry каждого mutation/chunk безопасен; restart в
  любой точке не требует повторного password login, QR scan или открытия чата.
- Protocol/capability version согласуется до pairing. Backend migrations additive;
  feature включается флагом после compatible frontend rollout. Старые клиенты,
  которые не знают QR flow, продолжают существующий MLS v2 messaging и не получают
  неизвестный linked device в roster до безопасного enrollment cutover.
- Safari tab и установленная iOS/macOS PWA считаются разными device/storage
  containers, пока реальная platform-проверка не докажет обратное. Никакой deploy не
  пытается автоматически объединить или переиспользовать их private state.

#### Реализационные slices и acceptance gate

1. ADR/threat model: trust root/attestation, two-role handshake, External Commit
   decision, durable state machine, browser/PWA handoff и downgrade compatibility.
2. Pairing transport + UI: computer display, phone in-app scanner, passwordless
   session bootstrap, manual-code fallback, device list/revoke; без history transfer.
3. Pending-device model и atomic background MLS enrollment без глобального direct
   outage; per-conversation status/retry и no-active-chat dependency.
4. Bidirectional manifests/chunk transfer для text/tombstones, затем bounded media и
   secondary app state. Каждый slice имеет отдельный rollout flag и rollback plan,
   который не отзывает уже здоровые devices и не удаляет archive.
5. Production-like acceptance минимум на Safari tab, installed iOS PWA, installed
   macOS PWA, Android PWA и desktop Chrome/Firefox; camera всегда только на телефоне.

Обязательная тестовая матрица:

- flow A: unauthenticated computer и отдельно authenticated-but-crypto-lost computer;
- flow B: trusted computer → new phone; in-app scanner, default iOS camera landing,
  manual code и явное различение Safari/Home Screen PWA;
- телефон→компьютер, компьютер→телефон и mutually missing archive ranges в одной
  session; duplicate/out-of-order/resume, partial/corrupt chunk и quota exhaustion;
- offline собеседник, inactive direct и сотни conversations: новое устройство пишет
  после enrollment без входа/открытия чата собеседником;
- approving device sleep/offline после approval, candidate sleep, network loss,
  missed/duplicated WebSocket and Push, cursor reset и retention gap;
- API/frontend/PostgreSQL-safe rolling restart до scan, после scan, после approval,
  во время session issuance, MLS Commit/finalize/Welcome ACK и каждого history chunk;
- PWA deploy/service-worker activation и IndexedDB migration на каждом durable state;
  после reload сохраняются device identity, progress, возможность decrypt и send;
- expired/replayed/screenshot QR, guessed/manual code, wrong account/origin/device,
  concurrent scanners, two simultaneous candidates, MITM/substitution, stale
  approving device, revoke во время enrollment/transfer и revoked-session retry;
- server не получает/log-ирует message plaintext, archive/storage/MLS private keys,
  passwords или session credentials; новый/removed device не читает epochs, в которых
  не состоял, кроме явно переданной владельцем authenticated local-history копии.

Definition of Done: оба QR-flow проходят реальную device matrix; ни один flow не
требует камеры компьютера, online собеседника или открытия конкретного direct;
существующие chats продолжают отправку во время pending enrollment; доступная история
объединяется в обе стороны без silent loss; restart/deploy на каждой checkpoint-точке
автоматически продолжается либо безопасно завершается без потери уже существующих
keys/messages; security review, ADR, runbook и rollback проверены до production flag.

## Attachments, retention и storage

### BL-017 — Encrypted attachment upload/download

Статус: **completed locally in `WP-087`; production rollout pending**. Старый
`WP-051` design revalidated against current direct-only MLS v2 policy; whole-file
first slice остаётся bounded, resumable/chunk encryption относится к `BL-043`.

Результат: клиент шифрует file до upload и расшифровывает только локально.

- client type/size validation, random file key и encrypted metadata в message payload;
- versioned `/api/v1/attachments` upload/download;
- authorization через conversation membership;
- bounded limits для image/file/video/video-note; configurable/resumable staging
  остаётся в `BL-043`;
- server не делает preview/transcoding и не получает keys/plaintext.

### BL-043 — Telegram-like photo/file experience поверх encrypted attachments

Статус: **video-note capture quality completed locally in `WP-089`; playback polish
completed locally in `WP-088`; desktop paste/drop
completed in `WP-065`/`c8d55f6`**. Здесь остаются только
durable/direct-media slices после `BL-017` и `BL-024`; production group
picker/batch/gallery/video/download уже перенесён в `Completed`.

Результат: secure attachment boundary получает цельный offline-capable composer и
polished desktop/mobile interaction без server-side preview/transcoding.

- [x] desktop drag/drop и clipboard paste с теми же type/size/count checks, что picker;
- [x] muted autoplay, click-to-expand with sound и unclipped countdown для `video_note`;
- [x] bounded 720×720 / 30 fps capture и improved mono speech bitrate для `video_note`;
- caption и locally generated encrypted preview/thumbnail для direct MLS attachment;
- upload cancel/retry и offline-safe draft/outbox lifecycle поверх persistent staging;
- явные download/cache/pin/expired states без обещания доступности удалённого original;
- mobile camera/photo-library/file chooser и desktop keyboard/accessibility tests;
- UI не получает file key/private crypto state и не маркирует group v1 media как E2EE.

### BL-018 — Server TTL cleanup и tombstone retention

Статус: **bounded year policy production-active in `WP-125`; forever/type
overrides remain**. Message/media cleanup, tombstones, bounded concurrency и
missing-file tolerance уже production-ready через `WP-028`/`WP-056` и сохранены в
`Completed` (`BL-010`, `BL-016`).

Результат: администратор выбирает retention policy без нарушения уже проверенной
cleanup/tombstone семантики.

- configurable retention по типам, включая forever policy;
- [x] bounded 30-day/year runtime configuration и extension-only migration/
  reconciliation для существующих active messages;
- [x] media expiry наследует effective message policy, pending upload остаётся bounded;
- policy-boundary tests для forever/type override и tombstone window;
- документация backup compatibility и redacted operational summary.

### BL-019 — Quotas, disk pressure и upload backpressure

Статус: **частично выполнено**: per-file limits, per-uploader active-media quota,
streaming writes и bounded cleanup уже есть; global disk admission/visibility нет.

Результат: небольшой VPS не заполняется неконтролируемо.

- global media quota и reserved-free-space threshold поверх существующих limits;
- media usage, PostgreSQL size и free-disk metrics/alerts;
- admin-only storage dashboard: media/DB usage, filesystem capacity/free/reserved,
  configured quotas и low-disk admission state без раскрытия чужих filename/content;
- запрет новых больших uploads при low disk вместо удаления unexpired data;
- bounded cleanup batches и resource-budget tests;
- документированный ориентир диска/резерва.

## Local-first PWA

### BL-024 — OPFS media cache и local retention controls

Статус: **group v1 encrypted cache active in `WP-071`; usage visibility and safe
device clear active in `WP-072`; remaining drafts/pinning/retention controls stay
queued after `BL-025` compatibility gate**. Этот slice использует новую
изолированную media DB/OPFS schema и не мигрирует существующие persistent stores.

Результат: переписка, meaningful UI state и уже загруженные media переживают reload и
bounded offline-период, не превращая origin storage в безлимитный или plaintext archive.

- [x] OPFS/origin-private adapter с отдельным IndexedDB fallback; group v1 bytes шифруются
  device-local key at rest, direct media cache хранит только client-encrypted bytes;
- [x] versioned authenticated metadata связывает local blob с owner/device,
  conversation/attachment ID, type, size и server expiry; digest binding для новых
  message envelopes остаётся;
- encrypted per-conversation composer draft; выбранные media/file draft bytes
  копируются в bounded staging store, поэтому reload не теряет подготовленную отправку;
- [x] byte-bounded LRU cache с default device budget 2 GiB; configurable UI и
  explicit pinned-media policy остаются;
- local text retention: forever/1 year/90 days без изменения server TTL;
- [x] offline open для cached group media и честный missing-original UX после
  server/local eviction;
- `navigator.storage.persist()` только после объяснимого user gesture; quota pressure
  отображается без обещания backup или невозможности browser eviction;
- [x] user-facing media storage screen показывает exact adapter usage/entry count и
  2 GiB application ceiling; origin-wide `navigator.storage.estimate()` breakdown
  для app shell/archive/drafts остаётся;
- [x] clear-evictable-media-cache не удаляет session, device identity, MLS state или
  encrypted message archive без отдельного explicit destructive action;
- eviction/reload/quota-denial/corrupt-record tests и отсутствие plaintext/media keys
  в IndexedDB metadata, logs или UI state inspectors.

### BL-087 — Установка PWA и системное «Поделиться»

Статус: **развернуто в `WP-162`** (2026-12-25, `962b6af`); проверка на устройствах ожидается.

- [x] предложение установки в Chrome и Edge (Android, Windows, macOS), инструкция для
  iOS, отказ на 30 дней, карточка в настройках;
- [x] manifest: ярлыки, скриншоты для окна установки, `share_target`;
- [x] приём текста и файлов из «Поделиться» в черновик выбранного чата, без записи на
  диск и без открытого текста на сервере;
- [x] системное меню «Поделиться» для ссылки на комнату;
- [x] правило `/share-target` в host Nginx (2026-12-25);
- [ ] физическая приёмка: «Поделиться» с текстом и файлом на Android, установка из Chrome
  и Edge на Windows, инструкция на iOS.

iOS не поддерживает share target у PWA (WebKit bug 194593), см. `BL-088`.

### BL-088 — Native: «Поделиться» и звук звонка в фоне

Статус: **не начато**.

- iOS Share Extension и Android `ACTION_SEND`/`ACTION_SEND_MULTIPLE` открывают тот же
  выбор чата; содержимое не хранится открытым дольше передачи в приложение;
- iOS: `UIBackgroundModes: audio` и `AVAudioSession` `playAndRecord` на время звонка;
- Android: foreground service с типом `microphone` на время звонка;
- микрофон работает в фоне только при активном звонке, система показывает индикатор.

### BL-089 — Выбор людей в чатах

Статус: **развернуто в `WP-163`** (2026-12-25, `25896a6`).

- [x] общий `PeoplePicker` вместо системных селектов: новый личный чат, новая группа,
  добавление участников;
- [x] поиск, убираемые «пилюли» выбранных, лимит группы 50 человек;
- [x] существующий личный диалог открывается вместо ошибки (`BUG-178`);
- [x] `WP-164` (`8121ded`): одна рамка фокуса у всех полей (`BUG-179`), поиск не предлагает
  сохранённый пароль (`BUG-180`); проверка в Safari ожидается.

### BL-090 — Внешний вид нативного приложения

Статус: **развернуто в `WP-165`, выпущено в Android `v1.1.0`** (2026-12-25, `8121ded`).

- [x] заставка, фон окна, системные панели и акцент Android в стиле приложения
  (`BUG-181`–`BUG-183`);
- [x] загрузка чатов в шапке, повтор при сбое (`BUG-184`), выбор даты (`BUG-185`);
- [x] подписанный APK `v1.1.0` (versionCode 4);
- [ ] обновление поверх `v1.0.2` и проверка на физическом Android;
- [ ] те же экраны на iPhone: нужен Mac с Xcode.

### BL-091 — Удобство ленты чата

Статус: **развернуто в `WP-166`, выпущено в Android `v1.1.1`** (2026-12-25, `6450eeb`).

- [x] одна закреплённая дата вместо стопки (`BUG-186`);
- [x] круглая кнопка «вниз» с числом непрочитанных (`BUG-187`);
- [x] свайп-ответ и удержание на файлах и аудио (`BUG-188`);
- [ ] свайп-ответ на видео (`BUG-189`);
- [ ] проверка на физических iPhone и Android.

### BL-092 — Созвон в комнате не мешает пользоваться приложением

Статус: **реализовано в `WP-167`**, ожидает развёртывания.

- [x] звонок комнаты сворачивается в панель над чатами, комнатами и настройками;
- [x] разворачивание поверх страницы без потери черновика и места в ленте;
- [x] ответ гостям из панели, один звонок одновременно;
- [ ] развернуть и проверить на физических iPhone и Android.

### BL-025 — PWA lifecycle и update safety

Статус: **частично выполнено**: install surface и Workbox app shell готовы;
`WP-078` заменяет surprise automatic activation на user-controlled update, `WP-097`
добавляет cross-release executable asset continuity, `WP-127` освобождает stale
archive/snapshot/media connections и восстанавливается после transient open failure.
Полный compatibility gate/migrations и background ownership остаются.

Результат: приложение устанавливается, работает с offline shell и безопасно обновляется.

- compatibility gate и explicit migrations для всех IndexedDB/OPFS schemas до
  активации нового Service Worker;
- upgrade tests со старой установленной version, сохранёнными crypto state, archive,
  snapshot и outbox без silent reset;
- определить owner фоновой отправки: Service Worker Background Sync включается только
  с проверенной cross-release MLS transaction compatibility;
- cross-tab lease для outbox/crypto mutations; параллельные вкладки уже не создают
  server duplicate, но не должны выполнять лишнюю state-changing crypto operation;
- storage-denial/update-failure UX с safe rollback на прежний executable shell.

## Web Push

### BL-028 — Notification UX, preferences и deduplication

Статус: **remaining controls after deployed `WP-061` MVP**. Device-bound subscription,
generic background notification и invalid-subscription cleanup перенесены в
`Completed` вместе с `BL-026`/`BL-027`; `WP-099` усиливает exact-message
focus/navigation для frozen/discarded mobile PWA tasks.

Результат: foreground/background уведомления не дублируют unread state.

- authenticated installed Android/iOS real-device permission/delivery/click acceptance;
- per-device global enable/status и bounded recovery после browser permission change;
- per-conversation mute до времени без plaintext preview;
- app badge derived idempotently from authoritative unread state;
- звук/vibration только там, где platform реально поддерживает управление;
- stable event/message ID dedup tests для WebSocket + Push + sync на нескольких devices.

## Production и operations

### BL-031 — Backup/restore и retention-compatible policy

Результат: потеря VPS не уничтожает durable account/membership state, а TTL не превращается в вечный архив.

- encrypted offsite PostgreSQL backups и bounded retention;
- explicit решение: ephemeral media не backup либо внешний durable storage;
- restore runbook и регулярный restore test;
- migration/version compatibility;
- документированная связь backup retention с message/media TTL.

### BL-032 — Observability и operational runbooks

Результат: состояние малого VPS видно без тяжёлого observability stack.

- structured redacted logs;
- HTTP 5xx/failed login/WebSocket/push/cleanup counters;
- DB/media/disk size и free-space alerts;
- Docker healthchecks и cleanup summaries;
- incident/runbook для disk full, DB restore, failed migration и credential compromise.

### BL-033 — Release E2E и security checklist

Результат: перед реальным использованием подтверждён полный critical path и production checklist.

- Admin создаёт Alice/Bob → activation/login/devices;
- conversation → encrypted message → realtime → offline catch-up без дублей;
- attachment encryption/access/TTL cleanup;
- revoke device, expired session, Origin/CSRF и non-member negative paths;
- Push wake-up без plaintext;
- backup/restore, migration и reconnect validation;
- проверка отсутствия secrets/plaintext в DB/logs/API schemas.

## Later — calls

### BL-034 — Call signaling и state machine

Результат: FastAPI/WebSocket передаёт только versioned signaling state после стабильного messaging/E2EE.

Статус: **implemented and locally verified** (`WP-100`).

`WP-113` устраняет найденную production multi-device race: локальный busy одного
device больше не завершает общий ringing call, первый answer остаётся authoritative,
а losing device получает `answered_elsewhere` без закрытия WebSocket. Исправление
развёрнуто в production коммитом `c581131`, workflow `32417561086`.

- `call_offer`, `call_answer`, `ice_candidate`, `call_rejected`, `call_ended`;
- authenticated conversation participants и timeout/reconnect/failure state;
- push `incoming_call` только как wake-up hint без SDP/keys preview;
- server не переносит media plane.

### BL-035 — WebRTC audio и coturn

Результат: audio идёт peer-to-peer с TURN fallback.

Статус: **implemented and deployed; physical audio-route acceptance pending**
(`WP-100`, `WP-101`, `WP-102`, `WP-103`).

- browser capability/permission UX;
- STUN/TURN configuration и coturn production secrets/ports;
- NAT/failure/reconnect tests;
- ресурсные метрики и отсутствие FastAPI media proxy.
- foreground ringtone/ringback, generic background incoming-call notification;
- standard browser audio-output/Bluetooth routing with explicit PWA limitations;
- MLS-encrypted typed call summaries in the direct-chat timeline.
- in-app minimizable call UI so conversations remain usable during an ongoing call
  (`WP-102`, implemented and deployed; physical mobile acceptance pending).
- capability-aware fullscreen audio route selector for system default, speaker,
  earpiece, wired headphones and Bluetooth (`WP-103`, implemented and deployed;
  physical device acceptance pending).

### BL-078 — MLS-authenticated WebRTC call identity

Статус: **completed and production deployed; physical two-device acceptance pending**
(`WP-104`, workflow `32282897389`).

Результат: участники могут криптографически проверить, что DTLS-SRTP media endpoint
принадлежит ожидаемому MLS device identity, а signaling backend не может незаметно
подменить WebRTC fingerprint.

- отдельный threat model и ADR до protocol changes;
- binding offer/answer DTLS fingerprints к MLS-authenticated device keys;
- anti-replay и точная привязка к `call_id`, conversation и сторонам звонка;
- одинаковый verification code/safety number на обоих устройствах без передачи
  доверия server-supplied display data;
- negative tests для modified SDP/fingerprint, stale signature, wrong device,
  compromised signaling relay и multi-device answer race;
- versioned rollout без silent fallback к unauthenticated call identity.

Реализовано локально: v2 offer/answer signatures используют sealed Ed25519
credential keys current MLS leaves, strict SHA-256 DTLS fingerprint parsing и exact
call/party context; обе стороны вычисляют одинаковый server-independent comparison
code. Modified SDP, stale/wrong-device bindings, v1 downgrade и multi-device answer
replacement покрыты negative tests. Frontend/backend v2 rollout выполнен атомарно;
финальная проверка одинакового comparison code остаётся на двух реальных устройствах.

### BL-036 — Video calls и platform evaluation

Статус: **completed and production deployed; physical two-device acceptance pending**
(`WP-105`, workflow `32282897389`).

Результат: video добавляется после стабильного audio; ограничения PWA документированы.

- [x] независимые camera on/off, front/rear switching и local/remote video UI;
- [x] bounded 720p/30fps capture, sender bitrate cap и congestion/failure UX;
- [x] тот же MLS-authenticated DTLS-SRTP direct/TURN path без media storage;
- [x] camera permission/cleanup regressions и документированные PWA limitations;
- [ ] решение о native wrapper — только после физической platform evaluation.

Регрессионное укрепление `WP-106`: local ICE теперь отправляется только после
соответствующего authenticated SDP frame; verified connection/disconnect имеют
bounded timeout; remote video sink постоянно смонтирован; fullscreen remote media,
corner local PiP и global expand не зависят от выбранного чата. Реализовано и
проверено full CI/real-browser и production deployed (`cba2997`, workflow
`32286917649`); физическая двухустройственная проверка остаётся acceptance шагом.

`WP-107` устраняет asymmetric callee video: принимающая сторона использует
sender negotiated remote-offer video transceiver до signed answer, а fullscreen fit
переключается между `cover` и `contain` по реальному aspect ratio. Frontend checks
и полный CI зелёные; production rollout `ec96762` / workflow `32313296867` успешен,
физическая packet-delivery проверка phone ↔ desktop остаётся acceptance шагом.

### BL-084 — Демонстрация экрана в звонках

Статус: **production deployed; physical two-device acceptance pending** (`WP-137`,
`WP-140`).

Результат: участник 1:1 звонка по явному действию открывает защищённый системный
picker и выбирает весь экран/монитор, окно или вкладку. Выбранный track заменяет
camera track в уже согласованном MLS-authenticated WebRTC video transceiver без
server media path, записи или нового signaling lifecycle.

- [x] capability-aware fullscreen control и active-share indicator;
- [x] system-owned monitor/window/tab selection через `getDisplayMedia()`;
- [x] monitor surfaces через системный picker;
- [x] anti-recursion guard, исключение current tab и запрет source switching;
- [x] detail-oriented 1440p ceiling, 15 fps target и 1.8 Mbit/s sender cap;
- [x] остановка из UI или browser indicator, terminal cleanup и camera restore;
- [x] unit/component tests для permission cancellation, transitions и UI;
- [x] production rollout (`3c0d3a7`, workflow `33268526660`);
- [x] anti-recursion rollout (`e2246c7`, workflow `33337315506`);
- [ ] physical desktop ↔ second-device packet acceptance.

Web-приложение намеренно не перечисляет мониторы само: доступные поверхности и
окончательный выбор принадлежат browser/OS permission UI. Платформы без
`getDisplayMedia()` показывают control disabled; native WebView support не обещается.
System audio не входит в этот slice, microphone audio продолжает идти отдельно.

### BL-086 — Комнаты звонков по ссылке с гостями

Статус: **развернуто** 2026-12-08 (`WP-155`–`WP-160`, `1302870`); физическая проверка
на устройствах ожидается. Решение: [ADR-0007](adr/0007-call-rooms-guest-access.md).
Slice 1 `WP-155` реализован (`cf97153`): локально backend 349 passed; PostgreSQL
upgrade и тест конкурентного входа ждут CI. Slice 2 `WP-156` (живой звонок,
WebSocket комнаты, одобрение, ICE-конфиг) реализован; PostgreSQL-тесты ждут CI.
Slice 3 `WP-157` (раздел «Комнаты», страница гостя, зал ожидания) реализован.
Slice 4 `WP-158` (звук, видео, экран, WebRTC между участниками) реализован локально;
проверка на реальных устройствах — slice 5. Slice 5 `WP-160` развернут (`1302870`):
Nginx-лимит входа, миграция `0031_call_rooms`, production-проверки — в
`docs/deployment.md`. `WP-161` развернут (`95233ef`): `/rooms` в раскладке чатов,
новый экран звонка с панелью хоста и уведомлениями о стучащихся, звук собеседника
без включённой камеры (`BUG-169`), общий проход по дизайн-системе (`BUG-170`).
`WP-162` развёрнут 2026-12-25 (`962b6af`): обрыв сокета не пересоздаёт соединения, ICE
восстанавливается без ограничения попыток, прерванный системой микрофон показывается и
захватывается заново (`BUG-172`, `BUG-173`). `WP-163` (`25896a6`): открытая комната
хранится в адресе, раздел возвращает к ней (`BUG-177`).

Результат: владелец аккаунта создаёт постоянную ссылку на комнату. По ней может войти
любой человек, зарегистрированный или нет. Гость ждёт одобрения владельца, комната
переживает перезагрузку страницы, выход владельца, обрыв сети и перезапуск сервера.
Существующие direct-звонки, signaling v2 и кадры `/api/v1/realtime` не меняются.

Slices (каждый — свой workplan, тесты и коммит):

1. `WP-155` — backend: комнаты и гостевой доступ в PostgreSQL, HTTP настроек,
   вход по ссылке с гостевой cookie, очистка просроченных данных.
2. Backend: координатор живого звонка в памяти, отдельный WebSocket комнаты,
   присутствие, одобрение/отклонение/удаление, завершение, адресация сигналинга по
   `participant_id` и поколению входа, вытеснение старого подключения того же
   устройства, grace на переподключение, ограничение одинокого гостя по времени,
   TURN только после одобрения, медиа между гостями только при владельце.
3. Frontend: раздел «Комнаты», экран настроек (название, ссылка: копировать и
   перевыпустить, лимит, срок, списки «сейчас в комнате», «ждут», «имеют доступ»),
   страница гостя `/call` без загрузки мессенджера, зал ожидания.
4. Frontend: `CallSessionService`, `PeerLink`, `LocalMediaController`, сетка
   `CallStage`, баннер «Вернуться в звонок», мини-панель (`BL-092`), ICE restart без
   пересоздания соединения, честная пометка «собеседник не проверен». Всё в новых
   файлах: медиа-логика комнат пишется заново, а не выносится из
   `BrowserVoiceCallService`.
5. Production: rate limit Nginx на вход, лимиты coturn, документация, проверка на
   физических устройствах и разных сетях.

Требования:

- **существующие direct-звонки в рамках BL-086 не меняются.** Код личных звонков —
  `VoiceCallCoordinator` и `application/calls/`, `presentation/http/calls.py`,
  `presentation/http/realtime.py`, `BrowserVoiceCallService` и его порты, call
  identity, overlay/mini-bar личного звонка — не редактируется и не рефакторится.
  Комнаты могут только импортировать из него чистые типы и константы, не изменяя
  их. Дублирование части медиа-логики допустимо. Объединение кода комнат и личных
  звонков или перенос личных звонков на ядро комнат — только отдельным backlog-пунктом
  по явному решению владельца продукта;
- ссылка `/call#token=<secret>`, секрет 256 бит, в базе только SHA-256, секрет не попадает
  в query, логи и referrer;
- гость — отдельная сущность, не `User`/`Device`; гостевая cookie
  `__Host-yv_call_guest` (`Secure`, `HttpOnly`, `SameSite=Strict`, `Path=/`), в базе
  только digest, срок ограничен и не дольше срока комнаты;
- гостевой доступ не открывает realtime мессенджера, пользователей, чаты, сообщения,
  sync, push и вложения;
- перевыпуск ссылки увеличивает `link_version`; по флагу отзываются гости со старых
  версий;
- лимит комнат на владельца, лимит ожидающих гостей на комнату, точный `Origin` на
  входе, единый ответ на неверную/просроченную ссылку;
- комнатные звонки не называются E2EE и не показывают код сверки;
- до 4 участников (mesh); больше — только SFU и отдельный ADR;
- групповые звонки в группах позже добавляются как `ConversationScope` поверх того
  же координатора и протокола.

## Completed

### BL-FIX-073 — Мобильный возврат и своевременное прочтение

Статус: **production deployed; physical gesture acceptance pending** (`WP-146`,
`BUG-137`, `BUG-138`, `6afafd4`, workflow `33964442194`; CI `33964442195`).

- History получает переход до смены списка на чат; Back/Forward сохраняют route.
- Read следует видимым сообщениям активного timeline, а не загруженному tail.
- Sender различает delivery/read; receipt snapshot и sync восстанавливают состояние.
- Docker mobile browser acceptance, negative viewport/authorization и regression tests.


### BL-FIX-069 — Синхронизация и persistent app-level audio player

Статус: **production deployed** (`WP-142`, `BUG-131`, commit `35ae4af`,
workflow `33444841533`; CI `33444841531`).

Timeline audio card, compact bar и fullscreen player отражают одно фактическое
playback state; pause/resume не перезагружает active track и сохраняет позицию.
Compact bar живёт в authenticated app layout и остаётся доступен в списке, другом
чате и Settings/Admin. Touch hover ограничен fine pointer; 450 tests и реальный
Docker Browser desktop/mobile acceptance проходят.

### BL-085 — Музыкальный плеер и плейлист аудио в PWA

Статус: **production deployed** (`WP-141`, commit `460e470`, workflow
`33437977509`).

Существующие audio attachments воспроизводятся внутри timeline через единый
conversation-scoped player. Compact панель сохраняет текущий track и progress,
полноэкранный responsive режим даёт queue, seek, previous/next, repeat и playback
rate, а browser adapter добавляет Media Session controls при поддержке platform.
Плейлист строится только из authorized и локально расшифрованного media index;
server upload/storage/E2EE/TTL contracts, quota и generic-file limit не изменены.
Desktop и mobile 390×844 browser acceptance, `447` frontend tests, lint, Nuxt
typecheck и production/PWA build проходят. Оба production origin и API health
подтверждены после rollout.

### BL-FIX-068 — Защита screen share от рекурсивного захвата

`WP-140` устраняет рекурсивный «зеркальный коридор» при захвате call surface и
одновременном screen share. Browser получает preference не предлагать текущую вкладку
и не разрешать последующее source switching. Независимо от поддержки этих hints,
локально sharing client перестаёт рисовать remote video и local screen preview до
остановки share, сохраняя сам remote stream, audio, controls и camera restore.
Исправление production deployed (`e2246c7`, workflow `33337315506`).

### BL-FIX-067 — Лёгкие image previews и повторная reply-навигация

Статус: **completed and production deployed** (`WP-139`, `b536c77`, workflow
`33281342997`).

Composer сохраняет original File только как upload source и показывает отдельный
client-side PNG maximum edge 160 px; full decode bitmap освобождается сразу после
resize. Image reply получает lazy 96 px thumbnail в компактном 40×40 preview без
server thumbnail/cache/schema. Каждый клик по reply после bounded target-window load
явно центрирует и подсвечивает target, поэтому одинаковый route query больше не
превращает повторный переход в no-op. Frontend `441 passed`, lint, typecheck и
production/PWA build зелёные; оба public origin и health вернули HTTP `200`.

### BL-FIX-066 — Copy/download actions для image card

Статус: **completed and production deployed** (`WP-138`, `381a397`, rollout
`b536c77`, workflow `33281342997`).

Контекстное меню сохраняет exact attachment выбранной карточки и предлагает
«Копировать изображение» и «Скачать». Обе операции используют существующий
authorized attachment loader; clipboard получает совместимый PNG, download сохраняет
исходный display name и отзывает временный object URL. Multi-image, clipboard,
download и revoke regressions проходят; исправление доставлено тем же immutable
production rollout, оба public origin и health вернули HTTP `200`.

### BL-FIX-065 — Asymmetric empty-target QR history sync

Статус: **completed and production deployed** (`WP-136`, `365e4dd`, workflow
`33020753561`).

QR origin allowlist теперь встраивается в prerendered image на build time и точно
разрешает оба production web domains без wildcard. Trusted/display peer единолично
готовит MLS roster; empty candidate не создаёт concurrent generation race и начинает
relay только после exact local/server generation reconciliation. Persisted runner не
зависит от one-shot foreground roster refresh. Docker stress завершил `20` direct
chats и `1 000` mixed records; настоящий three-origin Browser QR перенёс `100/100`
MLS messages на пустой target, получил `3/3 ACK` и сохранил `0` corrupt после reload.

### BL-FIX-064 — Настоящий offline cold start PWA

Статус: **completed and production deployed** (`052b668`, workflow `33015105953`).

Production shell prerender-ит и precache-ит exact `/` navigation fallback, поэтому
installed PWA запускает Nuxt/Vue без живого origin. Последний server-confirmed safe
account DTO хранится в отдельной bounded AES-GCM IndexedDB projection под
non-extractable key и используется только для transient offline bootstrap; `401`,
logout/session expiry/security reset очищают projection, а HttpOnly credential туда
не попадает. Реальный Docker Browser test остановил весь stack и подтвердил cold
reload deep-link, локальное сообщение и переход Settings → Chat без сети.

### BL-FIX-063 — Monotonic retention merge for local and QR history

Статус: **completed and production deployed; physical device acceptance pending**
(`WP-134`, `3c9ebc6`, workflow `33010001779`).

Production evidence отделил transport от client import: symmetric pairing сохранил
`22` chunks для пяти chats, но оба направления остались на `0 ACK`. Причиной оказался
`expires_at` в immutable IndexedDB identity: годовое extension-only reconciliation
ADR-0006 сделало старые local rows несовместимыми с теми же ciphertext envelopes от
API/peer. Archive теперь сравнивает immutable routing/ciphertext отдельно, объединяет
retention только в сторону более позднего expiry и сохраняет local plaintext.
Две реальные browser origins в Docker синхронизировали `30 ↔ 30` сообщений через
снятый и декодированный QR (`4/4 ACK`), затем после cold reopen показали всю историю
без предупреждения.

### BL-FIX-062 — Bounded QR history crypto pipeline

Статус: **completed and production deployed; physical device acceptance pending**
(`WP-133`, `d150814`, workflow `32991367535`).

Production pairing подтвердил, что сервер принял `19 + 19` chunks, но оба клиента
остановились после четырёх ACK первой беседы без HTTP error. Backward-compatible v4
пакует records по count/bytes, оставляет отдельный stable v3 completion marker и
уменьшает production-shaped `230`-record transfer с `38` до `22` chunks. Все relay
upload/list/ACK pace-ятся с NAT headroom; local Compose Nginx зеркалит production
`120r/m`, `burst=40`. Docker regression завершает `230` symmetric и `1000` mixed
records, а настоящий two-origin Browser QR flow проходит до `Готово` на обеих сторонах.

### BL-FIX-061 — KeepAlive viewport reactivation

Статус: **completed and production deployed; physical iPhone acceptance pending**
(`WP-132`, `5f6643d`, workflow `32987332840`).

`MessagePanel` теперь различает Nuxt KeepAlive deactivation/activation и обычный
unmount: перед кэшированием flush-ит последний live anchor, после возврата явно
включает instant restore и observer. Regression использует настоящий `KeepAlive` с
1000 rows и WebKit-like `scrollTop=0`; Docker Browser QA пять раз прошёл полный route
round-trip с distance from bottom `0`, без стрелки и browser errors. Полный frontend
CI выполнен внутри одноразового Docker container: `413 passed`, lint/typecheck/build.
Production exact tag активен на frontend/API/cleanup; оба origin/health вернули `200`,
WebSocket без session — ожидаемый `403`, `nginx -t` успешен.

### BL-FIX-060 — Live-tail restoration и bounded history completion

Статус: **completed and production deployed; physical two-device acceptance pending**
(`WP-131`, `a85bb3b`, workflow `32977268412`).

`atLatest=true` теперь восстанавливает текущий server tail, а не старый exact anchor;
route unmount предпочитает фактическую DOM-позицию debounced capture. Exhausted
history jobs сохраняют paused reason и не перезапускаются recurring tick-ом до
explicit «Повторить». Stress проверяет `1000` mixed records (`600` direct через MLS
relay + `400` group через authoritative history), `40` unique chunks, полный ACK и
target union без потерь. In-app Browser пять раз вернулся из Settings к bottom
1000-row MessagePanel без стрелки «к новым»; frontend `413 passed`, lint/typecheck и
production/PWA build зелёные.
Production runtime: exact immutable tag активен на frontend/API/cleanup, оба origin
и health вернули `200`, WebSocket без session — ожидаемый `403`, `nginx -t` успешен.

### BL-FIX-059 — Authoritative chat recovery и stable tab return

Статус: **completed and production deployed; physical two-device acceptance pending**
(`WP-130`, `a31e81b`, workflow `32972440117`).

Cache-first timeline после каждого hydrated bootstrap сверяет active server window,
не доверяя advanced cursor при частичном/evicted IndexedDB archive. Saved non-latest
anchor сохраняется через exact window API, latest — через latest page. Settings →
Chats возвращает exact conversation route и сериализованный viewport snapshot.
Transient archive failure получает authoritative recovery retry. Authenticated
bounded device history relay pace-ит два peers ниже существующей Nginx per-IP квоты.
Frontend `407 passed`, lint/typecheck и production/PWA build зелёные.
Production runtime smoke-check: exact immutable tag, healthy frontend/API/PostgreSQL,
HTTPS/health `200`, expected unauthenticated WebSocket `403`, valid unchanged Nginx.

### BL-FIX-058 — Retry-safe history relay и bounded iOS date-pill shadow

Статус: **completed and production deployed** (`WP-129`, `9d08b10`, workflow
`32961867768`).

Два устройства на одном Wi-Fi могут превысить bounded Nginx pairing burst во время
двустороннего relay. Transient `429` должен сохранять durable single-flight job и
повторять тот же idempotent transfer с backoff, не превращаясь в terminal unknown.
Permanent security/validation failures остаются fail-closed. Sticky timeline date
pill получает компактную малоконтрастную тень без большого Safari blur halo.
Regression воспроизводит exact production `429`, сохраняет job и продолжает тот же
pairing с device-staggered backoff; frontend `403 passed`, lint/typecheck/build и
mobile visual QA зелёные. Immutable production tag
`sha-9d08b10b6d2768eca68e218c3c996cce3de883b7`; оба public origin и health вернули
HTTP `200`, WebSocket routing — ожидаемый `403` без authenticated session.

### BL-FIX-057 — Message gestures непосредственно на photo/sticker surface

Статус: **completed and production deployed** (`WP-128`, `e384a36`, workflow
`32902619863`).

Photo/sticker button больше не исключает bubble pointer pipeline: обычный tap
открывает viewer, long-press открывает actions, right swipe запускает reply. После
состоявшегося hold/swipe synthetic click подавляется, поэтому viewer не открывается
поверх нового UI; vertical scroll и video-note behavior сохранены. Frontend
`399 passed`, lint, typecheck и production/PWA build зелёные. Immutable production
tag `sha-e384a36f2bd48299fa228f226c8a788ab672b9b2`; API/frontend healthy, оба
public origin вернули frontend/health HTTP `200`.

### BL-FIX-056 — Stable cached media geometry и recoverable local history

Статус: **completed and production deployed** (`WP-127`, `66ad43f`, workflow
`32897318703`).

Image/video skeleton заранее занимает bounded aspect-ratio box из attachment
dimensions, а legacy envelope использует стабильный fallback; async cache
read/decrypt/browser decode больше не меняет высоту timeline. Message archive,
messenger snapshot и media cache закрывают stale IndexedDB connection на
`versionchange`/`pagehide`, сбрасывают failed open promise и допускают recovery без
logout или очистки Site Data. Snapshot failure больше не выдаётся за недоступность
message archive. Frontend `398 passed`, lint, typecheck и production/PWA build
зелёные.
Immutable backend/frontend image `sha-66ad43f7b192b881b169a025fb8b0ee5173de625`
развёрнут на `ru1`; оба production origin/health вернули `200`, WebSocket routing —
ожидаемый `403` без authenticated session.

### BL-FIX-055 — Keep-alive chat workspace across application tabs

Статус: **completed locally** (`WP-115`).

Переход Chats → Settings → Chats сохраняет единственный bounded chat route instance
в RAM, поэтому уже загруженные conversations, timeline state, realtime и call owner
не пересоздаются и initial spinner не появляется. Reload/logout по-прежнему очищают
RAM, а encrypted IndexedDB snapshot остаётся recovery path для настоящего restart.
Frontend `361` tests, lint, typecheck и production build проходят.

### BL-077 — Telegram-like message interactions

Статус: **completed and production verified** (`WP-092`, `WP-093`, `WP-094`, `WP-095`,
`WP-096`, `WP-110`, `WP-126`).

- swipe right для reply не конфликтует с вертикальным timeline scroll;
- long-press/right-click/`Shift+F10` открывают context menu вместо постоянной строки actions;
- compact quick reactions раскрываются до 48 server-accepted emoji с
  reduced-motion-safe animation и semantic haptics;
- внизу context menu виден exact список «кто какую реакцию поставил» для direct/group;
  длинный roster прокручивается внутри bounded desktop/mobile surface, а actor IDs
  раскрываются только после conversation membership authorization (`WP-126`);
- local GIF/WebP можно отправить как frameless animated sticker, сохраняя
  direct E2EE/group v1 security boundary (`WP-110`);
- header/context unpin и delete требуют подтверждения;
- attachment/context surfaces закрываются outside click и Escape;
- на coarse pointer native selection/callout не конфликтует с long-press, а точный
  текст копируется явным действием через `ClipboardPort`;
- standalone видеокружок принимает mobile long-press/swipe-right без случайного
  playback click; desktop reply остаётся явным context-menu действием;
- короткие coarse-pointer bubbles имеют 48×48 framed target и tolerant long-press;
  video-note shell/right-click используют единый capture-backed action path;
- coarse touch minimum не позволяет column flex layout сжимать long-link/media
  bubbles ниже их content height;
- full CI, Docker health и real-browser reaction/pin/reply acceptance зелёные;
- `WP-110` добавил reaction/sticker delight и iOS plus geometry: frontend `357`
  tests, backend `279` tests, lint/typecheck/build и mobile visual QA зелёные;
  immutable rollout `bc083d9` / workflow `32355715677` прошёл, оба production
  origin и health endpoint вернули HTTP `200`.
- `WP-126` добавил authorized reaction actor footer: backend `294 passed`, frontend
  full suite/lint/typecheck/build и desktop/mobile scroll QA зелёные; immutable
  rollout `9f81652` / workflow `32849076497` прошёл, API и frontend healthy.

### BL-065 — Multiple message pins

Статус: **completed and locally verified** (`WP-090`).

- direct participant и group owner/admin могут pin/unpin, group member только читает;
- server хранит только opaque message references и actor/timestamp metadata;
- до 50 закрепов на conversation, idempotent writes и deterministic newest-first list;
- compact panel показывает несколько закрепов, client-side preview, счётчик,
  навигацию и переход к exact retained message;
- pin changes сходятся через cursor sync/realtime без зависимости от WebSocket;
- deleted/expired/foreign messages не раскрываются и не остаются видимыми pins.

### BL-076 — Independent TLS certificates for production origins

Статус: **completed and production verified** (`WP-076`, `5083743`, workflow
`31704063495`).

- отдельные Certbot lineages для `.ru` и `.com.de` исключают общий renewal failure;
- два exact HTTPS server используют общий project-owned proxy/security snippet;
- scoped install, rollback и acceptance не затрагивают соседние Nginx services.

### BL-075 — Dual production origins

Статус: **completed and production verified** (`WP-075`, `dda65a4`, workflow
`31702700102`).

- общий chat-vhost и SAN TLS certificate для `chat.yoowee.ru` и
  `chat.yoowee.com.de`;
- exact backend Origin allowlist без wildcard;
- отдельные origin-scoped browser sessions, PWA storage и E2EE devices;
- QR pairing между exact aliases использует общий server state, но сохраняет
  same-origin API/cookies и arbitrary-origin rejection (`WP-109`);
- scoped Nginx/Certbot rollout без изменения соседних VPS services.

### BL-074 — Standalone managed registration invitations

Статус: **completed and production verified** (`WP-074`, `50d0b6d`, workflow
`31701582705`).

- standalone invitation lifecycle без inactive pseudo-user;
- admin list/revoke, transient link/QR и self-chosen unique username;
- atomic registration + device-bound session, abuse-resistant public endpoint;
- legacy activation compatibility только для уже выпущенных ссылок.

### BL-073 — Telegram-style compact group video notes

Статус: **implemented, full-CI verified and production deployed** (`WP-073`,
`dc14858`); max-duration review/progress fix реализован локально в `WP-091` и ожидает
rollout. Physical Android/iOS acceptance подтвердила permission/capture flow,
safe-area fixes и gesture/presentation polish.

- hold/release отправляет, swipe-left отменяет, swipe-up фиксирует запись;
- locked mode поддерживает cancel/send и best-effort front/back camera switch;
- browser-negotiated MP4/WebM ограничен 720×720, 30 fps, 900/96 Kbit/s target,
  60 секундами и 8 MiB без server-side crop/transcoding;
- progress ring показывает приближение к минуте; автоматическая остановка открывает
  local review с явными send/delete и не запускает upload самостоятельно;
- optional `video_note` presentation metadata даёт старому client обычный video
  fallback без backend schema/media-kind migration;
- круглый player переиспользует authenticated group download, TTL и encrypted
  device media cache; direct MLS composer остаётся закрыт до `BL-017`.
- timeline autoplay ограничен фактическим viewport: видимые кружки играют muted,
  вышедшие за экран pause-ятся и не накапливают фоновые video decoder-ы (`WP-098`).

### BL-071 — Encrypted 2 GiB device media cache

Статус: **implemented, full-CI and real-browser verified** (`WP-071`, `14a0868`).

- отдельная `yv-chat-media-cache-v1` и opaque OPFS directory не мигрируют message,
  snapshot, outbox или MLS stores;
- AES-256-GCM chunks используют отдельный non-extractable per-user-device key;
- persistent 2 GiB LRU, expiry eviction, 128 MiB hot LRU и concurrent coalescing;
- real browser reload показал cached PNG после удаления server media bytes, затем
  direct MLS v2 message успешно расшифровался вторым устройством.

### BL-070 — Telegram-like chat interactions

Статус: **implemented and locally verified** (`WP-070`).

- message activity атомарно поднимает свежие диалоги вверх;
- bounded client-side search не передаёт query/plaintext server-у;
- reply target и mention IDs живут внутри protected versioned content;
- reactions авторизованы, idempotent, агрегированы и синхронизируются durable event;
- photo viewer поддерживает swipe/keyboard, pinch/double-click/wheel zoom и pan;
- поддерживаемое video играет inline/fullscreen, codec failure остаётся download fallback;
- лимиты media сохранены как конфигурируемая защита небольшого VPS.

### BL-069 — Automatic MLS roster reconciliation

Статус: **implemented and full-CI verified locally** (`WP-069`).

- cold startup и sync reset reconciles все direct conversations;
- durable `conversation_updated` запускает reconcile изменившегося inactive direct;
- previous leaf создаёт Commit без входа peer и без ручного открытия того же чата;
- READY cache инвалидируется sync-событием, а не каждым message envelope;
- server exact current generation/epoch gate сохраняет fail-closed stale-send защиту.

### BL-068 — Instant anchored chat open and reload

Статус: **implemented and real-browser verified locally** (`WP-068`).

- encrypted IndexedDB и server history читают bounded окно `49 before + target + 50 after`;
- cached latest больше не рисуется перед saved mid-history anchor;
- hidden mobile pane не перезаписывает anchor, а deep-link ждёт target DOM;
- programmatic restore выполняется без smooth animation и до показа timeline;
- browser test с 1000 сообщениями восстановил `#512..#517` после reload с delta `6 px`,
  а deep-link `#500` загрузил contiguous `451..550` при 100 DOM rows.
- release OpenMLS/WASM integration расшифровывает 100 последовательных v2 envelopes,
  после runtime reload читает anchored rows `40..90` из encrypted content cache без
  повторного движения receiver ratchet и сохраняет возможность отправить reply.

### BL-067 — Safe iOS PWA crypto re-enrollment

Статус: **implemented and full-CI verified; production iPhone acceptance pending**
(`WP-067`).

- Home Screen PWA с copied Safari cookie и отсутствующим local MLS vault предлагает
  отдельный password-confirmed enrollment вместо logout;
- новый login выдаёт отдельные device/session и cookie текущему PWA container, не
  отзывая здоровую Safari session;
- обычный device crypto watcher provision-ит identity/KeyPackages для нового ID;
- password очищается до network await, silent identity replacement не появился;
- origin storage persistence запрашивается best-effort без очистки IndexedDB.

### BL-066 — Instant cached conversation return

Статус: **implemented and real-browser verified locally** (`WP-066`, `21ec11f`).

- bounded LRU держит reactive windows 12 недавно открытых conversations только в RAM;
- A → B → A рисует hot window до network catch-up без пустого timeline;
- cold saved anchor рисуется из encrypted IndexedDB до server reconciliation;
- scroll anchor захватывается до debounce и flush-ится до смены conversation;
- late async results не перерисовывают новый active chat, tombstones обновляют cache;
- isolated two-origin browser acceptance: 45 сообщений за 47 ms, тот же anchor
  sequence `16` восстановлен за 625 ms без последующего drift или console errors.

### BL-044 — Per-conversation viewport restoration

Статус: **completed** (`WP-064`, `d1eb746`, physical Pixel acceptance documented).

- warm/cold push deep link targets exact authorized conversation/message;
- encrypted message-relative anchor stores sequence, offset and latest intent;
- throttled restore survives local/network pagination, prepend and viewport changes;
- incoming messages do not pull a history reader to bottom;
- visual viewport keeps composer reachable through keyboard resize;
- mobile/system-bar contract is tested; physical Pixel confirmed that the lower
  Android navigation surface remains Chrome/WebAPK-owned and cannot be recolored by
  standard manifest/meta/CSS APIs. Exact native control would require a TWA/APK wrapper,
  which remains outside PWA scope rather than an open viewport bug.

### BL-013A — Frontend text crypto, device identity и sealed runtime

Статус: **completed** (`WP-030`–`WP-035`, `WP-040`, `WP-045`, `WP-047`).

- async exact-version `protectText/unprotectText` без downgrade;
- pinned OpenMLS native/WASM provider и canonical device identity/KeyPackage proof;
- bounded private snapshot/restore без JS export;
- AES-256-GCM sealed state с non-extractable key и device/revision-bound AAD;
- atomic versioned IndexedDB vault и isolated Worker runtime;
- authenticated immutable identity registry и exact consumer KeyPackage validation;
- bounded one-time KeyPackage pool/claim/replenishment with concurrency constraints;
- corruption/version/no-fallback tests и отсутствие crypto primitives в Vue.

### BL-041A — Visual/PWA foundation

Статус: **completed and production-verified** (`WP-041`, `WP-043`, `WP-053`,
`WP-055`, `WP-059`, `WP-060`, `WP-108`).

- semantic visual/motion tokens and reduced-motion fallback;
- desktop split view, mobile master/detail, fixed header/composer и bounded timeline;
- compact chat rows, grouped bubbles, day separators, receipts, typing/presence и
  scroll-to-latest behavior;
- multiline composer, visual viewport/keyboard positioning, safe areas и gesture bar;
- standalone app-shell zoom policy сохраняет browser accessibility и отдельный
  bounded photo-viewer pinch zoom; timeline не получает horizontal scroll при reply;
- explicit manifest, Apple assets, versioned transparent `any`/solid `maskable` icons,
  reproducible SVG→PNG pipeline и Pixel splash/safe-zone regressions;
- automatic update activation/reload, transient/offline connection overlay;
- byte-accurate accessible group media upload progress.

### BL-063 — MLS-capable send roster consistency

Статус: **completed and deployed** (`WP-063`, production run `31591911253`).

Bootstrap и v2 message gate используют одну projection активных MLS-capable devices.
Legacy device без identity не блокирует READY direct conversation при наличии capable
leaf у каждого участника; новая identity требует rotation, а stale generation/epoch,
revoked sender и participant без capable device остаются fail-closed. Exact topology
закреплена unit и PostgreSQL regressions.

### BL-062 — Deploy-safe session и self-healing MLS runtime

Статус: **completed** (`WP-062`).

Existing browser devices переживают API/frontend recreation без password login,
нового device ID или generation storm. Только authoritative `401` очищает session,
transient API failure retry-ится, failed MLS mutation восстанавливает sealed checkpoint,
а deploy публикует frontend только после healthy API. Production-like два устройства
успешно отправляют после hard API restart.

### BL-054 — Self-healing local MLS checkpoint и явный device recovery

Статус: **completed** (`WP-054`, `01ef0ac`, production run `31549397629`).

- read-only inspection локального epoch/device roster через Rust/Worker port;
- exact recovery server checkpoint только при epoch+roster match;
- ordered catch-up последующих Commit/Welcome;
- fail-closed диагностика полной потери device-local MLS state;
- coordinator выбирается на generation без permanent primary device.

### BL-050 — Conversation-scoped direct/group protocol policy

Статус: **completed** (`WP-050`, `45709c3`, production run `31541538389`).

- direct принимает только MLS v2 с exact generation/epoch/roster binding;
- group временно принимает только явно non-E2EE v1 без client fallback;
- historical v1/v2 rows immutable и читаются своей exact version;
- historical exact retry идемпотентен, но не разрешает новый direct v1;
- multi-account/device/reload/revoke scenarios проверены.

### BL-038 — Native-feeling PWA shell и frontend Clean Architecture

Статус: **completed** (`WP-020`, `c9c7bcf`).

- routes `/login`, `/activate`, `/chat`, `/settings`, `/admin/users` и guards;
- desktop navigation rail + mobile bottom navigation с safe-area/touch targets;
- light/dark/system tokens, persisted non-secret preference и reduced-motion fallback;
- haptics port, bounded device label и safe URL-fragment invite consumption;
- app-scoped state без SSR singleton, runtime DTO parsers и без raw browser/API calls
  в components;
- Vitest, lint/typecheck/build и desktop browser smoke.

Physical mobile visual acceptance остаётся общим gate `BL-041`/`BL-033`, а не
незавершённой частью shell architecture.

### BL-039 — Admin account lifecycle и password recovery

Статус: **completed** (`WP-021`).

- bounded admin user list/search и deactivate/reactivate safety invariants;
- admin reset атомарно revokes target sessions/devices;
- purpose-bound hashed one-time reset secret с TTL/single-use/concurrency policy;
- fragment-only reset/invitation URL, пользователь сам задаёт Argon2id password;
- audit без secrets и negative authorization/CSRF/guessing tests;
- Alembic, repositories/use cases, Dishka wiring и pytest.

### BL-040 — User settings, devices и security center

Статус: **completed** (`WP-022`).

- profile и user-editable device display name;
- current/other sessions с bounded browser/OS/IP metadata;
- revoke one/all others, password change и security reset;
- theme/haptics/motion/notification/privacy preferences;
- credential hashes/private material не выводятся, metadata не является auth factor.

### BL-042 — Управление группой и составом участников

Статус: **completed** (`WP-046`, `8fb3720`).

- rename, add/remove/re-add и максимум 50 active members;
- role-aware responsive UI без ложного ownership transfer;
- atomic `conversation_updated`, local snapshot update и multi-device catch-up;
- negative authorization/concurrency/persistence/frontend tests;
- явная MLS Commit/Welcome boundary без фиктивной rotation.

### BL-009 — Receipts, unread state, typing и presence

Статус: **completed** (`WP-024`–`WP-027`).

- shared per-user read cursor, durable read/delivery receipts и server unread count;
- foreground-only mark-read до загруженной authoritative sequence;
- ephemeral server-expiring typing и best-effort multi-device WebSocket presence;
- reconnect deduplication и automated tests.

Physical multi-device release acceptance агрегируется в `BL-033` и не держит
реализованный foundation в активном backlog.

### BL-011 — Authenticated WebSocket notifications

Статус: **completed** (`WP-023`–`WP-026`).

- same-origin cookie handshake, active-session и exact Origin validation;
- explicit `hello`, `new_message`, `message_deleted`, `typing`, `presence`,
  `read_receipt`, `delivery_receipt` и `conversation_updated` frames;
- small routing hints; durable sync остаётся correctness path;
- heartbeat не продлевает auth session, periodic revalidation закрывает revoked/
  expired session без отдельного client-trusted revocation event;
- single-process registry без Redis и cursor catch-up после reconnect.

### BL-014 — E2EE conversations, membership changes и rotation

Статус: **completed crypto foundation** (`WP-047`, `91a6765`–`881f648`).

- sealed OpenMLS group state, multi-device fan-out и membership Commit;
- exact READY generation/epoch/sender-leaf binding;
- ordered Commit/Welcome catch-up и same-device remove/re-add;
- device revoke/logout routing, active roster send gate и rotation;
- checking/pending/blocked/ready UX без v2→v1 downgrade;
- two-origin/device exchange, reload decrypt, PostgreSQL integration и production rollout.

Group outgoing MLS сейчас выключен explicit policy; его возврат отслеживает `BL-051`.

### BL-016 — MediaStorage port и LocalMediaStorage

Статус: **completed** (`WP-056`, `5135a50`, production run `31551963185`).

- opaque generated storage keys и logical key в БД без client path;
- streaming save/open/delete/exists без unbounded RAM;
- traversal, missing-file, partial-write и ownership tests;
- default `/data/media`; S3 adapter не добавлен без external-storage requirement.

### BL-043A — Group photo/file/video experience

Статус: **completed and deployed** (`WP-056`–`WP-060`).

- intentional media/file pickers, arbitrary generic files и ordered batch до 10;
- adaptive photo gallery, in-app fullscreen swipe/keyboard viewer и inline video;
- credentialed Blob download без navigation из standalone PWA;
- byte-accurate aggregate/per-item upload progress;
- safe unsupported-codec download и unavailable/expired states;
- streaming server storage, opaque keys, membership authorization и cleanup.

Этот group v1 flow остаётся server-readable и никогда не маркируется E2EE. Direct
crypto, durable cache/draft и оставшийся interaction polish отслеживают `BL-017`,
`BL-024` и активный `BL-043`.

### BL-022 — IndexedDB encrypted local archive

Статус: **completed core** (`WP-042`, `WP-043`, `WP-033`/`WP-034`).

- encrypted snapshot для directory/conversations/read-delivery state/sync cursor;
- bounded encrypted latest/before message archive, 2,000 records per conversation;
- bounded timeline DOM/RAM и load-older без пропусков;
- non-extractable AES-256-GCM keys и plaintext только в rendering/processing RAM;
- cache-first paint, затем catch-up с persisted cursor;
- sealed versioned crypto provider state в отдельном atomic IndexedDB vault;
- non-blocking storage-unavailable/corrupt handling и automated reload tests.

Attachment metadata/media/drafts теперь принадлежат `BL-024`, а cross-release schema
compatibility — `BL-025`; они не делают завершённый text archive «частичным».

### BL-023 — Offline outbox и conflict recovery

Статус: **completed** (`WP-044`).

- bounded 250-entry encrypted queue с device-scoped idempotency key;
- `pending/sending/sent/failed`, backoff, manual retry и foreground/reconnect flush;
- authoritative receipt reconciliation и sync correctness для inactive conversations;
- crash-between-send-and-ack и duplicate retry tests;
- quota fail-closed UX без потери current composer input;
- stale previous-login device entries не переотправляются под новым device scope.

Background Sync и cross-tab ownership являются update/runtime hardening в `BL-025`.

### BL-026 — Push subscriptions и VAPID

Статус: **completed and deployed** (`WP-061`).

- permission после user gesture с installed iOS/iPadOS constraints;
- device-bound subscription CRUD;
- public VAPID config, private secret вне Git/image/logs;
- endpoint/key redaction и invalid subscription recovery.

### BL-027 — Privacy-safe push dispatcher

Статус: **completed and deployed** (`WP-061`).

- opaque version/event/conversation/message IDs или `sync_required` only;
- никакого plaintext preview, media keys или sensitive signaling;
- commit до best-effort bounded dispatch;
- permanent `404/410` cleanup; push failure не откатывает message;
- generic background notification, foreground suppression и scoped click navigation.

### BL-029 — Production Nginx, TLS и security headers

Статус: **completed** (`WP-019`, production workflow `31452613018`).

- HTTP→HTTPS, certificate automation и verified HSTS;
- WebSocket upgrade/timeouts, upload limits и exact trusted proxy chain;
- CSP, `X-Content-Type-Options`, `Referrer-Policy` и minimal backend disclosure;
- system Nginx routes loopback-only API/frontend; PostgreSQL не опубликован;
- migration-before-rollout, immutable GHCR images и соседние services сохранены.

### BL-FIX-054 — Branded shell, safe logout и automatic PWA lifecycle

Канонический фирменный знак заменил текстовую `Y`; desktop shell оставляет один
logo в navigation rail и не дублирует account footer. Current-device logout перенесён
в Settings, требует blocking confirm и не маскирует network failure под успешный
выход. Typed connection monitor показывает checking/connected/reconnecting/offline,
а PWA проверяет и применяет Service Worker update при старте, foreground и bounded
периодически. Full CI, desktop/mobile browser acceptance и production rollout
`12dac1a` подтверждены.

### BL-FIX-053 — Existing-account second-device MLS enrollment

Новый device без previous READY state создаёт idempotent roster-change announcement
без self-claim KeyPackage; первое доступное прежнее leaf становится фактическим
coordinator, durable/realtime events будят участников, а READY finalize доставляет
Welcome новому device без требования одновременного online. Единый lock order
`conversation → device → generation/packages/required` устраняет воспроизведённый
PostgreSQL deadlock. Full CI и production rollout `f69a191` подтверждены; API/frontend
healthy, свежие production-логи без `422/500`.

### BL-FIX-039 — Mobile shell and multi-client realtime correctness

Fixed bottom navigation reserves a safe-area-aware viewport slot, realtime indicator
reflects actual WebSocket lifecycle, conversation updates refresh authorized presence,
and multi-device disconnect preserves online state while another subscription exists.
TLS runbook also distinguishes origin health from client VPN fake-IP failures.

### BL-012 — E2EE protocol ADR и security review

[ADR-0001](adr/0001-e2ee-mls.md) принимает MLS 1.0/RFC 9420 для direct и group,
отдельный MLS client на каждый device и MTI X25519/AES-128-GCM/SHA-256/Ed25519
ciphersuite. Threat model разделяет client, recipient, Authentication Service,
Delivery Service, storage, XSS и supply-chain adversaries; честно фиксирует metadata
leakage и malicious-AS limitation. Описаны KeyPackage/Welcome, v1→v2 cutover/AAD,
multi-device enrollment, membership/epoch reconciliation, recovery/persistence и
fail-closed UX. OpenMLS core выбран только как gated Rust/WASM implementation path:
его experimental bindings не считаются production-ready без pinned build,
KAT/interop, browser/corruption, license/dependency и independent binding review.

### BL-010 — Delete-for-everyone и message tombstones

Sender и group owner/admin могут авторизованно удалить opaque message; direct peer,
ordinary group member, outsider и foreign conversation/message binding закрыты
negative tests. Первая операция scrubs ciphertext и атомарно создаёт durable
recipient-specific `message_deleted`, duplicate retry — no-op. Automatic configured
TTL использует тот же tombstone contract; production 365-day ciphertext и 730-day
tombstone windows переживают ordinary sync retention, а отдельный conversation
high-water не переиспользует sequence после
physical purge. Frontend strict parser, use case/composable и confirm UI применяют
manual/expired tombstones без decode `null` и без обещания remote erasure уже
просмотренных копий. Production Compose/deploy включает изолированный low-memory
cleanup process.

### BL-030 — Production images, GHCR и deployment workflow

Immutable `sha-<commit>` backend/frontend images строятся и публикуются в GHCR только GitHub Actions; VPS выполняет scoped pull, PostgreSQL wait, intentional Alembic migration и health-checked rollout. Production Compose имеет project-owned ingress/internal networks, отдельные loopback binds `127.0.0.1:18081`/`:18082`, не содержит Nginx service, использует pinned PostgreSQL image, non-root app images, resource limits и project-scoped volumes. Remote script требует server-only `.env` mode `0600`, использует temporary Docker auth, проверяет оба direct upstream и пытается вернуть previous image tag при failed healthcheck. Runbook фиксирует GitHub environment, secrets, first-run и rollback.

### BL-037 — Admin invitations и activation UI

Logged-out PWA имеет отдельную activation форму для one-time secret и нового password; credentials очищаются до/после network operation и не сохраняются. Admin-only transient panel runtime-validates bounded account list, создаёт invitation и показывает plaintext secret только до явного скрытия/закрытия/reload. Публичная регистрация не появилась, backend role/Origin/CSRF остаются authoritative.

### BL-021 — Conversations и messaging UI

Authenticated PWA показывает active-user directory, direct/group conversation list, server-sequence timeline и idempotent composer. Runtime parsers отделяют untrusted transport DTO, services инкапсулируют API, `useMessenger` координирует snapshot/cursor polling/reset, а небольшие Vue-компоненты отвечают только за interaction/rendering. Initial sync фиксирует baseline cursor до resource snapshot, исключая lost-event race. Temporary protocol v1 codec изолирован, явно помечен non-E2EE и не сохраняет локальный plaintext; secure milestone остаётся `BL-012`–`BL-014`.

### BL-020 — Frontend API/service foundation и auth UI

Typed same-origin API adapter централизует `credentials: include`, CSRF для state-changing requests, HTTP/network/invalid-response errors и runtime parsing untrusted JSON. Auth service и `useAuth` state machine реализуют session bootstrap, login/logout, revoked/offline/retry states; Vue shell не видит session credential, очищает password сразу после submit и разделяет transport/application/UI concerns. Critical-path Vitest, lint, typecheck, production build и clean Docker/HTTP smoke проходят.

### BL-008 — Cursor sync и offline catch-up

Per-user cursor streams и recipient event rows, atomic message+events, conversation/membership emission включая removed member, bounded `/api/v1/sync`, high-water/oldest-retained gap detection и idempotent retention cleanup. HTTP test восстанавливает conversation/message routing без WebSocket; PostgreSQL concurrency подтверждает cursor/event uniqueness.

### BL-007 — Idempotent message creation и ordering

Device-scoped client UUID, exact retry reuse, conflicting retry 409, conversation row-lock sequence allocation, database unique constraints и bounded ascending list-after API. PostgreSQL concurrency test подтверждает разные последовательные значения для одновременных sends; Alembic `0009` backfill сохраняет upgrade существующих rows.

### BL-006 — Versioned opaque message envelope

Отдельный Message domain/application/persistence vertical slice хранит только bounded opaque bytes, version и server/sender metadata. Messaging UoW проверяет active membership и owned active device; strict base64 HTTP не принимает sender claims и не эхоит content. Alembic `0008`, metadata/OpenAPI forbidden-field, HTTP и PostgreSQL tests фиксируют отсутствие plaintext/key contract. Это явно non-E2EE foundation.

### BL-005 — Conversation API и authorization

Отдельные create/list/get/add/remove/leave/change-role use cases, safe member DTO с bulk user lookup, отдельный Dishka provider и versioned FastAPI router. Active membership скрывает guessed/removed conversations одинаковым 404; owner/admin hierarchy, direct immutability, CSRF и PostgreSQL persistence покрыты pytest.

### BL-003E — Current account API и security reset

Safe current-account DTO/profile update, step-up password change с Argon2id update и revoke-others, explicit revoke-all security reset, CSRF/Origin/cookie cleanup, typed bounded audit events, Dishka wiring и unit/HTTP/PostgreSQL tests.

### BL-004 — Conversation domain и persistence

Direct/group aggregate и membership lifecycle реализованы отдельно от transport: domain invariants, узкие repository/UoW ports, SQLAlchemy adapters, Dishka binding и Alembic `0006`. Unordered direct pair защищена unique index под реальной PostgreSQL concurrency; schema не содержит message plaintext/key columns.

### BL-003D — Admin user management и activation HTTP API

Versioned admin list/invite/update/reissue API, public activation credential endpoint без registration, explicit used/revoked token lifecycle, atomic target-session revoke, Dishka wiring, bounded errors и negative authorization/Origin/CSRF/PostgreSQL concurrency tests.

### BL-ARCH-001 — Clean Architecture modularization

Application разложен по account/session/device capabilities, identity ports и SQLAlchemy adapters разделены по aggregate responsibility, Dishka composition root состоит из шести небольших providers и используется HTTP/CLI, import-linter фиксирует dependency rule, production graph проверяется тестом, async suite переведён на pytest-asyncio без ручного `asyncio.run()`.

### BL-003C — Active device/session management

Dishka composition root с явными APP/REQUEST scopes, user-scoped device/session use cases, list/current marker, rename, revoke одной и всех остальных sessions, bounded typed security events, versioned FastAPI endpoints, Origin/CSRF/ownership tests и PostgreSQL concurrency verification.

### BL-003B — Session HTTP transport

Versioned FastAPI login/session/logout, `Secure`/`HttpOnly`/`SameSite=Strict` `__Host-` cookie, exact Origin + double-submit CSRF, explicit CORS, safe client IP/trusted-proxy boundary и composition root.

### BL-003 — Opaque session core

Device-bound login/logout, 256-bit credentials with SHA-256 lookup hashes, idle/absolute expiry, throttled touch, atomic row-locked rotation, previous-token grace, replay revocation и PostgreSQL concurrency tests.

### BL-002 — User repositories и admin-controlled activation

Repository ports/adapters, one-time bootstrap первого администратора, admin-only invitation, одноразовый hashed activation secret, Argon2id password activation и concurrency/uniqueness tests.

### BL-001 — Persistence foundation

SQLAlchemy async + asyncpg, Alembic, отдельные domain/ORM модели `User`/`Device`, typed database settings, первая migration и PostgreSQL upgrade/downgrade verification.

### BL-000 — Repository bootstrap

FastAPI healthcheck, Nuxt PWA shell, lint/typecheck/tests/build, `uv`/npm lockfiles, Compose, Nginx local config, Makefile и GitHub Actions CI.
