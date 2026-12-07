# Текущий workplan

## WP-160 — Комнаты звонков: production rollout

Статус: **развернуто** 2026-12-08 (`1302870`, workflow `47937060289`); Nginx-лимит
применён, production-проверки пройдены. Физическая проверка звонка в комнате ожидается.
Backlog: `BL-086`, slice 5. Решение: [ADR-0007](adr/0007-call-rooms-guest-access.md).

Цель: выпустить комнаты (`WP-155`–`WP-158`) в production без изменения личных звонков.

1. Ветка комнат перенесена на `main` с `WP-159`; backend, frontend, audit и docs
   проверки проходят.
2. Исправить находки pre-release ревью (`BUG-168`): исправлено, тесты добавлены.
3. Host Nginx: отдельная зона `yv_chat_call_room_join_per_ip` (10 r/m, burst 5) и
   `client_max_body_size 4k` для `= /api/v1/call-rooms/join` в общем snippet обоих
   доменов; бэкап, `nginx -t`, reload.
4. Деплой из `main`: workflow применяет миграцию `0031_call_rooms`, PostgreSQL-тесты
   комнат выполняются в verify.
5. Проверка в production: health обоих доменов, `alembic current`, анонимный список
   комнат `401`, вход с неверной ссылкой `404`, лимит Nginx `429`, сокет комнаты без
   Origin закрывается.

Не входит: мини-панель поверх мессенджера, сохранение ссылки комнаты между
перезагрузками, нативный WebSocket комнат в Capacitor (не проверялся).

Готовность: деплой успешен, проверки production пройдены, rollout записан в
`docs/deployment.md`. Физическая проверка звонка в комнате ожидается.
