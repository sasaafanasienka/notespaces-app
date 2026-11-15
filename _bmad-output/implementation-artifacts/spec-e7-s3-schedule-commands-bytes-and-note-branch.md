---
title: 'E7-S3 — Команды расписания байтами и ветка заметки'
type: 'feature'
created: '2026-11-15'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: '0421fcc999224c554e663e15dfa2ac00f560cdab'
context:
  - '{project-root}/_bmad-output/planning-artifacts/epic-7-schedules/epics.md'
  - '{project-root}/_bmad-output/implementation-artifacts/epic-7-context.md'
  - '{project-root}/_bmad-output/implementation-artifacts/epic-7-schedules/stories/E7-S3-schedule-commands-bytes-and-note-branch.md'
  - '{project-root}/_bmad-output/planning-artifacts/architecture/architecture-notespaces-app-2026-11-11/ARCHITECTURE-SPINE.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** После E7-S1/S2 расписание и occurrence уже приходят в проекцию, но задать расписание офлайн нельзя: `outbox` знает три команды (`CREATE_NOTE`/`DELETE_NOTE`/`RESTORE_NOTE`), `deriveEntityId` на любом другом типе бросает `OUTBOX_UNSUPPORTED_COMMAND`, а `enqueue.ts` объясняет это отсутствием потребителя. `PUT_SCHEDULE`/`DELETE_SCHEDULE` контракта 1.1.0 — единственный путь записи расписания (R8, AD-29), и без них экран (E7-S5) не может ни назначить дату, ни убрать её.

**Approach:** Те же байты, что у E6-S2/S3: команда собирается один раз, `payload_json` — полный `PutScheduleCommand`/`DeleteScheduleCommand`, `entity_id = noteId`, `noteBaseVersion` снимается с проекции на момент постановки, `baseSchedule` — подтверждённое расписание или `null`. Ветка блокировки объявлена явно (`commandBranch`): `PUT/DELETE_SCHEDULE` — ветка заметки, `PATCH_OCCURRENCE` — ветка occurrence. Коалесценция, «одна команда на ветку за батч», каскад `REJECTED` и парковка `CONFLICT` считаются по ветке, а не по совпадению `entity_id`.

## Boundaries & Constraints

**Always:** payload сериализуется один раз каноническим JSON и не редактируется (AD-29); `noteBaseVersion` = `notes.version` из проекции на момент постановки, ни одно поле не нормализуется; `startDate`/`untilDate` — строки и не парсятся в `Date` (AD-14, AD-40); `PUT/DELETE_SCHEDULE` блокируются веткой заметки, `PATCH_OCCURRENCE` — веткой occurrence (AD-49); `APPLIED` пишет только `outbox.state`, проекцию пишут только pull и окно GET (AD-24); «одна команда на ветку за батч» в порядке `rowid`, батч ≤ 50, один push/один pull (AD-30); `CONFLICT` паркует ветку и переживает рестарт (AD-31); `REJECTED` терминален, каскадит только ветку (AD-38); fence и `ACCESS_REVOKED` — существующим кодом; в отчётах и ошибках — `noteId`, `commandId`, `type`, `noteBaseVersion`, числа, без payload/recurrence/timezone (AD-39); правки — в `shared/lib/sync`, одна эксклюзивная транзакция на замену (AD-25).

**Never:** второй путь записи расписания (прямой HTTP из экрана), `PATCH_OCCURRENCE` (E7-S4), UI (E7-S5), окно occurrence (E7-S6); вычисление даты повторения или `occ:v1:` id; новые колонки, миграции, зависимости; правки `contracts/`, спины, `transport.ts`, `src/protocol/`, `package.json`, `steiger.config.ts`; правка `payload_json`/`command_id`/`type`/`entity_id` существующей строки; удаление `PARKED`-команды без резолюции; логирование контента.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| PUT_CREATE | заметка `READY`, строки `schedules` нет | `PUT_SCHEDULE` с `baseSchedule: null`, `noteBaseVersion` = `notes.version`, `id` из значения, `entity_id = noteId` | — |
| PUT_REPLACE | заметка `READY`, расписание подтверждено | `baseSchedule` = `PutScheduleValue` подтверждённого, `id` = подтверждённый id; иной `id` — отказ | `SCHEDULE_INVALID_VALUE` |
| PUT_TOMBSTONED | lifecycle `TOMBSTONED`/`PURGING` | команда не поставлена | `SCHEDULE_NOTE_NOT_READY` |
| PUT_DRAFT | строки `notes` нет (черновик `CREATE_NOTE`) | команда не поставлена, `noteBaseVersion` не выдуман | `SCHEDULE_NOTE_NOT_READY` |
| PUT_FENCED | заметка/workspace зафенсены | ни одной строки в `outbox` | существующий `ACCESS_REVOKED` |
| PUT_INVALID | пустой `id`/`startDate` не `YYYY-MM-DD`/`timezone` 1…64/`recurrence` вне формы | команда не поставлена, значение не нормализовано | `SCHEDULE_INVALID_VALUE` |
| PUT_REPEAT | неотправленный `PUT_SCHEDULE` (`PENDING`, `attempts = 0`) | прежняя строка заменена новой (новый ULID, новые байты) в одной транзакции | — |
| DELETE_EXISTS | подтверждённое расписание | `DELETE_SCHEDULE` (`entity_id = noteId`, без id расписания) | — |
| DELETE_REPEAT | `DELETE_SCHEDULE` уже `PENDING`/`IN_FLIGHT`/`APPLIED`/`PARKED` | вторая строка не создаётся, возвращается существующая | — |
| DELETE_CANCEL | подтверждённого расписания нет, есть неотправленный `PUT_SCHEDULE` | неотправленный `PUT` снят, `DELETE` не создаётся, экран получает «расписания нет» | — |
| DELETE_NOTHING | подтверждённого расписания и незавершённого `PUT` нет | команда не ставится | — |
| COALESCE_HISTORY | у намерения расписания есть `IN_FLIGHT`/`APPLIED`/`PARKED`/`RESOLVED`/`REJECTED` или `attempts > 0` | замена запрещена, новая команда встаёт отдельной строкой | — |
| COALESCE_OTHER_BRANCH | рядом `DELETE_NOTE` (та же заметка) или `PATCH_OCCURRENCE` | ни одна чужая строка не заменена и не удалена | — |
| BATCH_ONE_PER_BRANCH | у заметки `DELETE_NOTE` и `PUT_SCHEDULE` | в батч идёт одна команда ветки (по `rowid`), вторая ждёт следующего прохода | — |
| BATCH_PARKED | у ветки есть `PARKED` | ветка не отдаёт ни одной команды, другая ветка той же заметки — отдаёт | — |
| REJECTED_CASCADE | `REJECTED` на команде расписания | `REJECTED` получают незавершённые команды той же ветки; другие ветки/заметки не тронуты | — |
| CONFLICT_PARK | `CONFLICT` на команде расписания | `conflict_json` как есть, `PARKED`, ветка заметки больше не отправляется | — |
| CONFLICT_RESOLVE | резолюция расписания | новая команда с `noteBaseVersion = currentVersion` и прежним намерением; `PARKED → RESOLVED`; payload старых строк не изменён | — |
| APPLIED | `APPLIED` на `PUT/DELETE_SCHEDULE` | только `outbox.state`; `schedules`/`occurrences` не тронуты | — |
| DUPLICATE | `duplicate: true` | исход ровно как у первого результата, второго эффекта и запроса нет | — |
| COMMAND_ID_REUSED | `REJECTED` с этим кодом | терминально, без ретрая | — |
| RESTART | `IN_FLIGHT` после падения | старт сессии возвращает в `PENDING` те же байты, `attempts` сохранён | — |

</frozen-after-approval>

## Code Map

- `src/shared/lib/sync/outbox/types.ts` — `SUPPORTED_OUTBOX_TYPES` (`:87–94`), `SupportedOutboxCommand` (`:103–106`), `OUTBOX_ERROR_CODES` (`:109–123`), `deriveEntityId` (`:220–232`). Добавляются два типа, две формы входа, `COMMAND_BRANCHES` (единственная таблица «тип → ветка»), `commandBranch`, `commandBranchOfType`, `commandTypesInBranch`, `SCHEDULE_COMMAND_TYPES`. SQL здесь не появляется.
- `src/shared/lib/sync/outbox/enqueue.ts` — `toSyncCommand` (`:54–85`), `assertCommandAllowed` (`:143–159`). Собирает `PutScheduleCommand`/`DeleteScheduleCommand`; `assertCommandAllowed` получает ветку из `commandBranch`, fence — по `noteId`/workspace.
- `src/shared/lib/sync/outbox/coalesce.ts` — `SELECT_BLOCKING_SQL` (`:45–47`), `SELECT_REPLACED_SQL` (`:64–69`), `coalesceCommand` (`:92–152`). Замена — внутри ветки и намерения; новое: `cancelUnsentScheduleIntent`.
- `src/shared/lib/sync/outbox/repository.ts` — `OUTBOX_COLUMNS` (`:45`), `SELECT_DEPENDENTS_SQL`/`REJECT_DEPENDENTS_SQL` (`:150–160`), `rejectWithDependents` (`:627–667`), `replaceUnsentForEntityInTransaction` (`:714–731`). Каскад и резолюция получают набор типов ветки; добавляется удаление неотправленных строк по id в транзакции.
- `src/shared/lib/sync/outbox/batch.ts` — `SYNC_PUSH_BATCH_LIMIT` (`:33`), `SELECT_BATCH_SQL` (`:41–51`), `nextBatch` (`:60–77`). Две выборки по видам ветки (без `CASE` в SQL: списки типов строятся из `COMMAND_BRANCHES`), объединение по `rowid`, ≤ 50.
- `src/shared/lib/sync/push.ts` — `firstCommandPerEntity` (`:177–193`), `applyResult` (`:235–284`). Ключ — `commandBranch` + `entityId`; `REJECTED`-каскад и `CONFLICT` уже ветко-скоропные в репозитории.
- `src/shared/lib/sync/conflicts.ts` — `canResolveConflict` (`:224–241`), `toResolutionInput` (`:244–262`), `resolveWithCurrentVersion` (`:305–388`). Новые ветки `switch` без `default`: `PUT_SCHEDULE` читает `schedule`/`baseSchedule` из сохранённого payload, `DELETE_SCHEDULE` — только `noteBaseVersion = currentVersion`.
- `src/shared/lib/sync/schedules.ts` — новый движок: `putSchedule`, `deleteSchedule`, `readScheduleIntent`, `SCHEDULE_ERROR_CODES`, `ScheduleError`, формы входа/намерения.
- `src/shared/lib/sync/index.ts` — публичный API новых функций и типов (потребитель — E7-S5).
- `src/shared/lib/storage/repositories/schedulesRepository.ts` — `readScheduleByNote` (`:121–129`, `ORDER BY generation DESC, id ASC`); только чтение. `src/shared/api/types.ts:186–195` — `Schedule`, `ScheduleValue`; `schedules` пишутся только S2/purge.
- Тесты: `sync/outbox/__tests__/{outbox,coalesce,batch}.test.ts` (ожидания «один тип»/«одна сущность» переписываются с причиной), `sync/__tests__/scheduleCommands.test.ts` (новый), `sync/__tests__/{push,conflicts}.test.ts` (+`duplicate`, `COMMAND_ID_REUSED`, парковка/резолюция расписания).
- Не менять: `contracts/`, спина, `transport.ts`, `src/protocol/`, `package.json`, `steiger.config.ts`, `changes.ts`, `pull.ts`, `purge.ts`, `session.ts`.

## Tasks & Acceptance

**Execution:**

- [x] `src/shared/lib/sync/outbox/types.ts` — `SUPPORTED_OUTBOX_TYPES` += `PUT_SCHEDULE`, `DELETE_SCHEDULE`; `SupportedOutboxCommand` += две формы контракта; `deriveEntityId` → `noteId` для обеих; `COMMAND_BRANCHES` + `commandBranch`/`commandBranchOfType`/`commandTypesInBranch` — единственное объявление ветки.
- [x] `src/shared/lib/sync/outbox/enqueue.ts` — `PutScheduleEnqueueInput`/`DeleteScheduleEnqueueInput`; `toSyncCommand` собирает обе формы; `assertCommandAllowed` — ветка через `commandBranch`.
- [x] `src/shared/lib/sync/outbox/coalesce.ts` — замена внутри ветки и намерения (четыре перехода), блокировка при истории намерения, `cancelUnsentScheduleIntent` (снятие неотправленного расписания).
- [x] `src/shared/lib/sync/outbox/repository.ts` — каскад `REJECTED` и `replaceUnsent…` по типам ветки; удаление неотправленных строк по `command_id` в транзакции.
- [x] `src/shared/lib/sync/outbox/batch.ts` — одна команда на ветку, ветка с `PARKED` не отдаёт команд, ≤ 50, порядок `rowid`.
- [x] `src/shared/lib/sync/push.ts` — `firstCommandPerBranch`; каскад и парковка остаются в репозитории.
- [x] `src/shared/lib/sync/schedules.ts` — `putSchedule` (версия и `baseSchedule` из проекции, валидация формы), `deleteSchedule` (идемпотентность, отмена неотправленного `PUT`), `readScheduleIntent`, `SCHEDULE_*`, `ScheduleError`.
- [x] `src/shared/lib/sync/conflicts.ts` — `commandFor` для `PUT_SCHEDULE`/`DELETE_SCHEDULE` против `currentVersion`; `canResolveConflict` не блокирует их.
- [x] `src/shared/lib/sync/index.ts` — публичный API новых функций, кодов и типов.
- [x] `src/shared/lib/sync/outbox/__tests__/{outbox,coalesce,batch}.test.ts` — новые типы, байты, `entity_id`, `commandBranch`, четыре перехода, «одна на ветку», `PARKED`; переписанные ожидания названы в отчёте.
- [x] `src/shared/lib/sync/__tests__/scheduleCommands.test.ts` — новый: `putSchedule`/`deleteSchedule`/`readScheduleIntent`, отказы, fence, отмена, рестарт, `duplicate`, `COMMAND_ID_REUSED`.
- [x] `src/shared/lib/sync/__tests__/{push,conflicts}.test.ts` — `duplicate`/`COMMAND_ID_REUSED` расписания, `CONFLICT` → `PARKED` ветки заметки, резолюция с `currentVersion` и неизменным payload.
- [x] Гейты 0, границы без diff, evidence `_bmad-output/implementation-artifacts/evidence/E7-S3-*.txt`.

**Acceptance Criteria:**

- Given `PUT_SCHEDULE`, when он поставлен, then `payload_json` — канонический `PutScheduleCommand` (`commandId`, `type`, `noteId`, `noteBaseVersion`, `baseSchedule`, `schedule`), `entity_id = noteId`, повторная сериализация даёт те же байты, `noteBaseVersion` = `notes.version` на момент постановки, `baseSchedule` = `null` при создании и подтверждённое `PutScheduleValue` при замене.
- Given `DELETE_SCHEDULE`, then payload — `DeleteScheduleCommand` без поля «id расписания»; повторное удаление не создаёт вторую строку; при отсутствии подтверждённого расписания и незавершённого `PUT` команда не ставится.
- Given сохранённая команда, when её читают, then API не содержит операции, меняющей `payload_json`/`command_id`/`type`/`entity_id`, `Select-String 'UPDATE outbox'` даёт только `state`/`attempts`/`conflict_json`.
- Given `IN_FLIGHT` после падения, then старт сессии возвращает `PENDING` те же байты и сохранённый `attempts` (AD-30).
- Given `duplicate: true`, then исход как у первого результата без второго эффекта и запроса; `COMMAND_ID_REUSED` — терминальный `REJECTED` без ретрая.
- Given четыре перехода `PUT→PUT`, `DELETE→DELETE`, `DELETE→PUT`, `PUT→DELETE`, then в одной транзакции остаётся не более одной команды расписания на заметку; `PUT→DELETE` без подтверждённого расписания не отправляет «фантомный» `DELETE`.
- Given у намерения расписания история (`IN_FLIGHT`/`APPLIED`/`PARKED`/`RESOLVED`/`REJECTED` или `attempts > 0`), then замена запрещена, новая команда встаёт отдельной строкой; чужая ветка/тип не заменяется.
- Given батч с `DELETE_NOTE` и `PUT_SCHEDULE` одной заметки, then в тело push идёт одна команда ветки (по `rowid`), ≤ 50; `REJECTED` каскадит только ветку; `CONFLICT` паркует ветку заметки и не мешает ветке occurrence.
- Given резолюция конфликта расписания, then создаётся новая команда с `noteBaseVersion = conflict.currentVersion` и прежним намерением, `PARKED → RESOLVED`, payload существующих строк не изменён.
- Given `APPLIED` для расписания, then меняется только `outbox.state`; `schedules`/`occurrences` не создаются и не удаляются.
- Given заметка `TOMBSTONED`/`PURGING`/отсутствует в проекции, then типизированный отказ и ни одной строки; зафенсенные заметка/workspace — существующий `ACCESS_REVOKED`.
- Given полный прогон, then `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0; `git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json` пуст.

## Implementation Notes

- **Спека — ≈5 500 токенов при ориентире 900–1600** (17 655 символов, оценка `chars/3.2`). В
  автономном режиме оставлена полной: цель одна (`PUT/DELETE_SCHEDULE` байтами и ветка заметки), но
  матрица граничных случаев и Code Map нужны исполнителю; риск context-rot назван, а не спрятан.
- **Открытых вопросов нет.** Всё, что не сказано в стори, решено по контракту/спине и записано в
  `## Design Notes`: скоуп блокировки замены по намерению (иначе четыре перехода AC4 недостижимы),
  `readScheduleIntent` включает `APPLIED` и исключает `RESOLVED`, `SCHEDULE_ACCESS_REVOKED` не
  вводится — AC7 требует существующий `OUTBOX_ERROR_CODES.accessRevoked`.
- **Что изменено.** `outbox/types.ts` (+`PUT_SCHEDULE`/`DELETE_SCHEDULE`, `COMMAND_BRANCHES`,
  `commandBranch`/`commandBranchOfType`/`commandTypesInBranch`, `SCHEDULE_COMMAND_TYPES`);
  `outbox/enqueue.ts` (две формы входа, `toSyncCommand`, `assertNoteFence`); `outbox/coalesce.ts`
  (замена внутри намерения, четыре перехода, `cancelUnsentScheduleIntent`); `outbox/repository.ts`
  (каскад и резолюция по типам ветки, `deleteCommandsInTransaction`); `outbox/batch.ts` (две
  выборки по веткам, ≤ 50, порядок `rowid`); `push.ts` (`firstCommandPerBranch`); `conflicts.ts`
  (`commandFor` для двух команд расписания); новые `outbox/schedulePayload.ts`,
  `outbox/sql.ts`, `sync/schedules.ts`; публичный API — `sync/index.ts` и `outbox/index.ts`.
- **Новые файлы — названное отклонение от «Файлов/путей» стори:** разбор сохранённого payload
  (`schedulePayload.ts`) и сборка `?`-списков (`sql.ts`) вынесены, чтобы у очереди и резолюции был
  один разбор и один способ строить параметры; второго объявления ветки нет (оба файла берут типы
  из `COMMAND_BRANCHES`).
- **`SCHEDULE_ACCESS_REVOKED` не введён** (AC7 стори требует существующий
  `OUTBOX_ERROR_CODES.accessRevoked`); в `SCHEDULE_ERROR_CODES` остались два кода, потому что у
  третьего нет ни одного места, где он мог бы быть брошен.
- **Переписанные старые ожидания (с причиной):** `outbox.test.ts` «refuses a command type that this
  build does not send» — `PUT_SCHEDULE` стал поддержан, «неотправляемый» тип теперь
  `PATCH_OCCURRENCE` (E7-S4); `outbox.test.ts` «derives entityId only for the three supported
  commands» → «five»; `batch.test.ts` «keeps insertion order per entity and across entities» —
  ожидались все четыре команды, теперь одна на ветку (AC5), вторые команды проверяются следующим
  проходом; `coalesce.test.ts` «does not replace a command of another kind» — `nextBatch` отдаёт
  только первую команду ветки (`CREATE_NOTE`), `DELETE_NOTE` ждёт (AC5).
- **Прирост тестов:** +1 файл и +60 тестов (было 159 / 1833 на `0421fcc`, стало 160 / 1893):
  `scheduleCommands.test.ts` — 42, `outbox` — 77 (было 67), `push` — 33 (было 30), `conflicts` — 21
  (было 18), плюс правки `batch`/`coalesce`/`outbox`.
- **Гейты (2026-11-15):** `tsc` 0, `oxlint` 0 («Found 0 warnings and 0 errors», 423 файла),
  `steiger` «No problems found», `vitest` 160 / 1893, `npm run ci` 0. Границы
  (`contracts`, спина, `transport.ts`, `src/protocol`, `package.json`, `steiger.config.ts`) — без
  diff; `occ:v1:` в production-источниках — пусто. Evidence:
  `evidence/E7-S3-schedule-commands-gates.txt`.
- **Наблюдение по гейту:** первый `npm run ci` сразу после отдельного `npx vitest run` дал два
  таймаута по 5 с в уже существовавших тестах E7-S2 на 401 id (`schedulesRepository`/
  `occurrencesRepository`); изолированный повторный прогон — exit 0, к правкам этой стори таймауты
  не относятся (тесты не трогают outbox) и в evidence названы.

## Spec Change Log

## Review Triage Log

Автономный режим: субагенты-ревьюеры недоступны (глубина делегирования 0, `subagent`/
`subagent_fork` запрещены в этой сессии). По разрешённой замене три слоя — content (blind hunter),
edge-case (path tracer + deletion/claims check) и verification-gap — пройдены саморевью по их
инструкциям; диф — `%TEMP%\e7s3-diff.patch` (`294 556` Б ≈ 294,6 КБ; порог blind hunter
`N = min(floor(sqrt(294,6) + 1), 10) = 10`). HALT не выполнялся: находки разобраны здесь. Вердикты —
из проверки кода, а не из формулировки находки. Loopback не потребовался: ни `intent_gap`, ни
`bad_spec` не подтвердились; `review_loop_iteration` = 0. `patch`-находки исправлены в коде/тестах,
проверка перезапущена (`tsc`, `oxlint`, `steiger`, `vitest`, `npm run ci` — 0).

| # | Слой | Находка | Вердикт | Решение |
| --- | --- | --- | --- | --- |
| 1 | blind-hunter | `readScheduleValue` принимал `{}` и резолюция могла собрать `PUT_SCHEDULE` без `id`/`startDate`/`timezone` — сервер получил бы команду, которой пользователь не делал | `medium` | patch: обязательные поля проверяются по имени (`readString`), `invalid(field)` без значения; добавлен тест «refuses to resolve a schedule conflict whose payload is unreadable» (уже покрывал `{}` — теперь форма проверяется до резолюции) |
| 2 | edge-case | `putSchedule` проверял форму значения раньше состояния заметки: у `TOMBSTONED` с невалидным значением отдавался `SCHEDULE_INVALID_VALUE`, а AC7 ждёт отказ по заметке | `low` | patch: `requireReadyNote` первым; тесты отказов не изменились, потому что проверяют отказы по отдельности |
| 3 | verification-gap | AC6 требует «`schedules`/`occurrences` не создаются», а тест `APPLIED` проверял только `schedules` | `low` | patch: добавлено утверждение `COUNT(*) FROM occurrences = 0` в `APPLIED`-тест |
| 4 | verification-gap | `readScheduleIntent` исключает `RESOLVED`, но теста на это не было | `low` | patch: тест «does not show a resolved conflict as the current intent» (`PARKED → RESOLVED` без новой строки) |
| 5 | blind-hunter | Помощник `placeholders` был скопирован в `coalesce.ts`/`repository.ts` и повторён inline в `batch.ts` — три места, где порядок `?` может разойтись с аргументами | `low` | patch: один `outbox/sql.ts`; все три файла импортируют его |
| 6 | blind-hunter | `deleteCommandsInTransaction` возвращал длину входного списка как «удалено», хотя строк могло быть меньше | `low` | patch: возвращает `void`; потребитель возврат не использовал |
| 7 | blind-hunter | `commandBranch(command)` объявлен и назван в AC, но не был покрыт тестом (в коде используется `commandBranchOfType`) | `low` | patch: тест «declares the branch for every contract type in one place» вызывает `commandBranch` на `PUT_SCHEDULE` |
| 8 | edge-case | `APPLIED`-`PUT` без подтверждённого расписания: пользователь жмёт «убрать», `deleteSchedule` не ставит `DELETE` (AC2 буквально), после pull расписание появляется снова — намерение пользователя потеряно до следующего жеста | `low` | defer: это буквальное требование AC2 и граница «проекция — подтверждённое» (AD-24); закрывается в E7-S5/E7-S7 жестом после pull. Запись — `deferred-work.md` |
| 9 | claim (edge-case) | AC4 говорит «замена запрещена, если у **ветки** есть история», а код блокирует по истории **намерения** расписания; `SELECT_BLOCKING_SQL` добавл фильтр типов | `false` | Опровергнуто достижимостью: `CREATE_NOTE` остаётся `APPLIED` навсегда, поэтому буквальная ветка запрещала бы замену неотправленного расписания после любой офлайн-созданной заметки; четыре перехода AC4 стали бы недостижимы, а вторая правка получила бы `CONFLICT` на собственное действие — ровно то, что AC4 запрещает. Скоуп намерения назван в Design Notes; для жизненного цикла заметки правило ветки сохранено (E6-S2 не изменился) |
| 10 | edge-case | Две выборки `nextBatch` (по веткам) идут вне одной транзакции — между ними очередь может измениться, и батч увидит несогласованный снимок | `false` | Единственный писатель — сериализованный (AD-25), а `markInFlight` возвращает только реально переведённые строки: гонка уже обработана и покрыта тестом «отменённое намерение не отправляется»; `slice(bounded)` держит ≤ 50 |
| 11 | edge-case | `readScheduleIntent` показывает `APPLIED` до следующего pull — экран может показать устаревшее намерение | `false` | Это и есть AC6/AD-24: намерение отдельно от подтверждённого, сравнение — на экране (E7-S5); скрывать `APPLIED` значило бы на один pull показать старое подтверждённое значение |
| 12 | blind-hunter | `schedules.ts` на 531 строку смешивает валидацию формы, движок и чтение — «слишком много» | `false` | Названного вреда нет: один публичный потребитель (E7-S5), одна ответственность «намерение о расписании», а разделение дало бы два места для правила `noteBaseVersion` |
| 13 | verification-gap | Нет отдельного теста «тело push для `PUT_SCHEDULE` побайтово равно сохранённой строке» | `false` | Тело собирает клиент из `payload_json` типа-агностично (`push.test.ts` AC1 побайтово для очереди), а для `DELETE_SCHEDULE` байтовое тело проверено новым тестом; равенство payload при постановке проверяет `canonicalJson`-утверждение |


## Design Notes

**Ветка — явная функция, а не совпадение `entity_id`.** `commandBranch(command)` — единственная таблица «тип → ветка» (`note`: пять команд с `noteBaseVersion`/`noteId`, `occurrence`: `PATCH_OCCURRENCE`). «Ветка» блокировки — пара «вид ветки + `entity_id`», поэтому `PATCH_OCCURRENCE` с `entity_id = occurrenceId` не смешивается с командой заметки, даже если бы строки совпали: сравниваются не сырые id, а объявленная ветка. Списки типов для SQL строятся из той же таблицы, второго объявления нет.

**Блокировка замены — по намерению, а не по всей ветке.** `SELECT_BLOCKING_SQL` сохраняет форму (`state <> 'PENDING' OR attempts > 0`), но для команд расписания скоупится типами расписания: иначе подтверждённый `CREATE_NOTE` (он остаётся `APPLIED` навсегда) запрещал бы замену неотправленного расписания, четыре перехода AC4 стали бы недостижимы, а вторая правка уехала бы с устаревшей `noteBaseVersion` — ровно тот `CONFLICT` на собственное действие, который AC4 запрещает. `DELETE_NOTE` и `PUT_SCHEDULE` одной заметки живут рядом и не заменяют друг друга (AC4). Для жизненного цикла заметки правило прежнее (вся ветка), поэтому поведение E6-S2 не меняется.

**`baseSchedule` берётся из проекции, а не из экрана.** При замене это `PutScheduleValue` подтверждённого расписания (`id`, `startDate`, `timezone`, `recurrence`), при создании — `null`. `id` при замене обязан совпасть с подтверждённым (контракт: «must equal current immutable schedule ID»); иначе — `SCHEDULE_INVALID_VALUE`, а не «поправим id».

**Отмена вместо «фантомного» `DELETE`.** Если подтверждённого расписания нет, а неотправленный `PUT_SCHEDULE` есть, удаление снимает неотправленную строку в своей транзакции и не ставит `DELETE`: удалять на сервере нечего. Если у намерения расписания уже есть история, отмена не делается — строку нельзя тихо выбросить.

**`readScheduleIntent` — последняя команда расписания, кроме `RESOLVED`.** `APPLIED` включён намеренно: проекция обновится только следующим pull, и экран (E7-S5) сравнивает намерение с подтверждённым значением сам; `RESOLVED` исключён, потому что его заменила новая строка.

**Форма `Recurrence` только проверяется.** Ни одной даты и ни одного `occ:v1:`: проверяются `id` (ULID), `startDate` (`YYYY-MM-DD`), `timezone` 1…64, `frequency`, `interval` 1…365, `weekdays` (уникальные, обязательны только для `WEEKLY`), `end` (`untilDate` | `count` 1…10000 | `null`). Календарная валидность даты и семантика серии — серверные.

## Verification

**Commands:**
- `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src` — код 0.
- `npx vitest run src/shared/lib/sync/outbox`, `src/shared/lib/sync/__tests__/scheduleCommands.test.ts`, `push.test.ts`, `conflicts.test.ts`, `src/test/contract` — код 0.
- `npx vitest run` и `npm run ci` — код 0.
- `Select-String -Path src\shared\lib\sync\outbox\*.ts -Pattern "PUT_SCHEDULE|DELETE_SCHEDULE|noteBaseVersion|baseSchedule|commandBranch"`.
- `Select-String -Path src\shared\lib\sync\outbox\repository.ts -Pattern "UPDATE outbox"` — только `state`, `attempts`, `conflict_json`.
- `Select-String -Path src\shared\lib\sync\push.ts,src\shared\lib\sync\outbox\batch.ts -Pattern "entityId|branch|PARKED"`.
- `git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json` — пусто.
- Evidence: `_bmad-output/implementation-artifacts/evidence/E7-S3-schedule-commands-gates.txt`.
