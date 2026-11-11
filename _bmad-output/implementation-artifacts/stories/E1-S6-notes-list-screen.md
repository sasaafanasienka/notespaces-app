---
story: E1-S6
epic: 1
title: "Экран списка — виртуализированный офлайн-список и замеры 1000 строк"
status: ready-for-dev
depends_on: [E1-S3, E1-S5]
ad: [AD-24, AD-41, AD-46, AD-47, AD-50, AD-51, AD-52, AD-53]
requirements: [FR5, FR6, FR8, FR10, NFR1, NFR2, NFR4, NFR5, UX-DR4, UX-DR5]
---

# E1-S6 — Экран списка: виртуализированный офлайн-список и замеры 1000 строк

## Цель

Показать пользователю офлайн реальный список из 1000 заметок: виртуализированный, со строкой (заголовок или плейсхолдер, тип, дата) и скелетонами на первом чтении; снять и записать замеры холодного старта и скролла.

## User story

Как пользователь, я хочу открыть приложение без сети и увидеть свои заметки длинным списком, который листается без рывков, чтобы работать с заметками там, где связи нет.

## Acceptance Criteria

**AC1**
**Given** маршрут `app/index.tsx`,
**When** приложение запускается,
**Then** открывается страница `src/pages/notes-list`, и список отрисован через `@shopify/flash-list` 2.3.3 (`FlashList`),
**And** в `package.json` точный пин `@shopify/flash-list` 2.3.3.

**AC2**
**Given** проекция в SQLite,
**When** строка списка рендерится,
**Then** она показывает: `title`, если он не `NULL`, иначе детерминированный плейсхолдер, построенный из типа и даты (AD-47); тип (`TEXT` / `CHECKLIST`); дату из `updated_at` в локали `ru`,
**And** пустая строка вместо заголовка не появляется ни при каких данных.

**AC3**
**Given** границы UI,
**When** смотрю код страницы и строки,
**Then** цвета приходят только из семантических токенов, ни одного hex/`rgb()`, ни одного `StyleSheet.create` вне `src/shared/ui`,
**And** ни одного импорта `heroui-native` вне `src/shared/ui` (NFR4).

**AC4**
**Given** правило «pages не импортируют shared/lib» (Story 1.1),
**When** смотрю импорты `src/pages/notes-list`,
**Then** страница импортирует данные и UI строки только из `@/entities/note`,
**And** `src/entities/note` — **непустой** срез с публичным API: `useNotesList`, `NoteListRow`, `NoteListRowSkeleton`, тип `NoteProjection`; он один имеет право обращаться к `shared/lib/storage` (AD-41/AD-50).

**AC5**
**Given** 1000 заметок в базе,
**When** открываю список,
**Then** первая страница — 50 строк, догрузка следующих 50 происходит по достижению конца списка, скелетон-плейсхолдеры показываются только в хвосте при догрузке,
**And** прокрутка до конца списка проходится без дублей и без «прыжков» (ключ строки — `id`).

**AC6**
**Given** пустая база или ещё не прочитанная первая страница,
**When** экран открывается,
**Then** отображается не менее 8 скелетон-строк (UX-DR5), а не пустой экран и не текст «нет заметок»,
**And** после чтения: либо строки, либо пустое состояние текстом; мигания «пусто → данные → пусто» нет.

**AC7**
**Given** требование офлайна (NFR5),
**When** выполняю `rg -n "fetch\(|XMLHttpRequest|axios|NetInfo" src app`,
**Then** совпадений нет,
**And** при отключённой сети (авиарежим) список из 1000 заметок открывается и листается; ни одного сетевого вызова за сессию экрана.

**AC8**
**Given** тесты,
**When** запускаю `npx vitest run`,
**Then** проходят тесты логики хука списка: первая страница; догрузка второй страницы без дублей; конец данных → `hasMore = false`; ошибка чтения → состояние `error` с повтором; пустая база → состояние `empty`,
**And** тесты используют фейковый репозиторий и не требуют нативного рендера (в закреплённом стеке нет `react-test-renderer`/`@testing-library/react-native`; логика хука выделена в чистое ядро, причина зафиксирована в отчёте по стори).

**AC9**
**Given** методика из Story 1.3,
**When** выполняю замеры на сиде из Story 1.5,
**Then** в `measurements.md` добавляется раздел «S1.6 — холодный старт с 1000 заметок»: не менее 5 запусков, медиана и p90, устройство/сборка/дата/коммит, вердикт относительно критерия ≤ 2000 мс,
**And** раздел «S1.6 — скролл 1000 строк»: сценарий флингов ≥ 30 с, доля кадров > 16.6 мс и > 33 мс, вердикт относительно критерия ≤ 1 % кадров > 33 мс.
**And** превышение критерия записывается как риск с числом, а не как «приемлемо».

**AC10**
**Given** гейты,
**When** запускаю `npx tsc --noEmit`, `npx oxlint`, `npx steiger`, `npx vitest run`,
**Then** все четыре зелёные,
**And** `npm run ci` (менеджер шаблона) завершается с кодом 0 на полном дереве эпика.

## Файлы/пути

- `app/index.tsx`
- `src/pages/notes-list/index.ts`, `.../ui/NotesListPage.tsx`, `.../ui/NotesListEmpty.tsx`
- `src/entities/note/index.ts`, `.../model/types.ts`, `.../model/notesListState.ts`, `.../model/useNotesList.ts`, `.../ui/NoteListRow.tsx`, `.../ui/NoteListRowSkeleton.tsx`
- `src/entities/note/model/__tests__/notesListState.test.ts`, `.../model/__tests__/useNotesList.test.ts`
- `src/shared/ui/skeleton/` (обёртка скелетона над китом), `src/shared/ui/index.ts`
- `_bmad-output/implementation-artifacts/measurements.md` (дополнен разделами S1.6)

## Проверка

```
npx tsc --noEmit
npx oxlint
npx steiger
npx vitest run
rg -n "heroui-native" app src          # вне src/shared/ui — пусто
rg -n "#[0-9a-fA-F]{3,8}" src app      # вне tokens/ и global.css — пусто
rg -n "fetch\(|XMLHttpRequest|axios|NetInfo" src app   # пусто
rg -n "StyleSheet.create" app src      # вне src/shared/ui — пусто
npm run ci
```

Замеры (по методике `measurements.md`):

```
adb shell am start -W -n <pkg>/.MainActivity          # ×5, холодный старт с 1000 заметок
adb shell dumpsys gfxinfo <pkg> reset
adb shell input swipe ...                             # сценарий флингов ≥ 30 с
adb shell dumpsys gfxinfo <pkg> framestats
```

## Вне объёма

sync, outbox, realtime, Yjs, редактор, авторизация, онбординг, TanStack Query; создание/удаление заметок; поиск; корзина и restore; расписание и occurrence; prefetch контента (AD-47) — только плейсхолдер; pull-to-refresh и любая сеть; виджеты и фичи (`widgets`, `features` остаются несозданными).

## Ссылки на AD

- AD-24 — экран обязан отрисоваться из БД без сетевого запроса.
- AD-41 — три владельца состояния: серверно-производные данные читаются из SQLite через query-хук, эфемерный UI — в React-состоянии.
- AD-47 — строка показывает детерминированный плейсхолдер (тип и дата), пока контент не скачан; prefetch в эпике не реализуется.
- AD-50 — `pages` не импортируют `shared/lib`; `entities/note` создаётся непустым (единственный новый срез эпика).
- AD-51 — никакого клиентского кэша HTTP и TanStack Query.
- AD-52 — UI только через `shared/ui`; прямые импорты кита запрещены.
- AD-53 — только семантические токены, ноль hex в компонентах.
- AD-46 — в обычном списке только `READY` (фильтр репозитория из Story 1.5).
- FR5, FR6, FR8, FR10 (частично); NFR1, NFR2, NFR4, NFR5; UX-DR4, UX-DR5.
