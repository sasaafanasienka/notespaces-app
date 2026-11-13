---
story: E4-S4
epic: E4
title: "Схема на границе: read-only и запрет персиста"
status: ready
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

- [ ] `schemaVersion = 2`: текст читается, ввод выключен, полоска `note-view-editor-read-only` видна.
- [ ] Тот же документ: правка из зеркала → `SCHEMA_UNSUPPORTED`, 0 строк в `yjs_updates`, 0 кадров.
- [ ] Документ вне схемы v1 не персистится; правка не включается; `CHECKLIST` — read-only без крэша.
- [ ] v1 → правка включена; второго литерала версии схемы нет (тест-скан).
- [ ] Read-only по схеме не мешает применять чужие апдейты; правка пользователя выключена.
- [ ] Второго экрана и кнопки повтора нет; причина — эфемерное состояние, в SQLite не пишется.
- [ ] Гейты 0. Коммит `feat(E4-S4): …` делает разработчик стори.

## Отчёт по сборке

<!-- Заполняет разработчик стори: что изменено, старые ожидания, числа гейтов, отклонения, открытые вопросы. -->
