---
title: 'E6-S2 — Outbox: команда — неизменяемые байты'
type: 'feature'
created: '2026-11-14'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: '5c0ce6e19822db934192960c87f21f9971dbc91f'
context:
  - '{project-root}/_bmad-output/planning-artifacts/epic-6-sync/epics.md'
  - '{project-root}/_bmad-output/implementation-artifacts/epic-6-context.md'
  - '{project-root}/_bmad-output/implementation-artifacts/epic-6-sync/stories/E6-S2-outbox-command-bytes.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Очереди намерения нет ни в одной миграции (v1 — `notes`/`sync_state`, v2 — `yjs_snapshot`,
v3 — `yjs_updates`). Сторож вытеснения спрашивает `tableExists('outbox')` и получает «нет», а его тест
создаёт таблицу у себя — защита контента от вытеснения не проверена на настоящей схеме. Без durable-байтов
команды ретрай перестаёт быть повтором той же команды, а `commandId` — доказательством идемпотентности
(AD-29).

**Approach:** Миграция v4 создаёт `outbox` с колонками AD-29 плюс `entity_id`; `payload_json` — полный
`SyncCommand`, сериализованный детерминированно один раз при постановке. Репозиторий умеет только
переходы состояний и никогда — правку payload. Коалесценция заменяет исключительно неотправленную
команду; `recoverInFlight()` возвращает `IN_FLIGHT` в `PENDING` теми же байтами; `nextBatch()` отдаёт
≤50 команд в порядке вставки, не трогая базу.

## Boundaries & Constraints

**Always:** `payload_json`/`command_id`/`type`/`entity_id` не меняются ни одной операцией; запись — одна
эксклюзивная транзакция, вложенных `BEGIN` нет; `SYNC_PUSH_BATCH_LIMIT = 50` при контрактных
`maxItems: 100`; `LATEST_SCHEMA_VERSION = 4`; `outbox` в `SESSION_SCOPED_TABLES` — единственном источнике
wipe (AD-37); в логах только `commandId`/`type`/`entityId`/`state`, без payload и текста (AD-39).

**Never:** `/sync/push`, `/sync/pull`, сессия, конфликты и резолюция (S3–S7); `PUT_SCHEDULE`/
`DELETE_SCHEDULE`/`PATCH_OCCURRENCE` отвергаются типизированно как `Unsupported`; колонки
`result`/`version`/`lastError`/`problem`; `down`-миграция; второй индекс; новые зависимости; правки
`contracts/`, `ARCHITECTURE-SPINE.md`, `transport.ts`, `src/protocol/`, `package.json`,
`steiger.config.ts`; импорт `shared/lib` из `pages`/`widgets`.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| ENQUEUE | `CREATE_NOTE`/`DELETE_NOTE`/`RESTORE_NOTE` | строка `PENDING`, `attempts = 0`, `conflict_json = NULL`; `payload_json` — полный `SyncCommand`; колонки равны полям payload | — |
| CANONICAL | другой порядок вставки ключей | побайтово та же строка | — |
| CANONICAL_BAD | `undefined`, `NaN`, `Infinity`, `-0`, `Uint8Array` | строка не пишется | `OUTBOX_INVALID_COMMAND` |
| ENTITY_MISMATCH | колонка расходится с payload (в т.ч. строка, испорченная прямым SQL) | чтение падает | `OUTBOX_ENTITY_MISMATCH` |
| COALESCE_OK | `PENDING`, `attempts = 0` | в одной транзакции новая команда (новый ULID) и удаление прежней | — |
| COALESCE_BLOCKED | `IN_FLIGHT`/`PARKED`/`APPLIED`/`RESOLVED`/`REJECTED` или `attempts > 0` | прежние строки не тронуты, новая добавлена отдельной | — |
| RECOVER | `IN_FLIGHT` после падения | `PENDING`, payload побайтово тот же, `attempts`/`conflict_json` сохранены; повтор — ни одной записи | — |
| BATCH | 120 pending, у одной сущности `PARKED` | ≤50, порядок `rowid`, сущность с `PARKED` не отдаёт ни одной строки, только `SELECT` | — |
| TRANSITION | терминальная строка | не меняется, ответ `false` | — |
| WIPE | logout | `outbox` пуст вместе с остальными таблицами | — |

</frozen-after-approval>

## Code Map

- `src/shared/lib/storage/migrations/0003_yjs_updates.ts` — образец формы миграции и объясняющего комментария; `yjs_updates` остаётся шестиколоночным.
- `src/shared/lib/storage/migrations/index.ts` — `MIGRATIONS` = v1…v3, `LATEST_SCHEMA_VERSION` считается из списка.
- `src/shared/lib/storage/migrations/migrate.ts` — версии подряд, каждая миграция в своей транзакции; менять не нужно.
- `src/shared/lib/session/wipe.ts` — `SESSION_SCOPED_TABLES` (`notes`, `yjs_snapshot`, `yjs_updates`, `sync_state`) и `wipeSessionData`.
- `src/shared/lib/storage/db/driver.ts` — `SqlDriver`; у `run` нет счётчика изменений → состояние читается явно.
- `src/shared/lib/storage/db/expoDriver.ts` — эксклюзивная транзакция на отдельном соединении: вложенную не открывать.
- `src/shared/lib/content/snapshot/snapshotRepository.ts` — образец «репозиторий + `…InTransaction`-вариант».
- `src/shared/lib/content/budget/candidates.ts` — `OUTBOX_TABLE`, `OUTBOX_UNFINISHED_STATES = PENDING/IN_FLIGHT/PARKED/RESOLVED`, `tableExists`; файл не меняется, но после v4 видит реальную таблицу.
- `src/shared/lib/content/budget/__tests__/candidates.test.ts` — `createOutboxTable` (DDL в тесте, 4 колонки) заменить на настоящую таблицу и реальный `enqueue`.
- `src/shared/api/contract.ts` — единственная точка импорта сгенерированных типов (`components`), `SyncCommand`, `maxItems: 100` (`openapi.yaml:757`).
- `src/shared/lib/core/ulid.ts` — `createUlid` для `commandId`.
- `src/shared/lib/sync/index.ts` — публичный API проекции; outbox получает свой `index.ts` и сюда не вливается.
- Ожидания схемы 3: `storage/migrations/__tests__/migrations.test.ts`, `storage/db/__tests__/openAppDatabase.test.ts`, `session/__tests__/wipe.test.ts`, `test/__tests__/testInfrastructure.test.ts`.

## Tasks & Acceptance

**Execution:**
- [x] `src/shared/lib/storage/migrations/0004_outbox.ts` — `CREATE TABLE outbox` (7 колонок по AC1) и `idx_outbox_pending` по `(state)`: rowid — неявный последний ключ любого индекса, а `(state, rowid)` SQLite отвергает как «no such column: rowid».
- [x] `src/shared/lib/storage/migrations/index.ts` — зарегистрировать v4.
- [x] `src/shared/lib/session/wipe.ts` — `outbox` в конец `SESSION_SCOPED_TABLES`.
- [x] `src/shared/lib/sync/outbox/types.ts` — состояния, `OutboxCommand`, `OutboxBatch`, входы постановки, коды ошибок и класс ошибки.
- [x] `src/shared/lib/sync/outbox/canonicalJson.ts` — ключи по UTF-16 code units (RFC 8785 §3.2.3), только строки/целые/`true`/`false`/`null`/массивы/объекты.
- [x] `src/shared/lib/sync/outbox/repository.ts` — `insertCommand`, `readCommand`, `listByEntity`, `listUnfinished`, `markInFlight`, `markApplied`, `markParked`, `markRejected`, `markPending`, `markResolved`, `recoverInFlight`, `assertDerivedColumns`; UPDATE только `state`/`attempts`/`conflict_json`.
- [x] `src/shared/lib/sync/outbox/enqueue.ts` — построение `SyncCommand`, `entity_id` (create → `note.id`, delete/restore → `noteId`), сериализация один раз, сверка колонок, INSERT.
- [x] `src/shared/lib/sync/outbox/coalesce.ts` — замена только когда все незавершённые строки сущности суть `PENDING`/`attempts = 0`, в одной транзакции.
- [x] `src/shared/lib/sync/outbox/batch.ts` — `SYNC_PUSH_BATCH_LIMIT = 50`, `nextBatch()`: только `SELECT`, `rowid`-порядок, блокировка сущности с `PARKED`, потолок даже для явного `limit`.
- [x] `src/shared/lib/sync/outbox/index.ts` — публичный API среза без SQL-текста.
- [x] `src/shared/lib/sync/outbox/__tests__/*` — `canonicalJson`, `outbox` (схема/enqueue/переходы/recover/скан правки payload), `coalesce`, `batch`, `wipe`.
- [x] `src/shared/lib/content/budget/__tests__/candidates.test.ts` — настоящая таблица через `enqueue`, числа вытеснения не меняются.
- [x] Четыре файла с ожиданием схемы 3 — ожидания 4 и новые таблицы/списки.

**Acceptance Criteria:**
- Given чистая база, when применяются миграции, then `PRAGMA table_info('outbox')` — ровно 7 колонок AC1, `LATEST_SCHEMA_VERSION = 4`, а на базе v3 с непустыми `notes`/`yjs_snapshot`/`yjs_updates` данные сохраняются и `outbox` пуст.
- Given сохранённая команда, when скан `Select-String 'UPDATE outbox'` в `src/shared/lib/sync/outbox/*.ts`, then только `state`/`attempts`/`conflict_json`; скан `SET payload_json|SET command_id|SET entity_id|SET type` пуст.
- Given 120 pending и сущность с `PARKED`, when `nextBatch()`, then ≤50 в порядке `rowid`, ни одной команды этой сущности, база не изменена.
- Given `IN_FLIGHT` с `attempts ≥ 1`, when `recoverInFlight()`, then `PENDING`, те же байты, `attempts` сохранён; второй вызов не пишет.
- Given заметка с `PENDING`/`PARKED`, when выборка кандидатов на настоящей таблице, then не кандидат; с `REJECTED` — снова кандидат.
- Given полный прогон, then `tsc`/`oxlint`/`steiger ./src`/`vitest`/`npm run ci` — 0; `git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json` пуст.

## Implementation Notes

- **Индекс по `(state)`, а не `(state, rowid)`** — SQLite отвергает второй вариант
  (`no such column: rowid`, проверено на `node:sqlite`). Физически индекс тот же: rowid —
  неявный последний ключ, `PRAGMA index_xinfo` даёт `cid = -1, key = 0`, а
  `EXPLAIN QUERY PLAN` для `WHERE state = ? ORDER BY rowid` не заводит temp b-tree.
- **`coalesceCommand` возвращает `{ command, replaced }`, а не «успех»** — S8 нужно
  отличать «намерение заменило прежнее» от «встало за отправленным».
- **Коалесценция запрещена, если у сущности есть хоть одна строка не в
  `PENDING`/`attempts = 0`** — консервативнее буквы AC4 и не даёт удалить неотправленную
  строку в присутствии `IN_FLIGHT`/`PARKED`.
- **Проверка производных колонок работает и на чтении**: `toOutboxCommand` сверяет
  `command_id`/`type`/выведенный `entity_id` с `payload_json` (цена — один `JSON.parse`
  на строку, батч ≤ 50).
- **`INSERT INTO outbox` ровно один** — в `repository.insertCommandInTransaction`;
  проверено тестом-сканом.
- **`markRejected` не пишет `problem`** — AC7 запрещает колонку `result`/`version`/
  `lastError`; `problem` остаётся результатом сессии (S3) и `problem.code` UI (S6).
- **Переписанные старые ожидания** (все — из-за схемы 4; поведение не менялось):
  `migrations.test.ts` (3→4, список таблиц, имена миграций, `supportedVersion`),
  `openAppDatabase.test.ts` (4×`schemaVersion` + `SchemaNewerThanAppError(5, 4)`),
  `testInfrastructure.test.ts`, `session/wipe.test.ts` (список и версия),
  `compaction/__tests__/deleteSetRow.test.ts` (страж «нет файла миграции» знал ровно три
  файла; v4 добавлен с комментарием, что `yjs_updates` и DS-строка не тронуты).
- **`content/budget/__tests__/candidates.test.ts`** переведён с тестовой DDL на миграцию v4
  и реальный `enqueueCommand`; числа вытеснения (§ S2.6) не менялись, добавлен кейс
  `IN_FLIGHT`/`RESOLVED` (AD-55 защищает и их).
- **Гейты:** `tsc` 0, `oxlint` 0, `steiger` «No problems found», `vitest` 130 файлов /
  1426 тестов (было 125 / 1361), `npm run ci` 0. Сканы AC3: `UPDATE outbox` — только
  `state`/`attempts`/`conflict_json`; `SET payload_json|…` — пусто. Границы без diff.

## Spec Change Log

## Review Triage Log

Саморевью в автономном режиме: субагенты на этой глубине делегирования недоступны, поэтому три слоя
(blind-hunter, edge-case, verification-gap) проведены одним проходом по диффу из `{diff_file}`
(`275.9 kB`; `N = min(floor(sqrt(275.9) + 1), 10) = min(17, 10) = 10`). Роутинг: `patch`-находки
исправлены в коде и тестах, проверка (`tsc`/`oxlint`/`steiger`/`vitest`/`npm run ci`) перезапущена.

| # | Находка | Вердикт | Доказательство / что сделано |
|---|---------|---------|-------------------------------|
| 1 | `coalesceCommand` удалял **все** неотправленные строки сущности, поэтому новое `DELETE_NOTE` стирало неотправленный `CREATE_NOTE` той же заметки: сервер получил бы удаление несуществующей заметки, а создание терялось молча | `medium` | Реально: до правки тест «replaces every unsent row» ожидал `replaced = 2`. Исправлено: заменяется ровно одна — последняя неотправленная строка **того же вида**; добавлены тесты «CREATE переживает новое DELETE» и «разный вид не вытесняется» (`coalesce.ts`, `coalesce.test.ts`). |
| 2 | `index.ts` реэкспортировал `insertCommandInTransaction`, `OUTBOX_COLUMNS`, `OutboxRow`, `toOutboxCommand`, `parsePayload` — публичная поверхность шире, чем нужно S3/S6/S8, и именно её узость держит AC3 «payload не правится» | `low` | Реально как риск инварианта; правка — удаление экспортов, новой поверхности не добавляет. Срез сужен до операций и типов (`index.ts`). |
| 3 | `listByEntity` и `listUnfinished` — публичные функции без единого теста | `low` | Verification gap: тестов не было. Добавлены два теста (`outbox.test.ts`): порядок вставки по сущности и выборка незавершённых без терминальных. |
| 4 | `markInFlight` молча пропускает строки не в `PENDING`, поэтому S3 может отправить команду, не получив `IN_FLIGHT` и не подняв `attempts` | `false` | Недостижимо: AD-30 делает оркестратор единственным мутатором outbox, а между `nextBatch` и `markInFlight` нет второго писателя; батч и переход идут из одной выборки одного вызывающего. |
| 5 | `toOutboxCommand` бросает на испорченной строке, из-за чего одна плохая строка блокирует весь батч | `false` | AC2 прямо требует типизированную ошибку при расхождении колонок с payload («а не „поправим колонку“»); штатный код такую строку создать не может, а тихий пропуск отправил бы команду не той сущности. |
| 6 | `deriveEntityId` подставляет значение `type` в текст ошибки — потенциальная утечка в лог (AD-39) | `false` | `type` — колонка-перечисление (`PENDING`/`CREATE_NOTE`/…), AC9 прямо разрешает `type` в логах; ни payload, ни текста, ни байтов в сообщении нет. |
| 7 | `SYNC_PUSH_BATCH_LIMIT` объявлен в `batch.ts`, а не в `shared/config` (NFR5) | `false` | «Файлы/пути» стори кладут константу именно в `batch.ts`; NFR5 говорит о лимитах контента/протокола, второй литерал 50 в срезе отсутствует, а тест фиксирует значение. |
| 8 | `recoverInFlight` не ограничивает `attempts` и не отбрасывает «отравленную» команду — она может переотправляться вечно | `false` | Политика повторов и терминальность — S3; S2 обязана сохранить счётчик, а не решать за S3, иначе падение приложения теряло бы историю попыток. |
| 9 | `canonicalJson` не реализует нормализацию дробных чисел RFC 8785 §3.2.2.3 | `false` | В `SyncCommand` схемы 1.1.0 дробных чисел нет; они отвергаются типизированно (тест), а не печатаются по приблизительному правилу. |
| 10 | `nextBatch(NaN)` даёт `LIMIT NaN` вместо пустого батча | `low` | Отклонено: тип параметра — `number`, `NaN` не приходит ни из одного потребителя, а защита добавила бы ветку под состояние, которое не показано достижимым. |
| 11 | `content/compaction/__tests__/deleteSetRow.test.ts`: список файлов миграций расширен до четырёх — страж «нет миграции под DS-строку» стал слабее | `low` | Отклонено: любая новая миграция по-прежнему валит тест, а «ужесточение» потребовало бы второй проверки содержимого файла — это не прямая коррекция. Строка `yjs_updates` (6 колонок) проверяется отдельным тестом выше. |
| 12 | `wipe.test.ts` (outbox) проверяет членство в `SESSION_SCOPED_TABLES` через `toContain`, тогда как `session/wipe.test.ts` — через точный список: два источника правды об одном списке | `false` | Точный список уже закреплён в `session/wipe.test.ts`; здесь проверяется именно принадлежность таблицы к скоупу, и дублирования ожидания нет — обе проверки падают при удалении `outbox` из списка. |
| 13 | `insertCommand` (публичный) не покрыт отдельным тестом — только косвенно через `enqueueCommand` | `false` | Косвенное покрытие полное: каждый `enqueue` проходит через `insertCommand`, а его отказ и запись проверяются всеми 40+ тестами среза; отдельный тест дублировал бы вызов без нового утверждения. |

## Design Notes

**Индекс по `(state)`, а не `(state, rowid)`.** SQLite отвечает `no such column: rowid` на второй вариант
(проверено на `node:sqlite`), но rowid — неявный последний ключ любого индекса: `PRAGMA index_xinfo`
показывает его как `cid = -1, key = 0`, а `EXPLAIN QUERY PLAN` для `WHERE state = ? ORDER BY rowid` не
заводит temp b-tree. Физически это ровно `(state, rowid)`.

**`conflict_json` принимается строкой.** AD-31 требует хранить `MetadataConflict` «как есть»; канонический
JSON-подмножество S2 подменило бы вложенные значения. S6 передаёт готовую строку.

**Переход читает состояние перед UPDATE.** У `SqlDriver.run` нет счётчика изменений, а `SELECT changes()`
зависел бы от драйвера. Чтение и запись — в одной эксклюзивной транзакции: терминальная строка не
меняется, ответ `false` вместо тихой перезаписи.

## Verification

**Commands:**
- `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src` — 0.
- `npx vitest run src/shared/lib/sync/outbox`; `src/shared/lib/storage/migrations`; `src/shared/lib/content/budget`; затем `npx vitest run` и `npm run ci` — 0.
- `Select-String -Path src\shared\lib\sync\outbox\*.ts -Pattern 'UPDATE outbox'` — только разрешённые колонки; второй скан пуст.
- `git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json` — пуст.
