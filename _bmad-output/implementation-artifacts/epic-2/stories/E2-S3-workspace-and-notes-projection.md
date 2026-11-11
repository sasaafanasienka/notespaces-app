---
story: E2-S3
epic: 2
title: "Workspace и проекция — PERSONAL workspace, постраничная выгрузка заметок, upsertMany и удаление DEFAULT_WORKSPACE_ID"
status: drafted
baseline_commit: 8659389
depends_on: [E2-S2]
ad: [AD-24, AD-25, AD-26, AD-38, AD-41, AD-46, AD-50, AD-51]
requirements: [R2, R8, NFR1, NFR2, NFR4, NFR5]
---

# E2-S3 — Workspace и проекция: `GET /workspaces` → `PERSONAL`, страницы заметок → upsert

## Цель

После входа клиент находит ровно один личный workspace, вытягивает все страницы его заметок и приводит локальную проекцию `notes` в соответствие серверу, не теряя производный `title`; `DEFAULT_WORKSPACE_ID = 'seed-workspace-a'` и зависимость списка от сида исчезают.

## User story

Как пользователь, я хочу после входа увидеть свои настоящие заметки из личного workspace, чтобы список перестал быть синтетическим сидом и показывал то, что действительно лежит на сервере.

## Acceptance Criteria

**AC1**
**Given** `GET /workspaces` (страницы по `limit = 100`, до `nextCursor = null`),
**When** клиент ищет личный workspace,
**Then** он выбирает ровно один `kind = PERSONAL` с `lifecycle = READY`, игнорируя `SHARED` и `DELETING`/`TOMBSTONED`,
**And** ноль найденных → типизированная ошибка `WORKSPACE_MISSING` (экран показывает состояние ошибки, сессия остаётся `AUTHENTICATED`), больше одного → `WORKSPACE_AMBIGUOUS` (терминально, без «взять первый»), оба случая покрыты тестами на фикстурах-объектах `Workspace`.

**AC2**
**Given** найденный `workspaceId`,
**When** клиент выгружает проекцию,
**Then** он проходит `GET /workspaces/{id}/notes?limit=100` до последней страницы, применяя каждую страницу одной эксклюзивной транзакцией (`withExclusiveTransaction`),
**And** три страницы по 100 (250 строк) дают ровно 250 строк без дублей в порядке `updated_at DESC, id DESC`; обрыв на второй странице оставляет первую применённой и не оставляет частично применённой вторую (тест с транспортом, падающим на второй странице).

**AC3**
**Given** существующая строка `notes`,
**When** приходит обновление с сервера,
**Then** `upsertMany` обновляет `workspace_id`, `type`, `lifecycle`, `note_generation`, `version`, `raw_json`, `updated_at` по `ON CONFLICT(id) DO UPDATE` и **не трогает** `title` (AD-26),
**And** `insertMany` с `ON CONFLICT(id) DO NOTHING` остаётся без изменений и продолжает использоваться dev-сидом: тест сида на идемпотентность не переписывается и остаётся зелёным.

**AC4**
**Given** ответ `Note`,
**When** строка пишется в проекцию,
**Then** заполняются `id`, `workspace_id`, `type`, `lifecycle`, `note_generation`, `version`, `updated_at`, а `contentSchemaVersion`, `createdBy`, `createdAt`, `schedule` и любые неизвестные поля сохраняются в `raw_json` целиком,
**And** неизвестное значение `type`/`lifecycle` сохраняется строкой как есть и читается как `UNSUPPORTED` (AD-38); `CHECK`-ограничений в схеме не добавляется.

**AC5**
**Given** срез `entities/note`,
**When** смотрю `model/types.ts` и его тесты,
**Then** `DEFAULT_WORKSPACE_ID` удалён, `useNotesList` принимает `workspaceId` обязательным входом (`string | null`; `null` → пустое состояние без запроса к базе), а новый срез `entities/workspace` отдаёт `useActiveWorkspace()` со статусами `resolving`/`ready`/`missing`/`error` и `workspaceId`,
**And** `Select-String` по `DEFAULT_WORKSPACE_ID` даёт ноль совпадений, а `seed-workspace-a` встречается только в `src/shared/lib/storage/seed/**`.

**AC6**
**Given** вход в приложение и возврат из background,
**When** сессия `AUTHENTICATED`,
**Then** проекция обновляется полностью — при входе и по переходу `AppState` в `active`; при `DEGRADED` обновление не начинается,
**And** два триггера подряд не запускают два параллельных обновления (single-flight на уровне обновления проекции), это проверяет тест с `FakeTransport` и фейковым `AppState`.

**AC7**
**Given** сеть недоступна,
**When** обновление проекции падает,
**Then** список продолжает читаться из SQLite, показывается ошибка обновления (состояние/баннер), данные не очищаются, `count` остаётся локальным,
**And** ни один путь обновления не вызывает wipe и не переводит сессию в `LOGGED_OUT`.

**AC8**
**Given** заметка, удалённая на сервере,
**When** выполняется полное обновление,
**Then** локальная строка **не** удаляется: в эпике нет tombstone и change feed, а список сервера не сообщает, что строки больше нет,
**And** это поведение зафиксировано тестом и записью в отчёте, чтобы не выглядеть дефектом (удаление придёт с `sync/pull` в следующем эпике).

**AC9**
**Given** staging и release-сборка,
**When** вхожу тестовым аккаунтом,
**Then** в списке 20–25 реальных заметок, `count` совпадает с числом строк, дублей нет, а в авиарежиме список читается и листается,
**And** шаги `adb` и скриншот записаны в отчёт стори; email аккаунта указан без пароля.

**AC10**
**Given** гейты,
**When** запускаю `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci`,
**Then** код 0; сеть инициируют только движки и `entities/*`; `src/pages` не импортирует `shared/lib`.

## Файлы/пути

- `src/shared/lib/storage/repositories/notesRepository.ts` (`upsertMany`), `.../repositories/types.ts` (тип входа, если нужен отдельный)
- `src/shared/lib/storage/index.ts` (реэкспорт `upsertMany`)
- `src/shared/lib/sync/projection.ts` — резолв `PERSONAL`, страницы, транзакции, single-flight, триггеры; `.../sync/index.ts`
- `src/entities/workspace/` — `model/useActiveWorkspace.ts`, `model/types.ts`, `index.ts`
- `src/entities/note/model/types.ts`, `.../useNotesList.ts`, `.../__tests__/types.test.ts`, `.../__tests__/useNotesList.test.ts`
- `src/shared/lib/storage/repositories/__tests__/notesRepository.test.ts`, `src/shared/lib/sync/__tests__/projection.test.ts`
- `app/dev-seed.tsx` (текст: сид не участвует в реальном списке; `__DEV__`-гард и поведение сохраняются)

## Проверка

```
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run
npm run ci
```

Grep-AC:

```powershell
Select-String -Path (Get-ChildItem src -Recurse -Include *.ts,*.tsx).FullName -Pattern 'DEFAULT_WORKSPACE_ID'   # пусто
Select-String -Path (Get-ChildItem src -Recurse -Include *.ts,*.tsx).FullName -Pattern 'seed-workspace-a'       # только src/shared/lib/storage/seed/**
Select-String -Path (Get-ChildItem src\pages -Recurse -Include *.ts,*.tsx).FullName -Pattern 'shared/lib'       # пусто
```

Устройство: вход → список 20–25 заметок → `adb shell cmd connectivity airplane-mode enable` → список листается.

## Вне объёма

Создание/удаление/восстановление заметок, tombstone и retention, change feed, `sync/pull`/`sync/push`, outbox, приглашения и shared workspace UI, сортировки и фильтры, поиск, pull-to-refresh сверх триггеров AC6, отображение пометки о контенте (E2-S7).

## Ссылки на AD

- AD-24 — локальная БД — реплика подтверждённого; экран обязан отрисоваться без сети.
- AD-25 — одна транзакция на страницу, WAL, `withExclusiveTransaction`, keyset-порядок.
- AD-26 — `title` — производная колонка с единственным писателем: upsert её не трогает.
- AD-38 — неизвестные поля в `raw_json`, неизвестные enum-значения не подменяются.
- AD-41 — проекция читается из SQLite через query-хуки `entities/*`.
- AD-46 — в обычном списке только `READY`.
- AD-50 — `entities/workspace` появляется непустым; `pages` не импортируют движки.
- AD-51 — никакого второго кэша: серверные страницы материализуются в `notes`.

## Задачи (чеклист)

- [ ] `upsertMany` с `DO UPDATE` по всем колонкам, кроме `id` и `title`; тест «title сохраняется».
- [ ] Резолв `PERSONAL` с пагинацией; `WORKSPACE_MISSING`/`WORKSPACE_AMBIGUOUS` + тесты.
- [ ] `projection.ts`: полная выгрузка страницами, транзакция на страницу, single-flight, `AppState`-триггер, запрет при `DEGRADED`.
- [ ] `entities/workspace` с `useActiveWorkspace()` и статусами; публичный API.
- [ ] Удаление `DEFAULT_WORKSPACE_ID`; `useNotesList` с обязательным `workspaceId`; правка тестов среза.
- [ ] `dev-seed`: текст «сид не источник истины для списка», поведение и `__DEV__`-гард сохранены.
- [ ] Тесты: 250 строк из трёх страниц, обрыв на второй, сохранение `title`, неизвестные поля, офлайн-чтение.
- [ ] Устройство: 20–25 реальных заметок, `count`, авиарежим; отчёт и коммит `feat(E2-S3): …`.
