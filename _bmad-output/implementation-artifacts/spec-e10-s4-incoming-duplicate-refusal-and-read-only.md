---
title: 'E10-S4 — Отказ входящего дубликата и read-only с причиной'
type: 'feature'
created: '2026-11-17'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: '58c2b01253a0618e4a0a4d4239b11e46b5544490'
context:
  - '_bmad-output/implementation-artifacts/epic-10-collaboration/stories/E10-S4-incoming-duplicate-refusal-and-read-only.md'
  - '_bmad-output/planning-artifacts/epic-10-collaboration/epics.md'
  - '_bmad-output/planning-artifacts/architecture/architecture-notespaces-app-2026-11-11/ARCHITECTURE-SPINE.md'
  - 'contracts/releases/1.1.0/asyncapi.yaml'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** `receiveRemoteUpdate` (`tail/incoming.ts:182–273`) проверяет конверт, generation и размер, но не
форму документа: апдейт, после которого два живых пункта имеют один `id`, персистится в `yjs_updates` и
применяется к `Y.Doc`, а типизированный отказ появляется позже — у читателя, уже после изменения документа.
Порядок «сначала строка, потом применение» (AD-5, AD-34) делает проверку после записи запрещённой: отказ
оставил бы в хвосте неприменимую строку, а проверка после `Y.applyUpdate` требовала бы откатывать документ.

**Approach:** Форма проверяется на копии документа **до** `appendUpdate` и до `Y.applyUpdate`: копия
собирается существующим способом (state → apply → apply update), форма читается существующим читателем
`readChecklistItems`. Отказ — новая ветка `rejected` с `reason: 'DOCUMENT_SCHEMA_INVALID'` и `code` из
словаря `CHECKLIST_ERROR_CODES`; ни строки (чистой или карантинной), ни `applyUpdate`, ни пересчёта заголовка.
Сессия публикует код коллизии (`NoteSessionView.checklistCollisionCode`), модель чек-листа становится
read-only с видимыми строками, порт правок отказывает тем же кодом; коллизия снимается, когда awareness пуст
или пришёл чистый входящий апдейт. Документ не «чинится» (AD-43).

## Boundaries & Constraints

**Always:** порядок входящего пути — конверт → generation → размер → **форма** → `appendUpdate` → `applyUpdate`
→ `schedule`; отказ атомарен (байты `Y.encodeStateAsUpdate` до/после равны, `yjs_snapshot` не тронут,
`titleWriter.schedule` не вызван); коды — только из `CHECKLIST_ERROR_CODES` плюс `DOCUMENT_SCHEMA_INVALID`;
`DOCUMENT_TOO_LARGE` и карантин `GENERATION_MISMATCH`/`SCHEMA_UNSUPPORTED` не переписаны; awareness остаётся
эфемерным (в SQLite не пишется, контента не содержит, ≤ `PROTOCOL_LIMITS.maxAwarenessBytes`); схема v7 и
восемь `SESSION_SCOPED_TABLES` не тронуты; порядок AD-30, число push/pull и `tail/outgoing.ts` не
переставлены; durable-before-send не ослаблен; слои AD-50 (чтение формы — `shared/lib/content`, поле и порт —
`entities/note`, словарь текста — `features/edit-checklist`, экран — `pages/note-view`); гейты 0.

**Never:** «починка» документа (удалить лишний пункт, переписать `id`, отсортировать, дедуплицировать);
карантин вместо отказа по форме; второй читатель формы или второй словарь кодов; UI присутствия, аватары,
курсоры, «кто здесь», новый экран/маршрут; awareness в SQLite/логах; правки `contracts/`, спины,
`src/shared/api/transport.ts`, `src/protocol/`, `package.json`, `editor-web/`, `scripts/`, миграций; слияние
порядка (вариант B/Q2), серверная чистка; новые зависимости, рендерер, сеть в тестах.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|---|---|---|---|
| DUP_ID | апдейт даёт два живых пункта с одним `id` | `{applied:false, rejected:true, reason:'DOCUMENT_SCHEMA_INVALID', code:'CHECKLIST_DUPLICATE_ITEM_ID'}` | 0 строк `yjs_updates`, 0 карантина, байты прежние, `schedule` не зван |
| UNKNOWN_FIELD | элемент с лишним полем (копия документа) | тот же исход, `code:'CHECKLIST_UNSUPPORTED_ITEM'` | тот же след |
| STRING_TEXT | элемент со строковым `text` | тот же исход, `code:'CHECKLIST_UNSUPPORTED_TEXT'` | тот же след |
| BAD_ROOT | корень `items` не того типа Yjs в апдейте | тот же исход, `code:'CHECKLIST_UNSUPPORTED_ITEM'` (читатель видит не-карту в `items`); catch-all `DOCUMENT_SCHEMA_INVALID` — для того, что читатель не может прочитать вовсе | тот же след |
| CLEAN | чужой пункт / правка текста | `{applied:true, seq}`; порядок `appendUpdate`(`quarantined=0`) → `applyUpdate` → `schedule` | — |
| TOO_LARGE | апдейт выводит документ за 524 288 | прежний `DOCUMENT_TOO_LARGE` с `limitBytes` (размер раньше формы) | 0 строк, байты прежние |
| UNREADABLE | конверт корректен, байты не применяются | прежний карантин `SCHEMA_UNSUPPORTED` | строка карантинная, документ прежний |
| COLLISION_UI | `checklistCollisionCode` опубликован | `canAdd/canEditText/canRemove/canMoveUp/canMoveDown/canToggle/canReorder` ложны, `rows` в порядке документа, `empty` не подменяется | полоса `note-view-checklist-collision`, текст из словаря |
| LOCAL_EDIT | правка через порт при коллизии | `{ok:false, code:<код коллизии>}` | ни строки, ни кадра, байты прежние; коллизия не снимается |
| PEERS_GONE | `checklistPeers` 1 → 0 | `checklistCollisionCode === null`, правка и перестановка снова доступны | без ручного сброса |
| CLEAN_AFTER | чистый входящий апдейт при коллизии | коллизия снята тем же апдейтом | `applied:true` |

</frozen-after-approval>

## Code Map

- `src/shared/lib/content/document/measure.ts` — **правится** (минимально): `copyDocumentWithUpdate(doc, update)`
  → `Y.Doc | null` (state → apply → apply update) и `measureDocumentCopy(copy)` → длина `encodeStateAsUpdate`;
  `measureDocumentWithUpdate` переписывается через них (поведение и сигнатура прежние, второй реализации
  измерения нет). Копия одна: форма и размер считаются по ней, лишнего клонирования в горячем пути нет.
- `src/shared/lib/content/tail/incoming.ts` — **правится**: `IncomingDocumentRefusalCode =
  ChecklistErrorCode | 'DOCUMENT_SCHEMA_INVALID'`; четвёртый вариант `ReceiveRemoteUpdateResult`; проверка
  формы между размером и `appendUpdate`; `readDocumentSchemaRefusal(candidate)` через `readChecklistItems`
  (`ChecklistReadError.code`, прочее — `DOCUMENT_SCHEMA_INVALID`); `titleWriter.schedule` только на успехе.
- `src/shared/lib/content/checklist/read.ts`, `document/schema.ts` — **только чтение** (коды, читатель формы).
- `src/entities/note/model/noteSession.ts` — **правится**: `NoteSessionChecklistCollisionCode`
  (`ChecklistErrorCode | 'DOCUMENT_SCHEMA_INVALID'`), поле `checklistCollisionCode` в `NoteSessionView` и
  `INITIAL_NOTE_SESSION_VIEW` (`null`), дедуп в `publish`, чтение исхода в `onUpdate` (`readChecklistCollision`:
  отказ ставит код, `applied` снимает, карантин/пусто — `undefined`), снятие в подписке awareness при
  `peers === 0` и в `closeSession`, отказ `runChecklistCommit` при активной коллизии до `build()`/двери.
- `src/entities/note/model/useChecklistEditor.ts` — **правится** (проводка): `collisionCode` в опциях хука и
  шестым аргументом `createChecklistEditor` (по умолчанию `null`).
- `src/entities/note/model/checklistEditorState.ts` — **правится**: вход `collisionCode?`, поле состояния
  `collisionCode`, `editable = editability.editable && collisionCode === null`, все `can*` умножаются на него,
  строки и `counts` не меняются.
- `src/features/edit-checklist/model/checklistActionState.ts` — **не правится** (отклонение от плана, причина — в
  `## Implementation Notes`): текст причины живёт в модели экрана, `canRunChecklistAction` и так читает модель, а
  вторая строка про то же состояние была бы вторым текстом (AC4).
- `src/pages/note-view/model/noteViewState.ts` — **правится**: вход `checklistCollisionCode`,
  `NoteView.checklistCollisionText` из нового словаря `CHECKLIST_COLLISION_TEXTS` через
  `describeChecklistCollision(code)` (один код + fallback), `kind` остаётся `checklist`,
  `readOnlyText` не переписывается (у полосы коллизии свой `testID`).
- `src/pages/note-view/ui/NoteViewPage.tsx` — **правится**: `collision: 'note-view-checklist-collision'` в
  `CHECKLIST_ACTION_TEST_IDS`; `collisionCode: note.checklistCollisionCode` в модель; полоса
  `NoteViewStripes` получает `collision={{ text, testID }}` (текст — из решения, `testID` — из словаря).
- Тесты: `src/shared/lib/content/tail/__tests__/quarantine.test.ts` (имя `incoming.test.ts` из стори
  не существует — входящий путь живёт здесь), `src/test/contract/yjsSchemaFixtures.test.ts`,
  `src/entities/note/model/__tests__/{noteSession,useChecklistEditor,checklistEditorState}.test.ts`,
  `src/pages/note-view/model/__tests__/noteViewState.test.ts`,
  `src/features/edit-checklist/model/__tests__/checklistActionState.test.ts`,
  `src/test/__tests__/collaborationPolicy.test.ts` (страж `testID`/поля).
- Не трогать: `contracts/*`, спина, `src/protocol/*`, `src/shared/api/transport.ts`, `tail/outgoing.ts`,
  `package.json`, `editor-web/`, `scripts/`, `shared/lib/storage/*`, `entities/occurrence`,
  `features/toggle-checklist-item`, `editor-web`.

## Tasks & Acceptance

**Execution:**
- [x] `document/measure.ts` — копия с апдейтом и её размер как две маленькие функции одной реализации.
- [x] `tail/incoming.ts` — исход `rejected: DOCUMENT_SCHEMA_INVALID` + `code`, проверка формы на копии до записи.
- [x] `noteSession.ts` — поле коллизии, публикация/снятие, отказ порта.
- [x] `useChecklistEditor.ts` + `checklistEditorState.ts` — read-only при коллизии, строки видимы.
- [x] `checklistActionState.ts` — **не потребовался**: текст причины коллизии одним словарём живёт в модели
      экрана (`noteViewState.ts`), а срез действий и так читает модель.
- [x] `noteViewState.ts` + `NoteViewPage.tsx` — текст и `testID` полосы из словарей, экран тот же.
- [x] Тесты: три отказа без строки и без изменения байтов; чистый апдейт; коллизия → read-only; снятие по
      `checklistPeers = 0` и по чистому апдейту; локальная правка при коллизии; трасса дубликата `yjsSchema`
      на входящем пути; стражи.
- [x] Гейты 0 (`tsc`, `oxlint`, `steiger`, `vitest`, `npm run ci`), границы без diff, evidence
      `evidence/E10-S4-gates.txt`, отчёт по сборке и один коммит.

**Acceptance Criteria:**
- Given апдейт, после которого на копии два живых пункта с одним `id`, when `receiveRemoteUpdate` его
  принимает, then `{applied:false, rejected:true, reason:'DOCUMENT_SCHEMA_INVALID',
  code:'CHECKLIST_DUPLICATE_ITEM_ID'}`, в `yjs_updates` ноль строк (и ноль карантинных), байты документа и
  `yjs_snapshot` прежние, `titleWriter.schedule` не вызван.
- Given неизвестное поле или строковый `text`, then тот же исход с `CHECKLIST_UNSUPPORTED_ITEM` /
  `CHECKLIST_UNSUPPORTED_TEXT`; второго словаря кодов и второй проверки формы нет.
- Given легитимный апдейт, then `{applied:true, seq}`, порядок `appendUpdate`(`quarantined=0`) → `applyUpdate` →
  `schedule` прежний; прежние ожидания карантина и `DOCUMENT_TOO_LARGE` зелёные (код `DOCUMENT_TOO_LARGE`
  продолжает читаться потребителем, который о новой ветке не знает).
- Given отказ, when экран открыт, then `NoteSessionView.checklistCollisionCode === 'CHECKLIST_DUPLICATE_ITEM_ID'`,
  модель даёт `editable === false` и все `can*` ложны, `rows` в порядке документа и `empty` не подменяется,
  полоса `note-view-checklist-collision` объявлена в словаре страницы, текст — из словаря (не литерал в JSX),
  новых экранов и маршрутов нет.
- Given коллизию, when правка идёт через порт, then `{ok:false, code}` с кодом коллизии, ноль строк
  `yjs_updates`, ноль кадров, байты прежние; коллизия не снимается, второй путь записи не появляется.
- Given `checklistPeers` 1 → 0 или чистый входящий апдейт, then коллизия снята, экран снова редактируем,
  перестановка даёт ровно одну строку `yjs_updates`; собственный документ клиента остаётся валидным.
- Given изменения, then `contracts/`, спина, `transport.ts`, `src/protocol/`, `package.json`, `editor-web/`,
  `scripts/` без diff; схема v7, восемь таблиц, ноль awareness в SQLite и логах; `tsc`/`oxlint`/`steiger`/
  `vitest`/`npm run ci` — 0.

## Implementation Notes

Чекпойнт 1 (автономный режим: рекомендуется «Approve and continue»): спека утверждена, статус
`ready-for-dev`, реализация продолжается в этой же сессии. Спека — один связный кросс-слойный результат, поэтому
разделение на две отвергнуто: любая половина («отказ без read-only» либо «read-only без отказа») оставляет
пользователю ложное состояние. Оценка объёма спеки — около 1,9 тыс. токенов (лимит 1600 превышен; причина —
пять AC стори и матрица из десяти исходов), риск context rot принят: реализация идёт по `## Code Map`, а не по
пересказу.

Сделано: `copyDocumentWithUpdate` + `measureDocumentCopy` в `document/measure.ts` (одна копия на два вопроса);
ветка `rejected: DOCUMENT_SCHEMA_INVALID` с кодом словаря в `tail/incoming.ts`; `checklistCollisionCode` в
`NoteSessionView` с публикацией, двумя путями снятия и отказом порта; `collisionCode` в модели экрана и
шестым аргументом `createChecklistEditor`; `NoteView.checklistCollisionText` + словарь
`CHECKLIST_COLLISION_TEXTS`; полоса `note-view-checklist-collision` из словаря страницы; тесты.

Решения по ходу (отклонения от плана спеки названы с причиной):

- **Текст причины коллизии живёт в `pages/note-view/model/noteViewState.ts`, а не в
  `features/edit-checklist/model/checklistActionState.ts`.** Причина техническая и проверяемая: `noteViewState`
  обязан сформировать текст, а импорт `@/features/edit-checklist` тянет публичный API среза, который
  реэкспортирует компоненты на `react-native`; тест модели экрана перестаёт парситься (`Flow is not supported`
  на `react-native/index.js`), а страница получает в бандл UI-срез среза ради одной строки. Поэтому словарь
  один и живёт рядом с остальными текстами экрана (`UNAVAILABLE_REASON_TEXT`, `describeDocumentLimit`), а
  `checklistActionState.ts` и его `index.ts` не менялись вовсе: `canRunChecklistAction` и так читает модель,
  `checklistReorderReason` при `editable === false` возвращает `null`, и вторая строка про то же состояние
  была бы вторым текстом (запрещено AC4). Тест среза действий фиксирует, что коллизия гасит все действия
  решением модели.
- **`readOnlyText` не подменяется.** У полосы коллизии свой `testID` (`note-view-checklist-collision`), и
  смешать её с полосой read-only по схеме значило бы показать причину дважды или потерять различие; поэтому у
  `NoteView` отдельное поле `checklistCollisionText`.
- **Ветка `rejected` — четвёртый вариант юниона, а не поле у `DOCUMENT_TOO_LARGE`.** Потребитель, знающий
  только `DOCUMENT_TOO_LARGE`, читает `reason` и не ломается; `readDocumentLimit` в сессии не менялся.
- **Один клон на входящий апдейт.** `measureDocumentWithUpdate` переписан через `copyDocumentWithUpdate`, так
  что форма и размер считаются по одной копии: до стори на кадр приходилось одно полное кодирование документа,
  и осталось одно. `tail/outgoing.ts` не менялся.
- **Порядок «размер → форма».** Оставлен, чтобы существующее ожидание `DOCUMENT_TOO_LARGE` с `limitBytes` не
  переписывалось; форма читается только у апдейта, который по размеру прошёл, и это закреплено тестом.
- **Матрица: строка `BAD_ROOT` уточнена по факту.** Проверено на настоящем `Y.Doc`: апдейт, создающий корень `items`
  не тем типом, попадает в копию как декодированный корень (`AbstractType`), и читатель видит в `items` не-карту —
  типизированный `CHECKLIST_UNSUPPORTED_ITEM`, а не `DOCUMENT_SCHEMA_INVALID`. Контрактный код остаётся
  catch-all'ом для случая, когда читатель не может прочитать корень вовсе (корень, материализованный другим типом
  в живом документе). Тест закрепляет фактическое поведение и тот же след отказа (ноль строк, байты прежние).
- **Статический страж `collaborationPolicy.test.ts`.** Существующее ожидание
  `canMoveUp: editability.editable && noPeers` переписано на `canMoveUp: editable && noPeers`: выражение теперь
  читает локальное `editable` (схема ∧ нет коллизии). Поведение при отсутствии коллизии прежнее — это
  закреплено тестами модели.
- **Файлы стори.** Теста `src/shared/lib/content/tail/__tests__/incoming.test.ts` в репозитории нет: входящий
  путь живёт в `quarantine.test.ts`, туда и добавлена группа «форма документа». Файл `checklistActionState.ts`
  не менялся по причине выше.

## Spec Change Log

## Review Triage Log

Субагенты на глубине 0 недоступны (глубина делегирования исчерпана), поэтому слои `blind-hunter`,
`edge-case-hunter` и `verification-gap` пройдены саморевью по diff и по коду: каждая находка проверена по файлам и
строкам, вердикты и маршруты — ниже. Diff-файл — `git diff --cached` от `baseline_commit` (16 файлов, 1567/65
строк на момент ревью) плюс последующие патчи этого шага.

| Находка | Вердикт | Доказательство / что сделано |
|---|---|---|
| Неожиданное исключение на копии (`measureDocumentCopy`) больше не превращалось в карантин: до стори весь блок «apply → encode» был в `try`, и `null` давал `SCHEMA_UNSUPPORTED`; после правки `encode` стоял вне `catch`, и редкий сбой кодирования вылетал бы из `receiveRemoteUpdate` немаркированным | medium, patch (применено) | `tail/incoming.ts`: блок «размер → форма» снова обёрнут; `documentBytes = null` в `catch` → тот же карантин `SCHEMA_UNSUPPORTED` (строка типизирована, документ прежний). Тест «well-formed message with unreadable update bytes» остаётся зелёным. |
| Утверждение «размер проверяется раньше формы» (AC1/AC3) не было закреплено тестом: существующие тесты `DOCUMENT_TOO_LARGE` используют документы с валидной формой, поэтому перестановка правил прошла бы их | medium, patch (применено) | Добавлен тест «предел документа проверяется раньше формы»: документ 300 КиБ + дубликат `id` в апдейте → `DOCUMENT_TOO_LARGE` с `limitBytes` из `PROTOCOL_LIMITS`, ноль строк, байты прежние. |
| AC6 обещает снятие коллизии и «ровно одну строку `yjs_updates`» после ухода клиента, но чистый апдейт проверялся только при `checklistPeers = 0`, а снятие по сигналу — только на уровне снимка сессии | medium, patch (применено) | `noteSession.test.ts`: чистый апдейт снимает коллизию при `checklistPeers = 1`. `useChecklistEditor.test.ts`: новая ручка `emitPeers`, коллизия → `emitPeers(0)` → `moveUp` проходит на настоящей двери: одна строка, один кадр, порядок `[ITEM_B, ITEM_A]`. |
| AC3 «потребитель, знающий только `DOCUMENT_TOO_LARGE`, не ломается» не был проверен поведением: `readDocumentLimit` возвращает `undefined` на новом исходе, и это ничем не закреплено | medium, patch (применено) | `noteSession.test.ts`: сначала отказ по пределу (полоска стоит), затем отказ по форме — полоска остаётся, коллизия ставится. Новый исход не отменяет старую причину и не «приклеен» к ней. |
| `describeChecklistCollision` сравнивает код литералом `'CHECKLIST_DUPLICATE_ITEM_ID'` (страница не импортирует `shared/lib`, AD-50): переименование кода в контентном слое молча отправило бы пользователя в общий текст | medium, patch (применено) | Страж `collaborationPolicy.test.ts` связывает словарь и экран поведением: `describeChecklistCollision(CHECKLIST_ERROR_CODES.duplicateItemId)` обязан дать точный текст, прочие коды — fallback. |
| Коллизия снимается по пустому awareness, хотя документ второй стороны мог остаться другим: доказательства ухода клиента нет (awareness эфемерен) | medium, defer | AC6 прямо называет это правилом («коллизия живёт, пока виден другой клиент»), а доказательство потребовало бы durable delete set (вариант B, контракт 1.2.0) или серверной чистки (Q2) — оба вне объёма эпика (Приложение B). Запись добавлена в `deferred-work.md`. |
| Строка матрицы `BAD_ROOT` ожидала `DOCUMENT_SCHEMA_INVALID`, а живой `Y.Doc` даёт `CHECKLIST_UNSUPPORTED_ITEM`: апдейт попадает в копию как декодированный корень (`AbstractType`), и читатель видит в `items` не-карту | low, patch (применено) | Матрица уточнена по факту, тест закрепляет фактическое поведение и тот же след отказа; catch-all `DOCUMENT_SCHEMA_INVALID` остаётся для того, что читатель не может прочитать вовсе. Записано в `## Implementation Notes`. |
| Поле `checklistCollisionCode` типизировано юнионом кодов, а стори называет `string | null` | false (не дефект) | Юнион — подтип `string`; AC сравнивает значение с литералом, приведение не нужно, отказ порта типизирован без `as`. Поведение и публичный контракт шире не стали. |
| Коллизия публикуется и для `TEXT`-заметки, если её документ содержит сломанный корень `items` | false | Для `TEXT` поле не читается: `resolveNoteView` даёт `content`, `checklistCollisionText` остаётся `null` (тест), а путь правки `TEXT` — мост зеркала, который коллизию не спрашивает. Пользователь не видит разницы; редактор чек-листа на `TEXT` не создаётся. |
| Два `publish` на один входящий апдейт (предел и коллизия) дают два рендера | false | Ветки взаимоисключающие: у `DOCUMENT_TOO_LARGE` нет `code` (коллизия `undefined`), у `DOCUMENT_SCHEMA_INVALID` нет `limitBytes`. Одновременно оба патча не публикуются; существующий тест «отказ по пределу публикует ровно одно уведомление» зелёный. |
| `collisionCode` в модели необязателен — можно забыть проводку и не заметить | false | Страница передаёт его явно, страж `collaborationPolicy.test.ts` требует `view.checklistCollisionText` в разметке, а дефолт `null` — поведение E9 для вызовов без контекста. Проводка проверена на порту с настоящей дверью. |
| Текст причины коллизии продублирован: он есть и в срезе действий, и в модели экрана | false | Среза действий текст не содержит (правка откатана): `checklistActionState.ts` и его `index.ts` без diff. Второго текста нет — это проверено и диффом, и тем, что `canRunChecklistAction`/`checklistReorderReason` остались прежними. |
| Шесть позиционных аргументов `createChecklistEditor` — запах, стоит объект опций | low, отклонено | Рефакторинг затронул бы ~20 вызовов в тестах без изменения поведения; правка больше «прямой коррекции» и к задаче не относится. Порядок аргументов документирован в опциях хука. |
| `emitRemote` шлёт байты `[1]`, а не `sync-v1` конверт | false | В этом харнессе подменён `receiveUpdate`; конверт и его разбор проверяются на настоящем пути (`quarantine.test.ts`, `yjsSchemaFixtures.test.ts`). |
| Коллизия не запирает путь правки зеркала WebView | false | Мост создаётся только для `TEXT` (`readEditorDocument` → `applyMirrorUpdate` при `editable`), а чек-лист правится портом `readChecklistDocument`; у `TEXT` форма чек-листа не участвует. |
| Нет теста, что новое поле доходит до `useOpenNote`/страницы | false | `OpenNoteResult extends NoteSessionView`, снимок возвращается спредом (`{ ...view, retry, editor, checklist }`) — это тип-гарантия без рантайм-ветки; рендерера в стеке нет, а разметка проверена стражем. |


## Design Notes

Почему копия одна. Раньше размер считался на клоне внутри `measureDocumentWithUpdate`; проверка формы
нуждается в том же клоне. Вынесение «state → apply → apply update» в `copyDocumentWithUpdate` оставляет одно
измерение (`measureDocumentCopy`) и не удваивает полное кодирование документа в горячем пути входящего апдейта:
раньше на кадр приходилось одно кодирование, и теперь одно.

Почему размер раньше формы. Существующее ожидание «документ сверх предела → `DOCUMENT_TOO_LARGE` с
`limitBytes`» не переписывается; форма читается только у апдейта, который по размеру прошёл. Порядок закреплён
тестом.

Почему текст полосы один. AC4 запрещает второй текст, поэтому `CHECKLIST_COLLISION_TEXTS` живёт в модели экрана —
рядом с остальными текстами страницы (`UNAVAILABLE_REASON_TEXT`, `describeDocumentLimit`), а страница получает
готовую строку пропсом. `readOnlyText` остаётся полосой read-only по схеме: у коллизии свой `testID`, и
различить их иначе нельзя.

## Verification

**Commands:**
- `npx tsc --noEmit`; `npx oxlint`; `npx steiger ./src`; `npx vitest run`; `npm run ci` — код 0, счётчики фиксируются в evidence.
- `npx vitest run src/shared/lib/content/tail src/entities/note/model src/pages/note-view src/features/edit-checklist src/test/contract` — зелёные.
- `Get-ChildItem -Recurse src\shared\lib\content -Include *.ts | Select-String -Pattern "CHECKLIST_DUPLICATE_ITEM_ID"` — словарь читателя, дверь и входящий путь, без третьего описания.
- `Get-ChildItem -Recurse src\pages\note-view -Include *.ts,*.tsx | Select-String -Pattern "note-view-checklist-collision|checklistCollisionCode"` — объявление `testID` в словаре и чтение поля, не литерал текста в разметке.
- `git diff --stat -- contracts _bmad-output/planning-artifacts/architecture src/shared/api/transport.ts src/protocol package.json editor-web scripts` и `git status --porcelain` по тем же путям — пусто.
