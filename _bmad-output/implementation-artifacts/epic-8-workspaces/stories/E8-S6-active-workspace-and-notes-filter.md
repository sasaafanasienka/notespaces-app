---
story: E8-S6
epic: E8
title: "Активный workspace и фильтр списка заметок: выбор пользователя, а не сброс состояния"
status: done
baseline_commit: e48de553ee1139a72b4546e110c04d556bcfae43
depends_on: [E8-S1]
ad: [AD-24, AD-25, AD-30, AD-37, AD-41, AD-48, AD-50, AD-51]
requirements: [FR5, FR9, FR10, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, AR2, AR6, AR7, AR11]
---

# E8-S6 — Активный workspace и фильтр списка заметок

## Цель

Сделать активный workspace **выбором пользователя**, а не следствием резолва: в списке workspace'ов можно
сделать общий workspace активным, и список заметок читается по нему. Переключение — это **фильтр чтения**, а
не смена жизненного цикла: курсор `sync_state`, `outbox`, проекция, контент и маркеры отзыва остаются на
месте, `wipeSessionData` не вызывается, движок проекции не сбрасывается. «Взять первый» по-прежнему
запрещено, а PERSONAL не теряется и не может исчезнуть из-за чужого выбора.

Сегодня активный workspace — это ровно личный: `useActiveWorkspace` (`src/entities/workspace/model/useActiveWorkspace.ts:49–130`)
отдаёт `workspaceId` из `ProjectionSnapshot`, который заполняет `resolvePersonalWorkspace`
(`src/shared/lib/sync/projection.ts:257–288`); `NotesListPage` (`src/pages/notes-list/ui/NotesListPage.tsx:136`)
передаёт его в `useNotesList` (`:279`), а `useNotesList` (`src/entities/note/model/useNotesList.ts:75`)
создаёт контроллер на этот `workspaceId`. Любой другой workspace в проекции уже лежит — `notes` фильтруется
по `workspace_id` (`createWorkspaceNotesList`, `src/entities/note/model/notesListState.ts:454`) и индекс
`idx_notes_workspace_updated` существует с E1 — но выбрать его нечем: `ActiveWorkspaceView`
(`src/entities/workspace/model/types.ts:29–48`) не знает ни списка, ни выбора.

Два правила фиксируются здесь:

1. **Переключение — не lifecycle.** Ни одна операция AD-32, AD-37 и AD-46 не запускается: данные не
   чистятся, курсор не сбрасывается, очередь не трогается. Меняется один аргумент чтения.
2. **Выбор живёт в процессе и не переживает рестарт.** Запоминание между запусками потребовало бы
   вперёд-миграции (таблица или колонка), а нужда не доказана — схема объявлена неизменной (Приложение B
   нарезки, п. 10). После холодного старта активным снова PERSONAL, и это явное состояние, а не эвристика.

## User story

Как пользователь, у которого есть и личная, и общие рабочие области, я хочу переключаться между ними одним
действием и видеть заметки именно той области, которую выбрал, — чтобы не искать нужную область заново и
чтобы переключение не стирало мои неотправленные изменения и не заставляло ждать повторной синхронизации
всего.

## Acceptance Criteria

**AC1 — Выбор пользователя определяет, что читает список заметок.**
**Given** в списке есть `PERSONAL` и два `SHARED`, все с `lifecycle = READY`,
**When** пользователь выбирает `SHARED-A`,
**Then** список заметок читается по `workspace_id` = `SHARED-A`: `useNotesList` получает именно этот id, а
`createWorkspaceNotesList` фильтрует SQLite по нему (`notes.workspace_id`),
**And** заголовок списка показывает выбранный workspace (`notes-active-workspace-label` — его `name`),
**And** **Given** возврат на `PERSONAL`, **Then** список снова читает личный workspace; ни один из
переключателей не требует нового сетевого запроса за заметками.

**AC2 — Переключение ничего не сбрасывает (AD-24, AD-37).**
**Given** база после E1–E7 с непустыми `sync_state`, `outbox`, `notes`, `yjs_snapshot`, `yjs_updates`,
`schedules`, `occurrences`, `access_revocations`,
**When** пользователь переключает активный workspace (в любую сторону, включая возврат),
**Then** содержимое всех девяти таблиц совпадает до и после (`COUNT(*)` и дайджест),
**And** `wipeSessionData` не вызывается ни разу (обёртка драйвера фиксирует обращения),
`resetProjectionRefresher` не вызывается, `workspaceSource` не подменяется на `local`,
**And** курсор `sync_state.cursor` и `sync_state.authorization_generation` не меняются: следующий pull идёт
с того же места,
**And** **Given** очередь `outbox` не пуста, **Then** ни одна команда не удалена, не изменена и не отправлена
досрочно из-за переключения.

**AC3 — Источник активного workspace — чистая функция, а не «первый подходящий».**
**Given** `{ selection, personalWorkspaceId, workspaces }`,
**When** считается `resolveActiveWorkspace`,
**Then** результат — `selection`, если он есть в списке и его `lifecycle = READY`; иначе `personalWorkspaceId`,
если он есть в списке; иначе `null`,
**And** никогда не выбирается «первый `SHARED` из списка», даже если `selection` пуст, а `personal` не
найден: `null` — валидный результат, и тогда работает существующее состояние `notes-list-workspace-missing`,
**And** **Given** `selection` указывает на workspace с `lifecycle = DELETING`/`TOMBSTONED` или на исчезнувший
(удалён, отозван, `403`), **Then** выбор сбрасывается на PERSONAL и это видно, а не «залипает» мёртвым,
**And** PERSONAL не может быть потерян сменой выбора: он входит в список и остаётся доступным.

**AC4 — Выбор хранится в процессе, а не в базе, и забывается только на выходе.**
**Given** выбор сделан,
**When** приложение продолжает работать,
**Then** выбор виден и на экране списка, и в списке workspace'ов (одно состояние на процесс, подписка
`useSyncExternalStore`), без записи в SQLite и без новой таблицы или колонки (`LATEST_SCHEMA_VERSION` = 7,
миграций нет),
**And** **Given** `signOut`/`REJECTED`, **Then** существующий `ProjectionSessionScope`
(`app/_layout.tsx:74–90`) забывает и выбор, и найденный workspace — **только** в этот момент, не на
переключении,
**And** **Given** холодный старт, **Then** активным будет PERSONAL до нового выбора; это состояние по
умолчанию, названное честно, а не «взяли первый из списка».

**AC5 — Заметки нового workspace приходят существующим путём.**
**Given** активный `SHARED-A`, в котором на устройстве ещё нет строк,
**When** пользователь просит синхронизацию (жест `syncNow` — причина `gesture` из `SYNC_TRIGGER_REASONS`,
`src/shared/lib/sync/session.ts:89–95`),
**Then** выполняется один прогон AD-30 существующим оркестратором, и `NOTE_UPSERT` этого workspace
применяется как любой другой (фильтра по workspace в `changes.ts` нет и не появляется),
**And** второго оркестратора, новой причины триггера, нового таймера и нового сетевого пути нет,
**And** **Given** сессия `DEGRADED`, **Then** переключение по-прежнему работает на локальных данных, а
синхронизация не начинается (AD-36), и это состояние видно, а не выглядит пустым списком.

**AC6 — Роль и статус не дают выбрать недоступное.**
**Given** workspace с `lifecycle ≠ READY`,
**Then** действие «сделать активным» не показывается, а сохранённый выбор на него не переходит (AC3),
**And** **Given** `kind = PERSONAL`, **Then** выбор PERSONAL всегда доступен (`canCreateNotes` из модели ролей
E8-S1, никаких дополнительных ограничений),
**And** **Given** пользователь `MEMBER` в `SHARED`, **Then** выбор этого workspace доступен: заметки в нём он
создаёт и редактирует (AD-11), а отсутствие прав на управление участниками на выбор не влияет.

**AC7 — Разметка, словарь `testID`, слои.**
**Given** экран списка заметок,
**Then** разметка содержит `notes-active-workspace`, `notes-active-workspace-label`, `notes-workspaces-open`
(вход в список workspace'ов),
**And** **Given** экран списка workspace'ов, **Then** разметка содержит `workspace-activate`,
`workspace-active-badge`,
**And** решения принимают чистые функции (`resolveActiveWorkspace`, `screenState` списка), а не JSX,
**And** `pages/notes-list` и `pages/workspaces` не импортируют `shared/lib`; `heroui-native`,
`StyleSheet.create` и hex в новых частях не появляются.

**AC8 — Существующее поведение списка не сломано.**
**Given** прежние сценарии E2/E6/E7 (скелетоны, пустое состояние, корзина, черновики, конфликт, статус
синхронизации),
**When** открыт список,
**Then** все они работают как раньше: состояния `resolveNotesListScreen` (`src/pages/notes-list/model/screenState.ts:166`)
не переупорядочены, `notes-list-workspace-missing` по-прежнему означает «workspace не определён», а не «ничего
не выбрано»,
**And** `selectPersonalWorkspace` и коды `WORKSPACE_MISSING`/`WORKSPACE_AMBIGUOUS` не изменены,
**And** переписанные ожидания (если появятся) названы с причиной в отчёте стори.

**AC9 — Гейты и границы.**
**Given** полный прогон,
**When** гоняют гейты,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** `contracts/`, спина, `src/shared/api/transport.ts`, `src/protocol/`, `package.json` — без diff; новых
зависимостей нет; новых таблиц, колонок и миграций нет.

## Файлы/пути

**Где именно сегодняшнее поведение отсутствует (проверено по коду):**

- `src/entities/workspace/model/useActiveWorkspace.ts:49–130` — хук отдаёт только личный `workspaceId`;
  выбора нет, `options` (`src/entities/workspace/model/types.ts:66–90`) не содержат ни списка, ни выбранного
  id.
- `src/entities/workspace/model/types.ts:29–48` — `ActiveWorkspaceView` без `list`/`selection`; `:93–96` —
  `ActiveWorkspaceResult` только с `refresh`.
- `src/pages/notes-list/ui/NotesListPage.tsx:136` — `useActiveWorkspace({…})`; `:279` — `workspaceId:
  workspace.workspaceId` в `useNotesList`; других источников id нет.
- `src/entities/note/model/useNotesList.ts:75` — `createWorkspaceNotesList(workspaceId, mode)`; смена id
  пересоздаёт контроллер (фильтр), а не данные.
- `src/entities/note/model/notesListState.ts:454` — `createWorkspaceNotesList(workspaceId, mode, …)`:
  выборка по `workspace_id`; никакого «списка всех workspace'ов» здесь нет и не нужно.
- `src/pages/notes-list/model/screenState.ts:166` — `resolveNotesListScreen`; `:67` — `NotesListScreenKind`
  (там есть `workspace-missing`, `workspace-error`, но нет «активный workspace»).
- `src/shared/lib/sync/projection.ts:227–248, 257–288` — резолв личного workspace; эта стори его не меняет.
- `app/_layout.tsx:74–90` — `ProjectionSessionScope`: единственное место, где забывается состояние проекции
  на выходе; сюда же добавляется забывание выбора.
- `src/shared/lib/sync/session.ts:89–95` — `SYNC_TRIGGER_REASONS` включает `gesture`: нового повода не нужно.

**Новые и изменяемые файлы:**

- `src/entities/workspace/model/activeWorkspaceSelection.ts` — новый: process-scoped хранилище выбора
  (`getSnapshot`/`subscribe`/`select`/`reset`), без персиста.
- `src/entities/workspace/model/useWorkspaceSelection.ts` — новый: `useSyncExternalStore` над ним.
- `src/entities/workspace/model/activeWorkspaceResolve.ts` — новый: чистый `resolveActiveWorkspace`.
- `src/entities/workspace/index.ts` — публичный API среза.
- `src/pages/workspaces/ui/WorkspacesPage.tsx` — действие «сделать активным», бейдж активного.
- `src/pages/notes-list/ui/NotesListPage.tsx` — заголовок активного workspace и вход в список.
- `src/pages/notes-list/model/screenState.ts` — данные о заголовке активного workspace (без переупорядочения
  существующих состояний).
- `app/_layout.tsx` — забывание выбора в `ProjectionSessionScope`.
- `steiger.config.ts` — только если правило попросит (точечно, с причиной).
- Тесты: `src/entities/workspace/model/__tests__/activeWorkspaceSelection.test.ts`,
  `activeWorkspaceResolve.test.ts`, `src/pages/notes-list/model/__tests__/screenState.test.ts` (правки
  ожиданий с причиной), `src/test/__tests__/workspaceSwitchBoundary.test.ts`,
  `src/entities/note/model/__tests__/notesListWorkspaceSwitch.test.ts` (переключение на настоящей SQLite).

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/entities/workspace
npx vitest run src/entities/note
npx vitest run src/pages/notes-list
npx vitest run
npm run ci
```

Переключение — фильтр, а не сброс (AC2):

```text
Select-String -Path src\entities\workspace\model\activeWorkspaceSelection.ts -Pattern "wipe|reset|session"
Get-ChildItem src\entities\workspace,src\pages\workspaces,src\pages\notes-list -Recurse -Include *.ts,*.tsx | Select-String -Pattern "wipeSessionData|resetProjectionRefresher"
```

Первая не должна находить вызовов `wipe`/`reset` внутри выбора; во второй продуктовые вызовы допустимы
только там, где они были до стори — в `app/_layout.tsx` (`resetProjectionRefresher` на выходе), а не в
переключении.

Никаких новых таблиц (AC4):

```text
Select-String -Path src\shared\lib\storage\migrations\index.ts -Pattern "LATEST_SCHEMA_VERSION"
Get-ChildItem src\shared\lib\storage\migrations -Include *.ts | Select-Object -ExpandProperty Name
Select-String -Path src\shared\lib\session\wipe.ts -Pattern "SESSION_SCOPED_TABLES" -Context 0,10
```

Список миграций обязан остаться тем же, что после E7 (v1…v7).

Чистая функция выбора (AC3):

```text
Select-String -Path src\entities\workspace\model\activeWorkspaceResolve.ts -Pattern "personalWorkspaceId|READY|null"
Get-ChildItem src\pages\notes-list,src\pages\workspaces -Recurse -Include *.tsx | Select-String -Pattern "workspaces\[0\]|list\[0\]"
```

Вторая обязана быть пустой: «взять первый» нет ни в одном месте.

Слои и диф границ:

```text
Get-ChildItem src\pages\notes-list,src\pages\workspaces -Recurse -Include *.ts,*.tsx | Select-String -Pattern "shared/lib|heroui-native|StyleSheet.create|#[0-9a-fA-F]{3,8}"
git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
```

## Вне объёма

Создание, переименование, удаление и восстановление workspace — E8-S1/S2; участники — S3; приглашения — S4/S5.
Выбор **не** переключается автоматически после приёма приглашения (S5 только показывает workspace) —
автоматическое переключение было бы forward-зависимостью и «прыжком» экрана, поэтому его нет.
Запоминание выбора между рестартами — не делается: потребовало бы вперёд-миграции, схема остаётся v7, цена
названа (Приложение B нарезки, п. 10). Сортировка/фильтры списка заметок, поиск, «все workspace'и одной
лентой», перенос заметки между workspace (AD-22) — не делаются. Правки `contracts/`, спины, `transport.ts`,
`src/protocol/`, `package.json`. Новые зависимости (включая state-менеджеры). Чистка данных — только барьер
AD-32. Приёмка на устройстве.

Долги, которые эта стори **не** закрывает и не прячет: Q2 (серверная чистка `Y.Doc`); вариант B (durable
delete set, контракт 1.2.0); checklist-редактор (R6); awareness; поиск/вложения/E2EE/web; уборка Q16-хвоста;
расхождение стенда (Node 22.23.4 против 24.x спины).

## Ссылки на AD

- **AD-24** — клиент — реплика, а не кэш: переключение меняет фильтр чтения, а не содержимое реплики; экран
  отрисовывается из SQLite без сети.
- **AD-37** — хранилище скоупится по пользователю: смена **пользователя** — wipe, смена **workspace** — нет.
  Здесь это AC2 и явное различие в коде.
- **AD-41** — три состояния, три владельца: активный workspace — эфемерное состояние UI (React), проекция —
  SQLite, намерение — outbox; выбор не переезжает в БД.
- **AD-30** — один оркестратор: переключение пользуется существующим жестом `gesture`, второго конвейера и
  новых триггеров не появляется.
- **AD-48** — переключение не является мутацией: ни `Idempotency-Key`, ни запроса на сервер оно не требует.
- **AD-25** — одно хранилище, одна транзакция: новых таблиц и миграций нет, схема остаётся v7.
- **AD-51** — никакого второго кеша: выбор — не кеш серверного состояния, а состояние экрана процесса.
- **AD-50** — слои: модель выбора — в `entities/workspace`, экраны читают публичный API; `pages` не
  импортируют `shared/lib`.

## Задачи (чеклист)

- [x] `activeWorkspaceSelection`: process-scoped хранилище (`getSnapshot`/`subscribe`/`select`/`reset`), без
      персиста и без БД.
- [x] `useWorkspaceSelection`: `useSyncExternalStore`.
- [x] `resolveActiveWorkspace`: выбор → PERSONAL → `null`; никогда «первый»; не-`READY` не выбирается.
- [x] Экран списка workspace'ов: действие «сделать активным» + бейдж активного.
- [x] Экран списка заметок: заголовок активного workspace, вход в список workspace'ов, чтение по выбранному
      id, существующий жест синхронизации.
- [x] `_layout.tsx`: забывание выбора в `ProjectionSessionScope` (только на выходе).
- [x] Тесты: переключение и фильтр на настоящей SQLite (строки двух workspace'ов), count/дайджест девяти
      таблиц до/после, `wipe`/`reset` не вызваны, fallback на PERSONAL, исчезнувший выбор, `null` при
      отсутствии personal, `DELETING`/`TOMBSTONED` не выбираются, `DEGRADED` без сети.
- [x] Статический страж `workspaceSwitchBoundary`: словарь `testID`, отсутствие «взять первый», `shared/lib`,
      `heroui-native`, `StyleSheet.create`, hex.
- [x] Гейты 0; границы без diff. Коммит `feat(E8-S6): …` делает разработчик стори.

## Отчёт по сборке

**Что сделано.** Активный workspace стал выбором пользователя, а не следствием резолва. В
`entities/workspace` появились три модуля: process-scoped хранилище выбора (`activeWorkspaceSelection`,
`{workspaceId, name, kind}`, без персиста), подписка `useWorkspaceSelection` (`useSyncExternalStore`) и
чистый `resolveActiveWorkspace` («выбор, если он в списке и `READY` → `PERSONAL`, если он в списке →
`null`»; «взять первый» нет ни в одной ветке) вместе с переводами `workspaceCandidates`,
`personalWorkspaceCandidateId`, `knownWorkspaceCandidates` и снятием мёртвого выбора
`reconcileWorkspaceSelection`. Экран списка областей получил бейдж `workspace-active-badge` и действие
`workspace-activate` (ровно там, где `canCreateNotes`, — то есть у `READY`-области, включая `PERSONAL` и
`SHARED` с ролью `MEMBER`), экран заметок — заголовок `notes-active-workspace` /
`notes-active-workspace-label` и чтение `useNotesList`, prefetch и создания заметки по выбранному
`workspace_id`. `ProjectionSessionScope` забывает выбор на выходе и смене поколения — и только там.

Файлы: `src/entities/workspace/model/{activeWorkspaceSelection,activeWorkspaceResolve,useWorkspaceSelection}.ts`
(новые), `model/workspaceListState.ts` (`WorkspaceRow.lifecycle`), `src/entities/workspace/index.ts`;
`src/pages/workspaces/{model/workspacesScreenState,ui/WorkspacesPage}.ts(x)`;
`src/pages/notes-list/{model/screenState,ui/NotesListPage}.ts(x)`; `app/_layout.tsx`. Тесты:
`activeWorkspaceSelection.test.ts` (9), `activeWorkspaceResolve.test.ts` (20),
`notesListWorkspaceSwitch.test.ts` (3, настоящая SQLite), `workspaceSwitchBoundary.test.ts` (15, страж +
`COUNT(*)`/дайджест восьми таблиц), дополнения `screenState.test.ts` (+4, всего 45),
`workspacesScreenState.test.ts` (+5, всего 18), `changes.test.ts` (+1, всего 51). Схема v7,
`SESSION_SCOPED_TABLES`, `contracts/`, спина, `transport.ts`, `src/protocol/`, `package.json` — без
изменений; новых зависимостей нет; `steiger.config.ts` не понадобился.

**Переписанные старые ожидания — два файла, одна причина.** `WorkspacesScreenInput` получил `active`
(иначе экран не может решить, чей бейдж и у кого действие), а `WorkspaceRow` — `lifecycle` (резолвер обязан
проверять `READY` состоянием, а не правом). Поэтому в `src/pages/workspaces/model/__tests__/
workspacesScreenState.test.ts` во все 11 вызовов добавлено `active: null`, а хелперы `row`/`capabilities`
получили `lifecycle` с зависимостью `canCreateNotes` от него: иначе тест «не-`READY` не выбирается»
доказывал бы поведение выдуманных прав, а не контракта. Больше ни одно существующее ожидание не менялось;
`screenState.ts` не переупорядочен, `selectPersonalWorkspace` и коды `WORKSPACE_MISSING`/
`WORKSPACE_AMBIGUOUS` не тронуты (AC8).

**Числа гейтов (2026-11-16, Node v22.23.4, baseline `eac6d196`).** `npx tsc --noEmit` — 0, без вывода;
`npx oxlint` — 0 предупреждений и 0 ошибок (545 файлов, 97 правил); `npx steiger ./src` — «No problems
found»; `npx vitest run src/entities/workspace` — 19/349 (было 17/320); `src/entities/note` — 18/224 (было
17/221); `src/pages/notes-list` — 1/45 (было 1/41); `src/pages/workspaces` — 1/18 (было 1/13);
`src/shared/lib/sync/__tests__/changes.test.ts` — 1/51 (было 50);
`src/test/__tests__/workspaceSwitchBoundary.test.ts` — 1/15 (новый); `npx vitest run` — 215 файлов /
2891 тест (было 211/2834); `npm run ci` — код 0 с первого прогона (215/2891), таймаутов E7-репозиториев не
было. Стражи из раздела «Проверка» прогнаны дословно и разобраны в
`evidence/E8-S6-gates.txt`; промпты саморевью — `evidence/E8-S6-review-prompts.md`.

**Отклонения и названные следствия.**

1. **Имя личной области на холодном старте не показывается.** Заголовок называет вид («Личная»), потому что
   имени в SQLite нет (AD-25: ни таблицы, ни колонки), а второй онлайн-запрос имён на экране заметок был бы
   второй поверхностью чтения и сетевым проходом в `DEGRADED` (AD-36). Сценарий AC1 («выбрал `SHARED-A`,
   вернулся на `PERSONAL`») имя показывает: оно приходит с выбором. Записано в `deferred-work.md`.
2. **Экран заметок не читает `GET /workspaces`.** Его кандидаты — личная область из проекции и сделанный
   выбор. Следствие: мёртвый выбор (область удалена/отозвана) снимается на экране списка областей —
   единственном, у кого список авторитетный. Это цена отказа от второй онлайн-поверхности, а не забытая ветка.
3. **«Девять таблиц» — в схеме v7 их восемь** (то же, что в E8-S2/S3/S4/S5). Страж сравнивает `COUNT(*)` и
   дайджест по всем восьми из `SESSION_SCOPED_TABLES`; ни одна локальная таблица не осталась непроверенной.
4. **`workspaceStatus` принудительно `'ready'`, когда активный workspace определён.** Иначе явно выбранная
   общая область при `WORKSPACE_AMBIGUOUS` личной показывала бы «workspace не найден». AC8 сохранён:
   `workspace-missing` по-прежнему означает «workspace не определён».
5. **Имя выбора обновляется авторитетным списком.** Переименование (E8-S2) не оставляет старую подпись на
   экране заметок; значения не кешируются — заменяются прочитанным. Найдено саморевью, тест есть.
6. **`reconcileWorkspaceSelection` сверяет вход с хранилищем.** Иначе устаревший вход (рендер до нажатия)
   мог вернуть снятый выбор поверх нового. Найдено саморевью, тест есть.
7. **Статический страж уточнён по смыслу.** `Select-String -Pattern "wipe|reset|session"` по
   `activeWorkspaceSelection.ts` находит объявление `resetWorkspaceSelection` и упоминание
   `ProjectionSessionScope`; вызовов чистки внутри выбора нет — это доказано тем, что у модуля нет ни одного
   импорта, и стражем «`resetProjectionRefresher()` ровно один вызов, в `app/_layout.tsx`».

**Что осталось вне доказательств.** Проводки переключения не исполняются ни одним тестом: «`activeWorkspaceId`
→ `useNotesList`», нажатие `workspace-activate`, эффект снятия мёртвого выбора и забывание выбора на
`signOut` проверены чистыми функциями и статическим стражем, но не рендером (в стеке нет
`react-test-renderer`, а публичный API среза тянет React Native). Это записано в `deferred-work.md` вместе
с именем личной области. Саморевью трёх линз (субагенты недоступны, глубина делегирования исчерпана): 12
находок — 3 `patch` (внесены), 4 `defer` (записаны), 3 `false`, 2 `low/reject`; loopback не потребовался.
