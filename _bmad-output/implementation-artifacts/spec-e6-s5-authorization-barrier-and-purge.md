---
title: 'E6-S5 — Барьер авторизации и purge: fence → сокеты → вычищение → команды → маркер'
type: 'feature'
created: '2026-11-14'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: '280d30031e6a3e938c605a6ca80a5e075132a788'
context:
  - '{project-root}/_bmad-output/planning-artifacts/epic-6-sync/epics.md'
  - '{project-root}/_bmad-output/implementation-artifacts/epic-6-context.md'
  - '{project-root}/_bmad-output/implementation-artifacts/epic-6-sync/stories/E6-S5-authorization-barrier-and-purge.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** `ACCESS_REVOKED` приходит страницей pull, но `changes.ts` только останавливает страницу
(`ChangesError('AUTHORIZATION_BARRIER')`): ни fence, ни закрытия сокетов, ни вычищения нет, таблицы
`access_revocations` нет (`LATEST_SCHEMA_VERSION = 4`), `commitLocalUpdate` пишет `yjs_updates` без проверки
отзыва. Поэтому сокет переживает отзыв и продолжает персистить в базу, которую никто не вычистил, а отозванный
workspace остаётся висеть заметками, контентом и командами.

**Approach:** Барьер исполняется строгим порядком AD-32 и меняет ровно одну точку S4: (1) fence — набор
идентификаторов в `content/access/fence.ts`, который проверяют применение страницы, `enqueue` и
`commitLocalUpdate`; (2) закрытие сокетов `closeRealtime` по заметкам W до первого `DELETE`; (3) контент →
(4) проекция → (5) команды → маркер `access_revocations` — одной транзакцией с курсором и
`authorization_generation`. Объём — по `invalidates`, пустой/отсутствующий — весь workspace. Fence снимается
только страницей с `authorizationGeneration` выше маркера, атомарно с удалением маркера.

## Boundaries & Constraints

**Always:** порядок `fence → close-sockets → purge-content → purge-projection → drop-commands → marker`
(внутри транзакции сначала контент, потом проекция: id контента берутся из проекции — AC4); fence — набор
идентификаторов, не флаг; проверки fence стоят **до** записи (`yjs_updates`, `INSERT` в `outbox`, применение
изменения); маркер — одна строка `(workspace_id PK, authorization_generation, purged_at)`, без данных; wipe
сессии удаляет маркер и снимает fence; одна транзакция на страницу (`withExclusiveTransaction`); счётчики в
событиях и сообщениях, ни текста, ни payload, ни `raw_json` (AD-39); миграция v5 только вперёд, применима к
базе с данными E1–E5; `sync_state` не удаляется.

**Never:** `WORKSPACE_LIFECYCLE` чистит данные или создаёт маркер; второй путь применения страницы; правки
`closeRealtime`/`closeAllRealtime`, кодов закрытия, backoff `250…30 000`, ping `25 000`, лимитов; удаление
`sync_state`; переписывание `payload_json` (разбор — только чтение); правки `contracts/`,
`ARCHITECTURE-SPINE.md`, `transport.ts`, `src/protocol/`, `package.json`, `steiger.config.ts`; NetInfo; новые
зависимости; логирование контента; `pages`/`widgets` импортируют `shared/lib`.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| REVOKE_WORKSPACE | `ACCESS_REVOKED` `invalidates: [WORKSPACE]`, заметки W + снапшот + tail + команды | трасса 6 шагов; `notes`/`yjs_snapshot`/`yjs_updates` по id W и команды W удалены; маркер `(W, gen, purged_at)`; курсор/gen страницы записаны | — |
| REVOKE_NOTE | `invalidates: [NOTE]` | тот же локальный объём (отдельной таблицы workspace нет — названо) | — |
| REVOKE_EMPTY | `invalidates` пуст/отсутствует | весь workspace (fail-safe) | — |
| REVOKE_MEMBERSHIP | `invalidates: [MEMBERSHIP]` | строк проекции/контента не удаляется (таблиц нет — записано), команды W отброшены, маркер поставлен | — |
| FENCE_WRITE | fence(W), затем `commitLocalUpdate`/`enqueue`/применение страницы W | типизированный `ACCESS_REVOKED`; строк в `yjs_updates`/`outbox` нет | `ContentError`/`OutboxError`/`fenced`-счётчик |
| SOCKET_OPEN | живой сокет заметки W | `closeRealtime({userId, noteId})` до первого `DELETE`; реестр пуст; сокет другого workspace жив | — |
| TX_FAIL | ошибка на удалении/маркере/курсоре | ни строк, ни маркера, ни курсора; fence и закрытые сокеты не откатываются | откат транзакции |
| IDEMPOTENT | тот же барьер повторно (рестарт до коммита) | второго эффекта нет, второй строки маркера нет, трасса снова с `fence` | — |
| MARKER_ACTIVE | маркер `(W, 8)`, страница gen ≤ 8 с изменениями W | изменения W не применены, посчитаны `fenced`, тикет не запрошен | — |
| MARKER_LIFTED | страница gen > маркера с `NOTE_UPSERT`/`WORKSPACE_UPSERT` W | маркер удалён в той же транзакции, W снова наполняется | — |
| LIFECYCLE_OWNER | `WORKSPACE_LIFECYCLE` `DELETING`/`TOMBSTONED` W | данные целы, маркера нет, сокеты не закрываются как purge, изменения W дальше не применяются | `skipped` |
| MALFORMED_BARRIER | `ACCESS_REVOKED` без `workspaceId`/generation ≥ 1 | страница не применена, ничего не вычищено | `Unsupported` |

</frozen-after-approval>

## Code Map

- `src/shared/lib/storage/migrations/0005_access_revocations.ts` — новый DDL: ровно три колонки AC6; образец — `0004_outbox.ts` (комментарий-обоснование, `migration = { version, name, up }`).
- `src/shared/lib/storage/migrations/index.ts` — `MIGRATIONS` дополняется v5; `LATEST_SCHEMA_VERSION` считается `reduce`, поэтому 5 получается само.
- `src/shared/lib/storage/migrations/__tests__/migrations.test.ts:195–206,456–524,599–653,788–794` — версия 4 → 5, список таблиц с `access_revocations`, `user_version`, имена миграций; шаблон колонок — `OUTBOX_COLUMNS` (`:79–100`).
- `src/shared/lib/content/access/fence.ts` — новый лист без импортов: `Set` заметок и workspace, `fenceNotes`/`fenceWorkspace`/`unfenceNotes`/`unfenceWorkspace`, `isNoteFenced`/`isWorkspaceFenced`, `assertNoteWritable`/`assertWorkspaceWritable`, `AccessRevokedFenceError` (`code: 'ACCESS_REVOKED'`), `createFenceGuardedTicketProvider` (структурный тип, без импорта realtime), `resetFenceForTests`.
- `src/shared/lib/content/tail/outgoing.ts:156–186` — `commitLocalUpdate`: `assertNoteWritable` **первой строкой**, до кодека и до `appendUpdate`.
- `src/shared/lib/content/bootstrap.ts:67–84` — `ContentErrorCode` + `'ACCESS_REVOKED'`.
- `src/shared/lib/content/index.ts` — публичный экспорт fence-API и нового кода.
- `src/shared/lib/sync/purge.ts` — новый: `readAccessRevocations`, `collectWorkspaceNoteIds`, `prepareAccessRevoked` (fence + сбор id + `closeRealtime` по каждой заметке), `applyAccessRevokedInTransaction` (контент → проекция → команды → маркер), `applyAccessRevoked` (полный проход с собственной транзакцией), `deleteAccessRevocationsInTransaction`, `PurgeCounts`/`PurgeStep`/`AccessRevokedOutcome`.
- `src/shared/lib/sync/changes.ts:329–421` — `applyPageInTransaction`: барьер больше не бросает; все барьеры страницы (`PagePlan.barriers`) фенсятся до транзакции, затем в транзакции skip `fenced`, применение остальных в порядке страницы, purge на позиции барьера, снятие маркера при `pageGen > marker`, `writeSyncStateInTransaction` последней строкой; `classifyChange` для `ACCESS_REVOKED` валидирует `workspaceId`/generation/`invalidates`.
- `src/shared/lib/sync/pull.ts` — исход `'barrier'` удаляется; `PullPageEvent`/`complete` получают `fenced` и `purges`; обеспечение single-flight и `stopped` не меняется.
- `src/shared/lib/sync/outbox/enqueue.ts:134–153` — `assertWorkspaceWritable`/`assertNoteWritable` до `buildOutboxCommand`; `src/shared/lib/sync/outbox/types.ts:108–116` — код `ACCESS_REVOKED`.
- `src/shared/lib/session/wipe.ts:28–48` — `access_revocations` в `SESSION_SCOPED_TABLES` + сброс in-memory fence.
- `src/entities/note/model/useOpenNote.ts:215–216` — `createFenceGuardedTicketProvider` вокруг API-провайдера: тикет W не запрашивается сетью после отзыва (AC3).
- `src/shared/lib/realtime/engine.ts:346–356` — только использование; файл не меняется.
- Образцы движков: `sync/push.ts` (порты, `outcome`-union, события без контента), `sync/pull.ts`, `sync/state.ts`; оснастка тестов — `sync/__tests__/pullSupport.ts` (`openPullFixture`, `recordingDriver`, `pullResponse`), `src/test/database.ts`, `src/shared/api/__tests__/fakeTransport.ts`, `shared/lib/realtime/__tests__/harness.ts`.
- Не менять: `contracts/`, спина, `transport.ts`, `src/protocol/`, `package.json`, `steiger.config.ts`, `realtime/engine.ts`; `pages`/`widgets`.

## Tasks & Acceptance

**Execution:**

- [ ] `src/shared/lib/storage/migrations/0005_access_revocations.ts` — DDL маркера ровно из AC6, миграция только вперёд.
- [ ] `src/shared/lib/storage/migrations/index.ts` — регистрация v5 (`LATEST_SCHEMA_VERSION = 5`).
- [ ] `src/shared/lib/content/access/fence.ts` — набор id, четыре предиката, типизированный отказ, guarded ticket provider.
- [ ] `src/shared/lib/content/bootstrap.ts`, `src/shared/lib/content/index.ts` — код `ACCESS_REVOKED` и публичный экспорт fence.
- [ ] `src/shared/lib/content/tail/outgoing.ts` — fence до записи в `yjs_updates`.
- [ ] `src/shared/lib/sync/purge.ts` — сбор id, контент → проекция → команды, маркер, снятие маркера, `closeRealtime`.
- [ ] `src/shared/lib/sync/changes.ts` — барьер обрабатывается целиком, `fenced`/`purges`, снятие маркера в той же транзакции.
- [ ] `src/shared/lib/sync/pull.ts`, `src/shared/lib/sync/index.ts` — исход `barrier` заменён на применённую страницу с итогом purge; публичный API.
- [ ] `src/shared/lib/sync/outbox/enqueue.ts`, `outbox/types.ts` — отказ `ACCESS_REVOKED` до `INSERT`.
- [ ] `src/shared/lib/session/wipe.ts` — маркер в `SESSION_SCOPED_TABLES`, fence сбрасывается.
- [ ] `src/entities/note/model/useOpenNote.ts` — guarded ticket provider в композиции.
- [ ] Тесты `sync/__tests__/purge.test.ts`, `accessBarrier.test.ts`, `fence.test.ts`, `session/__tests__/wipe.test.ts`, `content/tail/__tests__/tailRepository.test.ts`, `src/test/contract/workspaceLifecycleFixtures.test.ts`; переписать ожидания `changes.test.ts`, `pull.test.ts`, `pullFixtures.test.ts`, `migrations.test.ts`, `openAppDatabase.test.ts`, `testInfrastructure.test.ts`.

**Acceptance Criteria:**

- Given страница с `ACCESS_REVOKED` для W, when она применяется, then трасса шагов наблюдаема в порядке AD-32, fence стоит до первого чтения W, `closeRealtime` — до первого `DELETE`, а purge/маркер/курсор — в одной транзакции; падение откатывает все DB-эффекты.
- Given живой сокет заметки W и сокет другой заметки, when барьер, then закрыт только сокет W, `realtimeSocketsCount()` уменьшился на 1; `closeAllRealtime` не вызывается.
- Given fence(W), when `commitLocalUpdate`, `enqueue` или применение страницы W, then типизированный отказ `ACCESS_REVOKED` и ни одной строки в `yjs_updates`/`outbox`/`notes`.
- Given `invalidates` (`WORKSPACE`/`NOTE`/пусто/`MEMBERSHIP`), then удаляется ровно названный локальный объём; заметки другого workspace и их контент не тронуты (count до/после).
- Given outbox с `DELETE_NOTE`/`RESTORE_NOTE` W и `CREATE_NOTE` черновика W без строки проекции, then все они удалены, `payload_json` не переписан, команды другого workspace не тронуты вместе с `state`/`attempts`.
- Given завершённый purge, then одна строка маркера без данных, переживающая рестарт; `wipeSessionData` её удаляет; при странице gen > маркера маркер удаляется в той же транзакции, что и первая страница нового доступа.
- Given маркер `(W, 8)`, when страница gen ≤ 8 приносит изменения W, then они не применены и посчитаны `fenced`, тикет W не запрошен сетью.
- Given `WORKSPACE_LIFECYCLE` `DELETING`/`TOMBSTONED`, then данные целы, маркера нет, сокеты не закрыты, изменения W дальше не применяются.
- Given повторная обработка того же барьера, then идемпотентно: второй строки маркера нет, второго эффекта нет.
- Given гейты, then `tsc`/`oxlint`/`steiger ./src`/`vitest`/`npm run ci` — 0; `contracts/`, спина, `transport.ts`, `src/protocol/`, `package.json` без diff; фикстуры `workspaceLifecycle` исполнены.

## Implementation Notes

- **Барьер больше не отказ.** `CHANGES_ERROR_CODES` сузился до `UNSUPPORTED_CHANGE_KIND`: код
  `AUTHORIZATION_BARRIER`, который всегда приводил бы к повтору страницы, убран. `PagePlan.barrier`
  заменён на `barriers: readonly entry[]` (по одному на workspace): страница с двумя отзывами иначе теряла бы
  второй, и его данные остались бы на устройстве. `PullRunResult['barrier']` удалён; исход `complete` несёт
  `fenced`, `purges`, `unfenced`.
- **Порядок шагов внутри транзакции — по AC4, а не по списку AC1.** AC1 перечисляет
  `purge-projection` перед `purge-content`, AC4 требует обратного («сначала контент … по id заметок из
  проекции»). Выбран AC4: id контента берутся из проекции, и удалить проекцию раньше значило бы потерять
  список того, что чистить. Трасса в `AccessRevokedOutcome.trace` записывает **исполненный** порядок:
  `fence → close-sockets → purge-content → purge-projection → drop-commands → marker`; AD-32 (шаг 3 —
  «проекция и контент») не нарушен. Отклонение названо в отчёте стори.
- **Fence — два набора и связь «workspace → заметки».** `fenceNotes` принимает необязательный `workspaceId`;
  `unfenceWorkspace` снимает и заметки, иначе после нового доступа тот же `id` из снапшота остался бы запертым
  навсегда. Это найдено саморевью и исправлено (см. Review Triage Log, находка 1).
- **Маркер снимается только страницей, которая **называет** W.** `authorizationGeneration` выше маркера сам по
  себе доказывает лишь то, что поколение пользователя продвинулось, а не что доступ к W вернулся. Условие
  снятия: страница выше маркера **и** изменение, называющее W (заметка, tombstone, workspace, membership).
  Первая страница нового доступа всегда несёт данные W (initial snapshot), поэтому маркер снимается; страница
  «поколение выросло, про W ничего» оставляет запрет. Это записано и проверено тестами «lifts the marker» и
  «does not lift the marker with a page of the same generation».
- **Где именно исполняется барьер.** `prepareAccessRevoked` (fence + чтение id + `closeRealtime` по каждой
  заметке) вызывается до транзакции страницы; `applyAccessRevokedInTransaction` (контент → проекция → команды
  → маркер) — внутри той же транзакции, что остальные изменения и `writeSyncStateInTransaction`. Второй путь —
  `applyAccessRevoked` (собственная транзакция) — для барьера вне страницы (код закрытия `1008`, тесты);
  реализация шагов одна.
- **Сокеты закрываются по ключу `(userId, noteId)`.** `closeAllRealtime` в `purge.ts` не вызывается вовсе
  (страж в тесте читает исходник), поэтому сокеты других workspace не страдают; `socketsClosed` считается
  разницей `realtimeSocketsCount()` до и после, а не числом вызовов.
- **Объём по `invalidates`.** `WORKSPACE`/`NOTE` — один локальный объём (отдельной таблицы workspace нет —
  названо); `MEMBERSHIP`/`SCHEDULE`/`OCCURRENCE` строк проекции и контента не удаляют (таблиц нет);
  неизвестный вид и пустой/отсутствующий список — весь workspace (fail-safe, AC4). Команды отбрасываются
  всегда: после отзыва они не нужны (AC5).
- **Команды: два ограниченных запроса вместо полного скана.** Терминальные строки `outbox` не имеют срока
  жизни, поэтому полный `SELECT` с payload'ами рос бы вместе с историей. Читаются только строки заметок W
  (`entity_id IN (…)`, пачками) и `CREATE_NOTE` (workspace — из `payload_json`, только чтение).
  `payload_json` не переписывается; испорченный payload не отменяет вычищение (fail-safe важнее диагностики
  одной строки).
- **Fence на пути постановки — и в коалесценции.** `assertCommandAllowed` экспортирован из `enqueue.ts` и
  вызывается в `coalesceCommand`: коалесценция тоже вставляет команду в очередь, и без проверки она стала бы
  вторым входом в обход запрета (найдено саморевью, находка 2).
- **Тикет-провайдер: обёртка в `entities/note`, а не в контенте.** `shared/api` стережёт: `ticket` не
  упоминается в `shared/lib/content` и `shared/lib/storage`. Поэтому `withFenceGuard` живёт в
  `entities/note/model/ticketFence.ts` рядом с диагностикой; обёртка стоит **снаружи** диагностики, чтобы
  отказ из fence'а не выглядел сетевым отказом тикета.
- **Миграция v5.** `LATEST_SCHEMA_VERSION` = 5 считается `reduce`; DDL — ровно три колонки с PK по
  `workspace_id`; маркер пишется монотонно (`WHERE excluded.authorization_generation >= …`), поэтому поздний
  повтор со старой generation не открывает доступ. Обновлены ожидания `migrations.test.ts` (v4→v5 и версии),
  `openAppDatabase.test.ts`, `testInfrastructure.test.ts`, `wipe.test.ts`, `deleteSetRow.test.ts` (список
  файлов миграций; `yjs_updates` и DS-строка не тронуты).
- **Wipe.** `access_revocations` добавлен в `SESSION_SCOPED_TABLES`; `resetFence()` вызывается **после**
  успешной транзакции: при падении wipe данные на месте, и запрет записи обязан остаться.
- **Переписаны старые ожидания** (все — потому что барьер перестал быть остановкой):
  `sync/__tests__/changes.test.ts` (тест `ACCESS_REVOKED` теперь проверяет полный барьер; добавлен сброс fence
  в `afterEach`, иначе следующий тест видел бы «отозванный» workspace), `sync/__tests__/pull.test.ts` (исход
  `barrier` → `complete` с purge; сброс fence), `src/test/contract/pullFixtures.test.ts` (причина
  `executedInThisStory: false` теперь называет файл, который трассу исполняет). Список таблиц/версий схемы —
  четыре файла выше.
- **Публичный API движка.** `sync/index.ts` экспортирует `applyAccessRevoked*`, `readAccessRevocations`,
  `deleteAccessRevocationsInTransaction`, `PURGE_STEPS` и типы — то, что нужно S7 и тестам. Внутренние
  помощники (`collectWorkspaceNoteIds`, `resolveInvalidateScope`, `prepareAccessRevoked`,
  `INVALIDATES_SCOPES`) в публичный API не выведены (AD-50: нет API «на будущее»).
- **Прирост:** +9 файлов кода и тестов, +40 тестов (`143 / 1599` против `138 / 1559` на HEAD). Коммит
  `feat(E6-S5): …`.
- **Спека — ≈3900 токенов при ориентире 900–1600.** В автономном режиме оставлена полной: цель одна
  (барьер и purge), Code Map и матрица нужны исполнителю; риск context-rot назван.

## Spec Change Log

## Review Triage Log

Субагенты на этой глубине делегирования недоступны (остаток 0), поэтому три слоя ревью (blind-hunter,
edge-case, verification-gap) проведены саморевью по диффу `374 092 Б` (`365,3 КБ`): по формуле
`N = min(floor(sqrt(365,3) + 1), 10) = 10` — минимум десять находок. Роутинг: `patch`-находки исправлены в
коде и тестах, проверки перезапущены; `false` отклонены с опровержением.

| # | Находка | Вердикт | Доказательство / что сделано |
|---|---------|---------|-------------------------------|
| 1 | `unfenceWorkspace` снимал только workspace, а набор заметок оставался запертым: заметка, вернувшаяся тем же `id` из нового снапшота, не смогла бы сохранить ни одной правки | `high` | Реально: `isNoteFenced` не зависел от `unfenceWorkspace`. Исправлено: связь «workspace → заметки» (`notesByWorkspace`), `unfenceWorkspace` снимает и их; тест «releases the notes of a workspace when the workspace is unfenced» и проверка `isNoteFenced` после снятия маркера в `accessBarrier.test.ts`. |
| 2 | Коалесценция вставляла команду в очередь, минуя fence: замена неотправленной команды отозванной сущности обходила запрет | `medium` | Реально: `coalesceCommand` не звал проверку. Исправлено: `assertCommandAllowed` экспортирован и вызывается в коалесценции; тест «rejects coalescing a command onto a fenced entity too». |
| 3 | Неизвестное значение `invalidates` трактовалось как «ничего не удалять» — данные отозванного доступа оставались | `medium` | Реально: `resolveInvalidateScope` отвечал `none`. Исправлено: неизвестный вид — fail-safe весь workspace (AC4); тест «treats an unknown invalidation as the whole workspace». |
| 4 | Purge читал все строки `outbox` с payload'ами; терминальные строки не имеют срока жизни, и скан рос бы вместе с историей пользователя | `low` | Реально как стоимость, не как ошибка. Исправлено: два ограниченных запроса (`entity_id IN (…)` пачками и `CREATE_NOTE`), payload остальных строк не выгружается. Поведение (AC5) то же, покрыто тестами purge. |
| 5 | AC1 перечисляет `purge-projection` перед `purge-content`, а код удаляет контент первым — «нарушение трассы» | `false` | Это противоречие внутри стори: AC4 прямо требует «сначала контент … по id заметок из проекции, затем проекция». Специфичное правило выбрано, AD-32 (шаг 3 — «проекция и контент») не нарушен, трасса записывает исполненный порядок, отклонение названо в отчёте. |
| 6 | Маркер снимается только страницей, называющей W, хотя AC6 говорит «страница с generation > маркера» | `false` | Поколение выше маркера доказывает лишь движение поколения пользователя, а не возврат доступа. Первая страница нового доступа всегда несёт данные W (initial snapshot), поэтому маркер снимается; «поколение выросло, про W ничего» оставляет запрет — иначе stale-экран писал бы в workspace, к которому доступа нет. Проверено тестами «lifts the marker» / «does not lift…same generation». |
| 7 | Повторный барьер той же generation обновляет `purged_at` — «маркер не идемпотентен» | `false` | AC6 требует одну строку без данных и отсутствие второго эффекта; строка одна (PK), данные не появляются, курсор тот же. `purged_at` — момент последнего исполнения барьера, а не версия строки. |
| 8 | Испорченный `ACCESS_REVOKED` останавливает весь pull (`Unsupported`) и может повторяться при каждой доставке | `false` | Это осознанный fail-safe: барьер без `workspaceId`/поколения не позволяет честно назвать объём, а «вычистить что-нибудь» хуже остановки. Та же политика, что у неизвестного вида в S4 (AC6 S4); страница не применена, курсор не двинулся — проверено тестом «malformed barrier». |
| 9 | AC7 «тикеты для заметок остановленного workspace не выдаются» в S5 не реализовано | `false` | Набор остановленных workspace производит S4 (`createPullRunner`), а выдача тикетов — композиция S7 («тикеты для открытых и изменённых заметок»); второй набор в S5 был бы вторым источником истины (AD-50). «Вне объёма» стори называет оркестратор; сервер в этой трассе отвечает `CONFLICT` (фикстура `deletion mutation fence`). |
| 10 | Путь моста редактора не проверен тестом на отказ `ACCESS_REVOKED` | `false` | Мост не пишет `yjs_updates`: он зовёт `commitLocalUpdate` через порт `noteSession`, а отказ этого слоя покрыт в `fence.test.ts`. WebView в тестах не поднимается (NFR2), а отдельный тест моста проверял бы не барьер, а мост. |
| 11 | Тест с падением на записи курсора не доказывает откат именно purge, а падение маркера — курсора | `false` | Оба шага внутри одного `withExclusiveTransaction`: `accessBarrier.test.ts` роняет запись курсора и проверяет, что данные W и маркер не появились; `purge.test.ts` роняет запись маркера и проверяет, что ни одна строка не удалена и курсора нет. Транзакция одна, поэтому проверка любого её шага доказывает атомарность всех. |
| 12 | Публичный API `sync/index.ts` разросся помощниками без внешнего потребителя (`collectWorkspaceNoteIds`, `resolveInvalidateScope`, `prepareAccessRevoked`, `INVALIDATES_SCOPES`) | `low` | Реально как эрозия AD-50. Исправлено: в индекс оставлены только `applyAccessRevoked*`, `readAccessRevocations`, `deleteAccessRevocationsInTransaction`, `PURGE_STEPS` и типы; помощники остались экспортами модуля для своих вызовов. |
| 13 | Событие страницы получило пять новых числовых полей — «AD-39 запрещает лишнее» | `false` | AD-39 запрещает текст, payload, base64 и тикеты, а счётчики и коды разрешает прямо. Поля — числа; тест наблюдаемости проверяет, что в сериализованном событии нет `raw_json`, курсора и watermark. |

## Design Notes

**Барьер — один проход, а не второй путь применения страницы.** Соблазн «на барьере остановиться, а потом
отдельным проходом почистить» дал бы два писателя курсора и окно, в котором страница применена, а данные
отозванного workspace ещё живы. Поэтому барьер — часть той же транзакции: изменения других workspace, purge,
маркер и курсор коммитятся вместе, а `fence` и сокеты — до неё, потому что они не в базе и не откатываются.

**Fence — набор, а не флаг.** «Попробуем позже» допустил бы запись в окне между отзывом и вычищением, а
именно эта запись и создаёт полустёртое состояние, от которого защищает AD-32. Набор отвечает на вопрос «этот
id зафенсен?» без базы, поэтому его можно поставить в первую строку `commitLocalUpdate` — до кодека, до
открытия базы и до `appendUpdates`.

**Почему маркер не содержит ничего, кроме трёх полей.** Он должен пережить вычищение, то есть не содержать
того, что вычищается. Поколение в маркере — единственное, что решает, когда запрет снимать; `purged_at` нужен
диагностике и не участвует в правилах.

**Почему `socketsClosed` — разница счётчиков.** «Сколько раз вызвали» ничего не говорит: заметка без сокета
не закрывает ничего. Разница `realtimeSocketsCount()` до и после — единственное честное число, и она же
доказывает, что сокет другого workspace не пострадал.

## Verification

**Commands:**
- `npx tsc --noEmit` — код 0.
- `npx oxlint` — код 0 (`Found 0 warnings and 0 errors`, 379 файлов, 97 правил).
- `npx steiger ./src` — код 0 (`No problems found!`).
- `npx vitest run src/shared/lib/sync/__tests__/purge.test.ts`, `accessBarrier.test.ts`, `fence.test.ts`, `src/entities/note/model/__tests__/ticketFence.test.ts`, `src/shared/lib/session/__tests__/wipe.test.ts`, `src/test/contract` — код 0.
- `npx vitest run` и `npm run ci` — код 0.
- `Select-String -Path src\shared\lib\sync\purge.ts -Pattern 'fence|close|purge|drop|marker'` — 80 вхождений; трасса шагов объявлена данными (`PURGE_STEPS`) и проверяется сравнением, а не грепом.
- `Select-String -Path src\shared\lib\sync\__tests__\purge.test.ts -Pattern 'trace|fence|close-sockets|marker'` — трасса и её порядок.
- `Select-String` по `src\shared\lib\sync\purge.ts` на `closeAllRealtime|openRealtime|sendUpdate` — ни одного вызова (страж в `accessBarrier.test.ts`).
- `git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json` и `git status --porcelain` по тем же путям — пусто; `git diff --stat -- src/shared/lib/realtime` — пусто.

**Фактические результаты (2026-11-14), стенд Windows + PowerShell 5.1.26100.9444 + Node v22.23.4:**

| Команда | Код | Вывод |
| --- | --- | --- |
| `npx tsc --noEmit` | 0 | без вывода |
| `npx oxlint` | 0 | `Found 0 warnings and 0 errors`, 379 файлов, 97 правил |
| `npx steiger ./src` | 0 | `No problems found!` |
| `npx vitest run src/shared/lib/sync/__tests__/purge.test.ts` | 0 | 1 файл / 11 тестов |
| `npx vitest run src/shared/lib/sync/__tests__/accessBarrier.test.ts` | 0 | 1 файл / 14 тестов |
| `npx vitest run src/shared/lib/sync/__tests__/fence.test.ts` | 0 | 1 файл / 8 тестов |
| `npx vitest run src/entities/note/model/__tests__/ticketFence.test.ts` | 0 | 1 файл / 1 тест |
| `npx vitest run src/shared/lib/session/__tests__/wipe.test.ts` | 0 | 1 файл / 4 теста |
| `npx vitest run src/test/contract` | 0 | 4 файла / 23 теста (`workspaceLifecycleFixtures` — 4) |
| точечный прогон шести путей выше | 0 | 9 файлов / 61 тест |
| `npx vitest run` | 0 | `Test Files 143 passed (143)`, `Tests 1599 passed (1599)` |
| `npm run ci` | 0 | `typecheck` + `lint` + `steiger` + `test`; 143/1599 |

**Границы:**
- `contracts/` (включая 1.1.0), `ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts`, `src/protocol/`,
  `package.json` — без diff; новых зависимостей нет.
- `src/shared/lib/realtime/**` — без diff: стори только вызывает `closeRealtime`; backoff, ping, коды
  закрытия и лимиты не тронуты.
- Evidence с числами и трассами: `_bmad-output/implementation-artifacts/evidence/E6-S5-access-barrier-gates.txt`.


