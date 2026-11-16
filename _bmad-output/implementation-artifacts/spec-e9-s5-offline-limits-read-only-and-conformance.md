---
title: 'E9-S5 — офлайн, предел, read-only и conformance'
type: 'feature'
created: '2026-11-16'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: 7f0597edc93f77290777380d94760074776f52b1
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** обещание офлайна держится только на половине пути: правка чек-листа без сети durable
(`yjs_updates`, `acked = 0`), но сама не доезжает. На upgrade движок отправляет только `sync-step-1`
(`src/shared/lib/realtime/engine.ts:583–609`), `sendUpdate` (`:249`) зовётся лишь из живой правки, а
`readTail` читается только при открытии заметки. Это названо в `deferred-work.md` (E5-S2: «повторной
отправки хвоста в коде нет»). Для чек-листа это значит «сохранилось, но никуда не поехало». Второй шов:
отказ по пределу документа (`DOCUMENT_TOO_LARGE`) на пути пунктов возвращается кодом, но не доходит до
существующей полоски `note-view-document-too-large`, а состояние «не сохранено» экран не показывает
вовсе.

**Approach:** переотправка — не шаг сессии и не второй триггер. Новый чистый модуль контентного слоя
`tail/resend.ts` читает `readTail`, фильтрует `acked === false && quarantined === false`, сортирует по
`seq`, шлёт `send(row.update)` по порядку и останавливается на первом `false`; он ничего не пишет и
`acked` не ставит. Контроллер открытой заметки вызывает его на **переходе** статуса в `connected` в уже
существующей подписке (`noteSession.ts:956–963`), под теми же гвардами `closing`/`active`/`epoch`, что у
порта чек-листа. Отказ по пределу из двери записи публикуется в существующую `view.documentLimit`, а
факт «не доставлено» — новый булев снимок сессии `pendingSend`, который читает модель экрана чек-листа
(`checklistEditorState`) и печатает существующая разметка списка одной новой подписью. Чужое поколение,
карантин, неизвестная схема и отзыв доступа остаются отказами до записи и до кадра; conformance
`yjsSchema` исполняется на пути записи.

## Boundaries & Constraints

**Always:** переотправка вешается только на существующее событие «соединение установлено»: один вызов на
переход `!== 'connected' → 'connected'`, без таймера, интервала, цикла повторов и второго оркестратора;
порядок AD-30 (snapshot → push → pull до `hasMore:false` → tickets → `yjs-exchange` → compaction), ровно
один push и один pull, страница+курсор одной транзакцией — не переставляются. Переотправка **не**
подтверждает: `acked` ставит только компакция по DV (AD-34 + Q1), поэтому в `tail/resend.ts` нет
`appendUpdate`, `markAcked`, `deleteAcked`, `DELETE`, `UPDATE`, транзакций и записи вообще; она читает
существующие строки и зовёт `send` теми же байтами. Карантинные строки (`quarantined = 1`) и строки чужой
`generation` не отправляются (AD-35); чужая `epoch` или закрытая сессия — переотправка не начинается
(AD-36); `send === false` на середине останавливает очередь до следующего `connected`. Предел — только
`PROTOCOL_LIMITS.maxEncodedDocumentBytes` (524 288) через `readLocalDocumentLimit`, отказ — существующий
`DOCUMENT_TOO_LARGE` с `limitBytes`, полоска — существующая `note-view-document-too-large`
(`noteViewState.ts:325–326`, `:293–300`). Неизвестная `schemaVersion` — read-only: ноль строк и ноль
кадров (AD-35, AD-43). Лимиты 1 048 576 / 921 600 / 524 288 / 16 384 / 262 144 — только из существующих
констант; backoff 250…30 000 и ping 25 000 не трогаются. `tail/outgoing.ts` и `tail/incoming.ts` — без
diff (durable-before-send не переписывается). Схема v7: ни таблиц, ни колонок, ни миграций. Слои AD-50:
модуль — `shared/lib/content`, вызов — `entities/note`, модель и разметка — `entities/note`, страница не
импортирует `shared/lib`; `local/pages-no-shared-lib` и `steiger.config.ts` не ослабляются. Контент не
логируется (AD-39): в тестах и отчёте только id, коды, счётчики, размеры.

**Never:** второй `sendUpdate`-продюсер (страж `src/test/local-edit/boundaries.test.ts:62–68` обязан
остаться с единственным файлом `noteSession.ts`); новый SQL, вторая таблица, новая колонка, миграция;
переотправка хвоста **неоткрытых** заметок и фоновая синхронизация; переотправка как шаг сессии или
внутри оркестратора; второй литерал и вторая константа лимита; вторая полоска, второй экран, вторая
кнопка; повторная отправка после `4002`/`1008`; правки `contracts/`, спины,
`src/shared/api/transport.ts`, `src/protocol/`, `package.json`, `editor-web/`, `scripts/`,
`src/shared/lib/realtime/*`; новые зависимости; подтверждение удаления (вариант B) и Q2; сквозной
сценарий S6.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| OFFLINE_THEN_CONNECTED | три pending-строки `seq` 1,2,3, `connected` | три `send` в порядке 1,2,3, байты — ровно из строк | N/A |
| REPEATED_CONNECTED | второй `connected` по той же паре | те же байты уходят снова; повторное применение к `Y.Doc` не меняет состояние | N/A |
| SEND_FALSE_MIDDLE | `send` вернул `false` на второй строке | `{sent: 1, remaining: 2}`, третья не отправлена, второго триггера нет | N/A |
| ACKED_ROW | строка `acked = 1` | не отправляется | N/A |
| QUARANTINED_ROW | строка `quarantined = 1` | не отправляется (AD-35) | N/A |
| OTHER_GENERATION | строки generation 4 при вызове для 3 | не читаются и не отправляются | N/A |
| READ_FAILED | драйвер бросает на чтении хвоста | `{ok: false, code: 'TAIL_READ_FAILED'}`, ноль отправок | типизированный исход, не исключение |
| SESSION_CLOSING | `closing === true` на момент `connected` | переотправка не начинается | N/A |
| EPOCH_CHANGED | `getEpoch() !== session.epoch` | переотправка не начинается (AD-36) | N/A |
| LIMIT_EXCEEDED | правка выводит документ за 524 288 | `DOCUMENT_TOO_LARGE` + `limitBytes`, ноль строк, ноль кадров, документ байт-в-байт прежний, `view.documentLimit` заполнен | отказ кодом |
| LIMIT_OK_100_KIB | 100 КиБ текста в пунктах | правка проходит: одна строка, один кадр | N/A |
| SCHEMA_V2 | `meta.schemaVersion = 2` | правка выключена: ноль строк, ноль кадров, документ прежний, экран `SCHEMA_UNSUPPORTED` | `ok: false, code: 'SCHEMA_UNSUPPORTED'` |
| ACCESS_REVOKED | заметка в fence | отказ до кодирования кадра и до записи (AD-32 шаг 1) | `ContentError('ACCESS_REVOKED')` |
| DUPLICATE_ID_WRITE | фикстура `duplicate checklist item id` + правка | отказ `CHECKLIST_DUPLICATE_ITEM_ID` целиком, документ прежний | типизированный отказ |

</frozen-after-approval>

## Code Map

- `src/shared/lib/content/tail/resend.ts` — **новый**: `resendPendingTail({noteId, generation, send,
  openDatabase?})`. Зовёт существующий `readTail` (`tailRepository.ts:210–221`) по паре
  `(note_id, generation)` (SQL уже скоупит поколение и сортирует по `seq`), фильтрует
  `acked === false && quarantined === false`, сортирует по `seq` явно (доказательство — фейковый драйвер,
  отдающий строки в обратном порядке), шлёт `send(row.update)` и останавливается на первом `false`.
  Возвращает `{ok: true, sent, remaining}` либо `{ok: false, code: 'TAIL_READ_FAILED'}` на отказе чтения —
  типизированный исход вместо исключения, потому что путь вызывается из обработчика статуса, где
  бросать нельзя, а «молча ничего не отправили» — ложь. Ни `appendUpdate`, ни `markAcked`, ни `DELETE`,
  ни `UPDATE`, ни транзакций, ни `isNoteFenced` внутри нет: отзыв доступа выражается тем, что `send`
  возвращает `false` (сессия уже обнулила handle).
- `src/shared/lib/content/index.ts` — публичный API: `resendPendingTail` и его типы (`input`, `options`,
  `outcome`) рядом с `commitLocalUpdate`/`readTailCounters`, чтобы `entities` не импортировал
  репозиторий tail'а напрямую (AD-50).
- `src/entities/note/model/noteSession.ts` — **правится**: (1) подписка на статус (`:956–963`) на
  переходе `previous !== 'connected' && next === 'connected'` зовёт `resendTail(session)` —
  **необязательный** порт `deps.resendPendingTail`, как `deps.commitChecklistMutation`; (2) `resendTail`
  кладёт задачу в существующую `enqueue(session, …)` и перепроверяет `session.closing || active !==
  session || deps.getEpoch() !== session.epoch` — те же гварды, что у порта чек-листа (`:1429–1439`),
  отправка читает `session.handle` в момент вызова (`sendUpdate ?? false`); (3) новый булев снимок
  `NoteSessionView.pendingSend` (в `INITIAL_NOTE_SESSION_VIEW` — `false`) ставится в `true`, когда
  локальный коммит вернул `sent === false`, и пересчитывается по `outcome.remaining` после переотправки;
  (4) отказ порта чек-листа `DOCUMENT_TOO_LARGE` публикуется в существующую `view.documentLimit`
  (`{reason, limitBytes}`), успешная правка её снимает (`null`) — ровно как у зеркального пути
  (`:1330–1345`), второй полоски нет. Порядок шагов загрузки, `session.generation`, очередь кадров,
  `closeSession` и `openRealtime` не переписываются; `src/shared/lib/realtime/*` — без diff.
- `src/entities/note/model/checklistEditorState.ts` — **правится**: вход `pendingSend?: boolean`
  (по умолчанию `false`), результат `pendingSend: boolean` — «изменения сохранены на устройстве и ещё не
  переданы сокету». Числа нет намеренно: точное число строк известно только чтением хвоста, а публиковать
  «1» при отказе отправки было бы догадкой; счётчик — отклонение, названное в отчёте. Решения о чтении,
  строках, `checked`, доступности действий не меняются.
- `src/entities/note/ui/ChecklistEditor.tsx` — **правится**: подпись состояния «не сохранено» из словаря
  `CHECKLIST_EDITOR_TEXTS` + `testID` из словаря `CHECKLIST_EDITOR_TEST_IDS` (литералов в JSX нет —
  страж `checklistBoundary.test.ts:122–133`).
- `src/entities/note/model/useChecklistEditor.ts` — **правится**: `createChecklistEditor(document,
  noteType, checkMode, pendingSend)`; четвёртый аргумент необязателен, существующие вызовы и тесты не
  переписываются; хук прокидывает `options.pendingSend` из `NoteSessionView`.
- `src/pages/note-view/ui/NoteViewPage.tsx` — **правится** одной строкой: `useChecklistEditor({…,
  pendingSend: note.pendingSend})`. Импортов `shared/lib` не появляется; `NoteViewState` не меняется —
  полоски предела и read-only уже на месте.
- `src/entities/note/model/useOpenNote.ts` — **правится**: порт `resendPendingTail: (input) =>
  resendPendingTail(input, { openDatabase })` — точная проводка, без которой модуль остался бы мёртвым
  кодом (как `commitChecklistMutation` в E9-S2).
- Тесты: `src/shared/lib/content/tail/__tests__/resend.test.ts` (**новый**, настоящая SQLite: порядок
  `seq`, фильтры `acked`/`quarantined`/чужой generation, остановка на `false`, ноль записей, идемпотентность
  повторного применения байтов, отказ чтения), `src/entities/note/model/__tests__/noteSession.test.ts`
  (+переотправка на переходе в `connected`, повторный `connected`, закрытие/`epoch`, `pendingSend`),
  `src/test/__tests__/checklistLimits.test.ts` (**новый**: предел + существующая полоска, 100 КиБ
  проходят, `schemaVersion = 2`, смена `epoch`, `ACCESS_REVOKED`, кадр чужой generation не применён и не
  персистнут), `src/test/contract/yjsSchemaFixtures.test.ts`
  (+исполнение фикстур на пути записи: пустой CHECKLIST, запись первого пункта, дубликат `id`, строковый
  `text`, неизвестное поле).
- Не трогать: `src/shared/lib/content/tail/outgoing.ts`, `tail/incoming.ts`, `tail/tailRepository.ts`,
  `compaction/*`, `src/protocol/*`, `src/shared/lib/realtime/*`, `contracts/*`, `steiger.config.ts`,
  `package.json`.
- Образцы харнессов (не переписывать): `checklist/__tests__/edit.test.ts:121–170` (настоящая SQLite +
  фикстура `notes`), `entities/note/model/__tests__/useChecklistEditor.test.ts:128–200` (порт сессии с
  настоящей дверью), `entities/note/model/__tests__/noteSession.test.ts:180–254` (фейковый realtime с
  `emitStatus`/`sends`).

## Tasks & Acceptance

**Execution:**
- [x] `src/shared/lib/content/tail/resend.ts` — `resendPendingTail` (чтение → фильтр → `seq` → `send` →
  стоп на `false`) — правка доезжает без подтверждения и без записи.
- [x] `src/shared/lib/content/index.ts` — экспорт модуля и типов — публичный API вместо прямого импорта
  репозитория.
- [x] `src/entities/note/model/noteSession.ts` — переотправка на переходе в `connected` + `pendingSend` +
  публикация `DOCUMENT_TOO_LARGE` на пути пунктов — новое поведение без нового триггера.
- [x] `src/entities/note/model/useOpenNote.ts` — проводка порта `resendPendingTail` — модуль не остаётся
  мёртвым кодом.
- [x] `src/entities/note/model/checklistEditorState.ts`, `useChecklistEditor.ts`,
  `src/entities/note/ui/ChecklistEditor.tsx`, `src/pages/note-view/ui/NoteViewPage.tsx` — состояние «не
  сохранено» от снимка сессии до разметки.
- [x] Тесты `resend.test.ts`, `noteSession.test.ts`, `checklistLimits.test.ts`,
  `yjsSchemaFixtures.test.ts` — доказательства AC1–AC5 без сети и без рендерера.
- [x] Стражи «Проверки» (Select-String по `resend.ts`, границы без diff, `524288` только в
  `src/protocol/limits.ts`), гейты 0.

**Acceptance Criteria:**
- Given правку чек-листа с `send === false`, then строка в `yjs_updates` с `acked = 0`,
  `quarantined = 0`, документ и текст пунктов на месте, исключения нет.
- Given `connected`, when срабатывает переотправка, then строки пары уходят в порядке `seq` теми же
  байтами через `sendUpdate`; `acked` не меняется, новых строк нет; повторный `connected` идемпотентен.
- Given `quarantined = 1`, чужую generation, `send === false` на середине или `closing`/чужой `epoch`,
  then ничего не отправляется (или очередь останавливается) без цикла и таймера.
- Given правку за пределом, then `DOCUMENT_TOO_LARGE` с `limitBytes`, ноль строк, ноль кадров, документ
  байт-в-байт прежний, экран показывает существующую полоску; given 100 КиБ текста в пунктах, правка
  проходит.
- Given `schemaVersion = 2`, смену `epoch` или отозванный доступ, then ни строки, ни кадра, документ
  прежний; экран — `SCHEMA_UNSUPPORTED` из существующего словаря.
- Given фикстуры `yjsSchema`, then пустой CHECKLIST принимается, запись первого пункта создаёт `items` и
  не ломает `meta`/`title`, дубликат `id` отвергается целиком, строковый `text` и неизвестное поле
  отвергаются на чтении **и** на записи.
- Given гейты, then `tsc`, `oxlint`, `steiger ./src`, `vitest run`, `npm run ci` — 0; `contracts/`, спина,
  `transport.ts`, `src/protocol/`, `package.json`, `editor-web/`, `scripts/` — без diff.

## Implementation Notes

Токен-гейт: цель одна (офлайн-доставка + предел + read-only + conformance — один пользовательский
результат «правка не теряется»), нарезка не делается — «Keep full spec», как в предыдущих стори E1–E9.
Чекпойнт 1 пройден автономно (режим задачи): выбран рекомендуемый вариант «Approve and continue».
Открытых вопросов нет: каждый выбор, который код не решает (типизированный исход вместо проброса,
булев `pendingSend` вместо счётчика, необязательный порт), записан в `## Design Notes` как решение, а не
как вопрос человеку.

## Spec Change Log

## Review Triage Log

Саморевью 2026-11-16 (субагенты недоступны: глубина делегирования исчерпана — шаг ревью не HALT'ит,
слои blind-hunter / edge-case-hunter / verification-gap пройдены вручную по диффу
`7f0597ed..рабочее дерево`). Blind-hunter, floor по размеру диффа: 113,6 kB →
`min(floor(sqrt(113)+1), 10) = 10` находок; найдено 12 и разобрано ниже.

| # | Слой | Находка | Вердикт | Действие |
|---|------|---------|---------|----------|
| 1 | verification-gap | отказ отправки на пути пунктов ставит `pendingSend` — новая ветка `noteSession.ts` не была покрыта тестом | **medium** (непроверенное поведение экрана) | patch: тест `checklistLimits` «правка без сокета оставляет строку `acked = 0` и состояние „не передано“» |
| 2 | verification-gap | снятие `documentLimit` первой успешной правкой — новая ветка не была покрыта | **medium** | patch: тест `checklistLimits` «снимает полоску предела первой успешной правкой» |
| 3 | blind-hunter | исход переотправки не сообщает, сколько строк прочитано: пустой хвост и «всё отправлено» неотличимы (`sent: 0, remaining: 0`) | low | rejected: это различие не нужно ни экрану, ни диагностике, а новое поле расширило бы публичный контракт без пользы |
| 4 | blind-hunter | нет ограничения числа кадров за проход: большой офлайн-хвост уходит одним залпом на `connected` | low | rejected: ограничение потребовало бы нового предела — прямой запрет AD-55 («второй литерал и вторая константа»); объём уже ограничен бюджетом контента (AD-55) |
| 5 | blind-hunter | `pendingSend` показывается и при read-only/отозванном доступе — подпись «ждут отправки» могла бы лгать | low | rejected: после `ACCESS_REVOKED` сессия read-only, а данные вычищаются (E6-S5), поэтому «ожидающей» правки в этом состоянии не остаётся; условие усложнило бы модель без наблюдаемого сценария |
| 6 | blind-hunter | хвост **черновика** не переотправляется: сокет для черновика не открывается | false | AD-28: серверной заметки ещё нет, отправлять некуда; хвост ждёт `READY`, а переотправка хвоста неоткрытых заметок названа вне объёма стори |
| 7 | blind-hunter | комментарий `NoteSessionView.pendingSend` обещал «снимается только доказательством», хотя новая сессия начинает с `false` | low | patch: формулировка уточнена (новая пара/`epoch` начинает с `false`) |
| 8 | blind-hunter | `TAIL_READ_FAILED` не входит в `ContentErrorCode` — вызывающий не может замапить код в текст | low | rejected: это исход переотправки, а не отказ контентного слоя; добавление кода расширило бы публичный словарь, а `entities` различает исход по полю `ok` |
| 9 | blind-hunter | синхронный цикл отправки большого хвоста может занять JS-поток | low | rejected: кадр кодируется движком и на каждую живую правку уже сегодня; доказательства заметной задержки нет, а замер — S6 |
| 10 | edge-case-hunter | гонка: отказ локального коммита может опубликовать `pendingSend = true` уже после того, как проход переотправки опубликовал `false` | low | rejected: окно — между чтением хвоста и публикацией, состояние самовосстанавливается на следующем `connected`; корректное закрытие требует счётчика ревизий (новое состояние), цена выше пользы |
| 11 | edge-case-hunter | `readTail` бросает на не-BLOB `update` — попадает ли это в типизированный отказ? | false | поведение верное: исключение ловится в `resendPendingTail` и даёт `TAIL_READ_FAILED`; сценария, где программа доходит до испорченной строки, не показано |
| 12 | verification-gap | полоска предела у вида `checklist` на экране не проверена | false | уже покрыто существующим `noteViewState.test.ts:576–580` (полоска чек-листа = полоска `TEXT`); новое здесь — публикация `view.documentLimit` на пути пунктов, она закрыта тестом AC3 |

После патчей 1, 2 и 7 гейты перезапущены: `tsc`, `oxlint`, `steiger ./src`, `vitest run`,
`npm run ci` — 0; 229 файлов / 3118 тестов. Loopback не потребовался: все `medium` закрыты патчами,
`low` отклонены по правилу (исправление сложнее прямой правки либо требует нового предела/состояния),
`false` отклонены с опровержением.

## Design Notes

Почему переотправка — чистая функция чтения, а не шаг сессии. AD-30 фиксирует порядок сессии и одного
владельца курсора; шаг «дошлём хвост» внутри оркестратора означал бы вторую причину слать кадры в момент,
когда сессия уже собрала свой push. Поэтому триггер — уже существующее событие «соединение установлено»,
а само действие — чтение существующих строк: у него нет состояния, нет курсора и нет записи, значит нет и
второго владельца.

Почему «переход», а не «статус равен connected». Подписка движка уведомляет и об изменении кода ошибки при
том же `connected`; отправка на каждое такое уведомление была бы новой частотой кадров, которой никто не
просил. Переход `!== 'connected' → 'connected'` — ровно одно событие на возврат связи, и повторный
`connected` после `offline` снова отправляет те же байты: Yjs-апдейт идемпотентен, доказывается тестом
(двойное применение байтов к `Y.Doc` не меняет состояние).

Почему `pendingSend` — булев, а не счётчик. Точное число ожидающих строк знает только чтение хвоста
(`{sent, remaining}`). После отказа `send` при локальном коммите число неизвестно, и «1» было бы догадкой,
а «0» — ложью. Булев при этом честен: `true` — «известно, что что-то ещё не передано», и он снимается
только доказательством (`remaining === 0` после переотправки), а не успешной отправкой одной правки.

Почему отказ по пределу публикуется в `view.documentLimit`, а не возвращается только кодом. Полоска
`note-view-document-too-large` — существующий словарь и существующий `testID` (E3H-S3, E4-S5); путь пунктов
обязан показать ту же полоску, иначе пользователь видит «ничего не произошло».

## Verification

**Commands:**
- `npx tsc --noEmit` — код 0
- `npx oxlint` — код 0
- `npx steiger ./src` — код 0
- `npx vitest run src/shared/lib/content/tail` — код 0
- `npx vitest run src/shared/lib/content` — код 0
- `npx vitest run src/entities/note` — код 0
- `npx vitest run src/test/__tests__/checklistLimits.test.ts` — код 0
- `npx vitest run src/test/contract` — код 0
- `npx vitest run src/protocol` — код 0
- `npx vitest run src/shared/lib/realtime` — код 0
- `npx vitest run` — код 0, не меньше baseline 227 файлов / 3091 тест
- `npm run ci` — код 0

**Manual checks (Select-String):**
- `Select-String -Path src\shared\lib\content\tail\resend.ts -Pattern "acked|markAcked|deleteAcked|appendUpdate|withExclusiveTransaction|INSERT|UPDATE"` — только чтение флагов в фильтре и `row.update` в отправке; ни одной записи
- `Select-String -Path src\shared\lib\content\tail\resend.ts -Pattern "seq|quarantined|send\("` — порядок по `seq` виден
- `Get-ChildItem -Recurse src -Include *.ts,*.tsx | Select-String -Pattern "524288"` — только `src/protocol/limits.ts` и тесты-стражи
- `git diff --stat -- contracts _bmad-output/planning-artifacts/architecture src/shared/api/transport.ts src/protocol package.json editor-web scripts` — пусто
- `git status --porcelain <те же пути>` — пусто
