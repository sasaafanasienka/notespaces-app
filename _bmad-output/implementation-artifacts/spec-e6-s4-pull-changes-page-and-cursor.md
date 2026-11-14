---
title: 'E6-S4 — Pull: страница, курсор, watermark и одна транзакция'
type: 'feature'
created: '2026-11-14'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: '278a204dfa2cb0a804559bc44991cbe4a1ec407f'
context:
  - '{project-root}/_bmad-output/planning-artifacts/epic-6-sync/epics.md'
  - '{project-root}/_bmad-output/implementation-artifacts/epic-6-context.md'
  - '{project-root}/_bmad-output/implementation-artifacts/epic-6-sync/stories/E6-S4-pull-changes-page-and-cursor.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** `GET /sync/pull` есть в контракте 1.1.0 (и `sync_state` — в миграции v1), но клиент его не вызывает: в
`ApiClient` нет `pullSyncChanges`, в `endpoints.ts` нет пути, в `shared/lib/sync` нет ни `state.ts`, ни
`changes.ts`, ни `pull.ts`. Проекция обновляется только полной выгрузкой `GET /workspaces/{id}/notes` страницами
по 100 — у неё нет ни курсара change feed, ни `watermark`, ни `authorizationGeneration`, а `notesRepository`
всегда пишет строку и не умеет tombstone. Пока страница и курсор не пишутся одной транзакцией, курсор может
уехать вперёд применённых данных — и падение приложения теряет изменения безвозвратно, а удаление с сервера
никогда не доезжает до устройства.

**Approach:** `pullPages(ports)` — цикл до `hasMore:false`: страница запрашивается с сохранённым курсором (без
курсора — только initial sync), изменения классифицируются по `kind` (неизвестный — типизированный
`Unsupported`, `ACCESS_REVOKED` — типизированный `AUTHORIZATION_BARRIER` без проскакивания), применяются в
порядке массива, и в **той же** эксклюзивной транзакции пишутся `nextCursor`, `watermark` и
`authorization_generation`. Без курсора первый `watermark` становится watermark'ом снапшота и не меняется до
конца; смена — сброс курсора и перезапуск с начала. `400` на курсор — сброс `cursor`/`watermark` одной
транзакцией и типизированный `InitialSyncRequired`.

## Boundaries & Constraints

**Always:** одна эксклюзивная транзакция на страницу (`withExclusiveTransaction`, AD-25); `sync_state` только по
`user_id` текущей сессии (AD-37), курсор не парсится и не синтезируется; `limit = SYNC_PULL_PAGE_LIMIT = 200`
(контракт 1…500) — одна константа, второй литерал запрещён; `NOTE_UPSERT` пишет `raw_json` целиком и **не**
трогает `title` (AD-26), применяется только при `change.version > notes.version`; `TOMBSTONE` не создаёт строку
для неизвестной заметки; повторный `changeId` не даёт второго эффекта (дедуп в странице + монотонность
`version`/`lifecycle`), таблицы `change_id` нет; generation только растёт; в событиях и сообщениях — счётчики,
виды, `hasMore`, `snapshot`, коды, но ни `raw_json`, ни текста (AD-39).

**Never:** обработка `ACCESS_REVOKED`/purge, `fence`, маркер (S5); конфликты/`PARKED`/резолюция (S6); оркестратор,
триггеры, тикеты, Yjs, компакция (S7); таблицы `workspaces`/`members`/`schedules`/`occurrences`; новые колонки,
миграции и зависимости; правки `contracts/`, `ARCHITECTURE-SPINE.md`, `transport.ts`, `src/protocol/`,
`package.json`, `steiger.config.ts`; импорт `shared/lib/session` из движка; `pages`/`widgets` не трогаются;
NetInfo; логирование контента.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| NO_CURSOR | `sync_state.cursor = NULL` | запрос без `cursor`, `limit=200`; первый `watermark` сохраняется | — |
| SNAPSHOT_FALSE_FIRST | нет курсора, первая страница `snapshot:false` | ничего не применено | `INVALID_SYNC_PAGE` |
| WATERMARK_MISMATCH | страницы снапшота с разными `watermark` | `cursor`/`watermark` сброшены одной транзакцией, перезапуск без курсора | второй сброс — `outcome: 'watermark-changed'` |
| CURSOR_RESUME | курсор есть, сервер прислал `snapshot:true` | initial snapshot не начинается: pull идёт с курсора, `watermark` сверяется | — |
| PAGE_SHAPE | нет `nextCursor`/`watermark`/`hasMore`/`snapshot`/`generation`, пустая строка, `nextCursor > 2048`, `generation < 1` | страница не применена, курсор не двинулся | `INVALID_SYNC_PAGE` |
| APPLY_FAULT | ошибка на изменении или на записи курсора | нет ни строк `notes`, ни нового курсора/watermark | откат всей транзакции |
| NOTE_UPSERT | `version` > локальной / строки нет | строка пишется, `title` не тронут, `raw_json` целиком | `version` ≤ локальной — пропуск без записи |
| TOMBSTONE | `data`: `workspaceId`, `entityType`, `deletedAt`, `purgeAfter` | `lifecycle='TOMBSTONED'`, поля слиты в `raw_json`, `updated_at` обновлён; повтор — без записи; неизвестная заметка — строки нет | `SCHEDULE`/`OCCURRENCE` только считаются |
| UNKNOWN_KIND | `kind` вне контракта 1.1.0 | страница не применена, курсор не двинулся, `default`-ветки нет | `Unsupported` |
| ACCESS_REVOKED | барьер в странице | ни одно изменение страницы не применено, курсор не двинулся | `AUTHORIZATION_BARRIER` (полный purge — S5) |
| GENERATION_UP | `authorizationGeneration` > локальной | страница применена старым курсором, новый курсор и generation — в той же транзакции; следующий запрос — новым курсором | — |
| GENERATION_DOWN | `authorizationGeneration` < локальной | страница не применена, курсор и generation не изменены | `STALE_AUTHORIZATION_GENERATION` |
| CURSOR_400 | `400`/`INITIAL_SYNC_REQUIRED` при отправленном курсоре | `cursor` и `watermark` сброшены одной транзакцией, `generation` сохранена | `InitialSyncRequired`, без ретрая тем же запросом |
| WORKSPACE_STOPPED | `WORKSPACE_LIFECYCLE` `DELETING`/`TOMBSTONED` | workspace в наборе «остановлен», его изменения не применяются, данные не чистятся | долговечного статуса нет — ограничение названо |

</frozen-after-approval>

## Code Map

- `src/shared/api/endpoints.ts` — `syncPaths = { push }`; `pageQuery({cursor, limit})` уже есть и кодирует значения; `pull` добавить сюда же.
- `src/shared/api/client.ts` — `PROJECTION_PAGE_SIZE = 100` (образец константы страницы); `send()` повторяет только GET по сети/429/503 и делает один refresh на `401`; `parseJsonBody`, `isRecord`, `parsePage`, `isSyncCommandResult` — образцы валидации; `pushSyncCommands` (`:1039`) — образец метода.
- `src/shared/api/types.ts` — алиасы строго поверх `components['schemas'][…]` / `operations[…]`; `SyncCommand`/`SyncCommandResult`/`SyncPushResult` — образец.
- `src/shared/api/errors.ts` — `ApiError` (`kind`, `code`, `status`, `retryable`, `retryAfterMs`), `isProblemCode`, `parseProblemResponse`; `400` не ретраится.
- `src/shared/lib/storage/db/driver.ts` — `SqlDriver`; `withExclusiveTransaction` — единственная транзакция (AD-25).
- `src/shared/lib/storage/db/writerQueue.ts` — вложенных транзакций нет: «учёт и вытеснение принимают `tx`, а не драйвер». Поэтому применение страницы обязано идти через `tx`.
- `src/shared/lib/storage/migrations/0001_init.ts:34–39` — `sync_state(user_id PK, cursor, watermark, authorization_generation DEFAULT 0)`; ни один модуль её не читает.
- `src/shared/lib/storage/repositories/notesRepository.ts` — `upsertMany` (`UPSERT_NOTE_SQL`: `title` не в `DO UPDATE`), `writeNotesInChunks` (одна транзакция на вызов, пачки по 200), `toNoteRow` (девять колонок), `NOTE_COLUMNS`, `toNoteProjection`.
- `src/shared/lib/storage/repositories/noteMapping.ts` — `NoteRow`, `NOTE_COLUMNS`, `toNoteRow(note: NoteInput)` → `raw_json = JSON.stringify(note)`.
- `src/shared/lib/storage/repositories/types.ts` — `NoteInput` (camelCase + индексная сигнатура для неизвестных полей), `NoteLifecycle`.
- `src/shared/lib/sync/push.ts` — образец движка: порты, `ApiError`-классификация, `getEpoch`-гейт, `outcome`-union, `createPushRunner` (single-flight), события без контента.
- `src/shared/lib/sync/index.ts` — публичный API движка; pull добавляется сюда же.
- `contracts/releases/1.1.0/openapi.yaml:776–807` — `/sync/pull` (`cursor` 1…2048, `limit` 1…500 default 200, `400` — cursor invalid/expired/wrong-user); `:1392–1517` — `SyncPullPage`, `SyncChange` (8 видов), `TombstoneChange`, `AccessRevokedChange`; `:1100–1123` — `Note`.
- `contracts/fixtures.yaml:71–94` — `sync` (две трассы: generation transition, `INITIAL_SYNC_REQUIRED`) и `noteLifecycle` (delete/restore, purge retry).
- `src/shared/api/__tests__/fakeTransport.ts`, `src/test/database.ts` (`openTestDatabase`), `src/shared/lib/sync/__tests__/pushSupport.ts` — оснастка тестов без сети.
- Не менять: `contracts/`, спина, `transport.ts`, `src/protocol/`, `package.json`, `steiger.config.ts`; движок не импортирует `shared/lib/session`.

## Tasks & Acceptance

**Execution:**

- [x] `src/shared/api/endpoints.ts` — `syncPaths.pull = '/sync/pull'` — путь из контракта, не из памяти.
- [x] `src/shared/api/types.ts` — `SyncPullPage`, `SyncChange`, `SyncChangeKind`, `PullSyncChangesInput` поверх `components`/`operations`.
- [x] `src/shared/api/client.ts` — `SYNC_PULL_PAGE_LIMIT = 200` и `pullSyncChanges({cursor, limit, signal})`: query без `cursor` при `null`, валидация страницы (все поля, `nextCursor` ≤ 2048, `generation ≥ 1`), только GET.
- [x] `src/shared/api/index.ts` — экспорт константы, метода и типов.
- [x] `src/shared/lib/storage/repositories/notesRepository.ts` — `upsertProjectionNote(tx, note)` (version-guard, `title` не пишется), `applyTombstone(tx, input)`, `mergeTombstone(rawJson, input)`; `upsertMany` не тронут.
- [x] `src/shared/lib/storage/index.ts` — экспорт трёх функций и их типов.
- [x] `src/shared/lib/sync/state.ts` — `readSyncState(driver, userId)`, `writeSyncStateInTransaction(tx, …)`, `resetCursorInTransaction(tx, userId)`; generation только растёт.
- [x] `src/shared/lib/sync/changes.ts` — `classifyChange`, `classifyPage` (дедуп по `changeId`, барьер, `Unsupported`), `applyNoteUpsert(tx, …)`, `applyTombstoneChange(tx, …)`, `applyPageInTransaction(driver, …)`.
- [x] `src/shared/lib/sync/pull.ts` — `pullPages(ports)`: initial snapshot, watermark, generation, `400`, epoch/identity-гейт, счётчики; `createPullRunner` (single-flight, набор остановленных workspace).
- [x] `src/shared/lib/sync/index.ts` — публичный API pull.
- [x] `src/shared/lib/sync/__tests__/state.test.ts`, `changes.test.ts`, `pull.test.ts`, `watermark.test.ts` — AC1–AC8 на настоящей SQLite и `FakeTransport`.
- [x] `src/shared/api/__tests__/client.test.ts` — путь, query, `limit`, форма страницы, отказы разбора.
- [x] `src/test/contract/pullFixtures.test.ts` — фикстуры `sync`/`noteLifecycle`: транскрипция + исполнение исполнимого.

**Acceptance Criteria:**

- Given нет курсора, when pull, then запрос без `cursor`, `limit = 200`, первый `watermark` сохранён и не меняется до `hasMore:false`.
- Given страница и курсор, when применение, then `nextCursor`/`watermark`/`authorizationGeneration` пишутся той же эксклюзивной транзакцией после изменений; инъекция ошибки не оставляет ни строк, ни курсора.
- Given `NOTE_UPSERT`/`TOMBSTONE`, then `raw_json` целиком, `title` не тронут, version-guard, tombstone идемпотентен и не создаёт строку для неизвестной заметки.
- Given повторная страница или дубли `changeId`, then проекция и `sync_state` побайтово те же, второго эффекта нет.
- Given неизвестный `kind`/`ACCESS_REVOKED`, then типизированная остановка, страница не применена, курсор не двинулся, `default`-ветки нет.
- Given generation выше/ниже локальной, then атомарный переход старым курсором / отказ без изменения курсора и generation.
- Given `400` при отправленном курсоре, then сброс `cursor`+`watermark` одной транзакцией и `InitialSyncRequired`; `generation` не сброшена.
- Given полный прогон, then `tsc`/`oxlint`/`steiger ./src`/`vitest`/`npm run ci` — 0; `git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json` пуст.

## Implementation Notes

- **Вложенную транзакцию нельзя:** `writerQueue` не поддерживает вложенность, а `upsertMany` открывает свою
  транзакцию. Поэтому страница идёт через `tx`, а репозиторий получил писателей, принимающих `tx`
  (`upsertProjectionNote`, `applyTombstone`): вызвать портовый `upsertMany` внутри страницы значило бы ждать
  самого себя.
- **`sync_state` пишется `INSERT … ON CONFLICT DO UPDATE`, а не литеральным
  `UPDATE sync_state SET cursor = ?, watermark = ?, authorization_generation = ?` из AC3.** У нового
  пользователя строки нет, и `UPDATE` записал бы ничего — первый курсор не сохранился бы. Семантика AC
  соблюдена: состояние пишется **в той же** транзакции и **после** изменений; это доказано тестом, который
  читает порядок SQL (индекс `INSERT INTO notes` < индекс `INSERT INTO sync_state`, ровно одна транзакция) и
  тестом с инъекцией ошибки на записи состояния.
- **`applyTombstoneChange` в `changes.ts` назван иначе, чем `applyTombstone` в репозитории.** Там — запись одной
  строки по полям, здесь — шаг плана страницы; одинаковые имена у разных обязанностей путались бы при импорте.
- **`TOMBSTONE` идёт без version-guard.** AC4 даёт guard только `NOTE_UPSERT`, а для tombstone требует
  «повторное применение не меняет строку»; идемпотентность сделана по содержимому (`lifecycle` уже
  `TOMBSTONED` и слитый `raw_json` совпал → записи нет). Названное следствие: восстановление приходит
  `NOTE_UPSERT` с версией выше локальной, и это серверная монотонность версий, а не выдуманное клиентом число.
- **`title` не пишет никто, кроме контентного слоя:** `UPSERT_NOTE_SQL` не содержит `title` в `DO UPDATE`, а
  `TOMBSTONE_SQL` пишет только `lifecycle`, `raw_json`, `updated_at`. Тест проверяет, что заголовок переживает
  и upsert, и tombstone.
- **`raw_json` целиком:** `NOTE_UPSERT` пишет весь `Note` (включая неизвестные поля), `TOMBSTONE` сливает
  `deletedAt`/`purgeAfter`, а нераспознанный `raw_json` **сохраняется как есть** (не стираем и не выдумываем
  JSON) — AD-38.
- **Дедупликация `changeId` — только в пределах страницы;** идемпотентность повторной доставки держится на
  монотонности `version`/`lifecycle`, таблицы `change_id` нет и не появилось.
- **`default:` нет ни в одном `sync/*.ts`** (проверяется тестом и `Select-String`). В клиенте у
  `isConsumedChangeData` есть `default: true` — это валидатор формы страницы, а не применение: неизвестный вид
  доезжает до `classifyChange` и страница типизированно останавливается.
- **Барьер и неизвестный вид отсекаются до транзакции:** страница не применяется ни одним изменением, курсор не
  двигается (AC6). Это ровно та точка, которую в E6-S5 заменит `applyAccessRevokedInTransaction`, а не второй
  путь применения страницы.
- **Клиентская ошибка формы становится `PullError('INVALID_SYNC_PAGE')`** в движке: AC1 называет именно этот
  код, а S7 получает один словарь ошибок движка, а не смесь `ApiError`/`PullError`.
- **Типизация `kind`:** `ChangeBase.kind` объявлен `string` и пересекается с литералами, поэтому сужение в
  `switch` работает, а после исчерпания объединения нужен каст к unknown-строке. `TS 7` не сужает
  `unknown`-поле объекта в тернарном выражении, поэтому появился `asText`.
- **Числа:** `SYNC_PULL_PAGE_LIMIT = 200` — из контракта pull (1…500, default 200) и **не** переиспользует
  `MAX_PAGE_SIZE` из storage (это clamp списка заметок, другая граница); `SYNC_CURSOR_MAX_LENGTH = 2048` — из
  `maxLength` контракта; лимиты протокола, backoff и ping не тронуты.
- **Предохранители движка:** `PULL_MAX_PAGES = 1000` (бесконечный `hasMore: true`) и
  `PULL_MAX_SNAPSHOT_RESTARTS = 1` (повторная смена `watermark` → `outcome: 'watermark-changed'`, курсор уже
  сброшен). `PULL_ERROR_CODES` — коды движка, а не контракта: в `Problem.code` их никто не присылает.
- **`400` без курсора терминален:** сбрасывать нечего, и «перезапуск» был бы бесконечным циклом. С курсором —
  сброс `cursor`+`watermark` одной транзакцией и `initial-sync-required`, `authorization_generation` сохранена.
- **Поколение только растёт:** страница с меньшим не применяется (`stale-generation`), а
  `writeSyncStateInTransaction` дополнительно отвергает меньшую generation типизированно — защита от гонки
  двух pull вне single-flight.
- **«Остановленные» workspace живут в `createPullRunner` до конца процесса:** таблицы `workspaces` в схеме нет,
  поэтому статус не переживает рестарт. Это ограничение названо, а не замаскировано пустой таблицей.
- **Переписано старое ожидание:** `src/shared/lib/storage/repositories/__tests__/notesRepository.test.ts`
  («storage public API») — у страницы change feed появился потребитель трёх новых функций репозитория; список
  публичного API изменился по существу. Поведение E1–E5 не менялось.
- **Прирост:** +5 файлов, +83 теста (`138 / 1559` против `133 / 1476` на HEAD). Измерений в этой стори нет:
  раздел `measurements.md` § `[E6]` — AC E6-S7, поэтому `measurements.md` не тронут.
- **Спека — ≈4100 токенов при ориентире 900–1600.** В автономном режиме оставлена полной: цель одна
  (страница pull), разделять нечего, а Code Map и матрица нужны исполнителю. Риск context-rot назван.
- **AD-39:** события страницы несут только счётчики, виды и флаги; ни курсора, ни `watermark`, ни `raw_json` —
  тест проверяет сериализованное событие на отсутствие этих значений.

## Spec Change Log

## Review Triage Log

Субагенты на этой глубине делегирования недоступны (остаток 0), поэтому три слоя ревью (blind-hunter,
edge-case, verification-gap) проведены саморевью по диффу `203 107 Б` (`198,3 КБ`): по формуле
`N = min(floor(sqrt(198,3) + 1), 10) = 10` — минимум десять находок. Роутинг: `patch`-находки исправлены в
коде и тестах, проверки перезапущены; `false` отклонены с опровержением.

| # | Находка | Вердикт | Доказательство / что сделано |
|---|---------|---------|-------------------------------|
| 1 | Клиент отдаёт нарушение формы страницы как `ApiError` (`INVALID_REQUEST`), хотя AC1 называет `INVALID_SYNC_PAGE`; S7 получил бы два словаря ошибок | `medium` | Реально: код AC1 не совпадал с наблюдаемым. Исправлено: `pullPages` превращает `kind: 'invalid-response'` в `PullError('INVALID_SYNC_PAGE')`; тест «reports a page that violates the contract as a typed INVALID_SYNC_PAGE». |
| 2 | Смена личности сессии посреди прогона не проверялась тестом, только смена `epoch` | `low` | Реально как пробел в покрытии; поведение было верным (`makeIdentityGate` сравнивает `getUserId`). Добавлен тест «discards a page when the session principal changed mid-run». |
| 3 | `TOMBSTONE` остановленного workspace не проверялся тестом: skip мог не срабатывать для второго вида изменений | `low` | Реально как пробел: ветка `tombstone` содержала ту же проверку `stopped`, но не была покрыта. Добавлен тест «skips a tombstone of a stopped workspace too». |
| 4 | `default:` в `isConsumedChangeData` (`client.ts`) читается как нарушение AC6 «нет ветки, молча пропускающей изменение» | `false` | Это валидатор формы страницы, а не применение: `default: true` пропускает неизвестный вид **до** движка, где `classifyChange` без `default` отвечает `Unsupported`, и страница не применяется. Скан `src/shared/lib/sync/*.ts` по `default:` пуст; тест страницы с `FUTURE_KIND` доказывает остановку. |
| 5 | `SyncStateError` вылетает как необёрнутая ошибка, если два pull идут одновременно и поколения разошлись | `low` | Гонка недостижима в объявленном порядке: AD-30/AC7 — не более одного pull, single-flight в `createPullRunner`; `pullPages` напрямую зовёт только тест. Громкий отказ на нарушении инварианта — правильное поведение, а обёртка добавила бы ветку для недоказанного состояния. Отклонено. |
| 6 | `SYNC_PULL_PAGE_LIMIT = 200` дублирует значение `MAX_PAGE_SIZE = 200` из storage — «второй литерал» | `false` | Разные границы из разных источников: pull — `limit` 1…500 с default 200 (`openapi.yaml:793–795`), storage — clamp списка заметок 1…200. Слияние связало бы два API; запрет AC касается второго литерала **внутри pull**, и он один. |
| 7 | AC3 называет `UPDATE sync_state SET …`, а реализовано `INSERT … ON CONFLICT DO UPDATE` | `false` | Литеральный `UPDATE` для нового пользователя записывает ноль строк — первый курсор не сохранился бы, то есть AC был бы нарушен по существу. Семантика (та же транзакция, после изменений) доказана тестом порядка SQL и откатом. |
| 8 | Набор «остановленных» workspace не переживает рестарт | `false` | Это прямо объявлено в AC6/AD-32 («долговечного статуса workspace не заводится: без таблицы `workspaces` он не переживает рестарт»). Ограничение названо в коде и в отчёте. |
| 9 | `PULL_MAX_PAGES`, `PULL_MAX_SNAPSHOT_RESTARTS`, `PULL_ERROR_CODES` — коды и константы вне контракта | `false` | Это предохранители движка, как `INVALID_SYNC_RESULT` в S3: они не подменяют `Problem.code`, не маппят неизвестный код и нужны, чтобы `hasMore: true` и «переезжающий» `watermark` не крутились вечно. |
| 10 | `TOMBSTONE` не пишет `version`, поэтому восстановление требует `NOTE_UPSERT` с версией выше локальной | `low` | Верно по факту, но клиент не имеет права синтезировать версию сущности (AD-38): версия — серверная. AC4 не даёт tombstone-version-guard, а тест `pullFixtures` доказывает рабочий цикл delete→restore на серверной монотонности. Отклонено: правка означала бы выдуманное клиентом число. |
| 11 | `countsByKind` — тот же объект, что уходит в `onPage`; слушатель мог бы испортить счётчики прогона | `false` | `addCounts(countsByKind, plan.countsByKind)` вызывается **до** `onPage`, поэтому мутация слушателем не влияет на итоги прогона; тест наблюдаемости сверяет событие и результат. |
| 12 | Клиент принимает неизвестный `entityType` в `TOMBSTONE` и считает его `classified` — «неизвестный enum замаплен» | `false` | `classified` и есть честная классификация «локальной таблицы этого вида нет», та же, что для `SCHEDULE`/`OCCURRENCE`; страница применяется и курсор двигается (AC4). Считать неизвестный `entityType` заметкой было бы настоящей ошибкой. |
| 13 | `snapshotCompleted` остаётся `false`, если возобновлённый снапшот закончился страницей `snapshot:false` | `false` | AC2 объявляет единственное условие завершения — `snapshot: true` и `hasMore: false`; лента, вышедшая из режима снапшота, не «завершила initial snapshot». Поле честно отвечает на свой вопрос. |
| 14 | Нет теста на прочие `4xx` (`403`/`404`/`409`) в pull | `false` | Механизм один: `send` ретраит только сеть/`429`/`503`, а движок пробрасывает любой `ApiError`, кроме `invalid-response` и `400`. Эта ветка покрыта тестом «treats a 400 on a cursorless request as a terminal failure, not a loop»; отдельные статусы ничего нового не проверяют. |

## Design Notes

**Классификация до применения, а не по ходу.** AC6 требует, чтобы при `ACCESS_REVOKED` и при неизвестном `kind`
не применялось **ни одно** изменение страницы. Поэтому `classifyPage` сначала проходит всю страницу (дедуп по
`changeId`, вид каждого изменения, поиск барьера), и только потом одна транзакция применяет план. Иначе барьер в
позиции 5 оставил бы применёнными позиции 1–4.

**Версия у `TOMBSTONE` не проверяется — идемпотентность по содержимому.** AC4 даёт version-guard только
`NOTE_UPSERT`, а для tombstone требует «повторное применение не меняет строку». Порядок страницы и есть
гарантия порядка изменений; content-сравнение (`lifecycle` уже `TOMBSTONED` и `raw_json` совпал) даёт
побайтовую идемпотентность без риска потерять настоящее удаление из-за угаданного guard'а.

**Restart снапшота ограничен одним проходом.** AC2 требует перезапуска initial sync при смене `watermark`;
бесконечный цикл недопустим, поэтому второй сброс в одном прогоне возвращает `outcome: 'watermark-changed'`
(курсор уже сброшен), а не крутится снова.

## Verification

**Commands:**
- `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src` — код 0.
- `npx vitest run src/shared/lib/sync/__tests__/pull.test.ts`, `changes.test.ts`, `state.test.ts`, `watermark.test.ts`, `src/shared/api/__tests__/client.test.ts`, `src/test/contract` — код 0.
- `npx vitest run` и `npm run ci` — код 0.
- `Select-String -Path src\shared\lib\sync\pull.ts,src\shared\lib\sync\changes.ts -Pattern 'withExclusiveTransaction|nextCursor|watermark'` — транзакция и запись курсора только здесь.
- `Select-String -Path src\shared\lib\sync\*.ts -Pattern 'default:'` — ни одного вхождения.
- `git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json` — пусто.

**Фактические результаты (2026-11-14), стенд Windows + PowerShell 5.1.26100.9444 + Node v22.23.4:**

| Команда | Код | Вывод |
| --- | --- | --- |
| `npx tsc --noEmit` | 0 | без вывода |
| `npx oxlint` | 0 | `Found 0 warnings and 0 errors`, 369 файлов, 97 правил |
| `npx steiger ./src` | 0 | `No problems found!` |
| `npx vitest run src/shared/lib/sync/__tests__/state.test.ts` | 0 | 1 файл / 6 тестов |
| `npx vitest run src/shared/lib/sync/__tests__/changes.test.ts` | 0 | 1 файл / 20 тестов |
| `npx vitest run src/shared/lib/sync/__tests__/pull.test.ts` | 0 | 1 файл / 26 тестов |
| `npx vitest run src/shared/lib/sync/__tests__/watermark.test.ts` | 0 | 1 файл / 8 тестов |
| `npx vitest run src/shared/api/__tests__/client.test.ts` | 0 | 1 файл / 48 тестов (раздел pull — 18) |
| `npx vitest run src/test/contract` | 0 | 3 файла / 19 тестов (`pullFixtures` — 5) |
| `npx vitest run` | 0 | `Test Files 138 passed (138)`, `Tests 1559 passed (1559)` |
| `npm run ci` | 0 | `typecheck` + `lint` + `steiger` + `test`; 138/1559 |

**Сканы и границы:**
- `Select-String -Path src\shared\lib\sync\*.ts -Pattern 'default:'` — `NONE`.
- `git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json` и `git status --porcelain` по тем же путям — пусто; новых зависимостей нет.
- Evidence с числами и трассами: `_bmad-output/implementation-artifacts/evidence/E6-S4-pull-gates.txt`.
