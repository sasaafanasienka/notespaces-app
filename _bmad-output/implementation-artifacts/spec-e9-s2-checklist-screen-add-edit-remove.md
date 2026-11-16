---
title: 'E9-S2 — Экран чек-листа: добавить, править текст, удалить'
type: 'feature'
created: '2026-11-16'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: '61e6e230c7be8f6f8cc35b20993182a0452aba58'
context:
  - '_bmad-output/implementation-artifacts/epic-9-checklist/stories/E9-S2-checklist-screen-add-edit-remove.md'
  - '_bmad-output/implementation-artifacts/epic-9-context.md'
  - '_bmad-output/implementation-artifacts/spec-e9-s1-items-element-and-single-write-door.md'
  - '_bmad-output/planning-artifacts/epic-9-checklist/epics.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** у `CHECKLIST`-заметки нет экрана: пункты читаются, но добавить, поправить текст или удалить их
нечем. Правка пункта обязана идти той же дверью записи, что и всё остальное (`commitChecklistMutation`), а
решения экрана — жить в чистых функциях, потому что рендерера в стеке нет.

**Approach:** рядом с портом зеркала (`readEditorDocument`) появляется порт чек-листа
(`readChecklistDocument()` + `applyChecklistMutation(mutation)`), повторяющий порядок схемы/предела/
`applyUpdate`/`commitLocalUpdate`; решения экрана — в чистой `checklistEditorState` (строки в порядке
документа, пустое состояние, доступность действий, типизированные отказы чтения) и `noteViewState` (режим
`checklist`); действия пользователя — в новом срезе `features/edit-checklist`; разметка — по словарю `testID`.

## Boundaries & Constraints

**Always:** `CHECKLIST` получает свой предикат `resolveChecklistEditability` (`resolveNoteEditability` не
меняется — `TEXT`-редактор по-прежнему не включается на чек-листе). Одна дверь записи: экран и срез зовут
только порт, порт — только `commitChecklistMutation`; `commitLocalUpdate` вызывается **без** `doc` (заголовок
— S4). `checked` строка только отображает из ридера; переключателя и записи `checked` нет (S3). Пустой
`items` — состояние `checklist-empty`, не ошибка; пункт с пустым текстом остаётся строкой. Неизвестная
`schemaVersion` — read-only (`SCHEMA_UNSUPPORTED`, тот же словарь) и ноль строк/кадров; документ вне v1 —
типизированный отказ чтения кодом как есть и read-only. Схема v7, `SESSION_SCOPED_TABLES` — те же восемь
таблиц; никаких миграций. Слои: модель и UI — `entities/note`, действия — `features/edit-checklist`, экран —
существующий `pages/note-view`; `pages`/`widgets` не импортируют `shared/lib`; `heroui-native` и
`StyleSheet.create` — только `src/shared/ui`; hex — только в токенах. Числа — только существующие константы;
предел читается `readLocalDocumentLimit`, новый литерал не появляется. Логи без контента (AD-39).

**Never:** перестановка пунктов и запись `checked` (S3), правило и писатель заголовка (S4), переотправка
хвоста/read-only-конformance сверх существующего (S5), сквозной сценарий (S6); мост WebView, `editor-web/`,
`contracts/`, спина, `src/shared/api/transport.ts`, `src/protocol/`, `package.json`, `scripts/`; outbox,
`CREATE_NOTE`, расписания, workspace и приглашения; новые зависимости, тест-рендереры, drag-and-drop,
state-менеджеры; второй путь записи Yjs (`Y.applyUpdate`, `appendUpdate` из UI или среза); второй резолвер
авторитета `checked`; второй литерал предела; литералы `testID` в JSX вместо словаря; ослабление
`local/pages-no-shared-lib`.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|---|---|---|---|
| ITEMS_ORDER | `items` из трёх пунктов | три строки в порядке документа, `id`/`text`/`checked` из ридера | — |
| EMPTY_ROOT | `items` пуст или корня нет | `checklist-empty` с действием «Добавить пункт» | не ошибка |
| EMPTY_TEXT_ROW | пункт с `Y.Text('')` | строка остаётся, поле ввода пустое | — |
| ADD_ITEM | «Добавить пункт» | один пункт в конце: новый ULID, пустой `Y.Text`, `checked = false`; ≤1 строки `yjs_updates` | дубликат `id` — `CHECKLIST_DUPLICATE_ITEM_ID` |
| EDIT_TEXT | `"abc"` → `"abXc"` | тот же `Y.Map`/`Y.Text`, `id`/`checked` прежние, число пунктов то же; ≤1 строки | — |
| REMOVE_ITEM | удаление среднего | исчез ровно один, порядок и `id` остальных сохранены; `acked` не ставится | — |
| REMOVED_ID_STAYS_GONE | документ, собранный `snapshot + tail` | удалённого `id` нет | — |
| SCHEMA_UNKNOWN | `meta.schemaVersion = 2` | правка выключена, причина `SCHEMA_UNSUPPORTED`, ввода нет | 0 строк, 0 кадров, документ байт-в-байт прежний |
| DOCUMENT_SHAPE | строковый `text`, лишнее поле, дубликат `id` | типизированный отказ чтения кодом как есть, read-only | `CHECKLIST_UNSUPPORTED_TEXT` / `CHECKLIST_UNSUPPORTED_ITEM` / `CHECKLIST_DUPLICATE_ITEM_ID` |
| SESSION_CLOSED | порт после `deactivate` | отказ до записи | `SESSION_CLOSED`, ни строки, ни кадра |

</frozen-after-approval>

## Code Map

- `src/shared/lib/content/document/editability.ts` — добавляется второй предикат `resolveChecklistEditability`; `resolveNoteEditability` (`:62–72`) не меняется.
- `src/shared/lib/content/index.ts` — экспорт предиката и типов.
- `src/entities/note/model/noteSession.ts` — порт чек-листа рядом с `readEditorDocument` (`:1044–1150`): `readChecklistDocument()`; те же `closing`/`active`, `epoch`, схема, тот же `commitChecklistMutation`; новые поля снимка (`noteType`, `checklistRevision`, `checklistEditable`, `checklistReadOnlyReason`), `publish` сравнивает их.
- `src/entities/note/model/checklistEditorState.ts` — новый: чистая модель строк/пустого состояния/доступности/отказов чтения.
- `src/entities/note/model/checklistMutations.ts` — новый: построители трёх мутаций (`insertItem`/`setItemText`/`removeItemById` из `shared/lib/content`), чтобы срез действий не импортировал движок.
- `src/entities/note/model/useChecklistEditor.ts` — новый: композиция порта и модели; действия `addItem`/`setItemText`/`removeItem` возвращают типизированный исход.
- `src/entities/note/ui/ChecklistEditor.tsx`, `src/entities/note/ui/ChecklistItemRow.tsx` — новые: список и строка; `testID` из словаря (словарь живёт здесь же), только обёртки `shared/ui`.
- `src/entities/note/index.ts` — публичный API: хук, модель, типы порта, словарь строки.
- `src/features/edit-checklist/` — новый срез: `index.ts`, `model/checklistActionState.ts` (чистые планы `idle|pending|failed`), `ui/AddItemButton.tsx`, `ui/ChecklistItemDeleteButton.tsx`; текст пункта — `entities/note/ui/ChecklistItemRow` + `shared/ui` Input (ввод — часть строки, а не отдельный срез).
- `src/pages/note-view/model/noteViewState.ts` — режим `checklist` в `NoteViewKind` и `resolveNoteView`; `readOnlyText` для чек-листа — из того же словаря причин.
- `src/pages/note-view/ui/NoteViewPage.tsx` — ветка чек-листа вместо read-only тела (`:167–227`); словарь `testID` действий объявлен здесь (страница — точка композиции и передаёт ключи).
- `steiger.config.ts` — точечное `fsd/insignificant-slice` для `features/edit-checklist` с причиной.
- Тесты: `src/entities/note/model/__tests__/{checklistEditorState,useChecklistEditor}.test.ts`, `src/features/edit-checklist/model/__tests__/checklistActionState.test.ts`, `src/pages/note-view/model/__tests__/noteViewState.test.ts`, `src/test/__tests__/checklistBoundary.test.ts`.
- Не трогать: `editorBridge.ts` и `editorBridge.test.ts`, `resolveNoteEditability`, `scheduleBoundary.test.ts` (кроме обновления ожиданий страницы, если понадобится), путь overlay E7.

## Tasks & Acceptance

**Execution:**
- [x] `src/shared/lib/content/document/editability.ts` — `resolveChecklistEditability` + типы; старый предикат не изменён.
- [x] `src/entities/note/model/noteSession.ts` — порт чек-листа, поля снимка, `readChecklistDocument()`, отказы без записи.
- [x] `src/entities/note/model/checklistEditorState.ts` — строки, пустое состояние, доступность, отказы чтения, счётчики.
- [x] `src/entities/note/model/checklistMutations.ts` — три построителя мутаций в порядке документа.
- [x] `src/entities/note/model/useChecklistEditor.ts` — композиция порта и модели, действия.
- [x] `src/entities/note/ui/{ChecklistEditor,ChecklistItemRow}.tsx` — разметка, словарь `testID`, `shared/ui`.
- [x] `src/features/edit-checklist/**` — `idle|pending|failed`, кнопки «Добавить»/«Удалить», тексты без литералов в JSX.
- [x] `src/pages/note-view/**` — режим `checklist`, ветка экрана, `testID` из словарей.
- [x] `steiger.config.ts` — точечное исключение с причиной.
- [x] Тесты: модель, порт на настоящем `Y.Doc` и SQLite, состояния действий, режим экрана, статический страж.
- [x] Гейты 0, границы без diff, отчёт в файле стори, один коммит `feat(E9-S2): …`.

**Acceptance Criteria:**
- Given `CHECKLIST` с известной схемой, when экран открыт, then строки в порядке `items` с `id`/`text`/`checked` из ридера, пустой `items` — состояние «Добавить пункт», пустой текст остаётся строкой.
- Given нажатие «Добавить пункт», when порт применён, then ровно один пункт в конце с новым ULID/пустым `Y.Text`/`checked = false` и не более одной строки `yjs_updates`.
- Given правка текста, when она подтверждена, then тот же `Y.Map`/`Y.Text`, префикс и суффикс сохранены, `id`/`checked`/число пунктов прежние, `notes.title` не пишется.
- Given удаление, when оно подтверждено, then исчез ровно один пункт, порядок сохранён, `acked` не ставится, удалённый `id` не возвращается и после `snapshot + tail`.
- Given `schemaVersion = 2`, when экран открыт, then правка выключена с причиной `SCHEMA_UNSUPPORTED`, ни одного действия, ни строки, ни кадра, документ байт-в-байт прежний.
- Given документ вне v1, when экран открыт, then отказ чтения кодом как есть и read-only, без «починки».
- Given гейты, when полный прогон, then `tsc`/`oxlint`/`steiger`/`vitest run`/`npm run ci` — 0, схема v7, границы без diff.

## Implementation Notes

Сделано (все пути — от корня проекта):

- `src/shared/lib/content/document/editability.ts` — второй предикат `resolveChecklistEditability` +
  `ChecklistEditabilityInput`/`ChecklistEditability`; `resolveNoteEditability` не изменён (доказано тестом
  «старый предикат не ослаблен»).
- `src/shared/lib/content/index.ts` — экспорт предиката и типов.
- `src/entities/note/model/noteSession.ts` — порт чек-листа: `readChecklistDocument()` (`noteType`,
  `schemaVersion`, `readItems()`, `applyChecklistMutation(mutation)`); дверь приходит портом
  `deps.commitChecklistMutation` (контроллер не открывает базу сам), в приложении — `commitChecklistMutation`
  с тем же `openDatabase`; гейт сессии/`epoch` проверяется дважды (до очереди и в самой очереди после
  ожидания); правки пунктов сериализованы (`checklistQueue`). Снимок получил `noteType`, `checklistRevision`,
  `checklistReadOnlyReason`; `publish` их сравнивает.
- `src/entities/note/model/checklistEditorState.ts` — чистая модель: три вида (`items`/`refused`/`unavailable`),
  строки с `position`, `counts`, `empty`, `readOnlyReason`, `refusalCode`/`refusalText` (код как есть),
  `canAdd`/`canEditText`/`canRemove`.
- `src/entities/note/model/checklistMutations.ts` — построители трёх мутаций (`insertItem`, `setItemText`,
  `removeItemById`); «пункт не найден» — отсутствие правки, а не выдуманный код.
- `src/entities/note/model/useChecklistEditor.ts` — `createChecklistEditor(document, noteType)` (тестируемая
  композиция) + `useChecklistEditor` = `useMemo` над ней.
- `src/entities/note/ui/ChecklistEditor.tsx` — список, пустое состояние, отказ чтения, словарь
  `CHECKLIST_EDITOR_TEST_IDS` (`editor`/`item`/`empty`) и текстов; строка приходит функцией (композиция на
  странице).
- `src/entities/note/ui/ChecklistItemRow.tsx` — раскладка строки (`text`, `actions` — пропсы).
- `src/entities/note/index.ts` — публичный API: хук, композиция, модель, типы порта, разметка, словари.
- `src/features/edit-checklist/` — `index.ts`, `model/checklistActionState.ts` (`idle|pending|failed`,
  `canRunChecklistAction`, `checklistActionStatus`, словарь текстов), `ui/AddItemButton.tsx`,
  `ui/ChecklistItemTextInput.tsx` (черновик + подтверждение по `onBlur`/`onSubmitEditing`),
  `ui/ChecklistItemDeleteButton.tsx`.
- `src/shared/ui/input/Input.tsx` — проброс `onBlur` (нужен подтверждению текста; обёртка и есть место
  проброса пропа `TextInput`).
- `src/pages/note-view/model/noteViewState.ts` — вид `checklist`, входы `noteType` и `checklistReadOnlyReason`;
  полоска read-only и предел — из тех же словарей.
- `src/pages/note-view/ui/NoteViewPage.tsx` — ветка чек-листа, словарь `CHECKLIST_ACTION_TEST_IDS`
  (`add`/`text`/`remove`), общий компонент полосок `NoteViewStripes` (один `testID` на три вида).
- `steiger.config.ts` — точечное `fsd/insignificant-slice: off` для `src/features/edit-checklist/**` с причиной.
- Тесты: `src/entities/note/model/__tests__/checklistEditorState.test.ts` (11),
  `.../useChecklistEditor.test.ts` (17, настоящий `Y.Doc` + настоящая SQLite),
  `src/features/edit-checklist/model/__tests__/checklistActionState.test.ts` (10),
  `src/pages/note-view/model/__tests__/noteViewState.test.ts` (+6 кейсов чек-листа),
  `src/shared/lib/content/document/__tests__/editability.test.ts` (+4 кейса второго предиката),
  `src/test/__tests__/checklistBoundary.test.ts` (17, статический страж).

Решения по ходу:

- Мутации строятся на слое сущности, а не в срезе действий: `features/edit-checklist` не импортирует движок
  (AD-50), и это проверяется сканом.
- Подтверждение текста — не на каждый символ: иначе сто букв дали бы сто строк `yjs_updates`. `Y.Text`
  меняется минимальным diff, `id`/`checked`/объекты сохраняются (S1).
- Порт создаётся только для `CHECKLIST` и при подключённой двери; иначе `readChecklistDocument()` → `null`,
  модель → `unavailable`, экран read-only. Тихой записи в обход двери нет: её просто не существует.
- `Input` получил `onBlur` — иначе подтверждение терялось бы при уходе с поля без «готово» на клавиатуре.

## Spec Change Log

## Review Triage Log

Саморевью (субагенты на этой глубине делегирования недоступны, depth = 0): три роли — «слепой охотник» за
пропущенным, «охотник за краевыми случаями», «проверяющий пробелы доказательств» — пройдены по diff
(`git diff` вместе с untracked, 26 файлов) и по коду. Находки проверены по файлам и строкам; вердикты и
маршруты ниже.

| Находка | Вердикт | Доказательство / что сделано |
|---|---|---|
| Правка, ждавшая в очереди, исполняется после `deactivate()` — документ уже уничтожен (`doc.destroy()`), а гейт проверялся только до очереди | medium, patch (применено) | В `run()` добавлена повторная проверка `session.closing`/`active`/`epoch`: правка отбрасывается до обращения к документу. Тест «правка, ждавшая очереди, после закрытия сессии не применяется» (две правки в очередь → `deactivate` → обе `SESSION_CLOSED`, 0 строк, 0 кадров). |
| `NoteSessionView.checklistEditable` публикуется, но никем не читается — мёртвая поверхность и второе вычисление того же предиката | low, patch (применено) | Поле и его публикация удалены; причину read-only несёт `checklistReadOnlyReason`, а доступность действий считает модель (`checklistEditorState`) по тому же предикату. `tsc`/`steiger` после удаления — 0. |
| Подтверждение текста по `onBlur` и `onSubmitEditing` может дать две записи одного значения | false | Вторая запись — `setItemText` в то же значение: дверь видит апдейт без структур и delete set и возвращает `{seq: null}` без строки и кадра (тест «правка в то же значение не пишет строку»). Плюс `inFlight`-ref в компоненте. |
| `readItems()` вызывается во время рендера (в `createChecklistEditor`) — чтение живого `Y.Doc` в React-рендере | false | Чтение чистое: ни транзакции, ни записи (`readChecklistItemsWithChecked` только обходит `items`), отказ ловится в `readChecklistDocumentItems`. Порт пересоздаётся по `checklistRevision`, а не по таймеру. |
| Неизвестная ошибка чтения маппится в `DOCUMENT_SCHEMA_INVALID` — «неизвестное не маппится» (AD-38) | low, принято с обоснованием | Это не неизвестный код контракта, а документ вне формы v1: корень `items`, созданный другим типом Yjs, читается исключением, и дверь S1 отвечает тем же кодом. Альтернатива (проброс исключения) уронила бы рендер; код остаётся закрытым словарём. |
| Два словаря `testID` (список — `entities/note`, действия — страница) вместо одного | low, принято | Словарь живёт у владельца разметки; все шесть `testID` AC6 объявлены в словарях, литералов в JSX нет — это проверяет `checklistBoundary.test.ts`. Один словарь на два слоя означал бы импорт страницы в сущность. |
| «Одно нажатие — один пункт» доказано чистой функцией и `inFlight`-ref, рендером не проверено (рендерера нет) | maybe-false, принято | Компонентного доказательства в стеке быть не может (`react-test-renderer`/`@testing-library` отсутствуют, добавлять запрещено). Доказано: модель выключает действие в `pending` (тест), ref гасит повтор до ре-рендера, а дверь пишет ровно одну строку на действие (тест на SQLite). Непроверенным остаётся жест на устройстве — это приёмка S6. |
| `checklistReadOnlyReason === 'NOTE_TYPE_UNSUPPORTED'` для вида `checklist` недостижим | false | Предикат тотален и обязан отвечать на любой вход; недостижимая ветка — свойство типа, а не дефект. Полоска показывается только для `SCHEMA_UNSUPPORTED`. |
| Ветка чек-листа повторяет разметку полосок предела/read-only (дублирование `testID`) | medium, patch (применено) | Вынесено в `NoteViewStripes`: один `testID` на три вида, страж `src/test/editor/readOnly.test.ts` (ровно одно вхождение) остался зелёным без переписывания ожидания. |
| `SESSION_CLOSED` — новый код отказа порта | false | Это не новый код контракта: имя уже существует в `NoteMirrorRefusalCode` этого же модуля и означает ровно «сессии нет». В словарь добавлен только он плюс существующие `ContentErrorCode`; неизвестное в известное не превращается. |

Loopback не потребовался: `intent_gap`/`bad_spec` не найдено, все patch-находки исправлены в этом же проходе.

## Design Notes

Порт чек-листа не переписывает порядок двери записи, а **зовёт** её: `applyChecklistMutation` строит мутацию
(кто именно меняется) и отдаёт `commitChecklistMutation` (схема → generation → предел → `applyUpdate` →
`commitLocalUpdate`). Поэтому «второго пути Yjs» нет даже у UI: он не видит ни `Y.Doc`, ни `applyUpdate`.
Отказы порта — коды двери плюс `SESSION_CLOSED` (сессия закрыта: строка хвоста пережила бы документ), и ни
один из них не оставляет ни строки, ни кадра.

`checked` в S2 — только отображение: модель берёт его из `readChecklistItemsWithChecked` (ридер с `checked`),
но не пишет и не переключает; авторитет режима — S3.

## Verification

**Commands:**
- `npx tsc --noEmit` — код 0.
- `npx oxlint` — код 0, 0 warnings / 0 errors, 568 файлов.
- `npx steiger ./src` — код 0, «No problems found».
- `npx vitest run` — код 0, **224 файла / 3018 тестов** (baseline 220 / 2953: +4 файла, +65 тестов).
- `npm run ci` — код 0, 224 файла / 3018 тестов.
- Точечно: `npx vitest run src/entities/note` (21 файл / 269 тестов), `src/features/edit-checklist` (1/10),
  `src/pages/note-view` (2/41), `src/test/__tests__/checklistBoundary.test.ts` (1/17),
  `src/shared/lib/content/document/__tests__/editability.test.ts` (1/15), `src/test/editor` (12/133).

**Стражи «Проверки» стори:**

- `Select-String src\pages\note-view\ui\NoteViewPage.tsx` по шести `testID` — **непусто** (словарь
  `CHECKLIST_ACTION_TEST_IDS`, строки 59–61);
- `Select-String` по `src/pages`, `src/widgets`, `src/features/edit-checklist` на
  `from '@/shared/lib`/`heroui-native`/`StyleSheet.create`/hex — **пусто**;
- `Select-String src\entities\note\ui\ChecklistEditor.tsx,ChecklistItemRow.tsx` по `note-checklist-` — **непусто**
  (словарь `CHECKLIST_EDITOR_TEST_IDS`, строки 34–36);
- решения в чистых функциях — непусто (`checklistEditorState`, `noteViewState` с `'checklist'`,
  `checklistActionState` ссылается на `ChecklistEditorState`);
- JSX (`src/pages/note-view/ui`, `src/entities/note/ui`) на `applyChecklistMutation|commitChecklistMutation|Y.Doc|applyUpdate` — **пусто**;
- `git diff --stat`/`git status --porcelain` по `contracts`, спине, `src/shared/api/transport.ts`,
  `src/protocol`, `package.json`, `editor-web`, `scripts` — **пусто**;
- схема: `LATEST_SCHEMA_VERSION` = 7 (`MIGRATIONS` = `0001…0007`, семь файлов миграций), `SESSION_SCOPED_TABLES` —
  те же восемь таблиц (зелёные `migrations.test.ts`/`testInfrastructure.test.ts`).

**Результат прогона (2026-11-16, стенд Windows / Node v22.23.4, yjs 13.6.33):** все гейты код 0, все стражи
пусты/непусты как требуется; логи без контента (в срезе нет ни одного `console.*`).
