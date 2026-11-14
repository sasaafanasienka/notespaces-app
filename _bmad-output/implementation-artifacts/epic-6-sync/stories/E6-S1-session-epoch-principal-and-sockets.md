---
story: E6-S1
epic: E6
title: "Сессия, которой можно верить: epoch, сокеты до wipe, userId"
status: done
baseline_commit: f10f4dfae1504f88596620e01170b7c7ba185aa5
depends_on: []
ad: [AD-2, AD-36, AD-37, AD-41, AD-50]
requirements: [FR1, FR10, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, AR6, AR7, AR9, AR13]
---

# E6-S1 — Сессия, которой можно верить: epoch, сокеты до wipe, userId

## Цель

Закрыть три долга из `deferred-work.md`, без которых watermark, push и pull недоказуемы, и закрыть их **на
собранном композиционном корне**, а не на тесте, который сам подставляет то, что должен подставить production:

1. **`getEpoch` доходит до HTTP-клиента.** `createApiClient` умеет отбрасывать ответ тикета старого поколения,
   но `createSessionApi` (`src/shared/lib/session/api.ts`) не принимает `getEpoch` и не передаёт его, а
   `createWiredSessionController` передаёт только `getAccessToken` и `onUnauthorized`. Ни один вызов в `src`
   не передаёт `getEpoch` в клиент сессии, поэтому в production проверка недостижима: ответ, пришедший после
   logout, разбирается и применяется.
2. **`closeAllRealtime()` при logout до wipe.** Проводка уже есть (`session/index.ts` передаёт
   `closeSockets: closeAllRealtime`), но доказательство живёт в `wipe.test.ts`, который **сам** передаёт
   `closeSockets` и **сам** зовёт `closeAllRealtime`. Стори обязана доказать порядок на `createWiredSessionController`
   и на композиции, которую собирает приложение, и не дать проводке исчезнуть незамеченной.
3. **`userId` после офлайн-холодного старта.** Механизм `restorePrincipal`/`ensurePrincipal` уже написан в
   E3H-S1, но долг E3-S6 в `deferred-work.md` не помечен закрытым, а сквозного доказательства «офлайн-старт →
   сеть → `userId` → сокет открытой заметки» нет. Без `userId` ключ AD-2 `(userId, noteId)` неполон, и сокет
   не открывается вовсе.

Это не «доработка ради красоты»: без этих трёх вещей любой AC синхронизации можно выполнить на данных,
которые уже не принадлежат текущему пользователю. Стори не добавляет ни одного правила синхронизации — она
делает существующие правила доказуемыми.

## User story

Как пользователь, я хочу, чтобы выход из аккаунта и потеря сети не оставляли приложение в состоянии, где оно
делает вид, что синхронизируется: старые ответы не должны воскрешать данные, сокеты не должны переживать
очистку, а после офлайн-старта приложение обязано снова узнать, кто я, — чтобы мои заметки синхронизировались
под моим аккаунтом, а не под пустым идентификатором.

## Acceptance Criteria

**AC1 — `getEpoch` проводится в HTTP-клиент на композиционном корне.**
**Given** композиция `createWiredSessionController` (в приложении — синглтон `session` из
`src/shared/lib/session/index.ts`),
**When** она создаёт `SessionApi`,
**Then** `SessionApiOptions` принимает `getEpoch?: () => number` и передаёт его в `createApiClient`,
**And** `createWiredSessionController` передаёт `getEpoch: () => controller?.getEpoch() ?? 0` — значение
читается лениво, после создания контроллера, поэтому циклическая инициализация не возникает,
**And** в `src` больше нет ни одного места, где клиент сессии создаётся без `getEpoch`, если у этого места есть
доступ к контроллеру (проверяется `Select-String` по `createSessionApi`/`createWiredSessionController`),
**And** **Given** запрос `POST /notes/{id}/realtime-ticket` в полёте (`FakeTransport` держит ответ),
**When** между отправкой и ответом вызывается `signOut()` и epoch инкрементируется,
**Then** результат равен `{ applied: false }`, тикет не разобран, `onUnauthorized` не вызван, снимок сессии и
vault не изменились, в логах нет ни тикета, ни токена.

**AC2 — Logout: epoch, затем сокеты, затем wipe, и именно в этом порядке.**
**Given** открыт живой realtime-сокет для `(userId, noteId)` через `openRealtime`, в базе есть строки `notes`,
`yjs_snapshot`, `yjs_updates`, `sync_state` и (после E6-S2) `outbox`,
**When** вызывается `signOut()` у контроллера, собранного `createWiredSessionController` с
`closeSockets: closeAllRealtime`,
**Then** порядок наблюдаем и фиксируется трассой: (1) `epoch + 1` ровно один раз, (2) `closeAllRealtime`
(`realtimeSocketsCount() === 0`, реестр пуст), (3) `wipeSessionData` одной эксклюзивной транзакцией,
**And** ни один `DELETE` не выполняется до закрытия сокетов; проверка — обёртка драйвера, которая в
`withExclusiveTransaction` первой строкой утверждает «реестр пуст»,
**And** **Given** `closeSockets` бросает исключение, **When** `signOut()`, **Then** локальный выход всё равно
завершается: токены удалены, данные очищены, состояние `LOGGED_OUT`,
**And** `signOut()` идемпотентен по эффекту: повторный вызов не инкрементирует epoch второй раз «за один
выход» и не оставляет ни одной строки,
**And** проводка `closeSockets: closeAllRealtime` в `src/shared/lib/session/index.ts` сохранена; её удаление
валит тест композиции, а не только тест контроллера.

**AC3 — `userId` восстанавливается после офлайн-холодного старта, и сокет открытой заметки открывается.**
**Given** в vault есть refresh-токен, сети нет,
**When** приложение стартует (`bootstrap()`),
**Then** сессия — `DEGRADED`, `userId === null`, `restoring === false`; запросов тикета нет, сокет не
открывается (ключ AD-2 неполон), список читается из SQLite,
**And** **When** сеть возвращается и `refreshAccess()` завершается успешно, **Then** сессия —
`AUTHENTICATED` **с непустым `userId`** без перезапуска процесса: `GET /me` выполняется автоматически, а не
«когда-нибудь потом»,
**And** повтор идёт с интервалом `PRINCIPAL_RETRY_MS = 5 000` мс и по переходу `AppState` в `active`;
одновременно в полёте не более одного восстановления (`ensurePrincipal` single-flight); новый таймер не
заводится,
**And** **Given** `/me` падает сетью, **Then** сессия остаётся `AUTHENTICATED` без `userId`, повтор
продолжается, `REJECTED` не выставляется (токены валидны),
**And** **Given** `userId` восстановлен, **When** открывается заметка, **Then** `useOpenNote` получает
непустой `userId` и открывает сокет; в тесте с фейковым realtime ключ соединения содержит этот `userId`,
**And** **Given** ответ `/me` пришёл после logout, **When** он разрешается, **Then** `userId` не
восстанавливается и состояние не меняется (проверка epoch до записи).

**AC4 — Ни одна запись под старым поколением не применяется.**
**Given** `applyInEpoch(epoch, task)` и logout посреди задачи,
**When** задача пытается записать строки,
**Then** результат `{ applied: false }`, транзакция откатывается, строки не появляются,
**And** это поведение не меняется стори; оно проверяется как условие, на которое опираются S2/S3/S4,
**And** `sync_state` не читается и не пишется без `user_id`: строка курсора принадлежит пользователю, а
logout её удаляет вместе с остальными (AD-37).

**AC5 — Границы, гейты, долги.**
**Given** полный прогон,
**When** гоняют гейты,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** `contracts/` (включая 1.1.0), `ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts`,
`src/protocol/`, `package.json` — без diff; новых зависимостей нет,
**And** `src/shared/lib/realtime/**` и `src/protocol/**` не меняются по существу: backoff `250…30 000`, ping
`25 000`, лимиты `524 288`/`1 048 576`/`921 600`/`16 384` прежние,
**And** в `deferred-work.md` три записи получают `resolution:`: E3-S2 (`getEpoch` проведён, тест на
композиционном корне), E3-S4 (`closeAllRealtime` до wipe доказан на `createWiredSessionController`), E3-S6
(`userId` восстанавливается после офлайн-старта, сокет открывается); записи не удаляются,
**And** в `console`, отчётах и evidence нет ни токена, ни тикета, ни `Authorization` (AD-39).

## Файлы/пути

- `src/shared/lib/session/api.ts` — `SessionApiOptions.getEpoch?: () => number`; передача в `createApiClient`.
- `src/shared/lib/session/controller.ts` — `createWiredSessionController` передаёт `getEpoch` ленивым
  замыканием; `createSessionController` не меняет поведение epoch/logout.
- `src/shared/lib/session/index.ts` — композиция остаётся единственной точкой, где `closeSockets:
  closeAllRealtime`; здесь же проверяется, что клиент сессии получает epoch.
- `src/shared/lib/session/__tests__/epochWiring.test.ts` — новый: epoch mid-flight, отказ после logout,
  отсутствие второго refresh, отсутствие тикета в логах.
- `src/shared/lib/session/__tests__/controller.test.ts` — порядок epoch → сокеты → wipe на
  `createWiredSessionController`; `DEGRADED → AUTHENTICATED` с `userId`.
- `src/shared/lib/session/__tests__/wipe.test.ts` — существующий тест не удаляется; он остаётся проверкой
  `wipeSessionData`, но перестаёт быть **единственным** доказательством порядка.
- `src/entities/note/model/__tests__/noteSession.test.ts` — открытие сокета после восстановления `userId`
  (без `userId` сокета нет; с ним — есть).
- `_bmad-output/implementation-artifacts/deferred-work.md` — три `resolution:`.

**Где именно сегодняшнее поведение не доказано (проверено по коду, не по описанию):**

- `src/shared/lib/session/api.ts:64–70` — `createSessionApi` создаёт клиент без `getEpoch`; параметра в
  `SessionApiOptions` нет.
- `src/shared/lib/session/controller.ts:731–761` — `createWiredSessionController` передаёт только
  `getAccessToken` и `onUnauthorized`.
- `src/shared/api/client.ts:856–868` — проверка epoch существует и работает, но только если `getEpoch`
  передан.
- `src/shared/lib/session/__tests__/wipe.test.ts:215–218` — порядок доказывается тестом, который сам передаёт
  `closeSockets` и сам вызывает `closeAllRealtime`.
- `src/shared/lib/session/controller.ts:365–372`, `:430–443` — восстановление принципала написано, но
  сквозного теста «офлайн → сеть → `userId` → сокет» нет.

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/shared/lib/session
npx vitest run src/entities/note/model/__tests__/noteSession.test.ts
npx vitest run
npm run ci
```

Точечно (AC1, AC2):

```text
npx vitest run src/shared/lib/session/__tests__/epochWiring.test.ts
npx vitest run src/shared/lib/session/__tests__/controller.test.ts
```

Проводка epoch и сокетов (обязана найти ровно композиционный корень и клиент сессии):

```text
Select-String -Path src\shared\lib\session\*.ts -Pattern 'getEpoch|closeAllRealtime|closeSockets'
Select-String -Path src\shared\lib\session\index.ts -Pattern 'closeSockets: closeAllRealtime'
```

Долги закрыты:

```text
Select-String -Path _bmad-output\implementation-artifacts\deferred-work.md -Pattern 'E3-S2|E3-S4|E3-S6|resolution'
```

Диф границ:

```text
git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json src/shared/lib/realtime
git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
```

## Вне объёма

Синхронизация (outbox, push, pull, change feed, корзина) — это S2–S8, здесь нет ни одной новой таблицы и ни
одного нового правила обмена. Изменение семантики epoch (когда именно инкрементируется, сколько раз) —
AD-36 не переоткрывается. Добавление NetInfo или второго таймера восстановления. Правки realtime-движка по
существу (backoff, ping, коды закрытия, лимиты) и `src/protocol/`. Правки `contracts/`, spine,
`transport.ts`, `package.json`. Логирование токенов/тикетов. Миграции — их нет.

## Ссылки на AD

- AD-2 — ключ сокета только `(userId, noteId)`; поэтому `userId` после офлайн-старта — не удобство, а условие
  открытия сокета.
- AD-36 — четыре состояния сессии, `DEGRADED` без сети, `REJECTED` только по решению сервера, `LOGGED_OUT`
  только явно; epoch у каждой исходящей операции; logout инкрементирует epoch и делает старые ответы
  недействительными.
- AD-37 — все локальные строки привязаны к `userId`; logout и смена пользователя — полный wipe; `DEGRADED` и
  `REJECTED` данные не чистят.
- AD-41 — три состояния, три владельца: сессия не становится вторым стором; снимок читается через
  `useSyncExternalStore`.
- AD-50 — композиция живёт на слое `app`/`shared/lib/session`; `pages` не импортируют движки; `wipe.ts`
  realtime не видит.

## Задачи (чеклист)

- [x] `SessionApiOptions` принимает `getEpoch`; `createSessionApi` передаёт его в `createApiClient`.
- [x] `createWiredSessionController` передаёт `getEpoch: () => controller?.getEpoch() ?? 0`.
- [x] Тест «ответ тикета после logout отброшен» на собранном контроллере, без ручной подстановки epoch.
- [x] Тест порядка `epoch + 1` → `closeAllRealtime` → `wipeSessionData` на `createWiredSessionController`;
      проверка «реестр пуст до первого DELETE».
- [x] Тест «сбой закрытия сокетов не отменяет локальный выход».
- [x] Сквозной тест офлайн-старт → сеть → `AUTHENTICATED` с `userId` → сокет открытой заметки.
- [x] Тест «`/me` после logout не воскрешает `userId`».
- [x] `closeSockets: closeAllRealtime` в `session/index.ts` покрыт тестом композиции.
- [x] Три записи в `deferred-work.md` получили `resolution:` и не удалены.
- [x] Гейты 0; границы без diff. Коммит `feat(E6-S1): …` делает разработчик стори.

## Отчёт по сборке

**Дата:** 2026-11-14. **Baseline:** `e43f2275d48dfda7b7471e41a02a2d0bebb1a256`. **Спека:**
`spec-e6-s1-session-epoch-principal-and-sockets.md`. **Красный прогон стража проводки:**
`evidence/E6-S1-red-close-sockets.md`.

### Что изменено

| Файл | Что |
| --- | --- |
| `src/shared/lib/session/api.ts` | `SessionApiOptions.getEpoch?: () => number`; передаётся в `createApiClient`. Клиент сессии получает поколение на композиционном корне, а не только в тестах (AD-36, AR6). |
| `src/shared/lib/session/controller.ts` | `createWiredSessionController` передаёт `getEpoch: () => controller?.getEpoch() ?? 0` — ленивое замыкание того же рода, что и `getAccessToken`: к моменту первого ответа контроллер уже создан, цикла инициализации нет. |
| `src/shared/lib/session/index.ts` | Сборка вынесена в `createAppSession(overrides)`, синглтон `session = createAppSession()`. `closeSockets: overrides.closeSockets ?? closeAllRealtime` — поведение по умолчанию, а не аргумент вызывающего. |
| `src/shared/lib/session/__tests__/epochWiring.test.ts` | Новый файл, 5 тестов: `getEpoch` реально передан в клиент сессии; ответ тикета после `signOut()` даёт `{ applied: false }` без разбора и без `onUnauthorized`; порядок `epoch + 1` → реестр сокетов пуст → `wipe` на `createAppSession`; сбой `closeSockets` не отменяет выход; один инкремент на один выход и пустая база после повтора. |
| `src/shared/lib/session/__tests__/controller.test.ts` | +3 теста (31 против 28): офлайн-старт с локальным чтением из SQLite, `/me` сетью без `REJECTED` и с вооружённым повтором, `/me` после logout на `createWiredSessionController`. Старые тесты не тронуты. |
| `src/entities/note/model/__tests__/noteSession.test.ts` | +1 тест (62 против 61): сквозная связка «офлайн-старт → сеть → `userId` → сокет» на настоящем `createAppSession` и фейковом realtime; плюс single-flight двух одновременных `ensurePrincipal()`. |
| `_bmad-output/implementation-artifacts/deferred-work.md` | `resolution:` у E3-S2, E3-S4, E3-S6 (строки не удалены) + одна новая запись про клиент тикета. |
| `_bmad-output/implementation-artifacts/spec-e6-s1-…md`, `evidence/E6-S1-red-close-sockets.md` | Спека и доказательство красного прогона. |

### Какие старые ожидания переписаны и почему

**Ни одно старое ожидание не переписано.** Это осознанно: AC1–AC4 закрывают проводку и
доказательство, а не меняют поведение. `wipe.test.ts` (4 теста) остался на месте и остаётся проверкой
самого `wipeSessionData`; он перестал быть **единственным** доказательством порядка, но его ожидания
не менялись. Поведение `signOut`, `ensurePrincipal`, `applyInEpoch`, компакции и realtime-движка не
тронуто: `src/shared/lib/realtime/**` и `src/protocol/**` без diff.

### Гейты (фактические)

| Команда | Код | Вывод |
| --- | --- | --- |
| `npx tsc --noEmit` | 0 | без вывода |
| `npx oxlint` | 0 | `Found 0 warnings and 0 errors`, 341 файл, 97 правил |
| `npx steiger ./src` | 0 | `√ No problems found!` |
| `npx vitest run src/shared/lib/session` | 0 | 5 файлов / **73** теста (`machine` 27, `secureStoreVault` 6, `wipe` 4, `epochWiring` 5, `controller` 31) |
| `npx vitest run src/entities/note/model/__tests__/noteSession.test.ts` | 0 | 1 файл / **62** теста |
| `npx vitest run` | 0 | **125 файлов / 1361 тест** (было 124 / 1352: +1 файл, +9 тестов) |
| `npm run ci` | 0 | `typecheck` + `lint` + `steiger` + `test`; 125 / 1361 |
| Точечно `epochWiring.test.ts` / `controller.test.ts` | 0 | 5 / 5 и 31 / 31 |

Диф границ пуст:

```text
git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json src/shared/lib/realtime
```

Проводка найдена ровно там, где должна (AC1): `Select-String -Path src\shared\lib\session\*.ts
-Pattern 'getEpoch|closeAllRealtime|closeSockets'` — `api.ts` (тип + передача), `controller.ts`
(замыкание), `index.ts` (`closeSockets: closeAllRealtime` в `createAppSession`).

### Отклонения и решения

1. **`createAppSession` — новая публичная функция среза.** AC2 требует, чтобы удаление проводки
   валило **тест композиции**, а не тест контроллера; без вызываемой сборки такой тест пришлось бы
   писать на `vi.mock` четырёх модулей и он проверял бы моки, а не сборку. Функция создаёт ровно то,
   что создавал синглтон, синглтон остался прежним по смыслу, поведение по умолчанию —
   `closeAllRealtime`. Красный прогон (проводка убрана, тест падает на `expected 1 to be +0` внутри
   обработчика `/v1/auth/logout`) лежит в `evidence/E6-S1-red-close-sockets.md`.
2. **«Повторный `signOut` не инкрементирует epoch второй раз» прочитано как «один выход — один
   инкремент».** Менять семантику epoch (когда и сколько раз) стори прямо запрещает («Вне объёма»,
   AD-36 не переоткрывается), поэтому тест утверждает ровно один инкремент на вызов и пустую базу
   после повторного вызова, а не «второй вызов не меняет epoch».
3. **AC4 про `sync_state` без `user_id` проверен на уровне схемы, а не ограничения.** Писателя
   `sync_state` в `src` пока нет (он появляется в S2/S4), а `TEXT PRIMARY KEY` в SQLite допускает
   `NULL`, поэтому `NOT NULL` потребовал бы миграции — миграции стори запрещены. Проверено то, что
   есть: `user_id` — единственная идентичность строки (`migrations.test.ts`), wipe удаляет её вместе с
   остальными (AC2-тест), `applyInEpoch` откатывает запись старого поколения (существующий тест).
4. **`/me` сетью проверен на состоянии сразу после отказа, а не на его повторе.** Сетевой отказ
   идемпотентного GET клиент повторяет сам (`shouldRetry('GET')`) с настоящими паузами
   `HTTP_BASE_DELAY_MS`; ждать их в тесте — значит завести реальные таймеры, что NFR2 запрещает.
   Поэтому тест фиксирует `AUTHENTICATED` без `userId`, сохранённые токены и вооружённый интервал
   `5 000`, а восстановление `userId` после возврата сети доказано через `refreshAccess()` (существующий
   тест + новый сквозной) — именно этот путь и происходит в production.
5. **Локальный транспорт в `noteSession.test.ts` вместо `FakeTransport`.** Steiger
   `fsd/no-public-api-sidestep` запрещает импорт `@/shared/api/__tests__/fakeTransport` из чужого
   среза; сценарий шагов объявлен в тесте (30 строк) и использует публичный `TransportError`.
6. **Спека длиннее мягкого потолка** (≈12,5 КБ против 900–1600 токенов). Взято «оставить полную
   спеку»: три долга одной стори нельзя резать, иначе получается «полу-сессия», которую эпик прямо
   запрещает; объём сопоставим со спеками E3H/E4/E5 в этом же репозитории.

### Что осталось открытым

Клиент тикета в `entities/note` (`useOpenNote`) по-прежнему создаётся без `getEpoch`: файл не входит
в объём стори, а рендерера хука в стеке нет. Поведенческой дыры нет — `requestRealtimeTicket`
отбрасывает тикет мёртвой сессии до открытия сокета, — но проверка на уровне HTTP-клиента для тикета
остаётся недостижимой. Запись добавлена в `deferred-work.md` с тем, что её закроет.
