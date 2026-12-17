---
title: 'Общая шапка PageHeader и навигация «назад» на списке заметок и в открытой заметке'
type: 'feature'
created: '2026-12-02'
status: 'done'
review_loop_iteration: 0
followup_review_recommended: true
baseline_revision: '20db9703d8ea09d549aa1178814e78bb062f883a'
context:
  - '_bmad-output/specs/spec-notes-pages-redesign/SPEC.md'
  - '_bmad-output/specs/spec-notes-pages-redesign/header-contract.md'
  - '_bmad-output/specs/spec-notes-pages-redesign/page-layouts.md'
warnings: ['oversized']
deferred:
  - summary: >-
      У общей шапки и правила «история или fallback» нет исполняемого теста: гарантия держится
      на статических стражах и ручном прогоне на эмуляторе.
    evidence: |-
      В закреплённом стеке нет рендерера React Native, поэтому все стражи разметки статические:
      `npm run test` не упадёт, если `PageHeader` перестанет рисовать кнопку «назад» или
      `usePageBack` начнёт звать `replace` при непустой истории. Закрывается введением тестового
      рендерера на уровне проекта, а не этой стори.
    location: >-
      src/shared/ui/page-header/PageHeader.tsx, src/shared/ui/page-header/usePageBack.ts
    severity: low
---

<intent-contract>

## Intent

**Problem:** Верх страницы собирается на месте на каждом экране: у списка заметок это бейдж папки, индикатор синхронизации и заголовок `Notes` внутри прокрутки, у открытой заметки — ряд «`Schedule` + статус соединения». Высота, отступы и место «назад» расходятся, а правило «история или fallback» не существует вовсе: `router.back()` зовётся напрямую и на пустой истории не срабатывает.

**Approach:** Новый срез `shared/ui/page-header`: тупой `PageHeader` (кнопка «назад», заголовок с подзаголовком, слот правых действий — всё пропсами) и хук `usePageBack({ fallback })`, который и держит правило «история или fallback». На срез переводятся два экрана — список заметок (вместе с корзиной) и открытая заметка; `entities/note` начинает отдавать `workspace_id` и `updated_at` из уже читаемой строки `notes`, чтобы fallback заметки вёл в список её папки.

## Boundaries & Constraints

**Always:** высота шапки 56, фон `bg`, нижняя граница `border`, горизонтальные отступы 16, промежуток между зонами 8, правые действия не сжимаются; верхний safe-area даёт `Screen` — второго отступа нет. Шапка вне прокрутки: контент скроллится под ней и не прячет её ни в одном состоянии. `testID`: `page-header`, `page-header-back`, `page-header-title`, `page-header-subtitle`, `page-header-actions`; `accessibilityRole="header"` один на экран; порядок фокуса «назад» → заголовок → правые действия; зона нажатия «назад» 44×44, иконка `chevron-back` через `Icon`. Заголовок — `variant="title"` в одну строку с многоточием, подзаголовок — `variant="hint"` `tone="muted"` в одну строку. Подписи только из `COPY`, цвета только из семантических токенов. В слоте правых действий допустимы иконки и текстовое действие режима (Edit/Done) с видимой подписью из `COPY` и областью нажатия не меньше 44; доступность, disabled и причину решает экран, шапка остаётся тупой. «Назад» на заметке без истории ведёт в список её папки, на списке — в области, на корне кнопки нет. Системный возврат не отключается и не подменяется.

**Never:** не класть правило «история или fallback» в `src/shared/lib` (Steiger `local/pages-no-shared-lib` и `src/test/__tests__/notesListBoundary.test.ts`); шапка не знает ни про базу, ни про маршруты, ни про сессию — только `onBack` и готовые элементы. Не менять нижний таббар (`src/widgets/app-tab-bar/**`, `app/providers/AppTabBarHost.tsx`), маршруты и `Stack` в `app/_layout.tsx`, документную модель и контентный протокол моста, экран расписания. Не откатывать и не переформатировать ранее закоммиченные правки (`src/shared/ui/text/Text.tsx`, `src/pages/workspaces/ui/WorkspacesPage.tsx`, `src/pages/workspaces/ui/WorkspaceRowItem.tsx`, `package.json`, `scripts/dev-android.mjs`); `Text.tsx` в этой стори не редактируется вовсе. Не заводить новых данных, полей схемы, второго источника `workspaceId`, второго `testID` «назад», второй шапки и второй кнопки расписания. Не ослаблять существующие стражи: `testID` меняется только явной заменой с правкой теста.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| HISTORY_PRESENT | `router.canGoBack() === true` | `router.back()`; `fallback` не используется | No error expected |
| LIST_NO_HISTORY | истории нет, экран списка заметок или корзины | `router.replace(ROUTES.workspaces)` | No error expected |
| NOTE_NO_HISTORY | истории нет, заметка с известным `workspaceId` | `router.replace(folderNotesTarget({ id: workspaceId }))` → `/workspace/<id>/notes` | No error expected |
| NOTE_NO_HISTORY_NO_WORKSPACE | черновик: строки `notes` ещё нет, `workspaceId === null` | `router.replace(ROUTES.workspaces)` — «назад» без fallback не остаётся | Degenerate case named, not silent |
| ROOT_SCREEN | экран областей (`/`) | кнопки «назад» нет: `page-header-back` не рендерится | No error expected |
| LONG_TITLE | заголовок или подзаголовок длиннее зоны | одна строка с многоточием, высота шапки не растёт | No error expected |
| NO_TITLE | открытая заметка (заголовок живёт в контенте) | заголовок и подзаголовок не рендерятся, `page-header-title`/`page-header-subtitle` отсутствуют | No error expected |
| RIGHT_TEXT_ACTION | правые действия содержат текстовое действие режима (Edit/Done) | шапка рендерит его в слоте с подписью из `COPY` и областью нажатия не меньше 44; disabled и причина приходят пропсами; заголовок сжимается, действие не сжимается | No error expected |

</intent-contract>

## Code Map

- `src/shared/ui/page-header/PageHeader.tsx` — **новый** срез: тупой компонент. `Box` `className="h-14 flex-row items-center border-b border-border bg-bg"` `paddingX="md"` `gap="sm"`; левая зона — `ActionIcon icon="chevron-back" size="md"` (44×44 из `SIZE.md`), только при `onBack`; центр — `Box className="flex-1"` с `accessibilityRole="header"` `accessible` и `testID="page-header-title"`, внутри `Text variant="title" numberOfLines={1}` и `Text variant="hint" tone="muted" numberOfLines={1}` `testID="page-header-subtitle"`; справа — `Box className="flex-row items-center shrink-0" gap="sm" testID="page-header-actions"`. Экспортирует `PAGE_HEADER_TEST_IDS`.
- `src/shared/ui/page-header/usePageBack.ts` — **новый**: `usePageBack({ fallback }: { readonly fallback: Href })` → `useCallback(() => { router.canGoBack() ? router.back() : router.replace(fallback) })`. `useRouter` из `expo-router`, тип `Href` — оттуда же. Здесь и только здесь живёт правило.
- `src/shared/ui/page-header/index.ts` — **новый**: экспорт `PageHeader`, `PAGE_HEADER_TEST_IDS`, `usePageBack` и их типов.
- `src/shared/ui/index.ts` — добавить `export * from './page-header';` (между `popover` и `provider` — алфавитный порядок файла).
- `src/pages/notes-list/ui/NotesListPage.tsx` — шапка заменяет блок `NOTES_FOLDER_TEST_ID`/`NOTES_FOLDER_LABEL_TEST_ID` + `notes-sync-status` + `Text variant="title"` (строки 762–819): `title` = `COPY.notes.title` / в корзине `COPY.notes.trashTitle`, `subtitle` = `folderBadge.label` (+ `subtitleAccessibilityLabel={folderBadge.accessibilityLabel}` — страж `workspaceFoldersBoundary.test.ts:226` ищет эту подстроку), `onBack` = `usePageBack({ fallback: ROUTES.workspaces })`, `actions` = существующий индикатор (`Box testID="notes-sync-status"`, `Spinner testID="notes-sync-spinner"` / `Icon`) + шестерёнка `ActionIcon icon="settings-outline"` с `router.push({ pathname: FOLDER_SETTINGS_ROUTE, params: { workspaceId: folder.id } })` и подписью `COPY.notes.workspaceSettings`, только когда `folder !== undefined`. Шапка — вне `FlashList`; баннеры (`SessionNotice`, `refreshBanner`) и состояния остаются под ней. `useAppScrollPaddingBottom` и `FlashList` не трогаются.
- `src/pages/note-view/ui/NoteViewPage.tsx` — `Box padding="md" gap="sm"` со строкой `Schedule` и `NoteConnectionBadge` (строки 231–259) заменяется шапкой: `title`/`subtitle` не передаются, справа — `NoteConnectionBadge` с прежним `testID={view.connectionTestID}` (без роли кнопки) и существующее действие расписания `ActionIcon icon="calendar-outline"` `testID="note-schedule-open"` `accessibilityLabel={COPY.noteView.openScheduleA11y}` `router.push({ pathname: NOTE_SCHEDULE_ROUTE, params: { noteId } })`; `onBack` = `usePageBack({ fallback: note.workspaceId === null ? ROUTES.workspaces : folderNotesTarget({ id: note.workspaceId }) })`.
- `src/entities/note/model/noteSession.ts` — `NoteSessionView` получает `workspaceId: string | null` и `updatedAt: string | null`; `INITIAL_NOTE_SESSION_VIEW` — `null`/`null`; `ActiveSession` — те же два поля; `start()` пишет их из `NoteSessionNote` и публикует через `publishFor`; в `publish()` сравнение дополняется двумя полями. `NoteSessionNote` получает необязательные `workspaceId?`/`updatedAt?` (как `scheduleKind`): черновик и старые харнессы их не передают.
- `src/entities/note/model/useOpenNote.ts` — `readNote` (строки 167–189) добавляет `workspaceId: row.workspace_id`, `updatedAt: row.updated_at` из уже прочитанной `NoteRow` (`src/shared/lib/storage/repositories/noteMapping.ts:24`); второго запроса нет.
- `src/test/__tests__/notesListBoundary.test.ts` — явная замена: `notes-folder`/`notes-folder-label` больше не в странице, их место — `page-header-subtitle` в срезе шапки; проверка «страница передаёт подзаголовок» + `expect(page).not.toContain('notes-folder-label')`.
- `src/test/__tests__/pageBackFallback.test.ts` — **новый** страж таблицы fallback (см. задачи).

## Tasks & Acceptance

**Execution:**
- `src/shared/ui/page-header/PageHeader.tsx`, `usePageBack.ts`, `index.ts` — создать срез по контракту шапки; `onBack`, `title`, `subtitle`, `actions` — пропсы, ни одного импорта базы/маршрутов/сессии в `PageHeader` — шапка остаётся тупой.
- `src/shared/ui/index.ts` — экспортировать срез — единственная дверь к разметке (AD-52).
- `src/entities/note/model/noteSession.ts` — отдать `workspaceId`/`updatedAt` в снимке — fallback заметки требует `workspaceId`, второго источника не заводим.
- `src/entities/note/model/useOpenNote.ts` — заполнить их из строки проекции — чтение уже происходит, новых запросов нет.
- `src/pages/notes-list/ui/NotesListPage.tsx` — поставить шапку над `FlashList`, убрать самодельный верх — CAP-1 на списке и в корзине.
- `src/pages/note-view/ui/NoteViewPage.tsx` — поставить шапку, убрать ряд `Schedule`+статус — CAP-1 на заметке.
- `src/test/__tests__/notesListBoundary.test.ts` — перевести ожидания `notes-folder`/`notes-folder-label` на `page-header-subtitle` явной заменой — контракт `testID` не ослабляется.
- `src/test/__tests__/pageBackFallback.test.ts` — новый страж: `PageHeader`/`usePageBack` объявляют `page-header-*` и правило `canGoBack()` → `back()`/`replace(fallback)`; список → `ROUTES.workspaces`; заметка → `folderNotesTarget`; `WorkspacesPage.tsx` не рендерит `page-header-back`; в `app/_layout.tsx` и страницах нет `BackHandler`, `gestureEnabled: false`, `headerBackVisible` — системный возврат не отключён.

**Acceptance Criteria:**
- Given история переходов непуста, when пользователь нажимает «назад» в шапке списка или заметки, then вызывается `router.back()`.
- Given холодный старт сразу на `/workspace/<id>/notes` без истории, when нажата «назад», then открывается список областей (`/`).
- Given холодный старт сразу на `/note/<id>` без истории, when нажата «назад», then открывается `/workspace/<id>/notes` этой заметки, а при неизвестном `workspaceId` — `/`.
- Given список заметок в любом состоянии (загрузка, пусто, ошибка, недоступная папка, корзина), when экран отрисован, then шапка на месте и не прокручивается вместе с `FlashList`.
- Given открытая заметка, when экран отрисован, then в шапке есть «назад» и индикатор соединения с прежним `testID`, а ряда `Schedule`+статус нет.
- Given длинный заголовок или имя папки, when экран отрисован, then заголовок и подзаголовок обрезаны многоточием в одну строку и высота шапки равна 56.

## Design Notes

**Один `accessibilityRole="header"`.** Контейнер заголовка — `Box` с `accessible` + `accessibilityRole="header"`: незрячий получает один элемент «заголовок + подзаголовок», а порядок фокуса совпадает с порядком разметки («назад» → заголовок → действия). `Text` не расширяется: `src/shared/ui/text/Text.tsx` — чужая закоммиченная правка этой сессии и трогать её в стори 1 нельзя.

**Почему действие расписания остаётся в шапке заметки.** `header-contract.md` («Открытая заметка»: правые действия — «индикатор соединения; дата, когда нижней панели нет») и `page-layouts.md` («Одновременно виден ровно один вход в расписание»), плюс решение `.memlog.md:14` («кнопка даты доступна всегда»). Нижней панели в этой стори ещё нет, поэтому единственный законный вход — шапка: существующее действие переносится туда с прежним `testID` `note-schedule-open` и прежним маршрутом. Удаление входа на одну стори нарушило бы CAP-6 («ни один прежний `testID` не пропал без замены») и уронило бы `src/test/__tests__/scheduleBoundary.test.ts:162-169`, который запрещено ослаблять. Стори 3 переносит эту кнопку в нижнюю панель для `TEXT` с редактором.

## Verification

**Commands:**
- `npm run typecheck` — expected: без ошибок.
- `npm run lint` — expected: без предупреждений (в частности `no-unused-vars`).
- `npm run steiger` — expected: без нарушений (в том числе `local/pages-no-shared-lib`).
- `npm run test` — expected: все тесты зелёные, включая новый `pageBackFallback.test.ts` и обновлённый `notesListBoundary.test.ts`.

**Manual checks (if no CLI):**
- Первый и второй пункты `Success signal` из `SPEC.md` на устройстве или эмуляторе: шапка на списке и в заметке, «назад» возвращает на каждом шаге, таббар прежний.

## Spec Change Log

### 2026-12-16 — текстовое действие режима в шапке

- **Триггер:** утверждён Sprint Change Proposal 2026-12-16; `header-contract.md` и `page-layouts.md` добавили в шапку открытой заметки действие «Редактировать»/«Готово».
- **Что изменено:** в границы и матрицу добавлено право правого слота принимать текстовое действие режима с видимой подписью из `COPY`, областью нажатия не меньше 44 и доступным disabled-состоянием; шапка остаётся тупой и получает готовые действия/причины пропсами (`testID` действий — `note-view-edit`/`note-view-done`).
- **Сохранено:** Code Map, Review Triage Log и Auto Run Result ниже остаются историей выполненной стори; режимные состояния реализуются новыми стори 5–8.

## Review Triage Log

### 2026-12-02 — Review pass

- verdicts: 17 findings — high 0, medium 3, low 13, false 1, maybe-false 0
- findings:
  - `[low]` `[reject]` В корзине шапка не рисует узел `page-header-actions` (0 действий — зоны нет) — контракт допускает «0..N», пустую зону не наблюдает ни один тест и ни один потребитель; пустой узел завёл бы второй источник правды о «нет действий».
  - `[false]` `[reject]` `page-header-title` рендерится, когда есть только подзаголовок — опровергнуто: ни один экран не передаёт подзаголовок без заголовка, а контейнер существует ровно чтобы сгруппировать «заголовок + подзаголовок» под ролью `header`; страж `hasTitle || hasSubtitle` не даёт пустой зоны.
  - `[low]` `[reject]` `NoteSessionView.updatedAt` не имеет потребителя в этой стори — поле требует решение перед нарезкой (`.memlog.md:73`, planning context стори 1) ради стори 3; удаление противоречило бы интенту, а в everyday use поле никто не встречает.
  - `[low]` `[patch]` `COPY.noteView.schedule` стал мёртвым после ухода текстовой кнопки — ключ удалён из `src/shared/config/copy.ts`.
  - `[low]` `[reject]` Имя папки обрезается лимитом бейджа, хотя в подзаголовке места больше — косметика: обрезка — существующее правило модели (`truncateLabel`), а второй необрезанный путь имени дублировал бы источник правды.
  - `[low]` `[reject]` Тап «назад», пока заметка ещё читается (`workspaceId === null`), уводит в корень — строка `notes` читается в той же цепочке на монтировании, в обычном пути история уже есть, а защита добавила бы в шапку состояние загрузки, которого интент не содержит.
  - `[medium]` `[patch]` Ничто не закрепляло статус синхронизации в правой зоне шапки — добавлен страж в `src/test/__tests__/pageBackFallback.test.ts`: `actions={headerActions}` и в блоке `headerActions` оба id — `NOTES_SYNC_STATUS_TEST_ID` и `NOTES_FOLDER_SETTINGS_TEST_ID`.
  - `[medium]` `[patch]` Ничто не закрепляло, что заметка действительно рисует общую шапку (возврат старой верхней строки оставил бы `scheduleBoundary` зелёным) — добавлен страж: `<PageHeader`, `view.connectionTestID`, `NOTE_SCHEDULE_ROUTE` и отсутствие `COPY.noteView.schedule` в `NoteViewPage`.
  - `[low]` `[reject]` `@/shared/ui` теперь транзитивно тянет `expo-router`, и будущий node-тест барреля упадёт — хук обязан жить в срезе шапки (интент запрещает `shared/lib`, а `pages` не импортируют движки); сегодня баррель не импортирует ни один тест.
  - `[low]` `[patch]` `expect(page).toContain('subtitleAccessibilityLabel={')` был слишком слабым — заменён точной связкой `subtitleAccessibilityLabel={headerSubtitleAccessibilityLabel}`.
  - `[low]` `[reject]` `NoteViewPage.tsx:243-249`: `note.workspaceId` равен `null` до чтения строки, «назад» в этот момент уводит в корень — тот же корень проблемы, что у шестой находки: путь практически недостижим, а правка добавила бы ветку загрузки.
  - `[low]` `[reject]` `usePageBack`: `canGoBack()` истинно, но предыдущий экран — тот же самый (двойной push) — правило интента «история → `back()`» и есть контракт, стеком владеет навигатор; второе правило стека здесь было бы вторым источником правды.
  - `[low]` `[reject]` `ActionIcon.iconSize` принимает 0 или отрицательное — из этого диффа недостижимо (оба вызова передают 24), а `clamp` был бы веткой для состояния, которое ничто не производит.
  - `[medium]` `[patch]` Regression gap: новый путь публикации `workspaceId`/`updatedAt` в `entities/note` не был покрыт тестом — добавлены два теста в `src/entities/note/model/__tests__/noteSession.test.ts` (строка проекции отдаёт оба поля; черновик — `null`).
  - `[low]` `[defer]` Regression gap: `PageHeader` и `usePageBack` проверяются только статическими стражами и ручным прогоном на эмуляторе — рендерера в закреплённом стеке нет (общая конвенция репозитория), его введение — решение уровня проекта, а не этой стори.
  - `[low]` `[reject]` Intent-alignment: контекст вызова говорит «дату и кнопку расписания сюда не добавлять», а дифф оставляет существующее действие расписания правой кнопкой шапки заметки — чтения интента: (a) убрать вход на эту стори; (b) перенести существующий вход в шапку. Дифф реализует (b): `header-contract.md` ставит дату в шапку, пока панели нет, `.memlog.md:14` требует «дата доступна всегда», CAP-6 запрещает терять `testID` без замены, а `src/test/__tests__/scheduleBoundary.test.ts:162-169` требует `note-schedule-open` на странице заметки — и тот же контекст запрещает ослаблять стражи. Отклонение зафиксировано в `## Design Notes` и в отчёте запуска.
  - `[low]` `[reject]` Intent-alignment: «ровно один `accessibilityRole="header"` на экран» буквально не выполняется на открытой заметке (заголовка в шапке нет, роль не рисуется) — контракт шапки обусловливает роль заголовком, а у заметки заголовок живёт в контенте и прокручивается (SPEC, Assumptions); пустой landmark без текста читался бы хуже.

## Auto Run Result

Status: done

**Что сделано.** Новый срез `src/shared/ui/page-header`: тупой `PageHeader` (кнопка «назад» 44×44, заголовок `title` в одну строку, необязательный подзаголовок `hint`/`muted`, слот правых действий; высота 56, фон `bg`, нижняя граница `border`, отступы 16/8, один `accessibilityRole="header"`) и хук `usePageBack({ fallback })` с правилом «история → `router.back()`, иначе `router.replace(fallback)`». Список заметок и корзина переведены на шапку: заголовок `Notes`/`Trash`, имя папки подзаголовком (`page-header-subtitle` вместо `notes-folder`/`notes-folder-label`), справа статус синхронизации (`notes-sync-status`) и шестерёнка настроек папки по существующему `FOLDER_SETTINGS_ROUTE`. Открытая заметка переведена на шапку: «назад» с fallback в список своей папки, справа индикатор соединения (`note-connection-*`) и существующий вход в расписание (`note-schedule-open`) без нового маршрута. `entities/note` отдаёт `workspaceId`/`updatedAt` из уже читаемой строки `notes`; черновик получает `null`, и тогда fallback — корень.

**Файлы.**
- `src/shared/ui/page-header/PageHeader.tsx` — новая разметка шапки и словарь `PAGE_HEADER_TEST_IDS`.
- `src/shared/ui/page-header/usePageBack.ts` — правило «история или fallback» (единственный вызов `canGoBack` в `src`).
- `src/shared/ui/page-header/index.ts` — публичный API среза.
- `src/shared/ui/index.ts` — экспорт среза из барреля `shared/ui`.
- `src/shared/ui/action-icon/ActionIcon.tsx` — необязательный `iconSize`, чтобы иконки шапки были 24 при зоне нажатия 44.
- `src/pages/notes-list/ui/NotesListPage.tsx` — шапка вместо самодельного верха; статус и настройки папки в правой зоне; баннеры и состояния под шапкой.
- `src/pages/note-view/ui/NoteViewPage.tsx` — шапка вместо ряда «`Schedule` + статус»; fallback «назад» в папку заметки.
- `src/entities/note/model/noteSession.ts` — `workspaceId`/`updatedAt` в снимке и в `ActiveSession`, публикация при открытии.
- `src/entities/note/model/useOpenNote.ts` — заполнение из `NoteRow` без новых чтений.
- `src/shared/config/copy.ts` — удалён мёртвый ключ `noteView.schedule`.
- `src/entities/note/model/__tests__/noteSession.test.ts` — два теста на публикацию папки и даты.
- `src/test/__tests__/notesListBoundary.test.ts` — `notes-folder`/`notes-folder-label` заменены `page-header-subtitle` явной заменой.
- `src/test/__tests__/workspaceFoldersBoundary.test.ts` — подпись для скринридера уходит в шапку отдельным пропсом.
- `src/test/__tests__/pageBackFallback.test.ts` — новый страж: правило fallback, таблица экранов, корень без «назад», системный возврат, контракт разметки шапки.

**Ревью.** Пройдено 17 находок: 5 исправлено патчами (3 `medium` — стражи правой зоны шапки, стражи шапки заметки, тесты публикации `workspaceId`/`updatedAt`; 2 `low` — удалён мёртвый ключ `COPY` и уточнён слабый ассерт), 1 отклонена как `false`, 11 отклонены как `low` с причинами в триаж-логе, 1 отложена. Отложено: `PageHeader`/`usePageBack` проверяются статическими стражами и ручным прогоном — рендерера в закреплённом стеке нет.

**Follow-up review recommended: true.** Непроверенный риск: у шапки и правила fallback нет исполняемого (runtime) теста — гарантия держится на статических стражах и одном ручном прогоне на эмуляторе; регрессия в `PageHeader`/`usePageBack` не уронит `npm run test`.

**Проверка.**
- `npm run typecheck` — зелёный (без вывода ошибок).
- `npm run lint` — `Found 0 warnings and 0 errors` (682 файла).
- `npm run steiger` — `√ No problems found!`.
- `npm run test` — на раннем прогоне зелёный целиком (265 файлов / 3626 тестов), после патчей полный прогон `npx vitest run --maxWorkers=3` — 265 файлов / 3630 тестов зелёные. Стандартный `npm run test` на загруженной машине (внешняя нагрузка поднимала CPU до 100%) давал только падения вида `Test timed out in 5000ms` в разных несвязанных файлах; каждый такой файл проходит в изоляции, а тот же полный набор при `--maxWorkers=3` зелёный — это не дефект изменения, а нехватка CPU.
- Ручная приёмка на эмуляторе `emulator-5554` (debug-APK, Metro): холодный старт → области → папка → в `uiautomator dump` видны `page-header`, `page-header-back` (44×44 dp, `content-desc="Back"`), `page-header-title` (`content-desc="Notes, Folder: Personal"`), `page-header-subtitle` (`Personal`), `page-header-actions`, `notes-sync-status`, `notes-folder-settings`; высота шапки 147 px при плотности 420 (56 dp), список начинается под шапкой; переход в заметку — те же `page-header-*`, `note-connection-connected` без роли кнопки и `note-schedule-open`; «назад» возвращает в список; холодный старт по deep link на заметку без истории → «назад» → `/workspace/<id>/notes` с подзаголовком папки (fallback), затем «назад» из списка → области; системный Android back из списка → области. `notes-folder`/`notes-folder-label` в дампе отсутствуют.

**Остаточные риски.**
- `npm run test` на этой машине сейчас флакует по таймауту 5 с из-за внешней нагрузки; зелёный результат подтверждён прогоном с ограничением параллелизма.
- В шапке заметки осталось существующее действие расписания (обосновано в `## Design Notes`); стори 3 переносит его в нижнюю панель для `TEXT` с редактором.
- Черновик без строки `notes` уводит «назад» в корень, а не в папку: папка ему неизвестна, второго источника не заводим.
- Шапка и хук не покрыты исполняемым тестом (нет рендерера) — регрессия ловится только статическими стражами и приёмкой.
