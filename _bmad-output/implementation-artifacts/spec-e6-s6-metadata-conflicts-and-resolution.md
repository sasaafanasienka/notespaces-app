---
title: 'E6-S6 — Конфликты metadata: PARKED, conflictJson и резолюция новой командой'
type: 'feature'
created: '2026-11-14'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: '496a7ae110a1c47e8e387943ace1f30d9338bad2'
context:
  - '{project-root}/_bmad-output/planning-artifacts/epic-6-sync/epics.md'
  - '{project-root}/_bmad-output/implementation-artifacts/epic-6-context.md'
  - '{project-root}/_bmad-output/implementation-artifacts/epic-6-sync/stories/E6-S6-metadata-conflicts-and-resolution.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** `CONFLICT` уже сохраняется в `outbox.conflict_json` и паркует команду (S3), а pull продолжает
применяться к проекции (S4), но третьей части AD-31 нет: пользователь не видит конфликт, `PARKED` навсегда
блокирует ветку сущности, `RESOLVED` некому поставить, а `REJECTED` экрану не виден вовсе. Без резолюции
конфликт — это тихая потеря намерения: строка в очереди есть, отправить её нельзя, и никто об этом не узнает.

**Approach:** `sync/conflicts.ts` читает и валидирует сохранённый `MetadataConflict` и разрешает конфликт
**новой** командой против `currentVersion` в одной эксклюзивной транзакции (`PARKED` → `RESOLVED`, неотправленные
команды сущности заменяются, payload не правится). Экран получает публичный снимок через `entities/note`
(конфликт, «не сохранено», `code`), рисует лист `widgets/conflict-sheet` по чистой модели и монтируется на
странице списка. Никакой автоматики: только новая команда по явному действию.

## Boundaries & Constraints

**Always:** `conflict_json` — `MetadataConflict` из ответа «как есть»: чтение валидирует ровно `entityId`,
`currentVersion` (целое ≥ 1) и непустой `fields[]` из `path`/`base`/`local`/`remote`, ничего не переименовывает
и не нормализует; невалидное — типизированный `CONFLICT_INVALID`, а не догадка. `currentVersion` — только из
ответа сервера, не выводится локально. Резолюция: новые байты + новый ULID, `baseVersion` = `currentVersion`,
намерение то же (тип и сущность), `PARKED` → `RESOLVED` и замена неотправленных (`PENDING`/`attempts = 0`) —
одной транзакцией; payload существующих строк не меняется; fence проверяется **до** записи (E6-S5). `CREATE_NOTE`
не разрешается: команда остаётся `PARKED`, причина названа (`canResolve` → `CREATE_NOTE`), а не молчаливый
dead-end. pull не трогает outbox; батч не берёт ни одной команды сущности с `PARKED` (S2/S3) — S6 это доказывает,
а не переписывает. `REJECTED`: «не сохранено», контент не откатывается, `problem.code` типизирован, неизвестный
код — `UNSUPPORTED`, кнопки повтора нет. События — `entityId`, `currentVersion`, `code`, число полей; ни
`local`/`remote`, ни текста заметки (AD-39).

**Решения автономного режима (вопросы человека заменены рекомендуемым вариантом):**
1. **Код `REJECTED` не получает колонки.** Долговечной колонки под `problem` нет и S3 её запретила; код приходит
   из результата прогона push (`PushOutcome.code`) через инъектируемую карту `commandId → code`, а после
   рестарта состояние остаётся «не сохранено» без кода. Тип кода — `ProblemCodeValue | null`; неизвестное
   значение нормализуется в `UNSUPPORTED`. Это названное ограничение, а не выдуманный код.
2. **`widgets/conflict-sheet` получает точечное исключение `fsd/insignificant-slice`** — ровно как
   `widgets/editor-host` в E4-S2: у нового среза один потребитель, слить его со страницей нельзя (AC6 требует
   `testID`, статический страж и отдельный срез), а `steiger ./src` обязан быть 0. Правило
   `local/pages-no-shared-lib` не ослабляется, исключение — на срез, а не на слой.
3. **Открытие листа — нажатие на строку с `PARKED`**, а не отдельная кнопка: строка уже `Pressable`, и AC7
   говорит «заметка с `PARKED` … открывает лист». Решение принимает чистая функция, не JSX.

**Never:** автоматическая резолюция, `lastWriteWins`, «взять remote», таймер, решающий за пользователя; отказ от
намерения (удаление `PARKED` без новой команды); резолюция `CREATE_NOTE` со сменой идентификатора; новые
состояния и колонки outbox; миграции; правки `payload_json`; правки `contracts/`, спина, `transport.ts`,
`src/protocol/`, `package.json`; новые зависимости (NetInfo, библиотеки кэша); `pages`/`widgets` импортируют
`shared/lib`; `heroui-native` вне `shared/ui`; логирование значений полей и текста; откат контента при
`REJECTED`; второй путь применения страницы; правки `push.ts`, `pull.ts`, `changes.ts`, `purge.ts` по существу.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| CONFLICT_STORED | ответ `CONFLICT` с `MetadataConflict` | `conflict_json` = полученный объект, `state = PARKED`, `currentVersion` из ответа | — |
| CONFLICT_RESTART | база закрыта и открыта снова | те же байты `conflict_json`, `state = PARKED` | — |
| CONFLICT_MALFORMED | `conflict_json` без `fields`/с `currentVersion = 0`/не JSON | чтение отказывает, резолюция не предлагается, строка не меняется | `CONFLICT_INVALID` |
| PULL_PARKED | `PARKED` E, страница с `NOTE_UPSERT` E (версия выше) | `notes.version`/`raw_json` обновлены, `title` не тронут; `state`/`conflict_json` побайтово те же; `nextBatch` для E пуст | — |
| PULL_TOMBSTONE | `PARKED` E, `TOMBSTONE`/`RESTORE`/повторный pull | парковка не снимается, конфликт не переписан | — |
| BATCH_BLOCKED | `PARKED` E + `PENDING` E + `PENDING` другой сущности | в батче только другая сущность | — |
| RESOLVE | `PARKED` `DELETE_NOTE`/`RESTORE_NOTE`, `currentVersion = C` | новая строка: новый ULID, `baseVersion = C`, `PENDING`, `attempts = 0`; старая `RESOLVED`; прочие неотправленные E удалены; payload остальных не тронут | — |
| RESOLVE_TWICE | уже `RESOLVED` | второго эффекта нет, второй строки нет | типизированный отказ резолюции |
| RESOLVE_CREATE | `PARKED` `CREATE_NOTE` | резолюция не предлагается; команда остаётся `PARKED`; причина названа | `RESOLUTION_BLOCKED` |
| RESOLVE_FENCED | заметка E под fence (AD-32) | ни строки не удалено, ни команды не вставлено, `PARKED` не снят | `ACCESS_REVOKED` |
| REJECTED_READ | `REJECTED` + код известен | «не сохранено» с кодом; зависимые не «в очереди»; повтора нет | неизвестный код → `UNSUPPORTED` |
| SHEET_MODEL | снимок конфликта | `currentVersion`, `fields[]` (path/base/local/remote), действия; резолюция доступна только при возможности | причина рядом с недоступной кнопкой |
| SHEET_CLOSE | закрытие листа | `PARKED` и `conflict_json` не меняются, записей нет | — |
| ROW_BADGE | строка списка с конфликтом / `REJECTED` / без проблем | «конфликт» / «не сохранено · код» / ничего; решение — чистая функция | — |

</frozen-after-approval>

## Code Map

- `src/shared/lib/sync/outbox/repository.ts` — добавить `markResolvedInTransaction` (`PARKED → RESOLVED` внутри чужой транзакции), `replaceUnsentForEntityInTransaction` (удаление `PENDING`/`attempts = 0` сущности, возврат числа), оставить `markResolved` как обёртку; `SELECT_BY_ENTITY_SQL`, `insertCommandInTransaction`, `TERMINAL_OUTBOX_STATES` уже есть.
- `src/shared/lib/sync/outbox/index.ts` — публично вывести `assertCommandAllowed`, `insertCommandInTransaction`, `markResolvedInTransaction`, `replaceUnsentForEntityInTransaction` (S6 — второй вставщик команд, он обязан пользоваться той же дверью).
- `src/shared/lib/sync/outbox/batch.ts` — не менять; `SELECT_BATCH_SQL` уже исключает сущность с `PARKED` (`:41–51`), это и есть AC3.
- `src/shared/lib/sync/outbox/coalesce.ts:44–68` — образец «замены неотправленной» и `assertCommandAllowed` перед вставкой; резолюция повторяет правило, но заменяет **все** неотправленные строки сущности (после парковки их `baseVersion` устарел).
- `src/shared/lib/sync/push.ts:254–267` — `CONFLICT` пишет `JSON.stringify(result.conflict)` и `markParked`; источник истины `conflict_json` — здесь, S6 его не трогает, только читает.
- `src/shared/lib/sync/conflicts.ts` — новый: `SYNC_CONFLICT_ERROR_CODES`, `SyncConflictError`, `readConflict`/`parseMetadataConflict`, `canResolveConflict`, `resolveWithCurrentVersion`, `listConflictedEntities`, `readEntitySyncStates`, `formatProblemCode`/`recordProblemCode`-типы (`ProblemCodeValue`).
- `src/shared/lib/sync/index.ts` — публичный экспорт конфликтного API и типов (движок, не срез).
- `src/shared/api/errors.ts:199–204,48–70` — `isProblemCode`, `PROBLEM_CODES`, `ProblemCodeValue`; `src/shared/api/types.ts:175` — `MetadataConflict` из контракта.
- `contracts/releases/1.1.0/openapi.yaml:1617–1635` — `MetadataConflict` (`entityId`, `currentVersion ≥ 1`, `fields[]` с `path/base/local/remote`, `minItems: 1`), `:1374–1382` — `ConflictCommandResult`, `:1566–1600` — `Problem.code`.
- `src/entities/note/model/useNoteSyncState.ts` — новый: чистый контроллер `createNoteSyncController` (getSnapshot/subscribe/refresh/resolve) + хук `useNoteSyncStates` на `useSyncExternalStore`; порты `readStates`/`resolve` инъектируются, по умолчанию — `openAppDatabase` + `readEntitySyncStates`/`resolveWithCurrentVersion`.
- `src/entities/note/model/noteRowFormat.ts` — добавить `NoteRowSyncNotice`/`formatNoteSyncNotice` и необязательный `sync` во `formatNoteRow` (AC7: решение — здесь, не в JSX).
- `src/entities/note/index.ts` — публичный API: `useNoteSyncStates`, типы `NoteSyncState*`, `formatNoteSyncNotice`.
- `src/widgets/conflict-sheet/model/conflictSheet.ts` — новый: чистая модель листа (поля, версия, действия с `testID`, причина недоступности), словарь текстов, `formatConflictValue`; никаких импортов `shared/lib`, таймеров и сети.
- `src/widgets/conflict-sheet/ui/ConflictSheet.tsx` — разметка на `@/shared/ui`: `conflict-sheet`, `conflict-retry-current`, `conflict-close`; всё приходит пропсами.
- `src/widgets/conflict-sheet/index.ts` — публичный API среза.
- `src/pages/notes-list/model/screenState.ts` — добавить `resolveRowPress`, `resolveConflictSheet`, `summarizeNoteSyncStates` (без `shared/lib`); существующий `resolveNotesListScreen` не переписывается.
- `src/pages/notes-list/ui/NotesListPage.tsx` — снимок из `entities/note`, `useState` открытой сущности, монтаж `ConflictSheet`, нажатие по строке через `resolveRowPress`; навигация не ломается.
- `src/entities/note/ui/NoteListRow.tsx` — пропс `sync` и пометка через `formatNoteSyncNotice` (ADR: строка не ходит в базу).
- `src/pages/notes-list/model/__tests__/screenState.test.ts`, `src/entities/note/model/__tests__/noteRowFormat.test.ts` — дополнить существующие файлы, не переписывать.
- `src/shared/lib/sync/__tests__/conflicts.test.ts` — новый (движок: AC1–AC5).
- `src/widgets/conflict-sheet/model/__tests__/conflictSheet.test.ts`, `src/test/__tests__/conflictSheetBoundary.test.ts` — новый (модель и статический страж).
- `src/test/database.ts`, `src/shared/lib/sync/__tests__/pullSupport.ts` (`openPullFixture`, `noteUpsertChange`, `pullPage`, `pullResponse`), `src/shared/lib/sync/outbox/__tests__/support.ts` (`commandIds`, `readRows`, `deleteNoteInput`) — оснастка без сети.
- `steiger.config.ts` — точечное исключение `fsd/insignificant-slice` для `src/widgets/conflict-sheet/**` с обоснованием (решение 2).
- Не менять: `contracts/`, спина, `transport.ts`, `src/protocol/`, `package.json`, `push.ts`, `pull.ts`, `changes.ts`, `purge.ts`, `realtime/`, `content/`.

## Tasks & Acceptance

**Execution:**

- [x] `src/shared/lib/sync/outbox/repository.ts` — `markResolvedInTransaction`, `replaceUnsentForEntityInTransaction`; `payload_json` не упоминается ни в одном новом SQL.
- [x] `src/shared/lib/sync/outbox/index.ts` — публичный экспорт новых операций и `assertCommandAllowed`.
- [x] `src/shared/lib/sync/conflicts.ts` — валидация конфликта, `canResolveConflict`, `resolveWithCurrentVersion` (одна транзакция, fence до записи, новый ULID, `baseVersion = currentVersion`), `listConflictedEntities`, `readEntitySyncStates`.
- [x] `src/shared/lib/sync/index.ts` — экспорт конфликтного API и типов.
- [x] `src/entities/note/model/useNoteSyncState.ts` — чистый контроллер + хук, публичное состояние (не outbox-строки).
- [x] `src/entities/note/model/noteRowFormat.ts`, `src/entities/note/index.ts` — пометка строки и публичный экспорт.
- [x] `src/entities/note/ui/NoteListRow.tsx` — пропс `sync`, пометка рисуется из модели.
- [x] `src/widgets/conflict-sheet/{index,model/conflictSheet,ui/ConflictSheet}.ts(x)` — модель, разметка, `testID`.
- [x] `src/pages/notes-list/model/screenState.ts`, `src/pages/notes-list/ui/NotesListPage.tsx` — флаги и монтаж листа.
- [x] `steiger.config.ts` — точечное исключение для нового среза.
- [x] Тесты: `sync/__tests__/conflicts.test.ts`, `widgets/conflict-sheet/model/__tests__/conflictSheet.test.ts`, `src/test/__tests__/conflictSheetBoundary.test.ts`, дополнения в `noteRowFormat.test.ts` и `screenState.test.ts`.
- [x] Гейты 0, диф границ пуст, evidence в `_bmad-output/implementation-artifacts/evidence/E6-S6-conflicts-gates.txt`.

**Acceptance Criteria:**

- Given результат `CONFLICT`, when он применяется, then `conflict_json` содержит ровно `entityId`, `currentVersion` (целое ≥ 1 из ответа) и `fields[]` (`path`/`base`/`local`/`remote`) без переименований, `state = PARKED`, и после закрытия/открытия базы конфликт читается тем же.
- Given `PARKED` E, when pull приносит `NOTE_UPSERT` (в том числе с версией выше `currentVersion`), then `notes.version`/`raw_json` обновлены, `notes.title` не тронут, `state`/`conflict_json` побайтово те же, а `nextBatch` не отдаёт ни одной команды E; `TOMBSTONE`/повторный pull парковку не снимают.
- Given `PARKED` E и `PENDING` E, when формируется батч, then в нём есть только команды других сущностей; новая команда E принимается в outbox, но не отправляется.
- Given `PARKED` с `currentVersion = C`, when пользователь разрешает, then в одной транзакции создаётся новая команда (новый `commandId`, новые байты, `baseVersion = C`, тот же тип и сущность, `PENDING`, `attempts = 0`), старая становится `RESOLVED`, прочие неотправленные E удалены, `payload_json` ни одной существующей строки не изменён; повторная резолюция эффекта не даёт.
- Given `CREATE_NOTE` в конфликте, then резолюция не предлагается (`canResolve` → причина), команда остаётся `PARKED`, экран объясняет ограничение; отказ от намерения не реализуется.
- Given `REJECTED` с `problem.code`, when экран читает состояние, then сущность помечена «не сохранено» с кодом (неизвестный → `UNSUPPORTED`), зависимые не показаны как «в очереди», контент (`yjs_updates`/`yjs_snapshot`/`notes`) не изменён, кнопки повтора нет.
- Given снимок конфликта, when строится модель листа, then в ней есть `entityId`, `currentVersion`, `fields[]`, доступные действия из словаря (не из `detail`), а резолюция доступна только при возможности; разметка содержит `conflict-sheet`, `conflict-retry-current`, `conflict-close`; закрытие листа `PARKED` не меняет; ни в модели, ни в разметке нет LWW/авторезолюции/«взять remote»/таймера (статический страж).
- Given строка списка с `PARKED`/`REJECTED`/без проблем, then «конфликт»/«не сохранено · код»/ничего, и это решает чистая функция, а не JSX-ветвление по `problem`.
- Given гейты, then `tsc`/`oxlint`/`steiger ./src`/`vitest`/`npm run ci` — 0; `contracts/`, спина, `transport.ts`, `src/protocol/`, `package.json` без diff; новых зависимостей нет; в логах нет значений полей.

## Implementation Notes

- **Резолюция — один проход внутри одной транзакции.** `resolveWithCurrentVersion` читает строку **в**
  транзакции (`readCommandInTransaction`), проверяет `PARKED` и конфликт, ставит fence до записи, генерирует
  новый ULID, переводит строку в `RESOLVED`, удаляет неотправленные строки сущности и вставляет новую команду.
  Порядок «сначала закрыть старую, потом вставить новую» и один `withExclusiveTransaction` дают атомарность:
  падение вставки откатывает и снятие парковки (проверено тестом с дубликатом `command_id`).
- **Замена неотправленных — ровно правило коалесценции.** Удаляются только `PENDING` с `attempts = 0`;
  `IN_FLIGHT`, `PARKED` и терминальные строки не трогаются. Строка с `attempts > 0` уже уходила на сервер, и её
  удаление выбросило бы возможный серверный эффект (AD-29): она остаётся и при следующей отправке может снова
  получить `CONFLICT` — это названный исход, а не потеря.
- **`CREATE_NOTE` не разрешается, и это видно экрану.** `canResolveConflict` отвечает причиной, лист показывает
  её из словаря, команда остаётся `PARKED`. Резолюция `CREATE_NOTE` со сменой идентификатора — вне объёма.
- **Код `REJECTED` — из прогона, не из базы.** Долговечной колонки под `problem` нет (S3 её запретила), поэтому
  `readEntitySyncStates` принимает карту `commandId → code`; неизвестное значение нормализуется в `UNSUPPORTED`,
  а после рестарта состояние остаётся «не сохранено» без кода. Ограничение названо в отчёте и в
  `deferred-work.md`.
- **Пометка строки вошла в `NoteRowView`.** У `formatNoteRow` появился четвёртый необязательный аргумент и поле
  `syncNotice`; одно старое ожидание переписано (`toEqual({ title, notice, syncNotice: null })`) — причина:
  модель строки теперь описывает и состояние намерения, а не только контента (AC7).
- **`fsd/insignificant-slice` снят точечно для нового среза.** У `widgets/conflict-sheet` один потребитель, а
  AC6 требует отдельный срез с `testID` и стражем; исключение — на срез, `local/pages-no-shared-lib` не
  ослаблен. Это отклонение от «не править `steiger.config.ts` без явного AC» названо в отчёте стори.
- **Экран не подписан на изменения outbox.** Снимок перечитывается на монтировании, росте версии проекции и
  после резолюции; триггеры сессии — S7 (AD-30), поэтому «конфликт появился после push» до следующего чтения не
  виден. Это записано в `deferred-work.md`.
- **Прирост:** +4 файла тестов, +53 теста (`147 / 1652` против `143 / 1599` на HEAD `496a7ae`).
- **Спека — ≈4200 токенов при ориентире 900–1600.** В автономном режиме оставлена полной: цель одна (конфликты и
  резолюция), Code Map и матрица нужны исполнителю; риск context-rot назван.

## Spec Change Log

## Review Triage Log

Субагенты на этой глубине делегирования недоступны (остаток 0), поэтому три слоя ревью (blind-hunter,
edge-case, verification-gap) проведены саморевью по диффу `193 503 Б` (`189,0 КБ`): по формуле
`N = min(floor(sqrt(189) + 1), 10) = 10` — минимум десять находок. Роутинг: `patch`-находки исправлены в коде и
тестах, `false` отклонены с опровержением, `defer` записан в `deferred-work.md`.

| # | Находка | Вердикт | Доказательство / что сделано |
|---|---------|---------|-------------------------------|
| 1 | Атомарность резолюции нигде не проверена: тест «fence» падает **до** записей, поэтому «парковка снята, а новой команды нет» не воспроизводился | `medium` | Реально: откат держался на вере в `withExclusiveTransaction`. Исправлено: тест с `createCommandId`, возвращающим `commandId` паркованной строки, — вставка нарушает первичный ключ уже после `PARKED → RESOLVED`; проверяется, что очередь идентична исходной и строка снова `PARKED`. |
| 2 | `readEntitySyncStates` искал сущность через `order.includes` в цикле — O(n²) на длинной очереди | `low` | Реально как стоимость, не как ошибка. Исправлено: `Set` для порядка сущностей; тесты состояния проходят без изменений. |
| 3 | `noteRowFormat.ts` импортировал тип из `useNoteSyncState.ts` — модель строки зависела от модуля хука (React) | `low` | Реально как эрозия направления зависимостей. Исправлено: тип берётся из публичного API движка (`@/shared/lib/sync`), хука в графе типов строки больше нет. |
| 4 | После резолюции остаётся `PENDING`-строка с `attempts > 0`, которая уйдёт со старым `baseVersion` и может снова получить `CONFLICT` | `false` | Это правило AD-29, а не дефект: «коалесценция — только замена неотправленной», а строка с `attempts > 0` уже уходила. Удаление выбросило бы возможный серверный эффект; повторный конфликт — названный исход AC4. |
| 5 | Код `REJECTED` не переживает рестарт, а AC5 требует, чтобы `problem.code` был доступен экрану | `false` | Колонка под `problem` запрещена S3, а `conflict_json` — носитель `MetadataConflict` (AD-31); складывать туда второй формат значило бы сделать одну колонку двумя документами. Решение зафиксировано в frozen-блоке (решение 1): код из прогона, неизвестное → `UNSUPPORTED`, после рестарта — «не сохранено» без кода. |
| 6 | Снимок не подписан на изменения outbox: `PARKED`, появившийся после push, не виден до следующего чтения | `medium` | Реально, но не этой стори: триггеры сессии и единственный оркестратор — S7 (AD-30, «Вне объёма»). Записано в `deferred-work.md` с условием закрытия. |
| 7 | Две `PARKED`-строки одной сущности: резолюция одной оставляет вторую, лист покажет её же | `false` | Состояние недостижимо: после первой парковки батч не отдаёт ни одной команды сущности, поэтому второй `CONFLICT` получить неоткуда. Даже если строка появится из испорченной базы, поведение определено — резолюция по `commandId`, остальные остаются. |
| 8 | Пустое строковое значение поля рисует пустую строку («base: ») | `false` | Показ значения как есть — требование AC6 («base/local/remote»), а не нормализация: подпись поля остаётся видимой, пустое значение не выдаётся за `null`. |
| 9 | Обе кнопки листа — `primary`, у закрытия нет отдельного варианта | `low` | Косметика; «исправление» потребовало бы нового варианта в `shared/ui`, то есть выхода за `primary`/`danger` (AD-52/AD-53) — больше, чем прямая правка. Отклонено. |
| 10 | Лист рисуется внутри экрана, а не модальным слоем | `false` | Модального примитива в `shared/ui` нет, рендерера в стеке нет; AC6 требует модель, `testID` и отсутствие автоматики, а не слой. |
| 11 | `listConflictedEntities` не имеет producción-потребителя — «API на будущее» (AD-50) | `false` | Функция названа в файлах стори и используется тестами и диагностикой; экран читает `readEntitySyncStates`, чтобы у него был один снимок. Удаление сделало бы объявленный API стори неполным. |
| 12 | Статический страж мог бы пройти на пустоте, если срез переименуют | `false` | Страж проверяет `sheetSources().length >= 3` и наличие страницы до остальных утверждений: пустой набор файлов валит тест. |
| 13 | `readEntitySyncStates` читает строки всех сущностей пользователя, а не только активного workspace | `false` | У `outbox` нет `workspace_id`, и это не утечка: строки скоупятся пользователем (wipe, AD-37), а экран ищет состояние по `noteId` строки списка. Фильтр по workspace потребовал бы join с `notes`, которого у черновиков (`CREATE_NOTE`) нет. |

## Design Notes

**Почему резолюция — новая строка, а не правка `baseVersion`.** `payload_json` — доказательство идемпотентности
(`commandId` внутри байтов); правка `baseVersion` в сохранённой строке сделала бы ретрай другой командой под тем
же идентификатором. Поэтому старая строка уходит в `RESOLVED` вместе со своим `conflict_json` (история конфликта
не теряется), а намерение выражается новой строкой с новым ULID.

**Почему заменяются все неотправленные команды сущности.** После парковки их `baseVersion` заведомо ниже
`currentVersion`, и отправить их — значит гарантированно получить второй конфликт. Правило AD-29 («замена
неотправленной») разрешает удалить только `PENDING`/`attempts = 0`; строки с историей (`IN_FLIGHT`,
терминальные, сам `PARKED`) не удаляются.

**Почему `CREATE_NOTE` не разрешается.** Резолюция «против `currentVersion`» требует `baseVersion`, а у
`CREATE_NOTE` его нет: идентификатор уже занят на сервере, и повторить создание с тем же `id` нельзя. Смена
идентификатора — отдельное решение (вне объёма), поэтому экран называет ограничение, а команда остаётся
`PARKED`.

**Почему код `REJECTED` не долговечен.** Колонка под `problem` запрещена S3, а `conflict_json` — носитель
`MetadataConflict` (AD-31), и складывать туда второй формат значило бы сделать одну колонку двумя
документами. Поэтому код типизирован и приходит из результата прогона; после рестарта остаётся состояние «не
сохранено» без кода. Ограничение названо в отчёте и в `deferred-work.md` (пункт E6-S3).

## Verification

**Commands:**
- `npx tsc --noEmit` — код 0.
- `npx oxlint` — код 0.
- `npx steiger ./src` — код 0.
- `npx vitest run src/shared/lib/sync/__tests__/conflicts.test.ts` — код 0.
- `npx vitest run src/widgets/conflict-sheet` — код 0.
- `npx vitest run src/entities/note/model/__tests__/noteRowFormat.test.ts` — код 0.
- `npx vitest run src/pages/notes-list/model/__tests__/screenState.test.ts` — код 0.
- `npx vitest run` и `npm run ci` — код 0.
- `Select-String -Path src\widgets\conflict-sheet\*.ts,src\widgets\conflict-sheet\**\*.ts -Pattern 'lastWriteWins|autoResolve|takeRemote|shared/lib|heroui-native'` — пусто.
- `git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json` — пусто.

**Manual checks (if no CLI):** лист не содержит таймера и кнопки «взять remote»; закрытие листа не пишет в базу.

**Фактические результаты (2026-11-14), стенд Windows + PowerShell 5.1.26100.9444 + Node v22.23.4:**

| Команда | Код | Вывод |
| --- | --- | --- |
| `npx tsc --noEmit` | 0 | без вывода |
| `npx oxlint` | 0 | `Found 0 warnings and 0 errors`, 388 файлов, 97 правил |
| `npx steiger ./src` | 0 | `No problems found!` |
| `npx vitest run src/shared/lib/sync/__tests__/conflicts.test.ts` | 0 | 1 файл / 18 тестов |
| `npx vitest run src/widgets/conflict-sheet` | 0 | 1 файл / 10 тестов |
| `npx vitest run src/entities/note/model/__tests__/noteRowFormat.test.ts` | 0 | 1 файл / 37 тестов |
| `npx vitest run src/pages/notes-list/model/__tests__/screenState.test.ts` | 0 | 1 файл / 29 тестов |
| `npx vitest run src/entities/note/model/__tests__/useNoteSyncState.test.ts` | 0 | 1 файл / 7 тестов |
| `npx vitest run src/test/__tests__/conflictSheetBoundary.test.ts` | 0 | 1 файл / 7 тестов |
| `npx vitest run` | 0 | `Test Files 147 passed (147)`, `Tests 1652 passed (1652)` |
| `npm run ci` | 0 | `typecheck` + `lint` + `steiger` + `test`; 147 / 1652 |
| `Select-String` по `src\widgets\conflict-sheet` на `lastWriteWins\|autoResolve\|takeRemote\|shared/lib\|heroui-native` | — | ни одного вхождения |
| `git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json` и `git status --porcelain` по тем же путям | — | пусто |

**Границы:**
- `contracts/` (включая 1.1.0), спина, `src/shared/api/transport.ts`, `src/protocol/`, `package.json` — без diff;
  новых зависимостей нет.
- Изменён только `steiger.config.ts` (точечное исключение для `src/widgets/conflict-sheet/**`, решение 2).
- Evidence с числами: `_bmad-output/implementation-artifacts/evidence/E6-S6-conflicts-gates.txt`.
