---
title: 'E4-S4 — схема на границе: read-only и запрет персиста'
type: 'feature'
created: '2026-11-13'
status: 'done'
baseline_commit: '64797ce8375367c6da48d7f7de0339eb1bda7224'
route: 'dispatch'
review_loop_iteration: 0
context:
  - '{project-root}/_bmad-output/implementation-artifacts/epic-4-editor/stories/E4-S4-schema-boundary-read-only.md'
  - '{project-root}/_bmad-output/implementation-artifacts/epic-4-context.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** S3 сделал путь правки боевым: `applyMirrorUpdate` применяет апдейт зеркала к нативному `Y.Doc`
и сразу отдаёт его `commitLocalUpdate` («строка в `yjs_updates` → `sendUpdate`»). Проверки схемы на этом
пути нет. Поэтому документ с неизвестной `meta.schemaVersion` (например 2) или документ вне схемы v1 либо
принимается как v1, либо пишется в tail и уходит в сокет — «как получилось». Редактор при этом уже не
монтируется (гейт S2), но живая правка этим не защищена, а пользователю нечем объяснить, почему ввод
выключен: полоски read-only в экране нет.

**Approach:** предикат редактируемости живёт в публичном API контентного слоя и читает версию схемы только
через `readDocumentShape`/`DOCUMENT_SCHEMA_VERSION`; контроллер сессии публикует `editable`/`readOnlyReason`
и пересчитывает их на каждом изменении документа; перед `Y.applyUpdate` зеркала стоит типизированный отказ
`SCHEMA_UNSUPPORTED` (0 строк, 0 кадров, документ не изменён); экран показывает существующую
полоску-паттерн `note-view-editor-read-only` с текстом из существующего словаря причин.

## Boundaries & Constraints

**Always:** владелец контента — нативный `Y.Doc` (AD-27); отказ стоит **до** применения апдейта и **до**
`commitLocalUpdate`, поэтому 0 строк в `yjs_updates` и 0 кадров в сокете; версия схемы — только
`DOCUMENT_SCHEMA_VERSION` через `readDocumentShape` (второй литерал запрещён, тест-скан доказывает);
`editable`/`readOnlyReason` считает предикат контентного слоя, а не экран (AD-50: `pages` не импортируют
`shared/lib`); причина read-only — эфемерное состояние экрана, в SQLite не пишется (AD-41); отказы
типизированы кодом, не строкой (AD-38); чужой апдейт при read-only применяется по существующим правилам
(AD-55); `CHECKLIST` и недоступный WebView — нативный read-only без крэша (FR11, UX-DR4); тесты без сети,
WebView не поднимается, реальных таймеров нет (NFR2); ни текста, ни байтов, ни base64 в логах (AD-39).

**Never:** миграция схемы v1 → v2 (её нет); автоматический rebase и «исправление» generation или схемы
(AD-35); серверная валидация; правки `contracts/`, `ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts`,
`src/protocol/`, `steiger.config.ts`, `editor-web/`, `src/widgets/**`; `outgoing.ts`-координатор; outbox,
`sync/push`/`sync/pull`, change feed, purge, предел документа (S5), checklist-редактор, awareness,
undo/redo; второй экран, вторая кнопка, второй текст причины; новые зависимости; логирование контента.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| SCHEMA_V2_OPEN | документ `meta.schemaVersion = 2`, `TEXT` | текст читается, `editable = false`, `readOnlyReason = SCHEMA_UNSUPPORTED`, вид `content`, полоска `note-view-editor-read-only` | — |
| SCHEMA_V2_EDIT | тот же документ, апдейт зеркала | отказ `SCHEMA_UNSUPPORTED`; 0 строк `yjs_updates`, 0 кадров, `Y.Doc` не изменён | типизированный код, без исключения и без лога |
| SHAPE_INVALID | документ вне схемы v1 (посторонний корень, `body` у `CHECKLIST`, нет `meta`) | `editable = false`; документ уже отвергнут bootstrap'ом (`applyNoteContent`) и в tail этим путём не попадает | `SCHEMA_UNSUPPORTED` (для `TEXT`) |
| CHECKLIST_NOTE | `notes.type = CHECKLIST`, схема v1 | `editable = false`, `readOnlyReason = null` — нативный read-only без полоски, без крэша | `NOTE_TYPE_UNSUPPORTED` на пути правки (порт моста не создаётся) |
| SCHEMA_V1_TEXT | документ схемы v1, `TEXT` | `editable = true`, `readOnlyReason = null`, правка идёт путём S3 | — |
| REMOTE_WHILE_READ_ONLY | read-only по схеме, чужой апдейт из сокета | апдейт применяется по существующим правилам (чтение), `editable` пересчитывается по новому документу | правка пользователя остаётся выключенной |
| SESSION_CLOSED | сессия закрыта, апдейт зеркала | не применяется, не персистится, не отправляется | код `SESSION_CLOSED` |

</frozen-after-approval>

## Code Map

- `src/shared/lib/content/document/schema.ts` — `DOCUMENT_SCHEMA_VERSION = 1` (единственный литерал) и
  `readDocumentShape`/`readDocumentSchemaVersion`; не меняется, переиспользуется.
- `src/shared/lib/content/document/editability.ts` — новый чистый модуль: `resolveNoteEditability({noteType,
  schemaVersion})` → `{editable, reason}`; `reason: 'SCHEMA_UNSUPPORTED' | 'NOTE_TYPE_UNSUPPORTED' | null`.
  `readDocumentShape` не дублируется: версия приходит снаружи.
- `src/shared/lib/content/document/index.ts`, `src/shared/lib/content/index.ts` — публикация предиката и типа
  причины (AD-50): страница получит их только через `entities/note`.
- `src/entities/note/model/noteSession.ts` — `NoteSessionView.editable`/`readOnlyReason`; пересчёт в
  `refreshDocument` (вызывается на каждое `doc.on('update')` и после открытия); в `applyMirrorUpdate` отказ
  **до** `Y.applyUpdate` и **до** `enqueue(commitLocalUpdate)`; результат — типизированный
  `NoteMirrorUpdateResult`. `readEditorDocument()` по-прежнему отдаёт порт для любого открытого документа:
  гейт «монтировать ли WebView» — у страницы, отказ — здесь.
- `src/entities/note/model/editorBridge.ts` — гейт `TEXT + схема` переиспользует предикат вместо своего
  сравнения версии (один источник истины).
- `src/pages/note-view/model/noteViewState.ts` — вход `readOnlyReason`, выход `readOnlyText`; текст — только
  `describeUnavailableReason('SCHEMA_UNSUPPORTED')` из существующего словаря (UX-DR3), вида и повтора не
  меняет.
- `src/pages/note-view/ui/NoteViewPage.tsx` — `editable: note.editable`, полоска
  `note-view-editor-read-only` внутри `note-view-content` ветки нативного read-only (`note.editor === null ||
  !note.editable`); редактор монтируется только при разрешённой правке. Тот же паттерн, что
  `note-view-document-too-large`.
- `src/entities/note/index.ts` — переиздание `NoteEditabilityReason` и типов результата правки.
- Тесты: `src/shared/lib/content/document/__tests__/editability.test.ts` (предикат, `schemaVersion = 2`,
  документ вне v1, скан литералов версии по `src`), `src/pages/note-view/model/__tests__/noteViewState.test.ts`
  (текст полоски, вид `content`, повтора нет), `src/entities/note/model/__tests__/noteSession.test.ts`
  (0 строк, 0 кадров, документ не изменён, `CHECKLIST`, пересчёт при чужом апдейте, чтение не блокируется).
- Не трогать: `src/shared/lib/content/tail/outgoing.ts`, `src/shared/lib/content/title/**`,
  `src/shared/lib/realtime/**`, `src/protocol/**`, `contracts/**`, спина, `steiger.config.ts`,
  `editor-web/**`, `src/widgets/**`.

## Tasks & Acceptance

**Execution:**
- [x] `src/shared/lib/content/document/editability.ts` — предикат редактируемости и тип причины; версия
  схемы — только через `DOCUMENT_SCHEMA_VERSION`.
- [x] `src/shared/lib/content/document/index.ts` + `src/shared/lib/content/index.ts` — публичный API.
- [x] `src/entities/note/model/noteSession.ts` — `editable`/`readOnlyReason` в виде, пересчёт при каждом
  изменении документа, типизированный отказ в `applyMirrorUpdate` до применения.
- [x] `src/entities/note/model/editorBridge.ts` — гейт на предикате.
- [x] `src/entities/note/index.ts` — переиздание типов.
- [x] `src/pages/note-view/model/noteViewState.ts` + `src/pages/note-view/ui/NoteViewPage.tsx` — полоска
  read-only и `editable` из снимка сессии.
- [x] `src/shared/lib/content/document/__tests__/editability.test.ts` — предикат, `schemaVersion = 2`,
  документ вне v1, скан литералов версии схемы.
- [x] `src/pages/note-view/model/__tests__/noteViewState.test.ts` — полоска, вид `content`, без повтора и
  второго текста.
- [x] `src/entities/note/model/__tests__/noteSession.test.ts` — отказ, 0 строк, 0 кадров, документ не
  изменён, `CHECKLIST`, чтение при read-only.
- [x] `src/test/editor/readOnly.test.ts` — статический страж разметки: один `testID`, текст из решения,
  редактор только при разрешённой правке.
- [x] `_bmad-output/implementation-artifacts/evidence/E4-S4-schema-boundary.txt`, отчёт в файле стори, один
  коммит.

**Acceptance Criteria:**
- Given `meta.schemaVersion = 2`, when экран открыт, then текст читается, `editable = false`, полоска
  `note-view-editor-read-only` содержит текст причины `SCHEMA_UNSUPPORTED`, вид `content`, повтора нет.
- Given тот же документ, when зеркало присылает правку, then исход — код `SCHEMA_UNSUPPORTED`, в
  `yjs_updates` 0 строк, в сокет 0 кадров, `Y.Doc` не изменён, логов нет.
- Given документ вне схемы v1, when он открывается, then `editable = false`, а `CHECKLIST` остаётся нативным
  read-only (полоски нет) без крэша.
- Given документ схемы v1 и `TEXT`, when его проверяют, then `editable = true`, и в `src` нет второго
  литерала версии схемы.
- Given read-only по схеме, when приходит чужой апдейт, then он применяется по существующим правилам, а
  `editable` пересчитывается по новому документу и остаётся `false`.
- Given гейты, when их гоняют, then `tsc`/`oxlint`/`steiger ./src`/`vitest`/`npm run ci` — код 0;
  `contracts/`, спина, `transport.ts`, `src/protocol/`, `steiger.config.ts`, `editor-web/`, `src/widgets/`
  без diff.

## Implementation Notes

**Что изменено.** Появился чистый предикат `resolveNoteEditability({noteType, schemaVersion})`
(`document/editability.ts`): тип заметки — из проекции, версия — из `readDocumentSchemaVersion`, сравнение —
с `DOCUMENT_SCHEMA_VERSION`. Предикат опубликован в `content/document/index.ts` и `content/index.ts`, тип
причины переиздан через `entities/note`. Контроллер открытой заметки публикует в снимке `editable` и
`readOnlyReason`, пересчитывая их в `refreshDocument` на каждом `doc.on('update')`, и отвергает апдейт
зеркала **до** `Y.applyUpdate`/`commitLocalUpdate` типизированным `NoteMirrorUpdateResult`
(`SCHEMA_UNSUPPORTED`, `NOTE_TYPE_UNSUPPORTED`, `SESSION_CLOSED`). Гейт `editorBridge` читает тот же
предикат вместо своего сравнения версии. Экран получает `readOnlyText` из `noteViewState` (текст — словарная
строка `SCHEMA_UNSUPPORTED`), рисует полоску `note-view-editor-read-only` внутри `note-view-content` и
монтирует редактор только при `note.editable`.

**Числа.** `tsc` 0, `oxlint` 0 (333 файла), `steiger ./src` 0, `vitest run` 0 — **119 файлов / 1307
тестов** (было 117 / 1278: +2 файла, +29 тестов), `npm run ci` 0. Диф границ (`contracts/`, спина,
`transport.ts`, `src/protocol/`, `steiger.config.ts`, `editor-web/`, `src/widgets/`, `outgoing.ts`) — пусто.

**Старые ожидания.** `makeDocument` в `noteSession.test.ts` получил `meta` (без него предикат отвергал бы
правку — как и настоящий bootstrap, который всегда пишет `schemaVersion`/`noteType`); двойник
`applyMirrorUpdate` в `editorBridge.test.ts` теперь возвращает исход, как требует контракт. Смысл прежних
ожиданий не менялся.

**Отклонения.** (1) Слои ревью из `bmad-build` не запускались: глубина делегирования исчерпана (как в S3).
(2) Полоска read-only стоит только в ветке нативного read-only: редактор теперь монтируется лишь при
разрешённой правке, поэтому вторая копия разметки была бы недостижимым кодом; на устройстве это проверяет
S6. (3) Для документа вне схемы v1 (форма не проходит `readDocumentShape`) причина — тоже
`SCHEMA_UNSUPPORTED`: эта сборка его не понимает, а bootstrap такой документ всё равно не персистит;
полоска у `CHECKLIST` не показывается — это штатный нативный read-only (FR11, UX-DR4).

## Design Notes

**Почему предикат отдельным модулем, а не в `schema.ts`.** `schema.ts` отвечает на вопрос «проходит ли
документ схему v1» и намеренно ничего не знает про `notes.type` и про то, что с этим делать экрану.
`editability.ts` соединяет два входа (тип заметки из проекции и версию из документа) и отдаёт одно решение;
`schema.ts` при этом не меняется ни на строку.

**Почему отказ в `noteSession`, а не в мосту.** Мост (S2) не имеет права знать ни схему, ни базу: он
отдаёт байты порту `applyState`. Гейт «монтировать ли WebView» — снимок на момент открытия и стоит в
`editorBridge`; за живой документ отвечает контроллер, который держит `Y.Doc` и видит каждое его изменение.
Поэтому проверка стоит в `applyMirrorUpdate` перед `Y.applyUpdate` — иначе апдейт был бы «применён и не
сохранён», а по AC2 он обязан быть именно не применён.

**Почему `CHECKLIST` не получает полоску.** UX-DR4/FR11: чек-лист — штатный нативный read-only, а не
отказ «эта сборка не понимает схему». Полоска с текстом `SCHEMA_UNSUPPORTED` на чек-листе читалась бы как
поломка. Поэтому `readOnlyReason = null` для `NOTE_TYPE_UNSUPPORTED`, а виджет в этом случае не создаётся
вовсе (гейт S2).

## Spec Change Log

Записей нет: петли `bad_spec` в этом проходе не было.

## Review Triage Log

Слои ревью (`blind-hunter`, `edge-case-hunter`, `verification-gap`) не запускались
субагентами: глубина делегирования в этой сессии исчерпана (как в S3 и E3H). Промпты
всех трёх слоёв с путями к диффу и спеке выписаны в
`_bmad-output/implementation-artifacts/evidence/E4-S4-review-prompts.md`, чтобы их
можно было прогнать в отдельной сессии; ниже — самопроверочный проход по тем же трём
линзам. Находки без severity от ревьюеров; вердикт и маршрут — мои, по правилам шага 4.

| # | Находка | Вердикт | Маршрут |
| --- | --- | --- | --- |
| 1 | `NOTE_TYPE_UNSUPPORTED` (предикат) и `TYPE_MISMATCH` (контентный слой) — два имени для близких проверок; разработчик может смаппить одно в другое (AD-38) | low | **defer** (запись в `deferred-work.md`): переименование меняет публичный контракт контентного слоя |
| 2 | Причина для документа вне формы — `SCHEMA_UNSUPPORTED`, а bootstrap для отвергнутого документа даёт `DOCUMENT_SCHEMA_INVALID` | low | **отклонено**: условия разные (bootstrap отказывает до открытия, и экран `unavailable` показывает свой текст; живой путь видит только документ, который сборка уже открыла), решение записано в `## Design Notes` |
| 3 | `EditorBridgePort.receive` отвечает `{kind:'applied'}` на отвергнутый по схеме апдейт: `applyState: (bytes) => void` теряет исход | low | **defer** (запись в `deferred-work.md`): нужен код в `EditorBridgeRejectionCode`, это правка контракта S2; сегодня безвредно — порт для нередактируемого документа не создаётся, страница не монтирует WebView при `editable = false` |
| 4 | `readDocumentSchemaVersion` вызывается на каждое обновление документа и на каждый апдейт зеркала; стоимость не измерена (NFR8) | low | **defer** (запись в `deferred-work.md`): число нужно вместе с замером S5 |
| 5 | Полоска read-only отрисована только в ветке нативного read-only, а не в обеих ветках контента | low | **отклонено**: при `editable = false` редактор не монтируется, поэтому вторая копия разметки была бы недостижимым кодом; видимость полоски на устройстве — AC приёмки S6 |
| 6 | TOCTOU: апдейт, который сам приносит `meta.schemaVersion = 2`, проверяется по состоянию до применения и потому применяется, персистится и уходит в сокет | false | **отклонено**: программа не может этого получить — контракт 1.1.0 объявляет `schemaVersion: 1`, документ с v2 отвергается bootstrap'ом (`unavailable`), а зеркало собирается из бандла v1 и записать чужую версию не может. Проверка «до применения» и есть требуемый порядок AC2 |
| 7 | `readEditorDocument()` отдаёт порт и при `editable = false` | false | **отклонено**: `createEditorBridge` возвращает `null` по тому же предикату, а страница монтирует `EditorHost` только при `note.editable`; порт нужен, чтобы отказ на пути правки был достижим и проверяем (AC2) |
| 8 | `NoteViewInput` допускает противоречие `editable: true` + `readOnlyReason: 'SCHEMA_UNSUPPORTED'` | false | **отклонено**: оба поля приходят из одного снимка сессии, посчитанного одним предикатом; противоречие конструируется только тестом, продуктового пути нет |
| 9 | Путь «новая заметка правима» (пустой документ получает `meta` от `openNoteDocument`) не покрыт тестом; `makeDocument` в тестах теперь всегда пишет `meta` | medium | **patch**: добавлен тест «пустая заметка получает схему v1 от `openNoteDocument` и остаётся правимой» — без него регрессия «редактор не включается ни у одной новой заметки» прошла бы зелёной |
| 10 | Статический страж полоски (`src/test/editor/readOnly.test.ts`) ищет подстроки в разметке — хрупко | low | **отклонено**: в закреплённом стеке нет рендерера (отклонение E3H § 8.2), статические стражи — принятый в репозитории способ (E3H-S3, S2); страж читает только устойчивые маркеры (`testID`, условие монтирования), а не текст причины |
| 11 | «Полоска видна» проверяется только статическим сканом текста, а не исполнением | low | **отклонено как вне объёма стори**: устройство в S4 не нужно (раздел «Проверка»), а видимость полоски на `emulator-5554` — AC приёмки S6 |
| 12 | AC5: «чужой апдейт применяется» проверено вызовом фейкового порта и прямым `Y.applyUpdate`, а не сквозным «сокет → `receiveRemoteUpdate` → документ» | medium | **defer** (запись в `deferred-work.md`): нужен харнесс с настоящей SQLite и строкой проекции; настоящий incoming-путь покрыт тестами E3-S4 |
| 13 | Отказ по схеме не сбрасывает уже показанный `documentLimit` | false | **отклонено**: `documentLimit` снимается только успешно применённым апдейтом (E3H-S3), а read-only по схеме не отменяет прежнюю причину предела; две полоски не конфликтуют |

## Verification

**Commands:**
- `npx tsc --noEmit` — код 0, без вывода.
- `npx oxlint` — код 0, 0 warnings (333 файла, 97 правил).
- `npx steiger ./src` — код 0, `No problems found!`.
- `npx vitest run src/shared/lib/content/document` — код 0 (3 файла / 35 тестов).
- `npx vitest run src/pages/note-view` — код 0 (2 файла / 35 тестов).
- `npx vitest run src/entities/note/model/__tests__/noteSession.test.ts` — код 0 (1 файл / 57 тестов).
- `npx vitest run src/test/editor/readOnly.test.ts` — код 0 (1 файл / 4 теста).
- `npx vitest run` — код 0 (119 файлов / 1307 тестов), тесты Epic 1–3 и S1–S3 зелёные.
- `npm run ci` — код 0.
