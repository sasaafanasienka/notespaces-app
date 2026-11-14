---
title: 'E6-S1 — Сессия, которой можно верить: epoch, сокеты до wipe, userId'
type: 'feature'
created: '2026-11-14'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: 'e43f2275d48dfda7b7471e41a02a2d0bebb1a256'
context:
  - '{project-root}/_bmad-output/planning-artifacts/epic-6-sync/epics.md'
  - '{project-root}/_bmad-output/implementation-artifacts/epic-6-context.md'
  - '{project-root}/_bmad-output/implementation-artifacts/epic-6-sync/stories/E6-S1-session-epoch-principal-and-sockets.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Три долга из `deferred-work.md` (E3-S2, E3-S4, E3-S6) сегодня либо не проведены в
production, либо доказаны тестом, который сам подставляет то, что обязан подставить композиционный
корень. `createApiClient` умеет отбрасывать ответ тикета старого поколения, но `createSessionApi` не
принимает `getEpoch`, а `createWiredSessionController` передаёт только `getAccessToken` и
`onUnauthorized` — в `src` нет ни одного вызова, который проводит epoch в HTTP-клиент. Проводка
`closeSockets: closeAllRealtime` существует (`session/index.ts`), но доказана `wipe.test.ts`, который
сам передаёт `closeSockets` и сам зовёт `closeAllRealtime`. `userId` после офлайн-холодного старта
восстанавливается кодом E3H-S1, но сквозного доказательства «офлайн → сеть → `userId` → сокет открытой
заметки» нет. Без этого любой AC синхронизации можно выполнить на данных, которые уже не принадлежат
текущему пользователю.

**Approach:** Провести `getEpoch` от композиционного корня до `createApiClient`; сделать композицию
сессии вызываемой функцией (`createAppSession`), чтобы её — а не тестовую подстановку — проверял тест
порядка `epoch → сокеты → wipe`; доказать восстановление принципала и открытие сокета сквозным тестом
на настоящем контроллере. Ни одного нового правила синхронизации не добавляется.

## Boundaries & Constraints

**Always:** один инкремент epoch на один `signOut` (семантика AD-36 не переоткрывается); `closeSockets`
строго до wipe и внутри того же `signOut`; `wipeSessionData` — одна эксклюзивная транзакция; ответ и
тикет старого поколения отбрасываются до разбора (`client.ts:866`); `PRINCIPAL_RETRY_MS = 5000`,
один таймер, single-flight `ensurePrincipal`; сокет только при непустом `userId` и `AUTHENTICATED`
(AD-2); тесты без сети и реальных таймеров (`FakeTransport`, `FakeWebSocket`, `openTestDatabase`,
инъектированные `timers`); в логах нет токена, тикета и `Authorization` (AD-39).

**Never:** менять `contracts/`, `ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts`, `src/protocol/`,
`package.json`, `steiger.config.ts`, миграции и `src/shared/lib/realtime/**` по существу; менять
backoff `250…30 000`, ping `25 000` и лимиты; добавлять NetInfo, второй таймер восстановления или
второй оркестратор; логировать контент/секреты; реализовывать outbox, push, pull, компакцию, корзину,
`ACCESS_REVOKED`-барьер (это S2–S8); править клиент тикета в `entities/note` — это вне файлов стори
(в production ответ тикета старого поколения и так отбрасывается движком
`requestRealtimeTicket`, `realtime/ticket.ts:96`).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Epoch mid-flight (ticket) | `POST /notes/{id}/realtime-ticket` висит, между отправкой и ответом `signOut()` | `{ applied: false }`, поля `ticket`/`socketUrl` отсутствуют, `onUnauthorized` не вызван, снимок `LOGGED_OUT`, vault пуст | ответ не разбирается, ошибка не поднимается |
| Logout order | живой сокет `(userId, noteId)`, строки `notes`/`yjs_snapshot`/`yjs_updates`/`sync_state` | трасса: `epoch + 1` → реестр сокетов пуст (`realtimeSocketsCount() === 0`) → `wipeSessionData`; в `withExclusiveTransaction` реестр уже пуст | — |
| `closeSockets` бросает | `signOut()` | локальный выход завершён: токены удалены, строк нет, `LOGGED_OUT` | исключение проглатывается |
| Офлайн-старт | refresh-токен в vault, сеть недоступна | `DEGRADED`, `userId === null`, `restoring === false`, ни тикета, ни сокета; строка заметки читается из SQLite | сетевой отказ не чистит данные |
| Сеть вернулась | `refreshAccess()` успешен | `AUTHENTICATED` с непустым `userId`, без перезапуска; `GET /me` уходит сам | `/me` сетью → остаётся `AUTHENTICATED` без `userId`, `REJECTED` не ставится, повтор идёт |
| `/me` после logout | ответ `/me` разрешается после `signOut()` | `userId` не восстанавливается, состояние не меняется | — |

</frozen-after-approval>

## Code Map

- `src/shared/lib/session/api.ts:46–70` — `SessionApiOptions` без `getEpoch`; `createSessionApi`
  создаёт клиент с `transport`/`apiOrigin`/`getAccessToken`/`onUnauthorized`. Добавить
  `getEpoch?: () => number` и передать его.
- `src/shared/lib/session/controller.ts:731–762` — `createWiredSessionController` передаёт только
  `getAccessToken` и `onUnauthorized`; `controller` создаётся после `api` (ленивое замыкание уже
  используется для токена — тот же приём для epoch).
- `src/shared/lib/session/controller.ts:611–643` — `signOut`: `acceptRecovery=false`, один
  `epoch + 1`, `closeSockets` в `try/catch`, best-effort `api.signOut()`, `clearTokens`,
  `wipeSessionData`, `finally` → `signed-out`. Порядок не меняется.
- `src/shared/lib/session/controller.ts:410–481` — `loadUser(epoch)`, `restorePrincipal`,
  `ensurePrincipal` (single-flight `recoveryInFlight`), `PRINCIPAL_RETRY_MS = 5000`.
- `src/shared/api/client.ts:851–877` — `createRealtimeTicket`: `getEpoch?.()` до запроса, сверка до
  `parseRealtimeTicket`; менять нельзя (файл вне разрешённых).
- `src/shared/lib/session/index.ts:54–59` — синглтон `session` с `closeSockets: closeAllRealtime`.
  Вынести сборку в `createAppSession(overrides)` и оставить `session = createAppSession()`.
- `src/shared/lib/session/wipe.ts` — `SESSION_SCOPED_TABLES` (4 таблицы) и одна эксклюзивная
  транзакция; не меняется.
- `src/entities/note/model/noteSession.ts:601–631` — без `userId` сокет не открывается и зовётся
  `recoverPrincipal`; ключ передаётся в `openRealtime` полем `userId`.
- Тесты-образцы: `session/__tests__/controller.test.ts` (`createHarness`, `createManualTimers`,
  `settle`, `openTestDatabase`), `session/__tests__/wipe.test.ts` (`openRealtime` + `FakeWebSocket`),
  `entities/note/model/__tests__/noteSession.test.ts` (`createHarness`, `realtime.opens`).
- Числа/границы: `deferred-work.md` записи E3-S2 (стр. 16), E3-S4 (стр. 24), E3-S6 (стр. 38) —
  дописать `resolution:`, строки не удалять.

## Tasks & Acceptance

**Execution:**
- [x] `src/shared/lib/session/api.ts` — `SessionApiOptions.getEpoch?: () => number`; передать в
      `createApiClient` — без этого проверка поколения недостижима в production.
- [x] `src/shared/lib/session/controller.ts` — `getEpoch: () => controller?.getEpoch() ?? 0` в
      `createWiredSessionController` — ленивое чтение после создания контроллера, без цикла.
- [x] `src/shared/lib/session/index.ts` — вынести `createAppSession(overrides)` с
      `closeSockets: closeAllRealtime` по умолчанию; `session` остаётся синглтоном — чтобы порядок
      доказывался на той же сборке, что и в приложении, а не на подстановке теста.
- [x] `src/shared/lib/session/__tests__/epochWiring.test.ts` — новый: AC1 (тикет mid-flight,
      отсутствие разбора и лога), AC2 (порядок epoch → сокеты → wipe на `createAppSession`, сбой
      закрытия, повторный `signOut`, граница «реестр пуст до первого DELETE»).
- [x] `src/shared/lib/session/__tests__/controller.test.ts` — офлайн-старт (`restoring`, локальное
      чтение), `/me` сетью без `REJECTED`, `/me` после logout на собранном контроллере.
- [x] `src/entities/note/model/__tests__/noteSession.test.ts` — офлайн-старт → сеть → `userId` →
      сокет: без `userId` открытий нет, после восстановления ключ содержит `userId`.
- [x] `_bmad-output/implementation-artifacts/deferred-work.md` — три `resolution:` (E3-S2, E3-S4,
      E3-S6), записи не удаляются.

**Acceptance Criteria:**
- Given клиент, собранный с epoch из `createAppSession`, when тикет в полёте и `signOut()`, then
  `{ applied: false }`, `onUnauthorized` не вызван, vault и снимок не изменились, в логах нет тикета.
- Given `createAppSession` с `closeSockets: closeAllRealtime`, when `signOut()`, then эпоха +1 ровно
  раз, реестр пуст до первого `DELETE`, строк не остаётся; удаление проводки в `index.ts` валит этот
  тест.
- Given refresh-токен и нет сети, when `bootstrap()`, then `DEGRADED`/`userId === null`/`restoring ===
  false`; when сеть вернулась, then `AUTHENTICATED` с `userId`, таймер `5000` и `active` дают тот же
  повтор, single-flight; then сокет открытой заметки открывается с этим `userId`.
- Given `/me` сетью, then `AUTHENTICATED` без `userId`, не `REJECTED`, повтор продолжается; given
  `/me` после logout, then `userId` не восстанавливается.
- Given гейты, then `tsc`/`oxlint`/`steiger ./src`/`vitest run`/`npm run ci` — 0; `contracts/`,
  spine, `transport.ts`, `src/protocol/`, `package.json` без diff; три `resolution:` на месте.

## Implementation Notes

- **`createAppSession` вместо ручной сборки в тесте.** AC2 требует падения теста композиции при
  удалении `closeSockets: closeAllRealtime`. Тест на `vi.mock` проверял бы моки, поэтому сборка вынесена
  в функцию, а синглтон `session` — её вызов. Красный прогон: `evidence/E6-S1-red-close-sockets.md`
  (`expected 1 to be +0` внутри обработчика `/v1/auth/logout`).
- **Замыкание epoch.** `getEpoch: () => controller?.getEpoch() ?? 0` — тот же приём, что у
  `getAccessToken`: `api` создаётся раньше контроллера, но замыкание исполняется на первом ответе.
  Наблюдаемое доказательство — тест с обёрткой `createApiClient`: опции содержат функцию, и её
  значение равно `controller.getEpoch()`.
- **Сеть в `/me` и повторы клиента.** Сетевой отказ GET клиент повторяет сам с настоящими паузами
  (`shouldRetry('GET')`), поэтому тест сначала фиксирует состояние сразу после отказа, а шаги
  `{ fail: 'aborted' }` закрывают серию повторов, не заводя реальных таймеров.
- **Steiger `fsd/no-public-api-sidestep`.** `@/shared/api/__tests__/fakeTransport` нельзя импортировать
  из `entities/note`; сценарий шагов объявлен локально через публичный `TransportError`.
- **Кодировка.** Правка `.md` через PowerShell `Get-Content`/`Set-Content` в 5.1 портит UTF-8
  (файл читается как ANSI): спецификация один раз была испорчена и восстановлена файловым
  инструментом. Все последующие правки документов — только файловыми инструментами.

## Review Triage Log

Обзор выполнялся саморевью: в этой сессии недоступны субагенты (глубина делегирования 1 = 0
остаточных уровней), поэтому слой `blind-hunter` и параллельные ревьюеры не запускались, и это
названо, а не замазано. Проверялся диф против спеки и AC, а не против отчёта исполнителя.

| Находка | Вердикт | Что проверено |
| --- | --- | --- |
| Клиент тикета в `entities/note` (`useOpenNote`) без `getEpoch`: проверка поколения на уровне клиента для тикета недостижима в production | `defer` | Файл не входит в объём стори; рендерера хука в стеке нет, поэтому передачу нельзя закрыть тестом. Поведенческой дыры нет: `requestRealtimeTicket` (`realtime/ticket.ts:96`) отбрасывает тикет мёртвой сессии до открытия сокета. Запись добавлена в `deferred-work.md`. |
| AC2 «повторный `signOut` не инкрементирует epoch второй раз» не выполнен буквально (второй вызов поднимает поколение) | `false` | «Вне объёма» стори запрещает менять семантику epoch (AD-36 не переоткрывается); «за один выход» прочитано как «один инкремент на один `signOut`», и это закрыто тестом (`epochs` подписчика видят ровно одно изменение). |
| AC4 «`sync_state` не пишется без `user_id`» не доказан ограничением схемы | `low` — отклонено | Писателя `sync_state` в `src` нет; `TEXT PRIMARY KEY` в SQLite допускает `NULL`, а `NOT NULL` требует миграции, запрещённой стори. Проверено то, что существует: `user_id` — идентичность строки, wipe её удаляет, `applyInEpoch` откатывает запись. Записано в отчёте стори. |
| Тест `/me` сетью не доводит повтор до успеха | `false` | Повтор того же пути доказан существующим тестом DEGRADED → AUTHENTICATED и новым сквозным тестом в `noteSession.test.ts`, где `refreshAccess()` сам вызывает `/me` и `userId` появляется без перезапуска. |
| Тест порядка зависит от того, что движок не закроет сокет сам при смене epoch | `false` | `signOut` инкрементирует epoch, но не уведомляет движок; закрытие делает только `closeSockets`. Красный прогон это подтверждает: без проводки сокет остаётся живым. |

## Verification

**Commands:**
- `npx tsc --noEmit` — код 0, без вывода
- `npx oxlint` — код 0
- `npx steiger ./src` — код 0, `No problems found!`
- `npx vitest run src/shared/lib/session` — 0
- `npx vitest run src/entities/note/model/__tests__/noteSession.test.ts` — 0
- `npx vitest run` — 0, `Test Files`/`Tests` записать в отчёт стори
- `npm run ci` — 0
- `git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json src/shared/lib/realtime` — пусто
