---
story: E2-S3
epic: 2
title: "Workspace и проекция — PERSONAL workspace, постраничная выгрузка заметок, upsertMany и удаление DEFAULT_WORKSPACE_ID"
status: done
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

- [x] `upsertMany` с `DO UPDATE` по всем колонкам, кроме `id` и `title`; тест «title сохраняется».
- [x] Резолв `PERSONAL` с пагинацией; `WORKSPACE_MISSING`/`WORKSPACE_AMBIGUOUS` + тесты.
- [x] `projection.ts`: полная выгрузка страницами, транзакция на страницу, single-flight, `AppState`-триггер, запрет при `DEGRADED`.
- [x] `entities/workspace` с `useActiveWorkspace()` и статусами; публичный API.
- [x] Удаление `DEFAULT_WORKSPACE_ID`; `useNotesList` с обязательным `workspaceId`; правка тестов среза.
- [x] `dev-seed`: текст «сид не источник истины для списка», поведение и `__DEV__`-гард сохранены.
- [x] Тесты: 250 строк из трёх страниц, обрыв на второй, сохранение `title`, неизвестные поля, офлайн-чтение.
- [x] Устройство: 20–25 реальных заметок, `count`, авиарежим; отчёт и коммит `feat(E2-S3): …`.

## Отчёт по сборке (2026-11-12)

Baseline: `8659389` — значение из front matter сохранено как есть. HEAD на старте сборки:
`6e0d4cb` (`feat(E2-S2): …`); стори собрана поверх него. Дерево на старте было чистым.
`.env.local` читался только для staging-проб и ввода на устройстве, в коммит не входит; пароль не
печатался ни в логах, ни здесь. Новых зависимостей нет.

### Задачи

- [x] **AC1** — `src/shared/lib/sync/projection.ts`: `selectPersonalWorkspace` (только
  `kind = PERSONAL` и `lifecycle = READY`; `SHARED`, `DELETING`, `TOMBSTONED` игнорируются),
  `resolvePersonalWorkspace` проходит `GET /workspaces?limit=100` до `nextCursor = null` и
  собирает **все** страницы (личный workspace может быть на любой). Ноль найденных →
  `WorkspaceResolutionError('WORKSPACE_MISSING')`; больше одного → `WORKSPACE_AMBIGUOUS`
  (терминально, «взять первый» запрещено; ранний выход при втором PERSONAL). Тесты: 3 +
  пагинация 2 (в т.ч. «личный на первой странице, второй на второй» → `AMBIGUOUS`).
- [x] **AC2** — выгрузка страницами по `limit = 100`; каждая страница пишется **одной**
  эксклюзивной транзакцией (`upsertMany` открывает `withExclusiveTransaction` на вызов, AD-25).
  Тест: три страницы 100/100/50 → 250 строк, `Set(ids).size = 250`, порядок локального чтения
  `updated_at DESC, id DESC` совпадает с порядком страниц, метаданные запрошены ровно 3 раза.
  Тест обрыва: транспорт падает на второй странице → в базе ровно 100 строк (первая
  закоммичена), состояние `ready` с ошибкой, частично применённой второй страницы нет.
- [x] **AC3** — `upsertMany` в `notesRepository.ts`: `ON CONFLICT(id) DO UPDATE SET workspace_id,
  type, lifecycle, note_generation, version, raw_json, updated_at` — без `id` и без `title`
  (AD-26). `insertMany` (`DO NOTHING`) не изменил поведение: сид остаётся идемпотентным, его 12
  тестов зелёные. Тест «upsert обновляет всё, кроме `title`»: заголовок «Было» остаётся,
  остальные колонки и `raw_json` — новые.
- [x] **AC4** — `toNoteInput` копирует ответ `Note` целиком, `toNoteRow` кладёт его в `raw_json`;
  тест проверяет, что `contentSchemaVersion`, `createdBy`, `createdAt`, `schedule` и незнакомое
  поле сохраняются, а `title` остаётся `NULL`. Неизвестные enum-значения: `type: 'AUDIO'`,
  `lifecycle: 'ZOMBIE'` пишутся в SQLite **как есть** (тест читает колонки напрямую) и
  читаются как `UNSUPPORTED` (AD-38); `CHECK`-ограничений не добавлено.
- [x] **AC5** — `DEFAULT_WORKSPACE_ID` удалён; `useNotesList` принимает обязательный
  `workspaceId: string | null` (`null` → `EMPTY_NOTES_LIST_STATE`, запроса к базе нет — ветка
  без контроллера), добавлен `revision` для перечитывания. Новый срез `entities/workspace`:
  `useActiveWorkspace()` со статусами `resolving`/`ready`/`missing`/`error`, `workspaceId`,
  `revision`, `error`, `isRefreshing`, `refresh()`; публичный API (`index.ts`), ядро
  `activeWorkspaceState.ts` покрыто тестами без рендера. Grep: `DEFAULT_WORKSPACE_ID` — 0
  совпадений; `seed-workspace-a` — только `src/shared/lib/storage/seed/fixtures.ts`.
- [x] **AC6** — полное обновление запускается при входе (монтирование экрана) и по переходу
  `AppState` в `active` (адаптер `AppStateLike` + `deviceAppState` из `entities/workspace`, тест с
  фейковым `AppState`); `DEGRADED`/`REJECTED`/`LOGGED_OUT` — `enabled: false`, ни одного запроса
  (тест). Single-flight: два триггера подряд возвращают **тот же** промис, запросов — один проход.
  Движок сделан **синглтоном процесса** (`entities/workspace/model/projection.ts`): версия
  проекции и single-flight — свойство приложения, а не экрана (см. «Решения», п. 2).
- [x] **AC7** — отказ сети не стирает ничего: `waitForVisibleRows`/`upsertMany` не вызывают wipe,
  grep `wipeSessionData|DELETE FROM` в `shared/lib/sync` — 0. Тест «повторное обновление падает
  после успешного»: `count` остаётся 2, `workspaceId` сохраняется, `error` непустой, фаза
  `ready`; экран показывает баннер «Не удалось обновить заметки: …» с кнопкой повтора
  (`notes-list-refresh-error`), список при этом читается из SQLite.
- [x] **AC8** — заметка, которую сервер больше не отдаёт, локально не удаляется: тест
  «keeps a note that the server no longer returns» фиксирует `count = 2` после ответа с одной
  строкой. В отчёте — как известное ограничение эпика 2 (удаление придёт с `sync/pull`).
- [x] **AC9** — release x86_64 пересобран и установлен (`assembleRelease` → `BUILD SUCCESSFUL`,
  `adb install -r` → `Success`). Вход приёмочным аккаунтом (email в `.env.local`, пароль не
  печатался) на устройстве: «Всего: 25», 25 строк, все `TEXT`, дублей нет; `count` = 25 = числу
  строк; после перехода в авиарежим список читается и листается. Скриншоты:
  [список с 25 заметками](../../evidence/E2-S3-notes-list.png),
  [авиарежим, список листается](../../evidence/E2-S3-airplane-list.png). Тот же экран проверен
  после `am force-stop` + `am start` (сессия восстановлена, 25 строк без повторной загрузки).
- [x] **AC9, холодный старт без сети** (правка приёмки эпика) — `am force-stop` → `adb shell cmd
  connectivity airplane-mode enable` → запуск: «Всего: 25», 25 строк, баннер `DEGRADED`
  («Нет сети. Показаны сохранённые данные…»), **экрана входа нет**; сеть возвращена → баннер
  исчез, сессия снова `AUTHENTICATED`, 25 строк на месте. Скриншоты:
  [холодный старт в авиарежиме](../../evidence/E2-S3-offline-cold-start.png),
  [после возврата сети](../../evidence/E2-S3-online-restored.png). Механизм — восстановление id
  из локальной проекции (`restoreFromLocalProjection`, без новой миграции) и повтор refresh в
  `DEGRADED`.
- [x] **AC10** — гейты 0 (см. ниже), тестов 343 в 28 файлах (+48 к E2-S2); сеть в тестах
  запрещена (`FakeTransport`, падающий `globalThis.fetch`), рендера нет. Сеть инициируют
  `shared/api`/`shared/lib/sync`/`entities/*`; `fetch(` в `src/entities` и `src/pages` — 0;
  `src/pages` + `shared/lib` — 0 (Steiger `local/pages-no-shared-lib`).

### Проверено (коды возврата)

```text
npx tsc --noEmit             -> 0
npx oxlint                   -> 0   (0 warnings, 0 errors, 127 файлов, 97 правил)
npx steiger ./src            -> 0   (No problems found!)
npx vitest run               -> 0   (28 файлов, 343 теста)
npm run ci                   -> 0
.\gradlew.bat :app:assembleRelease -PreactNativeArchitectures=x86_64 -> 0 (BUILD SUCCESSFUL)
adb install -r app\build\outputs\apk\release\app-release.apk        -> 0 (Success)
```

Grep-AC:

```text
DEFAULT_WORKSPACE_ID                                  -> 0 совпадений
seed-workspace-a                                      -> только src/shared/lib/storage/seed/fixtures.ts
fetch( в src/entities и src/pages                     -> 0
shared/lib в src/pages                                -> 0
wipeSessionData / DELETE FROM в shared/lib/sync       -> 0
```

### Решения

1. **`upsertMany` — отдельная функция, а не режим `insertMany`.** Сид обязан быть идемпотентным
   (`DO NOTHING`), выгрузка обязана сходиться к серверу (`DO UPDATE`); общий писатель пачек
   (`writeNotesInChunks`) держит одну транзакцию и одинаковый порядок значений, отличаются только
   SQL-константы. `title` отсутствует в `SET` (AD-26).
2. **Движок проекции — синглтон процесса** (`entities/workspace/model/projection.ts`), а не
   экземпляр на хук. Причина — дефект, пойманный на устройстве: при входе список оставался пустым,
   хотя строки уже лежали в базе. Диагностика на экране показала `applied=25` (движок применил
   страницы) и одновременно `rows=0 total=0` (список прочитал базу до публикации версии). После
   перевода движка в синглтон и добавления проверки видимости (`waitForVisibleRows`) вход
   воспроизводимо даёт 25 строк (3/3 прогона + холодный старт). Сессию и клиент движок не знает:
   зависимости приходят от страницы (AD-50).
3. **Версия проекции растёт только после проверки видимости строк.** Запись идёт на отдельном
   соединении эксклюзивной транзакции, чтение — на основном (AD-25). `waitForVisibleRows` (до 20
   попыток × 25 мс) подтверждает, что строки видны через тот же драйвер, которым читает список, и
   только потом публикует версию — иначе список перечитал бы пустую базу и остался пустым.
4. **`workspaceId` — обязательный вход `useNotesList`** (AC5), `revision` — второй вход для
   перечитывания. Без `revision` список остался бы пустым после входа: первую страницу он
   прочитал до того, как проекция получила строки.
5. **Резолв `PERSONAL` собирает все страницы** и падает на втором личном workspace сразу, не
   дочитывая: `AMBIGUOUS` терминален, «первый из двух» показал бы чужие заметки.
6. **`NoteInput.type/lifecycle` расширены до `string`.** Это следствие AC4/AD-38: неизвестное
   значение enum должно сохраниться в SQLite как есть, а `UNSUPPORTED` — только как оно читается.
   Сужение до известных значений заставило бы подменять незнакомое значение известным.
7. **`GET /workspaces` и `GET /workspaces/{id}/notes` добавлены в `shared/api`** (методы
   `listWorkspaces`/`listNotes`, `PROJECTION_PAGE_SIZE = 100`, `pageQuery`). Валидация страницы
   проверяет форму (`items[]`, `nextCursor: string|null`), но **не** значения enum — иначе
   незнакомая страница была бы отвергнута целиком (AD-38).
8. **`entities/session` получил `sessionAuth`** (`getAccessToken`, `refreshAccess`, `getEpoch`).
   Страница передаёт его в `useActiveWorkspace`; `entities/workspace` объявляет совместимый
   структурный тип и не импортирует срез сессии (AD-50).
9. **Сброс при выходе**: `LOGGED_OUT`/`REJECTED` забывают найденный workspace (AD-37), `DEGRADED`
   сохраняет его — офлайн-чтение работает с уже найденным workspace (AD-24).
10. **Steiger-исключение точечное**: `fsd/insignificant-slice` снят для `src/entities/workspace/**`
    тем же обоснованием, что для `src/entities/note/**` в E1-S6 — слить срез со страницей нельзя,
    страница не импортирует `shared/lib/sync` и не создаёт HTTP-клиент. Правило не ослаблено ни
    на слой, ни для других правил.
11. **Диагностика на устройстве удалена из продуктового кода.** В коммите нет ни `console.*`, ни
    отладочных панелей, ни зонда базы: всё это существовало только для локализации дефекта из п. 2.
12. **Офлайн-резолв workspace — из локальной проекции, без новой миграции** (AD-24). `restoreFromLocalProjection`
    читает `SELECT workspace_id FROM notes GROUP BY workspace_id LIMIT 2`: строки ровно одного
    workspace'а — значит это проекция текущего пользователя (logout чистит таблицу, AD-37), два и
    больше — не выбираем вовсе (то же правило, что у AC1). Сети функция не касается, поэтому
    холодный старт в авиарежиме показывает «Всего: 25» и 25 строк без экрана входа. В снимке
    появился `workspaceSource: 'server' | 'local'` — экран может отличить кэш от свежего резолва,
    UI-пометка остаётся за E2-S7.
13. **`DEGRADED` повторяет `refreshAccess` раз в 5 с** (см. «Отклонения», п. 10): без этого после
    возврата сети сессия оставалась деградированной, потому что в `DEGRADED` нет сетевых запросов
    и, значит, нет `401`, который обычно запускает refresh. Проверено на устройстве: баннер
    `DEGRADED` исчезает, список остаётся 25 строк.

### Отклонения

1. **`entities/workspace` создан вместе с движком в `shared/lib/sync`** — срез появился по AC5, а
   `projection.ts` по «Файлам/путям» стори; дополнительно понадобились `entities/workspace/model/
   projection.ts` (синглтон) и `deviceAppState.ts` (адаптер `AppState` для AC6).
2. **`entities/session/model/sessionAuth.ts` и `entities/session/model/types.ts`** — добавлен
   `sessionAuth` и тип `SessionAuth`; существующий публичный API не менялся.
3. **`shared/api` расширен** (`client.ts`, `types.ts`, `endpoints.ts`, `index.ts`): два метода
   чтения проекции. Без них AC1/AC2 невыполнимы.
4. **`entities/note/model/types.ts`**: удалён `DEFAULT_WORKSPACE_ID`, добавлены `EMPTY_NOTES_LIST_STATE`,
   обязательный `workspaceId` и `revision`; `NoteInput.type/lifecycle` расширены (см. «Решения», п. 6).
5. **Тесты среза `entities/note` поправлены**: константа workspace заменена локальным `'ws-test'` в
   `noteRowFormat.test.ts` и `notesListState.test.ts`; `types.test.ts` проверяет точный список
   runtime-экспортов вместо удалённой константы (литерал в тесте дал бы ложное совпадение grep-AC).
6. **`src/pages/notes-list/ui/NotesListPage.tsx` перестроен**: композиция `entities/session` +
   `entities/workspace` + `entities/note`, состояния `resolving`/`missing`/`error` и баннер отказа
   обновления. Финальная подача списка (пометка контента, офлайн-состояния) — E2-S7.
7. **`steiger.config.ts`**: добавлено исключение для `src/entities/workspace/**` (п. 10).
8. **Холодный старт без сети — закрыт правкой приёмки эпика.** Ранее найденный workspace жил
   только в памяти процесса, и перезапуск в авиарежиме давал состояние ошибки. Теперь id личного
   workspace восстанавливается из локальной проекции (`restoreFromLocalProjection`: `SELECT
   workspace_id FROM notes GROUP BY workspace_id LIMIT 2`, ровно один id — иначе не выбираем),
   без новой миграции и без сети; в `DEGRADED` дополнительно повторяется `refreshAccess`, чтобы
   после возврата сети сессия снова стала `AUTHENTICATED`. Устройство: force-stop → авиарежим →
   запуск → «Всего: 25» и 25 строк без экрана входа; сеть обратно → баннер исчез.
9. **`app/dev-seed.tsx`**: добавлена строка «сид не участвует в реальном списке заметок» и
   пояснение в шапке; поведение и `__DEV__`-гард не менялись.
10. **`useActiveWorkspace` повторяет `refreshAccess` в `DEGRADED`** (раз в 5 с, пока состояние не
    сменится). Без этого возврат сети не замечался: в `DEGRADED` нет сетевых запросов, значит нет
    и `401`, который обычно запускает refresh. Повтор идёт через single-flight сессии и
    переиспользует `requestId` в 30-секундном окне (AD-36).

### Открытые вопросы

- **Признак «обновление идёт» на экране.** `isRefreshing` уже есть в срезе, но в UI S3 не
  показывается: финальная подача списка и состояний — E2-S7.
- **Источник workspace `local` в UI.** Срез отдаёт `workspaceSource: 'local'` для офлайн-старта;
  отдельная пометка «данные из кэша» на экране — задача E2-S7 (сейчас виден баннер `DEGRADED`).
- **Порядок страниц сервера.** Staging отдаёт заметки в порядке возрастания `updatedAt` (проверено
  `HttpClient`-пробой: 25 строк, все `TEXT`, `title` в ответе нет). Локальный список всё равно
  сортирует `updated_at DESC, id DESC` (репозиторий), а курсор сервера используется как
  непрозрачный, поэтому расхождение порядка не влияет; при смене порядка на сервере проверить
  ещё раз в E2-S8.
- **Запись проекции не обёрнута в `session.applyInEpoch`**: защита от logout посреди прохода —
  проверка `getEpoch()` перед каждой страницей. Окно между проверкой и коммитом одной страницы
  остаётся; после следующего входа строки перезаписываются, но в sync-эпике запись стоит
  перевести на `applyInEpoch`.
- **Наблюдавшийся однажды «пустой список после входа»** (до синглтона и проверки видимости) не
  воспроизводится на финальной сборке (3/3 входа + холодные старты). Диагностика зафиксировала
  причину-класс: версия проекции публиковалась до того, как строки становились видны читающему
  соединению. В E2-S7 стоит добавить повторное чтение по `AppState active`, если это ещё не
  покрыто.

## Review Triage Log

Ревью выполнено владельцем сборки инлайном тремя линзами (blind hunter, edge cases, verification
gaps): субагенты на этой глубине делегирования недоступны. Проверка велась по диффу от `6e0d4cb`
и по поведению на устройстве (release x86_64).

| # | Слой | Находка | Вердикт | Маршрут |
| --- | --- | --- | --- | --- |
| 1 | blind | После входа список оставался пустым при `applied=25`: версия проекции публиковалась до видимости строк читателю | high | patch: `waitForVisibleRows` перед публикацией версии + синглтон движка; 3/3 прогона на устройстве |
| 2 | edge | Два смонтированных экрана давали два refresher'а, два single-flight и две версии проекции | high | patch: синглтон `getProjectionRefresher`/`resetProjectionRefresher` + тест идентичности |
| 3 | blind | `upsertMany` мог бы писать `title` и стирать заголовок, посчитанный из Yjs | high | patch: `title` вне `SET` + тест «title сохраняется» (AD-26) |
| 4 | edge | Незнакомое значение `type`/`lifecycle` не влезало в `NoteInput` и подталкивало к подмене | high | patch: `NoteInput.type/lifecycle: string` + тест «сохраняется как есть, читается как UNSUPPORTED» |
| 5 | edge | Обрыв на второй странице мог оставить частично применённую страницу | high | patch: одна эксклюзивная транзакция на страницу + тест на 100 строк |
| 6 | verification | `DEGRADED` мог запускать сетевой проход (лишняя ошибка пользователю) | medium | patch: `enabled` только для `AUTHENTICATED` + тест «ни одного запроса» |
| 7 | edge | `revision` не менялась при повторном проходе с теми же строками — список не перечитывался бы | medium | принято: версия растёт при `appliedRows > 0`; пустой проход ничего не меняет |
| 8 | verification | Холодный старт без сети не показывал список (workspace только в памяти) | high | patch: `restoreFromLocalProjection` из `notes` (без миграции) + повтор `refreshAccess` в `DEGRADED`; проверено force-stop→авиарежим→запуск (25 строк, без экрана входа) и возвратом сети |
| 9 | verification | Запись не в `applyInEpoch`: окно между проверкой поколения и коммитом страницы | low | открытый вопрос для sync-эпика |
| 10 | blind | Отладочные `console.*`/панель/зонд базы могли попасть в коммит | high | patch: удалены, продуктовый экран без диагностики (проверено grep’ом) |
| 11 | edge | В `DEGRADED` сессия не восстанавливалась после возврата сети (нет запросов → нет `401`) | high | patch: повтор `refreshAccess` раз в 5 с + проверка на устройстве |
