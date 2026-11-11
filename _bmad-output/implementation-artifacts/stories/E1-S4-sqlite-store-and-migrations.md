---
story: E1-S4
epic: 1
title: "SQLite — соединение, WAL и версионированные миграции"
status: ready-for-dev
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
