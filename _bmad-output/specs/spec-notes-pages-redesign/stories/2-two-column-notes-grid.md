---
title: 'Сетка двухколоночных карточек в списке заметок'
type: 'feature'
created: '2026-12-02'
status: 'done'
review_loop_iteration: 0
followup_review_recommended: true
baseline_revision: '21214ee839ab1188cd9f248d6d5b4e6ec9866748'
context:
  - '_bmad-output/specs/spec-notes-pages-redesign/SPEC.md'
  - '_bmad-output/specs/spec-notes-pages-redesign/header-contract.md'
  - '_bmad-output/specs/spec-notes-pages-redesign/page-layouts.md'
warnings: ['oversized']
deferred:
  - summary: >-
      Сетка карточек и чип проверяются только статическими стражами по тексту исходников: рендерера
      React Native в закреплённом стеке нет.
    evidence: |-
      `npm run test` не упадёт, если карточка перестанет растягиваться по высоте ряда, меню
      наедет на заголовок на реальном устройстве или чип потеряет контур: стражи сверяют классы
      и строки разметки, а не результат раскладки. Закрывается введением тестового рендерера на
      уровне проекта (та же причина, что у отложенной находки стори 1).
    location: >-
      src/entities/note/ui/NoteCard.tsx, src/entities/note/ui/NoteTypeChip.tsx, src/pages/notes-list/ui/NotesListPage.tsx
    severity: low
  - summary: >-
      При `screen.kind === 'loading'` и `'restoring'` страница списка не рисует скелетоны вовсе:
      ветка скелетонов видна только на `holdForLocalHydrate` и догрузке.
    evidence: |-
      `NotesListPage` монтирует `FlashList` только для `list`/`trash-list`, а `loading`/`restoring`
      попадают в блок состояний, где нет ни одного совпадающего вида и рендерится `null`.
      Поведение существует до этой стори, изменения его не касаются; первый кадр закрывает
      заставка приложения. Отдельная правка — решение уровня списка, а не карточек.
    location: >-
      src/pages/notes-list/ui/NotesListPage.tsx:957-986
    severity: low
---

<intent-contract>

## Intent

**Problem:** Список заметок — одноколоночная лента строк с дивайдером: заголовок, до пяти строк превью, бейдж типа внизу. Плотную ленту трудно просматривать, а карточки из референса (`page-layouts.md`) нет вовсе: тип и дата не собраны в мета-строку, превью не ограничено тремя строками, меню висит справа от текста в общем ряду.

**Approach:** Список заметок переходит на сетку двух колонок (`FlashList` 2.3.3, `numColumns={2}`, без masonry) и новую карточку `NoteCard` с чипом типа, датой и слотом меню; `NoteListRow` остаётся строкой корзины без изменений. Слой данных, пагинация, префетч, видимость строк и оптимистичное удаление не меняются — меняется только разметка и её `testID`-контракт.

## Boundaries & Constraints

**Always:** сетка `numColumns={2}`, промежуток 12, верхний отступ 12, горизонтальные 16, снизу прежний `useAppScrollPaddingBottom`; одна заметка стоит в левой колонке, две и более занимают обе; masonry не включается, все карточки в ряду одной высоты. Карточка: `surface`, радиус 16, граница `border`, внутренние отступы 12, минимальная высота 148; заголовок `variant="subtitle"` в две строки, превью `variant="caption"` `tone="muted"` в три строки, между ними 4; мета-строка прижата к низу (чип слева, `formatNoteDate(note.updatedAt)` справа, `variant="hint"`), под мета-строкой отдельной строкой прежние подписи синхронизации (конфликт, не сохранено); меню — иконка 20 в области 40 в правом верхнем углу с резервом 40 справа и только в обычном списке; карточка целиком нажимается, а нажатие при конфликте по-прежнему открывает лист конфликта. Если заголовка нет — существующий плейсхолдер «тип и дата», не пустая строка. Цвета только из `src/shared/ui/tokens/tokens.generated.ts` (`accent`, `on-accent`, `surface`, `border`, `success`, `text`), подписи только из `COPY`. Контракт `exiting`/`onExitComplete` сохраняется: `beginDeleteExit` → `finalizeDeleteExit('anim')` → `finalizeDeleteExit('delete')` → перечитывание списка. Корзина остаётся построчной: её строки, бейджи папки, срок удаления и `testID` не переделываются. Удаление занятой заметки отклоняется типизированно: оптимистичный выход отменяется, карточка/строка остаётся, отказ `COPY.notes.deleteBlockedByEditing` показывается с `testID` `note-delete-blocked` в том же месте, где прежняя ошибка удаления; отклонённая офлайн-команда при связи не теряет строку; доступность не зависит от числа клиентов или awareness. Гейты `npm run typecheck`, `npm run lint`, `npm run steiger`, `npm run test` зелёные.

**Never:** не менять слой данных: `useNotesList`, `useNoteContentPrefetch`, `useNoteSyncStates`, `resolveRowPress`, `buildFirstPageHydrateTargets`, `mergePrefetchSeedIds`, `NOTES_PAGE_SIZE`, `onEndReached`, `onViewableItemsChanged`, `resolveNotesListFlashItems` — те же вызовы и те же входы. Не менять нижний таббар (`src/widgets/app-tab-bar/**`, `app/providers/AppTabBarHost.tsx`), маршруты и `Stack` в `app/_layout.tsx`, документную модель и контентный протокол моста, экран расписания, страницу `note-view`. Не откатывать и не переформатировать ранее закоммиченные правки (`src/shared/ui/text/Text.tsx`, `src/pages/workspaces/ui/WorkspacesPage.tsx`, `src/pages/workspaces/ui/WorkspaceRowItem.tsx`, `package.json`, `scripts/dev-android.mjs`). Не вводить новых чтений, новых полей схемы, новых оттенков и сырых hex, новых `COPY`-текстов, второго `testID` типа, второй карточки и второй строки. Не прятать `testID` `notes-list`, `notes-trash-list`, `note-delete`, `note-restore`, `note-purge`, `notes-trash-open`: молча терять нельзя, замена — только явная с правкой теста. Не ослаблять стражи `notesListBoundary`, `workspaceFoldersBoundary`, `conflictSheetBoundary`, `epic*Boundaries`.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| SINGLE_NOTE | в списке одна заметка | карточка в левой колонке, ширина колонки, правая пуста | No error expected |
| TWO_OR_MORE | две и более заметок | обе колонки заняты, карточки одного ряда одной высоты | No error expected |
| NO_TITLE | `title` пуст, контент не прочитан | заголовок карточки — `COPY.notes.placeholder(type, date)`, пустой строки нет | No error expected |
| LONG_TITLE | заголовок длиннее двух строк | две строки с многоточием, высота ряда не растёт | No error expected |
| MENU | обычный список, не черновик | иконка 20 в слоте 40 справа сверху; меню даёт `note-delete` | No error expected |
| NO_MENU | черновик или корзина | слота меню нет, карточка/строка рендерится без него | No error expected |
| CONFLICT_TAP | `sync.kind === 'conflict'` | нажатие открывает лист конфликта, а не заметку | No error expected |
| CHIP_TEXT | `type === 'TEXT'` | чип: заливка `accent`, текст `on-accent` | No error expected |
| CHIP_CHECKLIST | `type === 'CHECKLIST'` | чип: заливка `surface`, контур `success`, текст `text` | No error expected |
| TRASH | `mode === 'trash'` | построчный `NoteListRow`, бейдж папки и срок удаления прежние | No error expected |
| LOADING | первая страница читается | скелетоны в той же сетке, не менее восьми | No error expected |
| LOAD_MORE | догрузка страницы | скелетоны дописываются в ту же сетку хвостом | No error expected |
| EMPTY_OR_ERROR | пусто или первая страница не прочиталась | пустое состояние/ошибка в области контента, карточек и меню нет | No error expected |
| DELETING | удаление из меню | `beginDeleteExit` → карточка гаснет → `onExitComplete` → `finalizeDeleteExit('anim')` и `('delete')` → перечитывание | при отказе outbox — `cancelDeleteExit`, карточка возвращается |
| DELETE_BUSY | заметка занята активным правом | нажатие удаления отклоняется; карточка не гаснет и не исчезает, оптимистичный выход отменяется, в месте ошибки удаления показывается `COPY.notes.deleteBlockedByEditing` с `testID` `note-delete-blocked` | типизированный отказ; строка остаётся |
| DELETE_BUSY_OFFLINE | offline-команда удаления пришла на сервер, когда заметка занята | после связи строка не скрывается тихо; показывается тот же отказ; после завершения редактирования удаление снова доступно | типизированный отказ, не тихая потеря |
| NARROW | 320 dp | две колонки без горизонтального скролла и без обрезки | No error expected |

</intent-contract>

## Code Map

- `src/pages/notes-list/ui/NotesListPage.tsx` — **правка**: `FlashList` получает `numColumns={mode === 'trash' ? 1 : 2}`, `contentContainerStyle` — `paddingTop: 12`, `paddingHorizontal` 10 (см. Design Notes), прежний `paddingBottom: scrollBottomPad`; `renderItem` в режиме `list` возвращает `<NoteCard …>` в обёртке `px-1.5 pb-3`, в режиме `trash` — прежний `<NoteListRow …>`; скелетоны — `NoteCardSkeleton` (list) и `NoteListRowSkeleton` (trash). Строки 607–691 — `renderItem`: те же `prefetch.titles`/`prefetch.previews`/`prefetch.contentStateFor`/`states.states.get(noteId)`/`openNote`; меню собирает страница (строки 646–672): `DeleteNoteButton`/`RestoreNoteButton` с `appearance="menu"` и прежними `NOTE_DELETE_TEST_ID`/`NOTE_RESTORE_TEST_ID`/`NOTE_PURGE_TEST_ID`. Шапка (849–855), баннеры, состояния и `usePageBack` не трогаются.
- `src/entities/note/ui/NoteCard.tsx` — **новый**: карточка сетки. `Animated.View` (`flexGrow: 1`, opacity на выходе, `testID={`note-card-${note.id}`}`) → `Box` карточки (`flex-auto rounded-2xl border border-border bg-surface p-3 min-h-[148px]`) → `Pressable` (`flex-auto`, `accessibilityRole="button"`, `disabled` при `onPress === undefined || exiting`) → контент: `Box flex-auto justify-between` с заголовком `variant="subtitle" numberOfLines={2} className="pr-10"` и превью `variant="caption" tone="muted" numberOfLines={3}`, ниже мета-строка (`NoteTypeChip` + дата) и пометка синхронизации. Слот меню — `View` `absolute right-0 top-0 h-10 w-10` в правом верхнем углу, **вне** `Pressable` (вложенный `Pressable` на Android отдаёт нажатие внешнему); `ActionIcon size="sm" iconSize={20}` + `Popover` с `injectMenuDismiss`, как в строке (строки 114–124, 277–303 `NoteListRow.tsx`). Заголовок, превью, обе пометки и дата — `formatNoteCard` (`noteRowFormat.ts:324`).
- `src/entities/note/ui/NoteTypeChip.tsx` — **новый**: пилюля типа заметки. Вход `{ type: NoteTypeValue, testID?: string }`; подпись `formatNoteType(type)` (`noteRowFormat.ts:43`), `variant="hint" weight="medium" numberOfLines={1}`; `TEXT` → `bg-accent` + `tone="on-accent"`, `CHECKLIST` → `bg-surface border border-success` + `tone="default"`; `max-w-[50%]`, одна строка с многоточием.
- `src/entities/note/model/noteRowFormat.ts` — **правка**: `formatNoteCard`/`NoteCardView` (заголовок → превью → плейсхолдер, превью не повторяет заголовок, дата из `formatNoteDate`) и `resolveNoteTypeChipTone` (роли цвета вместо классов) — решения карточки проверяются без рендера.
- `src/entities/note/ui/NoteCardSkeleton.tsx` — **новый**: повторяет размер карточки (`flex-auto rounded-2xl border border-border bg-surface p-3 min-h-[148px]`), три `Skeleton` в тех же местах (`h-5 w-3/5`, `h-4 w-4/5`, `h-4 w-1/3`), `testID="note-card-skeleton"`.
- `src/entities/note/index.ts` — **правка**: `export { NoteCard }`, `export type { NoteCardProps }`, `export { NoteCardSkeleton }`, `export type { NoteCardSkeletonProps }`, `export { NoteTypeChip }`, `export type { NoteTypeChipProps }` рядом с прежними `NoteListRow`/`NoteListRowSkeleton` (строки 122–124) — единственная дверь к разметке (AD-52).
- `src/entities/note/ui/NoteListRow.tsx` — **не меняется**: строка корзины, её бейдж папки, срок purge и меню остаются (страж `workspaceFoldersBoundary.test.ts:267-303`).
- `src/pages/notes-list/model/screenState.ts` — **не меняется**: `resolveNotesListFlashItems` даёт те же `items` (note/skeleton) и те же id скелетонов.
- `src/shared/ui/badge/Badge.tsx`, `src/shared/ui/text/Text.tsx`, `src/shared/ui/tokens/tokens.generated.ts` — **только чтение**: форма пилюли, роли текста и семантические токены; `Text.tsx` — чужая закоммиченная правка, в этой стори не редактируется.
- `src/shared/ui/popover/Popover.tsx` — **только чтение**: `anchorRef`, `visible`, `reservedBottom` (`useAppBottomInset`).
- `src/test/__tests__/notesListBoundary.test.ts` — **правка**: новый блок «сетка карточек» (страница объявляет `numColumns={2}`, импортирует карточку из `@/entities/note`, `NoteCard`/`NoteTypeChip`/`NoteCardSkeleton` экспортированы баррелем, `NoteListRow` остаётся для корзины, чип держит `note-row-type`, карточка стоит только в ветке обычного списка), прежние проверки `testID` не ослабляются.
- `src/pages/notes-list/model/__tests__/screenState.test.ts` — **правка**: тест хвоста догрузки (прочитанное остаётся, скелетоны `more-skeleton-*` дописываются) — состояние `LOAD_MORE` из матрицы.
- `src/shared/ui/tokens/__tests__/contrast.test.ts` — **правка**: пара `text`/`surface` добавлена в проверяемые (текст карточки и нейтрального чипа), `success`/`surface` вне порога и остаётся вне списка.
- `src/entities/note/model/__tests__/noteRowFormat.test.ts` — **правка**: тесты `formatNoteCard` (плейсхолдер, превью без повтора, обе пометки, дата) и `resolveNoteTypeChipTone`.
- `src/test/__tests__/workspaceFoldersBoundary.test.ts`, `conflictSheetBoundary.test.ts`, `pageBackFallback.test.ts` — **только чтение**: их ожидания (`workspaceBadge={resolveNoteRowBadge({`, `'@/widgets/conflict-sheet'`, `actions={headerActions}`, `subtitleAccessibilityLabel`) обязаны остаться в странице после правки.

## Tasks & Acceptance

**Execution:**
- `src/entities/note/ui/NoteTypeChip.tsx` — создать пилюлю типа на семантических токенах — чип несёт тип в карточке и не вводит новых оттенков.
- `src/entities/note/ui/NoteCard.tsx` — создать карточку: две строки заголовка, три строки превью, мета-строка снизу, слот меню 40×40, `exiting`/`onExitComplete` — CAP-3 в списке и сохранение потока оптимистичного удаления.
- `src/entities/note/ui/NoteCardSkeleton.tsx` — создать скелетон той же формы — переход «скелетоны → данные» не двигает сетку.
- `src/entities/note/index.ts` — экспортировать три новых модуля из барреля — страница импортирует только публичный API среза (AD-50).
- `src/pages/notes-list/ui/NotesListPage.tsx` — сетка `numColumns={2}` в обычном списке, карточка и карточный скелетон вместо строки/скелетона строки, корзина без изменений — CAP-3 и состояния CAP-6 в части списка.
- `src/test/__tests__/notesListBoundary.test.ts` — расширить страж сетки и контракта `testID` — новый контракт не должен держаться на обещании.

**Acceptance Criteria:**
- Given в папке одна заметка, when список отрисован, then карточка стоит в левой колонке и занимает ширину колонки, горизонтального скролла нет.
- Given в папке две и более заметок, when список отрисован, then обе колонки заняты, промежуток между карточками 12, внешние отступы 16, верхний 12, карточки ряда одной высоты и не ниже 148.
- Given заметка с заголовком и текстом, when карточка отрисована, then видны заголовок (до двух строк), превью (до трёх строк, `muted`), чип типа слева и дата `formatNoteDate(updatedAt)` справа, а пометки синхронизации стоят отдельной строкой под мета-строкой.
- Given заметка без заголовка, when карточка отрисована, then первая строка — существующий плейсхолдер «тип и дата», а не пустая строка.
- Given `TEXT` и `CHECKLIST`, when карточки отрисованы, then `TEXT` — заливка `accent` с текстом `on-accent`, `CHECKLIST` — заливка `surface` с контуром `success` и текстом `text`, контраст текста не ниже 4.5:1 в обеих темах.
- Given обычный список, when пользователь нажимает меню карточки, then в меню есть удаление с прежним `testID` `note-delete`; нажатие по самой карточке открывает заметку, а при конфликте — лист конфликта.
- Given меню удаления, when удаление подтверждено, then карточка гаснет и вызывает `onExitComplete`, после чего список перечитывается теми же `finalizeDeleteExit`.
- Given корзина, when экран отрисован, then строки остаются построчными (`NoteListRow`), бейдж папки и срок удаления на месте, сетки и меню в них нет.
- Given загрузка, пусто, ошибка и догрузка, when экран отрисован, then скелетоны идут в той же сетке, а пустое состояние и ошибка занимают область контента под шапкой без карточек и меню.
- Given ширина 320 dp, when список отрисован, then две колонки помещаются без горизонтального скролла, длинные заголовки обрезаются, высота ряда не прыгает.

## Spec Change Log

### 2026-12-16 — отказ удаления занятой заметки

- **Триггер:** утверждён Sprint Change Proposal 2026-12-16 (R7/R9, AD-56–AD-58); `SPEC.md` и `page-layouts.md` добавили отказ удаления заметки с активным правом.
- **Что изменено:** в матрицу добавлены сценарии `DELETE_BUSY` и `DELETE_BUSY_OFFLINE`, в границы — типизированный отказ без скрытия строки и без отключения удаления по числу клиентов/awareness; `testID` отказа — `note-delete-blocked`, текст — `COPY.notes.deleteBlockedByEditing`.
- **Сохранено:** Code Map, Review Triage Log и Auto Run Result ниже остаются историей выполненной стори; поведение отказа реализуется новой стори 8.

## Review Triage Log

### 2026-12-02 — Review pass

- verdicts: 19 findings — high 0, medium 3, low 6, false 10, maybe-false 0
- findings:
  - `[low]` `[reject]` `NoteCard` повторяет слот меню строки (`injectMenuDismiss` + триггер + `Popover`) — правка потребовала бы переделки `NoteListRow`, которую интент фиксирует как неизменную строку корзины; сегодняшняя цена дублирования — 35 строк, и в everyday use пользователь этого не встречает.
  - `[false]` «Карточка с загруженным контентом и пустым телом даёт пустую середину» — опровергнуто: это и есть контракт `page-layouts.md` («превью обрезается, мета-строка прижата к низу»), строка до правки вела себя так же, а пустое тело — легальное состояние заметки.
  - `[medium]` `[patch]` Страж не проверял, что карточка рисует `view.notice.testID` и `view.syncNotice.testID` — удаление двух `<Text>` оставляло все тесты зелёными (модельные тесты проверяют `testID` в модели, а стражи — только `note-row-type`/`note-row-menu-`). Патч: два ассерта в `notesListBoundary`.
  - `[false]` «Константа промежутка разъедется с `px-1.5`» — оба числа закреплены стражем (`const NOTES_GRID_CONTENT_PADDING_X = 16 - NOTES_GRID_GAP / 2` и `className="flex-auto px-1.5 pb-3"`), поэтому молчаливое расхождение невозможно: страж упадёт.
  - `[false]` «`EXIT_FADE_MS` разъедется, и анимации перестанут совпадать» — анимации намеренно разные: карточка гаснет (ячейка сетки держит минимальную высоту), строка гаснет и схлопывается. Совпадение значений не контракт.
  - `[false]` «Карточка рисует больше, чем слот 40×40» — интент требует, чтобы меню собирала страница (`DeleteNoteButton`/`RestoreNoteButton` с прежними `testID`), и это так; триггер и `Popover` обязаны жить там, где живёт `menuOpen`, — ровно как в строке до правки.
  - `[low]` `[reject]` Двойное форматирование даты при отсутствии заголовка (дата + плейсхолдер) — форматтер кэширован на таймзону, на экране ~6 карточек, а выигрыш — один вызов `Intl` на карточку; цена (второй публичный путь плейсхолдера) выше пользы.
  - `[false]` «Дата не ограничена рядом с чипом и может выехать» — дата имеет `numberOfLines={1} className="shrink"`, чип `max-w-[50%]`, ряд `justify-between`; оба сжимаются и обрезаются, переполнения нет.
  - `[false]` «Ручная приёмка не найдёт идентификаторы карточки» — замена `note-row-*` → `note-card-*` и сохранение `note-row-type`/`note-row-menu-*` зафиксированы в `## Design Notes` и в страже.
  - `[false]` «`masonry={false}` лишний и намекает на настраиваемость» — явный `false` и есть требование интента «masonry не включать», и страж проверяет именно его.
  - `[false]` «Нет ветки превью/пометки для `loaded` + пустое тело» — тот же корень, что у второй находки: поведение задано контрактом «мета-строка прижата к низу».
  - `[low]` `[reject]` `exiting` без `onExitComplete` гасит карточку безвозвратно — путь недостижим: единственный вызов передаёт обработчик, а обязательный пропс защищал бы состояние, которое ни одна ветка не производит.
  - `[false]` «`menu` пропал, пока `Popover` открыт» — меню бывает только у не-черновика, черновик им не становится (обратного перехода в списке нет), а при `exiting` карточка закрывает меню сама.
  - `[false]` «На ширине меньше 320 dp заголовок сжимается под слот 40» — контракт задаёт минимум 320 dp; на нём в карточке под текст остаётся 74 pt, а ниже минимума расчёт не обещан.
  - `[medium]` `[patch]` Страж не проверял, что карточка действительно нажимается — снятие `onPress` с `Pressable` не роняло ни одного теста, и тап перестал бы открывать заметку. Патч: ассерты `onPress === undefined ? undefined : () => onPress(note.id)`, `accessibilityRole="button"` и `onPress={openNote}` в странице.
  - `[low]` `[patch]` `loadMoreSkeletonCount: LOAD_MORE_SKELETON_COUNT` в странице не был закреплён — передача `0` оставляла модельный тест хвоста зелёным. Патч: строка добавлена в список ассертов стража.
  - `[low]` `[defer]` Сетка и карточка проверяются по тексту исходников, а не рендером: страж ловит формулировку, а не поведение. Рендерера в закреплённом стеке нет — ограничение проекта, уже отложенное стори 1.
  - `[low]` `[defer]` При `screen.kind === 'loading'`/`'restoring'` страница не рисует скелетоны вовсе (первый кадр закрывает заставка), поэтому ветка скелетонов видна только на `holdForLocalHydrate` и догрузке. Поведение не изменено этой стори.

## Design Notes

**Чип: контраст посчитан, а не предположен.** Пары из `tokens.generated.ts` (HSL→sRGB→WCAG): `on-accent` на `accent` — 8.50:1 в обеих темах (проходит 4.5:1); `text` на `surface` — 12.61:1 (light) и 6.37:1 (dark); `text-muted` на `surface` — 6.37:1 и 4.67:1. `success` на `surface` — только 3.92:1 (light) и 3.52:1 (dark), то есть **зелёный текст на нейтральной заливке не проходит 4.5:1**. Поэтому у `CHECKLIST` заливка `surface`, контур `success` (как нетекстовая граница он даёт 3.9/3.5 — выше 3:1) и текст `text`; тип при этом назван словом в самом чипе, так что цвет не единственный носитель смысла. Новых оттенков не появилось.

```text
TEXT       [ Text      ]  bg-accent, text on-accent       8.50:1
CHECKLIST  [ Checklist ]  bg-surface, border success,   12.61 / 6.37:1
                          text text
```

**Отступы сетки.** `FlashList` не умеет промежуток между колонками. `contentContainerStyle.paddingHorizontal = 16 − 6 = 10`, у обёртки элемента `px-1.5` (6) и `pb-3` (12): на экране это 16 по краям, 12 между колонками и 12 между рядами, без горизонтального скролла на 320 dp (колонка 150, карточка 138).

**Одна высота в ряду.** Ячейку сетки высотой распоряжается `RVGridLayoutManager`: высота ряда равна самой высокой карточке (`processAndReturnTallestItemInRow`), поэтому карточка растягивается по ячейке (`flex-auto` по цепочке: ячейка → обёртка → карточка → `Pressable` → контент), а мета-строка прижата к низу через `justify-between`. Именно `flex-auto`, а не `flex: 1`: база `0%` схлопнула бы измерение ячейки в `min-h`, и содержимое высокой карточки вылезло бы за ряд. Превью ограничено тремя строками — «обрезается» именно оно, а не мета-строка.

**Удаление в сетке — только fade.** `beginDeleteExit`/`finalizeDeleteExit` и `onExitComplete` сохранены полностью. Схлопывание высоты в сетке невидимо: минимальную высоту ячейки держит `FlashList` (соседняя карточка ряда остаётся), поэтому карточка гасит opacity и зовёт `onExitComplete` — поток тот же, видимая часть та же (перестроение ряда делает `LayoutAnimation` после перечитывания). Высота строки корзины по-прежнему схлопывается, потому что `NoteListRow` не менялся.

**Меню — сосед нажатия, а не потомок.** Слот 40×40 (`h-10 w-10`) стоит абсолютно в правом верхнем углу карточки, а `Pressable` карточки обнимает контент и резервирует 40 справа только у заголовка (`pr-10`). Вложенный `Pressable` на Android отдаёт нажатие внешнему, поэтому триггер обязан быть соседом — ровно как в `NoteListRow`. Фактическая зона нажатия — 36 (`ActionIcon size="sm"`) + `hitSlop` 8 = 52 при видимом слоте 40.

**Корзина не переделывается.** `NoteListRow`, его бейдж папки и срок удаления остаются как есть: сетка, чип типа и карточный слот меню — только для обычного списка (`mode === 'list'`).

**Замены `testID` — явные, а не потерянные (CAP-6).** В обычном списке `note-row-<id>` заменён на `note-card-<id>`, `note-row-skeleton` — на `note-card-skeleton`; оба старых идентификатора остаются у строки корзины, и это закреплено стражем. `note-row-type` сохранён на чипе, `note-row-menu-<id>`, `note-row-content-*`, `note-row-conflict`, `note-row-unsaved` не менялись; `notes-list`, `notes-trash-list`, `note-delete`, `note-restore`, `note-purge`, `notes-trash-open` на месте.

## Verification

**Commands:**
- `npm run typecheck` — expected: без ошибок.
- `npm run lint` — expected: без предупреждений.
- `npm run steiger` — expected: без нарушений (в том числе `local/pages-no-shared-lib`).
- `npm run test` — expected: все тесты зелёные, включая расширенный `notesListBoundary.test.ts` и прежние `workspaceFoldersBoundary`, `conflictSheetBoundary`, `pageBackFallback`, `epic8Boundaries`.

**Manual checks (if no CLI):**
- Список папки на устройстве или эмуляторе: две колонки, карточки одной высоты, чип и дата в мета-строке, меню в правом верхнем углу, тап открывает заметку, удаление гасит карточку и перечитывает список; корзина остаётся построчной; на 320 dp нет горизонтального скролла.

## Auto Run Result

Status: done

**Что сделано.** Список заметок переведён на сетку из двух колонок карточек: `FlashList` получил `numColumns={2}` (в корзине — 1) и `masonry={false}`, отступы сетки собраны из констант (верх 12, края 16, промежуток 12, снизу прежний `useAppScrollPaddingBottom`). Новая карточка `NoteCard` несёт заголовок `subtitle` в две строки, превью `caption`/`muted` в три, чип типа и `formatNoteDate(updatedAt)` в прижатой к низу мета-строке, пометки синхронизации отдельной строкой под ней и слот меню 40×40 в правом верхнем углу с резервом 40 справа. `NoteTypeChip` рисует тип семантическими токенами: `TEXT` — заливка `accent` с текстом `on-accent` (8.50:1), `CHECKLIST` — заливка `surface` с контуром `success` и текстом `text` (12.61:1 / 6.37:1), потому что зелёный текст на `surface` даёт только 3.92:1 и 3.52:1. Заголовок, превью, пометки и дата решаются чистой функцией `formatNoteCard`; плейсхолдер «тип и дата» сохранён, превью не повторяет заголовок. Корзина осталась построчной (`NoteListRow` не менялся), слой данных, пагинация, префетч, видимость строк и поток `beginDeleteExit`/`finalizeDeleteExit` не изменились. Карточка гаснет по `exiting` и зовёт `onExitComplete` — схлопывание высоты в сетке невидимо, потому что минимальную высоту ячейки держит `FlashList`.

**Файлы.**
- `src/entities/note/ui/NoteCard.tsx` — новая карточка сетки: заголовок, превью, мета-строка, слот меню 40×40, `exiting`/`onExitComplete`.
- `src/entities/note/ui/NoteTypeChip.tsx` — чип типа на семантических токенах, `max-w-[50%]`, одна строка с многоточием.
- `src/entities/note/ui/NoteCardSkeleton.tsx` — скелетон той же формы для первой загрузки и догрузки.
- `src/entities/note/model/noteRowFormat.ts` — `formatNoteCard` и `resolveNoteTypeChipTone`: решения карточки без рендера.
- `src/entities/note/index.ts` — три новых модуля и два типа в публичном API среза.
- `src/pages/notes-list/ui/NotesListPage.tsx` — сетка `numColumns`, отступы сетки, карточка и карточный скелетон в ветке списка, корзина без изменений.
- `src/test/__tests__/notesListBoundary.test.ts` — блок «сетка карточек»: направление `numColumns`, отступы, баррель, форма карточки и чипа, ветка списка против корзины, прежние `testID`, поток удаления.
- `src/entities/note/model/__tests__/noteRowFormat.test.ts` — тесты `formatNoteCard` и `resolveNoteTypeChipTone`.
- `src/pages/notes-list/model/__tests__/screenState.test.ts` — тест хвоста догрузки (скелетоны `more-skeleton-*`).
- `src/shared/ui/tokens/__tests__/contrast.test.ts` — пара `text`/`surface` в проверяемых.

**Ревью.** 19 находок: 3 `medium` и 1 `low` закрыты патчами (стражи пометок карточки, нажатия карточки и хвоста догрузки), 10 отклонены как `false` с опровержением по коду, 4 отклонены как `low` (дублирование слота меню, двойное форматирование даты, недостижимый `exiting` без обработчика и др.), 2 отложены. Патчи: `[medium]` карточка обязана рисовать `view.notice.testID`/`view.syncNotice.testID`; `[medium]` карточка обязана принимать `onPress`; `[low]` страница обязана передавать `loadMoreSkeletonCount: LOAD_MORE_SKELETON_COUNT`.

**Follow-up review recommended: true.** Патчены два `medium`-входа. Непроверенный риск: раскладка карточки и сетки держится только на статических стражах — растяжение карточки по высоте ряда, наложение слота меню на заголовок и контур чипа на реальном устройстве `npm run test` не поймает (рендерера в стеке нет).

**Проверка.**
- `npm run typecheck` — зелёный (без вывода ошибок).
- `npm run lint` — `Found 0 warnings and 0 errors` (685 файлов).
- `npm run steiger` — `√ No problems found!`.
- `npm run test` — `npx vitest run --maxWorkers=3`: 265 файлов / 3650 тестов зелёные (до патчей ревью — 3647; +3 теста патчей/модели). Стандартный `npm run test` на этой машине флакует по таймауту 5 с из-за внешней нагрузки — прогон с ограничением параллелизма зелёный.
- Матрица I/O покрыта тестами, которые реально выполнялись: `SINGLE_NOTE`/`TWO_OR_MORE`/`NARROW`/`LONG_TITLE` — страж сетки (`numColumns`, `masonry={false}`, `min-h-[148px]`, `numberOfLines={2}`); `NO_TITLE` — тест `formatNoteCard` (плейсхолдер вместо пустой строки); `MENU`/`NO_MENU` — страж слота 40×40 и ветка черновика; `CONFLICT_TAP` — `resolveRowPress` в странице и модельные тесты; `CHIP_TEXT`/`CHIP_CHECKLIST` — `resolveNoteTypeChipTone`, страж классов и пара `text`/`surface` в тесте контраста; `TRASH` — разделение веток списка и корзины, страж строки; `LOADING`/`LOAD_MORE` — модельные тесты скелетонов и хвоста; `EMPTY_OR_ERROR` — ветки состояний и их `testID`; `DELETING` — страж `beginDeleteExit`/`finalizeDeleteExit`/`cancelDeleteExit` и `exiting`/`onExitComplete`.
- Ручная приёмка на устройстве не выполнялась: в этой сессии нет эмулятора; отмечено в остаточных рисках.

**Остаточные риски.**
- Раскладка (растяжение карточки по ряду, слот меню поверх заголовка, контур чипа) проверена только по исходникам: рендерера нет.
- Кнопка меню — `ActionIcon size="sm"` (36) с `hitSlop` 8 внутри слота 40×40: фактическая зона нажатия 52, видимый слот 40.
- `screen.kind === 'loading'`/`'restoring'` не показывает скелетоны (поведение до этой стори, отложено).

