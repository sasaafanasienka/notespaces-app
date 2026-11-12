---
story: E3-S4
epic: 3
title: "Durable tail — миграция v3 yjs_updates, порядок «персист → отправка», snapshot + tail по seq, карантин generation, отличной от текущей"
status: done
baseline_commit: 7a03169
depends_on: [E3-S3]
ad: [AD-5, AD-25, AD-26, AD-27, AD-34, AD-35, AD-43, AD-50]
requirements: [FR7, FR8, FR11, NFR1, NFR2, NFR3, NFR4, AR3, AR4, AR8, AR9, AR14]
---

# E3-S4 — Durable tail: `yjs_updates`, порядок записи и карантин generation

## Цель

Сделать локальные и входящие апдейты durable: миграция v3 создаёт `yjs_updates`, любая локальная правка
сначала персистится и только потом уходит в сокет, открытие заметки — это `snapshot + tail` по `seq`, а
апдейты, пришедшие с generation, отличной от текущей (сам кадр generation не несёт — она приходит из
тикета/открытого документа), попадают в карантин, не применяются и не перезаписывают снапшот.

## User story

Как пользователь, я хочу, чтобы правка в открытой заметке не терялась ни при падении, ни при разрыве, и
чтобы после восстановления заметки старые апдейты не «приклеились» к новой версии документа молча.

## Acceptance Criteria

**AC1**
**Given** базу версии 2 (Epic 1 + Epic 2: `notes`, `sync_state`, `yjs_snapshot` с данными),
**When** применяются миграции,
**Then** создаётся таблица ровно такого вида:

```sql
CREATE TABLE yjs_updates (
  note_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  update BLOB NOT NULL,
  acked INTEGER NOT NULL DEFAULT 0,
  quarantined INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (note_id, generation, seq)
);
CREATE INDEX idx_yjs_updates_pending
  ON yjs_updates(note_id, generation, acked, quarantined, seq);
```

`PRAGMA user_version` становится 3, `LATEST_SCHEMA_VERSION === 3`, `MIGRATIONS` пополняется `0003_yjs_updates`,
**And** данные v2 не теряются (`notes`, `sync_state` c `authorization_generation`, `yjs_snapshot` с `etag`
и `last_used_at`), повторный запуск миграций — no-op, down-миграции нет, `yjs_snapshot` не меняет состав
колонок,
**And** `update` хранится BLOB'ом (никакого base64): тест вставляет байты `0x00`, 1 байт и 512 KiB и читает
их обратно без искажений, `length(update)` возвращает число байт.

**AC2**
**Given** репозиторий tail'а (`src/shared/lib/content/tail/tailRepository.ts`),
**When** пишу и читаю апдейты,
**Then** `appendUpdate({ noteId, generation, update })` возвращает `seq = max(seq)+1` для этой пары в **одной**
эксклюзивной транзакции (через `withExclusiveTransaction`/`writerQueue`), а параллельные вызовы
(`Promise.all` из 20 штук) дают `seq` 1..20 без дублей и без дыр,
**And** `readTail({ noteId, generation, afterSeq })` возвращает строки по возрастанию `seq`,
`listPending` — только `acked = 0 AND quarantined = 0`, `markAcked(seqs)` ставит `acked = 1`,
`quarantine(seq, reason)` — `quarantined = 1`, `deleteAcked(seqs)` удаляет только покрытые и подтверждённые,
**And** ни один метод не открывает транзакцию вложенно и не использует `withTransactionAsync` (grep — 0).

**AC3**
**Given** локальную правку (транзакция в `Y.Doc`, произведённая тестом или будущим редактором),
**When** контентный слой её коммитит,
**Then** порядок строго «сначала база, потом сокет»: тест пишет трассу событий и требует
`['db:append', 'socket:send']`; при падении вставки (`appendUpdate` бросает) `send` **не** вызывается, ошибка
типизирована, а `Y.Doc` не считается сохранённым,
**And** при падении `send` строка остаётся `acked = 0` и не удаляется (нет потери: отправим при следующем
подключении или компактим только по DV — S5),
**And** пакет из N локальных правок даёт N строк и N кадров в порядке `seq`; кадр кодируется кодеком S1 и
проходит лимиты апдейта ≤ 900 KiB (921600 байт) и кадра ≤ 1 MiB (1048576 байт) **до** отправки
(иначе — `MESSAGE_TOO_LARGE`, в сокет не уходит ни байта).

**AC4**
**Given** входящий `SYNC`-апдейт, для которого вызывающий передал generation, равную `notes.note_generation`,
(в кадре generation нет — она приходит из тикета/открытого документа),
**When** движок передаёт его контентному слою,
**Then** апдейт сначала персистится (`yjs_updates`, `quarantined = 0`) и только потом применяется к `Y.Doc`;
тест трассы требует `['db:append', 'doc:apply']`,
**And** дубликат того же апдейта (одинаковые байты) не создаёт вторую строку с тем же `seq`, а применяется
идемпотентно (Yjs принимает повторный апдейт без изменения состояния),
**And** после применения пересчитывается `notes.title` существующим писателем с дебаунсом 300 мс (AD-26) —
пишет только контентный слой; движок в `notes` не пишет (grep `UPDATE notes` вне `shared/lib/content` — 0).

**AC5**
**Given** апдейт (или байты `DURABLE_STATE_VECTOR`), пришедший с generation, которую передал вызывающий —
generation сокета/тикета/открытого документа (внутри кадра generation **нет**: `SYNC` и
`DURABLE_STATE_VECTOR` несут только байты Yjs, `ERROR` — только `{code, message, fatal}`; generation берётся из
`RealtimeTicket.noteGeneration`/открытого документа),
**When** эта generation ≠ `notes.note_generation`,
**Then** строка пишется с `quarantined = 1`, к `Y.Doc` **не** применяется, `yjs_snapshot` для текущей
generation остаётся байт-в-байт прежним (сравнение `state` до/после),
**And** карантинные строки сохраняются и не удаляются ни компакцией, ни вытеснением, ни wipe по одной заметке;
`quarantine` возвращает причину (`GENERATION_MISMATCH`, `NOTE_GENERATION_STALE`, `SCHEMA_UNSUPPORTED`),
**And** `NOTE_GENERATION_STALE` (self-describing `ERROR`, без поля generation) останавливает синхронизацию
заметки: `connectionStatus` читается как `read-only`, переподключений нет, автоматического rebase нет — тест
это фиксирует.

**AC6**
**Given** открытие заметки,
**When** вызываю `openNoteDocument({ noteId, generation, noteType })`,
**Then** документ собирается как `yjs_snapshot.state` (если строка есть) + все непустые строки tail этой
generation с `quarantined = 0` в порядке `seq`; результат `{ doc, appliedSeq, tailCount, snapshotStateBytes }`,
**And** апдейты применяются в порядке `seq` независимо от порядка вставки (тест вставляет `seq = 3` раньше
`seq = 1` и получает тот же документ), дубликаты и «опоздавшие» апдейты не ломают сходимость (Yjs),
**And** если снапшота нет, а tail есть — документ собирается из tail; если нет ни того ни другого — пустой
документ v1 с корнями `meta`/`title`/`body` (in-memory `materializeDocumentRoots`, без записи «пустого
снапшота» на диск),
**And** `appliedSeq` возвращается как максимальный применённый `seq` (для S5).

**AC7**
**Given** полный wipe сессии (logout/смена аккаунта) и `SCOPED_TABLES` из `shared/lib/session/wipe.ts`,
**When** смотрим состав,
**Then** `yjs_updates` входит в скоупленные таблицы и очищается вместе с `yjs_snapshot` в той же транзакции,
**And** состояние движка (реестр, backoff, карантин в памяти) при этом сбрасывается — сокет не переживает wipe
(регрессионный тест-страж: после wipe `socketsCount() === 0`).

**AC8**
**Given** гейты и границы,
**When** запускаю проверки,
**Then** `npm run ci` — 0; `SELECT * FROM yjs_updates` не встречается в `src/pages`/`src/entities`
(чтение только через публичный API контентного слоя и `entities/note`),
**And** все записи идут через `withExclusiveTransaction`/`writerQueue` (`withTransactionAsync` — 0),
**And** `yjs_updates` упоминается в миграциях ровно один раз (файл `0003_yjs_updates.ts`) и не появляется в
`src` как «таблица на будущее» без потребителя (потребители — `tailRepository`, `compaction`, тесты).

## Файлы/пути

- `src/shared/lib/storage/migrations/0003_yjs_updates.ts`, `.../migrations/index.ts` (регистрация, v3)
- `src/shared/lib/storage/migrations/__tests__/migrations.test.ts` (кейс v2→v3, no-op, BLOB)
- `src/shared/lib/storage/index.ts` — `SqlValue`/`Db` уже есть; при необходимости реэкспорт типа `UpdateRow`
- `src/shared/lib/content/tail/tailRepository.ts`, `.../tail/types.ts`, `.../tail/sequence.ts`
- `src/shared/lib/content/tail/outgoing.ts` — координатор «персист → отправка» (`commitLocalUpdate`)
- `src/shared/lib/content/tail/incoming.ts` — приём апдейта из движка: карантин/generation-проверка, персист,
  применение, `title`
- `src/shared/lib/content/tail/quarantine.ts` — карантин и причины
- `src/shared/lib/content/document/open.ts` — `openNoteDocument` (snapshot + tail)
- `src/shared/lib/content/index.ts` — публичные экспорты (`openNoteDocument`, `commitLocalUpdate`,
  `receiveRemoteUpdate`, `readQuarantined`)
- `src/shared/lib/session/wipe.ts` — `yjs_updates` в скоупе (минимальная правка Epic 2, см. «Вне объёма»)
- тесты: `src/shared/lib/content/tail/__tests__/tailRepository.test.ts`, `.../ordering.test.ts`,
  `.../quarantine.test.ts`, `src/shared/lib/content/document/__tests__/openDocument.test.ts`,
  `src/shared/lib/storage/migrations/__tests__/migrations.test.ts`

## Проверка

```
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run
npm run ci
```

Grep-AC:

```powershell
Select-String -Path (Get-ChildItem src -Recurse -Include *.ts).FullName -Pattern 'withTransactionAsync'                  # пусто
Select-String -Path (Get-ChildItem src\pages,src\entities -Recurse -Include *.ts,*.tsx).FullName -Pattern 'yjs_updates'   # пусто
Select-String -Path (Get-ChildItem src\shared\lib\content -Recurse -Include *.ts).FullName -Pattern 'UPDATE notes SET title'  # только title/titleWriter.ts
Select-String -Path (Get-ChildItem src\shared\lib\storage\migrations -Recurse -Include *.ts).FullName -Pattern 'yjs_updates'  # только 0003_yjs_updates.ts
```

Тесты по частям:

```
npx vitest run src/shared/lib/content/tail
npx vitest run src/shared/lib/content/document
npx vitest run src/shared/lib/storage/migrations
```

## Вне объёма

Компакция по DV (S5), экран и индикатор (S6), реальная сеть и staging (S8), редактор и ввод текста,
локальные правки как UX-поток (в эпике нет ввода: путь «персист → отправка» проверяется тестовым входом),
`sync/push`/`sync/pull`, outbox, изменения `yjs_snapshot`, изменение `contracts/`.

**Разрешённая правка Epic 2 (узкая):** добавить `yjs_updates` в `SCOPED_TABLES`/wipe, чтобы logout чистил tail
вместе с контентом. Формулировки и поведение wipe не меняются.

## Ссылки на AD

- AD-5 — durable before ack: сначала байты в базе, потом отправка; «отправлено» не подтверждение.
- AD-25 — один SQLite, одна транзакция, миграции только вперёд, писатель сериализован.
- AD-26 — `title` — производная с одним писателем после дебаунса 300 мс; движок её не трогает.
- AD-27 — `Y.Doc` и его персист принадлежат контентному слою; сокет данных не хранит.
- AD-34 — таблица, PK и `acked` ровно те, что нужны компакции по DV.
- AD-35 — снапшот и tail скоупятся по generation, переданной вызывающим (в кадре её нет); generation ≠
  текущей — карантин, строки сохраняются, rebase не автоматический.
- AD-43 — `clientID` документа случайный, не 1; тестовые документы — исключение.
- AD-50 — чтение БД — через движки и публичные API срезов, а не из экранов.

## Задачи (чеклист)

- [x] Миграция `0003_yjs_updates` с точным DDL и индексом; `LATEST_SCHEMA_VERSION === 3`; тест v2→v3 + no-op.
- [x] BLOB round-trip (0x00, 1 байт, 512 KiB) и `length(update)`.
- [x] `tailRepository`: `appendUpdate` (seq без дыр под параллелизмом), `readTail`, `listPending`,
  `markAcked`, `quarantine`, `deleteAcked`.
- [x] Координатор `commitLocalUpdate`: персист → отправка; падение вставки не отправляет; падение отправки
  не теряет строку.
- [x] Входящий апдейт: generation приходит аргументом вызова (из тикета/открытого документа, не из кадра) →
  карантин/generation-проверка → персист → применение → `title` (300 мс).
- [x] `openNoteDocument`: snapshot + tail по `seq`, порядок не зависит от вставки, `appliedSeq`.
- [x] Карантин: `quarantined = 1`, снапшот байт-в-байт не изменён, строки сохранены, `NOTE_GENERATION_STALE`
  → `read-only` без переподключений.
- [x] `yjs_updates` в wipe-скоупе; регрессионный страж «после wipe сокетов нет».
- [x] Гейты 0 и grep-AC; отчёт по стори; коммит `feat(E3-S4): …`.

## Отчёт по сборке

### DDL и версия схемы

До: `PRAGMA user_version = 2`; таблицы `notes`, `sync_state`, `yjs_snapshot`.
После: `PRAGMA user_version = 3`, `LATEST_SCHEMA_VERSION === 3`, `MIGRATIONS = [init, yjs_snapshot, yjs_updates]`.
Создана таблица ровно из AC1 — `note_id TEXT NOT NULL`, `generation INTEGER NOT NULL`, `seq INTEGER NOT NULL`,
`"update" BLOB NOT NULL`, `acked INTEGER NOT NULL DEFAULT 0`, `quarantined INTEGER NOT NULL DEFAULT 0`,
`PRIMARY KEY (note_id, generation, seq)` — и индекс `idx_yjs_updates_pending` по
`(note_id, generation, acked, quarantined, seq)`. Состав колонок `yjs_snapshot` не изменился.

Доказательства (`src/shared/lib/storage/migrations/__tests__/migrations.test.ts`):

- v2→v3: база доведена `applyMigrations(..., [MIGRATIONS[0], MIGRATIONS[1]])` до `user_version = 2`, в неё
  записаны `notes` (title, `note_generation = 3`), `sync_state` (`cursor-2`, `watermark-2`, auth generation 9)
  и `yjs_snapshot` (`state = 00 01 02`, `applied_seq = 4`, `etag`, `last_used_at = 77`); после reopen —
  `schemaVersion = 3`, все значения совпадают байт-в-байт, `yjs_updates` пуста;
- повторный запуск — no-op: `PRAGMA schema_version` не меняется, `user_version` остаётся 3, строки на месте;
- BLOB round-trip: `0x00`, `0xff` (1 байт) и 512 KiB (шаблон `i % 251`) читаются обратно без искажений,
  `typeof(update) = 'blob'`, `length(update) = 1/1/524288` — байты, не символы;
- DDL-тест сверяет `PRAGMA table_info` (типы, `NOT NULL`, `DEFAULT 0`, порядок PK 1-2-3) и
  `PRAGMA index_xinfo` (порядок ключевых колонок индекса).

### Порядок «персист → отправка» (AC3)

Тест `ordering.test.ts` пишет трассу событий: обёртка драйвера отмечает вход в эксклюзивную транзакцию
(`db:append`), колбэк отправки — `socket:send`. Три правки подряд дают ровно
`['db:append','socket:send','db:append','socket:send','db:append','socket:send']`, три строки `seq = 1..3`
и три кадра в том же порядке; отправленные байты равны байтам строк.

- падение вставки (`withExclusiveTransaction` бросает): `send` не вызван ни разу, наружу — типизированный
  `ContentError('TAIL_PERSIST_FAILED')`, строк в tail нет, писатель заголовка не вызван;
- `send` вернул `false`: строка остаётся `acked = 0`, `quarantined = 0`, не удаляется;
- лимиты до отправки: апдейт 921601 байт → `ContentError('MESSAGE_TOO_LARGE')`, ни строки, ни байта в сокет;
  ровно 921600 байт проходит, закодированный кадр ≤ 1 MiB (проверено кодеком S1 в тесте).

### Порядок «персист → применение» (AC4)

Трасса `['db:append','doc:apply']`: `receiveRemoteUpdate` сначала пишет `yjs_updates`, затем
`Y.applyUpdate` (событие `update` документа), затем планирует заголовок. Дубликат тех же байтов даёт новую
строку `seq = 2` (не тот же `seq`) и не меняет состояние документа байт-в-байт; `notes.title` при фейковом
писателе остаётся `NULL` — прямых записей в `notes` вне контентного слоя нет.

### Карантин и снапшот (AC5)

При generation, отличной от `notes.note_generation`, строка пишется сразу `quarantined = 1`, документ не
меняется (`Y.encodeStateAsUpdate` до/после равны), писатель заголовка не вызывается. Снапшот текущей
generation сравнивается до/после через `readSnapshot`: `state` совпадает байт-в-байт, `etag` не изменился.
`readQuarantined` возвращает строку, `deleteAcked` её не удаляет. Все три причины
(`GENERATION_MISMATCH`, `NOTE_GENERATION_STALE`, `SCHEMA_UNSUPPORTED`) прогнаны через `quarantine` и
переживают `deleteAcked` со своими `seq` в списке.

`NOTE_GENERATION_STALE → read-only` — поведение realtime-слоя S3; оно закреплено существующим тестом
`src/shared/lib/realtime/__tests__/engine.test.ts` («goes read-only on NOTE_GENERATION_STALE without
reconnecting», `socketsCount === 0`, `timers.size === 0`, тикетов 1). S4 фиксирует свою сторону: причина
входит в закрытый набор, строки сохраняются, автоматического rebase нет.

### `openNoteDocument` на перемешанных `seq` (AC6)

Снапшот `base`, затем строки вставлены в порядке `seq = 3`, `1`, `2`. Результат: заголовок `abc`,
`appliedSeq = 3`, `tailCount = 3`, и `Y.encodeStateAsUpdate` совпадает байт-в-байт с эталонным документом,
собранным применением `1→2→3`. Дубль апдейта с `seq = 4` сходится к тому же состоянию (идемпотентность
Yjs). Карантинная строка не применяется и не влияет на `appliedSeq`. Пустой документ (нет ни снапшота, ни
tail'а) — in-memory v1 с `meta.schemaVersion = 1`, `meta.noteType`, корнями `body`/`items`; строка
`yjs_snapshot` не пишется (проверено `COUNT(*) = 0`).

### Параллелизм `seq` (AC2)

`Promise.all` из 20 `appendUpdate` на одну пару: `Set(seq)` размером 20, отсортированный список `1..20`,
`readTail` возвращает непрерывный `1..20` и 20 различных байтовых апдейтов. `max(seq)` читается внутри той же
эксклюзивной транзакции, что и INSERT, поэтому очередь писателя даёт номера без дублей и дыр.

### Wipe (AC7)

`SESSION_SCOPED_TABLES = ['notes','yjs_snapshot','yjs_updates','sync_state']`; один `wipeSessionData` удаляет
всё, включая карантинные строки, оставляя схему. Страж: после wipe и `closeAllRealtime` —
`realtimeSocketsCount() === 0`, сокет `CLOSED`, `resetRealtimeForTests` не оставляет состояния. `wipe.ts`
realtime не импортирует.

### Grep-AC (фактические результаты)

| Проверка | Результат |
| --- | --- |
| `withTransactionAsync` в `src` | 0 совпадений |
| `yjs_updates` в `src/pages`, `src/entities` | 0 совпадений |
| `UPDATE notes SET title` в `src/shared/lib/content` | 1 файл — `title/titleWriter.ts` |
| `yjs_updates` в `src/shared/lib/storage/migrations` | production: `0003_yjs_updates.ts` + строка импорта в `index.ts`; тесты: `migrations.test.ts` |

Замечание по последней строке: буквальное «только `0003_yjs_updates.ts`» недостижимо, потому что AC1 тут же
требует пополнить `MIGRATIONS` — реестр обязан импортировать миграцию по имени файла. DDL и индекс
находятся ровно в одном файле; `index.ts` содержит только регистрацию. Потребители таблицы в production —
`tail/tailRepository.ts`, бюджет и вытеснение (`budget/accounting.ts`, `budget/candidates.ts`), wipe и
миграция; экранов среди них нет.

### Гейты

| Команда | Код | Итог |
| --- | --- | --- |
| `npx tsc --noEmit` | 0 | ошибок нет |
| `npx oxlint` | 0 | 0 warnings, 0 errors (245 файлов) |
| `npx steiger ./src` | 0 | No problems found |
| `npx vitest run` | 0 | 78 файлов, **928** тестов (S4 добавила 43: 40 в 4 новых файлах + 3 в миграциях) |
| `npm run ci` | 0 | все четыре гейта зелёные |

### Отклонения

1. **`"update"` в DDL — в кавычках.** Буквальный текст AC1 (`update BLOB NOT NULL`) не парсится SQLite:
   `near "update": syntax error` (проверено на `node:sqlite`). Кавычки-идентификаторы дают ровно ту колонку,
   которую требует AC1 (`update`, `BLOB`, `NOT NULL`), поэтому схема не изменилась; причина записана в
   комментарии миграции.
2. **Входящий порт отдаёт сообщение `sync-v1`, а не голый апдейт.** `handshake.ts` S3 прямо говорит: «Порт S4
   сам разберёт `sync-v1`-сообщение кодеком S1». `receiveRemoteUpdate` поэтому первым шагом разбирает
   конверт (`readIncomingUpdate`), персистит уже голые байты Yjs и только их применяет; `sync-step-1`
   отвергается как `INVALID_CONTENT_BODY` до записи. S1 не экспортирует извлечение апдейта
   (`decodeSyncMessage` сразу применяет к документу), а `src/protocol` по ограничению стори не менялся —
   конверт разбирается в контентном слое тем же каноническим способом `y-protocols` (varUint длины), подтип
   проверяется публичным `readSyncMessageType`. Это дублирование одного правила формата — кандидат на
   `readSyncUpdate` в S1 позже.
3. **Нечитаемые байты апдейта → карантин `SCHEMA_UNSUPPORTED`.** Конверт может быть корректным, а Yjs-апдейт
   внутри — пустым/мусорным. Если оставить строку чистой, каждое открытие заметки падало бы на ней снова.
   Строка сохраняется, но помечается карантинной; причина — единственная подходящая из закрытого набора
   AC5, новая причина не вводится.
4. **Нет строки проекции — тоже карантин.** Сравнивать переданную generation не с чем, а применять
   «на всякий случай» запрещено (AD-35). Строка сохраняется с `GENERATION_MISMATCH`.
5. **`baseline_commit` оставлен `7a03169`** (правило «не перезаписывать»); фактический diff S4 — от
   `36dae98`.
6. **Причина карантина не хранится** (в таблице нет колонки, AC1): `quarantine` возвращает её вызывающему,
   `readQuarantined` отдаёт строки без причины. Это соответствует AC1/AC5, но после перезапуска процесса
   UI не сможет показать, почему строка в карантине.
7. **Правки тестов Epic 2.** Удалены самодельные `CREATE TABLE yjs_updates` из трёх тестов бюджета (таблица
   теперь приходит миграцией), обновлены ожидания версии схемы до 3, а два теста вместо ручного
   `UPDATE notes SET title` используют `writeNoteTitle` — чтобы grep-AC «единственный писатель» выполнялся
   буквально.

### Открытые вопросы

1. **Проводка logout → `closeAllRealtime`.** `session/controller.ts#signOut` делает только wipe; ни один
   production-вызов не закрывает сокеты. AC7-страж проверяет композицию (wipe + `closeAllRealtime`), потому
   что `wipe.ts` по ограничению стори realtime не импортирует, а правка контроллера — вне узкой разрешённой
   правки Epic 2. Проводка — в S6 (композиционный корень экрана/сессии).
2. **Продолжение `seq` после компакции (S5).** `appendUpdate` считает `max(seq) + 1` по живым строкам. Если
   S5 удалит все подтверждённые строки, следующий `seq` снова станет 1, а `snapshot.applied_seq` останется
   больше — и критерий «покрыто до `applied_seq`» начнёт путать новую строку со старой. Нужен либо «пол» из
   снапшота, либо правило S5, которое сохраняет последний `seq`; в S4 поведение ровно то, что предписывает
   AC2.
3. **Лимит входящего апдейта.** Контракт ограничивает кадр 1 MiB (проверяется S1) и отправляемый апдейт
   900 KiB (проверяется S4/S3). Для входящего апдейта отдельной проверки 900 KiB нет: сервер обязан
   соблюдать контракт, а клиент принимает то, что влезло в кадр. Если нужно жёстче — это решение S7/S8.
4. **Владелец `Y.Doc` после `openNoteDocument`.** S4 возвращает документ вызывающему; реестр открытых
   документов/переиспользование — за S6 (в контентном слое такого реестра нет и в объём S4 не входит).
5. **Причина `NOTE_GENERATION_STALE` на практике.** Контентный слой принимает её как аргумент `quarantine`;
   кто именно передаёт её из `ERROR`-кадра — композиция S6. S3-тест подтверждает статус `read-only` без
   переподключений на уровне движка.

## Review Triage Log

Ревью проведено инлайном тремя линзами (субагенты на этой глубине делегирования недоступны): Blind Hunter
(дифф 129.8 kB → N = min(floor(√129.8 + 1), 10) = 10 находок), Edge Case Hunter (обход ветвей и границ
изменённых строк) и Verification Gap (поведение → потребитель → тест). Каждая находка проверена по коду;
после патчей гейты перезапущены: `tsc` 0, `oxlint` 0, `steiger` 0, `vitest` 0 — 78 файлов / 928 тестов,
`npm run ci` 0. Итерация ревью — 1.

| № | Находка | Вердикт | Что установлено и куда направлено |
| --- | --- | --- | --- |
| 1 | `receiveRemoteUpdate` считает вход голым Yjs-апдейтом, а порт `onUpdate` S3 отдаёт всё сообщение `sync-v1` (`handshake.ts`: «Порт S4 сам разберёт…»). При штатной проводке в tail легли бы байты конверта, а `Y.applyUpdate` упал бы | `high` | Реально: без разбора конверта S6 получала бы неработающий приём. **patch** — `readIncomingUpdate` (подтип через публичный `readSyncMessageType`, payload каноническим varUint `y-protocols`) до записи в БД; тесты переведены на `encodeSyncUpdate`/`encodeSyncStep2`; `sync-step-1`, обрезанный и с хвостом конверты отвергаются `INVALID_CONTENT_BODY` без записи. |
| 2 | Корректный конверт с пустым/мусорным Yjs-апдейтом: строка персистится чистой, `Y.applyUpdate` бросает, и каждое следующее открытие заметки падает на этой же строке — tail «отравлен» | `high` | Реально (`Y.applyUpdate` на `[]` и `ff ff ff ff ff` бросает «Unexpected end of array»). **patch** — при ошибке применения строка помечается `quarantined = 1` с причиной `SCHEMA_UNSUPPORTED`, наружу возвращается карантинный результат; тест «quarantines a well-formed message with unreadable update bytes». |
| 3 | `openNoteDocument` при исключении `Y.applyUpdate` (испорченный снапшот/строка) не уничтожает созданный `Y.Doc` | `low` | Реально: утечка документа на пути ошибки. **patch** — `try/catch` с `doc.destroy()` и повторным броском; частично собранный документ наружу не отдаётся. |
| 4 | AC7 утверждает «сокет не переживает wipe», но production-композиция logout (`session/controller.ts#signOut`) не вызывает `closeAllRealtime`; тест-страж закрывает сокет сам | `medium` | Реально: после logout сокет живёт до первого кадра/PONG с чужим `epoch`. Своими силами в S4 не чинится: `wipe.ts` не имеет права импортировать realtime, а правка контроллера Epic 2 выходит за узкую разрешённую правку. **defer → S6** (композиционный корень), запись в `deferred-work.md`; в отчёте — открытый вопрос 1. |
| 5 | После компакции S5, удалившей все acked-строки, `appendUpdate` снова начнёт с `seq = 1`, а `snapshot.applied_seq` останется прежним; критерий «покрыто до applied_seq» может удалить новую строку | `maybe-false` | Нельзя установить по коду S4: S5 ещё не написан, и он может сохранять «пол» номера. Что решит вопрос — реализация компакции S5 (сохраняет ли она последний `seq`/пол). **defer → S5**, запись в `deferred-work.md`; в отчёте — открытый вопрос 2. |
| 6 | Буквальный DDL AC1 (`update BLOB NOT NULL`) не парсится SQLite — `near "update": syntax error` | `low` | Реально, но схема не страдает: `"update"` — тот же идентификатор с типом `BLOB NOT NULL`. **patch** — кавычки в миграции + тест `PRAGMA table_info`; отклонение 1 в отчёте. |
| 7 | `markAcked`/`quarantine`/`deleteAcked` строят `seq IN (?, …)` на весь список; при числе `seq` выше лимита переменных SQLite вызов упадёт | `low` | Крайне редкий сценарий (нужны десятки тысяч строк в tail на одну generation), а фикс добавляет батчинг и второй цикл в каждую запись. Отклонено: ущерб в повседневном использовании недоказуем, сложность выше пользы. |
| 8 | `readTail` не валидирует `afterSeq` (отрицательный/`NaN`) | `low` | Внутренний вызов `openNoteDocument` всегда передаёт 0, S5 будет передавать `applied_seq` из БД; `NaN` в публичный путь не приходит. Отклонено: проверка добавила бы ветку ради недостижимого значения. |
| 9 | Входящий апдейт не проверяется на 900 KiB (проверяется только кадр 1 MiB) | `low` | AC3 говорит о лимите **до отправки**; входящий кадр ограничен S1, а сервер обязан соблюдать контракт. Отклонено: усиление — решение S7/S8, а не S4. |
| 10 | `assertSendableFrame` кодирует кадр, а затем `handle.sendUpdate` кодирует его ещё раз — двойная работа | `low` | Реально, но это доли миллисекунды против записи BLOB и единственный способ доказать лимиты «до отправки» без второго владельца кодека. Отклонено. |
| 11 | Комментарий `ContentError` не описывает `INVALID_CONTENT_BODY` для `sync-v1`-конверта | `low` | **patch** — комментарий расширен (конверт без апдейта). |
| 12 | Verification gap: нет теста на падение вставки в `receiveRemoteUpdate` (`TAIL_PERSIST_FAILED`) и на отсутствие применения в этом случае | `low` | **patch** — тест с драйвером, бросающим транзакцию: ошибка типизирована, документ байт-в-байт прежний. |
| 13 | Verification gap: битые конверты (обрезанный, с хвостом, `sync-step-1`) и нечитаемый апдейт не покрыты тестами | `low` | **patch** — три кейса в `quarantine.test.ts`, все три отвергаются до записи либо уходят в карантин. |
| 14 | Verification gap: принятие `sync-step-2` (основной путь первого handshake) не проверено — тесты использовали только `update` | `low` | **patch** — тест с `encodeSyncStep2`: сообщение принимается, документ применяется, `seq = 1`. |
| 15 | `readQuarantined` не отдаёт причину карантина, после перезапуска UI её не узнает | `false` | Причина — не колонка по AC1; `quarantine` возвращает её вызывающему, а хранение последней причины в строке обещало бы больше, чем таблица знает (AC5). Отклонено на опровержении. |
| 16 | `markAcked` разрешает подтвердить карантинную строку | `false` | На `listPending`/`deleteAcked` это не влияет (`quarantined = 0` в обоих запросах), а «подтвердить» ≠ «применить». Отклонено. |
| 17 | `commitLocalUpdate` не сверяет generation с `notes.note_generation`: локальная правка под устаревшую generation станет невидимой для `openNoteDocument` текущей | `low` | Движок S3 в этом случае уводит заметку в `read-only` (переподключения нет), а generation — контракт вызывающего (AC3); дублирование проверки в S4 добавило бы второго владельца этого решения. Отклонено. |
| 18 | `openNoteDocument` не проверяет `meta.schemaVersion`/`meta.noteType` у снапшота и tail'а | `low` | Локальные данные уже прошли guard'ы при записи (E2-S4/E2-S5), AC6 требует сборки, а не повторной валидации; нечитаемые байты теперь не попадают в tail (находка 2). Отклонено. |
| 19 | `readIncomingUpdate` не является частью публичного API `content/index.ts` | `false` | Это внутренний адаптер порта; наружу отдаётся `receiveRemoteUpdate`, и второй двери к разбору кадров быть не должно (AD-50). Отклонено. |
| 20 | Дублирование `fakeTitleWriter`/`tracingDriver` в двух тестовых файлах; `flush(8)` фиксированное число микрозадач | `low` | Тестовые помощники по 15 строк и детерминированный `flush` — сложность вынесения в общий модуль выше пользы; поведение от этого не меняется. Отклонено. |

Итог: `intent_gap` и `bad_spec` отсутствуют — цикл возврата не требуется; шесть находок исправлены патчами
(включая два `high` и три verification-gap теста), две переведены в `deferred-work.md` (S6 и S5), остальные
отклонены с обоснованием выше. Петля ревью — итерация 1.
