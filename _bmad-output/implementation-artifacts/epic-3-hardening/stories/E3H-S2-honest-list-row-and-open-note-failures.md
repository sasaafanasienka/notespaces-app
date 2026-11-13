---
story: E3H-S2
epic: E3H
title: "Честная строка списка и два отказа открытой заметки"
status: done
baseline_commit: ee4204a
depends_on: [E3H-S1]
ad: [AD-26, AD-47, AD-50, AD-54, AD-55]
requirements: [FR5, FR6, NFR1, NFR2, NFR8, NFR9, UX-DR2, UX-DR3, AR6, AR7]
---

# E3H-S2 — Честная строка списка и два отказа открытой заметки

## Цель

Перестать врать в списке «контент не загружен», когда снимок уже на диске, и перестать обрывать
вытесненную заметку экраном `unavailable` до единственной попытки скачать её. Два экрана отказа остаются
двумя: терминальный отказ без кнопки, сеть — с кнопкой.

Зависит от E3H-S1: ветка «один GET» достижима в `AUTHENTICATED` с известным `userId`. Предикат строки и
`noteSession` эта стори фиксирует до баннера предела (S3), чтобы S3 не вклеивал причину в чужой экран.

## User story

Как пользователь, я хочу видеть у строки правду о том, скачан ли текст, и чтобы вытесненная заметка при
рабочей сессии открылась сама, а безнадёжный отказ не предлагал бесполезное «Повторить».

## Acceptance Criteria

**AC1**
**Given** чистое решение строки (сейчас `resolveNoteRowContentState` в `src/entities/note/model/noteRowFormat.ts`
смотрит на пустоту `notes.title` и на заголовок сессии, а не на снимок),
**When** на вход поданы отметка недоступности и факт строки `yjs_snapshot`,
**Then** отметка даёт `unavailable`, даже если снимок есть и `notes.title` непуст,
**And** снимок есть, отметки нет, `notes.title` пуст или из пробелов — состояние `loaded`, пометки нет
(`formatNoteContentNotice` → `null`), заголовок строки — `formatNotePlaceholder` (тип и дата),
**And** снимка нет и отметки нет — `missing`, `testID` пометки `note-row-content-missing`,
**And** непустой `notes.title` без снимка не считается доказательством загрузки: это `missing`,
**And** функция не ходит в сеть и не открывает сокет.

**AC2**
**Given** список после выгрузки процесса: карта заголовков сессии пуста, в SQLite есть `yjs_snapshot`,
`notes.title` пуст,
**When** строка рисуется,
**Then** у неё нет `note-row-content-missing`,
**And** наличие снимка прочитано локально (`readNoteContentState` / мета снимка), пакетом по заметкам
списка или видимому окну, а не HTTP-запросом на строку (AD-54),
**And** `pages/notes-list` не импортирует `shared/lib`: чтение остаётся в `entities/note`, страница
получает готовое `contentState`.

**AC3**
**Given** открытие заметки с отметкой `EVICTED` (`isTerminalUnavailableReason` для неё ложен) и сессией
`AUTHENTICATED`,
**When** стартует `noteSession`,
**Then** `downloadContent` / `loadNoteContent` вызывается ровно один раз,
**And** успешный GET показывает документ (`phase` контента, заголовок и тело на месте),
**And** терминальный ответ этого GET (`NOT_FOUND`, `CONFLICT`, схема, тип, битое тело, `CONTENT_TOO_LARGE`)
даёт `unavailable` без кнопки `note-view-retry`,
**And** сетевой отказ этого GET при отсутствии снимка даёт `error` с `note-view-retry`,
**And** второй GET сам по себе не планируется: повтор — только по кнопке на экране `error`.

**AC4**
**Given** та же отметка `EVICTED`, но сессия `DEGRADED` либо загрузка выключена,
**When** заметка открывается,
**Then** `downloadContent` не вызывается, экран `note-view-unavailable`, кнопки повтора нет,
**And** NetInfo не добавляется: «можно скачать» означает `AUTHENTICATED` и включённую загрузку, не
библиотеку связности.

**AC5**
**Given** терминальная отметка (`NOT_FOUND`, `CONFLICT`, `SCHEMA_UNSUPPORTED`, `TYPE_MISMATCH`,
`GENERATION_MISMATCH`, `DOCUMENT_SCHEMA_INVALID`, `CONTENT_TOO_LARGE`, `INVALID_CONTENT_BODY`) даже при
`AUTHENTICATED`,
**When** заметка открывается,
**Then** GET не делается, экран `unavailable` без кнопки,
**And** отсутствие строки проекции без терминальной отметки остаётся `error` с повтором (сбой чтения,
не «заметку удалили»),
**And** офлайн и отсутствие снимка без отметки `EVICTED` остаётся `error` с `note-view-retry`, не
`unavailable`,
**And** экраны `note-view-error` и `note-view-unavailable` не сливаются в один, третьего полного экрана
эта стори не добавляет.

**AC6**
**Given** чистая функция `noteViewState`,
**When** перебираются комбинации сессии, загрузки и соединения,
**Then** тест покрывает AC3–AC5 без рендерера: `unavailable` сильнее документа, `error` несёт повтор,
`EVICTED` в `DEGRADED` не становится `error`,
**And** React Compiler не становится опорой: ветвление живёт в `noteSession` / `noteViewState`, не в
массиве зависимостей хука.

**AC7**
**Given** гейты,
**When** запускаю проверки,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** существующие тесты Epic 2–3 на бюджет, prefetch и открытую заметку остаются зелёными, кроме
ожидаемой смены предиката строки (пустой title + снимок больше не `missing`) — эта смена зафиксирована
новыми тестами, старые ожидания «missing из-за пустого title» обновлены и названы в отчёте стори.

## Файлы/пути

- `src/entities/note/model/noteRowFormat.ts` — предикат строки смотрит на снимок, не на пустой title
- `src/entities/note/model/__tests__/noteRowFormat.test.ts`
- `src/entities/note/model/useNoteContentPrefetch.ts` — `contentStateFor` получает факт снимка локально
- `src/entities/note/model/noteSession.ts` — `EVICTED` + `AUTHENTICATED` → один GET; терминальные причины
  по-прежнему до GET
- `src/entities/note/model/__tests__/noteSession.test.ts`
- `src/pages/note-view/model/noteViewState.ts`
- `src/pages/note-view/model/__tests__/noteViewState.test.ts`
- `src/shared/lib/content/state.ts` — использовать `isTerminalUnavailableReason`, не копировать список причин
- `src/entities/note/ui/NoteListRow.tsx` — только если пометке нужен уже существующий `testID`; новый
  вид строки не выдумывать

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run
npm run ci
npx vitest run src/entities/note/model/__tests__/noteRowFormat.test.ts
npx vitest run src/entities/note/model/__tests__/noteSession.test.ts
npx vitest run src/pages/note-view
```

Устройство для этой стори не обязательно: предикат и один GET доказываются тестом. Если на
`emulator-5554` после `force-stop` строка со снимком всё ещё показывает `note-row-content-missing`,
стори не принята, даже при зелёном старом тесте на title.

## Вне объёма

Баннер «документ слишком большой» и проверка кадра в `send` (S3). Повтор запомненного отказа
`openAppDatabase` и счётчики хвоста (S4). Смена критерия компакции, backoff, ping. Редактор, ввод,
WebView, awareness-UI, outbox, sync, purge `ACCESS_REVOKED`, клиентский rebase. Новые зависимости.
Правка `contracts/` и spine. Подмена «живая сеть» библиотекой NetInfo.

## Ссылки на AD

- AD-26 — title пишется с дебаунсом и может отставать от снимка; список не владеет этой колонкой.
- AD-47 — до скачанного контента заголовок — плейсхолдер типа и даты, не пустая строка и не «missing».
- AD-50 — страница списка не импортирует движок.
- AD-54 — префетч не превращается в HTTP на каждую строку.
- AD-55 — вытеснение требует повторный GET; отметка сильнее снимка; защищённые данные не стираются.

## Задачи (чеклист)

- [x] Предикат строки: `unavailable` > снимок > `missing`. Пустой title при снимке — плейсхолдер.
- [x] Список читает наличие `yjs_snapshot` локально, без HTTP на строку.
- [x] `EVICTED` + `AUTHENTICATED` → ровно один GET, затем текст или `unavailable`.
- [x] `EVICTED` + `DEGRADED` → `unavailable` без кнопки и без GET.
- [x] Терминальные причины без GET и без кнопки. Офлайн без снимка и без отметки → `error` с повтором.
- [x] Экраны не слиты. Третьего полного экрана нет.
- [x] Гейты 0. Расхождение со старыми тестами на пустой title названо в отчёте.
- [x] Коммит `feat(E3H-S2): …` делает разработчик стори.

## Отчёт по сборке

Строка больше не считает `loaded`/`missing` по `notes.title`. Порядок: отметка `unavailable`, затем строка `yjs_snapshot`, иначе `missing`. Пустой title при снимке — `formatNotePlaceholder`, пометки `note-row-content-missing` нет.

Старые ожидания, которые переписаны. «missing из-за пустого title»: пустой `projectedTitle` без сессионного заголовка давал `missing`, даже если снимок уже был бы на диске — предикат снимок не видел. «loaded по title»: непустой `projectedTitle` и любой `sessionTitle`, включая `''`, давали `loaded` без снимка. Теперь пустой title + снимок = `loaded`, notice `null`, заголовок — плейсхолдер. Непустой title без снимка = `missing` (тест `was "loaded" by title`).

Список читает ключи `(note_id, generation)` пакетом по workspace, без байтов `state` и без HTTP. Пока пакет не вернулся, `missing` не ставится. `unavailable` сильнее и до чтения. `pages/notes-list` `shared/lib` не импортирует.

`EVICTED` + `AUTHENTICATED` + загрузчик — ровно один `GET`, тот же путь, что у `missing`. Успех открывает документ. Терминальный ответ этого GET — `unavailable` без повтора. Сеть без снимка — `error`, второй GET только из `retry`. `EVICTED` в `DEGRADED` или без загрузчика — `unavailable`, 0 GET. Терминальные причины до GET не доходят. Смена только `sessionState` того же ключа `start` не вызывает: уже открытый `unavailable` сам не скачается, когда сессия станет `AUTHENTICATED`. `missing` в `DEGRADED` по-прежнему зовёт загрузчик, если он задан; отказ остаётся `error`, не `unavailable`.

`resolveNoteView` не сливает экраны: `unavailable` сильнее документа и без `canRetry`, `error` с повтором, `EVICTED` в `DEGRADED` не `error`.

Пакет ключей хранится вместе с `workspaceId`: первый кадр чужого workspace не ставит `missing`. Решение строки списка — `resolveNoteListContentState` (отметка сильнее ключа; пакет не готов или pending — не `missing`).

Не тронуты: `contentPrefetch.ts`, `useOpenNote`, backoff, ping, `contracts/`, spine, `NotesListPage`, `NoteListRow`, S3–S5. NetInfo нет. Устройство не гонялось. Уже открытая `EVICTED` при смене только `DEGRADED → AUTHENTICATED` сама не скачивается: `start` не перезапускается.

Противоречия со spine и контрактом нет.

Гейты: `tsc` 0, `oxlint` 0, `steiger` 0, `vitest` 1089, `npm run ci` 0.
