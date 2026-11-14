---
story: E6-S1
epic: E6
title: "Сессия, которой можно верить: epoch, сокеты до wipe, userId"
status: ready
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

- [ ] `SessionApiOptions` принимает `getEpoch`; `createSessionApi` передаёт его в `createApiClient`.
- [ ] `createWiredSessionController` передаёт `getEpoch: () => controller?.getEpoch() ?? 0`.
- [ ] Тест «ответ тикета после logout отброшен» на собранном контроллере, без ручной подстановки epoch.
- [ ] Тест порядка `epoch + 1` → `closeAllRealtime` → `wipeSessionData` на `createWiredSessionController`;
      проверка «реестр пуст до первого DELETE».
- [ ] Тест «сбой закрытия сокетов не отменяет локальный выход».
- [ ] Сквозной тест офлайн-старт → сеть → `AUTHENTICATED` с `userId` → сокет открытой заметки.
- [ ] Тест «`/me` после logout не воскрешает `userId`».
- [ ] `closeSockets: closeAllRealtime` в `session/index.ts` покрыт тестом композиции.
- [ ] Три записи в `deferred-work.md` получили `resolution:` и не удалены.
- [ ] Гейты 0; границы без diff. Коммит `feat(E6-S1): …` делает разработчик стори.

## Отчёт по сборке
