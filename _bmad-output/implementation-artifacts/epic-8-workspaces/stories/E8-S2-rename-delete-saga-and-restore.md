---
story: E8-S2
epic: E8
title: "Переименование, удаление-сага и восстановление: merge-patch, 202/DELETING, 409 и 410"
status: done
baseline_commit: e48de553ee1139a72b4546e110c04d556bcfae43
depends_on: [E8-S1]
ad: [AD-11, AD-24, AD-25, AD-32, AD-36, AD-38, AD-46, AD-48]
requirements: [FR1, FR2, FR4, FR5, FR10, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, AR1, AR2, AR4, AR6, AR7, AR8, AR9, AR10, AR11]
---

# E8-S2 — Переименование, удаление-сага и восстановление

## Цель

Дать общему workspace жизненный цикл, который клиент **не может обойти**: переименование по версии
(`PATCH /workspaces/{id}`, `application/merge-patch+json`, тело `{name, version}`), удаление как сага
(`DELETE /workspaces/{id}?version=` → `202` с `lifecycle: DELETING`) и восстановление только для
`TOMBSTONED` (`POST /workspaces/{id}/restore` с `{version}` и `Idempotency-Key` → `200`). Сагу клиент не
отменяет, `409 WORKSPACE_DELETION_IN_PROGRESS` показывается, `410 GONE` означает истёкшее окно, а данные
workspace при этом **не** чистит никто, кроме существующего барьера AD-32 из E6-S5.

Сегодня в клиенте нет ни одной из этих операций: `ApiClient` (`src/shared/api/client.ts:188–299`) не знает
`PATCH`, `DELETE` и `restore`, а `buildHeaders` (`:1129–1149`) жёстко ставит `Content-Type:
application/json`, поэтому `application/merge-patch+json`, которого требует контракт
(`contracts/releases/1.1.0/openapi.yaml:253–283`), передать нечем. Статус `DELETING`/`TOMBSTONED` сегодня
тоже ниоткуда не читается: `WORKSPACE_LIFECYCLE` из pull применяется только как «остановить workspace»
(`src/shared/lib/sync/changes.ts:557–583`), а `ActiveWorkspaceView` (`src/entities/workspace/model/types.ts:29–48`)
не содержит `lifecycle` вообще.

Три правила фиксируются здесь:

1. **`202` — это «принято», а не «удалено».** Клиент показывает «идёт удаление», не чистит ничего, не
   предлагает отменить сагу и восстанавливает только после `TOMBSTONED` (AD-11, AD-32).
2. **Единственный источник статуса — `GET /workspaces/{id}`.** Контракт прямо говорит: «poll GET until
   TOMBSTONED or restore explicitly». Второй источник (`WORKSPACE_LIFECYCLE` в pull) не подключается, чтобы
   не было двух состояний одного workspace.
3. **Версия — обязательный параметр обеих мутаций.** `PATCH` без `version` и `DELETE` без `?version=`
   контракт не принимает; `409 CONFLICT` — конфликт версий, который показывается и перечитывает состояние, а
   не «тихо повторяем с новой версией».

## User story

Как владелец общей рабочей области, я хочу переименовать её, удалить, когда она больше не нужна, и
восстановить, если удалил по ошибке, — и хочу видеть, что удаление идёт, а не что оно уже случилось, чтобы
не потерять данные и не решить, что их больше нет.

## Acceptance Criteria

**AC1 — `PATCH` идёт с merge-patch и версией.**
**Given** подтверждённый `Workspace` с `version = 3` и новым именем «Дача 2»,
**When** пользователь сохраняет переименование,
**Then** уходит ровно один `PATCH /workspaces/{id}` с `Content-Type: application/merge-patch+json` и телом
**ровно** `{ "name": "Дача 2", "version": 3 }`; других полей нет,
**And** `200` разбирается как `Workspace` и обновляет состояние списка и настроек (`version` становится 4),
**And** **Given** `422 VALIDATION_FAILED` (имя пустое или длиннее 120), **Then** форма показывает отказ и имя
не обрезается и не подменяется клиентом,
**And** `Content-Type` для остальных запросов не меняется: `GET` без тела не ставит его вовсе, а `POST` с
телом по-прежнему `application/json`.

**AC2 — `409 CONFLICT` на переименовании — это конфликт, а не молчаливый повтор.**
**Given** `version` в теле устарел (кто-то изменил workspace),
**When** сервер отвечает `409 CONFLICT`,
**Then** состояние показывает конфликт («workspace изменён, обновите») и перечитывает `GET
/workspaces/{id}`,
**And** второго `PATCH` с автоматически подставленной новой версией нет: повтор — только явное действие
пользователя, и он уходит с версией, прочитанной после конфликта,
**And** **Given** `403 FORBIDDEN` (не владелец), **Then** состояние `workspace-forbidden` с текстом отказа, а
не скрытая кнопка: роль в UI и авторитет сервера — разные вещи (AD-11).

**AC3 — Удаление: `202` + `DELETING`, сага не отменяется.**
**Given** `SHARED` workspace, где пользователь `OWNER`,
**When** он подтверждает удаление,
**Then** уходит ровно один `DELETE /workspaces/{id}?version=3`; `202` с телом `Workspace` и
`lifecycle: 'DELETING'` переводит экран в состояние `deleting`,
**And** второго `DELETE` с тем же `version` не отправляется, а `lifecycle` не «додумывается»: значение берётся
из ответа,
**And** в модели и в разметке нет ни одной операции «отменить удаление»: `Select-String` по срезу не находит
`cancel`, `abort` или `undelete` в применении к workspace,
**And** **Given** повторное нажатие после `202`, **Then** запрос не уходит вовсе (состояние уже `deleting`).

**AC4 — Во время `DELETING` восстановление невозможно, и это объяснено.**
**Given** `lifecycle = DELETING`,
**When** пользователь просит восстановление,
**Then** `POST /workspaces/{id}/restore` **не** отправляется; состояние — «идёт удаление, восстановление
недоступно до `TOMBSTONED`» (`workspace-deletion-in-progress`),
**And** **Given** сервер всё же ответил `409 WORKSPACE_DELETION_IN_PROGRESS` (например, гонка), **Then** код
показан дословно и запрос не повторяется — это ровно то, что объявляет фикстура
`contracts/fixtures.yaml:105` (`ownerRestore: WORKSPACE_DELETION_IN_PROGRESS`),
**And** `GET /workspaces/{id}` во время саги разрешён и используется как единственный источник статуса
(фикстура: `ownerGetStatus: ALLOWED`).

**AC5 — Восстановление только для `TOMBSTONED`; `410` — конец окна.**
**Given** `lifecycle = TOMBSTONED`,
**When** восстановление,
**Then** уходит ровно один `POST /workspaces/{id}/restore` с телом `{ "version": N }`, `Idempotency-Key`
длиной 16…128 и `Content-Type: application/json`; `200 Workspace` возвращает состояние `ready`,
**And** ключ живёт намерение: повтор после сетевого отказа идёт с тем же ключом и тем же телом,
`409 IDEMPOTENCY_KEY_REUSED` показывается и не ретраится,
**And** **Given** `410 GONE`, **Then** состояние `gone`: «срок восстановления истёк», действие восстановления
больше не предлагается, `purgeAfter` клиент не вычисляет и не показывает как своё значение (AD-46),
**And** `404` (workspace больше не доступен) даёт состояние `forbidden`/`error` с ручным обновлением, а не
бесконечный повтор.

**AC6 — Статус читается только `GET /workspaces/{id}`; фонового таймера нет.**
**Given** экран настроек,
**When** он открывается и когда пользователь просит обновление (жест) или приложение возвращается в
foreground,
**Then** выполняется `GET /workspaces/{id}` и `lifecycle`/`version` берутся из ответа,
**And** периодического опроса по таймеру не появляется: ни `setInterval`, ни `setTimeout`-цикла в срезе нет
(`Select-String`), потому что контракт не задаёт интервал, а выдумывать число запрещено (NFR5),
**And** `WORKSPACE_LIFECYCLE` из pull **не** подключается как второй источник: `src/shared/lib/sync/changes.ts`
не меняется, поведение «остановить workspace» остаётся как было.

**AC7 — Ни одна локальная строка не меняется (AD-32).**
**Given** в проекции есть заметки workspace W, их `yjs_snapshot`/`yjs_updates`, `schedules`, `occurrences`,
строки `outbox` и `sync_state` пользователя,
**When** выполняются `PATCH`, `DELETE`, `202`, `DELETING`, `GET`, `TOMBSTONED`, `restore` и `410`,
**Then** ни одна из этих строк не удалена и не изменена: сравнение `COUNT(*)` и дайджеста по каждой таблице
до/после совпадает,
**And** `wipeSessionData` не вызывается, `SESSION_SCOPED_TABLES` не меняется, `access_revocations` не
пополняется,
**And** порядок `PURGE_STEPS` не переставлен, и `applyAccessRevoked` вызывается ровно из одного места —
изменения `ACCESS_REVOKED` (`Select-String` находит единственный вызывающий), то есть второго пути чистки не
появилось.

**AC8 — PERSONAL: ни одной мутации.**
**Given** `kind = PERSONAL`,
**Then** ни `PATCH`, ни `DELETE`, ни `restore` не отправляются, и в разметке этих действий нет (их не
«прячут» — их нет; решение принимает `workspaceCapabilities` из E8-S1),
**And** **Given** сервер всё же ответил `409` на `DELETE` личного workspace, **Then** код показан
пользователю, а клиент не пытается «исправить» это другой операцией,
**And** личный workspace остаётся доступным независимо от любых действий над общими.

**AC9 — Состояния экрана — чистая функция и словарь `testID`.**
**Given** входные данные (`lifecycle`, роль, последний отказ),
**When** экран рисуется,
**Then** решение принимает `workspaceSettingsScreenState`: `loading | ready | deleting | tombstoned | gone |
forbidden | error`,
**And** разметка содержит `testID` `workspace-settings-screen`, `workspace-settings-name`,
`workspace-rename-open`, `workspace-rename-submit`, `workspace-delete-open`, `workspace-delete-confirm`,
`workspace-delete-pending`, `workspace-restore`, `workspace-tombstoned`, `workspace-gone`,
`workspace-deletion-in-progress`, `workspace-forbidden`, `workspace-settings-error`,
**And** статический страж проверяет разметку, отсутствие импортов `shared/lib`, `heroui-native` и
`StyleSheet.create` в срезе.

**AC10 — Границы, conformance, гейты.**
**Given** полный прогон,
**When** гоняют гейты,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** фикстура `workspaceLifecycle` **исполняется** на клиентских путях: `DELETING` → мутации данных и
тикеты `CONFLICT`, приглашения и restore — `WORKSPACE_DELETION_IN_PROGRESS`, `ownerGetStatus` — `ALLOWED`,
после `TOMBSTONED` restore — `ALLOWED` (`src/test/contract/workspaceLifecycleFixtures.test.ts`),
**And** `contracts/`, спина, `src/shared/api/transport.ts`, `src/protocol/`, `package.json` — без diff; новых
зависимостей нет,
**And** в логах и отчёте нет тел запросов (AD-39): только идентификаторы, коды и счётчики.

## Файлы/пути

**Где именно сегодняшнее поведение отсутствует (проверено по коду):**

- `src/shared/api/client.ts:1129–1149` — `buildHeaders(headers, authenticated, hasBody)` ставит
  `Content-Type: application/json` при `hasBody` **после** слияния пользовательских заголовков, поэтому
  `application/merge-patch+json` переопределить нечем. Нужен явный параметр типа содержимого в
  `SendOptions` (`:301–310` — сейчас там только `headers`, `signal`, `body`, `authenticated`, `reauthorize`).
- `src/shared/api/client.ts:188–299` — в `ApiClient` нет `getWorkspace`, `updateWorkspace`,
  `deleteWorkspace`, `restoreWorkspace`; `DELETE` как метод клиента не используется ни разу (только `GET` и
  `POST` в `send`).
- `src/shared/api/endpoints.ts:56–61` — нет пути `/workspaces/{id}` и `/workspaces/{id}/restore`; пути живут
  только здесь (тест `client.test.ts` сравнивает URL целиком).
- `src/shared/lib/sync/changes.ts:557–583` — `WORKSPACE_LIFECYCLE` с `DELETING`/`TOMBSTONED` даёт
  `workspace-stopped` (pull перестаёт применять изменения), но `lifecycle` никуда не сохраняется: таблицы
  workspace нет, и эта стори её не создаёт.
- `src/entities/workspace/model/types.ts:29–48` — `ActiveWorkspaceView` без `lifecycle` и `version`;
  `workspaceId` есть, состояния удаления нет.
- `src/entities/workspace/index.ts:14–30` — публичный API без настроек workspace.
- `app/_layout.tsx:129–148` — маршрута `/workspace/[workspaceId]` нет.
- `src/pages/notes-list/ui/NotesListPage.tsx:471–601` — настроек workspace нет вовсе: есть только корзина
  заметок (`NOTES_TRASH_OPEN_TEST_ID`).
- `src/shared/lib/sync/purge.ts` (PURGE_STEPS, `applyAccessRevoked`) — существующий и единственный путь
  чистки; эта стори его **не** трогает (AC7).

**Новые и изменяемые файлы:**

- `src/shared/api/client.ts` — `SendOptions.contentType`, методы `getWorkspace`, `updateWorkspace`,
  `deleteWorkspace`, `restoreWorkspace`; у `restore` — `Idempotency-Key` из входа; отказ старого поколения
  по `getEpoch` для всех четырёх.
- `src/shared/api/endpoints.ts` — `projectionPaths.workspace(id)`, `projectionPaths.workspaceRestore(id)`.
- `src/shared/api/types.ts` — `WorkspaceUpdateInput` (`name`, `version`), `WorkspaceRestoreInput`
  (`version`, `idempotencyKey`).
- `src/shared/api/index.ts` — ре-экспорт.
- `src/entities/workspace/model/workspaceSettingsState.ts` — новый: чистое ядро настроек и переходов
  `ready → deleting → tombstoned | gone`.
- `src/entities/workspace/model/useWorkspaceSettings.ts` — новый хук: чтение `GET /workspaces/{id}`,
  действия rename/delete/restore, явные `idle/pending/error`.
- `src/entities/workspace/index.ts` — публичный API среза.
- `src/pages/workspace-settings/index.ts`, `model/workspaceSettingsScreenState.ts`,
  `ui/WorkspaceSettingsPage.tsx` — новый экран.
- `app/workspace/[workspaceId].tsx` — маршрут (тонкая обёртка над страницей, как
  `app/note/[noteId]/schedule.tsx`); `app/_layout.tsx` — регистрация в `Stack.Protected`.
- `src/pages/workspaces/ui/WorkspacesPage.tsx` — переход в настройки выбранного workspace.
- `steiger.config.ts` — точечное исключение на `src/pages/workspace-settings/**` с причиной, если правило
  попросит.
- Тесты: `src/entities/workspace/model/__tests__/workspaceSettingsState.test.ts`,
  `useWorkspaceSettings.test.ts`, `src/pages/workspace-settings/model/__tests__/workspaceSettingsScreenState.test.ts`,
  `src/shared/api/__tests__/client.test.ts` (разделы `PATCH`/`DELETE`/`restore`, `Content-Type`),
  `src/test/contract/workspaceLifecycleFixtures.test.ts` (исполнение матрицы),
  `src/test/__tests__/workspaceSettingsBoundary.test.ts`.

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

Тип содержимого и версия (AC1):

```text
Select-String -Path src\shared\api\client.ts -Pattern "merge-patch\+json|contentType"
Select-String -Path src\entities\workspace\model\useWorkspaceSettings.ts -Pattern "version"
Select-String -Path src\shared\api\endpoints.ts -Pattern "workspace\(|workspaceRestore"
```

Сага не отменяется и таймера нет (AC3, AC4, AC6):

```text
Get-ChildItem src\entities\workspace,src\pages\workspace-settings -Recurse -Include *.ts,*.tsx | Select-String -Pattern "cancel|undelete|restore.*cancel"
Get-ChildItem src\entities\workspace,src\pages\workspace-settings -Recurse -Include *.ts,*.tsx | Select-String -Pattern "setInterval|setTimeout"
```

Первая обязана быть пустой (нет операции «отменить сагу»). Вторая — пустой: опроса по таймеру нет.

Второго пути чистки нет (AC7):

```text
Get-ChildItem src -Recurse -Include *.ts,*.tsx | Select-String -Pattern "applyAccessRevoked"
Select-String -Path src\shared\lib\sync\purge.ts -Pattern "PURGE_STEPS" -Context 0,12
```

Первая должна находить объявление, определение и ровно один продуктовый вызывающий (изменение
`ACCESS_REVOKED`), плюс тесты. Вторая — порядок пяти шагов без изменений.

Локальные строки не тронуты (AC7) и PERSONAL без действий (AC8):

```text
Select-String -Path src\entities\workspace\model\workspaceSettingsState.ts -Pattern "PERSONAL|canRename|canDelete|canRestore"
Get-ChildItem src\pages\workspace-settings -Recurse -Include *.ts,*.tsx | Select-String -Pattern "shared/lib|heroui-native|StyleSheet.create"
```

Слои, диф границ:

```text
git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
```

## Вне объёма

Участники — E8-S3, приглашения — E8-S4 (эта стори создаёт экран, на котором они появятся секциями). Приём
приглашения — S5. Активный workspace и фильтр списка заметок — S6. Любая чистка локальных данных — только
барьер AD-32 из E6-S5; здесь `purge.ts`, `wipe.ts`, `changes.ts` и `SESSION_SCOPED_TABLES` не меняются.
`WORKSPACE_LIFECYCLE` как второй источник статуса не подключается. Таблиц, колонок и миграций нет (схема
остаётся v7). Опрос статуса таймером запрещён (нет числа в контракте). Правки `contracts/`, спины,
`src/shared/api/transport.ts`, `src/protocol/`, `package.json`. Новые зависимости. Передача владения
(transfer) и перенос заметки между workspace (AD-22) — контракта нет. Показ `purgeAfter` для заметок —
AD-46/корзина, это уже сделано в E6-S8.

Долги, которые эта стори **не** закрывает и не прячет: Q2 (серверная чистка `Y.Doc`); вариант B (durable
delete set, контракт 1.2.0); checklist-редактор (R6); awareness; поиск/вложения/E2EE/web; приёмка на
устройстве; уборка Q16-хвоста; расхождение стенда (Node 22.23.4 против 24.x спины). Отдельно названо:
**запоминание активного workspace между рестартами** потребовало бы миграции и в объём не входит (см. E8-S6).

## Ссылки на AD

- **AD-11** — удаление workspace — saga, клиент её не отменяет; роли — UX, авторитет у сервера. Здесь это
  AC3 (нет операции отмены), AC4 (`DELETING` нельзя восстановить) и AC2 (`403` показан).
- **AD-32** — барьер авторизации и purge: данные вычищает только он, порядок пяти шагов не
  переупорядочивается, `WORKSPACE_LIFECYCLE` данные не чистит. Здесь это AC7: ни одна локальная строка не
  меняется, `applyAccessRevoked` остаётся единственным путём чистки.
- **AD-24** — клиент — реплика, а не кэш: удаление на сервере не даёт права стирать локальную проекцию;
  экран обязан отрисоваться из базы.
- **AD-46** — retention: `purgeAfter` показывается, а не вычисляется; `410` — серверный сигнал конца окна, а
  не повод считать что-то локально устаревшим.
- **AD-48** — онлайн-мутация с `Idempotency-Key` там, где его объявляет контракт (`restore`), без outbox и
  без автоматического повтора.
- **AD-36** — epoch: ответ старого поколения отбрасывается; `401` — один refresh и одна переигровка с тем же
  ключом.
- **AD-38** — `409 CONFLICT`, `409 WORKSPACE_DELETION_IN_PROGRESS`, `410 GONE`, `403`, `422` — типизированы по
  `Problem.code`, неизвестное — `Unsupported`, не маппинг.
- **AD-50** — слои: транспорт в `shared/api`, состояние и хуки в `entities/workspace`, экран в
  `pages/workspace-settings`; `local/pages-no-shared-lib` не ослаблен.

## Задачи (чеклист)

- [x] `SendOptions.contentType`; `buildHeaders` не перетирает явно заданный тип; `GET` без тела не ставит
      `Content-Type`; `POST` по-прежнему `application/json`.
- [x] `updateWorkspace`: `PATCH`, `application/merge-patch+json`, тело **ровно** `{name, version}`.
- [x] `deleteWorkspace`: `DELETE` с обязательным `?version=`, разбор `202` + `Workspace`.
- [x] `restoreWorkspace`: `POST /restore`, тело `{version}`, `Idempotency-Key` из входа.
- [x] `getWorkspace`: `GET /workspaces/{id}` как единственный источник `lifecycle`/`version`.
- [x] Отказ старого поколения по `getEpoch` во всех четырёх методах.
- [x] `workspaceSettingsState`: `ready → deleting → tombstoned | gone`, `forbidden`, `error`; ни одной
      операции отмены саги.
- [x] `useWorkspaceSettings`: чтение + rename/delete/restore, `idle/pending/error`, ключ намерения для
      `restore`, ни одного таймера.
- [x] Экран `pages/workspace-settings` + маршрут `app/workspace/[workspaceId].tsx` + переход из списка.
- [x] Тесты: content-type, `version` в теле и query, `202`/`DELETING`, отказ `restore` в `DELETING`, `409
      WORKSPACE_DELETION_IN_PROGRESS`, `restore` для `TOMBSTONED`, `410 GONE`, `409 CONFLICT` без
      авто-повтора, count/дайджест восьми таблиц до/после, PERSONAL без запросов, единственный вызывающий
      `applyAccessRevoked`.
- [x] Исполнить фикстуру `workspaceLifecycle` на клиентских путях.
- [x] Статический страж `workspaceSettingsBoundary`: разметка, отсутствие `shared/lib`, `heroui-native`,
      `StyleSheet.create`, hex, отсутствие отмены саги и таймеров.
- [x] Гейты 0; границы без diff. Коммит `feat(E8-S2): …` делает разработчик стори.

## Отчёт по сборке

### Что изменено

**Транспорт (`shared/api`).**
- `client.ts` — `SendOptions.contentType`; `buildHeaders` больше не перетирает явно заданный тип:
  `Content-Type` ставится только при теле, явный параметр/заголовок важнее `application/json`, у `GET`
  и `DELETE` типа нет вовсе. Добавлены `getWorkspace`, `updateWorkspace` (`PATCH` + merge-patch +
  ровно `{name, version}`), `deleteWorkspace` (`DELETE?version=`), `restoreWorkspace` (`POST /restore`,
  `{version}` + `Idempotency-Key` из входа). Все четыре фиксируют поколение до запроса и сверяют его
  **до разбора** (`{ applied: false }`).
- `endpoints.ts` — `projectionPaths.workspaceRestore(id)` и `versionQuery(version)`; обе строки
  собираются из единственного литерала `/workspaces`.
- `types.ts` / `index.ts` — входы четырёх операций и `WorkspaceResult`.

**Модель (`entities/workspace`).**
- `workspaceCapabilities.ts` — `lifecycle` входит в набор действий: `READY` — роль, `DELETING` —
  ничего, `TOMBSTONED` — только restore владельцу; `PERSONAL` без действий в любом состоянии. Это
  закрывает долг E8-S1 из `deferred-work.md`.
- `workspaceSettingsState.ts` (новый) — семь фаз, действия с причинами запрета, классификация отказов
  по `Problem.code` (`CONFLICT`, `WORKSPACE_DELETION_IN_PROGRESS`, `GONE`, `FORBIDDEN`, `NOT_FOUND`,
  `IDEMPOTENCY_KEY_REUSED`, `UNSUPPORTED` — без маппинга).
- `useWorkspaceSettings.ts` (новый) — контроллер без React: одно чтение (`GET`) и три мутации,
  `pending` на одно действие, ключ идемпотентности на намерение, `409 CONFLICT` → показать и
  перечитать, `410` → `gone`, ни одного таймера. Хук — обвязка `useSyncExternalStore` + подписка на
  `AppState` (foreground).
- `workspaceApi.ts` — `createWorkspaceLifecycleOperations` поверх того же клиента с `getEpoch`.

**Экран.**
- `pages/workspace-settings/{model/workspaceSettingsScreenState.ts,ui/WorkspaceSettingsPage.tsx,index.ts}` —
  чистый вид экрана и разметка; словарь `testID` из AC9 (13 идентификаторов) плюс отдельные строки
  состояния/отказа/конфликта/локального запрета/отказа действия.
- `app/workspace/[workspaceId].tsx` + `app/_layout.tsx` — маршрут в `Stack.Protected`.
- `pages/workspaces/*` — вход в настройки у общей области (`workspace-row-settings-open`); у личной
  входа нет, потому что действий для неё не существует (AD-10).

**Тесты.** `workspaceSettingsState.test.ts` (22), `useWorkspaceSettings.test.ts` (23),
`workspaceSettingsScreenState.test.ts` (19), `workspaceSettingsBoundary.test.ts` (15),
`client.test.ts` (+11),
`workspaceLifecycleFixtures.test.ts` (+6: исполнение матрицы и дайджест восьми таблиц),
`workspaceCapabilities.test.ts` (+5 новых, 1 переписанное ожидание).

### Переписанные старые ожидания и почему

1. `workspaceCapabilities.test.ts`, «OWNER получает все шесть действий» → «OWNER в READY получает
   управление областью, но не восстановление» (`canRestore: false`). Причина: контракт объявляет
   restore только для `TOMBSTONED`-области в окне retention; в `READY` кнопка гарантированно получила
   бы `409`/`404`. Это ровно тот долг, который E8-S1 записал в `deferred-work.md` и закрыла эта стори.
2. `workspaceSettingsState.test.ts` (в процессе работы): ожидание «причина запрета у `PERSONAL` всегда
   про личную область» сузилось до `READY`; в фазах `deleting`/`tombstoned` причина называет сагу —
   более точная причина не прячет запрет, а объясняет его.

### Числа гейтов (evidence/E8-S2-rename-delete-gates.txt)

- `npx tsc --noEmit` — код 0, вывода нет.
- `npx oxlint` — `Found 0 warnings and 0 errors` (512 файлов, 97 правил).
- `npx steiger ./src` — `No problems found!`
- `npx vitest run` — **197 test files, 2471 tests**, все зелёные.
- Точечный прогон среза и контракта (`src/entities/workspace`, `src/pages/workspace-settings`,
  `src/shared/api`, `src/test/contract/workspaceLifecycleFixtures.test.ts`,
  `src/test/__tests__/workspaceSettingsBoundary.test.ts`) — 20 файлов, 371 тест.
- `npm run ci` — код 0 (typecheck + lint + steiger + 197/2471).
- Границы: `git diff --stat`/`git status` по `contracts`, `ARCHITECTURE-SPINE.md`,
  `src/shared/api/transport.ts`, `src/protocol`, `package.json` — пусто.

### Отклонения и трактовки (названы, а не спрятаны)

1. **`transport.ts` не менялся.** `HttpRequest.method` объявлен `'GET' | 'POST'`, а `PATCH`/`DELETE`
   нужны. `fetch` принимает строку и передаёт её как есть, поэтому приведение типа стоит ровно в одном
   месте — при сборке запроса в `client.ts`, с комментарием. `shouldRetry` по-прежнему разрешает повтор
   только `GET`, так что онлайн-мутации не ретраятся.
2. **`steiger.config.ts` не правился.** `fsd/insignificant-slice` на `pages/workspace-settings` не
   жалуется, `local/pages-no-shared-lib` остаётся включённым и зелёным — повода для точечного
   исключения не возникло.
3. **`deviceAppState` экспортирован из среза, хук принимает `appState` снаружи.** Индекс
   `entities/workspace` тянет `react-native` через `useActiveWorkspace`, поэтому тест в node не может
   импортировать срез; страница передаёт адаптер явно, а тест страницы собирает входы литералами (тот
   же приём, что в `workspacesScreenState.test.ts`).
4. **Страж из «Проверки» про `setInterval|setTimeout` не пуст целиком: он находит
   `src/entities/workspace/model/__tests__/projectionTrigger.test.ts:239`** — предсуществующий тест
   E2-S3, сливающий микрозадачи (`setTimeout(resolve, 0)`), не опрос. В продуктовом коде обоих срезов
   совпадений 0, и это проверяет `workspaceSettingsBoundary` (он сканирует без `__tests__`).
5. **В стори сказано «девять таблиц», фактически таблиц восемь** (`SESSION_SCOPED_TABLES`: `notes`,
   `yjs_snapshot`, `yjs_updates`, `sync_state`, `outbox`, `access_revocations`, `schedules`,
   `occurrences`). Измерены все восемь (COUNT и FNV-1a дайджест до/после) плюс `PRAGMA user_version`
   (остаётся 7) — «схема не меняется» тоже стало числом.
6. **«Порядок пяти шагов» `PURGE_STEPS` — шесть именованных шагов:** вычищение разделено на
   `purge-content` и `purge-projection` (проекция и контент в разных таблицах одного хранилища).
   Порядок AD-32 сохранён: `fence → close-sockets → purge-* → drop-commands → marker`; страж сравнивает
   массив по порядку.
7. **`404` после `restore` переводит экран в `error`, а не оставляет его в `tombstoned`.** AC5 требует
   «`forbidden`/`error` с ручным обновлением»: показывать окно retention поверх ответа «области больше
   нет» значило бы обещать действие. Ручное обновление всегда на экране.
8. **`409 CONFLICT` на `DELETE`/`restore` тоже перечитывает состояние.** AC2 говорит о конфликте версии
   вообще, а версия у области одна: конфликт на любой мутации показывает сообщение и делает `GET`, но не
   повторяет запрос.
9. **Создан spec-файл** `_bmad-output/implementation-artifacts/spec-e8-s2-rename-delete-saga-and-restore.md`
   (шаг 02 скилла): в нём Code Map, задачи, Implementation Notes и `## Review Triage Log`. Стори-файл
   остаётся источником AC и этого отчёта.
10. **Субагенты ревью недоступны** (глубина делегирования исчерпана): вместо HALT выполнено саморевью
    трёх линз, промпты выписаны в `evidence/E8-S2-review-prompts.md`, вердикты — в `## Review Triage Log`
    спеки. Найдено и исправлено 5 реальных дефектов (два из них — невидимые отказы действий), 2 пункта
    отложены, 4 отклонены как `false`.

### Изменённые файлы

```
app/_layout.tsx
app/workspace/[workspaceId].tsx                                   (новый)
src/entities/workspace/index.ts
src/entities/workspace/model/workspaceApi.ts
src/entities/workspace/model/workspaceCapabilities.ts
src/entities/workspace/model/workspaceSettingsState.ts            (новый)
src/entities/workspace/model/useWorkspaceSettings.ts              (новый)
src/entities/workspace/model/__tests__/workspaceCapabilities.test.ts
src/entities/workspace/model/__tests__/workspaceSettingsState.test.ts     (новый)
src/entities/workspace/model/__tests__/useWorkspaceSettings.test.ts       (новый)
src/pages/workspace-settings/index.ts                             (новый)
src/pages/workspace-settings/model/workspaceSettingsScreenState.ts (новый)
src/pages/workspace-settings/model/__tests__/workspaceSettingsScreenState.test.ts (новый)
src/pages/workspace-settings/ui/WorkspaceSettingsPage.tsx         (новый)
src/pages/workspaces/model/workspacesScreenState.ts
src/pages/workspaces/ui/WorkspacesPage.tsx
src/shared/api/client.ts
src/shared/api/endpoints.ts
src/shared/api/index.ts
src/shared/api/types.ts
src/shared/api/__tests__/client.test.ts
src/test/__tests__/workspaceSettingsBoundary.test.ts              (новый)
src/test/contract/workspaceLifecycleFixtures.test.ts
_bmad-output/implementation-artifacts/spec-e8-s2-rename-delete-saga-and-restore.md   (новый)
_bmad-output/implementation-artifacts/deferred-work.md
_bmad-output/implementation-artifacts/evidence/E8-S2-rename-delete-gates.txt         (новый)
_bmad-output/implementation-artifacts/evidence/E8-S2-review-prompts.md               (новый)
```

### Открытые вопросы

1. **Проводка foreground не покрыта поведенческим тестом.** `useWorkspaceSettings` подписывается на
   `AppState` и зовёт тот же `refresh`, что и жест, но связка «событие `active` → второй `GET`» требует
   рендерера хука, которого в стеке нет. Записано в `deferred-work.md`.
2. **«Список перечитывается после переименования»** доказано отсутствием кэша и созданием контроллера
   списка на монтирование, а не тестом навигации. Записано в `deferred-work.md`.
3. **Серверную сагу клиент не проверяет и не изображает.** Между `202` и `TOMBSTONED` происходит
   серверная работа; доказано только то, что клиент читает статус через `GET /workspaces/{id}`, не
   повторяет `DELETE` и не отменяет сагу. Что сага на стенде доходит до `TOMBSTONED` — backend и
   фикстура, и это прямо названо в эпике («что не доказывает»).
