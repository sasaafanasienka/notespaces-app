---
status: final
stepsCompleted: [1, 2, 3, 4]
baseline_commit: 1b53b7824c724137cc35e771d8a0ec1c3ebc564b
epic: 7
epic_id: E7
inputDocuments:
  - "_bmad-output/planning-artifacts/PRD.md"                                                                          # R6, R8–R9, R10–R12, R13, R14; расписание в Epic 1 было вне объёма
  - "_bmad-output/planning-artifacts/epics.md"                                                                        # продуктовая нарезка: FR10–FR12 названы и не нарезаны; FR Coverage Map
  - "_bmad-output/planning-artifacts/architecture/architecture-notespaces-app-2026-11-11/ARCHITECTURE-SPINE.md"       # источник истины: AD-5, AD-14, AD-20, AD-21, AD-25, AD-26, AD-30, AD-31, AD-34 (+Q1), AD-35, AD-38, AD-40, AD-41, AD-43, AD-44, AD-46, AD-48, AD-49, AD-50, AD-54, AD-55
  - "contracts/releases/1.1.0/openapi.yaml"                                                                           # Schedules целиком: /notes/{noteId}/schedule, /notes/{noteId}/occurrences, /occurrences/{occurrenceId}; Note.schedule, CreateNoteRequest.schedule, Schedule, PutScheduleRequest, PutScheduleValue, Recurrence, Occurrence, PatchOccurrenceRequest, OccurrenceMutableFields; PUT_SCHEDULE/DELETE_SCHEDULE/PATCH_OCCURRENCE; SCHEDULE_UPSERT/OCCURRENCE_UPSERT; TOMBSTONE.entityType; Problem
  - "contracts/releases/1.1.0/openapi.d.ts"                                                                           # типы `components['schemas']` — единственный источник форм
  - "contracts/releases/1.1.0/sync-core.json"                                                                         # документ 524288 Б, апдейт 921600 Б — не меняются
  - "contracts/releases/1.1.0/checksums.sha256"                                                                       # пин релиза: контракт не редактируется
  - "contracts/fixtures.yaml"                                                                                         # секции recurrence (3 трассы), sync, noteLifecycle, yjsSchema
  - "_bmad-output/planning-artifacts/epic-6-sync/epics.md"                                                             # что закрыто E6 и что E6 сознательно оставил вне объёма (Приложение B)
  - "_bmad-output/implementation-artifacts/epic-6-sync/stories/E6-S4-pull-changes-page-and-cursor.md"                  # классификация kind'ов и одна транзакция страницы
  - "_bmad-output/implementation-artifacts/epic-6-sync/stories/E6-S8-create-delete-restore-and-trash.md"               # черновик из outbox, корзина, формат «намерение ≠ проекция»
  - "_bmad-output/implementation-artifacts/measurements.md"                                                           # § [Q1], § [E6], § E4 — формат чисел; числа не выдумываются
  - "_bmad-output/implementation-artifacts/deferred-work.md"                                                          # долги E6: код отказа, подписка на outbox, DV вне прогона, черновики; E3-S2/E3-S4/E3-S6 закрыты
  - "_bmad-output/implementation-artifacts/epic-6-sync/stories/E6-S1-session-epoch-principal-and-sockets.md"           # образец формата стори
  - "src/shared/lib/sync/changes.ts"                                                                                   # SCHEDULE_UPSERT/OCCURRENCE_UPSERT считаются, TOMBSTONE применяется только для entityType NOTE
  - "src/shared/lib/sync/pull.ts"                                                                                      # страница, курсор, watermark, generation
  - "src/shared/lib/sync/state.ts"                                                                                     # sync_state по user_id
  - "src/shared/lib/sync/session.ts"                                                                                   # порядок AD-30, один push/один pull
  - "src/shared/lib/sync/outbox/*"                                                                                     # enqueue/entity_id/coalesce/batch; команды расписаний отвергаются как Unsupported
  - "src/shared/lib/sync/conflicts.ts"                                                                                 # PARKED/conflictJson/резолюция — сейчас про заметку
  - "src/shared/lib/sync/push.ts"                                                                                      # батч ≤50, результаты 1:1, парковка ветки
  - "src/shared/lib/storage/migrations/0001…0005"                                                                      # v1…v5; следующие миграции только вперёд
  - "src/entities/note/model/*"                                                                                        # useNotesList, noteSession, notesListState, types, useNoteSyncState
  - "src/pages/notes-list/*"                                                                                           # список, корзина, экранные состояния
  - "app/"                                                                                                             # Expo Router: index, note/[noteId], _layout
note: >
  Эпик E7 нарезан по спине и контракту 1.1.0, без новых зависимостей и без правок `src/` в самой нарезке.
  Восемь стори: S1 — проекция (миграции v6/v7 и репозитории), S2 — pull начинает потреблять расписания и
  occurrence, S3 — команды расписания байтами (`PUT_SCHEDULE`/`DELETE_SCHEDULE`), S4 — `PATCH_OCCURRENCE`
  как отдельный агрегат и авторитет checklist overlay, S5 — экран расписания и конструктор повторения,
  S6 — календарь occurrence за диапазон и «сегодня» в таймзоне серии, S7 — пропуск/возврат occurrence и
  overlay чек-листа на экране, S8 — сквозной сценарий, раздел `[E7]` в `measurements.md` и отчёт эпика.
  Расхождение приоритетов: spine → контракт 1.1.0 → этот эпик. UX-контракта нет, UX-DR не выводятся:
  экраны описаны состояниями и `testID`, а не макетами. Baseline нарезки — `1b53b782`; рабочее дерево на
  входе было чистым. Меню скилла на каждом шаге взято как C (автономный режим задачи),
  `workflow.activation_steps_prepend/append` и `persistent_facts` пусты, `workflow.on_complete` пуст.
  `render_skill.py` вернул HALT про отсутствующий `workflow.md` — это устройство скилла: активация выполнена
  через `resolve_customization` + `resolve_config`, step-файлы пройдены по порядку.
---

# notespaces-app — Epic 7: расписания и occurrence

## Overview

Epic 1 закрыл офлайн-список, E2 — вход и проекцию, E3 — открытую заметку в реальном времени, E3H — приёмку
сессии, E4 — редактор, E5 — хвост с удалениями, E6 — намерение, сессию и доверие. После шести эпиков клиент
умеет **создавать, изменять и удалять заметку офлайн** и довозить это намерение до сервера одним байтовым
потоком. Расписаний при этом нет ни в одной форме: `schedules` и `occurrences` не существуют ни как таблицы,
ни как срез, ни как команда.

Сегодняшнее состояние проверено по коду, а не по описанию:

- `src/shared/lib/sync/changes.ts:276–278` — `SCHEDULE_UPSERT` и `OCCURRENCE_UPSERT` попадают в
  `kind: 'classified'`, то есть **считаются и выбрасываются**; `TOMBSTONE` с `entityType !== 'NOTE'`
  (`:229–234`) тоже `classified`. Это осознанное решение E6-S4 («пустых таблиц на будущее не создаём»).
- `src/shared/lib/sync/outbox/types.ts:87–106` — `SUPPORTED_OUTBOX_TYPES` знает ровно `CREATE_NOTE`,
  `DELETE_NOTE`, `RESTORE_NOTE`; `deriveEntityId` (`:220–232`) на любом другом типе бросает
  `OUTBOX_UNSUPPORTED_COMMAND`. Команд расписаний и occurrence в очереди не бывает.
- `src/shared/lib/sync/conflicts.ts:224–262` — парковка и резолюция знают только `DELETE_NOTE`/`RESTORE_NOTE`;
  `PATCH_OCCURRENCE` в `commandFor` не существует.
- `src/shared/lib/storage/migrations/index.ts` — `LATEST_SCHEMA_VERSION = 5`; `schedules`/`occurrences` нет.
- `src/shared/lib/sync/purge.ts:36–40` — `MEMBERSHIP`, `SCHEDULE`, `OCCURRENCE` «не имеют локальных таблиц
  и не имитируются»; после E7 это утверждение перестаёт быть правдой и обязано измениться вместе с кодом.
- `src/entities`, `src/features` — срезов `schedule`/`occurrence` нет; `src/shared/ui` знает `Box`, `Button`,
  `Input`, `Screen`, `Skeleton`, `Text`.
- `Intl.DateTimeFormat(..., { timeZone })` уже используется в `src/entities/note/model/noteRowFormat.ts`
  с `try/catch` и детерминированным fallback — образец для «сегодня», но **не** для пересчёта даты.

Из этого следуют три вещи, которые эпик обязан сделать одновременно и не по частям.

1. **Даты считает сервер, не клиент (AD-14, AD-40).** Occurrence материализует сервер; клиент никогда не
   вычисляет ни дату повторения, ни `occurrence.id` (`occ:v1:<ULID>:<generation>:<YYYY-MM-DD>`). Единственные
   источники client-side — `GET /notes/{noteId}/occurrences?from&to`, `SCHEDULE_UPSERT`/`OCCURRENCE_UPSERT`
   из pull и `PATCH_OCCURRENCE`. Никакой rrule-библиотеки: даже «сегодня» считается **одним** вызовом
   `Intl.DateTimeFormat(..., { timeZone })` в таймзоне серии, а если рантайм не умеет `timeZone` — деградация
   «нет подсветки сегодня», а не пересчёт даты в таймзоне устройства.
2. **Намерение отличается от проекции (AD-24, AD-21).** Расписание правится командой в outbox; строка
   `schedules` пишется **только** из подтверждения сервера (`SCHEDULE_UPSERT` или `Note.schedule` из
   `NOTE_UPSERT`). Оптимистичной записи в `schedules` нет — иначе проекция перестанет быть «подтверждённым»
   ровно так же, как это было запрещено для черновика заметки в E6-S8.
3. **Две разные ветки блокировки (AD-21, AD-31, AD-49).** `PUT_SCHEDULE`/`DELETE_SCHEDULE` несут
   `noteBaseVersion` = `Note.version` и паркуются по **заметке**; `PATCH_OCCURRENCE` несёт
   `baseVersion` = `Occurrence.version` и паркуется по **occurrence**. Смешать их в одну «ветку сущности»
   значит либо парковать occurrence из-за конфликта заметки, либо отправлять новую команду расписания с
   устаревшей `noteBaseVersion` после того, как предыдущая применилась.

**Почему 8 стори.** Каждая стори закрывает один тип доказательства и оставляет репозиторий зелёным:

| Стори | Что доказывает |
| --- | --- |
| S1 | схема v6/v7 существует ровно в форме контракта; `localDate` не пересчитывается; wipe и purge знают новые таблицы |
| S2 | pull **потребляет** расписания и occurrence одной транзакцией с курсором; guard по версии; `Note.schedule` не расходится с `schedules` |
| S3 | команда расписания — неизменяемые байты с `noteBaseVersion` и `baseSchedule`; ветка заметки не смешивается с веткой occurrence |
| S4 | `PATCH_OCCURRENCE` живёт в ветке occurrence; `CONFLICT` паркует именно её; checklist overlay авторитетен |
| S5 | пользователь задаёт одноразовое и повторяющееся расписание офлайн; конструктор валидирует контракт, а не считает даты |
| S6 | календарь показывает occurrence за диапазон по `localDate`, «сегодня» — в таймзоне серии, с честной деградацией |
| S7 | пропуск/возврат occurrence и overlay чек-листа видны и работают без редактора checklist |
| S8 | сквозной сценарий, раздел `[E7]` в `measurements.md` и отчёт эпика |

Разделять иначе — значит либо оставить «полу-расписание» (таблица без потребления, потребление без команд),
которое доделывает следующая стори, либо смешать в одной стори три независимых доказательства (схема, обмен,
UI) и потерять проверяемость.

Источник объёма — спина (AD-14, AD-20, AD-21, AD-25, AD-30, AD-31, AD-40, AD-49, AD-50), контракт 1.1.0 и
`deferred-work.md`. Источник чисел — контракт, спина и `measurements.md` (§ `[Q1]`, § `[E6]`, § `E4`).
Архитектура и контракт **не меняются**.

## Requirements Inventory

### Functional Requirements

FR1 (AD-25, AD-21, AD-40) — **Проекция расписаний и occurrence.** Миграции v6 `schedules` (`id`, `note_id`,
`generation`, `start_date`, `timezone`, `recurrence`) и v7 `occurrences` (`id`, `note_id`, `schedule_id`,
`note_type`, `schedule_kind`, `local_date`, `status`, `checklist_state`, `version`) — только вперёд, без
`down`; `occurrence.id` — серверная строка `occ:v1:…`, клиент её не синтезирует и не переписывает
(AD-14); `local_date` хранится строкой `YYYY-MM-DD` и не пересчитывается (AD-40); `recurrence` хранится
объектом `Recurrence` контракта (или `NULL`), а не правилом «в свободной форме»; wipe сессии и purge
workspace чистят обе таблицы. → S1, S2.

FR2 (AD-7, AD-25, AD-30, AD-38) — **Pull потребляет.** `SCHEDULE_UPSERT`, `OCCURRENCE_UPSERT` и `TOMBSTONE`
с `entityType: SCHEDULE|OCCURRENCE` применяются в той же эксклюзивной транзакции, что `nextCursor`,
`watermark` и `authorization_generation`; изменения применяются в порядке страницы; guard по версии —
`schedule.generation` и `occurrence.version` только растут; повторный `changeId` второго эффекта не даёт;
неизвестный `kind` — типизированный `Unsupported`, страница не применяется; `NOTE_UPSERT` с полем
`schedule` не расходится со строкой `schedules` той же заметки. → S2.

FR3 (AD-29, AD-21, AD-49) — **Команды расписания байтами.** `PUT_SCHEDULE` несёт `noteBaseVersion` =
`Note.version`, `baseSchedule` (`null` при создании) и `schedule`; `DELETE_SCHEDULE` несёт `noteBaseVersion`;
payload сериализуется один раз и больше не пересобирается; `entity_id` = `noteId`; правка payload
невозможна; коалесценция и «одна команда на ветку» не смешивают ветки. → S3.

FR4 (AD-49, AD-31) — **Occurrence — отдельный агрегат.** `PATCH_OCCURRENCE` несёт `occurrenceId`,
`baseVersion` = `Occurrence.version`, `base` и `changes` (`OccurrenceMutableFields`); `entity_id` =
`occurrenceId`; `CONFLICT` паркует ветку **occurrence**, а `PUT_SCHEDULE`/`DELETE_SCHEDULE` — ветку
**заметки**; `conflict_json` хранится как есть; pull не снимает парковку и не переписывает конфликт;
резолюция — новая команда против `currentVersion`. → S4.

FR5 (AD-20, AD-49) — **Checklist overlay.** Для `CHECKLIST` + `RECURRING` авторитетен только
`checklistState` выбранного occurrence; `checked` в Yjs игнорируется и при чтении, и при записи; новый
элемент читается как `false`; ID элементов неизменяемы и не переиспользуются; неизвестный item id —
типизированный `422` без локальной мутации. → S4, S7.

FR6 (R10, R11, AD-40) — **Экран расписания и конструктор повторения.** Пользователь задаёт одноразовое
all-day расписание (`startDate` + `timezone`) и повторяющееся (`DAILY`/`WEEKLY`/`MONTHLY`, `interval` 1…365,
`weekdays` по правилам контракта, завершение `untilDate` включительно | `count` 1…10000 | `null`);
валидация — по контракту 1.1.0 и **без вычисления дат**; ввод даты — существующие примитивы `shared/ui` и
текстовый ввод с типизированной валидацией, без datepicker/calendar/rrule/date-fns. → S5.

FR7 (R11, R12, R10, AD-40) — **Календарь occurrence.** Occurrence читаются за диапазон по `localDate` из
локальной таблицы; окно диапазона обновляется `GET /notes/{noteId}/occurrences?from&to` по образцу AD-54
(транспорт окна, не владелец), результат пишется той же функцией, что и страница pull; «сегодня»
считается в IANA-таймзоне серии одним `Intl.DateTimeFormat(..., { timeZone })`; если рантайм не умеет
`timeZone` — «нет подсветки сегодня», а не пересчёт в таймзоне устройства; пустые состояния — не ошибка.
→ S6.

FR8 (R11, R12, AD-49) — **Пропуск и возврат occurrence.** `ACTIVE`/`SKIPPED` переключаются командой
`PATCH_OCCURRENCE` (не HTTP PATCH из экрана), состояние видно в списке, `SKIPPED` не исчезает из календаря
молча; `422`/`409`/`410` типизированы. → S7.

FR9 (AD-44) — **Conformance.** Исполняются доступные фикстуры контракта: `recurrence` (3 трассы) — как
проверка **формы валидатора**, а не как вычисление дат клиентом; `sync`, `noteLifecycle` — на путях
потребления; `yjsSchema` — на чтении `items`. → S2, S4, S5, S8.

FR10 (AD-39) — **Наблюдаемость без контента.** Счётчики (страницы, изменения по видам, команды, результаты,
коды) логируются; ни текста заметки, ни payload, ни `checklistState`, ни токенов — никогда. → S1–S8.

### NonFunctional Requirements

NFR1 — **Гейты каждой стори:** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`,
`npm run ci` — код 0. `npx steiger` без `./src` не запускать (TTY).
NFR2 — **Тесты без сети и без реальных таймеров:** настоящий SQLite (`openTestDatabase`), `FakeTransport`,
фейковый сокет; `globalThis.fetch`/`WebSocket` в setup бросают; «сегодня» инъектируется параметром, а не
таймером.
NFR3 — **Секреты и контент не логируются (AD-39):** ни текста пункта чек-листа, ни `checklistState`, ни
payload, ни base64, ни тикета, ни токена — в `console`, отчётах и evidence.
NFR4 — **Границы:** `contracts/` (включая 1.1.0 и `fixtures.yaml`), `ARCHITECTURE-SPINE.md`,
`src/shared/api/transport.ts`, `src/protocol/`, `package.json` — без diff. Новых зависимостей нет (AD-53/AR13):
ни rrule, ни date-fns, ни datepicker, ни календарной библиотеки.
NFR5 — **Числа не выдумываются:** `interval` 1…365, `count` 1…10000, `timezone` 1…64, батч push 50
(контракт 100), страница pull 200 (контракт 1…500), документ `524 288`, апдейт `921 600`, кадр
`1 048 576`, awareness `16 384`, `PRINCIPAL_RETRY_MS = 5 000`, backoff `250…30 000`, ping `25 000`,
заголовок-дебаунс `300`. Потребители берут константы; второй литерал запрещён.
NFR6 — **Трассируемость:** одна стори — один коммит `feat(E7-S<n>): …` (коммит делает разработчик стори).
Нарезка коммитит только документы (`docs(E7): slice schedules and occurrences into 8 stories`).
NFR7 — **Не ломать E1–E6:** список, корзина, черновики, сессия, prefetch, бюджет, офлайн, открытая заметка,
редактор, предел документа, read-only по схеме, компакция по DV (включая DS-строку), outbox-байты, порядок
AD-30, коды закрытия и лимиты остаются зелёными. Переписанные ожидания называются с причиной.
NFR8 — **Слои (AD-50):** движки — в `shared/lib/sync`, `shared/lib/storage`, `shared/lib/content`;
`pages`/`widgets` не импортируют `shared/lib`; новые срезы (`entities/schedule`, `entities/occurrence`,
`features/edit-schedule`, `features/toggle-checklist-item`, `pages/note-schedule`) создаются под первого
реального потребителя, `heroui-native` и `StyleSheet.create` — только в `src/shared/ui`, hex — только в
токенах. Точечное снятие `fsd/insignificant-slice` для нового среза — правка `steiger.config.ts` с причиной,
а не отключение правила на слой.
NFR9 — **Стенд:** Windows, PowerShell 5.1 — нет `&&`, нет `rg`, нет `curl.exe`; поиск — `Select-String`.
NFR10 — **Честность:** ни один AC не закрывается словами «проверено глазами»; замер `[E7]` — на хосте, с
записанным стендом и дословной командой; отсутствие числа называется, а не заменяется оценкой.

### Additional Requirements

AR1 (AD-25) — **Схема только вперёд.** v6 и v7 добавляются в `MIGRATIONS`; `LATEST_SCHEMA_VERSION`
становится 7; миграции применяются к базе с данными E1–E6; `PRAGMA table_info` совпадает с колонками
контракта; ни одной колонки «на будущее».
AR2 (AD-14, AD-40) — **`occurrence.id` — серверная строка.** Ни один путь в `src` не строит `occ:v1:` и не
меняет `local_date`; проверяется статическим стражем (`Select-String` + тест границ), а не ревью.
AR3 (AD-40) — **Время.** `localDate` — `YYYY-MM-DD` в таймзоне серии; инстанты (`createdAt`, `purgeAfter`,
`changedAt`) — RFC 3339 UTC. Смена таймзоны устройства не меняет ни одну дату расписания.
AR4 (AD-29, AD-21, AD-49) — **Ветки outbox.** Единица блокировки — ветка: `note` (все команды с
`noteBaseVersion`) и `occurrence` (все команды с `occurrenceId`). Коалесценция и «одна команда на ветку за
батч» считаются по ветке, а не по сырому `entity_id`, и никогда не заменяют команду другой ветки.
AR5 (AD-31) — **Конфликт не теряется.** `conflict_json` хранит `MetadataConflict` как есть; pull не
переписывает его и не снимает `PARKED`; резолюция — **новая** команда против `currentVersion`; каскад
`REJECTED` на зависимые команды **той же ветки**.
AR6 (AD-15, AD-38) — **Контракт — релиз 1.1.0.** Формы берутся из `components['schemas']`
(`Schedule`, `PutScheduleRequest`, `PutScheduleValue`, `Recurrence`, `Occurrence`, `PatchOccurrenceRequest`,
`OccurrenceMutableFields`, `PutScheduleCommand`, `DeleteScheduleCommand`, `PatchOccurrenceCommand`,
`ScheduleUpsertChange`, `OccurrenceUpsertChange`); неизвестный `code`/enum — `Unsupported`, не маппинг;
`contracts/` не редактируется.
AR7 — **Стек без изменений.** Новых зависимостей нет: `expo-sqlite`, `yjs 13.6.33`, `vitest 5.1.0` и
`Intl` уже есть. Календарь, datepicker, rrule, date-fns не появляются.
AR8 (AD-54) — **Окно occurrence — транспорт, не владелец.** `GET /notes/{noteId}/occurrences` обновляет
локальную проекцию окна; экран рисуется из SQLite; ответ не кешируется (AD-51); запись идёт той же
транзакционной функцией, что и страница pull, с тем же guard по версии и той же проверкой epoch/fence.
AR9 (AD-32, AD-37, AD-46) — **Purge и wipe знают новые таблицы.** `SESSION_SCOPED_TABLES` включает
`schedules` и `occurrences`; `ACCESS_REVOKED` с `invalidates: SCHEDULE|OCCURRENCE` чистит их, а не
объявляет «таблиц нет»; `TOMBSTONE` этих видов больше не `classified`.
AR10 (AD-44) — **Conformance в CI:** фикстуры `recurrence` исполняются как проверка валидатора формы;
`sync`/`noteLifecycle` — на путях потребления; собственные сценарии — дубли `changeId` на новых видах,
рестарт с `IN_FLIGHT` для команд расписания, `duplicate` для `PUT_SCHEDULE`.

### FR Coverage Map

| Требование | Стори | Что покрыто |
| --- | --- | --- |
| FR1 | E7-S1, E7-S2 | v6/v7, репозитории, `localDate` как есть, wipe и purge |
| FR2 | E7-S2 | потребление трёх видов, guard по версии, `Note.schedule` vs `schedules` |
| FR3 | E7-S3 | `PUT_SCHEDULE`/`DELETE_SCHEDULE` байтами, `noteBaseVersion`, `baseSchedule`, ветка заметки |
| FR4 | E7-S4 | `PATCH_OCCURRENCE`, `baseVersion` occurrence, парковка ветки occurrence, резолюция |
| FR5 | E7-S4, E7-S7 | overlay авторитетен, `checked` в Yjs игнорируется, 422 без мутации |
| FR6 | E7-S5 | экран расписания, конструктор повторения, валидация контракта |
| FR7 | E7-S6 | диапазон по `localDate`, окно через GET, «сегодня» в таймзоне серии |
| FR8 | E7-S7 | `ACTIVE`/`SKIPPED` через команду, экранные состояния |
| FR9 | E7-S2, E7-S4, E7-S5, E7-S8 | фикстуры `recurrence`, `sync`, `noteLifecycle`, `yjsSchema` |
| FR10 | E7-S1…E7-S8 | счётчики без контента |
| NFR1–NFR10 | E7-S1…E7-S8 | гейты, тесты без сети, границы, числа, слои, стенд, честность |
| AR1, AR2, AR3 | E7-S1, E7-S2 | схема, `occurrence.id`, время |
| AR4, AR5 | E7-S3, E7-S4 | ветки outbox, конфликты и резолюция |
| AR6 | E7-S1…E7-S8 | формы и коды из контракта 1.1.0 |
| AR7 | E7-S5, E7-S6 | без новых зависимостей, без календарных библиотек |
| AR8 | E7-S6 | окно occurrence как транспорт AD-54 |
| AR9 | E7-S1, E7-S2 | wipe и purge знают новые таблицы |
| AR10 | E7-S2, E7-S5, E7-S8 | conformance |

**Сознательно не покрыто стори реализации:**

| Пункт | Почему не стори |
| --- | --- |
| Серверная чистка `Y.Doc`, надгробия и клиентский rebase (Q2) | Другой вопрос: объём документа и поколения, а не расписание. Расписание не создаёт `Y.Doc`-структур и на объём не влияет |
| Durable delete set (вариант B, контракт 1.2.0) | Новый носитель доказательства для удалений в Yjs; к `localDate` и occurrence отношения не имеет |
| Редактор checklist (R6) | Другая схема (`items`), другой UI. E7 читает ID и текст существующих пунктов и пишет только overlay |
| Awareness и курсоры соавторов | Протокол поддерживает, UI не делается |
| Workspace, участники, приглашения, роли (R2–R4) | Онлайн-мутации AD-48 и экраны; в E7 нет ни таблиц, ни потребителя |
| Уборка `transport.ts` и пакетов шаблона (Q16-хвост) | Отдельная уборка перед следующим нативным релизом; правка `transport.ts` запрещена границей эпика |
| Уведомления и напоминания по расписанию | В спине Deferred: нет канала и семантики доставки; фоновая синхронизация не вводится |
| Перенос расписания на другую заметку, «серии» между заметками | Один агрегат — одна заметка (AD-21); контракт 1.1.0 не описывает иного |

## Epic List

### Epic 1: Walking skeleton — офлайн-список заметок (закрыт)

Не пересматривается.

### Epic 2: Authorized content bootstrap (закрыт)

Вход, проекция, prefetch, бюджет и вытеснение. Узкие точки для E7: `upsertProjectionNote`, `sync_state`,
префетч окна, `contentBudgetBytes`.

### Epic 3: Open note in real time (закрыт)

Сокет, tail, компакция по DV. E7 не открывает ни одного нового сокета.

### Epic E3H: Session, errors, diagnostics (закрыт)

Офлайн-старт, сокеты до wipe, честная строка, предел, счётчики. Долги E3-S2/E3-S4/E3-S6 закрыты в E6-S1.

### Epic E4: Редактор (закрыт)

Ввод и durable-персист правки. E7 читает контент, но не меняет редактор.

### Epic E5: Q1 — структурная компакция хвоста (закрыт)

Структуры впитываются, delete set остаётся одной pending-строкой. E7 критерий не меняет.

### Epic E6: Синхронизация — намерение, сессия, доверие (закрыт)

Outbox байтами, push, pull, барьер авторизации, конфликты, оркестратор, корзина. E7 продолжает ровно его
механику: те же байты, та же страница одной транзакцией, тот же порядок AD-30, та же парковка ветки.

### Epic E7: Расписания и occurrence — даты с сервера, состояние на клиенте (этот проход)

**Цель.** Пользователь офлайн назначает заметке одноразовое или повторяющееся расписание, видит даты
occurrence, посчитанные **сервером**, пропускает и возвращает отдельные occurrence и отмечает выполнение
пунктов чек-листа для конкретного occurrence; всё это доезжает до сервера командами с правильной базовой
версией, а конфликт паркует ту ветку, к которой относится, и не затирается молча.

**FRs covered:** FR1–FR10. **NFRs:** NFR1–NFR10. **AR:** AR1–AR10. **Стори:** 8 (E7-S1…E7-S8).

### Epics после E7 — не нарезаются в этом проходе

- **Checklist-редактор (R6).** Добавление, удаление и переименование пунктов; схема элемента `items`.
- **Durable delete set (вариант B, контракт 1.2.0).**
- **Q2: серверная чистка `Y.Doc`, надгробия и клиентский rebase.**
- **Workspace, участники, приглашения (R2–R4), awareness-UI, поиск, вложения, E2EE, web/PWA.**
- **Напоминания по расписанию** (Deferred: канал и доставка).

## Story List

| ID | Название | Цель одной строкой | Зависит от | AD | Проверка |
| --- | --- | --- | --- | --- | --- |
| E7-S1 | Расписания и occurrence в проекции | миграции v6/v7 с колонками контракта, репозитории, `localDate` как есть, wipe и purge знают таблицы | — | AD-14, AD-21, AD-25, AD-40, AD-46 | `vitest` (`PRAGMA table_info`, `LATEST_SCHEMA_VERSION = 7`, `localDate` без пересчёта, `occ:v1:` не синтезируется, wipe), `Select-String` |
| E7-S2 | Pull потребляет расписания и occurrence | `SCHEDULE_UPSERT`/`OCCURRENCE_UPSERT`/`TOMBSTONE` применяются одной транзакцией с курсором, guard по версии, `Note.schedule` = `schedules` | E7-S1 | AD-7, AD-25, AD-30, AD-32, AD-38 | `vitest` (атомарность, guard, дубли `changeId`, `Unsupported`, purge-скоуп), фикстуры `sync`/`noteLifecycle` |
| E7-S3 | Команды расписания байтами | `PUT_SCHEDULE`/`DELETE_SCHEDULE` с `noteBaseVersion` и `baseSchedule`, ветка заметки, коалесценция по ветке | E7-S1, E7-S2 | AD-21, AD-29, AD-31, AD-38, AD-49 | `vitest` (байты, `IN_FLIGHT` → `PENDING`, замены, `CONFLICT` паркует ветку заметки, `duplicate`), `Select-String 'UPDATE outbox'` |
| E7-S4 | `PATCH_OCCURRENCE` и авторитет overlay | ветка occurrence, `baseVersion` = `Occurrence.version`, `base`/`changes`, overlay авторитетен, `422` без мутации | E7-S3 | AD-20, AD-31, AD-49, AD-38 | `vitest` (парковка occurrence, резолюция против `currentVersion`, overlay vs `checked`, неизвестный item id) |
| E7-S5 | Экран расписания и конструктор повторения | одноразовое и повторяющееся расписание, валидация контракта, ввод даты без datepicker | E7-S1, E7-S2, E7-S3 | AD-40, AD-49, AD-50, AD-52, AD-53 | `vitest` (валидатор: `frequency`, `interval`, `weekdays`, `end`; `Intl`-проверка TZ; `screenState`; страж разметки), фикстуры `recurrence` |
| E7-S6 | Календарь occurrence и «сегодня» в таймзоне серии | диапазон по `localDate`, окно через GET, `Intl` с `timeZone`, честная деградация | E7-S1, E7-S2 | AD-40, AD-51, AD-54, AD-24 | `vitest` (диапазон, порядок, деградация без `timeZone`, отсутствие пересчёта, окно через одну транзакционную функцию) |
| E7-S7 | Пропуск occurrence и overlay чек-листа | `ACTIVE`/`SKIPPED` командой, overlay на экране, `testID`, пустые состояния | E7-S4, E7-S6 | AD-20, AD-41, AD-49, AD-50 | `vitest` (переключение, `SKIPPED` виден, `422` типизирован, overlay не пишет `checked`), страж разметки |
| E7-S8 | Сквозной сценарий, `[E7]` и отчёт эпика | создать/изменить расписание → occurrence → пропуск → overlay; замер и отчёт | E7-S5, E7-S7 | AD-30, AD-39, AD-44, AD-50 | `vitest` (сквозной сценарий), `npm run ci` = 0, `measurements.md` § `[E7]`, `git diff --numstat` = 0 удалений |

## Epic E7: стори

Полные тексты — `_bmad-output/implementation-artifacts/epic-7-schedules/stories/`:
`E7-S1-schedules-and-occurrences-projection.md`,
`E7-S2-pull-consumes-schedules-and-occurrences.md`,
`E7-S3-schedule-commands-bytes-and-note-branch.md`,
`E7-S4-patch-occurrence-and-checklist-overlay-authority.md`,
`E7-S5-schedule-screen-and-recurrence-builder.md`,
`E7-S6-occurrence-calendar-and-series-timezone-today.md`,
`E7-S7-occurrence-skip-return-and-checklist-overlay-ui.md`,
`E7-S8-end-to-end-schedule-occurrence-measurements-and-report.md`.
Ниже — то, без чего следующий проход не начнётся: цель, зависимости, AD, файлы, ключевые AC.

### E7-S1 — Расписания и occurrence в проекции

**Цель.** Появляются `schedules` (v6) и `occurrences` (v7) ровно в форме контракта 1.1.0, репозитории с
чтением по заметке и по диапазону `localDate`, и обе таблицы входят в wipe сессии и в объём purge.
`localDate` хранится строкой как пришла и никогда не пересчитывается; `occurrence.id` — серверная строка
`occ:v1:…`, клиент её не строит.

**Зависимости.** Нет. Фундамент: без таблиц потреблять изменения и строить команды некуда.

**AD.** AD-14 (даты и ID occurrence — серверные), AD-21 (версия расписания — версия заметки), AD-25 (одно
хранилище, одна транзакция, миграции вперёд), AD-40 (таймзона серии), AD-46 (`purgeAfter` не вычисляется).

**Файлы и пути.** `src/shared/lib/storage/migrations/0006_schedules.ts`,
`src/shared/lib/storage/migrations/0007_occurrences.ts`, `migrations/index.ts`,
`src/shared/lib/storage/repositories/schedulesRepository.ts`,
`src/shared/lib/storage/repositories/occurrencesRepository.ts`, `src/shared/lib/storage/index.ts`,
`src/shared/lib/session/wipe.ts` (`SESSION_SCOPED_TABLES`), тесты
`migrations/__tests__/migrations.test.ts`, `repositories/__tests__/schedulesRepository.test.ts`,
`repositories/__tests__/occurrencesRepository.test.ts`, `session/__tests__/wipe.test.ts`.

**Ключевые AC.**

- **Given** чистая база, **When** миграции v1→v7, **Then** `PRAGMA table_info('schedules')` — ровно 6 колонок
  (`id, note_id, generation, start_date, timezone, recurrence`), `PRAGMA table_info('occurrences')` — ровно 9
  (`id, note_id, schedule_id, note_type, schedule_kind, local_date, status, checklist_state, version`),
  `LATEST_SCHEMA_VERSION = 7`, `down`-миграций нет.
- **Given** база с данными E1–E6, **When** v6/v7 применяются, **Then** ни одна существующая строка не
  меняется и не теряется; повторный `applyMigrations` — no-op.
- **Given** `Schedule` и `Occurrence` контракта, **When** они пишутся и читаются, **Then** `start_date` и
  `local_date` возвращаются теми же строками `YYYY-MM-DD`, `recurrence` — объект `Recurrence` (или `NULL`),
  `checklist_state` — JSON-объект `ULID → boolean`, ни одна дата не форматируется в таймзону устройства.
- **Given** `occurrence.id` из ответа сервера, **When** строка пишется, **Then** `id` сохраняется дословно;
  `Select-String -Path src -Pattern 'occ:v1:'` находит совпадения **только** в тестах и в строке шаблона
  валидации, ни одного места, где id строится.
- **Given** `localDate` и другой `timezone` устройства, **When** строка читается, **Then** значение не
  меняется (сравнение побайтово), а `Date.parse` в путях записи не участвует.
- **Given** `wipeSessionData`, **Then** `SESSION_SCOPED_TABLES` содержит `schedules` и `occurrences`, и после
  wipe обе таблицы пусты.
- **Given** гейты, **Then** 0; `contracts/`, спина, `transport.ts`, `src/protocol/`, `package.json` без diff.

### E7-S2 — Pull потребляет расписания и occurrence

**Цель.** `classifyChange` перестаёт выбрасывать три вида: `SCHEDULE_UPSERT`, `OCCURRENCE_UPSERT` и
`TOMBSTONE` с `entityType: SCHEDULE|OCCURRENCE` применяются **в той же** эксклюзивной транзакции, что
`nextCursor`, `watermark` и `authorization_generation`. Guard по версии: `schedule.generation` и
`occurrence.version` только растут. `NOTE_UPSERT` с полем `schedule` не расходится со строкой `schedules`.

**Зависимости.** E7-S1.

**AD.** AD-7 (атомарная страница), AD-25 (одна транзакция), AD-30 (порядок, повторный `changeId`),
AD-32 (fence и `invalidates`), AD-38 (`Unsupported`, неизвестные поля).

**Файлы и пути.** `src/shared/lib/sync/changes.ts` (новые классы и `applyScheduleUpsert`/`applyOccurrenceUpsert`/
`applyScheduleTombstone`), `src/shared/lib/sync/pull.ts` (счётчики по видам), `src/shared/lib/sync/purge.ts`
(`INVALIDATES_SCOPES` для `SCHEDULE`/`OCCURRENCE`), `src/shared/lib/sync/index.ts`, тесты
`sync/__tests__/changes.test.ts`, `pull.test.ts`, `purge.test.ts`, `src/test/contract/pullFixtures.test.ts`.

**Ключевые AC.**

- **Given** `SCHEDULE_UPSERT`, **When** страница применяется, **Then** строка `schedules` создаётся или
  обновляется, только если `data.generation` больше локальной (или строки нет); `note_id` берётся из
  `data.noteId`, а не из `entityId`; повтор с тем же `generation` строку не меняет.
- **Given** `OCCURRENCE_UPSERT`, **Then** строка `occurrences` пишется целиком, включая `checklistState`;
  `localDate` не парсится и не нормализуется; `version` только растёт; `noteType`/`scheduleKind`/`status`
  сохраняются дословно, неизвестное значение enum — `Unsupported`, страница не применяется.
- **Given** `TOMBSTONE` с `entityType: SCHEDULE`, **Then** удаляется строка `schedules` и все `occurrences`
  этой пары `(note_id, schedule_id)` в той же транзакции; `entityType: OCCURRENCE` — только строка
  occurrence по `entityId`; `entityType: NOTE` ведёт себя как прежде.
- **Given** `NOTE_UPSERT` с полем `schedule`, **Then** в той же транзакции строка `schedules` приводится к
  `Note.schedule` (создаётся, обновляется или удаляется при `null`) с тем же guard по `generation`, и после
  страницы `schedules` для заметки **побайтово** равен `raw_json.schedule` — проверяется инвариантом в тесте.
- **Given** страница с неизвестным `kind`, **Then** типизированный `Unsupported`, изменения не применены,
  курсор не двигается; `default`-ветки, молча пропускающей изменение, нет.
- **Given** падение на применении `OCCURRENCE_UPSERT` (инъекция ошибки), **Then** ни одна строка
  `schedules`/`occurrences`, ни курсор не записаны — частично применённой страницы не существует.
- **Given** `ACCESS_REVOKED` с `invalidates: ['SCHEDULE','OCCURRENCE']`, **Then** чистятся обе таблицы
  отозванного workspace, а комментарий и код `purge.ts` больше не утверждают, что таблиц нет; счётчики
  `purgedSchedules`/`purgedOccurrences` видны в результате.
- **Given** гейты и conformance, **Then** 0; фикстуры `sync` и `noteLifecycle` исполняются; границы без diff.

### E7-S3 — Команды расписания байтами и ветка заметки

**Цель.** `PUT_SCHEDULE` и `DELETE_SCHEDULE` становятся командами outbox: `entity_id` = `noteId`,
`noteBaseVersion` = `Note.version`, `baseSchedule` = `null` при создании, payload сериализуется один раз,
правка payload невозможна, рестарт возвращает `IN_FLIGHT` в `PENDING` теми же байтами. Коалесценция и
«одна команда на ветку» считаются по ветке `note` и не смешиваются с веткой `occurrence`.

**Зависимости.** E7-S1, E7-S2 (расписание и его `generation` появляются из проекта, значит из pull).

**AD.** AD-21 (`noteBaseVersion`), AD-29 (байты), AD-31 (парковка), AD-38 (типы и коды), AD-49 (две ветки).

**Файлы и пути.** `src/shared/lib/sync/outbox/types.ts` (`SUPPORTED_OUTBOX_TYPES`, `deriveEntityId`),
`enqueue.ts` (`toSyncCommand`), `coalesce.ts` (ветка вместо типа), `batch.ts` (одна команда на ветку),
`src/shared/lib/sync/schedules.ts` (новый движок: `putSchedule`, `deleteSchedule`, `readScheduleIntent`),
`src/shared/lib/sync/push.ts` (каскад по ветке), `src/shared/lib/sync/index.ts`, тесты
`sync/outbox/__tests__/outbox.test.ts`, `coalesce.test.ts`, `batch.test.ts`,
`sync/__tests__/scheduleCommands.test.ts`, `push.test.ts`.

**Ключевые AC.**

- **Given** `PUT_SCHEDULE`, **When** он ставится в очередь, **Then** `payload_json` — канонический JSON
  `PutScheduleCommand` (`commandId, type, noteId, noteBaseVersion, baseSchedule, schedule`), `entity_id` =
  `noteId`, `type` = `PUT_SCHEDULE`; повторная сериализация даёт те же байты; `noteBaseVersion` равен
  `notes.version` **на момент постановки**, а `baseSchedule` — `null` при создании и `PutScheduleValue`
  существующего расписания при замене.
- **Given** `DELETE_SCHEDULE`, **Then** payload — `DeleteScheduleCommand` с `noteBaseVersion`; отдельного
  поля «id расписания» в команде нет, потому что контракт его не объявляет.
- **Given** сохранённая команда, **When** её читают, **Then** API репозитория не содержит операции, меняющей
  `payload_json`, `command_id`, `type`, `entity_id`; `Select-String 'UPDATE outbox'` показывает только
  `state`/`attempts`/`conflict_json`.
- **Given** неотправленная команда расписания той же ветки, **When** приходит новое намерение (PUT после PUT,
  DELETE после DELETE, DELETE после PUT, PUT после DELETE), **Then** в одной транзакции прежняя строка
  заменяется одной новой (новый ULID, новые байты), и в очереди на заметку остаётся **не более одной**
  команды расписания; если новое намерение — «расписания нет», а прежняя команда не отправлялась, очередь
  остаётся без команды расписания и без «фантомного» DELETE.
- **Given** команды двух веток одной заметки (`PUT_SCHEDULE` и `DELETE_NOTE` с `entity_id` = `noteId`),
  **Then** коалесценция никогда не заменяет команду другой ветки, `nextBatch` отдаёт не более одной команды
  на ветку, а `CONFLICT`/`REJECTED` каскадит только на незавершённые команды **той же** ветки.
- **Given** строки `IN_FLIGHT` после падения, **Then** старт сессии возвращает их в `PENDING` в одной
  транзакции с теми же байтами и сохранённым `attempts`.
- **Given** `APPLIED` для `PUT_SCHEDULE`/`DELETE_SCHEDULE`, **Then** меняется только outbox; строка
  `schedules` появляется/исчезает исключительно из pull (E7-S2), оптимистичной записи в проекцию нет.
- **Given** `CONFLICT` на команде расписания, **Then** `conflict_json` = `MetadataConflict` как есть,
  state `PARKED`, ветка `note` больше не отдаёт команд, а ветка `occurrence` этой заметки — отдаёт;
  резолюция создаёт новую команду с `noteBaseVersion` = `currentVersion`.
- **Given** гейты и conformance, **Then** 0; фикстуры `sync` (часть push) и `deduplication` исполняются
  (`duplicate: true` терминален ровно как исходный результат); границы без diff.

### E7-S4 — `PATCH_OCCURRENCE` и авторитет checklist overlay

**Цель.** `PATCH_OCCURRENCE` становится командой ветки **occurrence**: `entity_id` = `occurrenceId`,
`baseVersion` = `Occurrence.version`, `base` и `changes` — `OccurrenceMutableFields`. Для
`CHECKLIST`+`RECURRING` авторитетен только `checklistState` выбранного occurrence: `checked` в Yjs не
читается и не пишется; новый элемент читается как `false`; неизвестный item id — типизированный `422` без
локальной мутации.

**Зависимости.** E7-S3 (ветки и каскад), E7-S2 (строки occurrence из pull).

**AD.** AD-20 (правило recurring checklist), AD-31 (парковка ветки), AD-38 (`Unsupported`/`Problem.code`),
AD-49 (occurrence — отдельный агрегат).

**Файлы и пути.** `src/shared/lib/sync/outbox/types.ts` (`PATCH_OCCURRENCE`, `deriveEntityId` →
`occurrenceId`), `enqueue.ts`, `src/shared/lib/sync/occurrences.ts` (новый: `patchOccurrence`,
`setOccurrenceStatus`, `toggleOccurrenceItem`, `readOccurrence`), `src/shared/lib/sync/conflicts.ts`
(`commandFor` для `PATCH_OCCURRENCE`), `src/shared/lib/content/checklist/read.ts` (чтение `items`: только
`id` и текст), `src/entities/occurrence/model/occurrenceChecklist.ts` (чистая модель overlay), тесты
`sync/__tests__/occurrenceCommands.test.ts`, `conflicts.test.ts`, `content/checklist/__tests__/read.test.ts`,
`entities/occurrence/model/__tests__/occurrenceChecklist.test.ts`.

**Ключевые AC.**

- **Given** `PATCH_OCCURRENCE`, **When** он ставится в очередь, **Then** `entity_id` = `occurrenceId`,
  `baseVersion` = локальный `occurrences.version`, `base` и `changes` — непустые
  `OccurrenceMutableFields` (`minProperties: 1`), `changes.checklistState` — **полная** карта оверлея, а не
  дельта (merge-patch заменяет объект целиком; частичная карта стёрла бы остальные отметки — решение
  названо и проверено тестом).
- **Given** `CONFLICT` на `PATCH_OCCURRENCE`, **Then** паркуется ветка `occurrence` (`entity_id` =
  `occurrenceId`); ветка `note` этой же заметки продолжает отправляться; pull применяет `OCCURRENCE_UPSERT`
  к проекции, но не снимает `PARKED` и не переписывает `conflict_json`.
- **Given** резолюция, **Then** создаётся **новая** команда `PATCH_OCCURRENCE` с `baseVersion` =
  `conflict.currentVersion` и тем же намерением, прежняя строка → `RESOLVED`, payload ни одной существующей
  строки не изменён; `PATCH_OCCURRENCE` разрешим, а `CREATE_NOTE` — нет (у него нет `baseVersion`).
- **Given** `CHECKLIST` + `RECURRING`, **When** читается элемент, **Then** `checked` берётся **только** из
  `occurrences.checklist_state[itemId]`, отсутствие ключа — `false` (новый элемент читается как `false`),
  а `checked` из Yjs не участвует ни в чтении, ни в записи; для `ONE_TIME` и для заметки без расписания
  авторитетен `checked` в Yjs, и overlay не показывается.
- **Given** `checklistState` содержит id, которого нет в документе, **When** пользователь переключает пункт,
  **Then** команда **не** ставится, локальная строка не меняется, возвращается типизированный отказ с кодом
  `VALIDATION_FAILED` (контракт: `422`, «Overlay is forbidden … or contains unknown item IDs»); **Given**
  сервер всё же ответил `422`, **Then** команда `REJECTED`, проекция не тронута, экрану доступен
  `problem.code`.
- **Given** `items` в документе, **When** он читается, **Then** возвращаются immutable ULID идентификаторы в
  порядке документа и текст; элемент без строкового ULID `id` — `Unsupported`, такой пункт не показывается и
  не переключается; добавление/удаление/переименование пункта отсутствует (R6 вне объёма).
- **Given** гейты, **Then** 0; новых зависимостей нет; `pages`/`widgets` не импортируют `shared/lib`.

### E7-S5 — Экран расписания и конструктор повторения

**Цель.** Пользователь открывает экран расписания заметки и задаёт одноразовое all-day расписание или
повторяющееся: `DAILY`/`WEEKLY`/`MONTHLY`, `interval` 1…365, `weekdays` по правилам контракта, завершение
`untilDate` (включительно) | `count` (1…10000) | бессрочно. Валидатор проверяет **форму** `Recurrence` и
ничего не вычисляет: ни одной даты повторения, ни одного occurrence. Ввод даты — текстовый, поверх
существующих `shared/ui`, без datepicker и календарных библиотек.

**Зависимости.** E7-S1, E7-S2, E7-S3.

**AD.** AD-40 (таймзона серии), AD-49 (что именно уходит командой), AD-50 (срезы и их публичные API),
AD-52 (`heroui-native` только в `shared/ui`), AD-53 (только семантические токены).

**Файлы и пути.** `src/entities/schedule/index.ts`, `model/scheduleState.ts`, `model/recurrenceForm.ts`,
`model/scheduleIntent.ts`, `ui/ScheduleSummary.tsx`, `src/features/edit-schedule/index.ts`,
`model/editScheduleState.ts`, `ui/EditScheduleButton.tsx`, `ui/RecurrenceFields.tsx`,
`src/pages/note-schedule/index.ts`, `model/scheduleScreenState.ts`, `ui/NoteSchedulePage.tsx`,
`app/note/[noteId]/schedule.tsx` (+ перенос `app/note/[noteId].tsx` в `app/note/[noteId]/index.tsx` без
смены имени маршрута), `src/shared/ui/input/Input.tsx` (только если нужен `keyboardType`/`maxLength` —
без новых зависимостей), `steiger.config.ts` (точечное `fsd/insignificant-slice` для новых срезов),
тесты `entities/schedule/model/__tests__/recurrenceForm.test.ts`, `scheduleIntent.test.ts`,
`pages/note-schedule/model/__tests__/scheduleScreenState.test.ts`,
`features/edit-schedule/model/__tests__/editScheduleState.test.ts`, `src/test/__tests__/scheduleBoundary.test.ts`,
`src/test/contract/recurrenceFixtures.test.ts`.

**Ключевые AC.**

- **Given** `frequency: WEEKLY`, **When** `weekdays` пуст, **Then** типизированный отказ формы, команда не
  ставится; **Given** `DAILY`/`MONTHLY`, **When** `weekdays` задан, **Then** отказ («DAILY и MONTHLY
  запрещают weekdays»); `interval` вне 1…365, `count` вне 1…10000, пустой `timezone`, `timezone` длиннее 64
  — отказ формы; `untilDate` не `YYYY-MM-DD` или не календарная дата — отказ формы.
- **Given** корректная форма, **When** сохранение, **Then** ставится ровно одна команда `PUT_SCHEDULE`
  (`baseSchedule: null` при создании) или `DELETE_SCHEDULE`; `recurrence` одноразового расписания — `null`;
  даты повторения не вычисляются, `occurrences` не пишутся.
- **Given** `timezone`, **When** он проверяется, **Then** проверка идёт `Intl.DateTimeFormat('en-US',
  { timeZone })` в `try/catch`: если `UTC` разрешается, а введённая зона нет — типизированный отказ
  `INVALID_TIMEZONE`; если рантайм не умеет `timeZone` вообще (падает и на `UTC`) — зона принимается по
  форме (1…64) и помечается «не проверена», а «сегодня» на календаре отключается (E7-S6), но дата **не**
  пересчитывается в таймзону устройства.
- **Given** заметка без расписания, **When** экран открыт, **Then** видно состояние «расписания нет» и
  действие «Назначить»; **Given** расписание есть, **Then** видно подтверждённое расписание из `schedules`
  (`startDate`, `timezone`, человекочитаемое описание повторения) и, если есть незавершённая команда, —
  пометка «не подтверждено», отдельная от подтверждённого значения.
- **Given** экран, **Then** решения принимает чистая функция `scheduleScreenState`
  (`loading | empty | ready | intent-pending | error`), разметка содержит `testID`
  `note-schedule-open`, `schedule-summary`, `schedule-edit`, `schedule-create`, `schedule-delete`,
  `recurrence-frequency`, `recurrence-interval`, `recurrence-weekdays`, `recurrence-end`,
  `schedule-timezone`, `schedule-start-date`; статический страж проверяет разметку и отсутствие импортов
  `shared/lib`/`heroui-native` вне разрешённых слоёв.
- **Given** фикстуры `recurrence` контракта, **When** валидатор прогоняется на них, **Then** все три правила
  (`WEEKLY` с `weekdays`, `MONTHLY` с `count`, `DAILY` с `untilDate`) приняты как валидные формы, а даты из
  фикстур **не** используются и не воспроизводятся клиентом: тест утверждает «принята форма», а не «совпали
  даты».
- **Given** гейты, **Then** 0; `npx oxlint` не находит hex в новых компонентах; новых зависимостей нет;
  `pages` не импортирует движки.

### E7-S6 — Календарь occurrence и «сегодня» в таймзоне серии

**Цель.** Экран показывает occurrence заметки за диапазон дат, прочитанные из локальной таблицы и
упорядоченные по `localDate`; окно диапазона обновляется `GET /notes/{noteId}/occurrences?from&to` по
образцу AD-54 и пишется той же транзакционной функцией, что и страница pull. «Сегодня» подсвечивается
только если рантайм умеет `timeZone`; иначе подсветки нет — но ни одна дата не пересчитывается в таймзону
устройства.

**Зависимости.** E7-S1, E7-S2.

**AD.** AD-24 (экран рисуется из БД), AD-40 (таймзона серии), AD-51 (нет кеша HTTP), AD-54 (окно как
транспорт).

**Файлы и пути.** `src/entities/occurrence/index.ts`, `model/occurrenceRange.ts` (чтение диапазона),
`model/occurrenceWindow.ts` (окно через GET), `model/seriesToday.ts` («сегодня» в таймзоне серии),
`model/occurrenceListState.ts`, `ui/OccurrenceList.tsx`, `ui/OccurrenceRow.tsx`,
`src/shared/api/endpoints.ts` (`/notes/{noteId}/occurrences`), `src/shared/api/client.ts`
(`listNoteOccurrences`), `src/shared/api/types.ts` (`OccurrenceListPage`),
`src/shared/lib/storage/repositories/occurrencesRepository.ts` (диапазон по `local_date`),
`src/shared/lib/sync/changes.ts` (публичный `applyOccurrenceUpsertsInTransaction` для окна),
`src/pages/note-schedule/model/scheduleScreenState.ts` (режим календаря), тесты
`entities/occurrence/model/__tests__/occurrenceRange.test.ts`, `occurrenceWindow.test.ts`,
`seriesToday.test.ts`, `api/__tests__/client.test.ts` (раздел occurrences),
`pages/note-schedule/model/__tests__/scheduleScreenState.test.ts`.

**Ключевые AC.**

- **Given** окно `from`/`to` в форме `YYYY-MM-DD`, **When** читается диапазон, **Then** возвращаются строки
  с `local_date BETWEEN from AND to` в порядке `local_date ASC, id ASC`; границы включительно; строки
  другого `note_id` не попадают; сравнение строковое, без `Date`.
- **Given** экран с сетью, **When** открывается окно, **Then** выполняется `GET /notes/{noteId}/occurrences`
  с обязательными `from` и `to`; ответ `{ items }` пишется **одной** эксклюзивной транзакцией через ту же
  функцию, что страница pull (guard по `version`, `Unsupported` на неизвестный enum), и экран после записи
  читает SQLite; ответ нигде не кешируется (AD-51).
- **Given** окно уже прочитано и заметка не менялась, **When** экран открывается повторно, **Then** запрос
  повторяется только по явному жесту/смене диапазона, а данные рисуются из БД и **без** сети; отказ сети не
  стирает уже прочитанные строки и показывается как состояние офлайна, а не как пустой календарь.
- **Given** `timezone` серии, **When** считается «сегодня», **Then** используется ровно один
  `Intl.DateTimeFormat('en-US', { timeZone, year, month, day })` + `formatToParts` → `YYYY-MM-DD`;
  ни `Date#getDate`, ни `toLocaleDateString` без `timeZone` не участвуют; проверяется тестом с двумя
  таймзонами (`Europe/Warsaw` и `Pacific/Kiritimati`) и инъектированным «сейчас».
- **Given** рантайм, не поддерживающий `timeZone` (`Intl.DateTimeFormat` бросает и на `UTC`), **When**
  календарь рисуется, **Then** подсветки «сегодня» нет, `seriesToday` возвращает `null`, и ни одна дата
  occurrence не меняется; **Given** `timeZone` разрешается, **Then** подсвечивается ровно та строка, чей
  `localDate` равен «сегодня» серии.
- **Given** пустой диапазон, **Then** состояние `calendar-empty` («в этом диапазоне дат нет»), а не ошибка;
  **Given** заметка без расписания, **Then** `calendar-no-schedule` со ссылкой на создание расписания.
- **Given** гейты и conformance, **Then** 0; фикстуры `sync` (страница pull) не переписаны; `pages` не
  импортирует `shared/lib`; границы без diff.

### E7-S7 — Пропуск occurrence и overlay чек-листа на экране

**Цель.** Пользователь пропускает occurrence и возвращает его (`ACTIVE` ↔ `SKIPPED`) — командой
`PATCH_OCCURRENCE`, а не HTTP PATCH из экрана; для `CHECKLIST` + `RECURRING` отмечает выполнение пунктов,
и эта отметка живёт только в overlay выбранного occurrence. `SKIPPED` не исчезает из календаря молча:
строка остаётся, помечена и объясняет, что дата пропущена.

**Зависимости.** E7-S4 (команда и авторитет overlay), E7-S6 (календарь и чтение диапазона).

**AD.** AD-20 (overlay), AD-41 (три состояния, три владельца), AD-49 (occurrence — агрегат), AD-50 (слои).

**Файлы и пути.** `src/features/skip-occurrence/index.ts`, `model/skipOccurrenceState.ts`,
`ui/SkipOccurrenceButton.tsx`, `src/features/toggle-checklist-item/index.ts`,
`model/toggleChecklistItemState.ts`, `ui/ChecklistItemRow.tsx`,
`src/entities/occurrence/model/occurrenceChecklist.ts` (публичный API overlay),
`src/entities/occurrence/ui/OccurrenceChecklist.tsx`, `src/pages/note-schedule/model/scheduleScreenState.ts`
(режимы `calendar|occurrence`), `src/pages/note-schedule/ui/NoteSchedulePage.tsx` (действия и `testID`),
`src/shared/ui` (только существующие обёртки), тесты
`features/skip-occurrence/model/__tests__/skipOccurrenceState.test.ts`,
`features/toggle-checklist-item/model/__tests__/toggleChecklistItemState.test.ts`,
`entities/occurrence/model/__tests__/occurrenceChecklist.test.ts`,
`src/test/__tests__/occurrenceBoundary.test.ts`.

**Ключевые AC.**

- **Given** `ACTIVE` occurrence, **When** «Пропустить», **Then** ставится ровно одна команда
  `PATCH_OCCURRENCE` с `changes.status = 'SKIPPED'` и `baseVersion` = текущей версии occurrence; строка в
  календаре остаётся и получает пометку «пропущено»; локальный `status` в `occurrences` меняется **только**
  после `OCCURRENCE_UPSERT` (проекция — подтверждённое).
- **Given** `SKIPPED` occurrence, **When** «Вернуть», **Then** ставится `PATCH_OCCURRENCE` с
  `changes.status = 'ACTIVE'`; повторное действие по уже отправленной команде не создаёт вторую (замена
  неотправленной, как в E7-S3).
- **Given** `409`/`422`/`410` на `PATCH_OCCURRENCE`, **Then** состояние типизировано и видно в строке
  (`occurrence-unsaved`), контент не откатывается, `422` (неизвестный item id или overlay запрещён) не
  приводит к локальной мутации.
- **Given** `CHECKLIST` + `RECURRING`, **When** пользователь переключает пункт, **Then** меняется только
  `checklistState` этого occurrence (`changes.checklistState` — полная карта), Yjs-документ не пишется
  вовсе, `checked` из Yjs не читается; **Given** `ONE_TIME`/без расписания, **Then** переключатель показывает
  `checked` из Yjs и overlay не участвует.
- **Given** новый пункт, появившийся в документе, **Then** он читается как `false` (ключа в overlay нет) и
  не переиспользует id другого пункта; **Given** пункт удалён из документа, **Then** его ключ в overlay
  игнорируется при чтении и не удаляется из уже сохранённой карты молча.
- **Given** экран, **Then** решения — в чистых функциях (`skipOccurrenceState`, `toggleChecklistItemState`,
  `scheduleScreenState`), разметка содержит `testID` `occurrence-list`, `occurrence-row`, `occurrence-skip`,
  `occurrence-restore`, `occurrence-skipped`, `occurrence-checklist`, `occurrence-checklist-item`,
  `occurrence-unsaved`, `calendar-empty`, `calendar-no-schedule`; статический страж проверяет разметку и
  отсутствие `shared/lib`/`heroui-native` вне разрешённых слоёв.
- **Given** гейты, **Then** 0; новых зависимостей нет; `features/*` не импортируют друг друга; `pages` не
  импортирует движки.

### E7-S8 — Сквозной сценарий, `[E7]` и отчёт эпика

**Цель.** Доказать эпик целиком одним прогоном на настоящей SQLite, `FakeTransport` и фейковом сокете:
создать расписание → изменить его на повторяющееся → получить occurrence из pull → увидеть их в календаре за
диапазон → пропустить occurrence → отметить overlay чек-листа у `CHECKLIST`+`RECURRING`. Затем записать
раздел `[E7]` в `measurements.md` и `epic-7-schedules-final-report.md`.

**Зависимости.** E7-S5, E7-S7.

**AD.** AD-30 (порядок сессии не меняется), AD-39 (без контента в логах), AD-44 (conformance), AD-50 (слои).

**Файлы и пути.** `src/test/epic7/endToEnd.test.ts` (+ `src/test/epic7/support.ts`),
`_bmad-output/implementation-artifacts/measurements.md` (новый раздел `[E7]`),
`_bmad-output/implementation-artifacts/epic-7-schedules-final-report.md`,
`src/test/__tests__/epic7Boundaries.test.ts`.

**Ключевые AC.**

- **Given** сценарий, **When** он прогоняется, **Then** на каждом шаге проверяется: команда в outbox с
  правильным `noteBaseVersion`/`baseVersion`; строка `schedules` появляется только из `SCHEDULE_UPSERT`;
  `occurrences` появляются только из `OCCURRENCE_UPSERT`/окна GET; `localDate` не меняется; `SKIPPED`
  приходит из `OCCURRENCE_UPSERT`; overlay читается только из occurrence.
- **Given** прогон, **Then** ни одна команда не отправлена дважды, `duplicate: true` не создаёт второго
  эффекта, порядок AD-30 не изменён (initial snapshot → push → pull → тикеты → Yjs-обмен → компакция),
  компакция вызывается только по DV.
- **Given** `measurements.md`, **Then** добавлен раздел `[E7]` со стендом, дословной командой, числом
  страниц/команд/результатов/occurrence в окне и медианой времени; старые разделы (§ S1–S3.4, G.1, E3H.*,
  E4-S1…S5, `E4`, `[Q1]`, `[E6]`) **не переписаны**: `git diff --numstat` по `measurements.md` даёт 0
  удалений.
- **Given** отчёт, **Then** `epic-7-schedules-final-report.md` содержит: список стори со статусом, что
  доказано и чем, числа § `[E7]`, отклонения от спины с причиной, честный перечень того, что эпик **не**
  доказывает (Q2, вариант B, R6, awareness, R2–R4, Q16-хвост, напоминания), и открытые вопросы.
- **Given** conformance, **Then** исполняются фикстуры `recurrence`, `sync`, `noteLifecycle`, `yjsSchema`;
  неисполнимые названы с причиной.
- **Given** гейты, **Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`,
  `npm run ci` — 0; `contracts/`, спина, `transport.ts`, `src/protocol/`, `package.json` без diff; новых
  зависимостей нет.

## Epic E7: инварианты и порядок

**Epic goal.** Дать расписанию и occurrence то же доверие, что E6 дал заметке: даты приходят с сервера и
никогда не пересчитываются, намерение живёт в outbox байтами, проекция — только подтверждённое, конфликт
паркует свою ветку, а состояние выполнения принадлежит occurrence, а не документу.

**Что эпик доказывает и что нет.** Доказывает: схема v6/v7 совпадает с контрактом; pull потребляет три вида
и не оставляет частично применённой страницы; `PUT_SCHEDULE`/`DELETE_SCHEDULE` уходят байтами с
`noteBaseVersion`, а `PATCH_OCCURRENCE` — с `baseVersion` occurrence и паркуется отдельно; overlay
авторитетен для recurring checklist; пользователь офлайн задаёт расписание, видит occurrence и пропускает
его. **Не доказывает:** что сервер материализует occurrence по этим правилам (это backend и фикстуры); что
удаление в Yjs подтверждено (вариант B не сделан); что чек-лист можно редактировать (R6 вне объёма); что
расписание синхронизируется между устройствами быстрее, чем следующий pull; что напоминания работают.

### Инварианты эпика (действуют на все стори)

1. **Контракт и spine неприкосновенны.** `contracts/` (включая 1.1.0 и `fixtures.yaml`),
   `ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts`, `src/protocol/`, `package.json` — без diff.
   Формы и коды — из `components['schemas']`.
2. **Даты и ID occurrence — серверные (AD-14).** Ни одной строки кода, вычисляющей дату повторения или
   `occ:v1:` id; «сегодня» — единственное допустимое вычисление даты, и только в таймзоне серии.
3. **`localDate` не пересчитывается (AD-40).** `YYYY-MM-DD` хранится и показывается как есть; инстанты —
   RFC 3339 UTC; смена TZ устройства не двигает ни одну дату.
4. **Проекция — подтверждённое (AD-24).** `schedules`/`occurrences` пишутся только из pull и окна GET;
   оптимистичной записи нет; намерение видно отдельно.
5. **Одна транзакция на страницу (AD-25, AD-30).** Изменения + `nextCursor` + `watermark` +
   `authorization_generation` — атомарно; частично применённой страницы нет; порядок сессии не меняется.
6. **Две ветки (AD-21, AD-49).** `note` (все команды с `noteBaseVersion`) и `occurrence` (все команды с
   `occurrenceId`); парковка, каскад и «одна команда за батч» — по ветке, никогда по сырому совпадению id.
7. **Байты, а не объекты (AD-29).** Payload сериализуется один раз; ретрай и рестарт берут строку; правки
   payload не существует; изменение намерения — новая команда с новым ULID.
8. **Overlay авторитетен (AD-20, AD-49).** Для `CHECKLIST`+`RECURRING` `checked` в Yjs не читается и не
   пишется; новый элемент — `false`; ID неизменяемы.
9. **Коды типизированы (AD-38).** Неизвестный `code`/enum/вид — `Unsupported`, не маппинг; `422` не
   приводит к локальной мутации.
10. **Секреты и контент не логируются (AD-39).** Только длины, счётчики, коды и время.
11. **Слои (AD-50).** Новые срезы — под первого потребителя; `pages`/`widgets` не импортируют `shared/lib`;
    `heroui-native` — только в `shared/ui`; hex — только в токенах.
12. **Одна стори — один коммит** `feat(E7-S<n>): …`. Нарезка коммитит только документы (`docs(E7): …`).
13. **Не ломать E1–E6.** Существующие тесты зелёные; переписанные ожидания названы с причиной.
14. **Новых зависимостей нет.** Календарь, datepicker, rrule, date-fns не появляются.

### Порядок реализации и зависимости

```text
E7-S1 (проекция: миграции v6/v7, репозитории, wipe)
  └── E7-S2 (pull потребляет расписания и occurrence; purge-скоуп)
        ├── E7-S3 (PUT/DELETE_SCHEDULE байтами; ветка заметки)
        │     └── E7-S4 (PATCH_OCCURRENCE; ветка occurrence; overlay авторитетен)
        │           └── E7-S7 (пропуск/возврат и overlay на экране)
        └── E7-S5 (экран расписания и конструктор повторения)
              └── E7-S6 (календарь occurrence и «сегодня» серии)
                    └── E7-S8 (сквозной сценарий, [E7], отчёт)
```

Обоснование. S1 — единственное место, где появляются таблицы; без колонок контракта ни потребление, ни
команды не проверяемы. S2 потребляет то, что уже приходит в pull: это делает расписание видимым без единой
команды и позволяет S3 ссылаться на `generation` из проекта. S3 и S4 — две ветки записи, каждая
самодостаточна: S3 меняет ветку заметки, S4 — ветку occurrence. S5 и S6 — два экрана/состояния, читающие
уже доказанный движок; S5 идёт раньше S6, потому что без расписания нечего показывать в календаре. S7
соединяет обе ветки в действиях пользователя. S8 — приёмка и числа, последняя по определению. Обратных
зависимостей нет: `depends_on` каждой стори ссылается только на предыдущие.

### Риски

1. **Клиент начнёт считать даты.** Соблазн «посчитать первые N occurrence для календаря» ломает AD-14 и
   расходится с сервером на `MONTHLY` (31-е в коротком месяце) и `WEEKLY` (нулевая неделя). Смягчение:
   инвариант 2, статический страж `occ:v1:`/rrule-импортов, фикстуры `recurrence` используются **только** как
   проверка формы.
2. **`localDate` «переедет» при смене TZ.** Любой `Date`-парсинг в пути хранения сдвигает дату. Смягчение:
   AC «побайтово та же строка» + тест с двумя таймзонами.
3. **Ветки смешаются.** Если `entity_id` для `PATCH_OCCURRENCE` станет `noteId` или если коалесценция
   останется «по типу», команда расписания может уехать с устаревшей `noteBaseVersion`. Смягчение: AR4,
   AC S3 на замены и AC S4 на независимую парковку.
4. **Оптимистичная запись в `schedules`.** «Показать сразу» соблазнительно, но делает проекцию ложью и
   ломает guard по `generation`. Смягчение: AC S3 «`APPLIED` меняет только outbox» и AC S5 «не подтверждено»
   как отдельное состояние.
5. **Частично применённая страница.** Курсор уехал вперёд появления occurrence. Смягчение: AC S2 с
   инъекцией ошибки.
6. **`Intl` без `timeZone`.** Hermes без полного ICU бросает на любой зоне; «исправить» это пересчётом в TZ
   устройства запрещено. Смягчение: AC S5/S6 на честную деградацию и различение «зона неверна» и «рантайм
   не умеет».
7. **Overlay утечёт в Yjs.** Соблазн «поставить `checked` в документе» ломает AD-20 и создаёт второй
   источник. Смягчение: AC S4/S7 «Yjs не пишется вовсе» + статический страж на запись `checked`.
8. **Новый срез ради одного потребителя.** `fsd/insignificant-slice` будет ругаться. Смягчение: точечное
   снятие правила на срез с причиной в `steiger.config.ts`, а не отключение правила на слой (прецедент —
   `features/create-note`/`delete-note` в E6-S8).
9. **Миграции на существующей базе.** v6/v7 обязаны применяться к базе E1–E6 с данными. Смягчение: AC S1 на
   `LATEST_SCHEMA_VERSION`, `PRAGMA` и тест миграции с непустыми `notes`/`yjs_*`/`outbox`.
10. **`purge` тихо перестанет чистить.** После появления таблиц старое «у них нет локальных таблиц» станет
    ложью и данные отозванного workspace останутся на устройстве. Смягчение: AC S2 на скоуп и счётчики.
11. **Двойной путь записи occurrence.** Окно GET и страница pull могут писать по-разному. Смягчение: одна
    транзакционная функция (AR8) и тест «обе дороги дают одинаковый результат».
12. **Числа вместо замера.** «Примерно столько occurrence» — не число. Смягчение: AC S8 требует стенд,
    дословную команду и медиану, а отсутствие числа называет, а не оценивает.

## Приложение A. Числа и факты, которые эпик не выдумывает

| Что | Значение | Где живёт |
| --- | --- | --- |
| `interval` | 1…365 | `Recurrence` (`openapi.yaml`) |
| `count` | 1…10000 | `Recurrence.end` |
| `timezone` | строка 1…64 символа | `Schedule.timezone`, `PutScheduleValue` |
| `weekdays` | `MO,TU,WE,TH,FR,SA,SU`, `uniqueItems`, обязательны только для `WEEKLY` (minItems 1), запрещены для `DAILY`/`MONTHLY` | `Recurrence` (`allOf if/then/else`) |
| `end` | `{untilDate}` включительно \| `{count}` (count включает пропущенные) \| `null` | `Recurrence` |
| Семантика периода | `MONTHLY` держит день старта и пропускает месяцы без него; `WEEKLY` — недели с понедельника, нулевая содержит `startDate`, подходят только индексы, кратные `interval`, даты до `startDate` исключены | `Recurrence.description` — **серверная** семантика, клиент её не реализует |
| `occurrence.id` | `^occ:v1:[0-9A-HJKMNP-TV-Z]{26}:[1-9][0-9]*:[0-9]{4}-[0-9]{2}-[0-9]{2}$` | `Occurrence.id`, `PatchOccurrenceCommand.occurrenceId` |
| `occurrenceId` в пути PATCH | 10…128 символов | `openapi.yaml` `/occurrences/{occurrenceId}` |
| `checklistState` | обязателен ⇔ `noteType = CHECKLIST` и `scheduleKind = RECURRING`; иначе запрещён | `Occurrence.allOf` |
| `PatchOccurrenceRequest` | `version` обязателен, `minProperties: 2` | `openapi.yaml` |
| `OccurrenceMutableFields` | `minProperties: 1` | `openapi.yaml` |
| `PUT_SCHEDULE` | `noteBaseVersion` = `Note.version`; успех **продвигает** `Note.version`; при замене `id` равен существующему неизменяемому id расписания, сервер инкрементирует `generation` | `/notes/{noteId}/schedule` description |
| `DELETE_SCHEDULE` | `noteBaseVersion` в query (REST) / в payload (команда) | `/notes/{noteId}/schedule` |
| Коды | `409` `METADATA_CONFLICT` (с `MetadataConflict`), `422` `VALIDATION_FAILED` (overlay запрещён или неизвестный item id), `410` `GONE`, `404` `NOT_FOUND` | `Problem`, `ValidationProblem`, `MetadataConflictProblem` |
| `TOMBSTONE.entityType` | `NOTE \| SCHEDULE \| OCCURRENCE` | `TombstoneChange` |
| Батч push: спина / контракт | **50** / 100 (`maxItems`) | AD-30; `/sync/push` |
| Страница pull: по умолчанию / максимум | **200** / 500 (`limit`) | `/sync/pull` |
| Лимиты контента | документ `524 288`, апдейт `921 600`, кадр `1 048 576`, awareness `16 384` | `sync-core.json`, `PROTOCOL_LIMITS` |
| Дебаунс заголовка | `300` мс | AD-26, `TITLE_DEBOUNCE_MS` |
| Повтор принципала / backoff / ping | `5 000` / `250…30 000` / `25 000` мс | AD-33, `PRINCIPAL_RETRY_MS`, `shared/config/realtime.ts` |
| Фикстуры `recurrence` | 3 трассы: `WEEKLY` interval 2 + `weekdays [MO]`; `MONTHLY` interval 1 + `count 4`; `DAILY` interval 2 + `untilDate` включительно | `contracts/fixtures.yaml` |
| Схема клиента до эпика | v1 `notes`/`sync_state`, v2 `yjs_snapshot`, v3 `yjs_updates`, v4 `outbox`, v5 `access_revocations` | `migrations/0001…0005` |
| Схема после эпика | +v6 `schedules` (6 колонок), +v7 `occurrences` (9 колонок) | этот эпик |
| Проекция сейчас | `SCHEDULE_UPSERT`/`OCCURRENCE_UPSERT` → `classified`; `TOMBSTONE.entityType ≠ NOTE` → `classified` | `changes.ts:229–234, 276–278` |
| Outbox сейчас | 3 типа команд; `deriveEntityId` на остальных бросает `OUTBOX_UNSUPPORTED_COMMAND` | `outbox/types.ts:87–106, 220–232` |
| Замер, на который опирается формат § `[E7]` | § `[E6]`: 2 страницы снапшота, 1 батч / 4 команды, 3 страницы pull, 1 тикет, 1 компакция, медиана 22,64 мс | `measurements.md` § `[E6]` |
| Baseline нарезки | `1b53b7824c724137cc35e771d8a0ec1c3ebc564b` | `git rev-parse HEAD` |

## Приложение B. Что остаётся вне объёма

1. **Q2 — серверная чистка `Y.Doc`, надгробия и клиентский rebase.** Расписание не создаёт структур в
   документе и на объём контента не влияет; rebase — решение уровня generation (AD-35), а не расписания.
2. **Durable delete set (вариант B, контракт 1.2.0).** Новый носитель доказательства для удалений в Yjs;
   `localDate` и occurrence к нему отношения не имеют, а без контракта 1.2.0 подтверждение недостижимо.
3. **Редактор checklist (R6).** Добавление, удаление, переименование пунктов и схема элемента `items` —
   отдельный эпик; E7 читает существующие пункты и пишет только overlay.
4. **Awareness и курсоры соавторов.** Протокол поддерживает, UI не делается; R7 — про сходимость.
5. **Workspace, участники, приглашения, роли (R2–R4).** Онлайн-мутации AD-48 и экраны; локальных таблиц в
   E7 нет и не создаётся.
6. **Уборка Q16-хвоста** (кракозябры `transport.ts`, пакеты шаблона Expo). Правка `transport.ts` запрещена
   границей эпика; уборка — отдельная работа перед следующим нативным релизом.
7. **Напоминания и push по расписанию.** В спине Deferred: нет канала и семантики доставки; фоновая
   синхронизация не вводится (триггеры — foreground/сессия/локальный коммит/жест).
8. **Перенос расписания на другую заметку, «серии» между заметками, массовые операции** — контракт 1.1.0
   этого не описывает.
9. **HTTP-мутации расписания напрямую из экрана.** `PUT`/`DELETE /notes/{noteId}/schedule` и
   `PATCH /occurrences/{id}` существуют в контракте, но в этом клиенте намерение идёт **только** через
   outbox (R8, AD-29): второй путь записи запрещён, иначе offline-редактирование станет невозможным.
10. **Логирование контента, `checklistState`, payload, base64, тикетов и токенов.**
11. **Приёмка на устройстве.** E7 доказывается на хосте, настоящей SQLite и `FakeTransport`; отдельный
    прогон на эмуляторе — по требованию, а не по умолчанию.

## Validation summary (шаг 4 скилла)

| Проверка | Результат |
| --- | --- |
| Каждый FR1–FR10 покрыт хотя бы одной стори | Да: FR Coverage Map, пустых ячеек нет |
| NFR1–NFR10 покрыты | Да: гейты, тесты без сети, границы, числа, слои, стенд, честность — в AC каждой стори |
| AR1–AR10 покрыты | Да: таблица покрытия AR |
| Нет forward-зависимостей | Да: S1 → S2 → {S3 → S4 → S7, S5 → S6 → S7} → S8; `depends_on` ссылается только на предыдущие |
| S1 — фундамент и не оставляет полу-расписания | Да: таблицы, guard, wipe и purge появляются до потребления |
| Каждая стори самодостаточна и оставляет репозиторий зелёным | Да: свои AC, файлы, команды; движок проверяется отдельно, UI приходит позже |
| AC не ослаблены против спины и контракта | Да: серверные даты и ID, `localDate` без пересчёта, две ветки, overlay, `Unsupported`, `422` |
| Числа совпадают с контрактом/спиной/замерами | Да: 1…365, 1…10000, 1…64, 50/100, 200/500, лимиты контента; новых чисел нет |
| Объём не шире контракта 1.1.0 | Да: `PUT_SCHEDULE`/`DELETE_SCHEDULE`/`PATCH_OCCURRENCE`, `GET /occurrences`; напоминания и перенос названы вне объёма |
| Новых зависимостей и правок контракта нет | Да: инвариант 1 и 14 |
| Старые ожидания, которые обязаны измениться, названы | Да: `changes.ts` (три вида перестают быть `classified`), `purge.ts` (скоуп `SCHEDULE`/`OCCURRENCE`), `outbox/types.ts` (типы команд), `coalesce.ts`/`batch.ts` (ветки), `storage` public API |
| Starter template | Не применяется: приложение собрано эпиками 1–6 |
| Никакого кода в нарезке | Да: только `epics.md` и восемь файлов стори |
| UX | UX-контракта нет; UX-DR не выводятся; экраны описаны состояниями и `testID`, а не макетами |
| Долги названы честно | Да: Приложение B, пункты 1–6 (Q2, вариант B, R6, awareness, R2–R4, Q16) |

Меню шага 4 взято как **C** (автономный режим задачи). `workflow.on_complete` пуст. Следующий навык по
каталогу — `bmad-sprint-planning`; эта нарезка его не запускает.
