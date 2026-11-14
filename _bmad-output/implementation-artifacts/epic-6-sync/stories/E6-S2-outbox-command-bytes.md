---
story: E6-S2
epic: E6
title: "Outbox: команда — неизменяемые байты"
status: done
baseline_commit: f10f4dfae1504f88596620e01170b7c7ba185aa5
depends_on: [E6-S1]
ad: [AD-24, AD-25, AD-29, AD-31, AD-37, AD-55]
requirements: [FR2, FR10, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, AR1, AR4, AR8, AR9, AR12, AR13]
---

# E6-S2 — Outbox: команда — неизменяемые байты

## Цель

Появляется очередь намерения, которой до сих пор не было ни в одной миграции: `outbox` создаётся миграцией
v4 и хранит **полный `SyncCommand` одной строкой JSON**, сериализованной один раз. Колонки
`command_id`/`type`/`entity_id` — производные индексы для выборки и блокировки; отправляется всегда
`payload_json`, а не пересобранный объект. Из этого следуют проверяемые свойства: ретрай — та же команда, а не
новая; `commandId` — доказательство идемпотентности, а не украшение; изменение сущности — новая команда с
новым ULID; коалесценция — только замена **неотправленной** команды; после падения `IN_FLIGHT` возвращается в
`PENDING` с теми же байтами.

Стори не вызывает `/sync/push` и не строит сессию — это S3 и S7. Она делает очередь, которую невозможно
«незаметно пересобрать».

## User story

Как пользователь, я хочу, чтобы моя правка, поставленная в очередь офлайн, уехала на сервер ровно такой,
какой я её сделал, — даже если приложение упало, сеть пропала и попытка повторилась, — чтобы сервер не увидел
другую команду под тем же идентификатором и не отбросил моё изменение как чужое.

## Acceptance Criteria

**AC1 — Миграция v4 и схема ровно по AD-29 (+ `entity_id`).**
**Given** чистая база,
**When** применяются миграции,
**Then** `PRAGMA table_info('outbox')` даёт ровно 7 колонок: `command_id TEXT PRIMARY KEY`,
`entity_id TEXT NOT NULL`, `type TEXT NOT NULL`, `payload_json TEXT NOT NULL`, `state TEXT NOT NULL`,
`attempts INTEGER NOT NULL DEFAULT 0`, `conflict_json TEXT NULL`,
**And** есть индекс для выборки неотправленных (`state`, `rowid`), второго индекса «на будущее» нет,
**And** `LATEST_SCHEMA_VERSION = 4`; миграция только вперёд, `down` нет,
**And** существующие таблицы `notes`, `sync_state`, `yjs_snapshot`, `yjs_updates` не меняются; `yjs_updates`
по-прежнему 6 колонок,
**And** миграция применяется к базе с непустыми `notes`/`yjs_snapshot`/`yjs_updates` (тест на данных E1–E5),
**And** `wipeSessionData` чистит `outbox` вместе с остальными таблицами (AD-37); `SESSION_SCOPED_TABLES`
пополняется, и список остаётся единственным источником wipe.

**AC2 — `payload_json` — полный `SyncCommand`, сериализованный один раз.**
**Given** `CREATE_NOTE`/`DELETE_NOTE`/`RESTORE_NOTE` (типы — из `contracts/generated/openapi.d.ts`),
**When** команда ставится в очередь,
**Then** `payload_json` содержит полный объект `SyncCommand`: `commandId`, `type` и поля команды
(`workspaceId` + `note` для `CREATE_NOTE`; `noteId` + `baseVersion` для `DELETE_NOTE`/`RESTORE_NOTE`),
**And** сериализация детерминирована: ключи объектов — в порядке возрастания кодов UTF-16 (RFC 8785 §3.2.3),
значения — только строки, целые числа, `true`/`false`, `null`, массивы и объекты; `undefined`, `NaN`,
`Infinity` и `-0` в схеме не встречаются и отвергаются типизированно,
**And** повторная сериализация того же объекта (другой экземпляр, другой порядок вставки ключей) даёт
побайтово ту же строку,
**And** колонки `command_id`, `type`, `entity_id` равны соответствующим полям внутри `payload_json`;
несовпадение — типизированная ошибка, а не «поправим колонку»,
**And** `entity_id`: `CREATE_NOTE` — `note.id`, `DELETE_NOTE`/`RESTORE_NOTE` — `noteId`; для будущих
`PUT_SCHEDULE`/`DELETE_SCHEDULE` — `noteId`, `PATCH_OCCURRENCE` — `occurrenceId`; `commandId`, `entityId` и
идентификатор элемента checklist остаются разными пространствами (AD-29, Conventions),
**And** `state = 'PENDING'`, `attempts = 0`, `conflict_json = NULL` при постановке.

**AC3 — Payload существующей команды не редактируется.**
**Given** сохранённая команда,
**When** её читают или меняют состояние,
**Then** API репозитория не содержит операции, меняющей `payload_json`, `command_id`, `type` или `entity_id`;
единственные `UPDATE outbox` — `state`, `attempts`, `conflict_json`,
**And** `Select-String -Path src\shared\lib\sync\outbox\*.ts -Pattern 'UPDATE outbox'` показывает только
разрешённые колонки, а скан `SET payload_json|SET command_id|SET entity_id|SET type` пуст,
**And** изменение сущности после постановки — **новая** команда с новым ULID и новыми байтами; прежняя не
правится,
**And** попытка «поправить payload» через прямой SQL в тесте не компилируется в API: функции с таким именем нет.

**AC4 — Коалесценция только для неотправленной команды.**
**Given** сущность с командой в `PENDING` и `attempts = 0` (она ни разу не отправлялась),
**When** пользователь меняет намерение по той же сущности,
**Then** в одной эксклюзивной транзакции вставляется новая команда (новый ULID, новые байты) и удаляется
прежняя; `PENDING`-строка не переиспользуется,
**And** **Given** состояние `IN_FLIGHT`, `APPLIED`, `PARKED`, `RESOLVED`, `REJECTED` или `attempts > 0`,
**When** приходит новое намерение, **Then** старая команда не заменяется и не удаляется: новая добавляется
отдельной строкой и ждёт,
**And** payload'ы никогда не сливаются и не «дополняются» полями друг друга,
**And** удаление заменённой команды не меняет `rowid` остальных и не сбрасывает порядок.

**AC5 — Рестарт: `IN_FLIGHT` → `PENDING` с теми же байтами.**
**Given** после падения в базе лежат строки `IN_FLIGHT` с `attempts ≥ 1`,
**When** начинается новая сессия (вызывается `recoverInFlight()`),
**Then** все они становятся `PENDING` одной эксклюзивной транзакцией,
**And** `payload_json` у каждой строки побайтово равен прежнему (сравнение строк, не объектов),
**And** `attempts` сохраняется (не сбрасывается в 0), `conflict_json` не меняется,
**And** повторный вызов идемпотентен: `IN_FLIGHT`-строк нет — ни одной записи.

**AC6 — Батч: не более 50, FIFO, блокировка паркованной сущности.**
**Given** 120 pending команд,
**When** вызывается `nextBatch()`,
**Then** возвращается не более `SYNC_PUSH_BATCH_LIMIT = 50` команд, хотя контракт допускает 100,
**And** порядок — `rowid` вставки; команды одной сущности идут в порядке постановки; удаление середины
очереди не переупорядочивает оставшиеся,
**And** команда сущности, у которой есть `PARKED`, не попадает в батч ни на одной позиции (AD-31),
**And** в батч не попадают `APPLIED`, `RESOLVED`, `REJECTED` и `IN_FLIGHT`,
**And** функция чистая по отношению к базе: только `SELECT`, никаких `UPDATE`; перевод в `IN_FLIGHT` — отдельный
шаг `markInFlight(ids)` в одной транзакции, который инкрементирует `attempts` и не трогает payload,
**And** пустая очередь даёт пустой батч, а не ошибку.

**AC7 — Состояния и переходы.**
**Given** результат сервера,
**When** он применяется,
**Then** доступны только переходы: `PENDING → IN_FLIGHT`, `IN_FLIGHT → APPLIED`, `IN_FLIGHT → PARKED`
(с `conflict_json`), `IN_FLIGHT → REJECTED` (с `problem`), `IN_FLIGHT → PENDING` (сеть/429/503/рестарт),
`PARKED → RESOLVED` (резолюция, S6); `CONFLICT` — статус результата, а не durable-состояние,
**And** терминальные `APPLIED`/`RESOLVED`/`REJECTED` не выбираются повторно и не меняются,
**And** `outbox` не хранит ни `result`, ни `version`, ни `lastError`: результат сервера — это состояние
команды плюс (для конфликта) `conflict_json`; отдельной колонки не заводится.

**AC8 — Очередь защищает контент от вытеснения (AD-55).**
**Given** заметка с командой в `PENDING`/`IN_FLIGHT`/`PARKED`/`RESOLVED`,
**When** выбираются кандидаты на вытеснение,
**Then** заметка не кандидат; это проверяется на **настоящей** таблице `outbox`, а не на схеме, созданной в
тесте,
**And** тест `content/budget/__tests__/candidates.test.ts`, который создавал `outbox` у себя, переписан на
миграцию v4; прежние ожидания (числа вытеснения § S2.6) не меняются,
**And** заметка с `REJECTED`-командой снова становится кандидатом: терминальный отказ больше не защищает
материал.

**AC9 — Границы, гейты, логи.**
**Given** полный прогон,
**When** гоняют гейты,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** `contracts/` (включая 1.1.0), `ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts`, `src/protocol/`,
`package.json` — без diff; новых зависимостей нет,
**And** в логах и evidence нет payload, текста заметки, base64 и токенов: только `commandId`, `type`,
`entityId`, `state`, длины и счётчики (AD-39),
**And** `pages`/`widgets` не импортируют `shared/lib`.

## Файлы/пути

- `src/shared/lib/storage/migrations/0004_outbox.ts` — DDL ровно по AC1, комментарий почему `entity_id` и
  почему порядок — `rowid`.
- `src/shared/lib/storage/migrations/index.ts` — регистрация v4, `LATEST_SCHEMA_VERSION = 4`.
- `src/shared/lib/storage/migrations/__tests__/migrations.test.ts` — 7 колонок, индекс, список миграций,
  применение к непустой базе E1–E5.
- `src/shared/lib/session/wipe.ts` — `outbox` в `SESSION_SCOPED_TABLES`.
- `src/shared/lib/sync/outbox/types.ts` — `OutboxState`, `OutboxCommand`, `OutboxBatch`,
  `EnqueueCommandInput`, ошибки (`OUTBOX_INVALID_COMMAND`, `OUTBOX_ENTITY_MISMATCH`).
- `src/shared/lib/sync/outbox/canonicalJson.ts` — детерминированная сериализация (RFC 8785-подмножество:
  сортировка ключей, только целые числа).
- `src/shared/lib/sync/outbox/repository.ts` — `insert`, `nextBatch`, `markInFlight`, `markApplied`,
  `markParked`, `markRejected`, `markPending`, `markResolved`, `listByEntity`, `listUnfinished`.
- `src/shared/lib/sync/outbox/enqueue.ts` — построение `SyncCommand`, проверка совпадения колонок, постановка.
- `src/shared/lib/sync/outbox/coalesce.ts` — замена только `PENDING`/`attempts = 0`.
- `src/shared/lib/sync/outbox/batch.ts` — `nextBatch` и константа `SYNC_PUSH_BATCH_LIMIT = 50`.
- `src/shared/lib/sync/outbox/index.ts` — публичный API среза (без SQL наружу).
- `src/shared/lib/sync/outbox/__tests__/outbox.test.ts`, `canonicalJson.test.ts`, `coalesce.test.ts`,
  `batch.test.ts`, `wipe.test.ts`.
- `src/shared/lib/content/budget/__tests__/candidates.test.ts` — переход на настоящую таблицу.

**Где именно сегодняшнее поведение отсутствует (проверено по коду):**

- `src/shared/lib/storage/migrations/0001_init.ts` — `notes` и `sync_state`, `outbox` назван в комментарии
  «появится своей миграцией».
- `src/shared/lib/storage/migrations/index.ts` — `MIGRATIONS` = v1, v2, v3; `LATEST_SCHEMA_VERSION = 3`.
- `src/shared/lib/content/budget/candidates.ts:41–42` — `OUTBOX_TABLE = 'outbox'` и проверка `tableExists`;
  в схеме таблицы нет.
- `src/shared/lib/content/budget/__tests__/candidates.test.ts:76–80` — таблица создаётся только в тесте.

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/shared/lib/sync/outbox
npx vitest run src/shared/lib/storage/migrations
npx vitest run src/shared/lib/content/budget
npx vitest run
npm run ci
```

Схема и запрет правки payload:

```text
Select-String -Path src\shared\lib\sync\outbox\*.ts -Pattern 'UPDATE outbox'
Select-String -Path src\shared\lib\sync\outbox\*.ts -Pattern 'SET payload_json|SET command_id|SET entity_id|SET type'
```

Первая команда обязана показать только `state`/`attempts`/`conflict_json`; вторая — ничего.

Диф границ:

```text
git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
```

## Вне объёма

Вызов `/sync/push` и разбор результатов (S3), `/sync/pull` и курсор (S4), барьер и purge (S5), конфликты и
резолюция (S6), оркестратор (S7), экранные кнопки (S8). Команды расписаний и occurrence: их типы есть в
контракте, но потребителя и локальных таблиц нет — `enqueue` принимает только `CREATE_NOTE`,
`DELETE_NOTE`, `RESTORE_NOTE`; остальные отвергаются типизированно как `Unsupported`, а не «на будущее».
Изменение схемы `yjs_updates`/`yjs_snapshot`/`notes`. Новые зависимости. Шифрование outbox. Правки
`contracts/`, spine, `transport.ts`, `package.json`.

## Ссылки на AD

- AD-29 — outbox хранит байты, а не объекты: отправка и ретрай передают сохранённую строку; изменение
  сущности — новая команда с новым ULID; коалесценция — замена только неотправленной.
- AD-24 — локальная БД хранит проекцию подтверждённого, очередь неподтверждённых команд и контент;
  `outbox` — владелец намерения, `notes` — владелец подтверждённого.
- AD-25 — одно хранилище, одна транзакция; вложенных `BEGIN` нет, `payload_json` пишется только внутри
  транзакции вызывающего, где это требуется.
- AD-31 — `PARKED` блокирует последующие команды сущности; `conflict_json` — единственный носитель конфликта.
- AD-37 — `outbox` привязан к пользователю и уходит при wipe.
- AD-55 — заметка с незавершёнными командами не вытесняется; guard существует и теперь видит реальную таблицу.

## Задачи (чеклист)

- [x] Миграция v4 с 7 колонками и индексом; `LATEST_SCHEMA_VERSION = 4`; тест на непустой базе E1–E5.
- [x] `outbox` в `SESSION_SCOPED_TABLES`; тест `wipe`.
- [x] Детерминированный сериализатор (RFC 8785-подмножество) и тест побайтового равенства.
- [x] `payload_json` — полный `SyncCommand`; колонки-индексы сверены с payload.
- [x] Репозиторий без правки payload; скан `UPDATE outbox` и `SET payload_json` проходит.
- [x] Коалесценция только `PENDING`/`attempts = 0`, в одной транзакции; тесты на все запрещённые состояния.
- [x] `recoverInFlight()`: те же байты, `attempts` сохранён, идемпотентность.
- [x] `nextBatch()` ≤50, FIFO по `rowid`, блокировка `PARKED`-сущности, только `SELECT`.
- [x] Переходы состояний; `CONFLICT` не хранится как durable-состояние.
- [x] `candidates.test.ts` на настоящей таблице; старые числа вытеснения не переписаны.
- [x] Гейты 0; границы без diff; логи без payload. Коммит `feat(E6-S2): …` делает разработчик стори.

## Отчёт по сборке

**Что сделано.** `outbox` появился миграцией v4 ровно с семью колонками AD-29 плюс `entity_id`, с одним
индексом (`state`, rowid — неявным вторым ключом). `LATEST_SCHEMA_VERSION = 4`, `outbox` в
`SESSION_SCOPED_TABLES`. Появился срез `src/shared/lib/sync/outbox`: типы и коды ошибок
(`OUTBOX_INVALID_COMMAND`, `OUTBOX_ENTITY_MISMATCH`, `OUTBOX_UNSUPPORTED_COMMAND`), канонический
JSON (RFC 8785-подмножество: сортировка ключей по UTF-16, только строки/целые/`true`/`false`/`null`/
массивы/объекты), репозиторий (вставка, чтение, `listByEntity`, `listUnfinished`, `markInFlight`,
`markApplied`, `markParked`, `markRejected`, `markPending`, `markResolved`, `recoverInFlight`,
`assertDerivedColumns`), постановка (`enqueueCommand`), коалесценция (`coalesceCommand`), батч
(`SYNC_PUSH_BATCH_LIMIT = 50`, `nextBatch`) и публичный `index.ts` без SQL-текста. Тесты: 5 файлов
среза (65 тестов) + правки `migrations`, `candidates`, `session/wipe`, `testInfrastructure`,
`openAppDatabase`, `compaction/deleteSetRow`. Spec: `spec-e6-s2-outbox-command-bytes.md`.

**Старые ожидания, которые пришлось переписать.**
- `storage/migrations/__tests__/migrations.test.ts` — «схема 3» → 4, список таблиц (+`outbox`),
  имена миграций (+`outbox`), `supportedVersion` 99-й базы 3 → 4; добавлены тест DDL/индекса `outbox`
  и апгрейд v3→v4 на непустых данных E1–E5 (snapshot + две строки `yjs_updates`, включая DS-строку).
- `storage/db/__tests__/openAppDatabase.test.ts`, `test/__tests__/testInfrastructure.test.ts` — 4×
  `schemaVersion` 3 → 4 и список таблиц; конструктор `SchemaNewerThanAppError(5, 4)` вместо `(4, 3)`,
  чтобы пример не выглядел «текущей версией».
- `session/__tests__/wipe.test.ts` — точный список `SESSION_SCOPED_TABLES` (+`outbox`), строка `outbox`
  в тесте удаления, список таблиц и `schemaVersion` 4.
- `content/compaction/__tests__/deleteSetRow.test.ts` — страж «нет файла миграции» знал ровно три файла
  и падал на законной v4; список расширен с комментарием, что `yjs_updates` (шесть колонок) и DS-строка
  не тронуты (это проверяется отдельным тестом выше в том же файле).
- `content/budget/__tests__/candidates.test.ts` — тестовая DDL `outbox` (4 колонки) заменена настоящей
  миграцией v4 и реальным `enqueueCommand` + штатными переходами; числа вытеснения § S2.6 не изменены,
  добавлен кейс `IN_FLIGHT`/`RESOLVED` (AD-55 защищает и их).

**Числа гейтов** (все код 0): `npx tsc --noEmit` — без вывода; `npx oxlint` — 0 warnings / 0 errors;
`npx steiger ./src` — `No problems found!`; `npx vitest run src/shared/lib/sync/outbox` — 5 файлов /
65 тестов; `src/shared/lib/storage/migrations` — 18; `src/shared/lib/content/budget` — 33;
`npx vitest run` — **130 файлов / 1429 тестов** (до стори 125 / 1361); `npm run ci` — 0.
Сканы AC3: `Select-String 'UPDATE outbox'` в `src\shared\lib\sync\outbox\*.ts` даёт только `state`,
`attempts`, `conflict_json` (и строку комментария); скан `SET payload_json|SET command_id|SET entity_id|SET type`
пуст. `git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json`
пуст: границы и зависимости не тронуты.

**Отклонения от буквы стори (и почему).**
1. **Индекс `(state)`, а не `(state, rowid)`.** SQLite отвечает `no such column: rowid` на второй вариант
   (проверено на `node:sqlite`); rowid — неявный последний ключ любого индекса (`PRAGMA index_xinfo`:
   `cid = -1, key = 0`), а `EXPLAIN QUERY PLAN` для `WHERE state = ? ORDER BY rowid` не заводит temp b-tree.
   Физически это ровно `(state, rowid)`; тест проверяет `index_xinfo` и единственность явного индекса.
2. **Коалесценция заменяет одну строку — последнюю неотправленную того же вида.** Буква AC4 говорит про
   «прежнюю» команду, а не про весь неотправленный набор: удаление всех неотправленных строк стирало бы
   `CREATE_NOTE`, если офлайн созданная заметка тут же меняет намерение, и сервер получил бы
   `DELETE_NOTE` про заметку, которой у него нет. Разный вид команды — разные намерения, они живут рядом.
3. **`conflict_json` принимается готовой строкой.** AD-31 требует хранить `MetadataConflict` как есть;
   сериализация каноническим подмножеством S2 подменила бы вложенные значения. Сериализует S6.
4. **`markRejected` не сохраняет `problem`.** AC7 запрещает колонки `result`/`version`/`lastError`;
   `problem` остаётся результатом сессии (S3) и `problem.code` в UI (S6).
5. **Третий код ошибки `OUTBOX_UNSUPPORTED_COMMAND`** сверх двух, названных в «Файлах/путях»: без него
   «отвергаются типизированно как `Unsupported`» (AD-38) неотличимо от «команда испорчена».
6. **`SYNC_PUSH_BATCH_LIMIT` живёт в `batch.ts`**, как и предписано «Файлами/путями», а не в
   `shared/config`: числа конфига — лимиты контента и протокола; второго литерала 50 в срезе нет.

**Открытые вопросы для следующих стори.** `markInFlight` возвращает `void` (S3 не узнаёт, какие строки
реально перешли в `IN_FLIGHT`; по AD-30 второй писатель outbox невозможен, поэтому это не дыра, но S3
должна опираться на свой батч); `entity_id` для `PUT_SCHEDULE`/`DELETE_SCHEDULE`/`PATCH_OCCURRENCE`
задокументирован, но не реализован — эти команды отвергаются как `Unsupported` до появления таблиц и
потребителя; `listUnfinished` может быть дорогим на большом хвосте (парсит payload ради сверки колонок) —
если S6/S7 начнут звать его часто, сверку стоит ограничить.
