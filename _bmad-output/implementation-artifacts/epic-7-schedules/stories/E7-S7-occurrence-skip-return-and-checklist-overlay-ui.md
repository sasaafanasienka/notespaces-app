---
story: E7-S7
epic: E7
title: "Пропуск occurrence и overlay чек-листа: ACTIVE/SKIPPED и отметки без правки документа"
status: done
baseline_commit: 1b53b7824c724137cc35e771d8a0ec1c3ebc564b
depends_on: [E7-S4, E7-S6]
ad: [AD-20, AD-41, AD-46, AD-49, AD-50, AD-52, AD-53]
requirements: [FR5, FR8, FR9, FR10, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, AR5, AR6, AR7]
---

# E7-S7 — Пропуск occurrence и overlay чек-листа: `ACTIVE`/`SKIPPED` и отметки без правки документа

## Цель

Показать пользователю то, что уже доказано движком: occurrence можно пропустить и вернуть, а выполнение
пунктов чек-листа отмечается **для конкретного occurrence**, не меняя саму заметку.

Три правила, которые здесь видны на экране и нигде больше не проверяются:

1. **Пропуск — это команда, а не локальная правка.** `status` в `occurrences` меняется только после
   `OCCURRENCE_UPSERT`: проекция — подтверждённое (AD-24/AD-49). Экран показывает намерение отдельно
   («не подтверждено») и не выдаёт его за факт.
2. **`SKIPPED` не исчезает.** Пропущенная дата остаётся строкой с пометкой и с объяснением, что она
   пропущена; «пропал из календаря» пользователь читает как «сломалось».
3. **Отметка пункта — это overlay, а не документ.** Для `CHECKLIST`+`RECURRING` переключение пункта не
   создаёт Yjs-транзакции и не добавляет строку `yjs_updates` (AD-20). Для `ONE_TIME` и для заметки без
   расписания авторитетен `checked` в Yjs, и overlay не показывается вовсе.

## User story

Как пользователь, я хочу пропустить один день повторяющейся заметки и отметить, что сегодня сделал два пункта
из пяти, — чтобы завтрашний день начался с чистого листа, а пропущенный день можно было вернуть, если планы
изменились.

## Acceptance Criteria

**AC1 — Пропуск и возврат: команда, намерение и подтверждение.**
**Given** `ACTIVE` occurrence из проекции,
**When** пользователь нажимает «Пропустить»,
**Then** ставится ровно одна команда `PATCH_OCCURRENCE` с `changes.status = 'SKIPPED'` и `baseVersion` =
текущей `occurrences.version` (E7-S4),
**And** до подтверждения строка показывает состояние «пропуск не подтверждён» (`occurrence-unsaved`), а
`status` в проекции остаётся прежним,
**And** **Given** `OCCURRENCE_UPSERT` с `status = 'SKIPPED'`, **Then** строка остаётся в календаре,
показывается с пометкой «пропущено» (`occurrence-skipped`) и действием «Вернуть»,
**And** **Given** `SKIPPED`, **When** «Вернуть», **Then** ставится `PATCH_OCCURRENCE` с
`changes.status = 'ACTIVE'`; повторное действие по уже отправленной команде не создаёт вторую (замена
неотправленной, E7-S3 AC4),
**And** «сегодня» и другие строки от этого не меняются: ни одна дата не пересчитывается.

**AC2 — Типизированные отказы не откатывают контент.**
**Given** ответ `409 METADATA_CONFLICT` на `PATCH_OCCURRENCE`,
**Then** ветка occurrence запаркована (E7-S4), строка показывает конфликт, доступно действие резолюции;
`SKIPPED`/`ACTIVE` в проекции не меняется самовольно,
**And** **Given** `422 VALIDATION_FAILED` (overlay запрещён или неизвестный item id), **Then** состояние
`rejected`, экрану доступен `problem.code` как есть, локальная строка не изменена (AD-38),
**And** **Given** `410 GONE` (occurrence больше нет), **Then** типизированное состояние: строка помечается
недоступной, локальная очистка — только по серверному сигналу, без своего таймера (AD-46),
**And** ни один из этих исходов не откатывает ни `status`, ни `checklistState`, ни документ.

**AC3 — Overlay `CHECKLIST`+`RECURRING`: чтение и запись только в occurrence.**
**Given** заметку `CHECKLIST` с `RECURRING`-расписанием и открытый occurrence,
**When** показывается список пунктов,
**Then** строки берутся из документа (`items`, E7-S4) в порядке документа, `checked` — только из
`occurrences.checklist_state[itemId]`, отсутствие ключа — `false` (новый элемент читается как `false`),
**And** **When** пользователь переключает пункт, **Then** ставится `PATCH_OCCURRENCE` с
`changes.checklistState` = **полная** новая карта (переключённый ключ изменён, остальные сохранены), а
Yjs-документ **не** меняется: нет `transact`, нет `yjs_updates`, нет `applyUpdate` в пути overlay,
**And** **Given** `ONE_TIME` или заметка без расписания, **Then** переключатель отражает `checked` из Yjs и
overlay не участвует; попытка записать overlay в этом режиме — типизированный отказ
`OCCURRENCE_OVERLAY_FORBIDDEN`, а не тихая запись,
**And** **Given** ключ, которого нет в документе, **Then** `422`-путь без локальной мутации (E7-S4 AC6), и
экран показывает ошибку, а не «галочку, которая не сохранилась».

**AC4 — ID пунктов неизменяемы и не переиспользуются.**
**Given** два пункта чек-листа,
**When** приходит изменение документа (входящий апдейт),
**Then** порядок и идентификаторы берутся из документа, `id` не переиспользуется и не перенумеровывается,
**And** **Given** пункт исчез из документа, **Then** его ключ в overlay не создаёт строку (мёртвый ключ не
показывается) и не удаляется из уже сохранённой карты молча: карта — данные occurrence, а не список пунктов,
**And** **Given** новый пункт появился, **Then** он читается как `false` без записи в overlay и без запроса
к серверу,
**And** элементы без строкового ULID `id` — `Unsupported`: не показываются и не переключаются, документ не
меняется (схема элемента — R6).

**AC5 — Экран: решения в чистых функциях, разметка с `testID`.**
**Given** экран,
**Then** решения принимает чистая функция (`skipOccurrenceState`, `toggleChecklistItemState`, режимы
`calendar|occurrence` в `scheduleScreenState`); JSX не ветвится по `problem` и не решает, что показать,
**And** разметка содержит `testID`: `occurrence-list`, `occurrence-row`, `occurrence-skip`,
`occurrence-restore`, `occurrence-skipped`, `occurrence-checklist`, `occurrence-checklist-item`,
`occurrence-unsaved`, `calendar-empty`, `calendar-no-schedule`,
**And** статический страж `src/test/__tests__/occurrenceBoundary.test.ts` проверяет разметку и отсутствие
`shared/lib`/`heroui-native` вне разрешённых слоёв, а также отсутствие hex и `StyleSheet.create` вне
`shared/ui` (AD-52, AD-53),
**And** `features/skip-occurrence` и `features/toggle-checklist-item` не импортируют друг друга и не
импортируют движки напрямую: только публичные API `entities/occurrence` (AD-50),
**And** пустой чек-лист — состояние, а не ошибка; `CHECKLIST` без расписания показывает `checked` из
документа и не предлагает overlay.

**AC6 — Наблюдаемость и отсутствие контента в логах.**
**Given** любое из действий,
**Then** в логах и evidence — `occurrenceId`, `noteId`, тип действия, `baseVersion`, число ключей overlay и
коды; ни текста пункта, ни `checklistState`, ни payload, ни base64 (AD-39),
**And** тест-страж не печатает содержимое overlay и не кладёт его в имя теста.

**AC7 — Гейты и границы.**
**Given** полный прогон,
**When** гоняют гейты,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** фикстуры `yjsSchema` и `sync` исполняются; `noteLifecycle` не переписан,
**And** `contracts/` (включая 1.1.0 и `fixtures.yaml`), `ARCHITECTURE-SPINE.md`,
`src/shared/api/transport.ts`, `src/protocol/`, `package.json` — без diff; новых зависимостей нет,
**And** `steiger.config.ts` получает точечное `fsd/insignificant-slice: off` для новых `features/*` с
причиной; `local/pages-no-shared-lib` не ослаблен.

## Файлы/пути

- `src/features/skip-occurrence/index.ts`, `model/skipOccurrenceState.ts`, `ui/SkipOccurrenceButton.tsx` —
  действие «Пропустить»/«Вернуть», состояния `idle|pending|unsaved|conflict|rejected|gone`.
- `src/features/toggle-checklist-item/index.ts`, `model/toggleChecklistItemState.ts`,
  `ui/ChecklistItemRow.tsx` — переключатель пункта: overlay в recurring, `checked` в `ONE_TIME`.
- `src/entities/occurrence/model/occurrenceChecklist.ts` — публичный API overlay (объявлен в E7-S4:
  `resolveOccurrenceChecklist`, `nextChecklistState`, `unknownItemIds`); здесь используются его результаты.
- `src/entities/occurrence/ui/OccurrenceChecklist.tsx` — разметка списка пунктов и `testID`.
- `src/entities/occurrence/model/occurrenceListState.ts` — состояние строки: `status`, `skipped`, `unsaved`,
  `conflict` (из `readEntitySyncStates` по `occurrenceId`).
- `src/pages/note-schedule/model/scheduleScreenState.ts` — режимы `calendar|occurrence`, пустые состояния,
  действия.
- `src/pages/note-schedule/ui/NoteSchedulePage.tsx` — кнопки, лист/секция occurrence, `testID`.
- `steiger.config.ts` — точечные исключения для `features/skip-occurrence`,
  `features/toggle-checklist-item`.
- Тесты: `src/features/skip-occurrence/model/__tests__/skipOccurrenceState.test.ts`,
  `src/features/toggle-checklist-item/model/__tests__/toggleChecklistItemState.test.ts`,
  `src/entities/occurrence/model/__tests__/occurrenceChecklist.test.ts` (+режимы),
  `src/pages/note-schedule/model/__tests__/scheduleScreenState.test.ts` (+`occurrence`),
  `src/test/__tests__/occurrenceBoundary.test.ts`.

**Где именно сегодняшнее поведение отсутствует (проверено по коду):**

- `src/features` — `auth`, `create-note`, `delete-note`; действий occurrence нет.
- `src/entities/occurrence` — срез появится в E7-S6; UI чек-листа нет ни в одном срезе,
  `src/entities/note/model/noteBody.ts:28` прямо говорит, что `items` — предмет эпика checklist.
- `src/shared/lib/sync/conflicts.ts:484–556` — `readEntitySyncStates` строит снимок по `outbox.entity_id`;
  для occurrence он заработает без правок, но потребителя на экране до этой стори нет.
- `src/pages/note-schedule/model/scheduleScreenState.ts` — появится в E7-S5; режимов `occurrence` и
  действий пропуска там нет.
- `src/widgets/conflict-sheet` — образец «конфликт виден и разрешается» для сущности; occurrence
  переиспользует публичный снимок, второй лист не создаётся.

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/features/skip-occurrence
npx vitest run src/features/toggle-checklist-item
npx vitest run src/entities/occurrence
npx vitest run src/pages/note-schedule
npx vitest run src/test/__tests__/occurrenceBoundary.test.ts
npx vitest run
npm run ci
```

Overlay не пишет в документ (AC3):

```text
Select-String -Path src\features\toggle-checklist-item,src\entities\occurrence -Pattern "transact|applyUpdate|yjs_updates|insertUpdate" -Include *.ts,*.tsx
Select-String -Path src\features\toggle-checklist-item\model\toggleChecklistItemState.ts -Pattern "PATCH_OCCURRENCE|checklistState|baseVersion"
```

Первая команда обязана быть пустой.

Разметка и слои (AC5):

```text
Select-String -Path src\pages\note-schedule\ui\NoteSchedulePage.tsx -Pattern "occurrence-skip|occurrence-restore|occurrence-skipped|occurrence-checklist|occurrence-unsaved"
Select-String -Path src\features\skip-occurrence,src\features\toggle-checklist-item,src\pages\note-schedule -Pattern "shared/lib|heroui-native|#[0-9a-fA-F]{3,6}|StyleSheet.create" -Include *.ts,*.tsx
```

Диф границ:

```text
git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
```

## Вне объёма

Редактор checklist (R6): добавление, удаление, переименование, порядок пунктов и `checked` в Yjs для
recurring — прямо вне объёма; здесь только отметка существующих пунктов через overlay. Создание расписания —
E7-S5; окно календаря и «сегодня» — E7-S6; сквозной сценарий и замер — E7-S8. Прямой
`PATCH /occurrences/{id}` из экрана — нет: только outbox. Массовые операции («пропустить всё»), перенос
occurrence на другую дату, «серии между заметками» — контракт 1.1.0 этого не описывает. Новые зависимости
(календарь, datepicker, rrule, date-fns) — нет. Правки `contracts/`, спины, `transport.ts`, `src/protocol/`,
`package.json`. Уведомления и напоминания по расписанию — Deferred.

Долги, которые эта стори **не** закрывает и не прячет: Q2 (серверная чистка `Y.Doc`, rebase) — не про
occurrence; durable delete set (вариант B, контракт 1.2.0) — про удаления в Yjs; редактор checklist (R6) —
назван прямо; awareness — UI не делается; workspace и участники (R2–R4) — онлайн-мутации AD-48; уборка
Q16-хвоста — отдельная работа перед нативным релизом.

## Ссылки на AD

- **AD-20** — recurring checklist: `checked` в Yjs игнорируется, читается overlay occurrence; иначе `checked`
  авторитетен. Здесь правило становится видимым поведением переключателя.
- **AD-41** — три состояния, три владельца: overlay читается из SQLite через query-хук, эфемерное состояние
  действия — в React-состоянии, документ не становится вторым стором.
- **AD-46** — `410`/`PURGING` не редактируются; локальная очистка только по серверному сигналу или явному
  действию, своего таймера нет.
- **AD-49** — occurrence — отдельный агрегат: пропуск и overlay идут одной командой `PATCH_OCCURRENCE` с
  `baseVersion` occurrence, а не заметки.
- **AD-50** — слои: действие — `features/*`, модель и UI сущности — `entities/occurrence`, экран —
  `pages/note-schedule`; страница не импортирует движки.
- **AD-52 / AD-53** — только обёртки `shared/ui` и только семантические токены; ни hex, ни
  `StyleSheet.create` вне `shared/ui`.

## Задачи (чеклист)

- [x] `features/skip-occurrence`: одно действие — одна команда; состояния `pending|unsaved|conflict|rejected|gone`.
- [x] `features/toggle-checklist-item`: overlay-путь для recurring, `checked`-путь для `ONE_TIME` и без
      расписания; `OCCURRENCE_OVERLAY_FORBIDDEN`.
- [x] `entities/occurrence/ui/OccurrenceChecklist.tsx`: строки из документа, `checked` из overlay, `testID`.
- [x] `occurrenceListState`: `skipped`, `unsaved`, `conflict` из публичного снимка сущности.
- [x] `scheduleScreenState`: режимы `calendar|occurrence`; `calendar-empty`/`calendar-no-schedule`.
- [x] Разметка страницы: `occurrence-skip`, `occurrence-restore`, `occurrence-skipped`, `occurrence-unsaved`.
- [x] Тест «переключение пункта не создаёт `yjs_updates` и не меняет документ» (настоящий документ).
- [x] Тест «`ONE_TIME` показывает `checked` из Yjs, overlay не участвует».
- [x] Тест «мёртвый ключ overlay не создаёт строку», «новый пункт — `false` без записи».
- [x] `steiger.config.ts`: точечные исключения для двух новых `features/*` с причиной.
- [x] Статический страж разметки и границ; без контента в логах.
- [x] Гейты 0; границы без diff. Коммит `feat(E7-S7): …` делает разработчик стори.

## Отчёт по сборке

### Что изменено

Пользователь пропускает дату и возвращает её, отмечает пункты чек-листа **для конкретной даты** — и ни одна из
этих правок не попадает ни в occurrences, ни в Yjs.

- **src/shared/lib/content/checklist/read.ts** — парный eadChecklistItemsWithChecked поверх того же обхода:
  checked читается только там, где авторитетен документ (ONE_TIME, заметка без расписания). eadChecklistItems
  не изменился (ровно { id, text }); экспорт — content/index.ts.
- **src/entities/occurrence/model/occurrenceListState.ts** — строка состояния: skipped, intentStatus,
  syncKind, syncCode, conflictResolvable, conflictCurrentVersion; вход — необязательные syncStates/intents
  из публичных снимков. status остаётся значением проекции.
- **src/entities/occurrence/model/useNoteOccurrences.ts** — намерения по id прочитанных строк + один снимок
  eadEntitySyncStates; новые порты необязательны (прежние тесты не переписаны); добавлен eload() —
  перечитывание проекции без сети и без поднятия «первого чтения».
- **src/entities/occurrence/model/occurrenceChecklistView.ts** (новый) — секция пунктов: строка проекции,
  документ через openNoteDocument, режим авторитета, строки esolveOccurrenceChecklist, itemIds, пустое
  состояние, типизированный отказ чтения, отброс ответа, обогнанного новым выбором даты. Путь overlay зовёт ридер
  **без** checked.
- **src/entities/occurrence/ui/OccurrenceChecklist.tsx** (новый) — контейнер occurrence-checklist со слотом
  ряда; OccurrenceList/OccurrenceRow получили слот действий строки.
- **src/features/skip-occurrence** (новый срез) — skipOccurrenceState (idle|pending|conflict|rejected|gone,
  «Пропустить»/«Вернуть», тексты, problem.code как есть) и skipOccurrenceAction через setOccurrenceStatus;
  кнопка с пометками occurrence-skipped/occurrence-unsaved, резолюцией конфликта и usy.
- **src/features/toggle-checklist-item** (новый срез) — 	oggleChecklistItemState
  (overlay/document/unsupported, OCCURRENCE_OVERLAY_FORBIDDEN/OCCURRENCE_UNKNOWN_ITEM,
  problemCode = VALIDATION_FAILED) и 	oggleChecklistItemAction через 	oggleOccurrenceItem; ряд пункта с
  отказом вместо тихой записи в документ.
- **src/pages/note-schedule** — режим occurrence, словарь OCCURRENCE_SCREEN_TEST_IDS (6 новых имён),
  OCCURRENCE_SCREEN_REQUIRED_TEST_IDS (10 имён AC5), чистая occurrenceScreenState; на экране — выбор даты,
  кнопки пропуска/возврата, секция пунктов.
- **steiger.config.ts** — точечное sd/insignificant-slice: off на два новых eatures/* с причиной;
  local/pages-no-shared-lib не ослаблен.
- **Тесты.** Новые: skipOccurrenceState.test.ts (16), 	oggleChecklistItemState.test.ts (12),
  occurrenceChecklistView.test.ts (12), occurrenceScreenState.test.ts (17). Дополнены:
  occurrenceListState.test.ts (+10), occurrenceChecklist.test.ts (+3), useNoteOccurrences.test.ts (+5),
  occurrenceBoundary.test.ts (+9). Команды проверены на настоящей SQLite и настоящем Y.Doc.

### Переписанные старые ожидания (все названы)

1. pages/note-schedule/model/__tests__/calendarScreenState.test.ts — литерал строки календаря получил шесть
   новых полей E7-S7; ожидания календаря не менялись (это фикстура формы строки).
2. src/test/__tests__/scheduleBoundary.test.ts — «страница импортирует ровно один срез действий» заменено
   списком трёх (edit-schedule, skip-occurrence, 	oggle-checklist-item) плюс проверка импорта
   @/entities/occurrence: страница композирует действия, как и раньше; правило «только публичные API» сохранено.
3. entities/occurrence/model/__tests__/occurrenceChecklist.test.ts — изменена только строка импорта (добавлен
   парный ридер), утверждения прежних тестов не тронуты.

### Числа гейтов (2026-11-15, все exit 0)


px tsc --noEmit — 0; 
px oxlint — «Found 0 warnings and 0 errors» (483 файла); 
px steiger ./src —
«No problems found»; 
px vitest run src/features/skip-occurrence — 16; …/toggle-checklist-item — 12;
src/entities/occurrence — 91; src/pages/note-schedule — 48; occurrenceBoundary — 27; 
px vitest run —
**184 файла / 2265 тестов**; 
pm run ci — 0. Границы (contracts, спина, 	ransport.ts, src/protocol,
package.json) — без diff. Evidence: evidence/E7-S7-occurrence-skip-overlay-gates.txt.

### Отклонения

1. **eadChecklistItemsWithChecked появился в контентном слое** — AD-49 требует читать checked из Yjs там, где
   он авторитетен; E7-S4 намеренно не отдавал его. eadChecklistItems не изменился, путь overlay зовёт только его.
2. **Литералы 	estID живут в словаре**, а не в JSX (прецедент E7-S6): Select-String стори по файлу страницы
   ищет литералы и даёт 0; десять имён AC5 объявлены в scheduleScreenState.ts, страница передаёт 9 ключей
   OCCURRENCE_SCREEN_TEST_IDS.*, страж проверяет и словарь, и передачу.
3. **Select-String -Path <каталог> -Include … в PowerShell 5.1 не сканирует ничего** (каталог — не файл),
   поэтому первая команда стори пуста «по построению»; эквивалент — страж occurrenceBoundary («overlay не пишет
   в Yjs») — проходит. Записано в evidence.
4. **Действия принимают openDatabase опцией:** синглтон openAppDatabase тянет нативный драйвер, которого нет в
   node-тестах; приём тот же, что у createAppEditScheduleController (E7-S5). Провод «жест → одна команда»
   проверяется на настоящей SQLite.
5. **Два дополнительных 	estID** сверх AC5: occurrence-select (выбор даты) и occurrence-conflict-resolve
   (резолюция конфликта ветки occurrence, AC2) — без них выбор даты и резолюция недоступны с экрана.
6. **Ряд пункта рисует срез действия, контейнер — сущность:** entities не импортирует eatures (AD-50),
   поэтому occurrence-checklist-item объявлен в словаре страницы и передаётся ряду.
7. **Логов не добавлено:** AC6 ограничивает содержимое логов, а не требует их; console. запрещён стражем, числа
   (overlayKeyCount, коды) отдаются в моделях.

### Открытые вопросы

- После pull, принёсшего новый запаркованный конфликт по дате, снимок строк не перечитывается сам: обновление
  происходит по evision/жесту. Это существующее поведение экрана E7-S6 (подписки на pull у страницы нет) и
  кандидат для E7-S8.
- Резолюция конфликта occurrence идёт через публичный снимок entities/note (useNoteSyncStates): своего
  резолвера в срезе нет намеренно (AD-31, AD-50). Если у occurrence появится второй экран, дверь стоит вынести в
  entities/occurrence.
