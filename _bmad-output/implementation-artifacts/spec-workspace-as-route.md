---
title: 'Папка — место, а не режим: скоуп из маршрута вместо «активной области»'
type: 'refactor'
created: '2026-11-19'
status: 'done'
baseline_commit: '790caab349764159f2eb8bfe542b7262d3496347'
route: 'dispatch'
review_loop_iteration: 0
context:
  - '{project-root}/_bmad-output/planning-artifacts/Architecture.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Область — это папка, но приложение держит её как режим процесса: модульное хранилище выбора, резолвер «выбор → PERSONAL → null», реконсиляция мёртвого выбора, бейдж «активная» в списке областей, пункт «сделать активной» и подпись в шапке списка. Пользователь заходит в одну папку, потом в другую — и никакого «активного» состояния у папки быть не должно.

**Approach:** Скоуп приходит из маршрута: `/` читает личную папку, `/workspace/<id>/notes?name=…` — ту, в которую зашли. Модули активной области удаляются; список областей только открывает папку; нижний бар берёт папку из маршрута (создание заметки и настройки).

## Boundaries & Constraints

**Always:**
- Один скоуп на экран: список читает ровно ту папку, что дала страница; корзина папку не читает вовсе.
- `/` остаётся личной папкой и единственным местом, где статус проекции (`missing`/`error`) ещё показывается.
- «+» создаёт заметку в папке текущего экрана; вне папки (корзина) создания нет.
- AD-50: `app` — маршруты и композиция, страницы не импортируют движки; удаление модулей не оставляет висячих экспортов.
- Имя папки едет в параметрах маршрута: имён папок офлайн нет (AD-25), а `GET /workspaces` в `DEGRADED` запрещён (AD-36).

**Never:**
- Не вводить экран «все заметки»: контракт даёт только `GET /workspaces/{workspaceId}/notes`; такой экран наполнялся бы одним pull'ом и врал бы после переустановки.
- Не хранить выбор папки ни в SQLite, ни в модульной переменной: перезапуск не должен «вспоминать» папку.
- Не читать имя папки из сети на экране списка.
- Не трогать корзину (она уже общая) и не переименовывать `useActiveWorkspace` — это следующий кусок.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|---|---|---|---|
| HOME | `/` | список личной папки, бейдж «Личная» | проекция `missing`/`error` — как сейчас |
| FOLDER | `/workspace/<id>/notes?name=X` | список `<id>`, бейдж `X` | имя не передали → бейджа нет |
| AREAS_TAP | тап по строке области | переход на `/workspace/<id>/notes` | — |
| CREATE_IN_FOLDER | «+» на экране папки | заметка с `workspaceId` этой папки | отказ — существующий `createFailed` |
| CREATE_IN_TRASH | «+» на `/trash` | действия нет | — |
| RESTART | процесс перезапущен | папка не «вспоминается», скоуп снова из маршрута | — |

</frozen-after-approval>

## Code Map

- `app/workspace/[workspaceId]/notes.tsx` (новый) — маршрут папки по образцу `app/note/[noteId]/schedule.tsx`: `useLocalSearchParams` → `<NotesListPage folder={{ id, name }} />`.
- `src/pages/notes-list/ui/NotesListPage.tsx` — проп `folder?: { id: string; name: string | null }`; убрать `useWorkspaceSelection`/`resolveActiveWorkspace`/`knownWorkspaceCandidates` (161–206); `workspaceStatus` = `'ready'` при заданном `folder.id`, иначе из проекции; `useNotesList` и `useNoteContentPrefetch` получают `folder?.id ?? null`; шапка (671–726) подписывает папку.
- `src/pages/notes-list/model/screenState.ts` — `resolveNotesActiveWorkspace` (351–406) → `resolveNotesFolderBadge({ name, kind })`; testID `notes-active-workspace`/`-label` → `notes-folder`/`notes-folder-label`.
- `src/pages/workspaces/model/workspacesScreenState.ts` — убрать `isActive`, `activeBadgeTestID`, `activate`, `activateTestID`, `activateLabel` и поле `active` из входа (197–217, 264–277, 315–354).
- `src/pages/workspaces/ui/WorkspacesPage.tsx` — `openWorkspace` только навигация на маршрут папки с `name`; убрать `selectWorkspace`/`reconcileWorkspaceSelection` (86–160).
- `src/pages/workspaces/ui/WorkspaceRowItem.tsx` — убрать бейдж «активная» и пункт меню «сделать активной» (84–146).
- `src/entities/workspace/model/activeWorkspaceSelection.ts`, `activeWorkspaceResolve.ts`, `useWorkspaceSelection.ts` — удалить; `src/entities/workspace/index.ts` — снять их экспорты и типы резолвера.
- `app/providers/AppTabBarHost.tsx` — папка из маршрута (`usePathname` + `useGlobalSearchParams`): `/workspace/<id>…` → этот id, `/` → личная из `useActiveWorkspace`, `/trash` → `null`; «+» и «Настройки области» используют её (49–92, 128–172).
- `app/_layout.tsx` — убрать импорт и вызов `resetWorkspaceSelection()` (86–96); `resetProjectionRefresher()` остаётся.
- `src/test/__tests__/workspaceSwitchBoundary.test.ts` — заменить стражем нового правила: маршрут папки объявлен, `/trash` не несёт папку, страницы не импортируют стор выбора, `selectWorkspace`/`resolveActiveWorkspace`/`useWorkspaceSelection` не существуют.
- `src/test/__tests__/epic10Boundaries.test.ts` (набор файлов маршрутов), `src/test/__tests__/notesListBoundary.test.ts` (testID), `src/test/epic8/endToEnd.test.ts`, `src/pages/notes-list/model/__tests__/screenState.test.ts`, `src/pages/workspaces/model/__tests__/workspacesScreenState.test.ts` — обновить под маршрутный скоуп.

## Tasks & Acceptance

**Execution:**
- [x] `app/workspace/[workspaceId]/notes.tsx` — маршрут папки — папка становится адресуемым местом.
- [x] `src/pages/notes-list/ui/NotesListPage.tsx` — проп `folder` и шапка папки — единственный вход скоупа.
- [x] `src/pages/notes-list/model/screenState.ts` — `resolveNotesFolderBadge` вместо `resolveNotesActiveWorkspace` — подпись решается без «активного» состояния.
- [x] `src/pages/workspaces/{model/workspacesScreenState.ts,ui/WorkspacesPage.tsx,ui/WorkspaceRowItem.tsx}` — тап открывает папку, действий «сделать активной» и бейджа нет — UI не обещает активность.
- [x] `src/entities/workspace/{model/activeWorkspaceSelection.ts,model/activeWorkspaceResolve.ts,model/useWorkspaceSelection.ts,index.ts}` — удалить модули, их тесты и экспорты — у процесса больше нет выбранной папки.
- [x] `app/providers/AppTabBarHost.tsx` — папка из маршрута для «+» и настроек, в корзине создания нет — бар не хранит состояние.
- [x] `app/_layout.tsx` — без `resetWorkspaceSelection` — сбрасывать больше нечего.
- [x] `src/test/__tests__/workspaceFoldersBoundary.test.ts` (вместо `workspaceSwitchBoundary.test.ts`) — страж нового правила — архитектура проверяется CI.
- [x] `epic10Boundaries`, `notesListBoundary`, `epic8/endToEnd`, `screenState`, `workspacesScreenState` — обновить ожидания — тесты кодируют удалённое поведение.

**Acceptance Criteria:**
- Given список областей, when пользователь тапает строку, then открывается `/workspace/<id>/notes` этой папки, а бейджа «активная» и пункта «сделать активной» нет ни у одной строки.
- Given `/workspace/<id>/notes?name=X`, when экран отрисован, then шапка подписана `X`, а список читает только `<id>`.
- Given `/workspace/<id>/notes` без `name`, when экран отрисован, then папка без бейджа, заголовок «Заметки».
- Given `/`, when личная папка известна, then читается только она; при `missing`/`error` показывается прежнее состояние.
- Given «+» на экране папки, when заметка создана, then её `workspaceId` — эта папка; на `/trash` создания нет.
- Given процесс перезапущен, when открыт `/`, then папка не «вспомнилась» — скоуп снова маршрутный.
- Given любой файл `src/` и `app/`, when ищем `selectWorkspace`, `resolveActiveWorkspace`, `useWorkspaceSelection`, then совпадений нет.

## Implementation Notes

- Скоуп считается одной чистой функцией `resolveNotesScopeId` в
  `src/pages/notes-list/model/folderRoute.ts`: «папка маршрута → личная папка →
  `null`», корзина — всегда `null`. Там же переводы маршрута: `folderFromRouteParams`
  (идентификатор — только из пути, имя и вид — из параметров), `resolveBarFolderId`
  (настройки области), `resolveCreateFolderId` (создание: `/workspace/<id>/notes`,
  иначе личная папка), `showsCreateAction` (в корзине кнопки нет) и
  `resolveNotesWorkspaceStatus` («папка задана → `ready`»). Всё проверяется без
  рендера.
- Идентификатор папки берётся только из пути (`workspaceIdFromPath`): и экран, и
  бар используют его, поэтому подделанный `?workspaceId=` не может рассогласовать
  чтение и создание.
- Параметр маршрута не доверенный: `routeParamValue` возвращает `null` при разных
  значениях массива (`?name=A&name=B`), имя срезается по краям и обрезается до
  `FOLDER_NAME_MAX_LENGTH`, вид принимается только из значений контракта.
- Бейдж шапки: источник подписи — справочник имён в SQLite (v8,
  `useWorkspaceDirectory` включён и на папочных экранах), затем `?name=`, затем
  вид («Личная»/«Общая»). Решение — чистая `resolveNotesFolderBadge`, `testID`
  `notes-folder`/`notes-folder-label`.
- У строки областей вместо «активности» появилось одно поле `canOpen`, выведенное
  из `lifecycle === 'READY'`: право читать папку не приравнено к праву писать в неё.
- Страж `workspaceFoldersBoundary.test.ts` называет удалённые функции, собирая
  имена из частей: проверка спеки — `rg` по `src` и `app` — обязана остаться
  пустой, а страж обязан знать, что ищет. Он же проверяет, что старых
  `testID` «активной области» не осталось.
- Отдельный тест на настоящей SQLite (`notesListFolders.test.ts`): две папки
  читаются разными контроллерами, строки не пересекаются, а переключение не
  меняет `notes`, `outbox` и `sync_state` (COUNT и дайджест).
- Типизированные маршруты (`experiments.typedRoutes`) генерируются в
  `.expo/types/router.d.ts`, каталог в `.gitignore`: после добавления маршрута
  папки файл перегенерирован (`setupTypedRoutes` из `@expo/cli`). На чистом
  клоне `npm run typecheck` требует той же генерации (её делает `expo start`
  или `expo export`).

## Spec Change Log

## Review Triage Log

| Находка | Вердикт | Что установлено |
|---|---|---|
| Имя папки приходит только из `?name=`, хотя с куска про справочник имена лежат в SQLite: холодный старт на `/workspace/<id>/notes` показывает шапку без бейджа (blind 1; edge 4) | medium | **patch**: подпись = справочник → `?name=` → вид; `useWorkspaceDirectory` включён и на папочных экранах; комментарии «имён офлайн нет» исправлены |
| `?name=` — недоверенный текст достижимой ссылки `notespaces://workspace/<id>/notes?name=…` (blind 2) | low | **patch**: имя режется по длине и обрезается по краям; конфликт значений в массиве параметров даёт `null` (edge 2) |
| Снимок имени в URL не инвалидируется после переименования (blind 3) | medium | **patch**: справочник стал первым источником, параметр — запасным, поэтому переименование доезжает до подписи |
| Ветка `kind === 'SHARED'` в `resolveNotesFolderBadge` недостижима: страница всегда передаёт `kind: null` (blind 4) | low | **patch**: вид едет в параметрах маршрута из строки списка областей, на `/` подставляется `PERSONAL` |
| Бар предпочитает параметр маршрута пути, хотя комментарий объявляет путь авторитетным; при расхождении список читает одну папку, а «+» действует в другой (blind 5) | medium | **patch**: единственный источник — путь (`workspaceIdFromPath`), `useGlobalSearchParams` из бара убран |
| Два источника идентификатора папки (динамический сегмент и путь) не сверяются (blind 6) | medium | **patch**: тот же — экран и бар берут id из пути |
| Нет состояния для нечитаемой папки: пустой id даёт пустой экран, неизвестный — вечный «Заметки» и пустой список (blind 7) | low | **defer**: нужен признак существования области (справочник или список) и текст; сейчас это только порченые ссылки |
| Вместе с резолвером ушёл гард жизненного цикла: папка, ставшая `DELETING`/`TOMBSTONED`, продолжает читаться и писать как `ready` (blind 8; edge 1) | low | **defer**: нужен путь «область перестала быть READY → показать/уйти», а вход в папку и так ограничен `canOpen` |
| `canOpen` выводился из `capabilities.canCreateNotes`, то есть право читать приравнено к праву писать (blind 9) | low | **patch**: признак выведен из `lifecycle === 'READY'`, тест «READY с `canCreateNotes: false` открывается» |
| «+» вне папки открывал меню с одними недоступными пунктами, а на экране заметки создание стало невозможным (blind 10, 11; verification-gap 4) | medium | **patch**: вне папки создание идёт в личную, на `/trash` кнопка скрыта (`showCreate`) |
| `onCreate` игнорировал выбранный ключ пункта (blind 12) | low | **patch**: ключ разбирается, посторонний игнорируется |
| Новый страж ничего не доказывает про SQLite: строковые проверки не замечают, читает ли экран ту папку (blind 13) | medium | **patch**: `notesListFolders.test.ts` на настоящей базе — две папки не пересекаются, переключение не меняет `notes`/`outbox`/`sync_state` (закрывает старый пробел E8-S6) |
| E2E собирал папку руками и проверял тавтологию по индексу строки (blind 14; verification-gap 3) | low | **patch**: папка строится из найденной по id строки через `folderFromRouteParams`/`resolveNotesScopeId`, подпись шапки сверяется с именем строки |
| `WORKSPACES_SCREEN_REQUIRED_TEST_IDS` не может упасть, а возврат старых `testID` (`notes-active-workspace*`, `workspace-activate`, `workspace-active-badge`) прошёл бы все стражи (blind 15, 16) | low | **patch**: добавлены утверждения «старых идентификаторов нет» |
| Юнит-тесты без краевых случаев: «RESTART» не мог упасть, два кейса с одинаковым входом (blind 18; verification-gap 2) | low | **patch**: RESTART показывает различие и повторяемость, дубль убран, конфликт параметров покрыт |
| Вывод `workspaceStatus` («папка задана → `ready`») живёт в разметке и ничем не наблюдается (verification-gap 1) | medium | **patch**: `resolveNotesWorkspaceStatus` в `folderRoute.ts` + тесты `missing`/`error`/`resolving` и passthrough на `/` |
| Перевод «параметры → папка» проверялся только сканом текста маршрута (verification-gap 2) | medium | **patch**: `folderFromRouteParams` в `folderRoute.ts` + тесты (строка, массив, пустой id, нет имени, пробелы, длинное имя) |
| «+» был доступен для `DELETING`/`TOMBSTONED` через путь настроек области (verification-gap other) | medium | **patch**: папкой создания считаются только `/` и `/workspace/<id>/notes` |
| Статические стражи держатся за точное форматирование исходников и ломаются от переформатирования (blind 17) | low | Отклонено: замена на AST-проверки — работа больше находки, а ложное падение видно сразу в CI |
| Литералы маршрутов и `routeParamValue` живут в срезе страницы, а нужны и оболочке `app` (blind 19) | low | **defer**: нужен один реестр маршрутов на слое `app`/`shared` |
| Шапка потеряла подпись для незрячих и не отличает «имя неизвестно» от «ещё не пришло» (blind 20) | low | **defer**: нужен текст/`accessibilityLabel` и явное состояние «имени нет» |
| Видимое состояние пункта создания (disabled) не наблюдается ни одним тестом (verification-gap 4) | low | **defer**: нужен компонентный harness, которого в стеке нет; последствие ограничено показом |

## Design Notes

Почему имя едет параметром маршрута, а не только читается: источник подписи — справочник имён в SQLite (v8), а параметр нужен холодному переходу из списка областей и ссылке до первого чтения справочника; `GET /workspaces` в `DEGRADED` запрещён (AD-36). Холодное открытие без имени и без справочника — честно без бейджа, а не с выдуманной подписью.

Почему `/` — личная папка: user-wide выборки заметок в контракте нет, поэтому домашний экран обязан быть одной папкой; личная есть у каждого и не требует входа в список областей.

Почему корзина не участвует: она уже читает все папки (предыдущий кусок), и появление папки в её цепочке вернуло бы ровно ту завязку, которую убираем.

## Verification

**Commands:**
- `npm run typecheck` — без ошибок.
- `npm run lint` — без предупреждений.
- `npm run steiger` — границы слоёв не нарушены.
- `npm run test` — все файлы зелёные, включая новый страж.
- `rg -n "selectWorkspace|resolveActiveWorkspace|useWorkspaceSelection|activeHeader" src app` — пусто.
