# Epic 9 Context: Чек-лист — пункты в документе, отметки по режиму

<!-- Compiled from planning artifacts. Edit freely. Regenerate with compile-epic-context if planning docs change. -->

## Goal

Дать пунктам чек-листа тот же уровень доверия, что E4 дал тексту: элемент `items` — ровно по контракту
(`id` — immutable ULID, `text` — `Y.Text`, `checked` — boolean, неизвестные поля запрещены), правка идёт
контентным путём (`yjs_updates` → `send`, durable-before-send), порядок — это порядок `Y.Array`, `checked`
имеет ровно один авторитет (overlay occurrence для recurring, документ иначе), заголовок строки списка —
производная с одним писателем, а предел документа и неизвестная схема не превращаются в молчаливую потерю
данных. Сегодня чек-лист только читается: пункт нельзя добавить, переименовать, удалить, переставить.

## Stories

- Story 9.1: Элемент `items` по контракту и одна дверь записи
- Story 9.2: Экран чек-листа: добавить, править текст, удалить
- Story 9.3: Перестановка пунктов и `checked` с одним авторитетом
- Story 9.4: Заголовок чек-листа: одно правило, один писатель
- Story 9.5: Офлайн, предел, read-only и conformance
- Story 9.6: Сквозной сценарий, `[E9]` и отчёт эпика

## Requirements & Constraints

- Пункт — `Y.Map` ровно с `id`/`text`/`checked`; `id` не переиспользуется; дубликат `id` — отказ целиком
  (в клиенте `CHECKLIST_DUPLICATE_ITEM_ID`, эквивалент `DOCUMENT_SCHEMA_INVALID`, `atomic: true`);
  строковый `text` — документ вне схемы, типизированный отказ вместо пустой строки.
- Одна дверь записи: schemaVersion → предел → `Y.applyUpdate` → `commitLocalUpdate` (строка `yjs_updates`,
  затем `send`). Outbox, `CREATE_NOTE`, расписания, workspace-операции не участвуют; второго пути нет.
- Предел один: `PROTOCOL_LIMITS.maxEncodedDocumentBytes` (524 288), одно измерение (`document/measure.ts`),
  существующий `DOCUMENT_TOO_LARGE` + `limitBytes`; второго литерала и второй полоски нет.
- Схема клиента остаётся v7: ни таблиц, ни колонок, ни миграций; `SESSION_SCOPED_TABLES` — восемь таблиц;
  `occurrences.checklist_state` — overlay, а не второе хранилище.
- Порядок сессии AD-30 не переставляется: один push/один pull, страница+курсор одной транзакцией;
  `acked` ставит только компакция по DV (AD-34 + Q1), DS-строка живёт `acked = 0`.
- Неизвестная `meta.schemaVersion` — read-only: ни строки, ни кадра; документ вне схемы не «чинится».
- Чужой `epoch` — ответ и правка отбрасываются до применения; отозванный доступ (`isNoteFenced`) —
  отказ до кодирования кадра и до записи.
- Слои: чтение/запись — `shared/lib/content`, порт и модель — `entities/note`, действия —
  `features/edit-checklist`, экран — существующий `pages/note-view`; `pages`/`widgets` не импортируют
  `shared/lib`; `heroui-native`/`StyleSheet.create` — только `src/shared/ui`; hex — только в токенах.
- Новых зависимостей нет (ни drag-and-drop, ни UI-китов, ни state-менеджеров). `editor-web/` остаётся
  схемой `TEXT` и не расширяется чек-листом.
- Контент не логируется (AD-39): только id, коды, счётчики, размеры в байтах, `seq`; ни текста пунктов,
  ни `checklistState`, ни payload, ни base64.
- Гейты каждой стори: `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci`
  — код 0. Тесты без сети и без WebView: настоящий `Y.Doc` и настоящая SQLite, рендерера в стеке нет.
- Границы без diff: `contracts/` (включая 1.1.0, `fixtures.yaml`), спина, `src/shared/api/transport.ts`,
  `src/protocol/`, `package.json`, `editor-web/`, `scripts/`.
- Одна стори — один коммит `feat(E9-S<n>): …`; не ломать E1–E8, переписанные ожидания называются с причиной.

## Technical Decisions

- Схема контента v1 (AD-4): документ — ровно `meta` + `title` + один типовой корень; для `CHECKLIST` корень
  `items` — `Y.Array` из `Y.Map`. Форма элемента берётся из `asyncapi.yaml`
  (`documentSchema.checklist.item`), а не из удобства клиента.
- Durable before ack (AD-5): правка сначала персистится в `yjs_updates`, потом отправляется; «отправлено» —
  не основание для `acked`; компакция — только по `DURABLE_STATE_VECTOR`.
- Одно хранилище, одна транзакция (AD-25): строка `yjs_updates` пишется существующим репозиторием через
  `withExclusiveTransactionAsync`.
- Схема на границе (AD-43) и типизированные ошибки (AD-38): документ, не проходящий v1, не персистится и не
  чинится; неизвестный код/форма — `Unsupported`, не маппинг на известную форму; `clientID` не 1.
- Read-only по неизвестной `schemaVersion` (AD-35) и `epoch` (AD-36): старые ответы и правки отбрасываются
  до применения.
- Один авторитет `checked` (AD-49): recurring → overlay occurrence (`occurrences.checklist_state`), иначе
  документ; режим выбирает одна чистая функция, а не разметка. Overlay-путь E7-S4/S7 не переписывается.
- Заголовок (AD-26, AD-47): единственный писатель `titleWriter` (`UPDATE notes SET title = ? … title IS NOT ?`,
  дебаунс 300 мс); правило CHECKLIST — в контентном слое, второго писателя нет.

## UX & Interaction Patterns

UX-контракта и макетов нет: экраны описываются состояниями и словарём `testID`. Экран чек-листа живёт на
существующем экране заметки; read-only показывается существующей полоской `note-view-document-too-large`
для предела и причиной для документа вне схемы. Перестановка — кнопки на существующих примитивах
`shared/ui`, без drag-and-drop.

## Cross-Story Dependencies

Порядок: S1 → S2 → {S3 → S5, S4}; {S4, S5} → S6. S1 фиксирует форму элемента и единственную дверь записи;
S2 добавляет порт сессии и экран; S3 — порядок и `checked`, S4 — заголовок; S5 — офлайн, пределы,
read-only, epoch/fence и conformance на полном наборе действий; S6 — сквозной сценарий, раздел `[E9]`
в `measurements.md` и отчёт эпика.
