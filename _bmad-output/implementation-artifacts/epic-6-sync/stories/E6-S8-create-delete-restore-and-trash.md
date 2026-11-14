---
story: E6-S8
epic: E6
title: "Создать, удалить, восстановить: черновик из outbox и корзина"
status: ready
baseline_commit: f10f4dfae1504f88596620e01170b7c7ba185aa5
depends_on: [E6-S7]
ad: [AD-19, AD-24, AD-26, AD-28, AD-46, AD-50, AD-54, AD-55]
requirements: [FR8, FR9, FR10, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, AR10, AR12, AR13]
---

# E6-S8 — Создать, удалить, восстановить: черновик из outbox и корзина

## Цель

Показать пользователю то, что уже доказано движком: офлайн-создание заметки, удаление в корзину,
восстановление и retention. `CREATE_NOTE` сразу создаёт локальный `Y.Doc` с корнями схемы v1 и кладёт команду
в outbox (AD-28); строка **не** пишется в `notes`, пока сервер не подтвердит, — проекция остаётся
«подтверждённым», а черновик живёт в outbox (AD-24, AD-1). `DELETE_NOTE` с `baseVersion` уводит заметку в
корзину, когда придёт `TOMBSTONE`; `RESTORE_NOTE` возвращает её. `TOMBSTONED` показывает `purgeAfter`;
`PURGING`/`PURGED` не редактируются и не показываются в обычных списках; локальная очистка — только по
серверному сигналу или явному «удалить навсегда», своего таймера нет (AD-46).

Стори завершает эпик пользовательской поверхностью и сквозным сценарием; новых правил синхронизации она не
вводит.

## User story

Как пользователь, я хочу создать заметку в самолёте, увидеть её в списке сразу, а после посадки — удалить её в
корзину и передумать, не потеряв ни текст, ни возможность восстановления, — и я хочу видеть, до какого числа
корзина ещё держит удалённое, вместо того чтобы гадать.

## Acceptance Criteria

**AC1 — Офлайн-создание: документ и команда, но не проекция.**
**Given** офлайн и нажатие «Создать»,
**When** создание,
**Then** в одной эксклюзивной транзакции появляются: состояние локального `Y.Doc` схемы v1
(`meta.schemaVersion = 1`, `meta.noteType = 'TEXT'`, пустые `title` и `body`), закодированное в строку
`yjs_snapshot` `(note_id, generation = 1, applied_seq = 0, last_used_at = now)`, и команда `CREATE_NOTE` в
outbox с новым ULID, `workspaceId` активного workspace и
`note: { id, type: 'TEXT', contentSchemaVersion: 1 }`,
**And** в `notes` строки **нет**: проекция — подтверждённое, черновик — намерение (AD-24),
**And** список показывает черновик из outbox (`listDrafts`), с плейсхолдером типа и даты, без заголовка,
**And** после `am force-stop`/перезапуска черновик, документ и команда на месте: ни «команда без документа»,
ни «документ без команды» не возникают (одна транзакция),
**And** повторное нажатие не создаёт второй черновик с тем же id.

**AC2 — Черновик открывается и не просит тикет до `READY`.**
**Given** черновик,
**When** пользователь открывает его,
**Then** редактор открывается из локального документа (тот же путь контентного слоя, AD-27); тикет не
запрашивается и сокет не открывается, пока заметка не `READY` (AD-28),
**And** **Given** команда `APPLIED` и pull принёс `NOTE_UPSERT`,
**Then** строка появляется в `notes`, черновик исчезает из `listDrafts` (дедупликация по id), открытая
заметка продолжает работать с тем же локальным документом,
**And** серверный канонический документ сливается с локальным Yjs-мержем, а не заменяет его; после слияния
авторитетна серверная `meta`,
**And** **Given** серверная `schemaVersion` выше локальной или `noteType` не совпал, **Then** заметка переходит
в read-only/карантин по существующему пути E4, а не «исправляется» (AD-28, AD-43),
**And** локальные неотправленные апдейты черновика не перезаписываются prefetch (AD-54): заметка с
`acked = 0` синхронизируется через realtime/sync.

**AC3 — Удаление: команда, скрытие из списка, корзина по `TOMBSTONE`.**
**Given** заметка `READY` с `version = V`,
**When** пользователь удаляет,
**Then** ставится `DELETE_NOTE` с `baseVersion = V`; payload не пересобирается (AD-29),
**And** пока команда в `PENDING`/`IN_FLIGHT`/`APPLIED`, заметка не показывается в обычном списке (намерение
уже выражено), но ещё не считается корзиной,
**And** **Given** pull принёс `TOMBSTONE` для неё, **Then** `notes.lifecycle = 'TOMBSTONED'`, `deletedAt` и
`purgeAfter` слиты в `raw_json`, заметка появляется в корзине с `purgeAfter` из изменения (не вычисленным),
**And** `purgeAfter` форматируется чистой функцией; своего retention-окна и своей константы нет.

**AC4 — Восстановление.**
**Given** заметка в корзине (`TOMBSTONED`),
**When** пользователь восстанавливает,
**Then** ставится `RESTORE_NOTE` с текущей `baseVersion`,
**And** **Given** `APPLIED` и `NOTE_UPSERT` с `lifecycle = 'READY'`, **Then** заметка снова в обычном списке,
её контент и заголовок на месте,
**And** повторное восстановление уже восстановленной заметки не создаёт вторую команду и не ломает версию,
**And** `409`/`410` типизированы: `410` — локальная очистка с маркером `PURGED` (AC5), `409` — обновление
`baseVersion` из pull и повторное действие пользователя, без автоматического цикла.

**AC5 — `PURGING`/`PURGED`: не редактируется, не показывается, без таймера.**
**Given** `NOTE_UPSERT` с `lifecycle = 'PURGING'` или серверный purge-сигнал/`410`,
**When** он применяется,
**Then** заметка не редактируется и не показывается ни в обычном списке, ни в корзине (или показана как
«удаляется» без действий — выбор фиксируется моделью экрана),
**And** локальная очистка выполняется только по серверному сигналу или явному «удалить навсегда»; своего
таймера, порога и фоновой задачи нет,
**And** после очистки остаются только идентификатор и флаг: строка `notes` без заголовка, `raw_json` с
`lifecycle = 'PURGED'` (клиентское терминальное состояние, которого нет в серверном enum), ни `yjs_snapshot`,
ни `yjs_updates`; `PURGED` не редактируется и не восстанавливается,
**And** очистка одной заметки не трогает соседние и не меняет курсор.

**AC6 — Корзина: экран, состояния, разметка.**
**Given** экран списка,
**When** пользователь открывает корзину,
**Then** обычный список показывает только `READY` (существующий фильтр репозитория) и черновики из outbox;
корзина — только `TOMBSTONED`, с числом, `purgeAfter` и действием «Восстановить»,
**And** пустая корзина — состояние `notes-trash-empty`, а не ошибка; недоступная сеть не превращает корзину в
ошибку (данные из SQLite),
**And** разметка содержит `testID` `notes-trash-open`, `notes-trash-list`, `note-restore`, `notes-trash-empty`;
решение о состоянии принимает чистая функция `screenState`, а не JSX,
**And** статический страж проверяет разметку и отсутствие `shared/lib`/`heroui-native` вне разрешённых слоёв
(рендерера в стеке нет — отклонение E3H § 8.2 наследуется),
**And** создание и удаление инициируются только `features/create-note`/`features/delete-note`; страница не
ходит в движок.

**AC7 — Очередь и контент защищены, prefetch не подменяет черновик.**
**Given** черновик или заметка с незавершённой командой,
**When** считается бюджет и выбираются кандидаты на вытеснение,
**Then** заметка не вытесняется (AD-55, guard S2 видит реальный outbox),
**And** prefetch не скачивает контент для черновика, которого нет в `notes`, и не перезаписывает локальный
документ с `acked = 0` (AD-54),
**And** заметка в корзине не попадает в prefetch-окно обычного списка.

**AC8 — Сквозной сценарий и conformance.**
**Given** сценарий на настоящей SQLite, `FakeTransport` и фейковом сокете: офлайн-создание → `APPLIED` →
`NOTE_UPSERT` → удаление → `TOMBSTONE` → корзина с `purgeAfter` → восстановление → `READY`,
**When** он прогоняется,
**Then** на каждом шаге проверяется состояние списка/корзины и outbox; ни одна команда не отправлена дважды,
ни одна заметка не появилась в `notes` до `NOTE_UPSERT`,
**And** `npm run ci` — 0; `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run` — 0,
**And** фикстуры `noteLifecycle` исполняются в общем прогоне,
**And** `contracts/` (включая 1.1.0), `ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts`, `src/protocol/`,
`package.json` — без diff; новых зависимостей нет,
**And** в логах и evidence — `noteId`, `lifecycle`, `commandId`, коды; ни текста, ни payload, ни `purgeAfter`
как контента (AD-39).

## Файлы/пути

- `src/shared/lib/sync/notes.ts` — `createNote`, `deleteNote`, `restoreNote`: построение команд, проверка
  `baseVersion`, постановка в outbox; `createNote` пишет документ+снапшот+команду одной транзакцией.
- `src/shared/lib/storage/repositories/notesRepository.ts` — `applyPurge`/`applyTombstone` (без новых колонок),
  `listDrafts` (чтение черновиков из outbox), `listByLifecycle` (корзина через существующий `lifecycle`-фильтр).
- `src/features/create-note/*` — `index.ts`, `model/createNoteState.ts`, `ui/CreateNoteButton.tsx`.
- `src/features/delete-note/*` — `index.ts`, `model/deleteNoteState.ts`, `ui/DeleteNoteButton.tsx`,
  `ui/RestoreNoteButton.tsx`.
- `src/entities/note/model/useNotesList.ts` + `notesListState.ts` — режим `list`/`trash`, черновики, скрытие
  удаляемых.
- `src/entities/note/model/useOpenNote.ts` — открытие черновика из outbox+снапшота (без строки `notes`).
- `src/pages/notes-list/model/screenState.ts` — режимы, пустая корзина, «удаляется».
- `src/pages/notes-list/ui/NotesListPage.tsx` — вход в корзину, кнопки, `testID`.
- Тесты: `src/shared/lib/sync/__tests__/notesLifecycle.test.ts`,
  `src/entities/note/model/__tests__/notesListDrafts.test.ts`,
  `src/entities/note/model/__tests__/notesListTrash.test.ts`,
  `src/pages/notes-list/model/__tests__/screenState.test.ts`,
  `src/features/create-note/model/__tests__/createNoteState.test.ts`,
  `src/features/delete-note/model/__tests__/deleteNoteState.test.ts`,
  `src/test/__tests__/notesListBoundary.test.ts`.

**Где именно сегодняшнее поведение отсутствует (проверено по коду):**

- `src/shared/lib/storage/repositories/notesRepository.ts:38–52` — `listByWorkspace` и `count` умеют фильтр по
  `lifecycle` (по умолчанию `READY`), но корзины, черновиков и скрытия удаляемых нет.
- `src/entities/note/model/useOpenNote.ts:151–160` — `readNote` читает только `listByIds` из `notes`; черновик
  из outbox вернул бы «заметки нет».
- `src/pages/notes-list/ui/NotesListPage.tsx` — кнопок создания/удаления и корзины нет.
- `src/features/` — только `auth`; `create-note`/`delete-note` появляются впервые (AD-50: под первого
  потребителя).
- `src/shared/lib/sync/notes.ts` — отсутствует; команды `CREATE_NOTE`/`DELETE_NOTE`/`RESTORE_NOTE` нигде не
  строятся.

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/shared/lib/sync/__tests__/notesLifecycle.test.ts
npx vitest run src/entities/note/model/__tests__/notesListDrafts.test.ts
npx vitest run src/pages/notes-list/model/__tests__/screenState.test.ts
npx vitest run src/test/contract
npx vitest run
npm run ci
```

Сквозной сценарий и разметка:

```text
Select-String -Path src\shared\lib\sync\__tests__\notesLifecycle.test.ts -Pattern 'CREATE_NOTE|DELETE_NOTE|RESTORE_NOTE|TOMBSTONE|purgeAfter'
Select-String -Path src\pages\notes-list\ui\NotesListPage.tsx -Pattern 'notes-trash-open|notes-trash-list|note-restore|notes-trash-empty'
```

Диф границ:

```text
git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
```

## Вне объёма

Расписания и occurrence, участники, workspace-мутации. Checklist-редактор. Awareness. Серверная чистка
`Y.Doc`/rebase. Durable delete set и контракт 1.2.0. Свой retention-таймер и своя константа окна. Перенос
заметки между workspace. Поиск по корзине и массовые операции. Новые колонки/миграции. Новые зависимости.
Правки `contracts/`, spine, `transport.ts`, `package.json`. Логирование контента и payload.

## Ссылки на AD

- AD-28 — офлайн-создание начинается с локального документа и команды; контентная синхронизация и тикет — не
  раньше `READY`; после подтверждения документы сливаются, серверная `meta` авторитетна; чужая схема —
  read-only.
- AD-19 — инициализация заметки сервером; локальная инициализация не каноническая, слияние Yjs-мержем.
- AD-24 — проекция — подтверждённое, outbox — намерение; экран рисуется из БД без сети.
- AD-46 — `TOMBSTONED` — корзина, `RESTORE_NOTE`; `purgeAfter` показывается; `PURGING`/`PURGED` не
  редактируются; локальная очистка только по серверному сигналу или явному «удалить навсегда»; своего
  таймера нет.
- AD-26 — `notes.title` — производная контентного слоя; создание/удаление её не пишут.
- AD-54 — prefetch не перезаписывает заметку с локальными неотправленными апдейтами.
- AD-55 — заметка с незавершёнными командами не вытесняется.
- AD-50 — `features/create-note`/`features/delete-note` — действия пользователя; страница не импортирует
  движки.

## Задачи (чеклист)

- [ ] `createNote`: ULID, локальный `Y.Doc` v1, `yjs_snapshot`, `CREATE_NOTE` — одной транзакцией; `notes` не пишется.
- [ ] Список показывает черновик из outbox; `useOpenNote` открывает черновик; тикета до `READY` нет.
- [ ] `APPLIED` + `NOTE_UPSERT`: строка в `notes`, черновик исчезает, слияние документа, серверная `meta`
      авторитетна, чужая схема — read-only.
- [ ] `deleteNote`: `baseVersion`, скрытие из списка, корзина по `TOMBSTONE`, `purgeAfter` из изменения.
- [ ] `restoreNote`: текущая `baseVersion`, возврат в список, типизированные `409`/`410`.
- [ ] `PURGING`/`PURGED`: без редактирования и списков, очистка по сигналу/явному действию, только id+флаг.
- [ ] Корзина: режим, число, пустое состояние, `testID`, чистый `screenState`, статический страж.
- [ ] Черновик не вытесняется и не перезаписывается prefetch.
- [ ] Сквозной сценарий create → delete → trash → restore в тесте; фикстуры `noteLifecycle`; `npm run ci` = 0.
- [ ] Гейты 0; границы без diff. Коммит `feat(E6-S8): …` делает разработчик стори.

## Отчёт по сборке
