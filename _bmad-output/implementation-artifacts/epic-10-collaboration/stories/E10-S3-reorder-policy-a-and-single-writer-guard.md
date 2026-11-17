---
story: E10-S3
epic: E10
title: "Guard перестановки: вариант A"
status: done
baseline_commit: 51057b2d7d3a289127385bbdf37b8a1ffdc05b27
depends_on: [E10-S2]
ad: [AD-4, AD-20, AD-38, AD-43, AD-49, AD-50]
requirements: [FR3, FR5, FR8, FR9, FR10, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, NFR11, AR2, AR3, AR5, AR6, AR8, AR9, AR10, AR11, AR12]
---

# E10-S3 — Guard перестановки: вариант A

## Цель

Сделать перестановку пункта безопасной операцией с **названной** политикой — вариантом A: перестановка
разрешена, только когда сессия не видит других клиентов (`getAwareness()` пуст) **и** документ после операции
валиден. При втором клиенте действие недоступно в модели строки и **объяснено** словарём; попытка в обход
модели получает типизированный отказ `REORDER_BLOCKED_PEER` без строки `yjs_updates`, без кадра и без
изменения документа.

Почему это нужно именно здесь. `moveItem` (`write.ts:380–437`) переставляет пункт единственным исполнимым
способом — удалением и вставкой нового `Y.Map` с тем же `id`; комментарий `:362–366` уже называет следствие:
два участника, переставившие один пункт, дают два живых пункта с одним `id`, и документ отвергается целиком.
До этой стори перестановка разрешена всегда (проверяется только схема и предел), а `checklistEditorState`
(`:276–277`) делает `canMoveUp`/`canMoveDown` только по позиции. То есть политика «одного писателя» —
работа E10, а не E9.

Три правила, которые здесь появляются:

1. **Политика — одна чистая функция.** `resolveReorderPolicy({ peerCount, documentValid })` отвечает
   `{ allowed, code }` и не импортирует ни `yjs`, ни `realtime`: её можно проверить таблицей истинности.
2. **Отказ — в двери, а не в разметке.** `commitChecklistMutation` с `reorder: { peerCount }` проверяет
   политику **до** мутации; при `peerCount > 0` возвращается `{ ok: false, code: 'REORDER_BLOCKED_PEER' }`
   без строки, кадра и изменения документа. Кнопка, которая «всё равно нажмётся», не создаёт тихой ошибки.
3. **Один путь перестановки.** `moveItem` вызывается только из двери записи; `moveChecklistItemMutation` —
   только из порта `reorderChecklistItem`; общий порт `applyChecklistMutation` перестановку не принимает
   (её нельзя передать туда «как обычную мутацию» и обойти политику).

## User story

Как участник совместной работы, я хочу, чтобы перестановка пункта была доступна только тогда, когда я
единственный, кто сейчас правит заметку, и чтобы при втором участнике кнопка была недоступна с понятным
объяснением, — чтобы моё действие не создало документ, который никто не сможет открыть.

## Acceptance Criteria

**AC1 — Политика варианта A как чистая функция.**
**Given** `resolveReorderPolicy`,
**When** `peerCount = 0` и `documentValid = true`, **Then** `{ allowed: true, code: null }`;
**When** `peerCount > 0` и `documentValid = true`, **Then** `{ allowed: false, code: 'REORDER_BLOCKED_PEER' }`;
**When** `peerCount = 0` и `documentValid = false`, **Then** `{ allowed: false, code:
'DOCUMENT_SCHEMA_INVALID' }`; **When** оба условия нарушены, **Then** код называет **первое** нарушенное
правило (сначала «есть другой клиент», затем «документ вне схемы»), и порядок закреплён тестом,
**And** функция не импортирует `yjs`, `realtime`, `entities` и не читает документ: только числа и boolean,
**And** при `allowed: true` политика не делает никакой записи и не бросает.

**AC2 — При втором клиенте действие недоступно и объяснено.**
**Given** открытую заметку и одного чужого клиента в awareness (`checklistPeers = 1`),
**When** экран считает состояние,
**Then** у **всех** строк `canMoveUp === false` и `canMoveDown === false`, а `canAdd`/`canEditText`/
`canRemove` остаются прежними (совместная правка не выключает остальные действия),
**And** причина — одна строка из существующего словаря `CHECKLIST_ACTION_TEXTS` (`features/edit-checklist`),
а не литерал в разметке; `canRunChecklistAction(editor, 'moveUp'|'moveDown')` возвращает `false`,
**And** **Given** `checklistPeers = 0`, **Then** доступность снова по позиции: первый не поднимается,
последний не опускается, остальные — можно.

**AC3 — Попытка в обход модели: типизированный отказ без следа.**
**Given** `peerCount > 0`,
**When** перестановка вызывается через порт (`reorderChecklistItem`),
**Then** результат `{ ok: false, code: 'REORDER_BLOCKED_PEER' }`, в `yjs_updates` не появилось строки, кадр
не отправлен, документ `Y.encodeStateAsUpdate` до/после совпадает побайтово,
**And** отказ приходит **до** мутации: на копии документа ничего не исполнялось (нет ни транзакции, ни
`applyUpdate`),
**And** **Given** документ вне схемы (дубликат `id` или иное нарушение v1), **Then** `{ ok: false, code:
'DOCUMENT_SCHEMA_INVALID' }` и тот же след — ноль строк, ноль кадров, байты прежние (AD-43).

**AC4 — Разрешённая перестановка работает как раньше.**
**Given** `peerCount = 0` и валидный документ,
**When** второй пункт переставляется вверх,
**Then** порядок в `items` — 2,1,3; набор `id` совпадает с прежним; тексты и `checked` каждого пункта
сохранены; живых пунктов столько же; после раунд-трипа (`encodeStateAsUpdate` → `applyUpdate`) результат тот
же,
**And** одна правка — ровно одна строка `yjs_updates`; порядок durable-before-send не переставлен (строка,
затем `send`); `send === false` оставляет `acked = 0`,
**And** **Given** перестановка за границы или неизвестный `id`, **Then** существующие коды
(`CHECKLIST_MOVE_OUT_OF_BOUNDS`, `CHECKLIST_UNSUPPORTED_ITEM`) без изменения документа.

**AC5 — Один путь перестановки.**
**Given** продовый код,
**Then** `moveItem(` вызывается только в `src/shared/lib/content/checklist/edit.ts` (и в собственных тестах
писателя); в `entities`, `features`, `pages` его нет,
**And** `moveChecklistItemMutation` упоминается только в `checklistMutations.ts` (определение) и
`noteSession.ts` (порт перестановки); `applyChecklistMutation` не содержит ветки перестановки,
**And** статический страж `src/test/__tests__/collaborationPolicy.test.ts` это доказывает сканом, а не
договорённостью.

**AC6 — Сигнал ушёл — действие вернулось, и это следствие сигнала.**
**Given** второго клиента больше нет (awareness-кадр удаления применён, `checklistPeers = 0`),
**When** модель пересчитывает состояние,
**Then** `canMove*` снова истинны у допустимых строк без ручного сброса, перезагрузки экрана и нового
маршрута,
**And** **Given** `checklistPeers` изменился с 0 на 1, **Then** кнопки выключаются на следующем же
обновлении подписки (событие awareness, а не таймер),
**And** **Given** закрытие сессии, **Then** `checklistPeers = 0` и модель не остаётся в «заблокировано».

**AC7 — Авторитет `checked`, слои и гейты не тронуты.**
**Given** `CHECKLIST` + `RECURRING`,
**Then** политика перестановки не касается `checked`: отметка по-прежнему идёт только через overlay
occurrence (`entities/occurrence` и `features/toggle-checklist-item` — без diff), `canToggle` не меняется,
**And** `pages`/`widgets` не импортируют `shared/lib`; `heroui-native`, `StyleSheet.create` и hex — только в
`shared/ui`; `steiger.config.ts` без ослаблений (точечное исключение — только если действительно нужно, с
причиной),
**And** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0;
схема v7 и восемь таблиц не тронуты; новых зависимостей нет.

## Файлы/пути

- `src/shared/lib/content/checklist/policy.ts` — **новый**. `REORDER_POLICY_REFUSAL_CODES`,
  `resolveReorderPolicy({ peerCount, documentValid })`, типы результата. Чистый модуль без импортов движков.
- `src/shared/lib/content/checklist/edit.ts` — **правится**. `CommitChecklistMutationInput` получает
  необязательный `reorder?: { readonly peerCount: number }`; при нём политика проверяется после fence и **до**
  схемы/мутации (порядок guard'ов фиксируется тестом и JSDoc), отказ `REORDER_BLOCKED_PEER` возвращается как
  `{ ok: false, code }`; `documentValid` считается существующей валидацией на копии
  (`readChecklistItems(clone)`), второго описания формы нет.
- `src/shared/lib/content/index.ts` — публичный API: `resolveReorderPolicy`, типы.
- `src/entities/note/model/noteSession.ts` — **правится**. `NoteSessionChecklistDocument` получает
  `reorderChecklistItem(itemId, toIndex): Promise<NoteChecklistMutationResult>`; число клиентов берётся из
  `session.handle?.getAwareness().size ?? 0` в момент вызова (офлайн/нет сокета — 0, и это названо);
  `applyChecklistMutation` остаётся для add/text/remove/check; отказ политики не ставит `documentLimit`.
- `src/entities/note/model/useChecklistEditor.ts` — **правится**: `moveUp`/`moveDown` зовут
  `reorderChecklistItem`, а не общий порт.
- `src/entities/note/model/checklistEditorState.ts` — **правится**: вход получает `peerCount?: number`
  (по умолчанию 0 — поведение E9), `canMoveUp`/`canMoveDown` умножаются на `peerCount === 0`; строки, как и
  раньше, не вычисляют доступность сами.
- `src/features/edit-checklist/model/checklistActionState.ts` — **правится**: словарь `CHECKLIST_ACTION_TEXTS`
  получает одну строку причины («в заметке есть другой участник»), `canRunChecklistAction` уже опирается на
  модель — семантика не меняется.
- `src/pages/note-view/ui/NoteViewPage.tsx` — **правится**: передаёт `checklistPeers` из снимка сессии в
  `useChecklistEditor`/модель; литералов не добавляет.
- Тесты: `src/shared/lib/content/checklist/__tests__/{policy,edit}.test.ts`,
  `src/entities/note/model/__tests__/{checklistEditorState,useChecklistEditor}.test.ts`,
  `src/features/edit-checklist/model/__tests__/checklistActionState.test.ts`,
  `src/pages/note-view/model/__tests__/noteViewState.test.ts` (вход страницы),
  `src/test/__tests__/collaborationPolicy.test.ts` (страж одного пути).

**Где именно сегодняшнее поведение отсутствует (проверено по коду):**

- `src/entities/note/model/checklistEditorState.ts:276–277` — `canMoveUp: editability.editable && position > 0`,
  `canMoveDown: editability.editable && position < itemCount - 1`: политики нет, только позиция.
- `src/features/edit-checklist/model/checklistActionState.ts:99–102` — перестановка считается разрешённой
  ровно тогда же, когда правка текста (`return editor.canEditText`): второго условия нет.
- `src/entities/note/model/noteSession.ts:1553–1590` — единственный порт правки пунктов —
  `applyChecklistMutation`; отдельного порта перестановки нет, политику вставить некуда.
- `src/entities/note/model/checklistMutations.ts:104–108` — `moveChecklistItemMutation` — обычная мутация,
  которую можно передать в общий порт.
- `src/shared/lib/content/checklist/edit.ts:161–301` — `commitChecklistMutation` не знает про число клиентов
  и перестановку; отказы — только схема, generation, предел, форма.
- `src/pages/note-view/ui/NoteViewPage.tsx:124–127` — `useChecklistEditor` получает документ и режим
  отметки; числа клиентов в опциях нет.

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/shared/lib/content/checklist
npx vitest run src/entities/note/model
npx vitest run src/features/edit-checklist
npx vitest run src/test/__tests__
npx vitest run
npm run ci
```

Политика и её таблица истинности (AC1, AC3):

```text
npx vitest run src/shared/lib/content/checklist/__tests__/policy.test.ts --reporter=verbose
npx vitest run src/shared/lib/content/checklist/__tests__/edit.test.ts --reporter=verbose
Get-ChildItem -Recurse src\shared\lib\content\checklist -Include *.ts | Select-String -Pattern "REORDER_BLOCKED_PEER"
```

Третья команда обязана найти политику и дверь; кода в разметке нет.

Один путь перестановки (AC5):

```text
Get-ChildItem -Recurse src -Include *.ts,*.tsx | Select-String -Pattern "moveItem\("
Get-ChildItem -Recurse src -Include *.ts,*.tsx | Select-String -Pattern "moveChecklistItemMutation"
Get-ChildItem -Recurse src\pages,src\widgets,src\features -Include *.ts,*.tsx | Select-String -Pattern "getAwareness|checklistPeers"
```

Первая — только `write.ts` (определение) и `edit.ts` (единственный вызов) плюс тесты писателя; вторая —
только `checklistMutations.ts` и `noteSession.ts`; третья — пустая: слои выше `entities` число клиентов
получают пропсом, а не снимком движка.

Слои, авторитет `checked` и границы (AC7):

```text
Get-ChildItem -Recurse src\entities\occurrence,src\features\toggle-checklist-item -Include *.ts,*.tsx | Select-String -Pattern "peerCount|REORDER_BLOCKED_PEER"
git diff --stat -- src/features/toggle-checklist-item src/entities/occurrence
git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json editor-web scripts
```

Все три команды обязаны быть пустыми: политика не переписывает авторитет `checked` и не выходит за слои.

## Вне объёма

Отказ входящего дубликата и read-only с причиной (S4), conformance-стражи эпика (S5), сквозной сценарий и
`[E10]` (S6). Awareness-UI, второй порт записи, второй резолвер авторитета `checked`, новые зависимости,
рендерер, правки `contracts/`, спины, `transport.ts`, `src/protocol/`, `package.json`, миграции и таблицы.
Слияние порядка при одновременной перестановке (вариант A отказывает, а не мержит).

Долги, которые эта стори **не** закрывает и не прячет: awareness-UI и присутствие, вариант B, Q2, мерж
порядка, создание `CHECKLIST`-заметки из UI, долги E4, Q16-хвост, поиск/вложения/E2EE/web, приёмка на
устройстве, Node 22.23.4 против 24.x спины.

## Ссылки на AD

- **AD-4** — порядок — это порядок `Y.Array`; перестановка не переиспользует `id` и не теряет текст.
- **AD-20**/**AD-49** — авторитет `checked` не трогается политикой: overlay occurrence и документ решаются
  существующим `resolveChecklistAuthority`.
- **AD-38** — отказ типизирован (`REORDER_BLOCKED_PEER`, `DOCUMENT_SCHEMA_INVALID`), неизвестное не
  маппится в известное.
- **AD-43** — схема на границе и «документ не чинится»: отказ не меняет байты, перестановка не «лечит»
  невалидный документ.
- **AD-50** — слои: политика — `shared/lib/content`, порт и модель — `entities/note`, действия —
  `features/edit-checklist`, экран — `pages/note-view`.

## Задачи (чеклист)

- [x] `policy.ts`: чистая `resolveReorderPolicy` с таблицей истинности и порядком правил.
- [x] `edit.ts`: `reorder?: { peerCount }` в двери; отказ `REORDER_BLOCKED_PEER` до мутации; валидация
      документа — существующая.
- [x] `content/index.ts`: публичный API политики.
- [x] `noteSession.ts`: порт `reorderChecklistItem` с числом клиентов из снимка; `applyChecklistMutation` без
      перестановки.
- [x] `useChecklistEditor.ts`: `moveUp`/`moveDown` через новый порт.
- [x] `checklistEditorState.ts`: `peerCount` и `canMove*`; `checklistActionState.ts`: строка причины.
- [x] `NoteViewPage.tsx`: передача `checklistPeers`; без литералов.
- [x] Тесты: политика, отказ без следа, разрешённая перестановка, `canMove*` при 1/0 клиентах, снятие при
      уходе клиента.
- [x] `collaborationPolicy.test.ts`: страж одного пути перестановки.
- [x] Стражи «Проверки» зелёные; гейты 0; авторитет `checked` и границы без diff. Коммит `feat(E10-S3): …`
      делает разработчик стори.

## Отчёт по сборке

Сделано ровно объём AC1–AC7; «Вне объёма» не тронуто.

**Что изменено.** Продуктовых файлов десять. (1) `shared/lib/content/checklist/policy.ts` — новый: чистая
`resolveReorderPolicy({ peerCount, documentValid })` и `REORDER_POLICY_REFUSAL_CODES`; без импортов, без
чтения документа, без записи. (2) `checklist/edit.ts` — в `CommitChecklistMutationInput` появился
`reorder?: { peerCount }`, в коды отказа — `REORDER_BLOCKED_PEER`; порядок guard'ов теперь fence → политика →
схема → поколение → мутация на клоне → предел → `applyUpdate` → `commitLocalUpdate`, и он назван в шапке и в
`Шаг N`-комментариях. Валидность для политики считается **чтением** живого документа теми же
`readDocumentShape` + `readChecklistItems` (второго описания формы нет), поэтому отказ приходит до транзакции
на клоне. (3) `shared/lib/content/index.ts` — публичный экспорт политики. (4) `noteSession.ts` — порт
`reorderChecklistItem(itemId, toIndex)`; общая функция `runChecklistCommit` держит те же гейты
(`closing`/`active`/`epoch`), ту же очередь и те же публикации (`documentLimit`, `pendingSend`,
`onLocalCommit`); число клиентов читается как `session.handle?.getAwareness().size ?? 0` внутри очереди, перед
`commit`. `applyChecklistMutation(mutation)` остался прежним — перестановку он не принимает. (5)
`useChecklistEditor.ts` — `moveUp`/`moveDown`/`moveItem` идут в новый порт, `peerCount` пробрасывается в
модель. (6) `checklistEditorState.ts` — вход `peerCount?` (по умолчанию 0 — поведение E9), `canReorder` в
состоянии, `canMove*` умножаются на «клиентов нет». (7) `checklistActionState.ts` — `canRunChecklistAction`
для `moveUp`/`moveDown` читает `canReorder` (и получил явную ветку `editText`, см. ниже), в словаре появилась
строка `peer`, добавлена `checklistReorderReason`. (8) `ui/MoveItemButton.tsx` — необязательная причина под
выключенной кнопкой. (9) `note-view/ui/NoteViewPage.tsx` — `peerCount: note.checklistPeers` и причина из
словаря, ни одного литерала причины. (10) Два публичных `index.ts` (content, features) — новые имена.

**Тесты: 47 новых, 2 новых файла.** `policy.test.ts` (9: таблица истинности, порядок правил, `NaN`/`-1`,
чистота модуля), `edit.test.ts` (+6: отказ без следа при соседе, `DOCUMENT_SCHEMA_INVALID` на дубликате `id`,
приоритет первого правила, разрешённая перестановка с раунд-трипом, `send === false` → `acked = 0`, границы),
`checklistEditorState.test.ts` (+7: 1 клиент → все `canMove*` ложны, остальные действия прежние, 0 клиентов →
по позиции, снятие сигнала), `useChecklistEditor.test.ts` (+5: сосед появился после расчёта модели → отказ на
порту без строки/кадра/байт; модель при 1 клиенте; клиент ушёл → снова работает; отдельный порт; закрытая
сессия), `noteSession.test.ts` (+2: снимок движка → `reorder: { peerCount }` в дверь на 0 и 2, у общего порта
политики нет), `checklistActionState.test.ts` (+5), `collaborationPolicy.test.ts` (13: один путь, коды, слои,
отсутствие присутствия).

**Переписанные старые ожидания — два, оба названы.** (1) `checklistActionState.test.ts`: литерал
`ChecklistEditorState` (helper `editorState`, `READ_ONLY`, `REFUSED`) дополнен полем `canReorder` — причина:
поле появилось в контракте состояния, без него TypeScript не принимает литерал; значения выбраны так, чтобы
старые ожидания остались прежними (`true` по умолчанию, `false` у read-only и отказа чтения). (2)
`fake`-handle в `useChecklistEditor.test.ts` и `noteSession.test.ts`: `getAwareness()` перестал быть
константой `new Map()` и отдаёт снимок заданного размера (`peers`/`setAwareness`) — причина: с S3 порт читает
именно снимок, и «0 клиентов» должен быть фактом движка, а не пустой картой по умолчанию; публикация
`checklistPeers` подпиской не изменилась. Ни одно старое утверждение не ослаблено: все прежние тесты зелёные.

**Числа гейтов (2026-11-17, Node v22.23.4).** `npx tsc --noEmit` — 0. `npx oxlint` — 0 предупреждений, 0
ошибок (587 файлов). `npx steiger ./src` — «No problems found!». `npx vitest run` — 234 файла / 3210 тестов,
exit 0 (baseline E10-S2: 232 / 3163). `npm run ci` — 0. Точечно: `content/checklist` 5/80, `entities/note/model`
21/296, `features/edit-checklist` 1/20, `src/test/__tests__` 21/273. Границы без diff: `contracts/`, спина
(настоящий путь `_bmad-output/planning-artifacts/architecture/architecture-notespaces-app-2026-11-11/`),
`src/shared/api/transport.ts`, `src/protocol/`, `package.json`, `editor-web/`, `scripts/`,
`src/features/toggle-checklist-item`, `src/entities/occurrence`. Схема v7 и восемь таблиц не тронуты. Порядок
AD-30 не тронут: один push/один pull, страница+курсор, компакция по DV, `tail/outgoing.ts` без diff.
Evidence: `evidence/E10-S3-gates.txt`; спека — `spec-e10-s3-reorder-policy-a-and-single-writer-guard.md`.

**Отклонения (три, с причинами).** (1) Первый страж «Проверки» — `Select-String "moveItem\("` — **не пуст и
не может быть пустым**: `removeItem(` содержит `moveItem(`, а харнесс S1 `src/test/convergence/checklistClient.ts:197`
зовёт писателя прямо на двух клиентах (это тест сходимости, а не второй путь продукта). Статический тест
меряет то же правило по **продовым** файлам с границей слова и с `moveItem(\s*items`; ожидаемый список —
`write.ts` (определение) и `checklistMutations.ts` (единственный вызов), и оба обязаны присутствовать, иначе
страж вакуумный. (2) Второй страж — `moveChecklistItemMutation` — по подстроке тоже не пуст:
`removeChecklistItemMutation` содержит его. Страж с `\b` даёт ровно `checklistMutations.ts` и
`noteSession.ts`. (3) Третий страж — `getAwareness|checklistPeers` выше `entities` — не может быть пустым по
самой стори: «Файлы» и AC2 требуют, чтобы `NoteViewPage` передавала `checklistPeers` в модель. Выполнено и
проверено: `getAwareness` выше `entities` — ноль вхождений, `checklistPeers` — ровно одна передача пропса в
`NoteViewPage` (`peerCount: note.checklistPeers`); это и есть «число клиентов пропсом, а не снимком движка».

**Отклонения по существу (два, оба названы).** (а) Перестановка по документу с `schemaVersion = 2` теперь
отвечает `DOCUMENT_SCHEMA_INVALID` (политика), а не `SCHEMA_UNSUPPORTED` (схема-гейт): AC3 называет «иное
нарушение v1» тем же кодом, а экран и раньше выключал кнопки по `editable`. Коды остальных действий не
менялись. (б) `canRunChecklistAction` получил явную ветку `editText`: до S3 правка текста попадала в общий
`return`, который теперь означает перестановку; без ветки правка текста начала бы зависеть от `canReorder`.
Это поймано собственным тестом на саморевью, поведение `editText` не изменилось.

**Саморевью.** Субагенты на глубине 0 недоступны, поэтому три роли (blind hunter, edge cases, verification
gaps) пройдены самостоятельно; 11 находок с вердиктами и доказательствами — в `## Review Triage Log` спеки.
Применён один патч (явная ветка `editText`), два отклонения приняты с причиной (стражи-подстроки и
`checklistPeers` на странице), одно отложено с условием закрытия (рендер причины — приёмка на устройстве).

**Открытые вопросы.** (а) Нужен ли продуктовый сигнал «перестановка недоступна» помимо подписи под кнопкой
(например, полоска) — продуктовое решение, здесь взята минимальная подпись из существующего словаря. (б)
Сквозной двухклиентный прогон «движок → сессия → модель → порт» остаётся за E10-S6 (запись в
`deferred-work.md` уже есть). (в) Стоимость чтения `items` перед каждой перестановкой не измерена; она
линейна по числу пунктов и уже платится дважды в двери — если S6 увидит цену, кеш производной решается
отдельно. (г) Расхождение стенда (Node `v22.23.4` против 24.x спины) не менялось.