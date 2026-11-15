---
title: 'E7-S7 — Пропуск и возврат occurrence, overlay чек-листа: команда вместо правки'
type: 'feature'
created: '2026-11-15'
status: 'done'
baseline_commit: 'c3d9d086c4f706db589af054a667e0d3e17197de'
route: 'dispatch'
review_loop_iteration: 0
context:
  - '_bmad-output/planning-artifacts/epic-7-schedules/epics.md'
  - '_bmad-output/implementation-artifacts/epic-7-context.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** движок уже умеет `PATCH_OCCURRENCE` (E7-S4) и календарь уже читает даты из SQLite (E7-S6), но
пользователь не может ни пропустить день, ни отметить пункт чек-листа **для конкретной даты**: действий на
экране нет, состояние строки не отличает «подтверждено» от «не подтверждено», а `SKIPPED` и overlay не видны
вовсе. Без этого E7 доказывает транспорт, но не пользовательский результат.

**Approach:** два среза действий (`features/skip-occurrence`, `features/toggle-checklist-item`) с чистыми
решателями и командами через существующий движок; строка календаря получает состояние синхронизации и
намерение (публичный снимок `readEntitySyncStates` + `readOccurrenceIntent`); `entities/occurrence` получает
UI чек-листа и чтение пунктов документа; страница `pages/note-schedule` получает режим `occurrence`, секцию
пунктов и `testID`. Ни одной новой записи в `occurrences` и ни одного байта в Yjs от этих действий.

## Boundaries & Constraints

**Always:** `status` в `occurrences` меняется только `OCCURRENCE_UPSERT` (проекция — подтверждённое, AD-24);
команда ставится существующими `setOccurrenceStatus`/`toggleOccurrenceItem`, `baseVersion` — из
`occurrences.version` (AD-49); `checklistState` — **полная** карта overlay, собранная `nextChecklistState`;
строки чек-листа — из документа в его порядке, `checked` для `CHECKLIST`+`RECURRING` — только из overlay,
отсутствие ключа — `false`; для `ONE_TIME`/без расписания `checked` — из Yjs, overlay не участвует и не
показывается; неизвестный item id и запрещённый overlay — типизированный отказ без локальной мутации
(AD-38); `410 GONE` — типизированное состояние строки, локальная очистка только по серверному сигналу
(AD-46); решения — чистые функции, `testID` — один словарь на странице; логи (если есть) — только
`occurrenceId`, `noteId`, `baseVersion`, число ключей и коды.

**Never:** читать или писать `checked` в Yjs на пути overlay, вызывать `transact`/`applyUpdate`/
`insertUpdate` из этих срезов; пересобирать payload, ставить второй `PATCH`/HTTP-запрос напрямую; писать в
`occurrences`/`schedules` со экрана; вычислять дату повторения, `localDate`, `occ:v1:` id; заводить таймер
очистки `410`; добавлять зависимости; править `contracts/`, `ARCHITECTURE-SPINE.md`,
`src/shared/api/transport.ts`, `src/protocol/`, `package.json`, миграции; ослаблять
`local/pages-no-shared-lib`; делать редактор checklist (R6), создание расписания (E7-S5), «сегодня»/окно
(E7-S6), сквозной замер (E7-S8).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Пропуск | `ACTIVE` в проекции, намерения нет | действие «Пропустить», `changes.status = 'SKIPPED'`, `baseVersion` = `occurrences.version` | — |
| Не подтверждён | команда поставлена, `status` в проекции прежний | пометка «пропуск не подтверждён», строка не выдаёт намерение за факт | — |
| Подтверждено | `SKIPPED` в проекции | строка остаётся в списке, пометка «пропущено», действие «Вернуть» (`ACTIVE`) | — |
| Повторное нажатие | намерение уже `SKIPPED` | замена неотправленной команды, второй строки нет | `null` — «менять нечего» |
| `409` | `PARKED` по `occurrenceId` | состояние `conflict`, резолюция против `currentVersion`, `status` проекции не изменён | AD-31 |
| `422` | `REJECTED` c `VALIDATION_FAILED` | состояние `rejected`, `problem.code` как есть, локальная строка не изменена | AD-38 |
| `410` | `REJECTED` c `GONE` | состояние `gone`: строка недоступна, действий нет | без таймера, AD-46 |
| Overlay-переключение | `CHECKLIST`+`RECURRING`, ключа нет | `changes.checklistState` — полная карта, старые ключи сохранены, новый — `true` | — |
| Документ не тронут | настоящее `Y.Doc` с `items` | байты/state vector те же, `yjs_updates`/`yjs_snapshot` без строк | — |
| `ONE_TIME` | `checked` в документе | переключатель отражает документ, overlay не предлагается | overlay-запись → `OCCURRENCE_OVERLAY_FORBIDDEN` |
| Без расписания | `scheduleKind` отсутствует | то же, что `ONE_TIME`: документ, не overlay | тот же типизированный отказ |
| Неизвестный режим | `noteType`/`scheduleKind` вне контракта | overlay не предлагается, значение не подменяется | `Unsupported` |
| Неизвестный item id | id вне `itemIds` документа | отказ до постановки команды, документ и карта не меняются | `OCCURRENCE_UNKNOWN_ITEM` |
| Мёртвый ключ | ключ overlay без пункта документа | строки не создаёт, из карты не удаляется | — |
| Новый пункт | пункт документа без ключа overlay | читается `false`, запроса нет | — |
| Пустой чек-лист | `items` пуст | состояние «пунктов нет», не ошибка и не отказ | — |
| Нет выбранной даты | календарь без выбора | секция пунктов не показывается, действий нет | — |

</frozen-after-approval>

## Code Map

- `src/shared/lib/sync/occurrences.ts` — готовый движок E7-S4: `patchOccurrence` (`:248`),
  `setOccurrenceStatus` (`:330`), `toggleOccurrenceItem` (`:369`), `readOccurrenceIntent` (`:431`),
  `OCCURRENCE_ERROR_CODES` (`:55`). **Не меняется**: экран и действия зовут только их.
- `src/shared/lib/sync/conflicts.ts` — `readEntitySyncStates` (`:616`) даёт публичный снимок по `entityId`
  (для occurrence — `occurrenceId`): `conflict`/`unsaved`/`pending` + `resolution` и `code`.
- `src/shared/lib/content/checklist/read.ts` — `readChecklistItems` (`:88`) возвращает `{ id, text }` без
  `checked`: путь overlay им и пользуется. Для `document`-авторитета нужен `checked` из Yjs (AD-49), поэтому
  здесь появляется парный `readChecklistItemsWithChecked` с тем же обходом и теми же отказами.
- `src/shared/lib/content/document/open.ts` — `openNoteDocument({ noteId, generation, noteType })`: единственная
  дверь к документу; владелец `doc` — вызывающий.
- `src/shared/lib/storage/repositories/occurrencesRepository.ts` — `OccurrenceRecord` (`:49`),
  `readOccurrence`. `.../notesRepository.ts` — `listByIds` (`:341`) → `type`, `noteGeneration` заметки.
- `src/entities/occurrence/model/occurrenceListState.ts` — `OccurrenceCalendarRow` (`:32`),
  `buildOccurrenceListState` (`:126`). Сюда — `skipped`, `intentStatus`, `syncKind`, `syncCode`,
  `conflictResolvable`, `conflictCurrentVersion` и вход `syncStates`/`intents`.
- `src/entities/occurrence/model/useNoteOccurrences.ts` — контроллер (`:120`) и сборка (`:318`): после
  `readRows` читает намерения и снимок синхронизации по `id` строк; порты добавляются необязательными, чтобы
  прежние тесты остались без правок.
- `src/entities/occurrence/model/occurrenceChecklist.ts` — готовый публичный API overlay (E7-S4):
  `resolveChecklistAuthority`, `resolveOccurrenceChecklist`, `nextChecklistState`, `unknownItemIds`.
- `src/entities/occurrence/ui/OccurrenceList.tsx`, `ui/OccurrenceRow.tsx` — разметка строк; получают слот
  действий (`renderActions`) от страницы, чтобы кнопки действия не импортировались сущностью.
- `src/features/edit-schedule` — образец среза действия: чистое ядро (`editScheduleState.ts`), контроллер,
  сборка с настоящей базой (`createAppEditScheduleController`), кнопка с локальным `busy`.
- `src/pages/note-schedule/model/scheduleScreenState.ts` — `CALENDAR_SCREEN_TEST_IDS` (`:115`, 9 — не
  меняется), `scheduleScreenState` (`:501`), `calendarScreenState` (`:398`). Сюда — режим `occurrence`,
  словарь `OCCURRENCE_SCREEN_TEST_IDS`, `occurrenceScreenState`, тексты.
- `src/pages/note-schedule/ui/NoteSchedulePage.tsx` — композиция; место выбора даты, секции пунктов и кнопок.
- `src/entities/note/index.ts` — `useNoteSyncStates` (публичный снимок по `entityId`) и
  `useNoteSyncStatus` (`problemCodes`): страница берёт состояние occurrence из первого.
- `steiger.config.ts` — шесть точечных `fsd/insignificant-slice: off`; два новых среза добавляются туда же.
- `src/test/__tests__/occurrenceBoundary.test.ts` — образец статического стража (разметка, даты, слои).
- `src/test/database.ts` — `openTestDatabase()`: настоящая SQLite для тестов команд и чтения.
- Не менять: `contracts/`, спина, `src/shared/api/transport.ts`, `src/protocol/`, `package.json`, миграции,
  `sync/{pull,push,purge,session}.ts`, `outbox/*`.

## Tasks & Acceptance

**Execution:**

- [ ] `src/shared/lib/content/checklist/read.ts` — `readChecklistItemsWithChecked` (тот же обход, `checked`
  только для пути `document`) + экспорт в `content/index.ts` — AD-49 требует читать `checked` из Yjs там, где
  он авторитетен, и не читать там, где авторитетен overlay.
- [ ] `src/entities/occurrence/model/occurrenceListState.ts` — поля строки `skipped`, `intentStatus`,
  `syncKind`, `syncCode`, `conflictResolvable`, `conflictCurrentVersion`; вход `syncStates`/`intents`
  необязательный — состояние строки решает сущность, а не JSX.
- [ ] `src/entities/occurrence/model/useNoteOccurrences.ts` — чтение намерений и снимка синхронизации по
  идентификаторам прочитанных строк; порты необязательны; сборка с настоящими `readOccurrenceIntent` и
  `readEntitySyncStates`.
- [ ] `src/entities/occurrence/model/occurrenceChecklistView.ts` — контроллер/хук секции пунктов: occurrence из
  проекции, пункты из документа (overlay-путь не читает `checked`), строки `resolveOccurrenceChecklist`,
  `authority`, `itemIds`, пустое состояние, типизированный отказ чтения.
- [ ] `src/entities/occurrence/ui/OccurrenceChecklist.tsx` — контейнер `occurrence-checklist` и строки
  `occurrence-checklist-item` на `@/shared/ui`; интерактивный ряд приходит слотом.
- [ ] `src/entities/occurrence/ui/OccurrenceList.tsx`, `ui/OccurrenceRow.tsx` — слот действий и пометок строки
  (`renderActions`), без импорта `features`.
- [ ] `src/features/skip-occurrence/model/skipOccurrenceState.ts` — чистая `skipOccurrenceState` (состояния
  `idle|pending|conflict|rejected|gone`, «Пропустить»/«Вернуть», тексты, `problem.code`) и
  `skipOccurrenceAction` через `setOccurrenceStatus`.
- [ ] `src/features/skip-occurrence/ui/SkipOccurrenceButton.tsx` — пометки «пропущено»/«не подтверждено»,
  кнопки `occurrence-skip`/`occurrence-restore`, резолюция конфликта, локальный `busy`.
- [ ] `src/features/toggle-checklist-item/model/toggleChecklistItemState.ts` — чистая
  `toggleChecklistItemState` (overlay/document/unsupported, полная карта, отказы
  `OCCURRENCE_OVERLAY_FORBIDDEN`/`OCCURRENCE_UNKNOWN_ITEM`, `unchanged`) и `toggleChecklistItemAction` через
  `toggleOccurrenceItem`.
- [ ] `src/features/toggle-checklist-item/ui/ChecklistItemRow.tsx` — ряд пункта на `@/shared/ui` с отказом
  вместо тихой записи.
- [ ] `src/features/skip-occurrence/index.ts`, `src/features/toggle-checklist-item/index.ts` — публичные API.
- [ ] `src/pages/note-schedule/model/scheduleScreenState.ts` — режим `occurrence`, `OCCURRENCE_SCREEN_TEST_IDS`
  (6 новых), `OCCURRENCE_SCREEN_REQUIRED_TEST_IDS`, чистая `occurrenceScreenState`, тексты.
- [ ] `src/pages/note-schedule/ui/NoteSchedulePage.tsx` — выбор даты, кнопки пропуска/возврата, секция пунктов,
  `testID`; `index.ts` — экспорт нового.
- [ ] `steiger.config.ts` — точечные `fsd/insignificant-slice: off` для двух новых `features/*` с причиной.
- [ ] Тесты: `features/skip-occurrence/model/__tests__/skipOccurrenceState.test.ts`,
  `features/toggle-checklist-item/model/__tests__/toggleChecklistItemState.test.ts`,
  `entities/occurrence/model/__tests__/occurrenceListState.test.ts` (+строки),
  `entities/occurrence/model/__tests__/occurrenceChecklist.test.ts` (+`document`-авторитет),
  `entities/occurrence/model/__tests__/occurrenceChecklistView.test.ts`,
  `entities/occurrence/model/__tests__/useNoteOccurrences.test.ts` (+намерения/снимок),
  `pages/note-schedule/model/__tests__/occurrenceScreenState.test.ts`,
  `src/test/__tests__/occurrenceBoundary.test.ts` (+разметка и слои).
- [ ] Гейты 0; границы без diff; evidence в `_bmad-output/implementation-artifacts/evidence/`.

**Acceptance Criteria:**

- Given `ACTIVE` occurrence из проекции, when нажато «Пропустить», then ровно одна команда `PATCH_OCCURRENCE` с
  `changes.status = 'SKIPPED'` и `baseVersion` = `occurrences.version`; до подтверждения строка показывает
  «не подтверждено», `status` в проекции прежний; после `OCCURRENCE_UPSERT` строка остаётся с пометкой
  «пропущено» и действием «Вернуть», которое ставит `ACTIVE` и заменяет неотправленную команду, а не плодит
  вторую.
- Given `409`/`422`/`410` на команду, then состояния `conflict`/`rejected`/`gone` типизированы, `problem.code`
  доступен как есть, локальные `status`/`checklistState` и документ не изменены, резолюция конфликта идёт
  против `currentVersion` ветки occurrence; своего таймера очистки нет.
- Given `CHECKLIST`+`RECURRING` и открытая дата, then строки пунктов — из документа в его порядке, `checked` —
  только из `occurrences.checklist_state` (отсутствие ключа — `false`), переключение ставит полную карту и не
  создаёт ни `transact`, ни `yjs_updates`, ни изменений документа; новое нажатие на уже отправленное значение
  вторую команду не создаёт.
- Given `ONE_TIME` или заметка без расписания, then переключатель отражает `checked` из Yjs, overlay не
  показывается и не участвует, а попытка записать overlay даёт типизированный `OCCURRENCE_OVERLAY_FORBIDDEN`;
  неизвестный item id — `OCCURRENCE_UNKNOWN_ITEM` без локальной мутации; мёртвый ключ строки не создаёт,
  новый пункт читается `false` без запроса.
- Given экран, then решения — в `skipOccurrenceState`, `toggleChecklistItemState`, `occurrenceScreenState`;
  разметка содержит `occurrence-list`, `occurrence-row`, `occurrence-skip`, `occurrence-restore`,
  `occurrence-skipped`, `occurrence-checklist`, `occurrence-checklist-item`, `occurrence-unsaved`,
  `calendar-empty`, `calendar-no-schedule`; `pages` не импортирует `shared/lib`/`heroui-native`, срезы не
  импортируют друг друга, hex и `StyleSheet.create` не выходят за `shared/ui`; логи без контента.
- Given полный прогон, then `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`,
  `npm run ci` — 0; `git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts
  src/protocol package.json` пуст; новых зависимостей нет.

## Implementation Notes

**Что сделано.** Пользователь пропускает дату и возвращает её одной командой, отмечает пункты чек-листа
**для конкретной даты**, и ни одна из этих правок не попадает ни в occurrences, ни в Yjs.

- src/shared/lib/content/checklist/read.ts — парный eadChecklistItemsWithChecked поверх того же обхода:
  checked читается только там, где он авторитетен (ONE_TIME, заметка без расписания), а eadChecklistItems
  остался прежним ({ id, text }, ровно два ключа — прежний тест E7-S4 не переписан). Экспорт — content/index.ts.
- src/entities/occurrence/model/occurrenceListState.ts — строка получила skipped, intentStatus, syncKind,
  syncCode, conflictResolvable, conflictCurrentVersion; вход — необязательные syncStates/intents из
  публичных снимков. status остаётся значением проекции: намерение видно отдельным полем (AD-24).
- src/entities/occurrence/model/useNoteOccurrences.ts — контроллер читает намерения по id прочитанных строк и
  один снимок eadEntitySyncStates; новые порты необязательны (прежние тесты не переписаны); появилось
  eload() — перечитывание проекции **без сети и без «первого чтения»**, чтобы список не исчезал на каждый жест.
- src/entities/occurrence/model/occurrenceChecklistView.ts — секция пунктов: строка проекции, документ через
  openNoteDocument, режим авторитета, строки esolveOccurrenceChecklist, itemIds, пустое состояние,
  типизированный отказ чтения и отброс ответа, обогнанного новым выбором даты. Путь overlay зовёт ридер **без**
  checked.
- src/entities/occurrence/ui/OccurrenceChecklist.tsx — контейнер списка (occurrence-checklist); ряд пункта
  приходит слотом из среза действия. OccurrenceList/OccurrenceRow получили слот действий строки.
- src/features/skip-occurrence — чистая skipOccurrenceState (состояния idle|pending|conflict|rejected|gone,
  «Пропустить»/«Вернуть», тексты, problem.code как есть) и skipOccurrenceAction через setOccurrenceStatus;
  кнопка с пометками occurrence-skipped/occurrence-unsaved, резолюцией конфликта и локальным usy.
- src/features/toggle-checklist-item — чистая 	oggleChecklistItemState (overlay/document/unsupported,
  типизированные OCCURRENCE_OVERLAY_FORBIDDEN/OCCURRENCE_UNKNOWN_ITEM, problemCode = VALIDATION_FAILED) и
  	oggleChecklistItemAction через 	oggleOccurrenceItem; ряд пункта с отказом вместо тихой записи.
- src/pages/note-schedule — режим occurrence, словарь OCCURRENCE_SCREEN_TEST_IDS (6 новых имён),
  OCCURRENCE_SCREEN_REQUIRED_TEST_IDS (10 имён AC5), чистая occurrenceScreenState; на экране — выбор даты,
  кнопки пропуска/возврата, секция пунктов, 	estID.
- steiger.config.ts — точечное sd/insignificant-slice: off на два новых среза eatures/* (причина в
  комментарии: страница не инициирует команды и не импортирует движок, а local/pages-no-shared-lib не ослаблен).

**Тесты.** Новые файлы: eatures/skip-occurrence/model/__tests__/skipOccurrenceState.test.ts (16),
eatures/toggle-checklist-item/model/__tests__/toggleChecklistItemState.test.ts (12),
entities/occurrence/model/__tests__/occurrenceChecklistView.test.ts (12),
pages/note-schedule/model/__tests__/occurrenceScreenState.test.ts (17). Дополнены:
occurrenceListState.test.ts (+10 строк-состояний), occurrenceChecklist.test.ts (+3 документа),
useNoteOccurrences.test.ts (+5 намерений/снимка/перечитывания), occurrenceBoundary.test.ts (+9 разметки и
слоёв). Команды проверены на настоящей SQLite (openTestDatabase) и настоящем Y.Doc: полная карта
checklistState, aseVersion = occurrences.version, документ байт-в-байт, yjs_updates/yjs_snapshot пусты.

**Переписанные старые ожидания — три, все названы:**

1. pages/note-schedule/model/__tests__/calendarScreenState.test.ts — литерал строки календаря получил шесть
   новых полей E7-S7. Ожидания календаря не изменены: это фикстура формы строки, а не поведение E7-S6.
2. src/test/__tests__/scheduleBoundary.test.ts — «страница импортирует ровно один срез действий» заменено на
   список трёх срезов: E7-S7 добавил два действия пользователя, и страница композирует их так же, как
   edit-schedule; добавлены проверки импорта @/entities/occurrence. Проверяемое правило (только публичные API
   eatures/*/entities/*, без движка) сохранено.
3. entities/occurrence/model/__tests__/occurrenceChecklist.test.ts — изменена только строка импорта (добавлен
   парный ридер); утверждения прежних тестов не тронуты.

**Отклонения, названные явно:**

1. **eadChecklistItemsWithChecked появился в контентном слое.** AD-49 требует читать checked из Yjs там, где
   он авторитетен, а E7-S4 намеренно не отдавал его вовсе. Решение: отдельная функция с тем же обходом и теми же
   отказами; eadChecklistItems не изменился (тест E7-S4 «ровно {id, text}» зелёный), а путь overlay зовёт
   только его.
2. **Литералы 	estID живут в словаре, а не в JSX** (прецедент E7-S6): Select-String стори по файлу страницы
   ищет литералы и находит 0. Десять имён AC5 объявлены в scheduleScreenState.ts, страница передаёт ключи
   OCCURRENCE_SCREEN_TEST_IDS.* (9 ссылок), а статический страж проверяет и словарь, и передачу в разметку.
3. **Select-String -Path <каталог> -Include … в PowerShell 5.1 не сканирует ничего** (каталог в -Path — не
   файл). Поэтому первая команда стори пуста «по построению»; эквивалентная рекурсивная проверка по продуктовым
   файлам — статический страж occurrenceBoundary («overlay не пишет в Yjs») — проходит. Это записано в evidence.
4. **Действия принимают openDatabase опцией.** Синглтон openAppDatabase тянет нативный драйвер, которого нет в
   node-тестах; поэтому skipOccurrenceAction/	oggleChecklistItemAction принимают точку открытия базы — тот же
   приём, что createAppEditScheduleController в E7-S5. Провод «жест → одна команда» проверяется на настоящей SQLite.
5. **Два дополнительных 	estID** сверх списка AC5: occurrence-select (выбор даты для секции пунктов) и
   occurrence-conflict-resolve (резолюция конфликта ветки occurrence, AC2). Без них выбор даты и резолюция были
   бы недоступны с экрана.
6. **Ряд пункта рисует срез действия, контейнер — сущность.** entities/occurrence не импортирует eatures
   (AD-50), поэтому OccurrenceChecklist — контейнер со слотом ряда; occurrence-checklist-item объявлен в
   словаре страницы и передаётся ряду. Разметка и 	estID остаются проверяемыми статически.
7. **Логов не добавлено.** AC6 перечисляет допустимое содержимое логов, а не требует их; console. запрещён
   стражем, а числа для отчёта (overlayKeyCount, коды отказов) отдаются в моделях.

**Гейты (2026-11-15, все exit 0).** 
px tsc --noEmit — 0; 
px oxlint — «Found 0 warnings and 0 errors»
(483 файла); 
px steiger ./src — «No problems found»; 
px vitest run src/features/skip-occurrence — 16;
src/features/toggle-checklist-item — 12; src/entities/occurrence — 91; src/pages/note-schedule — 48;
occurrenceBoundary — 27; 
px vitest run — 184 файла / 2265 тестов; 
pm run ci — 0. Границы (contracts,
спина, 	ransport.ts, src/protocol, package.json) — без diff. Evidence:
evidence/E7-S7-occurrence-skip-overlay-gates.txt.

## Spec Change Log

Пусто: разметка и поведение выведены из замороженного интента без правок плана (loopback не потребовался).

## Review Triage Log

Автономный режим: субагенты-ревьюеры недоступны (глубина делегирования 0; subagent/subagent_fork запрещены в
этой сессии). По разрешённой замене три слоя пройдены саморевью: инструкции eview-prompts/edge-case-hunter.md
и eview-prompts/verification-gap.md прочитаны и исполнены, blind-hunter — по его формулировке. Диф —
%TEMP%\e7s7-diff.patch (222,8 КБ; порог N = min(floor(sqrt(222,8) + 1), 10) = min(floor(14,9 + 1), 10) = 10).
HALT не выполнялся: находки разобраны здесь, вердикты — из проверки кода. eview_loop_iteration = 0:
intent_gap/ad_spec не подтвердились. Патчи применены, проверка перезапущена (	sc, oxlint, steiger,
itest 184/2265, 
pm run ci — 0).

| # | Слой | Находка | Вердикт | Решение |
| --- | --- | --- | --- | --- |
| 1 | edge-case | После постановки команды eload поднимал «первое чтение», и список исчезал: повторное нажатие («Вернуть») было недоступно, пока идёт чтение | medium | patch: NoteOccurrencesController.reload() без loading и без сети; хук зовёт его; тест «reload обновляет строки и состояние, не показывая первое чтение» |
| 2 | edge-case | Пометка всегда говорила «пропуск не подтверждён», даже когда ждал подтверждения **возврат** | medium | patch: unsavedSkip/unsavedRestore, текст по intentStatus; тест на возврат |
| 3 | blind-hunter | У OccurrenceChecklist оставалась read-only ветка без слота, к которой нет ни одного пути: мёртвая публичная поверхность | low | patch: слот обязателен, fallback удалён |
| 4 | blind-hunter | TOGGLE_CHECKLIST_ITEM_TEXTS.overlayForbidden не использовался | low | patch: удалён |
| 5 | blind-hunter | Литерал «пропущено» в JSX рядом со словарём текстов | low | patch: SKIP_OCCURRENCE_TEXTS.skipped |
| 6 | blind-hunter | Литерал «Повторить» в кнопке резолюции при наличии SKIP_OCCURRENCE_TEXTS.resolve | low | patch: константа |
| 7 | blind-hunter | ctionLabelOf экспортировался из среза, но потребителя вне модуля нет | low | patch: функция приватная, из index.ts убрана |
| 8 | blind-hunter | В document-режиме выключенная кнопка показывала «Отметить» — приглашение к недоступному действию | low | patch: при !canToggle подпись «Не выполнено» |
| 9 | edge-case | Отказ чтения состояния строк (eadIntents/eadSyncStates) ничего не показывает | low | reject: состояние — дополнительный слой; его отказ не должен стирать строки и выдумывать «проблем нет»; экран показывает подтверждённое (AD-24), а добавление второй поверхности ошибки — больше кода без наблюдаемого дефекта |
| 10 | edge-case | occurrenceScreenState не выводит errorCode отказа чтения пунктов, только общий текст | low | reject: код доступен в модели (OccurrenceChecklistView.errorCode) для отчёта и логов; AC3 требует «экран показывает ошибку», а не код; второй текст рядом был бы шумом |
| 11 | blind-hunter | describeSkipProblemCode('METADATA_CONFLICT') маппит код в текст конфликта, хотя конфликт приходит запаркованным | low | reject: код известен контракту; если сервер вернёт его в REJECTED, текст будет верным, а удаление ветки сделало бы код необъяснённым (AD-38) |
| 12 | blind-hunter | Резолюция конфликта occurrence идёт через снимок entities/note (useNoteSyncStates), а не через собственный срез | low | reject: снимок E6-S6 — единственная публичная дверь к резолюции (AD-31, AD-50); второй резолвер стал бы вторым путём к outbox |
| 13 | verification-gap | Проводка страницы («жест → reload + revision») не исполняется ни одним тестом: рендерера в стеке нет | low | reject: AC5 прямо требует решений в чистых функциях и статического стража; проводка проверена стражем разметки, а обе половины (контроллер, модель) — тестами; тест рендера противоречил бы закреплённому стеку |
| 14 | verification-gap | SkipOccurrenceButton/ChecklistItemRow не исполняются в тестах, поэтому occurrence-skipped/occurrence-unsaved не наблюдаются рендером | low | reject: то же ограничение стека; маркеры выведены из чистых моделей (showUnsaved, skipped), а 	estID-контракт проверяется статически — это и есть выбранный способ проверки (NFR: тесты без сети и без рендера) |
| 15 | verification-gap | Полная карта checklistState и «Yjs не тронут» проверялись только тестами движка E7-S4, без пути среза действия | medium | patch: интеграционные тесты среза на настоящей SQLite и настоящем документе (полная карта, байты документа, yjs_updates = 0), плюс тест режима document на реальном ридере |
| 16 | verification-gap | eload после патча №1 остался без теста — регрессия «снова поднимает loading» прошла бы мимо | medium | patch: тест «reload обновляет строки и состояние, не показывая первое чтение» |
| 17 | edge-case | Выбранная дата исчезла из проекции: секция пунктов может показать пункты прошлой даты | alse | Опровергнуто: occurrenceScreenState возвращает kind: 'empty' без selected, и страница не рендерит секцию (selected === null); useOccurrenceChecklist при этом отбрасывает ответ по несовпадению equested |
| 18 | edge-case | Двойное нажатие переключателя до применения usy создаст две команды | alse | Опровергнуто: движок 	oggleOccurrenceItem сверяет целевое значение с overlay намерения и возвращает 
ull; вторая команда не ставится (тест «повторное то же значение не создаёт вторую команду») |

## Design Notes

**Почему overlay живёт в occurrence, а не в документе.** AD-20/AD-49: для CHECKLIST + RECURRING checked в
Yjs не читается и не пишется. Поэтому секция пунктов в overlay-режиме зовёт ридер **без** checked
(eadChecklistItems), а карту берёт из occurrences.checklist_state. Обратный режим (ONE_TIME, TEXT, без
расписания) зовёт парный ридер: там авторитетен документ, и показать нечего больше. Один и тот же документ
читается по-разному — и это ровно правило AD-20, а не дублирование.

**Почему срез действия не собирает карту.** 	oggleOccurrenceItem уже читает подтверждённую карту и намерение и
отправляет полную карту. Вторая сборка в срезе означала бы второй ответ на вопрос «что уже отмечено» — и
расхождение при первом же офлайн-переключении двух пунктов. Наружу уходит только itemId/checked.

**Почему eload, а не efresh после жеста.** efresh — это жест «Обновить» с GET-окном. После команды
сеть не нужна и вредна: подтверждение придёт следующим pull'ом (AD-24, AD-30). eload читает SQLite и
состояние строк, не поднимая loading, поэтому строка сразу показывает «не подтверждено», а не исчезает.

**Почему состояние строки — в сущности, а не в срезе действия.** eadEntitySyncStates и
eadOccurrenceIntent — публичные снимки движка; их читает тот, кому разрешено shared/lib (сущность), а срез
действия получает готовую строку и решает только «что можно нажать, что показать, какой текст». Так у экрана
один снимок на все строки, а не заход в очередь на каждое нажатие (AD-41).

**Почему 410 — состояние, а не действие.** AD-46: локальная очистка только по серверному сигналу. GONE в
снимке синхронизации уже серверный сигнал, поэтому строка помечается недоступной, действий нет, таймера нет.

## Verification

**Commands (все выполнены, exit 0; evidence — evidence/E7-S7-occurrence-skip-overlay-gates.txt):**
- 
px tsc --noEmit — 0.
- 
px oxlint — «Found 0 warnings and 0 errors» (483 файла).
- 
px steiger ./src — «No problems found».
- 
px vitest run src/features/skip-occurrence — 16 тестов.
- 
px vitest run src/features/toggle-checklist-item — 12 тестов.
- 
px vitest run src/entities/occurrence — 91 тест.
- 
px vitest run src/pages/note-schedule — 48 тестов.
- 
px vitest run src/test/__tests__/occurrenceBoundary.test.ts — 27 тестов.
- 
px vitest run — 184 файла / 2265 тестов.
- 
pm run ci — 0.
- Select-String стори (форма с каталогом в -Path) — пусто; эквивалентная рекурсивная проверка продуктовых
  файлов — страж occurrenceBoundary («overlay не пишет в Yjs»), проходит.
- Select-String -Path src\pages\note-schedule\ui\NoteSchedulePage.tsx -Pattern "OCCURRENCE_SCREEN_TEST_IDS\." —
  9 ссылок; литералы десяти имён AC5 — в словаре scheduleScreenState.ts (19 совпадений).
- git diff --stat/--porcelain -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol
  package.json — пусто.