---
story: E6-S5
epic: E6
title: "Барьер авторизации и purge: fence → сокеты → вычищение → команды → маркер"
status: done
baseline_commit: f10f4dfae1504f88596620e01170b7c7ba185aa5
depends_on: [E6-S4]
ad: [AD-2, AD-25, AD-32, AD-35, AD-36, AD-37]
requirements: [FR5, FR9, FR10, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, AR5, AR7, AR8, AR9, AR11, AR13]
---

# E6-S5 — Барьер авторизации и purge: fence → сокеты → вычищение → команды → маркер

## Цель

Закрыть Q3 — первый кусок эпика синхронизации, названный в E3H, E4 и E5. `ACCESS_REVOKED` из change feed
применяется **строгим порядком**, который нельзя переупорядочить: (1) fence — запрет локальных записей для
workspace, (2) закрытие его сокетов, (3) вычищение проекции и контента, (4) отброс его команд, (5) маркер
«доступ отозван» без данных. Объём вычищения задаётся `invalidates`; если его нет или он пуст — весь
workspace. Остаётся только идентификатор workspace и флаг.

Стори меняет ровно одну точку из S4: `AUTHORIZATION_BARRIER`, который раньше останавливал страницу, теперь
обрабатывается полностью. Второго пути применения страницы не появляется: те же изменения, та же транзакция,
тот же курсор.

## User story

Как пользователь, у которого отозвали доступ к общей рабочей области, я хочу, чтобы приложение перестало
писать в неё **до** того, как закроет сокет и удалит данные, и чтобы после удаления от workspace не осталось ни
заметок, ни контента, ни очереди команд — только честная пометка «доступ отозван», а не полустёртое состояние.

## Acceptance Criteria

**AC1 — Порядок пяти шагов неизменен.**
**Given** страница pull содержит `ACCESS_REVOKED` для workspace W,
**When** страница применяется,
**Then** наблюдается трасса ровно в порядке: `fence(W)` → `close-sockets(W)` → `purge-projection(W)` →
`purge-content(W)` → `drop-commands(W)` → `marker(W)`; ни один шаг не начинается раньше предыдущего,
**And** шаг (1) выполняется **до** любого чтения/записи данных W; шаг (2) — до первого `DELETE` строк W
(проверка обёрткой драйвера: в момент первого `DELETE` реестр realtime для заметок W пуст),
**And** шаги (3)–(5) и запись курсора/`authorization_generation` идут **одной** эксклюзивной транзакцией;
падение любого из них откатывает все три (данные не полустёрты, маркер не появился, курсор не ушёл),
**And** повторная обработка того же барьера (рестарт до коммита) идемпотентна: уже удалённого нет, маркер не
дублируется, трасса снова начинается с `fence`.

**AC2 — Fence: локальные записи W отвергаются до завершения purge.**
**Given** W отозван и fence установлен,
**When** любая локальная запись пытается пройти,
**Then** отвергаются типизированно (`ACCESS_REVOKED`): применение страницы pull для заметок W, постановка
команды в outbox с `entity_id` заметки W или `workspaceId = W`, локальный коммит контента заметки W
(`commitLocalUpdate`, включая путь моста редактора),
**And** fence реализован как набор идентификаторов, а не как флаг «попробуем позже»: content-слой проверяет
его до записи в `yjs_updates`, sync — до `INSERT` в `outbox` и до применения изменения,
**And** после успешного purge fence остаётся «закрытым» для W, пока не придёт страница с
`authorizationGeneration` **выше** маркера; тогда маркер удаляется в той же транзакции, что и первая страница
нового доступа, и W снова может наполняться из снапшота,
**And** fence не снимается частичным прогрессом, таймером или новым тикетом.

**AC3 — Закрытие сокетов до вычищения.**
**Given** открытая заметка W с живым сокетом,
**When** барьер,
**Then** `closeRealtime({ userId, noteId })` вызывается для каждой известной заметки W; `closeAllRealtime`
допустим только если других открытых сокетов нет, и это утверждается в тесте, а не выбирается «на глаз»,
**And** после шага реестр не содержит ни одного сокета заметок W,
**And** новый тикет для заметок W не запрашивается: провайдер тикетов получает отказ `ACCESS_REVOKED` из
fence, а не сетевой запрос,
**And** закрытие сокета не является основанием считать данные очищенными: purge идёт после и только в
транзакции.

**AC4 — Вычищение ровно того объёма, который назвал сервер.**
**Given** `data.invalidates`,
**When** purge,
**Then** `WORKSPACE` — удаляются все `notes` W, их `yjs_snapshot` и `yjs_updates` (все generation), все команды
W; `NOTE` — тот же объём локальных данных (отдельной таблицы workspace нет, и это названо, а не сымитировано);
`MEMBERSHIP`, `SCHEDULE`, `OCCURRENCE` — локальных таблиц нет, поэтому данных не удаляется, и это записано,
**And** порядок внутри транзакции: сначала контент (`yjs_snapshot`, `yjs_updates`) по id заметок из проекции,
затем проекция (`notes`), затем команды; orphan-строки контента без проекции не остаются после нормального
пути (тест: строка `yjs_updates` для заметки W удалена вместе с заметкой),
**And** `invalidates` отсутствует или пуст — весь workspace (fail-safe: лучше удалить, чем оставить данные
отозванного доступа),
**And** `sync_state` пользователя **не** удаляется: курсор принадлежит пользователю, а не workspace; он
двигается вместе со страницей (AC7 S4),
**And** заметки других workspace и их контент не затронуты (проверка count до/после).

**AC5 — Отброс команд W, включая черновики, которых нет в проекции.**
**Given** в outbox есть `DELETE_NOTE`/`RESTORE_NOTE` для заметок W и `CREATE_NOTE` для заметки, которой ещё
нет в `notes`,
**When** шаг (4),
**Then** удаляются все незавершённые команды, у которых `entity_id` ∈ id заметок W (собранных до удаления
проекции), **и** все `CREATE_NOTE`, у которых `workspaceId` в `payload_json` равен W (черновик не имеет строки
проекции, поэтому `entity_id` сам по себе недостаточен),
**And** разбор payload для этого — чтение сохранённой строки, а не её изменение: `payload_json` не
переписывается,
**And** команды других workspace остаются, их `state`/`attempts` не меняются,
**And** терминальные команды W (`APPLIED`/`RESOLVED`/`REJECTED`) тоже удаляются: после отзыва они не нужны и
не должны переживать purge.

**AC6 — Маркер: идентификатор и флаг, без данных.**
**Given** purge завершён,
**When** читают состояние,
**Then** в `access_revocations` ровно одна строка на W: `workspace_id`, `authorization_generation`, `purged_at`;
ни текста заметки, ни `raw_json`, ни команд, ни контента,
**And** маркер переживает рестарт и читается как «доступ отозван»; повторный барьер той же generation не
создаёт вторую строку (PK по `workspace_id`),
**And** маркер участвует в `SESSION_SCOPED_TABLES`: logout его удаляет (AD-37),
**And** **Given** маркер есть, **When** pull приносит изменения W с generation ≤ маркера, **Then** они не
применяются и считаются `fenced`; тикет для W не запрашивается,
**And** **Given** страница с generation > маркера, **Then** маркер удаляется атомарно с применением первой
страницы нового доступа; W снова наполняется обычным путём (initial snapshot, если курсор сброшен).

**AC7 — `WORKSPACE_LIFECYCLE` данными не распоряжается.**
**Given** `WORKSPACE_LIFECYCLE` с `DELETING`/`TOMBSTONED` для workspace, где пользователь — owner,
**When** изменение применяется,
**Then** данные **не** чистятся: заметки, контент и команды остаются,
**And** pull для W в этом процессе не применяет дальнейшие изменения, тикеты для его заметок не выдаются,
**And** owner сохраняет только статус удаления и restore (экран — вне E6); `ACCESS_REVOKED` и
`WORKSPACE_LIFECYCLE` — разные изменения, и путать их запрещено,
**And** negative-тест: `WORKSPACE_LIFECYCLE` не создаёт строку в `access_revocations` и не закрывает сокеты
как purge.

**AC8 — Страница и курсор остаются одной транзакцией.**
**Given** страница с барьером и изменениями других workspace,
**When** она применяется,
**Then** изменения других workspace применяются в порядке страницы, курсор/`watermark`/
`authorizationGeneration` пишутся той же транзакцией, что purge и маркер,
**And** изменения W, стоящие в странице после барьера, не применяются (контракт их и не присылает, но
нарушение не проскакивает) и считаются `fenced`,
**And** падение транзакции не оставляет ни одного эффекта: ни purge, ни маркера, ни курсора.

**AC9 — Гейты, границы, conformance.**
**Given** полный прогон,
**When** гоняют гейты,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** фикстуры `workspaceLifecycle` исполняются,
**And** `contracts/` (включая 1.1.0), `ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts`, `src/protocol/`,
`package.json` — без diff; новых зависимостей нет,
**And** `shared/lib/realtime/**` не меняется по существу: стори только вызывает `closeRealtime`/
`closeAllRealtime`; backoff `250…30 000`, ping `25 000`, коды закрытия и лимиты прежние,
**And** в логах — `workspaceId`, число удалённых заметок/строк/команд, `authorizationGeneration`; ни текста
заметки, ни payload, ни контента (AD-39).

## Файлы/пути

- `src/shared/lib/storage/migrations/0005_access_revocations.ts` — таблица маркера
  (`workspace_id TEXT PRIMARY KEY`, `authorization_generation INTEGER NOT NULL`, `purged_at INTEGER NOT NULL`).
- `src/shared/lib/storage/migrations/index.ts` — регистрация v5, `LATEST_SCHEMA_VERSION = 5`.
- `src/shared/lib/session/wipe.ts` — `access_revocations` в `SESSION_SCOPED_TABLES`.
- `src/shared/lib/content/access/fence.ts` — `fenceNotes(noteIds)`, `unfenceNotes`, `isNoteFenced`,
  `isWorkspaceFenced`; единственная точка правила.
- `src/shared/lib/content/tail/outgoing.ts` — проверка fence до записи `yjs_updates` в `commitLocalUpdate`.
- `src/shared/lib/sync/purge.ts` — `applyAccessRevokedInTransaction`: сбор id, удаление контента/проекции/
  команд, маркер, обновление generation.
- `src/shared/lib/sync/changes.ts` — замена `AUTHORIZATION_BARRIER` на вызов `applyAccessRevokedInTransaction`.
- `src/shared/lib/sync/outbox/enqueue.ts` — проверка fence для `entity_id`/`workspaceId`.
- `src/shared/lib/sync/__tests__/purge.test.ts`, `accessBarrier.test.ts`, `fence.test.ts`.
- `src/shared/lib/session/__tests__/wipe.test.ts` — маркер в wipe.
- `src/shared/lib/content/tail/__tests__/tailRepository.test.ts` — fence в локальном коммите.

**Где именно сегодняшнее поведение отсутствует (проверено по коду):**

- `src/shared/lib/sync/changes.ts` (появляется в S4) — барьер останавливает страницу, данных не удаляет.
- `src/shared/lib/session/wipe.ts:38–44` — `SESSION_SCOPED_TABLES` = `notes`, `yjs_snapshot`, `yjs_updates`,
  `sync_state`; `outbox` (S2) и маркера ещё нет.
- `src/shared/lib/realtime/engine.ts:346–356` — `closeRealtime`/`closeAllRealtime` есть, но purge их не
  вызывает.
- `src/shared/lib/content/tail/outgoing.ts` — `commitLocalUpdate` пишет `yjs_updates` без проверки отзыва
  доступа.
- Миграции v1–v4 (после S2) не содержат `access_revocations`; v5 — эта стори.

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/shared/lib/sync/__tests__/purge.test.ts
npx vitest run src/shared/lib/sync/__tests__/accessBarrier.test.ts
npx vitest run src/shared/lib/sync/__tests__/fence.test.ts
npx vitest run src/shared/lib/session/__tests__/wipe.test.ts
npx vitest run src/test/contract
npx vitest run
npm run ci
```

Порядок шагов (обязан найти трассу, а не отдельные вызовы):

```text
Select-String -Path src\shared\lib\sync\purge.ts -Pattern 'fence|close|purge|drop|marker'
Select-String -Path src\shared\lib\sync\__tests__\purge.test.ts -Pattern 'trace|fence|close-sockets|marker'
```

Диф границ:

```text
git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
```

## Вне объёма

`WORKSPACE_LIFECYCLE`-экран и restore workspace (нет таблицы workspace). Полное удаление workspace по
собственному таймеру — его нет (AD-46). `SCHEDULE`/`OCCURRENCE`/`MEMBERSHIP` — нет локальных таблиц.
Конфликты metadata (S6). Оркестратор и порядок шагов (S7). Экранные состояния (S8). Переписывание
`closeAllRealtime`/`closeRealtime`, кодов закрытия, backoff и лимитов. Правки `contracts/`, spine,
`transport.ts`, `package.json`. Логирование содержимого.

## Ссылки на AD

- AD-32 — порядок барьера и purge не переупорядочивается; объём по `invalidates`, иначе весь workspace;
  остаются идентификатор и флаг; страница с `authorizationGeneration` выше локальной применяется атомарно
  старым курсором; `WORKSPACE_LIFECYCLE` данные owner'а не чистит.
- AD-2 — закрытие сокетов идёт по ключу `(userId, noteId)`; после закрытия новый тикет не просится.
- AD-25 — вычищение, команды, маркер и курсор — одна транзакция.
- AD-35 — удаляются все generation workspace, а не только текущая: после отзыва решение пользователя не
  сохраняется.
- AD-36 — ответы/кадры старого поколения не воскрешают данные; fence не снимается сменой поколения.
- AD-37 — маркер — пользовательская строка; logout его удаляет.

## Задачи (чеклист)

- [x] Миграция v5 `access_revocations`; маркер в `SESSION_SCOPED_TABLES`; `LATEST_SCHEMA_VERSION = 5`.
- [x] Fence: набор id, проверка в sync-применении, enqueue и `commitLocalUpdate`.
- [x] Закрытие сокетов до первого `DELETE`; тест с живым сокетом.
- [x] Purge: контент → проекция → команды, всё в одной транзакции с курсором и маркером.
- [x] Scope по `invalidates`; пустой/отсутствующий — весь workspace; другие workspace не затронуты.
- [x] Отброс команд, включая `CREATE_NOTE` без строки проекции (по `workspaceId` из payload).
- [x] Маркер: одна строка, без данных; блокирует изменения W до generation > маркера; удаляется при новом доступе.
- [x] `WORKSPACE_LIFECYCLE` не чистит данные и не создаёт маркер; negative-тест.
- [x] Падение транзакции откатывает purge/маркер/курсор; повтор идемпотентен.
- [x] Фикстуры `workspaceLifecycle`; гейты 0; границы без diff. Коммит `feat(E6-S5): …` делает разработчик.

## Отчёт по сборке

**Что изменено.** Барьер `ACCESS_REVOKED` перестал быть остановкой страницы и исполняется целиком, строгим
порядком AD-32: fence → закрытие сокетов → вычищение контента → проекция → команды → маркер, всё в той же
транзакции, что остальные изменения страницы и запись курсора/`authorization_generation`.

- **Схема.** Миграция v5 `access_revocations` (`workspace_id` PK, `authorization_generation`, `purged_at`),
  `LATEST_SCHEMA_VERSION = 5`; таблица в `SESSION_SCOPED_TABLES`, wipe удаляет маркер и сбрасывает in-memory
  fence **после** успешной транзакции.
- **Fence — единственная точка правила** (`shared/lib/content/access/fence.ts`): наборы заметок и workspace
  плюс связь «workspace → заметки», чтобы снятие маркера возвращало и заметки. Проверка стоит в
  `commitLocalUpdate` (первой строкой, до кодека и до `appendUpdates`), в `enqueueCommand` и
  `coalesceCommand` (до сборки строки и `INSERT`) и в применении страницы; отказы типизированы:
  `ContentError('ACCESS_REVOKED')`, `OutboxError('ACCESS_REVOKED')`, `AccessRevokedError` на пути тикета.
- **Барьер** (`shared/lib/sync/purge.ts`): `prepareAccessRevoked` (fence, сбор id, `closeRealtime` по каждой
  заметке до первого `DELETE`) и `applyAccessRevokedInTransaction` (контент → проекция → команды → маркер);
  `applyAccessRevoked` — полный проход собственной транзакцией для барьера вне страницы и тестов. Объём — по
  `invalidates`: `WORKSPACE`/`NOTE` — один локальный объём (отдельной таблицы workspace нет), `MEMBERSHIP`/
  `SCHEDULE`/`OCCURRENCE` — строк проекции/контента нет, пусто/нет/неизвестно — весь workspace (fail-safe).
  `closeAllRealtime` не вызывается; сокеты закрываются по ключу `(userId, noteId)`.
- **Страница** (`shared/lib/sync/changes.ts`, `pull.ts`): `PagePlan.barriers` (все барьеры страницы, по одному
  на workspace), изменения отозванного workspace считаются `fenced`, остальные применяются в порядке
  страницы; `PullRunResult` больше не имеет исхода `barrier`, `complete` несёт `fenced`, `purges`, `unfenced`;
  событие страницы — только счётчики. Снятие маркера — в той же транзакции, что первая страница нового
  доступа, и только если страница **называет** W.
- **Тикет отозванной заметки** (`entities/note/model/ticketFence.ts`): `withFenceGuard` стоит снаружи
  диагностики, поэтому отказ приходит из fence'а, а не из сети; обёртка живёт в `entities`, потому что
  `shared/api` стережёт отсутствие слова `ticket` в `shared/lib/content` и `shared/lib/storage`.
- **Тесты.** Новые: `sync/__tests__/purge.test.ts` (11), `accessBarrier.test.ts` (14), `fence.test.ts` (8),
  `entities/note/model/__tests__/ticketFence.test.ts` (1), `src/test/contract/workspaceLifecycleFixtures.test.ts`
  (4, транскрипция + исполнение фикстур `workspaceLifecycle` и перехода поколения `sync[0]`). Оснастка —
  `sync/__tests__/barrierSupport.ts`.

**Переписанные старые ожидания и почему.**

- `sync/__tests__/changes.test.ts`, `sync/__tests__/pull.test.ts` — тесты `ACCESS_REVOKED` ожидали
  `ChangesError('AUTHORIZATION_BARRIER')` / `outcome: 'barrier'`; стори меняет ровно эту точку, поэтому теперь
  проверяется применённая страница с вычищением, маркером и сдвинутым курсором. Туда же добавлен сброс fence
  в `afterEach`: барьер оставляет набор в памяти, и следующий тест иначе видел бы «отозванный» workspace.
- `src/test/contract/pullFixtures.test.ts` — причина `executedInThisStory: false` для трассы перехода
  поколения теперь называет файл, который её исполняет (`workspaceLifecycleFixtures.test.ts`).
- `storage/migrations/__tests__/migrations.test.ts`, `storage/db/__tests__/openAppDatabase.test.ts`,
  `test/__tests__/testInfrastructure.test.ts`, `session/__tests__/wipe.test.ts` — версия схемы 4 → 5, список
  таблиц с `access_revocations`; добавлен тест v4→v5 с данными E1–E5 и тест колонок маркера.
- `content/compaction/__tests__/deleteSetRow.test.ts` — список файлов миграций: v5 не трогает `yjs_updates` и
  DS-строку (комментарий это фиксирует).
- `sync/__tests__/pullSupport.ts` — `accessRevokedChange` принимает `invalidates`, `openPullFixture` — `now`,
  `tableCount` знает `access_revocations`.

**Гейты (все код 0).** `npx tsc --noEmit`; `npx oxlint` (`0 warnings, 0 errors`, 379 файлов, 97 правил);
`npx steiger ./src` (`No problems found!`); `npx vitest run` — **143 файла / 1599 тестов**; `npm run ci` — 0.
Точечные прогоны: purge 11, accessBarrier 14, fence 8, ticketFence 1, wipe 4, `src/test/contract` — 4
файла/23 теста. Границы: `contracts/`, `ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts`, `src/protocol/`,
`package.json`, `src/shared/lib/realtime/**` — без diff; новых зависимостей нет. Evidence —
`evidence/E6-S5-access-barrier-gates.txt`.

**Отклонения.**

1. **Порядок меток трассы.** AC1 перечисляет `purge-projection` перед `purge-content`, AC4 требует обратного
   («сначала контент … по id заметок из проекции»). Реализован AC4; трасса записывает исполненный порядок
   `fence → close-sockets → purge-content → purge-projection → drop-commands → marker`. AD-32 (шаг 3 —
   «вычищение проекции и контента») не переупорядочен: это один шаг, и его внутренний порядок задаёт AC4.
2. **Снятие маркера требует, чтобы страница называла W.** AC6 говорит «страница с generation > маркера»;
   поколение само по себе доказывает лишь движение поколения пользователя. Поэтому маркер снимается
   страницей выше маркера, несущей изменение W (заметка/tombstone/workspace/membership); «поколение выросло,
   про W ничего» оставляет запрет. Иначе stale-экран писал бы в workspace без доступа.
3. **Тикет-обёртка живёт в `entities/note`, а не в `content/access`.** Отказ AC3 обязан случиться до сети, но
   `shared/api` стережёт отсутствие `ticket` в `shared/lib/content` и `shared/lib/storage` (существующий
   страж); поэтому `withFenceGuard` рядом с `ticketDiagnostics`, а не рядом с fence'ом.
4. **AC7 «тикеты для заметок остановленного workspace не выдаются»** остаётся композицией S7: набор
   остановленных workspace производит `createPullRunner` (S4), а выдача тикетов — порядок сессии S7; второй
   набор в S5 был бы вторым источником истины (AD-50). Данные при `WORKSPACE_LIFECYCLE` не чистятся, маркер не
   создаётся, сокеты не закрываются — это проверено negative-тестами.
5. **`collectWorkspaceNoteIds`, `resolveInvalidateScope`, `prepareAccessRevoked`, `INVALIDATES_SCOPES`** не
   выведены в публичный API `sync/index.ts` (AD-50); они остаются экспортами модуля для собственных вызовов.

**Открытые вопросы.** Нет: противоречий со спиной (AD-2/25/32/35/36/37) и контрактом 1.1.0 не найдено;
`invalidates`, `authorizationGeneration` и коды барьера взяты из контракта, `access_revocations` — из AC6.

