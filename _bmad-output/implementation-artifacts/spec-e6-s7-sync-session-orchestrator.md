---
title: 'E6-S7 — Оркестратор сессии AD-30: порядок, single-flight, триггеры, компакция'
type: 'feature'
created: '2026-11-14'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: '8fa931066903dc52272ad5f71d70caa9ea09a1a0'
context:
  - '{project-root}/_bmad-output/planning-artifacts/epic-6-sync/epics.md'
  - '{project-root}/_bmad-output/implementation-artifacts/epic-6-context.md'
  - '{project-root}/_bmad-output/implementation-artifacts/epic-6-sync/stories/E6-S7-sync-session-orchestrator.md'
  - '{project-root}/_bmad-output/planning-artifacts/architecture/architecture-notespaces-app-2026-11-11/ARCHITECTURE-SPINE.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Push (S3), pull (S4), барьер (S5) и конфликты (S6) проверены по отдельности, но
никто не выстраивает их в один проход: сегодня приложение не вызывает `POST /sync/push` и
`GET /sync/pull` ни из одного места, `IN_FLIGHT` не нормализуется на старте, а компакция
запускается сокетом без всякого порядка. Пока порядок и единственность не доказаны, два
триггера гоняются за курсором, а «отправлено» легко становится основанием для компакции.

**Approach:** `shared/lib/sync/session.ts` — один оркестратор `createSyncSession(ports)`:
`[initial snapshot, только если курсора нет] → push (один батч) → pull до hasMore:false →
tickets → yjs-exchange → compaction`, single-flight, флаг «нужен ещё один прогон», рестарт
после `INITIAL_SYNC_REQUIRED` один раз, счётчики в результате. `shared/lib/sync/triggers.ts` —
жест, `AppState active`, `AUTHENTICATED`, локальный коммит (событие среза); без NetInfo, сети и
таймеров. Композиция портов — `entities/note/model/useNotesSync.ts`; монтирование —
`SyncSessionScope` в `app/_layout.tsx`; жест и индикатор — на экране списка через публичный API
`entities/note`.

## Boundaries & Constraints

**Always:** порядок шагов неизменен и доказывается записывающими портами (клиент, tickets,
compact); ни один шаг не начинается до завершения предыдущего; initial snapshot — только при
`cursor === null`, pull после push идёт с курсором из `sync_state`. Не более одного push и
одного pull одновременно; push — ровно один вызов за прогон (батч ≤ 50 берёт движок S3), pull —
один вызов на шаг. Сессия требует `AUTHENTICATED` **и** `userId`; иначе сетевых шагов нет и
результат `skipped`. `IN_FLIGHT → PENDING` на старте (S2). Повторный
`INITIAL_SYNC_REQUIRED`/`InitialSyncRequired` после одного рестарта — типизированная ошибка
прогона. Epoch/личность сверяются после каждого шага: чужое поколение — результат не
применяется, компакция не выполняется, прогон `discarded`. Тикеты — только открытые заметки
(один сокет на `(userId, noteId)`), дубликаты по `noteId` устранены, тикет не кешируется и не
логируется, отказ тикета не роняет прогон и исключает заметку из обмена/компакции. Компакция —
только по DV, полученному в этом прогоне, существующей `compactWithDurableStateVector` (порт),
один раз на заметку; критерий AD-34 (поправка Q1) не трогается, `notes.title` не пишется,
дебаунс `300` не меняется. Триггер: событие среза без сети и таймеров; триггер во время
прогона даёт ровно один дополнительный прогон. `sync_state` — только по текущему `userId`.
Публичный API среза не содержит SQL, React и импорта `shared/lib/session`. Ни `NetInfo`, ни
`setInterval`/`setTimeout` в `session.ts`/`triggers.ts`.

**Решения автономного режима (вопросы человека заменены рекомендуемым вариантом):**
1. **DV доходит до оркестратора через mailbox, а не через немедленную компакцию.** Контентный
   слой (`noteSession`) больше не зовёт компакцию сам: он запоминает последний DV пары
   портом `recordDurableStateVector`, а компакцию выполняет шаг `compaction` сессии — тем же
   `compactWithDurableStateVector`, один раз. Иначе «ждать DV» нечем: сокет отдаёт DV
   асинхронно, а второй путь компакции запрещён. Названная цена: DV, пришедший **вне** прогона,
   компактится на следующем триггере (foreground/жест/локальный коммит), а не в ту же секунду;
   пятый триггер «пришёл DV» не заводится — AC3 перечисляет ровно четыре.
2. **Причины пропуска различают «нет принципала» и «сессия не AUTHENTICATED».** AC4 сливает
   условия через `||` и называет `no-principal`; `userId === null` даёт `no-principal`,
   `DEGRADED`/`REJECTED` с известным `userId` — `not-authenticated`. Оба случая не делают ни
   одного сетевого шага.
3. **Шаг `tickets` в production выдаёт тикет только для несоединённой пары.** Если пара уже
   `connected`/`reconnecting`, движок сам возьмёт тикет на следующий upgrade (AD-33), и лишний
   тикет не выдаётся; в `offline` тикет запрашивается той же дверью
   (`createApiTicketProvider` + fence + диагностика), поэтому отказ типизирован, а не «нет DV
   без причины».
4. **Локальный коммит — событие среза.** `notifyLocalCommit` зовётся после фактической записи:
   постановка/коалесценция команды в outbox, резолюция конфликта (новая команда) и успешный
   `commitLocalUpdate` контента. Слушатели не бросают наружу.

**Never:** второй сокет, второй продюсер кадров, обход `sendUpdate`; правки `contracts/`, спины,
`src/shared/api/transport.ts`, `src/protocol/`, `package.json`; новые зависимости (NetInfo);
изменение критерия компакции, снятие DS-строки, вариант B; изменение backoff/ping/лимитов/
дебаунса/бюджетов; второй набор констант; `shared/lib/sync` импортирует `shared/lib/session`
или React; `pages`/`widgets` импортируют `shared/lib`; логирование текста, payload, base64,
тикетов, токенов; сеть в тестах; создание/удаление заметок (S8); фоновая синхронизация.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| COLD_RUN | курсора нет, outbox 3 команды, 1 открытая заметка с DV | фазы ровно `pull-initial-snapshot → push → pull → tickets → yjs-exchange → compaction`; `snapshotPages=2`, `pushBatches=1`, `pulledCommands`=3, `pullCalls=2`, `compactions=1` | — |
| WARM_RUN | курсор есть | фазы начинаются с `push`; `snapshotPages=0`; второй pull идёт с курсором | — |
| ONE_BATCH | outbox 120 команд, батч 50 | один вызов push, `pushedCommands=50`; остаток — следующим триггером | — |
| SECOND_TRIGGER | прогон идёт, приходит 1 триггер | тот же промис; после завершения ровно 1 дополнительный прогон | — |
| FIVE_TRIGGERS | прогон идёт, приходит 5 триггеров | `runs=2`, а не 6 | — |
| NOT_AUTHENTICATED | `DEGRADED` + `userId` | сетевых шагов нет, `phases=[]`, `skipped='not-authenticated'` | — |
| NO_PRINCIPAL | `AUTHENTICATED`, `userId===null` | `skipped='no-principal'`, ни push, ни pull, ни тикетов | — |
| INITIAL_SYNC_PUSH | push → `400 INITIAL_SYNC_REQUIRED` | конвейер перезапущен с начала один раз, `restarts=1` | — |
| INITIAL_SYNC_TWICE | второй такой же ответ | прогон завершается | `SyncSessionError('INITIAL_SYNC_REQUIRED')` |
| EPOCH_CHANGED | epoch сменился между pull и компакцией | `outcome='discarded'`, компакция не вызвана | — |
| TICKET_FAILED | тикет не выдан для открытой заметки | `ticketFailures=1`, заметка не в exchange, компакции нет | типизированный `code` в результате |
| NO_DV | открытая заметка, DV не пришёл | шаг `compaction` без вызовов, `compactions=0` | — |
| CHANGED_NOT_OPEN | заметка изменена push'ем, но не открыта | тикета и сокета нет, попадёт в `prefetchNoteIds` | — |

</frozen-after-approval>

## Code Map

- `src/shared/lib/sync/push.ts:440–459` — `createPushRunner` (single-flight S3); `runPush` берёт один батч `nextBatch` и сам режет до 50 и до первой команды сущности. Сессия зовёт `push()` один раз и **не** перебирает остаток.
- `src/shared/lib/sync/pull.ts:257–588` — `pullPages`/`createPullRunner`: `pull()` без курсора делает initial snapshot, `outcome: 'complete'|'initial-sync-required'|'stale-generation'|'unsupported'|'watermark-changed'|'discarded'`, `pages`, `snapshot`. Сессия различает эти исходы, второй pull идёт с курсором из `sync_state`.
- `src/shared/lib/sync/state.ts:120–140` — `readSyncState(driver, userId)`; только по текущему пользователю.
- `src/shared/lib/sync/outbox/repository.ts:454` — `recoverInFlight` (`IN_FLIGHT → PENDING` теми же байтами); `push.ts:302` `nextBatch` (`SYNC_PUSH_BATCH_LIMIT = 50`).
- `src/shared/lib/sync/outbox/enqueue.ts:169`, `outbox/coalesce.ts:145`, `sync/conflicts.ts` (`resolveWithCurrentVersion`) — точки локального коммита: после записи зовём `notifyLocalCommit('outbox')`.
- `src/shared/lib/sync/index.ts` — публичный API среза: добавить `createSyncSession`, `createSyncTriggers`, `notifyLocalCommit`, `subscribeSyncTriggers`, типы результата/фаз/триггеров.
- `src/shared/lib/sync/__tests__/pushSupport.ts`, `pullSupport.ts` — оснастка: настоящая SQLite, `FakeTransport`, `pushResponse`/`pullResponse`/`problemStep`, `noteUpsertChange`, `appliedResult`; новых движков не подменяют.
- `src/entities/note/model/noteSession.ts:656–664` — сейчас DV сразу уходит в `deps.compact`; заменить на `deps.recordDurableStateVector` (публичный порт) и добавить `deps.onLocalCommit` после `deps.commitLocalUpdate` (`:1060–1072`).
- `src/entities/note/model/useOpenNote.ts:202–214` — проводка `compactWithDurableStateVector` и `commitLocalUpdate`; сюда приходит `recordDurableStateVector`/`onLocalCommit` из `useNotesSync`.
- `src/entities/note/model/useNoteSyncState.ts:206–220` — `useNoteSyncStates({ problemCodes, revision })`: карту кодов и рост прогонов даёт сессия (закрывает долг E6-S6 «экран не подписан на outbox»).
- `src/shared/lib/content/index.ts:66–80` — `getContentBudgetState().openNoteId` (открытая заметка), `compactWithDurableStateVector` (единственная дверь компакции).
- `src/shared/lib/realtime/index.ts` — `getRealtimeStatus`, `createApiTicketProvider`, `isAppStateActive`, `AppStateLike`; `engine.ts:291–343` — один handle на пару, повторный `openRealtime` **заменяет** порты, поэтому сессия сокетов не открывает.
- `src/entities/session/model/sessionAuth.ts`, `useSession.ts` — `auth` (токен/refresh/epoch) и снимок сессии для `SyncSessionScope`.
- `app/_layout.tsx:73–124` — `ProjectionSessionScope`; рядом монтируется `SyncSessionScope`.
- `src/pages/notes-list/model/screenState.ts` — чистая модель экрана; сюда формат индикатора прогона (без `shared/lib`).
- `src/pages/notes-list/ui/NotesListPage.tsx:105–216` — жест `syncNow` и индикатор; `useNoteSyncStates` получает `problemCodes` и revision.
- `steiger.config.ts` — `local/pages-no-shared-lib` и `fsd/insignificant-slice` для `entities/note` уже настроены; правок не требуется.
- Не менять: `contracts/`, `ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts`, `src/protocol/`, `package.json`, `realtime/engine.ts`, `content/compaction/*`, `content/tail/*`.

## Tasks & Acceptance

**Execution:**

- [x] `src/shared/lib/sync/session.ts` — `createSyncSession(ports)`: фазы, порядок, single-flight, флаг дополнительного прогона, один рестарт после `InitialSyncRequired`, epoch/identity-гейт, счётчики и `changedNoteIds`/`prefetchNoteIds`/`rejectedCodes`.
- [x] `src/shared/lib/sync/triggers.ts` — `requestSync(reason)`, `syncNow()`, подписка `AppState` → `active`, событие локального коммита, снимок для `useSyncExternalStore`; без сети и таймеров.
- [x] `src/shared/lib/sync/index.ts` — экспорт сессии, триггеров и их типов.
- [x] `src/shared/lib/sync/outbox/enqueue.ts`, `outbox/coalesce.ts`, `sync/conflicts.ts` — `notifyLocalCommit('outbox')` после фактической записи.
- [x] `src/entities/note/model/useNotesSync.ts` (+ `notesSyncPorts.ts`) — композиция портов (push/pull раннеры, реальные тикеты через fence+диагностику, DV-mailbox, `compactWithDurableStateVector`, `getEpoch`/`getUserId`/`getSessionState`), синглтон-контроллер, `useNoteSyncStatus`, `syncNow`, `recordDurableStateVector`, сброс для тестов.
- [x] `src/entities/note/model/noteSession.ts` — порт `recordDurableStateVector` вместо немедленной компакции; `onLocalCommit` после коммита правки.
- [x] `src/entities/note/model/useOpenNote.ts`, `src/entities/note/index.ts` — проводка портов и публичный экспорт.
- [x] `app/_layout.tsx` — `SyncSessionScope`: монтирование триггеров и запуск на `AUTHENTICATED`.
- [x] `src/pages/notes-list/model/screenState.ts`, `ui/NotesListPage.tsx` — чистая модель индикатора, жест `syncNow`, `problemCodes`/revision для снимка конфликтов.
- [x] Тесты: `sync/__tests__/sessionSupport.ts`, `sessionOrder.test.ts`, `triggers.test.ts`, `sessionCompaction.test.ts`, `entities/note/model/__tests__/notesSync.test.ts`, дополнения в `noteSession.test.ts` и `screenState.test.ts`.
- [x] Замер `[E6]`: строка в тесте, раздел `measurements.md`, evidence с гейтами.

**Acceptance Criteria:**

- Given курсора нет, when сессия, then трасса ровно `pull-initial-snapshot → push → pull → tickets → yjs-exchange → compaction`, ни один шаг не начат до завершения предыдущего, второй pull несёт курсор из initial snapshot, `snapshotPages` равен числу страниц initial snapshot, `pushBatches=1`; given курсор есть, then сессия начинается с `push` и initial snapshot не выполняется.
- Given второй триггер во время прогона, when он приходит, then `runSync()` возвращает тот же промис и одновременно в полёте не больше одного push и одного pull; пять триггеров дают ровно один дополнительный прогон (`runs=2`), и при 120 командах в outbox за прогон уходит ровно один батч из 50.
- Given push вернул `INITIAL_SYNC_REQUIRED` (или pull — `InitialSyncRequired`), when конвейер перезапускается, then рестарт происходит ровно один раз и повторный такой ответ завершает прогон `SyncSessionError('INITIAL_SYNC_REQUIRED')`.
- Given `sessionState !== 'AUTHENTICATED'` или `userId === null`, when `runSync()`, then ни push, ни pull, ни тикетов, `phases=[]`, результат `skipped` (`no-principal` при `userId === null`).
- Given epoch/личность сменились посреди прогона, when шаг завершается, then результат не применяется (`discarded`), а компакция не вызывается.
- Given открытая заметка и изменения push, when шаг `tickets`, then тикет запрашивается ровно для открытых заметок (дубликаты устранены), для изменённых неоткрытых — ни тикета, ни сокета (`prefetchNoteIds`); отказ тикета не роняет прогон и исключает заметку из обмена и компакции.
- Given открытая заметка с DV, when шаг `compaction`, then `compact` вызван один раз с `{noteId, generation, durableStateVector}` после `tickets` и `yjs-exchange`; given DV не пришёл, then `compact` не вызван; критерий AD-34/Q1 не изменён, `notes.title` не пишется.
- Given триггеры, when `start()`, then `AppState` → `active` и событие локального коммита запрашивают сессию, жест `syncNow()` тоже; в модулях нет `NetInfo`, `setInterval`, `setTimeout`, а `syncNow` на экране вызывается через публичный API `entities/note`.
- Given замер, when прогоняется тест-замер, then печатается строка `[E6]` с числами и в `measurements.md` появляется раздел `[E6]` (0 удалений в старых разделах), без текста и payload.
- Given гейты, then `tsc`/`oxlint`/`steiger ./src`/`vitest`/`npm run ci` — 0; `contracts/`, спина, `transport.ts`, `src/protocol/`, `package.json` без diff; `shared/lib/sync` не импортирует `session`/React; `pages` и `widgets` не импортируют `shared/lib`; новых зависимостей нет.

## Implementation Notes

- **Один движок, один порядок, один промис.** `createSyncSession` держит порядок массивом фаз
  `SYNC_SESSION_PHASES`, single-flight в замыкании и флаг `extraRequested`: второй вызов
  `runSync` возвращает тот же промис, а пять триггеров дают один дополнительный прогон (флаг
  снимается перед каждым прогоном, поэтому «пока идёт прогон» схлопывается, а не копится).
  Push и pull остаются раннерами S3/S4: их single-flight не дублируется.
- **Рестарт — это полный снапшот, а значит сброс курсора.** При `INITIAL_SYNC_REQUIRED` (push)
  или `initial-sync-required` (pull) сессия сбрасывает курсор и watermark одной транзакцией
  (`resetCursorInTransaction`) и только потом перезапускает конвейер — иначе «с начала» было бы
  невозможно: `readSyncState` снова увидел бы старый курсор. Бюджет — один рестарт на прогон;
  второй такой ответ — `SyncSessionError('INITIAL_SYNC_REQUIRED')`, а не бесконечный цикл.
- **`pushBatches` считает отправленные батчи, а не вызовы.** Пустая очередь даёт
  `pushedCommands = 0` и `pushBatches = 0`; при 120 командах — один батч из 50. Иначе счётчик
  врал бы о «ровно одном батче» на прогоне, где отправлять было нечего.
- **DV доходит до компакции через ящик, а не через немедленный вызов.** `noteSession` больше не
  компактит: он запоминает последний DV портом `recordDurableStateVector`, а шаг `compaction`
  забирает DV этого прогона и зовёт существующую `compactWithDurableStateVector` один раз. Одно
  старое ожидание переписано (`noteSession.test.ts`: «DV идёт в компакцию» → «DV запоминается для
  шага компакции») — причина: второго пути компакции стори не допускает. Цена названа: DV,
  пришедший вне прогона, компактится на следующем триггере (deferred-work).
- **Композиция разделена на два файла.** `notesSyncPorts.ts` — порты, store и mailbox без React и
  `react-native` (иначе композицию нельзя проверить без рендерера); `useNotesSync.ts` — хук
  монтирования и подписка. `useOpenNote` получает `recordDurableStateVector` и `onLocalCommit`
  оттуда же, поэтому контентный слой не импортирует `shared/lib/sync`.
- **Локальный коммит — три двери, одно событие.** `enqueueCommand`, `coalesceCommand` и
  `resolveWithCurrentVersion` зовут `notifyLocalCommit('outbox')` после записи; `noteSession` —
  `onLocalCommit` после успешного `commitLocalUpdate`. Событие живёт в `localCommits.ts`, чтобы не
  получить цикл `outbox → triggers → session → outbox`.
- **Причина пропуска различает случаи.** `userId === null` → `no-principal`, известный
  пользователь без `AUTHENTICATED` → `not-authenticated` (решение 2); оба дают `phases: []` и ноль
  сетевых шагов.
- **Экран видит индикатор, но не движок.** `formatNotesSyncStatus` — чистая функция
  (`pages/notes-list/model/screenState.ts`), `NotesListPage` получает снимок через
  `useNoteSyncStatus` и зовёт `syncNow` из `entities/note`; `shared/lib` на странице не появляется.
  Счётчик прогонов и карта кодов `REJECTED` идут в `useNoteSyncStates` — это закрывает долг E6-S6
  «экран не подписан на изменения outbox» настолько, насколько это возможно без второго стора.
- **Прирост:** +4 файла тестов, +40 тестов (`151 / 1693` против `147 / 1653` на HEAD `8fa9310`).
- **Спека — ≈3100 токенов при ориентире 900–1600.** В автономном режиме оставлена полной: цель
  одна (оркестратор сессии), Code Map и матрица нужны исполнителю; риск context-rot назван.

## Spec Change Log

## Review Triage Log

Субагенты на этой глубине делегирования недоступны (остаток 0), поэтому три слоя ревью
(blind-hunter, edge-case, verification-gap) проведены саморевью по диффу `208 176 Б` (`203,3 КБ`):
по формуле `N = min(floor(sqrt(203,3) + 1), 10) = min(floor(14,26 + 1), 10) = 10` — минимум
десять находок. Роутинг: `patch`-находки исправлены в коде и тестах, `false` отклонены с
опровержением, `defer` записан в `deferred-work.md`.

| # | Находка | Вердикт | Доказательство / что сделано |
|---|---------|---------|-------------------------------|
| 1 | `pushBatches` увеличивался до вызова push, поэтому прогон с пустой очередью сообщал «один батч», которого не было | `medium` | Реально: число врало о единственности батча (AC2). Исправлено: счётчик растёт только на `sent`/`exhausted`; тёплый прогон теперь утверждает `pushBatches = 0`, замер — 1. |
| 2 | `recoverInFlight` был необязательным портом без единого потребителя: мёртвая ветка API в контракте движка | `low` | Реально как эрозия контракта. Исправлено: порт удалён, сессия всегда зовёт `recoverInFlight` того же среза (AD-30). |
| 3 | `SYNC_SESSION_PHASES` экспортировался, но нигде не использовался: объявленный порядок не доказывался | `low` | Реально как «декларация без доказательства». Исправлено: тесты сравнивают `phases` с `SYNC_SESSION_PHASES` (и `.slice(1)` для тёплого), а не с самодельным списком. |
| 4 | `prefetchNoteIds` считались по снимку открытых заметок **на старте** прогона: заметка, открытая во время прогона, могла попасть в «изменённые без сокета» | `low` | Реально. Исправлено: итог читает `readOpenNoteIds()` в момент формирования результата. |
| 5 | Компакция глотает исключение и только считает `compactionFailures` — «тихая» потеря? | `false` | Отказ не теряет данные: строки хвоста остаются, следующий DV повторит; AC7 требует, чтобы отказ компакции не отменял прогон, а счётчик и типизированная причина видны в результате. |
| 6 | Шаг `tickets` выдаёт тикет паре в `offline`, который не используется для upgrade (лишний одноразовый тикет) | `false` | Это требуемое поведение: AC5 говорит «тикет запрашивается для каждой открытой заметки», а upgrade остаётся за движком (AD-33). В состоянии «соединение живо/переподключается» тикет не запрашивается вовсе (`resolveTicketNeed`), поэтому лишний тикет возможен только при `offline`, где запрос падает до сервера. |
| 7 | `watermark-changed`/`stale-generation`/`unsupported` из pull завершают прогон типизированной ошибкой, хотя pull уже сбросил курсор и рестарт мог бы помочь | `low` | Реально, но редкий случай (лента нестабильна), а «рестарт на каждый не-`complete`» — новое правило вне AC1 (там назван только `INITIAL_SYNC_REQUIRED`). Отклонено: следующий триггер начнёт с полного снапшота, ошибка названа кодом. |
| 8 | Триггер на локальный коммит может запускать прогон на каждую правку — сетевой шторм | `false` | Поведение предписано AC3/AD-30 (четыре триггера, включая локальный коммит) и ограничено схлопыванием: пока прогон идёт, добавляется ровно один. Дебаунс был бы таймером, который AC3 прямо исключает. |
| 9 | Пересборка контроллера при смене `sessionState` теряет прогон в полёте | `false` | Результат мёртвого поколения не применяется по построению (identity-гейт AC4); промис доигрывается, отказ ловится триггером, unhandled rejection нет. |
| 10 | Разметку `notes-sync-now`/`notes-sync-status` нельзя проверить тестом | `false` | В закреплённом стеке нет рендерера (известное ограничение репозитория); решения индикатора вынесены в `formatNotesSyncStatus` и покрыты шестью тестами, разметка — два `testID` без логики. |
| 11 | Ветка `NO_PRINCIPAL` в `requestTickets` недостижима: сессия не запускается без принципала | `false` | Защитная ветка порта: `createNotesSyncController` — публичная функция, её можно вызвать без хука; типизированный отказ дешевле броска. Ветка не создаёт ложного поведения. |
| 12 | `notifyLocalCommit` после `onResolved` в резолюции конфликта: если колбэк бросит, команда не разбудит сессию | `low` | Реально, но колбэк — диагностика S6, и его отказ означает дефект вызывающего; команда уже в базе и уйдёт по следующему триггеру. Отклонено: перенос порядка меняет контракт S6 без выгоды. |
| 13 | DV, пришедший вне прогона, компактится только на следующем триггере | `low` | Реально как задержка, не потеря: ящик хранит последний DV, критерий AD-34 не нарушен. `defer`: пятый триггер запрещён AC3, а перенос компакции в контент создал бы второй путь. Записано в `deferred-work.md`. |

## Design Notes

**Почему порядок живёт массивом фаз, а не комментарием.** `SYNC_SESSION_PHASES` — единственное
объявление порядка: по нему строятся и трасса результата, и ожидания тестов. Переставить шаг
можно только там, и тест это заметит.

**Почему сессия сбрасывает курсор перед рестартом.** «Перезапуск с начала» — это initial
snapshot, а он по контракту запрашивается только без курсора. Сервер уже сказал, что курсор
негоден, поэтому оставлять его значило бы получить второй `INITIAL_SYNC_REQUIRED` без единого
шага вперёд.

**Почему ящик DV, а не немедленная компакция.** Сокет отдаёт DV асинхронно и в произвольный
момент; порядок же фиксирован (тикеты → обмен → компакция). Ящик — единственное место, где DV
ждёт своей фазы, не создавая второго вызывающего у `compactWithDurableStateVector`. Цена —
задержка до следующего триггера — названа и записана в deferred-work.

## Verification

**Commands:**
- `npx tsc --noEmit` — код 0.
- `npx oxlint` — код 0.
- `npx steiger ./src` — код 0.
- `npx vitest run src/shared/lib/sync/__tests__/sessionOrder.test.ts` — код 0.
- `npx vitest run src/shared/lib/sync/__tests__/triggers.test.ts` — код 0.
- `npx vitest run src/shared/lib/sync/__tests__/sessionCompaction.test.ts` — код 0.
- `npx vitest run` и `npm run ci` — код 0.
- `Select-String -Path src\shared\lib\sync\session.ts,src\shared\lib\sync\triggers.ts -Pattern 'NetInfo|setInterval|setTimeout'` — пусто.
- `git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json` — пусто.

**Manual checks (if no CLI):** `steiger.config.ts` не менялся; `pages`/`widgets` не импортируют
`shared/lib`; в `sync/session.ts` и `sync/triggers.ts` нет ни `NetInfo`, ни отложенных вызовов.

**Фактические результаты (2026-11-14), стенд Windows + PowerShell 5.1.26100.9444 + Node v22.23.4:**

| Команда | Код | Вывод |
| --- | --- | --- |
| `npx tsc --noEmit` | 0 | без вывода |
| `npx oxlint` | 0 | `Found 0 warnings and 0 errors`, 398 файлов, 97 правил |
| `npx steiger ./src` | 0 | `No problems found!` |
| `npx vitest run src/shared/lib/sync/__tests__/sessionOrder.test.ts` | 0 | 1 файл / 14 тестов (включая замер `[E6]`) |
| `npx vitest run src/shared/lib/sync/__tests__/triggers.test.ts` | 0 | 1 файл / 6 тестов |
| `npx vitest run src/shared/lib/sync/__tests__/sessionCompaction.test.ts` | 0 | 1 файл / 7 тестов |
| `npx vitest run src/entities/note/model/__tests__/notesSync.test.ts` | 0 | 1 файл / 7 тестов |
| `npx vitest run src/entities/note/model/__tests__/noteSession.test.ts` | 0 | 1 файл / 63 теста |
| `npx vitest run src/pages/notes-list/model/__tests__/screenState.test.ts` | 0 | 1 файл / 35 тестов |
| `npx vitest run` | 0 | `Test Files 151 passed (151)`, `Tests 1693 passed (1693)` |
| `npm run ci` | 0 | `typecheck` + `lint` + `steiger` + `test`; 151 / 1693 |
| `Select-String` по `session.ts`/`triggers.ts` на `NetInfo\|setInterval\|setTimeout` | — | ни одного вхождения |
| `git diff --stat`/`git status --porcelain` по границам | — | пусто |
| `git diff --numstat -- measurements.md` | — | `62 0` (0 удалений) |

**Замер `[E6]` (дословно):** `npx vitest run src/shared/lib/sync/__tests__/sessionOrder.test.ts
--reporter=verbose` → `[E6] {"snapshotPages":2,"pushBatches":1,"pushedCommands":4,"pullPages":3,
"duplicateResults":1,"conflictResults":1,"rejectedResults":1,"tickets":1,"compactions":1,
"medianRunMs":22.64}`; повторные запуски — `9.62` и `23.83` мс (ранее `4.67`, `5.49`). Геометрия
прогона во всех запусках совпала, время — хостовое.

**Границы:**
- `contracts/` (включая 1.1.0), спина, `src/shared/api/transport.ts`, `src/protocol/`,
  `package.json` — без diff; новых зависимостей нет.
- `steiger.config.ts` не менялся; `local/pages-no-shared-lib` не ослаблен.
- Evidence с числами: `_bmad-output/implementation-artifacts/evidence/E6-S7-session-gates.txt`.
