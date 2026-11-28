# Текущий workplan

## WP-153 — Стабильная доставка MLS: staged Commit, окно out-of-order, перехват pending

Статус: **реализовано локально, `make ci` проходит; коммит и rollout ожидаются**.
Backlog: `BL-FIX-080`. Дефекты: `BUG-152`–`BUG-156`.

1. Rust/OpenMLS v11: настроить `SenderRatchetConfiguration` для новых групп и
   поднять сохранённую конфигурацию существующих групп через `set_configuration`
   в state-changing операциях. Добавить `stageInitialMembers`,
   `stageMembersUpdate`, `confirmPendingCommit`, `discardPendingCommit`; при
   применении чужого Commit очищать свой pending Commit. Pending Commit переживает
   seal/restore, v11 открывает snapshots v10. Пакет `/crypto/v11/`, v10 остаётся
   rolling-compatibility asset.
2. Frontend runtime/Worker: закрытые envelopes для stage/confirm/discard с тем же
   durability barrier. Reconcile координатора: stage → checkpoint с базовой READY
   generation → finalize → confirm. Вытеснение → discard → базовое READY состояние
   → повторный reconcile. Crash recovery по сохранённому checkpoint. Старый
   merge-нутый checkpoint вытесненной generation → `local-state-lost`.
3. Frontend messaging: перешифрование outbox после 409 «conversation encryption is
   not ready» с тем же `clientMessageId`; sync до flush в `poll()`; retention drain
   с сохранённого курсора; сериализованная расшифровка чата по возрастанию sequence
   и заполнение разрыва перед последней страницей; одна попытка расшифровки.
4. Backend: подтверждённый лист перехватывает pending generation через
   `CONVERSATION_CRYPTO_PENDING_TAKEOVER_SECONDS` (120 s по умолчанию);
   вытесненный координатор получает `conversation_updated`.

Тесты: Rust (окно, апгрейд конфигурации, stage/confirm/discard, seal/restore,
сценарий без раскола), release WASM v11 в Node, reconcile с fakes для вытеснения и
crash recovery, outbox/drain/ordering, backend takeover и negative cases.

Не входит: восстановление уже отколовшегося устройства без перелогина, звонки и UI
загрузки (следующие workplans).

Готовность: `make ci` проходит, v11 собран из exact toolchain, интеграционные тесты
на release WASM v11 проходят. Проверка на физических устройствах после rollout.

Результат локальной проверки: Rust 36/36, frontend 576/576 (83 файла, включая 7
тестов на release WASM v11: staged confirm/discard, отказ без раскола, окно
out-of-order, restore vault v10), backend 302 passed, 12 PostgreSQL integration
tests пропущены без `TEST_DATABASE_URL`, production build, compose/deploy/docs
checks. Остаток: импорт QR history (`SynchronizeDeviceHistory`) ещё не использует
общий lock расшифровки; legacy-группы с `max_past_epochs = 0` по-прежнему зависят
от drain; уже отколовшееся устройство восстанавливается только перелогином.
