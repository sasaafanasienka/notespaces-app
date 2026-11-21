---
title: 'Справочник папок: в корзине видно, из какой папки заметка'
type: 'feature'
created: '2026-11-19'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: 'b1238a3004a631a070a6c71a934560aa349a643d'
context:
  - '{project-root}/_bmad-output/planning-artifacts/Architecture.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Корзина стала общей, но в строке не видно, из какой папки заметка, — а «Восстановить» возвращает её именно в папку. Имён папок офлайн нет вовсе: `GET /workspaces` читается только экраном областей и живёт в памяти процесса; в SQLite нет ни таблицы, ни колонки (AD-25), поэтому имя пропадает после перезапуска и недоступно без сети.

**Approach:** Миграция v8 — локальный справочник `workspaces` (`id`, `name`, `kind`, `lifecycle`, `updated_at`). Пишут его проход проекции (он и так читает все страницы `GET /workspaces`) и успешное чтение списка областей; читает хук `entities/workspace`. Строка корзины подписывается именем своей папки; папки нет в справочнике — бейджа нет.

## Boundaries & Constraints

**Always:**
- Справочник — кеш имён, а не истина: повторная запись обновляет строку (`ON CONFLICT(id) DO UPDATE`), а не создаёт вторую.
- Таблица сессионная (AD-37): попадает в `SESSION_SCOPED_TABLES`, logout её вычищает.
- Неизвестная папка не получает выдуманного имени: бейджа нет, пустая строка не подставляется.
- Миграция только вперёд (AD-25): v8 создаёт таблицу и не трогает существующие.
- В справочнике нет участников, ролей и прав: только то, чем подписать строку (AD-11 не расширяется).

**Never:**
- Не читать `GET /workspaces` из экрана корзины (AD-36).
- Не денормализовать имя папки в `notes`: имя меняется независимо от заметок.
- Не считать справочник источником заголовка экрана папки: там имя приходит из маршрута.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|---|---|---|---|
| KNOWN_FOLDER | папка есть в справочнике | бейдж = имя папки | — |
| UNKNOWN_FOLDER | папки нет (холодный старт офлайн) | бейджа нет | пустая строка не рисуется |
| RENAME | папку переименовали и список областей прочитан | бейдж показывает новое имя | — |
| LOGOUT | wipe сессии | справочник пуст | — |
| UPGRADE_V7 | база v7 с заметками | v8 применяется, заметки и корзина на месте | — |

</frozen-after-approval>

## Code Map

- `src/shared/lib/storage/migrations/0008_workspaces.ts` (новый) и `migrations/index.ts` — миграция v8 по образцу `0005_access_revocations.ts`; `LATEST_SCHEMA_VERSION` становится 8.
- `src/shared/lib/session/wipe.ts` — `SESSION_SCOPED_TABLES` (41–50): добавить `'workspaces'`.
- `src/shared/lib/storage/repositories/workspacesRepository.ts` (новый) — `upsertMany`, `listAll`, `upsertOne` по образцу `notesRepository`.
- `src/shared/lib/sync/projection.ts` — `resolvePersonalWorkspace` (258–289) уже собирает все страницы; выделить сбор в `collectWorkspaces`, вернуть личный выбор и писать справочник перед `listNotes` (494–508).
- `src/entities/workspace/model/useWorkspaceDirectory.ts` (новый) — имена по `workspaceId` из SQLite, подписка как у остальных чтений; экспорт из `src/entities/workspace/index.ts`.
- `src/pages/workspaces/ui/WorkspacesPage.tsx` — на успешном чтении списка писать справочник: переименование подхватывается без сети.
- `src/entities/note/ui/NoteListRow.tsx` — вернуть проп `workspaceLabel` (в корзине у строки два бейджа: тип и папка).
- `src/pages/notes-list/ui/NotesListPage.tsx` — в режиме `trash` передавать имя папки из справочника.
- Тесты, фиксирующие схему и сессионные таблицы: `migrations/__tests__/migrations.test.ts`, `src/test/__tests__/epic10Boundaries.test.ts`, `membersBoundary.test.ts`, `invitationsBoundary.test.ts`, `invitationBoundary.test.ts`, `workspaceSwitchBoundary.test.ts` (если ещё существует), `src/test/epic8|epic9|epic10/endToEnd.test.ts`, `src/shared/lib/session/__tests__/wipe.test.ts`, `src/test/contract/workspaceLifecycleFixtures.test.ts`.
- Новые тесты: `src/shared/lib/storage/repositories/__tests__/workspacesRepository.test.ts`, `src/entities/workspace/model/__tests__/useWorkspaceDirectory.test.ts`, `src/pages/notes-list/model/__tests__/workspaceLabel.test.ts`, `src/pages/workspaces/model/__tests__/directoryRows.test.ts`, а также проверки справочника в `src/shared/lib/sync/__tests__/projection.test.ts`.

## Tasks & Acceptance

**Execution:**
- [x] `src/shared/lib/storage/migrations/0008_workspaces.ts`, `migrations/index.ts` — таблица справочника и версия 8 — имена переживают перезапуск.
- [x] `src/shared/lib/session/wipe.ts` — `workspaces` в `SESSION_SCOPED_TABLES` — справочник не наследуется следующим пользователем.
- [x] `src/shared/lib/storage/repositories/workspacesRepository.ts` — запись и чтение справочника — единственный способ доступа к таблице.
- [x] `src/shared/lib/sync/projection.ts` — `collectWorkspaces` + запись справочника перед выгрузкой заметок — имена появляются на первом же проходе.
- [x] `src/pages/workspaces/ui/WorkspacesPage.tsx` — запись справочника на успешном чтении — переименование видно без ожидания перезапуска.
- [x] `src/entities/workspace/model/useWorkspaceDirectory.ts` + `index.ts` — публичное чтение имён — страница не ходит в `shared/lib`.
- [x] `src/entities/note/ui/NoteListRow.tsx`, `src/pages/notes-list/ui/NotesListPage.tsx` — бейдж папки в строке корзины — восстановление перестаёт быть лотереей.
- [x] Тесты схемы и сессионных таблиц — обновить ожидания v7→v8 и состав `SESSION_SCOPED_TABLES` — стражи описывают новую схему.
- [x] Новые тесты: миграция v7→v8 с данными; «три папки в справочнике → имя в строке корзины»; неизвестная папка → бейджа нет — AC проверяются, а не декларируются.

**Acceptance Criteria:**
- Given `TOMBSTONED` из двух папок, when открыта корзина, then у каждой строки бейдж с именем своей папки.
- Given папки нет в справочнике, when строка отрисована, then бейджа папки нет и пустая строка не рисуется.
- Given logout, when проверяем базу, then таблица `workspaces` пуста вместе с остальными сессионными.
- Given база v7 с заметками, when приложение открывается, then миграция v8 применена, заметки и корзина на месте.
- Given папку переименовали, when экран областей прочитал список, then бейдж в корзине показывает новое имя.

## Implementation Notes

- Метку `updated_at` ставит вызывающий (проход проекции и экран областей), а не репозиторий: в репозиториях даты не разбираются и не форматируются (страж AC3 в `occurrencesRepository.test.ts`), поэтому `upsertMany(driver, rows)` принимает `updatedAt` полем входа, а `upsertOne(tx, row)` — тоже.
- `collectWorkspaces` сохраняет ранний выход по двум `PERSONAL/READY`: при `WORKSPACE_AMBIGUOUS` справочник не пишется вовсе — половина имён хуже, чем отсутствие записи.
- Запись справочника из прохода проекции идёт с проверкой `assertSameEpoch`/`assertCurrentPass` непосредственно перед `upsertWorkspaceDirectory`: между прошлой проверкой и записью стоит `openDatabase`, и logout в этом окне снова заполнил бы сессионную таблицу после wipe.
- Если личный workspace восстановлен из локальной проекции, первый включённый проход дособирает список областей и пишет справочник (флаг `directorySynced`, сбрасывается вместе с состоянием проекции), не перерезолвя личную область; отказ этого добора проход не роняет.
- `NotesListPage` монтирует справочник только в корзине (`enabled: initialMode === 'trash'`): обычный список бейджа папки не имеет и лишнего чтения на каждый рост версии проекции не платит; при `enabled: false` хук отдаёт `loading: false` («не спрашивали»).
- Один владелец подписи: `pages/notes-list/model/workspaceLabel.ts` (`resolveNoteRowLabel`) решает «trash + имя есть → имя, иначе `null`»; строка заметок рисует подпись как дали, а `formatWorkspaceLabel`/`resolveWorkspaceLabel` из среза заметок и сущности удалены.
- Что писать после чтения списка областей, решает чистая `pages/workspaces/model/directoryRows.ts`: `ready` → строки, `loading`/`error`/`unsupported`/`empty` → ничего.
- `note-row-workspace` — новый `testID` бейджа папки рядом с `note-row-type`.
- В репозитории одна публичная запись (`upsertMany`, одна транзакция, построчные `upsert`'ы); `upsertOne` — внутренняя деталь, в публичный API среза не выходит; справочник пишут только проход проекции и экран областей (pull — нет).
- Отказы чтения и записи справочника различаются текстами `COPY.errors.workspaceDirectoryRead` / `workspaceDirectoryWrite`; чтения защищены счётчиком поколения, чтобы позднее старое чтение не перезаписало свежее имя.
- `workspaces.id` объявлен `TEXT PRIMARY KEY NOT NULL`: в SQLite `PRIMARY KEY` сам по себе допускает `NULL`.
- Версия схемы выводится из `MIGRATIONS` (стала 8) и руками не задаётся; `0001–0007` не менялись.

## Spec Change Log

## Review Triage Log

| Находка | Вердикт | Что установлено |
|---|---|---|
| Правило подписи живёт в двух местах (`formatWorkspaceLabel` в срезе заметок и `resolveWorkspaceLabel` в срезе областей), а строка применяет его ещё раз к уже разрешённой подписи; ни один тест не проверяет решение «бейдж в корзине» (blind 1–2; verification-gap 2) | medium | **patch**: единственный владелец — `resolveNoteRowLabel` в `pages/notes-list/model/workspaceLabel.ts` с тестом «trash + имя → имя / trash без имени → null / list → null»; обе прежние функции удалены, `NoteListRow` рисует подпись как дали |
| Проекция пишет справочник без проверки поколения и прохода: logout между проверкой и записью снова заполнит сессионную таблицу после wipe (edge 1) | high | **patch**: `assertSameEpoch` + `assertCurrentPass` непосредственно перед записью |
| Если `workspaceId` восстановлен из локальной проекции (офлайн-старт), дальнейшие включённые проходы пропускают `collectWorkspaces`, и имена не доезжают до корзины до открытия экрана областей (edge 2; blind 5-я колонка) | medium | **patch**: флаг `directorySynced` (сбрасывается в `forgetProjection`), первый включённый проход дособирает список и пишет справочник, не перерезолвя личную область; отказ добора проход не роняет |
| Ни один тест не смотрит в таблицу после прохода: запись справочника в проходе проекции можно удалить, и всё останется зелёным (verification-gap 1) | medium | **patch**: в `projection.test.ts` два теста — справочник заполняется из `GET /workspaces` (id+name) и второй проход не плодит дубли; плюс добор имён после офлайн-восстановления |
| `refresh()` без счётчика поколения: два перекрывающихся чтения применяются в порядке завершения, старое имя перезаписывает свежее (blind 13; edge 4) | medium | **patch**: `generation` в контроллере, применяется только последнее чтение |
| `upsertWorkspaceDirectoryRow` не имеет ни одного вызова в продукте, а список публичного API утверждает, что функций «на будущее» нет; шапка репозитория говорит, что pull пишет справочник, — он не пишет (blind 4; verification-gap other) | medium | **patch**: функция удалена вместе со строкой в списке API, шапка исправлена |
| Гейт эффекта записи принимает только `phase === 'ready'`, комментарий обещает `ready`/`empty`; ни один тест не проверяет, какие фазы пишут (blind 6; verification-gap 3) | low | **patch**: чистая `workspaceDirectoryRows` в `pages/workspaces/model` + тест на `ready`/`loading`/`error`/`unsupported` |
| Отказ записи показывается текстом отказа чтения («Could not read folder names») (blind 7; edge 3) | low | **patch**: `COPY.errors.workspaceDirectoryWrite` |
| При `enabled: false` состояние `loading` остаётся `true` навсегда, хотя комментарий опции обещает «не спрашивали» (blind 9; edge 5) | low | **patch**: хук отдаёт `loading: enabled ? view.loading : false` |
| `id TEXT PRIMARY KEY` в SQLite допускает NULL, а тест миграций это закрепляет (`notnull: 0`) (blind 12) | low | **patch**: `id TEXT PRIMARY KEY NOT NULL`, ожидание обновлено |
| Цикл пачек в `upsertMany` ничего не делает: режет массив, но пишет по одной строке, поэтому обоснование про лимит параметров ложно (blind 10) | low | **patch**: цикл и обоснование убраны, одна транзакция и построчные upsert'ы |
| Изменяемые синглтоны `NO_NAMES`/`EMPTY_WORKSPACE_DIRECTORY_VIEW` экспортированы, `ReadonlyMap` — только на этапе типов (blind 14) | low | **patch**: экспорт убран |
| В `workspaces` колонки `kind`, `lifecycle`, `updated_at` пишутся, но ни одним решением не читаются (blind 11) | low | **defer**: решить до релиза v8 — использовать `lifecycle` для удалённых областей или убрать колонки |
| Справочник не умеет забывать область: покинутая папка сохраняет имя до logout (blind 5) | low | **defer**: нужен признак «области больше нет в авторитетном списке» на успешном чтении экрана областей |
| Перевод «строки → вход справочника» существует в двух местах с разной нормализацией `kind`, при комментарии «перевод один» (blind 3; verification-gap other) | low | **defer**: объединение требует, чтобы экран областей отдавал контрактные строки, — это правка чужого среза |
| `error`/`reload` у хука без потребителей: отказ чтения имён выглядит как «имени нет» (blind 8) | low | **defer**: либо показать причину в корзине, либо убрать поверхность |
| Бейджи `note-row-type` и `note-row-workspace` неразличимы, длинное имя не обрезается (blind 15) | low | **defer**: визуальное решение, проверяется глазами на устройстве |
| Комментарии четырёх стражей утверждали «состав сессионных таблиц прежний» после добавления таблицы (blind 16) | low | **patch**: текст приведён к v8; сами проверки не тронуты |
| Хардкод `toHaveLength(10)` миграций и дублирующиеся списки таблиц в восьми тестах; BOM снят с одного файла из 22 (blind 16) | low | Отклонено: правка — вынос общего источника списков, это больше прямой коррекции; BOM — косметика, файлы с ним и без него в репозитории уже смешаны |

## Design Notes

Почему таблица, а не память процесса: офлайн-старт — ровно тот случай, когда имя папки нужнее всего; кеш в памяти исчезает при перезапуске и ничего не даёт без сети.

Почему не колонка в `notes`: имя папки меняется независимо от заметок, и денормализация потребовала бы переписывать каждую строку при переименовании — плюс появился бы второй источник имени.

Почему справочник не истина: истина — сервер; локальная копия нужна только для подписи. Шапка экрана папки берёт имя из маршрута, а не отсюда, поэтому устаревшая строка не может переименовать экран.

## Verification

**Commands:**
- `npm run typecheck` — без ошибок.
- `npm run lint` — без предупреждений.
- `npm run steiger` — границы слоёв не нарушены.
- `npm run test` — все файлы зелёные, включая тесты миграций и wipe.
- `rg -n "LATEST_SCHEMA_VERSION" src/shared/lib/storage/migrations/index.ts` — версия 8.
