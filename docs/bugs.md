# Bugs

Здесь фиксируются воспроизводимые дефекты, найденные во время разработки или проверки. Новые фичи и архитектурные идеи относятся в `backlog.md`, а не сюда.

## Active

### BUG-171 — Шапка чата раздвигала панель за край экрана на мобильном

Статус: **исправлено, развернуто** 2026-12-09 (`7b1d5f7`, workflow `48297402528`).
- Условия: телефон, открыт диалог, собеседник печатает (или у диалога длинное имя).
- Ожидаемо: шапка, сообщения и поле ввода в ширину экрана, длинный текст с «…».
- Фактически: вся панель становилась шире экрана, справа обрезались кнопка поиска,
  свои сообщения, крестик закреплённого сообщения и кнопка отправки.
- Причина: у `.message-panel` не была задана колонка сетки, неявная колонка `auto`
  растёт до самой широкой строки. Статус «Имя печатает…» не переносится (`nowrap`),
  поэтому шапка задавала ширину всей панели, а `overflow: hidden` обрезал лишнее.
  На мобильном `.messenger-shell` с `1fr` тоже допускал рост колонки.
- Исправление: `grid-template-columns: minmax(0, 1fr)` у `.message-panel` и у
  мобильного `.messenger-shell`; имя в шапке обрезается с «…». В личном чате
  статус — просто «печатает» (имя уже в заголовке); в группе «5 участников» вместо
  «5 участника».
- Проверка: в браузере на 375px шапка с длинным статусом была 458px, после
  исправления 375px; на 1280px и в `/rooms` без изменений. Тесты `mobile-layout`,
  `message-panel`.

### BUG-170 — Экраны выпадали из дизайн-системы

Статус: **исправлено в WP-161, развернуто** (`95233ef`).
- Предупреждение о ключах устройства показывало системные кнопки и на мобильном
  уходило за левый край экрана.
- Карточки настроек, вход, пустой список чатов и админка использовали символы
  (◉ ◈ ◎ ×) вместо иконок; заглушка «Выберите диалог» показывала букву вместо
  логотипа.
- Админка: не отображались аватары, «1 активных сеанс», английские даты
  приглашений, длинные имена и ссылки вылезали из карточки.
- Настройки на мобильном: кнопки в шапках карточек сжимали текст в узкую колонку,
  поле переименования устройства было ~50px шириной.
- `AppUpdatePrompt` использовал несуществующую CSS-переменную `--accent`; счётчик
  непрочитанных и «Удалить» в меню сообщения были малоконтрастны в тёмной теме.
- `/rooms` и `/call` не использовали общие кнопки и раскладки, на мобильном панель
  комнаты прокручивалась по горизонтали.

Исправление: общие классы кнопок/полей в `main.css`, `AppIcon` вместо символов,
`/rooms` в раскладке чатов, новый экран звонка. Проверено в браузере на 1280 и 375
px в обеих темах.

### BUG-169 — Микрофон собеседника в комнате не слышен, пока он не включит камеру

Статус: **исправлено в WP-161, развернуто** (`95233ef`); проверка на двух устройствах ожидается.
- Условия: звонок в комнате, у собеседника выключена камера.
- Ожидаемо: его микрофон слышен сразу.
- Фактически: тишина, пока собеседник не включит камеру.
- Причина: `BrowserRoomPeer` заранее согласует audio и video transceivers, поэтому
  удалённый поток всегда содержит video-трек — без кадров, пока камера выключена.
  Поток играл в `<video>` плитки; элемент с video-треком без кадров остаётся в
  `HAVE_NOTHING`, `play()` не завершается, и звук не идёт до первого кадра.
  Проверено в Chromium: тот же звук в `<audio>` играет сразу.
- Сопутствующее: разрешение на микрофон запрашивалось не из клика, а после
  допуска (iOS и WebView могут отказать); соединения ждали ответа на запрос.
- Исправление: peer отдаёт звук и видео отдельными потоками; звук играет в
  отдельном `<audio>` на участника, видео всегда muted, «Включить звук» сохранено.
  Клик «Войти» первым действием запрашивает разрешение и сразу освобождает
  устройства. Захват после допуска ждёт окончания этого запроса: второй
  `getUserMedia` не должен гоняться с первым (iOS Safari держит один захват на
  устройство). Соединения строятся не дожидаясь захвата. Отказ показывается на
  кнопке микрофона, нажатие повторяет захват.
- Проверка: тесты `room-calls`, `room-local-media`, `browser-room-peer`. Звук между
  двумя реальными устройствами ещё не проверен.

### BUG-168 — Находки pre-release ревью комнат звонков

Статус: **исправлено в WP-160 до релиза, развернуто** (`1302870`).
- Отказ сокета комнаты (`4401`/`4403`) закрывался до `accept`; браузер видел `1006`
  и переподключался бесконечно вместо «Нет доступа». Теперь отказ отправляется после
  `accept`, клиент считает `4401` и `4403` окончательными.
- Превью своей камеры/экрана не появлялось: треки добавлялись в тот же `MediaStream`
  из скрипта без события `addtrack`. Теперь на каждое изменение создаётся новый поток.
- Микрофон, разрешённый после выхода из звонка, оставался захваченным. Захваты,
  завершившиеся после `stop()`, сразу освобождаются.
- Отживший сокет при мигающей сети мог завершить звонок как `replaced` или потерять
  живое соединение. Колбэки привязаны к своему сокету, `online` не дублирует попытку.
- Сигнал от нового поколения участника терялся до перестройки соединения — теперь
  буферизуется. Одобрение/отзыв между проверкой доступа и подключением теперь
  применяется сразу после подключения. Кадры сокета ограничены 128 KiB до разбора
  JSON, бинарные и слишком вложенные кадры закрывают отправителя. Страница `/call`
  не открывает сокет после ухода с неё. Клиент переподключается, если сервер молчит
  дольше 25 s.

### BUG-167 — Production audit блокировал деплой WP-159

Статус: **исправлено в WP-159 (`4d8d989`), развернуто**.
Деплой `1c91f83` (workflow `47648804242`) остановился на `npm audit --audit-level=high`:
после прошлого релиза опубликованы уязвимости в `tar`, `ws`, `terser` и других
транзитивных пакетах (3 high, 1 critical). `npm audit fix` закрыл всё, кроме `tar`:
`@capacitor/cli` и `@mapbox/node-pre-gyp` требуют `tar@^7`, а исправление есть только
в 8.x. Добавлен `overrides.tar = ^8.1.3`: оба пакета используют только `tar.create`/
`tar.extract` основного экспорта, Node 24 удовлетворяет `engines >=22`. Чистая
установка, lint, typecheck, vitest и build проходят; audit — 0 high, 0 critical.

### BUG-166 — coturn отбрасывал часть relay-выделений у устройств с VPN

Статус: **исправлено в production 2026-12-06** (конфиг coturn, бэкап
`/opt/yv-chat-coturn/turnserver.conf.bak-20261206-114501`), пример в
`deploy/coturn/turnserver.conf.example` обновлён.
Браузер создаёт отдельное TURN-выделение на каждую пару «сетевой интерфейс × TURN URL».
У компьютера с VPN в режиме TUN (интерфейс `198.18.0.1`) и Wi-Fi при трёх TURN URL это
шесть выделений, а `user-quota=4` отбрасывала два — возможно, именно рабочий путь.
Квота поднята до 16; общий предел по-прежнему ограничен `total-quota=64` и диапазоном
relay-портов. После перезапуска `verify.sh` проходит.

### BUG-163 — Звонок «соединён», но звука нет

Статус: **исправлено в WP-159 (`4d8d989`), развернуто; проверка на физических устройствах ожидается**.
Элемент воспроизведения звука собеседника создавался только после микрофона,
загрузки ICE-конфига и проверки MLS, то есть далеко от нажатия «Позвонить»/«Принять».
Мобильные браузеры и WebView к этому моменту уже не считают действие пользовательским
и блокируют `play()`. Подсказку «Нажмите на экран, чтобы включить звук» затирало
состояние «соединено» (`notice: null`), поэтому пользователь видел соединённый звонок
в полной тишине. Не было и признака, что пакеты звука вообще не идут.

### BUG-164 — Гудки у звонящего на телефоне тихие

Статус: **исправлено в WP-159 (`4d8d989`), развернуто; проверка на физических устройствах ожидается**.
Нативный адаптер переводил Android в `MODE_IN_COMMUNICATION` (разговорный динамик) уже
при подготовке исходящего звонка, поэтому гудки во время вызова шли в тихий
разговорный динамик. Синтез гудков также был тихим и с щелчками.

### BUG-165 — На мобильном открывался не тот чат

Статус: **исправлено в WP-159 (`4d8d989`), развернуто; проверка на физических устройствах ожидается**.
Причина не в CSS-hover. При холодном старте без чата в URL снимок из кэша делал
активным первый чат и подсвечивал его (`.conversation-row.active`), а список уже был
доступен для касаний, пока `messenger.load()` шёл в фоне. Касание другого чата меняло
URL и переключало мобильную панель, но выбор применялся только после полной загрузки:
панель показывала подсвеченный чат A вместо нажатого B, и отправка ушла бы в A.
Исправление: нажатый чат открывается сразу после гидратации, до этого показывается
«Открываем диалог…», подсветка следует за нажатым чатом, а на одноколоночном мобильном
макете постоянная подсветка активного чата убрана.

### BUG-157 — Ответ из уведомления о звонке получал оффер с опозданием

Статус: **исправлено в WP-154 (`d69fa57`), развернуто; проверка на физических устройствах ожидается**.
`ChatWorkspace` запускал realtime только после `messenger.load()`: MLS reconcile всех
личных чатов, история и poll. При холодном старте из уведомления оффер приходил через
десятки секунд при серверном ringing 60 s. Отдельно ранний оффер мог прийти до
готовности `DeviceCryptoSession`, и проверка подписи падала с «Не удалось подтвердить
устройство звонящего».

### BUG-158 — Конфликт состояния звонка разрывал весь WebSocket

Статус: **исправлено в WP-154 (`d69fa57`), развернуто; проверка на физических устройствах ожидается**.
Любой `CallStateConflictError` (ответ на истёкший звонок, оффер при активном звонке,
лишний ICE-кандидат) закрывал сокет кодом 4403 без сообщения клиенту. Вызываемый,
ответивший после истечения 60 s, 30 s висел на «Соединяем…», затем получал ошибку.

### BUG-159 — Незавершённый звонок блокировал новые звонки до 8 часов

Статус: **исправлено в WP-154 (`d69fa57`), развернуто; проверка на физических устройствах ожидается**.
Если `call_ended` не доходил (сокет закрыт, `sendCallSignal` вернул false без повтора)
или приложение убивали, сервер держал отвеченный звонок `active_timeout` 8 h, а
звонящий — 60 s. Новый оффер в этом чате получал конфликт (BUG-158), звонящий минуту
слышал гудки.

### BUG-160 — Ошибка одного ICE-кандидата завершала звонок

Статус: **исправлено в WP-154 (`d69fa57`), развернуто; проверка на физических устройствах ожидается**.
`calls.apply(frame).catch(() => calls.hangup())`: отклонённый `addIceCandidate`
(безобидный во многих браузерах) завершал весь звонок.

### BUG-161 — Неизвестный тип realtime-кадра закрывал сокет клиента

Статус: **исправлено в WP-154 (`d69fa57`), развернуто; проверка на физических устройствах ожидается**.
Парсер закрывал WebSocket на любом неизвестном `type`, поэтому любое расширение
протокола ломало уже открытые старые клиенты.

### BUG-162 — Аудиозвонок показывал «Устанавливаем защищённое видео…»

Статус: **исправлено в WP-154 (`d69fa57`), развернуто; проверка на физических устройствах ожидается**.
Placeholder remote video выводил этот текст в фазе `connecting` для любого звонка,
хотя камеру никто не включал.

### BUG-152 — Координатор откалывался от группы после вытеснения pending generation

Статус: **исправлено в WP-153 (`267cac7`), развернуто; проверка на физических устройствах ожидается**.
Воспроизведение: устройство A резервирует generation и вызывает
`updateMembersAndMerge` (Commit сразу merge-ится локально). До `finalize` состав
устройств меняется, сервер вытесняет generation, и следующую строит B. Finalize A
получает 404, A не может применить Commit B и не расшифровывает ни одного нового
сообщения: группа A осталась в чужой эпохе. Reconcile при этом бесконечно падает с
`conflict`, чат на этом устройстве недоступен до перелогина.
Исправление: Commit стадируется (`stageMembersUpdate`/`stageInitialMembers`),
`confirmPendingCommit` только после успешного finalize, `discardPendingCommit`
при вытеснении. Старый checkpoint с уже merge-нутым Commit даёт явный
`local-state-lost`. Восстановление уже отколовшихся устройств требует перелогина.

### BUG-153 — Окно расшифровки не по порядку было 5 сообщений на отправителя

Статус: **исправлено в WP-153 (`267cac7`), развернуто; проверка на физических устройствах ожидается**.
Воспроизведение: Алиса отправляет 10 сообщений, Боб сначала расшифровывает
десятое; сообщения 1–5 навсегда дают `message-key-unavailable`, 6–9 читаются.
OpenMLS по умолчанию использует `out_of_order_tolerance = 5`, provider его не
настраивал. Не по порядку расшифровывают: последняя страница истории при >100
новых сообщениях, переход к сообщению, параллельные загрузки и QR history relay,
который шифруется тем же sender ratchet, что и обычные сообщения. Итог: одно
устройство читает сообщение, другое показывает «не удалось расшифровать», а
перенос истории по QR застревает.
Исправление: расширенная `SenderRatchetConfiguration` для новых и существующих
групп (`set_configuration`), сериализованная расшифровка чата по возрастанию
sequence и заполнение разрыва перед последней страницей.

### BUG-154 — Pending generation с офлайн-координатором блокировала чат

Статус: **исправлено в WP-153 (`267cac7`), развернуто; проверка на физических устройствах ожидается**.
Если координатор зарезервировал generation и ушёл в офлайн, сервер не принимает
сообщения (gate требует READY), а `begin` возвращает ту же pending generation всем
остальным. Чат показывает «Шифрование обновляется», QR enrollment исчерпывает
40 попыток. Исправление: подтверждённый лист перехватывает pending generation через
настраиваемый интервал (`CONVERSATION_CRYPTO_PENDING_TAKEOVER_SECONDS`, 120 s),
вытесненный координатор получает `conversation_updated`.

### BUG-155 — Сообщение под устаревшую generation навсегда оставалось failed

Статус: **исправлено в WP-153 (`267cac7`), развернуто; проверка на физических устройствах ожидается**.
Outbox шифрует текст под закэшированную READY generation. После ротации сервер
отвечает 409 «conversation encryption is not ready», outbox помечает запись
`failed`, а «Повторить» отправляет тот же шифротекст и снова получает 409.
`poll()` при этом выгружал outbox до обработки `conversation_updated`.
Исправление: перешифрование того же `localPlaintext` с тем же `clientMessageId`
после готовности generation, ожидание с backoff, обработка sync до flush.

### BUG-156 — Retention drain перечитывал всю историю перед каждой сменой эпохи

Статус: **исправлено в WP-153 (`267cac7`), развернуто; проверка на физических устройствах ожидается**.
`cacheRetainedBeforeEpochAdvance` начинал с sequence 0 и переписывал архив перед
каждым Commit, уже внутри окна pending generation. На длинном чате это десятки
запросов и тысячи обращений к Worker, что растягивает окно для BUG-152/BUG-154 и
упирается в Nginx 429. Исправление: сохранённый курсор непрерывно обработанной
последовательности и пропуск уже расшифрованных записей.

### BUG-151 — Свежий Welcome отклонялся из-за старого листа в дереве MLS

Статус: **воспроизведено на release WASM v9, исправление v10 проверено локально**.
Через 85 дней добавить новое устройство свежим KeyPackage к диалогу, где другой
участник ещё хранит исходный лист. v9 отклоняет Welcome с этим деревом. v10
проверяет подпись, дерево и точную группу, принимает Welcome и расшифровывает
новое сообщение. Проверка срока исходящих Add сохраняется. В production
диалог `2939e5eb` в generation 81 имел свежий Welcome без ACK. Причина отказа
конкретного браузера остаётся непроверенной.

### BUG-150 — Незавершившее подключение устройство удерживало MLS generation

Статус: **подтверждено по production metadata, исправление проверено локально**.
В диалоге `2939e5eb` generation 77 осталась pending. Её координатор был
получателем Welcome в generation 74 без ACK, поэтому не мог подготовить
следующий Commit. Подтверждённое устройство теперь может заменить такую
резервацию с новым пакетом. Клиент догоняет предыдущий READY Welcome даже
при заблокированном новом составе. В составе учитывается срок сессии, поэтому
истёкшие сессии не удерживают регистрацию в списке. Состояние офлайн само
по себе не влияет на пригодность.

### BUG-149 — Изоляция архива скрыла читаемую историю после обновления v9

Статус: **подтверждено на production, безопасное восстановление проверено локально**.
Старые записи остались под ключом аккаунта и перестали загружаться. Клиент
восстанавливает их в архив текущего устройства только после успешной проверки
и расшифровки самим MLS текущего устройства. Старое сохранённое тело не
импортируется. После прихода ключей видимый диалог заново расшифровывается,
и видимое доступное сообщение снова участвует в обычном read receipt.

### BUG-148 — Инвентарь MLS учитывает просроченные пакеты для подключения

Статус: **подтверждено на production, исправление проверено локально**.
Пакет с истёкшим сроком может оставаться неприсвоенным. Инвентарь считает его
доступным, поэтому устройство не пополняет пул, а сервер может зарезервировать
такой пакет для подключения. OpenMLS правильно отклоняет его у получателя.
В production обнаружено 96 из 175 невыданных пакетов старше 83 дней у
неотозванных устройств. Инвентарь и выдача свежих пакетов используют
одинаковую границу 83 дня. Клиент отдельно проверяет подписанный срок.
Уже выданные пакеты остаются привязаны к исходным операциям.

### BUG-147 — Новый вход мог открыть локальный архив предыдущего устройства

Статус: **развернуто, проверка на физических устройствах ожидается**.
В одном браузере старый сеанс кэширует расшифрованное личное сообщение, затем
выходит и входит под тем же аккаунтом. Сервер создаёт новое устройство, но ключ
архива и позиция sync раньше выбирались по одному user ID. Старый локальный
текст показывался даже без ключей MLS у нового устройства.
Архив, снимок синхронизации и перенос истории теперь используют пару user/device.
Старые записи без привязки к устройству сохранены, но больше не загружаются
автоматически. Регрессия проверяет один IndexedDB origin, два устройства, старый
архив и отказ использовать его cursor на новом входе.

### BUG-146 — Истёкший начальный MLS KeyPackage блокирует восстановление устройства

Статус: **v9 развернут, проверка на физических устройствах ожидается**.
Воспроизведение: создать и запечатать состояние устройства через OpenMLS v8,
затем восстановить тот же snapshot с часами браузера на 83 и 85 дней вперёд.
До истечения срока snapshot открывается. После истечения OpenMLS отклоняет
начальный KeyPackage, а восстановление сообщает `private state snapshot is corrupt`.
Worker передаёт общий `operation-failed`, который UI показывает как
«Криптомодуль этого устройства не готов». Ошибка воспроизведена на тестовом
устройстве. Причина на конкретных Android и macOS PWA не подтверждена.
Восстановление v9 допускает истёкший начальный пакет только внутри уже запечатанного
состояния после проверок подписи и привязки. Сверяется точный хеш регистрации.
Проверки срока действия пакетов для добавления устройств сохраняются. Регрессия
открывает сохранённое состояние v8 через 85 дней и расшифровывает сообщение;
тот же пакет всё ещё отклоняется при проверке для подключения.

### BUG-145 — Frontend audit блокирует production rollout

Статус: **исправлено в WP-150 и развернуто с WP-151**.
Ручной deploy `42377635170` на `4aaf2f1` 7 ноября 2026 прошёл `make ci` и
остановился на `npm audit --audit-level=high` (13 high, 7 critical).
Сборка образов и rollout были пропущены. Воспроизведение: запустить ту же
команду аудита с lockfile из `4aaf2f1`. Обновлённый lockfile проходит тот же
порог с 0 high и 0 critical.

### BUG-143 — Внешняя ссылка Android PWA остаётся во встроенной вкладке

Статус: **confirmed platform limitation; action-menu mitigation implemented locally in WP-149**.
Воспроизведение: открыть внешнюю HTTP(S) ссылку из сообщения в установленной Android
PWA, затем выбрать переход в браузер. По сообщению пользователя встроенная Custom Tab
остаётся поверх чата, возврат требует перезапуска PWA (screenshot 2026-09-19).
Стандартный `_blank` в Android PWA использует browser-owned Custom Tab; приложение
не управляет её close/Back UI. Chromium также перехватывает intent к собственному
browser package (`ExternalNavigationHandler.isNavigationToSelf`), поэтому такой
обход не внедряется как исправление. Универсального mobile PWA API для force external
launch нет: https://web.dev/learn/pwa/windows#force_a_browsers_navigation.
Полное устранение требует browser/OS исправления либо native external-open boundary;
это нельзя подтвердить mock tests. Добавлено меню copy/share/open/cancel
перед переходом как PWA mitigation, без обещания принудительного browser launch.

### BUG-144 — Прочитанные сообщения оставляют системные Web Push уведомления

Статус: **fixed locally in WP-149; physical notification-tray acceptance pending**.
Воспроизведение: получить несколько уведомлений в фоне, открыть чат и просмотреть
сообщения. Read receipts/unread обновляются, но notifications остаются в системной ленте.
Причина: отсутствовала связь confirmed read cursor с registration.getNotifications().
Исправление: exact message metadata <= confirmed cursor закрывает только соответствующий
item; startup/read sync повторяют reconciliation, ошибки cleanup не откатывают receipt.
Unread, другие чаты, calls и неизвестные metadata не удаляются. Click уже вызывал
notification.close() до navigation; добавлены проверки live, discarded и fallback routes.

### BUG-142 — Затемнение и кнопки постоянно перекрывают входящее видео

Статус: **fixed locally in WP-148; production and physical acceptance pending**.
Воспроизведение: открыть fullscreen звонок с remote video/демонстрацией и не двигать
мышь. Верхний/нижний scrim и controls остаются поверх изображения постоянно, затемняя
текст и детали экрана (screenshot пользователя от 2026-09-13).
Ожидается: после короткой паузы показывать чистое видео; mouse/touch/keyboard
возвращают управление. Входящий/ошибки/reconnect/открытое меню не прячутся.

### BUG-139 — ICE и повторные snapshot ломают установку звонка

Статус: **fixed locally in WP-147; physical network acceptance pending**.
Воспроизведение: задержать async offer verification и сразу доставить ICE; повторить
call_offer после accept либо отправить connected внутри setRemoteDescription answer.
Ранее ранний ICE терялся из-за ещё не установленного callId, snapshot выполнял cleanup,
а быстрый connected видел identityVerified=false. Отдельно поздний getUserMedia/signing
после hangup мог восстановить отменённый call и затронуть следующую попытку.
Исправление: serialized incoming signaling, idempotent snapshot, verified state перед
SDP application, lifecycle guards и игнорирование событий старого peer; ICE cap 64.
Mock regressions воспроизводят эти причины. Они не доказывают устранение всех возможных
сетевых причин симптома пользователя; реальные две сети/устройства требуют acceptance.

### BUG-140 — Демонстрация захватывает лишние кадры и проигрывает скрытое видео

Статус: **fixed locally in WP-147; macOS CPU measurement pending**.
Воспроизведение: показать большой monitor с открытым call UI. Capture допускал
2560×1440 / 30 fps при sender ceiling 15 fps; скрытый remote video оставался
подключённым, а audio element получал stream с video track.
Исправление: capture ceiling 1920×1080 / 15 fps, отсоединение скрытого video sink
и отдельный audio-only playback stream; remote receive и audio call сохраняются.
Тесты проверяют caps, detach/remount/restore и непрерывность audio. Скриншот пользователя
показывает нагрузку, но не является сравнительным измерением после исправления.

### BUG-141 — Системный запрет демонстрации выглядит как простая отмена

Статус: **recovery guidance and retry verified locally in WP-147; OS acceptance pending**.
Воспроизведение: запретить browser/PWA запись экрана в macOS, нажать «Показать экран».
Ранее NotAllowedError показывал только «Демонстрация экрана не начата», без пути
восстановления системного доступа. Новый текст объясняет повторное нажатие и
System Settings → Privacy & Security → Screen & System Audio Recording.
Каждый повторный click вызывает getDisplayMedia в user activation; проверены denial
→ success и NotReadableError. Сайт не может сбросить постоянный OS запрет или
принудительно повторить системный prompt; браузер может потребовать перезапуск.

### BUG-137 — Back preview захватывает открываемый чат вместо списка

Статус: **fixed and production deployed; physical gesture acceptance pending**
(`WP-146`, `6afafd4`, workflow `33964442194`; CI `33964442195`).
Воспроизведение: mobile `/chat` → tap conversation → system edge Back.
До `navigateTo` workspace устанавливает conversation pane и ждёт загрузку history;
history entry списка уже показывает чат. Скриншот пользователя показывает дубликат.
Исправление: history commit выполняется до смены pane. Browser Back/Forward
проверены локально; точная OS animation требует устройства.

### BUG-138 — Read привязан к загрузке tail, sender показывает только delivery

Статус: **fixed and production deployed** (`WP-146`, `6afafd4`, workflow
`33964442194`; CI `33964442195`).
Воспроизведение: оставить timeline прокрученным вверх либо открыть Settings и получить
новое сообщение. Load/poll отправляет последний загруженный sequence при visible document,
без проверки focus, pane и viewport. Частичный read безусловно обнуляет unread count.
Отдельно sender bubble вообще не использует read receipts — только delivery aggregates.

Исправление: viewport observer подтверждает
только visible available sequence, а sender использует persisted participant read cursor.
Browser подтвердил offscreen/read-on-scroll и read label после reload; focus/background
проверены component tests, physical OS gesture/focus остаётся acceptance gate.

### BUG-136 — Открытие уведомления отклоняет уже полученный входящий звонок

- Статус: `fixed and production deployed` (`WP-145`, `37fb89f`, workflow
  `33907283441`; CI `33907283494`).
- Severity: `high call reliability`.
- Reproduction: оставить PWA на `/chat` в background, получить `call_offer` и Web
  Push, затем нажать уведомление.
- Фактическое поведение: service worker сначала выполнял
  `WindowClient.navigate()`, document teardown размонтировал `ChatWorkspace`, а
  `calls.dispose()` для phase `incoming` отправлял `call_rejected`; после reload
  server call snapshot уже был пуст.
- Ожидаемое поведение: живой client фокусируется и выполняет in-app route navigation,
  сохраняя pending offer/candidates и возможность ответить; hard navigation нужна
  только для выгруженного client.
- Исправление: service worker сначала отправляет validated route через одноразовый
  `MessageChannel`; Nuxt handler запускает `navigateTo` и отвечает opaque ACK.
  Отсутствие ACK в течение двух секунд включает прежний exact-URL fallback.
- Проверка: live/no-ack/discarded worker tests, page ACK validation, полный frontend
  suite `457/457`, lint, typecheck, production build, backend call/realtime
  `17/17`, healthy Docker stack, Browser smoke без console errors и оба production
  origin с новым service worker вернули frontend/health HTTP `200`.

### BUG-135 — Local Compose rebuild оставляет Nginx со старым адресом API

- Статус: `open`, обнаружен во время Docker smoke `WP-144`.
- Severity: `development/deployment reliability`.
- Reproduction: при уже запущенном локальном stack выполнить
  `docker compose up -d --build --wait`; Compose пересоздаёт `api`, но оставляет
  `nginx` running.
- Фактическое поведение: Nginx продолжает обращаться к прежнему container IP и
  возвращает `502`, хотя новый API container healthy; `docker compose restart nginx`
  восстанавливает proxy и `/api/v1/health` возвращает `200`.
- Ожидаемое поведение: rebuild/up восстанавливает работоспособный ingress без ручного
  перезапуска Nginx.

### BUG-134 — Direct-фото заново показывают loaders после перезапуска приложения

- Статус: `fixed and production deployed` (`WP-144`, `03f946d`, workflow
  `33763879833`; CI `33763879822`).
- Severity: `high mobile media performance/usability`.
- Reproduction: открыть серию фотографий в личном MLS-чате, закрыть приложение и
  снова открыть тот же timeline.
- Фактическое поведение: original direct ciphertext уже находится в device cache, но
  thumbnail жил только в hot RAM; новый application instance для каждой фотографии
  снова выполнял OPFS/IndexedDB read, AES attachment decrypt и PNG generation через
  очередь максимум из двух jobs, поэтому loaders висели последовательно.
- Ожидаемое поведение: после первого успешного показа маленький thumbnail хранится
  только как device-key encrypted cache variant и на reload читается без original
  decrypt/decode или server request.
- Исправление: direct и group используют один зашифрованный `timeline-preview-v1`
  variant; direct original cache по-прежнему содержит server ciphertext, plaintext
  preview на диск не записывается.
- Проверка: regression до исправления видел `0` preview-cache reads; после исправления
  single reload и серия из 50 direct-фото проходят из encrypted preview cache без
  дополнительных gateway/decrypt/thumbnail calls.

### BUG-133 — Production gate блокировали уязвимые транзитивные frontend-зависимости

- Статус: `fixed and production deployed` (`WP-143`, `67abecb`, workflow
  `33751357406`; CI `33751357577`).
- Severity: `high release/security gate`.
- Reproduction: запустить `npm audit --audit-level=high` с lockfile из commit
  `bf2c720`; audit отклоняет `fast-uri 3.1.5` и дополнительно сообщает advisory для
  `@xmldom/xmldom 0.9.11`.
- Причина: новые GitHub advisories появились после предыдущего production rollout,
  а транзитивные версии оставались закреплены в воспроизводимом lockfile через
  `workbox-build -> ajv` и `@capacitor/cli -> plist`.
- Исправление: package lock минимально обновлён до `fast-uri 3.1.7` и
  `@xmldom/xmldom 0.9.12` без изменения прямых dependencies или application code.
- Проверка: чистый `npm ci`, audit с `0 vulnerabilities`, `454` frontend tests,
  lint, typecheck и production/PWA build прошли.

### BUG-132 — Серии фото перегружают timeline, viewer и Android media picker

- Статус: `fixed and production deployed` (`WP-143`, `67abecb`, workflow
  `33751357406`; CI `33751357577`).
- Severity: `high mobile media usability/performance`.
- Reproduction: открыть чат с несколькими сообщениями суммарно около 50 фото,
  перезапустить приложение, открыть изображение, pinch-ить не от центра и нажать
  close/системный Back; отдельно выбрать composer action «Фото или видео» на Android.
- Фактическое поведение: timeline создаёт full-resolution Blob URL для каждой
  появившейся рядом карточки и после remount снова проходит original load/decode;
  pinch меняет scale вокруг fixed center; transformed image может перекрыть close;
  history Back не знает о viewer; `accept` с audio отправляет Android в общий chooser.
- Ожидаемое поведение: timeline использует bounded encrypted local thumbnails и
  ограниченную decode concurrency; viewer zoom следует centroid и всегда закрывается;
  media action открывает системный photo/video picker.
- Причина: preview/full media не разделены, gesture model хранит только distance,
  controls не имеют гарантированного stacking layer, viewer не создаёт history entry,
  а media input смешивает photo/video с audio.
- Проверка: `454` frontend tests, lint, typecheck, production build, Compose config,
  healthy Docker stack и Browser acceptance на desktop/mobile `390×844`; picker
  exact, horizontal overflow `0`, console errors отсутствуют.

### BUG-131 — Аудиокарточка рассинхронизирована с player, bar исчезает вне чата

- Статус: `fixed and production deployed` (`WP-142`, `35ae4af`, workflow
  `33444841533`; CI `33444841531`).
- Severity: `high media usability`.
- Reproduction: запустить WAV из timeline, сравнить icon карточки и compact bar,
  нажать карточку повторно, затем перейти из `/chat` в `/settings`; отдельно tap-нуть
  player control на mobile/coarse pointer.
- Фактическое поведение: карточка всегда показывает треугольник и текст «слушать»;
  toggle опирается на отложенный Vue flag вместо фактического media element; player
  смонтирован внутри chat page и полностью исчезает на другой app page; безусловные
  `:hover` правила могут оставаться активными после touch tap.
- Ожидаемое поведение: exact active card, compact и fullscreen controls используют
  один playback projection; pause/resume сохраняет позицию; app-level compact bar
  остаётся над authenticated route; hover применяется только к mouse/fine pointer.
- Docker Browser evidence: при активном WAV compact button имел `Пауза`, message
  button продолжал иметь `Слушать QA long tone.wav`; после `/settings` DOM содержал
  `0` player и `0` audio elements.
- Причина: `ConversationAudioPlayer` был локальным child `ChatWorkspace`, а
  `MessageAttachments` не получал playback projection; hover применялся без проверки
  pointer capability.
- Исправление: player поднят в persistent app layout через typed controller; media
  events публикуют active track/phase/playing, exact cards получают projection, а
  toggle читает `HTMLAudioElement.paused/ended`. Source текущей композиции не
  заменяется при навигации к списку, другому чату или app page.
- Проверка: `450` frontend tests, lint, typecheck, production build и реальный Docker
  Browser desktop/mobile smoke; card/bar/fullscreen состояния совпадают, currentTime
  сохраняется, player остаётся в Settings, ошибок console нет.

### BUG-130 — Одновременный screen share создавал рекурсивный «зеркальный коридор»

- Статус: `fixed and production deployed` (`WP-140`, `e2246c7`, workflow
  `33337315506`).
- Severity: `high call usability`.
- Reproduction: начать демонстрацию всего экрана у обоих участников 1:1 звонка,
  оставив fullscreen call surface видимым на захватываемых мониторах.
- Фактическое поведение: local screen preview захватывал сам себя, а remote screen
  каждого участника содержал video другого, поэтому кадры рекурсивно усиливались.
- Ожидаемое поведение: call surface не рисует screen-derived video, пока передаёт
  собственный screen track, и не предлагает текущую вкладку как capture source там,
  где browser поддерживает соответствующую preference.
- Исправление: picker получает `selfBrowserSurface=exclude` и отключённое source
  switching; после выбора source remote video остаётся подключённым, но скрывается до
  остановки share, local screen preview не создаётся, UI показывает guard message.
- Проверка: component test подтверждает suppressed remote/local video; WebRTC test
  проверяет picker preferences, отсутствие local screen preview и camera restore.

### BUG-129 — Повторный клик по reply не возвращал к исходному сообщению

- Статус: `fixed and production deployed` (`WP-139`, `b536c77`, workflow
  `33281342997`).
- Severity: `medium navigation reliability`.
- Reproduction: нажать reply preview, затем прокрутить timeline и нажать тот же reply
  повторно.
- Фактическое поведение: первый клик записывал target `messageId` в route query;
  повторный `replace` тем же query не менял computed prop, поэтому viewport watcher
  не запускался повторно.
- Ожидаемое поведение: каждый клик загружает target window при необходимости,
  центрирует exact row и повторяет highlight независимо от текущего URL.
- Исправление: общий `revealMessage()` сначала выполняет существующий bounded
  target-window callback, затем при каждом вызове императивно центрирует и повторно
  подсвечивает exact row; route query остаётся deep-link state, а не event trigger.
- Проверка: два последовательных клика по одному image reply дважды вызывают loader и
  дважды меняют viewport position; target остаётся highlighted.

### BUG-128 — Full-resolution preview и timeline patch вызывали лаги при наборе текста

- Статус: `fixed and production deployed` (`WP-139`, `b536c77`, workflow
  `33281342997`).
- Severity: `high composer performance`.
- Reproduction: прикрепить большое фото в длинном чате и продолжить быстро печатать.
- Фактическое поведение: composer держал original image blob в 48×48 DOM preview;
  декодированная full-resolution bitmap продолжала занимать memory/GPU resources во
  время набора текста, хотя UI показывал только маленький квадрат.
- Ожидаемое поведение: original File остаётся только upload source, UI использует
  bounded thumbnail с сохранёнными отдельно original pixel dimensions.
- Исправление: app-scoped browser adapter создаёт PNG maximum edge 160 px, закрывает
  decode bitmap и отдаёт original dimensions отдельно; composer никогда не создаёт
  object URL из original image File. Reply использует lazy 96 px вариант того же
  adapter и compact 40×40 surface.
- Проверка: original 4032×3024 File остаётся exact upload body, DOM получает отдельный
  thumbnail blob; adapter bounds/release и lazy reply URL revoke покрыты тестами.

### BUG-127 — В контекстном меню изображения нельзя было скопировать или скачать фото

- Статус: `fixed and production deployed` (`WP-138`, `381a397`, rollout
  `b536c77`, workflow `33281342997`).
- Severity: `medium media UX`.
- Reproduction: открыть загруженное фото в timeline и нажать по нему правой кнопкой
  мыши на macOS либо сделать long-press на touch-устройстве.
- Фактическое поведение: приложение перехватывает browser context menu общим меню
  сообщения, но показывает только reply/reaction/text/pin/delete actions. Системный
  browser пункт для внутреннего `blob:` URL не создаёт пригодное изображение в
  clipboard, а download action для карточки отсутствует.
- Ожидаемое поведение: меню знает exact image attachment и позволяет скопировать его
  как совместимое clipboard image либо скачать под исходным display name, не обходя
  authorization, TTL, local cache и direct attachment decryption boundaries.
- Исправление: `data-attachment-id` выбранной карточки входит в transient context-menu
  state; UI вызывает существующий authorized `loadAttachment`, browser clipboard port
  принимает pending blob и локально создаёт PNG representation, а download отзывает
  временный object URL после запуска.
- Проверка: exact multi-image context regression, clipboard success/failure,
  filename/download/revoke regression и browser adapter tests; полный frontend suite
  `436 passed`, lint, typecheck и production build зелёные.

### BUG-126 — Empty target не запускал вторую половину QR history union

- Статус: `fixed and production deployed` (`WP-136`, `365e4dd`, workflow
  `33020753561`).
- Severity: `critical multi-device history reliability`.
- Production evidence: pairing `dcb673d2…` и `2fc43658…` сохранили по `11` chunks
  только из Android в Firefox, `0` chunks в обратную сторону и `0 ACK` для пяти
  direct conversations. Firefox identity/KeyPackages/Welcome ACK присутствуют.
- Причина: обе стороны одновременно выполняют target roster reconciliation, local
  exact-generation barrier перед relay отсутствует, а persisted runner зависит от
  one-shot lifecycle continuation.
- Ожидаемое поведение: один peer enroll-ит target, затем оба подтверждают собственную
  local generation и обмениваются data/completion chunks; пустой архив является
  нормальным участником и отправляет completion marker для каждого ready direct.
- Исправление: trusted/display side — единственный roster preparer; candidate
  reconciles exact server generation через обязательный local barrier, а persisted
  runner запускается независимо от best-effort roster refresh.
- Проверка: Docker stress `20 direct / 2 group / 1 000 records`; настоящий
  three-origin Browser QR перенёс `100/100` MLS messages на пустой target, `3/3`
  relay chunks ACK-нуты, `0` corrupt до и после reload.

### BUG-125 — Prerendered shell отклонял QR второго production origin

- Статус: `fixed and production deployed` (`WP-136`, `365e4dd`, workflow
  `33020753561`).
- Severity: `high cross-origin device pairing`.
- Reproduction: показать QR на `chat.yoowee.com.de`, сканировать авторизованным
  устройством на `chat.yoowee.ru` или наоборот.
- Фактическое поведение: оба production HTML содержат
  `devicePairingOrigins:""`; parser fallback доверяет только текущему origin.
- Причина: runtime environment container не переписывает уже prerendered `/`.
- Ожидаемое поведение: build-time exact allowlist содержит оба production web origins
  и native origins; arbitrary origin остаётся invalid.
- Исправление: exact production/native default закреплён в Nuxt config и Dockerfile,
  а Compose deployment allowlist передаётся в image build. Собранный prerendered
  shell содержит оба production domains; cross-origin screenshot QR принят в
  настоящем Browser flow.

### BUG-124 — Cold offline PWA не доходила до локальной истории

- Статус: `fixed and production deployed` (`WP-135`, `052b668`, workflow
  `33015105953`).
- Severity: `critical PWA availability`.
- Reproduction: открыть авторизованную установленную PWA online, закрыть её, сделать
  origin недоступным и снова открыть `/` или `/chat`.
- Фактическое поведение: Workbox navigation fallback ссылался на отсутствующий в
  precache `/`; если shell всё же был в памяти, auth middleware требовал `/api/v1/me`,
  терял in-memory account и переводил установку на login до IndexedDB hydration.
- Ожидаемое поведение: precached shell запускается без origin; transient bootstrap
  восстанавливает только последний encrypted local account projection, затем чаты,
  история и ранее cached media читаются локально. Authoritative `401` остаётся
  fail-closed и удаляет offline projection.
- Исправление: Nuxt prerender-ит `/`, Workbox precache содержит этот navigation
  fallback; последний подтверждённый safe account DTO хранится в отдельной
  AES-GCM IndexedDB projection и пропускает offline route middleware к локальным
  encrypted snapshot/archive/media без копирования session credential.
- Проверка: production Docker build подтвердил precached `/`; 424 Vitest tests,
  lint и typecheck прошли. В реальном браузере после остановки nginx, frontend,
  API и PostgreSQL cold reload deep-link чата показал сохранённое сообщение,
  открыл Settings и вернулся в чат без browser page-load error.

### BUG-123 — Продлённый server TTL отравлял IndexedDB и обрывал QR до первого ACK

- Статус: `fixed and production deployed` (`WP-134`, `3c9ebc6`, workflow
  `33010001779`); physical device acceptance pending.
- Severity: `critical local history and multi-device sync reliability`.
- Production evidence: pairing `659c29df…` принял symmetric `11 + 11` chunks для
  одинаковых пяти chats, но не ACK-нул ни одного; следующие попытки остановились с
  `11/0` и `1/0`. Значит QR, authorization и upload завершились, а import первого
  data chunk упал до ACK.
- Причина: `IndexedDbMessageArchive` включал exact string `expires_at` в immutable
  identity. После extension-only production reconciliation старый device cache и
  server/peer copy одной envelope расходились только retention metadata; archive
  выбрасывал `corrupt`, закрывал IndexedDB и повторял API fetch после каждого запуска.
- Ожидаемое поведение: ciphertext/routing mismatch остаётся fail-closed, но одинаковая
  envelope объединяет `expires_at` монотонно через максимум и сохраняет local plaintext.
- Проверка: unit regression, real encrypted union двух отдельных IndexedDB и настоящий
  Docker Browser QR с `30 ↔ 30`, `4/4 ACK`; два cold reopen сохранили все сообщения без
  «Локальная история недоступна» и без browser errors.

### BUG-122 — QR history создавал burst и десятки full crypto checkpoints

- Статус: `fixed and production deployed` (`WP-133`, `d150814`, workflow
  `32991367535`); physical device acceptance pending.
- Severity: `critical multi-device history reliability`.
- Production evidence: pairing `539d9afc…` сохранил `38` opaque chunks (`19 + 19`,
  `695208` base64 bytes); оба направления ACK-нули ровно четыре первых chunks первой
  беседы. В exact окне было `150 × 200`, `1 × 204`, `0 × 429`, затем пользовательский
  cancel и `410`.
- Причина: v1 relay page был ограничен `20` records и имел отдельный completion
  marker; каждый MLS protect/unprotect сохранял полный encrypted crypto checkpoint.
  Activity guard одновременно спамил outbound GET во внутреннем conversation loop,
  а upload/ACK не имели pacing.
- Ожидаемое поведение: byte-bounded packed payload сокращает число crypto mutations,
  stable completion переживает partial union/retry, все relay requests pace-ятся ниже
  общей NAT-квоты.
- Проверка: `230` records / `5` chats / два peers завершаются с `22` chunks и полным
  ACK; `1000` mixed records — с `16` chunks. Настоящий Docker Browser QR flow завершён
  на обоих origins при local Nginx `120r/m`, `burst=40`, без `429`.

### BUG-121 — KeepAlive activation не восстанавливал viewport чата

- Статус: `fixed and production deployed` (`WP-132`, `5f6643d`, workflow
  `32987332840`); physical iPhone acceptance pending.
- Severity: `critical messaging UX on iOS PWA`.
- Причина: `/chat` имеет `keepalive: true`; Settings вызывал deactivate/activate, а
  restore существовал только для mount/conversation prop changes. Предыдущий regression
  ошибочно тестировал unmount/remount и не покрывал production lifecycle.
- Ожидаемое поведение: deactivation flush-ит последний видимый anchor, activation
  восстанавливает live tail или exact historical offset даже после WebKit reset к нулю.
- Проверка: настоящий Vue KeepAlive regression и пять Docker/Nuxt Browser циклов на
  1000 rows с принудительным reset скрытого container; полный Docker frontend CI зелёный.

### BUG-120 — Исчерпанный device-history job бесконечно запускался recurring resume

- Статус: `fixed and production deployed` (`WP-131`, `a85bb3b`, workflow
  `32977268412`); physical two-device acceptance pending.
- Severity: `critical multi-device history reliability`.
- Причина: `waiting_peer` возвращался как успешный incomplete result с сохранённым job,
  а 30-секундный recurring `resume()` не различал paused/exhausted и новый runnable job;
  retryable exceptions после bounded attempts также не получали terminal state.
- Ожидаемое поведение: одна bounded попытка либо завершается, либо остаётся явно
  остановленной/failed до нового действия пользователя, без бесконечного export loop.

### BUG-119 — `atLatest=true` восстанавливался как старый exact anchor

- Статус: `fixed and production deployed` (`WP-131`, `a85bb3b`, workflow
  `32977268412`); physical iPhone acceptance pending.
- Severity: `high messaging UX`.
- Причина: restore всегда сначала выравнивал сохранённый `messageId + offset`, даже
  когда anchor обозначал live-tail intent; unmount мог предпочесть устаревший
  debounced capture фактической bottom position.
- Ожидаемое поведение: `atLatest=true` всегда открывает текущий хвост, а exact anchor
  применяется только при чтении старой истории.

### BUG-118 — Hydrated partial cache перескакивал server events и скрывал сообщения группы

- Статус: `fixed and production deployed` (`WP-130`, `a31e81b`, workflow
  `32972440117`); physical iPhone acceptance pending.
- Severity: `critical messaging correctness`.
- Production evidence: server rows и admin `message_created` events для «Озёрной»
  `149–155` полны, но телефон показывал только собственную cached row `155`.
- Причина: snapshot cursor мог оставаться новее частично доступного message archive;
  bootstrap запрашивал latest history только когда cache был полностью пуст.
- Ожидаемое поведение: cache paint немедленный, но active window всегда сверяется с
  authoritative history API вокруг saved anchor/latest page.

### BUG-117 — Возврат Settings → Chats терял conversation route и viewport save race

- Статус: `fixed and production deployed` (`WP-130`, `a31e81b`, workflow
  `32972440117`); physical viewport acceptance pending.
- Severity: `high UX`.
- Причина: tab target всегда был literal `/chat`, а snapshot save queue принадлежала
  уничтожаемому composable instance и не координировалась со следующим load.
- Ожидаемое поведение: app layout сохраняет exact chat query, а singleton snapshot
  store гарантирует read-after-write для captured message anchor.

### BUG-116 — Authenticated history relay делил слишком тесную Nginx zone с pairing poll

- Статус: `fixed and production deployed` (`WP-130`, `a31e81b`, workflow
  `32972440117`); physical two-device acceptance pending.
- Severity: `critical multi-device history reliability`.
- Production evidence: pairing `fd05d978…` сохранил `15` chunks, `0` ACK и получил
  `4 × 429`; оба устройства находились за одним NAT.
- Причина: общий `/device-pairings/` ingress bucket `120r/m`, `burst=40` учитывал и
  control polling, и bounded двусторонний authenticated relay.
- Ожидаемое поведение: server constraints/binding и Nginx limit остаются fail-closed,
  а два peers используют paced staggered polling ниже общей per-IP квоты.
- Исправление: перед первым run client ждёт device-staggered drain, peer polling
  выполняется каждые `4–6s`; действующие Nginx `120r/m`, `burst=40` не изменены.

### BUG-115 — Sticky date separator создавал тяжёлый ореол поверх фото на iOS

- Статус: `fixed and production deployed` (`WP-129`, `9d08b10`, workflow
  `32961867768`).
- Найдено в: user QA, iPhone screenshot 2026-08-26.
- Severity: `medium visual polish`.
- Условия воспроизведения: прокрутить timeline так, чтобы sticky date pill оказался
  поверх светлого фото.
- Фактическое поведение: Safari сочетает `14px` backdrop blur и широкую `14px` shadow
  в большой многослойный серый ореол.
- Ожидаемое поведение: компактная полупрозрачная pill с лёгким отделением от media.
- Исправление: shadow уменьшен с `0 4px 14px / 8%` до `0 2px 6px / 5%`, blur —
  с `14px` до `7px`, surface стала чуть плотнее.
- Проверка: CSS regression и local browser QA `390×844` поверх светлого media fixture;
  полный frontend suite (`403 passed`), lint, typecheck и production/PWA build.

### BUG-114 — Nginx 429 ошибочно завершал retry-safe device history sync

- Статус: `fixed and production deployed` (`WP-129`, `9d08b10`, workflow
  `32961867768`).
- Найдено в: production user QA на iPhone + Mac, pairing `3008a1c6…`.
- Severity: `critical multi-device history reliability`.
- Production evidence: client подготовил `126` записей; PostgreSQL сохранил 15
  opaque chunks с двух devices и `0` ACK; exact pairing получил `64 × 200` и
  `2 × 429` от Nginx.
- Причина: общий history orchestrator считал только network/5xx временными; HTTP
  `429` попадал в terminal `unknown`, durable job удалялся и UI требовал новый QR,
  хотя Nginx per-IP bucket просто ограничил одновременный burst двух устройств.
- Ожидаемое поведение: `408/429/5xx` сохраняют тот же job и автоматически
  продолжаются с backoff; permanent authorization/validation `4xx` fail closed.
- Исправление: `rate_limited` стал отдельным transient outcome; retry использует
  bounded `5–30s` exponential delay и device-derived stagger, UI больше не требует
  новый QR, durable job и stable chunk IDs сохраняются.
- Проверка: application regression воспроизводит первый HTTP `429`, последующий
  auto-resume того же pairing и сохранённый job; Settings/banner regressions
  используют production-счётчики `126/0/7/2/29`; frontend `403 passed`, lint,
  typecheck и production/PWA build зелёные. Отдельный CI `32961867712`, production
  deploy и runtime acceptance успешны.

### BUG-113 — Фото перехватывало reply swipe и touch long-press сообщения

- Статус: `fixed and production deployed` (`WP-128`, `e384a36`, workflow
  `32902619863`).
- Найдено в: user QA на touch device.
- Severity: `high messaging UX`.
- Условия воспроизведения: начать right swipe или удержание непосредственно на
  загруженном фото внутри сообщения.
- Ожидаемое поведение: swipe запускает reply, hold открывает message actions, обычный
  tap открывает viewer.
- Фактическое поведение: gestures работали только на свободной рамке bubble; фото
  обрабатывалось как обычный interactive `<button>` и исключалось на `pointerdown`.
- Причина: video-note имел специальный gesture target/synthetic-click suppression,
  а photo/sticker action surfaces не входили в этот contract.
- Исправление: photo/sticker включены в общий message gesture target; click
  подавляется только после состоявшегося hold/swipe, обычный tap сохраняется.
- Проверка: component regression покрывает tap/hold/swipe непосредственно на photo;
  полный frontend suite (`399 passed`), lint, typecheck и production/PWA build;
  production containers healthy, оба public origin frontend/health HTTP `200`,
  WebSocket `403` ожидаем без session и `nginx -t` успешен.

### BUG-112 — PWA update навсегда помечал local history недоступной после transient IndexedDB failure

- Статус: `fixed and production deployed` (`WP-127`, `66ad43f`, workflow
  `32897318703`).
- Найдено в: user QA на iPhone 13 после PWA update.
- Severity: `high`.
- Условия воспроизведения: IndexedDB open/read один раз завершается blocked или
  transient storage error во время смены active PWA document.
- Ожидаемое поведение: старая connection освобождается, store безопасно
  переоткрывается, а отдельный snapshot failure не объявляет message archive
  потерянным.
- Фактическое поведение: rejected database promise и `archiveAvailable=false`
  сохранялись на весь lifecycle; `snapshotAvailable=false` дополнительно включал
  ложную плашку «Локальная история недоступна» даже при доступном archive.
- Причина: stores не закрывали connection на `versionchange`, не сбрасывали failed
  open promise и application status объединял независимые snapshot/archive stores.
- Исправление: archive/snapshot/media connections закрываются на
  `versionchange`/`pagehide`, failed promise сбрасывается для retry, а archive status
  больше не зависит от отдельного snapshot store.
- Проверка: recovery regressions, IndexedDB upgrade tests, полный frontend suite
  (`398 passed`), lint, typecheck и production/PWA build.

### BUG-111 — Async media decode менял высоту сообщения и сдвигал timeline

- Статус: `fixed and production deployed` (`WP-127`, `66ad43f`, workflow
  `32897318703`).
- Найдено в: user QA при прокрутке чатов с cached фото.
- Severity: `high`.
- Условия воспроизведения: открыть timeline с image/video attachment, дождаться
  async memory/OPFS/IndexedDB load и browser decode.
- Ожидаемое поведение: skeleton заранее занимает окончательный media box; cache hit
  меняет только pixels внутри него и не двигает viewport.
- Фактическое поведение: loading image имел только `min-height: 170px`, а ready
  `<img>` получал натуральную высоту; CSS layout пересчитывался во время scroll.
- Причина: attachment envelope не переносил dimensions, loading и ready states не
  делили один aspect-ratio contract.
- Исправление: bounded dimensions сохраняются для новых image/video, legacy получает
  fallback ratio, а shell/skeleton/ready media используют один fixed layout box и
  opacity-only reveal.
- Проверка: image/video component regressions и metadata codec/upload tests; полный
  frontend suite (`398 passed`), lint, typecheck и production/PWA build.

### BUG-110 — Список упоминаний сжимал composer и ломал mobile layout

- Статус: `fixed and production deployed in WP-124` (`97ef4cd`, workflow
  `32757622621`).
- Severity: `medium messaging UX and responsive layout`.
- Reproduction: в group composer ввести `@`; horizontal mention cards становятся
  отдельным full-span grid item после attachment control, из-за чего textarea
  auto-placement попадает в узкую колонку. На mobile поле визуально схлопывается,
  а список растягивает composer вместо overlay над ним.
- Root cause: `.mention-suggestions` участвовал в основном CSS Grid composer и
  использовал horizontal overflow с отдельной карточкой фиксированной ширины на
  каждого участника.
- Исправление: suggestions вынесены в absolute popover над composer, получили
  bounded vertical scroll, компактные строки участника и keyboard/ARIA listbox
  navigation. Ограничение первых восьми кандидатов удалено; self и left members
  по-прежнему исключаются.
- Проверка: component regression с 11 eligible участниками, полный frontend suite,
  lint/typecheck/build и responsive in-app browser QA `1280×720`/`390×844`.

### BUG-109 — Android status bar обрывал native background прямоугольной полосой

- Статус: `fixed and published in Android v1.0.2`.
- Severity: `medium native visual polish`.
- Reproduction: открыть signed/debug Android wrapper на edge-to-edge Pixel 9;
  system status icons находятся в safe area над auth hero, но полоса под ними
  окрашена отдельным root background и резко обрывает radial hero.
- Root cause: native `.auth-layout` начинался с `inset: safe-area-inset-top`, поэтому
  hero вообще не рисовался под status bar.
- Исправление: native auth scrollport занимает весь WebView, hero background идёт
  до верхней границы, а интерактивный content получает отдельный top inset. App shell
  рисует bounded theme gradient в своей свободной status safe-area.
- Проверка: mobile CSS regression и headless Pixel 9 API 37 screenshot подтверждают
  непрерывный hero под status icons; WebView занимает `1080×2424`, platform сообщил
  status inset `142 px`, brand/controls начинаются ниже него.

### BUG-108 — Один unreadable history chunk останавливал синхронизацию всех чатов

- Статус: `fixed and production deployed in 99cecb7 / Android v1.0.2`.
- Severity: `high multi-device history reliability`.
- Reproduction: history attempt показывает available records и несколько chats,
  но один старый MLS chunk не расшифровывается/содержит malformed transfer payload;
  UI остаётся на `0 из N`, повторяет всю попытку и заканчивает unknown failure.
- Root cause: receive loop не имел per-conversation failure boundary: decrypt,
  JSON или record validation exception выходил из общего sync job.
- Исправление: unreadable/corrupt content ACK-ается и явно quarantine-ит только свой
  conversation как skipped; остальные markers/records продолжают обрабатываться.
  Mismatch pairing/device/conversation binding остаётся terminal и не ACK-ается.
- Проверка: regressions покрывают corrupt + valid conversations в одной попытке и
  отрицательный mismatched pairing payload; полный frontend suite — `388 passed`.

### BUG-107 — Capacitor Android не передавал session cookie в WebSocket handshake

- Статус: `published in Android v1.0.2; authenticated native WSS acceptance pending`.
- Severity: `high realtime/presence correctness`.
- Reproduction: войти в Android wrapper: HTTP `/me`, conversations и sync отвечают
  `200`, но `/api/v1/realtime` повторно отклоняется `403`; online/presence не меняется.
- Production evidence: в одном API runtime browser WSS принимался, а Android после
  успешных authenticated HTTP requests получал серии handshake `403`; exact Android
  origins уже присутствовали в production `ALLOWED_ORIGINS`.
- Root cause: JavaScript WebSocket идёт с local WebView site
  `https://app.yvchat.local` на `wss://chat.yoowee.ru`; host-only
  `SameSite=Strict` API session cookie cross-site handshake не получает.
- Исправление: только Android composition выбирает bounded Capacitor/OkHttp WSS
  adapter. Он читает matching HttpOnly cookie внутри CookieManager, ставит exact
  local Origin и не отдаёт cookie JavaScript/URL/logs. Web/PWA path не изменён.
- Проверка: TS transport lifecycle/security regressions, Android Java compile,
  debug APK install/launch на headless Pixel 9 и crash-free filtered logcat зелёные.
  Финальный accepted authenticated WSS требует existing login в release build.

### BUG-103 — Возврат из Settings повторно загружал список чатов

- Статус: `fixed locally in WP-115`.
- Severity: `medium navigation UX and call continuity`.
- Reproduction: открыть Chats, дождаться списка, перейти в Settings через app tab и
  вернуться в Chats. Вместо существующего reactive списка появляется spinner
  «Загружаем диалоги…», затем новый экземпляр workspace повторяет bootstrap.
- Root cause: `/chat` route component не находился в keep-alive cache; unmount
  вызывал `messenger.dispose()`, останавливал realtime/call owner, а следующий mount
  создавал `useMessenger` с начальной фазой `loading`. Encrypted IndexedDB snapshot
  был только асинхронным restart recovery и не сохранял живой RAM state.
- Expected fix: кэшировать только chat route instance между внутренними app tabs;
  settings и остальные страницы не должны попадать в глобальный component cache.

### BUG-102 — Повторный QR history sync начинался без MLS barrier на scanner side

- Статус: `fixed locally in WP-114; production rollout pending`.
- Severity: `critical multi-device history reliability`.
- Reproduction: связать уже авторизованные Chrome/Android и Firefox/macOS,
  прервать частичный history relay, затем повторить QR в обратной роли либо на
  другом разрешённом origin. UI импортирует часть записей/чатов, после чего
  показывает «Эта попытка больше не может продолжаться»; новая попытка снова
  останавливается.
- Production evidence: Nginx вернул `200` всем исследованным pairing upload/list/ACK
  requests. Первая попытка сохранила `24` chunks и ACK-нула `13`, обратная — `26`
  и ACK-нула `2`; оставшиеся opaque MLS chunks не были подтверждены клиентом.
- Root cause: exact generation barrier из `BUG-099` выполнялся только
  approving/display side. Scanner side — и authenticated existing-device, и новый
  passwordless candidate — создавал job с `prepareTarget: false`, поэтому server
  READY roster ошибочно считался достаточным для начала relay при stale/missing
  local conversation checkpoint.
- Expected fix: обе стороны pairing обязаны reconcile-ить local MLS state к exact
  current server generation до protect/unprotect и transfer; desktop settings не
  скрывают scanner flow, необходимый для browser-to-browser union; local Compose
  передаёт один exact origin allow-list одновременно API и frontend runtime.

### BUG-101 — Занятое устройство ложно завершало общий входящий звонок

- Статус: `fixed and production deployed in WP-113` (`c581131`, workflow
  `32417561086`).
- Severity: `critical multi-device call reliability`.
- Reproduction: оставить два устройства callee онлайн, при этом одно устройство
  сохраняет другой active call state; позвонить пользователю и принять звонок на
  свободном устройстве. Caller получает «Собеседник занят», а принимающее устройство
  остаётся в «Соединяем…» и затем сбрасывает звонок.
- Root cause: busy client автоматически отправлял общий `call_rejected`; coordinator
  удалял user-level call по rejection одного ещё не выбранного device. Последующий
  answer другого device получал state conflict, а WebSocket transport закрывался
  fail-closed вместо device-scoped terminal outcome.
- Исправление: локальный busy больше не отправляет общий reject; backend игнорирует
  legacy busy frames, сохраняет звонок для остальных devices, возвращает проигравшему
  answer `answered_elsewhere` и сообщает sibling devices об explicit decline.
- Проверка: backend regressions покрывают busy-before-answer, losing-answer и
  decline fan-out; frontend regression запрещает `call_rejected` из локально занятого
  device; transport regression проводит offer/busy/answer через три реальные test
  WebSocket session без 4403. Backend `282 passed`, frontend `360 passed`, static
  checks и production build зелёные.

### BUG-100 — Завершённую плашку синхронизации нельзя было убрать

- Статус: `fixed locally in WP-112; production rollout pending`.
- Severity: `medium persistent UI obstruction`.
- Reproduction: успешно синхронизировать два уже авторизованных устройства; global
  banner «История устройств синхронизирована» остаётся поверх приложения бессрочно,
  а отдельного dismiss control нет.
- Root cause: banner всегда выбирал последний terminal progress и целиком был ссылкой
  в Settings; существующий безопасный `deviceHistorySync.dismiss()` для completed
  status из banner не вызывался.
- Исправление: completed banner получил отдельный accessible крестик; он удаляет
  только локальный status/job, не вызывает server cancel и не затрагивает pairing,
  MLS state или перенесённую историю.
- Проверка: component regression подтверждает вызов `dismiss(pairingId)`, отсутствие
  `cancel` и немедленное исчезновение banner.

### BUG-099 — QR history relay шифровался stale MLS generation при нескольких устройствах

- Статус: `fixed locally in WP-111; production rollout pending`.
- Severity: `critical multi-device history reliability`.
- Reproduction: оставить ранее связанное устройство активным, затем trusted
  телефоном подключить ещё один компьютер по QR. Passwordless session и MLS roster
  создаются, обе стороны загружают relay chunks, но новый компьютер отклоняет часть
  входящих MLS messages, не ACK-ает их и показывает automatic retry.
- Root cause: `EnrollLinkedDevice` принимал server `READY` roster с target leaf за
  достаточное доказательство готовности, даже когда approving leaf локально ещё не
  применил ту же generation после Commit другого coordinator.
- Исправление: перед history relay approving leaf обязан успешно reconcile-ить exact
  current generation ID/number; stale или изменившаяся generation остаётся pending и
  повторяется без insecure fallback.
- Проверка: regression моделирует stale local generation при current server roster;
  browser reproduction с независимыми origins ломается до фикса и завершается после
  него при нескольких active leaves, перенося 9 records в 4 доступных direct без
  console errors; один `missing_identity` direct ожидаемо skipped.

### BUG-098 — iOS PWA визуально смещала sidebar «+»

- Статус: `fixed and production deployed in WP-110` (`bc083d9`, workflow
  `32355715677`).
- Severity: `low visual polish`.
- Reproduction: открыть список чатов в iPhone standalone PWA; plus SVG в
  circular new-chat button выглядит неровным/смещённым.
- Причина: button не сбрасывал iOS native appearance/padding, а icon не имел
  явной pixel-aligned geometry внутри fixed square target.
- Исправление: native appearance/padding сброшены, target зафиксирован как 40×40,
  SVG — как 21×21 с симметричным path и bounded active animation.
- Проверка: CSS/component regressions, full frontend checks и in-app browser
  `390×844`; measured center delta SVG относительно кнопки равен `0/0`, horizontal
  overflow отсутствует.


### BUG-097 — QR pairing ломался между двумя официальными production origins

- Статус: `fixed and production deployed in WP-109` (`575b1a2`, workflow
  `32317318386`).
- Severity: `high account access and multi-device usability`.
- Reproduction: открыть login/pairing QR компьютера на одном из
  `chat.yoowee.ru`/`chat.yoowee.com.de`, а авторизованным телефоном на втором origin
  отсканировать его в Настройки → Устройства. Scanner показывает, что QR
  недействителен/истёк/принадлежит другому аккаунту, не вызывая pairing API.
- Root cause: client QR decoder требовал literal equality payload origin и текущего
  `window.location.origin`, хотя оба exact origin обслуживает общий backend store.
- Исправление: scanner принимает только exact deployment allowlist, полученный из
  `ALLOWED_ORIGINS`, не меняет same-origin HTTP/cookie boundary и покрывает три
  pairing outcomes regressions.
- Проверка: три service/component flow, arbitrary-origin negative path, `352`
  frontend tests, lint/typecheck/build и Compose/deploy checks прошли; Nitro runtime
  payload содержит оба exact production origin. После rollout оба
  public origin вернули HTTP `200` и одинаковый exact allowlist.

### BUG-096 — Reply swipe создавал горизонтальный scroll, а standalone PWA случайно zoom-илась

- Статус: `fixed and production deployed in WP-108` (`ac92a32`, workflow
  `32315884198`).
- Severity: `medium mobile usability`.
- Reproduction: в установленной PWA сделать swipe-right по собственному сообщению;
  viewport кратковременно расширяется вправо и получает горизонтальную прокрутку.
  Отдельно pinch/double-tap может масштабировать всю app shell вместо её контента.
- Root cause: timeline задавал только `overflow-y: auto`, поэтому translated bubble
  расширял horizontal scroll area; standalone viewport не имел отдельной zoom policy.
- Исправление: timeline явно скрывает overflow по inline axis, app root подавляет
  accidental app-shell zoom только в installed mode и сохраняет собственный 1×–5×
  image zoom и стандартные video controls/fullscreen.
- Проверка: CSS/PWA/component regressions, `349` frontend tests, ESLint, Nuxt
  typecheck и production build прошли; отдельный CI `32315884207` и production
  rollout зелёные, оба public origin вернули frontend/health HTTP `200`.

### BUG-095 — Камера callee не доходила caller и вертикальное видео обрезалось

- Статус: `fixed and production deployed in WP-107; physical two-device acceptance pending`
  (`ec96762`, workflow `32313296867`).
- Severity: `high call correctness and usability`.
- Reproduction: принять аудиозвонок, после соединения включить камеру на callee;
  local preview активен и callee видит caller, но caller не видит callee. При
  portrait camera на телефоне и landscape desktop viewport remote video сильно
  обрезается по вертикали из-за постоянного `cover`.
- Root cause: callee сохранял sender собственного pre-created video transceiver,
  тогда как browser мог связать remote offer с другим transceiver; `replaceTrack()`
  не попадал в negotiated media section. UI независимо от aspect ratio использовал
  `object-fit: cover`.
- Исправление: callee после verified remote offer выбирает его negotiated video
  transceiver, ставит `sendrecv` до signed answer и использует именно его sender.
  При сильном различии media/viewport aspect ratio UI переключается на `contain`.
- Проверка: asymmetric callee sender и portrait/landscape fit покрыты regressions;
  frontend suite `347 passed`, lint/typecheck/build зелёные; in-app browser подтвердил
  adaptive fit на desktop `1280×720` и mobile `390×844` с настоящим synthetic video
  stream без console errors, а real offer/answer lifecycle — одинаковый video MID,
  `sendrecv` и late callee track в negotiated sender. Browser QA sandbox не поднимает
  ICE transport, поэтому нужен physical вызов в обе стороны на phone + desktop для
  финальной packet-delivery acceptance. Production images `sha-ec96762d8062b247a470e03f39b1a6470d0c48ce`
  healthy; оба chat origin и публичный API проверены после rollout.

### BUG-094 — Nginx отклонял зашифрованные chunks синхронизации устройств

- Статус: `fixed in production by manual host change` (2026-08-19 UTC).
- Severity: `high multi-device reliability`.
- Production reproduction: связать уже авторизованные телефон и компьютер по QR;
  обе стороны переходят к history relay, но первые ciphertext chunks размером
  23,180 bytes получают HTTP `413`, UI показывает `0` переданных записей и завершает
  попытку как непредвиденную ошибку.
- Root cause: весь `/api/v1/device-pairings/` был ограничен Nginx до `16k`, хотя
  application/domain контракт допускает до 700,000 base64 characters
  (512,000 decoded bytes) на один opaque E2EE history chunk.
- Исправление: вручную управляемый host Nginx получил для pairing ingress отдельный
  bounded лимит `704k`, достаточный
  для максимального JSON envelope, но значительно ниже общего media limit `150m`;
  прежние per-IP rate limits и backend validation сохранены. Production Nginx config
  не хранится и не разворачивается из application repository.
- Проверка: `nginx -t` и graceful reload прошли; обе production chat-зоны отвечают
  `200`. Полная acceptance должна повторить bidirectional QR sync и подтвердить
  отсутствие `413` на максимальном encrypted history envelope.

### BUG-093 — Fullscreen call overlay исчезает на mobile list route

- Статус: `fixed and production deployed in WP-106` (`cba2997`, workflow `32286917649`).
- Severity: `high call usability`.
- Reproduction: свернуть активный звонок, перейти назад к списку либо в другой чат,
  нажать expand; overlay появляется только после возврата в conversation звонка.
- Root cause: fixed overlay вложен в `.workspace-main`, который mobile list layout
  скрывает целиком через `display:none`.
- Ожидаемая семантика: один app-scoped call owner и overlay не зависят от active route.

### BUG-092 — Remote camera могла остаться чёрной только у одного участника

- Статус: `fixed and production deployed in WP-106; physical two-device acceptance pending`.
- Severity: `high video reliability`.
- Reproduction: установить audio call, затем включить camera; один peer видит video,
  второй сохраняет black/placeholder surface при реально активном camera track.
- Root cause: remote `<video>` монтируется только после derived track mute state,
  вместо постоянного sink и дополнительного browser playback confirmation.
- Ожидаемая семантика: sink существует после verified negotiation, late RTP playback
  симметрично открывает remote surface, camera-off возвращает placeholder.

### BUG-091 — ICE candidate мог закрыть signaling до MLS offer/answer

- Статус: `fixed and production deployed in WP-106` (`cba2997`, workflow `32286917649`).
- Severity: `critical intermittent call connectivity`.
- Reproduction: browser быстро генерирует trickle ICE после local description, пока
  asynchronous MLS signing/verification ещё не отправил offer/answer; звонок случайно
  не соединяется либо остаётся в `Соединяем…`.
- Root cause: client немедленно отправляет ICE event, но coordinator требует active
  call для caller candidate и accepted answer для callee candidate; invalid ordering
  fail-closed закрывает WebSocket.
- Ожидаемая семантика: local candidates buffer-ятся и flush-ятся только после
  соответствующего authenticated SDP frame; connecting имеет bounded timeout.

### BUG-090 — WebSocket tests принимали heartbeat за typing event

- Статус: `fixed; GitHub CI 32267603203 and deploy 32267603231 passed`.
- Severity: `low test reliability`.
- Reproduction: общий GitHub backend suite с PostgreSQL пересекает 25-секундный
  heartbeat interval; multi-device и typing authorization tests читают следующий Bob
  frame и могут получить законный `ping` раньше отправленного `typing`.
- Root cause: тест напрямую вызывал один `receive_json()` и предполагал, что transport
  heartbeat не может вклиниться между application events.
- Исправление: общий typed receive helper отвечает `pong` на каждый `ping` и продолжает
  bounded ожидание exact application frame; неожиданные non-heartbeat типы не
  принимаются за ожидаемое событие.
- Проверка: оба typing receive path используют один heartbeat-aware helper; local
  backend suite и deploy PostgreSQL gate зелёные.

### BUG-089 — Web Push мог выбрать замороженное окно и не открыть точное сообщение

- Статус: `fixed, full-CI/Docker/browser verified in WP-099; production and physical mobile acceptance pending`.
- Severity: `high mobile reliability`.
- Reproduction: нажать notification при замороженной/discarded Android PWA task;
  иногда приложение не открывается либо остаётся на прежнем route. На iOS проявляется
  реже из-за другого lifecycle установленной PWA.
- Root cause: Service Worker использовал только первый client из `matchAll()`, вызывал
  navigation до focus и не имел typed route handoff в уже восстановленное приложение.
- Ожидаемая семантика: перебрать доступные tasks, focus до navigation, при stale task
  открыть новое окно и передать validated exact-message route активному клиенту.
- Инвариант: notification и межконтекстное сообщение содержат только opaque UUID,
  без sender, plaintext или attachment metadata.
- Проверка: unit tests покрывают warm navigation и discarded-task fallback; physical
  Android/iOS notification acceptance остаётся обязательной post-deploy проверкой.

### BUG-088 — Загруженные видеокружки продолжали autoplay за viewport

- Статус: `fixed and full-CI verified in WP-098; authenticated browser history pending`.
- Severity: `high mobile performance and battery usage`.
- Reproduction: открыть историю с несколькими видеокружками и прокрутить их за экран;
  уже загруженные `<video autoplay>` продолжают воспроизведение одновременно.
- Root cause: media observer отвечал только за lazy load и после первого intersection
  снимал наблюдение; отдельного playback visibility lifecycle не было.
- Ожидаемая семантика: muted autoplay только у реально видимых кружков; leave viewport
  немедленно ставит video на pause, re-enter возобновляет его.
- Проверка: controlled IntersectionObserver component test покрывает initial invisible,
  enter, leave и re-enter; Docker shell smoke зелёный, локальной auth session нет.

### BUG-087 — Installed PWA теряла executable chunks после frontend rollout

- Статус: `fixed, CI/browser verified and production deployed in WP-097`.
- Severity: `critical production PWA availability`.
- Production reproduction: после `3b7b69e` старая PWA запросила
  `/_nuxt/entry.CGou5k6z.css` и `/_nuxt/-r9Uks-L.js`; новый frontend вернул `404`.
- Серверная диагностика: VPS/Nginx/containers healthy, restart count `0`, direct и
  public health `200`, 5xx/crash-loop отсутствуют.
- Root cause: prompt-mode сохраняет previous executable shell до user activation,
  а deployment немедленно удалял chunks предыдущего image; shell/SW responses также
  не требовали explicit browser revalidation.
- Ожидаемая семантика: текущие и несколько предыдущих trusted hashed assets доступны
  одновременно, а app shell всегда revalidate-ится.
- Исправление: app shell/SW revalidate-ятся; Nginx exact alias получает atomic union
  максимум десяти последних GHCR images с семидневным TTL retained files.
- Проверка: full CI и isolated Nginx legacy-asset smoke зелёные; exact production
  asset URLs проверяются после rollout.
- Rollout note: первая попытка `31988247755` безопасно остановилась до migration и
  container replacement, когда unprivileged `devuser` не получил `sudo`; live stack
  остался healthy. Host provisioning отделён от normal deployment.
- Вторая попытка `31988630036` так же fail-closed поймала несовместимое с production
  `mawk` имя loop variable `index`; оно заменено и exact command проверен на host.
- Первый успешный rollout контейнеров `31989037255` выявил на post-deploy probe, что
  окно из трёх images недостаточно при быстрых fail-closed retry: пользовательский
  `d75ca1e` уже был четвёртым/пятым. Bound увеличен до десяти при сохранении TTL 7 дней.

### BUG-086 — Android bubbles с длинными ссылками схлопывались до touch minimum

- Статус: `fixed and locally verified in WP-096; physical Android acceptance pending`.
- Severity: `critical mobile timeline readability`.
- Регрессия: `d75ca1e` / `WP-095`.
- Reproduction: открыть на Android/coarse pointer историю с long URL и media;
  bubbles сжимаются по вертикали, а content накладывается на соседние сообщения.
- Root cause: explicit coarse `min-height: 48px` отключил content-based flex minimum,
  при этом `.message-bubble` оставался `flex-shrink: 1` в column timeline.
- Ожидаемая семантика: 48 px — minimum для короткого touch target, но высокий
  text/media bubble всегда сохраняет полную content height.
- Исправление: base bubble получил `flex-shrink: 0`; coarse 48×48 minimum сохранён,
  но больше не заменяет intrinsic/content height длинного сообщения.
- Проверка: CSS regression, full CI, Docker health и in-app browser smoke с тремя
  long URL bubbles зелёные; проверка на физическом Android ожидается после rollout.

### BUG-085 — Короткая рамка сообщения имела ненадёжный long-press на Pixel

- Статус: `fixed and locally verified in WP-095; physical Pixel acceptance pending`.
- Severity: `high mobile usability`.
- Reproduction: долго удерживать короткое сообщение; маленькая рамка сложна для
  попадания, а минимальный вертикальный дрейф пальца немедленно сбрасывает gesture.
- Ожидаемая семантика: вся видимая рамка — минимум 48×48 px touch target, небольшой
  jitter допускается, но осознанный vertical scroll и horizontal reply сохраняются.
- Инварианты: без invisible overlap соседних сообщений, без изменения desktop/video
  note layout и без возврата native text selection.
- Дополнительное проявление: у кружка внутренний button и внешний shell давали разные
  event targets; вся shell-зона и right-click по media layers должны вести в одно меню.
- Исправление: coarse bubble получает framed 48×48 target, 10 px movement slop
  допускает finger jitter; video-note shell объединён в gesture surface, contextmenu
  перехватывается article capture listener-ом.
- Проверка: component/CSS regressions, full CI, Docker health и fresh-PWA browser
  smoke короткого сообщения зелёные; Pixel-class physical acceptance ожидается.

### BUG-084 — Видеокружок исключался из mobile message gestures

- Статус: `fixed and locally verified in WP-094; real-camera browser acceptance pending`.
- Severity: `high mobile interaction inconsistency`.
- Reproduction: долго нажать или свайпнуть вправо по самому standalone кружку;
  `button/video` interactive guard не запускает message long-press/swipe state.
- Desktop: right-click всплывает до article, но этот child-target path и reply action
  не были закреплены regression test.
- Ожидаемая семантика: long-press/swipe работают на кружке как на сообщении,
  right-click открывает те же действия, short tap по-прежнему управляет playback.
- Инвариант: после long-press/swipe synthetic click не должен раскрывать кружок,
  включать звук или поглощать следующий обычный tap.
- Исправление: standalone `.message-video-note` участвует в общем touch gesture state;
  pointer capture удерживает release, bounded suppression гасит только compatibility
  click после действия, а новый pointerdown немедленно снимает stale guard.
- Проверка: component regression покрывает short tap, long-press, swipe-right,
  следующий tap, mouse drag и child-target right-click → reply; full CI и Docker
  зелёные. In-app browser не получил camera permission и не смог создать fixture.

### BUG-083 — Native selection перехватывал long-press сообщения на Pixel/iPhone

- Статус: `fixed and locally verified in WP-093; physical Pixel/iPhone acceptance pending`.
- Severity: `high mobile interaction conflict`.
- Reproduction: долго нажать на текст сообщения в Chrome/Pixel или Safari/iPhone;
  одновременно с application context menu появляются selection handles и native
  search/copy surface, как на приложенном physical-device screenshot.
- Ожидаемая семантика: coarse-pointer bubble владеет long-press целиком; копирование
  доступно явным пунктом context menu, short link tap и timeline scroll сохраняются.
- Инварианты: desktop text selection не блокируется, UI использует `ClipboardPort`,
  plaintext не логируется и не сохраняется дополнительно.
- Исправление: coarse-pointer CSS передаёт long-press приложению, links больше не
  исключаются из gesture ownership, а context menu предлагает явное копирование.
- Проверка: component/CSS regressions, full CI, Docker health и real-browser PWA
  smoke подтверждают menu → copy → success; финальный physical-device acceptance
  остаётся за пользователем на Pixel/iPhone.

### BUG-082 — Popover действий закрывался только повторным нажатием на trigger

- Статус: `verified locally in WP-092`.
- Severity: `medium interaction UX`.
- Reproduction: открыть attachment/reaction picker и нажать на timeline или composer;
  окно остаётся открытым, пока пользователь не нажмёт исходную кнопку повторно.
- Ожидаемая семантика: click/tap вне transient surface и Escape закрывают её без
  изменения draft, attachments или сообщения; context menu использует тот же contract.
- Исправление: attachment picker использует document-level outside-pointer dismissal,
  context menu — bounded backdrop; Escape централизованно закрывает transient surfaces.
- Проверка: component regression и real-browser smoke подтверждают open → outside click
  → hidden без повторного нажатия trigger.

### BUG-081 — Минутный видеокружок исчезал до неявной отправки

- Статус: `fixed locally in WP-091; physical camera permission acceptance pending`.
- Severity: `high messaging UX and send-intent clarity`.
- Reproduction: удерживать запись видеокружка до 60 секунд; timer вызывает общий
  finish/send path, overlay сразу закрывается, а сообщение появляется только после
  client processing/upload, поэтому пользователь не понимает, отправлена ли запись.
- Ожидаемая семантика: лимит только останавливает capture; готовый локальный кружок
  остаётся в review с явными «Отправить»/«Удалить», а контур preview заранее показывает
  прогресс до минуты.
- Инварианты: camera/microphone освобождаются на лимите, Blob не уходит в upload до
  явного send, delete/unmount освобождают object URL, direct E2EE flow не меняется.

### BUG-080 — Неподготавливаемый direct блокировал history sync всех чатов

- Статус: `fixed and production deployed` (`WP-086`, workflow `31761641522`,
  image `sha-5db642f`).
- Severity: `critical multi-device history availability`.
- Production reproduction: у `admin` пять direct generations `ready`, а два чата с
  `test`/`test3` — `blocked / missing_identity`; QR history sync остаётся на `5 из 7`
  и не объединяет доступную историю остальных разговоров.
- Требуемая семантика: proof-backed blocked chat даёт явный partial skip; неизвестная
  или временная ошибка не скрывается. Обе стороны согласуют skipped IDs внутри
  encrypted MLS completion manifest и завершают доступные чаты.
- Исправление: version 3 completion marker переносит encrypted skip manifest через
  готовый MLS direct; `missing_identity`/terminal `protocol_failure` исключаются из
  transfer, а pending/network/неизвестные состояния продолжают retry/error.
- Проверка: двусторонний application test завершает ready+skipped transfer с ACK,
  enrollment и UI regressions проверяют skip/pending; полный frontend suite/build
  зелёные. Реальный existing-device QR flow между двумя изолированными browser
  origins завершился на обеих сторонах как `1 из 2`, один `missing_identity` direct
  был пропущен, ready-сообщение появилось на втором устройстве, а PostgreSQL получил
  четыре history chunks и четыре ACK без browser errors или backend 5xx.

### BUG-079 — Peer cancel не прерывал уже запущенную MLS-подготовку

- Статус: `fixed and production deployed` (`WP-085`, workflow `31761641522`,
  image `sha-5db642f`).
- Severity: `high multi-device cancellation correctness and resource usage`.
- Production reproduction: trusted Mac показывает `Подготавливаем защищённые чаты:
  5 из 7`; Android нажимает `Остановить на обоих устройствах`; backend дважды
  отвечает `204` и сохраняет `history_sync_cancelled_at`, relay прекращается, но Mac
  продолжает local `EnrollLinkedDevice`.
- Причина: cancel был observable только через history relay endpoints. Пока outer
  history operation ожидала target preparer, local cancelled set и server `410`
  не проверялись между conversation reconcile/retry operations.
- Исправление: async activity guard проверяет local state и authorized relay перед
  per-conversation MLS work; peer `410` переводит durable job в `cancelled/stopped`.
- Отдельный production blocker `5 из 7`: direct-чаты с `test` и `test3` находятся в
  `blocked / missing_identity`, потому что у peer нет активного MLS-capable device.
  Он не отменяет и не оправдывает продолжение работы после cancel.

### BUG-078 — Несколько QR jobs одной пары вызывали server deadlock без возможности отмены

- Статус: `fixed and production deployed` (`WP-084`, `fee284e`). Physical acceptance
  обнаружила отдельный остаточный defect `BUG-079`.
- Severity: `critical multi-device synchronization availability`.
- Production reproduction: после нескольких QR attempts новая PWA восстанавливает
  три-четыре durable jobs одного телефона/компьютера, одновременно запускает для
  каждой MLS preparation/history relay и показывает одинаковые retry cards.
- Фактическая server ошибка: PostgreSQL `DeadlockDetectedError` на `devices FOR
  UPDATE` во время concurrent history/crypto requests; API отвечает 500, но client
  сворачивает причину в бесконечное «повторяем автоматически».
- Причина: job identity равнялась `pairingId`, поэтому store/runtime не знали, что
  разные QR относятся к одной unordered device pair; resume запускал все jobs
  параллельно, server не имел unique active-pair invariant, а UI не имел cancel.
- Требуемое исправление: server-arbitrated single active pairing per device pair,
  peer-visible cancel, legacy job dedupe, sequential local execution и terminal
  error state вместо бесконечного retry.
- Проверено: concurrent PostgreSQL approvals, включая QR с противоположными ролями
  trusted/candidate, оставляют один active relay без deadlock; migration сворачивает
  четыре legacy duplicates в один active; frontend восстанавливает одну newest card,
  исполняет jobs последовательно и сохраняет cancel intent до server ACK.

### BUG-077 — QR sync зависал после authorization и ложно объявлял перенос фоновым

- Статус: `fixed locally; production rollout pending` (`WP-083`).
- Severity: `critical multi-device history availability and UX`.
- Production reproduction: залогиненный телефон сканирует QR залогиненного компьютера,
  компьютер подтверждает; обе Settings cards навсегда остаются на
  «Подтверждено, завершаем вход…»/«перенос продолжится в фоне», а расшифрованные на
  компьютере direct messages на телефоне остаются недоступными.
- Причина 1: existing-device branch сразу запускал history relay и, в отличие от
  new-device branch, пропускал exact target MLS enrollment; target мог не уметь
  decrypt импортируемые MLS PrivateMessages.
- Причина 2: клиент считал три пустых poll завершением, не имея peer completion marker
  или ACK, поэтому первая сторона могла вернуть `complete` до запуска второй.
- Причина 3: прогресс жил только в локальном state Settings component; authorized
  `view` не очищался, navigation скрывала статус, а импорт archive не обновлял уже
  открытый timeline.
- Исправление: `WP-083` вводит durable trusted enrollment + двусторонние encrypted
  completion markers/ACK, observable background stages и refresh импортированного
  active conversation.

### BUG-076 — Авторизованный scanner не мог синхронизировать историю с компьютером

- Статус: `pairing deployed; incomplete completion semantics superseded by BUG-077`
  (`WP-082`, `WP-083`).
- Severity: `critical multi-device history availability`.
- Reproduction: телефон и компьютер уже авторизованы в одном account, но имеют
  mutually missing расшифрованные записи; компьютер показывает Settings
  `enrollment_offer`, телефон сканирует его внутри Settings PWA. Frontend отклоняет
  scan сообщением, что candidate обязан использовать login page, поэтому pairing не
  связывает существующие devices и history union не запускается.
- Причина: `WP-079` моделировал offer только как enrollment нового anonymous device;
  server state не имел exact existing-candidate session/device binding, а frontend
  жёстко разделял authenticated и anonymous scanners.
- Исправление: `WP-082` делает offer mode server-authenticated: anonymous scanner
  сохраняет прежний enrollment, authenticated same-account scanner привязывает
  existing device и после approval обе стороны запускают один resumable history job.

### BUG-075 — Server refresh снова делал уже прочитанное MLS-сообщение недоступным

- Статус: `fixed locally; production rollout pending` (`WP-081`).
- Severity: `critical multi-device history availability`.
- Reproduction: device успешно расшифровывает retained MLS message, затем обычный
  history refresh возвращает тот же opaque server envelope; после epoch advance или
  reload sender key уже удалён, timeline заменяет локально доступный экземпляр на
  «защищённое сообщение недоступно».
- Причина: encrypted local archive сохранял только server ciphertext envelope и не
  фиксировал canonical content после успешного decrypt; для собственного MLS sender
  повторный decrypt по правилам OpenMLS вообще невозможен.
- Исправление: successful decrypt и encrypted outbox делают local AES-GCM
  write-through; identical server refresh сохраняет local content, tombstone его
  удаляет, contradictory envelope fail-closed. Это же является source для bounded
  QR history union.
- Проверка: archive regression покрывает encrypted-at-rest round-trip, refresh,
  contradiction и tombstone; bidirectional transfer regression объединяет независимо
  сохранённые own-sent records двух devices.

### BUG-074 — Installed PWA сама перезагружала active UI после deployment

- Статус: `fixed and production deployed` (`WP-078`, `053bfd7`).
- Severity: `high PWA runtime continuity`.
- Production reproduction: оставить installed macOS PWA открытой во время
  deployment или вернуть её на foreground после deployment; UI внезапно делает
  full reload/remount, что видно как рывок всей картинки.
- Причина: `registerType: 'autoUpdate'` включал Workbox `skipWaiting`/
  `clientsClaim`; Vite PWA handler на updated Service Worker activation вызывал
  `window.location.reload()`. Project coordinator сам вызывал `registration.update()`
  каждую минуту и при foreground resume, поэтому activation быстро обнаруживалась.
- Исправление: prompt-mode install/download и explicit user-controlled activation/reload.

### BUG-073 — Logout одного device делал историю другого device нечитаемой

- Статус: `fixed and production deployed` (`WP-077`, `2caa048`, workflow
  `31721953404`).
- Severity: `critical direct-message history availability`.
- Production reproduction: direct conversation имеет не прочитанные/не закэшированные
  MLS messages на Mac; logout/relogin phone того же account меняет device roster;
  Mac применяет Commit, после чего этот один conversation показывает всю не
  закэшированную историю как недоступную; у peer его independent state/cache читается.
- Причина: OpenMLS group/join создавались с default `max_past_epochs = 0`, а startup
  и durable roster-change path применяли Commit **до** загрузки/локального
  encrypted caching retained messages. Decrypt дополнительно запускал hidden
  reconciliation, поэтом само открытие истории могло уничтожить нужный epoch secret.
- Почему не все chats: MLS state и encrypted content cache раздельны для каждого
  conversation/device; уже открытые cached messages оставались читаемыми.
- Исправление: explicit retained-history drain до epoch advance, decrypt без hidden
  reconciliation и bounded OpenMLS past-epoch window для новых groups.

### BUG-072 — Первый mobile tap по диалогу выглядел как hover без открытия

- Статус: `fixed locally; physical mobile acceptance pending` (`WP-073`).
- Severity: `high mobile conversation navigation usability`.
- Production reproduction: на iOS/Android тапнуть строку диалога; строка получает
  визуальное состояние, но chat pane появляется только после завершения async history
  и crypto refresh, из-за чего пользователь успевает нажать второй раз.
- Причина: mobile pane определялась только route query, который обновлялся после
  `await messenger.selectConversation(...)`; общий `:hover` дополнительно оставлял
  sticky mouse-style feedback на touch browser.
- Исправление: первый tap сразу переводит mobile workspace в optimistic conversation
  pane, блокирует повторный selection до завершения и затем синхронизирует route;
  row hover ограничен `(hover: hover) and (pointer: fine)`, а touch использует
  `touch-action: manipulation` и существующий `:active` press feedback.
- Проверка: frontend regression фиксирует optimistic pane state, cleanup и mouse-only
  hover; physical iOS/Android acceptance остаётся после rollout.

### BUG-071 — Safe area и PWA canvas применялись локально

- Статус: `fixed locally; physical iOS acceptance pending` (`WP-073`).
- Severity: `high installed-PWA navigation usability`.
- Production reproduction: settings content при скролле и форма нового диалога
  заходят под iPhone status bar/notch; после поиска с открытой клавиатурой bottom tabs
  поднимаются над ней; обычный iOS rubber-band на settings открывает белый фон вместо
  фонового цвета текущей светлой темы.
- Причина: top inset принадлежал отдельным chat/list headers вместо общего mobile
  shell; tabs не знали о text-entry state; светлый `theme-color` был жёстко задан как
  белый, а внутренний scroll canvas не фиксировал общий theme background.
- Исправление: mobile shell единолично резервирует top safe area и тем самым задаёт
  границу всех внутренних scrollers/routes; локальные header insets удалены. Text
  entry скрывает bottom tabs; HTML/Nuxt/app/scroll/page layers и PWA `theme-color`
  используют тот же theme canvas (`#f4f2fb` light / `#0a0b10` dark).
- Проверка: CSS regression фиксирует global top inset без list/header duplication и
  keyboard tabs state; theme regression фиксирует одинаковые canvas/system colors.

### BUG-070 — Pixel long-press конфликтовал с записью и кружок наследовал рамку сообщения

- Статус: `fixed locally; physical Android acceptance pending` (`WP-073`).
- Severity: `medium video-note gesture/presentation UX`.
- Production reproduction: удержание camera control на Pixel даёт системный haptic
  long-press и может завершить capture gesture; отправленный круг отображается внутри
  общей прямоугольной message card.
- Причина: pointer/context suppression не закрывала отдельные native touch selection,
  selectstart/drag и touch-callout paths; timeline применял generic bubble chrome ко
  всем сообщениям независимо от presentation metadata.
- Исправление: capture control подавляет только собственные native long-press paths,
  не запрещая выделение текста сообщений; одиночный `video_note` без подписи получает
  frameless bubble variant, а обычные video и сообщения с текстом не меняются.
- Проверка: component tests фиксируют cancelled native gesture events и selection
  class; CSS regression требует touch-callout suppression и прозрачный frameless shell.

### BUG-069 — iOS PWA перекрывала toolbar и переносила composer под вырез

- Статус: `fixed locally; iPhone acceptance pending` (`WP-073`).
- Severity: `high mobile chat usability`.
- Production reproduction: на iPhone 13/iOS 18 в установленной PWA кнопка нового
  чата пересекается со status bar; после фокуса composer и открытия клавиатуры
  видимая часть chat shell смещается, а composer оказывается у верхнего выреза.
- Причина: list toolbar не резервировал `safe-area-inset-top`; viewport plugin
  отслеживал только высоту `VisualViewport`, но не его `offsetTop` и `scroll` event.
- Исправление: mobile shell фиксируется внутри текущего visual viewport по height и
  top offset, bottom tabs привязаны к shell. Первичный локальный inset list toolbar
  затем обобщён в `BUG-071`: верхний safe area теперь принадлежит общему shell.
- Проверка: frontend regression фиксирует safe-area toolbar rules, visual viewport
  offset variable и resize/scroll listeners; повторная проверка на iPhone обязательна.

### BUG-068 — PWA не объясняла отсутствие повторного camera/microphone prompt

- Статус: `fixed locally; installed-PWA acceptance pending` (`WP-073`).
- Severity: `medium video-note availability/UX`.
- Production reproduction: на устройстве, где camera/microphone ещё не запрашивались,
  удержать кнопку кружка; native prompt не появляется, browser сразу возвращает
  permission error. После persisted denial повторный hold имеет тот же симптом.
- Причина: production Nginx отправлял `Permissions-Policy: camera=(), microphone=()`,
  то есть запрещал обе возможности до user permission layer. Для отдельного recovery
  path client также распознавал denial только через realm-sensitive
  `instanceof DOMException` и показывал слишком общий совет.
- Исправление: production policy разрешает camera/microphone только top-level
  same-origin PWA через `(self)`, не делегируя их cross-origin content; deploy-check
  запрещает возврат empty allowlist. Denial классифицируется по стандартному error
  name, а сообщение объясняет persisted denial и повторный hold после настроек.
- Проверка: recorder regression покрывает cross-realm-style `PermissionDeniedError`,
  component regression подтверждает понятный текст, закрытие overlay и повторный
  hold; deployment regression проверяет exact same-origin policy.

### BUG-067 — MLS roster обновлялся только при открытии того же личного чата

- Статус: `fixed locally; QR enrollment extension verified; production rollout pending`
  (`WP-069`, `WP-080`).
- Severity: `critical multi-device E2EE availability`.
- Production reproduction: новый Mac PWA создаёт `blocked/device_roster_changed`, а
  старые валидные leaves остаются online. Пока на одном из них вручную не открыт этот
  же direct, Commit не создаётся; вход offline-собеседника случайно лечит чат, потому
  что его старый leaf становится coordinator.
- Причина: durable `conversation_updated` инвалидировал crypto cache любого
  conversation, но messenger запускал reconcile только для активного. Дополнительно
  message protocol сам инвалидировал READY cache перед каждым envelope и создавал
  bootstrap/KeyPackage request storm при загрузке истории. Оставшийся QR/new-device
  gap: первая crypto identity registration создавала новый capable leaf, но сама не
  публиковала durable roster event; Settings вне chat workspace не запускал enrollment.
- Исправление: startup и sync reset последовательно reconciles все direct chats, а
  обычный durable event — каждый изменившийся direct независимо от active selection.
  READY cache живёт до sync invalidation; server exact-generation gate остаётся
  authoritative и не допускает stale send. `WP-080` атомарно публикует события при
  первой identity registration и запускает target-verified background enrollment из
  QR settings с retention drain до каждого Commit.
- Проверка: два frontend regression теста покрывают cold inactive direct и inactive
  roster event; production metadata доказала, что `Julproh` Welcome создал собственный
  Android leaf и новый Mac отправил v2 сообщение без участия peer.

### BUG-066 — Reload длинного диалога показывал неверное окно и прокручивал к anchor

- Статус: `fixed locally; automated and real-browser verified` (`WP-068`).
- Severity: `high core chat UX/performance`.
- Reproduction: остановиться в середине длинного conversation и перезагрузить PWA либо
  открыть push/deep-link; timeline сначала показывает latest/начало и затем заметно
  прокручивается, а hidden mobile pane иногда окончательно сбрасывает позицию в конец.
- Причина: cold hydrate предпочитал cached latest anchored window; archive умел читать
  только записи перед sequence; CSS включал smooth programmatic scroll; нулевая высота
  скрытой pane интерпретировалась как `atLatest`; route target мог опередить DOM.
- Исправление: bounded window читается до и после anchor, timeline показывается после
  exact restore без smooth animation, zero-height viewport не сохраняется, deep-link
  остаётся pending до target с достаточным контекстом.
- Проверка: 51 focused tests; production Docker build; real browser с 1000 fake rows —
  target `#500` сразу внутри `451..550`, reload сохраняет visible `#512..#517` с
  offset delta 6 px, 100 DOM rows и нулём browser errors. Release OpenMLS/WASM test
  дополнительно расшифровывает 100 v2 envelopes и после reload читает anchored
  `40..90` из encrypted content cache без повторного движения receiver ratchet.

### BUG-065 — iOS PWA наследовала Safari session без локальных MLS-ключей

- Статус: `fixed locally; production iOS acceptance pending` (`WP-067`).
- Severity: `critical multi-device E2EE availability`.
- Production reproduction: Safari на iPhone расшифровывает direct chat, а
  установленная Home Screen PWA остаётся authenticated под тем же server device и
  показывает `not-provisioned`; обычный deploy/reload делает проблему заметной после
  перезапуска Worker.
- Причина: iOS 17.2+ копирует auth cookies в новый Web App container, но не копирует
  IndexedDB. Server identity принадлежит `device_id` из cookie, тогда как отдельная
  PWA не имеет соответствующего `yv-chat-crypto-v1` vault. Приложение верно запрещало
  silent identity replacement, но предлагало только разрушительный logout/login.
- Исправление: password-confirmed in-app re-enrollment вызывает существующий login
  boundary, получает новую device/session cookie только в текущем PWA container и
  запускает обычный MLS provision, не отзывая здоровую Safari session. Password
  очищается до ожидания network; persistent storage запрашивается best-effort.
- Проверка: component regression фиксирует password lifetime; browser adapter
  покрывает persistent/denied/unsupported; существующий backend HTTP flow доказывает,
  что повторный login создаёт второй current device, оставляя первый active.

### BUG-064 — Возврат в открытый чат очищал timeline и терял viewport

- Статус: `fixed locally; automated and real-browser verified` (`WP-066`).
- Severity: `high core chat UX/performance`.
- Reproduction: открыть длинный chat A, остановиться в середине истории, открыть B и
  сразу вернуться в A; сообщения исчезают до повторного IndexedDB/network load, а
  scroll возвращается поздно или к неверному месту.
- Причина: conversation switch всегда сбрасывал reactive window; anchor lookup был
  network-first; 220-ms debounce вычислял anchor уже после смены active conversation.
- Исправление: bounded 12-window RAM cache рисуется синхронно, encrypted IndexedDB
  остаётся cold source, network только reconciles; anchor захватывается при scroll и
  flush-ится до switch, stale async result игнорируется.
- Проверка: unit regressions с искусственно задержанным server; isolated Docker + два
  browser origins, 45 сообщений появились за 47 ms, sequence 16/тот же message ID
  восстановлен за 625 ms с offset delta 14 px; после reconciliation drift и console
  warnings/errors отсутствуют.

### BUG-063 — Параллельная history decrypt повреждала device-local MLS ratchet

- Статус: `fixed locally; production rollout pending`.
- Severity: `critical multi-device E2EE availability`.
- Production reproduction: один READY direct conversation и одна MLS epoch; шесть
  корректных ciphertext полностью читаются на одном device, на втором доступно
  только первое сообщение, остальные помечены corrupt, на третьем весь E2EE runtime
  становится unavailable и send блокируется.
- Причина: history page вызывала `Promise.all` для state-changing OpenMLS decrypt;
  несколько операций одновременно меняли один receiver ratchet и пытались сохранить
  одинаковую следующую IndexedDB revision. Победивший checkpoint мог содержать уже
  продвинутый in-memory ratchet без атомарно сохранённого plaintext остальных записей.
- Исправление: history decrypt выполняется строго в server order, а общий crypto
  runtime сериализует все ratchet mutations и продолжает очередь после bounded error.
- Проверка: release OpenMLS/WASM regression из шести сообщений стабильно падал до
  исправления; теперь вся пачка читается, переживает runtime reload из sealed vault,
  повторно читается из encrypted content cache и receiver успешно отправляет reply.

### BUG-062 — Legacy device без MLS identity ложно блокировал READY direct send

- Статус: `fixed and deployed` (`WP-063`, production run `31591911253`).
- Severity: `critical direct-message availability`.
- Production reproduction: direct generation `READY` содержит все четыре active
  crypto-capable leaves, но у одного участника остаётся второй active Safari device,
  который никогда не регистрировал crypto identity/KeyPackage. Bootstrap считает
  roster актуальным, а каждый message POST возвращает `409`.
- Причина: bootstrap строил required snapshot только из MLS-capable devices и требовал
  минимум один capable leaf на участника; send-time drift gate ошибочно сравнивал
  snapshot со всеми active devices, включая intentional legacy non-leaf.
- Исправление: shared application roster projection используется обеими операциями;
  legacy device игнорируется, но participant без capable leaf блокируется, а device
  с только что зарегистрированной identity требует rotation до следующего send.
- Проверка: красный regression воспроизвёл exact `MLS roster does not match active
  conversation devices`; unit и PostgreSQL tests подтверждают успешный offline send
  до provisioning legacy device и обязательный conflict сразу после provisioning.

### BUG-061 — Restart/deploy мог отключить отправку на всех existing devices

- Статус: `fixed, automated and production-like browser verified` (`WP-062`).
- Severity: `critical authentication/E2EE availability`.
- Reproduction: перезагрузить два browser devices одного аккаунта во время API
  restart/container recreation; UI возвращается в READY без crypto warning, но
  отправка не доходит до message endpoint. Password login создаёт новый device и
  временно восстанавливает работу.
- Причины: transient `502` ошибочно считался logout; deploy одновременно пересоздавал
  API/frontend при auto-update PWA; failed decrypt старого MLS ciphertext из эпохи
  до enrollment уничтожала runtime без немедленного sealed restore; два replacement
  devices попеременно создавали `blocked/device_roster_changed` generations; любой
  server `409` ложно отображался как identity conflict.
- Исправление: только `401` очищает подтверждённую session; transient bootstrap
  bounded-retry-ится, API становится healthy до frontend rollout; failed mutation
  автоматически откатывается к durable crypto checkpoint; immutable blocked roster
  переиспользуется всеми новыми devices, пока previous READY leaf не координирует
  Commit; generic conflict получил честный UI label.
- Проверка: API остановлен, оба клиента reload-нуты в окно `502`, API поднят снова;
  обе session/device identity сохранились, оба devices отправили v2 сообщения, peer
  расшифровал их, device/generation counters не выросли.

### BUG-060 — Pixel показывал квадратную PWA icon внутри белого круга и серый splash

- Статус: `fixed, automated/browser/production verified` (`WP-059`, `59495f0`,
  production run `31577182322`).
- Severity: `high install/brand UX`.
- Reproduction: установить production PWA из Chrome на Pixel; launcher показывает
  белую системную окружность, внутри которой остаётся отдельный midnight square с
  уменьшенным line mark; generated splash использует серое полотно и ту же квадратную
  картинку вместо цельного brand surface.
- Причина: production HTML не содержит `<link rel="manifest">`, хотя сам файл
  доступен по URL. Chrome поэтому создаёт fallback home-screen surface вместо
  manifest-aware install и не применяет объявленные `maskable`/`background_color`.
  Старые `icon-v2-*` URL и radial maskable canvas дополнительно мешают обновлению и
  делают квадрат видимым на fallback splash.
- Ожидаемое исправление: explicit manifest link, новые versioned URLs, отдельные
  transparent `any` и opaque solid full-bleed `maskable`, exact match maskable
  canvas/manifest background, safe-zone regression и проверенный reinstall flow.
- Production verification: HTML manifest-link присутствует, manifest содержит только
  `v3` 192/512 `any`/`maskable`, assets доступны; API/Nginx/соседние domains healthy.

### BUG-059 — Cached directory не видел только что активированного пользователя

- Статус: `open, captured during WP-057 browser acceptance`.
- Severity: `medium account/group UX`.
- Reproduction: admin открывает messenger и сохраняет directory snapshot, затем в
  другом tab активирует приглашённого пользователя; reload/chat startup восстанавливает
  snapshot и делает cursor sync, но форма новой группы не показывает active account.
  Чистый browser origin без snapshot сразу показывает пользователя.
- Причина: account create/activation не публикует directory sync event, а cache-first
  startup при успешном snapshot не выполняет authoritative directory refresh.
- Ожидаемое исправление: после cache paint directory обязательно reconciled с API
  либо account lifecycle публикует bounded user-directory invalidation; offline startup
  по-прежнему использует snapshot.

### BUG-058 — Attachment StreamingResponse терял rotated session cookie

- Статус: `fixed, automated/browser/production verified` (`WP-057`, `09177e7`,
  production run `31556674459`).
- Severity: `critical authentication availability`.
- Reproduction: attachment GET попадает в окно credential rotation;
  `authenticate_request` выставляет новый cookie на injected `Response`, после чего
  route возвращает другой `StreamingResponse`. Новый `Set-Cookie` не попадает клиенту,
  а server уже хранит новый digest; после previous-token grace дальнейшие запросы
  получают unauthorized/replay handling.
- Ожидаемое поведение: фактический streaming response переносит все auth boundary
  `Set-Cookie`, и следующий запрос с обновлённым credential остаётся valid.

### BUG-057 — Фото открывалось вне PWA и получало unauthorized

- Статус: `fixed, automated/browser/production verified` (`WP-057`, `09177e7`,
  production run `31556674459`).
- Severity: `high group-media usability`.
- Reproduction: нажать group photo в установленной standalone PWA; обычный
  `<a target="_blank">` может открыть внешний browser context/cookie partition без
  текущей PWA session, и attachment endpoint отвечает `401`.
- Ожидаемое поведение: PWA получает bytes через credentialed application gateway,
  показывает фото во встроенной gallery, а file download использует краткоживущий
  Blob URL без навигации на protected endpoint.

### BUG-056 — Concurrent retry attachment upload мог оставить orphan blob

- Статус: `fixed, full-CI and production verified` (`WP-056`, `5135a50`).
- Severity: `medium storage correctness`.
- Reproduction: два запроса одного device одновременно загружают разные HTTP body с
  одинаковым `client_attachment_id`; оба проходят ранний idempotency lookup.
- Ожидаемое поведение: один metadata row/opaque blob, compatible retry получает тот
  же результат, incompatible retry получает `409`, лишний blob удаляется.
- Причина: ранняя проверка до streaming write не сериализует конкурентные requests.
- Исправление: после write uploader row блокируется, client ID повторно читается
  `FOR UPDATE`, quota считается под той же serialization boundary, лишний object
  удаляется до возврата результата/ошибки.

### BUG-055 — Existing media volume мог остаться недоступным non-root backend

- Статус: `fixed, full-CI and production verified` (`WP-056`, `5135a50`).
- Severity: `high deployment availability`.
- Reproduction: named volume уже создан Docker как root-owned directory, новый API
  image запускается UID 65532 и пытается создать `/data/media/<prefix>`.
- Ожидаемое поведение: deploy повторяемо подготавливает persistent volume, не меняя
  host nginx и не требуя root API process.
- Причина: ownership из Dockerfile применяется к image layer, но не гарантируется
  для уже существующего mounted volume.
- Исправление: bounded one-shot `media-init` с `CHOWN/FOWNER`, без network/ports и с
  drop остальных capabilities; API/cleanup ждут его успешного завершения.

### BUG-054 — Stable connection status постоянно съедал высоту messenger shell

- Статус: `fixed, frontend checks verified` (`WP-055`).
- Severity: `medium UX`; после успешного health probe приложение постоянно
  показывало «Соединено» и резервировало отдельную верхнюю grid-строку.
- Reproduction: открыть authenticated shell при доступном API; после перехода
  monitor в `connected` баннер остаётся, а chat viewport короче на status/safe-area.
- Ожидаемое поведение: transient/offline состояния видимы поверх интерфейса,
  подтверждённый `connected` скрыт и не влияет на геометрию shell.
- Причина: `ConnectionStatus` безусловно рендерил все состояния, а
  `.product-shell` всегда включал `--connection-bar-height` в rows.
- Проверка: component regression переключает checking/connected/offline, CSS shell
  использует один full-height row на desktop и mobile.

### BUG-053 — Потеря conversation checkpoint требовала logout/login

- Статус: `fixed, full-CI and production rollout verified` (`WP-054`, `01ef0ac`).
- Severity: `critical availability`; после deploy/reload existing non-coordinator
  device получал READY bootstrap HTTP 200, но не мог отправлять direct MLS v2 message.
- Reproduction: sealed `yv-chat-crypto-v1` snapshot содержит действующий OpenMLS group,
  а запись этого conversation в `yv-chat-conversation-crypto-v1` отсутствует/сброшена;
  server возвращает READY generation без нового Welcome, client начинает catch-up с 0
  и трактует существующий leaf как конфликт.
- Причина: reconciliation не имел read-only способа сопоставить сохранённый local
  epoch/roster с server generation. Logout/login маскировал дефект созданием нового
  `device_id`, KeyPackage и Welcome, а не ремонтом старого устройства.
- Security invariant: checkpoint можно восстановить только по exact conversation,
  epoch и полному roster; при отсутствии/несовпадении private state direct chat
  остаётся fail-closed без v1 downgrade.
- Проверка: real WASM/Worker regression восстанавливает потерянный control checkpoint
  и применяет следующий Commit без logout/login; mismatch/missing-group tests остаются
  blocked. CI `31549397608` и production deploy `31549397629` green.

### BUG-052 — Direct generation could omit a participant with no capable device

- Статус: `fixed and full-CI verified; production rollout pending`.
- Severity: `critical security/availability`; incremental enrollment filtered active
  devices without crypto identity, but did not require at least one capable device for
  every direct participant. A self-only READY roster could therefore accept a message
  that the other user could never decrypt later.
- Исправление: generation remains `blocked/missing_identity` until every active member
  has at least one active crypto identity. Extra legacy devices do not block a member
  who already has another capable device.
- Tests: absent peer identity blocks without consuming packages; one capable device
  plus an extra legacy device remains valid and claims only the peer package.

### BUG-051 — Full direct roster rotation caused bootstrap 422

- Статус: `fixed and production-verified in 194090f`.
- Severity: `critical`; existing direct conversation became unable to send when every
  device from the latest READY MLS generation had been revoked and both users logged
  in from replacement devices.
- Reproduction: current generation has a revoked coordinator, latest READY roster has
  no active leaves, both replacement devices have identities and available
  KeyPackages; `POST /crypto/bootstrap` returns 422.
- Причина: full-roster recovery selected the current replacement device as coordinator,
  but also left it in `added_device_ids`; bootstrap then attempted to bind the
  coordinator's own KeyPackage, violating the domain invariant.
- Исправление: coordinator is always excluded from Welcome/KeyPackage targets,
  including recovery from an entirely revoked previous roster; regression covers two
  replacement devices and proves only the peer package is claimed.
- Data impact: message ciphertext/history is not modified; failed transactions did not
  persist partial generations or consume packages.

### BUG-050 — Direct recipient badge оставался stale после Welcome catch-up

- Статус: `fixed, browser- and production-verified in WP-050`.
- Severity: `high`; второй device успешно применял Welcome и расшифровывал новое
  direct v2 сообщение, но UI продолжал показывать «E2EE недоступно» из состояния,
  полученного до завершения sender bootstrap.
- Причина: incoming `message_created` запускал exact-version history decrypt, который
  reconciliation-ил MLS state внутри adapter, но presentation crypto phase повторно
  обновлялась только для `conversation_updated`.
- Исправление: после active message catch-up `useMessenger` повторно запрашивает
  authoritative conversation crypto state. Group path остаётся no-op и не вызывает
  MLS endpoint. Regression моделирует `pending → message_created → ready`.
- Проверка: production-like recipient применил Welcome, расшифровал direct v2, после
  rebuild/reload warning отсутствует; browser console и backend 5xx logs пусты.

### BUG-049 — Revoke/relogin оставлял устройства на разных MLS generations

- Статус: `fixed`, production `WP-049`, verified 2026-08-12.
- Severity: `critical`; после завершения всех sessions один новый device не мог
  дочитать roster history, а другой шифровал новым client message со старой
  generation binding и получал HTTP 409 (`Конфликт идентификатора`).
- Причины: ready generation кэшировалась без обязательной сверки перед crypto
  operation; catch-up считал generation до enrollment конфликтом вместо skip;
  Welcome acknowledgement ошибочно разрешался только пока generation остаётся
  current, хотя новый device обязан последовательно догнать несколько generations.
- Исправление: encrypt/decrypt сначала invalidates cached generation и single-flight
  reconcile-ит server state; pre-enrollment generations пропускаются; Welcome exact
  device можно идемпотентно подтвердить для historical generation.
- Security: server по-прежнему отклоняет новый ciphertext со старой generation/epoch;
  revoked leaf не получает возможность продолжать future messaging.
- Production: immutable release `fb650ae` deployed; health/container checks green,
  новых HTTP 500/traceback в post-deploy backend logs не обнаружено.

### BUG-048 — Retry blocked crypto bootstrap падал на unique constraint

- Статус: `fixed`, production `WP-049`, verified 2026-08-12.
- Severity: `critical`; UI показывал недоступную защищённую группу, а повторный
  `POST .../crypto/bootstrap` завершался HTTP 500.
- Причина: первый request корректно создавал generation `blocked/missing_identity`,
  но same-device/same-request retry находил idempotency record и не возвращал его.
  Затем use case пытался вставить новую generation с той же парой
  `(coordinator_device_id, bootstrap_request_id)`, и PostgreSQL отклонял её по
  `uq_conversation_crypto_bootstrap_request`.
- Исправление: exact retry немедленно materialize-ит существующую generation любого
  статуса; request, уже связанный с другой conversation, по-прежнему даёт typed
  conflict. Regression повторяет blocked request и требует одну generation/commit.
  После terminal blocked frontend заранее сохраняет новый operation ID: следующий
  reconciliation может продолжить bootstrap, если недостающий device уже прошёл
  provisioning, вместо бесконечного повтора исторического blocked результата.
- Отдельное ожидаемое состояние: `missing_identity` не является миграционной
  потерей ключей. Production-аудит конкретного legacy conversation показал 11
  non-revoked devices, из которых только 3 уже имели MLS identity. Legacy devices
  без identity теперь не входят в required MLS roster и не блокируют capable
  devices; после первого provisioning они добавляются следующим roster Commit.
  `missing_identity` сохраняется как fail-closed состояние только для current device,
  которое пытается координировать bootstrap до собственного provisioning.
- Production: GitHub Actions run `31539053027` полностью green, release `fb650ae`
  deployed; повторных unique constraint/HTTP 500 в post-deploy logs нет.

### BUG-047 — Layout мог уничтожить MLS runtime во время cache-first восстановления

- Статус: `verified` в production-like two-origin browser acceptance `WP-047`.
- Severity: `critical`; live MLS v2 обмен работал, но после reload оба сообщения
  отображались как «Защищённое сообщение недоступно на этом устройстве».
- Условия воспроизведения: два чистых browser origin/device создают direct
  conversation, обмениваются MLS v2 сообщениями, затем отправитель перезагружает
  active conversation с encrypted local archive.
- Причина: layout lifecycle и messenger startup одновременно владели одним
  `DeviceCryptoSession`. Layout перед каждым same-device `initialize()` сначала
  вызывал `dispose()`, поэтому мог остановить Worker между cache hydration и
  `unprotectMessage`; два одинаковых `GET crypto-identity` в access-log подтвердили
  конкурирующие initialization paths.
- Исправление: same-account lifecycle переиспользует idempotent/single-flight
  `DeviceCryptoSession.initialize`; dispose выполняется только при исчезновении
  authenticated account либо unmount.
- Проверка: два browser origin/device повторно показывают исходное и ответное MLS
  v2 сообщение после reload; warning/console errors отсутствуют. Unit regression
  требует отсутствие dispose перед same-account initialize.

### BUG-046 — Device roster мог измениться раньше создания следующей MLS generation

- Статус: `fixed`, ожидает multi-device browser acceptance.
- Найдено в: `WP-047`, аудит revoke/logout и фоновой outbox отправки.
- Severity: `critical`; старая generation оставалась READY в коротком окне до
  клиентского reconciliation и server проверял только наличие sender leaf.
- Исправление: каждый новый v2 send сравнивает exact required-device snapshot с
  фактическими non-revoked MLS-capable devices всех active members. Любой capable
  drift даёт conflict, legacy non-leaf без identity не участвует в MLS roster.
  Explicit device revoke/logout дополнительно создают durable `conversation_updated`
  для всех active участников и realtime wake-up после commit.
- Проверка: негативный send test добавляет новое active device после READY generation
  и подтверждает отказ; revoke test проверяет per-recipient sync и notifications.

### BUG-045 — Offline device не мог применить несколько Commit или rejoin после remove/re-add

- Статус: `fixed`, ожидает multi-device browser acceptance.
- Найдено в: `WP-047`, reconnect/re-add release-gate audit.
- Severity: `critical`; клиент принимал только текущую generation и требовал ровно
  `local + 1`, а повторный Welcome конфликтовал с сохранённой group того же UUID.
- Исправление: authorized `/crypto/updates` возвращает ordered READY generations,
  где current device входит в immutable roster. Client последовательно checkpoint-ит
  Commit, а Welcome после доказанного generation gap вызывает explicit rejoin:
  старую group удаляет OpenMLS, новый state сохраняется только после valid Welcome.
  При ошибке runtime уничтожается и восстанавливает последний sealed snapshot.
- Проверка: application tests покрывают ordered filtering и ack crash resume;
  native и release-WASM проходят add → remove → future decrypt denial → same-device
  re-add/rejoin → successful decrypt.

### BUG-044 — Текущий OpenMLS WASM не помещался в стандартный Workbox precache limit

- Статус: `fixed`, ожидает installed-PWA acceptance.
- Найдено в: `WP-047`, production Nuxt build immutable `/crypto/v5/` и `/crypto/v6/`.
- Severity: `high`; build завершался ошибкой, а исключение WASM из app shell снова
  сделало бы crypto runtime зависимым от сети после установки/перезапуска PWA.
- Причина: release WASM вырос до 2.16 MiB после membership operations, а Workbox по
  умолчанию принимает в precache не более 2 MiB.
- Исправление: локальный явный limit поднят до 3 MiB; rolling v1–v5 исключены, а
  только binding-compatible v6 JS/WASM входит в текущий service worker precache.
- Проверка: production build содержит 51 precache entry и Makefile проверяет exact
  v6 WASM path в `sw.js`.

### BUG-043 — Старый MLS outbox мог пережить rotation без точной server binding

- Статус: `fixed`, ожидает multi-device browser acceptance.
- Найдено в: `WP-047`, аудит group mutation и offline retry.
- Severity: `critical`; шифротекст, созданный до смены roster, мог быть повторно
  отправлен после готовности новой generation, если server проверял лишь `READY`.
- Исправление: protocol v2 требует immutable `crypto_generation_id + crypto_epoch`
  во frontend outbox/API/domain/PostgreSQL. Backend сравнивает их с current READY
  generation и sender leaf; response scope тоже обязан вернуть exact binding.
- Идемпотентность: exact retry уже принятого envelope возвращает прежний receipt
  после rotation, но новый client message со старой binding отклоняется.
- Проверка: backend negative tests покрывают missing/stale/substituted binding и
  retry после supersede; frontend tests покрывают persistence и exact gateway args.

### BUG-042 — Параллельная подготовка истории могла повторно bootstrap-ить MLS group

- Статус: `fixed`, ожидает browser acceptance.
- Найдено в: `WP-047`, проверка initial history из 100 сообщений.
- Severity: `critical`; второй concurrent bootstrap получал `GroupAlreadyExists` и
  fail-closed уничтожил бы активный runtime после успешного первого bootstrap.
- Причина: timeline готовит bounded page через `Promise.all`, а каждый v2 adapter
  независимо запускал server reconciliation одной conversation.
- Исправление: authenticated `DeviceCryptoSession` single-flight-ит reconciliation
  по conversation, разделяет один promise между всеми decrypt и кэширует только
  подтверждённый `ready` до explicit invalidation/device-session dispose.
- Проверка: 20 параллельных вызовов выполняют один server GET и один Welcome join;
  повторный read не вызывает сеть, explicit invalidation проверяет generation снова.

### BUG-041 — Повторное открытие MLS сообщения выглядело бы как повреждение

- Статус: `fixed`, ожидает production E2E retest.
- Найдено в: `WP-047`, аудит v2 cutover.
- Severity: `critical`; после первого decrypt история на этом device могла стать
  недоступной при повторном render/reload.
- Условия воспроизведения: обработать MLS PrivateMessage, checkpoint-нуть receive
  ratchet, затем повторно подготовить тот же transport envelope из local archive.
- Причина: OpenMLS намеренно отвергает повтор как replay, а UI до v2 хранил только
  ciphertext и вызывал decrypt при каждом render.
- Исправление: Worker сначала читает encrypted device-local content cache; первый
  decrypt/protect атомарно записывает content cache вместе с новым sealed MLS state
  одной IndexedDB transaction. Replay protection не отключалась.
- Проверка: release WASM test повторно читает собственное/полученное сообщение до и
  после runtime reload без второго ratchet advance; vault test проверяет отсутствие
  plaintext в raw IndexedDB ciphertext.

### BUG-040 — OpenMLS runtime не доходил до регистрации устройства

- Статус: `fixed`, ожидает retest affected device.
- Найдено в: production после `WP-045`.
- Severity: `high`; все новые устройства оставались без crypto identity.
- Симптом: после каждого открытия PWA отображалось «Криптомодуль этого устройства
  не готов», а Network показывал только повторяющийся
  `GET /api/v1/devices/current/crypto-identity` → `404`.
- Первая подтверждённая причина: `404` корректно запускал первичное provisioning, но production CSP не
  содержал `script-src 'wasm-unsafe-eval'`. Браузер загружал Worker, JS glue и WASM
  с HTTP 200, затем запрещал компиляцию WebAssembly; поэтому локальный sealed state
  не создавался и обязательный `PUT` регистрации не выполнялся.
- Исправление: chat-only host Nginx CSP разрешает узкий `'wasm-unsafe-eval'`,
  сохраняя запрет более широкого `'unsafe-eval'`; deploy-check фиксирует оба
  инварианта. Соседние vhost `yoowee.ru` и `s3.yoowee.ru` не меняются.
- Повторный production retest после CSP всё ещё показал общий
  `runtime-unavailable`, хотя Worker/JS/WASM отвечали `200`. Тот же production build
  отдельно прошёл в чистом Firefox весь `Worker → WASM → DeviceBootstrap →
  non-extractable WebCrypto key → IndexedDB sealed state` path. Значит второй сбой
  локален для активного PWA/Workbox cache или профиля, а не требует Rust container.
- Второе исправление: Worker сначала перешёл на immutable `/crypto/v3/`, а текущий
  KeyPackage-pool binding — на `/crypto/v4/`, исключая
  mixed cached JS/WASM; `/crypto/v1/` сохранён на rolling window. Import, invalid
  binding, WASM init, Worker crash/protocol/timeout теперь показываются раздельно,
  не раскрывая raw exception или private state.
- Backend/WASM production smoke после deploy подтвердил `crypto-identity 200`, JS
  и WASM v3 `200 application/wasm`; остаётся retest именно affected browser profile.
- Приёмка: после применения vhost и полного перезапуска PWA один первоначальный
  `GET 404` должен сопровождаться успешным `PUT 200`; следующие запуски получают
  `GET 200`, а криптомодуль переходит в `ready`.

### BUG-039 — Device crypto warning не объясняет причину и безопасное восстановление

- Статус: `fixed`, ожидает user retest конкретного device.
- Найдено в: production user report после `WP-045`.
- Severity: `high` для security UX; crypto path корректно остаётся fail closed.
- Условия воспроизведения: authenticated startup получает Worker/vault/registration
  failure, в частности server registration при отсутствующем local IndexedDB state.
- Ожидаемое поведение: показать bounded человекочитаемую причину и для irrecoverable
  binding failure предложить явное переподключение с новым backend device.
- Фактическое поведение: все причины схлопываются в бесконечное «Криптомодуль не
  готов / Повторить», хотя retry не исправляет потерянный local key.
- Причина: lifecycle state сохранял только `unavailable`, отбрасывая typed
  `DeviceCryptoError`/network category.
- Исправление: commit `249e3dc` сохраняет bounded issue category; transient network/runtime/storage
  оставлять retryable, а missing/corrupt/conflicting identity направлять через
  explicit logout → новый login/device без silent key replacement.
- Проверка: 126 Vitest; production deploy `249e3dc` healthy, окончательная причина
  пользовательского device будет видна после полного reopen установленной PWA.

Physical Pixel acceptance для `BUG-033`/`BUG-034` ожидает пользовательского retest
после production deploy и uninstall/reinstall старой установки.

## Формат записи

### BUG-NNN — Краткое название

- Статус: `open` / `investigating` / `fixed` / `verified`.
- Найдено в: commit или workplan ID.
- Severity: `critical` / `high` / `medium` / `low`.
- Условия воспроизведения: точные шаги и входные данные.
- Ожидаемое поведение: что должно происходить.
- Фактическое поведение: что происходит.
- Причина: заполняется после диагностики.
- Исправление: commit и краткое описание.
- Проверка: тест или команда, подтверждающая fix.

## Resolved

### BUG-106 — Native auth scroll уходил под системную status bar

- Статус: `fixed, released and Pixel 9 AVD verified in 417fbfc / v1.0.1`.
- Severity: `medium mobile usability`.
- Причина: Android edge-to-edge margin contract оставался `auto`, а auth page
  использовала document scroll без native safe viewport.
- Исправление: Android margins принудительно согласованы с edge-to-edge, native root
  получает platform class, а auth scrollport ограничен safe-area только в Capacitor.
- Проверка: Pixel 9 Android 17/API 37 screenshots не имеют status/navigation overlap;
  web/PWA CSS path не изменён, frontend `384 passed`, lint/typecheck и PWA build зелёные.

### BUG-105 — Signed Android не мог войти и локально отклонял production QR

- Статус: `fixed, production and published v1.0.1 verified in 417fbfc`.
- Severity: `critical native availability`.
- Причина: production не разрешал exact local WebView origins, Capacitor HTTP bridge
  не синтезировал browser `Origin`, а release bundle не получал trusted QR origins.
- Исправление: exact origins добавлены без wildcard; native transport передаёт
  `X-YV-Native-Origin`, который server учитывает только при отсутствии обычного
  `Origin`; native build fail-closed валидирует API/Android/iOS QR origin set.
- Проверка: скачанный GitHub APK `v1.0.1` на Pixel 9 дошёл до credential validation:
  UI показал «Неверное имя пользователя или пароль», production log вернул
  `POST /api/v1/auth/login -> 401` вместо `403`; QR/parser/build regression tests,
  backend negative-origin tests и оба production PWA origins зелёные.

### BUG-104 — Native push migration не проходила backend lint gate

- Статус: `fixed and production verified in 57c7533`.
- Severity: `low code quality, high deployment impact`.
- Reproduction: отправить native push/Capacitor release на `main`; CI run
  `32535085178` проходит fresh migration, затем backend Ruff останавливается на
  `E501` в downgrade constraint cleanup.
- Expected: repository lint/format gate проходит до production verification.
- Actual: одна строка migration имела длину `102 > 100`, поэтому первый CI/deploy
  gate безопасно не позволил изменить production.
- Root cause: migration была функционально проверена, но итоговый backend
  Ruff lint/format не был повторён после последнего изменения строки downgrade.
- Исправление: constraint cleanup отформатирован canonical Ruff layout.
- Проверка: Ruff lint/format, mypy и полный backend suite зелёные (`292 passed`,
  `12 skipped`); CI `32535216880` и production deploy `32535216896` прошли, API и
  frontend healthy на immutable commit `57c7533`.

### BUG-053 — Второй device существующего участника не мог войти в READY direct MLS

- Статус: `fixed, full-CI and production verified in f69a191`.
- Severity: `critical availability`; новый Android device успешно регистрировал
  crypto identity/KeyPackage, но `POST /crypto/bootstrap` возвращал HTTP 422 и UI
  оставался в fail-closed состоянии «Личный диалог недоступен».
- Production reproduction: conversation `d2e0a3c9-3dcc-4737-a7c9-1fbffd28c84e`
  имел READY generation 19 с двумя старыми leaves; второй device пользователя стал
  третьим capable active device, но не был добавлен в current roster.
- Причина: server правильно выбирал coordinator из предыдущего READY roster, однако
  claim нового KeyPackage ошибочно записывал request device как claiming device.
  Для нового телефона target и claimant совпадали, поэтому domain invariant
  «device cannot claim its own KeyPackage» завершал bootstrap как 422.
- Дополнительный lifecycle gap: регистрация нового crypto identity не создавала
  durable wake-up для старого coordinator, поэтому pending roster update мог ждать
  ручного открытия диалога на нужном старом leaf.
- Browser acceptance дополнительно воспроизвёл PostgreSQL deadlock при одновременном
  wake-up нескольких старых leaves; все roster mutations теперь используют единый
  порядок `conversation → actor device → generation/packages/required rows`.
- Исправление: новый device публикует idempotent blocked announcement без package
  claim; любое прежнее leaf становится actual coordinator, durable/realtime events
  доводят generation до READY, а generation-number gap не путается с MLS epoch gap.
- Проверка: local two-origin acceptance прочитал новое post-enrollment сообщение на
  обоих devices; GitHub CI/deploy успешны, production `f69a191` healthy без свежих
  `422/500`. Исходный 422 rollback не изменил generation 19, packages или messages.

### BUG-038 — Authenticated PWA не запускала device crypto lifecycle

- Статус: `verified`.
- Найдено в: E2EE release-gate audit, `WP-045`.
- Severity: `high`.
- Условия воспроизведения: войти или перезагрузить authenticated PWA после
  реализации sealed OpenMLS vault и server identity registry.
- Ожидаемое поведение: current device restore/provision/register выполняется
  автоматически, server public response exact сравнивается и KeyPackage проверяется
  consumer-side перед любым MLS use.
- Фактическое поведение: plugin экспортировал несвязанные manual use cases, но ни
  layout, ни auth orchestration их не вызывали; HTTP claim parser проверял только
  shape/length/base64, а не OpenMLS signature/ciphersuite/leaf binding.
- Причина: Worker runtime и server delivery были реализованы отдельными vertical
  slices без завершающего authenticated application use case.
- Исправление: `InitializeDeviceCrypto` реализует server-first restore-or-provision
  policy, exact public comparison и Worker validation; authenticated layout запускает
  scoped runtime и показывает fail-closed warning. Rust/WASM validator проверяет
  canonical IDs, credential, key, fingerprint, package ref, OpenMLS signature,
  version/ciphersuite и отсутствие trailing bytes.
- Проверка: native Rust и real release WASM tests отвергают substitution/corruption;
  application tests запрещают silent reprovision при registered missing state и
  проверяют exact registration/claim validation calls.

### BUG-037 — Outbox старого login-device мог повторить сообщение под новым device scope

- Статус: `verified`.
- Найдено в: security/idempotency review, `WP-044`.
- Severity: `high`.
- Условия воспроизведения: server commit успешен, но local outbox ack не завершён;
  затем пользователь входит заново и получает новый backend device, после чего PWA
  читает прежнюю user-scoped запись.
- Ожидаемое поведение: envelope одного sender device никогда не отправляется от имени
  другого; retry использует ту же backend uniqueness pair.
- Фактическое поведение: первоначальный adapter был scoped только по
  `owner_user_id + client_message_id`, тогда как backend idempotency scoped по
  `(sender_device_id, client_message_id)`; повтор после нового login мог создать
  второй server message.
- Причина: current `/me` не передавал session `device_id`, и local outbox не связывал
  запись/AAD/query с device.
- Исправление: `/api/v1/me` возвращает authenticated `device_id`; outbox DTO,
  compound key/index, AES-GCM AAD, use cases, flush и receipt reconciliation требуют
  exact owner+device scope. Записи старого device сохраняются, но не переотправляются
  и не удаляются неявно.
- Проверка: backend HTTP test связывает `/me.device_id` с последним login principal;
  IndexedDB test доказывает изоляцию одинакового client ID между devices, а delivery
  tests требуют совпадения receipt sender device.

### BUG-036 — Неотправленное сообщение терялось после reload/restart

- Статус: `verified`.
- Найдено в: local-first send audit, `WP-044`.
- Severity: `high`.
- Условия воспроизведения: отправить текст при network failure, затем закрыть или
  перезагрузить PWA до успешного повторного POST.
- Ожидаемое поведение: exact protected envelope durable сохраняется до HTTP,
  остаётся видимым и повторяется с тем же `client_message_id`.
- Фактическое поведение: старый `send()` создавал ID/envelope только в RAM и сразу
  вызывал API; после exception/reload никакой recoverable queue entry не оставалось.
- Причина: отсутствовали outbox application port/use cases и persistent adapter.
- Исправление: `WP-044` добавил bounded encrypted IndexedDB outbox, explicit states,
  retry/backoff/manual retry, reconnect flush и authoritative receipt reconciliation.
- Проверка: Vitest моделирует network failure, persisted `sending`, restart и
  successful exact retry; оба POST имеют одинаковые ID/protocol/ciphertext, entry
  удаляется только после authoritative message попал в timeline/archive.

### BUG-035 — Список чатов повторно загружался с нуля при каждом входе

- Статус: `verified`.
- Найдено в: production Pixel PWA QA, `WP-043`.
- Severity: `medium`.
- Условия воспроизведения: перейти из settings/admin обратно на `/chat` при уже
  синхронизированном account.
- Ожидаемое поведение: encrypted local snapshot отображается немедленно, затем
  применяется cursor catch-up; full list APIs нужны только при reset/change.
- Фактическое поведение: новый `useMessenger` всегда начинал с `listSync(0)` и
  параллельно заново вызывал directory/conversations/read/delivery endpoints.
- Причина: локально был реализован только message archive, но не messenger snapshot.
- Исправление: `WP-043` добавил typed encrypted snapshot port/codec/IndexedDB adapter
  и cache-first bootstrap от persisted sync cursor.
- Проверка: Vitest подтверждает local render, `listSync(8)` и отсутствие повторных
  directory/conversations/history/read/delivery list calls; corrupt/tampered storage
  fail closed. Physical production navigation остаётся acceptance check.

### BUG-034 — Android launcher показывал квадратную icon artwork внутри маски

- Статус: `fixed`, physical verification pending.
- Найдено в: production Pixel PWA QA, `WP-043`.
- Severity: `medium`.
- Условия воспроизведения: установить PWA из Chrome на Pixel с круглой launcher mask.
- Ожидаемое поведение: отдельный opaque maskable asset заполняет системную форму,
  знак остаётся внутри minimum safe-zone без baked square/card silhouette.
- Фактическое поведение: launcher визуально воспринимался как квадратная картинка,
  неровно вложенная в круглую рамку.
- Причина: install artwork не имел отдельного канонического transparent/maskable
  generation contract и versioned manifest URL для новой установки.
- Исправление: `WP-043` добавил SVG mark без platform shape, transparent `any`,
  full-bleed opaque `maskable`, 40% safe-zone и versioned v2 URLs.
- Проверка: raster dimension/alpha/source tests проходят; старую Pixel PWA нужно
  удалить и установить заново, затем визуально проверить circle crop.

### BUG-033 — Gesture navigation area и pull-to-refresh ломали Android PWA shell

- Статус: `partially fixed; Chrome-owned navigation bar background remains`.
- Найдено в: production Pixel PWA QA, `WP-043`.
- Severity: `high`.
- Условия воспроизведения: открыть установленную Chrome PWA на Pixel, использовать
  gesture navigation и потянуть root вниз у верхней границы internal scroll.
- Ожидаемое поведение: app surface непрерывно закрашен под gesture pill; системный
  pull-to-refresh не запускается, обновление контролируется PWA lifecycle.
- Фактическое поведение: область под gesture pill имела чужой фон, а browser refresh
  мог перезагрузить приложение и сбросить transient UI state.
- Причина: root не запрещал overscroll default action; дополнительно ошибочно
  предполагалось, что manifest/meta `theme-color` или CSS safe-area могут управлять
  нижним Android system navigation surface установленного Chrome WebAPK.
- Исправление: `WP-043` задаёт root `overscroll-behavior: none`, отдельные internal
  scroll containers и safe-area geometry; `WP-064` синхронизирует status-bar theme.
  Однако нижний navigation bar остаётся platform/Chrome-owned и не принимает цвет
  сайта через standard PWA API.
- Проверка: pull-to-refresh/layout contract tests проходят; production Pixel retest
  подтвердил чёрную подложку под gesture handle. Telegram-like exact control требует
  отдельного Android TWA/APK wrapper с native edge-to-edge/navigation-bar policy либо
  принятия platform rendering для обычной installed PWA.

### BUG-030 — Существующая история длиннее 100 сообщений загружалась не полностью

- Статус: `verified`.
- Найдено в: storage/history audit, `WP-041`.
- Severity: `high`.
- Условия воспроизведения: открыть после login conversation, в котором до текущего
  client sync baseline уже существует более 100 сообщений.
- Ожидаемое поведение: UI сначала получает bounded latest page, а более старую
  историю догружает стабильными cursor pages без unbounded DOM/RAM.
- Фактическое поведение: gateway запрашивал только первые 100 rows с
  `after_sequence=0`; bootstrap не продолжал pagination, а уже существующие rows
  после сотой не обязательно были представлены новыми sync events.
- Причина: transport имел только forward catch-up cursor и не имел latest/before
  history page contract или encrypted local message archive.
- Исправление: `WP-042` добавил отдельный latest/before use case/repository/HTTP
  contract, encrypted IndexedDB archive, incremental load-older, 300-message UI
  window и явный return-to-latest flow.
- Проверка: application + HTTP regressions с 205 pre-existing envelopes получают
  `106..205`, `6..105`, `1..5`; frontend orchestration повторяет те же страницы без
  пропусков/дублей, IndexedDB tests проверяют encryption, tamper и bounded retention.

### BUG-032 — CI сравнивал platform-dependent WASM binary byte-for-byte

- Статус: `verified`.
- Найдено в: GitHub Actions `CI #8`, production rollout после `WP-041`.
- Severity: `high`.
- Условия воспроизведения: сгенерировать browser WASM package одинаковыми pinned
  Rust/wasm-bindgen версиями на macOS и Linux.
- Ожидаемое поведение: CI проверяет pinned toolchain, release compilation, required
  public API и отсутствие forbidden debug/private exports.
- Фактическое поведение: internal Rust closure hashes и итоговый WASM отличались
  между host platforms, поэтому `git diff --exit-code` отклонял совместимый package.
- Причина: byte identity ошибочно использовалась как cross-platform semantic gate.
- Исправление: Linux CI по-прежнему пересобирает package, но проверяет non-empty WASM,
  required sealed-state API и отсутствие private snapshot exports; pinned toolchain,
  lockfile, clippy/tests и sensitive-feature gate сохранены.
- Проверка: local crypto `make ci` и повторный GitHub Actions run.

### BUG-031 — HTTP security tests зависели от реальной даты expiry cookie

- Статус: `verified`.
- Найдено в: GitHub Actions `CI #8`, production rollout после `WP-041`.
- Severity: `high`.
- Условия воспроизведения: запустить suite после `2026-08-11T15:00:00Z`.
- Ожидаемое поведение: application time полностью задаётся injected test Clock, а
  реальный httpx cookie jar не считает только что выданную cookie истёкшей.
- Фактическое поведение: фиксированное `NOW=12:00Z` и absolute lifetime 3 часа
  превратили cookie в expired ровно в 15:00Z; 20 HTTP/WebSocket тестов получили 401.
- Причина: доменное тестовое время одновременно попало в реальный HTTP `Expires`.
- Исправление: module-scoped UTC clock берётся при старте suite и остаётся
  детерминированным для всех application assertions; PostgreSQL setup дополнительно
  flush-ит parent users до child devices.
- Проверка: 16 HTTP/realtime regressions и полный PostgreSQL suite — `199 passed`.

### BUG-029 — Длинный timeline мог растягивать document и сдвигать messenger chrome

- Статус: `verified`.
- Найдено в: user PWA QA, `WP-041`.
- Severity: `high`.
- Условия воспроизведения: открыть chat с длинным списком диалогов/сообщений на
  desktop или mobile и изменить высоту visual viewport программной клавиатурой.
- Ожидаемое поведение: document остаётся размером с viewport; независимо скроллятся
  list/timeline, header/composer/navigation сохраняют координаты.
- Фактическое поведение: shell и message grid задавали в основном `min-height`,
  поэтому intrinsic content мог увеличивать grid/document; composer и global tabs
  конкурировали за mobile viewport.
- Причина: у grid ancestors не было полного `height/min-height: 0/overflow` contract,
  а mobile conversation не отделялся от top-level navigation slot.
- Исправление: bounded `100dvh` product shell, `height: 100%` + `min-height: 0` на
  chat ancestors, internal overflow containers и URL-backed focused conversation,
  который скрывает global tabs. Timeline scroll coordinator не прыгает вниз при
  входящем сообщении во время чтения истории.
- Проверка: CSS/Vue tests и physical geometry: desktop `1440×900`, mobile
  `390×844`, keyboard-sized `390×500`; document равен viewport, composer имеет
  `bottom=viewport height`, scroll меняет только timeline.

### BUG-028 — Presence терялся при новом диалоге уже подключённых пользователей

- Статус: `verified`.
- Найдено в: multi-client production QA, `WP-039`.
- Severity: `medium`.
- Условия воспроизведения: Alice и Bob открывают WebSocket до существования общего
  conversation, затем один из них создаёт direct conversation.
- Ожидаемое поведение: оба клиента после durable conversation update видят актуальный
  online state; одно устройство пользователя не выключает остальные.
- Фактическое поведение: initial snapshot был пуст, а `conversation_updated` запускал
  только cursor catch-up. Новый conversation не получал presence до reconnect; UI
  дополнительно всегда рисовал зелёный connection dot независимо от socket state.
- Причина: presence snapshot отправлялся только один раз после `hello`; visual
  connection indicator не был связан с lifecycle `onOpen/onClose`.
- Исправление: transport отправляет новый authorized snapshot после
  `conversation_updated`, typed realtime service публикует
  connecting/connected/reconnecting/stopped, UI отображает эти состояния.
- Проверка: backend HTTP/WebSocket regressions покрывают creation-after-connect и две
  сессии одного пользователя; frontend tests проверяют lifecycle и честный label.

### BUG-026 — Mobile navigation следовала за высотой document

- Статус: `verified`.
- Найдено в: user mobile QA, `WP-039`.
- Severity: `medium`.
- Условия воспроизведения: сравнить короткую и длинную authenticated page при ширине
  до 840 px.
- Ожидаемое поведение: bottom navigation остаётся у нижней границы visual viewport и
  учитывает safe area.
- Фактическое поведение: `.mobile-tabs` имела `position: relative` и была второй grid
  row, поэтому bar следовала за document flow и меняла положение с длиной page.
- Причина: shell резервировал nav как content row вместо viewport UI.
- Исправление: fixed `inset-inline/bottom` bar с общей `--mobile-tabs-height` и
  зарезервированным content inset.
- Проверка: Vitest фиксирует CSS contract; physical viewport `390×844` показал
  одинаковые `top=782/bottom=844` для короткой страницы, длинной страницы и после
  scroll на 600 px.

### BUG-025 — Client VPN fake-IP обрывал TLS до origin

- Статус: `verified`.
- Найдено в: user Firefox screenshot и production diagnosis перед `WP-038`.
- Severity: `high`.
- Условия воспроизведения: client proxy/DNS возвращает для `chat.yoowee.ru`
  `198.18.0.111`, но не устанавливает tunnel к реальному origin.
- Ожидаемое поведение: client достигает public origin и завершает validated TLS.
- Фактическое поведение: Firefox показывает `PR_END_OF_FILE_ERROR`; TLS ClientHello
  не получает корректный ответ.
- Причина: `198.18.0.0/15` — synthetic benchmarking/fake-IP range, а VPS origin имеет
  другой public address; сбой происходит до host Nginx.
- Исправление: client VPN/proxy должен корректно tunnel domain либо исключить его из
  fake-IP DNS; certificate validation не отключается.
- Проверка: server loopback SNI согласовал TLS 1.3 с certificate `chat.yoowee.ru`,
  origin health ответил `200`, а server/public DNS отличался от client fake-IP.

### BUG-027 — Production container gateway нарушал общий host ingress

- Статус: `verified`.
- Найдено в: production после `WP-036`; диагностировано и устранено в `WP-038`.
- Severity: `critical`.
- Условия воспроизведения: на VPS одновременно работает общий системный Nginx для
  `yoowee.ru`/`s3.yoowee.ru`/`chat.yoowee.ru` и отдельный production
  `yv-chat-gateway-1`; после container lifecycle/reload часть доменов перестаёт
  отвечать, а остановка gateway восстанавливает соседние vhost.
- Ожидаемое поведение: один системный Nginx владеет public `80/443`, а yv-chat не
  влияет на ingress других проектов.
- Фактическое поведение: контейнер `ca1386492b46` мешал общему ingress; после его
  остановки `yoowee.ru` и `s3.yoowee.ru` восстановились, но chat получал `502`,
  потому что старый vhost всё ещё смотрел в gateway `127.0.0.1:18080`.
- Причина: лишний production proxy-hop имел собственный lifecycle/DNS state и делал
  availability чата и общего ingress зависимой от второго Nginx. Это также
  воспроизводило `BUG-024` при смене IP API.
- Исправление: production Compose больше не содержит gateway; host Nginx напрямую
  разделяет API/WebSocket `127.0.0.1:18081` и frontend `127.0.0.1:18082`. Оба bind
  доступны только с loopback, API доверяет проверенному bridge peer
  `172.30.243.1/32`, старый gateway точечно удалён.
- Проверка: direct/public API и frontend отвечают `200`, корректный unauthenticated
  WebSocket upgrade достигает application и получает `403`, 40 параллельных health
  requests проходят, public listeners принадлежат host Nginx, `18080` отсутствует;
  все восемь исходных `infra-*` container ID сохранились и остаются `Up`.

### BUG-024 — Gateway сохранял устаревший IP пересозданного API

- Статус: `verified`.
- Найдено в: production commit `1c8ffc058459baaab7fe714dd7524de4ce8e7d7c`,
  `WP-036` operational diagnosis.
- Severity: `critical`.
- Условия воспроизведения: deploy пересоздаёт `yv-chat-api-1`, но неизменившийся
  `yv-chat-gateway-1` продолжает работать без reload/recreate.
- Ожидаемое поведение: `/api/v1/*` всегда направляется в текущий healthy API container.
- Фактическое поведение: frontend `/` отвечал `200`, но login, `/me` и health получали
  `502`; API собственный healthcheck при этом оставался `healthy`.
- Причина: обычный `proxy_pass http://api:8000` разрешался Nginx один раз при старте и
  сохранял прежний Docker IP после Compose replacement API.
- Исправление: gateway использует Docker embedded DNS с runtime variable
  `proxy_pass` для API/frontend; live config применён через syntax-check и graceful
  reload без перезапуска соседних services.
- Проверка: isolated network принудительно сменила API container IP и сохранила
  non-502 response после DNS TTL; live public health отвечает `200`.

### BUG-023 — PWA update мог разделить версии crypto JS и WASM

- Статус: `verified`.
- Найдено в: `WP-034`, production PWA build inspection.
- Severity: `high`.
- Условия воспроизведения: обновить release, когда fixed-path generated JS уже новый,
  а service worker/browser cache продолжает отдавать старый WASM или не имеет его
  offline.
- Ожидаемое поведение: binding и binary обновляются одной согласованной PWA revision.
- Фактическое поведение: исходный Workbox glob precache содержал только три entry и
  исключал `.wasm`; unversioned crypto URL не выражал compatibility boundary.
- Причина: default PWA asset glob не включал WASM и provider package ещё не был частью
  production frontend.
- Исправление: package размещён под `/crypto/v1/`, `.wasm` включён в explicit Workbox
  glob, build gate проверяет WASM, Worker chunk и precache entry.
- Проверка: production Nuxt build содержит 40 precache entries, включая versioned JS,
  WASM и hashed Worker; physical Chromium smoke загрузил их same-origin.

### BUG-022 — Worker response parser сохранял неожиданные поля

- Статус: `verified`.
- Найдено в: `WP-034`, trust-boundary review.
- Severity: `high`.
- Условия воспроизведения: Worker ошибочно возвращает валидные public identity fields
  вместе с дополнительным `ciphertext`/vault field.
- Ожидаемое поведение: main thread принимает только exact public DTO schema.
- Фактическое поведение: первоначальный structural validator проверял обязательные
  поля, но возвращал исходный object с extras.
- Причина: validator был type predicate, а не reconstructing decoder.
- Исправление: request/response/error/result используют exact-key validation, identity
  decoder строит новый bounded DTO, malformed message закрывает все pending requests.
- Проверка: Vitest отклоняет response с лишним ciphertext и malformed raw error.

### BUG-021 — `window.crypto` делал sealing несовместимым с Worker

- Статус: `verified`.
- Найдено в: `WP-033`, generated binding review перед Worker integration.
- Severity: `high`.
- Условия воспроизведения: вызвать `sealState` из dedicated Worker, где `window`
  отсутствует.
- Ожидаемое поведение: WebCrypto доступен через Worker-safe global scope.
- Фактическое поведение: первоначальный adapter получал `web_sys::window().crypto()` и
  завершался `SealingFailed` вне Window context.
- Причина: browser runtime ошибочно отождествлялся с DOM Window.
- Исправление: Rust/WASM получает `globalThis.crypto` через `js_sys::global`, сохраняя
  exact `Crypto`/`CryptoKey` validation.
- Проверка: wasm clippy/release build, Node 24 real-WASM tests и Chromium Worker smoke.

### BUG-020 — Cleanup process пытался публиковать в изолированный realtime hub

- Статус: `verified`.
- Найдено в: `WP-028`, composition review отдельного cleanup process.
- Severity: `medium`.
- Условия воспроизведения: запустить TTL cleanup отдельным Compose service и создать
  automatic tombstone.
- Ожидаемое поведение: deletion гарантирован durable sync; realtime является только
  best-effort ускорением внутри API process.
- Фактическое поведение: первоначальный use case принимал process-local notifier и
  после commit публиковал в hub, в котором нет browser connections.
- Причина: ручной delete и automatic cleanup ошибочно получили одинаковый
  post-commit delivery path, хотя работают в разных OS processes без Redis.
- Исправление: cleanup пишет только atomic recipient sync events; reconnect и
  30-second HTTP fallback доставляют deletion корректно. Manual HTTP delete сохраняет
  post-commit realtime publish в API process.
- Проверка: Dishka composition, application tests и production topology review;
  frontend durable hint path остаётся cursor-based и идемпотентным.

### BUG-019 — Alembic revision не помещался в `alembic_version.version_num`

- Статус: `verified`.
- Найдено в: `WP-027`, offline SQL review migration `0013`.
- Severity: `high`.
- Условия воспроизведения: применить первоначальный revision ID
  `0013_conversation_delivery_states` к стандартной Alembic version table с
  `VARCHAR(32)`.
- Ожидаемое поведение: migration фиксирует новый head атомарно.
- Фактическое поведение: 33-символьный ID не помещался бы в version column и
  откатил production migration.
- Причина: descriptive revision ID не был проверен против физического ограничения
  Alembic version table.
- Исправление: ID сокращён до `0013_delivery_states`; добавлен static graph test на
  single head, unique IDs и максимум 32 символа.
- Проверка: pytest migration invariant и Alembic upgrade/downgrade SQL generation.

### BUG-018 — CORS preflight не разрешал существующие PUT endpoints

- Статус: `verified`.
- Найдено в: `WP-027`, HTTP transport audit при добавлении delivery acknowledgement.
- Severity: `medium`.
- Условия воспроизведения: обращаться к read/delivery PUT endpoint из разрешённого
  dev origin с CSRF header, вызывающим browser preflight.
- Ожидаемое поведение: explicit CORS policy разрешает тот же method, который
  зарегистрирован versioned API.
- Фактическое поведение: `allow_methods` содержал GET/POST/PATCH/DELETE, но не PUT.
- Причина: read-state route появился после первоначального bootstrap allowlist.
- Исправление: PUT добавлен в explicit method allowlist; same-origin production
  policy и CSRF/Origin authorization не ослаблены.
- Проверка: backend HTTP suite и FastAPI composition/type checks.

### BUG-017 — Reconnect мог оставить peer в ложном offline после race

- Статус: `verified`.
- Найдено в: `WP-026`, аудит concurrent `last unsubscribe ↔ new subscribe`.
- Severity: `medium`.
- Условия воспроизведения: последняя старая session удаляет subscription, новая
  session успевает создать `0 → 1` и отправить online до завершения offline publish.
- Ожидаемое поведение: итоговый UI state соответствует наличию новой live session.
- Фактическое поведение: без reconciliation запоздавший offline мог прийти после
  нового online и остаться последним transition.
- Причина: hub transition атомарен, но authorized audience lookup/publish намеренно
  выполняется вне hub lock и может пересекаться с новым connection lifecycle.
- Исправление: после offline publish transport повторно проверяет hub; если user уже
  снова online, публикуется corrective idempotent online transition.
- Проверка: hub multi-device tests подтверждают first/last semantics, frontend
  presence store идемпотентен, reconnect snapshot остаётся authoritative reset.

### BUG-016 — Realtime package re-export создавал bootstrap import cycle

- Статус: `verified`.
- Найдено в: `WP-025`, local production-image smoke.
- Severity: `high`.
- Условия воспроизведения: запустить новый backend image после re-export
  `PublishTyping` из `application.realtime.__init__`.
- Ожидаемое поведение: FastAPI bootstrap импортирует realtime ports/use cases и
  запускает healthy process.
- Фактическое поведение: container перезапускался с `ImportError` о partially
  initialized module.
- Причина: `ports.realtime → realtime.events` сначала инициализировал package
  `__init__`, тот импортировал `realtime.typing`, а typing снова импортировал
  `ports.realtime.RealtimeNotifier`.
- Исправление: package `__init__` экспортирует только event primitives без обратной
  port dependency; provider, transport и tests импортируют typing use case из
  конкретного cohesive модуля.
- Проверка: import contracts/unit suite и повторный production-image health smoke.

### BUG-015 — Ephemeral typing hint запускал бы ненужный durable sync

- Статус: `verified`.
- Найдено в: `WP-025`, расширение frontend realtime closed union.
- Severity: `medium`.
- Условия воспроизведения: передать новый `typing` frame в прежний общий callback,
  который запускал `/sync` для любого события кроме `ping`.
- Ожидаемое поведение: ephemeral typing обновляет только bounded transient state и
  не создаёт cursor-sync traffic.
- Фактическое поведение: исходный lifecycle различал только heartbeat и общий
  durable wake-up, поэтому новый event автоматически попадал бы в catch-up branch.
- Причина: до появления первого ephemeral event realtime union не требовал явной
  классификации delivery semantics.
- Исправление: parser выдаёт discriminated `TypingRealtimeFrame`, lifecycle
  направляет его отдельному `TypingIndicatorService`, а durable branch остаётся
  единственным источником `/sync` wake-up.
- Проверка: Vitest подтверждает typing callback без увеличения catch-up calls,
  expiry/stop dedup и socket-disconnect cleanup.

### BUG-014 — Собственные отправленные сообщения учитывались как unread

- Статус: `verified`.
- Найдено в: `WP-024`, проверка server-derived unread semantics.
- Severity: `medium`.
- Условия воспроизведения: отправить сообщение через API и запросить read summary до
  отдельного foreground mark-read от клиента.
- Ожидаемое поведение: sender уже видел timeline при отправке, поэтому его новое
  сообщение не увеличивает собственный unread counter.
- Фактическое поведение: первоначальный batch count считал все message rows после
  cursor, а send use case не продвигал cursor отправителя.
- Причина: send и read-state были реализованы как независимые application operations
  без server invariant «send implies read through allocated sequence».
- Исправление: `SendOpaqueMessage` в той же transaction монотонно обновляет shared
  sender cursor и добавляет durable `read_receipt` каждому active recipient; exact
  retry остаётся без новых events.
- Проверка: application и PostgreSQL integration tests подтверждают sender cursor,
  exact retry, concurrent sequence allocation и recipient event counts.

### BUG-013 — Скрытый haptics checkbox расширял mobile settings viewport

- Статус: `verified`.
- Найдено в: `WP-022`, in-app browser QA при viewport 390×844.
- Severity: `medium`.
- Условия воспроизведения: открыть `/settings` на ширине 390 px и сравнить
  `documentElement.scrollWidth` с `clientWidth`.
- Ожидаемое поведение: карточки и скрытые form controls не создают горизонтальный
  scroll.
- Фактическое поведение: общий `input { width: 100% }` применялся к абсолютно
  позиционированному прозрачному checkbox внутри switch и расширял страницу до
  395 px.
- Причина: visually hidden native control не имел собственного bounded размера.
- Исправление: input/textarea получили `min-width: 0`, а switch checkbox — явный
  доступный 1×1 px box без pointer events.
- Проверка: повторная production-build QA показала `scrollWidth === clientWidth
  === 390`, zero overflowing elements и пустой warning log.

### BUG-012 — Invite fragment попадал в Vue Router warning как CSS selector

- Статус: `verified`.
- Найдено в: `WP-020`, local browser smoke `/activate#token=<secret>`.
- Severity: `high`.
- Условия воспроизведения: открыть activation URL с one-time secret в fragment при стандартном Vue Router scroll behavior.
- Ожидаемое поведение: fragment не отправляется серверу, немедленно очищается из address bar и не появляется в console/logs.
- Фактическое поведение: до mount activation page router пытался использовать полный `#token=...` как CSS selector и включал его в development warning.
- Причина: default hash scroll logic не различал navigation anchors и credential-bearing fragments.
- Исправление: custom Nuxt `router.options.ts` перехватывает `#token=` и возвращает top position без selector lookup; page затем потребляет и очищает fragment.
- Проверка: новый browser tab очистил URL до `/activate`; его dev logs содержат только Vite/Vue informational entries и не содержат token/warning.

### BUG-011 — Appleboy SCP transport завершался до remote deploy без диагностируемой причины

- Статус: `verified`.
- Найдено в: `WP-019`, GitHub Actions run `31451487597` для `a06e056`.
- Severity: `high`.
- Условия воспроизведения: verify и оба GHCR build jobs зелёные, затем `appleboy/scp-action@v1` завершается exit code 1 до появления versioned artifacts на VPS.
- Ожидаемое поведение: SSH readiness проверяется до resource-heavy builds, artifacts копируются через pinned host identity, затем запускается remote deploy.
- Фактическое поведение: opaque action annotation не показывала публично ничего кроме exit code; remote script не запускался, server stack не менялся.
- Причина: transport boundary не имел отдельного проверяемого SSH preflight и полагался на opaque third-party SCP action; после его замены диагностика также выявила неверный `DEPLOY_KEY` fingerprint.
- Исправление: non-secret target зафиксирован как `devuser@chat.yoowee.ru:22`, host ED25519 key pinned; отдельный job проверяет `DEPLOY_KEY`/SSH до build, а deploy использует native `ssh/scp` и передаёт GHCR token только через stdin.
- Проверка: production workflow `31452613018` прошёл `deployment-config`, artifact copy, remote migration и health-checked rollout; четыре `yv-chat-*` containers healthy, public HTTPS API отвечает.

### BUG-010 — Deploy verify запускал PostgreSQL integration tests без schema

- Статус: `verified`.
- Найдено в: `WP-019`, GitHub Actions run `31451233832` для `c12d94d`.
- Severity: `high`.
- Условия воспроизведения: push в `main` поднимает свежий PostgreSQL service, задаёт `TEST_DATABASE_URL` и запускает `make ci` без предварительного Alembic upgrade.
- Ожидаемое поведение: deploy verify повторяет backend CI и выполняет все PostgreSQL integration tests против актуальной schema.
- Фактическое поведение: обычные backend/frontend/compose CI jobs были зелёными, а deploy `verify` падал на шаге `make ci`; build/deploy корректно оставались skipped.
- Причина: отдельный backend CI применял `uv run alembic upgrade head`, а агрегированный deploy verify пропустил этот шаг для своей независимой fresh database.
- Исправление: deploy workflow явно применяет Alembic migrations после frozen dependency install и до `make ci`.
- Проверка: local workflow/YAML checks и повторный production workflow должны показать зелёные verify/integration tests перед build/deploy.

### BUG-009 — Gateway loopback port не активировался на internal-only network

- Статус: `verified`.
- Найдено в: `WP-018`, production-like Docker smoke.
- Severity: `critical`.
- Условия воспроизведения: gateway подключён только к Compose network с `internal: true`, хотя `HostConfig.PortBindings` содержит `127.0.0.1:18082`.
- Ожидаемое поведение: host loopback принимает HTTP и только gateway имеет published port.
- Фактическое поведение: container был healthy, но Docker не создавал активный `NetworkSettings.Ports` binding; host curl получал connection refused.
- Причина: internal-only network не предоставляла gateway edge path для published port в проверяемом Docker runtime.
- Исправление: gateway подключён к отдельной non-internal edge network и одновременно к internal private network; остальные services остаются только private.
- Проверка: production Compose `ps` показывает `127.0.0.1:18082->80/tcp`, оба health endpoints отвечают, API/frontend/PostgreSQL ports не опубликованы.

### BUG-008 — Frontend называл любой неожиданный HTTP error потерей сети

- Статус: `verified`.
- Найдено в: `WP-016`, browser smoke с rejected Origin.
- Severity: `medium`.
- Условия воспроизведения: auth endpoint возвращает 403 или malformed response вместо network exception.
- Ожидаемое поведение: offline UX показывается только при `ApiError.kind=network`; HTTP rejection получает нейтральную retry/error формулировку.
- Фактическое поведение: все ошибки кроме 401 переводили auth state в `offline` и вводили пользователя в заблуждение.
- Причина: первоначальный auth error mapper различал только unauthorized и общий fallback.
- Исправление: network, 401 и прочие HTTP/invalid-response outcomes отображаются раздельно без раскрытия server detail.
- Проверка: Vitest воспроизводит 403 и подтверждает отсутствие сообщения «Сервер недоступен».

### BUG-007 — Frontend bootstrap мог пропустить sync event между snapshot и cursor

- Статус: `verified`.
- Найдено в: `WP-016`, test initial snapshot/cursor ordering.
- Severity: `high`.
- Условия воспроизведения: resource list завершается, затем другой device создаёт сообщение, после чего frontend запрашивает stream cursor и принимает его без применения события.
- Ожидаемое поведение: любое событие либо уже входит в snapshot, либо приходит последующим cursor catch-up.
- Фактическое поведение: первоначальный порядок `snapshot → current cursor` создавал окно для безвозвратно пропущенного события.
- Причина: cursor использовался как отметка после загрузки ресурсов, а не как baseline до snapshot.
- Исправление: startup сначала фиксирует stream cursor, затем получает resource snapshot и poll выполняет catch-up строго после baseline; reset также фиксирует cursor до полного reload.
- Проверка: Vitest проверяет порядок вызовов и получение `message_created` с cursor после baseline.

### BUG-006 — Sync events одного пользователя могли менять причинный порядок

- Статус: `verified`.
- Найдено в: `WP-014`, retention-gap application test.
- Severity: `high`.
- Условия воспроизведения: передать несколько pending events одного user одним append.
- Ожидаемое поведение: cursors сохраняют порядок application operation.
- Фактическое поведение: первоначальная реализация сортировала события по случайному UUID `event_id`.
- Причина: deadlock-safe сортировка recipients ошибочно включала event ID.
- Исправление: user IDs сортируются для стабильного lock order, input order внутри каждого user stream сохраняется.
- Проверка: pagination/retention tests подтверждают cursors `1,2,3` в причинном порядке.

### BUG-005 — Alembic повторно применял naming convention к имени check constraint

- Статус: `verified`.
- Найдено в: `WP-010`, PostgreSQL upgrade `0006 -> 0007`.
- Severity: `medium`.
- Условия воспроизведения: вызвать `op.drop_constraint` с уже форматированным именем `ck_security_events_event_type_allowed` при активной naming convention.
- Ожидаемое поведение: migration заменяет допустимый набор typed security events.
- Фактическое поведение: Alembic строил несуществующее имя с двойным `ck_security_events_` и транзакционно откатывал migration.
- Причина: существующее физическое имя не было помечено как уже отформатированное convention.
- Исправление: drop/create используют `op.f(...)`, исключая повторное преобразование имени.
- Проверка: `0006↔0007` и чистый `base→head` проходят на PostgreSQL.

### BUG-004 — Healthcheck endpoint обходил versioned API prefix

- Статус: `verified`.
- Найдено в: `WP-005`, проверка HTTP transport contract.
- Severity: `low`.
- Условия воспроизведения: запросить healthcheck и сравнить path с обязательным `/api/v1` prefix.
- Ожидаемое поведение: публичный endpoint доступен как `/api/v1/health`.
- Фактическое поведение: bootstrap endpoint оставался на `/api/health`.
- Причина: healthcheck был создан до фиксации versioned API contract.
- Исправление: router, Compose healthcheck, README и tests переведены на `/api/v1/health`.
- Проверка: HTTP test и OpenAPI image smoke test подтверждают `/api/v1/health`.

### BUG-003 — `uv run` не запускался под непривилегированным пользователем container

- Статус: `verified`.
- Найдено в: `WP-003`, финальный backend image smoke test.
- Severity: `high`.
- Условия воспроизведения: запустить `uv run alembic heads` внутри backend image под настроенным `USER 65532:65532`.
- Ожидаемое поведение: operational `uv run` commands выполняются без root privileges.
- Фактическое поведение: `uv` пытался создать `/.cache/uv` и завершался с `Permission denied`.
- Причина: у numeric runtime user нет домашнего каталога, default cache path оказался недоступен, а обычный `uv run` дополнительно пытался синхронизировать dev dependencies в root-owned `.venv`.
- Исправление: после frozen build-time sync runtime image переключает cache на отдельный `/tmp/uv-runtime-cache` и задаёт `UV_NO_SYNC=1`, используя готовое read-only окружение.
- Проверка: финальный image под `65532:65532` успешно выполняет `uv run alembic heads`.

### BUG-002 — Backend image не содержал Alembic migration environment

- Статус: `verified`.
- Найдено в: `WP-003`, Docker migration smoke test.
- Severity: `high`.
- Условия воспроизведения: собрать backend image и выполнить внутри него `uv run alembic heads` или production migration.
- Ожидаемое поведение: image содержит `alembic.ini` и все migration scripts, поэтому может проверить и применить schema revision.
- Фактическое поведение: runtime image содержал application package, но не Alembic config/migrations.
- Причина: `backend/Dockerfile` копировал только `pyproject.toml`, lockfile и `src/`.
- Исправление: в image явно копируются `alembic.ini` и каталог `migrations/`.
- Проверка: clean backend image успешно выполнил `uv run alembic heads` и показал `0002_account_activation (head)`.

### BUG-001 — Frontend image не собирался из чистого Docker context

- Статус: `verified`.
- Найдено в: `WP-002`, проверка bootstrap Dockerfile.
- Severity: `medium`.
- Условия воспроизведения: выполнить clean `docker build` для `frontend/`.
- Ожидаемое поведение: Nuxt PWA production image успешно собирается.
- Фактическое поведение: generated `.nuxt` types не знали о PWA module, затем typecheck завершался ошибкой.
- Причина: `npm ci` запускал `nuxt prepare` до копирования `nuxt.config.ts` в build stage.
- Исправление: dependency install выполняется с `--ignore-scripts`, затем после `COPY . .` явно запускаются `npm run postinstall` и `npm run build`.
- Проверка: clean `docker build -t yv-chat-frontend:wp002-check frontend` завершён успешно, PWA service worker сгенерирован.
