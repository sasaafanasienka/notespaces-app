---
title: 'E4-S5 — предел документа виден'
type: 'feature'
created: '2026-11-13'
status: 'done'
baseline_commit: '506d3f7cc6cf8bfb85cfab9fd633fda43d0c2c7a'
route: 'dispatch'
review_loop_iteration: 0
context:
  - '{project-root}/_bmad-output/implementation-artifacts/epic-4-editor/stories/E4-S5-document-limit-visible.md'
  - '{project-root}/_bmad-output/implementation-artifacts/epic-4-context.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** S3 сделал путь правки боевым, S4 закрыл схему, но предел документа проверяется только на
входящем апдите (`receiveRemoteUpdate`). Локальная правка зеркала применяется к `Y.Doc` и уходит в
`commitLocalUpdate` без проверки размера: документ может перевалить за
`PROTOCOL_LIMITS.maxEncodedDocumentBytes` (524 288), строка ляжет в `yjs_updates`, кадр уйдёт в сокет, а
пользователь не узнает, почему правка не должна была пройти. Существующая полоска
`note-view-document-too-large` умеет показывать причину, но локальный отказ до неё не доходит.

**Approach:** локальный путь получает тот же типизированный отказ `DOCUMENT_TOO_LARGE` с `limitBytes`, что и
входящий: одна измеряющая функция (`measureDocumentWithUpdate`) выносится из `tail/incoming.ts` в общий
модуль без изменения поведения, проверка стоит **после** схемы и **до** `Y.applyUpdate` и до записи, поэтому
документ, `yjs_updates` и сокет остаются нетронутыми, а снимок сессии публикует `documentLimit` для уже
существующей полоски. Числа § G.1 (100 КиБ → 143 405 Б, коэффициент 1 350–1 485 Б/КиБ, 27,35 %, бюджет
≈350–390 КиБ текста) воспроизводятся тестом на детерминированном генераторе из
`scripts/measure-body-budget.mts`, вынесенном в импортируемый модуль.

## Boundaries & Constraints

**Always:** владелец контента — нативный `Y.Doc` (AD-27); порядок отказов «схема → предел → запись», предел
проверяется до `Y.applyUpdate` и до `appendUpdate`, поэтому 0 строк в `yjs_updates`, 0 байт в сокет и
байт-в-байт прежний документ (AD-5, AD-34); лимит один — `PROTOCOL_LIMITS.maxEncodedDocumentBytes`,
`limitBytes` отказа берётся оттуда же, второго литерала нет (NFR5); причина — эфемерное состояние экрана, в
SQLite не пишется (AD-41); отказ типизирован кодом, а не строкой (AD-38); экран не меняется: полоска
`note-view-document-too-large` уже стоит внутри `note-view-content`, заголовок и тело остаются, `canRetry`
остаётся `false` (UX-DR2); измерение размера одно — общая функция, второй реализации нет; тесты без сети,
WebView не поднимается, реальных таймеров нет (NFR2); ни текста, ни байтов, ни base64 в логах (AD-39).

**Never:** смена предела документа и второй лимит; предупреждение «скоро предел» с отдельным порогом; вторая
полоска, второй экран, вторая кнопка и второй текст причины; правки `src/pages/**` (полоска не меняется),
`editor-web/`, `src/widgets/**`, `contracts/`, `ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts`,
`src/protocol/`, `steiger.config.ts`; изменение критерия компакции по `DURABLE_STATE_VECTOR` (AR4); бюджет
устройства 64 MiB, сессионный бюджет prefetch 12 MiB и политика вытеснения (AD-55); outbox, sync/push,
sync/pull, change feed, purge, серверная чистка Y.Doc, клиентский rebase (Q2), checklist-редактор,
awareness, undo/redo; новые зависимости; переписывание чисел § G.1 в `measurements.md`.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| EDIT_100_KIB | документ с 100 КиБ текста, правка зеркала | `applied: true`; 1 строка `yjs_updates`; 1 кадр; документ ≈143 405 Б после сессии § G.1 | — |
| LIMIT_LOCAL | правка, после которой снапшот > 524 288 | `{applied: false, code: 'DOCUMENT_TOO_LARGE', limitBytes: 524 288}`; 0 строк; 0 кадров; `Y.Doc` байт-в-байт прежний; `documentLimit` в снимке | типизированный код, без исключения и без лога |
| SCHEMA_THEN_LIMIT | схема неизвестна **и** правка сверх предела | отказ `SCHEMA_UNSUPPORTED` (первым), документа не касаемся | типизированный код |
| LIMIT_THEN_SEND | отказ по пределу, затем правка в пределах | отказ не пишет и не шлёт; следующая правка проходит, `documentLimit` снимается | — |
| FRAME_OVERSIZE | апдейт > 921 600 Б (он же делает документ > 524 288) | отказ по документному пределу раньше, чем по кадру: 0 строк, 0 кадров, документ не изменён | `DOCUMENT_TOO_LARGE`; `MESSAGE_TOO_LARGE` остаётся у прямого `commitLocalUpdate` |

</frozen-after-approval>

## Code Map

- `src/shared/lib/content/tail/incoming.ts` — `measureDocumentWithUpdate` (строки 272–304) переезжает в
  `document/measure.ts` без изменения поведения; `receiveRemoteUpdate` сохраняет порядок «клонировать →
  измерить → `null` = карантин → сравнить с `PROTOCOL_LIMITS.maxEncodedDocumentBytes` → записать».
- `src/shared/lib/content/document/measure.ts` — новый модуль: ровно одна реализация измерения
  (`Y.encodeStateAsUpdate(doc)` → `applyUpdate` в клон → `encodeStateAsUpdate(candidate).length`; `null` —
  байты не применяются). Публикуется через `document/index.ts` и `content/index.ts`.
- `src/shared/lib/content/tail/outgoing.ts` — новый `readLocalDocumentLimit(doc, update)`: измеряет общим
  модулем, сравнивает с `PROTOCOL_LIMITS.maxEncodedDocumentBytes`, отдаёт `{documentBytes, limitBytes,
  exceeded}`. `commitLocalUpdate` не меняется: он по-прежнему проверяет лимиты кадра/апдейта до записи, но
  до него слишком большой апдейт уже не доходит (проверка стоит до `Y.applyUpdate`).
- `src/entities/note/model/noteSession.ts` — в `applyMirrorUpdate` после предиката `resolveNoteEditability`
  и **до** `Y.applyUpdate`: отказ `DOCUMENT_TOO_LARGE` с `limitBytes`, публикация `documentLimit`; при
  успешном применении `documentLimit` снимается. `NoteMirrorRefusalCode`/`NoteMirrorUpdateResult` получают
  код `DOCUMENT_TOO_LARGE` (с `limitBytes`).
- `src/pages/note-view/model/noteViewState.ts`, `src/pages/note-view/ui/NoteViewPage.tsx` — **не меняются**:
  `content` + `documentLimitText` + `canRetry === false` и полоска уже есть; тесты `noteViewState.test.ts`
  это подтверждают.
- `src/test/fixtures/bodyBudget.ts` — новый импортируемый модуль: `mulberry32`, `WORDS`, генератор блоков
  (`buildBodyBudgetBlocks`), сборка документа схемы v1 (`createBodyBudgetDocument`), шаги сессии § G.1
  (замена текста у каждого 5-го абзаца, удаление второй половины, вставка обратно, 100 правок «печати»),
  снимок видимых блоков и статистика. Код переносится из скрипта дословно.
- `scripts/measure-body-budget.mts` — берёт генератор и шаги из `src/test/fixtures/bodyBudget.ts`, печатает
  те же `KEY=VALUE`; числа § G.1 не переписываются, скрипт перезапускается и сверяется.
- Тесты: `src/shared/lib/content/compaction/__tests__/bodyBudget.test.ts` (100 КиБ → 143 405 Б,
  коэффициент 1 434,0 Б/КиБ, 27,35 %, бюджет 365,6 КиБ — следствие), `src/test/editor/documentLimit.test.ts`
  (скан литералов: `src`, `editor-web/`, `src/widgets`, сгенерированный ассет — одно объявление),
  `src/entities/note/model/__tests__/noteSession.test.ts` (локальный отказ: 0 строк, 0 кадров, документ
  прежний, `documentLimit` в снимке; 100 КиБ проходит).

## Tasks & Acceptance

**Execution:**
- [x] `src/shared/lib/content/document/measure.ts` — вынести `measureDocumentWithUpdate` дословно — одно
      измерение на оба пути.
- [x] `src/shared/lib/content/tail/incoming.ts` — импорт из общего модуля, поведение прежнее.
- [x] `src/shared/lib/content/tail/outgoing.ts` — `readLocalDocumentLimit` (измерение + сравнение с
      `PROTOCOL_LIMITS`) — проверка до записи и до применения.
- [x] `src/shared/lib/content/document/index.ts`, `src/shared/lib/content/index.ts` — публикация измерения и
      проверки для `entities` (AD-50).
- [x] `src/entities/note/model/noteSession.ts` — гейт предела в `applyMirrorUpdate`, код с `limitBytes`,
      публикация и снятие `documentLimit`.
- [x] `src/test/fixtures/bodyBudget.ts` — генератор и сессия § G.1 как импортируемый модуль.
- [x] `scripts/measure-body-budget.mts` — перевести на фикстуру, перезапустить, сверить числа с § G.1.
- [x] `src/shared/lib/content/compaction/__tests__/bodyBudget.test.ts` — точное воспроизведение чисел § G.1
      и вывод бюджета текста.
- [x] `src/shared/lib/content/document/__tests__/documentLimit.test.ts` — скан литералов и доказательство
      одного объявления в ассете (рядом с другими стражами контентного слоя: скан `limits.test.ts`
      исключает только `__tests__`, и тест со словом `524288` вне неё ломал существующий гейт).
- [x] `src/entities/note/model/__tests__/noteSession.test.ts` — локальный предел (0/0/байты) и 100 КиБ;
      переписать ожидание S3 «апдейт >921 600» на документный предел.
- [x] `_bmad-output/implementation-artifacts/evidence/E4-S5-document-limit.txt`,
      `_bmad-output/implementation-artifacts/measurements.md` (§ E4-S5, § G.1 не переписывается),
      `_bmad-output/implementation-artifacts/epic-4-editor/stories/E4-S5-document-limit-visible.md`.

**Acceptance Criteria:**
- Given документ с 100 КиБ текста, when сессия § G.1 прогоняется на детерминированном генераторе, then
  снапшот равен 143 405 Б (27,35 % от 524 288), коэффициент 1 434,0 Б/КиБ лежит в 1 350–1 485, бюджет
  текста ≈365,6 КиБ — следствие коэффициента, а не константа в коде.
- Given правка, после которой снапшот > 524 288, when её применяют локально, then отказ
  `DOCUMENT_TOO_LARGE` с `limitBytes = PROTOCOL_LIMITS.maxEncodedDocumentBytes`, 0 строк, 0 кадров, документ
  байт-в-байт прежний, проверка стоит до записи.
- Given тот же отказ, when экран решается, then `resolveNoteView` даёт `content`, `documentLimitText`
  непустой, `canRetry === false`, заголовок и тело на месте, полоска — существующая
  `note-view-document-too-large` (страница не меняется).
- Given тест-скан `src`, `editor-web/`, `src/widgets` и сгенерированного ассета, when ищут литерал `524288`,
  then он есть только в `src/protocol/limits.ts` (и тестах), а в ассете одно встроенное объявление
  единственного источника; потребители зовут `PROTOCOL_LIMITS`.
- Given гейты, when их гоняют, then `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`,
  `npx vitest run`, `npm run ci` — код 0; `contracts/`, `ARCHITECTURE-SPINE.md`, `transport.ts` без diff;
  критерий компакции по `DURABLE_STATE_VECTOR` не менялся.

## Implementation Notes

- `measureDocumentWithUpdate` перенесена из `tail/incoming.ts` в `document/measure.ts` дословно (тот же
  клон, тот же `null`-исход); `incoming.ts` только импортирует её, поэтому входящий путь не изменился.
- Гейт предела стоит в `noteSession.applyMirrorUpdate` между предикатом схемы и `Y.applyUpdate` и зовёт
  `readLocalDocumentLimit` из `tail/outgoing.ts`; у отказа есть `limitBytes`, а `documentLimit` в снимке
  публикуется и снимается первой успешной правкой.
- Ассет `assets/editor/editor-web.bundle.ts` намеренно не трогался: в нём одно встроенное объявление
  `src/protocol/limits.ts` (`1048576`/`921600`/`16384` — по одному разу, `524288` — дважды в одном объекте).
  Скан это доказывает срезом от маркера модуля, а не молчаливым исключением.
- Правило скана `src/protocol/__tests__/limits.test.ts` исключает только `__tests__`, поэтому тест-скан S5
  живёт в `src/shared/lib/content/document/__tests__/`: иначе он ловил бы сам себя и ломал существующий гейт.
- Замер: 143 405 Б, 1 434,0 Б/КиБ, 27,35 %, бюджет 365,6 КиБ, надгробия 7 959 Б — совпало с § G.1.
  Стоимость проверки предела на правке — 10,25 мс медиана при 100 КиБ (два полных кодирования плюс клон);
  это заметно больше оценки S3 «0,8–1,4 мс», потому что оценка считала одно кодирование. Записано в
  `measurements.md` § E4-S5 и `deferred-work.md` (инкрементальный учёт размера), guard не ослаблен.

## Spec Change Log

## Review Triage Log

Субагенты ревью недоступны (глубина делегирования исчерпана, как в S3/S4 E4); промпты трёх слоёв
выписаны в `evidence/E4-S5-review-prompts.md`. Ниже — самопроверочный проход по диффу (144 КБ, порог
N = 10) с проверкой каждой находки по коду.

| # | Находка | Вердикт | Что сделано / почему |
| --- | --- | --- | --- |
| 1 | `NoteMirrorUpdateResult` нёс `limitBytes?` у всех кодов отказа, поэтому `SCHEMA_UNSUPPORTED` мог «объясняться» пределом и дискриминация по коду ослабла | medium | **patch**: тип стал размеченным объединением; `limitBytes` есть только у `DOCUMENT_TOO_LARGE` |
| 2 | `outgoing.ts` импортировал `yjs` как значение, хотя использует только тип `Y.Doc` | low | **patch**: `import type * as Y from 'yjs'` |
| 3 | Проверка предела на каждой локальной правке стоит 10,25 мс при 100 КиБ (два полных кодирования и клон) — это заметно на вводе (NFR8, R4) | medium | **defer**: ослаблять guard запрещено интентом (AC2, NFR8); инкрементальный учёт размера — запись в `deferred-work.md`, число — в `measurements.md` § E4-S5 |
| 4 | После отказа зеркало считает правку применённой, нативный `Y.Doc` её не содержит: до перезагрузки WebView тексты расходятся | medium | **defer**: лечится только исходом `applyState` в контракте моста S2 (граница стори запрещает `editorBridge`/`widgets`); запись в `deferred-work.md` |
| 5 | В `NoteViewPage` две JSX-копии полоски `note-view-document-too-large` — можно прочитать как «вторая полоска» | false | Копии в взаимно исключающих ветках (нативный read-only и редактор), на экране одна; страница не менялась с E3H-S3, AC3 запрещает второй экран/состояние, а не вторую ветку одной разметки |
| 6 | Скан ассета опирается на формат минифицированного объявления (`maxEncodedDocumentBytes: 524288`, маркер `// src/protocol/limits.ts`) | false | Это и есть предмет проверки: при смене формата сборки тест падает громко, и ассет проходит повторное ревью — молчаливое исключение запрещено AC4 |
| 7 | Скан `src` в новом тесте не проверяет файлы `*.test.ts` вне `__tests__` | false | AC4 разрешает литерал в тестах; существующий скан `limits.test.ts` тоже исключает тесты, а новый тест не ослабляет его |
| 8 | `LocalDocumentLimit.documentBytes` не используется в продакшен-коде | low | Отклонено: поле — диагностика для теста и отчёта (размер до/после), вреда нет, удаление обеднило бы отказ |
| 9 | Гейт предела не внутри `commitLocalUpdate`, хотя «Файлы/пути» стори называли `outgoing.ts` | false | Проверка обязана стоять до `Y.applyUpdate` (AC2: документ не изменён), а `commitLocalUpdate` вызывается после применения; отклонение и причина записаны в `## Design Notes` и отчёте стори |
| 10 | Тест-скан AC4 переехал из `src/test/editor` в `src/shared/lib/content/document/__tests__` | low | **patch**: путь в спеке и отчёте исправлен; причина — скан `limits.test.ts` исключает только `__tests__`, иначе существующий гейт краснел на слове `524288` в новом тесте |
| 11 | Число `limitCheckMsMedian` (10,25 мс) расходится с оценкой S3 «0,8–1,4 мс» | false | Оценка S3 считала одно кодирование и была помечена как ожидание; измеренная цена двух кодирований и клона записана числом, а не подогнана |

## Design Notes

Почему гейт не внутри `commitLocalUpdate`. Он асинхронный: к моменту его вызова `Y.applyUpdate` уже
применил апдейт, а AC2 требует байт-в-байт прежний документ. Поэтому проверка стоит в локальном пути до
применения (`outgoing.ts` владеет сравнением с лимитом, `noteSession` вызывает его между схемой и
применением). Следствие: апдейт больше 921 600 Б теперь отвергается документным пределом раньше, чем
лимитом кадра; сам `commitLocalUpdate` не ослаблен, и его отказ `MESSAGE_TOO_LARGE` покрыт прямыми тестами.

## Verification

**Commands:**
- `npx tsc --noEmit` — 0.
- `npx oxlint` — 0.
- `npx steiger ./src` — 0.
- `npx vitest run src/shared/lib/content/compaction/__tests__/bodyBudget.test.ts` — 0, печатает `[E4-S5]`.
- `npx vitest run src/shared/lib/content/document/__tests__/documentLimit.test.ts` — 0.
- `npx vitest run src/entities/note/model/__tests__/noteSession.test.ts` — 0.
- `npx vitest run src/shared/lib/content/tail` — 0.
- `npx vitest run src/pages/note-view` — 0.
- `node --experimental-strip-types scripts/measure-body-budget.mts` — те же числа, что § G.1.
- `npx vitest run` и `npm run ci` — 0.
- `git diff --stat 506d3f7cc6cf8bfb85cfab9fd633fda43d0c2c7a -- contracts
  _bmad-output/planning-artifacts/architecture src/shared/api/transport.ts src/protocol steiger.config.ts
  editor-web src/widgets src/pages` — пусто.
