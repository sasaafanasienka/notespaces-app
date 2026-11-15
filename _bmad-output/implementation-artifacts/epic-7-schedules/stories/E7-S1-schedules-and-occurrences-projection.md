---
story: E7-S1
epic: E7
title: "Расписания и occurrence в проекции: миграции v6/v7, репозитории, wipe"
status: done
baseline_commit: 1b53b7824c724137cc35e771d8a0ec1c3ebc564b
depends_on: []
ad: [AD-14, AD-21, AD-25, AD-40, AD-46, AD-50]
requirements: [FR1, FR10, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, AR1, AR2, AR3, AR6, AR9]
---

# E7-S1 — Расписания и occurrence в проекции: миграции v6/v7, репозитории, wipe

## Цель

Сделать расписание и occurrence **частью проекции**, а не классифицируемым шумом. Сегодня в клиенте нет ни
одной таблицы под них: `LATEST_SCHEMA_VERSION = 5`, `SESSION_SCOPED_TABLES` знает шесть таблиц, а
`SCHEDULE_UPSERT`/`OCCURRENCE_UPSERT`/`TOMBSTONE` с `entityType !== 'NOTE'` считаются и выбрасываются
(`src/shared/lib/sync/changes.ts:229–234, 276–278`). Эта стори добавляет ровно две таблицы в форме контракта
1.1.0 и репозитории, которые умеют их читать, — и ничего больше: ни потребления из pull, ни команд.

Три правила, которые фиксируются именно здесь, потому что позже их нарушить уже нельзя:

1. **`localDate` — строка, а не дата.** `YYYY-MM-DD` хранится и возвращается теми же байтами; ни `Date.parse`,
   ни форматирование в таймзону устройства в пути записи и чтения не участвуют (AD-40). Иначе дата
   «переедет» при поездке, и никакой последующий код это не исправит.
2. **`occurrence.id` — серверная строка.** `occ:v1:<ULID>:<generation>:<YYYY-MM-DD>` формирует сервер;
   клиент хранит её дословно и никогда не собирает (AD-14). Соблазн «собрать id из scheduleId и даты» —
   ровно то, что запрещено: у клиента нет права знать правило.
3. **Миграции только вперёд.** v6 и v7 добавляются в `MIGRATIONS` и применяются к базе, в которой уже есть
   данные E1–E6; ни одна существующая строка не меняется и не теряется (AD-25).

## User story

Как пользователь, я хочу, чтобы дата, которую сервер назначил моей заметке, лежала на устройстве и
переживала перезапуск и смену часового пояса, — чтобы приложение не придумывало даты и не показывало мне
другой день после перелёта.

## Acceptance Criteria

**AC1 — Схема v6 и v7 совпадает с контрактом, миграции только вперёд.**
**Given** чистая база,
**When** применяются миграции v1→v7,
**Then** `PRAGMA table_info('schedules')` возвращает ровно колонки `id`, `note_id`, `generation`,
`start_date`, `timezone`, `recurrence` (6), а `PRAGMA table_info('occurrences')` — ровно `id`, `note_id`,
`schedule_id`, `note_type`, `schedule_kind`, `local_date`, `status`, `checklist_state`, `version` (9),
**And** `LATEST_SCHEMA_VERSION === 7`, версии в `MIGRATIONS` идут подряд без дырок, `down`-миграций нет,
**And** типы колонок соответствуют смыслу контракта: `generation`/`version` — целые ≥ 1, `recurrence` и
`checklist_state` — текст JSON (или `NULL`), `start_date`/`local_date` — текст,
**And** индекс для чтения диапазона существует: `occurrences (note_id, local_date, id)` и
`schedules (note_id)` — второй нужен, чтобы «расписание заметки» не читалось полным сканом.

**AC2 — Миграции применяются к базе с данными E1–E6.**
**Given** база, в которой есть строки `notes`, `yjs_snapshot`, `yjs_updates`, `sync_state`, `outbox` и
`access_revocations`,
**When** применяются v6 и v7,
**Then** ни одна существующая строка не меняется и не исчезает (сравнение `COUNT(*)` и дайджеста до/после),
**And** повторный `applyMigrations` — no-op, а база с версией выше 7 отвергается существующим
`SchemaNewerThanAppError`, а не «чинится».

**AC3 — `localDate` хранится и возвращается как есть.**
**Given** `Occurrence` из ответа сервера с `localDate: '2026-10-25'` и расписание с `timezone:
'Pacific/Kiritimati'`,
**When** строка пишется и читается при таймзоне устройства `Europe/Warsaw`,
**Then** прочитанное значение — та же строка `'2026-10-25'`, и это проверяется побайтовым сравнением,
**And** в пути записи и чтения нет ни `Date.parse`, ни `new Date(...)`, ни `toISOString`, ни
`toLocaleDateString`: `Select-String` по новым файлам репозиториев не находит этих вызовов,
**And** то же верно для `start_date` расписания.

**AC4 — `occurrence.id` хранится дословно и нигде не синтезируется.**
**Given** `Occurrence.id = 'occ:v1:01K8E9J6DGNQ4X2ZH4T7W3C5YM:1:2026-10-19'`,
**When** строка пишется в `occurrences`,
**Then** `id` сохраняется дословно и читается дословно; репозиторий не принимает отдельно `scheduleId`+дату
вместо готового id,
**And** во всём `src` строка `occ:v1:` встречается только в тестах и в одном месте — валидаторе формы
(который появится в E7-S2/E7-S6); места, где id **строится** (конкатенация с `scheduleId`, `localDate`,
`generation`), нет — проверяется `Select-String` и тестом границ,
**And** `schedule_id`, `note_id` и `local_date` пишутся из полей ответа, а не разбираются из `id`.

**AC5 — Репозитории: расписание заметки и диапазон occurrence.**
**Given** строки в обеих таблицах,
**When** читается расписание заметки,
**Then** возвращается `Schedule | null` из контракта (`id`, `noteId`, `generation`, `startDate`, `timezone`,
`recurrence`), `recurrence` — объект `Recurrence` или `null`, без нормализации и без «приведения» правила,
**And** **Given** диапазон `from`/`to` в форме `YYYY-MM-DD`, **Then** `occurrences` читаются как
`local_date BETWEEN from AND to` в порядке `local_date ASC, id ASC`, границы включительно, строки других
`note_id` не попадают, а сравнение строковое (проверено тестом с `from > to`, который даёт пустой список, а
не ошибку),
**And** `status` и `note_type`/`schedule_kind` читаются как есть: неизвестное значение enum не маппится в
известное (AD-38), а возвращается как есть для типизированного `Unsupported` на слое выше.

**AC6 — Wipe сессии чистит обе таблицы.**
**Given** строки `schedules` и `occurrences`,
**When** вызывается `wipeSessionData`,
**Then** `SESSION_SCOPED_TABLES` содержит `schedules` и `occurrences` (обе добавлены, ни одна прежняя не
удалена), после wipe обе таблицы пусты,
**And** wipe остаётся одной эксклюзивной транзакцией и по-прежнему сбрасывает fence после успеха, а не до,
**And** `AD-37` не переоткрывается: список таблиц — единственное место, где перечислены пользовательские
данные, второго списка не появляется.

**AC7 — Границы, слои, гейты.**
**Given** полный прогон,
**When** гоняют гейты,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** `contracts/` (включая 1.1.0 и `fixtures.yaml`), `ARCHITECTURE-SPINE.md`,
`src/shared/api/transport.ts`, `src/protocol/`, `package.json` — без diff; новых зависимостей нет,
**And** правки живут в `shared/lib/storage` и `shared/lib/session`; ни `pages`, ни `widgets` не начинают
импортировать `shared/lib`, новых срезов эта стори не создаёт (AD-50),
**And** в логах и в отчёте нет содержимого `recurrence`/`checklist_state` как контента: только `noteId`,
`scheduleId` и счётчики (AD-39).

## Файлы/пути

- `src/shared/lib/storage/migrations/0006_schedules.ts` — новый: `CREATE TABLE schedules` + индекс
  `schedules (note_id)`; `up` без `down`.
- `src/shared/lib/storage/migrations/0007_occurrences.ts` — новый: `CREATE TABLE occurrences` + индекс
  `(note_id, local_date, id)`.
- `src/shared/lib/storage/migrations/index.ts` — регистрация v6/v7; `LATEST_SCHEMA_VERSION` становится 7
  автоматически (`reduce` уже считает максимум).
- `src/shared/lib/storage/repositories/schedulesRepository.ts` — новый: `readScheduleByNote`,
  `upsertSchedule` (используется в E7-S2, здесь только объявляется вместе с чтением — чтобы у каждой
  функции был потребитель, в S1 потребитель — тест; `upsert` добавляется в S2 вместе с вызовом), `ScheduleRow`
  ↔ `Schedule`.
- `src/shared/lib/storage/repositories/occurrencesRepository.ts` — новый: `listOccurrencesInRange`,
  `readOccurrence`, маппинг строки в `Occurrence` контракта.
- `src/shared/lib/storage/index.ts` — публичный API среза: две новые функции чтения и типы.
- `src/shared/lib/session/wipe.ts` — `SESSION_SCOPED_TABLES` += `schedules`, `occurrences`.
- `src/shared/api/types.ts` — алиасы `Schedule`, `ScheduleValue`, `Recurrence`, `Occurrence`,
  `OccurrenceMutableFields` поверх `components['schemas']` (второй копии форм быть не должно, AR6).
- Тесты: `src/shared/lib/storage/migrations/__tests__/migrations.test.ts` (v6/v7, `PRAGMA`, данные E1–E6),
  `repositories/__tests__/schedulesRepository.test.ts`, `repositories/__tests__/occurrencesRepository.test.ts`
  (диапазон, порядок, `localDate` без пересчёта), `src/shared/lib/session/__tests__/wipe.test.ts`
  (+ обе таблицы).

**Где именно сегодняшнее поведение отсутствует (проверено по коду):**

- `src/shared/lib/storage/migrations/index.ts:26–32` — зарегистрированы ровно v1…v5; `LATEST_SCHEMA_VERSION`
  считается из этого списка (`:35–38`), то есть 5.
- `src/shared/lib/storage/migrations/0001_init.ts:18–40` — `notes` и `sync_state`; таблиц расписаний нет ни в
  одной миграции.
- `src/shared/lib/session/wipe.ts:34–41` — `SESSION_SCOPED_TABLES` = `notes`, `yjs_snapshot`, `yjs_updates`,
  `sync_state`, `outbox`, `access_revocations`.
- `src/shared/api/types.ts` — ни одного алиаса `Schedule`/`Occurrence`; `components['schemas']` уже содержит
  нужные формы (`Schedule`, `Occurrence`, `Recurrence`, `PutScheduleValue`, `OccurrenceMutableFields`), значит
  генерировать и дублировать нечего.
- `src/shared/lib/sync/changes.ts:229–234, 276–278` — три вида намеренно `classified`; эта стори их **не**
  трогает, потребитель появляется в S2.

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/shared/lib/storage
npx vitest run src/shared/lib/session/__tests__/wipe.test.ts
npx vitest run
npm run ci
```

Схема и колонки (AC1, AC2):

```text
Select-String -Path src\shared\lib\storage\migrations\*.ts -Pattern "CREATE TABLE|CREATE INDEX|version:"
Select-String -Path src\shared\lib\storage\migrations\index.ts -Pattern "LATEST_SCHEMA_VERSION|migration0006|migration0007"
```

Даты и ID не пересчитываются (AC3, AC4):

```text
Select-String -Path src\shared\lib\storage\repositories\*.ts -Pattern "Date.parse|new Date|toISOString|toLocaleDateString"
Select-String -Path src -Pattern "occ:v1:" -Include *.ts,*.tsx
```

Первая команда обязана быть пустой; вторая — находить только тесты (и позже один валидатор).

Wipe (AC6):

```text
Select-String -Path src\shared\lib\session\wipe.ts -Pattern "SESSION_SCOPED_TABLES" -Context 0,10
```

Диф границ:

```text
git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
```

## Вне объёма

Потребление `SCHEDULE_UPSERT`/`OCCURRENCE_UPSERT`/`TOMBSTONE` — E7-S2 (здесь `changes.ts` не меняется).
Команды расписаний и occurrence — S3/S4. Любой UI — S5–S7. Окно `GET /notes/{noteId}/occurrences` — S6.
Пересчёт или форматирование `localDate` — запрещено навсегда (AD-40), а не «отложено». Новые колонки сверх
объявленных, `CHECK`-ограничения на enum (неизвестное значение обязано сохраниться, AD-38), `PRAGMA
foreign_keys` (ссылочная целостность — на репозиториях, AD-25). Правки `contracts/`, спины, `transport.ts`,
`src/protocol/`, `package.json`. Новые зависимости. Срезы `entities/schedule`/`entities/occurrence` — S5/S6,
и только под первого потребителя (AD-50).

Долги, которые эта стори **не** закрывает и не прячет: Q2 (серверная чистка `Y.Doc` и клиентский rebase) —
другой уровень, расписание не создаёт структур в документе; durable delete set (вариант B, контракт 1.2.0) —
носитель доказательства для удалений в Yjs; редактор checklist (R6) — другая схема и другой UI, здесь
появляется только хранилище состояния; awareness — протокол умеет, UI не делается; workspace и участники
(R2–R4) — онлайн-мутации AD-48 и своих таблиц не получают; уборка Q16-хвоста (`transport.ts`, пакеты
шаблона) — отдельная работа перед нативным релизом.

## Ссылки на AD

- **AD-14** — серия и occurrence: расписание и даты occurrence не пересчитываются на клиенте, ID occurrence
  формирует сервер. Здесь это превращается в правило хранения: `localDate` — строка, `id` — дословно.
- **AD-21** — версия расписания в агрегате заметки: отдельной версии расписания нет, есть `generation`
  (растёт на сервере) и `Note.version` (растёт за metadata-мутацию). Схема обязана хранить `generation`,
  потому что это единственный guard для повторной доставки.
- **AD-25** — одно хранилище, одна транзакция, миграции только вперёд; ссылочная целостность на
  репозиториях, а не на `PRAGMA foreign_keys`.
- **AD-40** — дата считается в таймзоне серии; `localDate` — `YYYY-MM-DD` в этой зоне, инстанты — RFC 3339
  UTC; «сегодня» — от таймзоны серии (S6).
- **AD-46** — корзина и retention: `purgeAfter` показывается, а не вычисляется; таблицы расписания не
  вводят своего окна и своего таймера.
- **AD-50** — слои: хранилище — движок `shared/lib/storage`, публичный API через `index.ts`, срезы
  сущностей появляются только под потребителя.

## Задачи (чеклист)

- [x] `0006_schedules.ts`: `CREATE TABLE schedules` (6 колонок контракта) + индекс `(note_id)`.
- [x] `0007_occurrences.ts`: `CREATE TABLE occurrences` (9 колонок контракта) + индекс
      `(note_id, local_date, id)`.
- [x] Регистрация v6/v7 в `MIGRATIONS`; `LATEST_SCHEMA_VERSION` = 7; тест «версии подряд, без дырок».
- [x] Тест миграции на базе с данными E1–E6: строки не изменились, повтор — no-op.
- [x] `occurrencesRepository`: `listOccurrencesInRange` (включительно, порядок `local_date, id`, строковое
      сравнение), `readOccurrence`; маппинг в `Occurrence` контракта без нормализации.
- [x] `schedulesRepository`: `readScheduleByNote`; маппинг в `Schedule`; `recurrence` — `Recurrence | null`.
- [x] Тест «`localDate` и `startDate` не пересчитываются при другой таймзоне устройства» (побайтово).
- [x] Тест-страж: `occ:v1:` не строится в `src` (кроме тестов и будущего валидатора).
- [x] `SESSION_SCOPED_TABLES` += `schedules`, `occurrences`; тест wipe на непустых таблицах.
- [x] Публичный API `storage`: новые функции и типы; у каждой есть потребитель (тест или S2).
- [x] Гейты 0; границы без diff. Коммит `feat(E7-S1): …` делает разработчик стори.

## Отчёт по сборке

**Итог.** Схема клиента доведена до v7: `schedules` (v6) и `occurrences` (v7) существуют ровно в форме
`Schedule`/`Occurrence` контракта 1.1.0, читаются двумя репозиториями и входят в wipe сессии. Ни одной
оптимистичной записи в проекцию, ни одной вычисленной даты повторения и ни одного собранного
`occ:v1:` идентификатора не появилось.

### Что изменено

- `src/shared/lib/storage/migrations/0006_schedules.ts` — `schedules` (6 колонок контракта) + `idx_schedules_note`.
- `src/shared/lib/storage/migrations/0007_occurrences.ts` — `occurrences` (9 колонок контракта) + `idx_occurrences_note_date (note_id, local_date, id)`.
- `src/shared/lib/storage/migrations/index.ts` — регистрация v6/v7; `LATEST_SCHEMA_VERSION` = 7 (по-прежнему
  считается из реестра, а не пишется числом).
- `src/shared/lib/storage/repositories/schedulesRepository.ts` — `readScheduleByNote`, `ScheduleRow`,
  маппинг в `Schedule`; `recurrence` — `Recurrence | null` без нормализации; `start_date` возвращается
  строкой байт-в-байт.
- `src/shared/lib/storage/repositories/occurrencesRepository.ts` — `listOccurrencesInRange` (`BETWEEN`,
  порядок `local_date ASC, id ASC`, границы включительно, `from > to` → `[]`), `readOccurrence` по
  готовому серверному id, `OccurrenceRecord`, `checklistState` — необязательное поле контракта (нет
  ключа, а не `null`).
- `src/shared/lib/storage/index.ts` — публичный API: `readScheduleByNote`, `listOccurrencesInRange`,
  `readOccurrence`, `type OccurrenceRecord`.
- `src/shared/lib/session/wipe.ts` — `SESSION_SCOPED_TABLES` += `schedules`, `occurrences`; wipe остаётся
  одной эксклюзивной транзакцией, fence сбрасывается после успеха.
- `src/shared/api/types.ts` и `src/shared/api/index.ts` — алиасы `Schedule`, `ScheduleValue`, `Recurrence`,
  `Occurrence`, `OccurrenceMutableFields` поверх `components['schemas']` (второй копии форм нет, AR6).
- Тесты: `migrations/__tests__/migrations.test.ts` (+3 теста и правки ожиданий),
  `repositories/__tests__/schedulesRepository.test.ts` (10 тестов),
  `repositories/__tests__/occurrencesRepository.test.ts` (16 тестов, включая два статических стража),
  `session/__tests__/wipe.test.ts` (+1 тест атомарности wipe), а также правки ожиданий в
  `storage/db/__tests__/openAppDatabase.test.ts`, `test/__tests__/testInfrastructure.test.ts`,
  `content/compaction/__tests__/deleteSetRow.test.ts`,
  `repositories/__tests__/notesRepository.test.ts`.
- Evidence: `_bmad-output/implementation-artifacts/evidence/E7-S1-projection-gates.txt` (дословные команды,
  выводы и границы).

### Числа гейтов

| Гейт | Результат |
| --- | --- |
| `npx tsc --noEmit` | код 0, вывод пуст |
| `npx oxlint` | код 0, «Found 0 warnings and 0 errors» (419 файлов) |
| `npx steiger ./src` | код 0, «No problems found!» |
| `npx vitest run src/shared/lib/storage` | 8 файлов / 105 тестов, все зелёные |
| `npx vitest run src/shared/lib/storage/repositories` | 3 файла / 57 тестов, все зелёные |
| `npx vitest run src/shared/lib/session/__tests__/wipe.test.ts` | 1 файл / 5 тестов, все зелёные |
| `npx vitest run` | **159 файлов / 1780 тестов**, все зелёные (новых тестов 30) |
| `npm run ci` | код 0 (typecheck + lint + steiger + test) |
| границы `git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json` | пусто |

Стенд: Windows, PowerShell 5.1, Node v22.23.4, `node:sqlite` (настоящая SQLite в тестах), npx vitest 5.1.0;
сети нет (`globalThis.fetch`/`WebSocket` бросают), WebView не поднимается.

### Переписанные старые ожидания (и почему)

1. `storage/db/__tests__/openAppDatabase.test.ts` (4 места): `schemaVersion`/`user_version` 5 → 7.
   Причина: `LATEST_SCHEMA_VERSION` вырос до 7 по AC1; поведение `openAppDatabase` (одно соединение,
   повтор после отказа, отвергнутая схема) не менялось.
2. `test/__tests__/testInfrastructure.test.ts`: версия 5 → 7 и список таблиц 6 → 8.
   Причина: `openTestDatabase` доводит базу до последней версии, а v6/v7 добавляют две таблицы.
3. `session/__tests__/wipe.test.ts`: `SESSION_SCOPED_TABLES` 6 → 8 (AC6), заголовок «six user tables» →
   «eight», версия 5 → 7. Причина: обе новые таблицы — пользовательские данные (AD-37).
4. `migrations/__tests__/migrations.test.ts`: «lands on schema version 5» → 7, список таблиц, имена
   миграций (+`schedules`, `occurrences`), `supportedVersion` 5 → 7, `LATEST_SCHEMA_VERSION` 5 → 7,
   тест «upgrades a v4 … to v5» → «to the latest schema». Причина: версия схемы — предмет стори.
   Дополнительно усилено ожидание «версии подряд»: раньше проверялись только рост и уникальность, теперь
   явно `versions[i] === i + 1` (задача «без дырок»).
5. `content/compaction/__tests__/deleteSetRow.test.ts`: AC8 E5-S1 перечислял **все** файлы миграций;
   список вырос на v6/v7. Утверждение AC8 сохранено и усилено: новые миграции проверяются по содержимому
   на отсутствие `yjs_updates`/`yjs_snapshot`, то есть «под DS-строку миграции нет» доказано, а не
   подразумевается.
6. `repositories/__tests__/notesRepository.test.ts`: публичный API среза вырос на три читателя; тест
   перечисляет ключи, поэтому список обновлён с причиной.

### Отклонения и принятые решения

1. **`upsertSchedule` не реализован.** В разделе «Файлы/пути» он назван, но там же сказано «upsert
   добавляется в S2 вместе с вызовом», а AC5 и чеклист требуют только чтение. Функция без потребителя
   противоречит правилу среза («ничего на будущее»); строки в S1 пишет только подтверждение сервера
   (S2/S6), поэтому писателя в этой стори нет.
2. **`src/shared/api/index.ts` затронут** сверх списка «Файлы/пути» (там назван только `types.ts`): без
   ре-экспорта алиасов публичный API среза неполон, а двигатели импортируют именно его
   (`from '../../../api'`). Правка — пять строк экспорта, второй формы не появляется.
3. **`purge.ts` не изменён.** Это граница стори (`changes.ts` и purge — E7-S2). После появления таблиц
   утверждение purge «у `SCHEDULE`/`OCCURRENCE` нет локальных таблиц» временно устарело; долг записан в
   `deferred-work.md` и закрывается AC E7-S2 (`invalidates: SCHEDULE|OCCURRENCE` чистит обе таблицы).
4. **Схема против ER-скетча спины.** В `ARCHITECTURE-SPINE.md` (mermaid `erDiagram`) у `OCCURRENCE`
   семь колонок и `checklist_state_json`, а сущности `SCHEDULE` в скетче нет вовсе. Реализованы девять
   колонок `Occurrence` контракта (`note_type`, `schedule_kind`, `checklist_state`), как требует FR1/AC1
   эпика: без `note_type`/`schedule_kind` нельзя решить авторитетность overlay (AD-20, AD-49), без
   `generation` — удержать доставку (AD-21). Скетч неполон по построению (не описывает и `SCHEDULE`),
   источник форм — контракт и эпик. Спина и контракт не редактировались.
5. **`baseline_commit` во frontmatter — `1b53b782`**, как его поставила нарезка. Диф и evidence считаны от
   HEAD на входе стори (`2ae7f17`): коммит нарезки `docs(E7)` — документы и к изменению этой стори не
   относится; значение `baseline_commit` по правилу шага 3 сохранено и не перезаписано.
6. **Порог ≥ 1 у `generation`/`version`** — семантика контракта, а не `CHECK` (AD-38: значение вне
   контракта ловит валидатор ответа, а не отказ вставки). Названо в комментариях миграций.

## Review Triage Log

Автономный режим: субагенты-ревьюеры недоступны (глубина делегирования исчерпана, `subagent`/`fork`
запрещены в этой сессии). По разрешённой замене три слоя — content (blind hunter), edge-case (path
tracer) и verification-gap — пройдены саморевью по их инструкциям (`review-prompts/*`), диф —
`e7s1-b8c0e730f1304ca3915cb0b1dc863e60.patch` (98 КБ; порог blind hunter N = min(floor(sqrt(98)+1), 10) =
10 находок). HALT не выполнялся: находки разобраны и записаны здесь. Все вердикты — из проверки кода, а
не из формулировки находки.

| # | Слой | Находка | Вердикт | Решение |
| --- | --- | --- | --- | --- |
| 1 | verification-gap | Статические стражи (`occ:v1:` и запрет дат) могли проходить **вхолостую**: при неверно вычисленном корне список файлов пуст, находок нет, тест зелёный | `medium` | patch: добавлены анти-вакуумные проверки — `sources.length > 100`, наличие `src/shared/lib/storage/index.ts`, наличие обоих новых файлов репозиториев в списке. Проверено: ослабление корня теперь валит тест |
| 2 | edge-case | `OccurrenceRecord.checklistState` был `null` при отсутствии поля, хотя контракт объявляет поле необязательным, а `null` не разрешает: запись не подставлялась туда, где ждут `Occurrence`, и «форма контракта» была ложной | `medium` | patch: ключ отсутствует, когда колонка `NULL`; тип — контрактный необязательный; тест проверяет `not.toHaveProperty('checklistState')` и присваивание `occurrence.checklistState` в `Occurrence['checklistState']` (при `null` это не собралось бы) |
| 3 | verification-gap | AC6 требует «wipe — одна эксклюзивная транзакция», но ни один тест не доказывал откат: существующий тест проверял только успешное удаление | `low` | patch: тест с падением второго `DELETE` внутри транзакции — проверяет откат `notes`/`schedules` и что fence сбрасывается только после успеха |
| 4 | blind-hunter | `SCHEDULE_COLUMNS`/`OCCURRENCE_COLUMNS` экспортировались наружу без потребителя — лишняя публичная поверхность среза | `low` | patch: `export` убран; константы остались деталью модуля (списки колонок для `SELECT`) |
| 5 | edge-case | После появления таблиц `purge.ts` не чистит их при `ACCESS_REVOKED` с `invalidates: SCHEDULE/OCCURRENCE`, а его комментарий утверждает обратное — данные отозванного workspace остаются на устройстве | `medium` | defer: стори прямо оставляет `changes.ts`/purge в S2, и AC E7-S2 это уже требует; правка здесь нарушила бы границу («Вне объёма»). Запись в `deferred-work.md` называет владельца и окно |
| 6 | edge-case | `readScheduleByNote` при двух строках на заметку «скрывает» дубль выбором `ORDER BY generation DESC, id ASC LIMIT 1` вместо диагностики | `false` | Дублей не создаёт ни один путь S1 (записи нет), а S2 держит guard по `generation`; выбор детерминирован и назван в комментарии, иначе повторное чтение могло бы вернуть разные расписания. Отдельный вопрос вынесен в «Открытые вопросы» |
| 7 | edge-case | Испорченный JSON в `recurrence`/`checklist_state` даёт `Error` без типизированного кода — наверх уходит неклассифицированный отказ | `false` | Прецедент среза — `Invalid notes page cursor` (`notesRepository.ts:124`): испорченная проекция означает запись в обход репозитория, а не состояние, которое можно «привести». Строки пишет только подтверждение сервера (S2/S6); типизированный код для испорченной проекции — вопрос S4, назван в «Открытых вопросах» |
| 8 | edge-case | `checklistState` со значениями не-`boolean` проходит через приведение типа и читается как `boolean` | `false` | S1 не нормализует и не валидирует правила overlay (AC5: «читаются как есть»), форма проверяется валидатором S4; второго источника проверки в хранилище быть не должно. Вопрос вынесен в «Открытые вопросы» |
| 9 | edge-case | `from`/`to` не проверяются на форму `YYYY-MM-DD`: мусор на входе даёт пустой или неверный диапазон молча | `false` | AC5 задаёт вход в форме `YYYY-MM-DD`; диапазон — данные, а не гейт: добавление валидатора в хранилище создало бы второй валидатор рядом с S5/S6 и нарушило «ничего на будущее» |
| 10 | edge-case | Неизвестная зона/дата в `timezone` не проверяется схемой; `CHECK` нет | `false` | Намеренно: валидация формы — E7-S5 (`Intl` + `try/catch`), схема не имеет права отвергать значение, которое сервер считает допустимым (AD-38); названо в комментарии v6 |
| 11 | blind-hunter | Evidence-файл был записан с BOM (`Out-File -Encoding utf8` в PowerShell 5.1) — мусорный символ в первой строке диффа | `low` | patch: файл переписан UTF-8 без BOM (`UTF8Encoding($false)`) |
| 12 | claim | AC7 говорит «правки живут в `shared/lib/storage` и `shared/lib/session`», а дифф трогает `shared/api/types.ts` | `false` | Тот же файл прямо назван в «Файлы/пути» и в разделе про отсутствующие алиасы; AC7 читается как «новых срезов и слоёв не появляется» — `steiger` зелёный, `pages`/`widgets` не тронуты, `local/pages-no-shared-lib` не ослаблен |
| 13 | claim | «Схема ровно в форме спины»: ER-скетч спины показывает 7 колонок `OCCURRENCE` и `checklist_state_json`, без сущности `SCHEDULE` | `false` | Применён контракт 1.1.0 и AC1/F1 эпика (9 колонок): `note_type`/`schedule_kind` нужны AD-20/AD-49, `generation` — AD-21. Скетч неполон по построению; расхождение названо в отчёте (пункт 4), спина не редактировалась |
| 14 | claim | `upsertSchedule` из «Файлы/пути» отсутствует в коде | `false` | В той же строке стори сказано «upsert добавляется в S2 вместе с вызовом»; AC5 и чеклист требуют только чтение, а функция без потребителя запрещена правилом среза. Отклонение названо в отчёте (пункт 1) |
| 15 | claim | Диф и evidence посчитаны не от `baseline_commit` (`1b53b782`), а от `2ae7f17` | `false` | `1b53b782` — baseline нарезки, а `2ae7f17` — HEAD на входе стори; коммит нарезки docs-only и к изменению не относится. `baseline_commit` не перезаписывался по правилу шага 3; расхождение названо в отчёте (пункт 5) |
| 16 | claim | «Схема совпадает с контрактом»: `generation`/`version` объявлены «целыми ≥ 1», а `CHECK` нет | `false` | AC1 говорит о типах и смысле, а не о `CHECK`; отказ вставки на значении вне контракта запрещён AD-38, «≥ 1» проверяет валидатор. Названо в комментариях миграций и в отчёте (пункт 6) |

Сводка: `high` — нет; `medium` — 3 (все закрыты патчами, кроме №5 — defer по границе стори); `low` —
3 (закрыты); `false` — 10 (проверены и отклонены с доказательством). Loopback не потребовался:
ни `intent_gap`, ни `bad_spec` не подтвердились; `review_loop_iteration` = 0.

### Открытые вопросы

1. **Дубли строк расписания.** S1 читает новейшую по `generation`, если строк на заметку всё же две.
   S2 обязан не создавать дублей guard'ом по `generation`; если дубль появится, чтение продолжит
   «выбирать», а не диагностировать.
2. **Испорченный JSON проекции.** `recurrence`/`checklist_state` дают `Error`, а не типизированный отказ.
   В S1 это недостижимо (пишет только подтверждение сервера); в S4 стоит решить, нужен ли
   типизированный `Unsupported` для испорченной строки, или достаточно отказа хранилища.
3. **Enum'ы на слое выше.** `OccurrenceRecord` расширяет закрытые enum до `string` (AD-38). S6/S7 должны
   сами назвать, когда значение становится `Unsupported`; второго словаря в хранилище нет и не появится.
4. **Типы значений `checklistState`.** Карта `ULID → boolean` доверяется серверу и не проверяется
   по значениям; если нужна защита от `{"id": "true"}`, это валидатор S4, а не хранилище.
