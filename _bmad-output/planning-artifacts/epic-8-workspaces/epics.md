---
status: final
stepsCompleted: [1, 2, 3, 4]
baseline_commit: e48de553ee1139a72b4546e110c04d556bcfae43
epic: 8
epic_id: E8
inputDocuments:
  - "_bmad-output/planning-artifacts/PRD.md"                                                                          # R1, R2, R3, R4, R13, R14; workspace и приглашения были вне объёма E1
  - "_bmad-output/planning-artifacts/epics.md"                                                                        # продуктовая нарезка: FR2–FR4 названы и не нарезаны; FR Coverage Map
  - "_bmad-output/planning-artifacts/epic-6-sync/epics.md"                                                            # что закрыто E6: AD-32 барьер, purge, pull, outbox; Приложение B
  - "_bmad-output/planning-artifacts/epic-7-schedules/epics.md"                                                       # что закрыто E7: pull потребляет виды; пустой таблицы на будущее нет
  - "_bmad-output/planning-artifacts/epic-4-editor/epics.md"                                                          # раздел «Epics после E4» — роадмап, в котором workspace назван следующим
  - "_bmad-output/planning-artifacts/architecture/architecture-notespaces-app-2026-11-11/ARCHITECTURE-SPINE.md"       # источник истины: AD-10, AD-11, AD-12, AD-13, AD-17, AD-18, AD-24, AD-25, AD-30, AD-31, AD-32, AD-36, AD-37, AD-38, AD-39, AD-41, AD-45, AD-46, AD-48, AD-50, AD-51, AD-54, AD-55
  - "contracts/releases/1.1.0/openapi.yaml"                                                                           # /workspaces (GET, POST), /workspaces/{id} (GET, PATCH, DELETE), /restore, /members, /members/{userId}, /invitations, /invitations/{id}, /invitations/accept; Workspace, CreateWorkspaceRequest, WorkspaceMember, Invitation; 202/204/403/404/409/410/422; WORKSPACE_DELETION_IN_PROGRESS, IDEMPOTENCY_KEY_REUSED; IdempotencyKey; AuthorizationGeneration
  - "contracts/releases/1.1.0/openapi.d.ts"                                                                           # `operations[*]` и `components['schemas']` — единственный источник форм
  - "contracts/releases/1.1.0/checksums.sha256"                                                                       # пин релиза: контракт не редактируется
  - "contracts/releases/1.1.0/sync-core.json"                                                                         # пин sync-core: 524288 / 921600 — не меняются
  - "contracts/fixtures.yaml"                                                                                         # workspaceLifecycle: матрица отказов во время DELETING и после TOMBSTONED
  - "_bmad-output/implementation-artifacts/epic-6-sync/stories/E6-S5-authorization-barrier-and-purge.md"              # порядок AD-32, который эта нарезка не переставляет
  - "_bmad-output/implementation-artifacts/epic-7-schedules-final-report.md"                                          # формат отчёта эпика и честный перечень «что не доказывает»
  - "_bmad-output/implementation-artifacts/measurements.md"                                                           # § [E6], § [E7] — формат чисел; числа не выдумываются
  - "_bmad-output/implementation-artifacts/deferred-work.md"                                                          # долги E2–E7, которые эпик называет и не закрывает
  - "_bmad-output/implementation-artifacts/epic-7-schedules/stories/E7-S1-schedules-and-occurrences-projection.md"    # образец формата стори
  - "src/entities/workspace/*"                                                                                        # activeWorkspaceState, projection, useActiveWorkspace: сегодня ровно один PERSONAL
  - "src/shared/lib/sync/projection.ts"                                                                               # selectPersonalWorkspace, WORKSPACE_MISSING/AMBIGUOUS, workspaceSource
  - "src/shared/api/client.ts"                                                                                        # listWorkspaces уже есть; остальных операций нет
  - "src/shared/api/endpoints.ts"                                                                                     # projectionPaths: только `/workspaces` и `/workspaces/{id}/notes`
  - "src/shared/api/types.ts"                                                                                         # Workspace, WorkspacePage; WorkspaceMember/Invitation не выведены
  - "src/pages/notes-list/*"                                                                                          # список, вход в корзину, screenState
  - "src/entities/note/model/useNotesList.ts"                                                                         # выборка по workspaceId
  - "src/shared/lib/session/*"                                                                                        # epoch, single-flight refresh, sessionAuth
  - "app/"                                                                                                            # Expo Router: index, note/[noteId], note/[noteId]/schedule, _layout
  - "package.json"                                                                                                    # expo-linking 58.0.16 уже в стеке: deep link без новых зависимостей
note: >
  Эпик E8 нарезан по спине и контракту 1.1.0, без новых зависимостей и без правок `src/` в самой нарезке.
  Семь стори: S1 — список workspace, создание SHARED и модель ролей (онлайн-контур AD-48), S2 — переименование,
  удаление-сага и восстановление, S3 — участники и роли, S4 — приглашения (создание, список, отзыв), S5 — приём
  приглашения по deep link и вставкой токена, S6 — активный workspace и фильтр списка заметок, S7 — сквозной
  сценарий, раздел `[E8]` в `measurements.md` и отчёт эпика. Расхождение приоритетов: spine → контракт 1.1.0 →
  этот эпик. UX-контракта нет, UX-DR не выводятся: экраны описаны состояниями и `testID`, а не макетами.
  Baseline нарезки — `e48de553`; рабочее дерево на входе было чистым. Меню скилла на каждом шаге взято как C
  (автономный режим задачи). `customize.toml` скилла не содержит `workflow.md`, поэтому активация выполнена
  ровно как в SKILL.md: `resolve_customization.py --key workflow` вернул пустой блок
  (`activation_steps_prepend`/`activation_steps_append`/`persistent_facts` пусты, `on_complete` пуст),
  `resolve_config.py` дал `planning_artifacts = _bmad-output/planning-artifacts`; step-файлы 01→04 пройдены
  по порядку.
---

# notespaces-app — Epic 8: workspace, участники и приглашения

## Overview

Epic 1 закрыл офлайн-список, E2 — вход и проекцию, E3 — открытую заметку в реальном времени, E3H — приёмку
сессии, E4 — редактор, E5 — хвост с удалениями, E6 — намерение, сессию и доверие, E7 — расписание и
occurrence. После семи эпиков клиент умеет офлайн читать и писать заметки, довозить намерение до сервера
байтами, показывать даты, посчитанные сервером. **Workspace при этом ровно один и он личный.**

Сегодняшнее состояние проверено по коду, а не по описанию:

- `src/shared/lib/sync/projection.ts:227–248` — `selectPersonalWorkspace` фильтрует `kind === 'PERSONAL' &&
  lifecycle === 'READY'`, ноль даёт `WORKSPACE_MISSING`, больше одного — `WORKSPACE_AMBIGUOUS`; «взять первый»
  запрещено. Список workspace'ов как сущность не существует: `resolvePersonalWorkspace` (`:257–288`) читает
  страницы только чтобы найти **один** личный.
- `src/entities/workspace/index.ts:14–30` — публичный API среза: вид активного workspace и движок обновления.
  Ни `role`, ни `kind`, ни `lifecycle`, ни участников, ни приглашений наружу не выходит.
- `src/entities/workspace/model/types.ts:29–48` — `ActiveWorkspaceView` знает только `workspaceId`, `status`,
  `error`, `workspaceError`, `revision`, `isRefreshing`, `workspaceSource`; списка в нём нет.
- `src/shared/api/endpoints.ts:56–61` — `projectionPaths` содержит ровно `workspaces` (GET-список) и
  `notes(workspaceId)`. Путей `POST /workspaces`, `/workspaces/{id}`, `/restore`, `/members`, `/invitations`,
  `/invitations/accept` нет ни одного.
- `src/shared/api/client.ts:188–299` — интерфейс `ApiClient` из одиннадцати методов: контент, четыре метода
  сессии, `listWorkspaces`, `listNotes`, тикет, `pushSyncCommands`, `pullSyncChanges`, `listNoteOccurrences`.
  Ни одной мутации workspace нет; `Idempotency-Key` в коде не передаётся ни разу (`Select-String` находит
  только комментарии и два теста-стража, которые его **отсутствие** и проверяют).
- `src/shared/api/client.ts:1129–1149` — `buildHeaders` жёстко ставит `Content-Type: application/json` при
  теле; `application/merge-patch+json`, которого требует `PATCH /workspaces/{id}`, передать нечем.
- `src/shared/api/retry.ts:28–29` — `shouldRetry` ретраит только `GET`. Авторетрая `POST`/`PATCH`/`DELETE`
  нет и он не должен появиться (AD-48).
- `src/shared/api/errors.ts:48–70` — `PROBLEM_CODES` уже содержит `FORBIDDEN`, `CONFLICT`,
  `WORKSPACE_DELETION_IN_PROGRESS`, `IDEMPOTENCY_KEY_REUSED`, `GONE`, `VALIDATION_FAILED`: словарь кодов
  контракта типизирован целиком, второго словаря эта нарезка не создаёт.
- `src/entities/workspace/model/useActiveWorkspace.ts:65–74` — клиент собирается с `getAccessToken` и
  `onUnauthorized`, но **без** `getEpoch`; сегодня поколение проверяет только клиент сессии и движок
  проекции (`assertSameEpoch`). Для workspace-операций этого недостаточно (AD-36).
- `src/pages/notes-list/ui/NotesListPage.tsx:136` — единственный потребитель `useActiveWorkspace`;
  `:471–601` — разметка списка: вход в корзину (`NOTES_TRASH_OPEN_TEST_ID`) есть, входа в workspace нет.
- `src/entities/note/model/useNotesList.ts:75` — контроллер создаётся на `workspaceId`; `workspaceId === null`
  даёт пустой результат. Значит выбор workspace — это **фильтр** чтения, а не второй путь данных.
- `app/_layout.tsx:129–148` — маршруты: `index`, `note/[noteId]`, `note/[noteId]/schedule`, `dev-seed`,
  `dev-content`, `sign-in`. `/workspaces`, `/workspace/[workspaceId]`, `/invite` не существуют.
- `app.json` — `scheme: "notespaces"`, `package.json` — `expo-linking 58.0.16`. Deep link возможен без новых
  зависимостей; `Linking` в `src`/`app` не встречается ни разу (единственное упоминание — страж
  `scheduleBoundary.test.ts:330`, который проверяет его **отсутствие** в маршруте расписания).
- `contracts/fixtures.yaml:95–109` — фикстура `workspaceLifecycle` уже объявляет матрицу отказов:
  во время `DELETING` мутации данных и тикеты — `CONFLICT`, `createInvitation`/`revokeInvitation`/
  `acceptInvitation`/`ownerRestore` — `WORKSPACE_DELETION_IN_PROGRESS`, `ownerGetStatus` — `ALLOWED`,
  `memberSyncEvent` — `ACCESS_REVOKED`, `ownerSyncEvent` — `WORKSPACE_LIFECYCLE`; после `TOMBSTONED`
  `ownerRestore` — `ALLOWED`. `src/test/contract/workspaceLifecycleFixtures.test.ts:119–121` уже сверяет
  эти строки с фикстурой, но **ни одна** из операций не вызывается клиентом.

Из этого следуют три вещи, которые эпик обязан сделать одновременно и не по частям.

1. **Workspace — онлайн, и только онлайн (AD-18, AD-48).** Workspace, участники и приглашения мутируются
   прямым REST с `Idempotency-Key`. Ни outbox, ни офлайна, ни очереди, ни автоматического ретрая: повтор —
   только тот же ключ и то же тело. `IDEMPOTENCY_KEY_REUSED` показывается пользователю, а не ретраится.
   Путь `CREATE_NOTE` и расписаний (`outbox`, push, pull, AD-29/AD-30) этой нарезкой не трогается вообще.
2. **Ни одной новой локальной таблицы (AD-18, AD-25, AD-51).** Схема остаётся v7; участники и приглашения
   в SQLite не кешируются. Их состояние живёт в React-модели экрана с явными `idle/pending/error`; ответ
   мутации не кешируется, список перезапрашивается после успеха. Список workspace'ов и приглашения —
   **две** онлайн-поверхности чтения без проекции; порог переоткрытия вопроса AD-51 («третья и следующие»)
   не достигнут, и это названо, а не подразумевается. Выбор активного workspace между рестартами **не**
   запоминается: это потребовало бы миграции, а нужда не доказана — цена названа в Приложении B.
3. **PERSONAL — инвариант, удаление — saga (AD-10, AD-11, AD-32).** UI не предлагает удалить, передать или
   пригласить в личный workspace; защита серверная, клиент лишь не рисует действие. `DELETE /workspaces/{id}`
   отвечает `202` с `lifecycle: DELETING`; `409 WORKSPACE_DELETION_IN_PROGRESS` показывается; клиент сагу
   **не отменяет**; restore доступен только для `TOMBSTONED` в retention. Данные чистит только существующий
   барьер AD-32 из E6-S5 — порядок `fence → сокеты → вычищение → команды → маркер` не переставляется и
   второго пути чистки не появляется. Смена активного workspace — фильтр списка, а не lifecycle: курсор
   `sync_state`, outbox и данные не сбрасываются, `wipeSessionData` не вызывается (AD-24, AD-37).

**Почему 7 стори.** Каждая стори закрывает один тип доказательства и оставляет репозиторий зелёным:

| Стори | Что доказывает |
| --- | --- |
| S1 | список workspace'ов читается без кеша; `POST /workspaces` идёт с `Idempotency-Key`, без outbox и без авторетрая; модель ролей и инвариант PERSONAL живут в чистой функции |
| S2 | переименование/удаление/восстановление идут по контракту (`merge-patch`, `?version`, `202`, `409`, `410`); сага не отменяется клиентом; ни одна локальная строка не вычищается |
| S3 | участники читаются и удаляются с типизированными `403/404/409/503`; роль — UX, авторитет у сервера; себя владелец не удаляет |
| S4 | приглашение создаётся/читается/отзывается; email валидируется по контракту без новой зависимости; токена в ответе нет и он не логируется |
| S5 | приём приглашения работает по deep link `notespaces://invite?token=…` и вставкой токена; `403/409/410` типизированы; токен не попадает ни в лог, ни в URL HTTP-запроса |
| S6 | активный workspace — выбор пользователя; переключение фильтрует список и не сбрасывает ни курсор, ни outbox, ни данные; PERSONAL не теряется |
| S7 | сквозной сценарий эпика, раздел `[E8]` в `measurements.md` и отчёт эпика |

Разделять иначе — значит либо смешать в одной стори обмен (REST), жизненный цикл (saga) и UI, и потерять
проверяемость, либо оставить «полу-workspace» (список без создания, создание без ролей), который доделывает
следующая стори.

Источник объёма — спина (AD-10, AD-11, AD-18, AD-24, AD-32, AD-36, AD-37, AD-38, AD-48, AD-50, AD-51),
контракт 1.1.0 и `deferred-work.md`. Источник чисел — контракт, спина и `measurements.md` (§ `[E6]`,
§ `[E7]`). Архитектура и контракт **не меняются**.

## Requirements Inventory

### Functional Requirements

FR1 (AD-48, AD-36, AD-38) — **Онлайн-контур AD-48.** Workspace, участники и приглашения мутируются прямым
REST: `Idempotency-Key` там, где его объявляет контракт (`POST /workspaces`, `POST /workspaces/{id}/restore`,
`POST /workspaces/{id}/invitations`); повтор — только тот же ключ и то же тело; `IDEMPOTENCY_KEY_REUSED`
показывается, а не ретраится; ни одной строки в `outbox`; ни одного автоматического повтора; `401` — один
single-flight refresh и ровно одна переигровка с тем же ключом и телом; `DEGRADED` мутаций не начинает;
ответ старого поколения (`getEpoch`) отбрасывается до применения. → S1–S5.

FR2 (AD-10, AD-11) — **PERSONAL — инвариант, роль — UX.** `kind = PERSONAL` не переименовывается, не удаляется,
не восстанавливается и не приглашает: UI не рисует этих действий, защита серверная. PERSONAL всегда ровно
один; существующий резолв (`selectPersonalWorkspace`, `WORKSPACE_MISSING`/`WORKSPACE_AMBIGUOUS`) не меняется.
`OWNER` управляет workspace и участниками, `MEMBER` создаёт и редактирует заметки; роль не скрывает `403`, а
показывает его типизированно. → S1, S2, S3, S4.

FR3 (R3, AD-48, AD-51) — **Список и создание SHARED.** `GET /workspaces` читается до `hasMore`/`nextCursor:
null` без кеша и без второго хранилища; `POST /workspaces` с телом `CreateWorkspaceRequest` (`id` — ULID
клиента, `name` 1…120) отвечает `201`; список перечитывается после успеха; `409`/`422` типизированы и
показаны. → S1.

FR4 (R13, AD-11, AD-32) — **Переименование, удаление-сага, восстановление.** `PATCH /workspaces/{id}`
(`application/merge-patch+json`, тело `{name, version}`) отвечает `200`; `DELETE /workspaces/{id}?version=`
отвечает `202` с `lifecycle: DELETING`; `GET /workspaces/{id}` — единственный способ увидеть
`DELETING`/`TOMBSTONED`; `POST /workspaces/{id}/restore` с `{version}` и `Idempotency-Key` — `200`.
`409 WORKSPACE_DELETION_IN_PROGRESS` (restore во время саги, мутации участников/приглашений во время
`DELETING`), `409 CONFLICT` (устаревшая версия), `410 GONE` (retention истёк) — типизированы и показаны.
Клиент сагу не отменяет. → S2, S4, S5.

FR5 (AD-32) — **Данные чистит только барьер.** Смена активного workspace, переименование, `DELETE`/`202`/
`DELETING`/`TOMBSTONED`, restore и приём приглашения **не** удаляют и не меняют ни одной локальной строки
(`notes`, `yjs_snapshot`, `yjs_updates`, `schedules`, `occurrences`, `outbox`, `sync_state`,
`access_revocations`). Порядок пяти шагов E6-S5 не переставляется, второго пути чистки не появляется:
`applyAccessRevoked` вызывается только из изменения `ACCESS_REVOKED`. → S2, S3, S4, S5, S6.

FR6 (R4, AD-11) — **Участники.** `GET /workspaces/{id}/members` (контракт объявляет `404`, без `403`:
список участников читается любой ролью) и `DELETE /workspaces/{id}/members/{userId}` (`204`, только
`OWNER`; `403`, `404`, `409`, `503`). Владелец не может удалить себя: клиент не отправляет такой запрос,
`403`/`409` от сервера показывается. → S3.

FR7 (R3, AD-13, AD-39) — **Приглашения (сторона владельца).** `POST /workspaces/{id}/invitations`
(`{email}` + `Idempotency-Key`, `201`), `GET` (только `OWNER`, `403`), `DELETE /workspaces/{id}/invitations/
{invitationId}` (`204`). `email` валидируется по контракту `AsciiEmail` (≤ 320 символов, печатный ASCII
`\x21–\x7E`, ровно один `@`) без нормализации и без новой зависимости. Ответ **никогда** не содержит
токена приглашения: клиент его не показывает, не хранит и не логирует; почту клиент не отправляет. → S4.

FR8 (R3, AD-13, AD-36) — **Приём приглашения.** `POST /invitations/accept` с телом `{token}` отвечает `200`
и `Workspace`, в который пригласили. Токен приходит **вне приложения**: по deep link `notespaces://invite?
token=…` (через уже установленный `expo-linking`) или вставкой в поле. Клиент проверяет форму токена
(32…512 символов, контракт), не логирует его, не отправляет в query HTTP-запроса и не сохраняет ни в
SQLite, ни в SecureStore. `403` (чужой email/не подтверждён), `409` (сага/повтор), `410` (истёк/использован)
типизированы. Аккаунт клиент не создаёт и email не подменяет. → S5.

FR9 (AD-24, AD-37, AD-41) — **Активный workspace — выбор пользователя.** Активный workspace выбирается в
списке, а не эвристикой «взять первый». Переключение меняет только фильтр чтения: `sync_state.cursor`,
`outbox`, проекция, контент и `access_revocations` не сбрасываются, `wipeSessionData` не вызывается,
`resetProjectionRefresher` не вызывается. Список заметок остаётся read-моделью SQLite (`listByWorkspace`,
тот же контроллер). Если выбранного workspace больше нет в доступных — возврат к PERSONAL, а не пустой экран.
→ S6.

FR10 (AD-39, AD-44) — **Наблюдаемость и conformance.** Счётчики (запросы по методам, коды, страницы списка,
ключи идемпотентности — числом, без значений) логируются; email участника и токен приглашения — никогда.
Фикстура `workspaceLifecycle` исполняется на клиентских путях (матрица отказов во время `DELETING` и после
`TOMBSTONED`), а не только читается. → S1–S7.

### NonFunctional Requirements

NFR1 — **Гейты каждой стори:** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`,
`npm run ci` — код 0. `npx steiger` без `./src` не запускать (TTY).
NFR2 — **Тесты без сети и без реальных таймеров:** `FakeTransport`, настоящая SQLite (`openTestDatabase`)
там, где проверяется, что локальные строки не изменились; `globalThis.fetch`/`WebSocket` в setup бросают;
сессия и epoch инъектируются.
NFR3 — **Секреты и данные не логируются (AD-39):** ни email участника, ни токена приглашения, ни тел
запросов — в `console`, отчётах и evidence. Разрешены идентификаторы сущностей, коды, счётчики.
NFR4 — **Границы:** `contracts/` (включая 1.1.0, `fixtures.yaml`, `checksums.sha256`, `sync-core.json`),
`ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts`, `src/protocol/`, `package.json` — без diff.
Новых зависимостей нет.
NFR5 — **Числа не выдумываются:** `name` 1…120, `email` ≤ 320 и `AsciiEmail`, `token` 32…512,
`Idempotency-Key` 16…128, `limit` 1…100 (по умолчанию 50 у контракта, у клиента страница
`PROJECTION_PAGE_SIZE = 100`), предел прохода `PROJECTION_MAX_PAGES = 1000`, `version ≥ 1`. Второй литерал
запрещён; таймер опроса не изобретается (см. Приложение B).
NFR6 — **Трассируемость:** одна стори — один коммит `feat(E8-S<n>): …` (коммит делает разработчик стори).
Нарезка коммитит только документы (`docs(E8): …`).
NFR7 — **Не ломать E1–E7:** список, корзина, черновики, сессия, prefetch, бюджет, офлайн, открытая заметка,
редактор, предел документа, read-only по схеме, компакция по DV (включая DS-строку), outbox-байты, порядок
AD-30, расписание и occurrence, коды закрытия и лимиты остаются зелёными. Переписанные ожидания называются
с причиной.
NFR8 — **Слои (AD-50):** онлайн-клиент — в `shared/api`; модель и хуки workspace — в `entities/workspace`;
экраны — в `pages/workspaces`, `pages/workspace-settings`, `pages/invitation-accept`; `pages`/`widgets` не
импортируют `shared/lib`; `heroui-native` и `StyleSheet.create` — только в `src/shared/ui`; hex — только в
токенах. Новый срез — под первого потребителя; `steiger.config.ts` — только точечное исключение на срез с
причиной, `local/pages-no-shared-lib` не ослабляется.
NFR9 — **Стенд:** Windows, PowerShell 5.1 — нет `&&`, нет `rg`, нет `curl.exe`; поиск — `Select-String`
(через `Get-ChildItem -Recurse | Select-String` для рекурсии). Кириллица в `.md` правится файловым
инструментом, а не `Set-Content` без `-Encoding UTF8`.
NFR10 — **Честность:** ни один AC не закрывается словами «проверено глазами»; замер `[E8]` — на хосте, со
стендом и дословной командой; отсутствие числа называется, а не заменяется оценкой.

### Additional Requirements

AR1 (AD-48) — **Один онлайн-путь.** Мутации workspace/участников/приглашений идут прямым REST из среза
действия: без `outbox`, без `POST /sync/push`, без очереди, без автоматического ретрая, без работы в
`DEGRADED`. `Idempotency-Key` — ровно там, где объявлен контрактом, и генерируется один раз на намерение
(`shared/lib/core/ulid`), а не на попытку.
AR2 (AD-10) — **PERSONAL.** `selectPersonalWorkspace` и его коды не меняются. Ни одного действия
delete/rename/restore/invite/transfer для `PERSONAL` в разметке и в модели; `kind`/`role` из контракта,
неизвестное значение — `Unsupported`, не маппинг (AD-38).
AR3 (AD-11) — **Роли.** `OWNER`/`MEMBER` — UX-слой поверх серверного авторитета: `403` типизирован и
показан, а не спрятан; кнопка, скрытая по роли, и `403` от сервера — два разных состояния с разными
`testID`.
AR4 (AD-11, AD-32) — **Saga.** `202` + `DELETING` — принятое удаление, а не «удалено»; клиент не отменяет
сагу и не предлагает «отменить»; restore — только `TOMBSTONED`; `409 WORKSPACE_DELETION_IN_PROGRESS`
показывается; данные чистит только барьер E6-S5.
AR5 (AD-13, AD-39) — **Приглашения.** Ответ `createWorkspaceInvitation` не содержит токена — клиент его не
показывает и не хранит. Токен приёма живёт только в состоянии экрана, не логируется, не попадает в query
HTTP-запроса и не сохраняется. Deep link — `expo-linking` (уже в стеке), новой зависимости и UI-кита нет.
AR6 (AD-51) — **Никакого второго кеша.** Онлайн-чтения без проекции (список workspace'ов, участники,
приглашения) — обычные хуки с явными `idle/pending/error`; ответ мутации не кешируется; список
перезапрашивается после успеха; TanStack Query и любой клиентский кеш HTTP не появляются.
AR7 (AD-24, AD-25, AD-37) — **Схема не меняется.** `LATEST_SCHEMA_VERSION` остаётся 7, новых миграций нет,
участники и приглашения в SQLite не кешируются, `SESSION_SCOPED_TABLES` не меняется. Выбор активного
workspace между рестартами не запоминается (цена и причина — Приложение B).
AR8 (AD-15, AD-38) — **Контракт — релиз 1.1.0.** Формы берутся из `components['schemas']` (`Workspace`,
`CreateWorkspaceRequest`, `WorkspaceMember`, `Invitation`), операции — из `operations[*]`; неизвестный
`code`/enum — `Unsupported`, не маппинг; `contracts/` не редактируется.
AR9 (AD-36) — **Epoch до применения.** Клиент, которым пользуются workspace-операции, получает `getEpoch`;
ответ, пришедший после смены поколения, отбрасывается до разбора и до записи в состояние (тот же приём,
что у `createRealtimeTicket`, `client.ts:1347–1361`). `401` — один single-flight refresh и одна переигровка
с тем же `Idempotency-Key` и тем же телом; второго refresh нет.
AR10 (AD-39) — **Без секретов.** Ни `email`, ни токена приглашения в логах, отчётах, evidence и именах
тестов; в evidence — только коды и счётчики.
AR11 (AD-50) — **Слои.** Новые срезы — под первого потребителя (`pages/workspaces`,
`pages/workspace-settings`, `pages/invitation-accept`; срез `entities/workspace` расширяется, а не
дублируется). Точечное снятие `fsd/insignificant-slice` — правка `steiger.config.ts` с причиной.
AR12 — **Стек без изменений.** Новых зависимостей нет: `expo-linking 58.0.16` уже стоит, ULID —
`shared/lib/core/ulid`, валидация форм — своими функциями по контракту (никаких email/date/state-библиотек).

### FR Coverage Map

| Требование | Стори | Что покрыто |
| --- | --- | --- |
| FR1 | E8-S1, E8-S2, E8-S3, E8-S4, E8-S5 | Idempotency-Key там, где объявлен; без outbox и авторетрая; один refresh; epoch |
| FR2 | E8-S1, E8-S2, E8-S3, E8-S4 | PERSONAL без действий; роли и `403` типизированы; резолв не тронут |
| FR3 | E8-S1 | список до `nextCursor: null`, создание `201`, перечитывание после успеха |
| FR4 | E8-S2, E8-S4, E8-S5 | `merge-patch`, `?version`, `202`/`DELETING`, restore, `409`/`410` |
| FR5 | E8-S2, E8-S3, E8-S4, E8-S5, E8-S6 | ни одна локальная строка не вычищается; порядок AD-32 не переставлен |
| FR6 | E8-S3 | участники: чтение любой ролью, удаление только `OWNER`, себя нельзя |
| FR7 | E8-S4 | создание/список/отзыв; валидация `AsciiEmail`; токена в ответе нет |
| FR8 | E8-S5 | deep link `notespaces://invite` и вставка; `403`/`409`/`410`; токен не логируется |
| FR9 | E8-S6 | выбор пользователя, фильтр списка, курсор/outbox/данные не сброшены |
| FR10 | E8-S1…E8-S7 | счётчики без содержимого; фикстура `workspaceLifecycle` исполняется |
| NFR1–NFR10 | E8-S1…E8-S7 | гейты, тесты без сети, границы, числа, слои, стенд, честность |
| AR1, AR9 | E8-S1…E8-S5 | один онлайн-путь, ключ на намерение, epoch и один refresh |
| AR2, AR3 | E8-S1…E8-S4 | PERSONAL, роли, `403` как состояние |
| AR4 | E8-S2, E8-S4, E8-S5 | saga не отменяется; restore только для `TOMBSTONED` |
| AR5, AR12 | E8-S4, E8-S5 | токен не в ответе и не в логах; `expo-linking`, без новых зависимостей |
| AR6 | E8-S1, E8-S3, E8-S4 | хуки `idle/pending/error`, никакого кеша |
| AR7 | E8-S1…E8-S6 | схема v7, новых таблиц и миграций нет |
| AR8 | E8-S1…E8-S5 | формы и коды из `components['schemas']`/`operations` |
| AR10 | E8-S1…E8-S7 | AD-39 |
| AR11 | E8-S1, E8-S2, E8-S5, E8-S6 | срезы под потребителя, точечные исключения Steiger |

**Сознательно не покрыто стори реализации:**

| Пункт | Почему не стори |
| --- | --- |
| `WORKSPACE_UPSERT`/`MEMBERSHIP_UPSERT`/`WORKSPACE_LIFECYCLE` как источник состояния в pull | Клиент получает список и статус прямым REST (`GET /workspaces`, `GET /workspaces/{id}`), а `WORKSPACE_LIFECYCLE` уже останавливает pull и тикеты (E6-S5, `changes.ts:557–583`). Второй источник тех же данных создал бы два пути; в этой нарезке `changes.ts` не меняется |
| Перенос заметки между workspace (AD-22) | Контракт 1.1.0 не описывает операции, а спина прямо запрещает UI, который намекает на возможность |
| Передача владения (transfer) | Контракта нет: `role` меняется только сервером при принятии приглашения; кнопки «передать» не появляется (AD-10 говорит о ней в одном ряду с удалением) |
| Гранулярные роли, приглашение по ссылке из UI | AD-11/Deferred: две роли, и токен приглашения не возвращается в ответе — «скопировать ссылку» владельцу нечем (Приложение B, п. 3) |
| Офлайн-очередь для workspace/участников/приглашений | AD-18/AD-48: эти операции только онлайн; очередь стала бы вторым путём записи |
| Напоминания, поиск, вложения, E2EE, web/PWA, awareness | Вне объёма эпика (спина, Deferred) |
| Приёмка на устройстве | Эпик доказывается на хосте, настоящей SQLite и `FakeTransport`; устройство — отдельная работа |

## Epic List

### Epic 1: Walking skeleton — офлайн-список заметок (закрыт)

Не пересматривается.

### Epic 2: Authorized content bootstrap (закрыт)

Вход, проекция, prefetch, бюджет и вытеснение. Узкие точки для E8: `resolvePersonalWorkspace`,
`ProjectionRefresher`, `workspaceSource`.

### Epic 3: Open note in real time (закрыт)

Сокет, tail, компакция по DV. E8 не открывает ни одного нового сокета.

### Epic E3H: Session, errors, diagnostics (закрыт)

Офлайн-старт, сокеты до wipe, честная строка, предел, счётчики. Долги E3-S2/E3-S4/E3-S6 закрыты в E6-S1.

### Epic E4: Редактор (закрыт)

Ввод и durable-персист правки. E8 редактор не трогает.

### Epic E5: Q1 — структурная компакция хвоста (закрыт)

Структуры впитываются, delete set остаётся одной pending-строкой. E8 критерий не меняет.

### Epic E6: Синхронизация — намерение, сессия, доверие (закрыт)

Outbox байтами, push, pull, барьер авторизации, конфликты, оркестратор, корзина. E8 переиспользует барьер
AD-32 как **единственный** путь чистки данных и не меняет ни одного шага порядка.

### Epic E7: Расписания и occurrence (закрыт)

`pull` потребляет `SCHEDULE_UPSERT`/`OCCURRENCE_UPSERT`, даты считает сервер. E8 не добавляет ни одного
нового вида изменения в проекцию.

### Epic 8: Workspace, участники и приглашения — онлайн-мутации без второй очереди (этот проход)

**Цель.** Пользователь видит все свои workspace'и, создаёт общий, переименовывает его, удаляет и
восстанавливает в пределах серверного окна, добавляет и убирает участников, приглашает по email и принимает
приглашение по ссылке; роль видна и объясняет, почему действие недоступно; личный workspace остаётся
неприкосновенным, а ни одна локальная копия данных от этих операций не вычищается.

**FRs covered:** FR1–FR10. **NFRs:** NFR1–NFR10. **AR:** AR1–AR12. **Стори:** 7 (E8-S1…E8-S7).

### Epics после E8 — не нарезаются в этом проходе

- **Checklist-редактор (R6).** Добавление, удаление, переименование и порядок пунктов; схема `items`.
- **Q2 — серверная чистка `Y.Doc`, надгробия и клиентский rebase.**
- **Durable delete set (вариант B, контракт 1.2.0).**
- **Awareness-UI, поиск, вложения, E2EE, web/PWA.**
- **Уборка Q16-хвоста** (`transport.ts`, пакеты шаблона) перед следующим нативным релизом.

## Story List

| ID | Название | Цель одной строкой | Зависит от | AD | Проверка |
| --- | --- | --- | --- | --- | --- |
| E8-S1 | Список workspace, создание SHARED и модель ролей | список читается до конца без кеша, `POST /workspaces` идёт с `Idempotency-Key` и без outbox, `kind`/`role` дают чистую модель возможностей | — | AD-10, AD-36, AD-38, AD-48, AD-50, AD-51 | `vitest` (страницы списка, `nextCursor`, create-тело и ключ, отсутствие outbox, нет авторетрая, epoch, роли, PERSONAL), `Select-String` |
| E8-S2 | Переименование, удаление-сага и восстановление | `merge-patch` с версией, `202`/`DELETING`, `409 WORKSPACE_DELETION_IN_PROGRESS`, restore для `TOMBSTONED`, `410`; ни одна локальная строка не тронута | E8-S1 | AD-11, AD-24, AD-32, AD-38, AD-46, AD-48 | `vitest` (content-type, `version`, сага, restore, `410`, count до/после, единственный путь чистки), фикстура `workspaceLifecycle` |
| E8-S3 | Участники и роли | список участников и удаление с типизированными `403/404/409/503`; себя владелец не удаляет; `403` показан, а не спрятан | E8-S2 | AD-11, AD-38, AD-41, AD-50, AD-51 | `vitest` (чтение любой ролью, `403`, `409`, self, refetch), `testID`-страж |
| E8-S4 | Приглашения: создание, список, отзыв | `201` с `Idempotency-Key`, список только `OWNER`, `204` отзыв, `AsciiEmail` без новой зависимости, токена в ответе нет | E8-S3 | AD-11, AD-13, AD-38, AD-39, AD-48 | `vitest` (email-валидатор, ключ, `403`/`409`, статусы, страж «нет токена»), `Select-String` |
| E8-S5 | Приём приглашения: deep link и вставка токена | `POST /invitations/accept` из `notespaces://invite?token=…` и из поля; `403`/`409`/`410` типизированы; токен не в логах и не в URL | E8-S4 | AD-13, AD-36, AD-38, AD-39, AD-48, AD-50 | `vitest` (парсер ссылки, форма токена, коды, отсутствие токена в логах), страж «`Linking` только в маршруте» |
| E8-S6 | Активный workspace и фильтр списка заметок | выбор пользователя; переключение фильтрует SQLite-список и не сбрасывает курсор, outbox и данные; PERSONAL не теряется | E8-S1 | AD-24, AD-37, AD-41, AD-48, AD-50 | `vitest` (выбор, fallback, count `sync_state`/`outbox`/`notes` до/после, `wipe` не вызван, фильтр), страж |
| E8-S7 | Сквозной сценарий, `[E8]` и отчёт эпика | создать → пригласить → принять → увидеть → переименовать → удалить → восстановить; PERSONAL не тронут; замер и отчёт | E8-S5, E8-S6 | AD-30, AD-32, AD-39, AD-44, AD-48, AD-50 | `vitest` (сквозной сценарий), `npm run ci` = 0, § `[E8]` в `measurements.md`, `git diff --numstat` = 0 удалений |

## Epic E8: стори

Полные тексты — `_bmad-output/implementation-artifacts/epic-8-workspaces/stories/`:
`E8-S1-workspace-list-create-and-roles.md`,
`E8-S2-rename-delete-saga-and-restore.md`,
`E8-S3-members-and-roles.md`,
`E8-S4-invitations-create-list-revoke.md`,
`E8-S5-invitation-accept-deep-link-and-token.md`,
`E8-S6-active-workspace-and-notes-filter.md`,
`E8-S7-end-to-end-workspace-scenario-measurements-and-report.md`.
Ниже — то, без чего следующий проход не начнётся: цель, зависимости, AD, файлы, ключевые AC.

### E8-S1 — Список workspace, создание SHARED и модель ролей

**Цель.** Появляется первый онлайн-контур AD-48: `GET /workspaces` читается **как список** (все страницы до
`nextCursor: null`, без кеша), `POST /workspaces` создаёт `SHARED` с `Idempotency-Key`, а `kind`/`role`/
`lifecycle` контракта превращаются в одну чистую функцию возможностей, где `PERSONAL` не имеет ни удаления,
ни переименования, ни приглашений.

**Зависимости.** Нет. Фундамент: без списка и модели ролей следующие стори не смогут ни выбрать workspace,
ни решить, какое действие показывать.

**AD.** AD-10 (PERSONAL — инвариант), AD-11 (роли — UX), AD-36 (epoch и один refresh), AD-38 (типы и
`Unsupported`), AD-48 (онлайн-мутации без outbox), AD-50 (слои), AD-51 (никакого кеша).

**Файлы и пути.** `src/shared/api/endpoints.ts` (`projectionPaths.workspace(id)`), `src/shared/api/client.ts`
(`createWorkspace`, `listAllWorkspaces`, `getEpoch` в новых методах), `src/shared/api/types.ts`
(`CreateWorkspaceInput`), `src/shared/api/index.ts`, `src/entities/workspace/model/workspaceCapabilities.ts`,
`model/workspaceListState.ts`, `model/useWorkspaceList.ts`, `model/useCreateWorkspace.ts`,
`model/workspaceApi.ts` (сборка клиента с `getEpoch`), `src/entities/workspace/index.ts`,
`src/pages/workspaces/{index.ts,model/workspacesScreenState.ts,ui/WorkspacesPage.tsx}`,
`app/workspaces.tsx`, `app/_layout.tsx` (регистрация маршрута), `src/pages/notes-list/ui/NotesListPage.tsx`
(вход), `steiger.config.ts` (точечное исключение, если правило сработает), тесты
`src/entities/workspace/model/__tests__/{workspaceCapabilities,workspaceListState,useCreateWorkspace}.test.ts`,
`src/pages/workspaces/model/__tests__/workspacesScreenState.test.ts`,
`src/shared/api/__tests__/client.test.ts` (раздел workspaces), `src/test/__tests__/workspaceBoundary.test.ts`.

**Ключевые AC.**

- **Given** две страницы `GET /workspaces`, **When** список читается, **Then** запросы идут
  `limit = PROJECTION_PAGE_SIZE` (100) с курсором предыдущей страницы, собираются до `nextCursor: null`,
  порядок сохранён, дубликаты `id` отбрасываются; **Given** сервер вернул тот же курсор, **Then** проход
  прекращается типизированным отказом на границе `PROJECTION_MAX_PAGES` (1000), а не крутится вечно.
- **Given** список прочитан, **When** экран смонтирован заново, **Then** запрос выполняется снова: ответ не
  кешируется ни в SQLite, ни в модуле (AD-51); `Select-String` по новым файлам не находит кеша, `@tanstack`
  в `package.json` отсутствует.
- **Given** форма создания, **When** пользователь подтверждает, **Then** ровно один `POST /workspaces` с
  телом `CreateWorkspaceRequest` (`id` — ULID клиента, созданный один раз; `name` 1…120) и заголовком
  `Idempotency-Key` длиной 16…128; на `201` список перечитывается, форма очищается.
- **Given** сеть/`429`/`503` на `POST /workspaces`, **When** пользователь нажимает «Повторить», **Then**
  уходит **тот же** ключ и **то же** тело; в `outbox` не появляется ни строки; второго автоматического
  запроса нет; **Given** сервер ответил `409 IDEMPOTENCY_KEY_REUSED`, **Then** это показано как отказ без
  повтора.
- **Given** `401`, **When** он пришёл, **Then** один single-flight refresh и ровно одна переигровка **с тем же**
  `Idempotency-Key` и тем же телом; второго refresh и третьей попытки нет.
- **Given** ответ пришёл после смены поколения (`getEpoch`), **Then** он не применяется: ни строки списка, ни
  состояния успеха; клиент workspace-операций получает `getEpoch` (сегодня `useActiveWorkspace.ts:65–74`
  его не передаёт).
- **Given** `kind = PERSONAL`, **Then** `workspaceCapabilities` запрещает переименование, удаление,
  восстановление, участников и приглашения и разрешает заметки; в разметке этих действий нет; **Given**
  `SHARED`+`OWNER` — разрешено всё; `SHARED`+`MEMBER` — только заметки; **Given** неизвестный `role`/`kind`/
  `lifecycle`, **Then** `Unsupported` и никакого маппинга в `MEMBER` (AD-38).
- **Given** `selectPersonalWorkspace`, **Then** его код и коды `WORKSPACE_MISSING`/`WORKSPACE_AMBIGUOUS`
  не изменились, PERSONAL ровно один, пустой список — состояние `workspaces-empty`, а не ошибка.
- **Given** гейты и границы, **Then** 0; `contracts/`, спина, `transport.ts`, `src/protocol/`, `package.json`
  без diff; `pages` не импортирует `shared/lib`; новых зависимостей нет; в логах нет тел запросов (AD-39).

### E8-S2 — Переименование, удаление-сага и восстановление

**Цель.** `PATCH /workspaces/{id}` с `application/merge-patch+json` и `{name, version}`,
`DELETE /workspaces/{id}?version=` → `202` с `lifecycle: DELETING`, `POST /workspaces/{id}/restore` с
`{version}` и `Idempotency-Key` для `TOMBSTONED`. Сага не отменяется клиентом, `409
WORKSPACE_DELETION_IN_PROGRESS` и `410 GONE` показываются, а ни одна локальная строка при этом не меняется.

**Зависимости.** E8-S1 (список, роли, клиент с epoch).

**AD.** AD-11 (saga), AD-24 (данные — реплика), AD-32 (барьер — единственный путь чистки), AD-38 (коды),
AD-46 (`purgeAfter` показывается, а не вычисляется), AD-48 (онлайн-мутация).

**Файлы и пути.** `src/shared/api/client.ts` (`getWorkspace`, `updateWorkspace`, `deleteWorkspace`,
`restoreWorkspace`, `SendOptions.contentType`), `src/shared/api/endpoints.ts` (`workspace(id)`,
`workspaceRestore(id)`), `src/entities/workspace/model/workspaceSettingsState.ts`,
`model/useWorkspaceSettings.ts`, `src/pages/workspace-settings/{index.ts,model/workspaceSettingsScreenState.ts,
ui/WorkspaceSettingsPage.tsx}`, `app/workspace/[workspaceId].tsx`, `app/_layout.tsx`,
`src/entities/workspace/index.ts`, тесты `entities/workspace/model/__tests__/{workspaceSettingsState,
useWorkspaceSettings}.test.ts`, `pages/workspace-settings/model/__tests__/workspaceSettingsScreenState.test.ts`,
`src/shared/api/__tests__/client.test.ts`, `src/test/contract/workspaceLifecycleFixtures.test.ts`,
`src/test/__tests__/workspaceSettingsBoundary.test.ts`.

**Ключевые AC.**

- **Given** переименование, **When** запрос уходит, **Then** метод `PATCH`, `Content-Type:
  application/merge-patch+json`, тело ровно `{name, version}` (`version` — из подтверждённого `Workspace`);
  `200` обновляет список; `409 CONFLICT` (устаревшая версия) показывается как конфликт и список
  перечитывается; `422 VALIDATION_FAILED` — отказ формы; молчаливого повтора с новой версией нет.
- **Given** удаление, **When** пользователь подтверждает, **Then** один `DELETE /workspaces/{id}?version=N`;
  `202` с телом `Workspace` переводит экран в `deleting`; второй `DELETE` с тем же `version` не отправляется;
  кнопки «отменить удаление» нет ни в модели, ни в разметке (сага клиентом не отменяется).
- **Given** `lifecycle = DELETING`, **When** пользователь просит восстановление, **Then** запрос **не**
  отправляется, состояние — «идёт удаление, восстановление недоступно до `TOMBSTONED`»; **Given** сервер всё
  же ответил `409 WORKSPACE_DELETION_IN_PROGRESS`, **Then** код показан дословно (фикстура
  `workspaceLifecycle`: `ownerRestore: WORKSPACE_DELETION_IN_PROGRESS`).
- **Given** `lifecycle = TOMBSTONED`, **When** восстановление, **Then** один `POST /workspaces/{id}/restore`
  с `{version}` и `Idempotency-Key` → `200 Workspace`; **Given** `410 GONE`, **Then** состояние `gone`:
  «срок восстановления истёк», действие больше не предлагается, `purgeAfter` не вычисляется клиентом.
- **Given** `GET /workspaces/{id}`, **When** экран обновляют, **Then** статус читается только им (единственный
  источник `DELETING`/`TOMBSTONED`, контракт: «poll GET until TOMBSTONED or restore explicitly»); фонового
  таймера нет — обновление по жесту и по возврату в foreground.
- **Given** заметки, контент, расписания, occurrence, outbox и `sync_state` workspace W, **When** выполняются
  `PATCH`, `DELETE`, `202`, `DELETING`, `TOMBSTONED`, `restore`, **Then** ни одна строка не удалена и не
  изменена (сравнение `COUNT(*)` и дайджеста до/после), `SESSION_SCOPED_TABLES` не меняется, `wipe` не
  вызывается, порядок `PURGE_STEPS` не переставлен, `applyAccessRevoked` по-прежнему вызывается только из
  `ACCESS_REVOKED` (`Select-String` — один вызывающий).
- **Given** `kind = PERSONAL`, **Then** ни `PATCH`, ни `DELETE`, ни `restore` не отправляются и в разметке
  отсутствуют; если сервер всё же ответил `409` на personal delete — он показан, а не «исправлен» клиентом.
- **Given** экран, **Then** решения принимает чистая функция `workspaceSettingsScreenState`
  (`loading | ready | deleting | tombstoned | gone | forbidden | error`), разметка содержит `testID`
  `workspace-settings-screen`, `workspace-settings-name`, `workspace-rename-open`, `workspace-rename-submit`,
  `workspace-delete-open`, `workspace-delete-confirm`, `workspace-delete-pending`, `workspace-restore`,
  `workspace-tombstoned`, `workspace-gone`, `workspace-deletion-in-progress`, `workspace-forbidden`;
  статический страж проверяет разметку и отсутствие импортов `shared/lib`/`heroui-native`.
- **Given** гейты и conformance, **Then** 0; фикстура `workspaceLifecycle` исполняется на клиентских путях
  (`DELETING` → отказы, `TOMBSTONED` → restore разрешён); границы без diff.

### E8-S3 — Участники и роли

**Цель.** Экран настроек показывает участников (`GET /workspaces/{id}/members`) и даёт владельцу убрать
участника (`DELETE …/members/{userId}` → `204`). `403` — типизированное состояние, а не спрятанная кнопка;
себя владелец не удаляет; `409`/`503` показываются. Участники в SQLite не кешируются.

**Зависимости.** E8-S2 (экран настроек и его состояния).

**AD.** AD-11 (роли), AD-38 (`Unsupported`/коды), AD-41 (три состояния, три владельца), AD-50 (слои),
AD-51 (никакого кеша).

**Файлы и пути.** `src/shared/api/client.ts` (`listWorkspaceMembers`, `removeWorkspaceMember`),
`src/shared/api/types.ts` (`WorkspaceMember`), `src/entities/workspace/model/membersState.ts`,
`model/useWorkspaceMembers.ts`, `src/pages/workspace-settings/model/workspaceSettingsScreenState.ts`
(секция участников), `ui/WorkspaceSettingsPage.tsx`, тесты
`entities/workspace/model/__tests__/{membersState,useWorkspaceMembers}.test.ts`,
`pages/workspace-settings/model/__tests__/membersSection.test.ts`, `src/shared/api/__tests__/client.test.ts`.

**Ключевые AC.**

- **Given** `GET /workspaces/{id}/members`, **When** экран открыт, **Then** читается ровно `{items}`
  контракта и показывается по строке на участника (`userId`, `email`, `role`, `joinedAt`); **Given** пустой
  список — состояние `workspace-members-empty`, а не ошибка; запрос повторяется при повторном открытии
  (кеша нет).
- **Given** `role = MEMBER` у текущего пользователя, **When** список читается, **Then** запрос **всё равно
  выполняется** (контракт не объявляет `403` на чтение участников), а действие удаления не показывается;
  **Given** сервер ответил `403` (не объявлено контрактом, но `FORBIDDEN` типизирован), **Then** состояние
  `workspace-members-forbidden` с объяснением — `403` не прячется и не превращается в пустой список.
- **Given** `role = OWNER` и участник не владелец, **When** «Убрать», **Then** один
  `DELETE /workspaces/{id}/members/{userId}`; `204` перечитывает список; `403` → «недостаточно прав»,
  `404` → список перечитывается (участника или workspace больше нет), `409` → конфликт показан,
  `503` → отказ с ручным повтором; автоматического повтора нет.
- **Given** строка самого владельца, **Then** действия удаления нет и запрос с его `userId` не отправляется
  (контракт: «The owner cannot remove themselves»); статический страж это фиксирует.
- **Given** `kind = PERSONAL`, **Then** секции участников нет, запрос не отправляется, пустая таблица не
  имитируется.
- **Given** экран, **Then** разметка содержит `workspace-members-list`, `workspace-member-row`,
  `workspace-member-email`, `workspace-member-role`, `workspace-member-remove`, `workspace-members-empty`,
  `workspace-members-forbidden`, `workspace-members-error`; решения — в чистой функции.
- **Given** гейты, **Then** 0; `email` участника не логируется (AD-39); `pages` не импортирует `shared/lib`;
  новых зависимостей нет.

### E8-S4 — Приглашения: создание, список, отзыв

**Цель.** Владелец приглашает email (`POST /workspaces/{id}/invitations` с `{email}` и `Idempotency-Key` →
`201`), видит список приглашений (`GET`, только `OWNER`) и отзывает (`DELETE …/invitations/{id}` → `204`).
Email валидируется по `AsciiEmail` контракта без новой зависимости; токена в ответе нет, клиент его не
показывает и не логирует; во время `DELETING` сервер отвечает `409 WORKSPACE_DELETION_IN_PROGRESS` и это
показывается.

**Зависимости.** E8-S3 (секция на экране настроек, роль и её состояния).

**AD.** AD-11, AD-13 (нет писем и magic link со стороны клиента), AD-38, AD-39 (без секретов),
AD-48 (онлайн-мутация), AD-51.

**Файлы и пути.** `src/shared/api/client.ts` (`createWorkspaceInvitation`, `listWorkspaceInvitations`,
`revokeWorkspaceInvitation`), `src/shared/api/types.ts` (`Invitation`, `InvitationPage`),
`src/entities/workspace/model/invitationsState.ts`, `model/invitationEmail.ts` (валидатор формы
`AsciiEmail`), `model/useWorkspaceInvitations.ts`,
`src/pages/workspace-settings/model/workspaceSettingsScreenState.ts` (секция приглашений),
`ui/WorkspaceSettingsPage.tsx`, тесты `entities/workspace/model/__tests__/{invitationsState,invitationEmail,
useWorkspaceInvitations}.test.ts`, `pages/workspace-settings/model/__tests__/invitationsSection.test.ts`,
`src/shared/api/__tests__/client.test.ts`.

**Ключевые AC.**

- **Given** `email`, **When** форма проверяет его, **Then** правила ровно контрактные: длина ≤ 320, все
  символы в `\x21–\x7E`, ровно один `@`; значение **не** приводится к нижнему регистру и не переписывается
  (канонизация — серверная), доставляемость не проверяется, новой зависимости нет; отказ формы —
  типизированный код, а не `alert`.
- **Given** валидный email, **When** отправка, **Then** один `POST /workspaces/{id}/invitations` с телом
  `{email}`, заголовком `Idempotency-Key` (16…128, ULID намерения) и `Content-Type: application/json`;
  `201` добавляет приглашение в список перечитыванием; повтор после сетевого отказа идёт с тем же ключом и
  тем же телом; `409 IDEMPOTENCY_KEY_REUSED` показан, а не ретраится.
- **Given** `role = OWNER` и `heartbeat` удаления идёт (`DELETING`), **When** создание или отзыв, **Then**
  `409 WORKSPACE_DELETION_IN_PROGRESS` показывается как «workspace удаляется» (фикстура:
  `createInvitation`/`revokeInvitation` → `WORKSPACE_DELETION_IN_PROGRESS`), действие не повторяется.
- **Given** список приглашений, **Then** строки показывают `email`, `status` (`PENDING`/`ACCEPTED`/`REVOKED`/
  `EXPIRED` как есть), `expiresAt` и `createdAt`; `403` (только `OWNER`) — состояние
  `workspace-invitations-forbidden`, а не пустой список; неизвестный `status` — `Unsupported` (AD-38).
- **Given** отзыв, **When** «Отозвать», **Then** один `DELETE …/invitations/{invitationId}`; `204` (в том
  числе «уже неактивно») перечитывает список; `403`/`404`/`409` типизированы и показаны.
- **Given** ответ `201`, **Then** в нём **нет** поля с токеном приглашения (контракт: «The response never
  contains the raw claim token»); статический страж проверяет, что в срезе нет ни поля `token`, ни показа
  ссылки-приглашения; клиент не отправляет почту (нет `mailto:`, нет вызовов вне `API_ORIGIN`).
- **Given** экран, **Then** разметка содержит `workspace-invitations-list`, `workspace-invitation-row`,
  `workspace-invitation-email`, `workspace-invitation-status`, `workspace-invitation-expires`,
  `workspace-invitation-create`, `workspace-invitation-email-input`, `workspace-invitation-submit`,
  `workspace-invitation-revoke`, `workspace-invitations-empty`, `workspace-invitations-forbidden`;
  `email` не попадает в лог (AD-39).
- **Given** гейты, **Then** 0; `pages` не импортирует `shared/lib`; новых зависимостей нет; `contracts/` без
  diff.

### E8-S5 — Приём приглашения: deep link и вставка токена

**Цель.** Приглашённый открывает `notespaces://invite?token=…` (через уже установленный `expo-linking`) или
вставляет токен вручную; экран отправляет `POST /invitations/accept` с телом `{token}` и показывает
`Workspace`, в который пригласили. Токен не логируется, не сохраняется и не уходит в query; `403`/`409`/`410`
и неверная форма токена типизированы.

**Зависимости.** E8-S4 (приглашения и их состояния; приём завершает сценарий приглашения).

**AD.** AD-13 (парольная идентичность: клиент не создаёт аккаунт и не подменяет email), AD-36 (epoch),
AD-38 (коды), AD-39 (без секретов), AD-48 (онлайн), AD-50 (слои).

**Файлы и пути.** `src/shared/api/client.ts` (`acceptInvitation`), `src/shared/api/endpoints.ts`
(`invitationAcceptPath`), `src/entities/workspace/model/invitationLink.ts` (чистый разбор `{path,
queryParams}` → токен или типизированный отказ), `model/invitationAcceptState.ts`,
`model/useAcceptInvitation.ts`, `src/pages/invitation-accept/{index.ts,ui/InvitationAcceptPage.tsx,model/
invitationAcceptScreenState.ts}`, `app/invite.tsx` (единственное место с `Linking.parse`),
`app/_layout.tsx`, тесты `entities/workspace/model/__tests__/{invitationLink,invitationAcceptState,
useAcceptInvitation}.test.ts`, `pages/invitation-accept/model/__tests__/invitationAcceptScreenState.test.ts`,
`src/test/__tests__/invitationBoundary.test.ts`.

**Ключевые AC.**

- **Given** ссылка `notespaces://invite?token=<32…512>`, **When** она разбирается, **Then** чистый разбор
  принимает только путь `invite` и непустой токен длиной 32…512; `token` массивом/отсутствующий/короче 32/
  длиннее 512/с лишним путём даёт типизированный отказ (не «пустой токен»), значение не обрезается и не
  нормализуется.
- **Given** неверная ссылка, **When** приложение её открывает, **Then** экран показывает
  `invitation-invalid-token` и **не** отправляет запрос; **Given** верная, **Then** токен попадает в поле
  (`invitation-token-input`) и запрос уходит только после явного подтверждения.
- **Given** подтверждение, **When** запрос, **Then** ровно один `POST /invitations/accept` с телом `{token}`
  и `Content-Type: application/json`; токен **не** попадает в URL, в query, в `Idempotency-Key` и в заголовки
  (контракт не объявляет ключа для этой операции); `200` показывает `Workspace` (`name`, `role`) и действие
  «Открыть список workspace».
- **Given** `403`, `409`, `410`, **Then** три разных состояния: «приглашение на другой email / email не
  подтверждён» (`invitation-forbidden`), «workspace удаляется или приглашение уже использовано»
  (`invitation-conflict`, включая `WORKSPACE_DELETION_IN_PROGRESS`), «срок истёк или приглашение
  использовано» (`invitation-expired`, `410 GONE`); ни одно не повторяется автоматически.
- **Given** токен в состоянии экрана, **When** экран закрыт или запрос завершён, **Then** токен стёрт из
  состояния, не записан ни в SQLite, ни в SecureStore, ни в модульную переменную; `Select-String` по срезу
  не находит его сохранения.
- **Given** журнал и ошибки, **When** запрос падает, **Then** ни `ApiError.message`, ни лог не содержат
  токена (тест с маркерным значением); `Linking.parse` встречается ровно в одном файле — `app/invite.tsx`
  (`Select-String`), потому что чистый разбор отделён от нативного адаптера.
- **Given** пользователь не вошёл, **When** открыт deep link, **Then** экран приёма требует сессию (gate
  `app/_layout.tsx`) и не создаёт аккаунт, не меняет email и не просит пароль (AD-13).
- **Given** гейты, **Then** 0; `pages` не импортирует `shared/lib`; `expo-linking` уже в `package.json`
  (новых зависимостей нет), `contracts/` без diff.

### E8-S6 — Активный workspace и фильтр списка заметок

**Цель.** Активный workspace — выбор пользователя: в списке можно сделать workspace активным, и список
заметок читается по нему. Переключение — **фильтр**, а не lifecycle: `sync_state.cursor`, `outbox`, проекция,
контент и маркеры отзыва не сбрасываются, `wipe` не вызывается, PERSONAL остаётся и не теряется.

**Зависимости.** E8-S1 (список и роли). Заметки любого workspace уже приходят существующим pull
(`NOTE_UPSERT` не фильтруется по workspace) — второй путь данных не нужен.

**AD.** AD-24 (реплика, а не кеш), AD-30 (сессия и её единственный оркестратор), AD-37 (user scope),
AD-41 (три состояния, три владельца), AD-48 (переключение — не мутация), AD-50 (слои).

**Файлы и пути.** `src/entities/workspace/model/activeWorkspaceSelection.ts` (process-scoped выбор),
`model/useWorkspaceSelection.ts`, `model/activeWorkspaceResolve.ts` (чистая функция «выбор → PERSONAL →
`null`»), `src/entities/workspace/index.ts`, `src/pages/workspaces/ui/WorkspacesPage.tsx` (действие
«Сделать активным»), `src/pages/notes-list/ui/NotesListPage.tsx` (заголовок и переключатель),
`src/pages/notes-list/model/screenState.ts` (метка активного workspace), `app/_layout.tsx` (сброс выбора при
выходе), тесты `entities/workspace/model/__tests__/{activeWorkspaceSelection,activeWorkspaceResolve}.test.ts`,
`pages/notes-list/model/__tests__/screenState.test.ts`, `src/test/__tests__/workspaceSwitchBoundary.test.ts`.

**Ключевые AC.**

- **Given** список из PERSONAL и двух SHARED, **When** пользователь делает SHARED активным, **Then** список
  заметок читается по его `workspace_id`; **Given** возврат на PERSONAL, **Then** снова его строки; ни одного
  нового запроса за заметками переключение не требует.
- **Given** переключение, **When** оно выполняется, **Then** `sync_state.cursor`/`watermark`/
  `authorization_generation`, все строки `outbox`, `notes`, `yjs_*`, `schedules`, `occurrences`,
  `access_revocations` **не изменились** (сравнение до/после), `wipeSessionData` не вызван,
  `resetProjectionRefresher` не вызван; `workspaceSource` не превращается в `local` подменой.
- **Given** выбор и раскладка, **When** он применяется, **Then** его источник — чистая функция
  `resolveActiveWorkspace({selection, personalWorkspaceId, workspaces})`: выбранный, если он есть в списке и
  `lifecycle = READY`; иначе PERSONAL; иначе `null` (и тогда работает существующее состояние
  `workspace-missing`, а не пустой список).
- **Given** активный SHARED, **When** экран открыт, **Then** существующий жест синхронизации
  (`syncNow`, причина `gesture` — одна из `SYNC_TRIGGER_REASONS`) выполняет один прогон AD-30, чтобы строки
  нового workspace могли прийти; второго оркестратора и новой причины триггера нет.
- **Given** выбранный workspace исчез (удалён, отозван, `403`), **When** список перечитан, **Then** выбор
  сбрасывается на PERSONAL, а не остаётся «мёртвым»; PERSONAL при этом всегда остаётся доступным и не может
  быть потерян сменой выбора.
- **Given** `lifecycle ≠ READY` (`DELETING`/`TOMBSTONED`), **Then** сделать такой workspace активным нельзя:
  действие не показывается, а сохранённый выбор на него не переходит.
- **Given** экран списка, **Then** видно активный workspace (`notes-active-workspace`,
  `notes-active-workspace-label`) и вход в список workspace'ов (`notes-workspaces-open`); решения — в чистой
  функции, разметка — по словарю `testID`.
- **Given** выход из сессии, **When** `signOut`, **Then** выбор забывается вместе с проекцией (существующий
  `ProjectionSessionScope`), но это происходит **только** на выходе, а не на переключении.
- **Given** гейты, **Then** 0; схемы v7 и `SESSION_SCOPED_TABLES` не тронуты; новых таблиц и миграций нет;
  `pages` не импортирует `shared/lib`; новых зависимостей нет.

### E8-S7 — Сквозной сценарий, `[E8]` и отчёт эпика

**Цель.** Доказать эпик целиком одним прогоном на настоящей SQLite и `FakeTransport`: создать SHARED →
пригласить email → принять приглашение (второй пользователь) → увидеть workspace в списке → переименовать →
удалить (`202 DELETING`) → восстановить (`TOMBSTONED` → `200`) → убедиться, что PERSONAL и его данные не
тронуты. Затем — раздел `[E8]` в `measurements.md` и `epic-8-workspaces-final-report.md`.

**Зависимости.** E8-S5, E8-S6.

**AD.** AD-30 (порядок сессии не меняется), AD-32 (единственный путь чистки), AD-39 (без контента в логах),
AD-44 (conformance), AD-48 (онлайн-путь), AD-50 (слои).

**Файлы и пути.** `src/test/epic8/endToEnd.test.ts`, `src/test/epic8/support.ts`,
`src/test/__tests__/epic8Boundaries.test.ts`,
`_bmad-output/implementation-artifacts/measurements.md` (новый раздел `[E8]`),
`_bmad-output/implementation-artifacts/epic-8-workspaces-final-report.md`,
`_bmad-output/implementation-artifacts/evidence/E8-gates.txt`.

**Ключевые AC.**

- **Given** сценарий, **When** он прогоняется, **Then** на каждом шаге проверяется: `POST /workspaces` с
  `Idempotency-Key` и `CreateWorkspaceRequest`; приглашение создано и токена в ответе нет; приём `200`;
  workspace появился в списке; `PATCH` несёт `merge-patch+json` и `version`; `DELETE` → `202`/`DELETING`;
  `GET` показывает `TOMBSTONED`; `restore` → `200`; PERSONAL и его заметки целы.
- **Given** прогон, **Then** ни одного автоматического повтора, ни одной строки в `outbox` от этих операций,
  ни одного `POST /sync/push` с командой workspace, порядок AD-30 у существующей сессии не изменён.
- **Given** локальные таблицы, **Then** после всего сценария `notes`, `yjs_*`, `schedules`, `occurrences`,
  `sync_state`, `outbox`, `access_revocations` содержат ровно то же, что до него (кроме строк, которые
  принесли бы изменения pull; в фикстуре таких нет) — удаление workspace клиентом ничего не вычищает.
- **Given** `measurements.md`, **Then** добавлен раздел `[E8]` со стендом, дословной командой, числом
  запросов по методам, кодов (`201`/`202`/`204`/`409`/`410`), ключей идемпотентности (числом), страниц
  списка, `refresh`-событий и медианой времени; старые разделы (§ S1–S3.4, G.1, E3H.*, E4-S1…S5, `E4`,
  `Q1`, `E6`, `E7`) **не переписаны**: `git diff --numstat` по файлу даёт **0 удалений**.
- **Given** отчёт, **Then** `epic-8-workspaces-final-report.md` содержит: список стори со статусом, что
  доказано и чем, числа § `[E8]`, отклонения от спины с причиной и честный перечень того, что эпик **не**
  доказывает (Q2, вариант B, R6, awareness, поиск/вложения/E2EE/web, приёмка на устройстве, Node 22.23.4
  против 24.x спины, уборка Q16, долги E4).
- **Given** conformance, **Then** фикстура `workspaceLifecycle` исполняется (матрица `DELETING`/`TOMBSTONED`),
  а неисполнимые секции названы с причиной.
- **Given** гейты, **Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`,
  `npm run ci` — 0; `contracts/`, спина, `transport.ts`, `src/protocol/`, `package.json` без diff; новых
  зависимостей нет.

## Epic E8: инварианты и порядок

**Epic goal.** Дать workspace, участникам и приглашениям один честный путь записи — прямой REST с
`Idempotency-Key`, без очереди и без офлайна, — и при этом не завести ни одной локальной таблицы, ни второго
кеша, ни второго пути чистки данных. Роль объясняет, что можно, но авторитет остаётся у сервера; личный
workspace неприкосновенен; удаление — saga, которую клиент не отменяет; переключение workspace — фильтр, а не
потеря состояния.

**Что эпик доказывает и что нет.** Доказывает: список и создание идут по контракту с ключом идемпотентности
и без outbox; переименование/удаление/восстановление проходят `merge-patch`, `202`, `409`, `410` и не
вычищают ни строки; участники читаются и удаляются с типизированными `403`/`409`; приглашение создаётся без
токена в ответе и принимается по deep link; активный workspace — выбор, который не сбрасывает курсор и
очередь. **Не доказывает:** что серверная сага действительно доходит до `TOMBSTONED` (это backend и
фикстура); что письмо с приглашением кто-то отправляет (AD-13 — вне клиента); что участник видит чужие
изменения быстрее следующего pull; что данные отозванного workspace исчезают (это барьер E6-S5, не E8); что
экран проверен на устройстве.

### Инварианты эпика (действуют на все стори)

1. **Контракт и spine неприкосновенны.** `contracts/` (включая 1.1.0, `fixtures.yaml`, `checksums.sha256`,
   `sync-core.json`), `ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts`, `src/protocol/`,
   `package.json` — без diff. Формы и коды — из `components['schemas']`/`operations`.
2. **Онлайн — один путь (AD-48).** Мутации workspace/участников/приглашений не идут через `outbox`, не
   ставятся в очередь, не выполняются в `DEGRADED`, не повторяются автоматически. `Idempotency-Key` — там,
   где объявлен контрактом, и один на намерение; повтор — тот же ключ и то же тело.
3. **`IDEMPOTENCY_KEY_REUSED` показывается, а не ретраится.** Как и `COMMAND_ID_REUSED` в E6-S3.
4. **PERSONAL — инвариант (AD-10).** Ни одного действия удаления/передачи/приглашения для личного
   workspace; `selectPersonalWorkspace` и его коды не меняются; PERSONAL ровно один и не теряется при смене
   активного.
5. **Схема не меняется (AD-25).** v7, без новых миграций; участники и приглашения в SQLite не кешируются;
   `SESSION_SCOPED_TABLES` не меняется.
6. **Второго кеша нет (AD-51).** Онлайн-чтения без проекции — хуки с `idle/pending/error`; ответ мутации не
   кешируется; список перезапрашивается после успеха; `@tanstack` не появляется.
7. **Барьер AD-32 не переставляется.** `fence → сокеты → вычищение → команды → маркер`; `applyAccessRevoked`
   вызывается только из `ACCESS_REVOKED`; E8 не удаляет ни одной локальной строки.
8. **Epoch до применения (AD-36).** Клиент workspace-операций получает `getEpoch`; ответ старого поколения
   отбрасывается до разбора и записи; `401` — один single-flight refresh и одна переигровка.
9. **Роль — UX, авторитет — сервер (AD-11).** `403` типизирован и показан; скрытая кнопка и `403` — разные
   состояния с разными `testID`; неизвестные `role`/`kind`/`lifecycle`/`status` — `Unsupported` (AD-38).
10. **Секреты и данные не логируются (AD-39).** Ни `email`, ни токена приглашения, ни тел запросов; в
    evidence — коды и счётчики.
11. **Слои (AD-50).** Новые срезы — под первого потребителя; `pages`/`widgets` не импортируют `shared/lib`;
    `heroui-native`/`StyleSheet.create` — только в `shared/ui`; hex — только в токенах; точечное исключение
    Steiger — с причиной, `local/pages-no-shared-lib` не ослабляется.
12. **Одна стори — один коммит** `feat(E8-S<n>): …`. Нарезка коммитит только документы (`docs(E8): …`).
13. **Не ломать E1–E7.** Существующие тесты зелёные; переписанные ожидания названы с причиной.
14. **Новых зависимостей нет.** `expo-linking` уже в стеке; ULID, валидаторы и состояния — свои.

### Порядок реализации и зависимости

```text
E8-S1 (список, создание SHARED, роли, онлайн-клиент с epoch)
  ├── E8-S2 (rename, delete-saga, restore, настройки экрана)
  │     └── E8-S3 (участники)
  │           └── E8-S4 (приглашения: create/list/revoke)
  │                 └── E8-S5 (приём по deep link и вставкой токена)
  └── E8-S6 (активный workspace и фильтр списка заметок)
        └── E8-S7 (сквозной сценарий, [E8], отчёт)
```

Обоснование. S1 — единственное место, где появляется онлайн-контур и модель ролей; без него нечем решать,
какие действия показывать. S2 добавляет жизненный цикл (rename/delete/restore) и экран, на котором живут
следующие две секции. S3 и S4 — две секции одного экрана, каждая самодостаточна: участники не зависят от
приглашений. S5 завершает сценарий приглашения со стороны приглашённого и не может быть раньше S4. S6
зависит только от S1: переключение — фильтр чтения, ему не нужны ни приглашения, ни участники. S7 —
приёмка и числа, последняя по определению. `depends_on` каждой стори ссылается только на предыдущие;
forward-ссылок нет.

### Риски

1. **Вторая очередь «ради офлайна».** Соблазн поставить `POST /workspaces` в outbox ломает AD-48 и создаёт
   второй путь записи. Смягчение: инвариант 2, тест «ни одной строки `outbox`» и `Select-String` по срезам.
2. **Кеш вместо хука.** «Запомним список в модуле» нарушает AD-51 и показывает устаревшие роли. Смягчение:
   AC на перечитывание и отсутствие кеш-структур.
3. **Молчаливый ретрай мутации.** Повтор с другим ключом — уже другая операция, и `IDEMPOTENCY_KEY_REUSED`
   теряет смысл. Смягчение: AC «тот же ключ и то же тело», тест на два запроса с одним ключом.
4. **Чистка данных «заодно».** Соблазн удалить строки workspace после `202` ломает AD-32 и оставляет
   полусостояние. Смягчение: AC с `COUNT(*)`/дайджестом до/после и стражем «один вызывающий
   `applyAccessRevoked`».
5. **Второй источник статуса.** Читать `lifecycle` ещё и из pull — значит иметь два состояния одного
   workspace. Смягчение: единственный источник — `GET /workspaces/{id}`; `changes.ts` не меняется.
6. **Отмена саги «для удобства».** Кнопка «отменить удаление» противоречит и контракту, и фикстуре.
   Смягчение: AC «в модели и разметке такой операции нет».
7. **Токен приглашения утечёт.** В лог, в URL, в состояние после закрытия. Смягчение: AC с маркерным
   токеном, страж «`Linking` только в маршруте», запрет сохранения.
8. **«Скопировать ссылку» из UI.** Контракт не возвращает токен — такая кнопка была бы ложью. Смягчение:
   Приложение B, п. 3 и AC S4 «нет поля `token`, нет показа ссылки».
9. **`403` спрятанный за ролью.** Пользователь с `MEMBER` не понимает, почему действия нет. Смягчение:
   два разных состояния и два `testID` (`workspace-…-forbidden` против отсутствующей кнопки).
10. **Переключение workspace как «сброс».** Вызов `wipe`/`reset` «на всякий случай» уничтожает очередь и
    курсор. Смягчение: AC S6 со счётчиками до/после и проверкой, что `wipe` не вызван.
11. **Новый срез ради одного потребителя.** `fsd/insignificant-slice` будет ругаться. Смягчение: точечное
    исключение на срез с причиной (прецедент — E6-S8, E7-S5), а не отключение правила на слой.
12. **Числа вместо замера.** «Столько запросов» без прогона — не число. Смягчение: AC S7 требует стенд,
    дословную команду и медиану, а отсутствие числа называет, а не оценивает.

## Приложение A. Числа и факты, которые эпик не выдумывает

| Что | Значение | Где живёт |
| --- | --- | --- |
| `Workspace.kind` | `PERSONAL` \| `SHARED` | `openapi.yaml` `components.schemas.Workspace` |
| `Workspace.lifecycle` | `READY` \| `DELETING` \| `TOMBSTONED` | там же |
| `Workspace.role` | `OWNER` \| `MEMBER` | там же |
| `Workspace.name` | 1…120 | `Workspace`, `CreateWorkspaceRequest`, `PATCH`-тело |
| `Workspace.version` | целое ≥ 1; растёт за metadata-мутацию | `Workspace`, `PATCH`-тело, `?version`, `restore`-тело |
| `CreateWorkspaceRequest` | `{ id: Ulid, name }`, `additionalProperties: false` | `openapi.yaml` |
| `PATCH /workspaces/{id}` | `application/merge-patch+json`, обязательны `name` и `version` | `openapi.yaml` |
| `DELETE /workspaces/{id}` | `?version` обязателен, ответ `202` + `Workspace` | `openapi.yaml` |
| `POST /workspaces/{id}/restore` | тело `{version}`, `Idempotency-Key`; `200`, `403`, `404`, `409`, `410`, `422`, `503` | `openapi.yaml` |
| `GET /workspaces/{id}/members` | `{ items }`, `404`; `403` контракт **не** объявляет | `openapi.yaml` |
| `DELETE /workspaces/{id}/members/{userId}` | `204`, `403`, `404`, `409`, `503`; владельца удалить нельзя | `openapi.yaml` |
| `GET /workspaces/{id}/invitations` | `{ items }`, только `OWNER`, `403`, `404`, `409` | `openapi.yaml` |
| `POST /workspaces/{id}/invitations` | тело `{email}`, `Idempotency-Key`, `201`; **токен не возвращается** | `openapi.yaml` |
| `DELETE /workspaces/{id}/invitations/{id}` | `204` («revoked or already inactive»), `403`, `404`, `409` | `openapi.yaml` |
| `POST /invitations/accept` | тело `{token}`, `200` + `Workspace`, `403`, `409`, `410`; `Idempotency-Key` не объявлен | `openapi.yaml` |
| `Idempotency-Key` | 16…128, «ULID/UUID-style», повтор с другими байтами → `409` | `components.parameters.IdempotencyKey` |
| `AsciiEmail` | `format: email`, `maxLength: 320`, pattern `^[\x21-\x7E]+$`, канонизация ASCII lower — серверная | `components.schemas.AsciiEmail` |
| `Invitation.status` | `PENDING` \| `ACCEPTED` \| `REVOKED` \| `EXPIRED` | `components.schemas.Invitation` |
| `token` приёма | строка 32…512 | `POST /invitations/accept` requestBody |
| `limit` списка | 1…100, по умолчанию 50 (контракт); клиент берёт `PROJECTION_PAGE_SIZE = 100` | `components.parameters.Limit`, `client.ts:87` |
| Предел прохода | `PROJECTION_MAX_PAGES = 1000` | `shared/lib/sync/projection.ts:44` |
| Коды | `FORBIDDEN`, `CONFLICT`, `WORKSPACE_DELETION_IN_PROGRESS`, `IDEMPOTENCY_KEY_REUSED`, `GONE`, `VALIDATION_FAILED` | `errors.ts:48–70`, `Problem.code` |
| Матрица `DELETING` | данные/тикеты — `CONFLICT`; приглашения/restore — `WORKSPACE_DELETION_IN_PROGRESS`; `ownerGetStatus` — `ALLOWED`; после `TOMBSTONED` restore — `ALLOWED` | `contracts/fixtures.yaml:95–109` |
| Сессия: `getEpoch`, один refresh | epoch читается в момент ответа; `401` → один refresh + одна переигровка | AD-36, `client.ts:1206–1224`, `:1347–1361` |
| Причина триггера «жест» | `gesture` (в `SYNC_TRIGGER_REASONS`) | `shared/lib/sync/session.ts:89–95` |
| Схема клиента до/после эпика | v7 → v7 (без новых миграций) | `migrations/index.ts`, E7-S1 |
| Лимиты контента | документ `524 288`, апдейт `921 600`, кадр `1 048 576`, awareness `16 384` | `sync-core.json`, `PROTOCOL_LIMITS` — не меняются |
| Baseline нарезки | `e48de553ee1139a72b4546e110c04d556bcfae43` | `git rev-parse HEAD` |

## Приложение B. Что остаётся вне объёма

Каждый пункт назван с причиной, а не умолчанием.

1. **Checklist-редактор (R6).** Добавление, удаление, переименование и порядок пунктов и схема `items` —
   отдельный эпик; E8 не касается документа заметки вовсе.
2. **Q2 — серверная чистка `Y.Doc`, надгробия и клиентский rebase.** Уровень поколений и объёма документа
   (AD-35), а не workspace; в клиенте нет ни строки, которая бы её изображала.
3. **Вариант B — durable delete set (контракт 1.2.0).** Расширение payload `DURABLE_STATE_VECTOR`; удаление
   в Yjs по-прежнему не подтверждается, DS-строка живёт `acked = 0` до смены generation.
4. **Долги E4, которые эпик не закрывает:** исход применения апдейта в мосте (`applyState: (bytes) => void`
   теряет типизированный отказ) и цена проверки предела документа (полное кодирование на каждую правку).
   Оба названы в `deferred-work.md` и остаются за редактором.
5. **Уборка Q16-хвоста** (`transport.ts` с двойной кодировкой комментариев, лишние пакеты шаблона) —
   отдельная работа перед следующим нативным релизом; правка `transport.ts` запрещена границей эпика.
6. **Awareness и курсоры соавторов.** Протокол поддерживает, UI не делается: R7 — про сходимость.
7. **Поиск, вложения, E2EE, web/PWA.** Deferred спины: поиск — вместе с индексацией, вложения — parent
   AD-16, E2EE — отдельная архитектура ключей, web/PWA — отдельный репозиторий.
8. **Приёмка на устройстве и эмуляторе.** E8 доказывается на хосте, настоящей SQLite и `FakeTransport`;
   ни одного кадра, жеста и таймера устройства в доказательствах нет. Deep link на устройстве не
   проверяется — проверяется чистый разбор и тонкий адаптер.
9. **Node 22.23.4 против 24.x спины.** Все числа и прогоны этого эпика сняты на том же стенде, что § `[E6]`
   и § `[E7]` (Node `v22.23.4`), тогда как спина закрепляет Node 24.x (минимум 24.3). Расхождение
   названо, а не исправлено: смена Node — отдельное решение (AR12, Q-2) и не входит в нарезку эпика.
10. **Запоминание активного workspace между рестартами.** Потребовало бы вперёд-миграции (новая таблица или
    колонка) ради одного значения; нужда не доказана, а схема объявлена неизменной (AR7). Следствие
    названо честно: после холодного старта активным будет PERSONAL, пока пользователь не выберет снова.
    Это не «эвристика первого», а явное состояние по умолчанию.
11. **Отправка писем и magic link.** AD-13: клиент не отправляет почту и не инициирует magic link. Токен
    приглашения приходит приглашённому **вне приложения**; контракт 1.1.0 не возвращает его владельцу,
    поэтому «скопировать ссылку в UI» невозможно, и такая кнопка не появляется. Приём — только по ссылке
    извне или вставкой токена.
12. **Передача владения и гранулярные роли.** Контракт 1.1.0 не описывает transfer; AD-11 — две роли.
13. **Офлайн-очередь для workspace/участников/приглашений.** AD-18/AD-48: только онлайн.
14. **Логирование тел запросов, email и токенов.** Запрещено AD-39; в evidence только коды и счётчики.

## Validation summary (шаг 4 скилла)

| Проверка | Результат |
| --- | --- |
| Каждый FR1–FR10 покрыт хотя бы одной стори | Да: FR Coverage Map, пустых ячеек нет |
| NFR1–NFR10 покрыты | Да: гейты, тесты без сети, границы, числа, слои, стенд, честность — в AC каждой стори |
| AR1–AR12 покрыты | Да: таблица покрытия AR |
| Нет forward-зависимостей | Да: S1 → S2 → S3 → S4 → S5; S1 → S6; {S5, S6} → S7; `depends_on` ссылается только на предыдущие |
| S1 — фундамент и не оставляет «полу-workspace» | Да: список, создание, роли и онлайн-клиент с epoch появляются до жизненного цикла |
| Каждая стори самодостаточна и оставляет репозиторий зелёным | Да: свои AC, файлы, команды; движок проверяется отдельно, экран приходит со своим состоянием |
| AC не ослаблены против спины и контракта | Да: `202`/`DELETING`/`409`/`410`, `merge-patch` с версией, `Idempotency-Key` там, где объявлен, PERSONAL, роли, `Unsupported`, барьер AD-32 |
| DB/entity creation | Новых таблиц и миграций нет вовсе — схема остаётся v7 (AR7) |
| Числа совпадают с контрактом/спиной | Да: 1…120, 320, 16…128, 32…512, 1…100, 1000, ≥ 1; новых чисел нет |
| Объём не шире контракта 1.1.0 | Да: операции `/workspaces*` и `/invitations/accept`; transfer, гранулярные роли, офлайн названы вне объёма |
| Новых зависимостей и правок контракта нет | Да: AR12, инвариант 1 |
| Старые ожидания, которые обязаны измениться, названы | Да: `useActiveWorkspace` (клиент с `getEpoch`), public API `entities/workspace` (расширяется), `screenState` списка (метка активного workspace), `steiger.config.ts` (точечные исключения) |
| Epic independence | Да: E8 не требует следующих эпиков; E1–E7 после него работают без изменений |
| File churn | Сознательно: один экран настроек (`pages/workspace-settings`) ведут три стори (S2, S3, S4) — это один и тот же компонент end-to-end, а не churn между эпиками |
| Starter template | Не применяется: приложение собрано эпиками 1–7 |
| Никакого кода в нарезке | Да: только `epics.md` и семь файлов стори |
| UX | UX-контракта нет; UX-DR не выводятся; экраны описаны состояниями и `testID`, а не макетами |
| Долги названы честно | Да: Приложение B, пункты 1–14 (R6, Q2, вариант B, E4-долги, Q16, awareness, поиск/вложения/E2EE/web, устройство, Node 22.23.4, рестарт-выбор, письма, transfer, офлайн, логи) |

Меню шага 4 взято как **C** (автономный режим задачи). `workflow.on_complete` пуст. Следующий навык по
каталогу — `bmad-sprint-planning`; эта нарезка его не запускает.
