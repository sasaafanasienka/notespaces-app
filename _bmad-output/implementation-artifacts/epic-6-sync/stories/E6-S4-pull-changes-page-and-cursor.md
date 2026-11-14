---
story: E6-S4
epic: E6
title: "Pull: страница, курсор, watermark и одна транзакция"
status: ready
baseline_commit: f10f4dfae1504f88596620e01170b7c7ba185aa5
depends_on: [E6-S1, E6-S2]
ad: [AD-7, AD-25, AD-30, AD-32, AD-38]
requirements: [FR4, FR9, FR10, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, AR2, AR6, AR8, AR9, AR11, AR13]
---

# E6-S4 — Pull: страница, курсор, watermark и одна транзакция

## Цель

`GET /sync/pull` впервые вызывается из приложения, и вызывается так, чтобы курсор не мог уехать вперёд
применённых данных. Без курсора pull формирует **полный видимый снапшот** на одном `watermark`; страницы
запрашиваются до `hasMore:false`; изменения применяются в порядке страницы, а `nextCursor`, `watermark` и
`authorizationGeneration` пишутся **той же** эксклюзивной транзакцией. Повторный `changeId` не даёт второго
эффекта (идемпотентность держится на `version`/`lifecycle`, отдельной таблицы идентификаторов нет). Ответ,
требующий initial sync, сбрасывает курсор и перезапускает конвейер с начала.

Барьер `ACCESS_REVOKED` в этой стори **не применяется молча**: страница прерывается типизированно, курсор не
двигается. Полная обработка барьера (fence, сокеты, purge, маркер) — E6-S5, и она меняет именно эту точку, а
не добавляет второй путь применения страницы.

## User story

Как пользователь, я хочу, чтобы при возврате сети мои заметки обновлялись целыми страницами: либо страница
применилась вместе с курсором, либо не применилась вовсе, — чтобы после падения приложения я не оказался в
состоянии «курсор ушёл, а изменения потерялись» и не загружал весь снапшот заново без причины.

## Acceptance Criteria

**AC1 — Запрос и типизированная страница.**
**Given** отсутствие курсора или сохранённый курсор,
**When** выполняется pull,
**Then** запрос — `GET /sync/pull`; `cursor` **не передаётся вовсе** только для первого запроса initial sync,
иначе передаётся сохранённый курсор как одно значение (не парсится, не синтезируется, не переиспользуется для
другой identity),
**And** `limit = SYNC_PULL_PAGE_LIMIT = 200` (контракт: 1…500, по умолчанию 200); значение — константа, второй
литерал запрещён,
**And** ответ валидируется как `SyncPullPage`: `changes[]`, `nextCursor` (непустая строка), `hasMore`,
`snapshot`, `watermark` (непустая строка), `authorizationGeneration` (целое ≥ 1); отсутствие любого поля —
`INVALID_SYNC_PAGE`, страница не применяется,
**And** `nextCursor` длиной больше 2048 не принимается (контракт `maxLength`).

**AC2 — Initial snapshot на одном `watermark`.**
**Given** сохранённого курсора нет,
**When** приходит первая страница с `snapshot: true`,
**Then** её `watermark` сохраняется как watermark текущего initial snapshot,
**And** пока `snapshot: true`, каждая следующая страница обязана нести **тот же** `watermark`; если он
отличается, курсор и watermark отбрасываются, никакая часть нового снапшота не считается продолжением старого,
и initial sync начинается заново (с запроса без курсора),
**And** **Given** `snapshot: false` на первой же странице без курсора, **Then** это `INVALID_SYNC_PAGE`:
полный снапшот не может начинаться с продолжения,
**And** `snapshot: true` и `hasMore: false` — единственное условие «initial snapshot завершён»;
отдельного флага в базе не заводится,
**And** **Given** курсор уже есть, **Then** initial snapshot не выполняется: pull начинается с курсора, даже
если сервер прислал `snapshot: true` (возобновление прерванного снапшота).

**AC3 — Страница и курсор — одна транзакция.**
**Given** страница изменений,
**When** она применяется,
**Then** в одной эксклюзивной транзакции (`withExclusiveTransactionAsync`) выполняются: применение каждого
изменения в порядке массива, `UPDATE sync_state SET cursor = ?, watermark = ?, authorization_generation = ?`,
**And** падение на любом изменении или на записи курсора откатывает всё: ни одной строки `notes`, ни нового
курсора, ни нового watermark,
**And** курсор записывается **после** изменений той же транзакции, поэтому «курсор впереди данных» невозможен,
**And** `hasMore: false` не удаляет курсор: последний `nextCursor` остаётся сохранённым (следующий pull идёт с
него), а не обнуляется,
**And** `hasMore: true` требует следующую страницу с полученным `nextCursor`; завершение pull — только
`hasMore: false`.

**AC4 — Применение изменений: `NOTE_UPSERT` и `TOMBSTONE`.**
**Given** `NOTE_UPSERT` с `data` формы `Note`,
**When** он применяется,
**Then** `upsertMany` пишет `id`, `workspace_id`, `type`, `lifecycle`, `note_generation`, `version`,
`updated_at` и `raw_json` целиком (неизвестные поля сохранены, AD-38),
**And** `title` не трогается: единственный писатель — контентный слой с дебаунсом 300 мс (AD-26),
**And** строка применяется только если `change.version > notes.version` или строки ещё нет; иначе изменение
игнорируется без записи,
**And** **Given** `TOMBSTONE` (`data`: `workspaceId`, `entityType`, `deletedAt`, `purgeAfter`), **Then**
`notes.lifecycle = 'TOMBSTONED'`, `deletedAt` и `purgeAfter` сливаются в `raw_json`, `updated_at` обновлён;
повторное применение не меняет строку; `entityType` `NOTE` обрабатывается, `SCHEDULE`/`OCCURRENCE` — не имеют
локальной таблицы и только считаются,
**And** `TOMBSTONE` для неизвестной локально заметки не создаёт строку: tombstone без `NOTE_UPSERT` не
подтверждает существование заметки (страница всё равно применяется и курсор двигается).

**AC5 — Дубли `changeId` не дают второго эффекта.**
**Given** страница содержит два изменения с одинаковым `changeId`,
**When** она применяется,
**Then** второе изменение не применяется второй раз (дедупликация в пределах страницы по `changeId`),
**And** **Given** та же страница применена повторно (повторный запрос с тем же курсором), **Then** проекция и
`sync_state` побайтово те же: `NOTE_UPSERT` с тем же `version` игнорируется, `TOMBSTONE` не переписывает
строку,
**And** таблицы `change_id` нет и не заводится: идемпотентность держится на монотонности `version`/`lifecycle`
и порядке страницы,
**And** повторный `changeId` **не** считается ошибкой контракта: это нормальный повтор доставки, а не повод
остановить синхронизацию.

**AC6 — Виды изменений: что применяется, что классифицируется, что запрещено.**
**Given** `WORKSPACE_UPSERT`, `WORKSPACE_LIFECYCLE`, `MEMBERSHIP_UPSERT`, `SCHEDULE_UPSERT`,
`OCCURRENCE_UPSERT`,
**When** они приходят,
**Then** они классифицируются по `kind` и считаются в результате страницы, но не создают строк и не маппятся на
`NOTE_UPSERT` (в схеме клиента нет таблиц workspace/membership/schedule/occurrence, и пустые таблицы «на
будущее» не создаются),
**And** `WORKSPACE_LIFECYCLE` с `lifecycle` `DELETING`/`TOMBSTONED` добавляет workspace в набор «остановлен»:
pull его изменения в этом процессе не применяет, тикеты для его заметок не запрашиваются (S7); данные при этом
**не** чистятся (это `WORKSPACE_LIFECYCLE`, а не `ACCESS_REVOKED`),
**And** долговечный статус workspace не заводится: без таблицы `workspaces` он не переживает рестарт, и это
названо ограничением, а не замаскировано,
**And** **Given** неизвестный `kind`, **Then** типизированный `Unsupported`, страница **не** применяется,
курсор не двигается; `default`-ветки, которая молча пропускает изменение, нет,
**And** **Given** `ACCESS_REVOKED`, **Then** страница прерывается типизированным `AUTHORIZATION_BARRIER`, ни
одно изменение страницы не применяется, курсор не двигается; полная обработка — E6-S5, и до неё sync не
«проскакивает» барьер.

**AC7 — `authorizationGeneration`: переход атомарен.**
**Given** страница с `authorizationGeneration` **выше** локальной,
**When** она применяется,
**Then** страница применяется атомарно **старым** курсором, и в той же транзакции сохраняются новый курсор и
новая `authorization_generation`,
**And** следующая страница запрашивается уже новым курсором; старый курсор с новой generation не отправляется,
**And** **Given** страница с `authorizationGeneration` **ниже** локальной, **Then** она не применяется,
курсор и generation не меняются, sync возвращает типизированный `STALE_AUTHORIZATION_GENERATION`; сессия
перезапускается без курсора (initial sync),
**And** generation только растёт; запись меньшего значения невозможна (проверка в репозитории).

**AC8 — `400` и `INITIAL_SYNC_REQUIRED`.**
**Given** сервер ответил `400` (испорченный/просроченный курсор, `INITIAL_SYNC_REQUIRED`),
**When** отказ разобран,
**Then** возвращается типизированный `InitialSyncRequired`; `cursor` и `watermark` сбрасываются **одной**
транзакцией, `authorization_generation` не сбрасывается в 0 (она принадлежит пользователю, а не курсору),
**And** отвергнутая страница не применена; следующий проход — initial snapshot без курсора,
**And** `400` не ретраится тем же запросом: повтор — только новый проход (S7),
**And** прочие отказы pull: сеть/429/503 — повтор с jitter и `Retry-After` (политика HTTP-клиента), `401` —
single-flight refresh и одна переигровка, прочие 4xx — терминальны.

**AC9 — Conformance и границы.**
**Given** полный прогон,
**When** гоняют гейты,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** фикстуры контракта `noteLifecycle` и `sync` (часть pull) исполняются,
**And** `contracts/`, `ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts`, `src/protocol/`,
`package.json` — без diff; новых зависимостей нет,
**And** `sync_state` пишется только с `user_id` текущей сессии (AD-37); движок не импортирует
`shared/lib/session` (порты),
**And** в логах — число изменений, видов, страниц, `hasMore`, `snapshot`, коды; ни `raw_json`, ни текста
заметки (AD-39).

## Файлы/пути

- `src/shared/api/endpoints.ts` — `syncPaths.pull = '/sync/pull'`, сборка query `cursor`/`limit`.
- `src/shared/api/types.ts` — `SyncPullPage`, `SyncChange`, `SyncChangeKind` поверх `components['schemas']`.
- `src/shared/api/client.ts` — `pullSyncChanges({ cursor, limit, signal })`, валидация страницы.
- `src/shared/lib/sync/state.ts` — `readSyncState(userId)`, `writeSyncStateInTransaction(...)`,
  `resetCursorInTransaction(...)`; `sync_state` только по `user_id`.
- `src/shared/lib/sync/changes.ts` — `classifyChange`, `applyNoteUpsert`, `applyTombstone`,
  `applyPageInTransaction`; `Unsupported`/`AUTHORIZATION_BARRIER`.
- `src/shared/lib/sync/pull.ts` — `pullPages(ports)`: цикл до `hasMore:false`, проверка watermark,
  `InitialSyncRequired`, `STALE_AUTHORIZATION_GENERATION`.
- `src/shared/lib/storage/repositories/notesRepository.ts` — `applyTombstone`/`mergeTombstone` (без новых колонок).
- `src/shared/lib/sync/__tests__/pull.test.ts`, `changes.test.ts`, `state.test.ts`,
  `watermark.test.ts`.
- `src/test/contract/fixtures.test.ts` — фикстуры `noteLifecycle`, `sync`.

**Где именно сегодняшнее поведение отсутствует (проверено по коду):**

- `src/shared/lib/sync/projection.ts` — выгружает **весь** список `/workspaces/{id}/notes` страницами по 100;
  курсора change feed, watermark и `authorizationGeneration` нет.
- `src/shared/lib/storage/migrations/0001_init.ts:34–39` — `sync_state` существует (`user_id`, `cursor`,
  `watermark`, `authorization_generation`), но ни один модуль его не читает и не пишет.
- `src/shared/api/client.ts` — метода `pullSyncChanges` нет.
- `src/shared/lib/storage/repositories/notesRepository.ts` — `upsertMany` всегда пишет строку; tombstone-пути
  нет.
- `src/shared/api/client.ts:834–849` — `listNotes` — другой транспорт (метаданные workspace), его нельзя
  использовать как change feed.

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/shared/lib/sync/__tests__/pull.test.ts
npx vitest run src/shared/lib/sync/__tests__/changes.test.ts
npx vitest run src/shared/lib/sync/__tests__/state.test.ts
npx vitest run src/test/contract
npx vitest run
npm run ci
```

Одна транзакция и отсутствие второго курсора:

```text
Select-String -Path src\shared\lib\sync\pull.ts,src\shared\lib\sync\changes.ts -Pattern 'withExclusiveTransaction|nextCursor|watermark'
Select-String -Path src\shared\lib\sync\*.ts -Pattern 'default:'
```

Вторая команда не должна находить `default`-ветку, молча пропускающую неизвестный `kind`.

Диф границ:

```text
git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
```

## Вне объёма

Полная обработка `ACCESS_REVOKED` и purge (S5) — здесь только типизированная остановка без проскакивания.
Конфликты metadata и резолюция (S6). Оркестратор и порядок шагов (S7). Экранные состояния (S8). Таблицы
`workspaces`/`members`/`schedules`/`occurrences` и потребление их изменений. Расписания и occurrence — только
классификация. Новые колонки и миграции — их нет. Правки `contracts/`, spine, `transport.ts`, `package.json`.
Логирование `raw_json` и контента.

## Ссылки на AD

- AD-7 — change feed: атомарная страница pull с курсором, барьер generation, client не парсит курсор.
- AD-25 — страница и курсор одной транзакцией; частично применённой страницы нет.
- AD-30 — pull до `hasMore:false`; повторный `changeId` игнорируется; ответ, требующий initial sync,
  перезапускает конвейер.
- AD-32 — страница с `authorizationGeneration` выше локальной применяется атомарно старым курсором, затем
  курсор переходит в новую generation; `INITIAL_SYNC_REQUIRED` — полный снапшот после purge manifest.
- AD-38 — неизвестный `kind`/код — `Unsupported`, не маппинг; неизвестные поля — в `raw_json`.

## Задачи (чеклист)

- [ ] `syncPaths.pull` и `pullSyncChanges`; валидация страницы и `limit = 200`.
- [ ] `sync_state` читается/пишется только по `user_id`; курсор не парсится.
- [ ] Initial snapshot: watermark, проверка неизменности, отказ от продолжения при смене.
- [ ] Одна транзакция: изменения + курсор + watermark + generation; тест с инъекцией ошибки.
- [ ] `NOTE_UPSERT` с version-guard, `title` не трогается, `raw_json` целиком.
- [ ] `TOMBSTONE`: lifecycle, `deletedAt`, `purgeAfter` в `raw_json`; идемпотентность.
- [ ] Дедупликация `changeId` в странице; повтор страницы — no-op.
- [ ] `WORKSPACE_LIFECYCLE` — остановка, без чистки; неизвестный `kind` — `Unsupported`, страница не применена.
- [ ] `ACCESS_REVOKED` — типизированная остановка, курсор не двигается (полный purge — S5).
- [ ] `authorizationGeneration`: атомарный переход, отказ на меньшей; `400` → сброс курсора, `InitialSyncRequired`.
- [ ] Фикстуры `noteLifecycle`/`sync`; гейты 0; границы без diff. Коммит `feat(E6-S4): …` делает разработчик.

## Отчёт по сборке
