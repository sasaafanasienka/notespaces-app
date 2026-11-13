---
title: 'E4-S3 — правка персистится и уходит в сокет тем же путём'
type: 'feature'
created: '2026-11-13'
status: 'done'
baseline_commit: '6f94841631adaa6f4570396257a27904722877e6'
route: 'dispatch'
review_loop_iteration: 0
context:
  - '{project-root}/_bmad-output/implementation-artifacts/epic-4-editor/stories/E4-S3-local-edit-persist-then-send.md'
  - '{project-root}/_bmad-output/implementation-artifacts/epic-4-context.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** S2 довёл апдейт зеркала до нативного `Y.Doc` с меткой `EDITOR_MIRROR_ORIGIN`, но не
персистил и не отправлял его: `commitLocalUpdate` написан и покрыт, однако его никто не зовёт. Набранный
текст и заголовок живут только в памяти — при перезапуске теряются, в сокет не уходят, `notes.title`
не пересчитывается, а пустая заметка в правке всё ещё может показать «Заметка пуста».

**Approach:** одна точка правки в `noteSession`: апдейт зеркала применяется к нативному документу и сразу
отдаётся в `commitLocalUpdate` (он уже пишет строку в `yjs_updates`, затем зовёт переданный `send` — в
приложении `RealtimeHandle.sendUpdate`), без копирования и без ослабления лимитов. Заголовок идёт тем же
путём — это обычный апдейт `Y.Text('title')` из зеркала, поэтому `notes.title` остаётся производной с
единственным писателем и дебаунсом 300 мс. Пустое состояние правки решается чистой функцией
`resolveNoteView`, а не веткой в JSX.

## Boundaries & Constraints

**Always:** порядок «строка в `yjs_updates` (`seq`, `acked = 0`) → `send`» — один и тот же для тела и
заголовка; `commitLocalUpdate` переиспользуется, лимиты `PROTOCOL_LIMITS` (1 048 576 / 921 600) не
ослабляются; `send === false` оставляет строку `acked = 0` и не удаляет её; `Y.Doc` остаётся владельцем
контента (AD-27); заголовок пишет только контентный слой (`titleWriter`), 300 мс — `TITLE_DEBOUNCE_MS`;
отказ типизирован (`ContentError` с кодом); логов контента нет; тесты — на фейковой базе, фейковом сокете
и фейковых таймерах, WebView не поднимается.

**Never:** outbox и `sync/push`/`sync/pull`; изменение критерия компакции (AR4); read-only по схеме (S4);
предел документа (S5); awareness, undo/redo, checklist-редактор; второй писатель `notes.title`; правки
`contracts/`, spine, `src/shared/api/transport.ts`, `src/protocol/`, `steiger.config.ts`,
`editor-web/`, `src/widgets/editor-host`; новые зависимости; логирование текста, байтов и base64.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| MIRROR_EDIT | апдейт зеркала, сокет открыт | строка `yjs_updates` (`seq`, `acked = 0`) **до** `sendUpdate`; тот же апдейт уходит в сокет один раз | — |
| SEND_FAILED | `sendUpdate` вернул `false` | строка остаётся `acked = 0`, не удаляется; `Y.Doc` правку содержит | нет исключения |
| DB_FAILED | исключение на записи строки | `sendUpdate` не вызывается ни разу; строк нет | `ContentError` `TAIL_PERSIST_FAILED`, ошибка в снимке экрана |
| TOO_LARGE | апдейт > 921 600 Б (кадр > 1 048 576) | 0 строк в `yjs_updates`, 0 байт в сокет | `ContentError` `MESSAGE_TOO_LARGE` |
| TITLE_EDIT | апдейт `Y.Text('title')` из зеркала | `notes.title` пересчитан единственным писателем через 300 мс, список уведомлён | отказ записи заголовка не рушит правку |
| EMPTY_EDIT | пустой документ, режим правки | пустой параграф в зеркале, `note-view-empty` нет, панель доступна | — |
| EMPTY_READ | пустой документ, нативный read-only | `note-view-empty` виден как раньше (UX-DR4) | — |

</frozen-after-approval>

## Code Map

- `src/entities/note/model/noteSession.ts` — точка правки: `applyMirrorUpdate` применяет апдейт с
  `EDITOR_MIRROR_ORIGIN` и ставит в ту же очередь портов задачу `deps.commitLocalUpdate({noteId,
  generation, update, doc, send})`; `send` читает `session.handle` в момент вызова и возвращает `false`,
  если сокета нет. `generation` — поколение открытого документа (`note.generation`, как в
  `openNoteDocument`). Новая зависимость `NoteSessionDeps.commitLocalUpdate` — обязательная.
- `src/entities/note/model/useOpenNote.ts` — проводка: `commitLocalUpdate` из `@/shared/lib/content`
  передаётся в контроллер как есть (`(input) => commitLocalUpdate(input)`), без опций — дефолтные база и
  писатель заголовка.
- `src/shared/lib/content/tail/outgoing.ts` — не переписывается: порядок «append → send», проверка обоих
  лимитов до записи и `titleWriter.schedule` уже там (E3-S4). Ноль diff'а — доказательство переиспользования.
- `src/pages/note-view/model/noteViewState.ts` — входы `editable` и `hasBlocks`, выход `showEmptyNote`
  (`!showTitle && !hasBlocks && !editable`): пустое тело в правке — не надпись, а пустой параграф (UX-DR5).
- `src/pages/note-view/ui/NoteViewPage.tsx` — передаёт `editable: note.editor !== null`, `hasBlocks` и
  рисует надпись только по `view.showEmptyNote`; режим правки не меняется.
- `src/shared/lib/content/title/titleWriter.ts` — единственный писатель `notes.title`; не меняется.
- `src/entities/note/model/__tests__/noteSession.test.ts` — журнал «строка → send» на настоящем
  `commitLocalUpdate` + `openTestDatabase` + драйвер-обёртка, фейковый handle пишет `sendUpdate` в трассу.
- `src/shared/lib/content/title/__tests__/titleWriter.test.ts` — скан писателей колонки (`UPDATE notes
  SET title`) по `src`; дебаунс 300 мс уже проверен там же.
- `src/shared/lib/content/tail/__tests__/{ordering,localEditMeasurements}.test.ts` — лимиты без записи
  строки (уже есть) и числа стоимости правки для `measurements.md` § E4-S3.
- `src/test/local-edit/{localEdit,boundaries}.test.ts` — сшивка трёх слоёв (зеркало → `yjs_updates` →
  кадр → `notes.title` через 300 мс) и скан «мост кадров не шлёт». Живут в `src/test`, потому что
  `entities` не имеет права ходить во внутренние модули `shared/lib` (Steiger
  `fsd/no-public-api-sidestep`), а `src/test` — не слой FSD.
- Не трогать: `src/shared/lib/realtime/**` (движок, `sendUpdate` уже готов), `src/protocol/**`,
  `contracts/**`, `ARCHITECTURE-SPINE.md`, `steiger.config.ts`, `editor-web/**`, `src/widgets/**`.

## Tasks & Acceptance

**Execution:**
- [ ] `src/entities/note/model/noteSession.ts` — `commitLocalUpdate` в зависимостях и в `applyMirrorUpdate`
  (apply → очередь → persist → send), `send` из `session.handle` — единственный путь правки.
- [ ] `src/entities/note/model/useOpenNote.ts` — проводка контентного координатора.
- [ ] `src/pages/note-view/model/noteViewState.ts` + `src/pages/note-view/ui/NoteViewPage.tsx` — пустое
  тело в правке без `note-view-empty`, решение в чистой функции.
- [ ] `src/entities/note/model/__tests__/noteSession.test.ts` — порядок, `send === false`, отказ базы,
  лимиты, пустой документ, заголовок.
- [ ] `src/shared/lib/content/title/__tests__/titleWriter.test.ts` — скан единственного писателя колонки.
- [ ] `src/shared/lib/content/tail/__tests__/localEditMeasurements.test.ts` — замер стоимости правки и
  base64-моста (числа в `measurements.md`).
- [ ] `src/widgets/editor-host/model/__tests__/webviewBoundary.test.ts` — скан «мост кадров не шлёт».
- [ ] `_bmad-output/implementation-artifacts/measurements.md` § E4-S3, отчёт в файле стори, один коммит.

**Acceptance Criteria:**
- Given апдейт зеркала и открытый сокет, when он принят, then строка `yjs_updates` появляется раньше
  `sendUpdate`, и оба шага видны в журнале вызовов, а не в комментарии.
- Given `sendUpdate` вернул `false`, when правка завершилась, then строка `acked = 0` на месте, документ
  содержит правку, следующая успешная отправка не создаёт вторую строку на тот же апдейт.
- Given апдейт больше 921 600 Б, when его проводят, then 0 строк, 0 байт в сокет, отказ — код.
- Given правку заголовка, when она приходит из зеркала, then `Y.Text('title')` меняется тем же путём, а
  `notes.title` пересчитывается единственным писателем не позже 300 мс и список об этом узнаёт.
- Given пустой документ в режиме правки, when экран открыт, then `resolveNoteView` даёт `showEmptyNote =
  false`, и `note-view-empty` в правке не рисуется.
- Given гейты, when их гоняют, then `tsc`/`oxlint`/`steiger ./src`/`vitest`/`npm run ci` — код 0;
  `contracts/`, spine, `transport.ts`, `src/protocol/`, `steiger.config.ts` без diff.

## Implementation Notes

**Что изменено.** Точка правки одна и живёт в контроллере: `applyMirrorUpdate` применяет апдейт зеркала
к нативному документу с `EDITOR_MIRROR_ORIGIN`, а затем ставит в очередь портов `deps.commitLocalUpdate`
с `{noteId, generation, update, doc, send}`; `send` читает `session.handle` в момент вызова. Обязательная
зависимость `NoteSessionDeps.commitLocalUpdate` проводлена в `useOpenNote` настоящим `commitLocalUpdate`
контентного слоя без опций — база и писатель заголовка в приложении остаются дефолтными, а тест подменяет
базу и сокет. `src/shared/lib/content/tail/outgoing.ts`, `titleWriter.ts`, `src/shared/lib/realtime/**`,
`src/protocol/**`, `contracts/`, spine, `transport.ts`, `steiger.config.ts`, `editor-web/**`,
`src/widgets/**` не менялись — ни строки.

**Пустой документ в правке.** Решение перенесено из JSX в чистую функцию: у `NoteViewInput` появились
`editable` и `hasBlocks`, у `NoteView` — `showEmptyNote`. Страница передаёт `editable: note.editor !== null`
(гейт `TEXT` + схема уже решён в `entities/note`) и рисует надпись только по `view.showEmptyNote`.

**Почему AC4 доказан двумя тестами, а не одним.** Сшивка «зеркало → колонка» пересекает `entities` и
внутренности `shared/lib` (`createTitleWriter` — не публичный API); Steiger `fsd/no-public-api-sidestep`
запрещает такой импорт из `entities`, а расширять публичный API контентного слоя ради теста я не стал.
Поэтому `noteSession.test.ts` доказывает, что заголовок идёт тем же путём и что координатор получает
именно открытый документ (иначе писатель читал бы чужое состояние), а `src/test/local-edit/localEdit.test.ts`
— полную цепочку до `notes.title` и до сигнала списку через 300 мс на настоящей SQLite.

**Числа.** `tsc` 0, `oxlint` 0 (328 файлов), `steiger ./src` 0, `vitest run` 0 — **117 файлов / 1278
тестов** (было 114 / 1256: +3 файла, +22 теста), `npm run ci` 0. Замер § E4-S3: правка 16 Б → кадр 19 Б,
мост 2 сообщения / 85 символов, `commitLocalUpdate` 1,071 мс (медиана) и 6,342 мс (максимум), отказ
921 601 Б — `MESSAGE_TOO_LARGE`, 0 строк, 0 кадров.

**Отклонения.** (1) Скан «мост кадров не шлёт» изначально был добавлен в
`src/widgets/editor-host/model/__tests__/webviewBoundary.test.ts` и вынесен в
`src/test/local-edit/boundaries.test.ts`: правка `src/widgets/**` противоречила границе этой же спеки.
(2) `generation` для строки берётся из проекции (поколение открытого документа), как в `openNoteDocument`;
тикетный `generation` не перечитывается — расхождение поколений это предмет S4/AD-35, не S3.
(3) Возврат `sent` из `commitLocalUpdate` намеренно не влияет на экран: «не отправлено» — штатное
состояние (индикатор соединения уже показывает офлайн), а повторная отправка — эпик синхронизации
(outbox вне объёма).

## Spec Change Log

## Review Triage Log

Слои ревью (`blind-hunter`, `edge-case-hunter`, `verification-gap`) не запускались: в этой сессии
субагенты недоступны (глубина делегирования исчерпана), а выдумывать находки ревьюеров нельзя. Вместо
них — самопроверочный проход по диффу и полный прогон гейтов. Проверенные вопросы и исход:

- «Может ли `sendUpdate` бросить после записи строки?» — нет: `sendLocalUpdate` ловит
  `ProtocolFrameError` и возвращает `false`, поэтому строка остаётся `acked = 0`, а не превращается в
  исключение после персиста.
- «Не появится ли вторая строка на тот же апдейт?» — нет: у контроллера нет пути повторной отправки,
  а `commitLocalUpdate` вызывается ровно один раз на последовательность моста (закрытие `end`).
- «Может ли апдейт сверх 921 600 Б дойти до координатора через мост?» — нет: `createBridgeSequence`
  отвергает последовательность раньше (`SEQUENCE_TOO_LARGE`); проверка в координаторе — вторая линия,
  и её тест вызывает порт напрямую.
- «Не читает ли писатель заголовка уничтоженный документ?» — читает, и это безопасно: `Y.Doc.destroy()`
  не очищает `share`, а тот же путь уже существует у входящих апдейтов (E3-S4).

## Design Notes

Почему персист внутри контроллера, а не в мосту. Мост (S2) не имеет права знать ни базу, ни сокет — это
зафиксировано сканом `src/widgets/editor-host/model/__tests__/webviewBoundary.test.ts` и сканом S3
`src/test/local-edit/boundaries.test.ts`. Контроллер уже держит и документ, и handle, поэтому
«применить → записать → отправить» живёт в одном месте, а `commitLocalUpdate` остаётся единственным
координатором порядка: контроллер передаёт ему `send` и `doc`, но не повторяет ни проверок лимитов, ни
планирования заголовка.

Почему `generation` берётся у открытого документа. Строка `yjs_updates` скоупится по `(note_id,
generation, seq)` (AD-34), а `openNoteDocument` открывает документ поколением из проекции; писать строку
под другим поколением значило бы не найти её при следующем открытии.

## Verification

**Commands:**
- `npx tsc --noEmit` — код 0, без вывода.
- `npx oxlint` — код 0, 0 warnings.
- `npx steiger ./src` — код 0, `No problems found!`.
- `npx vitest run src/entities/note/model/__tests__/noteSession.test.ts` — код 0.
- `npx vitest run src/shared/lib/content/tail` — код 0.
- `npx vitest run` — код 0, прежние тесты Epic 1–3 зелёные.
- `npm run ci` — код 0.
