---
story: E9-S2
epic: E9
title: "Экран чек-листа: добавить, править текст, удалить"
status: done
baseline_commit: 272052c09c40ab23ad8b92c0d6f45fe75fd31bb0
depends_on: [E9-S1]
ad: [AD-27, AD-38, AD-41, AD-43, AD-50, AD-52, AD-53]
requirements: [FR2, FR3, FR7, FR9, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, NFR11, AR1, AR5, AR6, AR8, AR9, AR11, AR12]
---

# E9-S2 — Экран чек-листа: добавить, править текст, удалить

## Цель

У `CHECKLIST`-заметки появляется экран: строки в порядке документа, «Добавить пункт», правка текста
посимвольно и удаление пункта. Правка идёт **портом сессии** в контентный слой (S1), без WebView, без
outbox и без сети. Пустой чек-лист — состояние, а не ошибка; неизвестная схема — существующий read-only;
пункт при правке не пересоздаётся.

Три правила, которые здесь видны на экране и нигде больше не проверяются:

1. **`CHECKLIST` — не «недоделанный `TEXT`».** Гейт `resolveNoteEditability` (`document/editability.ts:62–72`)
   сегодня возвращает для чек-листа `NOTE_TYPE_UNSUPPORTED`, и это правильно для `TEXT`-редактора: он не
   должен включаться на чек-листе. Чек-листу нужен **свой** предикат — «это `CHECKLIST` и схема известна», —
   а не ослабление старого.
2. **Правка пункта — одна транзакция и один путь.** Порт сессии делает ровно то, что делает путь зеркала
   (`noteSession.ts:1068–1132`): схема → предел → `applyUpdate` → `commitLocalUpdate`. Второго пути и
   второго измерения нет.
3. **Решения — в чистых функциях, разметка — по словарю `testID`.** Рендерера в стеке нет
   (`react-test-renderer`/`@testing-library/react-native` отсутствуют), поэтому доказательство — чистая
   модель, контроллер на настоящем `Y.Doc` и настоящей SQLite плюс статический страж разметки.

## User story

Как пользователь, я хочу открыть заметку-список и просто работать с ней: добавить пункт, поправить слово,
удалить лишнее, — чтобы чек-лист в приложении был таким же живым, как в голове, и чтобы моя правка не
требовала сети и не терялась при перезагрузке.

## Acceptance Criteria

**AC1 — Экран показывает пункты по документу и пустое состояние.**
**Given** `CHECKLIST`-заметка с известной схемой,
**When** экран открыт,
**Then** строки берутся из документа в его порядке (`id`, `text`), `checked` строки приходит по режиму
авторитета (его выбирает S3; здесь строка только отображает полученное значение),
**And** **Given** пустой `items` (или корня ещё нет), **Then** состояние `checklist-empty` с действием
«Добавить пункт», а не ошибка и не пустой экран,
**And** **Given** пункт, чей `text` — пустая строка, **Then** он показывается как пустое поле ввода, а не
исчезает из списка,
**And** порядок строк совпадает с порядком `items` (не сортируется по `id` и не сортируется по тексту).

**AC2 — Добавление пункта.**
**Given** экран,
**When** пользователь нажимает «Добавить пункт»,
**Then** в `items` добавляется ровно один пункт: `id` — новый ULID, `text` — пустой `Y.Text`,
`checked = false`, позиция — конец списка,
**And** одно нажатие даёт один пункт (повторный рендер, повторное событие и повторное открытие экрана
второго пункта не создают),
**And** новый `id` не совпадает ни с одним живым `id` документа; при совпадении — типизированный отказ
(`CHECKLIST_DUPLICATE_ITEM_ID`, S1), а не второй пункт,
**And** добавление фиксируется не более чем одной строкой `yjs_updates`.

**AC3 — Правка текста посимвольно, без пересоздания пункта.**
**Given** пункт с текстом,
**When** пользователь меняет текст,
**Then** меняется `Y.Text` **этого** пункта: `Y.Map` и `Y.Text` — те же объекты (`===`), `id` и `checked` не
изменяются, число живых пунктов прежнее,
**And** незатронутые участки не переписываются (правка одного символа в середине не заменяет весь текст:
префикс и суффикс сохраняются),
**And** **Given** пустой текст, **Then** пункт остаётся в списке (пустой пункт — не удаление),
**And** на подтверждённое изменение — не более одной строки `yjs_updates`, и `notes.title` от этого не
пишется экраном (заголовок — S4),
**And** правка доступна без сети: экран не делает ни одного сетевого вызова и не ждёт соединения.

**AC4 — Удаление пункта.**
**Given** пункт в списке,
**When** пользователь удаляет его,
**Then** из `items` исчезает ровно один пункт, остальные сохраняют относительный порядок и `id`,
**And** удалённый `id` не появляется снова ни в этой сессии, ни после перезапуска (проверяется на
документе, собранном `snapshot + tail`),
**And** удаление — одна транзакция: одна строка `yjs_updates` на действие, `acked` не ставится (S1).

**AC5 — Read-only по неизвестной схеме не обходится.**
**Given** документ с `meta.schemaVersion = 2`,
**When** экран открывается,
**Then** правка выключена, показывается существующая причина read-only (`SCHEMA_UNSUPPORTED`, тот же
словарь, что у `TEXT`-редактора), и ввод недоступен,
**And** ни одно действие не даёт ни строки `yjs_updates`, ни кадра, документ байт-в-байт прежний,
**And** **Given** документ, не проходящий форму v1 (S1: строковый `text`, неизвестное поле, дубликат `id`),
**Then** экран показывает типизированный отказ чтения (код как есть) и read-only, а не пустой список и не
«починенный» документ (AD-38, AD-43).

**AC6 — Решения в чистых функциях, разметка по словарю `testID`.**
**Given** экран,
**Then** решения принимают чистые функции (`checklistEditorState` — строки, доступность действий, пустое
состояние, отказы; `noteViewState` — режим `checklist`), JSX не решает, что показать, и не ветвится по
кодам ошибок,
**And** разметка содержит `testID` `note-checklist-editor`, `note-checklist-item`,
`note-checklist-item-text`, `note-checklist-item-add`, `note-checklist-item-remove`,
`note-checklist-empty` (литералы — в словаре, страница передаёт ключи),
**And** статический страж `src/test/__tests__/checklistBoundary.test.ts` проверяет: `pages`/`widgets` не
импортируют `@/shared/lib`; `heroui-native` и `StyleSheet.create` — только в `src/shared/ui`; hex — только в
токенах; разметка читает словарь, а не литералы; `editor-web/` не упоминается в срезе чек-листа,
**And** `features/edit-checklist` не импортирует движки и не импортирует другие `features/*`; композиция —
на экране (AD-50).

**AC7 — Гейты, схема и границы.**
**Given** полный прогон,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** схема остаётся v7: новых таблиц, колонок и миграций нет; `SESSION_SCOPED_TABLES` — те же восемь
таблиц (`src/shared/lib/session/wipe.ts:41–50`),
**And** `contracts/`, спина, `transport.ts`, `src/protocol/`, `package.json`, `editor-web/`, `scripts/` — без
diff; новых зависимостей нет,
**And** переписанные ожидания названы с причиной: `noteViewState.test.ts` (новый режим `checklist`),
`scheduleBoundary`-подобный страж страницы (страница получает ещё один компонент),
`steiger.config.ts` (точечное исключение на `features/edit-checklist`, если правило сработает).

## Файлы/пути

- `src/shared/lib/content/document/editability.ts` — **правится**: второй предикат
  `resolveChecklistEditability({noteType, schemaVersion})` (`CHECKLIST` + известная схема → `editable`;
  `SCHEMA_UNSUPPORTED` иначе). `resolveNoteEditability` (`:62–72`) **не меняется** — `TEXT`-редактор
  по-прежнему не включается на чек-листе.
- `src/entities/note/model/noteSession.ts` — **правится**: рядом с `readEditorDocument` (`:1044–1150`)
  появляется порт чек-листа (`readChecklistDocument()` + `applyChecklistMutation(mutation)`), который
  повторяет порядок `:1068–1132`: гейт схемы → предел → `Y.applyUpdate` → enqueue `commitLocalUpdate`;
  тот же `epoch`, тот же `closing`/`active` guard, та же очередь кадров.
- `src/entities/note/model/checklistEditorState.ts` — **новый**: чистая модель (строки, доступность
  действий, `empty`, типизированные отказы чтения, счётчики для диагностики).
- `src/entities/note/model/useChecklistEditor.ts` — **новый**: хук-композиция порта сессии и модели; без
  второго владельца документа (`Y.Doc` остаётся в сессии).
- `src/entities/note/ui/ChecklistEditor.tsx`, `src/entities/note/ui/ChecklistItemRow.tsx` — **новые**:
  разметка строк и списка, `testID`; только обёртки `shared/ui` и семантические токены.
- `src/features/edit-checklist/` — **новый срез** (`index.ts`, `model/checklistActionState.ts`,
  `ui/AddItemButton.tsx`, `ui/ChecklistItemTextInput.tsx`, `ui/ChecklistItemDeleteButton.tsx`): действия
  пользователя, состояния `idle|pending|failed`, вызов порта через публичный API `@/entities/note`.
- `src/pages/note-view/model/noteViewState.ts` — **правится**: режим `checklist` в `NoteViewKind` (`:139`) и
  в `resolveNoteView` (`:237`); read-only и полоска предела (`:216`, `:293–300`) переиспользуются, а не
  дублируются.
- `src/pages/note-view/ui/NoteViewPage.tsx` — **правится**: ветка чек-листа вместо read-only тела
  (`:167–227` — сегодня здесь `NoteBody`/`EditorHost` и полоски), `testID` из словаря.
- `steiger.config.ts` — точечное `fsd/insignificant-slice` для `features/edit-checklist` **с причиной**, если
  правило сработает; `local/pages-no-shared-lib` не ослабляется.
- Тесты: `src/entities/note/model/__tests__/{checklistEditorState,useChecklistEditor}.test.ts` (новые),
  `src/features/edit-checklist/model/__tests__/checklistActionState.test.ts` (новый),
  `src/pages/note-view/model/__tests__/noteViewState.test.ts` (правится),
  `src/test/__tests__/checklistBoundary.test.ts` (новый).

**Где именно сегодняшнее поведение отсутствует (проверено по коду):**

- `src/entities/note/model/noteSession.ts:1044–1150` — порт существует только для `TEXT`: он зовёт
  `resolveNoteEditability` (`:1068–1075`), который для чек-листа даёт `NOTE_TYPE_UNSUPPORTED`; ветки
  чек-листа нет. `:563–567` — тело читается только для `TEXT`.
- `src/entities/note/model/editorBridge.ts:65–79` — мост (WebView) для `CHECKLIST` возвращает `null`;
  закреплено тестом `editorBridge.test.ts:112–117`. Эта стори **не** трогает ни мост, ни его тест: чек-лист
  рисуется нативно.
- `src/pages/note-view/ui/NoteViewPage.tsx:167–227` — ветка read-only (`note.editor === null ||
  !note.editable`) рисует `NoteBody`; третьего режима (`checklist`) нет.
- `src/pages/note-view/model/noteViewState.ts:139` — `NoteViewKind` не знает чек-листа.
- `src/features` — `auth`, `create-note`, `delete-note`, `edit-schedule`, `skip-occurrence`,
  `toggle-checklist-item`, `invite-member`, `resolve-conflict`; среза `edit-checklist` нет.
- `src/entities/note/ui` — `NoteBody`, `NoteTitle`, `NoteConnectionBadge`, `NoteListRow`; списка пунктов с
  действиями нет.

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/entities/note
npx vitest run src/features/edit-checklist
npx vitest run src/pages/note-view
npx vitest run src/test/__tests__/checklistBoundary.test.ts
npx vitest run
npm run ci
```

Разметка и слои (AC6):

```text
Select-String -Path src\pages\note-view\ui\NoteViewPage.tsx -Pattern "note-checklist-editor|note-checklist-item|note-checklist-item-add|note-checklist-item-remove|note-checklist-empty"
Get-ChildItem -Recurse src\pages,src\widgets,src\features\edit-checklist -Include *.ts,*.tsx | Select-String -Pattern "from '@/shared/lib|heroui-native|#[0-9a-fA-F]{3,6}|StyleSheet.create"
Select-String -Path src\entities\note\ui\ChecklistEditor.tsx,src\entities\note\ui\ChecklistItemRow.tsx -Pattern "note-checklist-"
```

Первая и третья — непустые (разметка на месте); вторая обязана быть **пустой** (слои и токены).

Решения в чистых функциях (AC6):

```text
Get-ChildItem -Recurse src\entities\note\model\checklistEditorState.ts,src\pages\note-view\model\noteViewState.ts | Select-String -Pattern "checklist|empty"
Select-String -Path src\features\edit-checklist\model\checklistActionState.ts -Pattern "commitChecklistMutation|applyChecklistMutation|checklistEditorState"
```

JSX не должен звать `applyChecklistMutation` напрямую:

```text
Get-ChildItem -Recurse src\pages\note-view\ui,src\entities\note\ui -Include *.tsx | Select-String -Pattern "applyChecklistMutation|commitChecklistMutation|Y\.Doc|applyUpdate"
```

Команда обязана быть пустой.

Схема и границы:

```text
git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json editor-web scripts
git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json editor-web scripts
Select-String -Path src\shared\lib\storage\migrations\index.ts -Pattern "LATEST_SCHEMA_VERSION"
```

Третья — для отчёта (значение 7, новых файлов миграций нет: `Get-ChildItem src\shared\lib\storage\migrations -Filter 000*.ts`
даёт семь файлов).

## Вне объёма

Перестановка пунктов и запись `checked` (S3), заголовок (S4), офлайн-переотправка и конformance (S5),
сквозной сценарий (S6). Мост WebView и `editor-web` не трогаются вовсе: чек-лист нативный (AD-27,
`editorBridge.test.ts:112` остаётся зелёным). Создание `CHECKLIST`-заметки, вложенные пункты, drag-and-drop,
массовые операции, undo/redo, новые зависимости, правки `contracts/`, спины, `transport.ts`, `src/protocol/`,
`package.json`, миграции и новые таблицы.

Долги, которые эта стори **не** закрывает и не прячет: R7/awareness (в том числе безопасная перестановка при
нескольких писателях — S3 называет риск), вариант B, Q2, долги E4 (цена проверки предела платится и здесь),
Q16-хвост, поиск/вложения/E2EE/web, приёмка на устройстве, Node 22.23.4 против 24.x спины.

## Ссылки на AD

- **AD-27** — владелец контента — нативный `Y.Doc`; WebView — сменное зеркало и в чек-листе не участвует.
- **AD-38** — ошибки типизированы; неизвестное — `Unsupported`; экран показывает код, а не выдуманный текст.
- **AD-41** — три состояния, три владельца: строки — из документа, действия — в React-состоянии, проекция —
  в SQLite; глобального стора не появляется.
- **AD-43** — схема на границе: неизвестная `schemaVersion` выключает правку; документ вне v1 не персистится.
- **AD-50** — слои: модель/UI — `entities/note`, действия — `features/edit-checklist`, экран — существующий
  `pages/note-view`; страница не импортирует движки.
- **AD-52 / AD-53** — только обёртки `shared/ui` и только семантические токены; ни `heroui-native`, ни
  `StyleSheet.create`, ни hex вне `shared/ui`.

## Задачи (чеклист)

- [x] `resolveChecklistEditability` — второй предикат; `resolveNoteEditability` не изменён.
- [x] Порт чек-листа в `noteSession`: гейт, предел, `applyUpdate`, `commitLocalUpdate`, тот же `epoch`.
- [x] `checklistEditorState`: строки, пустое состояние, доступность действий, типизированные отказы.
- [x] `useChecklistEditor`: композиция порта и модели без второго владельца документа.
- [x] `features/edit-checklist`: добавить / править текст / удалить; состояния `idle|pending|failed`.
- [x] `entities/note/ui`: список и строка пункта, `testID` из словаря.
- [x] `noteViewState`: режим `checklist`; страница рисует чек-лист вместо read-only тела.
- [x] Тест «правка не пересоздаёт пункт» (тот же `Y.Map` и `Y.Text`), «пустой пункт не исчезает»,
      «удалённый `id` не возвращается» на документе после `snapshot + tail`.
- [x] Тест «`schemaVersion = 2` → 0 строк, 0 кадров, документ байт-в-байт прежний».
- [x] Статический страж разметки, слоёв и токенов; `steiger.config.ts` — точечно и с причиной.
- [x] Гейты 0; схема v7 и `SESSION_SCOPED_TABLES` не тронуты. Коммит `feat(E9-S2): …` делает разработчик стори.

## Отчёт по сборке

**Старт:** `git rev-parse HEAD` = `61e6e230c7be8f6f8cc35b20993182a0452aba58`, дерево чистое
(`git status --porcelain` пуст). Baseline из шапки стори — `272052c0`; реализация начата с `61e6e23` (коммит
E9-S1, гейт которого подтверждён оркестратором: 220 файлов / 2953 теста).

### Что изменено

**Контентный слой (`src/shared/lib/content`):**

- `document/editability.ts` — **второй** предикат `resolveChecklistEditability({noteType, schemaVersion})`:
  `CHECKLIST` + известная схема → правка пунктов; иначе `NOTE_TYPE_UNSUPPORTED`/`SCHEMA_UNSUPPORTED` (тот же
  словарь). `resolveNoteEditability` не изменён: `TEXT`-редактор на чек-листе по-прежнему не включается.
  Добавлены типы `ChecklistEditability`, `ChecklistEditabilityInput`; обновлена шапка модуля.
- `index.ts` — экспорт предиката и типов.

**`entities/note` (порт и модель):**

- `model/noteSession.ts` — порт чек-листа рядом с портом зеркала: `readChecklistDocument()` отдаёт
  `{noteType, schemaVersion, readItems(), applyChecklistMutation(mutation)}`; запись идёт **той же** дверью
  `commitChecklistMutation` (порт `deps.commitChecklistMutation`, в приложении — с тем же `openDatabase`).
  Гейт «сессия закрыта / чужое поколение» стоит до очереди и повторно в очереди; правки сериализованы
  (`checklistQueue`), чтобы две одновременные не считались от одного состояния. Снимок получил `noteType`,
  `checklistRevision` (экран перечитывает пункты по нему) и `checklistReadOnlyReason`; отказ чтения — код как
  есть, документ не «чинится». Заголовок не пересчитывается: `commitLocalUpdate` зовётся без `doc` (S4).
- `model/checklistEditorState.ts` — **новый**: чистая модель (`items`/`refused`/`unavailable`), строки с
  `position` в порядке документа, `counts`, `empty`, `readOnlyReason`, `refusalCode`/`refusalText`, три
  boolean доступности действий.
- `model/checklistMutations.ts` — **новый**: построители трёх мутаций (`insertItem`, `setItemText`,
  `removeItemById`). Срез действий движок не импортирует (AD-50).
- `model/useChecklistEditor.ts` — **новый**: `createChecklistEditor(document, noteType)` — тестируемая
  композиция; `useChecklistEditor` — `useMemo` над ней.
- `ui/ChecklistEditor.tsx`, `ui/ChecklistItemRow.tsx` — **новые**: список/пустое состояние/отказ чтения и
  раскладка строки; словарь `CHECKLIST_EDITOR_TEST_IDS` (`editor`/`item`/`empty`) и тексты; только обёртки
  `shared/ui`.
- `model/useOpenNote.ts` — порт в результате хука (`checklist`, пересоздаётся по `checklistRevision`) и
  проводка двери `commitChecklistMutation`.
- `index.ts` — публичный API: хук, композиция, модель, типы порта, разметка, словари.

**`features/edit-checklist` — новый срез:**

- `model/checklistActionState.ts` — `idle|pending|failed`, `canRunChecklistAction` (три boolean модели),
  `checklistActionStatus` (исход порта → состояние; код как есть), словарь текстов.
- `ui/AddItemButton.tsx`, `ui/ChecklistItemTextInput.tsx`, `ui/ChecklistItemDeleteButton.tsx` — действия;
  `inFlight`-ref гасит повтор до ре-рендера; текст подтверждается по `onBlur`/`onSubmitEditing`, а не на каждый
  символ (иначе сто букв дали бы сто строк `yjs_updates`); `testID` — пропсами из словаря страницы.
- `index.ts` — публичный API среза.

**`shared/ui`:**

- `input/Input.tsx` — добавлен проброс `onBlur` (нужен подтверждению текста; обёртка — место проброса пропа
  `TextInput`). Других изменений в `shared/ui` нет.

**Экран (`pages/note-view`):**

- `model/noteViewState.ts` — вид `checklist` (по `noteType`), входы `noteType` и `checklistReadOnlyReason`;
  полоска read-only и полоска предела — из существующих словарей, «Заметка пуста» у чек-листа не показывается
  (у него своё пустое состояние).
- `ui/NoteViewPage.tsx` — ветка чек-листа; словарь `CHECKLIST_ACTION_TEST_IDS` (`add`/`text`/`remove`); полоски
  предела/read-only вынесены в общий локальный `NoteViewStripes` (один `testID` на три вида).

**`steiger.config.ts`** — точечное `fsd/insignificant-slice: off` для `src/features/edit-checklist/**` с
причиной; `local/pages-no-shared-lib` остаётся `error`.

### Переписанные ожидания и причины

1. `src/pages/note-view/model/__tests__/noteViewState.test.ts` — **названо в стори**: вход `resolveNoteView`
   получил обязательные `noteType` и `checklistReadOnlyReason` (вид `checklist` выбирается по типу заметки), а
   список видов пополнился `'checklist'`. Хелпер `input()` дополнен значениями `TEXT`/`null`, добавлены шесть
   кейсов чек-листа (вид, заголовок, та же полоска read-only, та же полоска предела, `TEXT` не получает режим,
   без документа — загрузка). Ни одно старое утверждение не ослаблено.
2. `src/shared/lib/content/document/__tests__/editability.test.ts` — добавлена группа второго предиката
   (включая «старый не ослаблен»); существующие ожидания не менялись.
3. `src/test/editor/readOnly.test.ts` **не переписывался**: требование «ровно одно вхождение
   `note-view-editor-read-only`» выполнено вынесением полосок в `NoteViewStripes`, а не правкой стража.
4. `src/entities/note/model/__tests__/noteSession.test.ts` и `src/test/local-edit/localEdit.test.ts` **не
   менялись**: дверь записи чек-листа — необязательный порт `deps.commitChecklistMutation`, поэтому старые
   харнессы остаются валидными (отсутствие порта = чек-лист read-only, второй путь не появляется).

### Гейты и числа (стенд Windows, Node v22.23.4, yjs 13.6.33)

| Гейт | Код | Числа |
| --- | --- | --- |
| `npx tsc --noEmit` | 0 | — |
| `npx oxlint` | 0 | 0 warnings / 0 errors, 568 файлов |
| `npx steiger ./src` | 0 | «No problems found» |
| `npx vitest run src/entities/note` | 0 | 21 файл / 269 тестов |
| `npx vitest run src/features/edit-checklist` | 0 | 1 файл / 10 тестов |
| `npx vitest run src/pages/note-view` | 0 | 2 файла / 41 тест |
| `npx vitest run src/test/__tests__/checklistBoundary.test.ts` | 0 | 1 файл / 17 тестов |
| `npx vitest run` | 0 | **224 файла / 3018 тестов** (baseline 220 / 2953: +4 файла, +65 тестов) |
| `npm run ci` | 0 | 224 файла / 3018 тестов |

Стражи «Проверки» (пути к спине — исправленные, `ARCHITECTURE-SPINE.md` в корне нет):

- шесть `testID` в `NoteViewPage.tsx` — **непусто** (строки 59–61);
- `src/pages`, `src/widgets`, `src/features/edit-checklist` на `from '@/shared/lib`/`heroui-native`/
  `StyleSheet.create`/hex — **пусто**;
- `note-checklist-` в `ChecklistEditor.tsx`/`ChecklistItemRow.tsx` — **непусто** (строки 34–36);
- JSX на `applyChecklistMutation|commitChecklistMutation|Y.Doc|applyUpdate` — **пусто**;
- `git diff --stat`/`git status --porcelain` по `contracts`, спине, `src/shared/api/transport.ts`,
  `src/protocol`, `package.json`, `editor-web`, `scripts` — **пусто**;
- схема — v7 (семь файлов миграций, `LATEST_SCHEMA_VERSION` из `MIGRATIONS`), `SESSION_SCOPED_TABLES` — те же
  восемь таблиц (полный прогон зелёный).

### Отклонения и открытые вопросы

1. **Дверь записи — необязательный порт.** `deps.commitChecklistMutation?` вместо обязательного поля: иначе
   пришлось бы править четыре существующих харнесса `NoteSessionDeps` (два в `noteSession.test.ts`, один в
   `localEdit.test.ts`), а это не предмет стори. Следствие названо: без порта `readChecklistDocument()`
   возвращает `null`, модель — `unavailable`, экран read-only. В приложении порт всегда подключён
   (`useOpenNote`), а второго пути записи от этого не появляется — его просто нет.
2. **`SESSION_CLOSED`** — код отказа порта; имя и смысл уже есть в этом модуле (`NoteMirrorRefusalCode`).
   Новых контрактных кодов не введено.
3. **Коды отказа чтения.** `ChecklistSchemaError` уходит наружу своим кодом; структурный отказ (корень `items`
   другого типа Yjs, читается исключением) отображается в `DOCUMENT_SCHEMA_INVALID` — тот же код, которым
   отвечает дверь S1 на такой документ. Это не маппинг неизвестного кода, а один типизированный исход для
   документа вне v1.
4. **Два словаря `testID`.** Список/строка/пустое состояние — `CHECKLIST_EDITOR_TEST_IDS` в `entities/note`;
   действия страницы — `CHECKLIST_ACTION_TEST_IDS` на странице. Все шесть `testID` AC6 объявлены в словарях,
   литералов в JSX нет (страж). Один словарь на два слоя потребовал бы импорта страницы в сущность.
5. **`checklistEditable` убран из снимка** после саморевью: поле никем не читалось, а доступность считает
   модель. Причину read-only несёт `checklistReadOnlyReason`.
6. **`Input` получил `onBlur`** — единственная правка `shared/ui` вне новых файлов; без неё подтверждение
   текста терялось бы при уходе с поля без «готово» на клавиатуре.
7. **`checked` только отображается.** Режим авторитета (overlay/document) — S3; второй резолвер не заведён,
   запись `checked` отсутствует.
8. **Что не проверено и почему.** Жест на устройстве (набор текста, IME, blur) — приёмка S6: рендерера в
   стеке нет, тест-рендереры запрещены. «Одно нажатие — один пункт» доказано моделью (`pending` выключает
   действие), `inFlight`-ref и строкой `yjs_updates` на SQLite, но не рендером.
9. **Вне объёма S2 не делалось:** перестановка и `checked` (S3), заголовок (S4), офлайн-переотправка/read-only
   conformance (S5), сквозной сценарий (S6), `CREATE_NOTE`, WebView/`editor-web`, новые зависимости, схема и
   контракт.

