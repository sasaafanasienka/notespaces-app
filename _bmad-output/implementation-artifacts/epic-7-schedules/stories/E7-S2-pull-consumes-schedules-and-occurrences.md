---
story: E7-S2
epic: E7
title: "Pull потребляет расписания и occurrence: одна транзакция, guard по версии"
status: ready
baseline_commit: 1b53b7824c724137cc35e771d8a0ec1c3ebc564b
depends_on: [E7-S1]
ad: [AD-7, AD-25, AD-30, AD-32, AD-38, AD-40, AD-46]
requirements: [FR1, FR2, FR9, FR10, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, AR1, AR3, AR6, AR9, AR10]
---

# E7-S2 — Pull потребляет расписания и occurrence: одна транзакция, guard по версии

## Цель

Сделать так, чтобы расписание и occurrence **появлялись** на устройстве без единой команды: они уже
приходят в change feed, но E6-S4 сознательно их выбрасывал (`kind: 'classified'`, `changes.ts:276–278`;
`TOMBSTONE` с `entityType !== 'NOTE'` — `:229–234`). Стори включает потребление, не добавляя второго пути
применения страницы: те же `classifyPage` → `applyPageInTransaction`, та же эксклюзивная транзакция, тот же
`nextCursor` последней строкой.

Три вещи, которые обязаны быть верными одновременно:

1. **Guard по версии.** `SCHEDULE_UPSERT` применяется только если `data.generation` больше локального;
   `OCCURRENCE_UPSERT` — только если `data.version` больше локального. Иначе повторная доставка страницы
   переписывала бы новое состояние старым, а «идемпотентность по `changeId`» держится именно на монотонности
   версии (E6-S4, AC5), а не на таблице идентификаторов доставки.
2. **`Note.schedule` не расходится с `schedules`.** `Note` контракта несёт `schedule: Schedule | null`.
   Если `NOTE_UPSERT` применяется, а `schedules` остаётся прежним, в базе появляются два разных ответа на
   один вопрос: «какое расписание у заметки». Поэтому `NOTE_UPSERT` приводит строку `schedules` к
   `Note.schedule` **в той же транзакции** и с тем же guard по `generation`; инвариант проверяется тестом
   после каждой страницы, а не «на глаза».
3. **Purge перестаёт врать.** `purge.ts:36–40` утверждает, что у `SCHEDULE`/`OCCURRENCE` нет локальных
   таблиц. После E7-S1 это ложь, и оставить её — значит оставить данные отозванного workspace на устройстве.

## User story

Как пользователь, я хочу, чтобы расписание, которое я задал на другом устройстве или в другой сессии,
появлялось у меня само — и чтобы повторная загрузка страницы не откатывала его к старой версии, а отзыв
доступа не оставлял его копию на телефоне.

## Acceptance Criteria

**AC1 — `SCHEDULE_UPSERT` применяется с guard по `generation`.**
**Given** `SCHEDULE_UPSERT` с `data` формы `Schedule` (`id`, `noteId`, `generation`, `startDate`, `timezone`,
`recurrence`),
**When** страница применяется,
**Then** строка `schedules` создаётся, если её нет, и обновляется, только если `data.generation` больше
локального `generation`; при равном или меньшем изменении строка не пишется и считается `ignored`,
**And** `note_id` берётся из `data.noteId`, а не из `entityId` изменения; расхождение `entityId` с
`data.noteId` — типизированный `Unsupported` (страница не применяется), а не «поверим одному из двух»,
**And** `recurrence` сохраняется объектом `Recurrence` (или `NULL`) без нормализации: `interval`, `weekdays`
и `end` пишутся как пришли, потому что это серверная семантика, а не клиентская,
**And** `start_date` пишется дословно, без разбора и пересчёта (AD-40).

**AC2 — `OCCURRENCE_UPSERT` применяется с guard по `version`.**
**Given** `OCCURRENCE_UPSERT` с `data` формы `Occurrence`,
**When** страница применяется,
**Then** строка пишется целиком (`id`, `noteId`, `scheduleId`, `noteType`, `scheduleKind`, `localDate`,
`status`, `checklistState`, `version`) только если `data.version` больше локального или строки нет,
**And** `local_date` не парсится и не нормализуется; `checklist_state` пишется как JSON-объект
`ULID → boolean` (или `NULL`, когда контракт его запрещает),
**And** неизвестное значение `status`, `noteType` или `scheduleKind` — типизированный `Unsupported`,
страница **не** применяется, курсор не двигается (AD-38: неизвестный enum не маппится),
**And** `checklistState` приходит только там, где контракт его требует (`CHECKLIST`+`RECURRING`): если он
есть у `ONE_TIME`/`TEXT`, это `Unsupported`, а не «проигнорируем лишнее поле».

**AC3 — `TOMBSTONE` для `SCHEDULE` и `OCCURRENCE` применяется.**
**Given** `TOMBSTONE` с `data.entityType = 'SCHEDULE'` и `entityId` = `scheduleId`,
**When** страница применяется,
**Then** удаляется строка `schedules` этого расписания **и все** `occurrences` пары `(note_id, schedule_id)`
в той же транзакции: расписание без occurrence — состояние, occurrence без расписания — нет,
**And** **Given** `entityType = 'OCCURRENCE'`, **Then** удаляется только строка `occurrences` по `entityId`;
остальные occurrence того же расписания не тронуты,
**And** **Given** `entityType = 'NOTE'`, **Then** поведение E6-S4 не меняется (корзина, `purgeAfter` в
`raw_json`, идемпотентность),
**And** tombstone для неизвестной локально сущности не создаёт строку: удаление без upsert не подтверждает
существование,
**And** повторное применение того же tombstone не меняет ни одной строки.

**AC4 — `NOTE_UPSERT` не расходится с `schedules`.**
**Given** `NOTE_UPSERT` с `schedule` (объект или `null`) и существующая строка `schedules` этой заметки,
**When** страница применяется,
**Then** в **той же** транзакции: при непустом `schedule` строка `schedules` приводится к нему (создание или
обновление с guard по `generation`), при `schedule: null` строка `schedules` удаляется вместе с
`occurrences` этой пары,
**And** после применения любой страницы выполняется инвариант: для каждой заметки в проекции либо
`schedules` побайтово равен `raw_json.schedule`, либо обе стороны отсутствуют — проверяется отдельным
тестом-инвариантом на серии страниц,
**And** `title` по-прежнему не пишется (AD-26), `raw_json` пишется целиком с неизвестными полями (AD-38),
**And** строка `notes` применяется только при росте `version` — это поведение E6-S4 не меняется.

**AC5 — Одна транзакция: частично применённой страницы не существует.**
**Given** страница, в которой есть `SCHEDULE_UPSERT`, `OCCURRENCE_UPSERT` и `NOTE_UPSERT`,
**When** применение падает на втором изменении (инъекция ошибки в драйвер),
**Then** ни одна строка `schedules`/`occurrences`/`notes` не записана, `nextCursor`, `watermark` и
`authorization_generation` не изменены, следующий pull начнёт с прежнего курсора,
**And** **Given** падение на записи курсора, **Then** откатываются и изменения, и курсор,
**And** изменения применяются в порядке массива страницы, а курсор пишется последней строкой той же
транзакции; второго места, где пишется курсор, не появляется,
**And** повторный `changeId` внутри страницы по-прежнему даёт один эффект, а повторная доставка той же
страницы — ноль изменений (guard по версии, не таблица `change_id`).

**AC6 — Неизвестный вид по-прежнему останавливает страницу.**
**Given** изменение с `kind`, которого нет в контракте 1.1.0,
**When** страница применяется,
**Then** типизированный `Unsupported`, ни одно изменение страницы не применено, курсор не двигается,
**And** `default`-ветки, молча пропускающей изменение, в `classifyChange` нет — это проверяется
`Select-String -Path src\shared\lib\sync\*.ts -Pattern 'default:'`,
**And** `WORKSPACE_*` и `MEMBERSHIP_UPSERT` остаются `classified`: их таблиц в схеме нет, и пустых таблиц «на
будущее» не создаётся (AD-50).

**AC7 — Purge и счётчики знают новые таблицы.**
**Given** `ACCESS_REVOKED` с `invalidates: ['SCHEDULE', 'OCCURRENCE']`,
**When** барьер исполняется,
**Then** чистятся `schedules` и `occurrences` отозванного workspace; `PurgeCounts` получает
`schedules` и `occurrences` (числа), `scope` остаётся `'workspace'`,
**And** **Given** `invalidates` пуст или отсутствует, **Then** чистится весь workspace, включая обе новые
таблицы (fail-safe не ослаблен),
**And** порядок шагов AD-32 не переупорядочивается: fence → сокеты → контент → проекция (теперь и
`schedules`/`occurrences`) → команды → маркер,
**And** комментарий и код `purge.ts:36–40` больше не утверждают, что у `SCHEDULE`/`OCCURRENCE` нет локальных
таблиц: изменение названо в отчёте стори как переписанное старое ожидание.

**AC8 — Границы, conformance, гейты.**
**Given** полный прогон,
**When** гоняют гейты,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** фикстуры `sync` и `noteLifecycle` исполняются (в том числе трасса «delete then restore» — на
расписании она означает «tombstone, затем новый `SCHEDULE_UPSERT` с бо́льшим `generation`»),
**And** `contracts/` (включая 1.1.0 и `fixtures.yaml`), `ARCHITECTURE-SPINE.md`,
`src/shared/api/transport.ts`, `src/protocol/`, `package.json` — без diff; новых зависимостей нет,
**And** правки живут в `shared/lib/sync` и `shared/lib/storage`; `pages`/`widgets` не начинают импортировать
`shared/lib`,
**And** в логах — число изменений по видам, страниц, `hasMore`, `snapshot`, коды; ни `raw_json`, ни
`checklistState`, ни текста заметки (AD-39).

## Файлы/пути

- `src/shared/lib/sync/changes.ts` — новые классы `ChangeClass`: `schedule-upsert`, `occurrence-upsert`,
  `schedule-tombstone`, `occurrence-tombstone`; `classifyChange` перестаёт отдавать `classified` для
  `SCHEDULE_UPSERT`/`OCCURRENCE_UPSERT` и `TOMBSTONE` с `entityType !== 'NOTE'`;
  `applyScheduleUpsert`/`applyOccurrenceUpsert`/`applyScheduleTombstone`/`applyOccurrenceTombstone`;
  `applyNoteUpsert` приводит `schedules` к `Note.schedule`.
- `src/shared/lib/storage/repositories/schedulesRepository.ts` — `upsertSchedule`, `deleteScheduleByNote`,
  `deleteSchedulesByWorkspace` (нужны purge).
- `src/shared/lib/storage/repositories/occurrencesRepository.ts` — `upsertOccurrence`, `deleteOccurrence`,
  `deleteOccurrencesBySchedule`, `deleteOccurrencesByWorkspace`.
- `src/shared/lib/sync/purge.ts` — `PurgeCounts.schedules`/`.occurrences`, чистка обеих таблиц в шаге
  `purge-projection`, обновлённый комментарий о скоупах.
- `src/shared/lib/sync/pull.ts` — счётчики `countsByKind` уже есть; добавить `purgedSchedules`/
  `purgedOccurrences` в `PullPageEvent` (без изменения порядка шагов).
- `src/shared/lib/sync/index.ts` — публичный API новых функций и классов.
- Тесты: `sync/__tests__/changes.test.ts` (+потребление трёх видов, guard, дубли), `pull.test.ts`
  (+счётчики, атомарность с новыми видами), `purge.test.ts` (+скоуп `SCHEDULE`/`OCCURRENCE`),
  `src/test/contract/pullFixtures.test.ts` (+`noteLifecycle` на расписании),
  `storage/repositories/__tests__/*` (новые функции).

**Где именно сегодняшнее поведение отсутствует (проверено по коду):**

- `src/shared/lib/sync/changes.ts:276–278` — `SCHEDULE_UPSERT` и `OCCURRENCE_UPSERT` возвращают
  `{ kind: 'classified' }`; строк не создаётся.
- `src/shared/lib/sync/changes.ts:229–234` — `TOMBSTONE` с `entityType !== 'NOTE'` тоже `classified`.
- `src/shared/lib/sync/changes.ts:374–390` — `applyNoteUpsert` вызывает `upsertProjectionNote` и обработку
  `PURGING`, но ничего не знает про `entry.note.schedule`.
- `src/shared/lib/sync/purge.ts:36–40` — комментарий «`MEMBERSHIP`, `SCHEDULE`, `OCCURRENCE` локальных
  таблиц не имеют»; `:138–149` — SQL чистки знает только `notes` и две таблицы контента.
- `src/shared/lib/sync/changes.ts:444–655` (`applyPageInTransaction`) — единственное место применения
  страницы; второй путь не создаётся.

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/shared/lib/sync/__tests__/changes.test.ts
npx vitest run src/shared/lib/sync/__tests__/pull.test.ts
npx vitest run src/shared/lib/sync/__tests__/purge.test.ts
npx vitest run src/test/contract
npx vitest run
npm run ci
```

Потребление и guard (AC1–AC4):

```text
Select-String -Path src\shared\lib\sync\changes.ts -Pattern "SCHEDULE_UPSERT|OCCURRENCE_UPSERT|classified|generation|schedule"
Select-String -Path src\shared\lib\sync\changes.ts -Pattern "withExclusiveTransaction|nextCursor|watermark"
Select-String -Path src\shared\lib\sync\*.ts -Pattern "default:"
```

Третья команда обязана быть пустой: `default`-ветки, молча пропускающей изменение, нет.

Purge и счётчики (AC7):

```text
Select-String -Path src\shared\lib\sync\purge.ts -Pattern "schedules|occurrences|INVALIDATES_SCOPES|PurgeCounts"
```

Диф границ:

```text
git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
```

## Вне объёма

Команды расписаний (`PUT_SCHEDULE`/`DELETE_SCHEDULE`) — E7-S3; `PATCH_OCCURRENCE` — E7-S4. Окно
`GET /notes/{noteId}/occurrences` — E7-S6 (здесь только потребление того, что принесла страница). Любой UI —
S5–S7. Таблицы `workspaces`/`members` — их нет и не появляется; `MEMBERSHIP_UPSERT` остаётся
классифицируемым. Новые колонки, таблица `change_id` и второй путь применения страницы запрещены. Пересчёт
`localDate` запрещён. Правки `contracts/`, спины, `transport.ts`, `src/protocol/`, `package.json`. Новые
зависимости.

Долги, которые эта стори **не** закрывает и не прячет: Q2 (серверная чистка `Y.Doc`, надгробия, клиентский
rebase) — уровень документа и generation, страница pull его не решает; durable delete set (вариант B,
контракт 1.2.0) — доказательство удалений в Yjs, к occurrence не относится; редактор checklist (R6) —
overlay приходит и хранится, но пункты не редактируются; awareness — протокол умеет, UI не делается;
workspace и участники (R2–R4) — онлайн-мутации AD-48; уборка Q16-хвоста — отдельная работа.

## Ссылки на AD

- **AD-7** — command/change репликация: атомарная страница pull с курсором, порядок изменений, барьер
  generation; клиент не парсит курсор.
- **AD-25** — страница и курсор одной эксклюзивной транзакцией; частично применённой страницы нет.
- **AD-30** — pull до `hasMore:false`; повторный `changeId` игнорируется; ответ, требующий initial sync,
  перезапускает конвейер (эта стори порядок не меняет).
- **AD-32** — барьер авторизации: `invalidates` называет объём, а не «что у нас есть»; после появления
  таблиц `SCHEDULE`/`OCCURRENCE` объём обязан включать их.
- **AD-38** — неизвестный `kind`/enum — `Unsupported`, не маппинг; неизвестные поля — в `raw_json`.
- **AD-40** — `localDate` интерпретируется в таймзоне серии; устройство её не пересчитывает.
- **AD-46** — `PURGING` и `purgeAfter` не меняются: расписание не вводит своего окна и своего таймера.

## Задачи (чеклист)

- [ ] `classifyChange`: `SCHEDULE_UPSERT` → `schedule-upsert`; `OCCURRENCE_UPSERT` → `occurrence-upsert`;
      `TOMBSTONE` с `entityType` `SCHEDULE`/`OCCURRENCE` → соответствующий tombstone-класс.
- [ ] Проверка формы изменения: `entityId` = `data.noteId`/`data.id`/`occurrence.id`; расхождение —
      `Unsupported`, страница не применяется.
- [ ] `applyScheduleUpsert` с guard по `generation`; `recurrence` без нормализации; `startDate` дословно.
- [ ] `applyOccurrenceUpsert` с guard по `version`; `localDate` дословно; `checklistState` только там, где
      контракт требует; неизвестный enum — `Unsupported`.
- [ ] `applyScheduleTombstone`: расписание + все его occurrence одной транзакцией; `OCCURRENCE` — только
      одна строка; идемпотентность.
- [ ] `applyNoteUpsert`: приведение `schedules` к `Note.schedule` в той же транзакции; инвариант
      «`schedules` = `raw_json.schedule`» проверен тестом на серии страниц.
- [ ] Тест с инъекцией ошибки: падение на втором изменении откатывает всё, включая курсор.
- [ ] `purge.ts`: чистка `schedules`/`occurrences`, `PurgeCounts` +2 числа, комментарий о скоупах обновлён.
- [ ] `PullPageEvent` +2 счётчика; порядок шагов и `nextCursor` не меняются.
- [ ] Фикстуры `sync` и `noteLifecycle`; тест-страж отсутствия `default:`.
- [ ] Гейты 0; границы без diff. Коммит `feat(E7-S2): …` делает разработчик стори.

## Отчёт по сборке
