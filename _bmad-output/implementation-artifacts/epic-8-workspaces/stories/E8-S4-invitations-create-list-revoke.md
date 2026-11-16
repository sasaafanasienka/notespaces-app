---
story: E8-S4
epic: E8
title: "Приглашения: создание с Idempotency-Key, список владельца и отзыв — без токена в ответе"
status: done
baseline_commit: e48de553ee1139a72b4546e110c04d556bcfae43
depends_on: [E8-S3]
ad: [AD-11, AD-13, AD-18, AD-36, AD-38, AD-39, AD-48, AD-50, AD-51]
requirements: [FR1, FR2, FR4, FR5, FR7, FR10, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, AR1, AR2, AR3, AR5, AR6, AR7, AR8, AR9, AR10, AR11, AR12]
---

# E8-S4 — Приглашения: создание, список владельца и отзыв

## Цель

Дать владельцу общий сценарий приглашения: создать приглашение на email
(`POST /workspaces/{id}/invitations` с телом `{email}` и `Idempotency-Key` → `201`), увидеть ожидающие
приглашения (`GET /workspaces/{id}/invitations`, только `OWNER`) и отозвать (`DELETE
/workspaces/{id}/invitations/{invitationId}` → `204`). Email валидируется по правилам `AsciiEmail`
контракта без новой зависимости; токен приглашения клиенту **не** выдаётся — контракт говорит дословно «The
response never contains the raw claim token», поэтому клиент его не показывает, не хранит и не логирует.
Почту клиент не отправляет (AD-13).

Сегодня приглашений в клиенте нет: `ApiClient` (`src/shared/api/client.ts:188–299`) не знает ни одной
операции `/invitations`; `projectionPaths` (`src/shared/api/endpoints.ts:56–61`) не содержит и пяти путей;
`Invitation` контракта (`openapi.yaml:1089–1099`) не выведен в `src/shared/api/types.ts`; поле `email` в
типах клиента встречается только как `AsciiEmail` внутри `components['schemas']` и ни разу не валидируется
на клиенте. Единственное упоминание приглашений в коде — тест
`src/test/contract/workspaceLifecycleFixtures.test.ts:119–121`, который сверяет фикстуру и ничего не
вызывает.

Три правила фиксируются здесь:

1. **`Idempotency-Key` — намерение, а не попытка.** Один ключ на «пригласить этот email в этот workspace»;
   повтор после сетевого отказа идёт с тем же ключом и тем же телом; `409 IDEMPOTENCY_KEY_REUSED`
   показывается, а не ретраится (AD-48).
2. **Email — форма, а не существование.** Клиент проверяет ровно `AsciiEmail`: ≤ 320 символов, печатный
   ASCII `\x21–\x7E`, ровно один `@`, — не приводит к нижнему регистру (канонизация серверная), не проверяет
   доставляемость и не заводит зависимостей (AR12).
3. **`403` — состояние, а не пустота.** Список приглашений объявлен только для `OWNER`; для `MEMBER` сервер
   ответит `403`, и клиент показывает `workspace-invitations-forbidden`, а не «приглашений нет» (AD-11).

## User story

Как владелец общей рабочей области, я хочу пригласить человека по его email и видеть, кому приглашение уже
выдано, чтобы отозвать его, если ошибся адресом или передумал, — и хочу, чтобы приложение не показывало мне
и не хранило секретную ссылку, которой я всё равно не могу распорядиться.

## Acceptance Criteria

**AC1 — Валидатор email ровно по контракту.**
**Given** строка в поле приглашения,
**When** она проверяется,
**Then** валидной считается строка длиной ≤ 320, все символы которой в диапазоне `\x21–\x7E` (печатный
ASCII без пробела), и в которой ровно один `@`; больше одного `@`, пробел, кириллица, табуляция, пустая
строка, 321 символ — типизированный отказ формы с кодом,
**And** значение **не** нормализуется: регистр сохраняется, `+` и точки не переписываются, пробелы по краям
не «обрезаются молча» (обрезанное значение — это другой email),
**And** проверка доставляемости, DNS и «существует ли домен» отсутствует; новых зависимостей
(`email-validator`, `zod`-схем и подобных) нет,
**And** **Given** валидный email, **Then** код отказа равен `null` и форма разрешает отправку.

**AC2 — Создание приглашения: тело, ключ, ответ `201`.**
**Given** валидный email `friend@example.com` и `SHARED` workspace, где пользователь `OWNER`,
**When** отправка,
**Then** уходит ровно один `POST /workspaces/{id}/invitations` с `Content-Type: application/json` и телом
**ровно** `{ "email": "friend@example.com" }` (других полей нет — контракт `additionalProperties: false`),
**And** заголовок `Idempotency-Key` присутствует и имеет длину 16…128,
**And** `201` разбирается как `Invitation` (`id`, `workspaceId`, `email`, `status`, `expiresAt`,
`createdAt`) и список приглашений перечитывается запросом,
**And** **Given** `422 VALIDATION_FAILED`, **Then** форма показывает отказ, email не подменяется.

**AC3 — Повтор — тот же ключ и то же тело; `IDEMPOTENCY_KEY_REUSED` не ретраится.**
**Given** первый `POST` не дошёл (сеть),
**When** пользователь нажимает «Повторить»,
**Then** уходит **тот же** `Idempotency-Key` и **то же** тело; новый ключ — только для нового email или
после успеха,
**And** **Given** сервер ответил `409 IDEMPOTENCY_KEY_REUSED`, **Then** код показан пользователю, ключ не
меняется «на удачу» и второго запроса нет,
**And** **Given** `401`, **Then** один single-flight refresh и ровно одна переигровка с тем же ключом и телом,
второго refresh нет.

**AC4 — Во время `DELETING` сервер отказывает, и это показано.**
**Given** `lifecycle = DELETING`,
**When** создание или отзыв приглашения,
**Then** `409 WORKSPACE_DELETION_IN_PROGRESS` показывается как «workspace удаляется» и действие больше не
предлагается до смены статуса (это ровно фикстура `contracts/fixtures.yaml:101–103:` `createInvitation` и
`revokeInvitation` → `WORKSPACE_DELETION_IN_PROGRESS`),
**And** клиент не «обходит» отказ другим ключом и не повторяет запрос автоматически,
**And** **Given** `403 FORBIDDEN` (не владелец), **Then** состояние `workspace-invitations-forbidden` с
объяснением.

**AC5 — Список приглашений: `403` как состояние, статусы как есть.**
**Given** `GET /workspaces/{id}/invitations` отвечает `{ items }`,
**When** экран открывается,
**Then** строки показывают `email`, `status`, `expiresAt`, `createdAt`; `status` берётся **как есть** из
`PENDING | ACCEPTED | REVOKED | EXPIRED`, а `workspace-invitation-status` показывает человекочитаемую
подпись, не меняя значение,
**And** **Given** неизвестный `status`, **Then** строка помечается `Unsupported` (AD-38) и не маппится в
`PENDING`,
**And** **Given** `items: []`, **Then** `workspace-invitations-empty` («ожидающих приглашений нет»), а не
ошибка,
**And** **Given** `403`, **Then** `workspace-invitations-forbidden`: список не подменяется пустотой,
**And** при повторном открытии экрана запрос выполняется снова (кеша нет).

**AC6 — Отзыв: `204`, в том числе «уже неактивно».**
**Given** строка приглашения,
**When** пользователь отзывает,
**Then** уходит ровно один `DELETE /workspaces/{id}/invitations/{invitationId}`; `204` означает «revoked or
already inactive» по контракту и перечитывает список,
**And** **Given** `403`/`404`/`409`, **Then** коды типизированы и показаны; `404` перечитывает список,
**And** второго запроса по той же строке до завершения первого нет.

**AC7 — Токена приглашения нет ни в ответе, ни в UI, ни в логах.**
**Given** ответ `201`/`200` списка,
**Then** в нём нет поля с токеном приглашения (контракт: «The response never contains the raw claim token»),
и клиент не восстанавливает его из `id` или других полей,
**And** в срезе нет ни поля `token`, ни кнопки «скопировать ссылку», ни сборки URL вида
`notespaces://invite?token=…` — статический страж проверяет и то, и другое,
**And** `email` и любые значения из ответа не попадают в `console`, в отчёт и в имена тестов: печатаются
идентификаторы, `status`, коды и количества (AD-39),
**And** клиент не отправляет почту: нет `mailto:`, нет открытия внешнего URL как «отправить приглашение»,
нет обращений вне `API_ORIGIN`.

**AC8 — Ничего не кешируется и ничего не чистится.**
**Given** приглашения прочитаны и созданы,
**Then** они не пишутся ни в одну таблицу SQLite (`LATEST_SCHEMA_VERSION` = 7, миграций нет,
`SESSION_SCOPED_TABLES` не меняется), состояние живёт в React-модели (AD-51),
**And** **Given** создание/отзыв, **Then** ни одна локальная строка не изменена и не удалена (сравнение
`COUNT(*)` до/после по девяти таблицам), `wipe` и `applyAccessRevoked` не вызваны.

**AC9 — Разметка, словарь `testID`, слои.**
**Given** секция приглашений,
**Then** разметка содержит `workspace-invitations-list`, `workspace-invitation-row`,
`workspace-invitation-email`, `workspace-invitation-status`, `workspace-invitation-expires`,
`workspace-invitation-create`, `workspace-invitation-email-input`, `workspace-invitation-submit`,
`workspace-invitation-revoke`, `workspace-invitations-empty`, `workspace-invitations-forbidden`,
`workspace-invitation-conflict`,
**And** решения принимает чистая функция (`invitationsState` + `workspaceSettingsScreenState`),
**And** `pages/workspace-settings` не импортирует `shared/lib`; `heroui-native`, `StyleSheet.create` и hex в
секции не появляются.

**AC10 — Гейты и границы.**
**Given** полный прогон,
**When** гоняют гейты,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** `contracts/`, спина, `src/shared/api/transport.ts`, `src/protocol/`, `package.json` — без diff; новых
зависимостей нет; фикстура `workspaceLifecycle` исполняется и для приглашений (`createInvitation`,
`revokeInvitation` → `WORKSPACE_DELETION_IN_PROGRESS`).

## Файлы/пути

**Где именно сегодняшнее поведение отсутствует (проверено по коду):**

- `src/shared/api/client.ts:188–299` — в `ApiClient` нет `createWorkspaceInvitation`,
  `listWorkspaceInvitations`, `revokeWorkspaceInvitation`; `Idempotency-Key` не передаётся ни одним методом
  клиента (только комментарии `:253`, `:1381` объясняют, почему его нет у push).
- `src/shared/api/endpoints.ts:56–61` — нет `projectionPaths.invitations(workspaceId)` и
  `projectionPaths.invitation(workspaceId, invitationId)`.
- `src/shared/api/types.ts` — нет `Invitation`/`InvitationPage`, хотя `components['schemas']['Invitation']`
  существует (`openapi.yaml:1089–1099`).
- `src/shared/lib/sync/changes.ts:580–583` — `MEMBERSHIP_UPSERT` и приглашения в проекцию не попадают;
  эта стори этого не меняет.
- `src/pages/workspace-settings` — экран есть (E8-S2), секции приглашений нет.
- `openapi.yaml:394–452` — `GET`/`POST /workspaces/{workspaceId}/invitations`; `403`, `404`, `409`, `422`;
  описание POST: «OWNER only. The response never contains the raw claim token».
- `openapi.yaml:453–474` — `DELETE …/invitations/{invitationId}`: `204` «revoked or already inactive», `403`,
  `404`, `409`; параметра `Idempotency-Key` нет.
- `openapi.yaml:1024–1031` — `AsciiEmail`: `format: email`, `maxLength: 320`, pattern `^[\x21-\x7E]+$`,
  канонизация (ASCII lower) — серверная.
- `contracts/fixtures.yaml:95–109` — матрица `DELETING`: `createInvitation`/`revokeInvitation` →
  `WORKSPACE_DELETION_IN_PROGRESS`.

**Новые и изменяемые файлы:**

- `src/shared/api/endpoints.ts` — `projectionPaths.invitations(id)`, `projectionPaths.invitation(id, invitationId)`.
- `src/shared/api/client.ts` — `createWorkspaceInvitation` (ключ из входа), `listWorkspaceInvitations`,
  `revokeWorkspaceInvitation`; разбор `{ items }` по форме `Invitation`; отказ старого поколения по `getEpoch`.
- `src/shared/api/types.ts` — `Invitation`, `InvitationPage`, `CreateInvitationInput`.
- `src/shared/api/index.ts` — ре-экспорт.
- `src/entities/workspace/model/invitationEmail.ts` — новый: чистая проверка формы `AsciiEmail` и
  типизированные коды отказа.
- `src/entities/workspace/model/invitationsState.ts` — новый: чистое ядро (`loading | ready | empty |
  forbidden | error`), статусы как есть, `Unsupported`.
- `src/entities/workspace/model/useWorkspaceInvitations.ts` — новый хук: список, создание, отзыв,
  `idle/pending/error`, ключ намерения, перечитывание после успеха.
- `src/entities/workspace/index.ts` — публичный API среза.
- `src/pages/workspace-settings/model/workspaceSettingsScreenState.ts` — секция приглашений.
- `src/pages/workspace-settings/ui/WorkspaceSettingsPage.tsx` — секция и `testID`.
- Тесты: `src/entities/workspace/model/__tests__/invitationEmail.test.ts`,
  `invitationsState.test.ts`, `useWorkspaceInvitations.test.ts`,
  `src/pages/workspace-settings/model/__tests__/invitationsSection.test.ts`,
  `src/shared/api/__tests__/client.test.ts` (раздел invitations),
  `src/test/contract/workspaceLifecycleFixtures.test.ts` (приглашения в `DELETING`),
  `src/test/__tests__/invitationsBoundary.test.ts`.

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/entities/workspace
npx vitest run src/pages/workspace-settings
npx vitest run src/shared/api
npx vitest run src/test/contract/workspaceLifecycleFixtures.test.ts
npx vitest run
npm run ci
```

Пути, ключ и отсутствие ключа там, где его нет (AC2, AC3, AC6):

```text
Select-String -Path src\shared\api\endpoints.ts -Pattern "invitations|invitation\("
Select-String -Path src\shared\api\client.ts -Pattern "Idempotency-Key" -Context 0,3
Select-String -Path src\entities\workspace\model\useWorkspaceInvitations.ts -Pattern "idempotencyKey|revoke"
```

Токен не выдуман и не собран (AC7):

```text
Get-ChildItem src\entities\workspace,src\pages\workspace-settings -Recurse -Include *.ts,*.tsx | Select-String -Pattern "token|notespaces://"
Get-ChildItem src -Recurse -Include *.ts,*.tsx | Select-String -Pattern "mailto:"
```

Обе команды обязаны быть пустыми: секрет приглашения клиенту не выдаётся, ссылку он не собирает, почту не
отправляет.

Email не логируется (AC7):

```text
Get-ChildItem src\entities\workspace,src\pages\workspace-settings -Recurse -Include *.ts,*.tsx | Select-String -Pattern "console\."
```

Форма email и статусы (AC1, AC5):

```text
Select-String -Path src\entities\workspace\model\invitationEmail.ts -Pattern "320|0x7e|\\\\x21|@"
Select-String -Path src\entities\workspace\model\invitationsState.ts -Pattern "PENDING|ACCEPTED|REVOKED|EXPIRED|Unsupported"
```

Схема и чистка не тронуты (AC8):

```text
Select-String -Path src\shared\lib\storage\migrations\index.ts -Pattern "LATEST_SCHEMA_VERSION"
Select-String -Path src\shared\lib\session\wipe.ts -Pattern "SESSION_SCOPED_TABLES" -Context 0,10
```

Слои и диф границ:

```text
Get-ChildItem src\pages\workspace-settings -Recurse -Include *.ts,*.tsx | Select-String -Pattern "shared/lib|heroui-native|StyleSheet.create|#[0-9a-fA-F]{3,8}"
git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
```

## Вне объёма

Приём приглашения — E8-S5 (`POST /invitations/accept`, deep link, вставка токена); здесь его нет. Активный
workspace — S6. Отправка писем и magic link — AD-13: клиент их не делает, токен приходит вне приложения, и
контракт 1.1.0 **не возвращает** его владельцу, поэтому кнопки «скопировать ссылку» в UI нет (Приложение B,
п. 3 нарезки). Приглашение на незарегистрированный email обрабатывает сервер; клиент не создаёт аккаунт и не
подменяет email. Смена роли участника и передача владения — контрактом не описаны. Таблиц, колонок, миграций
нет (схема v7). Правки `contracts/`, спины, `transport.ts`, `src/protocol/`, `package.json`. Новые
зависимости (включая email-валидаторы и UI-киты). Чистка локальных данных — только барьер AD-32 (E6-S5).
Приёмка на устройстве.

Долги, которые эта стори **не** закрывает и не прячет: Q2 (серверная чистка `Y.Doc`); вариант B (durable
delete set, контракт 1.2.0); checklist-редактор (R6); awareness; поиск/вложения/E2EE/web; уборка Q16-хвоста;
расхождение стенда (Node 22.23.4 против 24.x спины); запоминание активного workspace между рестартами.

## Ссылки на AD

- **AD-13** — парольная идентичность: только email/password, никаких писем, magic link и OAuth в v1. Здесь
  это AC7: клиент не отправляет почту, не собирает ссылку и не показывает токен — его в ответе нет.
- **AD-48** — онлайн-мутация с `Idempotency-Key` там, где контракт его объявляет (создание), без outbox, без
  авторетрая; отзыв ключа не несёт.
- **AD-11** — роль: список приглашений объявлен только для `OWNER`; `403` показывается как отдельное
  состояние, а не прячется за пустым списком.
- **AD-38** — ошибки типизированы: `403`, `404`, `409`, `422`, `WORKSPACE_DELETION_IN_PROGRESS`,
  `IDEMPOTENCY_KEY_REUSED`; неизвестный `status` — `Unsupported`.
- **AD-39** — наблюдаемость без секретов: `email` и токен приглашения не логируются; в отчёте коды и
  количества.
- **AD-51** — никакого второго кеша: приглашения — онлайн-чтение без проекции, хуком с явными состояниями,
  перечитывается после мутации.
- **AD-18** — граница офлайна: приглашения только онлайн, в `DEGRADED` не выполняются.
- **AD-50** — слои: модель и хук — в `entities/workspace`, экран — в `pages/workspace-settings`;
  `local/pages-no-shared-lib` не ослаблен.
- **AD-36** — epoch: ответ старого поколения не применяется; `401` — один refresh и одна переигровка с тем же
  ключом.

## Задачи (чеклист)

- [x] `projectionPaths.invitations(id)`, `projectionPaths.invitation(id, invitationId)`.
- [x] `createWorkspaceInvitation`: тело **ровно** `{email}`, `Idempotency-Key` из входа, разбор `201`.
- [x] `listWorkspaceInvitations`: `{items}` по форме `Invitation`, `items: []` — пустой список, не ошибка.
- [x] `revokeWorkspaceInvitation`: `DELETE`, `204` как успех («already inactive» — тоже успех).
- [x] `invitationEmail`: 320 / `\x21–\x7E` / ровно один `@`; без нормализации и без новых зависимостей.
- [x] `invitationsState`: `loading | ready | empty | forbidden | error`, статусы как есть, `Unsupported`.
- [x] `useWorkspaceInvitations`: список/создание/отзыв, `idle/pending/error`, ключ намерения, перечитывание.
- [x] Секция приглашений на экране настроек; `testID` по словарю AC9.
- [x] Тесты: валидатор email (6 отказов и 2 принятия), тело и ключ, «тот же ключ и то же тело», `409
      IDEMPOTENCY_KEY_REUSED` без повтора, `403` как состояние, `409 WORKSPACE_DELETION_IN_PROGRESS`,
      `204` и перечитывание, `items: []`, неизвестный `status` → `Unsupported`, отсутствие `token` в срезе,
      count девяти таблиц до/после, отсутствие `console`.
- [x] Исполнить фикстуру `workspaceLifecycle` для приглашений.
- [x] Статический страж `invitationsBoundary`: разметка, отсутствие `token`/`notespaces://`/`mailto:`,
      `shared/lib`, `heroui-native`, `StyleSheet.create`, hex.
- [x] Гейты 0; границы без diff. Коммит `feat(E8-S4): …` делает разработчик стори.

## Отчёт по сборке

**Сделано.** Приглашения живут прямым онлайн-REST по контракту 1.1.0 и не заводят ни строки
локального состояния.

- `src/shared/api/endpoints.ts` — `projectionPaths.invitations(id)` и
  `projectionPaths.invitation(id, invitationId)`; оба значения кодируются, второго литерала
  `/workspaces` не появилось.
- `src/shared/api/types.ts` — `Invitation` (ровно `components['schemas']['Invitation']`),
  `InvitationPage`, `CreateInvitationInput`, `ListWorkspaceInvitationsInput`,
  `WorkspaceInvitationsResult`, `CreateInvitationResult`, `RevokeWorkspaceInvitationInput`,
  `RevokeWorkspaceInvitationResult`. Поля токена нет ни в одном типе — его нет в контракте.
- `src/shared/api/client.ts` — `listWorkspaceInvitations` (один `GET`, `{items}`, `invalid-response`
  при нарушении формы, `status` не сверяется), `createWorkspaceInvitation` (тело **ровно**
  `{email}`, `Content-Type: application/json`, `Idempotency-Key` из входа, обязательный `201`) и
  `revokeWorkspaceInvitation` (без тела и без ключа, обязательный `204`). Во всех трёх поколение
  сессии фиксируется до запроса и сверяется **до разбора**: ответ мёртвой сессии — `applied: false`.
- `src/entities/workspace/model/invitationEmail.ts` — `invitationEmailIssue` с четырьмя кодами
  (`empty`/`too-long`/`not-ascii`/`at-count`), `INVITATION_EMAIL_MAX_LENGTH = 320`; ни `trim`, ни
  приведения регистра, ни проверки доставляемости, ни новых зависимостей.
- `src/entities/workspace/model/invitationsState.ts` — пять фаз, `status` как есть с подписью,
  `Unsupported` для незнакомого статуса, `describeWorkspaceInvitationsFailure` (7 классов кодов),
  `createInvitationIntent` (один ULID на намерение), `invitationEmailIssueText/Code`.
- `src/entities/workspace/model/useWorkspaceInvitations.ts` — контроллер и хук: чтение, черновик
  email, создание с ключом намерения, отзыв по строке, `pending`, перечитывание списка после `201`
  и `204`, запрет отправки без живой сессии и во время саги.
- `src/entities/workspace/model/workspaceApi.ts`, `src/entities/workspace/index.ts` — группа
  `createWorkspaceInvitationOperations` и публичный API среза.
- `src/pages/workspace-settings/model/workspaceSettingsScreenState.ts` — `invitations.visible`
  (то же правило, что у участников: `SHARED` + `READY`), `invitationsSectionState`, тексты и 12
  `testID` AC9 (обязательный минимум 23 → 35).
- `src/pages/workspace-settings/ui/WorkspaceSettingsPage.tsx` — секция `WorkspaceInvitationsSection`
  монтируется только по `view.invitations.visible`; в JSX нет ни одного сравнения `status`/`role`/
  `kind` и ни одного литерала `testID`.

**Переписанные старые ожидания (с причиной).**

1. `src/pages/workspace-settings/model/__tests__/workspaceSettingsScreenState.test.ts` —
   `REQUIRED_TEST_IDS` 23 → 35. Причина: AC9 добавила двенадцать идентификаторов секции приглашений
   в тот же обязательный минимум; второго словаря нет, поэтому список вырос.
2. `src/test/contract/workspaceLifecycleFixtures.test.ts` — тест «invitation-коды приходят дословно;
   сами операции — E8-S4/S5» переписан в два: «createInvitation/revokeInvitation исполняются» (код
   `WORKSPACE_DELETION_IN_PROGRESS` доезжает дословно, ровно один запрос на операцию, `POST` и
   `DELETE` по своим путям) и «приём приглашения остаётся E8-S5». Причина: операции создания и
   отзыва появились в клиенте, поэтому объявлять их «чужими этой стори» больше нельзя; комментарий
   над блоком тоже поправлен.

Других изменённых ожиданий нет: ни одно существующее утверждение не правилось «под код».

**Числа гейтов (все код 0, стенд Node v22.23.4, Windows, PowerShell 5.1).**

| Гейт | Результат |
| --- | --- |
| `npx tsc --noEmit` | 0, без вывода |
| `npx oxlint` | 0 предупреждений, 0 ошибок (526 файлов, 97 правил) |
| `npx steiger ./src` | «No problems found!» |
| `npx vitest run` | 206 файлов / 2697 тестов (было 201 / 2562) |
| `npm run ci` | 0 (206 файлов / 2697 тестов) |

Точечно: `src/entities/workspace` — 14 файлов / 243 теста, `src/pages/workspace-settings` — 3 / 60,
`src/shared/api` — 8 / 235, `workspaceLifecycleFixtures.test.ts` — 1 / 12,
`invitationsBoundary.test.ts` — 1 / 18. Новые файлы: `invitationEmail.test.ts` 16,
`invitationsState.test.ts` 30, `useWorkspaceInvitations.test.ts` 26, `invitationsSection.test.ts` 23,
`invitationsBoundary.test.ts` 18, раздел приглашений в `client.test.ts` 21, фикстура +1.

**Отклонения и что осталось за объёмом.**

1. **`201` и `204` стали обязательными.** Контракт объявляет у создания ровно `201`, у отзыва ровно
   `204`; любой другой `2xx` теперь `invalid-response`. Это строже буквы AC, но честнее: объявить
   строку отозванной по ответу, которого операция не описывает, значило бы выдумать успех.
2. **«Девять таблиц» из AC8 — в схеме v7 их восемь** (`notes`, `yjs_snapshot`, `yjs_updates`,
   `sync_state`, `outbox`, `access_revocations`, `schedules`, `occurrences`). Сравнение `COUNT(*)` и
   дайджеста сделано по всем восьми, то есть ни одна локальная таблица не осталась непроверенной;
   расхождение названо (то же, что в E8-S2/S3), а не подогнано.
3. **Страж «`token|notespaces://`» по срезу не пуст буквально.** Совпадения — это проводка сессии
   E8-S1/S3 (`getAccessToken`/`accessToken` в `projection.ts`, `types.ts`, `useActiveWorkspace.ts`,
   `workspaceApi.ts`) плюс две строки теста, поднимающего настоящий клиент. Секрета приглашения нет:
   файлы модели секции не содержат слова `token` вовсе, а `invitationsBoundary` сканирует
   продуктовые файлы и разрешает слово только в `workspaceApi.ts` и только в строках с
   `getAccessToken`. Переименовывать аксессоры сессии чужих стори ради пустого `Select-String` было
   бы правкой за границей.
4. **Запрещённые строки в страж-тестах собраны из частей** (`'mail' + 'to:'`,
   `'notespaces' + '://'`): иначе сам страж положил бы их в дерево исходников, и `Select-String
   -Pattern "mailto:"` по `src` перестал бы быть пустым. Отдельной командой проверено: `mailto:` и
   `notespaces://` по `src` — 0 совпадений.
5. **Контракт не запрещает владельцу приглашать самого себя и не описывает отзыв «уже принятого»
   иначе как `204`.** Клиент это не выдумывает: отзыв предлагается только для `PENDING`, а `204` на
   неактивном приглашении остаётся успехом по контракту.
6. **`deletionInProgress` снимается только перемонтированием секции** — серверного подтверждения
   смены статуса у секции нет (`GET /workspaces/{id}` читает экран настроек). Записано в
   `deferred-work.md` вместе с «проводкой без рендерера».
7. **Не сделано и не должно было:** приём приглашения (E8-S5), отправка почты и ссылка-приглашение
   (AD-13), кнопка «скопировать ссылку» (контракт не возвращает токен), активный workspace (S6),
   любые локальные таблицы и миграции (схема осталась v7).
8. **Открытый вопрос для эпика (не блокирует):** `GET …/invitations`, объявленный «OWNER only»,
   доступен `MEMBER` только как `403`-состояние — форма создания у него не появляется вовсе. Если
   продукт захочет, чтобы `MEMBER` видел секцию иначе (например, с объяснением до запроса), это
   отдельное решение по UX, а не правка контракта.
