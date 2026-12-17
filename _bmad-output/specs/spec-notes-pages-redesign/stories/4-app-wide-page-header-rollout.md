---
title: 'Раскатка общей шапки на остальные экраны приложения'
type: 'feature'
created: '2026-12-02'
status: 'done'
baseline_revision: '82378203b8bb53a6ec27ff71f171e073a1344e31'
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '_bmad-output/specs/spec-notes-pages-redesign/SPEC.md'
  - '_bmad-output/specs/spec-notes-pages-redesign/header-contract.md'
  - '_bmad-output/specs/spec-notes-pages-redesign/page-layouts.md'
warnings: ['oversized']
deferred:
  - summary: >-
      `workspaces-back` объявлен в словаре экрана областей, но не рендерится ни одним
      экраном: id был мёртв до этой стори (корень «назад» не рисует).
    evidence: |-
      `WORKSPACES_SCREEN_TEST_IDS.back` существует на `baseline_revision`
      (82378203b8bb53a6ec27ff71f171e073a1344e31), а `WorkspacesPage` уже тогда не содержала
      `page-header-back`, `usePageBack` и `router.back()`. `src/test/__tests__/pageBackFallback.test.ts`
      фиксирует отсутствие «назад» на корне и не требует этого id. Уборка предсуществующая, не
      следствие раскатки шапки; чтобы не терять гарантии и не трогать чужой контракт в этой стори,
      id оставлен.
    location: >-
      src/pages/workspaces/model/workspacesScreenState.ts
    severity: low
  - summary: >-
      Рендер шапки и поведение «назад» на пяти экранах проверяются статическими стражами по тексту
      исходников: RN-рендерера в закреплённом стеке нет.
    evidence: |-
      `npm run test` не упадёт, если шапка отрисуется вне safe-area, если «назад» перестанет
      вызывать `onBack` пропсом (например, будет передан в `actions`) или если системный возврат
      сломается на устройстве: стражи сверяют подстроки исходника и модель, а не результат рендера
      и навигации. Новые тесты `workspaceSettingsScreenState` исполняются по-настоящему, но
      покрывают модель (`nameText`), а не пропсы страницы. Это тот же класс, что отложенные находки
      стори 1–3; закрывается введением тестового рендерера/навигационного харнесса на уровне
      проекта.
    location: >-
      src/test/__tests__/pageBackFallback.test.ts, src/test/__tests__/workspaceSettingsBoundary.test.ts
    severity: low
---

<intent-contract>

## Intent

**Problem:** Общая шапка переведена только на список заметок и открытую заметку. Области, календарь, настройки области, расписание и приглашение продолжают собирать верх страницы сами: у трёх экранов своя кнопка «назад» (у календаря её нет вовсе), у настроек области — своя строка «назад + subtitle», у расписания и приглашения — ряд «назад + заголовок». Верх приложения расходится от экрана к экрану, а системный возврат остаётся единственным выходом там, где кнопки нет.

**Approach:** Раскатать `PageHeader` и `usePageBack` из `src/shared/ui/page-header` на пять оставшихся экранов по таблице `header-contract.md`, удалив прежние верхние строки: области — корень без «назад», «+» в правой зоне; календарь и настройки области — «назад» с fallback в области; расписание — «назад» в заметку; приглашение — «назад» с fallback в области. Прежние «назад»-`testID` (`workspace-settings-back`, `note-schedule-back`) и `workspace-settings-name` заменяются явно на `page-header-back`/`page-header-title` с правкой стражей; системный возврат не отключается.

## Boundaries & Constraints

**Always:** шапка — `src/shared/ui/page-header` (единственное место верха), вне прокрутки, контент ниже; «назад» — только через `usePageBack({ fallback })` (история → `back()`, иначе `replace(fallback)`), fallback по таблице: расписание → `NOTE_ROUTE` с текущим `noteId`, настройки области/календарь/приглашение → `ROUTES.workspaces`, области — кнопки нет; заголовки: области `COPY.workspaces.title`, календарь `COPY.calendar.title`, настройки области — имя папки (`view.nameText`) с подзаголовком `COPY.notes.workspaceSettings`, расписание `COPY.schedule.screen.title`, приглашение — заголовок страницы (`view.title`); подписи только из `COPY`; `testID` экранов и состояний не меняются; прежние id «назад» переезжают на `page-header-back`, `workspace-settings-name` — на `page-header-title` (явная замена в стражах и модели); «+» у областей скрывается, когда открыта форма (`view.create.open`); состояния CAP-6 (загрузка, пусто, ошибка, недоступность, корзина, чек-лист, конфликт, офлайн-баннер, повтор, восстановление, удаление навсегда) остаются под шапкой и не прячут её; гейты `npm run typecheck`, `npm run lint`, `npm run steiger`, `npm run test` зелёные.

**Never:** не менять нижний таббар (`src/widgets/app-tab-bar/**`, `app/providers/AppTabBarHost.tsx`), маршруты и `Stack` в `app/_layout.tsx`, документную модель и контентный протокол моста, экран расписания и правила повторений; не трогать `NotesListPage`/`NoteViewPage` (шапка уже стоит) и экран входа; не откатывать и не переформатировать ранее закоммиченные правки (`src/shared/ui/text/Text.tsx`, `src/pages/workspaces/ui/WorkspacesPage.tsx`, `src/pages/workspaces/ui/WorkspaceRowItem.tsx`, `package.json`, `scripts/dev-android.mjs`) — `WorkspacesPage` правится поверх WIP-коммита; не заводить вторую шапку, второй «назад» и вторую верхнюю строку ни на одном экране; не отключать и не подменять системный возврат (`BackHandler`, `gestureEnabled: false`, `headerBackVisible`); не ослаблять стражи `src/test/__tests__/*` — только явные замены и расширения; новых токенов, hex и размеров шрифта нет.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| WORKSPACES_ROOT | корень `/`, история есть или пуста | шапка без «назад», «+» в правой зоне открывает форму | No error expected |
| WORKSPACES_FORM_OPEN | `view.create.open === true` | «+» скрыт, форма в контенте под шапкой | No error expected |
| CALENDAR_BACK | календарь, пустая история | «назад» ведёт в `ROUTES.workspaces` (области) | No error expected |
| SETTINGS_HEADER | область прочитана | заголовок — имя папки, подзаголовок — `COPY.notes.workspaceSettings`, «назад» в области | No error expected |
| SETTINGS_LOADING | область ещё не прочитана (`nameText === ''`) | шапка на месте (подзаголовок виден), имя не выдумывается, скелетоны под шапкой | Degenerate case named, not silent |
| SETTINGS_ERROR | `forbidden`/`error`/`gone` | шапка на месте, состояния и повторы не потеряны | No error expected |
| SCHEDULE_BACK | расписание заметки | «назад» ведёт в заметку `NOTE_ROUTE` c `noteId`; если открыт из активной сессии редактирования, сессия и право не завершаются | No error expected |
| SCHEDULE_VIEW | расписание открыто из просмотра | контролы назначения/правки/удаления/сохранения скрыты; сводка читается, occurrence-действия R12 доступны | No error expected |
| SCHEDULE_EDIT_SESSION | расписание открыто из активной сессии редактирования | контролы доступны в той же сессии; «назад» возвращает в заметку, сессия и право не завершаются | No error expected |
| INVITATION_BACK | приглашение | «назад» в области, ряд «назад + заголовок» удалён | No error expected |
| SYSTEM_BACK | Android | системный возврат работает как раньше, ничем не перехвачен | No error expected |
| SECOND_BACK | любой экран | ровно один «назад» на экране, ровно одна шапка | No error expected |

</intent-contract>

## Code Map

- `src/pages/workspaces/ui/WorkspacesPage.tsx` — **правка поверх WIP**: строка `Box flex-row justify-between` с `Text variant="title"` и `ActionIcon icon="add"` (строки 186–196) заменяется шапкой: `<PageHeader title={view.title} actions={headerActions} />` перед `ScrollView`; `headerActions` — прежний `view.create.open ? null : <ActionIcon icon="add" testID={IDS.createOpen} label={COPY.workspaces.newA11y} ... />`; `onBack` не передаётся (корень). Остальное (форма создания, `workspaceDirectoryRows`/`rememberRows` эффект, состояния, `folderNotesTarget`, `FOLDER_SETTINGS_ROUTE`) сохраняется дословно.
- `src/pages/calendar/ui/CalendarPage.tsx` — **правка**: `Text variant="title">{view.title}` внутри `ScrollView` (строки 106–110) уходит; `<PageHeader title={view.title} onBack={goBack} />` перед `ScrollView`; `goBack = usePageBack({ fallback: ROUTES.workspaces })`; устаревший комментарий «Назад живёт в системе» (строки 22–23 и 107–108) заменяется объяснением общей шапки. Импорт `ROUTES` из `@/shared/config`, `PageHeader`/`usePageBack` из `@/shared/ui`.
- `src/pages/workspace-settings/ui/WorkspaceSettingsPage.tsx` — **правка**: строка «назад + `Text variant="subtitle"`» (строки 523–536) уходит; `<PageHeader title={view.nameText} subtitle={COPY.notes.workspaceSettings} onBack={goBack} backLabel={COPY.workspaces.settings.backA11y} />` перед `ScrollView`; `goBack = usePageBack({ fallback: ROUTES.workspaces })`; `Text variant="title" testID={IDS.name}` в контентном блоке (строки 538–548) удаляется — имя живёт в шапке (`page-header-title`); `IDS.meta`, скелетоны загрузки, статусы, формы, секции участников и приглашений не меняются; `router` больше не используется напрямую — импорт `useRouter` уходит.
- `src/pages/note-schedule/ui/NoteSchedulePage.tsx` — **правка**: ряд «`Button` back + `Text variant="subtitle"`» (строки 345–359) уходит; `<PageHeader title={COPY.schedule.screen.title} onBack={goBack} backLabel={COPY.schedule.screen.backA11y} />` перед `ScrollView`; `goBack = usePageBack({ fallback: noteFallback })`, `noteFallback = useMemo(() => ({ pathname: NOTE_ROUTE, params: { noteId } }), [noteId])`; `NOTE_ROUTE` — из `@/shared/config`; экран расписания и правила повторений не меняются.
- `src/pages/invitation-accept/ui/InvitationAcceptPage.tsx` — **правка**: `Button` с `COPY.common.back` (строки 124–133) и `Text variant="subtitle">{view.title}` (строка 135) уходят; `<PageHeader title={view.title} onBack={goBack} />` перед `ScrollView`; `goBack = usePageBack({ fallback: ROUTES.workspaces })`; `openWorkspaces` (`router.push(ROUTES.workspaces)`) остаётся единственным переходом в области по кнопке принятого состояния — `router` больше не используется, импорт `useRouter` уходит.
- `src/pages/workspace-settings/model/workspaceSettingsScreenState.ts` — **правка**: `back: 'workspace-settings-back'` и `TEXTS.back` удаляются (кнопки «назад» больше нет — её место `page-header-back`); `name: 'workspace-settings-name'` удаляется, обязательный минимум сокращается 35 → 34; `page-header-title` в него не добавляется — id принадлежит словарю шапки (`PAGE_HEADER_TEST_IDS`), и его проверяет страж `workspaceSettingsBoundary` явной заменой. Комментарии фиксируют замену.
- `src/pages/note-schedule/model/scheduleScreenState.ts` — **правка**: `back: 'note-schedule-back'` удаляется с комментарием о переезде на `page-header-back` (в `SCHEDULE_SCREEN_REQUIRED_TEST_IDS` его не было).
- `src/pages/workspaces/model/workspacesScreenState.ts` — **только чтение**: `back: 'workspaces-back'` не используется страницей и до стори (корень без «назад»); `title` остаётся источником заголовка шапки.
- `src/shared/ui/page-header/PageHeader.tsx`, `usePageBack.ts` — **только чтение**: контракт `page-header`, `page-header-back`, `page-header-title`, `page-header-subtitle`, `page-header-actions`; правило «история или fallback» уже здесь, второй копии не заводится.
- `src/test/__tests__/pageBackFallback.test.ts` — **правка**: таблица fallback расширяется четырьмя экранами (календарь, настройки области, расписание, приглашение), добавляется «ни одна страница не зовёт `router.back()` — только хук», «на каждом экране из таблицы ровно одна шапка», корень по-прежнему без «назад».
- `src/test/__tests__/workspaceBoundary.test.ts` — **правка**: шапка областей, «+» в правой зоне, `onBack` нет, `view.create.open` скрывает «+».
- `src/test/__tests__/workspaceSettingsBoundary.test.ts` — **правка**: `'workspace-settings-name'` → `'page-header-title'` явной заменой (id проверяется в срезе шапки), `IDS.name` больше не в странице, `workspace-settings-back`/`router.back()` отсутствуют, шапка передаёт `title={view.nameText}` и `subtitle={COPY.notes.workspaceSettings}`.
- `src/test/__tests__/occurrenceBoundary.test.ts` — **правка**: календарь и расписание на общей шапке — `<PageHeader`, `onBack`, `usePageBack`, `note-schedule-back` больше нет, заголовки из `COPY`.
- `src/test/__tests__/invitationBoundary.test.ts` — **правка**: шапка вместо ряда «назад + заголовок», `title={view.title}`, `onBack`, `router.back()` отсутствует, `IDS.screen` и состояния на месте.
- `src/pages/workspace-settings/model/__tests__/workspaceSettingsScreenState.test.ts` — **правка**: длина обязательного минимума 35 → 34 с комментарием о замене `workspace-settings-name` → `page-header-title`; сам срез шапки здесь не импортируется (тест живёт в node-окружении vitest, а `@/shared/ui` тянет React Native) — id шапки проверяет `workspaceSettingsBoundary`. Новые тесты шапки: загрузка (`nameText === ''`) и имя прочитанной области.
- `src/test/__tests__/notesListBoundary.test.ts`, `src/test/__tests__/englishCopyBoundary.test.ts` — **только чтение**: списки и язык не меняются, стражи обязаны остаться зелёными (правок не требуют).

## Tasks & Acceptance

**Execution:**
- `src/pages/workspaces/ui/WorkspacesPage.tsx` — встроить `<PageHeader>` поверх WIP-правок, «+» в `actions` — CAP-1/CAP-2 на корне.
- `src/pages/calendar/ui/CalendarPage.tsx` — шапка вне прокрутки, «назад» с fallback в области, обновить устаревший комментарий — CAP-1/CAP-2.
- `src/pages/workspace-settings/ui/WorkspaceSettingsPage.tsx` — имя папки в заголовок шапки, подзаголовок `COPY.notes.workspaceSettings`, «назад» с fallback, убрать самодельный ряд и `router.back` — CAP-1/CAP-2.
- `src/pages/note-schedule/ui/NoteSchedulePage.tsx` — шапка с заголовком расписания, «назад» в заметку — CAP-1/CAP-2.
- `src/pages/invitation-accept/ui/InvitationAcceptPage.tsx` — шапка с заголовком страницы, «назад» с fallback в области — CAP-1/CAP-2.
- `src/pages/workspace-settings/model/workspaceSettingsScreenState.ts`, `src/pages/note-schedule/model/scheduleScreenState.ts` — убрать мёртвые «назад»-id и `workspace-settings-name`, записать явную замену — контракт `testID` не теряется молча.
- `src/pages/workspace-settings/model/__tests__/workspaceSettingsScreenState.test.ts` — обновить проверку обязательного минимума под `page-header-title` — модель и страж читают один контракт.
- `src/test/__tests__/pageBackFallback.test.ts` — расширить таблицу fallback и запрет `router.back()` в страницах — CAP-2 закреплён.
- `src/test/__tests__/workspaceBoundary.test.ts`, `workspaceSettingsBoundary.test.ts`, `occurrenceBoundary.test.ts`, `invitationBoundary.test.ts` — явные замены и новые проверки шапки — CAP-1/CAP-6 без ослабления правил.
- Финальная сверка CAP-6 — пройти все экраны и состояния по списку из invocation и зафиксировать результат в `## Auto Run Result`.

**Acceptance Criteria:**
- Given экран областей, when он отрисован, then шапка с заголовком `COPY.workspaces.title` и «+» справа, кнопки «назад» нет, а при открытой форме «+» скрыт.
- Given календарь без истории, when нажата «назад», then открываются области (`ROUTES.workspaces`).
- Given настройки области, when область прочитана, then заголовок шапки — имя папки, подзаголовок — `COPY.notes.workspaceSettings`, самодельного заголовка и `router.back` в странице нет.
- Given экран расписания, when нажата «назад», then открывается заметка (`NOTE_ROUTE` с тем же `noteId`), а ряд «back + Schedule» отсутствует.
- Given экран приглашения, when он отрисован, then шапка с заголовком страницы и одним «назад» в области, ряд «back + заголовок» отсутствует.
- Given любой из восьми экранов таблицы, when он отрисован, then на экране ровно одна шапка и не больше одного «назад», а `page-header-back`/`page-header-title` — единственные id верхней строки.
- Given Android, when пользователь делает системный возврат, then поведение не изменилось: ни `BackHandler`, ни `gestureEnabled: false`, ни `headerBackVisible` не появились.
- Given прежние состояния (загрузка, пусто, ошибка, недоступность, корзина, чек-лист, конфликт, офлайн, повтор, восстановление, удаление), when экран отрисован, then ни один прежний `testID`, кроме явно заменённых, не пропал и ни одно действие не потеряно.

## Spec Change Log

### 2026-12-16 — режимы расписания без смены шапки

- **Триггер:** утверждён Sprint Change Proposal 2026-12-16 (AD-56–AD-59); `page-layouts.md` уточнила поведение существующего экрана расписания в просмотре и активной сессии редактирования.
- **Что изменено:** матрица дополнена сценариями `SCHEDULE_VIEW` и `SCHEDULE_EDIT_SESSION`; `SCHEDULE_BACK` в активной сессии не завершает редактирование; шапка расписания остаётся без режимного действия.
- **Сохранено:** Code Map, Review Triage Log и Auto Run Result ниже остаются историей выполненной стори; режимы и право реализуются новыми стори 6–8.

### 2026-12-02 — уточнение плана при реализации

- **Триггер:** модельный тест `workspaceSettingsScreenState.test.ts` живёт в node-окружении vitest и не может импортировать `@/shared/ui` (срез тянет React Native), поэтому «объединить словарь экрана со словарём шапки в модельном тесте» из первой редакции Code Map неисполнимо.
- **Что изменено:** в Code Map записано фактическое решение — `page-header-title` остаётся в `PAGE_HEADER_TEST_IDS`, обязательный минимум экрана сокращается 35 → 34, замену проверяет `workspaceSettingsBoundary` (там же, где проверяются пропсы шапки); Design Notes приведены в соответствие.
- **Избегаемое состояние:** мёртвый id `workspace-settings-name` в словаре и в обязательном минимуме при отсутствии рендера — «контракт, который никто не рисует».
- **KEEP:** `<intent-contract>` не менялся; замена id явная и проверяемая; тест на загрузку (`nameText === ''`) остаётся.

## Review Triage Log

### 2026-12-02 — Review pass

- verdicts: 16 findings — high 0, medium 0, low 13, false 3, maybe-false 0
- findings:
  - `[low]` `[patch]` BH1 `COPY.workspaces.settings.back` стал мёртвым ключом: единственным потребителем была удалённая кнопка «назад» — патч: ключ удалён из `copy.ts` (пин `contractPin` не затронут, других потребителей не было).
  - `[low]` `[defer]` BH2 `workspaces-back` в `WORKSPACES_SCREEN_TEST_IDS` не рендерится ни одним экраном — проверено: id был мёртв уже на `baseline_revision`, страница корня «назад» не рисовала и до стори; правка — предсуществующая уборка, не эта стори.
  - `[low]` `[patch]` BH3 у `meta` в словаре настроек описание подменилось заметкой о замене имени — патч: возвращено описание «вид, роль и версия», заметка о `page-header-title` стоит рядом.
  - `[low]` `[reject]` BH4 `view.title` модели настроек больше не читается страницей — это возвращаемое поле чистой функции, покрытое модельным тестом; удаление задело бы модель и тест ради косметики, а пользователь встретить «мёртвое поле» не может.
  - `[low]` `[patch]` BH5 в `CalendarPage` остался устаревший фрагмент «вторая кнопка выхода обещала бы второй способ выйти» — патч: формулировка переписана под общую шапку и `usePageBack`.
  - `[low]` `[patch]` BH6 страж `occurrenceBoundary` искал текст комментария «Назад живёт в системе» — патч: ассерт убран; отсутствие второго верха уже доказывает проверка `<PageHeader` и отсутствие заголовка внутри `ScrollView`.
  - `[low]` `[patch]` BH7 `expect(page).not.toContain('onBack')` в `workspaceBoundary` ловил любое имя с подстрокой — патч: сужено до `onBack={` (будущий `onBackdropPress` больше не валит контракт корня).
  - `[false]` `[reject]` BH8 подсчёт «ровно одна шапка» учитывает комментарии — опровергнуто: тест читает `code(file)` (`pageBackFallback`), комментарии вырезаны до подсчёта.
  - `[low]` `[reject]` BH9 номера строк в Code Map spec устарели после правок — фикс был бы правкой spec, что запрещено; на исполнение и проверки не влияет.
  - `[false]` `[reject]` BH10 блок `meta` потерял обёртку `Box gap="sm"` — опровергнуто: вертикальный ритм задаёт родительский `gap="md"` (как для остальных блоков экрана), отдельного визуального регресса нет.
  - `[low]` `[patch]` EC1 (deletion) осиротевший `COPY.workspaces.settings.back` — тот же корень, что BH1; вердикт carried, патч применён там же.
  - `[low]` `[defer]` EC2 (deletion) `workspaces-back` — тот же корень, что BH2; carried, pre-existing.
  - `[low]` `[defer]` VG1 заголовок и «назад» пяти экранов проверяются статически: RN-рендерера в закреплённом стеке нет, исполняемого теста навигации не существует — корень общий и предсуществующий (уже отложен стори 1–3), закрывается введением тестового рендерера на уровне проекта.
  - `[low]` `[defer]` VG2 новые модельные тесты доказывают `nameText` в загрузке, но не то, что страница передаёт его в `title` шапки — тот же корень, что VG1; carried.
  - `[low]` `[defer]` IA1 ожидания интента живут на отрисованном экране (шапка, один «назад», системный возврат), а проверка — на тексте исходников — тот же корень, что VG1; carried.
  - `[false]` `[reject]` IA2 альтернативное чтение «сохранить `workspace-settings-name` на заголовке шапки» — опровергнуто: интент прямо разрешает замену на `page-header-title`, а `header-contract.md` объявляет ровно один id заголовка на экран.

## Design Notes

**Почему `workspace-settings-name` уходит в `page-header-title`.** Контракт шапки объявляет ровно один `testID` заголовка на экран (`page-header-title`) и запрещает вторую верхнюю строку. Имя папки — это заголовок страницы (таблица `header-contract.md`), поэтому его `testID` — контрактный id шапки, а не второй id того же текста. Явная замена: id удалён из словаря экрана и из обязательного минимума (35 → 34), а `page-header-title` проверяется в `workspaceSettingsBoundary` вместе с пропсом `title={view.nameText}`; прежнего значения в дереве не остаётся, и словарь экрана не объявляет id, которого никто не рисует.

**Почему «назад» расписания ведёт в заметку, а не в список.** Расписание — вложенный маршрут заметки (`/note/<id>/schedule`), и родитель места по таблице — заметка. Fallback собирается `useMemo` из `NOTE_ROUTE` и `noteId`: объект-литерал на каждый рендер пересоздавал бы обработчик.

**Почему «назад» календаря/настроек/приглашения — в области.** Родитель этих мест — корень приложения (`ROUTES.workspaces`, тот же `/`), и `replace` не оставляет в стеке экран, с которого ушёл пользователь.

**Что делать, пока имя папки неизвестно.** У настроек области `view.nameText === ''` в загрузке и в отказах: `PageHeader` не рисует пустой заголовок, подзаголовок остаётся, а скелетоны/состояния — под шапкой. Имя не выдумывается: второй источник подписи не заводится.

## Verification

**Commands:**
- `npm run typecheck` — expected: без ошибок.
- `npm run lint` — expected: без предупреждений.
- `npm run steiger` — expected: `√ No problems found!`.
- `npm run test` — expected: все тесты зелёные, включая обновлённые `pageBackFallback`, `workspaceBoundary`, `workspaceSettingsBoundary`, `occurrenceBoundary`, `invitationBoundary`, `notesListBoundary`, `englishCopyBoundary` и модельные тесты экранов.

**Manual checks (if no CLI):**
- Эмулятор/устройство: холодный старт — области (шапка, «+», без «назад»), календарь (шапка, «назад»), настройки области (имя папки в шапке, подзаголовок, «назад»), расписание («назад» в заметку), приглашение («назад» в области); системный возврат Android работает; второй шапки/второго «назад» нет.

## Auto Run Result

Status: done

**Что сделано.** Общая шапка раскатана на пять оставшихся экранов, и теперь её рисуют все восемь мест таблицы `header-contract.md` (список заметок и корзина — один файл, открытая заметка, области, календарь, настройки области, расписание, приглашение):

- **Области (корень)** — `PageHeader` без `onBack`, «+» в правой зоне; при `view.create.open` действие скрыто. Самодельная строка «заголовок + плюс» удалена, WIP-правки файла (справочник папок, форма, состояния) сохранены дословно.
- **Календарь** — шапка вне прокрутки (заголовок ушёл из `ScrollView`), «назад» с fallback в `ROUTES.workspaces`, устаревший комментарий «назад живёт в системе» переписан.
- **Настройки области** — заголовок шапки — имя папки (`view.nameText`), подзаголовок `COPY.notes.workspaceSettings`, «назад» с fallback в области; самодельный ряд «назад + subtitle», контентный заголовок и `router.back()` удалены.
- **Расписание** — шапка с `COPY.schedule.screen.title`, «назад» ведёт в заметку (`NOTE_ROUTE` + `noteId`, fallback-`Href` мемоизирован); ряд «back + Schedule» удалён.
- **Приглашение** — шапка с заголовком страницы, «назад» с fallback в области; ряд «назад + заголовок» удалён.
- **Явные замены `testID`**: `workspace-settings-name` → `page-header-title`; `workspace-settings-back` и `note-schedule-back` → `page-header-back`. Правило «история или fallback» осталось только в `usePageBack`; ни одна страница больше не зовёт `router.back()`.
- **Мёртвый ключ копирайта** удалён: `COPY.workspaces.settings.back` (единственным потребителем была удалённая кнопка).

**Файлы.**
- `src/pages/workspaces/ui/WorkspacesPage.tsx` — шапка поверх WIP-коммита, «+» в `actions`, `onBack` не передаётся.
- `src/pages/calendar/ui/CalendarPage.tsx` — шапка вне прокрутки, `usePageBack` в области, обновлённый комментарий.
- `src/pages/workspace-settings/ui/WorkspaceSettingsPage.tsx` — имя папки в шапке, подзаголовок, `usePageBack`, удалены самодельный верх и `router.back`.
- `src/pages/note-schedule/ui/NoteSchedulePage.tsx` — шапка расписания, «назад» в заметку, `Href`-fallback.
- `src/pages/invitation-accept/ui/InvitationAcceptPage.tsx` — шапка с заголовком страницы, `usePageBack`.
- `src/pages/workspace-settings/model/workspaceSettingsScreenState.ts` — удалены `back`/`name` и `TEXTS.back`, обязательный минимум 35 → 34, замена id зафиксирована комментарием.
- `src/pages/note-schedule/model/scheduleScreenState.ts` — удалён `back` (`note-schedule-back`).
- `src/shared/config/copy.ts` — удалён мёртвый `workspaces.settings.back`.
- `src/pages/workspace-settings/model/__tests__/workspaceSettingsScreenState.test.ts` — длина 34 + два новых теста шапки (загрузка без имени, имя прочитанной области).
- `src/pages/workspace-settings/model/__tests__/invitationsSection.test.ts` — длина обязательного минимума 34 с комментарием.
- `src/test/__tests__/pageBackFallback.test.ts` — таблица fallback расширена, «ровно одна шапка на экран», «ни одна страница не зовёт `router.back()`».
- `src/test/__tests__/workspaceBoundary.test.ts` — шапка корня, «+» справа, скрытие «+» при открытой форме, отсутствие `onBack`.
- `src/test/__tests__/workspaceSettingsBoundary.test.ts` — явная замена `workspace-settings-name` → `page-header-title`, отсутствие `workspace-settings-back`/`router.back()`, пропсы шапки.
- `src/test/__tests__/occurrenceBoundary.test.ts` — шапка календаря и расписания, отсутствие `note-schedule-back`.
- `src/test/__tests__/invitationBoundary.test.ts` — шапка приглашения, отсутствие второго «назад».

**Финальная сверка CAP-6.** Пройдены все восемь экранов и состояния. Изменения касаются только верхних строк: блоки загрузки, пустоты, ошибки, недоступности, read-only, корзины, чек-листа, конфликта, офлайн-баннера, повтора, восстановления и удаления навсегда не редактировались, а их `testID` остались в файлах и проверяются стражами, которые прошли (`workspaces-*`, `workspace-*`, `calendar-*`, `schedule-*`, `occurrence-*`, `invitation-*`, `notes-*`). Изменились ровно три id, все — с явной заменой и проверкой отсутствия старого значения: `workspace-settings-name` → `page-header-title`, `workspace-settings-back` → `page-header-back`, `note-schedule-back` → `page-header-back`. Второй шапки и второго «назад» нет ни на одном экране (`pageBackFallback` считает `<PageHeader` по одному на файл), системный возврат не перехвачен (`BackHandler`, `gestureEnabled: false`, `headerBackVisible` отсутствуют). Отдельно зафиксировано предсуществующее: `workspaces-back` в словаре областей не рендерился и до стори — оставлен в `deferred`.

**Ревью.** 16 находок: 0 `high`, 0 `medium`, 13 `low`, 3 `false`, 0 `maybe-false`. Патчами закрыты 5 уникальных `low`: мёртвый ключ `COPY.workspaces.settings.back`, потерянное описание `meta` в словаре настроек, устаревший фрагмент комментария в календаре, ассерт по тексту комментария в `occurrenceBoundary`, слишком широкий `not.toContain('onBack')` в `workspaceBoundary`. Отложены 2 записи: (1) мёртвый `workspaces-back` (pre-existing); (2) рендер шапки и навигация проверяются статически — RN-рендерера в стеке нет (класс стори 1–3). Отклонены 3 находки как `false` (подсчёт шапок уже идёт по коду без комментариев, вертикальный ритм задаёт родительский `gap`, альтернативное чтение про сохранение `workspace-settings-name` опровергнуто контрактом) и 2 `low` с причинами в триаж-логе.

**Follow-up review recommended: false.** Патчей `high` нет, патчей `medium` нет (5 `low`).

**Проверка.**
- `npm run typecheck` — зелёный (вывод без ошибок).
- `npm run lint` — `Found 0 warnings and 0 errors` (686 файлов).
- `npm run steiger` — `√ No problems found!`.
- `npm run test` — 266 файлов / 3687 тестов зелёные, включая `pageBackFallback`, `workspaceBoundary`, `workspaceSettingsBoundary`, `occurrenceBoundary`, `invitationBoundary`, `notesListBoundary`, `englishCopyBoundary`, модельные тесты экранов и прежние `epic*Boundaries`.
- Матрица I/O покрыта стражами: `WORKSPACES_ROOT`/`WORKSPACES_FORM_OPEN` — `workspaceBoundary`; `CALENDAR_BACK` — `occurrenceBoundary` и `pageBackFallback`; `SETTINGS_HEADER` — `workspaceSettingsBoundary`; `SETTINGS_LOADING` — новый тест модели (`nameText === ''`) и пропс `title={view.nameText}`; `SETTINGS_ERROR` — прежние модельные тесты состояний и `view.statusTestID`/`view.errorTestID`; `SCHEDULE_BACK` — `occurrenceBoundary` и `pageBackFallback`; `INVITATION_BACK` — `invitationBoundary`; `SYSTEM_BACK` — прежний страж `BackHandler`/`gestureEnabled`; `SECOND_BACK` — «ровно одна шапка» и «ни одна страница не зовёт `router.back()`».
- Ручная приёмка на устройстве не выполнялась: эмулятора в этой сессии нет.

**Остаточные риски.**
- Рендер шапки, порядок фокуса, обрезка длинного имени и навигация «назад» проверены статическими стражами: `npm run test` не поймает, если шапка окажется внутри safe-area дважды или обработчик «назад» перестанет доходить до `onBack` (RN-рендерера в стеке нет).
- Настройки области в загрузке и в отказе без прочитанной области показывают шапку без заголовка (только подзаголовок «Workspace settings»): имя не выдумывается, но экран называет себя подзаголовком — визуально это отличие от прочитанного состояния, требующее проверки на устройстве.
- Длинное имя папки в заголовке шапки обрезается одной строкой (контракт), тогда как прежний контентный заголовок переносился: на очень длинных именах видна только часть названия.
- `workspaces-back` остаётся мёртвым id в словаре областей (pre-existing, отложено).
- Приёмка на устройстве/эмуляторе (Success signal SPEC.md целиком, включая системный возврат Android) не выполнялась.
