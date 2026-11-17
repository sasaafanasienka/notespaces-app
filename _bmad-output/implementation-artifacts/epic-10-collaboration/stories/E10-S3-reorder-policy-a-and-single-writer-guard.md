---
story: E10-S3
epic: E10
title: "Guard перестановки: вариант A"
status: ready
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

- [ ] `policy.ts`: чистая `resolveReorderPolicy` с таблицей истинности и порядком правил.
- [ ] `edit.ts`: `reorder?: { peerCount }` в двери; отказ `REORDER_BLOCKED_PEER` до мутации; валидация
      документа — существующая.
- [ ] `content/index.ts`: публичный API политики.
- [ ] `noteSession.ts`: порт `reorderChecklistItem` с числом клиентов из снимка; `applyChecklistMutation` без
      перестановки.
- [ ] `useChecklistEditor.ts`: `moveUp`/`moveDown` через новый порт.
- [ ] `checklistEditorState.ts`: `peerCount` и `canMove*`; `checklistActionState.ts`: строка причины.
- [ ] `NoteViewPage.tsx`: передача `checklistPeers`; без литералов.
- [ ] Тесты: политика, отказ без следа, разрешённая перестановка, `canMove*` при 1/0 клиентах, снятие при
      уходе клиента.
- [ ] `collaborationPolicy.test.ts`: страж одного пути перестановки.
- [ ] Стражи «Проверки» зелёные; гейты 0; авторитет `checked` и границы без diff. Коммит `feat(E10-S3): …`
      делает разработчик стори.

## Отчёт по сборке
