---
title: 'Композиция открытой заметки и кнопка даты в нижней панели'
type: 'feature'
created: '2026-12-02'
status: 'done'
review_loop_iteration: 0
followup_review_recommended: false
baseline_revision: 'e7e3e062afc19fa7157f59a074a0ad191a4fa8f3'
context:
  - '_bmad-output/specs/spec-notes-pages-redesign/SPEC.md'
  - '_bmad-output/specs/spec-notes-pages-redesign/header-contract.md'
  - '_bmad-output/specs/spec-notes-pages-redesign/page-layouts.md'
warnings: ['oversized']
deferred:
  - summary: >-
      Композиция открытой заметки, ветка кнопки даты в панели и перехват UI-сообщения моста
      проверяются статическими стражами по тексту исходников: рендерера React Native и DOM для
      WebView в закреплённом стеке нет.
    evidence: |-
      `npm run test` не упадёт, если мета-строка уедет под заголовок, если кнопка даты начнёт
      диспатчить транзакцию вместо жеста, если `EditorHost` отдаст UI-сообщение контентному мосту
      или если шапка и панель покажут по кнопке даты одновременно: стражи сверяют порядок подстрок,
      а не результат рендера. `parseEditorUiMessage`/`encodeEditorUiMessage` и обновлённый список
      публичного API хранилища исполняются по-настоящему. Закрывается введением тестового
      рендерера на уровне проекта — та же причина, что у отложенных находок стори 1 и 2.
    location: >-
      src/pages/note-view/ui/NoteViewPage.tsx, src/widgets/editor-host/ui/EditorHost.tsx,
      editor-web/src/toolbar.ts
    severity: low
  - summary: >-
      При системном увеличении шрифта подписи панели могут обрезаться: `nowrap` + `overflow: hidden`
      заменили прежний перенос на вторую строку.
    evidence: |-
      Android WebView может применять `textZoom` из системных настроек (нативная сторона его не
      задаёт), а ширина панели на 320 dp фиксирована: семь текстовых кнопок получают ~25.7 px при
      ~17.9 px на подпись `H1` в 14 px. Лабораторного подтверждения нет — нужен прогон на устройстве
      с масштабом шрифта 1.5 и скриншот панели; если подтвердится, тяжесть — `medium` (нечитаемые
      подписи у пользователей с увеличенным шрифтом), и лечится это либо компактным шрифтом панели,
      либо явным `textZoom`, который нативная сторона не выставляет.
    location: 'editor-web/index.html: .editor-toolbar__button'
    severity: medium (unverified)
---

<intent-contract>

## Intent

**Problem:** Открытая заметка собрана из остатков прежней рамки: шапка с «назад», индикатором соединения и единственным входом в расписание есть, но контент — это `NoteTitle` роли `title` и тело без мета-строки, а нижней панели с действиями нет вовсе. Пользователь не видит ни типа заметки, ни даты над заголовком, заголовок не крупнее остального текста экрана, а кнопка даты живёт в шапке даже там, где по референсу её место — последнее действие панели. С 2026-12-16 (Sprint Change Proposal, AD-56–AD-59) заметка по умолчанию открывается в просмотре сохранённой версии, поэтому композиция и панель принадлежат режиму редактирования; продуктовый просмотр не равен техническому read-only.

**Approach:** Композиция по `page-layouts.md`: шапка вне прокрутки, внутри — мета-строка «чип типа + дата», заголовок новой роли `display`, тело `body` с промежутком 12 и нижним запасом. В просмотре редактор, нижняя панель и редакторские контролы не монтируются; в режиме редактирования TEXT восьмая кнопка панели (последняя, после сброса) не пишет в документ, а отправляет нативной стороне отдельное UI-сообщение моста; `EditorHost` перехватывает его до контентного разбора и отдаёт пропсом `onOpenSchedule`, страница открывает существующий `NOTE_SCHEDULE_ROUTE`. Ровно один вход в расписание на состояние: в шапке — пока панели нет, в панели — когда редактор смонтирован.

## Boundaries & Constraints

**Always:** шапка `src/shared/ui/page-header` стоит вне прокрутки; мета-строка «чип + дата» — над заголовком внутри прокрутки (в редакторе — нативная, над `EditorBottomPadded`/WebView); дата — существующая `formatNoteDate(note.updatedAt)`, `updatedAt`/`workspaceId` приходят из уже читаемой строки `notes` (`NoteSessionView`), второго источника и нового поля нет; заголовок — новая роль `display` на существующем шрифтовом масштабе (`KIT_TYPE` → `h1`), 2–3 строки; тело — `variant="body"`, промежуток 12, нижний запас `useAppScrollPaddingBottom`; заголовок прокручивается вместе с контентом и в шапке не закрепляется. Просмотр по умолчанию (`TEXT`/`CHECKLIST`) показывает сохранённую версию без редактора, панели и редакторских контролов; редактор, панель и контролы принадлежат только режиму редактирования после подтверждённого права или явного офлайн-черновика. В просмотре справа в шапке — индикатор соединения, дата и действие «Редактировать»; в редакции — «Готово», а дата в панели только у `TEXT` с поднятым редактором; в остальных состояниях дата в шапке. Панель: восьмой ключ `date` после `reset` в `EDITOR_TOOLBAR_KEYS`/`EDITOR_FORMAT_TEST_IDS` (`editor-format-date`), не переключатель (нет в `EDITOR_TOGGLE_KEYS`), не вызывает `toolbarCommand`/`view.dispatch` и не запускает сохранение; стили панели из `--editor-*`: высота 56, фон `surface`, верхняя граница `border`, радиус 16, внешние отступы 12, иконки 20, область нажатия по высоте не меньше 40; панель вне `#editor` (единственного скроллера) и не перекрывает текст; 8 кнопок в одну строку на 320 dp без горизонтального скролла. Нажатие даты — существующим мостом: `onMessage` у `EditorHost` до `controller.handleMessage`, проп `onOpenSchedule`, `router.push({ pathname: NOTE_SCHEDULE_ROUTE, params: { noteId } })`. Контентный протокол (апдейты, чанки, схема документа) и `EDITOR_BRIDGE_MESSAGE_TYPES` не меняются — UI-сообщение отдельным конвертом `{type:'editor-ui', action:'open-schedule'}`. Состояния CAP-6 (предел документа, полоска технического read-only, явный конфликт metadata/schedule, недоступность, ошибка) остаются на месте; продуктовый просмотр не смешивается с техническим read-only и не показывает полоску `note-view-editor-read-only`. Подписи — из `COPY` (нативная сторона); в бандле редактора — существующий словарь `TITLES` панели. Гейты `npm run typecheck`, `npm run lint`, `npm run steiger`, `npm run test` зелёные; после правок `editor-web` обязателен `npm run editor:build`.

**Never:** не менять нижний таббар (`src/widgets/app-tab-bar/**`, `app/providers/AppTabBarHost.tsx`), маршруты и `Stack` в `app/_layout.tsx`, схему документа и контентный протокол моста, экран расписания и правила повторений; не вводить AI Edit ни на одном экране; не закреплять заголовок заметки в шапке; не заводить второй вход в расписание (две кнопки даты одновременно не видны), второй `testID` даты, вторую мета-строку, второй источник типа/даты; не откатывать и не переформатировать ранее закоммиченные правки (`src/shared/ui/text/Text.tsx` — только добавление роли `display`, `src/pages/workspaces/ui/WorkspacesPage.tsx`, `src/pages/workspaces/ui/WorkspaceRowItem.tsx`, `package.json`, `scripts/dev-android.mjs`); не ослаблять стражи `src/test/editor/*` и `src/test/__tests__/*` — только явные замены и расширения; не добавлять новых токенов, сырых hex и новых размеров шрифта. Не монтировать редактор, панель и редакторские контролы в просмотре; не показывать продуктовый просмотр как технический read-only; не делать доступность записи зависимой от числа клиентов или awareness.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| TEXT_VIEW | `note.noteType === 'TEXT'`, просмотр (свободен, занят, ожидание, после потери права) | мета-строка, `NoteTitle` роль `display`, `NoteBody` `body`; редактора, `EditorHost` и панели нет; дата — в шапке; действие «Редактировать» — в шапке | No error expected |
| TEXT_EDIT | `TEXT`, режим редактирования, редактор поднят | мета-строка нативная над WebView; заголовок рисует `#title-input`; дата — только восьмая кнопка панели; в шапке даты нет, есть «Готово» | No error expected |
| TEXT_FALLBACK | `TEXT`, режим редактирования, WebView не поднялся (fallback) | мета-строка, нативный `NoteTitle`/`NoteBody`; панели нет; дата — в шапке; «Готово» — в шапке | Fallback named, not silent |
| TEXT_TECH_READONLY | `TEXT`, технический read-only (схема, доступ, предел) | полоски CAP-6, мета-строка, `NoteTitle` роль `display`, `NoteBody` `body`; дата — в шапке; действия «Редактировать» нет; `note-view-editor-read-only` только здесь | No error expected |
| CHECKLIST_VIEW | `note.noteType === 'CHECKLIST'`, просмотр | мета-строка, заголовок, пункты только на чтение; нет полей текста, кнопок добавления/удаления/перестановки и переключателей; дата — в шапке | No error expected |
| CHECKLIST_EDIT | `note.noteType === 'CHECKLIST'`, режим редактирования | мета-строка, заголовок, пункты с контролами; панели форматирования нет; дата — в шапке; «Готово» — в шапке | No error expected |
| LOADING | `view.kind === 'loading'` | шапка с датой; мета-строки и заголовка нет; действия режима нет | No error expected |
| ERROR_OR_UNAVAILABLE | `view.kind === 'error'` / `'unavailable'` | шапка с датой; состояние на месте, панели и действия режима нет | No error expected |
| DATE_TAP | нажатие кнопки даты (шапка или панель) | `router.push(NOTE_SCHEDULE_ROUTE, { noteId })`; экран расписания не меняется | No error expected |
| NO_TITLE | `view.showTitle === false` | мета-строка и тело остаются, пустого заголовка нет | No error expected |
| DRAFT_NO_ROW | черновик, `updatedAt === null` | чип есть, даты в мета-строке нет; при отсутствии панели дата-кнопка в шапке; режим — редактирование создателя | Degenerate case named, not silent |
| WEBVIEW_UNAVAILABLE | `EditorHost` не поднялся (нативный fallback) | панели нет; дата — в шапке; второго входа не появляется | Fallback named, not silent |
| NARROW | 320 dp | 8 кнопок панели в одну строку, горизонтального скролла нет, высота кнопок 40 | No error expected |
| AI_EDIT | любой экран | кнопки AI Edit нет ни в шапке, ни в панели | No error expected |

</intent-contract>

## Code Map

> **Историческая запись выполнения 2026-12-02.** Актуальный контракт режимов — в `<intent-contract>` выше, `SPEC.md`, `page-layouts.md` и `Spec Change Log` 2026-12-16; Code Map, Design Notes и Auto Run Result ниже описывают выполненную стори и не являются текущим контрактом.

- `src/shared/ui/text/Text.tsx` — **правка**: `KIT_TYPE` получает `display: "h1"`, `variants.variant` — `display: ""`. `h1` кита — `--text-4xl` (2.25rem), уже существующий масштаб; новых размеров нет. Закоммиченные `title: "tracking-[0.5px] font-medium"` и `subtitle: "tracking-[0.3px]"` сохраняются дословно; остальные роли не трогаются. Файл на табах, двойные кавычки — как сейчас.
- `src/entities/note/ui/NoteTitle.tsx` — **правка**: `variant="display"` (было `title`), `numberOfLines={3}` (2–3 строки), `testID="note-title"` сохраняется. Компонент остаётся единственным местом заголовка заметки на нативной стороне (в том числе в fallback редактора).
- `src/entities/note/ui/NoteBody.tsx` — **правка**: `Box gap="sm"` → `gap="md"` (12), роль `body` у абзацев уже стоит (`variant={block.kind === 'heading' ? 'title' : 'body'}`), заголовки блоков остаются `title` — они меньше `display`.
- `src/pages/note-view/ui/NoteViewPage.tsx` — **правка**: (1) `const openSchedule = () => router.push({ pathname: NOTE_SCHEDULE_ROUTE, params: { noteId } })` — единственный переход в расписание; (2) `const hasEditor = view.kind === 'content' && note.editor !== null && note.editable`; (3) в правой зоне `PageHeader` — `NoteConnectionBadge` (прежний `view.connectionTestID`) и `hasEditor ? null : <ActionIcon icon="calendar-outline" … testID="note-schedule-open" />`; (4) в трёх контентных ветках (checklist, нативный read-only `content`, редактор) над заголовком/`EditorHost` — `<NoteMetaRow type={noteTypeValue} updatedAt={note.updatedAt} />`; (5) `EditorHost` получает `onOpenSchedule={openSchedule}`; (6) `const noteTypeValue = toNoteTypeValue(note.noteType)` — снимок сессии отдаёт `noteType` строкой, а чип принимает значение проекции; маппинг тот же, что строит проекцию. Порядок в контенте: полоски `NoteViewStripes` → мета-строка → заголовок/тело. Локальный `NoteMetaRow` объявляется после страницы, рядом с `NoteViewStripes`.
- `src/shared/lib/storage/index.ts` — **правка**: `export { toNoteTypeValue } from './repositories/noteMapping';` — существующая функция маппинга типа наружу через баррель (вторая копия списка `TEXT`/`CHECKLIST` не заводится).
- `src/shared/lib/storage/repositories/__tests__/notesRepository.test.ts` — **явное расширение канонического списка публичного API**: добавлен `toNoteTypeValue` с обоснованием (единственный потребитель — экран заметки через `entities/note`, функция вызывается, «на будущее» ничего не появилось). Список не ослаблен: любая другая функция вне списка по-прежнему валит страж.
- `src/entities/note/index.ts` — **правка**: реэкспорт `toNoteTypeValue` из `@/shared/lib/storage` рядом с типовыми реэкспортами — единственная дверь к типу для страницы (AD-50).
- `src/widgets/editor-host/ui/EditorHost.tsx` — **правка**: новый необязательный проп `onOpenSchedule?: () => void`; импорт `parseEditorUiMessage` из `@/shared/config`; в `onMessage` сначала `const action = parseEditorUiMessage(raw)`, и если действие есть — вызвать `onOpenSchedule()` и `return`, до `controller.handleMessage(raw)` (иначе мост разберёт UI-сообщение как Yjs и молча отбросит его как `MALFORMED`).
- `src/shared/config/editor.ts` — **правка**: рядом с контентным конвертом — UI-конверт: `EDITOR_UI_MESSAGE_TYPE = 'editor-ui'`, `EDITOR_UI_ACTIONS = ['open-schedule']`, тип `EditorUiAction`, `encodeEditorUiMessage(action)` и `parseEditorUiMessage(raw)` (ровно два поля `type`/`action`, закрытый список действий, незнакомое — `null`). `EDITOR_BRIDGE_MESSAGE_TYPES` остаётся `['ready','document','update','end']`.
- `src/shared/config/index.ts` — **правка**: экспорт новых имён (алфавитный порядок блока `./editor`).
- `editor-web/src/toolbar.ts` — **правка**: восьмой ключ `date` после `reset`; `EDITOR_FORMAT_TEST_IDS.date = 'editor-format-date'`; `LABELS.date = ''` (кнопка-иконка), `TITLES.date = 'Привязка даты'`; `toolbarCommand` типизируется `EditorFormatKey = Exclude<EditorToolbarKey, 'date'>`; `mountToolbar(view, parent, actions?)` получает `{ openSchedule?: () => void }`; ветка `item.key === 'date'` создаёт кнопку с классом `editor-toolbar__button--icon`, inline-SVG календаря (20×20, `currentColor`, без hex), `aria-label` из `TITLES`, `mousedown` → `preventDefault()` и `click` → `actions.openSchedule?.()`; ни `textContent`, ни `view.dispatch`; остальные семь идут прежним путём. `update()` дате `aria-pressed` не ставит (он не переключатель).
- `editor-web/src/main.ts` — **правка**: импорт `encodeEditorUiMessage` из `../../src/shared/config/editor`; `mountEditor` получает `openSchedule` и передаёт его в `mountToolbar`; реализация — `postToNative(encodeEditorUiMessage('open-schedule'))`, то есть тот же единственный канал `ReactNativeWebView.postMessage`.
- `editor-web/index.html` — **правка**: `.editor-title` `font-size: 2.25rem` (ранг `display`, существующий масштаб); `.editor-toolbar-host` — `height: 3.5rem`, `margin: 0.75rem`, `background: var(--editor-surface)`, `border-top: 1px solid var(--editor-border)`, `border-radius: 1rem`, `box-sizing: border-box`; `.editor-toolbar` — `flex-wrap: nowrap`, `gap: 0.25rem`, `padding: 0 0.25rem`, `align-items: center`, `height: 100%`; `.editor-toolbar__button` — `flex: 1 1 0`, `min-width: 0`, `min-height: 2.5rem`, `padding: 0 0.125rem`, `font-size: 0.875rem`, `overflow: hidden`, `white-space: nowrap`; `.editor-toolbar__button--icon` — `flex: 0 0 2.5rem`, `margin-left: 0.5rem`, иконка `1.25rem` (`svg` 20). Порядок узлов (`#title-input` → `#editor` → `#toolbar-host`) и маркеры `editor-web:theme`/`editor-web:bundle` не меняются.
- `assets/editor/editor-web.bundle.ts` — **генерируется** `npm run editor:build` (не редактируется руками; `src/test/editor/determinism.test.ts` сверяет ассет с пересборкой байт-в-байт).
- `src/test/editor/toolbar.test.ts` — **правка**: ровно восемь `testID` и порядок `h1,h2,bold,italic,underline,strike,reset,date`; `EDITOR_TOGGLE_KEYS` без даты; `items` — восемь; дата не переключатель, `active === false`, `label === ''`, `title` непустой.
- `src/test/editor/formatPanel.test.ts` — **правка**: к прежним проверкам порядка и «панель вне `#editor`» добавляются явные: `nowrap` у `.editor-toolbar`, высота/радиус/внешние отступы/фон/верхняя граница панели, `flex: 0 0 2.5rem` и иконка `1.25rem` у кнопки даты, `editor-format-date` в шаблоне (класс `--icon`) и в собранном ассете.
- `src/test/editor/boundaries.test.ts` — **правка**: `EDITOR_BRIDGE_MESSAGE_TYPES` по-прежнему ровно четыре типа и не содержит `editor-ui`; UI-конверт объявлен отдельно (`EDITOR_UI_MESSAGE_TYPE`, `EDITOR_UI_ACTIONS`); в ассете есть `editor-ui` и `open-schedule`; `editor-web/src/main.ts` отправляет дату через `encodeEditorUiMessage`, `toolbar.ts` содержит ветку `date` и `openSchedule` без `dispatch`.
- `src/test/editor/surfaceTheme.test.ts` — **явная замена**: ожидание `border-block: 1px solid var(--editor-border)` → `border-top: 1px solid var(--editor-border)` (новая рамка панели, см. `page-layouts.md`); остальные проверки палитры не ослабляются.
- `src/test/editor/asset.test.ts` — **правка подписи**: «семь testID» → «восемь»; проверка идёт по словарю и остаётся сильной.
- `src/test/__tests__/notePageComposition.test.ts` — **новый** страж композиции (см. задачи).
- `src/test/__tests__/scheduleBoundary.test.ts` — **только чтение**: требует `note-schedule-open` и `pathname: NOTE_SCHEDULE_ROUTE` в странице — оба маркера остаются (кнопка шапки для не-редакторских состояний и общий обработчик).
- `src/test/__tests__/pageBackFallback.test.ts`, `src/test/editor/readOnly.test.ts`, `src/test/__tests__/checklistBoundary.test.ts`, `checklistAuthorityBoundary.test.ts`, `epic9Boundaries.test.ts`, `epic10Boundaries.test.ts` — **только чтение**: их строки-маркеры (`<PageHeader`, `view.connectionTestID`, `note.workspaceId === null`, `note.editor === null || !note.editable` до `<EditorHost`, `CHECKLIST_ACTION_TEST_IDS`, ровно один `resolveChecklistAuthority(`, `peerCount: note.checklistPeers`, один `'note-view-checklist-collision'`) обязаны сохраниться.

## Tasks & Acceptance

**Execution:**
- `src/shared/ui/text/Text.tsx` — добавить роль `display` (`h1`) в `KIT_TYPE` и `variants` — заголовок заметки крупнее любого другого текста экрана на существующем масштабе.
- `src/entities/note/ui/NoteTitle.tsx` — перевести на `display` и ограничить тремя строками — CAP-4.
- `src/entities/note/ui/NoteBody.tsx` — промежуток абзацев 12 — тело читается как в контракте.
- `src/shared/lib/storage/index.ts`, `src/entities/note/index.ts` — отдать существующий `toNoteTypeValue` через баррели — чип получает значение проекции без второго списка типов и без `as`.
- `src/pages/note-view/ui/NoteViewPage.tsx` — мета-строка «чип + дата» над заголовком/редактором, дата в шапке только когда панели нет, `onOpenSchedule` для редактора — CAP-4 и CAP-5 на открытой заметке.
- `src/shared/config/editor.ts`, `src/shared/config/index.ts` — UI-конверт `editor-ui`/`open-schedule` рядом с контентным — граница моста из `.memlog.md`.
- `editor-web/src/toolbar.ts`, `editor-web/src/main.ts` — восьмая кнопка-иконка и её отправка нативной стороне — CAP-5 в панели; документ не пишется.
- `src/widgets/editor-host/ui/EditorHost.tsx` — перехват UI-сообщения до контентного разбора и проп `onOpenSchedule` — нативное действие без второго вида сообщений для документа.
- `editor-web/index.html` — стили панели и ранг заголовка редактора — 56/surface/border/16/12/20/40 и `display`.
- `npm run editor:build` — пересобрать `assets/editor/editor-web.bundle.ts` только после правок `editor-web`.
- `src/test/editor/toolbar.test.ts`, `formatPanel.test.ts`, `boundaries.test.ts`, `surfaceTheme.test.ts`, `asset.test.ts` — расширить/явно заменить ожидания — контракт восьми кнопок и границы моста не держатся на обещании.
- `src/test/__tests__/notePageComposition.test.ts` — новый страж: роль `display`, мета-строка над заголовком и нативно над WebView, ровно один вход в расписание на состояние, отсутствие AI Edit, `onOpenSchedule` в странице, UI-конверт и его перехват до `controller.handleMessage`, сохранность полосок CAP-6.

**Acceptance Criteria:**
- Given открытая текстовая заметка с редактором, when экран отрисован, then шапка и панель не прокручиваются, мета-строка «чип + дата» стоит нативно над WebView, а дата доступна только восьмой кнопкой панели.
- Given текстовая заметка без правки (read-only) или чек-лист, when экран отрисован, then в шапке есть кнопка даты, а панели нет.
- Given загрузка, ошибка или недоступность заметки, when экран отрисован, then шапка с кнопкой даты на месте, а мета-строки и заголовка нет.
- Given любой экран приложения, when он отрисован, then кнопки AI Edit нет.
- Given нажатие кнопки даты в шапке или в панели, when жест завершён, then открывается `NOTE_SCHEDULE_ROUTE` с текущим `noteId`, документ не меняется.
- Given заметка с заголовком, when экран отрисован, then заголовок ролью `display` крупнее любого другого текста экрана, занимает 2–3 строки и прокручивается вместе с телом.
- Given тело заметки из нескольких абзацев, when прокрутка до конца, then абзацы идут с промежутком 12 и последняя строка не уходит под таббар.
- Given 320 dp и восемь действий, when панель отрисована, then все восемь кнопок в одной строке, горизонтального скролла нет, высота кнопки не меньше 40, иконка даты 20.
- Given предел документа, полоска read-only, конфликт, недоступность или ошибка, when экран отрисован, then полоски и состояния на месте и не заменены баннером.

## Spec Change Log

### 2026-12-16 — режимы просмотра и редактирования

- **Триггер:** утверждён Sprint Change Proposal 2026-12-16 и AD-56–AD-59; `SPEC.md`, `header-contract.md` и `page-layouts.md` обновлены под просмотр по умолчанию и эксклюзивное право записи.
- **Что изменено:** матрица и границы композиции разведены на просмотр, редактирование и технический read-only; редактор и нижняя панель относятся только к режиму редактирования TEXT с поднятым редактором, в просмотре дата в шапке, в редакции без редактора — тоже в шапке; продуктовый просмотр не смешивается с техническим read-only и не показывает `note-view-editor-read-only`; fallback WebView получает дату в шапке, второго входа нет.
- **Сохранено:** Code Map, Review Triage Log и Auto Run Result ниже — история выполненной стори; новые режимы, право, автосохранение, офлайн-черновик и конфликтная копия реализуются новыми стори 5–8, а не переписыванием этой истории.

## Review Triage Log

### 2026-12-02 — Review pass

- verdicts: 34 findings — high 0, medium 0, low 25, false 8, maybe-false 1
- findings:
  - `[low]` `[patch]` BH1 каждый контентный апдейт разбирался дважды: `parseEditorUiMessage` вызывал `JSON.parse` на всю строку до контентного моста — патч: дешёвая отсечка по токену типа до `JSON.parse` (`src/shared/config/editor.ts`); поведение разбора не изменилось, в `boundaries.test.ts` добавлены кейсы порядка полей и пробелов.
  - `[low]` `[patch]` BH2 геометрия кнопки панели зависела от UA-значения `box-sizing` — патч: явный `box-sizing: border-box` у `.editor-toolbar__button` и ассерт в `formatPanel.test.ts`; иначе паддинги и граница добавлялись к 40 и кнопка-иконка уезжала на 46.
  - `[false]` `[reject]` BH3 неизвестное `editor-ui`-действие уходит в контентный мост и считается отказом — опровергнуто: бандл редактора и нативный код собираются и поставляются вместе, версионного разъезда между сторонами не существует; второе возвращаемое значение разбора завело бы API для недостижимого состояния.
  - `[low]` `[reject]` BH4 кнопка даты без `actions.openSchedule` — мёртвый контрол — единственный вызов (`editor-web/src/main.ts`) всегда передаёт действие, состояние не производится ни одной ветвью.
  - `[low]` `[reject]` BH5 подпись панели по-русски, а нативная — из `COPY` — словарь `TITLES` и есть единственный источник подписей бандла: остальные семь кнопок уже там, а импорт `COPY` протащил бы словарь приложения в WebView и смешал локали.
  - `[false]` `[reject]` BH6 JSDoc «седьмая кнопка» устарел — опровергнуто: `reset` по-прежнему ровно седьмой ключ (`h1,h2,bold,italic,underline,strike,reset`), восьмая — дата.
  - `[low]` `[reject]` BH7 новые `testID` (`note-view-meta`, `note-view-type`, `note-view-date`) не описаны в контракте — они аддитивны, CAP-6 защищает прежние id, а проверки на устройстве идут по префиксу `note-view-`; записаны в отчёт запуска.
  - `[low]` `[patch]` BH8 слишком широкий негативный ассерт `not.toContain("=== 'TEXT'")` мог заблокировать законную правку страницы — патч: точная проверка `note.noteType === 'TEXT'`.
  - `[false]` `[reject]` BH9 мета-строка у чек-листа противоречит `page-layouts.md` — опровергнуто: CAP-4 говорит про открытую заметку целиком, а строка чек-листа в `page-layouts.md` закрепляет заголовок и пункты, а не запрещает мета-строку; иначе чип был бы только у двух видов из трёх.
  - `[low]` `[reject]` BH10 геометрия и `stroke-width` иконки зашиты в бандл — глиф SVG не дизайн-токен, цвет идёт из `currentColor` (`--editor-*`), сырых hex нет.
  - `[low]` `[reject]` BH11 `title` дублирует `aria-label` у кнопки даты — `title` остаётся fallback'ом для платформ без ARIA-подписи и вреда не несёт.
  - `[low]` `[reject]` BH12 `toNoteTypeValue` реэкспортирован, а снимок сессии остался `noteType: string` — сужение каскадом задевает `DraftNoteView` и два тестовых харнесса (`src/test/epic9/support.ts`, `src/test/epic10/support.ts`); одна публичная дверь к существующему переводу меньше по поверхности.
  - `[low]` `[reject]` BH13 во время загрузки редактора входа в расписание нет — окно совпадает с моментом, когда тело ещё не отрисовано; исправление добавило бы проп/ветку и мигание шапки.
  - `[low]` `[reject]` BH14 в fallback WebView (рендерер упал) входа в расписание нет — путь отказа, а не everyday-состояние; второй монтаж кнопки завёл бы второй источник входа. Остаточный риск записан в отчёт.
  - `[low]` `[reject]` BH15 `parseEditorUiMessage` не отличает «плохое UI-сообщение» от «не UI» — разъезда сторон нет (единый бандл), а второй вид ответа — API для недостижимого случая (AD-38).
  - `[false]` `[reject]` BH16 смена `gap` в `NoteBody` задевает fallback редактора — опровергнуто: fallback показывает то же тело, контракт задаёт промежуток абзацев тела, а не отдельный для fallback.
  - `[low]` `[reject]` BH17 `display` наследует отрицательный `tracking-tight` кита, а `title` — `+0.5px` — `display` это шаг масштаба, а не вторая роль заголовка; tracking у `title` — отдельное закоммиченное решение шапки, и переносить его в `display` значило бы ввести новое визуальное правило.
  - `[low]` `[defer]` BH18 страж композиции доказывает порядок исходника, а не отрисованный порядок — корень общий и предсуществующий: рендерера в закреплённом стеке нет (уже отложено стори 1 и 2).
  - `[low]` `[reject]` BH19 `openSchedule` не мемоизирован — React Compiler мемоизирует сам, пользовательского вреда нет, а ручной `useCallback` добавил бы проводку без выгоды.
  - `[low]` `[reject]` BH20 локаторы `formatPanel.test.ts` не привязаны к уникальному правилу — правила различаются именами (`-host`, `__button`, `--icon`, ` svg`), а дубликат поймали бы соседние ассерты шаблона.
  - `[false]` `[carried]` EC1 неизвестное UI-действие уходит в контентный мост — тот же корень, что BH3; вердикт сохранён.
  - `[low]` `[carried]` EC2 кнопка даты без действия панели — тот же корень, что BH4; вердикт сохранён.
  - `[low]` `[reject]` EC3 двойной тап по дате пушит расписание дважды — поведение прежней кнопки шапки, стеком владеет навигатор; новой ветки для защиты не заводим.
  - `[false]` `[reject]` EC4 UI-сообщение после размонтирования страницы — источник сообщения — WebView, которым владеет страница: размонтирование снимает обработчик, сообщение после него прийти не может.
  - `[maybe-false]` `[defer]` EC5 при системном увеличении шрифта (`textZoom` WebView) подписи панели могут обрезаться `overflow: hidden` вместо прежнего переноса — нужен прогон на устройстве с масштабом 1.5 и скриншот панели; если подтвердится — `medium`.
  - `[false]` `[reject]` EC6 пустая строка `updated_at` даёт «date unknown» — опровергнуто: колонка `updated_at` объявлена `NOT NULL`, у черновика значение `null`, а не пустая строка.
  - `[low]` `[defer]` VG1 ветка «диспатч/не диспатч» в `mountToolbar` не исполняется ни одним тестом (DOM не поднимается) — корень тот же: рендерера/DOM в стеке нет.
  - `[low]` `[defer]` VG2 перехват UI-сообщения до `controller.handleMessage` в `EditorHost` — только статический страж, исполняемого теста нет.
  - `[low]` `[defer]` VG3 композиция страницы (порядок мета-строки, условие даты в шапке) — только статические стражи.
  - `[low]` `[defer]` VG4 роль `display` не рендерится тестом (нет RN-рендерера), проверяется регулярным выражением по исходнику.
  - `[low]` `[defer]` VG5 промежуток 12 у тела не исполняется тестом — проверяется по исходнику.
  - `[false]` `[carried]` IA1 чтение «у чек-листа мета-строки нет» — тот же корень, что BH9; вердикт сохранён.
  - `[low]` `[carried]` IA2 принцип «где панели нет, дата в шапке» против fallback WebView — тот же корень, что BH14; вердикт сохранён.
  - `[low]` `[carried]` IA3 ожидания интента живут на отрисованном экране, а проверка — на тексте исходников — тот же корень, что VG3; вердикт сохранён.

## Design Notes

**Почему `display` — это `h1` кита.** Масштаб типографики уже описан китом (`h1` = `--text-4xl` 2.25rem, `h2` = 3xl, `h4` = xl, `body` = base). Новая роль не вводит размера: она лишь добавляет имя `display` к существующему шагу и наследует `font-semibold`/`tracking-tight` кита. `title` (шапка, заголовки блоков тела) остаётся `h2`, поэтому «крупнее любого другого текста экрана» выполняется по построению, а не на глаз.

**Заголовок в редакторе — это `#title-input`.** В режиме правки заголовок и тело рисует сам редактор; нативный `NoteTitle` над WebView дал бы два заголовка (отклонение E4-S6). Поэтому крупный заголовок в правке — `font-size: 2.25rem` у `.editor-title` (тот же ранг `display` на существующем масштабе), а ранг задаётся стилем страницы, не схемой документа.

**Почему у границы появился `toNoteTypeValue`.** `NoteSessionView.noteType` — `string` (снимок сессии расширен из `row.type`), а `NoteTypeChip` принимает значение проекции `NoteTypeValue`. Маппинг уже существует (`toNoteTypeValue`, AD-38: незнакомое → `UNSUPPORTED`), поэтому он отдаётся наружу через баррели, а страница делает один вызов. Второй список `TEXT`/`CHECKLIST` в разметке был бы вторым источником правды и позволил бы неизвестному типу назваться `TEXT`.

Альтернатива — сузить `noteType` в снимке сессии до `NoteTypeValue` — отклонена: сужение каскадом задевает `DraftNoteView` и оба тестовых харнесса (`src/test/epic9/support.ts`, `src/test/epic10/support.ts`) и меняет контракт модели сессии, который эта стори не пересматривает. Публичная дверь к существующему переводу строки меньше по поверхности, чем правка четырёх объявлений модели и двух фикстур.

**Мета-строка остаётся нативной.** `#title-input` и тело живут внутри WebView, а чип и дата — часть страницы: они приходят из снимка сессии (`note.noteType`, `note.updatedAt`), а не из документа. Поэтому в правке мета-строка стоит нативной строкой над `EditorBottomPadded`, а не внутри HTML редактора.

**Ровно один вход в расписание.** Таблица `page-layouts.md` переводится в одно условие: панель есть только при `view.kind === 'content' && note.editor !== null && note.editable`, и ровно в этом случае кнопка шапки не рендерится. Дата в мета-строке — текст, а не кнопка: это дата заметки, а не второй вход. Известное ограничение: если WebView не поднялся (`EditorHost` ушёл в нативный fallback), панели нет и вход в расписание в этом состоянии не отрисовывается — состояние вне таблицы `page-layouts.md`, а второй монтаж кнопки даты в fallback завёл бы второй источник входа; риск зафиксирован в отчёте запуска.

**Панель на 320 dp: арифметика.** Ширина WebView на 320 dp при отступах страницы 16 равна 288; внешние отступы панели 12 с каждой стороны дают 264, внутренние 4+4 — 256. Восемь областей нажатия по 40 — это 320 > 256, поэтому контракт `page-layouts.md` («за счёт компактных кнопок») и `SPEC.md` («все действия панели видимы») вместе выполняются так: высота кнопки остаётся 40 (`min-height: 2.5rem`), кнопка-иконка даты — полная 40×40 (`flex: 0 0 2.5rem`), а семь текстовых кнопок делят остаток (`flex: 1 1 0`, `min-width: 0`): при 14 px и подписях `H1/H2/B/I/U/S/A` это ≈25.7 px на кнопку при нужных ≈22.6. `flex-wrap: nowrap` и `overflow: hidden` не дают панели ни переноса, ни горизонтального скролла; `min-height` не даёт будущей «компактной» правке уронить высоту ниже 40.

**UI-сообщение — отдельный конверт, не контент.** Контентный конверт моста жёстко трёхпольный (`{v,type,b64}`), и любое четвёртое поле — уже чужая договорённость. Поэтому жест пользователя идёт своим сообщением `{type:'editor-ui', action:'open-schedule'}`: два поля, закрытый список действий, без версии и base64. `EditorHost.onMessage` разбирает его **до** `controller.handleMessage` — иначе сессия моста отвергла бы его как `MALFORMED` и инкрементировала счётчик отказов.

**Подписи панели.** Нативная сторона берёт подписи из `COPY`; бандл редактора не импортирует `COPY` (это протащило бы словарь приложения в WebView и смешало бы локали: остальные семь подписей панели уже объявлены в её словаре `TITLES`). Восьмая подпись — `TITLES.date`, в том же словаре, что и «Заголовок 1», «Жирный», «Сбросить форматирование».

**Полоски CAP-6 остаются сверху контента.** Предел документа, read-only и коллизия — предупреждения о состоянии, а не часть композиции статьи; они стоят первыми, как и раньше, а мета-строка идёт под ними и непосредственно над заголовком. Шапка и панель их не прячут и не заменяют баннером.

## Verification

**Commands:**
- `npm run typecheck` — expected: без ошибок.
- `npm run lint` — expected: без предупреждений.
- `npm run steiger` — expected: `√ No problems found!`.
- `npm run test` — expected: все тесты зелёные, включая расширенные `src/test/editor/*`, новый `notePageComposition.test.ts`, прежние `scheduleBoundary`, `pageBackFallback`, `readOnly`, `notesListBoundary`, `epic*Boundaries`.
- `npm run editor:build` — expected: `EDITOR_NETWORK_MARKERS=none`, свежий `assets/editor/editor-web.bundle.ts`; после него `npm run test` (в `determinism.test.ts` ассет сверяется с пересборкой).

**Manual checks (if no CLI):**
- Эмулятор или устройство: открытая текстовая заметка с редактором — мета-строка над WebView, крупный заголовок в поле, панель из восьми действий в одну строку на 320 dp, кнопка даты последней и открывает расписание; read-only и чек-лист — дата в шапке, панели нет; клавиатура не перекрывает панель, текст доезжает до конца.

## Auto Run Result

Status: done

**Что сделано.** Открытая заметка собрана по `page-layouts.md`: шапка вне прокрутки, внутри — мета-строка «чип типа + дата» над заголовком, заголовок новой роли `display` (2–3 строки), тело `body` с промежутком 12 и прежним нижним запасом. Чип берёт тип из снимка сессии через существующий `toNoteTypeValue` (незнакомое значение не становится `TEXT`), дата — существующая `formatNoteDate(note.updatedAt)` из уже прочитанной строки `notes`. В панели редактора появилась восьмая кнопка `date` после `reset`: иконка календаря 20, область нажатия 40, `aria-label` из словаря панели, и она не пишет в документ — жест уходит отдельным UI-сообщением моста `{type:'editor-ui', action:'open-schedule'}`. `EditorHost.onMessage` перехватывает его до контентного разбора и отдаёт пропсом `onOpenSchedule`, страница открывает существующий `NOTE_SCHEDULE_ROUTE`. Ровно один вход в расписание на состояние: дата в шапке, пока панели нет (загрузка, ошибка, недоступность, read-only, чек-лист), и только в панели, когда редактор смонтирован. Контентный протокол, схема документа, маршруты, таббар и экран расписания не тронуты; AI Edit нет нигде.

**Файлы.**
- `src/shared/ui/text/Text.tsx` — роль `display` (`h1` кита, существующий масштаб); tracking/font-medium у `title`/`subtitle` сохранены дословно.
- `src/entities/note/ui/NoteTitle.tsx` — заголовок роли `display`, `numberOfLines={3}`, `testID` прежний.
- `src/entities/note/ui/NoteBody.tsx` — промежуток абзацев 12.
- `src/shared/lib/storage/index.ts`, `src/entities/note/index.ts` — существующий `toNoteTypeValue` отдан через баррели (второго списка `TEXT`/`CHECKLIST` нет).
- `src/shared/lib/storage/repositories/__tests__/notesRepository.test.ts` — канонический список публичного API расширен явно и с обоснованием.
- `src/pages/note-view/ui/NoteViewPage.tsx` — мета-строка во всех трёх видах контента (в правке — нативно над WebView), дата в шапке только без панели, `onOpenSchedule` для редактора, единственный `openSchedule`.
- `src/shared/config/editor.ts`, `src/shared/config/index.ts` — UI-конверт моста: тип, закрытый список действий, `encode`/`parse` с дешёвой отсечкой; `EDITOR_BRIDGE_MESSAGE_TYPES` не изменён.
- `src/widgets/editor-host/ui/EditorHost.tsx` — проп `onOpenSchedule`, перехват UI-сообщения до `controller.handleMessage`.
- `editor-web/src/toolbar.ts` — восьмой ключ `date`, `EditorFormatKey = Exclude<…,'date'>`, ветка кнопки-иконки с SVG-календарём и пропсом `openSchedule`, без `textContent`/`dispatch`.
- `editor-web/src/main.ts` — дата отправляется `encodeEditorUiMessage('open-schedule')` через существующий `postToNative`.
- `editor-web/index.html` — панель 56/`surface`/верхняя граница `border`/радиус 16/внешние 12, кнопки `border-box`, высота ≥40, иконка 20, `nowrap` без горизонтального скролла; `#title-input` — 2.25rem (ранг `display`).
- `assets/editor/editor-web.bundle.ts` — пересобран `npm run editor:build` (394 812 Б, sha256 `3ef548fa…`, сетевых маркеров нет).
- `src/test/editor/toolbar.test.ts`, `formatPanel.test.ts`, `boundaries.test.ts`, `surfaceTheme.test.ts`, `asset.test.ts` — расширены явно (восемь `testID` и порядок, `nowrap` и геометрия, `border-top` вместо `border-block`, UI-конверт и его отсутствие в контентном списке).
- `src/test/__tests__/notePageComposition.test.ts` — новый страж композиции, единственного входа в расписание, отсутствия AI Edit и сохранности состояний CAP-6.

**Ревью.** 34 находки: 0 `high`, 0 `medium`, 25 `low`, 8 `false`, 1 `maybe-false`. Патчами закрыты 3 `low`: отсечка до двойного `JSON.parse` контентных апдейтов, явный `box-sizing: border-box` у кнопки панели и точная негативная проверка в новом страже. Отложено 2 записи: (1) композиция, ветка даты и перехват UI-сообщения держатся на статических стражах — рендерера в стеке нет (класс стори 1–2); (2) возможная обрезка подписей панели при системном увеличении шрифта — нужен прогон на устройстве. Отклонены 8 находок как `false` (разъезд версий сторон моста невозможен, «седьмая кнопка» не устарела, мета-строка чек-листа контракту не противоречит, `gap` тела и fallback — один контракт, пустой `updated_at` невозможен `NOT NULL`, UI-сообщение после размонтирования недоставимо и др.) и 21 как `low`/`maybe-false` с причинами в триаж-логе.

**Follow-up review recommended: false.** Патчей `high` нет, патчей `medium` нет (3 `low`).

**Проверка.**
- `npm run typecheck` — зелёный (без вывода ошибок).
- `npm run lint` — `Found 0 warnings and 0 errors` (686 файлов).
- `npm run steiger` — `√ No problems found!`.
- `npm run test` — 266 файлов / 3676 тестов зелёные, включая `src/test/editor/*` (в том числе `determinism.test.ts`: пересборка совпадает с закоммиченным ассетом), `notePageComposition.test.ts`, `scheduleBoundary`, `pageBackFallback`, `readOnly`, `checklistBoundary`, `checklistAuthorityBoundary`, `epic9Boundaries`, `epic10Boundaries`, `notesListBoundary`, `englishCopyBoundary`.
- `npm run editor:build` — `EDITOR_NETWORK_MARKERS=none`, ассет пересобран после правок `editor-web`.
- Матрица I/O покрыта стражами: `TEXT_EDITOR`/`TEXT_READONLY`/`CHECKLIST`/`LOADING`/`ERROR_OR_UNAVAILABLE` — условия единственного входа и порядок шапки; `DATE_TAP` — единственный `router.push` и `NOTE_SCHEDULE_ROUTE`; `NO_TITLE` — `trim` в `NoteTitle`; `DRAFT_NO_ROW` — `updatedAt === null`; `WEBVIEW_UNAVAILABLE` — отсутствие второго входа (ровно один `note-schedule-open`); `NARROW` — `nowrap`, `min-height: 2.5rem`, `border-box`; `AI_EDIT` — отсутствие в странице, шаблоне, панели и ассете.
- Ручная приёмка на устройстве не выполнялась: в этой сессии нет эмулятора.

**Остаточные риски.**
- Раскладка страницы и панели проверена статическими стражами: `npm run test` не поймает, если мета-строка уедет под заголовок или панель начнёт диспатчить транзакцию в `mountToolbar` (рендерера и DOM-харнесса в стеке нет).
- При падении рендерера WebView нативный fallback не показывает вход в расписание: состояние вне таблицы `page-layouts.md`, и второй монтаж кнопки даты завёл бы второй источник входа.
- Подписи панели могут обрезаться при системном увеличении шрифта (`nowrap` + `overflow: hidden` вместо прежнего переноса) — нужен прогон на устройстве с масштабом 1.5.
- На 320 dp семь текстовых кнопок получают ≈25.7 px при подписи ≈17.9 px: запас есть, но он небольшой — на нестандартном шрифте подпись `H1`/`H2` может потребовать ещё пары пикселей.
- Новые `testID` (`note-view-meta`, `note-view-type`, `note-view-date`) аддитивны и не входят в контракт `header-contract.md`: проверки на устройстве идут по префиксу `note-view-`.
