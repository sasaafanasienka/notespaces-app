---
story: E7-S5
epic: E7
title: "Экран расписания и конструктор повторения: валидация контракта, даты не считаются"
status: done
baseline_commit: 1b53b7824c724137cc35e771d8a0ec1c3ebc564b
depends_on: [E7-S1, E7-S2, E7-S3]
ad: [AD-14, AD-40, AD-49, AD-50, AD-52, AD-53]
requirements: [FR6, FR9, FR10, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, AR3, AR6, AR7, AR10]
---

# E7-S5 — Экран расписания и конструктор повторения: валидация контракта, даты не считаются

## Цель

Дать пользователю экран, на котором можно назначить заметке all-day дату или повторение и увидеть
подтверждённое расписание. Экран опирается на движок E7-S3 и **ничего не вычисляет**: ни одной даты
повторения, ни одного occurrence. Валидатор проверяет ровно **форму** `Recurrence` по контракту 1.1.0;
календарная семантика (`MONTHLY` пропускает месяцы без 31-го, `WEEKLY` считает недели с понедельника и т.д.)
принадлежит серверу и здесь не реализуется — иначе клиент и сервер разойдутся на первом же коротком месяце.

Ограничение стека жёсткое: datepicker, календарь, rrule и date-fns не добавляются (AD-53 — новые
зависимости только через решение; здесь такого решения нет). Ввод даты — текстовый, поверх существующих
примитивов `shared/ui` (`Input`, `Button`, `Text`, `Box`, `Screen`), с типизированной валидацией и понятным
состоянием ошибки.

## User story

Как пользователь, я хочу назначить заметке дату или повторение «каждый второй понедельник до конца года» и
видеть, что именно уйдёт на сервер, — без календаря, который за меня решит, что 31-е в феврале существует.

## Acceptance Criteria

**AC1 — Валидатор формы `Recurrence` по контракту.**
**Given** форма повторения,
**When** она проверяется,
**Then** отказ (типизированный код + путь поля) выдаётся в каждом из случаев: `frequency` вне
`DAILY|WEEKLY|MONTHLY`; `interval` не целое или вне 1…365; `WEEKLY` без `weekdays` или с пустым массивом;
`weekdays` содержит значение вне `MO,TU,WE,TH,FR,SA,SU` или повтор; `weekdays` задан при `DAILY`/`MONTHLY`
(контракт: `weekdays: false`); `end.count` вне 1…10000 или не целое; `end` содержит одновременно `untilDate`
и `count`; `untilDate` не в форме `YYYY-MM-DD` или не является календарной датой (например `2026-02-30`),
**And** валидная форма принимается без изменений: `end: null` — «бессрочно», `{ untilDate }` — включительно,
`{ count }` — по счёту; валидатор ничего не добавляет и не нормализует (в частности не подставляет
`weekdays: []`),
**And** **Given** `startDate` вне формы `YYYY-MM-DD` или не календарная дата, **Then** отказ формы; `startDate`
не переводится в `Date` и не сравнивается с «сегодня»,
**And** **Given** фикстуры `recurrence` контракта (3 трассы), **When** они прогоняются через валидатор,
**Then** все три правила приняты как валидные формы, а даты из фикстур **не** воспроизводятся и не
сравниваются: тест утверждает «форма принята», а не «даты совпали» — клиент не реализует календарь.

**AC2 — Таймзона: проверка IANA без пересчёта дат.**
**Given** введённая `timezone`,
**When** она проверяется,
**Then** проверка идёт `Intl.DateTimeFormat('en-US', { timeZone })` в `try/catch` и различает два случая:
контрольная зона `'UTC'` разрешается, а введённая — нет ⇒ типизированный `INVALID_TIMEZONE` и отказ формы;
контрольная `'UTC'` тоже падает ⇒ рантайм не умеет `timeZone`: зона принимается по форме контракта (строка
1…64) и помечается `unverified`,
**And** зона **никогда** не заменяется таймзоной устройства и дата не «приводится» к ней: при
`unverified` `startDate` уходит как введена,
**And** пустая строка и строка длиннее 64 символов — отказ формы (контракт: `minLength 1`, `maxLength 64`),
**And** результат проверки — часть модели формы, а не JSX: он проверяется тестом без рендера.

**AC3 — Сохранение ставит ровно одну команду.**
**Given** валидная форма,
**When** пользователь сохраняет,
**Then** вызывается движок E7-S3: при отсутствии подтверждённого расписания — `putSchedule` с
`baseSchedule: null` и новым ULID расписания; при наличии — `putSchedule` с `id` и `baseSchedule`
подтверждённого расписания; при «убрать расписание» — `deleteSchedule`,
**And** одноразовое расписание уходит без `recurrence` (`null`), повторяющееся — с объектом `Recurrence`
ровно из формы; `recurrence` не достраивается и не «упрощается»,
**And** сохраняется ровно одна команда: повторное нажатие при незавершённой команде не создаёт вторую, а
заменяет её (E7-S3, AC4),
**And** `occurrences` не пишутся и не удаляются: их материализует сервер, клиент их только получает,
**And** **Given** заметка — черновик или `TOMBSTONED`/`PURGING`, **Then** действие недоступно, а не «падает
тихо»: экран показывает состояние, а не ошибку движка.

**AC4 — Экран различает подтверждённое и намерение.**
**Given** заметка без расписания,
**When** экран открыт,
**Then** состояние `empty` и действие «Назначить»,
**And** **Given** подтверждённое расписание в `schedules`, **Then** состояние `ready`: `startDate`,
`timezone` и человекочитаемое описание повторения, собранное **из полей** (без вычисления дат): например
«каждые 2 недели, пн» или «ежемесячно, до 31.12.2026»,
**And** **Given** незавершённая команда расписания в outbox, **Then** состояние `intent-pending`:
подтверждённое значение остаётся видимым, рядом пометка «не подтверждено», и это **не** ошибка,
**And** **Given** `CONFLICT` на команде расписания, **Then** состояние `conflict` с `currentVersion` и
действием резолюции; **Given** `REJECTED`, **Then** состояние `rejected` с `problem.code` как есть (AD-38),
**And** решения принимает чистая функция `scheduleScreenState` в `pages/note-schedule/model`, а не JSX.

**AC5 — Разметка, `testID`, слои.**
**Given** экран,
**Then** разметка содержит `testID`: `note-schedule-open`, `schedule-summary`, `schedule-create`,
`schedule-edit`, `schedule-delete`, `schedule-start-date`, `schedule-timezone`, `recurrence-frequency`,
`recurrence-interval`, `recurrence-weekdays`, `recurrence-end`, `schedule-save`, `schedule-error`,
`schedule-unsaved`,
**And** новый срез `pages/note-schedule` не импортирует `shared/lib` (AD-50); действия идут через публичные
API `entities/schedule` и `features/edit-schedule`,
**And** `heroui-native` не импортируется вне `src/shared/ui`; `StyleSheet.create` и hex не появляются вне
`shared/ui` и токенов (AD-52, AD-53); новые UI-примитивы в `shared/ui` добавляются только если существующих
физически не хватает (например `keyboardType`/`maxLength` у `Input` уже есть),
**And** статический страж `src/test/__tests__/scheduleBoundary.test.ts` проверяет и разметку, и отсутствие
запрещённых импортов/цветов (рендерера в стеке нет — рендер-тесты не пишутся),
**And** `steiger.config.ts` получает точечное `fsd/insignificant-slice: off` для
`src/entities/schedule/**`, `src/features/edit-schedule/**`, `src/pages/note-schedule/**` **с причиной**
(срез с одним потребителем, слить нельзя: `pages` не имеет права импортировать движки), а
`local/pages-no-shared-lib` не ослаблен.

**AC6 — Навигация: маршрут добавлен, имя прежнего не изменилось.**
**Given** существующий маршрут `app/note/[noteId].tsx`,
**When** добавляется экран расписания,
**Then** файл переезжает в `app/note/[noteId]/index.tsx`, а новый — `app/note/[noteId]/schedule.tsx`;
имя маршрута `note/[noteId]` не меняется, `_layout.tsx` по-прежнему объявляет `Stack.Screen
name="note/[noteId]"`, и оба экрана доступны только в группе `Stack.Protected` с `!needsSignIn`
(`AUTHENTICATED`/`DEGRADED`, AD-36),
**And** переход на экран расписания доступен из открытой заметки, а возврат — штатным `back`; deep links не
вводятся,
**And** экран расписания рисуется из SQLite и открывается офлайн; сетевых вызовов на самом экране нет
(окно occurrence — E7-S6, и оно живёт в `entities/occurrence`, а не в странице).

**AC7 — Гейты и границы.**
**Given** полный прогон,
**When** гоняют гейты,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** `contracts/` (включая 1.1.0 и `fixtures.yaml`), `ARCHITECTURE-SPINE.md`,
`src/shared/api/transport.ts`, `src/protocol/`, `package.json` — без diff,
**And** `package.json` не меняется: новых зависимостей (datepicker, calendar, rrule, date-fns) нет,
**And** в логах и отчёте — `noteId`, тип формы, число ошибок валидации; ни `startDate`, ни `timezone`, ни
`recurrence` как контента (AD-39).

## Файлы/пути

- `src/entities/schedule/index.ts` — публичный API среза.
- `src/entities/schedule/model/recurrenceForm.ts` — валидатор формы `Recurrence` + `startDate` + `timezone`
  (+ проверка IANA, AC2); чистый модуль, без React.
- `src/entities/schedule/model/scheduleState.ts` — снимок для экрана: подтверждённое расписание из
  `schedules`, намерение из `readScheduleIntent`, состояние `empty|ready|intent-pending|conflict|rejected`.
- `src/entities/schedule/model/scheduleIntent.ts` — «что уйдёт»: сборка `PutScheduleValue` из формы
  (без вычисления дат).
- `src/entities/schedule/ui/ScheduleSummary.tsx` — описание подтверждённого расписания из полей.
- `src/features/edit-schedule/index.ts`, `model/editScheduleState.ts`, `ui/EditScheduleButton.tsx`,
  `ui/RecurrenceFields.tsx` — действие пользователя: сохранение/удаление, поля формы, `testID`.
- `src/pages/note-schedule/index.ts`, `model/scheduleScreenState.ts`, `ui/NoteSchedulePage.tsx` — экран и
  чистое решение о состоянии.
- `app/note/[noteId]/schedule.tsx` (новый), `app/note/[noteId]/index.tsx` (переезд из
  `app/note/[noteId].tsx`), `app/_layout.tsx` (объявление маршрута без смены имени).
- `src/shared/ui/input/Input.tsx` — только если не хватает существующих пропсов (`keyboardType`,
  `maxLength` через `className`/пропсы); новых зависимостей не появляется.
- `steiger.config.ts` — точечные исключения для трёх срезов с причиной.
- Тесты: `src/entities/schedule/model/__tests__/recurrenceForm.test.ts`,
  `scheduleState.test.ts`, `scheduleIntent.test.ts`,
  `src/features/edit-schedule/model/__tests__/editScheduleState.test.ts`,
  `src/pages/note-schedule/model/__tests__/scheduleScreenState.test.ts`,
  `src/test/__tests__/scheduleBoundary.test.ts`, `src/test/contract/recurrenceFixtures.test.ts`.

**Где именно сегодняшнее поведение отсутствует (проверено по коду):**

- `src/entities` — срезов `schedule` нет (есть `note`, `session`, `workspace`); `src/features` — только
  `auth`, `create-note`, `delete-note`.
- `src/pages` — есть `notes-list`, `note-view`, `sign-in`; экрана расписания нет.
- `app/` — `index.tsx`, `note/[noteId].tsx`, `sign-in.tsx`, `_layout.tsx`, `providers/`, два dev-маршрута;
  маршрута `note/[noteId]/schedule` нет, вложенной папки тоже.
- `src/shared/ui` — `Box`, `Button`, `Input`, `Screen`, `Skeleton`, `Text`; `Input` уже принимает
  `keyboardType`, `autoCapitalize`, `editable`, `testID`, `invalid` — то есть «текстовый ввод даты»
  собирается существующими примитивами.
- `src/entities/note/model/noteRowFormat.ts:54–76` — образец работы с `Intl` (`try/catch`, кэш форматтера,
  детерминированный fallback); здесь он переиспользуется **только** для проверки зоны, не для дат.
- `steiger.config.ts` — четыре точечных исключения `fsd/insignificant-slice` уже есть (прецедент
  `features/create-note`/`delete-note`); для новых срезов правило тоже придётся снять точечно.

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/entities/schedule
npx vitest run src/features/edit-schedule
npx vitest run src/pages/note-schedule
npx vitest run src/test/__tests__/scheduleBoundary.test.ts
npx vitest run src/test/contract
npx vitest run
npm run ci
```

Валидация и запрет вычислений (AC1, AC2):

```text
Select-String -Path src\entities\schedule\model\recurrenceForm.ts -Pattern "frequency|interval|weekdays|untilDate|count|timeZone"
Select-String -Path src\entities\schedule,src\features\edit-schedule,src\pages\note-schedule -Pattern "Date.parse|toISOString|new Date\(" -Include *.ts,*.tsx
Select-String -Path src\entities\schedule,src\features\edit-schedule -Pattern "rrule|date-fns|react-native-calendars"
```

Вторая и третья команды обязаны быть пустыми.

Слои и разметка (AC5):

```text
Select-String -Path src\pages\note-schedule\ui\NoteSchedulePage.tsx -Pattern "note-schedule-open|schedule-summary|schedule-save|recurrence-frequency|schedule-error"
Select-String -Path src\pages\note-schedule,src\features\edit-schedule,src\entities\schedule -Pattern "shared/lib|heroui-native" -Include *.ts,*.tsx
Select-String -Path src\pages\note-schedule,src\features\edit-schedule,src\entities\schedule -Pattern "#[0-9a-fA-F]{3,6}|StyleSheet.create"
```

Вторая команда должна находить только допустимые импорты `entities`/`features` (не `shared/lib` и не
`heroui-native`); третья — быть пустой.

Маршрут (AC6):

```text
Select-String -Path app\_layout.tsx -Pattern "note/\[noteId\]"
Get-ChildItem app\note -Recurse | Select-Object FullName
```

Диф границ:

```text
git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
```

## Вне объёма

Календарь occurrence и «сегодня» — E7-S6. Пропуск/возврат occurrence и отметки чек-листа на экране — E7-S7.
Сквозной сценарий и замер — E7-S8. Вычисление дат повторения, предпросмотр «первые N дат», проверка
«поместится ли до предела» — запрещено (AD-14): даты приходят с сервера. HTTP-мутации расписания напрямую —
запрещены: только outbox. Datepicker, календарь, rrule, date-fns и любые новые зависимости — запрещены.
Редактор checklist (R6). Правки `contracts/`, спины, `transport.ts`, `src/protocol/`. Уведомления и
напоминания по расписанию — Deferred.

Долги, которые эта стори **не** закрывает и не прячет: Q2 (серверная чистка `Y.Doc`, rebase) — расписание не
создаёт структур в документе; durable delete set (вариант B, контракт 1.2.0) — про удаления в Yjs; редактор
checklist (R6) — экран показывает overlay, но не редактирует пункты; awareness — UI не делается; workspace и
участники (R2–R4) — онлайн-мутации AD-48; уборка Q16-хвоста — отдельная работа перед нативным релизом.

## Ссылки на AD

- **AD-14** — серия и occurrence: даты и ID occurrence не пересчитываются на клиенте; валидатор проверяет
  только форму, а календарная семантика остаётся серверной.
- **AD-40** — all-day дата в IANA-таймзоне серии; `startDate` не переводится в таймзону устройства, а
  «сегодня» (S6) считается от зоны серии.
- **AD-49** — `PUT_SCHEDULE`/`DELETE_SCHEDULE` идут на `noteBaseVersion`, а состояние checklist — в
  occurrence: экран не выбирает «что отправить», это решает движок E7-S3.
- **AD-50** — слои: `entities/schedule` (модель и UI сущности), `features/edit-schedule` (действие),
  `pages/note-schedule` (экран); страница не импортирует движки; публичный API у каждого среза.
- **AD-52** — `heroui-native` только внутри `shared/ui`; экран использует обёртки.
- **AD-53** — только семантические токены: ни hex, ни `StyleSheet.create` с сырыми числами вне `shared/ui`.

## Задачи (чеклист)

- [x] `entities/schedule/model/recurrenceForm.ts`: валидатор `frequency`/`interval`/`weekdays`/`end`/
      `startDate`/`timezone`; коды отказов типизированы.
- [x] Проверка IANA через `Intl` с контролем `'UTC'`; различение `invalid` и `unverified`; без TZ устройства.
- [x] `scheduleIntent.ts`: `PutScheduleValue` из формы; одноразовое — `recurrence: null`; дат не вычисляет.
- [x] `scheduleState.ts`: `empty|ready|intent-pending|conflict|rejected` из `schedules` + `readScheduleIntent`.
- [x] `features/edit-schedule`: сохранение/удаление, одно нажатие — одна команда, замена неотправленной.
- [x] `pages/note-schedule`: `scheduleScreenState`, разметка с `testID`, ошибки полей.
- [x] Маршрут: `app/note/[noteId]/schedule.tsx` + объявление `Stack.Screen` в `_layout.tsx`; имя
      маршрута `note/[noteId]` прежнее; группа `Stack.Protected` не ослаблена. **Переезд** файла
      заметки в `app/note/[noteId]/index.tsx` не выполнен: в expo-router он меняет имя экрана на
      `note/[noteId]/index` и ломает то же требование AC6 — разбор и причина ниже, в отчёте.
- [x] `steiger.config.ts`: точечные `fsd/insignificant-slice: off` для трёх новых срезов с причиной.
- [x] Статический страж разметки и границ (`scheduleBoundary.test.ts`), включая «нет hex и `StyleSheet`».
- [x] Тест-страж: в новых модулях нет `Date.parse`/`new Date`/`toISOString`, нет `rrule`/`date-fns`.
- [x] Conformance: фикстуры `recurrence` — «форма принята», даты не воспроизводятся.
- [x] Гейты 0; границы без diff; `package.json` не менялся. Коммит `feat(E7-S5): …` делает разработчик.

## Отчёт по сборке

**Что изменено.** Появился экран, на котором расписание назначают, видят подтверждённое и
отличают его от намерения; ни одной вычисленной даты в клиенте не прибавилось.

- `src/entities/schedule/` — `model/recurrenceForm.ts` (валидатор формы `Recurrence`,
  `startDate`, `timezone`: 12 типизированных кодов с путём поля, `Intl`-проба с контролем
  `'UTC'`, календарное существование даты целочисленной арифметикой без `Date`),
  `model/scheduleIntent.ts` (`PutScheduleValue` из формы; `sameScheduleValue`/`sameRecurrence`),
  `model/scheduleState.ts` (`empty|ready|intent-pending|conflict|rejected`, доступность
  действий, чтение снимка из SQLite), `model/scheduleSummary.ts` (описание серии из полей),
  `model/useNoteSchedule.ts` (контроллер снимка + хук), `ui/ScheduleSummary.tsx`, `index.ts`.
- `src/features/edit-schedule/` — `model/editScheduleState.ts` (редьюсер и контроллер жеста,
  `save`/`remove` поверх `putSchedule`/`deleteSchedule`, отказ по `ScheduleError`),
  `model/scheduleFormLabels.ts`, `ui/EditScheduleButton.tsx` (`schedule-create`, `schedule-edit`,
  `schedule-save`, `schedule-delete`), `ui/RecurrenceFields.tsx` (`recurrence-frequency`,
  `recurrence-interval`, `recurrence-weekdays`, `recurrence-end`), `index.ts`.
- `src/pages/note-schedule/` — `model/scheduleScreenState.ts` (решение экрана, словарь 19
  `testID`, `canSave`/`canRemove`), `ui/NoteSchedulePage.tsx`, `index.ts`.
- Маршруты: `app/note/[noteId]/schedule.tsx`; `app/_layout.tsx` — `Stack.Screen
  name="note/[noteId]/schedule"` в той же группе `Stack.Protected guard={!needsSignIn}`, имя
  `note/[noteId]` не тронуто; `src/pages/note-view/ui/NoteViewPage.tsx` — кнопка
  `note-schedule-open`; `steiger.config.ts` — точечное `fsd/insignificant-slice: off` на три
  среза с причиной, `local/pages-no-shared-lib` не ослаблен.
- Движок E7-S3 тронут только экспортом (`SCHEDULE_VALUE_LIMITS`, `RECURRENCE_FREQUENCIES`,
  `RECURRENCE_WEEKDAYS`, `SCHEDULE_DATE_PATTERN` — те же значения, поведение прежнее);
  `shared/lib/core` отдаёт `ULID_PATTERN`. `contracts/`, спина, `transport.ts`, `src/protocol`,
  `package.json` — без diff.

**Переписанные старые ожидания: нет.** Ни один существующий тест не менялся: правки движка
аддитивные (экспорт констант), остальное — новые файлы. Прежние 1956 тестов зелёные.

**Числа гейтов (2026-11-15, все exit 0).** `npx tsc --noEmit` — 0; `npx oxlint` — «Found 0
warnings and 0 errors» (457 файлов); `npx steiger ./src` — «No problems found»; `npx vitest run`
— 173 файла / 2094 теста; `npm run ci` — 0. Новых тестов 138 в 9 файлах: `recurrenceForm` 33,
`scheduleIntent` 9, `scheduleState` 16, `scheduleSummary` 13, `useNoteSchedule` 7,
`editScheduleState` 14, `scheduleScreenState` 19, `scheduleBoundary` 18,
`recurrenceFixtures` 9. Evidence: `_bmad-output/implementation-artifacts/evidence/E7-S5-schedule-screen-gates.txt`.

**Отклонения, названные явно.**

1. **Файл `app/note/[noteId].tsx` не переехал в `app/note/[noteId]/index.tsx`.** AC6 требует
   одновременно переезд и «`_layout.tsx` по-прежнему объявляет `name="note/[noteId]"`», а в
   expo-router это несовместимо: имя экрана для `index.tsx` внутри каталога —
   `note/[noteId]/index` (`node_modules/expo-router/build/getRoutesCore.js`,
   `flattenDirectoryTreeToRoutes`; так же `app/(tabs)/index.tsx` объявляется как `name="index"`).
   Выбор сделан в пользу проверяемого инварианта: имя маршрута и защищённая группа сохранены,
   новый экран добавлен вложенным (`note/[noteId]/schedule`), файл и каталог с одинаковым именем
   не конфликтуют (разные route-ключи в дереве). Deep links не введены, возврат — `router.back()`.
2. **Файлы сверх списка стори:** `model/scheduleSummary.ts` (описание — не состояние),
   `model/useNoteSchedule.ts` (React-привязка отдельно от чистого решателя),
   `features/edit-schedule/model/scheduleFormLabels.ts` (тексты формы),
   `model/__tests__/useNoteSchedule.test.ts` (контроллер снимка).
3. **`testID` живут в словарях, а не литералами в JSX.** Поэтому стража из «Проверки» вида
   `Select-String -Path ...NoteSchedulePage.tsx -Pattern "note-schedule-open|..."` вернула бы
   пусто. Проверка адаптирована (скан по странице, словарю и экрану открытой заметки; вывод — в
   evidence) и усилена статическим тестом `scheduleBoundary.test.ts`: он требует все 14
   AC5-идентификаторов в словаре и запрещает литералы `testID` в трёх срезах.
4. **Логи не добавлены.** AC7 перечисляет допустимое содержимое логов; ни одного лога нет,
   поэтому `startDate`, `timezone` и `recurrence` утечь не могут, а `console.` в трёх срезах
   запрещён стражем. Счётчики для отчёта: 12 кодов отказа формы, 5 состояний расписания,
   4 устаревших `testID` удалены при саморевью (см. `Review Triage Log` спеки).
5. **Лимиты не продублированы.** `365`, `10000`, `64`, enum частот и дней недели взяты из
   `shared/lib/sync/schedules.ts` (единственное объявление контрактных чисел), а не написаны
   второй раз в сущности.

**Открытые вопросы и долги.** Открытых вопросов нет: всё, чего стори не говорит, решено по
контракту и спине и записано в `Design Notes` спеки. Долги: (а) строку `REJECTED` нельзя
создать в тесте сущности без импорта внутренностей `outbox`, запрещённого Steiger, поэтому
связка `problemCodes → code` проверена движком E6-S6 и чистым `buildScheduleState`, а не
сквозным тестом — запись в `deferred-work.md`; (б) долг E7-S3 «`DELETE_SCHEDULE` после
`APPLIED`-`PUT` без подтверждённого расписания не ставится» этой стори **не** закрыт: экран
честно показывает `intent-pending` и даёт повторить жест после pull; (в) «сегодня» и occurrence —
E7-S6, пропуск/возврат — E7-S7, замер — E7-S8, всё это осталось нетронутым.
