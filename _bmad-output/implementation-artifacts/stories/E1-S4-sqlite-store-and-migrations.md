---
story: E1-S4
epic: 1
title: "SQLite — соединение, WAL и версионированные миграции"
status: done
baseline_commit: b0237a294e23f57a5a4f56b785e8c1ef6a1292c6
depends_on: [E1-S1]
ad: [AD-25, AD-38, AD-15, AD-37]
requirements: [FR8, FR13, FR14, AR5, AR6, AR7]
---

# E1-S4 — SQLite: соединение, WAL и версионированные миграции

## Цель

Завести единственное локальное хранилище: `expo-sqlite` в режиме WAL, версионированные миграции только вперёд, схему `notes` и `sync_state` по контракту, драйвер, позволяющий гонять тесты в vitest без нативной части.

## User story

Как разработчик, я хочу, чтобы локальная база создавалась и обновлялась предсказуемо и проверяемо, чтобы список читал проекцию, а не сеть, и чтобы схема не разъезжалась между устройствами.

## Acceptance Criteria

**AC1**
**Given** `expo-sqlite` 58.0.15 и `src/shared/lib/storage`,
**When** импортирую публичный API среза,
**Then** доступны `openAppDatabase()` (единственное ленивое соединение на процесс) и типы `Db`, `SqlDriver`, `SchemaNewerThanAppError`.
**And** соединение создаётся один раз; повторный вызов возвращает тот же экземпляр.

**AC2**
**Given** тестовое окружение,
**When** смотрю драйверы,
**Then** есть `SqlDriver` (минимальный интерфейс: `exec`, `run`, `getAll`, `withExclusiveTransaction`), реализация `expoDriver` для приложения и `nodeDriver` для тестов на `node:sqlite` (Node 24),
**And** новых зависимостей для тестов не добавлено; если `node:sqlite` в закреплённой Node требует флага, флаг добавляется в тестовый скрипт, а не в виде новой библиотеки.

**AC3**
**Given** открытие базы,
**When** соединение установлено,
**Then** выполняется `PRAGMA journal_mode = WAL` и `PRAGMA busy_timeout = 5000`.
**And** тест подтверждает: `PRAGMA journal_mode` возвращает `wal`.

**AC4**
**Given** правило AD-25 о транзакциях,
**When** выполняю `rg -n "withTransactionAsync" src app`,
**Then** совпадений нет: используется только `withExclusiveTransactionAsync` (обёртка драйвера).

**AC5**
**Given** пустая база,
**When** открываю её,
**Then** миграции применяются в порядке версий, `PRAGMA user_version` = 1, и созданы таблицы `notes`, `sync_state`.
**And** повторное открытие той же базы не выполняет миграцию второй раз и не меняет схему.

**AC6**
**Given** база с `user_version` выше известной приложению,
**When** открываю её,
**Then** выбрасывается `SchemaNewerThanAppError` (fail-fast), база **не** откатывается и **не** модифицируется.
**And** миграции описаны только «вперёд»: нет `down`-миграций и нет кода, понижающего версию.

**AC7**
**Given** схема v1,
**When** смотрю `PRAGMA table_info(notes)`,
**Then** колонки ровно: `id TEXT PRIMARY KEY`, `workspace_id TEXT NOT NULL`, `title TEXT NULL`, `type TEXT NOT NULL`, `lifecycle TEXT NOT NULL`, `note_generation INTEGER NOT NULL`, `version INTEGER NOT NULL`, `raw_json TEXT NOT NULL`, `updated_at TEXT NOT NULL`.
**And** ни одной колонки «на будущее» нет (в частности, нет outbox/Yjs/курсорных таблиц).

**AC8**
**Given** пагинация списка,
**When** смотрю индексы `notes`,
**Then** существует индекс `idx_notes_workspace_updated` по `(workspace_id, updated_at DESC, id DESC)`,
**And** тест на `PRAGMA index_list('notes')` это подтверждает.

**AC9**
**Given** таблица `sync_state`,
**When** смотрю схему,
**Then** она соответствует spine: `user_id TEXT PRIMARY KEY`, `cursor TEXT NULL`, `watermark TEXT NULL`, `authorization_generation INTEGER NOT NULL DEFAULT 0`.
**And** таблица создаётся **пустой**; никакой логики синхронизации, разбора курсора или записи в неё в эпике нет.

**AC10**
**Given** тесты,
**When** запускаю `npx vitest run`,
**Then** проходят минимум три теста миграций на `nodeDriver`: «с нуля → v1», «повторное открытие → no-op», «версия выше известной → ошибка»,
**And** тесты не требуют устройства, нативного модуля и сети.

## Файлы/пути

- `src/shared/lib/storage/db/driver.ts`, `.../db/expoDriver.ts`, `.../db/nodeDriver.ts`, `.../db/openDatabase.ts`
- `src/shared/lib/storage/migrations/0001_init.ts`, `.../migrations/migrate.ts`, `.../migrations/index.ts`
- `src/shared/lib/storage/index.ts` (публичный API среза)
- `src/shared/lib/storage/migrations/__tests__/migrations.test.ts`
- `vitest.config.ts` (окружение node; при необходимости флаг `node:sqlite`)

## Проверка

```
npx tsc --noEmit
npx oxlint
npx steiger
npx vitest run
rg -n "withTransactionAsync" src app    # пусто
npm run ci
```

Дополнительно: `rg -n "notes|sync_state" src/shared/lib/storage/migrations/0001_init.ts` и сверка колонок с таблицей из AC7 (ручная сверка со `components.schemas.Note` в `notespaces-backend/contracts/openapi.yaml`).

## Вне объёма

Репозиторий и любые запросы к `notes` (Story 1.5), сид (Story 1.5), UI (Story 1.6), таблицы outbox/Yjs/occurrence/schedule, `PRAGMA foreign_keys`, очистка и удаление базы, шифрование/SQLCipher (AD-37), миграции v2+.

## Ссылки на AD

- AD-25 — один SQLite-файл в WAL; один сериализованный писатель; `withExclusiveTransactionAsync` (и почему `withTransactionAsync` запрещён); целостность на репозиториях, не на `PRAGMA foreign_keys`; миграции версионированы и только вперёд.
- AD-38 — неизвестные поля ответа сохраняются в `raw_json`; неизвестное значение enum — `Unsupported`, не маппинг (поэтому `CHECK` на `lifecycle` не ставится: клиентское терминальное `PURGED` из AD-46 не должно упираться в схему).
- AD-15 / AR6 — форма `components.schemas.Note` как источник колонок; генерация клиента из контракта вне объёма.
- AD-37 — защита at rest: песочница ОС и файловая защита платформы; SQLCipher и пароль БД в v1 не вводятся.
- FR13 (колонка `lifecycle`), FR14 (частично), FR8 (частично).

## Отчёт по сборке (2026-11-11)

### Задачи

- [x] AC1 — `src/shared/lib/storage/index.ts` отдаёт `openAppDatabase`, `SchemaNewerThanAppError` и типы `Db`/`SqlDriver`; `openAppDatabase` кэширует промис открытия, тест `db/__tests__/openAppDatabase.test.ts` подтверждает один вызов `openDatabaseAsync` и тот же экземпляр на повторном вызове.
- [x] AC2 — `SqlDriver` — ровно `exec`, `run`, `getAll`, `withExclusiveTransaction`; реализация `expoDriver.ts` (expo-sqlite 58.0.15) для приложения и `nodeDriver.ts` (встроенный `node:sqlite`, Node 22.23.4, без флага) для тестов. Новых зависимостей одна: `expo-sqlite` 58.0.15 (транзитивный `await-lock` приходит с пакетом). `nodeDriver` не реэкспортируется из индекса, тесты берут его прямым путём.
- [x] AC3 — `openDatabase` выполняет `PRAGMA busy_timeout = 5000` и `PRAGMA journal_mode = WAL`; тест читает `PRAGMA journal_mode` = `wal` на файле. Та же прагма выставляется на соединении эксклюзивной транзакции: `busy_timeout` — параметр соединения, а `expo-sqlite` открывает под транзакцию отдельное (см. «Решения», п. 7).
- [x] AC4 — `withTransactionAsync` в `src`/`app` — 0 совпадений; единственный вход в транзакцию — `SqlDriver.withExclusiveTransaction`.
- [x] AC5 — миграция v1 применяется в эксклюзивной транзакции вместе с `PRAGMA user_version = 1`; повторное открытие — no-op: тест сравнивает `PRAGMA schema_version`, `PRAGMA table_info(notes)` и сохранённую строку до/после. Порядок версий проверен отдельно на подставленном списке миграций (1 → 2, `user_version` растёт по шагам).
- [x] AC6 — `SchemaNewerThanAppError` при `user_version` выше известной; проверка версии идёт до WAL и до любых записей, поэтому в тесте после отказа база остаётся `journal_mode=delete`, без таблиц, `user_version=99`. В реестре миграций нет `down` и нет кода, понижающего версию; перепрыгнуть версию (`1 → 3`) мигратор отказывается тестом.
- [x] AC7 — `PRAGMA table_info(notes)` — ровно 9 колонок из AC; тест сравнивает полный список (имя, тип, `notnull`, default, pk).
- [x] AC8 — индекс `idx_notes_workspace_updated`; тест проверяет `PRAGMA index_list('notes')` и порядок/направление колонок через `PRAGMA index_xinfo`.
- [x] AC9 — `sync_state` по spine, создаётся пустой; тест проверяет и колонки, и `COUNT(*) = 0`.
- [x] AC10 — 10 тестов миграций на `nodeDriver` (+3 теста соединения); устройство, нативный модуль и сеть не нужны.

### Проверено (коды возврата)

```text
npx tsc --noEmit        -> 0
npx oxlint              -> 0   (0 warnings, 0 errors, 40 файлов)
npx steiger ./src       -> 0   (No problems found)
npx vitest run          -> 0   (5 файлов, 37 тестов; было 24, добавлено 13)
npm run ci              -> 0
npx steiger (без аргумента) -> 1   (TTY, свойство CLI; гейт — npm run steiger, см. «Отклонения»)
```

Граница AC4 (эквивалент `rg -n "withTransactionAsync" src app`; в этой среде `rg` нет в PATH, поэтому `Get-ChildItem -Recurse app,src -Include *.ts,*.tsx | Select-String`):

```text
withTransactionAsync в src/app  -> 0 совпадений
```

Сверка колонок со `components.schemas.Note` (`notespaces-backend/contracts/openapi.yaml`): `id`, `workspaceId`, `type`, `lifecycle`, `noteGeneration`, `version`, `updatedAt` присутствуют; `title` — производная (AD-26), `raw_json` — сохранение всего тела (AD-38), `workspace_id` — колонка проекции.

### Решения

1. **Порядок при открытии: `busy_timeout` → проверка версии → WAL → миграции.** AC3 не задаёт порядок, AC6 требует «не модифицировать» более новую базу. `journal_mode = WAL` — единственная прагма, которая пишется в файл, поэтому она включается только после fail-fast проверки версии: база новее приложения остаётся ровно в том режиме, в котором была.
2. **`openAppDatabase` импортирует нативную привязку лениво (`await import('./expoDriver')`).** Иначе импорт среза в vitest тянул бы `expo-sqlite` → `expo-modules-core` → `react-native` (Flow-синтаксис), и тесты миграций не запускались бы без нативного окружения. Ленивость совпадает с требуемой ленивостью соединения (AC1).
3. **`SqlDriver` — ровно четыре метода из AC2, а `close()` живёт на `DbHandle`/`Db`.** Закрытие — не операция над данными, и его не должно быть в минимальном контракте, которым пользуются потребители.
4. **`CHECK` нет ни на `type`, ни на `lifecycle`.** Схема — проекция: неизвестное значение enum контракта должно сохраниться (AD-38), клиентское терминальное `PURGED` (AD-46) не входит в серверный enum, а валидация значений — дело маппера в S5. AC7 требует только `TEXT NOT NULL`.
5. **Тесты идут на временном файле, а не на `:memory:`.** У `:memory:` SQLite держит `journal_mode=memory`, а AC3 требует `wal`; файл нужен и для проверки повторного открытия.
6. **`PRAGMA user_version` присваивается только целым числом из реестра миграций**, поэтому подстановка в `PRAGMA` не может принести чужой SQL; миграция и повышение версии — одна транзакция.
7. **`busy_timeout` выставляется и на соединении эксклюзивной транзакции.** `expo-sqlite` выполняет `withExclusiveTransactionAsync` на отдельном соединении (`Transaction.createAsync`), а `busy_timeout` — прагма соединения, не файла. Без повторной установки внутри транзакции писатель получал бы `SQLITE_BUSY` сразу, без обещанных 5 секунд.
8. **Список миграций у `applyMigrations` — параметр со значением по умолчанию.** Приложение всегда передаёт реестр; тест подставляет свой список, чтобы проверить именно «в порядке версий» и запрет перепрыгнуть версию, а не только единственную существующую миграцию.
7. **Неудачное открытие закрывает соединение**: база новее приложения бросает ошибку до первой записи, и незачем держать открытый файл (на Windows это ещё и блокирует удаление временного каталога).

### Отклонения

1. **`npx steiger` без аргумента падает** (`ERR_TTY_INIT_FAILED`) — свойство CLI, существовавшее до стори; гейтом служит `npm run steiger` = `steiger ./src`.
2. **Добавлен второй тестовый файл** `src/shared/lib/storage/db/__tests__/openAppDatabase.test.ts` — в «Файлы/пути» его не было, но AC1 требует проверяемого «соединение создаётся один раз», а публичный API нужно доказать тестом, а не чтением кода. Тест подменяет `expo-sqlite` адаптером поверх `node:sqlite`.
3. **`CHECK` на `type` не поставлен** (см. «Решения», п. 4): AC7 его не требует, а AD-38 требует терпимости к неизвестному enum.
4. **Нативная сборка и устройство не использовались** — S4 про логику; WAL и миграции проверены на настоящем SQLite через `node:sqlite`, а не на Android.
5. **`node:sqlite` печатает `ExperimentalWarning` в stderr** — без флага и без нового пакета; на коды возврата гейтов не влияет.
6. **Версия Node в среде — 22.23.4, а AC2 говорит про Node 24.** Модуль доступен без флага, поэтому флаг в тестовый скрипт не добавлялся; поведение API (`DatabaseSync`) совпадает.
7. **Ревью выполнено инлайном** (субагенты на этой глубине делегирования недоступны); находки — в `## Review Triage Log`.

### Открытые вопросы

- **`run` возвращает `void`** (следуя «минимальному интерфейсу» из AC2). Если S5 понадобится `lastInsertRowId`/`changes`, это расширение контракта драйвера, а не тихое добавление метода.
- **Отказ `openAppDatabase` кэшируется** (повторный вызов вернёт тот же отказ, без ретрая). Для S6 нужно решить, что показывать пользователю при «база новее приложения» и нужен ли повтор открытия без перезапуска.
- **WAL на реальном устройстве не проверен** — вне объёма S4 (нет нативной сборки); первый честный прогон будет в S5/S6.
- **`sync_state` остаётся пустой**: кто и когда её заполняет — предмет S7+ (sync), не этой стори.
- **`busy_timeout` на соединении эксклюзивной транзакции не покрыт тестом**: в vitest `expo-sqlite` подменён, настоящая проверка — нативный прогон в S5/S6 (см. triage, № 10).

## Review Triage Log

Ревью выполнено владельцем сборки инлайном тремя слоями (субагенты на этой глубине делегирования недоступны, см. «Отклонения», п. 7). Проверка велась по диффу от `b0237a2` (untracked включены), 961 добавленная строка.

| # | Слой | Находка | Вердикт | Маршрут |
| --- | --- | --- | --- | --- |
| 1 | edge | `busy_timeout` выставляется только на основном соединении, а `withExclusiveTransactionAsync` в `expo-sqlite` идёт на отдельном (`node_modules/expo-sqlite/build/SQLiteDatabase.js:152`: `Transaction.createAsync(this)`); `busy_timeout` — прагма соединения, значит писатель получал бы `SQLITE_BUSY` без обещанных 5 с | medium | patch — исправлено: константа `BUSY_TIMEOUT_MS` переехала в `db/driver.ts`, `expoDriver` выставляет прагму на драйвере транзакции |
| 2 | verification-gap | Порядок применения миграций и запрет перепрыгнуть версию не покрыты тестом: с единственной миграцией цикл по реестру тривиален, а `user_version = current + 1` — недостижимая ветка | medium | patch — исправлено: у `applyMigrations` появился параметр `migrations` (по умолчанию реестр) и два теста: 1 → 2 по порядку и отказ на 1 → 3 |
| 3 | blind | `openDatabase` не перечитывает `journal_mode` после `PRAGMA journal_mode = WAL`: тихий отказ оставил бы приложение в rollback-режиме, хотя AD-25 опирается на WAL | low | reject: на целевых платформах (локальный файл, одно RW-соединение) отказ WAL недостижим; фикс добавил бы страж-ветку на невоспроизведённое состояние |
| 4 | blind | `run` возвращает `void` — нельзя узнать `lastInsertRowId`/`changes` | false | — : AC2 задаёт минимальный интерфейс; запись в `notes` — S5, расширение контракта будет там и явно |
| 5 | edge | После `close()` кэш `openAppDatabase` вернёт закрытое соединение | false | — : в диффе нет ни одного вызова `close()` для соединения приложения; закрытие — предмет AD-32/AD-37, не S4 |
| 6 | edge | База с `user_version = 1`, но без таблиц, откроется без ошибки и упадёт позже на запросе | false | — : миграция и `user_version` коммитятся одной транзакцией, такое состояние кодом недостижимо; внешняя порча файла — вне объёма (целостность на репозиториях, AD-25) |
| 7 | verification-gap | Тест «no down» проверяет только ключи объекта миграции и слаб для AC6 | false | — : тест падает, если `down` появится, а тип `Migration` его не содержит и не даст добавить без правки типа (tsc) |
| 8 | edge | `applyMigrations` не сортирует список, а полагается на порядок реестра | false | — : непорядок не «переставляется молча», а падает с `cannot be applied`; сортированность `MIGRATIONS` закреплена тестом |
| 9 | verification-gap | Мок `expo-sqlite` использует одно соединение для транзакции, поэтому тест не поймал бы обращение к внешнему `db` вместо `txn` | low | reject: тест создан для AC1 (кэш соединения), а передача `txn` в драйвер проверена чтением; добавление второго соединения в мок — сложность без воспроизведённого дефекта |
| 10 | verification-gap | Прагма транзакционного соединения (п. 1) не покрыта тестом | low | reject: нативная привязка в vitest не запускается (мок), проверка — нативный прогон; записано в «Открытые вопросы» |
| 11 | blind | `CREATE TABLE` без `IF NOT EXISTS` — на «частично созданной» схеме миграция упадёт | false | — : ровно этого и нужно — падать громко; частичного состояния транзакция не оставляет, повторный запуск отсечён `user_version` |
| 12 | blind | Версия миграции дублируется в имени файла и в объекте | low | reject: имя — соглашение, единственный источник для гейта — `version` в реестре |
| 13 | blind | Тест `busy_timeout` хардкодит 5000 вместо константы | false | — : это проверка AC3 («именно 5000»), а не тавтология с константой |


