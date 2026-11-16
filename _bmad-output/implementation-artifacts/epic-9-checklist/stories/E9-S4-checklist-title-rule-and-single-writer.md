---
story: E9-S4
epic: E9
title: "Заголовок чек-листа: одно правило, один писатель"
status: done
baseline_commit: 272052c09c40ab23ad8b92c0d6f45fe75fd31bb0
depends_on: [E9-S2]
ad: [AD-26, AD-47, AD-25]
requirements: [FR5, FR9, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, NFR11, AR4, AR11, AR12]
---

# E9-S4 — Заголовок чек-листа: одно правило, один писатель

## Цель

Зафиксировать **одно** правило заголовка для `CHECKLIST`-заметки и оставить **одного** писателя
`notes.title`: непустой ручной `Y.Text('title')` (после `trim`) → он; иначе первый непустой пункт (после
`trim`); иначе `NULL` — и тогда строка списка показывает существующий детерминированный плейсхолдер (AD-47).
Запись идёт тем же `titleWriter` с тем же дебаунсом 300 мс и той же идемпотентной инструкцией; второго
писателя, второй колонки и второго окна дебаунса не появляется.

Три правила, которые здесь появляются и больше нигде не проверяются:

1. **Правило — одно и в одном месте.** Сегодня заголовок считается только из `doc.getText('title')`
   (`titleWriter.ts:179` → `readNormalizedNoteTitle`), потому что CHECKLIST-правок не было. Правило
   «первый непустой пункт» живёт в контентном слое и вызывается тем же писателем, а не в экране и не в
   списке.
2. **Ручной заголовок не перезаписывается пунктом.** Если пользователь (или другой клиент) положил текст в
   `Y.Text('title')`, он авторитетнее первого пункта; производная только заполняет пустоту.
3. **Заголовок остаётся производной.** В документ `title` правило **не** пишет (иначе появился бы второй
   писатель документа и «залипание» заголовка); в SQLite пишет только `writeNoteTitle`, с `title IS NOT ?`.

## User story

Как пользователь, я хочу видеть свой список в списке заметок по-человечески — по первому пункту, если
заголовка нет, и по заголовку, если я его дал, — чтобы не открывать заметку, чтобы понять, что в ней.

## Acceptance Criteria

**AC1 — Правило заголовка (три случая и порядок приоритетов).**
**Given** `CHECKLIST`-документ,
**When** считается заголовок,
**Then** **Given** ручной `Y.Text('title')` = `"  Покупки  "`, **Then** заголовок `"Покупки"` (нормализация
`trim` — существующая, `document/title.ts:23–27`),
**And** **Given** пустой (или отсутствующий) ручной заголовок и пункты `["", "  хлеб  ", "молоко"]`, **Then**
заголовок `"хлеб"` (первый **непустой** после `trim`, а не первый по порядку любой),
**And** **Given** пустой ручной заголовок и все пункты пустые, **Then** `NULL` — а не пустая строка
(`document/title.ts:3–9`: `NULL` — «заголовка ещё нет», пустая строка — «есть и пустой»),
**And** **Given** `TEXT`-заметка, **Then** правило не меняется: заголовок считается только из
`Y.Text('title')` (поведение E4 не переписано).

**AC2 — Один писатель и одно окно дебаунса.**
**Given** изменение, влияющее на заголовок (правка пункта, перестановка, удаление, ручной заголовок),
**When** окно дебаунса истекло,
**Then** `notes.title` обновлён ровно одной записью через существующую инструкцию
`UPDATE notes SET title = ? WHERE id = ? AND title IS NOT ?` (`titleWriter.ts:43–45`),
**And** **Given** несколько изменений внутри окна, **Then** одна запись, а не несколько (дебаунс
`TITLE_DEBOUNCE_MS = 300`, `src/shared/config/content.ts:108`; второго окна и второй константы нет),
**And** **Given** повторный пересчёт того же значения, **Then** строки не пишутся (`title IS NOT ?`
идемпотентен) и `subscribeTitleWrites` не даёт лишнего события,
**And** `Select-String` по `src` находит **единственное** место записи `notes.title` — в контентном слое;
экран, действия и список её не пишут.

**AC3 — Заголовок едет вместе со списком, но не вместо него.**
**Given** первый непустой пункт изменился,
**Then** заголовок меняется и в документе (правило видит новое значение), и в `notes.title` (после дебаунса),
**And** **Given** все непустые пункты удалены, **Then** `notes.title` → `NULL`, и строка списка показывает
существующий плейсхолдер (AD-47: тип и дата), а не пустую строку,
**And** открытая заметка по-прежнему читает `Y.Doc`, а не колонку: заголовок на экране не «мигает» до
записи в SQLite (AD-26: список может отставать не более чем на окно дебаунса),
**And** правило **не** пишет в `Y.Text('title')`: после его работы содержимое корня `title` не изменилось
(проверяется побайтово).

**AC4 — Никакой второй колонки, никакого второго источника.**
**Given** схема SQLite,
**Then** она остаётся v7: новых таблиц, колонок и миграций для заголовка нет (`notes.title` существовала с
E1 и остаётся производной),
**And** **Given** `upsertMany`/pull-обработчики, **Then** они заголовок не трогают (существующее правило
E2 не меняется),
**And** **Given** неизвестная схема документа, **Then** заголовок не пересчитывается «как получится»:
правка выключена (S2), а значение в `notes.title` остаётся последним производным.

**AC5 — Гейты и границы.**
**Given** полный прогон,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** `contracts/`, спина, `transport.ts`, `src/protocol/`, `package.json`, `editor-web/`, `scripts/` — без
diff; новых зависимостей нет,
**And** переписанные ожидания названы с причиной: `titleWriter` теперь зовёт `resolveNoteTitle` вместо
`readNormalizedNoteTitle` напрямую (для `TEXT` результат тот же — это проверяется существующими тестами
`content/title/__tests__/titleWriter.test.ts` без правок ожиданий),
**And** `pages` не импортирует `shared/lib`: заголовок для экрана приходит из модели сущности.

## Файлы/пути

- `src/shared/lib/content/document/checklistTitle.ts` — **новый**: `deriveChecklistTitle({manualTitle,
  items})` — правило AC1 (ручной → первый непустой пункт → `null`), без Yjs-записи и без нормализации сверх
  существующей `normalizeNoteTitle`.
- `src/shared/lib/content/document/title.ts` — **правится**: `resolveNoteTitle(doc)` — единая точка «какой
  заголовок у этого документа»: `meta.noteType === 'CHECKLIST'` → `deriveChecklistTitle`, иначе
  `readNormalizedNoteTitle` (поведение `TEXT` не меняется).
- `src/shared/lib/content/title/titleWriter.ts` — **правится**: `:179` зовёт `resolveNoteTitle(doc)` вместо
  `readNormalizedNoteTitle(doc)`; дебаунс, карта `pending`, `commit`, `notifyTitleWrite`, `UPDATE_NOTE_TITLE_SQL`
  (`:43–45`) не меняются.
- `src/shared/lib/content/index.ts` — публичный API: `resolveNoteTitle`, `deriveChecklistTitle`.
- `src/entities/note/model/checklistEditorState.ts` — **правится**: заголовок для экрана берётся из того же
  правила (без второго чтения документа навыворот).
- Тесты: `src/shared/lib/content/document/__tests__/checklistTitle.test.ts` (новый),
  `src/shared/lib/content/title/__tests__/titleWriter.test.ts` (+случай `CHECKLIST`),
  `src/entities/note/model/__tests__/checklistEditorState.test.ts` (+заголовок).

**Где именно сегодняшнее поведение отсутствует (проверено по коду):**

- `src/shared/lib/content/title/titleWriter.ts:179` — `const title = readNormalizedNoteTitle(scheduled.doc);`
  — единственное место вычисления заголовка, и оно знает только `Y.Text('title')`.
- `src/shared/lib/content/document/title.ts:23–37` — `normalizeNoteTitle`, `readDocumentTitle`,
  `readNormalizedNoteTitle`; правила «первый непустой пункт» нет ни в одном файле.
- `src/shared/lib/content/checklist/read.ts` — читает `{id, text}`; для заголовка никто его не зовёт.
- `src/shared/config/content.ts:108` — `TITLE_DEBOUNCE_MS = 300`; второй константы нет.
- `src/entities/note/model/noteSession.ts:887` — `title: readNoteTitle(session.doc)` для экрана: у
  `CHECKLIST` корень `title` пуст, поэтому экран сегодня показывает пустой заголовок, хотя пункты есть.

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/shared/lib/content/document
npx vitest run src/shared/lib/content/title
npx vitest run src/entities/note
npx vitest run
npm run ci
```

Один писатель `notes.title` (AC2):

```text
Get-ChildItem -Recurse src -Include *.ts,*.tsx | Select-String -Pattern "UPDATE notes SET title"
Get-ChildItem -Recurse src -Include *.ts,*.tsx | Select-String -Pattern "title IS NOT"
Get-ChildItem -Recurse src\pages,src\widgets -Include *.ts,*.tsx | Select-String -Pattern "notes\.title|UPDATE notes"
```

Первые две — ровно по одному совпадению (в `titleWriter.ts`); третья — пустая.

Правило и отсутствие записи в документ (AC1, AC3):

```text
Get-ChildItem -Recurse src\shared\lib\content\document -Include *.ts | Select-String -Pattern "deriveChecklistTitle|resolveNoteTitle"
Select-String -Path src\shared\lib\content\document\checklistTitle.ts -Pattern "getText|transact|applyUpdate|insert\("
```

Вторая команда обязана быть пустой: правило заголовка в документ не пишет.

Одно окно дебаунса (AC2):

```text
Select-String -Path src\shared\lib\content\title\titleWriter.ts -Pattern "TITLE_DEBOUNCE_MS|debounceMs"
Get-ChildItem -Recurse src -Include *.ts,*.tsx | Select-String -Pattern "TITLE_DEBOUNCE_MS|setTimeout\(.*300"
```

Вторая — только `content.ts` (объявление), `titleWriter.ts` (использование) и существующие тесты; нового
`300`-таймера нет.

## Вне объёма

Ручной ввод заголовка для чек-листа на экране (правило читает уже существующий ручной заголовок, но второго
редактора заголовка в этой стори нет — заголовок `TEXT`-заметки редактируется существующим путём E4).
Перестановка и `checked` (S3), офлайн-доставка и conformance (S5), сквозной сценарий (S6). Вторая колонка
заголовка, серверная производная заголовка (AD-54: `title` в `Note` не добавляется), новые зависимости,
правки `contracts/`, спины, `transport.ts`, `src/protocol/`, `package.json`, миграции.

Долги, которые эта стори **не** закрывает и не прячет: R7/awareness, вариант B, Q2, долги E4 (цена проверки
предела), Q16-хвост, поиск/вложения/E2EE/web, приёмка на устройстве, Node 22.23.4 против 24.x спины.

## Ссылки на AD

- **AD-26** — заголовок — производная с одним писателем: пишет только контентный слой, отдельной
  транзакцией после дебаунса 300 мс, всегда пересчитывая из документа; запись идемпотентна и повторяется при
  каждой загрузке документа; экраны и sync-обработчики колонку не пишут.
- **AD-47** — заголовок существует только для скачанного контента; пока его нет, строка показывает
  детерминированный плейсхолдер, а не пустую строку. `NULL` после удаления всех непустых пунктов возвращает
  плейсхолдер, а не пустую строку.
- **AD-25** — одна транзакция записи заголовка; она не участвует в транзакции снапшота и не может откатить
  применённый контент.

## Задачи (чеклист)

- [x] `deriveChecklistTitle`: ручной (trim) → первый непустой пункт (trim) → `null`; без записи в документ.
- [x] `resolveNoteTitle(doc)`: единая точка для `TEXT` и `CHECKLIST`; старое поведение `TEXT` сохранено.
- [x] `titleWriter`: вызов `resolveNoteTitle`; дебаунс, карта, `UPDATE_NOTE_TITLE_SQL` не изменены.
- [x] Заголовок экрана из того же правила (`noteSession`, два места; `checklistEditorState` не менялся — см. отчёт).
- [x] Тесты: три случая AC1, порядок приоритетов, `NULL` → плейсхолдер, идемпотентность (`IS NOT`),
      «одна запись на окно», «корень `title` не изменился».
- [x] `Select-String`-стражи «единственное `UPDATE notes SET title`» и «правило не пишет в документ».
- [x] Гейты 0; `TITLE_DEBOUNCE_MS` не менялся; схема v7; границы без diff. Коммит `feat(E9-S4): …` делает
      разработчик стори.

## Отчёт по сборке

**Старт:** `git rev-parse HEAD` = `3daca7f8397cd5b7d566c476b7f2369318ca8deb`, дерево чистое
(`git status --porcelain` пуст). Baseline из шапки стори — `272052c0`; реализация начата с `3daca7f8`
(коммит E9-S3, гейт подтверждён оркестратором: 226 файлов / 3059 тестов).

### Что изменено

**Контентный слой (`src/shared/lib/content`):**

- `document/checklistTitle.ts` — **новый**: `deriveChecklistTitle({manualTitle, items})` — правило AC1
  одной чистой функцией: ручной текст после `trim` → первый непустой пункт после `trim` → `null`. Ни
  `Y.Doc`, ни `Y.Text`, ни записи: функция получает значения и не может ничего материализовать.
- `document/normalize.ts` — **новый листовой модуль**: `normalizeNoteTitle` переехал сюда без изменения
  тела, `document/title.ts` реэкспортирует его (публичный API и все существующие импорты те же).
  Причина — иначе `checklistTitle.ts` импортировал бы `title.ts`, и два модуля ссылались бы друг на
  друга (`src` сейчас не содержит ни одной пары модулей с взаимным импортом).
- `document/title.ts` — `resolveNoteTitle(doc): string | null | undefined` — единая точка «какой
  заголовок у этого документа»: для не-`CHECKLIST` прежний `readNormalizedNoteTitle` (поведение E1–E8
  не переписано), для `CHECKLIST` — ручной `title` **без материализации корня**
  (`doc.share.has(TITLE_ROOT) ? … : ''`) и, если его нет, `readChecklistItems` + правило. Любой отказ
  чтения (строковый `text`, неизвестное поле, дубликат `id`, корень не того типа) не выходит наружу, а
  даёт `undefined`: значение не выдумывается (AD-38, AD-43). Тип `ResolvedNoteTitle` документирует три
  исхода: текст / `null` («заголовка ещё нет») / `undefined` («прочитать нельзя»).
- `title/titleWriter.ts` — `commit()` зовёт `resolveNoteTitle`; `canRecalculateTitle(doc)` (AD-35, AC4)
  пропускает документ вне v1 и документ с неизвестной `schemaVersion` — заголовок не пересчитывается
  «как получится», в `notes.title` остаётся последнее производное. Дебаунс `TITLE_DEBOUNCE_MS = 300`,
  карта `pending`, `inflight`, `UPDATE_NOTE_TITLE_SQL` (`title IS NOT ?`), отдельная транзакция и
  `notifyTitleWrite` не менялись; второго писателя, второго окна и второй константы нет.
- `checklist/edit.ts` — в `commitLocalUpdate` передаётся `doc: input.doc` (**интеграционное место №1**):
  правка пункта планирует пересчёт существующим путём и с существующим окном. Своего `schedule` в
  двери нет; порядок «схема → generation → клон/валидация → предел → `applyUpdate` →
  `commitLocalUpdate`» и все отказы не тронуты.
- `index.ts`, `document/index.ts` — публичный API: `resolveNoteTitle`, `deriveChecklistTitle`,
  `ResolvedNoteTitle`, `DeriveChecklistTitleInput`, `ChecklistTitleItemText`.

**`entities/note`:**

- `model/noteSession.ts` — `:811` (`refreshDocument`) и `:1124` (финальный `publish` фазы `ready`)
  отдают `resolveNoteTitle(doc) ?? ''` вместо `readNoteTitle(doc)` (**интеграционное место №2**): у
  `CHECKLIST` корень `title` пуст, и без этого экран показывал пустой заголовок при непустых пунктах.
  Порт, гейты `closing`/`active`/`epoch`, очередь правок и дверь не менялись.
- `model/noteBody.ts` — только комментарий `readNoteTitle`: это по-прежнему сырое чтение
  `Y.Text('title')`, его поведение и тесты не менялись; экран больше им не пользуется.
- **Не менялись:** `checklistEditorState.ts`, `checklistMutations.ts`, `useChecklistEditor.ts`,
  `features/edit-checklist/*`, `pages/note-view/*`, `entities/occurrence/*`, `features/toggle-checklist-item/*`.

**Тесты:** новый `document/__tests__/checklistTitle.test.ts` (16 тестов), `titleWriter.test.ts` (25,
было 15: `CHECKLIST`-случаи, `NULL` после удаления пунктов, одно событие на окно, идемпотентность,
вне-схема/`schemaVersion`/посторонний корень не пересчитываются, документ без `meta` пишется),
`checklist/__tests__/edit.test.ts` (+4: планирование ровно одним вызовом с тем же документом,
появление заголовка после дебаунса, `NULL` после удаления всех непустых пунктов, пустая мутация не
планирует пересчёт), `noteSession.test.ts` (+1: заголовок экрана чек-листа из первого непустого пункта,
корень `title` не создан).

**Не тронуто (нулевой diff):** `contracts/`, спина, `src/shared/api/transport.ts`, `src/protocol/`,
`package.json`, `editor-web/`, `scripts/`, `steiger.config.ts`, схема/миграции (v7), `src/entities/occurrence`,
`src/features/toggle-checklist-item`.

### Переписанные ожидания и причины

Ни одно существующее ожидание не переписано — `titleWriter.test.ts` и `noteBody.test.ts` зелёные без
правок. Изменения в существующих тестах носят характер харнесса:

1. `checklist/__tests__/edit.test.ts` и `entities/note/model/__tests__/useChecklistEditor.test.ts` —
   файловые `beforeEach`/`afterEach` ставят/снимают **inert-писателя** заголовка. Причина: после
   интеграционного места №1 дверь планирует пересчёт у общего писателя, и живой таймер 300 мс после
   закрытия тестовой базы пытался бы писать в уже закрытую строку. Ожидания тестов не менялись.
2. `titleWriter.test.ts` — helper `seedNote(database, id, type = 'TEXT')` получил необязательный тип,
   чтобы `CHECKLIST`-случаи заводили строку проекции нужного типа. Существующие вызовы не изменились.

### Гейты и числа (стенд Windows, Node v22.23.4, yjs 13.6.33)

| Гейт | Код | Числа |
| --- | --- | --- |
| `npx tsc --noEmit` | 0 | — |
| `npx oxlint` | 0 | 0 warnings / 0 errors, 576 файлов |
| `npx steiger ./src` | 0 | «No problems found» |
| `npx vitest run src/shared/lib/content/document` | 0 | 5 файлов / 63 теста |
| `npx vitest run src/shared/lib/content/title` | 0 | 1 файл / 25 тестов |
| `npx vitest run src/shared/lib/content/checklist` | 0 | 4 файла / 65 тестов |
| `npx vitest run src/entities/note` | 0 | 21 файл / 273 теста |
| `npx vitest run` | 0 | **227 файлов / 3091 тест** (baseline 226 / 3059: +1 файл, +32 теста) |
| `npm run ci` | 0 | 227 файлов / 3091 тест |

Стражи «Проверки» стори (пути к спине исправлены — `ARCHITECTURE-SPINE.md` в корне нет, проверялась
`_bmad-output/planning-artifacts/architecture/architecture-notespaces-app-2026-11-11/ARCHITECTURE-SPINE.md`):

- `UPDATE notes SET title` — одно продуктовое совпадение (`title/titleWriter.ts:44`); второе —
  **существующая** фикстура `src/shared/lib/sync/__tests__/notesLifecycle.test.ts:420` (тест pull
  задаёт заголовок прямым SQL, файл не менялся);
- `title IS NOT` — продукт: `titleWriter.ts` (комментарий + `UPDATE_NOTE_TITLE_SQL`); остальные
  совпадения — существующие тесты/комментарии, не менявшиеся;
- `notes\.title|UPDATE notes` в `src\pages,src\widgets` — одно совпадение: **существующий** комментарий
  `src/pages/notes-list/ui/NotesListPage.tsx:371` («запись `notes.title` идёт отдельным соединением»),
  не запись; сделано до S4;
- `deriveChecklistTitle|resolveNoteTitle` по `document` — непусто; `checklistTitle.ts` на
  `getText|transact|applyUpdate|insert\(` — **пусто** (правило в документ не пишет);
- `TITLE_DEBOUNCE_MS|debounceMs` в `titleWriter.ts` — только существующие строки; второго `300`-таймера
  нет (`content.ts` — объявление, `titleWriter.ts` — использование, дальше существующие тесты);
- `git diff --stat`/`git status --porcelain` по `contracts`, спине, `transport.ts`, `src/protocol`,
  `package.json`, `editor-web`, `scripts` — **пусто**; `git diff` по схеме/миграциям — пусто (v7).

### Ответы на обязательные вопросы

- **(а) Сколько мест пишут `notes.title`.** Одно: `UPDATE notes.title` — только `UPDATE_NOTE_TITLE_SQL`
  в `src/shared/lib/content/title/titleWriter.ts`; статический тест
  `titleWriter.test.ts` («меняет notes.title только контентный слой: `SET title` есть в одном файле»,
  тесты исключены) держит это и сейчас. Экран, действия и список колонку не пишут (третья
  `Select-String`-команда находит только комментарий).
- **(б) Доказано ли, что правка пункта планирует пересчёт и что заголовок «первый непустой пункт»
  появляется после дебаунса.** Да, двумя тестами `checklist/__tests__/edit.test.ts`:
  «правка пункта планирует пересчёт заголовка: ровно один вызов с тем же документом» (записывающий
  `TitleWriter`: `schedule` вызван один раз, `noteId` и **тот же** `Y.Doc`) и «"первый непустой пункт"
  появляется в `notes.title` после окна дебаунса» (настоящий `createTitleWriter` + настоящая SQLite +
  fake timers: до окна в колонке `NULL`, после `TITLE_DEBOUNCE_MS` + `flush` — `"хлеб"`). Плюс «удаление
  всех непустых пунктов возвращает `NULL`» и «правка, не изменившая документ, не планирует пересчёт».
- **(в) Что происходит с заголовком при документе вне схемы.** Чтение (`resolveNoteTitle`) не бросает:
  отказ чтения пунктов/корни не того типа → `undefined`; писатель такой документ пропускает, поэтому в
  `notes.title` остаётся **последнее производное** значение, события подписки нет — ни строки, ни
  записи «как получится». Это проверено тестами стори: строковый `text`, неизвестное поле, дубликат
  `id`, посторонний корень, `schemaVersion = 2` (и `TEXT`, и `CHECKLIST`). Документ без `meta` —
  исторический путь `TEXT`: такие документы продукт не создаёт (bootstrap и `openNoteDocument` всегда
  пишут `meta`), и он не ослаблен, чтобы не переписать E1–E8.
- **(г) Изменилось ли поведение `TEXT`.** Правило и значение — нет: `readNormalizedNoteTitle` (`trim`
  → `NULL`), все существующие ожидания `titleWriter.test.ts`/`noteBody.test.ts` зелёные без правок.
  Два уточнения, названные честно: (1) экран теперь показывает **нормализованный** заголовок (`trim`),
  а не сырой — экран и список стали согласованы, ни одно ожидание не изменилось; (2) документ `TEXT`
  с неизвестной `schemaVersion` или вне v1 больше **не пересчитывает** колонку (AD-35/AC4). Второе —
  результат саморевью (находка №1): до правки гейт стоял только в `CHECKLIST`-ветке, а
  `receiveRemoteUpdate`/`restoreTitleFromSnapshot` планируют пересчёт для любого документа, то есть
  AD-35 обходился на достижимом пути.

### Отклонения, риски и открытые вопросы

1. **Интеграционное место №1 — `checklist/edit.ts`** (в списке файлов стори его нет): без передачи
   `doc` в `commitLocalUpdate` правка пункта не планировала бы пересчёт, и AC2/AC3 не выполнялись бы.
   Нового вызова `schedule` не появилось — используется существующий.
2. **Интеграционное место №2 — `noteSession.ts:811,1124`** (в списке файлов стори его нет): без него
   экран чек-листа показывал бы пустой заголовок при непустых пунктах, потому что корень `title` у
   `CHECKLIST` пуст. Оба места сведены к одной точке `resolveNoteTitle(doc) ?? ''`.
3. **`entities/note/model/checklistEditorState.ts` не менялся**, хотя был в списке файлов стори: в
   модели экрана нет и не должно быть заголовка (строки, пустота, доступность, отказы); заголовок
   приходит из снимка сессии (`view.title`). Добавление поля дало бы второй источник.
4. **Новый листовой `document/normalize.ts`** (не был в списке): `normalizeNoteTitle` переехал без
   изменения тела и реэкспортируется из `title.ts` — иначе `checklistTitle.ts` и `title.ts`
   импортировали бы друг друга. Публичный API не изменился, ни один импорт не правился.
5. **`canRecalculateTitle` в писателе** — AD-35/AC4 применяется к обоим типам документов, а не только к
   `CHECKLIST`; это единственное изменение поведения `TEXT` (см. (г)). Чтение схеме не подчинено, как
   и требует E4: экран показывает текст документа чужой версии, а колонку не пересчитывают.
6. **Два `Select-String`-стража стори непусты по существующим причинам** (фикстура
   `notesLifecycle.test.ts:420`, комментарий `NotesListPage.tsx:371`); файлы не менялись, записи
   колонки там нет. Продуктовый инвариант «один писатель» держит существующий статический тест.
7. **Стоимость:** `refreshDocument` теперь читает `items` на каждое изменение документа у `CHECKLIST`
   (было O(1) на заголовок). Функционально это то, что требует AD-26; цена не измерена — замеры `[E9]`
   в S6, запись в `deferred-work.md`.
8. **Заголовком становится полный текст первого пункта без предела длины** — новая поверхность
   (до S4 у `CHECKLIST` заголовка не было); «придуманный» предел запрещён AD-55/инвариантом 8, решение
   вынесено в `deferred-work.md`.
9. **`subscribeTitleWrites` уведомляет и о неизменном значении** (`IS NOT` не меняет строку, событие
   всё равно уходит) — поведение писателя E2-S5, не менявшееся в S4; третья клауза AC2 точна только в
   пределах одного окна (это и проверено). Запись в `deferred-work.md` с условием закрытия.
10. **Пути снапшота и входящего апдейта** для `CHECKLIST` не покрыты интеграционно (заголовок доказан
    на локальной правке через дверь); путь не был покрыт и до S4, сквозной сценарий — S6. Запись в
    `deferred-work.md`.
11. **Открытых вопросов к пользователю нет.** Всё оставшееся — четыре записи в `deferred-work.md` с
    условиями закрытия; противоречий спине и контракту не найдено.
12. **Вне объёма S4 не делалось:** переотправка хвоста, conformance-обвязка и read-only-тесты (S5),
    сквозной сценарий (S6), ручной редактор заголовка чек-листа, перестановка и авторитет `checked`
    (S3), вторая колонка/серверная производная (AD-54), создание `CHECKLIST`-заметки.

**Ревью:** шаг ревью выполнен саморевью (субагенты недоступны, глубина делегирования исчерпана):
слои blind-hunter / edge-case-hunter / verification-gap, 15 находок, вердикты и маршруты — в
`## Review Triage Log` спеки `spec-e9-s4-checklist-title-rule-and-single-writer.md`. Одна находка
(medium) исправлена в коде (гейт AD-35 в писателе), четыре приняты как долги, остальные отклонены с
обоснованием.

