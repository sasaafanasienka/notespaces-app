---
story: E8-S3
epic: E8
title: "Участники и роли: список, удаление, 403 как состояние, а не спрятанная кнопка"
status: done
baseline_commit: e48de553ee1139a72b4546e110c04d556bcfae43
depends_on: [E8-S2]
ad: [AD-11, AD-18, AD-36, AD-38, AD-41, AD-48, AD-50, AD-51]
requirements: [FR1, FR2, FR5, FR6, FR10, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, AR1, AR2, AR3, AR6, AR7, AR8, AR9, AR10, AR11]
---

# E8-S3 — Участники и роли

## Цель

Показать на экране настроек, кто входит в общий workspace, и дать владельцу убрать участника —
`GET /workspaces/{id}/members` и `DELETE /workspaces/{id}/members/{userId}` → `204`. Роль остаётся UX, а
авторитет — у сервера: `403` типизирован и **показан**, а не превращён в пустой список и не спрятан за
скрытой кнопкой. Себя владелец не удаляет. Участники в SQLite не кешируются: их состояние живёт в
React-модели экрана (AD-18, AD-51).

Сегодня в клиенте нет ни одной операции с участниками: `ApiClient` (`src/shared/api/client.ts:188–299`)
знает одиннадцать методов и ни одного `/members`; `projectionPaths` (`src/shared/api/endpoints.ts:56–61`)
не содержит пути участников; тип `WorkspaceMember` контракта не выведен в
`src/shared/api/types.ts` (там есть `Workspace`, `NoteMetadata`, `Schedule`, `Occurrence` и нет участника).
`MEMBERSHIP_UPSERT` из pull сознательно классифицируется и не потребляется
(`src/shared/lib/sync/changes.ts:580–583`), и эта стори это не меняет — список участников читается REST'ом.

Два правила фиксируются здесь:

1. **`403` — это состояние экрана, а не отсутствие данных.** Скрытая по роли кнопка и серверный `403` —
   два разных состояния с разными `testID`; пользователь всегда понимает, почему действия нет (AD-11).
2. **Владелец не удаляет себя.** Контракт говорит «The owner cannot remove themselves»; клиент не отправляет
   такой запрос вовсе, но `403`/`409` от сервера всё равно показывается, если запрос случился по гонке.

## User story

Как владелец общей рабочей области, я хочу видеть, кто в ней состоит, и убрать участника, который больше не
должен иметь доступ, — чтобы доступ не оставался у человека, которого я уже не хочу видеть в своей области;
а как участник я хочу видеть, что именно мне недоступно, а не пустой экран.

## Acceptance Criteria

**AC1 — Список участников читается и показывается.**
**Given** `GET /workspaces/{id}/members` отвечает `{ items: [ … ] }` контракта,
**When** экран настроек открывается,
**Then** выполняется один запрос без `limit`/`cursor` (у операции нет пагинации), разбирается ровно `{items}`,
**And** каждая строка показывает `email`, `role`, `joinedAt`; `userId` используется только как ключ и
идентификатор действия, но не выводится как текст,
**And** **Given** `items: []`, **Then** состояние `workspace-members-empty` («участников нет»), а не ошибка,
**And** при повторном открытии экрана запрос выполняется снова (кеша нет — AD-51), а не берётся из памяти,
**And** **Given** элемент без обязательного поля контракта (`workspaceId`, `userId`, `email`, `role`,
`joinedAt`), **Then** ответ считается нарушением контракта (`invalid-response`), а не «строкой с дырками».

**AC2 — Чтение доступно любой роли; `403` на чтении — отдельное состояние.**
**Given** текущий пользователь — `MEMBER`,
**When** экран открывается,
**Then** `GET …/members` **всё равно выполняется**: контракт не объявляет `403` на эту операцию (в
`openapi.yaml:354–372` есть только `404` и `default`), и клиент не решает за сервер, что читать нельзя,
**And** действие удаления в строках отсутствует (`workspace-member-remove` не рисуется) — роль скрывает
действие,
**And** **Given** сервер всё же ответил `403 FORBIDDEN`, **Then** состояние `workspace-members-forbidden` с
объяснением, а не пустой список и не «участников нет»,
**And** это проверяется двумя разными тестами: «скрытая кнопка» и «`403` показан» — не одним.

**AC3 — Владелец убирает участника: `204` и перечитывание.**
**Given** текущий пользователь `OWNER`, а в строке — участник с `role = MEMBER` и чужим `userId`,
**When** он нажимает «Убрать»,
**Then** уходит ровно один `DELETE /workspaces/{id}/members/{userId}` без тела и без `Idempotency-Key`
(контракт его для этой операции не объявляет — `openapi.yaml:373–393`),
**And** `204` перечитывает список запросом (не патчится локально),
**And** повторное нажатие по той же строке до завершения запроса не отправляет второй запрос.

**AC4 — Отказы удаления типизированы.**
**Given** удаление участника,
**When** сервер отвечает `403`, `404`, `409` или `503`,
**Then** `403` → «недостаточно прав» (`workspace-members-forbidden` на уровне действия), `404` → список
перечитывается (участника или workspace больше нет), `409` → конфликт показан
(`workspace-member-conflict`), `503` → отказ с ручным повтором (`workspace-members-error`),
**And** ни один из этих кодов не ретраится автоматически: `shouldRetry` (`src/shared/api/retry.ts:28–29`)
ретраит только `GET`,
**And** **Given** `409 WORKSPACE_DELETION_IN_PROGRESS` (workspace удаляется), **Then** код показан дословно и
действие больше не предлагается — это то же состояние саги, что в E8-S2.

**AC5 — Себя владелец не удаляет.**
**Given** строка, у которой `userId === Workspace.ownerId`,
**Then** действия удаления в ней нет и запрос с этим `userId` не отправляется,
**And** чистая функция `canRemoveMember({ workspace, currentUserId, member })` возвращает запрет с причиной
`self`, а не «просто false»,
**And** **Given** сервер всё же ответил `403`/`409` на такой запрос (например, гонка ролей), **Then** код
показан пользователю и не «исправлен» клиентом.

**AC6 — PERSONAL: секции нет.**
**Given** `kind = PERSONAL`,
**Then** секции участников нет, запрос `GET …/members` не отправляется, пустой список не имитируется,
**And** остальные действия личного workspace отсутствуют так же, как в E8-S1/E8-S2 (решение принимает
`workspaceCapabilities`).

**AC7 — Никаких новых таблиц и никакой чистки.**
**Given** `MEMBERSHIP` приходит в change feed как `MEMBERSHIP_UPSERT`,
**Then** `src/shared/lib/sync/changes.ts` не меняется: вид остаётся `classified` (считается, но не создаёт
строк),
**And** участники не пишутся ни в одну таблицу SQLite, `LATEST_SCHEMA_VERSION` остаётся 7, миграций нет,
`SESSION_SCOPED_TABLES` не меняется,
**And** **Given** удаление участника, **When** оно завершилось, **Then** ни одна локальная строка не удалена и
не изменена (сравнение `COUNT(*)` до/после по девяти таблицам), `wipe` не вызван, `applyAccessRevoked` не
вызван.

**AC8 — Разметка, словарь `testID`, слои.**
**Given** экран настроек,
**Then** разметка содержит `workspace-members-list`, `workspace-member-row`, `workspace-member-email`,
`workspace-member-role`, `workspace-member-joined`, `workspace-member-remove`, `workspace-members-empty`,
`workspace-members-forbidden`, `workspace-members-error`, `workspace-member-conflict`,
**And** решения принимает чистая функция (`membersState` + `workspaceSettingsScreenState`), а не JSX,
**And** `pages/workspace-settings` не импортирует `shared/lib`; `heroui-native`, `StyleSheet.create` и hex в
секции не появляются (`Select-String` пуст).

**AC9 — Логи и границы (AD-39).**
**Given** участники прочитаны и удалены,
**When** пишутся счётчики,
**Then** `email` участника не попадает ни в `console`, ни в отчёт, ни в имя теста: печатаются `userId`,
`role`, коды и количества,
**And** в теле запроса `DELETE` нет ни `email`, ни `role`.

**AC10 — Гейты.**
**Given** полный прогон,
**When** гоняют гейты,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** `contracts/`, спина, `src/shared/api/transport.ts`, `src/protocol/`, `package.json` — без diff; новых
зависимостей нет.

## Файлы/пути

**Где именно сегодняшнее поведение отсутствует (проверено по коду):**

- `src/shared/api/client.ts:188–299` — в `ApiClient` нет `listWorkspaceMembers` и
  `removeWorkspaceMember`; метод `DELETE` в реализации `send` (`:1172–1238`) поддерживается транспортом, но
  ни одним методом клиента не используется.
- `src/shared/api/endpoints.ts:56–61` — нет `projectionPaths.members(workspaceId)` и
  `projectionPaths.member(workspaceId, userId)`.
- `src/shared/api/types.ts:33` — есть `Workspace`; `WorkspaceMember`/`Invitation` не выведены, хотя
  `components['schemas']` их содержит (`openapi.yaml:1079–1088`).
- `src/shared/lib/sync/changes.ts:580–583` — `MEMBERSHIP_UPSERT` → `classified`: участников в проекции нет и
  не появляется.
- `src/entities/workspace/index.ts:14–30` — публичный API без участников.
- `src/pages/workspace-settings/model/workspaceSettingsScreenState.ts` — экран настроек появился в E8-S2 без
  секции участников.
- `openapi.yaml:351–372` — `GET /workspaces/{workspaceId}/members`: ответ `{ items }`, `404`, `default`;
  `403` **не** объявлен.
- `openapi.yaml:373–393` — `DELETE /workspaces/{workspaceId}/members/{userId}`: `204`, `403`, `404`, `409`,
  `503`; описание: «OWNER only. The owner cannot remove themselves»; параметра `Idempotency-Key` нет.

**Новые и изменяемые файлы:**

- `src/shared/api/endpoints.ts` — `projectionPaths.members(id)`, `projectionPaths.member(id, userId)`.
- `src/shared/api/client.ts` — `listWorkspaceMembers(input)`, `removeWorkspaceMember(input)`; разбор
  `{ items }` по форме `WorkspaceMember`; отказ старого поколения по `getEpoch`.
- `src/shared/api/types.ts` — `WorkspaceMember = components['schemas']['WorkspaceMember']`,
  `WorkspaceMembersPage`.
- `src/shared/api/index.ts` — ре-экспорт.
- `src/entities/workspace/model/membersState.ts` — новый: чистое ядро (`loading | ready | empty |
  forbidden | error`), `canRemoveMember` с причинами (`owner-only`, `self`, `unsupported`).
- `src/entities/workspace/model/useWorkspaceMembers.ts` — новый хук: чтение и удаление, `idle/pending/error`,
  перечитывание после успеха.
- `src/entities/workspace/index.ts` — публичный API среза.
- `src/pages/workspace-settings/model/workspaceSettingsScreenState.ts` — секция участников.
- `src/pages/workspace-settings/ui/WorkspaceSettingsPage.tsx` — секция и `testID`.
- Тесты: `src/entities/workspace/model/__tests__/membersState.test.ts`,
  `useWorkspaceMembers.test.ts`, `src/pages/workspace-settings/model/__tests__/membersSection.test.ts`,
  `src/shared/api/__tests__/client.test.ts` (раздел members), `src/test/__tests__/membersBoundary.test.ts`.

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/entities/workspace
npx vitest run src/pages/workspace-settings
npx vitest run src/shared/api
npx vitest run
npm run ci
```

Пути и методы (AC1, AC3):

```text
Select-String -Path src\shared\api\endpoints.ts -Pattern "members|member\("
Select-String -Path src\shared\api\client.ts -Pattern "listWorkspaceMembers|removeWorkspaceMember"
Select-String -Path src\entities\workspace\model\useWorkspaceMembers.ts -Pattern "Idempotency-Key"
```

Третья команда обязана быть пустой: у операции удаления участника нет ключа идемпотентности.

Роль, `403` и self (AC2, AC5):

```text
Select-String -Path src\entities\workspace\model\membersState.ts -Pattern "owner-only|self|unsupported"
Get-ChildItem src\pages\workspace-settings -Recurse -Include *.tsx | Select-String -Pattern "workspace-members-forbidden|workspace-member-remove"
```

Схема и чистка не тронуты (AC7):

```text
Select-String -Path src\shared\lib\sync\changes.ts -Pattern "MEMBERSHIP_UPSERT" -Context 0,4
Select-String -Path src\shared\lib\storage\migrations\index.ts -Pattern "LATEST_SCHEMA_VERSION"
Select-String -Path src\shared\lib\session\wipe.ts -Pattern "SESSION_SCOPED_TABLES" -Context 0,10
```

Email не логируется (AC9):

```text
Get-ChildItem src\entities\workspace,src\pages\workspace-settings -Recurse -Include *.ts,*.tsx | Select-String -Pattern "console\.|email\s*\+|JSON.stringify\(.*email"
```

Команда обязана быть пустой.

Слои и диф границ:

```text
Get-ChildItem src\pages\workspace-settings -Recurse -Include *.ts,*.tsx | Select-String -Pattern "shared/lib|heroui-native|StyleSheet.create|#[0-9a-fA-F]{3,8}"
git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
```

## Вне объёма

Приглашения — E8-S4 (создание/список/отзыв), приём приглашения — S5, активный workspace — S6.
`MEMBERSHIP_UPSERT` в потребление pull не берётся: `changes.ts` не меняется, второй источник участников не
появляется. Смена роли участника (`PATCH` участника) контрактом 1.1.0 не описана — «сделать владельцем» и
передача владения не делаются. Таблиц, колонок, миграций нет (схема v7). Правки `contracts/`, спины,
`transport.ts`, `src/protocol/`, `package.json`. Новые зависимости. Чистка локальных данных — только барьер
AD-32 (E6-S5). Приёмка на устройстве.

Долги, которые эта стори **не** закрывает и не прячет: Q2 (серверная чистка `Y.Doc` и клиентский rebase);
вариант B (durable delete set, контракт 1.2.0); checklist-редактор (R6); awareness; поиск/вложения/E2EE/web;
уборка Q16-хвоста; расхождение стенда (Node 22.23.4 против 24.x спины); запоминание активного workspace
между рестартами (вне объёма эпика, названо в S6).

## Ссылки на AD

- **AD-11** — две роли: `OWNER` управляет workspace и участниками, `MEMBER` создаёт и редактирует заметки;
  роль — UX, авторитет у сервера. Здесь это AC2 (чтение доступно любой роли, действие скрыто по роли) и AC5
  (владелец не удаляет себя).
- **AD-18** — граница офлайна: участники — только онлайн; здесь это отсутствие outbox и работы в `DEGRADED`.
- **AD-51** — никакого второго кеша: список участников читается хуком с явными `idle/pending/error`,
  перечитывается после успеха, в SQLite не пишется.
- **AD-41** — три состояния, три владельца: участники — серверно-производные данные, но проекции у них нет,
  поэтому они живут в React-модели экрана, а не в SQLite.
- **AD-38** — ошибки типизированы: `403`, `404`, `409`, `503`, `WORKSPACE_DELETION_IN_PROGRESS` — коды, а не
  строки; неизвестная роль — `Unsupported`.
- **AD-48** — онлайн-мутация без очереди и без авторетрая; `DELETE` участника ключа не несёт, потому что
  контракт его не объявляет.
- **AD-36** — epoch: ответ старого поколения не применяется к состоянию экрана; `401` — один refresh и одна
  переигровка.
- **AD-50** — слои: `shared/api` — транспорт, `entities/workspace` — модель и хук, экран — в
  `pages/workspace-settings`; `local/pages-no-shared-lib` не ослаблен.

## Задачи (чеклист)

- [x] `projectionPaths.members(id)` и `projectionPaths.member(id, userId)`.
- [x] `listWorkspaceMembers`: `{ items }` по форме `WorkspaceMember`, `invalid-response` на нарушении формы.
- [x] `removeWorkspaceMember`: `DELETE` без тела и без ключа, `204` как успех.
- [x] `membersState`: `loading | ready | empty | forbidden | error`, `canRemoveMember` с причинами
      (`owner-only`, `self`, `unsupported`).
- [x] `useWorkspaceMembers`: чтение/удаление, `idle/pending/error`, перечитывание после `204`, ни одного
      кеша.
- [x] Секция участников на экране настроек: `testID` по словарю AC8.
- [x] Тесты: чтение любой ролью, `403` как отдельное состояние, `204` и перечитывание, `403`/`404`/`409`/`503`
      на удаление, self-запрет без запроса, `items: []` — пустое состояние, нарушение формы — `invalid-response`,
      count девяти таблиц до/после, отсутствие `email` в логах.
- [x] Статический страж `membersBoundary`: разметка, отсутствие `shared/lib`, `heroui-native`,
      `StyleSheet.create`, hex, отсутствие логов с `email`.
- [x] `changes.ts`, `wipe.ts`, `migrations/index.ts` — без diff по смыслу.
- [x] Гейты 0; границы без diff. Коммит `feat(E8-S3): …` делает разработчик стори.

## Отчёт по сборке

**Что изменено.** Секция участников появилась на экране настроек и читает/убирает участников
прямым REST по контракту 1.1.0: пути `projectionPaths.members(id)`/`member(id, userId)`,
`WorkspaceMember`/`WorkspaceMembersPage` и два метода клиента (`listWorkspaceMembers`,
`removeWorkspaceMember` — `DELETE` без тела и без `Idempotency-Key`, успех строго `204`), чистое
ядро `membersState` (пять фаз, `canRemoveMember` с причинами `owner-only`/`self`/`unsupported`),
контроллер и хук `useWorkspaceMembers` (перечитывание после `204`, одна строка за раз, epoch),
`membersSectionState` в модели экрана и компонент секции. Участники в SQLite не пишутся, схема
остаётся v7, `changes.ts`/`wipe.ts`/`migrations` без diff.

**Переписанные старые ожидания.** Одно: `workspaceSettingsScreenState.test.ts` —
`WORKSPACE_SETTINGS_SCREEN_REQUIRED_TEST_IDS` было `toHaveLength(13)`, стало `23`, потому что AC8
этой стори добавила десять `testID` секции участников в тот же обязательный минимум (второго
словаря нет). Остальные тесты E1–E7 зелёные без правок.

**Числа гейтов** (`evidence/E8-S3-members-gates.txt`): `npx tsc --noEmit` — 0; `npx oxlint` — 0
ошибок на 518 файлах; `npx steiger ./src` — «No problems found»; `npx vitest run` — **201 файл /
2562 теста** (было 197/2471: +4 файла, +91 тест); `npm run ci` — 0. Точечно: `src/entities/workspace`
— 11 файлов / 171 тест, `src/pages/workspace-settings` — 2 / 37, `src/shared/api` — 8 / 214,
`src/test/__tests__/membersBoundary.test.ts` — 14. Один промежуточный полный прогон уронил
`schedulesRepository.test.ts` (не файл этой стори, настоящая SQLite + параллельная нагрузка);
изолированно 19/19 и на повторном полном прогоне 201/201 — число воспроизведено, флейк назван.

**Отклонения и решения.**

1. **Секция существует только у `SHARED` в `READY`** (решение планирования, принято автономно). В
   `DELETING`/`TOMBSTONED` её нет вовсе: экран уже показывает строку состояния саги/надгробия, а
   список, из которого нельзя ничего сделать, был бы приглашением к `409`. Пришедший по гонке
   `409 WORKSPACE_DELETION_IN_PROGRESS` всё равно показывается кодом и гасит действия.
2. **«Девять таблиц» из AC7 — в схеме v7 их восемь.** Пользовательские таблицы перечислены в
   `SESSION_SCOPED_TABLES` (notes, yjs_snapshot, yjs_updates, sync_state, outbox, access_revocations,
   schedules, occurrences) и созданы миграциями 0001–0007. Сравнение `COUNT(*)` и дайджеста сделано
   по всем восьми, то есть ни одна локальная таблица не осталась непроверенной; число в стори
   исправлять не стал (файл плановой нарезки), расхождение зафиксировано здесь.
3. **Страж из раздела «Проверка» №5 пуст by design.** `Select-String` по `*.tsx` на литералы
   `workspace-members-forbidden`/`workspace-member-remove` даёт 0 совпадений: литералы живут только
   в словаре `WORKSPACE_SETTINGS_SCREEN_TEST_IDS`, а разметка читает `IDS.*` — этого требует страж
   E8-S2 `workspaceBoundary` («разметка читает словарь»). Наличие всех десяти `testID` проверяется
   словарём и стражем `membersBoundary`, а не литералом в JSX.
4. **`epic-8-context.md` создан** в `_bmad-output/implementation-artifacts/` (шаг 01 требует файл
   контекста эпика; у E8-S1/S2 его не было). Собран inline по `compile-epic-context.md`: субагенты
   недоступны (глубина исчерпана).
5. **Размер спеки ~3,5k токенов** при рекомендации 900–1600 (не гейт, как и в спеках E8-S1/S2):
   стори кросс-слойная (клиент + модель + хук + экран + пять файлов тестов), и сжатие до 1600
   потеряло бы матрицу отказов, которую проверяет `Matrix Test Audit`.
6. **Косметика отказов переработана на саморевью** (см. `## Review Triage Log` спеки): код сервера
   больше не печатается дважды, локальный запрет после `409` называет сагу, а не «незнакомую роль»,
   заголовок отказа действия говорит про удаление, `2xx ≠ 204` на `DELETE` стал `invalid-response`.
7. **`steiger.config.ts` не правился**: на срез `pages/workspace-settings` (уже существующий) и
   `entities/workspace` (исключение E2-S3) правило `fsd/insignificant-slice` не жалуется,
   `local/pages-no-shared-lib` остаётся включённым и зелёным.

**Долги, которые стори не закрывает** (записаны в `deferred-work.md`): проводка «монтирование →
`open()` → `GET …/members`» и «повторное открытие → новый `GET`» не покрыта поведенческим тестом
(рендерера в стеке нет); соответствие `testID` ↔ видимый текст (включая единственность строки кода)
доказано чистой функцией и стражем, но не рендером. Остальное из «Вне объёма» не тронуто:
приглашения (S4), приём (S5), активный workspace (S6), таблицы/миграции, чистка (барьер AD-32).
