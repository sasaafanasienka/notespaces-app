---
title: 'Корзина одна: TOMBSTONED всех папок, без резолва области'
type: 'refactor'
created: '2026-11-19'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: 'ca306743e171459bb91be7ec506823b6df838145'
context:
  - '{project-root}/_bmad-output/planning-artifacts/Architecture.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Корзина читается в разрезе области: `createWorkspaceNotesList(workspaceId, 'trash')` → `listByLifecycle(workspaceId, 'TOMBSTONED')` → `WHERE workspace_id = ? AND lifecycle = ?`. Из-за этого у каждой папки своя корзина, а сам экран не открывается, пока не резолвится личная область: `resolveNotesListScreen` проверяет `workspaceStatus` раньше `mode === 'trash'`, хотя данные локальные и сеть корзине не нужна.

**Approach:** Корзина читает `TOMBSTONED` всех папок одной выборкой без `workspace_id`; экран решает корзину до workspace-статусов, а контроллер корзины создаётся без `workspaceId`.

## Boundaries & Constraints

**Always:**
- Один порядок и один курсор на оба чтения: keyset `updated_at DESC, id DESC`, `limit + 1`, тот же `encodeCursor`. Новая функция не копирует SQL, а переиспользует константы репозитория.
- `PURGING`/`PURGED` не показываются (AD-46); `count` совпадает с числом строк корзины.
- Режим `list` не меняется: он по-прежнему читает одну область — до куска «папка — место».
- Строка корзины не подписывает папку: имён папок офлайн нет, это следующий кусок.

**Never:**
- Не менять схему БД и не добавлять миграций: корзина читается сканом по `lifecycle`.
- Не заводить второй контроллер или второй хук под корзину: режим остаётся параметром одного контроллера.
- Не оставлять проп без производителя: `NoteListRow.workspaceLabel` удаляется здесь и вернётся вместе со справочником папок.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|---|---|---|---|
| TRASH_GLOBAL | `TOMBSTONED` в двух папках | обе строки, порядок `updated_at DESC, id DESC` | — |
| TRASH_NO_WORKSPACE | `workspaceStatus` = `missing`/`error` | `trash-empty`/`trash-list` | `workspace-missing` не показывается |
| TRASH_EMPTY | нет `TOMBSTONED` | `notes-trash-empty`, повтора нет | — |
| TRASH_PAGE | 120 удалённых заметок | 50 и курсор, вторая страница без дублей | — |
| LIST_MODE | те же данные | список читает свою область, как раньше | — |

</frozen-after-approval>

## Code Map

- `src/shared/lib/storage/repositories/notesRepository.ts` — `listByLifecycle` (387–394), `SELECT_PAGE_SQL`/`COUNT_SQL` (48–54), курсор (255–280). Заменить `listByLifecycle` на `listTrash` и `countTrash`: те же константы минус `workspace_id`.
- `src/entities/note/model/notesListState.ts` — `createWorkspaceNotesList` (478–544): сигнатура → `createNotesList({ mode, workspaceId }, openDatabase)`; ветка trash зовёт `listTrash`/`countTrash`, ветка list — прежние `listByWorkspace`, `listDrafts`, `listPendingDeleteIds`.
- `src/entities/note/model/useNotesList.ts` — контроллер создаётся при `mode === 'trash'` **или** `workspaceId !== null` (74–77, 117–119).
- `src/entities/note/model/types.ts` — комментарий к `EMPTY_NOTES_LIST_STATE` (31–48): корзине `workspaceId` не нужен.
- `src/pages/notes-list/model/screenState.ts` — `resolveNotesListScreen` (189–223): ветки `mode === 'trash'` поднять выше проверок `workspaceStatus`.
- `src/pages/notes-list/ui/NotesListPage.tsx` — `useNotesList` (340–347) получает `workspaceId: null` в корзине; строка корзины (533–551) больше не передаёт `workspaceLabel`.
- `src/entities/note/ui/NoteListRow.tsx` — убрать проп `workspaceLabel` (81–90, 118–130, 231–240).
- Тесты: `src/entities/note/model/__tests__/notesListTrash.test.ts` (зовёт `createWorkspaceNotesList`), `src/pages/notes-list/model/__tests__/screenState.test.ts` (корзина при `missing`/`error`), `src/test/__tests__/notesListBoundary.test.ts` (testID).

## Tasks & Acceptance

**Execution:**
- [x] `src/shared/lib/storage/repositories/notesRepository.ts` — `listTrash`/`countTrash` вместо `listByLifecycle` — корзина читает все папки тем же keyset-порядком.
- [x] `src/entities/note/model/notesListState.ts` — `createNotesList(scope)` — один контроллер на оба режима без обязательного `workspaceId`.
- [x] `src/entities/note/model/useNotesList.ts` — корзина создаёт контроллер без `workspaceId` — корзина перестаёт зависеть от резолва области.
- [x] `src/pages/notes-list/model/screenState.ts` — trash-ветки до `workspaceStatus` — экран корзины больше не упирается в `workspace-missing`.
- [x] `src/pages/notes-list/ui/NotesListPage.tsx` и `src/entities/note/ui/NoteListRow.tsx` — корзина без области и без бейджа папки — UI не обещает то, чего ещё нет.
- [x] `src/entities/note/model/__tests__/notesListTrash.test.ts`, `src/pages/notes-list/model/__tests__/screenState.test.ts`, `src/test/__tests__/notesListBoundary.test.ts` — переписать под новый вход — тесты кодируют удалённое поведение.
- [x] Новый тест репозитория — глобальная выборка и пагинация через две папки — keyset не теряет и не дублирует строки.

**Acceptance Criteria:**
- Given `TOMBSTONED` в двух папках, when открыта корзина, then обе строки в порядке `updated_at DESC, id DESC`.
- Given `workspaceStatus` = `missing`/`error`, when открыт `/trash`, then показан `trash-list` или `notes-trash-empty`, а не `notes-list-workspace-missing`.
- Given 120 удалённых заметок, when список долитнут до конца, then вторая страница не даёт дублей и пропусков.
- Given режим `list`, when открыт список, then выборка та же, что до изменения (одна область).
- Given ветка `trash` в `notesListState` и `listTrash`, when ищем `workspaceId`, then в них его нет.

## Implementation Notes

- `notesRepository.ts`: общий приватный `readPage` (лимит, проверка курсора, `limit + 1`, тот же `encodeCursor`) обслуживает и `listByWorkspace`, и `listTrash`; SQL корзины — `SELECT … WHERE lifecycle = ?` без `workspace_id`. `count` с явным `lifecycle` оставлен как был: у него остаются потребители в тестах, а корзина считает `countTrash`.
- `notesListState.ts`: `createNotesList(scope, openDatabase)`; список без области бросает `Error('Notes list requires a workspace')` — это ошибка вызывающего, а не пустой список (хук такой контроллер не создаёт).
- `NotesListPage.tsx`: в корзине `useNotesList` и префетч получают `workspaceId: null`; `NoteListRow.workspaceLabel` удалён, `metaCaption` (срок purge) остался.
- `notesListBoundary.test.ts` изменений не потребовал: контрактные `testID` (`notes-trash-list`, `note-restore`, `notes-trash-empty`) и запрет `lifecycle === 'TOMBSTONED'` в странице остались, тест зелёный.

## Spec Change Log

## Review Triage Log

| Находка | Вердикт | Что установлено |
|---|---|---|
| Решение «корзина читается без области, список — нет» живёт условием в хуке: не проверяется тестом (рендерера нет), `{}`/`{mode:'list'}` компилируются, пустой id проходит, ошибка вызова выглядит как повторяемый отказ с английским текстом (blind 1–3, 13; edge 1–2; verification-gap) | medium | **patch**: правило вынесено в чистую `resolveNotesListScope` (`notesListState.ts`), хук зовёт её; `null` для списка без области, пустая/пробельная строка не читается, корзина нормализуется без области. Четыре новых теста. `requireWorkspaceId` остаётся защитой внутри загрузчика и с этого пути недостижим |
| `NotesTotalLoader` не знает режима — два источника истины с `loadPage` (blind 4) | false | `mode` замыкается при создании контроллера и неизменяем; `request.mode` приходит из того же состояния, разойтись им нечем |
| Курсоры взаимозаменяемы между выборками (blind 5) | false | Курсор живёт только в состоянии контроллера, контроллер создаётся на один скоуп; пути, который передал бы курсор списка в корзину, нет |
| Общая корзина показывает надгробия областей, которых у пользователя уже нет (blind 6) | low | **defer**: отзыв доступа вычищает строки, но «покинутая» область остаётся; что с ней делать — вопрос серверной политики, а не этого куска |
| Строка корзины потеряла происхождение, restore не называет папку (blind 7) | false | Интент куска прямо исключает бейдж («имён офлайн нет»); подпись папки — следующий кусок `spec-folders-directory.md`, и он уже спланирован |
| Нет статического стража «в строке корзины нет бейджа папки» (blind 8) | false | Следующий кусок вернёт бейдж с другой семантикой (имя папки), страж пришлось бы удалять в том же релизном поезде |
| Страж `epic8Boundaries` ослаб: `toContain('createNotesList')` — префикс `createNotesListController` (blind 9) | low | **patch**: needle стал `'createNotesList('` |
| Тай-брейк keyset не проверяется на границе страницы (blind 10) | false | `listTrash` переиспользует те же константы и общий `readPage`; в `notesRepository.test.ts` `makeNote` по умолчанию даёт одинаковый `updated_at`, то есть совпадение меток на стыке уже исполняется |
| Циклы долистывания могут зависнуть (blind 11) | low | Отклонено: зависание — это таймаут и красный прогон, а не тихо неверная страница; править нечего |
| Дубли фикстур и прогулки по страницам в трёх файлах (blind 12) | low | Отклонено: правка — вынос общего обходчика, это больше прямой коррекции, а вред только у разработчика |
| Пофайловая корзина всё ещё достижима через `listByWorkspace({lifecycle})` (blind 14) | false | Это существующее чтение с фильтром, которым пользуются `count` и тесты; UI-пути, собирающего корзину по папке, нет |
| `countTrash` — полный скан без индекса; в Design Notes про счётчик ни слова (blind 15) | low | **defer**: замер и, если понадобится, индекс — отдельная задача (см. `deferred-work.md`) |
| Решение «корзина на пользователя» не записано в Architecture, AD-46 его не описывает (blind 16) | low | **defer**: планировочный артефакт правится на ревью архитектуры, а не внутри куска кода |
| Ветка корзины в `resolveNotesListScreen` дублирует маппинг списка и любопытна к неизвестному статусу (blind 17) | low | Отклонено: `listStatus` — закрытое объединение, неизвестное значение до этой ветки не доходит; слияние помощников — больше прямой коррекции |
| В корзине показывался баннер отказа обновления проекции с повтором (edge 3) | low | **patch**: баннер в корзине не рисуется — корзина читается только из SQLite, а синхронизация в её шапке уже скрыта |
| `notesListBoundary` не переписан, хотя задача в спеке его называла (edge 4) | false | Файл проверяет только `testID`, а они не менялись; переписывать нечего |

## Design Notes

Почему скан без индекса: единственный индекс `notes` — `idx_notes_workspace_updated (workspace_id, updated_at DESC, id DESC)`, его ведущая колонка глобальному порядку не помогает и SQLite отсортирует страницу сам. В корзине лежат только `TOMBSTONED` — единицы строк, миграция ради индекса не оправдана.

Почему корзина не ждёт область: экран корзины локальный (E6-S8), сеть и резолв области к нему отношения не имеют — именно из-за этой связки корзина сегодня не открывается в `DEGRADED` с пустой проекцией.

## Verification

**Commands:**
- `npm run typecheck` — без ошибок.
- `npm run lint` — без предупреждений.
- `npm run steiger` — границы слоёв не нарушены.
- `npm run test` — все файлы зелёные.
- `rg -n "listByLifecycle" src` — пусто.
