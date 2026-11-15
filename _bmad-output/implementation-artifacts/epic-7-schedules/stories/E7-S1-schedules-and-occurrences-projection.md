---
story: E7-S1
epic: E7
title: "Расписания и occurrence в проекции: миграции v6/v7, репозитории, wipe"
status: ready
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

- [ ] `0006_schedules.ts`: `CREATE TABLE schedules` (6 колонок контракта) + индекс `(note_id)`.
- [ ] `0007_occurrences.ts`: `CREATE TABLE occurrences` (9 колонок контракта) + индекс
      `(note_id, local_date, id)`.
- [ ] Регистрация v6/v7 в `MIGRATIONS`; `LATEST_SCHEMA_VERSION` = 7; тест «версии подряд, без дырок».
- [ ] Тест миграции на базе с данными E1–E6: строки не изменились, повтор — no-op.
- [ ] `occurrencesRepository`: `listOccurrencesInRange` (включительно, порядок `local_date, id`, строковое
      сравнение), `readOccurrence`; маппинг в `Occurrence` контракта без нормализации.
- [ ] `schedulesRepository`: `readScheduleByNote`; маппинг в `Schedule`; `recurrence` — `Recurrence | null`.
- [ ] Тест «`localDate` и `startDate` не пересчитываются при другой таймзоне устройства» (побайтово).
- [ ] Тест-страж: `occ:v1:` не строится в `src` (кроме тестов и будущего валидатора).
- [ ] `SESSION_SCOPED_TABLES` += `schedules`, `occurrences`; тест wipe на непустых таблицах.
- [ ] Публичный API `storage`: новые функции и типы; у каждой есть потребитель (тест или S2).
- [ ] Гейты 0; границы без diff. Коммит `feat(E7-S1): …` делает разработчик стори.

## Отчёт по сборке
