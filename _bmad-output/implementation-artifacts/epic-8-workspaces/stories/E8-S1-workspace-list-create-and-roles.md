---
story: E8-S1
epic: E8
title: "Список workspace, создание SHARED и модель ролей: первый онлайн-контур AD-48"
status: ready
baseline_commit: e48de553ee1139a72b4546e110c04d556bcfae43
depends_on: []
ad: [AD-10, AD-11, AD-24, AD-36, AD-38, AD-48, AD-50, AD-51]
requirements: [FR1, FR2, FR3, FR10, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, AR1, AR2, AR3, AR6, AR7, AR8, AR9, AR10, AR11]
---

# E8-S1 — Список workspace, создание SHARED и модель ролей: первый онлайн-контур AD-48

## Цель

Сделать так, чтобы пользователь увидел **все** свои workspace'и и мог создать общий, а клиент приобрёл
первый путь записи, который не проходит через `outbox`. Сегодня список читается только чтобы найти **один**
личный workspace: `resolvePersonalWorkspace` (`src/shared/lib/sync/projection.ts:257–288`) собирает страницы
и выбрасывает всё, что не `PERSONAL + READY`, `selectPersonalWorkspace` (`:227–248`) возвращает ошибку на
нуле и на двух; создать workspace нечем — в `ApiClient` нет ни одной мутации
(`src/shared/api/client.ts:188–299`), а `projectionPaths` (`src/shared/api/endpoints.ts:56–61`) знает только
`GET /workspaces` и `GET /workspaces/{id}/notes`.

Три правила фиксируются именно здесь, потому что позже их нарушить уже нельзя:

1. **Мутация workspace — прямой REST с `Idempotency-Key`.** Не в `outbox`, не в очередь, не офлайн, не с
   автоматическим повтором (AD-48). Ключ генерируется **один раз на намерение** и переиспользуется при
   повторе вместе с телом; `IDEMPOTENCY_KEY_REUSED` показывается, а не ретраится.
2. **Список не кешируется.** Ни в SQLite, ни в модульной переменной, ни в TanStack Query (AD-51). Ответ
   живёт в React-состоянии экрана с явными `idle/pending/error`, а после успешной мутации список
   перечитывается.
3. **`kind`/`role`/`lifecycle` превращаются в одну чистую функцию возможностей.** Для `PERSONAL` в ней нет
   ни переименования, ни удаления, ни восстановления, ни участников, ни приглашений (AD-10). Неизвестное
   значение enum — `Unsupported`, а не «сойдёт за MEMBER» (AD-38).

## User story

Как пользователь, я хочу видеть все свои рабочие области, включая личную и общие, и создавать новую общую
область с именем, — чтобы приглашать в неё людей и раскладывать заметки по областям, а не жить в одной
личной, которую нельзя ни удалить, ни передать.

## Acceptance Criteria

**AC1 — Список читается как список: все страницы, порядок, предел прохода.**
**Given** сервер отдаёт две страницы `GET /workspaces` (100 и 3 элемента),
**When** экран списка открывается,
**Then** выполняются ровно два запроса: `GET /workspaces?limit=100` и `GET /workspaces?limit=100&cursor=…`,
сбор идёт до `nextCursor: null`, порядок элементов сохранён, дубликаты `id` отбрасываются,
**And** `limit` берётся из существующей константы `PROJECTION_PAGE_SIZE` (`src/shared/api/client.ts:87`),
второго литерала «100» не появляется,
**And** **Given** сервер вернул тот же непустой `nextCursor`, **Then** проход прекращается типизированным
отказом на границе `PROJECTION_MAX_PAGES = 1000` (`src/shared/lib/sync/projection.ts:44`) — запросов
становится ровно 1000, а не бесконечное число, и в состоянии списка виден отказ, а не вечная загрузка.

**AC2 — Список не кешируется нигде (AD-51).**
**Given** список уже прочитан,
**When** экран монтируется заново (повторный вход в него),
**Then** запрос `GET /workspaces` выполняется снова, а не берётся из памяти,
**And** ответ не записывается ни в SQLite, ни в модульную переменную, ни в `globalThis`: повторный
`useWorkspaceList` начинает с состояния `loading`,
**And** каждый ответ мутации используется своим вызовом, а не складывается в кеш; список после успеха
перечитывается запросом, а не патчится локально,
**And** в `package.json` нет `@tanstack/query` и любого другого клиентского кеша HTTP — и не появляется.

**AC3 — Создание SHARED: тело, ключ, ответ.**
**Given** форма создания с именем «Дача»,
**When** пользователь подтверждает,
**Then** уходит ровно один `POST /workspaces` с `Content-Type: application/json` и телом, которое является
`CreateWorkspaceRequest` контракта: `id` — ULID (26 символов, `^[0-9A-HJKMNP-TV-Z]{26}$`, сгенерирован
клиентом через `shared/lib/core/ulid` **один раз**) и `name` длиной 1…120; других полей в теле нет
(`additionalProperties: false`),
**And** заголовок `Idempotency-Key` присутствует и имеет длину 16…128,
**And** ответ `201` разбирается как `Workspace` (проверяется форма: `id`, `kind`, `lifecycle`, `name`,
`role`, `ownerId`, `version`, `createdAt`, `updatedAt`), список перечитывается, форма очищается,
**And** **Given** сервер ответил `422 VALIDATION_FAILED`, **Then** форма показывает типизированный отказ,
имя не подменяется и не обрезается клиентом.

**AC4 — Повтор — только тот же ключ и то же тело; `IDEMPOTENCY_KEY_REUSED` не ретраится.**
**Given** первый `POST /workspaces` не дошёл (сеть),
**When** пользователь нажимает «Повторить»,
**Then** уходит **тот же** `Idempotency-Key` и **то же** тело: `id` и `name` не перегенерируются,
**And** новый ключ создаётся только для нового намерения — после успеха или после нового ввода имени, а не
на каждую попытку,
**And** **Given** сервер всё же ответил `409 IDEMPOTENCY_KEY_REUSED` (код контракта), **Then** состояние
показывает этот код, автоматического повтора и «тихой» смены ключа нет: клиент не пытается обойти отказ.

**AC5 — Ни `outbox`, ни авторетрая (AD-48).**
**Given** создание выполняется,
**When** запрос падает по сети или получает `429`/`503`,
**Then** выполняется ровно **одна** попытка: `shouldRetry` (`src/shared/api/retry.ts:28–29`) ретраит только
`GET`, и это поведение не меняется,
**And** в таблице `outbox` не появляется ни одной строки (сравнение `COUNT(*)` до/после), ни одного
`POST /sync/push` с командой workspace не отправляется,
**And** `Select-String` по новым файлам среза не находит ни `outbox`, ни `enqueue`, ни `CREATE_WORKSPACE`
как типа команды,
**And** **Given** сессия `DEGRADED` или `REJECTED`, **Then** создание не начинается вовсе: чистая модель
даёт состояние «нужна сеть», кнопка не отправляет запрос.

**AC6 — Epoch и ровно один refresh (AD-36).**
**Given** `POST /workspaces` в полёте,
**When** поколение сессии меняется (явный выход или вход другим пользователем),
**Then** ответ **не применяется**: ни элемента в списке, ни состояния успеха, ни сообщения об ошибке от
чужого поколения,
**And** клиент, которым пользуются workspace-операции, получает `getEpoch` (сегодня `useActiveWorkspace`
собирает `createApiClient` без него — `src/entities/workspace/model/useActiveWorkspace.ts:65–74`), и
проверка идёт тем же приёмом, что у тикета: epoch фиксируется до запроса, сверяется до разбора
(`src/shared/api/client.ts:1347–1361`),
**And** **Given** `401`, **Then** один single-flight refresh (`onUnauthorized`) и ровно одна переигровка
**с тем же** `Idempotency-Key` и тем же телом; второго refresh нет, третьей попытки нет.

**AC7 — Роли и PERSONAL: одна чистая функция, никакого маппинга.**
**Given** `Workspace` из контракта,
**When** считается `workspaceCapabilities`,
**Then** `kind = PERSONAL` даёт `canRename: false`, `canDelete: false`, `canRestore: false`,
`canManageMembers: false`, `canInvite: false`, `canCreateNotes: true`,
**And** `SHARED + OWNER` даёт все шесть `true`, `SHARED + MEMBER` — только `canCreateNotes: true`,
**And** **Given** неизвестный `role`, `kind` или `lifecycle`, **Then** результат — `capabilities.kind ===
'unsupported'` со всеми действиями `false` и явной причиной, а не «сойдёт за MEMBER» или «сойдёт за OWNER»
(AD-38),
**And** в разметке экрана для `PERSONAL` нет ни одной кнопки удаления/переименования/приглашения — их не
«прячут через `disabled`», их просто нет, что проверяется статическим стражем по словарю `testID`.

**AC8 — PERSONAL не теряется и не переопределяется.**
**Given** база и проекция как после E1–E7,
**When** открыт список,
**Then** `selectPersonalWorkspace`, `WORKSPACE_ERROR_CODES`, `WORKSPACE_MISSING`, `WORKSPACE_AMBIGUOUS` не
изменены (файл `src/shared/lib/sync/projection.ts` в части резолва — без diff по смыслу и без правки
поведения), их тесты зелёные,
**And** личный workspace показан отдельной строкой с пометкой (`workspace-row-personal`), общие — своими
строками (`workspace-row-shared`),
**And** **Given** доступных workspace'ов ноль, **Then** состояние `workspaces-empty` с объяснением, а не
ошибка и не пустой экран,
**And** `workspaceSource` (`server`/`local`) и `ActiveWorkspaceView` не переопределяются: новый список —
отдельное состояние, а не замена активного workspace.

**AC9 — Слои, границы, гейты, логи.**
**Given** полный прогон,
**When** гоняют гейты,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** `contracts/`, `ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts`, `src/protocol/`, `package.json`
— без diff; новых зависимостей нет,
**And** `pages/notes-list` и `pages/workspaces` не импортируют `shared/lib` (`local/pages-no-shared-lib` не
ослаблен); `heroui-native` и `StyleSheet.create` встречаются только в `src/shared/ui`; hex — только в токенах,
**And** если `fsd/insignificant-slice` срабатывает на новом срезе — в `steiger.config.ts` появляется
точечное исключение с причиной (прецедент — E6-S8, E7-S5), а не отключение правила на слой,
**And** в логах и в отчёте нет тел запросов и адресов email (AD-39): только идентификаторы, коды и счётчики.

## Файлы/пути

**Где именно сегодняшнее поведение отсутствует (проверено по коду):**

- `src/shared/api/endpoints.ts:56–61` — `projectionPaths` = `{ workspaces: '/workspaces', notes(workspaceId) }`.
  Ни `GET /workspaces/{id}`, ни `POST /workspaces` не выражены; пути собираются только в этом файле.
- `src/shared/api/client.ts:188–299` — интерфейс `ApiClient`: одиннадцать методов, среди них
  `listWorkspaces` (страница) и ни одной мутации. `createWorkspace` отсутствует; полного прохода по страницам
  для **списка** тоже нет — `resolvePersonalWorkspace` (`src/shared/lib/sync/projection.ts:257–288`) ходит по
  страницам только чтобы найти один личный.
- `src/shared/api/client.ts:1129–1149` — `buildHeaders`: `Accept`, произвольные заголовки и жёсткий
  `Content-Type: application/json` при теле. Передать `Idempotency-Key` можно (заголовки проходят), но
  отдельного места, где ключ рождается и живёт, нет вовсе.
- `src/shared/api/retry.ts:28–29` — `shouldRetry(method, failure) => method === 'GET' && failure.retryable`.
  Авторетрая `POST` нет и он не должен появиться.
- `src/shared/api/errors.ts:48–70` — `PROBLEM_CODES` содержит `FORBIDDEN`, `CONFLICT`,
  `WORKSPACE_DELETION_IN_PROGRESS`, `IDEMPOTENCY_KEY_REUSED`, `GONE`, `VALIDATION_FAILED`: новый словарь
  кодов не нужен, `Unsupported` уже выражен через `'UNSUPPORTED'` в `ClientProblemCode` (`errors.ts:33`).
- `src/entities/workspace/index.ts:14–30` — публичный API среза: `createInitialActiveWorkspaceView`,
  `isProjectionEnabled`, `PROJECTION_ENABLED_SESSION_STATE`, `shouldResetProjection`,
  `toActiveWorkspaceView`, `getProjectionRefresher`, `resetProjectionRefresher`, `useActiveWorkspace`.
  Списка, ролей и возможностей здесь нет.
- `src/entities/workspace/model/types.ts:29–48` — `ActiveWorkspaceView` без списка; `:57–64` —
  `ActiveWorkspaceAuth` (`getAccessToken`, `refreshAccess`, `getEpoch`) — то, что нужно клиенту, уже есть.
- `src/entities/workspace/model/useActiveWorkspace.ts:65–74` — клиент собирается с `transport`, `apiOrigin`,
  `getAccessToken`, `onUnauthorized`; `getEpoch` **не передаётся** (его использует только
  `createRealtimeTicket`, `src/shared/api/client.ts:1347–1361`).
- `app/_layout.tsx:129–148` — `Stack.Protected` перечисляет `index`, `note/[noteId]`,
  `note/[noteId]/schedule`, `dev-seed`, `dev-content`, `sign-in`. Маршрута `/workspaces` нет.
- `src/pages/notes-list/ui/NotesListPage.tsx:471–601` — разметка списка: заголовок, корзина, статус
  синхронизации. Входа в список workspace'ов нет.
- `src/shared/lib/sync/projection.ts:227–248` — резолв личного workspace; эта стори его **не** меняет
  (AC8), а новый список читается отдельным проходом.

**Новые и изменяемые файлы:**

- `src/shared/api/endpoints.ts` — `projectionPaths.workspace(workspaceId)` (путь `/workspaces/{id}`), без
  второго литерала `/workspaces`.
- `src/shared/api/client.ts` — `createWorkspace(input)`, `listAllWorkspaces(input)`; оба берут `getEpoch` из
  опций клиента и отбрасывают ответ старого поколения типизированным результатом.
- `src/shared/api/types.ts` — `CreateWorkspaceInput` (id, name, idempotencyKey), `WorkspaceList`.
- `src/shared/api/index.ts` — ре-экспорт нового.
- `src/entities/workspace/model/workspaceCapabilities.ts` — новый: чистая функция возможностей и
  `Unsupported`.
- `src/entities/workspace/model/workspaceListState.ts` — новый: чистое ядро списка
  (`loading | ready | empty | error | unsupported`), сбор страниц, отказ на `PROJECTION_MAX_PAGES`.
- `src/entities/workspace/model/workspaceApi.ts` — новый: сборка `createApiClient` для workspace-операций,
  включая `getEpoch: () => auth.getEpoch()`.
- `src/entities/workspace/model/useWorkspaceList.ts`, `model/useCreateWorkspace.ts` — новые хуки.
- `src/entities/workspace/index.ts` — публичный API среза расширяется.
- `src/pages/workspaces/index.ts`, `model/workspacesScreenState.ts`, `ui/WorkspacesPage.tsx` — новый экран.
- `app/workspaces.tsx` — маршрут; `app/_layout.tsx` — регистрация в `Stack.Protected`.
- `src/pages/notes-list/ui/NotesListPage.tsx` — кнопка-вход `notes-workspaces-open`.
- `steiger.config.ts` — только если правило попросит: точечное исключение на срез с причиной.
- Тесты: `src/entities/workspace/model/__tests__/workspaceCapabilities.test.ts`,
  `workspaceListState.test.ts`, `useCreateWorkspace.test.ts`, `src/shared/api/__tests__/client.test.ts`
  (раздел workspaces), `src/pages/workspaces/model/__tests__/workspacesScreenState.test.ts`,
  `src/test/__tests__/workspaceBoundary.test.ts` (статический страж разметки и границ).

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/entities/workspace
npx vitest run src/shared/api
npx vitest run src/pages/workspaces
npx vitest run
npm run ci
```

Путь один и `limit` не выдуман (AC1, AC3):

```text
Select-String -Path src\shared\api\endpoints.ts -Pattern "workspaces|workspace\("
Select-String -Path src\shared\api\client.ts -Pattern "PROJECTION_PAGE_SIZE|createWorkspace|listAllWorkspaces"
```

Ключ идемпотентности и его повтор (AC3, AC4, AC6):

```text
Get-ChildItem src -Recurse -Include *.ts,*.tsx | Select-String -Pattern "Idempotency-Key"
Get-ChildItem src\entities\workspace -Recurse -Include *.ts | Select-String -Pattern "getEpoch"
```

Первая команда обязана находить новые места ровно там, где объявлен ключ (клиент + срез действия), и не
находить его в `shared/lib/sync`. Вторая — что клиент workspace-операций получает `getEpoch`.

Ни `outbox`, ни авторетрая (AC5):

```text
Get-ChildItem src\entities\workspace,src\pages\workspaces -Recurse -Include *.ts,*.tsx | Select-String -Pattern "outbox|enqueue|CREATE_WORKSPACE"
Get-ChildItem src\entities\workspace\model -Include *.ts | Select-String -Pattern "retry|attempt"
```

Первая обязана быть пустой. Вторая — не содержать собственного цикла повторов.

Слои и границы разметки (AC7, AC9):

```text
Get-ChildItem src\pages\workspaces -Recurse -Include *.ts,*.tsx | Select-String -Pattern "shared/lib"
Get-ChildItem src\pages\workspaces,src\entities\workspace -Recurse -Include *.ts,*.tsx | Select-String -Pattern "heroui-native|StyleSheet.create"
Get-ChildItem src\pages\workspaces,src\entities\workspace -Recurse -Include *.ts,*.tsx | Select-String -Pattern "#[0-9a-fA-F]{3,8}"
```

Все три обязаны быть пустыми (первая — потому что решение принимает слой сущности, вторая и третья — потому
что цвет и кит живут только в `shared/ui` и токенах).

Диф границ:

```text
git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
```

## Вне объёма

Переименование, удаление и восстановление — E8-S2 (`PATCH`/`DELETE`/`restore` здесь не появляются). Участники
— S3, приглашения — S4, приём приглашения — S5. Активный workspace и фильтр списка заметок — S6: эта стори
показывает список и создаёт workspace, но не меняет то, какие заметки читает `notes-list`.
`GET /workspaces/{id}` как источник `lifecycle` — S2. Ни одной новой таблицы, миграции или колонки (схема
остаётся v7); `SESSION_SCOPED_TABLES` не меняется. Правки `src/shared/lib/sync/changes.ts` (виды
`WORKSPACE_UPSERT`/`MEMBERSHIP_UPSERT` остаются `classified`), `src/shared/api/transport.ts`, `contracts/`,
спины, `src/protocol/`, `package.json`. Новые зависимости (в том числе UI-киты, email/date-валидаторы,
менеджеры состояния). Передача владения и перенос заметки между workspace — контракт 1.1.0 их не описывает
(AD-22). Опрос статуса таймером — S2 и только через существующие триггеры.

Долги, которые эта стори **не** закрывает и не прячет: Q2 (серверная чистка `Y.Doc` и клиентский rebase);
durable delete set (вариант B, контракт 1.2.0); редактор checklist (R6); awareness; поиск, вложения, E2EE,
web/PWA; приёмка на устройстве (в том числе deep link — он появится в S5); уборка Q16-хвоста
(`transport.ts`, пакеты шаблона); расхождение стенда (Node 22.23.4 против 24.x спины) — отдельное решение.

## Ссылки на AD

- **AD-48** — онлайн-мутации не проходят через outbox: workspace, участники и приглашения — прямой REST с
  `Idempotency-Key`, повтор только с тем же ключом и телом, `DEGRADED` не выполняет их. Здесь это
  превращается в два теста: «ни одной строки outbox» и «ровно одна попытка на сеть/429/503».
- **AD-10** — personal workspace — инвариант: для `PERSONAL` нет удаления, передачи и приглашений, сама
  защита на сервере. Здесь это `workspaceCapabilities`, где действия личного workspace отсутствуют, а не
  «выключены визуально».
- **AD-11** — две роли: `OWNER` управляет workspace и участниками, `MEMBER` создаёт и редактирует заметки;
  роль — UX, авторитет у сервера. Здесь это `SHARED+OWNER`/`SHARED+MEMBER` в одной чистой функции и
  требование не маппить `403` в «нет действия» (это придёт в S3/S4).
- **AD-51** — библиотеки кеша запросов не вводим: для онлайн-чтений без проекции — обычные хуки с явными
  состояниями, ответ мутации не кешируется. Здесь это AC2 и отсутствие `@tanstack` в `package.json`.
- **AD-36** — сессия и epoch: ответ старого поколения отбрасывается до применения, `401` — один
  single-flight refresh и одна переигровка. Здесь это AC6 и передача `getEpoch` в клиент workspace-операций.
- **AD-38** — ошибки типизированы, неизвестное не поддерживается: `Unsupported` на незнакомый
  `role`/`kind`/`lifecycle`, коды из `Problem.code`, а не строка.
- **AD-24** — клиент — реплика, а не кэш: список читается из сервера, но живёт в состоянии экрана; эта стори
  не пишет его в SQLite и не подменяет `ActiveWorkspaceView`.
- **AD-50** — слои: `shared/api` — транспорт, `entities/workspace` — модель и хуки, `pages/workspaces` —
  экран; публичные API через `index.ts`; `local/pages-no-shared-lib` не ослабляется.

## Задачи (чеклист)

- [ ] `projectionPaths.workspace(id)`; второй литерал `/workspaces` не появляется.
- [ ] `createWorkspace` в `ApiClient`: `POST /workspaces`, тело `CreateWorkspaceRequest`, `Idempotency-Key`
      из входа, разбор `201` по форме `Workspace`, отказ старого поколения по `getEpoch`.
- [ ] `listAllWorkspaces`: все страницы до `nextCursor: null`, `limit = PROJECTION_PAGE_SIZE`, предел
      `PROJECTION_MAX_PAGES`, дедупликация по `id`.
- [ ] `workspaceCapabilities`: PERSONAL/OWNER/MEMBER/Unsupported — одна чистая функция, без веток по месту.
- [ ] `workspaceListState`: `loading | ready | empty | error | unsupported`, single-flight одного прохода.
- [ ] `workspaceApi`: сборка клиента с `getEpoch: () => auth.getEpoch()`.
- [ ] Хуки `useWorkspaceList`, `useCreateWorkspace`: ключ живёт намерение, тело не пересобирается.
- [ ] Страница `pages/workspaces` + маршрут `app/workspaces.tsx` + вход из списка заметок; `testID`
      словарь: `workspaces-screen`, `workspaces-list`, `workspace-row`, `workspace-row-personal`,
      `workspace-row-shared`, `workspace-role-badge`, `workspace-create-open`, `workspace-create-name`,
      `workspace-create-submit`, `workspaces-empty`, `workspaces-error`, `workspace-unsupported`.
- [ ] Тесты: страницы и предел, create-тело и ключ, «тот же ключ и то же тело» на повторе, `409
      IDEMPOTENCY_KEY_REUSED` без повтора, ни одной строки `outbox`, ровно одна попытка, epoch-отказ, один
      refresh и переигровка, PERSONAL/OWNER/MEMBER/Unsupported.
- [ ] Статический страж `workspaceBoundary`: разметка по словарю, отсутствие `shared/lib`, `heroui-native`,
      `StyleSheet.create`, hex.
- [ ] Гейты 0; границы без diff. Коммит `feat(E8-S1): …` делает разработчик стори.

## Отчёт по сборке
