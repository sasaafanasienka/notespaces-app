---
story: E4-S5
epic: E4
title: "Предел документа виден"
status: done
baseline_commit: cb0cdbbf21937a1f1ba0e37c480eca336d01e360
depends_on: [E4-S3]
ad: [AD-5, AD-34, AD-38, AD-41, AD-55]
requirements: [FR8, FR10, NFR1, NFR5, NFR8, AR4, AR5, AR7, UX-DR2]
---

# E4-S5 — Предел документа виден

## Цель

Локальная правка, после которой документ стал бы больше `PROTOCOL_LIMITS.maxEncodedDocumentBytes`
(524 288), не пишется и не применяется. Причина — существующая полоска `note-view-document-too-large`,
число — из `limitBytes` отказа. Второго экрана, второй константы и второго текста причины не заводится.

## User story

Как пользователь, я хочу видеть, что правка не принята, потому что заметка упёрлась в предел, и чтобы при
этом текст на экране оставался на месте, а не заменялся экраном ошибки.

## Acceptance Criteria

**AC1**
**Given** документ с 100 КиБ текста,
**When** добавляют правку,
**Then** она принимается,
**And** размер документа остаётся порядка 143 405 Б (27,35 % предела 524 288),
**And** коэффициент попадает в 1 350–1 485 Б снапшота на 1 КиБ текста (§ G.1),
**And** числа совпадают с § G.1, а не пересчитываются «на глаз», и записаны в отчёт стори.

**AC2**
**Given** правка, после которой документ был бы больше 524 288,
**When** её применяют через локальный путь,
**Then** отказ типизирован: `DOCUMENT_TOO_LARGE` с `limitBytes = PROTOCOL_LIMITS.maxEncodedDocumentBytes`,
**And** в `yjs_updates` 0 новых строк,
**And** `Y.Doc` не изменён (байты документа те же, что до правки),
**And** в сокет не уходит ни байта этой правки,
**And** проверка размера стоит **до** записи, а не после: строка не пишется и не удаляется задним числом,
**And** измерение переиспользуется из существующего (`tail/incoming.ts`), вынесенного в общий модуль без
изменения поведения; второго измерения размера нет.

**AC3**
**Given** тот же отказ (`DOCUMENT_TOO_LARGE`),
**When** экран решается,
**Then** `resolveNoteView` даёт `kind = 'content'`,
**And** `documentLimitText` непустой, число в нём — из `limitBytes` отказа,
**And** `canRetry === false`,
**And** заголовок и тело на месте (UX-DR2), полоска — существующая `note-view-document-too-large` внутри
`note-view-content`, без кнопки и без перехода на `unavailable`/`error`,
**And** причина — эфемерное состояние экрана, в SQLite не пишется (AD-41),
**And** второй полоски, второго экрана и второго текста причины не появляется.

**AC4**
**Given** тест-скан `src` и сборочных каталогов,
**When** ищут литерал `524288`,
**Then** он есть только в `src/protocol/limits.ts` (и в тестах),
**And** в `editor-web/` и `widgets/editor-host` второго лимита документа нет,
**And** потребители берут `PROTOCOL_LIMITS`, а тест доказывает это сканом, а не договорённостью (NFR5).

**AC5**
**Given** бюджет по объёму текста из § G.1,
**When** его проверяют,
**Then** ≈350–390 КиБ текста записаны в отчёт стори как следствие коэффициента,
**And** в коде нет второй константы-порога: бюджет — не лимит и не превращается в отдельную проверку (AR5),
**And** лимит документа один, бюджет устройства 64 MiB, сессионный бюджет prefetch 12 MiB и политика
вытеснения не меняются.

**AC6**
**Given** гейты,
**When** их гоняют,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** критерий компакции по `DURABLE_STATE_VECTOR` не менялся (AR4),
**And** `contracts/`, `ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts` без diff.

## Файлы/пути

- `src/shared/lib/content/tail/outgoing.ts` — `commitLocalUpdate`: проверка размера до записи, отказ `DOCUMENT_TOO_LARGE`.
- `src/shared/lib/content/tail/incoming.ts` — существующее измерение; вынести в общий модуль без изменения поведения.
- `src/entities/note/model/noteSession.ts` — `documentLimit` уже есть; проводка для локального пути.
- `src/pages/note-view/*` — полоска не меняется; меняется только то, что причина доходит из локального отказа.
- `src/shared/lib/content/tail/__tests__/*.test.ts` — 100 КиБ проходит; у предела — отказ, 0 строк, документ те же байты.
- `src/shared/lib/content/compaction/__tests__/measurements.test.ts` — тест-замер рядом, по § G.1.
- `src/pages/note-view/model/__tests__/noteViewState.test.ts` — `content` + `documentLimitText`, `canRetry === false`.
- `src/protocol/__tests__/limits.test.ts` — существующие границы остаются зелёными.

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/shared/lib/content/tail
npx vitest run src/shared/lib/content/compaction/__tests__/measurements.test.ts
npx vitest run src/pages/note-view
npx vitest run
npm run ci
```

Засев 512 КиБ на staging этой стори не нужен: доказательство — vitest и замер § G.1, а приёмка на
устройстве — в S6.

## Вне объёма

Серверная чистка Y.Doc и клиентский rebase (Q2). Смена предела документа. Вторая полоска, второй экран и
кнопка повтора. Предупреждение «скоро предел» с отдельным порогом. Правка критерия компакции (AR4).
Изменение бюджета устройства и политики вытеснения (AD-55). Undo/redo (OQ3 — вне объёма эпика).
Логирование текста и байтов.

## Ссылки на AD

- AD-34 — документ не превышает 512 KiB; клиент не отправляет апдейт сверх лимита и показывает предел.
- AD-5 — durable before ack: «отправлено» не основание для компакции; отказ не создаёт строку.
- AD-38 — отказ типизирован (`DOCUMENT_TOO_LARGE`), не подменяется другим кодом и не маппится в известный.
- AD-41 — причина предела — эфемерное состояние экрана, не вторая проекция в SQLite.
- AD-55 — лимит документа не подменяется бюджетом; бюджет и вытеснение не меняются.

## Задачи (чеклист)

- [x] 100 КиБ: правка проходит, документ ≈143 405 Б, коэффициент 1 350–1 485 Б/КиБ — тест-замером.
- [x] Правка сверх 524 288: `DOCUMENT_TOO_LARGE` с `limitBytes`, 0 строк в `yjs_updates`, `Y.Doc` не изменён.
- [x] Проверка размера — до записи; измерение переиспользовано, второго нет.
- [x] `resolveNoteView`: `content`, непустой `documentLimitText`, `canRetry === false`, заголовок и тело на месте.
- [x] Полоска — существующая `note-view-document-too-large`; второй полоски, экрана и текста нет.
- [x] Тест-скан `524288`: только `src/protocol/limits.ts` (и тесты); в `editor-web/` и `widgets/editor-host` нет.
- [x] Бюджет ≈350–390 КиБ записан в отчёт; второй константы-порога в коде нет.
- [x] Гейты 0. Коммит `feat(E4-S5): …` делает разработчик стори.

## Отчёт по сборке

**Что изменено.** Локальная правка теперь упирается в тот же предел, что и входящая, и ровно тем же
измерением. `measureDocumentWithUpdate` переехала из `src/shared/lib/content/tail/incoming.ts` в
`src/shared/lib/content/document/measure.ts` дословно (клон из `Y.encodeStateAsUpdate(doc)` + `applyUpdate`
+ сравнение длины, `null` — байты не применяются); `incoming.ts` только импортирует её, поэтому входящий
путь не изменился ни на строку поведения. В `src/shared/lib/content/tail/outgoing.ts` появился
`readLocalDocumentLimit(doc, update)`: одно измерение, сравнение с
`PROTOCOL_LIMITS.maxEncodedDocumentBytes` и `{documentBytes, limitBytes, exceeded}` — лимит остаётся
понятием контентного слоя, а не вызывающего. `commitLocalUpdate` не менялся: лимиты кадра и апдейта по-прежнему
проверяются до записи.

`noteSession.applyMirrorUpdate` вызывает гейт между предикатом схемы S4 и `Y.applyUpdate`, поэтому порядок
«схема → предел → запись» остался тем, который задала S4. Отказ — типизированный
`{applied: false, code: 'DOCUMENT_TOO_LARGE', limitBytes}`, где `limitBytes` — ровно
`PROTOCOL_LIMITS.maxEncodedDocumentBytes`; причина публикуется в снимок сессии как `documentLimit` и
снимается первой успешно применённой правкой (как и у входящего апдейта). Экран не менялся: существующая
полоска `note-view-document-too-large` внутри `note-view-content` уже рисует `documentLimitText`, а
`resolveNoteView` при этом отдаёт `content`, `canRetry === false`, заголовок и тело на месте — это
подтверждено существующими тестами `noteViewState.test.ts` и `readOnly.test.ts` (разметка страницы не
тронута).

Генератор и сценарий § G.1 вынесены в `src/test/fixtures/bodyBudget.ts` (mulberry32, `USEED = 20261113`,
цели `[50, 100]` КиБ, шаги 0–4) и переиспользуются и тестом, и скриптом: `scripts/measure-body-budget.mts`
печатает те же `KEY=VALUE`, что и до переезда. Новый тест
`src/shared/lib/content/compaction/__tests__/bodyBudget.test.ts` воспроизводит числа § G.1 побайтово и
печатает строку `[E4-S5]`; новый скан `src/shared/lib/content/document/__tests__/documentLimit.test.ts`
доказывает, что `524288` живёт только в `src/protocol/limits.ts` (и тестах), а в `editor-web/` и
`src/widgets/` его нет вовсе.

Новые файлы: `src/shared/lib/content/document/measure.ts`, `src/test/fixtures/bodyBudget.ts`,
`src/shared/lib/content/compaction/__tests__/bodyBudget.test.ts`,
`src/shared/lib/content/document/__tests__/documentLimit.test.ts`,
`_bmad-output/implementation-artifacts/evidence/E4-S5-document-limit.txt`,
`_bmad-output/implementation-artifacts/evidence/E4-S5-review-prompts.md`,
`_bmad-output/implementation-artifacts/spec-e4-s5-document-limit-visible.md`.
Правки в существующем коде: `src/shared/lib/content/tail/incoming.ts` (только импорт),
`src/shared/lib/content/tail/outgoing.ts`, `src/shared/lib/content/document/index.ts`,
`src/shared/lib/content/index.ts`, `src/entities/note/model/noteSession.ts` (гейт, код отказа, публикация
`documentLimit`), `scripts/measure-body-budget.mts`, тест `noteSession.test.ts`, `measurements.md`
(новый § E4-S5; § G.1 не переписан), `deferred-work.md` (две записи).
`contracts/`, `ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts`, `src/protocol/`, `steiger.config.ts`,
`editor-web/`, `src/widgets/**`, `src/pages/**`, `package.json` — без diff (проверено `git diff --stat`).

**Старые ожидания: что переписано и почему.**

1. `src/entities/note/model/__tests__/noteSession.test.ts` — тест S3 «апдейт сверх 921 600 Б не пишет
   строки и не отправляет байта» ожидал `MESSAGE_TOO_LARGE` из `commitLocalUpdate`. С S5 документный предел
   (524 288) строже лимита апдейта (921 600), поэтому такой апдейт отвергается раньше — кодом
   `DOCUMENT_TOO_LARGE`, до применения к документу. Ожидание переписано на новый код и дополнено проверкой
   «документ байт-в-байт прежний»; смысл AC3 S3 (ни строки, ни байта в сокет, типизированный отказ) сохранён,
   а сам лимит кадра не ослаблен и покрыт прямыми тестами `commitLocalUpdate` (`ordering.test.ts`,
   `limits.test.ts`). Молчаливым удалением это не является: причина — порядок отказов, заданный S4/S5.
2. `measurements.md` — § G.1 не переписывался; добавлен § E4-S5 с воспроизведением и стоимостью проверки.
3. `deferred-work.md` — только добавления (стоимость проверки, расхождение зеркала после отказа).

**Числа замеров (§ G.1 воспроизведён, а не пересказан).**

| Метрика | Значение |
| --- | --- |
| Снапшот после сессии, 100 КиБ | **143 405 Б** |
| Процент предела 524 288 | **27,35 %** |
| Коэффициент | **1 434,0 Б снапшота на 1 КиБ** (диапазон 1 350–1 485) |
| Шаги 0–4 | 135 184 / 135 870 / 66 631 / 138 295 / **143 405** |
| Надгробия после сессии | 7 959 Б (143 405 − 135 446) |
| Бюджет по тексту | **365,6 КиБ** — следствие `524 288 / 1 434,0`, не константа |
| Серия 50 КиБ | 74 225 Б, коэффициент 1 484,5 |
| Цена проверки предела на правке | 10,25 мс медиана (5 прогонов) при 100 КиБ |
| Скрипт после переезда генератора | числа совпали с § G.1; различаются только `*_MS` |

**Числа гейтов.**

| Метрика | Значение |
| --- | --- |
| `npx tsc --noEmit` | 0 (без вывода) |
| `npx oxlint` | 0 (`Found 0 warnings and 0 errors`, 337 файлов, 97 правил) |
| `npx steiger ./src` | 0 (`No problems found!`) |
| `npx vitest run src/shared/lib/content/tail` | 0 (5 файлов / 40 тестов) |
| `npx vitest run src/shared/lib/content/compaction` | 0 (8 файлов / 48 тестов) |
| `npx vitest run src/shared/lib/content/document` | 0 (4 файла / 40 тестов) |
| `npx vitest run src/pages/note-view` | 0 (2 файла / 35 тестов) |
| `npx vitest run src/entities/note/model/__tests__/noteSession.test.ts` | 0 (1 файл / 61 тест; было 57) |
| `npx vitest run` | 0 (**121** файл / **1318** тестов; было 119 / 1307) |
| `npm run ci` | 0 |
| Отказ по пределу: строк / кадров / изменений документа | 0 / 0 / 0 (байты состояния равны) |
| Скан `524288`: файлов-нарушителей в `src` | 1 (`src/protocol/limits.ts`) |
| Скан в `editor-web/` и `src/widgets/`: литерал и имя константы | 0 |
| Ассет: маркер `// src/protocol/limits.ts` / `maxEncodedDocumentBytes: 524288` | 1 / 1 (внутри одного объявления) |
| Диф границ (`contracts/`, спина, `transport.ts`, `protocol/`, `steiger.config.ts`, `editor-web/`, `widgets/`, `pages/`, `package.json`) | пусто |

Прирост против базы E4-S4 (`119` файлов / `1307` тестов): **+2** файла, **+11** тестов.

**Отклонения.**

1. **Гейт предела стоит в `noteSession.applyMirrorUpdate`, а не внутри `commitLocalUpdate`**, хотя
   «Файлы/пути» стори называли `outgoing.ts`. Причина: `commitLocalUpdate` асинхронный и вызывается после
   `Y.applyUpdate`, поэтому проверка внутри него означала бы «применили и передумали», а AC2 требует
   байт-в-байт прежний документ. Владение осталось в контентном слое: сравнение с лимитом живёт в
   `outgoing.ts` (`readLocalDocumentLimit`), `entities` его только зовёт; измерение — одно.
2. **Следствие порядка отказов:** апдейт больше 921 600 Б теперь отвергается документным пределом раньше
   лимита кадра (см. переписанное ожидание). Лимит кадра в `commitLocalUpdate` не ослаблен и покрыт прямыми
   тестами.
3. **Тест-скан AC4 живёт в `src/shared/lib/content/document/__tests__/`**, а не в `src/test/editor`:
   существующий скан `src/protocol/__tests__/limits.test.ts` исключает только пути с `__tests__`, поэтому
   тест со словом `524288` вне такой папки ломал бы старый гейт. Сам скан не ослаблен — наоборот, он
   проверяет ещё и `editor-web/`, `widgets/` и сгенерированный ассет.
4. **Ассет не менялся, но проверяется отдельно.** `assets/editor/editor-web.bundle.ts` — сгенерированная
   строка, внутри которой лежит скомпилированная копия `src/protocol/limits.ts`. Это тот же единственный
   источник, а не второе объявление: тест срезает ровно один блок по маркеру модуля и доказывает, что все
   числа лимитов (1048576/921600/16384 — по одному разу, 524288 — дважды в одном объекте) находятся внутри
   него, а второго `maxEncodedDocumentBytes:` в ассете нет. Молчаливого исключения из скана нет — исключение
   описано и проверено.
5. **Цена проверки — 10,25 мс при 100 КиБ, а не «0,8–1,4 мс», как оценивала S3.** Оценка считала одно
   кодирование; фактическая проверка кодирует документ и клон и применяет состояние к клону. Это число
   (NFR8, риск R4) записано в `measurements.md` § E4-S5; guard не ослаблен, дешёвый путь
   (инкрементальный учёт размера) — запись в `deferred-work.md`, а не правка по ходу.
6. **Расхождение зеркала после отказа.** WebView свою правку уже применил; нативный документ — нет, и до
   перезагрузки зеркала тексты расходятся. Лечится только исходом `applyState` в контракте моста S2, а
   `editorBridge`/`widgets` — за границей этой стори; запись в `deferred-work.md`, в объёме S5 этого нет.
7. **Слои ревью из `bmad-build` не запускались субагентами** (глубина делегирования исчерпана, как в
   S3/S4). Промпты трёх слоёв выписаны в `evidence/E4-S5-review-prompts.md`, сделан самопроверочный проход
   по диффу с порогом 10 находок; решения — в `## Review Triage Log` спеки. Две находки исправлены
   (размеченный тип отказа, type-only импорт), остальные отклонены или отложены с обоснованием.

**Открытые вопросы.** Новых, требующих решения до S6, нет. Для приёмки важно:

- (а) полоска `note-view-document-too-large` и её число на устройстве — приёмка S6; в тестах доказано
  решение `resolveNoteView` и неизменность разметки;
- (б) стоимость проверки на устройстве при 300–350 КиБ текста не измерена: 10,25 мс — хостовое число при
  100 КиБ, на телефоне оно будет другим; ослаблять guard нельзя, поэтому при проблеме — инкрементальный учёт
  (deferred-work);
- (в) сценарий «отказ виден при живом WebView» проверяется на устройстве: в тестах мост не поднимается
  (NFR2), а расхождение зеркала после отказа записано отдельной находкой.

