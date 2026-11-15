---
title: 'E7-S5 — Экран расписания и конструктор повторения: валидация формы, даты не считаются'
type: 'feature'
created: '2026-11-15'
status: 'done'
baseline_commit: '141a5554a52f35f44abcf1478e5fa0fba357fbf3'
route: 'dispatch'
review_loop_iteration: 0
context:
  - '_bmad-output/planning-artifacts/epic-7-schedules/epics.md'
  - '_bmad-output/implementation-artifacts/epic-7-context.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** клиент умеет ставить `PUT_SCHEDULE`/`DELETE_SCHEDULE` (E7-S3) и читать
подтверждённое расписание из проекции (E7-S1/S2), но пользователю негде назначить заметке
all-day дату или повторение: экрана нет, а форма `Recurrence` (frequency/interval/weekdays/end)
никем не проверяется до движка, поэтому ошибка ввода выглядит как отказ команды, а не как
подсказка в поле.

**Approach:** добавить срез `entities/schedule` с чистым валидатором формы `Recurrence`,
`startDate` и `timezone`, сборкой `PutScheduleValue` из формы, снимком «подтверждённое +
намерение» и человекочитаемым описанием; срез действия `features/edit-schedule` для
сохранения/удаления; страницу `pages/note-schedule` с чистым решателем состояния и маршрут
`app/note/[noteId]/schedule.tsx`. Ни одной вычисленной даты повторения и ни одного occurrence:
валидируется только форма, семантика серии остаётся серверной (AD-14, AD-40).

## Boundaries & Constraints

**Always:** контракт 1.1.0 — источник формы (`Recurrence`, `PutScheduleValue`, `Schedule`,
`Problem.code`); `interval` 1…365, `count` 1…10000, `timezone` 1…64, `weekdays` только для
`WEEKLY` и без повторов, `end` — ровно один из `untilDate` | `count` | `null`; проверка зоны —
`Intl.DateTimeFormat('en-US', { timeZone })` с контролем `'UTC'` и различением «зона неверна»
(`INVALID_TIMEZONE`) и «рантайм не умеет `timeZone`» (`unverified`), без подстановки зоны
устройства; сохранение ставит ровно одну команду существующим `putSchedule`/`deleteSchedule`
(байты не пересобираются, `baseSchedule` — из проекции, `id` — новый ULID либо подтверждённый);
экран различает подтверждённое (из `schedules`) и намерение (из `readScheduleIntent`),
оптимистичной записи в `schedules` нет; решения о состоянии — чистые функции
(`entities/schedule/model/scheduleState.ts`, `pages/note-schedule/model/scheduleScreenState.ts`),
проверяемые без рендера; `pages` не импортирует `shared/lib`, `heroui-native` —
только в `shared/ui`, hex и `StyleSheet.create` — только в `shared/ui`/токенах; логи несут
`noteId`, тип формы и число ошибок, но не `startDate`/`timezone`/`recurrence`.

**Never:** вычислять дату повторения, `occ:v1:` id или «первые N дат» — даже для предпросмотра;
парсить `startDate`/`untilDate` в `Date` и переводить их в таймзону устройства; писать в
`schedules`/`occurrences` из экрана; ходить в `PUT`/`DELETE /notes/{id}/schedule` напрямую;
добавлять зависимости (datepicker, календарь, `rrule`, `date-fns`, `NetInfo`); менять
`contracts/`, спину, `transport.ts`, `src/protocol/`, `package.json`, миграции; ослаблять
`local/pages-no-shared-lib`; материализовать «сегодня» (это E7-S6) и occurrence-состояния
(это E7-S7).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| WEEKLY без дней | `frequency: WEEKLY`, `weekdays: []` | отказ формы | `WEEKDAYS_REQUIRED` + путь `recurrence.weekdays` |
| weekdays у DAILY/MONTHLY | `frequency: MONTHLY`, `weekdays: ['MO']` | отказ формы | `WEEKDAYS_FORBIDDEN` + тот же путь |
| День вне enum / повтор | `weekdays: ['MO','MO']` / `['XX']` | отказ формы | `DUPLICATE_WEEKDAY` / `INVALID_WEEKDAY` |
| interval вне 1…365 или не целое | `'0'`, `'366'`, `'1.5'`, `'abc'` | отказ формы | `INVALID_INTERVAL` |
| end одновременно untilDate и count | `{ untilDate, count }` | отказ формы | `INVALID_END` |
| untilDate не дата | `'2026-02-30'`, `'2026-13-01'`, `'31.12.2026'` | отказ формы | `INVALID_UNTIL_DATE` |
| count вне 1…10000 | `'0'`, `'10001'`, `'2.5'` | отказ формы | `INVALID_COUNT` |
| startDate не дата | `'2026-02-30'`, `'20261007'`, `''` | отказ формы, `Date` не создаётся | `INVALID_START_DATE` |
| зона не разрешается | `'Mars/Olympus'`, `UTC` разрешается | отказ формы | `INVALID_TIMEZONE` |
| рантайм без `timeZone` | падает и на `'UTC'` | форма принята, `timezoneStatus: 'unverified'`, `startDate` не пересчитан | отказ не выдаётся |
| пустая зона / >64 | `''`, 65 символов | отказ формы | `INVALID_TIMEZONE` |
| Одноразовое | `recurring: false` | `recurrence: null` в `PutScheduleValue` | — |
| Создание | подтверждённого расписания нет | `putSchedule`, `baseSchedule: null`, новый ULID | — |
| Замена | есть подтверждённое | `putSchedule` с тем же `id`, `baseSchedule` из проекции | — |
| «Убрать» | есть подтверждённое | `deleteSchedule` | — |
| Намерение не подтверждено | команда `PENDING`/`IN_FLIGHT`/`APPLIED`, значение ≠ подтверждённому | состояние `intent-pending`, подтверждённое видно, рядом «не подтверждено» | не ошибка |
| `CONFLICT` | команда расписания `PARKED` | состояние `conflict` с `currentVersion` и резолюцией | не ошибка |
| `REJECTED` | команда расписания `REJECTED` | состояние `rejected` с `problem.code` как есть | не ошибка |
| Черновик / `TOMBSTONED` / `PURGING` | нет строки `notes` либо lifecycle не `READY` | действия недоступны, экран объясняет состояние | отказ движка не показывается как ошибка |
| Фикстуры `recurrence` | 3 правила из `contracts/fixtures.yaml` | все три формы приняты | даты фикстур не воспроизводятся и не сравниваются |

</frozen-after-approval>

## Code Map

- `src/shared/lib/sync/schedules.ts` — движок E7-S3: `putSchedule` (`:354`), `deleteSchedule`
  (`:404`), `readScheduleIntent` (`:464`), `SCHEDULE_ERROR_CODES`, `ScheduleError`,
  `assertScheduleValue` (`:241`). Приватные литералы контракта (`FREQUENCIES`, `WEEKDAYS`,
  `DATE_PATTERN` `:123`, `TIMEZONE_*` `:130–131`, `INTERVAL_*`/`COUNT_*` `:134–137`) —
  единственный источник чисел; наружу их отдаёт этот же файл (см. задачи), чтобы у формы
  не появился второй литерал. Поведение не меняется.
- `src/shared/lib/sync/outbox/schedulePayload.ts` — `parseScheduleCommand` (`:107`): разбор
  сохранённого намерения; второго чтения payload не заводится.
- `src/shared/lib/sync/conflicts.ts` — `readEntitySyncStates` (`:616`), `EntitySyncState`
  (`:569`), `EntitySyncConflict.conflict.currentVersion`, `EntitySyncUnsaved.code`,
  `resolveWithCurrentVersion` (`:422`). Источник `conflict`/`rejected` для экрана; резолюция
  уже поддержана для `PUT_SCHEDULE`/`DELETE_SCHEDULE` (`:275–291`).
- `src/shared/lib/storage/index.ts` — `readScheduleByNote`, `listByIds` (строка `notes`:
  `lifecycle`, `version`), `openAppDatabase`; типы `Schedule`/`ScheduleValue`/`Recurrence` —
  из `@/shared/api` (`types.ts:186–205`).
- `src/shared/lib/storage/repositories/schedulesRepository.ts:121` — `readScheduleByNote`:
  `ORDER BY generation DESC, id ASC LIMIT 1`, `null` — штатное «расписания нет».
- `src/shared/lib/core/ulid.ts` — `createUlid` (новый `id` расписания при создании),
  `ULID_PATTERN`.
- `src/entities/occurrence/*` — прецедент среза-модели E7-S4 без UI и без потребителя на
  момент создания; `entities/note/model/useNoteSyncState.ts` — прецедент контроллера
  снимка и `useSyncExternalStore`; `entities/note/model/noteRowFormat.ts:54–76` — образец
  `Intl` в `try/catch` с кэшем (здесь переиспользуется **только** для проверки зоны).
- `src/features/create-note/*`, `src/features/delete-note/*` — прецедент среза действия:
  чистое ядро + контроллер + кнопка, `createXNotificationController`-стиль, тексты отказов
  без контента.
- `src/pages/note-view/ui/NoteViewPage.tsx` — куда добавляется переход `note-schedule-open`;
  `src/pages/notes-list/ui/NotesListPage.tsx:2,134,217` — прецедент `useRouter().push`.
- `src/shared/ui/{box,button,input,text,screen}` — единственная дверь к разметке; `Input`
  уже принимает `keyboardType`, `editable`, `testID`, `invalid` — новый примитив не нужен.
- `app/_layout.tsx:135` — `Stack.Screen name="note/[noteId]"` внутри
  `Stack.Protected guard={!needsSignIn}`; `app/note/[noteId].tsx` — существующий маршрут.
- `steiger.config.ts` — четыре точечных `fsd/insignificant-slice: off`; новые срезы
  добавляются так же, с причиной.
- Тесты-прецеденты: `src/test/__tests__/conflictSheetBoundary.test.ts` (статический страж
  разметки/границ), `src/test/contract/*` (фикстуры контракта), `src/shared/lib/sync/__tests__/scheduleCommands.test.ts`
  (настоящая SQLite + `openTestDatabase`).
- Не менять: `contracts/`, `ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts`,
  `src/protocol/`, `package.json`, миграции, `shared/lib/sync/{pull,push,changes,purge,session}.ts`.

## Tasks & Acceptance

**Execution:**

- [x] `src/shared/lib/sync/schedules.ts` — экспортировать `SCHEDULE_VALUE_LIMITS`,
      `RECURRENCE_FREQUENCIES`, `RECURRENCE_WEEKDAYS`, `SCHEDULE_DATE_PATTERN` и использовать их
      внутри вместо дублей-литералов; `src/shared/lib/sync/index.ts` — отдать их наружу.
      Причина: числа и enum контракта остаются в одном месте, форма не заводит второй источник.
- [x] `src/entities/schedule/model/recurrenceForm.ts` — форма расписания, типизированные коды
      отказов с путём поля, `validateScheduleForm`, `validateRecurrenceShape`,
      `checkTimezone` с инъектируемой пробой (`'UTC'` как контроль), календарная проверка
      `YYYY-MM-DD` целочисленной арифметикой (без `Date`), `emptyScheduleForm`,
      `scheduleFormFromSchedule`.
- [x] `src/entities/schedule/model/scheduleIntent.ts` — `PutScheduleValue` из формы:
      `id` подтверждённого либо новый ULID, `recurrence` — `null` у одноразового и объект из
      формы у повторяющегося; ничего не нормализует и дат не вычисляет.
- [x] `src/entities/schedule/model/scheduleState.ts` — снимок `{confirmed, intent, syncState,
      note}` и правило `empty | ready | intent-pending | conflict | rejected`; доступность
      действий отдельной чистой функцией (`draft`/`deleted`/`purging`); чтение снимка из
      SQLite (`readScheduleByNote`, `readScheduleIntent`, `readEntitySyncStates`, `listByIds`).
- [x] `src/entities/schedule/model/scheduleSummary.ts` — человекочитаемое описание серии из
      полей («каждые 2 недели, пн», «ежемесячно, до 31.12.2026»), формат `дд.мм.гггг` из
      строки без `Date`; неизвестная частота не притворяется известной.
- [x] `src/entities/schedule/model/useNoteSchedule.ts` — хук-привязка: чтение снимка, `refresh`,
      `resolve`; ошибка чтения отдельным полем; ни сети, ни таймеров.
- [x] `src/entities/schedule/ui/ScheduleSummary.tsx` — подтверждённое расписание из полей
      (`testID="schedule-summary"`), без вычислений и без стилей вне токенов.
- [x] `src/entities/schedule/index.ts` — публичный API среза.
- [x] `src/features/edit-schedule/model/editScheduleState.ts` — чистое ядро действия: статусы,
      редьюсер (второе нажатие не начинает второе действие), контроллер, сборки
      `saveScheduleAction`/`deleteScheduleAction` поверх `putSchedule`/`deleteSchedule`.
- [x] `src/features/edit-schedule/ui/EditScheduleButton.tsx` — «Назначить»/«Изменить»/«Сохранить»/
      «Убрать расписание» с `testID` из модели; занятость и текст отказа рядом.
- [x] `src/features/edit-schedule/ui/RecurrenceFields.tsx` — частота, интервал, дни недели,
      завершение (`testID`: `recurrence-frequency`, `recurrence-interval`,
      `recurrence-weekdays`, `recurrence-end`), подписи ошибок из путей формы.
- [x] `src/features/edit-schedule/index.ts` — публичный API среза.
- [x] `src/pages/note-schedule/model/scheduleScreenState.ts` — чистое решение экрана:
      `loading | error | empty | ready | intent-pending | conflict | rejected | form`, что
      показывать/что доступно, тексты пометок, `testID` из одного словаря.
- [x] `src/pages/note-schedule/ui/NoteSchedulePage.tsx` — композиция: снимок из `entities/schedule`,
      форма в React-состоянии (AD-41), действия из `features/edit-schedule`, переход назад
      штатным `back`; `testID`-контракт AC5.
- [x] `src/pages/note-schedule/index.ts` — публичный API страницы.
- [x] `app/note/[noteId]/schedule.tsx` — маршрут (тонкая обёртка над страницей);
      `app/_layout.tsx` — `Stack.Screen name="note/[noteId]/schedule"` в той же группе
      `Stack.Protected guard={!needsSignIn}`; имя `note/[noteId]` и объявление не меняются.
- [x] `src/pages/note-view/ui/NoteViewPage.tsx` — переход `note-schedule-open` в открытой заметке
      (`router.push('/note/<id>/schedule')`).
- [x] `steiger.config.ts` — точечные `fsd/insignificant-slice: off` для
      `entities/schedule`, `features/edit-schedule`, `pages/note-schedule` с причиной;
      `local/pages-no-shared-lib` не ослаблен.
- [x] Тесты: `entities/schedule/model/__tests__/{recurrenceForm,scheduleIntent,scheduleState,scheduleSummary}.test.ts`,
      `features/edit-schedule/model/__tests__/editScheduleState.test.ts`,
      `pages/note-schedule/model/__tests__/scheduleScreenState.test.ts`,
      `src/test/__tests__/scheduleBoundary.test.ts`,
      `src/test/contract/recurrenceFixtures.test.ts`.
- [x] Гейты 0, границы без diff, evidence `_bmad-output/implementation-artifacts/evidence/E7-S5-*.txt`.

**Acceptance Criteria:**

- Given форма повторения, when её проверяют, then каждый случай AC1 стори даёт типизированный
  код и путь поля, а валидная форма принимается без изменений (ни одного добавленного или
  нормализованного поля).
- Given `2026-02-30` в `startDate` или `untilDate`, then отказ формы; `Date` в модулях
  `entities/schedule`, `features/edit-schedule`, `pages/note-schedule` не появляется
  (`Select-String 'Date.parse|new Date\(|toISOString'` пуст).
- Given зона, when её проверяют, then `'UTC'`-контроль различает `INVALID_TIMEZONE` и
  `unverified`, а при `unverified` `startDate` уходит как введена.
- Given валидная форма, when сохраняют, then ровно одна команда через движок E7-S3:
  `putSchedule` с `baseSchedule: null` (создание) или подтверждённым (замена), либо
  `deleteSchedule`; `occurrences` не пишутся.
- Given заметка — черновик/`TOMBSTONED`/`PURGING`, then действия недоступны, экран показывает
  состояние, а не отказ движка.
- Given подтверждённое расписание, then `ready` с `startDate`, `timezone` и описанием из полей;
  given незавершённое намерение, then `intent-pending` и пометка «не подтверждено» рядом с
  подтверждённым; given `CONFLICT`/`REJECTED` команды расписания, then `conflict` с
  `currentVersion` + резолюцией / `rejected` с `problem.code` как есть.
- Given экран, then разметка содержит все 14 `testID` AC5, `pages/note-schedule` не импортирует
  `shared/lib`/`heroui-native`, hex и `StyleSheet.create` вне `shared/ui` нет.
- Given маршрут, then `_layout.tsx` по-прежнему объявляет `Stack.Screen name="note/[noteId]"`,
  новый экран — внутри `Stack.Protected guard={!needsSignIn}`, deep links не вводятся.
- Given полный прогон, then `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`,
  `npx vitest run`, `npm run ci` — код 0; `git status --porcelain contracts
  ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json` пуст.

## Implementation Notes

**Что сделано.** Три новых среза и маршрут:

- `entities/schedule` — `model/recurrenceForm.ts` (валидатор формы `Recurrence`/`startDate`/
  `timezone`, 12 типизированных кодов с путём поля, проверка IANA через инъектируемую пробу с
  контролем `'UTC'`, календарная проверка `YYYY-MM-DD` целочисленной арифметикой),
  `model/scheduleIntent.ts` (сборка `PutScheduleValue`, `sameScheduleValue`/`sameRecurrence`),
  `model/scheduleState.ts` (`empty|ready|intent-pending|conflict|rejected`, доступность
  действий, чтение снимка из SQLite), `model/scheduleSummary.ts` (описание из полей),
  `model/useNoteSchedule.ts` (контроллер снимка + хук), `ui/ScheduleSummary.tsx`, `index.ts`.
- `features/edit-schedule` — `model/editScheduleState.ts` (редьюсер, контроллер, сборки
  `save`/`remove` поверх `putSchedule`/`deleteSchedule`, текст отказа по `ScheduleError`),
  `model/scheduleFormLabels.ts` (код+путь → текст), `ui/EditScheduleButton.tsx`
  (`schedule-create`/`schedule-edit`/`schedule-save`/`schedule-delete`),
  `ui/RecurrenceFields.tsx` (`recurrence-frequency`/`-interval`/`-weekdays`/`-end`), `index.ts`.
- `pages/note-schedule` — `model/scheduleScreenState.ts` (`loading|error|empty|ready|
  intent-pending|conflict|rejected`, словарь 19 `testID`, `canSave`/`canRemove`),
  `ui/NoteSchedulePage.tsx`, `index.ts`.
- Маршруты: `app/note/[noteId]/schedule.tsx`; `app/_layout.tsx` — `Stack.Screen
  name="note/[noteId]/schedule"` рядом с неизменным `note/[noteId]`; `pages/note-view` —
  кнопка `note-schedule-open`; `steiger.config.ts` — точечное исключение на три среза.
- Движок E7-S3 расширен только экспортом: `SCHEDULE_VALUE_LIMITS`,
  `RECURRENCE_FREQUENCIES`, `RECURRENCE_WEEKDAYS`, `SCHEDULE_DATE_PATTERN` (те же значения,
  второй литерал не появился); `shared/lib/core` отдаёт наружу `ULID_PATTERN`.

**Тесты (новые, 9 файлов, 138 тестов).** `recurrenceForm` 33, `scheduleIntent` 9,
`scheduleState` 16, `scheduleSummary` 13, `useNoteSchedule` 7, `editScheduleState` 14,
`scheduleScreenState` 19, `scheduleBoundary` 18, `recurrenceFixtures` 9 — по файлам:
`src/entities/schedule/model/__tests__/{recurrenceForm,scheduleIntent,scheduleState,scheduleSummary,useNoteSchedule}.test.ts`,
`src/features/edit-schedule/model/__tests__/editScheduleState.test.ts`,
`src/pages/note-schedule/model/__tests__/scheduleScreenState.test.ts`,
`src/test/__tests__/scheduleBoundary.test.ts`, `src/test/contract/recurrenceFixtures.test.ts`.
Матрица I/O покрыта построчно; «одноразовое/создание/замена/удаление» проверяются на настоящей
SQLite по `payload_json` (`baseSchedule: null` при создании, подтверждённая база при замене,
одна `DELETE_SCHEDULE` на повторный жест).

**Переписанных старых ожиданий нет.** `schedules.ts` получает те же значения констант
(поведение не менялось), остальные правки — добавления; все прежние 1956 тестов зелёные.

**Гейты (2026-11-15).** `tsc` 0, `oxlint` 0 (457 файлов), `steiger` «No problems found»,
`vitest` 173 / 2094, `npm run ci` 0. Границы (`contracts`, спина, `transport.ts`,
`src/protocol`, `package.json`) — без diff. Evidence:
`evidence/E7-S5-schedule-screen-gates.txt`.

**Отклонения, названные явно:**
1. **Файл маршрута заметки не переехал** в `app/note/[noteId]/index.tsx`: переезд меняет имя
   экрана на `note/[noteId]/index` и ломает то же AC6 (см. Design Notes). Маршрут
   `note/[noteId]` и `Stack.Protected` сохранены, новый экран — вложенный.
2. **Файлы сверх списка стори:** `scheduleSummary.ts` (описание — не состояние),
   `useNoteSchedule.ts` (React-привязка отдельно от чистого решателя), `scheduleFormLabels.ts`
   (тексты формы), `useNoteSchedule.test.ts` (контроллер снимка). Все — под уже названных
   потребителей, четвёртого пути нет.
3. **`testID` живут в словарях**, а не литералами в JSX: стража из стори, которая искала
   литералы в `NoteSchedulePage.tsx`, адаптирована (скан по странице, словарю и экрану
   открытой заметки) и заменена статическим тестом `scheduleBoundary.test.ts`, который
   запрещает литералы и проверяет все 14 AC5-идентификаторов.
4. **Логи не добавлены.** AC7 перечисляет, что МОЖЕТ быть в логах; ни один лог не пишется
   вовсе, поэтому значения полей утечь не могут, а `scheduleBoundary.test.ts` запрещает
   `console.` в трёх срезах. Числа и наблюдения — в отчёте стори.

## Spec Change Log

## Review Triage Log

Автономный режим: субагенты-ревьюеры недоступны (глубина делегирования 0; `subagent`/
`subagent_fork` запрещены в этой сессии). По разрешённой замене три слоя — content
(blind hunter), edge-case (path tracer) и verification-gap — пройдены саморевью по их
инструкциям (`review-prompts/{edge-case-hunter,verification-gap}.md` прочитаны и исполнены как
инструкции ревьюера). Диф — `%TEMP%\e7s5-diff.patch` (`459 902` Б ≈ 449,1 КБ; порог blind
hunter `N = min(floor(sqrt(449,1) + 1), 10) = 10`). HALT не выполнялся: находки разобраны
здесь, вердикты — из проверки кода, а не из формулировки находки. `review_loop_iteration` = 0:
`intent_gap`/`bad_spec` не подтвердились. Патчи применены, проверка перезапущена
(`tsc`, `oxlint`, `steiger`, `vitest` 173/2094, `npm run ci` — 0).

| # | Слой | Находка | Вердикт | Решение |
| --- | --- | --- | --- | --- |
| 1 | blind-hunter | Ни одного лога: AC7 называет `noteId`/тип формы/число ошибок как допустимое содержимое, а экран молчит | `low` | reject: AC7 ограничивает содержимое логов, а не требует их; AD-39 разрешает только ID/коды/метрики, а статический страж запрещает `console.` в трёх срезах. Цена — нет строки в logcat; польза от неё для экрана, который читает только SQLite, не названа. Отчёт несёт числа (см. «Отчёт по сборке») |
| 2 | blind-hunter | `ScheduleSummary` пишет внутренние `testID` литералами (`schedule-summary-start-date` и др.), тогда как вся разметка берёт их из словаря | `low` | patch: внутренние литералы удалены (один `testID` на сводку), `scheduleBoundary.test.ts` теперь запрещает литералы `testID` в трёх срезах |
| 3 | blind-hunter | `SCHEDULE_SCREEN_TEXTS` экспортируется из публичного API страницы, но нигде не используется | `low` | patch: удалён из `index.ts` страницы (словарь остаётся внутренним) |
| 4 | blind-hunter | `describeScheduleFormIssue` (единственное число) экспортируется, хотя снаружи нужен только `describeScheduleFormIssues` | `low` | patch: убран из `features/edit-schedule/index.ts`; единственное число осталось внутренним помощником |
| 5 | blind-hunter | `scheduleValueId` экспортируется и используется только тестом — мёртвая публичная поверхность | `low` | patch: функция и её тест удалены; правило «новый ULID при создании / прежний при замене» по-прежнему проверяется через `buildScheduleValue` |
| 6 | blind-hunter | В JSX осталось решение: `view.showResolve && schedule.state.kind === 'conflict'` — второе условие дублирует решение модели (AC4: «решения принимает чистая функция») | `medium` | patch: условие убрано, кнопка рисуется по `view.showResolve`, резолюцию выполняет контроллер (`schedule.resolve()`) |
| 7 | blind-hunter | `canRemove={confirmed !== null \|\| schedule.state.kind === 'intent-pending'}` — решение о доступности действия в JSX | `medium` | patch: `canRemove` стал полем решения (`scheduleScreenState`) и проверяется тестом страницы |
| 8 | blind-hunter | После отказа действия поля формы блокировались (`disabled={actionError !== null}`): у пользователя не оставалось пути исправить значение и повторить жест | `medium` | patch: блокировка убрана; правка любого поля снимает прошлый отказ (`updateForm`), поэтому ошибка не «залипает» над изменённой формой |
| 9 | blind-hunter | `disabled` в `RecurrenceFields`/`ScheduleTargetFields` после #8 не передаётся никем — мёртвый проп | `low` | patch: проп удалён из обоих компонентов (вместе с `editable={!disabled}`), «занятость» осталась у кнопки сохранения |
| 10 | blind-hunter | `sameRecurrence` считает два `end: {}` разными и мог бы показать «не подтверждено» на равных значениях | `false` | Опровергнуто недостижимостью: `end: {}` отвергает и движок (`oneOf`: ровно один ключ), и валидатор формы (`INVALID_END`) — до команды и до проекции такое значение не доходит; сервер присылает `untilDate` \| `count` \| `null` |
| 11 | edge-case | `WEEKLY` с `weekdays` не массивом давал два отказа об одной причине (`INVALID_WEEKDAY` + `WEEKDAYS_REQUIRED`) | `low` | patch: `readRecurrenceForm` получает признак `weekdaysIsArray`, требуемый день не запрашивается поверх «список не массив»; тест «сообщает об одной причине одного отказа» |
| 12 | edge-case | `PUT`-намерение с `schedule: null` (невозможно из `readScheduleIntent`, возможно из испорченной строки) трактуется как расхождение при подтверждённом значении и как «ничего» без него | `false` | Проверено: путь явно обработан (`intent.schedule === null → confirmed !== null`), а испорченный payload отвергает `parseScheduleCommand` типизированно — `null` там не появится |
| 13 | edge-case | Размонтирование экрана посреди сохранения: строка в outbox встанет, а `onSaved` не вызовется | `low` | reject: команда durable по AD-29, а следующий экран/прогон её увидит; в стеке без рендерера «экран жив» не проверяемо, добавление отмены/таймера противоречило бы «ни таймеров, ни сети» |
| 14 | edge-case | Конфликт, пришедший во время правки, скрывает форму, а введённое остаётся в состоянии | `low` | reject: данные не теряются (после резолюции форма возвращается с теми же значениями), а сохранение при конфликте запрещено AD-31 — это и есть требуемое поведение |
| 15 | edge-case | `formatCalendarDate('2026-13-01')` печатает `01.13.2026` вместо отказа | `false` | Проверено: в путь показа попадает только `startDate` из проекции/формы, а обе двери проверяют календарь (`isCalendarDate`); испорченная строка в базе читается «как есть» намеренно (AD-38), а не подменяется |
| 16 | verification-gap | Контроллер `createNoteScheduleController` — единственный путь «чтение → состояние → резолюция» — не был покрыт ни одним тестом | `medium` | patch: `useNoteSchedule.test.ts` (7 тестов): загрузка, ошибка чтения не стирает снимок, резолюция по `commandId`, «без конфликта ничего не ставится», `dispose` |
| 17 | verification-gap | Композиция `problemCodes → code` в снимке не проверяется сквозным тестом на SQLite | `low` | defer: строку `REJECTED` можно создать только через внутренности `outbox`, а их импорт из теста сущности запрещён `fsd/no-public-api-sidestep` (проверено: `steiger` валит такой импорт). Само отображение — `readEntitySyncStates` (покрыто E6-S6) + `buildScheduleState` (покрыто здесь). Запись — `deferred-work.md` |
| 18 | verification-gap | Стража стори (`Select-String` по `NoteSchedulePage.tsx`) вернула бы пусто: идентификаторы живут в словарях | `low` | patch: стража адаптирована (скан по странице, словарю и экрану открытой заметки; evidence), а `scheduleBoundary.test.ts` проверяет и словарь, и запрет литералов — то есть проверка стала сильнее, а не слабее |
| 19 | verification-gap | `ScheduleSummary`/`RecurrenceFields`/маршрут не покрыты рендер-тестами | `false` | Рендерера в закреплённом стеке нет (инвариант стори): разметка проверяется статически, а всё решаемое вынесено в чистые функции и покрыто. «Нет теста на рендер» не является пробелом в этом стеке |

## Design Notes

**Маршрут: файл остаётся, каталог добавляется.** AC6 стори требует одновременно «файл
переезжает в `app/note/[noteId]/index.tsx`» и «`_layout.tsx` по-прежнему объявляет
`Stack.Screen name="note/[noteId]"`». В expo-router это несовместимо: имя экрана, у которого
файл лежит в `index.tsx` каталога, — `note/[noteId]/index`
(`node_modules/expo-router/build/getRoutesCore.js`, `flattenDirectoryTreeToRoutes`: имя
маршрута — путь файла относительно ближайшего layout; `app/(tabs)/index.tsx` объявляется как
`name="index"`). Поэтому файл остаётся `app/note/[noteId].tsx`, а новый экран добавляется
каталогом `app/note/[noteId]/schedule.tsx`; тот же код показывает, что файл и каталог с
одинаковым именем не конфликтуют (route-ключи `note/[noteId]` и `note/[noteId]/schedule`
лежат в разных узлах дерева). Так выполняются оба проверяемых инварианта AC6 — имя маршрута
не изменилось, группа `Stack.Protected` не ослаблена, — и не появляется второй способ
навигации. Отклонение от буквального «переезда» названо в отчёте стори.

**Намерение сравнивается с подтверждённым, а не «висит» вечно.** `readScheduleIntent`
включает `APPLIED` (E7-S3: проекция обновится следующим pull), и `APPLIED`-строка живёт в
очереди неограниченно долго. Поэтому `intent-pending` выдаётся только тогда, когда значение
намерения расходится с подтверждённым (`PUT` с другим `id`/`startDate`/`timezone`/
`recurrence` или `DELETE` при существующем расписании). Иначе после первого же pull экран
показывал бы «не подтверждено» навсегда — то есть врал бы про собственные данные.

**Календарная проверка — арифметика, а не `Date`.** `2026-02-30` отвергается таблицей длин
месяцев и правилом високосного года (целые числа). Это проверка **существования** даты, а не
вычисление дат серии: ни одна дата повторения не выводится и `occ:v1:` не синтезируется
(AD-14). `Date.parse`/`new Date` в этих модулях запрещены стражем — иначе смена TZ
устройства сдвинула бы `YYYY-MM-DD` (AD-40).

**Проба таймзоны инъектируется.** `checkTimezone(zone, probe = intlTimezoneProbe)` — иначе
ветку «рантайм не умеет `timeZone`» нельзя проверить на Node, где `Intl` полный, а тест
обязан быть без рендера и без подмены глобального `Intl`. Контрольная зона `'UTC'` — один
литерал: падает и она ⇒ `unverified`, разрешается она, а введённая нет ⇒ `INVALID_TIMEZONE`.

**Числа контракта — из движка.** `interval`/`count`/`timezone`/`weekdays`/`frequency` уже
объявлены в `shared/lib/sync/schedules.ts` (единственное место, где форма проверяется на
стороне движка). Экспорт этих констант вместо копии в сущности держит правило «второй литерал
запрещён» буквально.

**Доступность действий — отдельная функция.** «Черновик / `TOMBSTONED` / `PURGING`» — не
шестое состояние расписания, а свойство заметки: `scheduleAvailability(note)` возвращает
`canEdit` и причину, а экран показывает объяснение вместо ошибки движка (AC3).

**Экран рисуется из SQLite.** `useNoteSchedule` читает `schedules`, outbox и `notes` через
публичные API движков; сети, таймеров и второго пути записи нет (AD-24, AD-41).

## Verification

**Commands:**
- `npx tsc --noEmit` — expected: exit 0.
- `npx oxlint` — expected: exit 0, «0 warnings and 0 errors».
- `npx steiger ./src` — expected: «No problems found» (пять точечных исключений остаются
  точечными).
- `npx vitest run` — expected: exit 0, число файлов/тестов растёт относительно 160 / 1893.
- `npm run ci` — expected: exit 0.
- `Select-String -Path src\entities\schedule,src\features\edit-schedule,src\pages\note-schedule -Pattern "Date.parse|toISOString|new Date\(" -Include *.ts,*.tsx` — expected: пусто.
- `Select-String -Path src\entities\schedule,src\features\edit-schedule -Pattern "rrule|date-fns|react-native-calendars"` — expected: пусто.
- `Select-String -Path src\pages\note-schedule,src\features\edit-schedule,src\entities\schedule -Pattern "#[0-9a-fA-F]{3,6}|StyleSheet.create"` — expected: пусто.
- `Select-String -Path app\_layout.tsx -Pattern "note/\[noteId\]"` — expected: `note/[noteId]` и
  `note/[noteId]/schedule`.
- `git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json` — expected: пусто.
