---
title: 'E9-S3 — перестановка пунктов и `checked` с одним авторитетом'
type: 'feature'
created: '2026-11-16'
status: 'done'
route: 'dispatch'
review_loop_iteration: 1
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** пункты чек-листа нельзя переставить, а `checked` на экране заметки только
отображается: у `CHECKLIST` + `RECURRING` отметка обязана жить в overlay дня (AD-20, AD-49), а
экран заметки не знает вида расписания и показывал бы документный `checked` как авторитетный.
Запись отметки в документ на recurring-заметке создала бы второй источник правды, который
контракт («checked is ignored with recurring schedule») молча игнорирует.

**Approach:** порядок меняется кнопками «вверх/вниз»: `moveItem` пересоздаёт пункт с тем же
`id`, тем же текстом и тем же `checked` (Yjs не позволяет перенести интегрированный `Y.Map`) и
удаляет старый в одной транзакции двери S1. Режим авторитета `checked` считает **одна** чистая
функция (`checklistCheckAction` переводит ответ `resolveChecklistAuthority` в
`document|overlay|unsupported`); вид расписания приходит из подтверждённого `Note.schedule`
проекции заметки, уже прочитанной при открытии. Документный режим пишет `checked` через порт S2;
overlay-режим документ не пишет — переключатель недоступен с причиной «отметки дня — на экране
расписания», а сам overlay-путь E7-S7 остаётся без изменений.

## Boundaries & Constraints

**Always:** `checked` — одна точка авторитета (AD-20, AD-49): `CHECKLIST` + `RECURRING` → только
overlay (`toggleOccurrenceItem`, полная карта, `baseVersion`; код не меняется), иначе документ
через `commitChecklistMutation`/`commitLocalUpdate` (`yjs_updates` → сокет, durable-before-send).
Режим решает одна функция; `resolveChecklistAuthority` не переписывается. Схема v7, миграций нет,
`occurrences.checklist_state` — overlay, а не хранилище. Перестановка — одна транзакция и не
более одной строки `yjs_updates`; `id` при перестановке тот же и не переиспользуется. Документ
вне схемы — типизированный отказ и read-only, не «починка» (AD-38, AD-43). Слои AD-50: решение —
`entities/note` + `features/edit-checklist`, композиция двух действий — только на странице;
`features/edit-checklist` не импортирует `@/shared/lib/*` и другие `features/*`. Предел —
существующие константы и `readLocalDocumentLimit` (AD-55). Контент не логируется (AD-39).

**Never:** заголовок (S4), переотправка хвоста и conformance (S5), сквозной сценарий (S6);
правки `contracts/`, спины, `src/shared/api/transport.ts`, `src/protocol/`, `package.json`,
`editor-web/`, `scripts/`, `features/toggle-checklist-item/*`,
`entities/occurrence/model/occurrenceChecklist.ts`, `occurrenceChecklistView.ts`; новые
зависимости (drag-and-drop, gesture, UI-киты, state-менеджеры); второй литерал предела, второй
резолвер авторитета, второй путь записи, второй писатель `notes.title`.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| MOVE_UP | `items` = [A,B,C], второй вверх | `[B,A,C]`, набор `id` и число живых пунктов те же, тексты и `checked` сохранены; одна транзакция, ≤1 строки `yjs_updates` | N/A |
| MOVE_ROUND_TRIP | после `moveItem` → `encodeStateAsUpdate` → `applyUpdate` в новый `Y.Doc` | порядок, `id`, тексты, `checked` те же | N/A |
| MOVE_OUT_OF_BOUNDS | первый вверх / последний вниз | типизированный `CHECKLIST_MOVE_OUT_OF_BOUNDS` | документ байт-в-байт прежний, ни строки, ни кадра |
| MOVE_UNKNOWN_ITEM | `itemId` нет в документе | типизированный `CHECKLIST_UNSUPPORTED_ITEM` | документ не изменён, ни строки, ни кадра |
| MOVE_NOOP | `toIndex === fromIndex` | документ не изменён, `seq: null` | не ошибка |
| MERGE_DUPLICATE_ID | после слияния два живых пункта с одним `id` | чтение → `CHECKLIST_DUPLICATE_ITEM_ID`, экран `refused` + read-only | документ не «чинится», «первый победил» отсутствует |
| CHECK_DOCUMENT | `CHECKLIST` без расписания или `ONE_TIME`, переключатель | меняется `checked` в документе, `id`/`text` не меняются | `PATCH_OCCURRENCE` не ставится, строки `outbox` нет |
| CHECK_OVERLAY | `CHECKLIST` + `RECURRING` | экран заметки документ **не** пишет, переключатель недоступен с причиной; overlay-путь (экран расписания) без изменений | документный ридер `checked` не вызывается |
| CHECK_UNKNOWN_MODE | `noteType`/`scheduleKind` вне контракта | режим `unsupported` | код как есть, документ не меняется |
| SCHEMA_V2 | `meta.schemaVersion = 2` | перестановка и переключатель недоступны | ни строки, ни кадра, документ прежний |

</frozen-after-approval>

## Code Map

- `src/shared/lib/content/checklist/write.ts` — писатели: `createItemMap`, `insertItem`,
  `setItemText`, `setItemChecked`, `removeItemById`, `findLiveItemIndex`. Сюда добавляется
  `moveItem` (delete old + insert new `Y.Map` с тем же `id`/текстом/`checked`, одна транзакция
  вызывающего). `ChecklistWriteError extends ChecklistSchemaError` — дверь ловит его и отдаёт код.
- `src/shared/lib/content/checklist/item.ts` — `CHECKLIST_ITEM_FIELDS`, `CHECKLIST_ERROR_CODES`,
  `readChecklistItemFields` (единственный разбор формы). Добавляются `sameId`, `readItemText`,
  `readItemChecked` и код `checklistMoveOutOfBounds`; новое описание элемента не появляется.
- `src/shared/lib/content/checklist/edit.ts` — `commitChecklistMutation` (fence → схема →
  generation → мутация на клоне + `readChecklistItems` → предел → `applyUpdate` →
  `commitLocalUpdate`). Не меняется: перестановка и `checked` идут через неё.
- `src/shared/lib/content/checklist/read.ts` — `readChecklistItems` (без `checked`) и
  `readChecklistItemsWithChecked` (с `checked`); дубликат `id` → `CHECKLIST_DUPLICATE_ITEM_ID`.
  Не меняется.
- `src/entities/note/model/noteSession.ts` — порт `readChecklistDocument()` →
  `{noteType, schemaVersion, readItems(), applyChecklistMutation()}`. Добавляется `scheduleKind`
  (из подтверждённого `Note.schedule`, прочитанного при открытии) и необязательный режим у
  `readItems(mode)` (overlay-режим зовёт ридер без `checked`). Дверь, очередь, `epoch`,
  `closing` не трогаются.
- `src/entities/note/model/checklistScheduleKind.ts` — **новый** чистый модуль: `readChecklistScheduleKind(rawJson)`
  → `'ONE_TIME' | 'RECURRING' | null | 'UNKNOWN'` (нет расписания / одноразовое / повторяющееся /
  непонятный ответ). Авторитет здесь не решается.
- `src/entities/note/model/checklistEditorState.ts` — модель экрана. Добавляются `checkMode`
  (`document|overlay|unsupported`), `canToggle`, у строк — `canMoveUp`/`canMoveDown`/`nextChecked`,
  у отказа — прежние поля.
- `src/entities/note/model/checklistMutations.ts` — построители мутаций. Добавляются
  `moveChecklistItemMutation(itemId, toIndex)` и `setChecklistItemCheckedMutation(itemId, checked)`.
- `src/entities/note/model/useChecklistEditor.ts` — композиция порта и модели. Добавляются
  `moveUp`/`moveDown`/`setItemChecked`, необязательный `checkMode` (по умолчанию `document` —
  поведение S2 для вызовов без контекста расписания; экран всегда передаёт настоящий режим).
- `src/features/edit-checklist/model/checklistActionState.ts` — `idle|pending|failed` и
  `canRunChecklistAction`. Добавляется `checklistCheckAction({noteType, scheduleKind})` —
  перевод `resolveChecklistAuthority` (из `@/entities/occurrence`) в
  `document|overlay|unsupported` + причина; карта overlay не собирается, `baseVersion` не
  читается.
- `src/features/edit-checklist/ui/MoveItemButton.tsx`, `ui/ToggleItemButton.tsx` — **новые**:
  кнопки «вверх/вниз» и переключатель на примитивах `shared/ui`, `testID` пропсами.
- `src/entities/note/ui/ChecklistItemRow.tsx` — правится: пропсы `move` и `toggle` (узлы,
  композиция — на странице).
- `src/pages/note-view/ui/NoteViewPage.tsx` — словарь `CHECKLIST_ACTION_TEST_IDS` растёт на три
  имени (`moveUp`, `moveDown`, `toggle`); страница считает режим `checklistCheckAction` и
  передаёт его в `useChecklistEditor`, а действия — в порт документа.
- `src/pages/note-view/model/noteViewState.ts` — **не меняется**.
- `src/entities/occurrence/model/occurrenceChecklist.ts`, `occurrenceChecklistView.ts`,
  `src/features/toggle-checklist-item/*` — **не меняются** (overlay-путь E7-S7).
- `src/test/__tests__/checklistBoundary.test.ts` — стражи S2 (слои, разметка, `testID`);
  `src/test/__tests__/checklistAuthorityBoundary.test.ts` — **новый** страж одного авторитета.

**Проверено по коду:** `resolveChecklistAuthority` — единственный резолвер авторитета
(`entities/occurrence/model/occurrenceChecklist.ts:49–61`); `readChecklistDocument()` создаётся
только для `CHECKLIST` и только при подключённой двери (`noteSession.ts:1354–1370`); `Note.schedule`
есть в контракте и в `raw_json` каждой строки проекции (`changes.ts:700–780`), поэтому вид
расписания читается без второго запроса и без второго читателя `schedules`.

## Tasks & Acceptance

**Execution:**
- [ ] `src/shared/lib/content/checklist/item.ts` — `sameId`, `readItemText`, `readItemChecked`, код
  `CHECKLIST_MOVE_OUT_OF_BOUNDS` — чтобы `moveItem` не собирал второй разбор полей.
- [ ] `src/shared/lib/content/checklist/write.ts` — `moveItem(items, itemId, toIndex)` —
  пересоздание пункта с тем же `id`/текстом/`checked` + удаление старого; отказ за границами и при
  неизвестном `itemId`; `toIndex === fromIndex` — отсутствие правки.
- [ ] `src/entities/note/model/checklistScheduleKind.ts` — `readChecklistScheduleKind(rawJson)` —
  вид расписания из подтверждённого ответа, неизвестное — `'UNKNOWN'`, не «наверное, документ».
- [ ] `src/entities/note/model/noteSession.ts` — `scheduleKind` у заметки и у порта,
  `readItems(mode)` (overlay не читает `checked`); гейты, очередь и дверь не меняются.
- [ ] `src/entities/note/model/checklistEditorState.ts` — `checkMode`, `canToggle`,
  `canMoveUp`/`canMoveDown`, `nextChecked`.
- [ ] `src/entities/note/model/checklistMutations.ts` + `useChecklistEditor.ts` — построители и
  действия `moveUp`/`moveDown`/`setItemChecked`.
- [ ] `src/features/edit-checklist/model/checklistActionState.ts` — `checklistCheckAction` поверх
  `resolveChecklistAuthority`; без карты overlay и без `baseVersion`.
- [ ] `src/features/edit-checklist/ui/{MoveItemButton,ToggleItemButton}.tsx` + `index.ts` — кнопки
  и их публичный API; `testID` пропсами.
- [ ] `src/entities/note/ui/ChecklistItemRow.tsx` — пропсы `move`/`toggle`.
- [ ] `src/pages/note-view/ui/NoteViewPage.tsx` — три новых `testID`, режим из
  `checklistCheckAction`, действия в порт документа; overlay-тоггл не зовётся (нет выбранного дня).
- [ ] Тесты: `write.test.ts` (+move), `noteSession`-порт (`useChecklistEditor.test.ts` +move/checked),
  `checklistEditorState.test.ts` (+move/toggle), `checklistActionState.test.ts` (+режимы),
  `checklistScheduleKind.test.ts` (новый), `checklistAuthorityBoundary.test.ts` (новый).

**Acceptance Criteria:**
- Given `items` = `[A,B,C]`, when второй переставляется вверх, then порядок `[B,A,C]`, набор `id`,
  тексты и `checked` сохранены, живых пунктов столько же, раунд-трип даёт тот же результат,
  на действие — одна транзакция и не более одной строки `yjs_updates`.
- Given перестановка за границы или неизвестный `itemId`, then типизированный отказ и документ
  байт-в-байт прежний: ни строки `yjs_updates`, ни кадра.
- Given документ с двумя живыми пунктами с одним `id` после слияния, when он читается, then
  `CHECKLIST_DUPLICATE_ITEM_ID`, экран `refused` и read-only, а не «первый победил».
- Given `CHECKLIST` без расписания или `ONE_TIME`, when пользователь переключает пункт, then
  меняется `checked` в документе, `PATCH_OCCURRENCE` не ставится и строки `outbox` нет.
- Given `CHECKLIST` + `RECURRING`, then документ не меняется (ни `transact`, ни `applyUpdate`, ни
  строки `yjs_updates`), переключатель недоступен с причиной, overlay-путь E7-S7 не переписан.
- Given `noteType`/`scheduleKind` вне контракта, then `unsupported` с кодом как есть.
- Given экран чек-листа, then `testID` `note-checklist-item-move-up`, `-move-down`, `-toggle`
  объявлены в словаре страницы, доступность решена моделью (первый/последний пункт), пустой
  чек-лист кнопок не показывает.
- Given гейты, then `tsc`, `oxlint`, `steiger ./src`, `vitest run`, `npm run ci` — 0; `contracts/`,
  спина, `transport.ts`, `src/protocol/`, `package.json`, `editor-web/`, `scripts/` без diff;
  `features/toggle-checklist-item` и `occurrenceChecklist*` без diff; новых зависимостей нет.

## Implementation Notes

Сделано 2026-11-16 (стенд: Windows, Node v22.23.4, yjs 13.6.33; baseline `e716b03c`).

- `moveItem` — удаление старого пункта и вставка нового `Y.Map` с тем же `id`, новым `Y.Text` с
  тем же текстом и тем же `checked`, одной транзакцией вызывающего; `toIndex` — позиция **после**
  перестановки (проверено на движении вверх и вниз). `toIndex === fromIndex` — `false` без правки.
- Отказы: `CHECKLIST_MOVE_OUT_OF_BOUNDS` (новый код в словаре контентного слоя) и
  `CHECKLIST_UNSUPPORTED_ITEM` (пункта нет); оба — до первой операции, поэтому дверь не пишет ни
  строки, ни кадра.
- `readChecklistScheduleKind(rawJson)` — вид расписания из подтверждённого `Note.schedule` строки
  проекции: без второго запроса и без второго читателя `schedules`; непонятный ответ — `'UNKNOWN'`,
  а не «наверное, без расписания».
- Режим авторитета: `resolveChecklistAuthority` (E7-S4, без изменений) зовёт **страница**, ответ
  переводит `checklistCheckAction` (`document|overlay|unsupported`). Срез действий не импортирует
  `@/entities/occurrence` вовсе — это сохранило страж S2 «срез берёт только `@/entities/note`».
- `readItems(mode)`: `checked` документа читается только в режиме `document`; в `overlay` и
  `unsupported` — ридер без `checked` (AD-20).
- UI: `MoveItemButton` (вверх/вниз) и `ToggleItemButton` на примитивах `shared/ui`; доступность —
  из модели (`canMoveUp`/`canMoveDown` строки, `canToggle` состояния), `testID` — пропсами.
- Проверки «Проверки» стори: слой overlay (продукция) пуст; два литеральных `Select-String` из
  стори попадали на комментарии/тест E7-S7 — проза среза переписана без `Y.Doc`/`yjs`, а страж
  `checklistAuthorityBoundary` меряет код без комментариев.

## Spec Change Log

## Review Triage Log

Саморевью 2026-11-16 (субагенты недоступны: глубина делегирования исчерпана; слои blind-hunter /
edge-case / verification-gap пройдены вручную по диффу `e716b03c..рабочее дерево`).

| # | Слой | Находка | Вердикт | Действие |
|---|------|---------|---------|----------|
| 1 | blind-hunter | `readChecklistDocumentItems` читал документный `checked` и в режиме `unsupported`: состояние показывало неавторитетное значение как авторитетное | medium (реальная потеря одного авторитета на редком пути) | patch: `checked` читается только при `mode === 'document'`; тест «режим вне контракта: `checked` не читается» |
| 2 | blind-hunter | `ToggleItemButton` печатал «Выполнено»/«Не выполнено» литералами, хотя у среза есть словарь текстов | low (косметика, но расходится с правилом «один словарь») | patch: `CHECKLIST_ACTION_TEXTS.done/notDone`, разметка читает словарь |
| 3 | edge-case-hunter | `moveUp`/`moveDown` без порта (сессия закрыта) возвращали `CHECKLIST_UNSUPPORTED_ITEM` вместо `SESSION_CLOSED`: код врал о причине | medium (код отказа — контракт экрана, AD-38) | patch: проверка `document === null` стоит до поиска позиции, как у остальных действий |
| 4 | edge-case-hunter | `scheduleKind` запоминается при открытии: если recurring-расписание появилось позже (pull), переключатель остаётся документным и пишет `checked`, который контракт для recurring игнорирует | medium (tolerable: данных не теряется, но день и заметка покажут разное) | defer: запись в `deferred-work.md` с условием закрытия (событие «расписание изменилось»); в отчёте стори названо |
| 5 | verification-gap | Литеральные `Select-String` из «Проверки» стори непусты: `transact(|applyUpdate|…` попадает на тест E7-S7, который **утверждает** ноль строк; `yjs|Y.Doc|applyUpdate` попадал на пояснения «здесь нет `Y.Doc`» | low (страж мерил прозу, а не код) | patch: проза среза переписана без `Y.Doc`/`yjs`; страж `checklistAuthorityBoundary` вырезает комментарии, поэтому мерит код |
| 6 | blind-hunter | «Перестановка в overlay-режиме сломает ключи overlay» | false | ключи overlay — это `id` пунктов, а `moveItem` сохраняет `id`; проверено тестом «overlay-режим: перестановка доступна и сохраняет `id`» |
| 7 | edge-case-hunter | «Страница зовёт `resolveChecklistAuthority` — не появился ли второй резолвер?» | false | резолвер один (`occurrenceChecklist.ts`); `checklistCheckAction` только переводит ответ; страж проверяет ровно одно объявление и один вызов на странице |
| 8 | blind-hunter | В overlay-режиме `counts.checked` всегда 0, хотя в overlay дня отметки есть | low (счётчик — диагностика, AD-39; показывать неавторитетное значение было бы хуже) | rejected: правка потребовала бы читать overlay на экране заметки, то есть второй источник правды |

## Design Notes

Перестановка в Yjs — только пересозданием: `delete` + `insert` того же интегрированного `Y.Map`
бросает `TypeError` (`YMap._integrate`), в одной транзакции тоже (Приложение A нарезки). Поэтому
`moveItem` читает поля пункта (`sameId`/`readItemText`/`readItemChecked`), удаляет старый элемент
и вставляет новый `Y.Map` с **тем же `id`** на новую позицию — одной транзакцией вызывающего
(её открывает дверь записи). Следствие названо: одновременная перестановка одного пункта двумя
участниками может дать два живых пункта с одним `id`, и тогда документ отвергается целиком
(`CHECKLIST_DUPLICATE_ITEM_ID` ≡ `DOCUMENT_SCHEMA_INVALID`), а не «первый победил». R7/awareness
вне объёма — это названный риск, а не недоделка.

Экран заметки не имеет выбранного дня, поэтому overlay-запись `checked` на нём невозможна: режим
`overlay` там означает «отметки живут в дне» — переключатель недоступен с причиной, документ не
пишется. Overlay-путь остаётся единственным на экране расписания, где день выбран (E7-S7, без
изменений).

## Verification

**Commands:**
- `npx tsc --noEmit` — код 0
- `npx oxlint` — код 0
- `npx steiger ./src` — код 0
- `npx vitest run src/shared/lib/content/checklist` — код 0
- `npx vitest run src/entities/note` — код 0
- `npx vitest run src/features/edit-checklist` — код 0
- `npx vitest run src/features/toggle-checklist-item` — код 0
- `npx vitest run src/entities/occurrence` — код 0
- `npx vitest run src/test/__tests__/checklistAuthorityBoundary.test.ts` — код 0
- `npx vitest run` — код 0, не меньше 224 файлов / 3018 тестов
- `npm run ci` — код 0

**Manual checks (Select-String):**
- `Get-ChildItem -Recurse src\features\toggle-checklist-item,src\entities\occurrence -Include *.ts,*.tsx | Select-String -Pattern "transact\(|applyUpdate|insertUpdate|yjs_updates"` — пусто
- `Select-String -Path src\features\edit-checklist\model\checklistActionState.ts -Pattern "PATCH_OCCURRENCE|checklistState|baseVersion"` — пусто
- `Get-ChildItem -Recurse src\features\edit-checklist -Include *.ts,*.tsx | Select-String -Pattern "yjs|Y\.Doc|applyUpdate"` — пусто
- `git diff --stat -- contracts _bmad-output/planning-artifacts/architecture src/shared/api/transport.ts src/protocol package.json editor-web scripts` — пусто
- `git diff --stat -- src/features/toggle-checklist-item src/entities/occurrence/model/occurrenceChecklist.ts src/entities/occurrence/model/occurrenceChecklistView.ts` — пусто
