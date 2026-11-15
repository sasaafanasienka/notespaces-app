---
story: E7-S3
epic: E7
title: "Команды расписания байтами: PUT_SCHEDULE и DELETE_SCHEDULE в ветке заметки"
status: done
baseline_commit: 1b53b7824c724137cc35e771d8a0ec1c3ebc564b
depends_on: [E7-S1, E7-S2]
ad: [AD-21, AD-29, AD-31, AD-38, AD-49]
requirements: [FR3, FR10, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, AR4, AR5, AR6, AR10]
---

# E7-S3 — Команды расписания байтами: `PUT_SCHEDULE` и `DELETE_SCHEDULE` в ветке заметки

## Цель

Включить расписание в поток намерения, не изобретая второго механизма. Сегодня `outbox` знает ровно три
команды: `SUPPORTED_OUTBOX_TYPES = ['CREATE_NOTE','DELETE_NOTE','RESTORE_NOTE']`
(`outbox/types.ts:87–94`), а `deriveEntityId` на любом другом типе бросает `OUTBOX_UNSUPPORTED_COMMAND`
(`:220–232`). `enqueue.ts:18–22` прямо объясняет, почему так: «принять и не отправить — потерянное
намерение, которое выглядит сохранённым». Теперь потребитель появился, и команда становится настоящей.

Три правила, без которых эта команда опасна:

1. **`noteBaseVersion` — это `Note.version`, а не версия расписания.** Отдельной версии расписания нет
   (AD-21): успешный `PUT_SCHEDULE` **продвигает** `Note.version` (так написано в описании операции в
   контракте). Значит `baseVersion` обязан быть снят с проекции на момент постановки, а не «примерно».
2. **`baseSchedule` — не украшение.** При создании это `null`; при замене — `PutScheduleValue` того
   расписания, которое клиент видел. Без него сервер не может отличить «заменить то, что я видел» от
   «перезаписать чужое».
3. **Ветка — единица блокировки.** `PUT_SCHEDULE`/`DELETE_SCHEDULE` несут `noteBaseVersion`, значит
   блокируются веткой **заметки**; `PATCH_OCCURRENCE` (E7-S4) — веткой **occurrence**. `entity_id` обеих
   команд расписания — `noteId` (иначе сервер не поймёт, к чему они), поэтому «ветка» нельзя вычислять как
   «`entity_id` плюс тип» вслепую: коалесценция, «одна команда за батч» и каскад `REJECTED` считаются по
   ветке, объявленной явно, а не по совпадению строк.

## User story

Как пользователь, я хочу назначить заметке дату и повторение в самолёте, закрыть приложение и после посадки
получить ровно то, что выбрал, — один раз, без «а теперь у неё две даты» и без тихой перезаписи чужого
изменения, сделанного с другого устройства.

## Acceptance Criteria

**AC1 — `PUT_SCHEDULE` ставится байтами с `noteBaseVersion` и `baseSchedule`.**
**Given** заметка со строкой проекции (`version = V`, расписание есть или отсутствует),
**When** пользователь сохраняет расписание,
**Then** в `outbox` появляется строка с `type = 'PUT_SCHEDULE'`, `entity_id = noteId`,
`command_id` = новый ULID, а `payload_json` — полный `PutScheduleCommand` контракта:
`{ commandId, type: 'PUT_SCHEDULE', noteId, noteBaseVersion: V, baseSchedule, schedule }`,
**And** `schedule` — `PutScheduleValue` (`id`, `startDate`, `timezone`, `recurrence`), `id` — идентификатор
существующего расписания при замене и новый ULID при создании,
**And** `baseSchedule` — `null`, если локального расписания нет, и `PutScheduleValue` подтверждённого
расписания (`schedules`, E7-S1/S2), если оно есть; ни одно поле не нормализуется,
**And** payload сериализуется **один раз** каноническим JSON: повторная сериализация того же входа даёт те же
байты, `command_id`/`type`/`entity_id` в колонках равны полям внутри payload,
**And** **Given** заметки в проекции нет (черновик `CREATE_NOTE` ещё не подтверждён), **Then** типизированный
отказ `SCHEDULE_NOTE_NOT_READY`, команда не ставится: у черновика нет `Note.version`, и `noteBaseVersion`
взять неоткуда.

**AC2 — `DELETE_SCHEDULE` ставится байтами и не выдумывает поле.**
**Given** заметка с подтверждённым расписанием,
**When** пользователь удаляет расписание,
**Then** в `outbox` появляется `DeleteScheduleCommand` (`commandId`, `type`, `noteId`, `noteBaseVersion`),
`entity_id = noteId`,
**And** поля «id расписания» в команде нет, потому что контракт его не объявляет: на сервер уходит
идентификатор заметки и базовая версия,
**And** при отсутствии подтверждённого расписания и при отсутствии незавершённой `PUT_SCHEDULE` удаление не
ставится вовсе (нечего удалять), а экран получает состояние «расписания нет»,
**And** повторное удаление после отправленной команды не создаёт вторую: строка уже не `PENDING`.

**AC3 — Payload неизменяем, рестарт возвращает те же байты.**
**Given** сохранённые команды расписания,
**When** их читают,
**Then** API репозитория не содержит операции, меняющей `payload_json`, `command_id`, `type` или `entity_id`;
`Select-String 'UPDATE outbox'` показывает только `state`, `attempts`, `conflict_json`,
**And** **Given** строки `IN_FLIGHT` после падения, **When** старт сессии, **Then** все становятся `PENDING` в
одной транзакции с побайтово теми же `payload_json` и сохранённым `attempts` (AD-30),
**And** **Given** `duplicate: true` в результате push, **Then** исход ровно тот же, что у первого результата,
второго эффекта нет, повторной отправки нет,
**And** **Given** `COMMAND_ID_REUSED`, **Then** терминальный `REJECTED` без ретрая.

**AC4 — Ветка заметки: замена только внутри ветки и только неотправленной.**
**Given** на заметку есть незавершённая команда расписания (`PENDING`, `attempts = 0`),
**When** приходит новое намерение о расписании этой заметки,
**Then** в **одной** транзакции прежняя строка расписания заменяется новой (новый ULID, новые байты), и в
очереди на эту заметку остаётся **не более одной** команды расписания — иначе следующая команда уехала бы с
устаревшей `noteBaseVersion` и получила бы `CONFLICT` на собственное предыдущее действие,
**And** поддержаны все четыре перехода: `PUT`→`PUT`, `DELETE`→`DELETE`, `DELETE`→`PUT`, `PUT`→`DELETE`;
в последнем случае (пользователь создал расписание офлайн и тут же убрал его) очередь остаётся **без** команды
расписания, и «фантомный» `DELETE_SCHEDULE` на сервер не уходит — удалять там нечего,
**And** замена запрещена, если у ветки есть история: любая строка в `IN_FLIGHT`, `APPLIED`, `PARKED`,
`RESOLVED`, `REJECTED` или с `attempts > 0` — тогда новая команда встаёт отдельной строкой и ждёт,
**And** коалесценция никогда не заменяет команду **другой ветки** и другого пространства id: `DELETE_NOTE` и
`PUT_SCHEDULE` одной заметки живут рядом и уходят по порядку, а `PATCH_OCCURRENCE` (E7-S4) с
`entity_id = occurrenceId` не затрагивается вовсе.

**AC5 — Одна команда на ветку за батч, каскад по ветке.**
**Given** батч, в котором у одной заметки есть и `DELETE_NOTE`, и `PUT_SCHEDULE`,
**When** формируется тело push,
**Then** `nextBatch` и `firstCommandPerEntity` отдают не более одной команды на **ветку** (в порядке `rowid`),
остальные ждут следующего прохода: отправлять две команды одной ветки в одном батче значит решить за сервер,
каким будет исход первой,
**And** батч по-прежнему ≤ `SYNC_PUSH_BATCH_LIMIT = 50` (контракт допускает 100; спина — 50),
**And** **Given** `REJECTED` на команде расписания, **Then** в той же транзакции `REJECTED` получают
незавершённые команды **той же ветки**, а команды другой ветки этой заметки и команды других заметок
остаются нетронутыми,
**And** **Given** `CONFLICT` на команде расписания, **Then** `conflict_json` = полученный `MetadataConflict`
как есть (`entityId`, `currentVersion`, `fields[].path/base/local/remote`), state `PARKED`, ветка заметки
больше не отдаёт команд, а ветка occurrence этой заметки — отдаёт,
**And** **Given** резолюция конфликта расписания, **Then** создаётся **новая** команда расписания с
`noteBaseVersion = conflict.currentVersion` и прежним намерением; `PARKED` → `RESOLVED`; payload ни одной
существующей строки не изменён.

**AC6 — `APPLIED` не пишет проекцию.**
**Given** результат `APPLIED` для `PUT_SCHEDULE` или `DELETE_SCHEDULE`,
**When** он применяется,
**Then** меняется только `outbox.state`; строки `schedules` и `occurrences` **не** создаются и не
удаляются — они появляются и исчезают исключительно из pull (E7-S2),
**And** оптимистичной записи в `schedules` нет ни в одном пути: экран показывает намерение отдельно от
подтверждённого значения (E7-S5),
**And** `entityId`/`version` из результата доступны только в результате и не превращаются в колонку.

**AC7 — Только для `READY`, fence по заметке, контент не логируется.**
**Given** заметка в корзине (`TOMBSTONED`) или в `PURGING`,
**When** ставится команда расписания,
**Then** типизированный отказ: расписание удалённой заметки не редактируется (AD-46),
**And** **Given** workspace или заметка зафенсены (`ACCESS_REVOKED`), **Then** постановка отвергается
существующим `OUTBOX_ERROR_CODES.accessRevoked`, ни одной строки не появляется,
**And** в логах и отчёте — `noteId`, `commandId`, `type`, `noteBaseVersion`, числа; ни `payload_json`, ни
`recurrence`, ни `timezone` как контента (AD-39).

**AC8 — Границы, conformance, гейты.**
**Given** полный прогон,
**When** гоняют гейты,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** `contracts/` (включая 1.1.0 и `fixtures.yaml`), `ARCHITECTURE-SPINE.md`,
`src/shared/api/transport.ts`, `src/protocol/`, `package.json` — без diff; новых зависимостей нет,
**And** фикстуры `sync` (часть push) и `deduplication` исполняются: «exact applied replay» даёт
`duplicate: true` с тем же `version`, «command id reused» — `REJECTED`/`COMMAND_ID_REUSED`,
**And** правки живут в `shared/lib/sync`; `pages`/`widgets` не импортируют `shared/lib`; публичный API
`sync` пополняется только тем, у чего есть потребитель (E7-S5),
**And** порядок AD-30 не изменён: один push и один pull, `initial snapshot` только без курсора, компакция
только по DV.

## Файлы/пути

- `src/shared/lib/sync/outbox/types.ts` — `SUPPORTED_OUTBOX_TYPES` += `PUT_SCHEDULE`, `DELETE_SCHEDULE`;
  `SupportedOutboxCommand` расширяется двумя формами контракта; `deriveEntityId` получает ветки
  `PUT_SCHEDULE`/`DELETE_SCHEDULE` → `noteId`; новая функция `commandBranch(command):
  'note' | 'occurrence'` — единственное место, где ветка объявлена.
- `src/shared/lib/sync/outbox/enqueue.ts` — `EnqueueCommandInput` += `PutScheduleEnqueueInput`,
  `DeleteScheduleEnqueueInput`; `toSyncCommand` собирает обе формы.
- `src/shared/lib/sync/outbox/coalesce.ts` — замена внутри ветки расписания (четыре перехода AC4);
  `SELECT_BLOCKING_SQL` остаётся «история ветки блокирует замену».
- `src/shared/lib/sync/outbox/batch.ts` — выборка не отдаёт команд ветки с `PARKED` и не более одной
  команды на ветку за батч (сегодня — на `entity_id`).
- `src/shared/lib/sync/push.ts` — `firstCommandPerEntity` → «первая команда каждой ветки»; каскад
  `REJECTED` считается по ветке.
- `src/shared/lib/sync/schedules.ts` — новый движок: `putSchedule`, `deleteSchedule`,
  `readScheduleIntent` (последняя незавершённая команда расписания для экрана), `SCHEDULE_ERROR_CODES`
  (`SCHEDULE_NOTE_NOT_READY`, `SCHEDULE_ACCESS_REVOKED`, `SCHEDULE_INVALID_VALUE`).
- `src/shared/lib/sync/conflicts.ts` — `commandFor` += `PUT_SCHEDULE`/`DELETE_SCHEDULE` (резолюция против
  `currentVersion` в `noteBaseVersion`).
- `src/shared/lib/sync/index.ts` — публичный API новых функций и типов.
- Тесты: `sync/outbox/__tests__/outbox.test.ts` (+два типа, `entity_id`, байты), `coalesce.test.ts`
  (+четыре перехода, запрет при истории), `batch.test.ts` (+одна команда на ветку, `PARKED`),
  `sync/__tests__/scheduleCommands.test.ts` (новый), `push.test.ts` (+`duplicate`, `CONFLICT` → `PARKED`
  ветки заметки, каскад по ветке), `conflicts.test.ts` (+резолюция расписания).

**Где именно сегодняшнее поведение отсутствует (проверено по коду):**

- `src/shared/lib/sync/outbox/types.ts:87–94` — три типа; `:220–232` — `deriveEntityId` бросает
  `Unsupported` на `PUT_SCHEDULE`/`DELETE_SCHEDULE`.
- `src/shared/lib/sync/outbox/enqueue.ts:18–22` — комментарий: команды расписаний «отвергаются
  типизированно», потому что потребителя нет.
- `src/shared/lib/sync/outbox/coalesce.ts:45–69` — блокировка по `entity_id` и замена по `type`; перехода
  `PUT`↔`DELETE` нет.
- `src/shared/lib/sync/outbox/batch.ts:33–72` — `SYNC_PUSH_BATCH_LIMIT = 50`, выборка `PENDING` без
  `PARKED` по `entity_id`.
- `src/shared/lib/sync/push.ts:177–193` — `firstCommandPerEntity` считает по `entity_id`; `:235–290` —
  `applyResult`, `markParked`, `rejectWithDependents`.
- `src/shared/lib/sync/conflicts.ts:224–262` — `canResolveConflict`/`commandFor` знают только
  `DELETE_NOTE`/`RESTORE_NOTE`.

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/shared/lib/sync/outbox
npx vitest run src/shared/lib/sync/__tests__/scheduleCommands.test.ts
npx vitest run src/shared/lib/sync/__tests__/push.test.ts
npx vitest run src/shared/lib/sync/__tests__/conflicts.test.ts
npx vitest run src/test/contract
npx vitest run
npm run ci
```

Байты и производные колонки (AC1–AC3):

```text
Select-String -Path src\shared\lib\sync\outbox\*.ts -Pattern "PUT_SCHEDULE|DELETE_SCHEDULE|noteBaseVersion|baseSchedule|commandBranch"
Select-String -Path src\shared\lib\sync\outbox\repository.ts -Pattern "UPDATE outbox"
```

Вторая команда обязана показывать только `state`, `attempts`, `conflict_json`.

Ветка и каскад (AC4, AC5):

```text
Select-String -Path src\shared\lib\sync\push.ts,src\shared\lib\sync\outbox\batch.ts -Pattern "entityId|branch|PARKED"
Select-String -Path src\shared\lib\sync\conflicts.ts -Pattern "PUT_SCHEDULE|DELETE_SCHEDULE|currentVersion"
```

Диф границ:

```text
git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
```

## Вне объёма

`PATCH_OCCURRENCE` — E7-S4 (там же парковка ветки occurrence и overlay). UI расписания — E7-S5. Окно
occurrence — E7-S6. Прямые HTTP-вызовы `PUT`/`DELETE /notes/{noteId}/schedule` из экрана: в этом клиенте
намерение идёт только через outbox, второй путь записи запрещён (иначе офлайн-редактирование невозможно, R8).
Замена `recurrence` «на месте» (payload не редактируется — только новая команда). Новая колонка под ветку:
ветка выводится функцией `commandBranch`, схема не меняется. Удаление `PARKED`-команды без резолюции —
отдельное решение (AD-31 описывает только резолюцию новой командой). Правки `contracts/`, спины,
`transport.ts`, `src/protocol/`, `package.json`. Новые зависимости.

Долги, которые эта стори **не** закрывает и не прячет: Q2 (серверная чистка `Y.Doc`, rebase) — не про
metadata-команды; durable delete set (вариант B) — про удаления в Yjs; редактор checklist (R6) — расписание
его не касается; awareness — UI не делается; workspace и участники (R2–R4) — онлайн-мутации AD-48 и своих
команд не получают; уборка Q16-хвоста — отдельная работа.

## Ссылки на AD

- **AD-21** — версия расписания в агрегате заметки: команды расписания используют `noteBaseVersion`;
  отдельной версии расписания нет, поэтому «сохранить расписание» всегда двигает `Note.version`.
- **AD-29** — outbox хранит байты: команда сериализуется один раз, ретрай и рестарт передают ту же строку,
  изменение намерения — новая команда с новым ULID, коалесценция — только замена неотправленной.
- **AD-31** — `CONFLICT` паркует ветку сущности: для команд расписания это ветка заметки; сохранённый
  конфликт переживает рестарт и не снимается pull; резолюция — новая команда против `currentVersion`.
- **AD-38** — ошибки типизированы: неизвестный код не маппится, `COMMAND_ID_REUSED` терминален, прочие 4xx
  не ретраятся.
- **AD-49** — `PUT_SCHEDULE`/`DELETE_SCHEDULE` остаются на `noteBaseVersion`, а `PATCH_OCCURRENCE`
  паркуется по occurrence: две ветки, а не одна «сущность заметки».

## Задачи (чеклист)

- [x] `SUPPORTED_OUTBOX_TYPES` += `PUT_SCHEDULE`, `DELETE_SCHEDULE`; `deriveEntityId` → `noteId`.
- [x] `commandBranch(command)`: `note` для `CREATE_NOTE`/`DELETE_NOTE`/`RESTORE_NOTE`/`PUT_SCHEDULE`/
      `DELETE_SCHEDULE`, `occurrence` для `PATCH_OCCURRENCE`; единственное место объявления ветки.
- [x] `toSyncCommand` собирает `PutScheduleCommand` (`noteBaseVersion`, `baseSchedule`, `schedule`) и
      `DeleteScheduleCommand` (`noteBaseVersion`).
- [x] `schedules.ts`: `putSchedule` (снимает `noteBaseVersion` с проекции, `baseSchedule` из `schedules`),
      `deleteSchedule`, `readScheduleIntent`, коды `SCHEDULE_*`.
- [x] Отказ `SCHEDULE_NOTE_NOT_READY` для черновика/`TOMBSTONED`/`PURGING`; fence по заметке/workspace.
- [x] Коалесценция: четыре перехода, «не более одной команды расписания на заметку», запрет при истории.
- [x] `batch.ts`/`push.ts`: одна команда на ветку за батч; каскад `REJECTED` и парковка — по ветке.
- [x] `conflicts.ts`: `commandFor` для `PUT_SCHEDULE`/`DELETE_SCHEDULE` с `currentVersion`.
- [x] Тест «payload не редактируется»: `Select-String 'UPDATE outbox'` — только три колонки.
- [x] Тест рестарта: `IN_FLIGHT` → `PENDING`, байты те же, `attempts` сохранён.
- [x] Фикстуры `sync`/`deduplication`; тесты `duplicate` и `COMMAND_ID_REUSED`.
- [x] Гейты 0; границы без diff. Коммит `feat(E7-S3): …` делает разработчик стори.

## Отчёт по сборке

**Итог.** Стори реализована одним срезом `shared/lib/sync`: `PUT_SCHEDULE` и `DELETE_SCHEDULE`
ставятся байтами, `noteBaseVersion` и `baseSchedule` снимаются с проекции, замена и отмена считаются
по намерению расписания, батч, каскад и парковка — по объявленной ветке. Один коммит `feat(E7-S3)`.
Спека: `spec-e7-s3-schedule-commands-bytes-and-note-branch.md`.

**Что изменено.**
- `src/shared/lib/sync/outbox/types.ts` — `SUPPORTED_OUTBOX_TYPES` += `PUT_SCHEDULE`/`DELETE_SCHEDULE`;
  `SupportedOutboxCommand` и `deriveEntityId` (+`noteId`); `COMMAND_BRANCHES` — единственная таблица
  «тип → ветка», плюс `commandBranch`/`commandBranchOfType`/`commandTypesInBranch`,
  `SCHEDULE_COMMAND_TYPES`, две формы входа.
- `outbox/enqueue.ts` — `toSyncCommand` собирает обе команды контракта; `assertNoteFence` для отмены.
- `outbox/coalesce.ts` — замена внутри намерения расписания (четыре перехода), запрет замены при
  истории намерения, `cancelUnsentScheduleIntent` (снятие неотправленного `PUT` без «фантомного»
  `DELETE`).
- `outbox/repository.ts` — каскад `REJECTED` и `replaceUnsent…` по типам ветки; удаление строк по
  `command_id` в транзакции (снятие намерения).
- `outbox/batch.ts` — две выборки по веткам: одна команда ветки по `rowid`, ветка с `PARKED` не
  отдаёт команд, ≤ 50.
- `outbox/schedulePayload.ts` (новый) — один разбор сохранённой команды для резолюции и экрана.
- `outbox/sql.ts` (новый) — один помощник `?`-списков вместо трёх копий.
- `push.ts` — `firstCommandPerBranch` (ключ «вид ветки + `entity_id`»).
- `conflicts.ts` — `commandFor` для `PUT_SCHEDULE` (прежнее намерение из байтов) и `DELETE_SCHEDULE`.
- `sync/schedules.ts` (новый) — `putSchedule`, `deleteSchedule`, `readScheduleIntent`,
  `SCHEDULE_ERROR_CODES` (`SCHEDULE_NOTE_NOT_READY`, `SCHEDULE_INVALID_VALUE`), `ScheduleError`;
  форма `Recurrence` только проверяется (ни одной даты, ни одного `occ:v1:`).
- `sync/index.ts`, `outbox/index.ts` — публичный API (потребитель — E7-S5).

**Переписанные старые ожидания (с причиной).**
- `outbox.test.ts`: «refuses a command type that this build does not send» — `PUT_SCHEDULE` стал
  поддержан, поэтому «неотправляемый» тип — `PATCH_OCCURRENCE` (E7-S4).
- `outbox.test.ts`: «derives entityId only for the three supported commands» → «five»: у команд
  расписания `entity_id` = `noteId` (AD-21).
- `batch.test.ts`: «keeps insertion order per entity and across entities» — раньше ожидались все
  четыре команды; теперь AC5 требует одну на ветку, вторые проверяются следующим проходом.
- `coalesce.test.ts`: «does not replace a command of another kind» — `nextBatch` отдаёт только
  `CREATE_NOTE`, `DELETE_NOTE` той же ветки ждёт следующего прохода (AC5).

**Числа гейтов (2026-11-15).** `npx tsc --noEmit` 0; `npx oxlint` 0 (423 файла, 97 правил);
`npx steiger ./src` 0 («No problems found!»); `npx vitest run` 0 — **160 файлов / 1893 теста**
(было 159 / 1833); `npm run ci` 0. Точечно: `sync/outbox` 77, `scheduleCommands` 42, `push` 33,
`conflicts` 21, `src/test/contract` 24. Границы (`contracts/`, спина, `transport.ts`,
`src/protocol/`, `package.json`) — без diff; `Select-String 'UPDATE outbox'` — только
`state`/`attempts`/`conflict_json`; `SET payload_json|command_id|entity_id|type` — пусто; `occ:v1:`
в production — пусто. Evidence: `evidence/E7-S3-schedule-commands-gates.txt`.

**Отклонения и решения.**
- Новые файлы `outbox/schedulePayload.ts` и `outbox/sql.ts` сверх списка «Файлов/путей»: один разбор
  payload на очередь/резолюцию/экран и один способ строить `?`-списки; второго объявления ветки нет.
- `SCHEDULE_ACCESS_REVOKED` не введён: AC7 требует существующий `OUTBOX_ERROR_CODES.accessRevoked`.
- Блокировка замены скоупится **намерением** расписания, а не всей веткой: буквальное «любая строка
  ветки» сделало бы четыре перехода AC4 недостижимыми после подтверждённого `CREATE_NOTE` (он
  остаётся `APPLIED` навсегда) и вернуло бы `CONFLICT` на собственное действие. Для жизненного цикла
  заметки правило ветки сохранено — поведение E6-S2 не менялось. Разбор — Design Notes спеки и
  Review Triage Log (находка 9).
- `baseSchedule` при резолюции не подменяется ответом сервера: резолюция — то же намерение против
  `currentVersion` (AD-8/AD-31), а не «принять remote».
- Первый `npm run ci` сразу после отдельного `npx vitest run` дал два таймаута по 5 с в уже
  существовавших тестах E7-S2 на 401 id; изолированный повторный прогон — 0. К правкам стори не
  относятся, названо в evidence.

**Отложено.** Одно ограничение — `deleteSchedule` после `APPLIED`-`PUT` без подтверждённого
расписания не ставит команду (буква AC2), поэтому жест «убрать» теряется до следующего pull;
записано в `deferred-work.md`, закрывается жестом E7-S5/E7-S7.

**Открытых вопросов нет.** Все решения названы выше и в Design Notes спеки; спина и контракт не
противоречат реализации (границы без diff).
