---
story: E9-S3
epic: E9
title: "Перестановка пунктов и `checked` с одним авторитетом"
status: ready
baseline_commit: 272052c09c40ab23ad8b92c0d6f45fe75fd31bb0
depends_on: [E9-S2]
ad: [AD-4, AD-14, AD-20, AD-30, AD-49, AD-50]
requirements: [FR2, FR4, FR9, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, NFR11, AR2, AR3, AR9, AR10, AR11, AR12]
---

# E9-S3 — Перестановка пунктов и `checked` с одним авторитетом

## Цель

Порядок пунктов меняется кнопками «вверх/вниз» без новых зависимостей; `id` при перестановке не
переиспользуются и не теряются; `checked` пишется ровно в один авторитет — в документ (нет расписания или
`ONE_TIME`) либо в overlay occurrence (`CHECKLIST` + `RECURRING`), — и режим выбирает **одна** чистая
функция, а не две ветки в разметке.

Три правила, которые здесь появляются и больше нигде не проверяются:

1. **Порядок — это порядок `Y.Array`, и переставить пункт в Yjs можно только пересозданием.** Проба на
   `yjs 13.6.33` (Приложение A нарезки): `delete` + `insert` того же интегрированного `Y.Map` **бросает**
   `TypeError` (`YMap._integrate`), в одной транзакции — тоже. Поэтому перестановка — это новый `Y.Map` с
   **тем же `id`**, **тем же текстом** (новый `Y.Text` с той же строкой) и **тем же `checked`**, вставленный
   на новую позицию, плюс удаление старого — одной транзакцией. Ограничение формата названо, а не спрятано.
2. **`checked` не пишется дважды.** Overlay-путь E7-S4/S7 (`toggleOccurrenceItem`, полная карта,
   `baseVersion` occurrence) — единственный для recurring; документ — единственный для остальных. Один пункт
   не может быть записан обоими путями.
3. **Неизвестный режим — `Unsupported`.** Значение `noteType`/`scheduleKind` вне контракта не превращается в
   «наверное, документ» (AD-38).

## User story

Как пользователь, я хочу переставить пункт выше или ниже и отметить выполненное — и чтобы отметка попала
туда, где ей место: в саму заметку, если список один, или в конкретный день, если заметка повторяется, —
чтобы вчерашние галочки не оказались в сегодняшнем списке.

## Acceptance Criteria

**AC1 — Перестановка: порядок меняется, набор `id` сохраняется.**
**Given** три пункта в порядке `[A, B, C]`,
**When** второй переставляется вверх,
**Then** порядок в `items` — `[B, A, C]`, набор `id` совпадает с прежним, живых пунктов столько же,
**And** текст и `checked` каждого пункта сохранены (после перестановки читаются те же значения),
**And** после `Y.encodeStateAsUpdate` → `Y.applyUpdate` в новый документ результат тот же (порядок, `id`,
тексты, `checked`),
**And** **Given** перестановка за границы (первый вверх, последний вниз), **Then** типизированный отказ без
изменения документа (ни строки `yjs_updates`, ни кадра),
**And** перестановка — **одна** транзакция и не более одной строки `yjs_updates`.

**AC2 — Перестановка сохраняет идентификаторы и не переиспользует их.**
**Given** пункт `B`, который переставляется,
**Then** его `id` после операции тот же (не новый ULID), и ни один другой пункт этого `id` не получает,
**And** **Given** документ, где после слияния два живых пункта имеют один `id`, **When** он читается,
**Then** типизированный отказ `CHECKLIST_DUPLICATE_ITEM_ID` (эквивалент `DOCUMENT_SCHEMA_INVALID`: контракт
требует «unique immutable checklist ULIDs») и экран показывает read-only «документ вне схемы», а не
«первый победил» и не молчаливый выбор одного из двух,
**And** в отчёте стори названо следствие: одновременная перестановка одного пункта двумя участниками может
дать дубликат `id`, и тогда документ отвергается целиком — R7/awareness вне объёма эпика.

**AC3 — `checked` в документе там, где документ авторитетен.**
**Given** заметку `CHECKLIST` без расписания или с `ONE_TIME`,
**When** пользователь переключает пункт,
**Then** меняется `checked` **в документе** (одна Yjs-транзакция через порт S2), `id` и `text` не меняются,
**And** overlay occurrence не читается и не показывается, `PATCH_OCCURRENCE` не ставится, в `outbox` не
появляется ни строки,
**And** **Given** `TEXT`-заметка (у неё нет пунктов), **Then** режим `unsupported` для переключателя
чек-листа — второй поверх существующего `toggleChecklistItemState` не появляется.

**AC4 — `checked` в overlay там, где авторитетен overlay, и документ не трогается.**
**Given** `CHECKLIST` + `RECURRING` с выбранным occurrence,
**When** пользователь переключает пункт,
**Then** вызывается **существующий** путь `toggleOccurrenceItem` (`features/toggle-checklist-item`): полная
карта `checklistState`, `baseVersion` occurrence (AD-49), без изменений в его коде,
**And** Yjs-документ **не** меняется: ни `doc.transact`, ни `applyUpdate`, ни новой строки `yjs_updates` в
этом пути (`Select-String` по срезу overlay не находит Yjs — см. «Проверку»),
**And** **Given** ключ, которого нет в документе, **Then** типизированный отказ без локальной мутации
(`OCCURRENCE_UNKNOWN_ITEM`, как в E7-S4/S7),
**And** режим выбирает одна чистая функция (`resolveChecklistAuthority` уже есть и **не переписывается**;
новая чистая функция `checklistCheckAction` только переводит её ответ в `document|overlay|unsupported`).

**AC5 — Экран: один переключатель, одно решение, словарь `testID`.**
**Given** экран чек-листа,
**Then** кнопки перестановки и переключатель вызывают чистые решения (`checklistEditorState`), а не решают
режим в JSX,
**And** разметка содержит `testID` `note-checklist-item-move-up`, `note-checklist-item-move-down`,
`note-checklist-item-toggle` (рядом с `testID` S2),
**And** **Given** первый пункт, **Then** «вверх» недоступно; **Given** последний, **Then** «вниз» недоступно
(состояние в модели, а не `disabled`-логика в разметке),
**And** пустой чек-лист не показывает переключателей и кнопок перестановки.

**AC6 — Без новых зависимостей и без ослабления слоёв.**
**Given** `package.json`,
**Then** новых зависимостей нет: ни drag-and-drop, ни gesture-библиотек, ни UI-китов, ни state-менеджеров;
перестановка — кнопки на существующих примитивах `shared/ui`,
**And** `features/edit-checklist` не импортирует `@/shared/lib/*` и не импортирует
`features/toggle-checklist-item` напрямую (композиция — на экране, AD-50),
**And** стражи `src/test/__tests__/checklistBoundary.test.ts` и
`src/test/__tests__/checklistAuthorityBoundary.test.ts` подтверждают: Yjs не встречается в overlay-пути,
`PATCH_OCCURRENCE` не встречается в документном пути, hex/`StyleSheet.create` — только в `shared/ui`.

**AC7 — Гейты и границы.**
**Given** полный прогон,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** `contracts/`, спина, `transport.ts`, `src/protocol/`, `package.json`, `editor-web/`, `scripts/` — без
diff; схема v7, миграций нет,
**And** `src/features/toggle-checklist-item/*`, `src/entities/occurrence/model/occurrenceChecklist.ts`,
`occurrenceChecklistView.ts` — без diff (E7-S7 не ломается),
**And** переписанные ожидания названы с причиной (ожидается не более одного: словарь `testID` экрана
вырос на три имени).

## Файлы/пути

- `src/shared/lib/content/checklist/write.ts` — **правится**: `moveItem(doc, itemId, toIndex)` —
  пересоздание пункта с тем же `id`/текстом/`checked` и удаление старого в одной транзакции; отказ за
  границами и при неизвестном `itemId`.
- `src/shared/lib/content/checklist/item.ts` — **правится**: помощники сравнения формы (`sameId`,
  `readItemText`, `readItemChecked`), чтобы `moveItem` не собирал второй разбор полей.
- `src/entities/note/model/checklistEditorState.ts` — **правится**: `moveUp`/`moveDown`, доступность
  действий (`canMoveUp`/`canMoveDown`), `checkAction` (режим и следующее значение).
- `src/features/edit-checklist/model/checklistActionState.ts` — **правится**: чистое решение
  `document|overlay|unsupported` (перевод ответа `resolveChecklistAuthority`) и следующий `checked`;
  срез действия **не** зовёт overlay-срез и не собирает карту `checklistState` — это делает существующий
  `features/toggle-checklist-item`, а композирует их страница (AD-50).
- `src/features/edit-checklist/ui/ChecklistItemRow` (в срезе S2) — **правится**: кнопки «вверх/вниз» и
  переключатель, `testID` из словаря.
- `src/pages/note-view/ui/NoteViewPage.tsx` — **правится**: по решению `checklistActionState` зовёт либо порт
  документа (документный режим), либо **существующее** действие `@/features/toggle-checklist-item`
  (overlay-режим); страница — единственное место композиции двух срезов действий.
- `src/entities/occurrence/model/occurrenceChecklist.ts` — **не меняется** (используется
  `resolveChecklistAuthority`, `resolveOccurrenceChecklist`, `nextChecklistState`, `unknownItemIds`).
- `src/features/toggle-checklist-item/*` — **не меняется** (overlay-путь вызывается как есть).
- Тесты: `src/shared/lib/content/checklist/__tests__/write.test.ts` (+move),
  `src/entities/note/model/__tests__/checklistEditorState.test.ts` (+move/checkAction),
  `src/features/edit-checklist/model/__tests__/checklistActionState.test.ts` (+режимы),
  `src/test/__tests__/checklistAuthorityBoundary.test.ts` (новый).

**Где именно сегодняшнее поведение отсутствует (проверено по коду):**

- `src/shared/lib/content/checklist/read.ts:11–12` — «переименования пунктов здесь нет: R6 вне объёма»;
  перестановки нет ни в одном файле `src` (единственный потребитель порядка — чтение).
- `src/features/toggle-checklist-item/model/toggleChecklistItemState.ts:151–160` — для `TEXT` и `ONE_TIME`
  режим `document` **запрещает** запись: «Правка документа — редактор и R6, не этот срез». Эта стори
  добавляет ровно эту запись — в документном режиме, через порт S2, не в overlay-срезе.
- `src/entities/occurrence/model/occurrenceChecklist.ts:49–61` — `resolveChecklistAuthority` есть и работает;
  его ответ сегодня используется только для чтения (`occurrenceChecklistView.ts:338–340`).
- `src/entities/note/ui` — строки с действиями нет; кнопок перестановки нет ни в одном срезе.
- `src/test/__tests__` — стража «overlay не пишет в Yjs» и «документ не ставит `PATCH_OCCURRENCE`» нет;
  `occurrenceBoundary` проверяет только overlay-срез.

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/shared/lib/content/checklist
npx vitest run src/entities/note
npx vitest run src/features/edit-checklist
npx vitest run src/features/toggle-checklist-item
npx vitest run src/entities/occurrence
npx vitest run src/test/__tests__/checklistAuthorityBoundary.test.ts
npx vitest run
npm run ci
```

Один авторитет `checked` (AC3, AC4):

```text
Get-ChildItem -Recurse src\features\toggle-checklist-item,src\entities\occurrence -Include *.ts,*.tsx | Select-String -Pattern "transact\(|applyUpdate|insertUpdate|yjs_updates"
Select-String -Path src\features\edit-checklist\model\checklistActionState.ts -Pattern "PATCH_OCCURRENCE|checklistState|baseVersion"
Get-ChildItem -Recurse src\features\edit-checklist -Include *.ts,*.tsx | Select-String -Pattern "yjs|Y\.Doc|applyUpdate"
```

Первая команда обязана быть **пустой** (overlay по-прежнему не касается Yjs); вторая — тоже пустой (решение
режима не собирает карту overlay: это делает E7-S7); третья — пустой (срез действий не работает с документом
напрямую, только через `@/entities/note`).

Перестановка и отсутствие новых зависимостей (AC1, AC6):

```text
Select-String -Path src\shared\lib\content\checklist\write.ts -Pattern "moveItem|delete\(|insert\("
Select-String -Path package.json -Pattern "drag|dnd|gesture|reanimated|zustand|jotai|redux"
git diff --stat -- package.json
```

Вторая команда обязана дать только уже существующие `react-native-reanimated`/`react-native-gesture-handler`
из закреплённого стека E1 (не новые пакеты); `git diff` по `package.json` — пуст.

Разметка (AC5):

```text
Select-String -Path src\pages\note-view\ui\NoteViewPage.tsx -Pattern "note-checklist-item-move-up|note-checklist-item-move-down|note-checklist-item-toggle"
Get-ChildItem -Recurse src\features\edit-checklist,src\entities\note\ui -Include *.tsx | Select-String -Pattern "heroui-native|#[0-9a-fA-F]{3,6}|StyleSheet.create"
```

Вторая — пустая.

E7-S7 не тронут:

```text
git diff --stat -- src/features/toggle-checklist-item src/entities/occurrence/model/occurrenceChecklist.ts src/entities/occurrence/model/occurrenceChecklistView.ts
```

Пусто.

## Вне объёма

Заголовок (S4), офлайн-переотправка и conformance (S5), сквозной сценарий (S6). Совместная безопасная
перестановка (R7): сегодня она даёт названный риск дубликата `id` и отказ документа целиком — это
осознанное поведение, а не недоделка. Drag-and-drop и жесты перестановки (новых зависимостей нет). Вложенные
пункты, массовые операции («отметить всё»), undo/redo. Правки `features/toggle-checklist-item`,
`occurrenceChecklist`, `contracts/`, спины, `transport.ts`, `src/protocol/`, `package.json`, миграции.

Долги, которые эта стори **не** закрывает и не прячет: R7/awareness, вариант B (удаление пункта при
перестановке не «подтверждается» — DS-строка остаётся `acked = 0`), Q2, долги E4, Q16-хвост,
поиск/вложения/E2EE/web, приёмка на устройстве, Node 22.23.4 против 24.x спины.

## Ссылки на AD

- **AD-4** — схема v1: `items` — `Y.Array`, порядок пунктов — это порядок массива; никакого «порядка в
  поле».
- **AD-14** — даты и `occurrence.id` — серверные: перестановка пунктов не создаёт и не меняет ни одной даты
  и ни одного `occ:v1:` идентификатора.
- **AD-20** — правило recurring checklist: `checked` в Yjs игнорируется при recurring; иначе авторитетен.
- **AD-49** — occurrence — отдельный агрегат: overlay пишется только `PATCH_OCCURRENCE` с `baseVersion`
  occurrence, документ — только Yjs-транзакцией.
- **AD-30** — порядок сессии не меняется: `checked`-в-документе и перестановка — локальные правки, не новые
  триггеры и не новые команды.
- **AD-50** — слои: решение — в `entities/note`/`features/edit-checklist`, вызов overlay-действия —
  с публичного API, страница не импортирует движки.

## Задачи (чеклист)

- [ ] `moveItem`: пересоздание пункта с тем же `id`/текстом/`checked` + удаление старого в одной транзакции;
      отказ за границами.
- [ ] `checklistEditorState`: `moveUp`/`moveDown`, `canMoveUp`/`canMoveDown`, `checkAction`
      (`document|overlay|unsupported`).
- [ ] `checklistActionState`: перевод `resolveChecklistAuthority` в решение действия; без сбора карты overlay.
- [ ] Разметка: `note-checklist-item-move-up`, `-move-down`, `-toggle`; первый/последний пункт — без действия.
- [ ] Тест «порядок изменился, набор `id` тот же, тексты и `checked` сохранены» (+раунд-трип).
- [ ] Тест «дубликат `id` после слияния — `CHECKLIST_DUPLICATE_ITEM_ID` и read-only».
- [ ] Тест «recurring: ни `yjs_updates`, ни `applyUpdate`; overlay — полная карта, `baseVersion` occurrence».
- [ ] Тест «`ONE_TIME`/без расписания: `checked` в документе, `PATCH_OCCURRENCE` не ставится».
- [ ] Страж `checklistAuthorityBoundary`: Yjs не встречается в overlay-пути, `PATCH_OCCURRENCE` — в
      документном.
- [ ] Гейты 0; `toggle-checklist-item`/`occurrenceChecklist` без diff; новых зависимостей нет. Коммит
      `feat(E9-S3): …` делает разработчик стори.

## Отчёт по сборке
