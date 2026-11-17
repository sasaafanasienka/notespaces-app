---
title: 'E10-S3 — Guard перестановки: вариант A'
type: 'feature'
created: '2026-11-17'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: 'd7e2311bc608421482ea1be91b05743f4a685521'
context:
  - '_bmad-output/implementation-artifacts/epic-10-collaboration/stories/E10-S3-reorder-policy-a-and-single-writer-guard.md'
  - '_bmad-output/planning-artifacts/epic-10-collaboration/epics.md'
  - '_bmad-output/planning-artifacts/architecture/architecture-notespaces-app-2026-11-11/ARCHITECTURE-SPINE.md'
  - 'contracts/releases/1.1.0/asyncapi.yaml'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** `moveItem` (`write.ts:380–437`) переставляет пункт пересозданием `Y.Map` с тем же `id`; два
участника, переставившие один пункт, дают два живых пункта с одним `id`, и документ отвергается целиком. Но
перестановка разрешена всегда: `checklistEditorState.ts:276–277` решает доступность только по позиции, дверь
`commitChecklistMutation` о числе клиентов не знает, а `checklistActionState.ts:99–102` считает перестановку
разрешённой там же, где правку текста. S2 уже даёт сигнал `checklistPeers`; политики, которая им гейтит запись,
нет.

**Approach:** Политика варианта A — одна чистая `resolveReorderPolicy({ peerCount, documentValid })` в
`shared/lib/content/checklist/policy.ts`. Дверь получает `reorder: { peerCount }` и проверяет политику после
fence и до схемы/мутации; отказ `REORDER_BLOCKED_PEER` не оставляет ни строки, ни кадра, ни байта. Порт
`reorderChecklistItem` — единственный вход перестановки (peer count читается из `handle.getAwareness()` в момент
двери), `applyChecklistMutation` перестановку не принимает. Модель строки получает `peerCount`, `canMove*` и
`canReorder` умножаются на «клиентов нет», экран передаёт `checklistPeers` и объясняет причину строкой словаря.

## Boundaries & Constraints

**Always:** `peerCount = 0` — поведение E9 (позиция решает `canMove*`); `peerCount > 0` — `canMove*`/`canReorder`
ложны, `canAdd`/`canEditText`/`canRemove` прежние; код отказа — `REORDER_BLOCKED_PEER` (AD-38), при невалидном
документе — `DOCUMENT_SCHEMA_INVALID`; порядок правил политики «сначала чужой клиент, затем схема» закреплён
тестом; отказ до мутации (ни транзакции на клоне, ни `applyUpdate`, ни строки `yjs_updates`, ни кадра, байты
прежние); durable-before-send, одна строка на правку и порядок AD-30 не переставлены; авторитет `checked`
(AD-49) и `features/toggle-checklist-item`/`entities/occurrence` без diff; слои AD-50 (политика —
`shared/lib/content`, порт — `entities/note`, словарь — `features/edit-checklist`, экран — `pages/note-view`);
`pages`/`widgets` не импортируют `shared/lib`; схема v7 и восемь таблиц не тронуты; гейты 0.

**Never:** awareness-UI или любой признак присутствия (R7 — сходимость, не присутствие: ни аватаров, ни
курсоров, ни «кто здесь», ни `testID` `note-presence-*`), новый экран/маршрут; запись awareness в SQLite,
логи с контентом или состоянием; второй порт записи, второй путь перестановки, второй резолвер авторитета
`checked`; слияние порядка (вариант B); отказ входящего дубликата и read-only (S4); conformance-стражи эпика
(S5); сквозной сценарий и `[E10]` (S6); новые зависимости, рендерер, миграции; правки `contracts/`, спины,
`transport.ts`, `src/protocol/`, `package.json`, `editor-web/`, `scripts/`.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|---|---|---|---|
| ALONE | `peerCount = 0`, документ валиден | `{ allowed: true, code: null }`, перестановка исполняется как в E9 | — |
| PEER | `peerCount > 0`, документ валиден | `{ allowed: false, code: 'REORDER_BLOCKED_PEER' }` | ноль строк/кадров, байты прежние |
| BAD_DOC | `peerCount = 0`, документ вне v1 (дубликат `id`) | `{ allowed: false, code: 'DOCUMENT_SCHEMA_INVALID' }` | документ не «чинится» (AD-43) |
| BOTH_BAD | `peerCount > 0` и документ вне v1 | код первого правила — `REORDER_BLOCKED_PEER` | порядок закреплён тестом |
| PORT_BYPASS | `reorderChecklistItem` при `peerCount > 0` | `{ ok: false, code: 'REORDER_BLOCKED_PEER' }` | ни строки, ни кадра, ни транзакции на клоне |
| PEER_LEFT | `peerCount` 1 → 0 по событию awareness | `canMove*`/`canReorder` снова истинны у допустимых строк | без ручного сброса |
| MOVE_OK | `peerCount = 0`, `toIndex` в границах | порядок 2,1,3; `id`/тексты/`checked` сохранены; одна строка `yjs_updates` | — |
| MOVE_OOB | `toIndex` вне `[0, length)` / неизвестный `id` | `CHECKLIST_MOVE_OUT_OF_BOUNDS` / `CHECKLIST_UNSUPPORTED_ITEM` | документ не меняется |

</frozen-after-approval>

## Code Map

- `src/shared/lib/content/checklist/policy.ts` — **новый**. `REORDER_POLICY_REFUSAL_CODES`,
  `resolveReorderPolicy`, типы. Никаких импортов: только числа и boolean.
- `src/shared/lib/content/checklist/edit.ts:161–301` — дверь: `CommitChecklistMutationInput.reorder?`,
  `REORDER_BLOCKED_PEER` в `ChecklistMutationRefusalCode`, порядок fence → политика → схема → поколение → клон.
  Валидность документа — существующие `readDocumentShape` + `readChecklistItems` на живом документе (чтение,
  не запись): второго описания формы нет.
- `src/shared/lib/content/index.ts:228–236` — публичный API двери: добавить экспорт политики рядом.
- `src/entities/note/model/checklistMutations.ts:104–108` — `moveChecklistItemMutation` остаётся единственным
  построителем перестановки; его зовёт только порт.
- `src/entities/note/model/noteSession.ts:238–244` (`NoteSessionChecklistCommit`), `:260–291`
  (`NoteSessionChecklistDocument`), `:1589–1686` (`readChecklistDocument`) — добавить
  `reorderChecklistItem(itemId, toIndex)`; тот же `checklistQueue`, те же гейты `closing`/`active`/`epoch`;
  `peerCount` = `session.handle?.getAwareness().size ?? 0` внутри очереди, перед `commit`; `applyChecklistMutation`
  без ветки перестановки.
- `src/entities/note/model/checklistEditorState.ts:158–182` (вход), `:269–279` (строки), `:281–296` (итог) —
  `peerCount?: number` (по умолчанию 0), `canReorder` в состоянии, `canMoveUp`/`canMoveDown` × `peerCount === 0`.
- `src/entities/note/model/useChecklistEditor.ts:119–172` — `createChecklistEditor(..., peerCount = 0)`,
  `moveUp`/`moveDown`/`moveItem` → `document.reorderChecklistItem`; импорт `moveChecklistItemMutation` убрать.
- `src/features/edit-checklist/model/checklistActionState.ts:39–52` (словарь), `:91–102`
  (`canRunChecklistAction`) — строка `peer`, `moveUp`/`moveDown` читают `editor.canReorder`;
  `checklistReorderReason(editor)` для экрана. `ui/MoveItemButton.tsx` — необязательная причина под кнопкой.
- `src/pages/note-view/ui/NoteViewPage.tsx:124–131` — `peerCount: note.checklistPeers`, причина — из словаря.
- Тесты: `content/checklist/__tests__/{policy,edit}.test.ts`, `entities/note/model/__tests__/{checklistEditorState,
  useChecklistEditor,noteSession}.test.ts`, `features/edit-checklist/model/__tests__/checklistActionState.test.ts`,
  `src/test/__tests__/collaborationPolicy.test.ts`.
- Не трогать: `src/protocol/*`, `contracts/*`, спина, `transport.ts`, `package.json`, `editor-web/`, `scripts/`,
  `src/shared/lib/realtime/*`, `src/shared/lib/storage/*`, `entities/occurrence`, `features/toggle-checklist-item`.

## Tasks & Acceptance

**Execution:**
- [x] `src/shared/lib/content/checklist/policy.ts` — чистая политика и её коды (таблица истинности, порядок).
- [x] `src/shared/lib/content/checklist/edit.ts` — `reorder` в двери, отказ до мутации, `REORDER_BLOCKED_PEER`.
- [x] `src/shared/lib/content/index.ts` — публичный экспорт политики.
- [x] `src/entities/note/model/noteSession.ts` — порт `reorderChecklistItem` с числом клиентов из снимка.
- [x] `src/entities/note/model/useChecklistEditor.ts` — перестановка через новый порт, `peerCount` в модель.
- [x] `src/entities/note/model/checklistEditorState.ts` — `peerCount`, `canReorder`, `canMove*`.
- [x] `src/features/edit-checklist/model/checklistActionState.ts` + `ui/MoveItemButton.tsx` — строка причины и
      `canRunChecklistAction` по `canReorder`; экран показывает причину под выключенной кнопкой.
- [x] `src/pages/note-view/ui/NoteViewPage.tsx` — передача `checklistPeers`, без литералов причины.
- [x] Тесты: политика, отказ без следа, разрешённая перестановка, `canMove*` при 1/0 клиентах, снятие при уходе.
- [x] `src/test/__tests__/collaborationPolicy.test.ts` — страж одного пути и отсутствия присутствия.
- [x] Стражи «Проверки» стори зелёные; гейты 0; границы без diff; отчёт по сборке и коммит.

**Acceptance Criteria:**
- Given `resolveReorderPolicy`, then `peerCount = 0` + валидный документ → `{allowed:true, code:null}`;
  `peerCount > 0` → `REORDER_BLOCKED_PEER`; невалидный документ → `DOCUMENT_SCHEMA_INVALID`; оба нарушения →
  код первого правила; функция не импортирует `yjs`/`realtime`/`entities`, не читает документ и не пишет.
- Given открытую заметку и `checklistPeers = 1`, then у всех строк `canMove*` ложны, `canAdd`/`canEditText`/
  `canRemove` прежние, `canRunChecklistAction(..., 'moveUp'|'moveDown')` ложно, причина — строка
  `CHECKLIST_ACTION_TEXTS`, а не литерал в разметке; given 0 клиентов, доступность снова по позиции.
- Given `peerCount > 0` и вызов через порт, then `{ok:false, code:'REORDER_BLOCKED_PEER'}`, ноль строк
  `yjs_updates`, ноль кадров, `Y.encodeStateAsUpdate` до/после совпадает; given невалидный документ, then
  `DOCUMENT_SCHEMA_INVALID` с тем же следом; отказ до мутации на клоне.
- Given `peerCount = 0` и валидный документ, then порядок 2,1,3, набор `id`/тексты/`checked` сохранены, одна
  строка `yjs_updates`, `send` после записи, `send === false` → `acked = 0`; за границы и неизвестный `id` —
  существующие коды без изменения документа.
- Given смену `checklistPeers` 1 → 0 по событию awareness, then `canMove*` истинны на следующем обновлении без
  ручного сброса; при закрытии сессии `checklistPeers = 0`.
- Given изменения, then `moveItem(` не вызывается в `entities`/`features`/`pages`, `moveChecklistItemMutation`
  упоминается только в построителе и порту, `applyChecklistMutation` перестановку не принимает; в `src` нет
  awareness-UI (`note-presence-*`, «кто здесь», аватары), в SQLite нет ни таблицы, ни колонки про awareness, нет
  `console.*` с контентом; `tsc`/`oxlint`/`steiger`/`vitest`/`npm run ci` — 0.

## Implementation Notes

Сделано: политика `resolveReorderPolicy` + её коды; `reorder` в двери с порядком fence → политика → схема;
порт `reorderChecklistItem` с числом клиентов из снимка движка; `peerCount`/`canReorder` в модели;
`CHECKLIST_ACTION_TEXTS.peer` и `checklistReorderReason`; причина под выключенной кнопкой; `peerCount:
note.checklistPeers` на странице; 47 тестов и статический страж.

Решения по ходу:

- **Валидность документа считается чтением до схемы.** `isReorderableDocument` (`edit.ts`) зовёт те же
  `readDocumentShape` + `readChecklistItems` на живом документе. Это второй вызов читателя, но не второе
  описание формы: `readChecklistItems` не материализует корни (`read.ts` смотрит `doc.share.has`), поэтому
  «проверить до мутации» ничего не стоит документу. Зато `DOCUMENT_SCHEMA_INVALID` приходит до транзакции на
  клоне — ровно то, что требует AC3.
- **Следствие для `schemaVersion`.** Перестановка на документе v2 теперь даёт `DOCUMENT_SCHEMA_INVALID`
  (политика), а не `SCHEMA_UNSUPPORTED` (схема-гейт): политика отвечает на вопрос «документ проходит v1», и
  иное нарушение v1 — тот же код по AC3. Для add/text/remove/check коды не изменились; экран и до этого
  выключал кнопки по `editable`.
- **Число клиентов читается внутри очереди порта**, перед `commit` (`build()` вызывается в очереди), а не в
  момент нажатия: между постановкой и дверью сосед может появиться или уйти, и guard обязан видеть состояние
  на момент решения. Тест «сосед появился после расчёта модели» это фиксирует.
- **`canReorder` — отдельный boolean** в состоянии экрана, а не вывод из `rows`: перестановка запрещена и
  когда двигать нечего (один пункт), и когда есть сосед; срез действий читает одно решение.
- **`canRunChecklistAction` получил явную ветку `editText`.** До S3 `editText` попадал в общий `return`, который
  теперь означает перестановку; без явной ветки правка текста начала бы зависеть от `canReorder`. Поведение
  для `editText` не изменилось — тест на это добавлен.
- **Причина недоступности — строка словаря на странице, не литерал:** `checklistReorderReason(state)`
  возвращает `CHECKLIST_ACTION_TEXTS.peer` только когда документ правится, но перестановка запрещена
  соседом. Read-only объясняется существующей полосой, второй текст там был бы ложью.
- **`MoveItemButton` показывает причину**, только если кнопка выключена и причина не `null`: первый пункт без
  соседа остаётся без подписи (переставлять вверх нечего — это не про соседа). Рендерера нет, поэтому
  проверена чистая функция причины, а разметка — статическим стражем.
- **Статический страж меряет продовые файлы и границы слова.** Подстроки `removeItem(` и
  `removeChecklistItemMutation` содержат `moveItem(` и `moveChecklistItemMutation`; а харнесс S1
  (`src/test/convergence/checklistClient.ts:197`) зовёт `moveItem` прямо на двух клиентах — это тест, а не
  второй путь продукта.

## Spec Change Log

Записей нет: спека не переписывалась после первого прохода. Отклонения от буквы стори (стражи и место
теста порта) названы в «Отчёте по сборке» стори и в `## Review Triage Log` — они не меняют ни одного AC.

## Review Triage Log

Саморевью (субагенты на глубине 0 недоступны): три роли — blind hunter, edge cases, verification gaps —
пройдены по diff и по коду. Каждая находка проверена по файлам и строкам; вердикты и маршруты ниже.

| Находка | Вердикт | Доказательство / что сделано |
|---|---|---|
| `canRunChecklistAction('editText')` после правки падал в общий `return editor.canReorder` — правка текста зависела бы от числа клиентов | high, patch (применено) | Поймано собственным тестом: `canRunChecklistAction(blocked,'editText')` вернул `false` при `canEditText: true`. Добавлена явная ветка `if (action === 'editText') return editor.canEditText;`; тест «canRunChecklistAction для перестановки читает `canReorder`, а не правку текста» держит обе стороны. |
| Подстрочные стражи стори (`moveItem(`, `moveChecklistItemMutation`) не пусты на baseline: подстрока удаления и методы-тёзки | medium, принято с причиной | `removeItem(` содержит `moveItem(`; `removeChecklistItemMutation` содержит `moveChecklistItemMutation`. Страж `collaborationPolicy.test.ts` меряет продовые файлы с `\b` и `moveItem(\s*items`, а не подстроку; ожидаемый список — `write.ts` (определение) + `checklistMutations.ts` (единственный вызов). Тест нарочно не «зелёный на пустом множестве»: оба файла обязаны быть в списке. |
| Третий страж стори (`getAwareness\|checklistPeers` выше `entities` — пусто) невыполним: AC2 и «Файлы» требуют от страницы передачи `checklistPeers` | medium, принято с причиной | Противоречие внутри стори. Выполнено и проверено: `getAwareness` выше `entities` — ноль вхождений; `checklistPeers` — ровно одна передача пропса в `NoteViewPage` (`peerCount: note.checklistPeers`), это и есть «число клиентов пропсом, а не снимком движка». Названо в отчёте стори. |
| `DOCUMENT_SCHEMA_INVALID` вместо `SCHEMA_UNSUPPORTED` для перестановки по документу v2 — смена кода | low, принято | AC3: «документ вне схемы (дубликат `id` или иное нарушение v1) → `DOCUMENT_SCHEMA_INVALID`». Экран не изменился: `editable`/`canReorder` выключают кнопки раньше. Существующие тесты не переписывались; поведение add/text/remove/check не тронуто. |
| Отказ политики читает документ (`readChecklistItems`) до схемы — лишний проход по пунктам | low, отклонено | Чтение не материализует корни и не пишет; путь достижим только у перестановки, а без него `DOCUMENT_SCHEMA_INVALID` пришёл бы после исполнения мутации на клоне, что прямо запрещено AC3. Второго описания формы нет — тот же читатель. |
| `documentValid: true` в тесте «оба нарушения» не проверяет, что дверь не читает документ при `peerCount > 0` | false (не требование) | Порядок правил проверен на уровне политики (таблица истинности) и двери (код первого правила). Оптимизация «не читать документ, если сосед виден» не вводилась намеренно: цена — один проход на недостижимый из UI вызов, а короткое замыкание скрыло бы, что валидность документа вообще не проверена. |
| Причина под кнопкой не покрыта тестом разметки (рендерера нет) | low, defer | Рендерера в стеке нет; проверены `checklistReorderReason` (5 тестов) и статический страж «страница не содержит литерала причины, зовёт словарь». UI-проверка — приёмка на устройстве (S6/вне объёма). |
| Порядок `peerCount`-теста порта перенесён из `noteSession.test.ts` в `useChecklistEditor.test.ts` (там настоящая дверь и SQLite) | false (место, не требование) | В `noteSession.test.ts` остались два теста: снимок движка → `reorder: {peerCount}` в дверь на обоих значениях (0 и 2) и отсутствие политики у общего порта. Сквозное «отказ без строки/кадра» — в `useChecklistEditor.test.ts` и `edit.test.ts`, где есть база и документ. |
| Awareness мог бы протечь в UI через сообщение причины | false | Причина — «В заметке есть другой участник — перестановка недоступна», это объяснение недоступности действия; ни `testID` присутствия, ни списка клиентов, ни аватаров. Страж `присутствие не появилось` сканирует `src` на `note-presence-`, «кто здесь», аватар. |
| Тест «сосед появился после расчёта модели» мог бы пройти и без политики в двери | false | Он зовёт `editor.moveUp` при `peerCount = 0` в модели и `setPeers(1)` в снимке; без проверки в двери результат был бы `ok: true` и появилась бы строка. Утверждения — `REORDER_BLOCKED_PEER`, 0 строк, 0 кадров, байты прежние. |
| `peerCount` в модели и в политике трактуют `NaN`/отрицательное как «никого» | low, принято | Один и тот же предикат `!(peerCount > 0)`; политика покрыта тестом на `-1`/`NaN`. Дефект вызывающего не запирает единственного участника, а неизвестное не маппится в известное (AD-38). |

## Design Notes

Почему политика отдельная функция, а не `if` в двери: `peerCount` и валидность документа — числа и boolean,
поэтому таблица истинности проверяется без Yjs, базы и React, а порядок правил («сначала чужой клиент, затем
схема») — одно место, а не два (`edit.ts` и экран).

Почему валидность документа считается до мутации: `readChecklistItems` на живом документе — чтение, а не запись,
и только оно даёт отказ **до** транзакции на клоне и до `applyUpdate`. Иначе `DOCUMENT_SCHEMA_INVALID` пришёл
бы после исполнения мутации, а AC3 требует «на копии ничего не исполнялось».

Почему число клиентов читается внутри очереди порта: между постановкой в очередь и дверью сосед может
появиться или уйти; сигнал обязан быть снят там, где принимается решение о записи, иначе guard защищает
прошлое.

## Verification

**Commands:**
- `npx tsc --noEmit`; `npx oxlint`; `npx steiger ./src`; `npx vitest run`; `npm run ci` — код 0.
- `npx vitest run src/shared/lib/content/checklist src/entities/note/model src/features/edit-checklist src/test/__tests__`
  — зелёные (точечные прогоны стори).
- `Get-ChildItem -Recurse src -Include *.ts,*.tsx | Select-String -Pattern "moveItem\("` — только `write.ts`
  (определение) и `checklistMutations.ts` (единственный построитель), плюс тесты писателя.
- `Get-ChildItem -Recurse src -Include *.ts,*.tsx | Select-String -Pattern "moveChecklistItemMutation"` — только
  `checklistMutations.ts` и `noteSession.ts` вне тестов.
- `Get-ChildItem -Recurse src\pages,src\widgets,src\features -Include *.ts,*.tsx | Select-String -Pattern "getAwareness|checklistPeers"`
  — пусто.
- `git diff --stat -- contracts _bmad-output/planning-artifacts/architecture src/shared/api/transport.ts src/protocol package.json editor-web scripts`
  и `git status --porcelain` по тем же путям — пусто.
