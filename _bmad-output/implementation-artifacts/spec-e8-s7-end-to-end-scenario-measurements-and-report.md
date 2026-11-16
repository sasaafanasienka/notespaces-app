---
title: 'E8-S7 — сквозной сценарий workspace, § [E8] и отчёт эпика'
type: 'feature'
created: '2026-11-16'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: '67decf1cab001a41049e733b8b9fb33ec00423e4'
context:
  - '{project-root}/_bmad-output/implementation-artifacts/epic-8-context.md'
  - '{project-root}/_bmad-output/planning-artifacts/epic-8-workspaces/epics.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** эпик E8 закрыт по стори, но ни один прогон не проходит путь «создал область → пригласил →
принял → переименовал → удалил → восстановил» целиком. Нет ни одного числа, которое показало бы цену
этого пути (запросы, ключи идемпотентности, коды `201`/`202`/`204`/`409`/`410`), и не доказано, что
личная область и локальные данные при этом не пострадали. `src/test/epic8/` не существует,
`epic-8-workspaces-final-report.md` не существует, раздела `[E8]` в `measurements.md` нет.

**Approach:** один прогон на настоящей SQLite и `FakeTransport`, который идёт теми же движками, что и
приложение (контроллеры срезов `entities/workspace` + клиент `shared/api` + `createSyncSession`), плюс
три артефакта приёмки: раздел `## E8 — …` в `measurements.md` (только добавление, 0 удалений),
`epic-8-workspaces-final-report.md` по образцу E7 и статический страж `epic8Boundaries`.

## Boundaries & Constraints

**Always:** контракт 1.1.0 и спина — источник истины и без diff (`contracts/`, `ARCHITECTURE-SPINE.md`,
`src/shared/api/transport.ts`, `src/protocol/`, `package.json`); workspace-операции идут прямым REST,
`Idempotency-Key` только там, где объявлен (`POST /workspaces`, `POST …/restore`, `POST …/invitations`),
повтор — тот же ключ и то же тело, автоматического повтора нет; `IDEMPOTENCY_KEY_REUSED` показывается,
а не обходится; схема остаётся v7, `SESSION_SCOPED_TABLES` не меняется, ни одна E8-операция не пишет и
не чистит локальные строки (барьер AD-32 — единственный путь чистки); `wipeSessionData` и
`applyAccessRevoked` не вызываются ни разу; `selectPersonalWorkspace` и его коды (`WORKSPACE_MISSING`,
`WORKSPACE_AMBIGUOUS`) не меняются; PERSONAL не получает ни одного действия (AD-10); переключение
активного workspace — фильтр чтения, курсор и очередь не сбрасываются; порядок AD-30 и критерий
компакции AD-34 + Q1 не трогаются (DS-строка остаётся `acked = 0`); неизвестный `code`/enum —
`Unsupported` (AD-38), не маппинг; в артефактах и evidence только коды, счётчики, идентификаторы и
время (AD-39): ни email, ни токена, ни тел запросов, ни текста заметок; `measurements.md` — только
добавление раздела, `git diff --numstat` даёт 0 удалений; ровно один коммит `feat(E8-S7): …`.

**Never:** не менять продуктовый код ради прохождения приёмки (дефект правится в стори, которой он
принадлежит, а не в приёмке); не реализовывать ничего из «Вне объёма» стори (R6, Q2, вариант B, долги
E4, Q16-хвост, awareness, поиск/вложения/E2EE/web, отправка писем и «скопировать ссылку», передача
владения, офлайн-очередь, приёмка на устройстве); не добавлять зависимостей; не поднимать сеть,
WebSocket и WebView; не переписывать тесты E1–E7; не трогать стабилизированные тяжёлые тесты
репозиториев E7; не пушить, не `--no-verify`, не менять `git config`.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| CREATE | имя 1…120, ULID клиента, ключ намерения | `POST /workspaces` → `201`, тело `{id,name}`, `Idempotency-Key` в заголовке, `applied: true` | `409 IDEMPOTENCY_KEY_REUSED` — код показан в `errorCode`, второго запроса нет |
| CREATE-RETRY | сеть упала на первом `POST /workspaces` | `NETWORK`, `repeatable: true`; повтор — тот же ключ и то же тело, `201` | авто-повтора нет: ровно два запроса, тела и ключ совпадают |
| INVITE | `{email}` + ключ намерения, роль `OWNER` | `POST …/invitations` → `201` `Invitation` без поля `token` | `409 WORKSPACE_DELETION_IN_PROGRESS` во время саги — код дословно |
| REFRESH | `401` на `POST …/invitations` | один `refreshAccess()`, одна переигровка с тем же ключом и телом, `201` | второй `401` терминален |
| ACCEPT | `{token}` 32…512, пользователь B | `POST /invitations/accept` → `200` `Workspace`; токен только в теле | `410 GONE`/`403 FORBIDDEN` — коды, без маппинга |
| RENAME | `PATCH` с `{name, version}` и `merge-patch+json` | `200`, `version` растёт, имя из ответа | `409 CONFLICT` — показать и перечитать, не повторять |
| DELETE | `DELETE ?version=` | `202`, `lifecycle: DELETING` из тела | `409 WORKSPACE_DELETION_IN_PROGRESS` — сага, отмены нет |
| RESTORE | `POST …/restore {version}` + `Idempotency-Key` | `200`, `lifecycle: READY`, тот же `id` | во время саги — `409`; после `TOMBSTONED` — `ALLOWED` |
| REVOKE | `DELETE …/invitations/{id}` без тела и ключа | `204`, список перечитывается запросом | `404` — сначала перечитать список, потом отказать |
| PERSONAL | после сценария | `selectPersonalWorkspace` возвращает ту же личную область, `notes`/дайджест те же | `WORKSPACE_MISSING`/`WORKSPACE_AMBIGUOUS` не бросаются |

</frozen-after-approval>

## Code Map

**Где сегодняшнее поведение отсутствует (проверено):**

- `src/test/epic7/endToEnd.test.ts`, `src/test/epic7/support.ts` — образец прогона и фикстуры: те же
  `FakeTransport`, `openTestDatabase`, `SYNC_SESSION_PHASES`, медиана по пяти повторам, строка `[E7]`
  через `process.stdout.write`. `src/test/epic8/` не существует.
- `_bmad-output/implementation-artifacts/measurements.md:1937–2032` — § `[E7]`, последний добавленный
  раздел; `## E4 —` начинается на `:2034`. Новый § `[E8]` встаёт между ними.
- `_bmad-output/implementation-artifacts/epic-7-schedules-final-report.md` — образец отчёта (разделы 1–8).
- `src/test/__tests__/epic7Boundaries.test.ts` — образец стража (`walk`/`importsOf`/`productionSources`,
  проверка § в `measurements.md`).

**Что переиспользуется как есть (не менять):**

- `src/entities/workspace/model/workspaceApi.ts:119–252` — `createWorkspaceApiClient` и пять групп
  операций: `createWorkspaceOperations`, `createWorkspaceLifecycleOperations`,
  `createWorkspaceMemberOperations`, `createWorkspaceInvitationOperations`,
  `createInvitationAcceptOperations`. Клиент собирается с `getEpoch` (AD-36).
- `src/entities/workspace/model/useCreateWorkspace.ts:256–416` — `createWorkspaceCreateController`
  (намерение, тот же ключ на повтор, `describeCreateFailure` → `errorCode`/`repeatable`).
- `src/entities/workspace/model/useWorkspaceList.ts:56–148` — `createWorkspaceListController` (проход
  целиком, `applied: false` отбрасывается).
- `src/entities/workspace/model/useWorkspaceSettings.ts:111–433` — `createWorkspaceSettingsController`:
  `open`/`rename`/`remove`/`restore`, решения — `buildWorkspaceSettingsState`; локальные запреты через
  `view.actions`, `afterConflict` перечитывает `GET`.
- `src/entities/workspace/model/useWorkspaceInvitations.ts:104–430` — `createWorkspaceInvitationsController`
  (`setEmail`/`submit`/`revoke`, успех перечитывает список запросом).
- `src/entities/workspace/model/useAcceptInvitation.ts:79–215` — `createAcceptInvitationController`
  (`setToken`/`submit(true)`, токен стирается после ответа).
- `src/entities/workspace/model/workspaceSettingsState.ts:455–479`,
  `workspaceListState.ts:204–284`, `invitationAcceptState.ts:312+` — чистые сборки состояний.
- `src/entities/workspace/model/activeWorkspaceResolve.ts:94–254` — `resolveActiveWorkspace`,
  `workspaceCandidates`, `personalWorkspaceCandidateId`, `knownWorkspaceCandidates`;
  `activeWorkspaceSelection.ts` — `selectWorkspace`/`getWorkspaceSelection`/`resetWorkspaceSelection`.
- `src/entities/note/model/notesListState.ts:454+` — `createWorkspaceNotesList(workspaceId, 'list', …)`:
  чтение SQLite по `workspace_id` (фильтр E8-S6).
- `src/shared/lib/sync/projection.ts:227–248` — `selectPersonalWorkspace`; `PROJECTION_MAX_PAGES` — предел
  прохода для `listAllWorkspaces`.
- `src/shared/lib/sync/session.ts`, `push.ts`, `pull.ts` — `createSyncSession`/`createPushRunner`/
  `createPullRunner`, `SYNC_SESSION_PHASES`, `SyncRunResult` (счётчики `snapshotPages`, `pushBatches`,
  `pullPages`, `tickets`, `compactions`, `duplicateResults`, `fenced`).
- `src/shared/lib/content` — `commitLocalUpdate`, `compactWithDurableStateVector`, `openNoteDocument`,
  `readChecklistItems`, `DOCUMENT_SCHEMA_VERSION`, `isWorkspaceFenced`, `resetFenceForTests`.
- `src/shared/api/__tests__/fakeTransport.ts` — `FakeTransport`, `FakeStep`.
- `src/shared/lib/sync/__tests__/pullSupport.ts` — `pullPage`/`pullResponse`/`workspaceUpsertChange`/
  `noteUpsertChange`/`workspaceLifecycleChange`/`tableCount`/`readNoteRow`; `pushSupport.ts` —
  `appliedResult`/`pushResponse`; `barrierSupport.ts` — `seedNoteRow`/`seedSnapshot`/`seedUpdate`/
  `seedCommand`/`seedScheduleRow`/`seedOccurrenceRow`; `outbox/__tests__/support.ts` — `commandIds()`.
- `src/test/database.ts` — `openTestDatabase()`; `src/test/setup.ts` — `fetch`/`WebSocket` бросают.
- `src/shared/lib/session/wipe.ts:41` — `SESSION_SCOPED_TABLES` (восемь таблиц), `wipeSessionData`;
  `src/shared/lib/storage/migrations/index.ts` — `LATEST_SCHEMA_VERSION = 7`.

**Создаётся:**

- `src/test/epic8/support.ts` — фикстура: два пользователя с разными epoch, PERSONAL с заметками,
  фейковый сервер workspace-операций (все коды контракта), `FakeTransport`, реальная сессия AD-30,
  снимки дайджестов, счётчики запросов/кодов/ключей.
- `src/test/epic8/endToEnd.test.ts` — сценарий AC1–AC4, одна строка `[E8] {…}`.
- `src/test/__tests__/epic8Boundaries.test.ts` — страж AC8 + транскрипция `workspaceLifecycle` (AC7).

## Tasks & Acceptance

**Execution:**
- [x] `src/test/epic8/support.ts` — фикстура: `authFor(user)` с собственным `epoch` (A = 1, B = 2),
      `refreshCounter`, фейковый сервер (`201`/`200`/`202`/`204`/`403`/`404`/`409`/`410`/`422`), реальная
      сессия AD-30 с портами тикетов/обмена/компакции, снимок `SESSION_SCOPED_TABLES` + `PRAGMA
      user_version`, счётчики запросов по методу/коду/URL и ключей идемпотентности (AD-39).
- [x] `src/test/epic8/endToEnd.test.ts` — шаги AC1 по порядку с проверкой тела и заголовков; этап
      синхронизации до и после; `duringDeleting`/`afterTombstoned` из фикстуры (AC7); пять повторов,
      медиана, строка `[E8]`.
- [x] `src/test/__tests__/epic8Boundaries.test.ts` — страж: нет `outbox`/`POST /sync/push`/
      `wipeSessionData`/`applyAccessRevoked`/`@tanstack`/`console.` с `email`/`token` в продуктовых
      файлах эпика; `Linking` только в `app/invite.tsx`; `pages` без `shared/lib`; схема v7; § `[E8]`
      стоит между § `[E7]` и § `[E4]`; транскрипция `workspaceLifecycle` и перечень неисполнимых строк.
- [x] `_bmad-output/implementation-artifacts/measurements.md` — раздел `## E8 — …` по формату § `[E7]`
      (стенд, дословная команда, числа, «что не доказывает»); только добавление.
- [x] `_bmad-output/implementation-artifacts/epic-8-workspaces-final-report.md` — отчёт по образцу E7.
- [x] `_bmad-output/implementation-artifacts/evidence/E8-gates.txt` — дословные команды и вывод гейтов,
      без секретов и тел запросов.

**Acceptance Criteria:**
- Given пользователь A с PERSONAL и заметками и пользователь B с подтверждённым email, when прогоняется
  сценарий, then шаги идут в порядке `POST /workspaces (201)` → `POST …/invitations (201)` →
  `POST /invitations/accept (200)` → `GET /workspaces` содержит область у B → `PATCH (200, version+)` →
  `DELETE ?version= (202, DELETING)` → `GET (DELETING)` → `GET (TOMBSTONED)` → `POST …/restore (200)`, и
  на каждом шаге проверены тело и заголовки (`Idempotency-Key` только где объявлен,
  `merge-patch+json` у `PATCH`, `?version=` у `DELETE`, `{token}` у `accept`).
- Given весь сценарий, when он завершён, then `outbox` пуст как и был, `POST /sync/push` с командой
  workspace не отправлялся ни разу, каждый запрос ушёл ровно один раз, кроме смоделированных «сеть упала
  → тот же ключ и тело» и `401 → один refresh и одна переигровка»; given `409 IDEMPOTENCY_KEY_REUSED`,
  then второго запроса нет, а состояние показало код.
- Given сессия синхронизации в том же прогоне, when она выполняется, then трасса `pull (snapshot только
  без курсора) → push → pull до hasMore:false → tickets → yjs-exchange → compaction`, ровно один push и
  один pull одновременно; переключение активного workspace не сбрасывает курсор (следующий pull идёт с
  тем же значением); компакция — только по DV этого прогона, DS-строка `acked = 0`.
- Given снимок таблиц до сценария области, when сценарий завершён, then `COUNT(*)` и дайджест всех
  `SESSION_SCOPED_TABLES` совпадают, `notes` PERSONAL те же по количеству и дайджесту, `sync_state` не
  изменил курсор, `access_revocations` пуст, `wipeSessionData`/`applyAccessRevoked` не вызваны,
  `selectPersonalWorkspace` возвращает ту же личную область и не бросает `WORKSPACE_MISSING`/
  `WORKSPACE_AMBIGUOUS`, восстановленная область снова `READY` с тем же `id`.
- Given прогон, when он записан, then в `measurements.md` есть `## E8 — …` с подразделами «Стенд и
  методика», «Команда (дословно)», «Числа», «Что этот раздел не доказывает», старые разделы не
  переписаны (`git diff --numstat` — 0 удалений), в разделе нет ни email, ни токена, ни тел.
- Given отчёт эпика, when он читается, then в нём таблица стори E8-S1…S7 со статусом и коммитами, «что
  доказано и чем» со ссылками на тесты, числа § `[E8]`, переписанные ожидания с причиной (или «их нет»),
  «что эпик не доказывает» (13 пунктов стори), открытые вопросы, и нет email/токена/тел.
- Given фикстура `workspaceLifecycle`, when гоняется conformance, then исполнены `duringDeleting`
  (мутации и тикеты — `CONFLICT`; приглашения и restore — `WORKSPACE_DELETION_IN_PROGRESS`;
  `ownerGetStatus` — `ALLOWED`) и `afterTombstoned.ownerRestore` — `ALLOWED`, неисполнимые строки названы
  с причиной, `src/test/contract` зелёный целиком.
- Given полный прогон, when гоняют гейты, then `tsc`/`oxlint`/`steiger`/`vitest run`/`npm run ci` — 0;
  `git diff --stat` по границам пуст; новых зависимостей нет.

## Implementation Notes

Решения, принятые на планировании (все проверяемы по репозиторию, ни одно не меняет объявленный
результат):

1. **Две фазы и два снимка — не придирка.** Сценарий содержит настоящую сессию синхронизации, которая
   законно двигает курсор и делает компакцию. Поэтому снимок для AC4 берётся **после** сессионного этапа
   (S1) и сравнивается с состоянием **после** workspace-этапа (S2). Иначе AC3 («компакция по DV этого
   прогона») и AC4 («курсор не изменился») противоречили бы друг другу; в FAQ § `[E8]` это названо.
2. **«Девять таблиц» — снова восемь плюс версия схемы.** Схема v7 создаёт восемь таблиц, и
   `SESSION_SCOPED_TABLES` перечисляет ровно их; девятая «workspace-независимая служебная» таблица была бы
   новой таблицей, что запрещено инвариантом эпика. Снимок — восемь таблиц плюс `PRAGMA user_version`
   (девятая проверка), число названо, а не подогнано. То же расхождение уже названо в E8-S2/S3/S4/S5/S6.
3. **Счётчики `wipeSessionData`/`applyAccessRevoked` — через эффект, а не через обёртку.** Точки
   инъекции в композиции нет: барьер вызывает `applyAccessRevoked` внутри pull-пути, а `wipe` — внутри
   контроллера сессии, который сценарий не поднимает (он собирает `createSyncSession` портами, как E7).
   Поэтому AC4 доказывается тем, что у этих функций нет эффекта (дайджесты восьми таблиц совпадают,
   `access_revocations` пуст, `fenced = 0`), и статическим стражем «ни один продуктовый файл эпика не
   вызывает и не импортирует их». Это отклонение от буквы AC4 названо в отчёте стори.
4. **Коды `204` и `410`.** `204` получается честным путём: второй приглашённый остаётся `PENDING`, и
   владелец отзывает его после восстановления — `DELETE …/invitations/{id}` → `204`. `410` в этом
   сценарии не встречается (окно retention серверное, сценарий кончается успешным `restore`) и
   печатается числом **0** с причиной; исполняется `410` в `src/test/contract/workspaceLifecycleFixtures.test.ts`.
5. **Пользователь B — свой объект `auth` с `epoch = 2`,** а не второй HTTP-мок: клиент собирается на
   пользователя, поэтому «список у B» идёт тем же кодом, а ответы чужого поколения отбрасываются (AD-36).
   Приём приглашения и список — шаги B; активацию области и чтение её заметок делает A на своём устройстве
   (локальная база принадлежит ему). Заметка общей области приходит `NOTE_UPSERT` из pull — иначе «увидеть
   его заметки» доказывало бы пустой экран.
6. **`401` моделируется на `POST …/invitations`,** а не на `GET`: политика повторов разрешает повтор
   только `GET`, поэтому на мутации видно ровно «один refresh + одна переигровка с тем же ключом и телом»
   (AD-36, AD-48).
7. **Медиана по пяти повторам и печать одной строки** — те же приёмы, что § `[E6]`/§ `[E7]`:
   `process.stdout.write` и запрещённые подстроки проверяются утверждением, а не глазами (AD-39).

### Что выяснилось при реализации

8. **Второй экран нужен для двух строк фикстуры.** Экран, уже получивший `409
   WORKSPACE_DELETION_IN_PROGRESS`, гасит действия локально (`revocable` ложно, `canRestore` ложно), поэтому
   строки `revokeInvitation` и `ownerRestore` во время саги исполняются либо свежим экраном (он ещё не знает
   про сагу), либо клиентом. Так и сделано: `revokeInvitation` — второй экран, `ownerRestore` — клиент с
   классификацией через `describeWorkspaceSettingsFailure`. Локальный запрет тоже проверен: второго запроса
   нет, код `BLOCKED`.
9. **`dataMutations: CONFLICT` требует устаревшей версии.** Экран в фазе `deleting` не отправляет `PATCH`,
   поэтому строка исполняется вторым клиентом с `READY` v2: `PATCH` → `409`, `afterConflict` перечитывает
   `GET` → `DELETING`, второго `PATCH` нет.
10. **«Каждый запрос ровно один раз» по сумме счётчиков не доказывается.** Добавлен буквальный аудит троек
    (метод, URL, тело) для всех мутаций: повторяются ровно три объявленных случая — создание области (обрыв
    сети), приглашение (`401`) и отзыв того же приглашения после саги (жест пользователя). Ни один `PATCH`,
    `DELETE` или приём не ушёл вторым разом.
11. **`workspaceSettingsBoundary` (AD-32) считает продуктовым любой файл `src/**` вне `__tests__`,** поэтому
    `src/test/epic8/support.ts` попал в его список «кто упоминает `applyAccessRevoked`». Литерал убран из
    моего комментария — страж позеленел без правки его ожиданий.
12. **Заметка общей области приходит только следующим pull'ом.** Это честное следствие AD-36 (нет второго
    сетевого прохода), и оно названо в отчёте эпика как открытый вопрос, а не спрятано.

## Spec Change Log

Пусто: loopback по `bad_spec` не потребовался.

## Review Triage Log

Саморевью трёх линз (субагенты недоступны: глубина делегирования исчерпана, осталось 0). Линзы —
blind-hunter, edge-case-hunter, verification-gap; каждая находка проверена по коду и прогону, вердикт
выставлен по факту, а не по формулировке.

| # | Находка (линза) | Вердикт | Маршрут | Доказательство |
|---|---|---|---|---|
| 1 | AC2 «каждый запрос ушёл ровно один раз» проверялся только равенством сумм (`requests`/`codes`): повтор `PATCH`/`DELETE` с теми же байтами не был бы виден (verification-gap) | medium | patch | Добавлен аудит троек (метод, URL, тело) по всем мутациям: ровно три повтора, все объявленные (создание после обрыва сети, приглашение после `401`, отзыв того же приглашения после саги); `PATCH`/`DELETE`-множества уникальны. |
| 2 | `ScenarioNumbers.rowsStable` — константа `true`, которая ничего не измеряет (blind-hunter) | low | patch | Поле удалено: неизменность строк доказывает `compareTables(midTables, afterTables)`, а не флаг. |
| 3 | `seedChecklistTail` экспортировался из фикстуры без единого внешнего потребителя (blind-hunter) | low | patch | Функция перестала быть экспортом; публичная поверхность фикстуры сузилась. |
| 4 | Отзыв одного и того же приглашения уходит дважды (`409` во время саги, `204` после) — «второй запрос» (edge-case-hunter) | false | — | Это жест пользователя по той же строке в другое состояние сервера, а не автоповтор: между запросами сага закончилась и экран перечитан. Аудит троек показывает ровно один такой повтор и ни одного скрытого. |
| 5 | Счётчика вызовов `wipeSessionData`/`applyAccessRevoked` нет; «вызовов 0» — вывод, а не измерение (verification-gap) | medium (unverified) | defer | Точки инъекции в композиции нет (барьер внутри pull-пути, `wipe` внутри контроллера сессии). Эффект доказан дайджестами, `access_revocations = 0`, `fenced = 0`, `purges = 0`; отсутствие вызовов в продуктовых файлах — стражем. Записано в `deferred-work.md`. |
| 6 | `tally` сортирует ключи через `localeCompare`: порядок ключей в строке `[E8]` может отличаться между машинами (edge-case-hunter) | false | — | Строка `[E8]` ни с каким литералом не сравнивается; равенство пяти повторов сравнивает объекты (`toEqual`), а не сериализацию, поэтому порядок ключей на вердикт не влияет. |
| 7 | `410` не исполняется в сквозном прогоне, хотя коды в таблице замера перечислены (verification-gap) | false | — | Сценарий кончается успешным восстановлением, а окно retention серверное (AD-46): `410` достигается только на закрытом окне, и он исполнен в `src/test/contract/workspaceLifecycleFixtures.test.ts` и тестах S2. Число `0` напечатано, причина названа. |
| 8 | B не читает локальную базу — «два пользователя» упрощены до одного устройства (edge-case-hunter) | false | — | Решение названо в спеке, § `[E8]` и отчёте: устройство принадлежит A, шаги B — сетевые. Выдавать это за два устройства никто не пытается. |
| 9 | `realtimeTicket: CONFLICT` не исполнен на срезе области (verification-gap) | false | — | Строку исполняет realtime-движок, а не workspace-срез; она исполнена в `src/test/contract/workspaceLifecycleFixtures.test.ts`, а в страже эпика записана как `executed: false` с причиной. |
| 10 | Новый продукт-скан стража ловил `src/test/editor/paste.test.ts` и чужой `projectionTrigger.test.ts` (edge-case-hunter) | medium | patch | Страж исключает `src/test/` (как `epic7Boundaries`) и сканирует только продуктовые файлы; `projectionTrigger.test.ts` не переписывался. |
| 11 | Печать чисел проверяет отсутствие секретов по списку подстрок, а не по всем возможным (verification-gap) | low | — | Список включает email обоих приглашённых, оба токена, оба access-токена, имя области и `Bearer`; всё, что печатается, — счётчики, коды и количества, поэтому расширять список нечем. |
| 12 | `expect(first.requests).toEqual({...})` дублирует счётчики `codes` (blind-hunter) | false | — | Это разные числа (методы против кодов), и оба нужны в § `[E8]`; сумма методов 32 равна сумме кодов 32 — перекрёстная проверка, а не дубль. |

Сводка: `patch` — 4 находки (все внесены, затронутые тесты зелёные), `defer` — 1 (записана в
`deferred-work.md`), `false` — 7. Loopback не потребовался: `intent_gap` и `bad_spec` пусты.


## Design Notes

Почему сценарий идёт контроллерами срезов, а не операциями напрямую: приёмка обязана доказать **продуктовый**
путь. `createWorkspaceCreateController`, `createWorkspaceSettingsController`,
`createWorkspaceInvitationsController`, `createAcceptInvitationController` — это те же объекты, что
держат экраны; они не требуют React и принимают зависимости аргументом (AD-45), поэтому прогон видит
намерения, ключи, локальные запреты и `errorCode` ровно так, как их увидел бы пользователь.

Почему локальные таблицы не могут измениться: ни один из этих контроллеров не получает `Db` — у них на
входе только сетевые операции. Снимок таблиц всё равно берётся, потому что «не может» — это ожидание, а
не доказательство.

## Verification

**Commands (все exit 0, прогнаны 2026-11-16):**
- `npx vitest run src/test/epic8/endToEnd.test.ts --reporter=verbose` — 1 файл / 2 теста, строка `[E8]` в stdout.
- `npx vitest run src/test/__tests__/epic8Boundaries.test.ts` — 1 файл / 13 тестов.
- `npx vitest run src/test/contract` — 6 файлов / 45 тестов (весь conformance).
- `npx tsc --noEmit` — 0; `npx oxlint` — «0 warnings, 0 errors» (548 файлов); `npx steiger ./src` — «No problems found!».
- `npx vitest run` — 217 файлов / 2906 тестов; `npm run ci` — 0.
- `git diff --numstat -- _bmad-output/implementation-artifacts/measurements.md` — второе число `0`.
- `Select-String -Path _bmad-output\implementation-artifacts\measurements.md -Pattern "^## E8|^## E7|^## E6|^## Q1"` — четыре раздела в порядке E7 → E8 → E4.
- `git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json` — пусто.
