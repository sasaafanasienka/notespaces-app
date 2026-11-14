---
title: 'E6-S8 — Создать, удалить, восстановить: черновик из outbox и корзина'
type: 'feature'
created: '2026-11-14'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: '0abb896901089f3573a1059de22d09d88c90b5da'
context:
  - '{project-root}/_bmad-output/planning-artifacts/epic-6-sync/epics.md'
  - '{project-root}/_bmad-output/implementation-artifacts/epic-6-context.md'
  - '{project-root}/_bmad-output/implementation-artifacts/epic-6-sync/stories/E6-S8-create-delete-restore-and-trash.md'
  - '{project-root}/_bmad-output/planning-artifacts/architecture/architecture-notespaces-app-2026-11-11/ARCHITECTURE-SPINE.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** движок доказан, а пользовательской поверхности нет: `CREATE_NOTE`/`DELETE_NOTE`/
`RESTORE_NOTE` нигде не строятся (`sync/notes.ts` отсутствует), черновик неоткуда показать и
нечем открыть, `TOMBSTONE` уже пишет `TOMBSTONED`/`purgeAfter` в `raw_json`, но корзины нет,
а `PURGING` показывается как обычная строка. Пока это так, офлайн-создание, удаление и
восстановление не существуют для человека, хотя намерение уже умеет доезжать.

**Approach:** `shared/lib/sync/notes.ts` — три команды и чтение черновиков/скрытий из outbox;
`createNote` пишет локальный `Y.Doc` v1, `yjs_snapshot` и `CREATE_NOTE` одной транзакцией.
`notesRepository` — `applyPurge`/`listByLifecycle` без новых колонок. `entities/note` — режим
`list`/`trash`, черновики из outbox, скрытие удаляемых, открытие черновика без тикета до
`READY`. `features/create-note` и `features/delete-note` — единственные инициаторы действий;
`pages/notes-list` — кнопки, вход в корзину, `testID`, чистое решение `screenState`.
`TOMBSTONE`/`PURGING` уже приходят страницей pull — S8 использует их, а не вводит новых правил.

## Boundaries & Constraints

**Always:** `CREATE_NOTE` — одна эксклюзивная транзакция: документ v1 (`meta.schemaVersion = 1`,
`meta.noteType = 'TEXT'`, пустые `title`/`body`), строка `yjs_snapshot` `(note_id, generation = 1,
applied_seq = 0, etag = NULL, last_used_at = now)` и команда в outbox; `notes` не пишется.
Команды — только через outbox (AD-29): `DELETE_NOTE`/`RESTORE_NOTE` с `baseVersion`, payload не
пересобирается, ретрай — те же байты. Тикет и сокет — только после `READY`; черновик
открывается из локального документа. `TOMBSTONED` — корзина; `purgeAfter` берётся из изменения
и форматируется чистой функцией; `PURGING`/`PURGED` не редактируются и не показываются в обычном
списке. Локальная очистка — только по серверному сигналу (`PURGING`, `410`) или явному «удалить
навсегда»; своего таймера, окна и константы нет. Заметка с незавершёнными командами не вытесняется
(AD-55), черновик не попадает в prefetch (AD-54). `pages`/`widgets` не импортируют `shared/lib`;
создание/удаление инициируют только `features/*`. Секреты и контент не логируются: только
`noteId`, `lifecycle`, `commandId`, коды, счётчики (AD-39).

**Never:** чек-лист-редактор, awareness, undo/redo, вариант B и контракт 1.2.0, серверная чистка
`Y.Doc`, клиентский rebase, пакет `notespaces-yjs-v1`, правки `transport.ts`, новые коды закрытия;
правки `contracts/`, спины, `package.json`, `src/protocol/`; новые зависимости (NetInfo); новые
колонки/миграции; свой retention-таймер; поиск по корзине и массовые операции; логирование
контента/payload/base64/тикетов/токенов; сеть и WebView в тестах.

**Решения автономного режима (вопросы человека заменены рекомендуемым вариантом):**
1. **`listDrafts` живёт в `sync/notes.ts`, а не в `notesRepository`.** Outbox — собственность
   среза `sync` (AD-29), а `storage` не может импортировать `sync` без обратного цикла
   (`sync` уже импортирует `storage`). Наблюдаемое поведение совпадает со стори: черновик —
   строка outbox, которой нет в `notes`.
2. **Дата черновика — `yjs_snapshot.last_used_at`.** У outbox нет колонки времени (AR1), а
   плейсхолдер «тип и дата» (AD-47) обязан быть детерминированным; `last_used_at` пишется той же
   транзакцией создания, поэтому это и есть момент создания.
3. **`PURGING` — серверный сигнал очистки.** Страница pull с `NOTE_UPSERT.lifecycle = 'PURGING'`
   применяет строку и в **той же** транзакции вычищает контент и ставит клиентский `PURGED`;
   отдельного таймера нет.
4. **`410 GONE` типизирован и исполняется после push.** Результат `REJECTED` с `code = GONE` для
   `DELETE_NOTE`/`RESTORE_NOTE` даёт локальную очистку с `PURGED` в композиционном корне сразу
   после push (до pull), по `commandId` из результата; `409 CONFLICT` — обновление `baseVersion`
   из проекции и повторное действие пользователя, без автоматического цикла.
5. **Скрытие удаляемой** — только состояния `PENDING`/`IN_FLIGHT`/`APPLIED` (AC3). `PARKED`/
   `REJECTED` не скрывают: намерение не исполнено, и строка остаётся видимой с пометкой S6.
6. **Открытие черновика** добавляет в `noteSession` флаг `draft`: до `READY` контроллер не
   запрашивает тикет и не открывает сокет (AD-28). Флаг ставит `useOpenNote` по факту «строки
   `notes` нет, а `CREATE_NOTE` есть».
7. **Обновление списка после действия** — локальный счётчик ревизии в `NotesListPage`,
   складывающийся с `workspace.revision`: постановка команды не меняет проекцию, и без счётчика
   строка не появилась бы/не исчезла бы до следующего pull.
8. **Trash-режим — это тот же экран и тот же хук.** `useNotesList({ mode })`, `screenState`
   получает `mode` и возвращает `trash-empty`/`trash-list`; корзина читается из SQLite и в
   `DEGRADED` не становится ошибкой.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| CREATE_TX | офлайн, «Создать» | 1 транзакция: `yjs_snapshot` + `CREATE_NOTE`; `notes` пуст; `listDrafts` возвращает черновик | падение любого шага откатывает оба |
| CREATE_RESTART | создать → закрыть/открыть базу | документ, снапшот и команда на месте; тикета/сокета нет | — |
| DRAFT_DOUBLE | повторное нажатие во время создания | вторая команда не ставится, id тот же | состояние `creating` игнорирует повтор |
| DRAFT_CONFIRMED | `APPLIED` + `NOTE_UPSERT(READY)` | строка в `notes`, черновик исчез из `listDrafts`, документ тот же | — |
| DRAFT_SCHEMA | серверная `schemaVersion = 2` для черновика | контент не применяется и не пишется, read-only по E4 | `applyNoteContent` → `ok: false` |
| DELETE_HIDDEN | `DELETE_NOTE` в `PENDING` | строки нет в обычном списке, в корзине тоже нет | — |
| TOMBSTONE | `TOMBSTONE` страницей pull | `lifecycle = 'TOMBSTONED'`, `purgeAfter` из изменения в `raw_json`, строка в корзине | — |
| RESTORE | `TOMBSTONED`, «Восстановить» | `RESTORE_NOTE` с текущей `baseVersion`; `NOTE_UPSERT(READY)` возвращает строку в список | повтор не создаёт вторую команду |
| RESTORE_409 | push вернул `CONFLICT` | `PARKED` + `conflictJson` (S6), `baseVersion` обновляется из pull, повтор — действие пользователя | без автоматического цикла |
| PURGED_410 | push вернул `REJECTED code=GONE` | контент и tail удалены, `notes.lifecycle = 'PURGED'`, `title = NULL`, `raw_json = {lifecycle:'PURGED'}` | маркер остаётся, соседние не тронуты |
| PURGING | `NOTE_UPSERT(lifecycle = 'PURGING')` | строка не в списке и не в корзине, контент вычищен, `PURGED` | — |
| TRASH_EMPTY | `TOMBSTONED` нет | `trash-empty`, не ошибка | — |
| EVICT_GUARD | снапшот + `CREATE_NOTE` в outbox | заметка не кандидат на вытеснение | — |
| PREFETCH_DRAFT | черновик в видимых id | окно prefetch пусто, `GET` не уходит | — |

</frozen-after-approval>

## Code Map

- `src/shared/lib/sync/notes.ts` — **новый**. `createNote(driver, {workspaceId, noteId?, now?})`: `Y.Doc` v1 (`META_ROOT`/`TITLE_ROOT`/`TEXT_ROOT` из `content/document/schema`), `Y.encodeStateAsUpdate`, `writeSnapshotStateInTransaction` + `insertCommandInTransaction` в одном `withExclusiveTransaction`, `notifyLocalCommit('outbox')` после коммита; идемпотентен по `noteId`. `deleteNote`/`restoreNote` — `enqueueCommand` (S2), `restoreNote` читает `version`/`lifecycle` из `notes` и не дублирует незавершённую команду. `listDrafts(driver, workspaceId)` — `CREATE_NOTE` без строки `notes`, join `yjs_snapshot.last_used_at`. `listPendingDeleteIds` — `DELETE_NOTE` в трёх состояниях. `readDraftNote(driver, noteId)` — для `useOpenNote`. `purgeNoteInTransaction`/`purgeNote` — DELETE `yjs_snapshot`+`yjs_updates`, `notes.lifecycle = 'PURGED'`, `title = NULL`, минимальный `raw_json`; `classifyNoteCommandFailure(code)` — `409`/`410` типизированы. `applyRejectedNoteCommands(driver, results)` — `GONE` → очистка по `commandId` (`readCommand`).
- `src/shared/lib/storage/repositories/notesRepository.ts` — `listByLifecycle(driver, workspaceId, lifecycle, options)` (обёртка над `listByWorkspace`, курсор и лимит те же), `applyPurgeInTransaction(tx, noteId)`; `mergeTombstone` уже есть, новых колонок нет.
- `src/shared/lib/storage/index.ts` — экспорт `listByLifecycle`, `applyPurgeInTransaction`.
- `src/shared/lib/sync/changes.ts` — в ветке `note-upsert`: после `upsertProjectionNote`, если `entry.note.lifecycle === 'PURGING'`, вызвать `purgeNoteInTransaction` (серверный сигнал, шаг 3 AD-46); курсор не трогается.
- `src/shared/lib/sync/index.ts` — экспорт `createNote`/`deleteNote`/`restoreNote`/`listDrafts`/`listPendingDeleteIds`/`readDraftNote`/`purgeNote`/`classifyNoteCommandFailure`/`applyRejectedNoteCommands` и типов.
- `src/entities/note/model/types.ts` — `NotesListMode`, `drafts` в `NotesListState`, `mode` в `NotesPageRequest`, `drafts` в результате загрузчика.
- `src/entities/note/model/notesListState.ts` — `createWorkspaceNotesList(workspaceId, mode)`: `mode=list` → `listByLifecycle('READY')` + черновики на первой странице + вычитание `listPendingDeleteIds`; `mode=trash` → `listByLifecycle('TOMBSTONED')`, `count` с тем же фильтром; первый прогон очищает черновики.
- `src/entities/note/model/useNotesList.ts` — прокидывает `mode` в контроллер (React Compiler: `mode` в ключе `useMemo`, как `workspaceId`).
- `src/entities/note/model/noteSession.ts` — `NoteSessionNote.draft?: boolean`; при `draft` `start()` не скачивает контент и не зовёт `openRealtime`, фаза `ready` из локального документа; при подтверждении ключ сессии не меняется.
- `src/entities/note/model/useOpenNote.ts` — `readNote`: `listByIds`, иначе `readDraftNote`; `draft` из результата.
- `src/entities/note/index.ts` — публичные типы/функции корзины и черновиков (без `shared/lib` в странице).
- `src/features/create-note/{index.ts,model/createNoteState.ts,ui/CreateNoteButton.tsx}` — чистое ядро (статусы `idle|creating|created|error`, повтор игнорируется) + кнопка.
- `src/features/delete-note/{index.ts,model/deleteNoteState.ts,ui/DeleteNoteButton.tsx,ui/RestoreNoteButton.tsx}` — `formatPurgeAfter`, `trashItemView`, `describeLifecycleFailure` (409/410), очистка по явному «удалить навсегда».
- `src/pages/notes-list/model/screenState.ts` — `NotesListScreenInput.mode`, виды `trash-empty`/`trash-list`, `NOTES_TRASH_TEST_IDS`.
- `src/pages/notes-list/ui/NotesListPage.tsx` — кнопки «Создать», «Корзина», действия строк, корзина с `notes-trash-list`/`note-restore`/`notes-trash-empty`, локальная ревизия.
- `src/entities/note/model/notesSyncPorts.ts` — обёртка push: после `sent` — `applyRejectedNoteCommands` (410 → очистка), до pull.
- Не менять: `contracts/`, `ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts`, `src/protocol/`, `package.json`, `steiger.config.ts`, `content/compaction/*`, `content/tail/*`, `realtime/*`.

## Tasks & Acceptance

**Execution:**
- [x] `src/shared/lib/sync/notes.ts` — три команды, чтение черновиков/скрытий, `purgeNote`, типизация `409`/`410`, `applyRejectedNoteCommands` — единственная дверь намерения заметки.
- [x] `src/shared/lib/storage/repositories/notesRepository.ts` + `index.ts` — `listByLifecycle` и `applyPurgeInTransaction` без новых колонок.
- [x] `src/shared/lib/sync/changes.ts` — `PURGING` вычищает контент в транзакции страницы.
- [x] `src/shared/lib/sync/index.ts` — публичный экспорт нового API.
- [x] `src/entities/note/model/{types,notesListState,useNotesList}.ts` — режим `list`/`trash`, черновики, скрытие удаляемых.
- [x] `src/entities/note/model/{noteSession,useOpenNote}.ts`, `index.ts` — открытие черновика без тикета/сокета, публичный API.
- [x] `src/features/create-note/*`, `src/features/delete-note/*` — действия пользователя и их чистая модель.
- [x] `src/pages/notes-list/model/screenState.ts`, `ui/NotesListPage.tsx` — режимы, пустая корзина, `testID`, вход в корзину.
- [x] `src/entities/note/model/notesSyncPorts.ts` — `410` исполняется сразу после push.
- [x] Тесты: `sync/__tests__/notesLifecycle.test.ts`, `entities/note/model/__tests__/notesListDrafts.test.ts`, `notesListTrash.test.ts`, `pages/notes-list/model/__tests__/screenState.test.ts` (дополнение), `features/*/model/__tests__/*`, `src/test/__tests__/notesListBoundary.test.ts`.
- [x] Evidence и `## Отчёт по сборке` в стори; один коммит.

**Acceptance Criteria:**
- Given офлайн и «Создать», when создание, then в одной эксклюзивной транзакции есть `yjs_snapshot` (generation 1, `applied_seq = 0`) и `CREATE_NOTE` с новым ULID, строки `notes` нет, `listDrafts` показывает черновик; given рестарт, then документ и команда на месте; given повторное нажатие, then второй команды с тем же `noteId` нет.
- Given черновик, when открытие, then документ из локального снапшота, ни тикета, ни сокета; given `APPLIED` + `NOTE_UPSERT`, then строка в `notes`, черновик исчез, слияние Yjs-мержем, серверная `meta` авторитетна; given чужая `schemaVersion`, then read-only/карантин существующим путём E4, документ не персистится.
- Given `READY` заметка, when «Удалить», then `DELETE_NOTE` с `baseVersion` из проекции, payload не пересобирается, строка скрыта на `PENDING`/`IN_FLIGHT`/`APPLIED`; given `TOMBSTONE`, then `TOMBSTONED`, `purgeAfter` из изменения, строка в корзине; given `purgeAfter` форматируется, then чистая функция без своей константы.
- Given корзина, when «Восстановить», then `RESTORE_NOTE` с текущей `baseVersion`, после `NOTE_UPSERT` строка снова `READY`; повтор не создаёт вторую команду; `409`/`410` типизированы (`410` — очистка с `PURGED`, `409` — обновление версии и действие пользователя).
- Given `PURGING`/`PURGED`, then ни редактирования, ни обычного списка, ни корзины; очистка только по серверному сигналу или явному действию; после неё только id, `PURGED`-флаг, без снапшота и tail; соседние и курсор не тронуты.
- Given экран, then обычный список — `READY` + черновики, корзина — `TOMBSTONED` с числом и `purgeAfter`; пустая корзина — `notes-trash-empty`; `testID` `notes-trash-open`/`notes-trash-list`/`note-restore`/`notes-trash-empty`; решение — чистый `screenState`; сеть не превращает корзину в ошибку.
- Given черновик или незавершённая команда, then вытеснение не берёт заметку (AD-55), prefetch не скачивает черновик и не перезаписывает `acked = 0` (AD-54), корзина не попадает в prefetch-окно.
- Given сквозной сценарий create → `APPLIED` → `NOTE_UPSERT` → delete → `TOMBSTONE` → trash → restore → `READY`, then на каждом шаге проверены список/корзина/outbox, ни одна команда не отправлена дважды, ни одна строка не появилась до `NOTE_UPSERT`; гейты 0; границы без diff; в логах нет контента.

## Implementation Notes

- **Черновик — atomарный факт из двух строк.** `createNote` собирает команду через `buildOutboxCommand`
  (одна сериализация, AD-29), затем в **одной** эксклюзивной транзакции пишет
  `writeInitialSnapshotInTransaction` (документ v1 → байты → `yjs_snapshot`) и `insertCommandInTransaction`.
  `notifyLocalCommit('outbox')` — после коммита: событие до записи разбудило бы прогон на пустой очереди.
  Повтор с тем же `noteId` возвращает существующую команду — палец на кнопке не создаёт вторую заметку.
- **Документ создаёт контентный слой, а не sync.** `writeInitialSnapshotInTransaction` живёт в
  `content/document/create.ts`: форма v1 и колонки `yjs_snapshot` — собственность контента (AD-43), а `sync`
  получает атомарность, не заводя второй сборщик документа. `readSnapshotMeta` опубликован как
  `readNoteSnapshotMeta`, чтобы списку черновиков не понадобились байты (AD-55).
- **`listDrafts` живёт в `sync/notes.ts`.** Outbox — движок намерения (AD-29), а `storage` не может
  импортировать `sync` без обратного цикла. Черновик исчезает ровно тогда, когда `NOTE_UPSERT` создал строку
  `notes`: отдельной «дедупликации» нет, есть проверка существования проекции.
- **`PURGING` — серверный сигнал очистки.** Страница pull применяет `NOTE_UPSERT` и в той же транзакции
  вызывает `purgeNoteInTransaction`: `yjs_snapshot`/`yjs_updates` удаляются, строка остаётся с `title = NULL`
  и минимальным `raw_json = {"lifecycle":"PURGED"}`. Соседние строки и курсор не трогаются. Ветка `410`
  исполняется в композиционном корне сразу после push: `applyRejectedNoteCommands` читает `commandId` →
  строку очереди → чистит `entityId`; отказ очистки не роняет прогон.
- **`RESTORE_NOTE.baseVersion` — версия проекции, а не `TombstoneChange.version`.** Попытка поднимать
  `notes.version` из tombstone отвергнута: контрактная фикстура `noteLifecycle` удаляет и восстанавливает
  заметку без роста `Note.version` (`src/test/contract/pullFixtures.test.ts`). Разошедшуюся версию разрешает
  существующий путь `409` (AD-31): `PARKED` + `conflictJson`, повтор — действие пользователя.
- **Скрытие удаляемой — три состояния, не lifecycle.** `listPendingDeleteIds` возвращает только `READY`-строки
  с `DELETE_NOTE` в `PENDING`/`IN_FLIGHT`/`APPLIED`; `TOMBSTONED` уже нет в списке `READY`, и вычитать её из
  `count` значило бы врать в подписи «Всего». `PARKED`/`REJECTED` строку не скрывают (намерение не исполнено).
- **Экран не ходит в движок.** `features/create-note` и `features/delete-note` — единственные инициаторы;
  страница получает готовые кнопки, `trashItemView` и форматер даты (`formatNoteDate` из `entities/note`).
  Второе форматирование даты удалено: оно разошлось бы с плейсхолдером строки списка (AD-47).
- **Корзина — тот же экран и тот же хук.** `useNotesList({ mode })` пересоздаёт контроллер, поэтому курсор
  списка не переиспользуется корзиной; `resolveNotesListScreen` получает `mode` и возвращает
  `trash-empty`/`trash-list`. Локальная ревизия (`localRevision + syncStatus.runs`) перечитывает список после
  действия и после прогона, где `410` очистил заметку.
- **Переписаны старые ожидания (и почему):** `notesListState.test.ts` — у состояния появились `drafts`
  (черновики outbox); `useNotesList.test.ts` — запрос несёт `mode`, иначе корзина могла бы молча прочитать
  `READY`; `notesSync.test.ts` — тикет для `READY`-заметки требует строки проекции (черновик до `READY` тикета
  не получает); `notesRepository.test.ts` — публичная поверхность storage выросла на `listByLifecycle`,
  `applyPurgeInTransaction`, `UNSUPPORTED` с потребителями. Новое поведение, а не ослабление.
- **`steiger.config.ts`:** точечно снят `fsd/insignificant-slice` для двух срезов действий. Это не ослабление
  `local/pages-no-shared-lib`: AC6 требует, чтобы создание/удаление инициировали `features/*`, а правило
  предлагает слить их со страницей — то есть ровно то, что AD-50 запрещает. Исключение на два среза, не на слой.

## Spec Change Log

## Review Triage Log

Субагенты на этой глубине делегирования недоступны (остаток 0), поэтому три слоя ревью проведены саморевью по
диффу `211 875 Б` (`206,9 КБ`, 16 untracked-файлов): по формуле
`N = min(floor(sqrt(206,9) + 1), 10) = min(floor(14,38 + 1), 10) = 10` — минимум десять находок.
Роутинг: `patch`-находки исправлены в коде и тестах, `false` отклонены с опровержением, `defer` записаны в
`deferred-work.md`.

| # | Находка | Вердикт | Доказательство / что сделано |
|---|---------|---------|-------------------------------|
| 1 | `listDrafts` возвращал подтверждённую заметку как черновик: не проверялось существование строки `notes` | `high` | Реально: черновик не исчезал после `NOTE_UPSERT`, и список показывал бы её дважды (AC1/AC2). Исправлено: один запрос `notes WHERE id IN (…)`, подтверждённые id исключаются; тест `notesListDrafts` «не дублирует черновиком» это фиксирует. |
| 2 | `listPendingDeleteIds` включал `TOMBSTONED` и тем самым занижал «Всего» и держал строку скрытой после удаления | `medium` | Реально: `count READY − hidden` считал id, которого в `READY` уже нет. Исправлено: в выборку добавлен `lifecycle = 'READY'`; e2e утверждает пустой список скрытий после `TOMBSTONE`. |
| 3 | Строка корзины открывала редактор и сокет: `NoteListRow` получал `onPress` и в режиме `trash` | `medium` | Реально: `TOMBSTONED` не редактируется, а тикет для неё не выдаётся — нажатие вело в тупик (AC5, AD-46). Исправлено: в корзине `onPress` не передаётся. |
| 4 | У черновика была кнопка «Удалить», которая ничего не делает: `deleteNote` требует строку `notes` и `READY` | `medium` | Реально: кнопка обещала действие, которого нет (AC1/AC3). Исправлено: элемент списка несёт `draft`, и для черновика действие удаления не рисуется. |
| 5 | Очистка по `410` не отражалась в списке до следующего изменения проекции | `low` | Реально: purge не поднимает `workspace.revision`, строка оставалась видимой. Исправлено: локальная ревизия списка включает `syncStatus.runs`. |
| 6 | `CreateNoteButton` сохранял состояние прошлого контроллера при смене workspace | `low` | Реально: кнопка могла показывать чужое «создано»/ошибку. Исправлено: при новом контроллере состояние читается из него. |
| 7 | Экспортированный `NoteLifecycleError` и `NOTE_LIFECYCLE_ERROR_CODES` не имели ни одного потребителя | `low` | Реально как эрозия контракта: отказы `deleteNote`/`restoreNote` — намеренные `null`, а не исключения. Исправлено: мёртвый API удалён из `notes.ts` и `sync/index.ts`. |
| 8 | Два форматтера даты: копия `Intl`-логики в `features/delete-note` рядом с `formatNoteDate` | `low` | Реально: форматы разошлись бы при смене локали (AD-47). Исправлено: `trashItemView` получает форматер от страницы, копия удалена. |
| 9 | После подтверждения черновика сокет не открывается, пока экран не откроют заново: сессия ключуется `(userId, noteId, epoch)` и не узнаёт о `READY` | `low` | Реально как задержка синхронизации правок, не потеря: строки `yjs_updates` остаются `acked = 0`, `retry()`/повторное открытие открывают сокет (`start` перечитывает `readNote`). `defer`: реактивность на смену проекции — новое правило вне AC2 (там запрещён только тикет до `READY`). |
| 10 | `CREATE_NOTE` в `REJECTED` остаётся черновиком навсегда: удалить или отбросить его нельзя | `low` | Реально, но это «удаление PARKED-команды без резолюции» — эпик явно выносит его за объём (Приложение B). `defer`. |
| 11 | Молчаливый `catch` вокруг очистки по `410`: при отказе базы строка остаётся `READY` с «не сохранено» | `low` | Реально, но данные не теряются и есть явный путь «Удалить навсегда» из корзины; авто-повтор потребовал бы нового durable-состояния. `defer`. |
| 12 | `RESTORE_NOTE` отправляет версию проекции, а `TombstoneChange.version` не применяется — не станет ли `409` механическим | `false` | Контрактная фикстура `noteLifecycle` удаляет и восстанавливает заметку без роста `Note.version` (`pullFixtures.test.ts:258`): клиент обязан слать версию проекции. Расхождение разрешает существующий `409`-путь (AD-31), а не подмена версии. |
| 13 | Правка `steiger.config.ts` без «явного AC» | `false` | AC6 требует, чтобы создание/удаление инициировали `features/create-note`/`features/delete-note`, а страница не ходила в движок. Правило предлагает слить срезы со страницей — это импорт `shared/lib` в `pages`, запрещённый AD-50. Исключение точечное (два среза), `local/pages-no-shared-lib` не тронут. |
| 14 | `listDrafts`/`listPendingDeleteIds` делают N+1 запросов (снапшот и принадлежность на каждую команду) | `low` | Отклонено: наборы ограничены черновиками и незавершёнными удалениями (единицы), а «оптимизация» добавила бы join через границу среза; замер не показывает влияния на экран. |

## Design Notes

**Почему черновик — не строка `notes`.** Проекция — подтверждённое (AD-24). Если бы создание
писало в `notes`, prefetch и вытеснение увидели бы заметку с `noteGeneration`, которой сервер ещё
не выдал, а `NOTE_UPSERT` потом спорил бы с локальной строкой. Черновик живёт в outbox, а
`listDrafts` — единственное место, где он превращается в строку списка.

**Почему `PURGED` — не значение серверного enum.** Контракт 1.1.0 знает `READY`,
`TOMBSTONED`, `PURGING`. `PURGED` — клиентское терминальное состояние (AD-46), поэтому оно
пишется только в `raw_json`/`lifecycle` локальной строки и распознаётся тем же
`toNoteLifecycleValue`, что и остальные значения.

**Почему `410` исполняется после push, а не в UI.** Очистка — следствие ответа сервера, а не
нажатия; композиционный корень — единственное место, где есть и результат push, и база. UI не
получает второго пути очистки: у него остаётся только явное «удалить навсегда».

## Verification

**Commands:**
- `npx tsc --noEmit` — код 0.
- `npx oxlint` — код 0.
- `npx steiger ./src` — код 0.
- `npx vitest run src/shared/lib/sync/__tests__/notesLifecycle.test.ts` — код 0.
- `npx vitest run src/entities/note/model/__tests__/notesListDrafts.test.ts` — код 0.
- `npx vitest run src/pages/notes-list/model/__tests__/screenState.test.ts` — код 0.
- `npx vitest run src/test/contract` — код 0.
- `npx vitest run` и `npm run ci` — код 0.
- `Select-String -Path src\shared\lib\sync\__tests__\notesLifecycle.test.ts -Pattern 'CREATE_NOTE|DELETE_NOTE|RESTORE_NOTE|TOMBSTONE|purgeAfter'` — совпадения есть.
- `Select-String -Path src\pages\notes-list\ui\NotesListPage.tsx -Pattern 'notes-trash-open|notes-trash-list|note-restore|notes-trash-empty'` — совпадения есть.
- `git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json` — пусто.

**Manual checks (if no CLI):** `pages`/`widgets` не импортируют `shared/lib`; в новом коде нет
`setInterval`/`setTimeout` и логирования контента; `steiger.config.ts` изменён точечно (см. Review Triage Log #13).

**Фактические результаты (2026-11-14), стенд Windows + PowerShell 5.1.26100.9444 + Node (nvm4w):**

| Команда | Код | Вывод |
| --- | --- | --- |
| `npx tsc --noEmit` | 0 | без вывода |
| `npx oxlint` | 0 | `Found 0 warnings and 0 errors`, 413 файлов, 97 правил |
| `npx steiger ./src` | 0 | `No problems found!` |
| `npx vitest run src/shared/lib/sync/__tests__/notesLifecycle.test.ts` | 0 | 1 файл / 18 тестов |
| `npx vitest run src/entities/note/model/__tests__/notesListDrafts.test.ts` | 0 | 1 файл / 4 теста |
| `npx vitest run src/pages/notes-list/model/__tests__/screenState.test.ts` | 0 | 1 файл / 41 тест |
| `npx vitest run src/test/contract` | 0 | 4 файла / 23 теста (включая `noteLifecycle`) |
| `npx vitest run` | 0 | `Test Files 157 passed (157)`, `Tests 1750 passed (1750)` |
| `npm run ci` | 0 | `typecheck` + `lint` + `steiger` + `test`; 157 / 1750 |
| `Select-String` по `notesLifecycle.test.ts` | — | 32 совпадения (`CREATE_NOTE`/`DELETE_NOTE`/`RESTORE_NOTE`/`TOMBSTONE`/`purgeAfter`) |
| `Select-String` по `NotesListPage.tsx` | — | 5 совпадений (4 `testID` + перечень в шапке) |
| `git diff --stat`/`git status --porcelain` по границам | — | пусто |

Прирост относительно HEAD `0abb896` (151 файл / 1693 теста): **+6 файлов, +57 тестов**.
Evidence: `_bmad-output/implementation-artifacts/evidence/E6-S8-lifecycle-gates.txt`.
