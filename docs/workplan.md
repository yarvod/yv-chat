# Текущий workplan

## WP-155 — Комнаты звонков: backend комнат и гостевого доступа

Статус: **реализовано локально, ожидает PostgreSQL-проверки в CI и коммита**.
Backlog: `BL-086`, slice 1. Решение: [ADR-0007](adr/0007-call-rooms-guest-access.md).

Цель: durable часть комнат. Владелец создаёт комнату со ссылкой, меняет настройки,
перевыпускает ссылку, удаляет комнату и отзывает доступ гостей. Гость по секрету из
ссылки получает гостевую cookie и статус «ждёт одобрения». Живого звонка, WebSocket и
одобрения в этом slice нет.

1. Domain: `CallRoom` (название ≤ 80, `link_version` ≥ 1, `max_participants` 2..4,
   необязательный `expires_at`) и `CallRoomGuest` (имя 1..40, digest доступа,
   `link_version`, срок, `admitted_at`, `revoked_at`).
2. Application `call_rooms`: создать, список своих, изменить настройки,
   перевыпустить ссылку (по флагу отозвать гостей старых версий), удалить, список
   доступов, отозвать гостя, войти по ссылке, прочитать гостевой доступ по cookie,
   очистить просроченные гостевые доступы и комнаты. Порты репозиториев, Unit of Work
   и генератор секретов. Чужая комната неотличима от несуществующей.
3. Infrastructure: модели `call_rooms`/`call_room_guests` с CHECK, миграция
   `0031_call_rooms`, SQLAlchemy-репозитории, вход блокирует строку комнаты.
4. Presentation `/api/v1/call-rooms`: владелец — сессия, мутации с CSRF; вход по
   ссылке — точный `Origin`, cookie `__Host-yv_call_guest`; `GET guest-access`.
5. Settings и `.env.example`: срок гостевого доступа, лимит комнат на владельца,
   лимит ожидающих гостей, имя гостевой cookie. Очистка в существующем процессе
   cleanup. Локальный Nginx: rate limit на вход.

Тесты: domain (границы, переходы), application с fakes (секрет один раз, только
digest, лимиты, чужая комната, перевыпуск, отзыв, срок, неактивный владелец,
очистка), HTTP (CSRF, Origin, атрибуты cookie, отсутствие секрета/digest в ответах,
гостевая cookie не открывает `/api/v1/me`, `/api/v1/users`, `/api/v1/conversations`),
граф миграций, метаданные моделей, DI-граф.

Не входит: координатор, WebSocket, одобрение гостя, TURN для гостей, frontend,
production Nginx.

Готовность: `make ci` проходит; ADR, backlog, architecture и `.env.example`
обновлены.

Результат локальной проверки: backend ruff/format/import contracts/mypy чистые,
pytest 349 passed, 13 skipped (12 прежних PostgreSQL-тестов и новый
`tests/integration/test_call_rooms.py` без `TEST_DATABASE_URL`; Docker локально не
запущен). Миграция `0031_call_rooms` проверена офлайн-рендером SQL и графом Alembic;
`fresh database → upgrade head` и конкурентный вход под блокировкой строки выполнятся
в CI. `docs-check`, `deploy-check` проходят. Frontend, crypto и `compose-check` не
запускались: frontend/crypto не менялись, `compose-check` требует Docker.
