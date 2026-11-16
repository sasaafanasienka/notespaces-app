---
title: 'E8-S6 — Активный workspace: выбор пользователя и фильтр списка заметок'
type: 'feature'
created: '2026-11-16'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: 'eac6d1963832c176c14cdbf0f2264e6f7eb32458'
context:
  - '_bmad-output/implementation-artifacts/epic-8-workspaces/stories/E8-S6-active-workspace-and-notes-filter.md'
  - '_bmad-output/planning-artifacts/epic-8-workspaces/epics.md'
  - 'contracts/releases/1.1.0/openapi.yaml'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Активный workspace сегодня — ровно личный, и выбрать другой нечем. `useActiveWorkspace`
отдаёт `workspaceId` из `ProjectionSnapshot`, который заполняет `resolvePersonalWorkspace`; `NotesListPage`
передаёт этот id в `useNotesList`, а `ActiveWorkspaceView` не знает ни списка, ни выбора. Общие области
создаются, участники и приглашения работают (E8-S1…S5), но их заметки увидеть нельзя: `SHARED` лежит в
проекции (индекс `idx_notes_workspace_updated` есть с E1), а выбрать его нечем. При этом «переключить»
нельзя сделать сбросом: данные, курсор и очередь не должны пострадать.

**Approach:** Активный workspace — **выбор пользователя**, живущий в процессе (`useSyncExternalStore` над
модульным хранилищем) и не переживающий рестарт; его значение считает **чистая** функция
`resolveActiveWorkspace({selection, personalWorkspaceId, workspaces})` по правилу «выбор → PERSONAL →
`null`», без «взять первый». Экран списка областей получает действие «сделать активным» и бейдж активного,
экран заметок — заголовок активной области и чтение `useNotesList` по выбранному `workspace_id`. Само
переключение — **фильтр чтения**: ни `wipeSessionData`, ни `resetProjectionRefresher`, ни записи в SQLite,
ни новой таблицы/колонки, ни нового сетевого пути. Забывание выбора — только в существующем
`ProjectionSessionScope` (выход/смена поколения).

## Boundaries & Constraints

**Always:** переключение — не lifecycle (AD-24, AD-37, AD-41): содержимое `notes`, `yjs_snapshot`,
`yjs_updates`, `sync_state`, `outbox`, `access_revocations`, `schedules`, `occurrences` не меняется, курсор
и `authorization_generation` не трогаются; `wipeSessionData`/`resetProjectionRefresher` не вызываются;
схема остаётся v7 (`LATEST_SCHEMA_VERSION` = 7), `SESSION_SCOPED_TABLES` не меняется, новых таблиц и колонок
нет (AD-25). Список заметок — та же read-модель SQLite: `createWorkspaceNotesList` фильтрует по
`notes.workspace_id`, второй путь данных не появляется. `PERSONAL` — инвариант (AD-10):
`selectPersonalWorkspace` и коды `WORKSPACE_MISSING`/`WORKSPACE_AMBIGUOUS` не меняются, личная область не
теряется и всегда доступна для выбора. Неизвестное значение `kind`/`lifecycle` — `Unsupported`, не маппинг
(AD-38). Синхронизация — только существующий жест `syncNow` (`gesture` из `SYNC_TRIGGER_REASONS`,
`shared/lib/sync/session.ts:89–95`): второго оркестратора, повода, таймера и сетевого пути нет (AD-30).
Слои (AD-50): модель — `entities/workspace`, экраны — `pages/*`; `pages` не импортируют `shared/lib`;
`heroui-native`, `StyleSheet.create` и hex — только в `shared/ui`.

**Never:** персиста выбора (SQLite, SecureStore, `AsyncStorage`, `globalThis`, модульная переменная «на
будущее»); записи выбора в `ProjectionSnapshot` или в `shared/lib/sync`; чтения списка областей на экране
заметок (второй онлайн-поверхности и сетевого прохода в `DEGRADED` не появляется); автоматического
переключения после приёма приглашения (E8-S5 показывает область, но не выбирает её); «взять первый»
`SHARED`; фильтра по workspace в `changes.ts`; правок `contracts/`, спины, `src/shared/api/transport.ts`,
`src/protocol/`, `package.json`; новых зависимостей; переименования/удаления/восстановления области и
участников (S2–S5); переноса заметки между областями (AD-22); очистки данных (только барьер AD-32).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| SELECT-READY | `selection = SHARED-A`, в списке `SHARED-A` с `lifecycle = READY` | активный — `SHARED-A`, `source = 'selection'` | — |
| SELECT-PERSONAL | `selection = PERSONAL`, он же в списке | активный — `PERSONAL` из выбора, имя из выбора | — |
| SELECT-PERSONAL-BY-DEFAULT | `selection = null`, `personalWorkspaceId` есть в списке | активный — `PERSONAL`, `source = 'personal'` | — |
| SELECT-STALE | `selection` есть, в списке его нет (удалён/отозван/`403`) | активный — `PERSONAL`, если он в списке; иначе `null`; выбор снимается экраном, читающим авторитетный список | не «залипает» мёртвым, не «первый из списка» |
| SELECT-NOT-READY | `selection` на `DELETING`/`TOMBSTONED` | активный — `PERSONAL`; действие «сделать активным» у такой строки не показывается | выбор снимается |
| NO-PERSONAL | `personalWorkspaceId = null`, `selection = null`, список не пуст | `null` (не «первый `SHARED`»), работает существующий `notes-list-workspace-missing` | — |
| LIST-UNKNOWN | `DEGRADED`, список областей не прочитан; выбор сделан раньше в этом процессе | активный — выбор, строки читаются из SQLite; синхронизация не начинается | экран не пустой, `DEGRADED` виден баннером |
| LABEL-KNOWN | активный выбран в списке | `notes-active-workspace-label` = `name` выбранной области | — |
| LABEL-UNKNOWN | холодный старт, активный — PERSONAL, имя не кешируется | `notes-active-workspace-label` = «Личная» (вид, а не выдуманное имя) | — |
| SWITCH-STATE | переключение в любую сторону | `COUNT(*)` и дайджест всех таблиц `SESSION_SCOPED_TABLES` совпадают до/после; `wipe`/`reset` не вызваны | — |
| SWITCH-FILTER | строки двух областей в SQLite | контроллер выбранной области отдаёт только её строки, возврат — снова её | — |
| UNSUPPORTED | сервер вернул незнакомый `lifecycle` | список — `workspace-unsupported`, действий и бейджа нет | `Unsupported`, не маппинг |

</frozen-after-approval>

## Code Map

- `src/entities/workspace/model/useActiveWorkspace.ts:49–130` — единственный источник личного `workspaceId`; **не меняется**.
- `src/entities/workspace/model/types.ts:29–48, 66–90` — `ActiveWorkspaceView`/`UseActiveWorkspaceOptions`; остаются как есть.
- `src/entities/workspace/model/workspaceListState.ts:60–66, 222–249` — `WorkspaceRow` и сборка строк; сюда добавляется `lifecycle` (уже провалидирован `workspaceCapabilities`).
- `src/entities/workspace/model/workspaceCapabilities.ts:49–71, 112–184` — `canCreateNotes` = «`READY` + распознанная область»: именно он даёт право «сделать активным» (AC6), второй предикат не заводится.
- `src/entities/workspace/model/useWorkspaceList.ts:172–211` — список областей без кеша; экран списка уже подписан на него.
- `src/pages/workspaces/model/workspacesScreenState.ts:31–141, 197–306` — словарь `testID`, `WorkspacesScreenRow`; здесь появляются `activeBadge`/`activate` и признаки «активна/можно активировать».
- `src/pages/workspaces/ui/WorkspacesPage.tsx:51–88, 241–281` — композиция списка и формы; сюда приходят выбор, резолвер и действие. `PERSONAL` не получает ни одного действия, кроме заметок (AD-10) — «активировать» не действие над областью, а фильтр.
- `src/pages/notes-list/ui/NotesListPage.tsx:71–77, 133–212, 500–527` — литералы `testID`, `useActiveWorkspace`, `useNotesList`, вход в список; меняется источник `workspaceId` и добавляется заголовок.
- `src/pages/notes-list/model/screenState.ts:25–138, 166–240` — типы и `resolveNotesListScreen`; порядок состояний **не переупорядочивается**, новые данные заголовка — отдельная функция.
- `src/entities/note/model/useNotesList.ts:62–122` — контроллер на `workspaceId`, `revision` в зависимостях эффекта; **не меняется** (смена id пересоздаёт контроллер).
- `src/entities/note/model/notesListState.ts` — `createWorkspaceNotesList(workspaceId, mode, …)`: выборка по `workspace_id`; **не меняется**.
- `app/_layout.tsx:74–90` — `ProjectionSessionScope`: единственное место, где забывается состояние на выходе; сюда же — забывание выбора.
- `src/shared/lib/sync/projection.ts:227–295` — `selectPersonalWorkspace`/`resolvePersonalWorkspace`; **не меняются** (AC8).
- `src/test/__tests__/workspaceBoundary.test.ts`, `invitationsBoundary.test.ts` — образцы статического стража (`sources()`/`walk()`, `importsOf`, `SESSION_SCOPED_TABLES`, `openTestDatabase`).
- `src/entities/note/model/__tests__/notesListTrash.test.ts` — образец теста на настоящей SQLite через `createWorkspaceNotesList` и `upsertMany`.
- `src/test/database.ts` — `openTestDatabase()`; `src/test/setup.ts` — `fetch`/`WebSocket` бросают.

## Tasks & Acceptance

**Execution:**
- [x] `src/entities/workspace/model/activeWorkspaceSelection.ts` — process-scoped хранилище: `getSnapshot`/`subscribe`/`select`/`reset`: одно состояние на процесс, без персиста, без БД.
- [x] `src/entities/workspace/model/activeWorkspaceResolve.ts` — чистый `resolveActiveWorkspace` («выбор → PERSONAL → `null`», никогда «первый»), `workspaceCandidates(rows)`, `knownWorkspaceCandidates({personalWorkspaceId, selection})`, `personalWorkspaceCandidateId` и снятие мёртвого выбора `reconcileWorkspaceSelection`.
- [x] `src/entities/workspace/model/useWorkspaceSelection.ts` — `useSyncExternalStore` над хранилищем.
- [x] `src/entities/workspace/model/workspaceListState.ts` — `WorkspaceRow.lifecycle` из провалидированного элемента (нужен резолверу).
- [x] `src/entities/workspace/index.ts` — публичный API среза (выбор, резолвер, хуки, типы).
- [x] `src/pages/workspaces/model/workspacesScreenState.ts` — `workspace-active-badge`, `workspace-activate` (только `canCreateNotes` и не активна), тексты; вход `active`.
- [x] `src/pages/workspaces/ui/WorkspacesPage.tsx` — выбор по нажатию, бейдж активной, снятие мёртвого выбора по авторитетному списку.
- [x] `src/pages/notes-list/model/screenState.ts` — данные заголовка активной области (`resolveNotesActiveWorkspace`), без изменения порядка `resolveNotesListScreen`.
- [x] `src/pages/notes-list/ui/NotesListPage.tsx` — заголовок (`notes-active-workspace`, `notes-active-workspace-label`), чтение по выбранному id, `notes-workspaces-open`.
- [x] `app/_layout.tsx` — забывание выбора в `ProjectionSessionScope` (только выход/смена поколения).
- [x] Тесты: `activeWorkspaceSelection.test.ts`, `activeWorkspaceResolve.test.ts`, дополнения `screenState.test.ts` и `workspacesScreenState.test.ts`, `notesListWorkspaceSwitch.test.ts` (настоящая SQLite), `changes.test.ts` (NOTE_UPSERT общего workspace), `src/test/__tests__/workspaceSwitchBoundary.test.ts` (страж).

**Acceptance Criteria:**
- Given `PERSONAL` и два `SHARED` в `READY`, when выбран `SHARED-A`, then `useNotesList` получает его id и SQLite фильтруется по нему; given возврат на `PERSONAL`, then снова его строки; ни одного нового сетевого запроса за заметками.
- Given переключение, when оно выполняется, then `COUNT(*)` и дайджест всех таблиц `SESSION_SCOPED_TABLES` совпадают до/после, `wipeSessionData`/`resetProjectionRefresher` не вызваны, курсор и `authorization_generation` не изменены, `outbox` не тронут.
- Given `{selection, personalWorkspaceId, workspaces}`, when считается `resolveActiveWorkspace`, then `selection` (если в списке и `READY`) → `personalWorkspaceId` (если в списке) → `null`; «первый `SHARED`» не выбирается никогда.
- Given выбор сделан, when приложение работает, then он виден обоим экранам без записи в SQLite; given `signOut`/`REJECTED`, then забыт в `ProjectionSessionScope`; given холодный старт, then активным будет `PERSONAL`.
- Given активный `SHARED-A` без локальных строк, when жест `syncNow`, then один прогон AD-30 существующим оркестратором; given `DEGRADED`, then переключение работает на локальных данных и синхронизация не начинается.
- Given `lifecycle ≠ READY`, then действия «сделать активным» нет и сохранённый выбор на него не переходит; given `PERSONAL`, then выбор доступен всегда; given `MEMBER` в `SHARED`, then выбор доступен.
- Given разметка, then есть `notes-active-workspace`, `notes-active-workspace-label`, `notes-workspaces-open`, `workspace-activate`, `workspace-active-badge`; решения — в чистых функциях; `pages/notes-list` и `pages/workspaces` не импортируют `shared/lib`.
- Given прежние сценарии E2/E6/E7, then `resolveNotesListScreen` не переупорядочен, `selectPersonalWorkspace` и коды не изменены; переписанные ожидания названы с причиной.
- Given полный прогон, then `tsc`/`oxlint`/`steiger`/`vitest run`/`npm run ci` — код 0; `contracts/`, спина, `transport.ts`, `src/protocol/`, `package.json` — без diff; новых таблиц, колонок и миграций нет.

## Implementation Notes

Решения, принятые на планировании (пользователь их увидит, но они не меняют объявленный результат):

1. **Выбор хранит описание, а не объект контракта.** `{workspaceId, name, kind}` — минимум, чтобы отфильтровать
   список и подписать заголовок, когда список областей уже забыт (AD-51: это не кеш серверного состояния, а
   состояние экрана процесса). `version`/`role`/`ownerId` в выбор не переезжают: их показывает только
   авторитетный список.
2. **Экран заметок не читает `GET /workspaces`.** Его «известные» области — личная из проекции и сделанный
   выбор. Следствия названы: имя личной области до первого выбора неизвестно (в SQLite его нет, AD-25), поэтому
   заголовок называет вид («Личная»); мёртвый выбор снимает экран списка областей — единственный, у кого есть
   авторитетный список. Второй онлайн-поверхности и сетевого прохода в `DEGRADED` не появляется.
3. **`WorkspaceRow.lifecycle`** — значение из уже провалидированного элемента: резолвер обязан проверять
   `lifecycle = READY`, а `canCreateNotes` для этого не годится (это право, а не состояние).
4. **Статус workspace на экране заметок** — `'ready'`, если активный определён: `workspace-missing` остаётся
   ровно значением «workspace не определён», а не «ничего не выбрано» (AC8).
5. **Личный id на экране списка областей** — «ровно одна распознанная `PERSONAL` с `READY`», иначе `null`:
   та же семантика, что у `selectPersonalWorkspace`, но по уже прочитанному списку; сама функция не меняется.
6. **Схема v7 создаёт восемь таблиц, а стори говорит «девять»** (то же расхождение, что в E8-S2/S3/S4/S5).
   Страж сравнивает все восемь из `SESSION_SCOPED_TABLES`; число названо, а не подогнано.

### Что выяснилось при реализации

7. **Публичный API `entities/workspace` тянет React Native** (`useActiveWorkspace` → `deviceAppState`), поэтому
   тесты страниц собирают входы литералами и импортируют **только типы** — иначе vitest падает на разборе
   Flow внутри `react-native`. Тот же приём, что в E8-S4/S5; следствие: «связка экрана» доказывается статическим
   стражем и чистыми функциями, а не рендером.
8. **Steiger `fsd/no-public-api-sidestep` не пускает `entities/note` в `shared/lib/session/wipe` и
   `migrations` даже из теста.** Поэтому «ни одна таблица не изменилась» (AC2) живёт в
   `src/test/__tests__/workspaceSwitchBoundary.test.ts`, где обход публичного API разрешён, а
   `notesListWorkspaceSwitch.test.ts` остался ровно про фильтр (AC1). Это первый прогон, где правило
   поймало план стори: разрез пришлось сделать по слою, а не по удобству.
9. **`outbox` в тестовой фикстуре принимает только валидные команды.** `listByStates` разбирает каждую строку
   очереди и бросает на незнакомом типе (`Unsupported outbox type`), а `entity_id`/`command_id` обязаны совпадать
   с payload. Фикстура `notesListWorkspaceSwitch` кладёт `CREATE_NOTE` чужой области с `commandId` в payload —
   строка реальна, а список её не показывает.
10. **Устаревший вход мог воскресить прежний выбор.** Саморевью поймало гонку: `reconcileWorkspaceSelection`
    получал `selection` из рендера, а применял к текущему хранилищу; если пользователь успевал выбрать другую
    область, снятие старой возвращало старую поверх новой. Теперь решение сверяется с хранилищем
    (`getWorkspaceSelection()`), есть тест «устаревший вход не воскрешает прежний выбор».
11. **Переименование области оставляло старую подпись.** Выбор хранит имя на момент выбора, а `PATCH` из E8-S2
    меняет его в списке. При перечитывании авторитетного списка имя выбора обновляется тем же резолвом, поэтому
    заголовок на экране заметок не отстаёт; значения не кешируются — они заменяются прочитанным.
12. **Старые ожидания переписаны в двух файлах, причина одна:** `WorkspacesScreenInput` получил `active`
    (иначе экран не может решить, чей бейдж и у кого действие), а `WorkspaceRow` — `lifecycle`. В
    `workspacesScreenState.test.ts` во все 11 вызовов добавлено `active: null`, а хелпер `row`/`capabilities`
    получил `lifecycle` с зависимостью `canCreateNotes` от него — иначе тест «не-`READY` не выбирается»
    доказывал бы поведение выдуманных прав. Больше ни одно ожидание не менялось.

## Spec Change Log

Пусто: loopback по `bad_spec` не потребовался.

## Review Triage Log

Саморевью трёх линз (субагенты недоступны: глубина делегирования исчерпана, осталось 0). Промпты и
способ исполнения — `_bmad-output/implementation-artifacts/evidence/E8-S6-review-prompts.md`.

| # | Находка (линза) | Вердикт | Маршрут | Доказательство |
|---|---|---|---|---|
| 1 | `reconcileWorkspaceSelection` получал выбор из рендера, а применял к текущему хранилищу: устаревший вход мог вернуть снятый выбор поверх нового (edge-case) | medium | patch | Решение сверяется с `getWorkspaceSelection()`; тест «устаревший вход не воскрешает прежний выбор поверх нового» (выбран B, вход со старым A → остаётся B). |
| 2 | Имя активной области — снимок момента выбора: после `PATCH` из E8-S2 заголовок на экране заметок оставался старым (blind-hunter) | medium | patch | Авторитетный список обновляет имя выбора тем же резолвом; тест «переименованная область обновляет подпись». |
| 3 | Экран заметок не перечитывает `GET /workspaces`, поэтому мёртвый выбор живёт до открытия списка областей (edge-case) | false | — | Это и есть решение D2: список областей — единственная онлайн-поверхность с авторитетным списком (AD-51), а чтение его с экрана заметок запускало бы сетевой проход в `DEGRADED`, которого AD-36 избегает. `knownWorkspaceCandidates` передаёт ровно то, что экран знает; правило резолва при этом не ослаблено, и `workspaceSwitchBoundary` доказывает цепочку на настоящем списке. |
| 4 | Холодный старт подписывает личную область видом («Личная»), а не именем — AC1 говорит «его `name`» (edge-case) | low | defer | Имени личной области нет в SQLite (AD-25: новой таблицы/колонки нет), а второй онлайн-запрос имён на экране заметок — вторая поверхность чтения. Сценарий AC1 («выбрал `SHARED-A`, вернулся на `PERSONAL`») имя показывает: выбор хранит его. Записано в `deferred-work.md`. |
| 5 | Проводка «`activeWorkspaceId` → `useNotesList`/prefetch/создание заметки» не исполняется ни одним тестом (verification-gap) | medium (unverified) | defer | Рендерера в стеке нет; доказаны чистая цепочка («выбор → резолв → id → чтение SQLite» в `workspaceSwitchBoundary`), фильтр на настоящей SQLite и статический страж разметки. Записано в `deferred-work.md`. |
| 6 | Нажатие `workspace-activate` и эффект снятия мёртвого выбора не проверены поведенчески (verification-gap) | medium (unverified) | defer | То же отсутствие рендерера; проверены `workspacesScreenState` (18 тестов, включая «у активной действия нет»), резолвер и страж. Записано в `deferred-work.md`. |
| 7 | `workspaceStatus` принудительно `'ready'`, когда активный workspace определён, — «скрывает» `workspace-missing` личной области (blind-hunter) | false | — | AC8 требует, чтобы `workspace-missing` значил «workspace не определён». Если пользователь явно выбрал общую область (например, при `WORKSPACE_AMBIGUOUS` личной), workspace определён, и показывать «не найдена» значило бы врать; отказ обновления проекции при этом виден баннером `notes-list-refresh-error`. |
| 8 | `WorkspaceRow.lifecycle` берётся из ответа сервера — незнакомое значение могло бы проехать в резолвер (edge-case) | false | — | `buildWorkspaceListState` возвращает `unsupported` раньше, чем создаёт строку (`isSupportedWorkspace`), поэтому до строки доходят только три значения; страж `workspaceBoundary` держит `Unsupported` как состояние. |
| 9 | `entities/workspace/index.ts` говорил «отвечает на два вопроса», добавляя третий (blind-hunter) | low | patch | Шапка переписана: три вопроса, третий назван явно. |
| 10 | `testID={row.activateTestID ?? undefined}` прячет нарушенный инвариант «есть действие — есть `testID`» (blind-hunter) | low | reject | Ветка входит только при `target !== null`, а `target` и `activateTestID` считаются из одного `canActivate`; отсутствие идентификатора поймал бы страж словаря. Правка добавила бы приведение типа ради недостижимого случая. |
| 11 | Два `PERSONAL` в списке: на экране областей личный id = `null`, бейджа по умолчанию нет (edge-case) | false | — | Это запрет «взять первый» (AC3, AC8): при двух личных выбор по умолчанию не определён; явный выбор общей области работает, а `selectPersonalWorkspace` и `WORKSPACE_AMBIGUOUS` не меняются. |
| 12 | Связка «`signOut`/смена поколения → забывание выбора» проверена только чтением `app/_layout.tsx` (verification-gap) | medium (unverified) | defer | Эффект `ProjectionSessionScope` требует рендерера; страж `workspaceSwitchBoundary` доказывает, что `resetWorkspaceSelection()` вызывается только там и что `resetProjectionRefresher()` — ровно один вызов. Записано в `deferred-work.md`. |

Сводка: `patch` — 3 находки (все внесены, затронутые тесты зелёные), `defer` — 4 (записаны в
`deferred-work.md`), `false` — 3, `low/reject` — 2. Loopback не потребовался: `intent_gap` и `bad_spec` пусты.

## Design Notes

Почему резолвер — чистая функция, а не вычисление в JSX: рендерера в стеке нет, поэтому «выбор → PERSONAL →
`null`», «не-`READY` не выбирается» и «никогда не первый» проверяются без экрана. Экран передаёт только то,
что знает: на списке областей — авторитетный список, на списке заметок — личную область и выбор.

Почему выбор живёт в процессе, а не в SQLite: запоминание между запусками потребовало бы вперёд-миграции
(новая таблица или колонка) ради одного значения, а схема объявлена неизменной (AR7, Приложение B п. 10).
Цена названа честно: после холодного старта активна личная область, пока пользователь не выберет снова.

## Verification

**Commands:**
- `npx tsc --noEmit` — код 0, без вывода.
- `npx oxlint` — 0 предупреждений, 0 ошибок на 545 файлах, 97 правил.
- `npx steiger ./src` — «No problems found» (исключений не требуется).
- `npx vitest run src/entities/workspace` — 19 файлов / 349 тестов, код 0 (было 17 / 320).
- `npx vitest run src/entities/note` — 18 файлов / 224 теста, код 0 (было 17 / 221).
- `npx vitest run src/pages/notes-list` — 1 файл / 45 тестов, код 0 (было 1 / 41).
- `npx vitest run src/pages/workspaces` — 1 файл / 18 тестов, код 0 (было 1 / 13).
- `npx vitest run src/shared/lib/sync/__tests__/changes.test.ts` — 1 файл / 51 тест, код 0 (было 50).
- `npx vitest run src/test/__tests__/workspaceSwitchBoundary.test.ts` — 1 файл / 15 тестов, код 0.
- `npx vitest run` — 215 файлов / 2891 тест, код 0 (было 211 / 2834).
- `npm run ci` — код 0 (215 файлов / 2891 тест), с первого прогона.
- `Get-ChildItem src\entities\workspace,src\pages\workspaces,src\pages\notes-list -Recurse -Include *.ts,*.tsx | Select-String -Pattern "wipeSessionData|resetProjectionRefresher"` — только объявление и ре-экспорт в срезе; продуктовый вызов ровно один, `app/_layout.tsx`.
- `Get-ChildItem src\pages\notes-list,src\pages\workspaces -Recurse -Include *.tsx | Select-String -Pattern "workspaces\[0\]|list\[0\]"` — пусто.
- `git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json` — пусто.

**Результат:** см. `evidence/E8-S6-gates.txt` (все гейты exit 0, стражи из раздела «Проверка» стори
прогнаны дословно и разобраны там же).
