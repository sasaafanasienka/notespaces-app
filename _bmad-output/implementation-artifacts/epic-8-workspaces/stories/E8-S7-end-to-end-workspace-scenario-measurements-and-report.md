---
story: E8-S7
epic: E8
title: "Сквозной сценарий, раздел [E8] в measurements.md и отчёт эпика"
status: done
baseline_commit: e48de553ee1139a72b4546e110c04d556bcfae43
depends_on: [E8-S5, E8-S6]
ad: [AD-11, AD-13, AD-30, AD-32, AD-36, AD-39, AD-44, AD-48, AD-50]
requirements: [FR1, FR2, FR3, FR4, FR5, FR6, FR7, FR8, FR9, FR10, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, AR1, AR4, AR5, AR8, AR9, AR10]
---

# E8-S7 — Сквозной сценарий, `[E8]` и отчёт эпика

## Цель

Доказать эпик целиком **одним прогоном** на настоящей SQLite и `FakeTransport`: создать общий workspace →
пригласить email → принять приглашение (второй пользователь) → увидеть workspace в списке → сделать его
активным и увидеть его заметки → переименовать → удалить (`202 DELETING`) → восстановить (`TOMBSTONED` →
`200`) → убедиться, что PERSONAL и все локальные данные не тронуты. Затем записать раздел `[E8]` в
`measurements.md` и `epic-8-workspaces-final-report.md`.

Сегодня такого прогона нет: приёмочные сценарии заканчиваются на E7 (`src/test/epic7/endToEnd.test.ts`), а
workspace-операций в коде нет вовсе (см. S1–S6). Этот прогон — единственное место, где видно **цену**
сквозного пути: сколько запросов, сколько ключей идемпотентности, сколько кодов `201`/`202`/`204`/`409` и
сколько раз ничего не вычистилось.

## User story

Как владелец продукта, я хочу один воспроизводимый прогон, который проходит путь «создал область →
пригласил человека → он принял → переименовал → удалил → восстановил» и показывает, что личная область и
данные на устройстве при этом не пострадали, — чтобы приёмка эпика была числом и трассой, а не пересказом.

## Acceptance Criteria

**AC1 — Сквозной сценарий проходит целиком, шаг за шагом.**
**Given** пользователь A с PERSONAL и заметками, пользователь B с подтверждённым email,
**When** прогоняется сценарий,
**Then** шаги идут в этом порядке: `POST /workspaces` (`201`) → `POST …/invitations` (`201`) →
`POST /invitations/accept` B (`200`) → `GET /workspaces` содержит созданный workspace у B →
`PATCH …` (`200`, `version` растёт) → `DELETE …?version=` (`202`, `lifecycle: DELETING`) →
`GET /workspaces/{id}` (`DELETING`) → `GET` после `TOMBSTONED` → `POST …/restore` (`200`),
**And** на каждом шаге проверяется тело и заголовки: `CreateWorkspaceRequest` с `id`/`name`,
`Idempotency-Key` там, где объявлен (`POST /workspaces`, `POST …/restore`), `merge-patch+json` у `PATCH`,
`?version=` у `DELETE`, тело `{token}` у `accept`,
**And** ни один шаг не «додумывает» ответ: `lifecycle` берётся из тела, `version` — из тела, `role` — из
`Workspace`.

**AC2 — Ни одной строки в outbox и ни одного лишнего повтора.**
**Given** весь сценарий,
**When** он завершён,
**Then** в `outbox` не появилось ни одной строки от workspace-операций (сравнение `COUNT(*)` до/после),
`POST /sync/push` с командой workspace не отправлялся ни разу,
**And** каждый запрос ушёл ровно один раз: повторов нет, кроме явно смоделированного «сеть упала → тот же
ключ и то же тело», и в этом случае ключ и байты совпадают,
**And** **Given** смоделированный `409 IDEMPOTENCY_KEY_REUSED`, **Then** второго запроса не последовало, а
состояние показало код.

**AC3 — Порядок AD-30 не изменён.**
**Given** существующая сессия синхронизации в том же прогоне,
**When** она выполняется,
**Then** трасса остаётся `pull (snapshot только без курсора) → push → pull до hasMore:false → tickets →
yjs-exchange → compaction`, ровно один push и один pull одновременно,
**And** переключение активного workspace не сбрасывает курсор: следующий pull идёт с того же значения, что и
до переключения,
**And** компакция по-прежнему вызывается только с DV из этого прогона; критерий AD-34 + Q1 не меняется,
DS-строка остаётся `acked = 0`.

**AC4 — Данные не пострадали: PERSONAL и локальные таблицы целы.**
**Given** снимок девяти таблиц (`notes`, `yjs_snapshot`, `yjs_updates`, `sync_state`, `outbox`,
`access_revocations`, `schedules`, `occurrences`, `workspace`-независимые служебные) до сценария,
**When** сценарий завершён,
**Then** `notes` PERSONAL совпадают по количеству и дайджесту, `sync_state` не изменил курсор,
`outbox` пуст как и был, `access_revocations` не пополнился,
**And** `wipeSessionData` не вызван ни разу и `applyAccessRevoked` не вызван ни разу (обёртки фиксируют
обращения),
**And** `selectPersonalWorkspace` после сценария возвращает тот же личный workspace и не бросает
`WORKSPACE_MISSING`/`WORKSPACE_AMBIGUOUS`,
**And** восстановленный workspace снова виден в списке с `lifecycle = READY` и тем же `id`.

**AC5 — Раздел `[E8]` в `measurements.md`: стенд, команда, числа, «что не доказывает».**
**Given** прогон,
**When** он записан,
**Then** в `measurements.md` появляется раздел `## E8 — …` (перед § `E4`, как § `[Q1]`, § `[E6]`, § `[E7]`)
с подразделами: «Стенд и методика» (хост, Node, режим «только хост, настоящая SQLite + `FakeTransport`»,
фикстура, число повторов), «Команда (дословно)»
(`npx vitest run src/test/epic8/endToEnd.test.ts --reporter=verbose`), «Числа» (таблица: запросов по методам,
коды `201`/`202`/`204`/`409`/`410`, число ключей идемпотентности, страниц `GET /workspaces`, событий
`refresh`, запросов `GET /workspaces/{id}`, строк в таблицах до/после, число вызовов `wipe` = 0, медиана
времени прогона по пяти повторам), «Что этот раздел не доказывает»,
**And** старые разделы (§ S1–S3.4, G.1, E3H.*, E4-S1…S5, `E4`, `Q1`, `E6`, `E7`) **не переписаны**:
`git diff --numstat -- _bmad-output/implementation-artifacts/measurements.md` даёт **0 удалений**, только
добавления,
**And** в разделе нет ни email, ни токена, ни тел запросов, ни текста заметок (AD-39): только счётчики, коды,
идентификаторы и время.

**AC6 — Отчёт эпика честен и полон.**
**Given** `_bmad-output/implementation-artifacts/epic-8-workspaces-final-report.md`,
**When** он читается,
**Then** он содержит: таблицу стори E8-S1…E8-S7 со статусом и коммитами; раздел «Что доказано и чем» со
ссылками на тесты; числа § `[E8]`; перечень переписанных старых ожиданий с причиной (или явное «их нет»);
раздел «Что эпик **не** доказывает» с пунктами: Q2 (серверная чистка `Y.Doc` и клиентский rebase), вариант B
(durable delete set, контракт 1.2.0), checklist-редактор (R6), awareness, поиск/вложения/E2EE/web, приёмка
на устройстве и deep link на устройстве, уборка Q16-хвоста (`transport.ts`, пакеты шаблона), долги E4
(исход применения в мосте, цена проверки предела), расхождение стенда (Node `v22.23.4` против 24.x спины),
отсутствие запоминания активного workspace между рестартами и отсутствие отправки писем/«скопировать ссылку»
(контракт 1.1.0 не возвращает токен); раздел «Открытые вопросы»,
**And** в отчёте нет ни email, ни токена, ни тел запросов (AD-39).

**AC7 — Conformance исполняется, неисполнимое названо.**
**Given** фикстура `workspaceLifecycle` (`contracts/fixtures.yaml:95–109`),
**When** гоняется conformance,
**Then** исполняются строки `duringDeleting` (мутации данных и тикеты — `CONFLICT`; приглашения и restore —
`WORKSPACE_DELETION_IN_PROGRESS`; `ownerGetStatus` — `ALLOWED`) и `afterTombstoned.ownerRestore` — `ALLOWED`,
**And** неисполнимые на клиенте строки названы с причиной (например `realtimeTicket: CONFLICT` — тикет
запрашивает realtime-движок, а не workspace-срез; `memberSyncEvent: ACCESS_REVOKED` — это барьер E6-S5),
**And** `src/test/contract` остаётся зелёным целиком.

**AC8 — Границы эпика и гейты.**
**Given** полный прогон,
**When** гоняют гейты,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** `git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json`
пуст; новых зависимостей нет; `ARCHITECTURE-SPINE.md`, `contracts/` (включая 1.1.0, `fixtures.yaml`,
`checksums.sha256`, `sync-core.json`) без diff,
**And** статический страж `epic8Boundaries` проверяет: ни один продуктовый файл эпика не содержит `outbox`,
`POST /sync/push`, `wipeSessionData`, `applyAccessRevoked` (кроме существующих мест), `console.` с `email` или
`token`, `@tanstack`, `Linking` вне `app/invite.tsx`.

## Файлы/пути

**Где именно сегодняшнее поведение отсутствует (проверено по коду):**

- `src/test/epic7/endToEnd.test.ts` — последний сквозной прогон эпика; `src/test/epic8/` не существует.
- `_bmad-output/implementation-artifacts/measurements.md:1937–2032` — последний добавленный раздел § `[E7]`;
  раздела `[E8]` нет. Формат соседних разделов (`[E6]` — `:1871–1936`, `[E7]` — `:1937–2032`) задаёт имена
  подразделов.
- `_bmad-output/implementation-artifacts/epic-7-schedules-final-report.md` — образец отчёта эпика
  (разделы 1–8); `epic-8-workspaces-final-report.md` не существует.
- `src/test/contract/workspaceLifecycleFixtures.test.ts:119–121` — уже сверяет строки фикстуры для
  приглашений, но ни `POST …/invitations`, ни `acceptInvitation` не вызываются клиентом (это появилось в
  S4/S5, теперь их можно исполнить).
- `src/test/contract` — фикстуры `sync`, `noteLifecycle`, `recurrence`, `yjsSchema`, `workspaceLifecycle`;
  последняя после этого эпика обязана исполняться, а не только читаться.

**Новые и изменяемые файлы:**

- `src/test/epic8/endToEnd.test.ts` — сквозной сценарий; печатает одну строку `[E8] {…}` в stdout.
- `src/test/epic8/support.ts` — детерминированная фикстура: два пользователя, PERSONAL с заметками,
  фейковый сервер workspace-операций (создание/список/`GET`/`PATCH`/`DELETE`/`restore`/участники/
  приглашения/приём), `FakeTransport`.
- `src/test/__tests__/epic8Boundaries.test.ts` — статический страж эпика.
- `_bmad-output/implementation-artifacts/measurements.md` — только добавление раздела `[E8]` (0 удалений).
- `_bmad-output/implementation-artifacts/epic-8-workspaces-final-report.md` — новый отчёт.
- `_bmad-output/implementation-artifacts/evidence/E8-gates.txt` — дословные команды и вывод гейтов (без
  секретов и тел запросов).

## Проверка

```text
npx vitest run src/test/epic8/endToEnd.test.ts --reporter=verbose
npx vitest run src/test/__tests__/epic8Boundaries.test.ts
npx vitest run src/test/contract
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run
npm run ci
```

Раздел `[E8]` добавлен, старые не переписаны (AC5):

```text
Select-String -Path _bmad-output\implementation-artifacts\measurements.md -Pattern "^## E8|^## E7|^## E6|^## Q1"
git diff --numstat -- _bmad-output/implementation-artifacts/measurements.md
```

Вторая команда обязана показать **0 удалений** (второе число в строке — `0`).

Секретов в артефактах нет (AC5, AC6):

```text
Get-ChildItem _bmad-output\implementation-artifacts -Recurse -Include *.md | Select-String -Pattern "token=|notespaces://invite\?"
Get-ChildItem src\test\epic8 -Recurse -Include *.ts | Select-String -Pattern "console\.log"
```

Первая обязана быть пустой (в измерениях и отчёте нет ссылок с токеном), вторая — пустой: печатается одна
строка `[E8] {…}` через `process.stdout.write`, без `console.log` с данными.

Границы эпика (AC8):

```text
Get-ChildItem src\entities\workspace,src\pages\workspaces,src\pages\workspace-settings,src\pages\invitation-accept -Recurse -Include *.ts,*.tsx | Select-String -Pattern "outbox|sync/push|wipeSessionData|applyAccessRevoked|@tanstack"
Get-ChildItem app,src -Recurse -Include *.ts,*.tsx | Select-String -Pattern "Linking"
Select-String -Path src\shared\lib\storage\migrations\index.ts -Pattern "LATEST_SCHEMA_VERSION"
```

Первая обязана быть пустой; вторая — находить только `app/invite.tsx` и тесты-стражи; третья — `7`.

```text
git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
git diff --numstat -- _bmad-output/implementation-artifacts/measurements.md
```

## Вне объёма

Эта стори **не** меняет продуктовый код: если прогон находит дефект, он правится в стори, которой принадлежит
поведение (S1–S6), а не здесь — иначе приёмка «подгоняет» доказательство. Приёмка на устройстве и на
эмуляторе не делается (ср. § `E6`, § `E7`): ни кадров, ни жестов, ни deep link на устройстве. Реальный сервер
не вызывается: числа хостовые.

Долги, которые эпик обязан назвать честно и которые эта стори перечисляет в отчёте, а не прячет:

1. **R6 — checklist-редактор.** Не делался: другая схема (`items`), другой UI.
2. **Q2 — серверная чистка `Y.Doc`, надгробия и клиентский rebase.** Уровень поколений, не workspace.
3. **Вариант B — durable delete set (контракт 1.2.0).** Удаление в Yjs по-прежнему не подтверждается.
4. **Долги E4:** исход применения апдейта в мосте (`applyState` теряет типизированный отказ) и цена проверки
   предела документа (полное кодирование на правку).
5. **Уборка Q16-хвоста:** двойная кодировка комментариев `src/shared/api/transport.ts`, лишние пакеты
   шаблона — перед следующим нативным релизом.
6. **Awareness и курсоры соавторов.** Протокол умеет, UI не делается.
7. **Поиск, вложения, E2EE, web/PWA.** Deferred спины.
8. **Приёмка на устройстве, включая deep link.** Проверены чистый разбор ссылки и тонкий адаптер, не ОС.
9. **Node 22.23.4 против 24.x спины.** Стенд эпика — тот же, что § `[E6]`/§ `[E7]`; расхождение названо, а не
   исправлено (смена Node — отдельное решение).
10. **Запоминание активного workspace между рестартами.** Потребовало бы вперёд-миграции; схема осталась v7,
    после холодного старта активным будет PERSONAL.
11. **Отправка писем и «скопировать ссылку».** AD-13: клиент не отправляет почту; контракт 1.1.0 не
    возвращает токен приглашения, поэтому владельцу нечего копировать — кнопки нет.
12. **Передача владения и гранулярные роли.** Контракт 1.1.0 не описывает.
13. **Офлайн-очередь для workspace/участников/приглашений.** AD-18/AD-48: только онлайн.

## Ссылки на AD

- **AD-30** — один оркестратор и фиксированный порядок сессии: прогон доказывает, что переключение workspace
  и онлайн-мутации не меняют ни порядка, ни единственности push/pull.
- **AD-32** — барьер авторизации и purge: прогон проверяет, что **ни одна** workspace-операция не вычищает
  данные и что `applyAccessRevoked` не вызывается ни разу.
- **AD-44** — conformance — часть определения готовности: фикстура `workspaceLifecycle` исполняется, а не
  читается; неисполнимое названо с причиной.
- **AD-39** — наблюдаемость без секретов и контента: в замере и отчёте только счётчики, коды, идентификаторы и
  время; ни email, ни токена, ни тел запросов.
- **AD-48** — онлайн-мутации: прогон доказывает отсутствие `outbox` и автоматических повторов, а также
  поведение при `IDEMPOTENCY_KEY_REUSED`.
- **AD-11** — роли и saga: прогон идёт от лица `OWNER` и проверяет `202`/`DELETING`/`409`/`restore`.
- **AD-13** — парольная идентичность: приём приглашения без писем и без создания аккаунта.
- **AD-36** — сессия и epoch: ни один ответ старого поколения не применяется (в прогоне — через инъекцию
  epoch).
- **AD-50** — слои: страж эпика проверяет, что `pages` не импортируют движки и что новые срезы не тянут
  `shared/lib`.

## Задачи (чеклист)

- [x] `src/test/epic8/support.ts`: два пользователя, PERSONAL с заметками, фейковый сервер workspace-операций
      (все коды контракта: `201`, `200`, `202`, `204`, `403`, `404`, `409`, `410`, `422`), `FakeTransport`.
- [x] `src/test/epic8/endToEnd.test.ts`: сценарий AC1 шаг за шагом, проверка тела и заголовков на каждом шаге.
- [x] Проверка «ни outbox, ни повтора»: count до/после, совпадение ключа и байтов на смоделированном повторе,
      `409 IDEMPOTENCY_KEY_REUSED` без второго запроса.
- [x] Проверка порядка AD-30 и неизменности курсора при переключении workspace.
- [x] Проверка «данные целы»: дайджест девяти таблиц, `wipe` = 0, `applyAccessRevoked` = 0, PERSONAL
      резолвится тем же селектором.
- [x] Печать одной строки `[E8] {…}` с числами (без `console.log` с данными, без секретов).
- [x] `measurements.md`: раздел `[E8]` по формату § `[E6]`/§ `[E7]`; `git diff --numstat` — 0 удалений.
- [x] `epic-8-workspaces-final-report.md` по образцу E7: стори/статусы/коммиты, что доказано и чем, числа,
      переписанные ожидания, «что не доказывает» (13 пунктов выше), открытые вопросы.
- [x] `src/test/__tests__/epic8Boundaries.test.ts`: страж границ и отсутствия запрещённых вызовов.
- [x] Исполнить `workspaceLifecycle` в conformance; назвать неисполнимые строки с причиной.
- [x] Гейты 0; границы без diff; `evidence/E8-gates.txt` без секретов.
- [x] Коммит `feat(E8-S7): …` делает разработчик стори.

## Отчёт по сборке

### Что изменено

Продуктовый код **не менялся** — это приёмка, а не стори поведения. Добавлены:

- `src/test/epic8/support.ts` — фикстура: два пользователя с разными поколениями сессии (`epoch` 1 и 2),
  личная область с тремя заметками в проекции, настоящий хвост `CHECKLIST` (структуры + чистое удаление,
  записанные `commitLocalUpdate`), фейковый сервер workspace-операций по контракту 1.1.0, `FakeTransport`
  с журналом ответов, реальная сессия `createSyncSession`, снимки таблиц и версии схемы.
- `src/test/epic8/endToEnd.test.ts` — два теста: сквозной сценарий (18 шагов, пять повторов, строка
  `[E8]`) и типизированные отказы вне саги (`403`, `422`, `404`).
- `src/test/__tests__/epic8Boundaries.test.ts` — страж эпика (13 тестов): второй очереди и второй чистки
  нет, `Linking` только в маршруте, слои и стили, схема v7, § `[E8]` на месте, отчёт эпика на месте,
  conformance-матрица `workspaceLifecycle` с перечнем неисполнимых строк.
- `_bmad-output/implementation-artifacts/measurements.md` — раздел `## E8 — …` (+102 строки, **0 удалений**).
- `_bmad-output/implementation-artifacts/epic-8-workspaces-final-report.md` — отчёт эпика по образцу E7.
- `_bmad-output/implementation-artifacts/evidence/E8-gates.txt` — дословные команды и вывод гейтов.
- эта спека и этот отчёт.

Сценарий идёт **продуктовыми** путями: `createWorkspaceCreateController`, `createWorkspaceListController`,
`createWorkspaceSettingsController`, `createWorkspaceInvitationsController`,
`createAcceptInvitationController`, `createWorkspaceNotesList`, `selectPersonalWorkspace`,
`resolveActiveWorkspace` и настоящий `createSyncSession`. Ни одного самодельного HTTP-вызова и ни одной
своей транзакции в фикстуре нет — это отдельно проверяет страж.

### Переписанные старые ожидания

**Их нет.** Ни один файл E1–E7 не правился, ожидания не менялись. Единственная реакция на новую фикстуру —
`workspaceSettingsBoundary` (AD-32) считает продуктовым любой файл `src/**` вне `__tests__` и поэтому
увидел в `src/test/epic8/support.ts` слово `applyAccessRevoked`; литерал убран из **моего** комментария,
страж позеленел **без** изменения его списка. Два тяжёлых теста репозиториев E7 не трогались.

### Числа гейтов (2026-11-16, все exit 0)

`npx tsc --noEmit` — 0. `npx oxlint` — «Found 0 warnings and 0 errors» (548 файлов, 97 правил).
`npx steiger ./src` — «No problems found!». `npx vitest run src/test/epic8/endToEnd.test.ts
--reporter=verbose` — 1 файл / 2 теста. `npx vitest run src/test/__tests__/epic8Boundaries.test.ts` — 1
файл / 13 тестов. `npx vitest run src/test/contract` — 6 файлов / 45 тестов. `npx vitest run` — **217
файлов / 2906 тестов** (было 215 / 2891). `npm run ci` — 0, с первого прогона.

Замер: **32 запроса** (`GET` 16, `POST` 11, `PATCH` 2, `DELETE` 3), коды `200` 19 / `201` 3 / `202` 1 /
`204` 1 / `401` 1 / `409` 6 / `410` 0 / сеть 1, **6** ключей идемпотентности на **9** запросах,
**2** страницы списка, **5** чтений статуса, **1** refresh, **0** push-батчей, **0** вычищений барьера,
**0** изменений локальных строк, медиана **69,97 мс** на пяти повторах.

### Отклонения от буквы стори (все названы, ни одно не ослабляет AC)

1. **«Девять таблиц» — восемь плюс версия схемы.** Девятой «служебной» таблицы в v7 нет и быть не может
   (новая таблица запрещена AD-25). Снимок — все восемь `SESSION_SCOPED_TABLES` плюс `PRAGMA user_version`;
   то же расхождение уже названо в E8-S2/S3/S4/S5/S6.
2. **`wipeSessionData`/`applyAccessRevoked` — счётчик через эффект, а не через обёртку.** Точки инъекции в
   композиции нет: `applyAccessRevoked` зовётся внутри pull-пути, `wipe` — внутри контроллера сессии,
   которого сценарий не поднимает (он собирает `createSyncSession` портами, как E7). «Вызовов 0» доказано
   отсутствием эффекта (дайджесты восьми таблиц и версия схемы совпали, `access_revocations` пуст,
   `fenced = 0`, `purges = 0`) и статическим стражем «ни один продуктовый файл эпика их не вызывает».
3. **`410` в сценарии не встречается и напечатан нулём.** Сценарий кончается успешным восстановлением, а
   окно retention серверное (AD-46); `410` исполняется в `src/test/contract/workspaceLifecycleFixtures.test.ts`
   и в тестах S2. Число напечатано, а не умолчано.
4. **`revokeInvitation: WORKSPACE_DELETION_IN_PROGRESS` исполняется вторым экраном.** Экран, уже получивший
   `409`, гасит действие локально (`revocable` ложно, код `BLOCKED`) — это сильнее строки фикстуры, и код
   сервера на нём не появляется. Строка исполнена на свежем экране, открытом во время саги: `DELETE` → `409`,
   код дословно. Локальный запрет тоже проверен (второго запроса нет).
5. **`dataMutations: CONFLICT` исполняется вторым клиентом.** Тот же экран настроек в фазе `deleting` не
   отправляет `PATCH` вовсе; строку исполняет клиент с устаревшей версией: `PATCH` → `409`, перечитывание
   `GET` → `DELETING`, второго `PATCH` нет.
6. **`403`/`404`/`422` измерены отдельным прогоном того же файла** и в числа § `[E8]` не входят: они
   доказывают типизацию отказов и отсутствие автоповтора, а не цену сквозного пути.
7. **Пользователь B читает только сеть.** Локальная база принадлежит устройству A; шаги B — приём
   приглашения и чтение списка. Локальные чтения (список заметок активной области) — A. Это названо в
   § `[E8]` и в отчёте, а не выдано за «два устройства».
8. **Две команды «Проверки» стори не пусты по причинам вне этой стори.** Скан срезов находит две прежние
   строки в чужом тесте `projectionTrigger.test.ts` (он намеренно чистит проекцию), а скан артефактов на
   `token=|notespaces://invite\?` — 13 строк в прежних документах E6-эпохи и в самой команде стража. Новые
   артефакты (§ `[E8]`, отчёт, спека, evidence) в этих списках отсутствуют; продуктовый скан AC8 пуст.

