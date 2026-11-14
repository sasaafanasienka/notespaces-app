---
story: E6-S5
epic: E6
title: "Барьер авторизации и purge: fence → сокеты → вычищение → команды → маркер"
status: ready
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

- [ ] Миграция v5 `access_revocations`; маркер в `SESSION_SCOPED_TABLES`; `LATEST_SCHEMA_VERSION = 5`.
- [ ] Fence: набор id, проверка в sync-применении, enqueue и `commitLocalUpdate`.
- [ ] Закрытие сокетов до первого `DELETE`; тест с живым сокетом.
- [ ] Purge: контент → проекция → команды, всё в одной транзакции с курсором и маркером.
- [ ] Scope по `invalidates`; пустой/отсутствующий — весь workspace; другие workspace не затронуты.
- [ ] Отброс команд, включая `CREATE_NOTE` без строки проекции (по `workspaceId` из payload).
- [ ] Маркер: одна строка, без данных; блокирует изменения W до generation > маркера; удаляется при новом доступе.
- [ ] `WORKSPACE_LIFECYCLE` не чистит данные и не создаёт маркер; negative-тест.
- [ ] Падение транзакции откатывает purge/маркер/курсор; повтор идемпотентен.
- [ ] Фикстуры `workspaceLifecycle`; гейты 0; границы без diff. Коммит `feat(E6-S5): …` делает разработчик.

## Отчёт по сборке
