---
story: E9-S4
epic: E9
title: "Заголовок чек-листа: одно правило, один писатель"
status: ready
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

- [ ] `deriveChecklistTitle`: ручной (trim) → первый непустой пункт (trim) → `null`; без записи в документ.
- [ ] `resolveNoteTitle(doc)`: единая точка для `TEXT` и `CHECKLIST`; старое поведение `TEXT` сохранено.
- [ ] `titleWriter`: вызов `resolveNoteTitle`; дебаунс, карта, `UPDATE_NOTE_TITLE_SQL` не изменены.
- [ ] `checklistEditorState`: заголовок экрана из того же правила.
- [ ] Тесты: три случая AC1, порядок приоритетов, `NULL` → плейсхолдер, идемпотентность (`IS NOT`),
      «одна запись на окно», «корень `title` не изменился».
- [ ] `Select-String`-стражи «единственное `UPDATE notes SET title`» и «правило не пишет в документ».
- [ ] Гейты 0; `TITLE_DEBOUNCE_MS` не менялся; схема v7; границы без diff. Коммит `feat(E9-S4): …` делает
      разработчик стори.

## Отчёт по сборке
