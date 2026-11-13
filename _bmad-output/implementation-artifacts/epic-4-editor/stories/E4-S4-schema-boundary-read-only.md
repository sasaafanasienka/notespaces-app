---
story: E4-S4
epic: E4
title: "Схема на границе: read-only и запрет персиста"
status: done
baseline_commit: cb0cdbbf21937a1f1ba0e37c480eca336d01e360
depends_on: [E4-S2, E4-S3]
ad: [AD-35, AD-38, AD-43, AD-55]
requirements: [FR7, FR11, NFR1, NFR5, AR2, AR7, UX-DR3]
---

# E4-S4 — Схема на границе: read-only и запрет персиста

## Цель

Перед включением правки и при каждом изменении документа проверяется `meta.schemaVersion`. При неизвестной
версии заметка read-only до миграции: правка не персистится и не уходит в сокет. Документ, не проходящий
схему v1, не персистится — bootstrap это уже делает (`applyNoteContent`), стори закрывает путь **живой правки**.

## User story

Как пользователь, я хочу, чтобы заметка с неизвестной версией схемы открывалась на чтение и не «правилась
как получится», чтобы я не испортил её и не отправил на сервер в испорченном виде.

## Acceptance Criteria

**AC1**
**Given** документ с `meta.schemaVersion = 2`,
**When** экран открыт,
**Then** текст читается,
**And** ввод выключен (редактор не включается, поле заголовка не пишет),
**And** видна полоска `note-view-editor-read-only` (UX-DR3) с текстом из существующего словаря причин
(`SCHEMA_UNSUPPORTED`), второго текста не заводится,
**And** второго экрана и кнопки повтора нет; вид остаётся `content`,
**And** причина — эфемерное состояние экрана, в SQLite она не пишется (AD-41).

**AC2**
**Given** тот же документ с неизвестной схемой,
**When** зеркало присылает правку,
**Then** правка отвергается типизированно — `SCHEMA_UNSUPPORTED` (код, не строка),
**And** в `yjs_updates` 0 строк,
**And** в сокет 0 кадров,
**And** `Y.Doc` не изменён (правка не «применена и не сохранена», а именно не применена),
**And** ничего не логируется: ни текста, ни байтов, ни base64.

**AC3**
**Given** документ с корнем вне схемы v1 (посторонний корень, `body` у `CHECKLIST`),
**When** он открывается,
**Then** он не персистится (bootstrap-путь уже так делает — `applyNoteContent`),
**And** правка не включается,
**And** `readDocumentShape` продолжает отвергать два корня контента одновременно,
**And** заметка `CHECKLIST` остаётся нативным read-only без крэша (FR11, UX-DR4).

**AC4**
**Given** документ схемы v1,
**When** его проверяют,
**Then** правка включена,
**And** проверка не добавляет второго литерала версии схемы: версия читается из `DOCUMENT_SCHEMA_VERSION`
через `readDocumentShape` (`src/shared/lib/content/document/schema.ts`), тест-скан это доказывает,
**And** предикат редактируемости вынесен в публичный API контентного слоя
(`src/shared/lib/content/index.ts`), а не переписан в экране.

**AC5**
**Given** read-only по схеме,
**When** приходит чужой апдейт,
**Then** он применяется по существующим правилам (это чтение, а не правка),
**And** правка пользователя по-прежнему выключена,
**And** чтение не блокируется: read-only по схеме не мешает открывать заметку и получать апдейты (AD-55),
**And** автоматического rebase нет: generation и схема не «исправляются» (AD-35).

**AC6**
**Given** гейты,
**When** их гоняют,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** `contracts/`, `ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts` без diff,
**And** существующие экраны `unavailable`/`error` и индикатор соединения не меняются.

## Файлы/пути

- `src/shared/lib/content/document/schema.ts` — переиспользование `readDocumentShape`/`DOCUMENT_SCHEMA_VERSION`, без второго литерала.
- `src/shared/lib/content/index.ts` — публичный предикат редактируемости (по схеме и типу).
- `src/entities/note/model/noteSession.ts` — `editable`/`readOnly` в виде сессии; отказ на границе.
- `src/pages/note-view/model/noteViewState.ts` — текст причины из того же словаря (`SCHEMA_UNSUPPORTED`).
- `src/pages/note-view/ui/*` — полоска `note-view-editor-read-only` внутри контента, без кнопки.
- `src/shared/lib/content/document/__tests__/*.test.ts` — `schemaVersion = 2`, документ вне v1, скан литералов версии.
- `src/pages/note-view/model/__tests__/noteViewState.test.ts` — вид `content` + текст причины, без второго экрана.
- `src/entities/note/model/__tests__/noteSession.test.ts` — 0 строк, 0 кадров, отказ `SCHEMA_UNSUPPORTED`.

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/shared/lib/content/document
npx vitest run src/pages/note-view
npx vitest run src/entities/note/model/__tests__/noteSession.test.ts
npx vitest run
npm run ci
```

Тесты — на фейковой базе и фейковом сокете: сеть в setup бросает, WebView не поднимается, реальных таймеров
нет (NFR2). Устройство в этой стори не нужно.

## Вне объёма

Миграция схемы v1 → v2 (её нет). Rebase поколения (AD-35). Серверная валидация. Правки `contracts/`.
Предел документа (S5). Чек-лист-редактор (R6). Awareness и курсоры. Undo/redo (OQ3 — вне объёма эпика).
Второй экран, вторая кнопка и второй текст причины для read-only. Логирование контента.

## Ссылки на AD

- AD-43 — `meta.schemaVersion` проверяется на границе; неизвестная версия переводит заметку в read-only
  до миграции; документ, не проходящий схему v1, не персистится.
- AD-38 — отказы типизированы; неизвестный код не маппится в известный, неизвестное — `Unsupported`.
- AD-35 — generation: карантин и явный rebase; автоматического rebase нет.
- AD-55 — read-only по схеме не блокирует чтение и не подменяется бюджетом/вытеснением.

## Задачи (чеклист)

- [x] `schemaVersion = 2`: текст читается, ввод выключен, полоска `note-view-editor-read-only` видна.
- [x] Тот же документ: правка из зеркала → `SCHEMA_UNSUPPORTED`, 0 строк в `yjs_updates`, 0 кадров.
- [x] Документ вне схемы v1 не персистится; правка не включается; `CHECKLIST` — read-only без крэша.
- [x] v1 → правка включена; второго литерала версии схемы нет (тест-скан).
- [x] Read-only по схеме не мешает применять чужие апдейты; правка пользователя выключена.
- [x] Второго экрана и кнопки повтора нет; причина — эфемерное состояние, в SQLite не пишется.
- [x] Гейты 0. Коммит `feat(E4-S4): …` делает разработчик стори.

## Отчёт по сборке

**Что изменено.** Правка теперь включается решением контентного слоя, а не выводом страницы. Появился
чистый предикат `resolveNoteEditability({noteType, schemaVersion})` в
`src/shared/lib/content/document/editability.ts`: тип заметки — из проекции, версия — из существующего
`readDocumentSchemaVersion` (то есть из `readDocumentShape`), сравнение — с `DOCUMENT_SCHEMA_VERSION`.
Предикат опубликован в `content/document/index.ts` и `content/index.ts`, а тип причины переиздан через
`entities/note` (странице нельзя импортировать `shared/lib`). Гейт моста
(`createEditorBridge`) теперь читает тот же предикат вместо своего сравнения версии — один источник истины
на монтировании и на живой правке.

`NoteSessionView` получил `editable` и `readOnlyReason`; они пересчитываются в `refreshDocument`, то есть на
каждом `doc.on('update')` и после открытия, а не один раз. `applyMirrorUpdate` отвергает апдейт **до**
`Y.applyUpdate` и **до** `commitLocalUpdate` типизированным `NoteMirrorUpdateResult`
(`SCHEMA_UNSUPPORTED` / `NOTE_TYPE_UNSUPPORTED` / `SESSION_CLOSED`), поэтому по чужой схеме не появляется ни
строки в `yjs_updates`, ни кадра, а документ остаётся байт-в-байт прежним. Экран получает
`readOnlyText` из `noteViewState` — это ровно словарная строка `SCHEMA_UNSUPPORTED`, второго текста нет, —
рисует полоску `note-view-editor-read-only` внутри `note-view-content` и монтирует `EditorHost` только при
`note.editable`: если схема перестала быть известной при живом редакторе (чужой апдейт её сменил), ввод
выключается, а не остаётся «пишу в никуда».

Новые файлы: `src/shared/lib/content/document/editability.ts`,
`src/shared/lib/content/document/__tests__/editability.test.ts`,
`src/test/editor/readOnly.test.ts`, `_bmad-output/implementation-artifacts/evidence/E4-S4-schema-boundary.txt`,
`_bmad-output/implementation-artifacts/evidence/E4-S4-review-prompts.md`,
`_bmad-output/implementation-artifacts/spec-e4-s4-schema-boundary-read-only.md`.
Правки в существующем коде: `src/shared/lib/content/document/index.ts`, `src/shared/lib/content/index.ts`,
`src/entities/note/model/noteSession.ts`, `src/entities/note/model/editorBridge.ts`, `src/entities/note/index.ts`,
`src/pages/note-view/model/noteViewState.ts`, `src/pages/note-view/ui/NoteViewPage.tsx` и три тестовых файла.
`contracts/`, `ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts`, `src/protocol/`, `steiger.config.ts`,
`editor-web/`, `src/widgets/**`, `src/shared/lib/content/tail/outgoing.ts` — без diff (проверено `git diff`
по этим путям).

**Старые ожидания: что переписано и почему.**

1. `src/entities/note/model/__tests__/noteSession.test.ts` — `makeDocument` теперь создаёт `meta` с
   `schemaVersion` и `noteType`. Раньше тестовый документ был документом без `meta`, то есть вне схемы
   v1; после S4 предикат честно отверг бы любую правку, и группа S3 (AC1–AC4) покраснела бы. Настоящий
   bootstrap (`applyNoteContent`, а для пустого документа — `openNoteDocument`) всегда пишет `meta`,
   поэтому харнесс стал ближе к продакшену, а не «подогнан под тест». Смысл прежних ожиданий не менялся.
2. `createLocalEditHarness` получил необязательные `doc` и `note`: без них нельзя открыть сессию на
   документе чужой схемы и на чек-листе, а подмена документа после активации означала бы проверку не того
   пути.
3. `src/entities/note/model/__tests__/editorBridge.test.ts` — двойник `applyMirrorUpdate` возвращает
   `{applied: true}`: контракт `NoteSessionEditorDocument` стал возвращать исход применения. Поведение S2
   не менялось.
4. `src/pages/note-view/model/__tests__/noteViewState.test.ts` — хелпер `input()` дополнен
   `readOnlyReason: null`, а перебор комбинаций получил третью ось (три значения причины read-only). Это
   расширение проверки, а не переписывание: прежние ожидания (вид, заголовок, соединение, предел) те же.

**Числа гейтов.**

| Метрика | Значение |
| --- | --- |
| `npx tsc --noEmit` | 0 (без вывода) |
| `npx oxlint` | 0 (`Found 0 warnings and 0 errors`, 333 файла, 97 правил) |
| `npx steiger ./src` | 0 (`No problems found!`) |
| `npx vitest run src/shared/lib/content/document` | 0 (3 файла / 35 тестов) |
| `npx vitest run src/pages/note-view` | 0 (2 файла / 35 тестов) |
| `npx vitest run src/entities/note/model/__tests__/noteSession.test.ts` | 0 (1 файл / 57 тестов; было 48) |
| `npx vitest run src/test/editor/readOnly.test.ts` | 0 (1 файл / 4 теста) |
| `npx vitest run` | 0 (**119** файлов / **1307** тестов; было 117 / 1278) |
| `npm run ci` | 0 |
| Скан литерала версии схемы: сравнений `schemaVersion` с числом в `src` | 0 |
| Объявлений `DOCUMENT_SCHEMA_VERSION = <число>` в `src` | 1 (`document/schema.ts`) |
| Отказ `schemaVersion = 2`: строк / кадров / изменений документа / логов | 0 / 0 / 0 / 0 |
| Диф границ (`contracts/`, спина, `transport.ts`, `src/protocol/`, `steiger.config.ts`, `editor-web/`, `src/widgets/`, `outgoing.ts`) | пусто |

Прирост против базы E4-S3 (`117` файлов / `1278` тестов): **+2** файла, **+29** тестов.

**Измерения.** Нового раздела в `measurements.md` нет: у стори нет измерительного AC (ни времени, ни
размера), а выдумывать «замер» из нулей значило бы нарушить NFR5. Числа отказа (0 строк, 0 кадров,
неизменный документ) — это результат тестов и они записаны в `evidence/E4-S4-schema-boundary.txt`.
Стоимость проверки схемы на каждом апдейте названа открытым вопросом ниже, а не измерена.

**Отклонения.**

1. **Слои ревью из `bmad-build` не запускались субагентами.** Глубина делегирования в сессии исчерпана
   (как в S3/E3H). Промпты всех трёх слоёв выписаны в `evidence/E4-S4-review-prompts.md` (дифф и спека —
   путями, потому что сессия ревьюера запускается на этой же машине; шаг предполагает вклейку содержимого
   для чужой файловой системы). Самопроверочный проход по трём линзам и решения по находкам — в
   `## Review Triage Log` спеки; 1 находка исправлена (тест «новая заметка правима»), 4 отложены записями
   в `deferred-work.md`, остальные отклонены с обоснованием.
2. **Полоска read-only стоит только в ветке нативного read-only.** Сначала она была в обеих ветках
   контента, но после гейта `note.editable` редактор при `editable = false` не монтируется, и вторая копия
   разметки стала недостижимым кодом. Видимость полоски на устройстве — AC приёмки S6.
3. **Причина для документа вне формы — `SCHEMA_UNSUPPORTED` (без второго текста).** Bootstrap для такого
   документа даёт `DOCUMENT_SCHEMA_INVALID` и экран `unavailable` со своим текстом; живой путь видит только
   документ, который сборка уже открыла, и «эта сборка его не понимает» — честная формулировка. Второй
   словарный текст для полоски не заводился (UX-DR3).
4. **`CHECKLIST` не получает полоску.** UX-DR4/FR11: чек-лист — штатный нативный read-only, а не поломка;
   `readOnlyReason = NOTE_TYPE_UNSUPPORTED`, полоска рисуется только для `SCHEMA_UNSUPPORTED`.
5. **Мера доказательства «полоска видна» — статический страж разметки.** Рендерера в закреплённом стеке нет
   (отклонение E3H § 8.2), поэтому `src/test/editor/readOnly.test.ts` проверяет ровно то, что можно
   проверить без рендера: один `testID`, текст из решения (не литерал), гейт монтирования редактора,
   размещение внутри `note-view-content`. Исполняемая проверка вида — приёмка S6.

**Открытые вопросы.** Новых, требующих решения до S5/S6, нет. Для следующих стори важно:

- (а) S5 добавляет проверку предела документа в тот же путь правки: отказ S4 стоит перед `Y.applyUpdate`,
  проверка предела — внутри `commitLocalUpdate` (S3/S5), поэтому порядок отказов «схема → предел → запись»
  уже задан и менять его не нужно;
- (б) стоимость `readDocumentSchemaVersion` на каждое обновление документа не измерена (NFR8) — записано в
  `deferred-work.md`; мерить вместе с полным кодированием в S5;
- (в) сквозной путь «кадр сокета → `receiveRemoteUpdate` → документ → `editable = false`» покрыт только
  по частям (порт и прямой `Y.applyUpdate`); для полного теста нужен харнесс с настоящей SQLite и строкой
  проекции — записано в `deferred-work.md`;
- (г) на устройстве остаётся проверить саму полоску и выключенный ввод при неизвестной схеме — приёмка S6;
  тестовый документ с `schemaVersion = 2` в приложении получить нечем (bootstrap его отвергает), поэтому
  сценарий на устройстве, вероятно, придётся строить синтетически.
