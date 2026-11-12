---
story: E3-S4
epic: 3
title: "Durable tail — миграция v3 yjs_updates, порядок «персист → отправка», snapshot + tail по seq, карантин generation, отличной от текущей"
status: ready-for-dev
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

- [ ] Миграция `0003_yjs_updates` с точным DDL и индексом; `LATEST_SCHEMA_VERSION === 3`; тест v2→v3 + no-op.
- [ ] BLOB round-trip (0x00, 1 байт, 512 KiB) и `length(update)`.
- [ ] `tailRepository`: `appendUpdate` (seq без дыр под параллелизмом), `readTail`, `listPending`,
  `markAcked`, `quarantine`, `deleteAcked`.
- [ ] Координатор `commitLocalUpdate`: персист → отправка; падение вставки не отправляет; падение отправки
  не теряет строку.
- [ ] Входящий апдейт: generation приходит аргументом вызова (из тикета/открытого документа, не из кадра) →
  карантин/generation-проверка → персист → применение → `title` (300 мс).
- [ ] `openNoteDocument`: snapshot + tail по `seq`, порядок не зависит от вставки, `appliedSeq`.
- [ ] Карантин: `quarantined = 1`, снапшот байт-в-байт не изменён, строки сохранены, `NOTE_GENERATION_STALE`
  → `read-only` без переподключений.
- [ ] `yjs_updates` в wipe-скоупе; регрессионный страж «после wipe сокетов нет».
- [ ] Гейты 0 и grep-AC; отчёт по стори; коммит `feat(E3-S4): …`.

## Отчёт по сборке

_Заполняется сборщиком._ Обязательно: DDL и `PRAGMA user_version` до/после, чем доказан порядок
«персист → отправка» (трасса событий), чем доказано, что карантин не перезаписал снапшот (сравнение байтов),
как проверен `openNoteDocument` на перемешанных `seq`, что показали grep-AC, отклонения, открытые вопросы.
