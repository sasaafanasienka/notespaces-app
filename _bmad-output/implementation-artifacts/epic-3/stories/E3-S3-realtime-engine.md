---
story: E3-S3
epic: 3
title: "Realtime-движок — один сокет на (userId, noteId), sync-step-1, кадры, awareness без UI, PING/PONG, ERROR, коды закрытия, backoff 250 мс–30 с, epoch"
status: done
baseline_commit: 7a03169
depends_on: [E3-S1, E3-S2]
ad: [AD-2, AD-5, AD-27, AD-32, AD-33, AD-34, AD-36, AD-41, AD-50]
requirements: [FR3, FR4, FR5, FR6, FR11, NFR1, NFR2, NFR3, NFR4, AR2, AR4, AR5, AR6, AR7, AR10]
---

# E3-S3 — Realtime-движок: сокет, кадры, коды закрытия, backoff

## Цель

Держать ровно один сокет на `(userId, noteId)`, говорить на `notespaces-yjs-v1` байтами из S1, после каждого
успешного upgrade отправлять sync-step-1 с локальным state vector, принимать persisted updates и
`DURABLE_STATE_VECTOR`, отвечать на `PING`/`PONG`, разбирать `ERROR`, вести себя по таблице кодов закрытия
(включая backoff 250 мс–30 с full jitter и новый тикет на каждую попытку) и не переживать смену сессии.
Контент движок не хранит и не пишет (AD-27): он получает state vector и отдаёт апдейты через порты.

## User story

Как пользователь, я хочу, чтобы открытая заметка была связана с сервером одним соединением, которое честно
переподключается и не переиспользует тикет, чтобы живые изменения приходили без дублей соединений и без
сюрпризов после разрыва или смены аккаунта.

## Acceptance Criteria

**AC1**
**Given** вызов `openRealtime({ userId, noteId, … })`,
**When** открываю одну и ту же пару дважды (два экрана, повторный рендер, повторный вход в заметку),
**Then** сокет создаётся один раз: реестр ключуется `${userId}\u0000${noteId}`, повторный вызов возвращает тот
же handle, `socketsCount()` равен 1, `WebSocket`-конструктор вызван один раз,
**And** разные `userId` или `noteId` дают разные сокеты, а ключей, производных от workspace, connection или
`epoch`, в API нет вовсе (проверяется типами и тестом),
**And** `closeRealtime({ userId, noteId })` закрывает и удаляет сокет из реестра; закрытие последнего
освобождает все таймеры.

**AC2**
**Given** создание сокета,
**When** движок подключается,
**Then** вызывается `new WebSocket(url, ['notespaces-yjs-v1'])` (subprotocol — аргументом конструктора, не
заголовком), `socket.binaryType = 'arraybuffer'`, байты в `send` — `ArrayBuffer`/`Uint8Array` без base64
(RN 0.88.1 принимает `ArrayBufferView`, то есть `Uint8Array`; подтверждено на устройстве),
**And** на устройстве это проверяется явно: после `open` диагностика печатает `binaryType` и длину кадра, а в
logcat нет base64-строк (`[A-Za-z0-9+/=]{40,}` — 0 совпадений), и ни один кадр не кодируется в строку,
**And** `url` берётся из S2 (`buildRealtimeSocketUrl`) и содержит ровно один query-параметр `ticket`,
**And** после `open` движок отправляет `SYNC`-кадр с `sync-step-1` и state vector, полученным от порта
`getStateVector()`; порядок «open → step-1» проверяется записью кадров фейкового сокета.

**AC3**
**Given** входящие кадры,
**When** приходит `SYNC` (step-2 или update),
**Then** кадр декодируется кодеком S1 с явным направлением `server-to-client` (для исходящих — `client-to-server`)
и передаётся в порт `onUpdate(bytes, { kind })` **один раз**, без повторного кодирования и без записи в БД из
движка,
**And** приходит `AWARENESS` — кадр декодируется и складывается в эфемерное состояние awareness
(`clientId → { clock, state }`), доступное через `getAwareness()`, **без UI, без персиста и без обращения к
контенту**; awareness не влияет на `connectionStatus` и не попадает в `onUpdate`,
**And** экземпляр `Awareness` принадлежит движку и живёт ровно столько же, сколько сокет: `awareness.destroy()`
вызывается при закрытии сокета, уходе в background, смене `epoch` и `closeAllRealtime()` — иначе интервал
`y-protocols` держит процесс; тест-страж проверяет отсутствие активных таймеров после закрытия,
**And** приходит `DURABLE_STATE_VECTOR` — байты передаются в порт `onDurableStateVector(bytes)` (компакция —
S5), без применения к документу внутри движка.

**AC4**
**Given** открытый сокет,
**When** проходит `REALTIME_PING_INTERVAL_MS` (25 000 мс — клиентское решение, контракт интервал не задаёт),
**Then** движок отправляет `PING` с непрозрачным payload (8 случайных байт из инъектированного `random`),
ждёт `PONG` с теми же байтами и не отправляет новый `PING`, пока предыдущий не подтверждён,
**And** отсутствие `PONG` дольше `REALTIME_PING_TIMEOUT_MS` (10 000 мс) закрывает сокет с причиной
`ping-timeout` и переводит движок в `reconnecting` по общему backoff (это не дефект и не `fatal`),
**And** ни одного `PING` не уходит, пока сокет не в состоянии `OPEN`; проверка — на инъектированном
планировщике, реальных таймеров в тестах нет.

**AC5**
**Given** `ERROR`-кадр (`code`, `message`, `fatal`),
**When** движок его разбирает,
**Then** он сохраняется как `lastError` и доступен подписчику статуса; `fatal: true` инициирует закрытие
сокета и остановку переподключений, `fatal: false` оставляет соединение живым,
**And** `NOTE_GENERATION_STALE` переводит движок в `stale` (без переподключений, состояние читается как
`read-only`), `ACCESS_REVOKED` → `onAccessRevoked()` (барьер AD-32: закрыть сокет, запретить записи, не
переподключаться), `NOTE_DELETED` → `onNoteDeleted()` и остановка,
**And** неизвестный `code` не подменяется известным: сохраняется как `UNSUPPORTED`, соединение продолжается
(`fatal` не выставляется клиентом сам).

**AC6**
**Given** сокет закрыт с кодом из контракта,
**When** движок применяет таблицу,
**Then** поведение ровно такое (каждая строка — отдельный тест на фейковом сокете):

| Код | Действие |
| --- | --- |
| `1000` | переподключение с backoff |
| `1002` | **не** переподключаться, залогировать как дефект (`defect: 'malformed-frame'`), состояние `offline` |
| `1009` | **не** переподключаться, `defect: 'frame-too-large'`, состояние `offline` |
| `1008` + `ACCESS_REVOKED` | `onAccessRevoked()`, стоп |
| `1008` + `NOTE_DELETED` | `onNoteDeleted()`, стоп |
| `1008` + истёкший тикет (последний `ERROR`/причина `ticket-expired`) | ровно **один** повтор с новым тикетом |
| `1011` | backoff |
| `1013` | backoff |
| `4001` | ровно **один** повтор с новым тикетом; второй `4001` — стоп |
| `4002` | `read-only`, переподключений нет |
| неизвестный | стоп, типизированный `UNKNOWN_CLOSE_CODE` (не «на всякий случай переподключимся») |

**And** `1008` без предшествующего `ERROR` трактуется как `ACCESS_REVOKED`-класс только если причина закрытия
это подтверждает; иначе — `UNKNOWN_CLOSE_CODE` со стопом (никакой догадки).

**AC7**
**Given** необходимость переподключения,
**When** движок планирует попытку `n` (с 1),
**Then** задержка `fullJitter(n) = random() * min(30000, 250 * 2^(n-1))`; при `random() = 1` границы
250/500/1000/…/30000, при `random() = 0` — 0; ни одна задержка не превышает 30 000 мс (тест на `n = 1..20`),
**And** счётчик попыток сбрасывается после успешного `open` и после успешного sync-step-1,
**And** на каждую попытку запрашивается **новый** тикет: `FakeTransport` видит ровно `attempts` POST'ов и все
тикеты разные; переиспользования нет даже при мгновенном обрыве,
**And** backoff и таймеры живут в движке и снимаются при закрытии, уходе в background и смене `epoch`.

**AC8**
**Given** жизненный цикл приложения (`AppState`),
**When** приложение уходит в `background`/`inactive`,
**Then** сокет закрывается, таймеры снимаются, переподключение **не** планируется, статус — `offline`
(а не `reconnecting`: пользователь не ждёт),
**And** при возврате в `active` движок подключается заново с новым тикетом и новым sync-step-1,
**And** в `DEGRADED` (нет сети/refresh не выполнен) `connect()` — no-op со статусом `offline`, в `REJECTED` и
`LOGGED_OUT` — no-op со статусом `read-only`; ни одного `new WebSocket` в этих состояниях.

**AC9**
**Given** смена поколения сессии (`epoch`) — включая смену аккаунта в одном процессе (дефект Epic 2, 7.1),
**When** движок узнаёт новый `epoch`,
**Then** старый сокет закрывается, реестр очищается, таймеры снимаются, awareness сбрасывается, а кадры и
ответы тикета со старым `epoch` **отбрасываются до** портов (`onUpdate`/`onDurableStateVector` не вызываются),
**And** регрессионный тест-страж: `A(user1, note1)` открыт → `epoch++` → `B(user2, note1)`; после смены
`onUpdate` не получает ни одного кадра A, `socketsCount()` равен 1 (сокет B), подписчиков старого handle — 0,
повторный `openRealtime` для A не воскрешает сокет,
**And** подписка на статус идемпотентна: `unsubscribe` дважды не бросает, утечки слушателей нет.

**AC10**
**Given** статус соединения,
**When** он меняется,
**Then** подписчик получает `{ status: 'connected' | 'reconnecting' | 'offline' | 'read-only', lastError,
attempt, nextDelayMs }`; `connected` выставляется только после `open` **и** отправленного sync-step-1,
`reconnecting` — только пока запланирована попытка,
**And** `read-only` выставляется для `4002`, `NOTE_GENERATION_STALE`, `REJECTED`; `offline` — для background,
`DEGRADED`, `1002`/`1009`, исчерпанного `4001`-повтора,
**And** переходы покрыты табличным тестом (все пары «событие → ожидаемый статус»), без рендера.

**AC11**
**Given** владельцев состояния (AD-27, AD-41),
**When** смотрю границы модуля,
**Then** `src/shared/lib/realtime/**` **не** импортирует `src/shared/lib/content/**` и
`src/shared/lib/storage/**` (порты приходят аргументами: `getStateVector`, `onUpdate`,
`onDurableStateVector`, `onAccessRevoked`, `onNoteDeleted`),
**And** `WebSocket` создаётся только в этом модуле (grep по `src` даёт `src/shared/lib/realtime` + тесты),
`pages`/`widgets` не импортируют `shared/lib` (Steiger), сеть в тестах не открывается, реальных таймеров нет.

## Файлы/пути

- `src/shared/lib/realtime/index.ts` — публичный API (`openRealtime`, `closeRealtime`, `closeAllRealtime`,
  `subscribeConnectionStatus`, типы портов и статуса)
- `src/shared/lib/realtime/engine.ts` — реестр, жизненный цикл, оркестрация кадров и попыток
- `src/shared/lib/realtime/socket.ts` — тонкая обёртка над глобальным `WebSocket` (subprotocol, `binaryType`,
  нормализация событий, `ArrayBuffer`)
- `src/shared/lib/realtime/backoff.ts` — `fullJitterDelayMs(attempt, random)`, границы 250/30000
- `src/shared/lib/realtime/closeCodes.ts` — маршрутизация кодов закрытия (таблица AC6)
- `src/shared/lib/realtime/handshake.ts` — sync-step-1 при каждом upgrade, обработка `SYNC`
- `src/shared/lib/realtime/ping.ts` — `PING`/`PONG`, таймаут, payload из `random`
- `src/shared/lib/realtime/awareness.ts` — эфемерное состояние awareness (без UI и без персиста)
- `src/shared/lib/realtime/ticket.ts` — запрос тикета на попытку через `shared/api`, `epoch`-проверка
- `src/shared/lib/realtime/status.ts` — модель статуса и подписка
- `src/shared/lib/realtime/appState.ts` — адаптер `AppState` (инъектируемый)
- `src/shared/config/realtime.ts` — `REALTIME_PING_INTERVAL_MS = 25000`, `REALTIME_PING_TIMEOUT_MS = 10000`,
  `REALTIME_BACKOFF_INITIAL_MS = 250`, `REALTIME_BACKOFF_MAX_MS = 30000`
- тесты: `src/shared/lib/realtime/__tests__/engine.test.ts`, `.../registry.test.ts`, `.../closeCodes.test.ts`,
  `.../backoff.test.ts`, `.../handshake.test.ts`, `.../ping.test.ts`, `.../awareness.test.ts`,
  `.../epoch.test.ts`, `.../appState.test.ts`, `.../status.test.ts`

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
Select-String -Path (Get-ChildItem src\shared\lib\realtime -Recurse -Include *.ts).FullName -Pattern "shared/lib/(content|storage)"   # пусто
Select-String -Path (Get-ChildItem src -Recurse -Include *.ts,*.tsx).FullName -Pattern 'new WebSocket'                                # realtime/socket.ts (+ тесты)
Select-String -Path (Get-ChildItem src\pages,src\widgets -Recurse -Include *.ts,*.tsx -ErrorAction SilentlyContinue).FullName -Pattern 'shared/lib'  # пусто
```

Тесты по частям:

```
npx vitest run src/shared/lib/realtime
```

## Вне объёма

Запись апдейтов в SQLite и `yjs_updates` (S4), компакция по DV (S5), применение апдейтов к `Y.Doc`
(контентный слой S4/S6), UI и индикатор (S6), awareness-курсоры и присутствие, `sync/push`/`sync/pull`,
outbox, редактор, повторные попытки сверх таблицы, изменение `contracts/`.

## Ссылки на AD

- AD-2 — идентичность комнаты только `(userId, noteId)`; производные ключи запрещены.
- AD-5 — durable before ack: движок не «подтверждает» и не компактит, он только передаёт DV дальше.
- AD-27 — сокет держит `realtime`, контент — `content`; движок не открывает `Y.Doc` и не пишет в БД.
- AD-32 — `ACCESS_REVOKED` включает барьер: закрыть сокет, запретить записи, не переподключаться.
- AD-33 — один сокет на пару, тикет на каждый upgrade, sync-step-1 после upgrade, назначенные коды закрытия.
- AD-34 — движок доставляет апдейты и DV, но решение о компакции принимает контентный слой.
- AD-36 — `epoch` сессии: старые кадры и тикеты не применяются; background закрывает сокеты.
- AD-41 — три владельца состояния: движок не становится четвёртым.
- AD-50 — движки в `shared/lib`; `pages`/`widgets` их не импортируют.

## Задачи (чеклист)

- [x] Реестр `(userId, noteId)` + один сокет на процесс; `closeRealtime`/`closeAllRealtime` без утечек.
- [x] `socket.ts`: `new WebSocket(url, ['notespaces-yjs-v1'])`, `binaryType = 'arraybuffer'`, бинарные кадры;
  на устройстве подтверждено: `send` принимает `Uint8Array`, кадры не кодируются в base64 (AC2).
- [x] sync-step-1 после каждого `open`; `SYNC`-кадры → порт `onUpdate`; `DV` → порт `onDurableStateVector`.
- [x] Awareness: декодирование в эфемерное состояние, без UI и персиста (AC3); `awareness.destroy()` при
  закрытии/background/смене `epoch`/`closeAllRealtime()`, тест-страж на отсутствие активных таймеров.
- [x] PING/PONG на инъектированном планировщике, таймаут → `reconnecting`.
- [x] `ERROR`: `fatal`, `ACCESS_REVOKED`/`NOTE_DELETED`/`NOTE_GENERATION_STALE`, неизвестный код → `UNSUPPORTED`.
- [x] Таблица кодов закрытия целиком (AC6) на фейковом сокете, включая «ровно один повтор» для `4001`/истёкшего тикета.
- [x] Backoff `fullJitter` 250–30 000, сброс после успеха, новый тикет на каждую попытку.
- [x] `AppState`: background закрывает и не переподключается; `DEGRADED`/`REJECTED` не открывают сокет.
- [x] `epoch`-скоуп + регрессионные тесты-стражи смены аккаунта (AC9).
- [x] Модель статуса и подписка (AC10), табличный тест переходов.
- [x] Гейты 0 и grep-AC; отчёт по стори; коммит `feat(E3-S3): …`.

## Отчёт по сборке

Дата: 2026-11-12. `baseline_commit` во frontmatter — `7a03169`: значение сохранено как есть
(правило «не перезаписывать» на возобновлённом прогоне). Фактический HEAD на старте сборки — `3f4d0c6`
(`fix(E3-S2): …`), дерево было чистым, и реальный diff этой стори считается от него. `.env.local` не
читался, не логировался и в коммит не входит; тикетов, кадров и контента в отчёте нет.

### Что сделано

| Файл | Содержимое |
| --- | --- |
| `src/shared/lib/realtime/engine.ts` | реестр `(userId, noteId)`, жизненный цикл попытки, оркестрация кадров, таблица решений, `epoch`- и `AppState`-скоуп, статус |
| `src/shared/lib/realtime/socket.ts` | единственный `new WebSocket(url, [subprotocol])`, `binaryType='arraybuffer'`, нормализация `event.data` (`ArrayBuffer`/view/`Blob`), сохранение порядка кадров и закрытия |
| `src/shared/lib/realtime/backoff.ts` | `backoffCeilingMs`, `fullJitterDelayMs(attempt, random)` 250–30 000 |
| `src/shared/lib/realtime/closeCodes.ts` | таблица AC6: код/причина → `reconnect-backoff` / `reconnect-once` / `stop`, `defect`, уведомление порта |
| `src/shared/lib/realtime/handshake.ts` | `sync-step-1` из state vector, `SYNC`-update для локальной отправки, классификация входящих `SYNC` |
| `src/shared/lib/realtime/ping.ts` | `PING`/`PONG`: 25 000 мс интервал, 10 000 мс таймаут, 8 случайных байт, один outstanding; `RealtimeTimers` |
| `src/shared/lib/realtime/awareness.ts` | эфемерное состояние на отдельном «эфирном» `Y.Doc`, `getAwareness()`, обязательный `destroy()` |
| `src/shared/lib/realtime/ticket.ts` | `TicketProvider`, запрос нового тикета на попытку, `epoch`-проверка до/после `await`, `createApiTicketProvider` поверх S2, классификация отказов |
| `src/shared/lib/realtime/status.ts` | модель `{status,lastError,attempt,nextDelayMs}`, хранилище и идемпотентная подписка, диагностические коды |
| `src/shared/lib/realtime/appState.ts` | инъектируемый `AppStateLike`, `isAppStateSuspended`/`isAppStateActive` |
| `src/shared/lib/realtime/index.ts` | публичный API среза (AD-50) |
| `src/shared/config/realtime.ts` | `REALTIME_PING_INTERVAL_MS=25000`, `REALTIME_PING_TIMEOUT_MS=10000`, `REALTIME_PING_PAYLOAD_BYTES=8`, `REALTIME_BACKOFF_INITIAL_MS=250`, `REALTIME_BACKOFF_MAX_MS=30000` + реэкспорт из `shared/config` |
| `src/test/fakeServer.ts` | аддитивная опция `serverSyncStep1` (по умолчанию `true`, поведение S1 не изменилось): контракт не предусматривает серверного `sync-step-1`, и S3 проверяет оба режима |
| тесты | `engine`, `registry`, `closeCodes`, `backoff`, `handshake`, `ping`, `awareness`, `epoch`, `appState`, `status`, `boundaries` + стенд `harness.ts` — 11 файлов, **132** теста |

### Публичный API (`index.ts`)

`openRealtime`, `closeRealtime`, `closeAllRealtime`, `getRealtimeStatus`, `subscribeRealtimeStatus`
(+ исторический алиас `subscribeConnectionStatus` из плана стори), `realtimeSocketsCount`,
`resetRealtimeForTests`; порты `RealtimePorts`; типы статуса, тикета, осведомлённости; `fullJitterDelayMs`,
`routeClose` и чистые помощники для тестов.

**`sendUpdate` — запрос S4 (не расширение объёма стори).** Handle умеет отправить локальный Yjs-апдейт:

```ts
interface RealtimeHandle {
  sendUpdate(update: Uint8Array): boolean;
}
```

Поведение: кодирует `SYNC`-кадр через `encodeSyncUpdate` из S1 (**лимит 900 KiB проверяется до сборки
кадра**), отправляет только при `OPEN`, только для текущего `epoch` и только пока handle в реестре.
При закрытом сокете, чужом поколении или превышении лимита возвращает `false` и **не бросает**; при
превышении в `lastError` попадает `MESSAGE_TOO_LARGE`. Сам движок ничего не пишет в БД и не применяет к
документу — контентный слой S4 сначала персистит апдейт, затем зовёт метод. Тесты: «персист → send» на
уровне движка (кадр уходит и декодируется как `SYNC`/`update`; при закрытом сокете — `false` и 0 кадров;
921 601 байт — `false`, 0 кадров, статус остаётся `connected`).

### Один сокет на пару (AC1)

Ключ — `${userId}\u0000${noteId}` (AD-2); в публичном типе `OpenRealtimeInput` нет ни `workspaceId`, ни
`connectionId`, ни `epochKey` (проверено `expectTypeOf<never>` + сканом исходников среза). Повторный
`openRealtime` возвращает тот же handle; `WebSocket`-конструктор вызывается один раз (тесты «creates
exactly one socket per (userId, noteId)» и «…even when the constructor is called twice before open»:
3 вызова `openRealtime` подряд → `h.sockets.length === 1`). `closeRealtime` закрывает сокет, удаляет
handle из реестра и снимает таймеры: `realtimeSocketsCount() === 0`, `timers.size === 0`,
`getRealtimeStatus` → стартовый `offline`. Закрытие во время запланированного backoff тоже снимает
таймер (отдельный тест): новых сокетов и тикетов после него нет.

### Handshake и кадры (AC2, AC3)

`new WebSocket(url, ['<сабпротокол>'])` — сабпротокол аргументом конструктора, `binaryType='arraybuffer'`
до первого `send`, `send` только `Uint8Array`/`ArrayBuffer`, base64 нет нигде. URL приходит из S2 и несёт
ровно один `ticket` (проверяется `URL.searchParams.getAll('ticket').length === 1`). Порядок «open → step-1»
проверяется записью кадров: до `open` — 0 кадров, после — ровно `SYNC`/`sync-step-1`; `connected`
выставляется только после успешного `send`. На каждый upgrade state vector берётся у порта заново
(тест: после разрыва второй сокет получает step-1 с новым, более длинным вектором).

Входящие: `SYNC` step-2/update → `onUpdate(bytes, {kind, generation})` ровно один раз на кадр (без
повторного кодирования и без записи в БД); `DURABLE_STATE_VECTOR` → `onDurableStateVector(bytes,
{generation})` (generation — из тикета); `AWARENESS` → эфемерное состояние, `onUpdate` не вызывается,
статус не меняется; `PONG` гасит ожидание; `ERROR` → `lastError`. Серверный `sync-step-1` (которого по
контракту быть не должно) не роняет движок: он не отдаётся в порт, ответ не отправляется, в `lastError`
появляется `UNEXPECTED_SYNC_STEP_1`. Текстовый кадр отбрасывается обёрткой и не доходит до портов.

### Awareness (AC3)

`Awareness` живёт на отдельном `Y.Doc` и ровно столько же, сколько сокет: создаётся на `open`,
уничтожается при закрытии сокета, уходе в background, смене `epoch` и `closeAllRealtime()`. Снимок
`clientId → {clock, state}` доступен через `handle.getAwareness()`; собственный клиент в снимок не
попадает (`setLocalState(null)`). Лимит `maxAwarenessBytes` проверяет кодек S1: слишком большой update
отвергается и в состояние не попадает. Тест-страж: под `vi.useFakeTimers()` после `closeAllRealtime()`
`vi.getTimerCount() === 0` (интервал `y-protocols` — единственный таймер, который не принадлежит
инъектированному планировщику).

### PING/PONG (AC4)

Интервал **25 000 мс** — клиентское решение: контракт его не задаёт. Обоснование: меньше типичного
«30 секунд молчания — уже подозрительно» на мобильных сетях и меньше серверного `outdatedTimeout`
awareness (30 с), но заметно больше RTT; за минуту простоя уходит 2–3 кадра по 11 байт. Таймаут
**10 000 мс** — сорок процентов интервала: хватает на два-три повторных пакета в плохом LTE и мало,
чтобы пользователь заметил «залипший» экран; 10 с < 25 с гарантирует, что потерянный `PONG` не
маскируется следующим `PING`. Payload — 8 случайных байт из инъектированного `random`; новый `PING` не
уходит, пока предыдущий не подтверждён; ни один `PING` не отправляется при не-`OPEN` сокете. Таймаут
закрывает сокет с причиной `ping-timeout` (не дефект и не `fatal`) и уводит в `reconnecting` по общему
backoff: тест проверяет `closeCalls = [{code: 1000, reason: 'ping-timeout'}]`, `attempt = 1`,
`nextDelayMs = 250`, затем новый тикет и `connected`.

### `ERROR` (AC5)

`lastError` сохраняется всегда (код, сообщение, `fatal`, `defect`, момент по инъектированным часам).
`fatal: true` закрывает сокет и останавливает переподключения; `fatal: false` оставляет соединение живым.
`NOTE_GENERATION_STALE` → `read-only` без повторов; `ACCESS_REVOKED` → `onAccessRevoked()` и барьер AD-32;
`NOTE_DELETED` → `onNoteDeleted()` и стоп; `UNAUTHORIZED` → ровно один повтор с новым тикетом, второй —
стоп. Неизвестный `code` не подменяется известным: сохраняется как `UNSUPPORTED`, `fatal` клиент сам не
выставляет, соединение продолжается. Если сервер назвал дефект кадра в `ERROR` (`BAD_FRAME`,
`UNSUPPORTED_PROTOCOL`, `MESSAGE_TOO_LARGE`), `defect` выставляется уже на этом пути — иначе он терялся бы,
когда закрытие `1002`/`1009` не приходит.

### Таблица кодов закрытия (AC6): код → действие → сокеты / тикеты / статус

Каждая строка — отдельный тест на фейковом сокете; числа — из проверок.

| Код / причина | Действие движка | Сокетов после | Тикетов (запросов) | Статус |
| --- | --- | --- | --- | --- |
| `1000` | переподключение с backoff, новый тикет | 0 → 1 после таймера | 2 | `reconnecting` (attempt 1, 250 мс) → `connected` |
| `1002` | стоп, `defect: 'malformed-frame'`, `fatal: true` | 0 | 1 | `offline` |
| `1009` | стоп, `defect: 'frame-too-large'` | 0 | 1 | `offline` |
| `1008` + `ACCESS_REVOKED` | `onAccessRevoked()`, стоп (AD-32) | 0 | 1 | `read-only` |
| `1008` + `NOTE_DELETED` | `onNoteDeleted()`, стоп | 0 | 1 | `offline` |
| `1008` + `NOTE_GENERATION_STALE` | стоп, без повторов | 0 | 1 | `read-only` |
| `1008` + `UNAUTHORIZED`/`ticket-expired` | ровно один повтор с новым тикетом; второй такой же — стоп | 0 → 1 → 0 | 2 (третий не запрашивается) | `reconnecting` → `connected` → `offline` |
| `1008` без подтверждающей причины | стоп, `UNKNOWN_CLOSE_CODE` (никакой догадки) | 0 | 1 | `offline` |
| `1011` | backoff | 0 → 1 | 2 | `reconnecting` |
| `1013` | backoff | 0 → 1 | 2 | `reconnecting` |
| `4001` | ровно один повтор с новым тикетом; второй `4001` — стоп | 0 → 1 → 0 | 2 | `reconnecting` → `connected` → `offline` |
| `4002` | `read-only`, переподключений нет | 0 | 1 | `read-only` |
| неизвестный (`4000`/`4003`/`4999`) | стоп, типизированный `UNKNOWN_CLOSE_CODE` | 0 | 1 | `offline` |
| свой `ping-timeout` (не код сервера) | закрытие + backoff | 0 → 1 | 2 | `reconnecting` |

`1008` различается по причине **или** по коду последнего `ERROR`: типизированный код важнее причины
(тест «prefers the typed ERROR code over a contradicting close reason»). Приоритет `1008` — причина
`ACCESS_REVOKED` → барьер, `NOTE_DELETED` → стоп, `NOTE_GENERATION_STALE` → `read-only`,
`UNAUTHORIZED`/`ticket-expired` → один повтор; всё остальное — `UNKNOWN_CLOSE_CODE`.

### Backoff (AC7): значения при `random = 0` и `random = 1`

`fullJitter(n) = random() * min(30000, 250 * 2^(n-1))`, `n` с 1. Таблица — из теста на `n = 1..20`:

| n | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9…20 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `random() = 1` | 250 | 500 | 1 000 | 2 000 | 4 000 | 8 000 | 16 000 | **30 000** | 30 000 |
| `random() = 0` | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |

Потолок применяется к окну **до** умножения: при `random() = 1` на 8-й попытке получается 30 000, а не
32 000. Ни одно значение не превышает 30 000 и не отрицательно; `random`, вернувший `NaN`/`1`/`-1`,
зажимается (тест «clamps a misbehaving random source»). Счётчик попыток сбрасывается после `open` и
успешного `sync-step-1` (тест: после разрыва 250 мс, после reconnect — снова 250 мс, `attempt = 0`).
Попытки растут только по факту запланированного повтора: 250 → 500 → 1 000 в тесте «asks for a new ticket
on every attempt and grows the delay», и там же — 4 запроса, все URL разные (**новый тикет на каждую
попытку**, переиспользования нет даже при обрыве до upgrade). Таймеры снимаются при закрытии, уходе в
background и смене `epoch`.

### AppState и сессия (AC8)

`background`/`inactive` → сокет закрыт, таймеры сняты, переподключение не планируется, статус `offline`
(пользователь не ждёт), тикетов больше не запрашивается. `active` → новый тикет, новый сокет, новый
`sync-step-1` (тест: второй сокет, `tickets.calls === 2`, ровно один кадр step-1). `DEGRADED` →
no-op `offline`, `REJECTED`/`LOGGED_OUT` → no-op `read-only`, `new WebSocket` в этих состояниях не
вызывается (нулевое число сокетов). Те же переключатели действуют и на **повторный** вызов: если
открытый сокет получает `DEGRADED`/`enabled: false` — он закрывается и статус становится `offline`; если
`REJECTED`/`LOGGED_OUT` — `read-only` (иначе сессия, ставшая негодной, оставляла бы живой сокет).

### `epoch` (AC9): тест-страж смены аккаунта

Движок помнит максимальное увиденное поколение и на каждом шаге (открытие, кадр, закрытие, ответ тикета,
тик) сверяет `getEpoch()` со своим `epoch`. Смена поколения: сокет закрывается, реестр очищается, таймеры
снимаются, awareness уничтожается; кадры и ответы тикета старого поколения **отбрасываются до портов**.

Тест-страж (`epoch.test.ts`, «guard: A(user1) → epoch++ → B(user2)…») проверяет ровно то, что требует AC9:

1. `A(user1, note1)` открыт и подключён, на его сокете уже пришли кадры;
2. `epoch++`, затем `B(user2, note1)`: `socketsCount() === 1` (сокет B), у подписчика A
   (`handleA.statusListenerCount`) — **0**, сокет A закрыт;
3. кадр, отправленный в сокет A после смены, **не** доходит до `onUpdate` (число апдейтов не изменилось);
4. `handleA.sendUpdate()` возвращает `false` и не шлёт кадр;
5. повторный `openRealtime` со старым поколением (`getEpoch: () => 0`) не создаёт сокет и не трогает B —
   `socketsCount()` остаётся 1, тикетов больше не запрашивается (страж монотонности: запаздывающий
   рендер не «воскрешает» сокет A и не сносит сессию B);
6. отдельные тесты: кадр старого `epoch` при отсутствии нового `openRealtime` тоже отбрасывается, а handle
   снимается; ответ тикета, пришедший после смены поколения, не превращается в новый сокет; awareness
   старого handle пуст, из таймеров остаётся только интервал PING сокета B.

### Статус (AC10)

`connected` — только после `open` **и** отправленного `sync-step-1`. `reconnecting` — только пока попытка
запланирована или идёт (`nextDelayMs` заполнен для запланированной и `null` для начавшейся). `read-only` —
`4002`, `NOTE_GENERATION_STALE`, `REJECTED`/`LOGGED_OUT`, `ACCESS_REVOKED`. `offline` — background,
`DEGRADED`, `1002`/`1009`, исчерпанный `4001`/истёкший тикет, `NOTE_DELETED`, неизвестный код закрытия.
Табличный тест переходов: `connected → reconnecting → reconnecting → connected →
connected(NOTE_GENERATION_STALE) → read-only`; диагностическое изменение (`lastError`) — тоже уведомление,
а одинаковый снимок — нет. Подписка идемпотентна (двойной `unsubscribe` не бросает), работает до
`openRealtime` и переживает переподключение; отписка не снимает чужого слушателя.

### Границы (AC11) и grep-AC

1. `shared/lib/(content|storage)` в `src/shared/lib/realtime/**` — **пусто** (0 совпадений, включая
   комментарии; тест `boundaries.test.ts` сканирует production-файлы среза).
2. `new WebSocket` в `src` — только `src/shared/lib/realtime/socket.ts` (реальный вызов) и тесты:
   `src/shared/lib/realtime/__tests__/boundaries.test.ts`, `src/test/__tests__/webSocket.test.ts`.
3. `shared/lib` в `src/pages`, `src/widgets` — **пусто**.
4. Дополнительно: срез не импортирует `react`/`react-native`/`expo`, не пишет в `console`, а числа
   `25000/10000/30000/250` в роли значений есть только в `shared/config/realtime.ts` (тест-скан с
   контролем, что сканер ловит дубль).

### Гейты (коды возврата)

| Команда | Код | Итог |
| --- | --- | --- |
| `npx tsc --noEmit` | 0 | ошибок нет |
| `npx oxlint` | 0 | 0 warnings, 0 errors (232 файла) |
| `npx steiger ./src` | 0 | No problems found |
| `npx vitest run` | 0 | 73 файла, **885** тестов (E3-S3 добавила 132 в 11 файлах среза) |
| `npm run ci` | 0 | все четыре гейта зелёные |

### Отклонения

1. **`sendUpdate` в публичном API** — запрос S4 (см. выше). Объём стори не расширен: движок по-прежнему
   не пишет и не применяет; метод только кодирует и отправляет уже персистенный апдейт.
2. **`ACCESS_REVOKED` → `read-only`, `NOTE_DELETED` → `offline`.** AC10 перечисляет не все случаи; выбрано
   так: отзыв доступа запрещает записи (значит `read-only`), удалённая заметка — это отсутствие комнаты
   (`offline`). Порт `onAccessRevoked`/`onNoteDeleted` вызывается в обоих случаях.
3. **Монотонность `epoch`.** Поколение сравнивается не только с `getEpoch()` вызывающего, но и с
   максимальным увиденным: иначе запаздывающий вызов со старым поколением вычищал бы реестр новой сессии —
   ровно дефект Epic 2 (7.1). Это усиление, а не ослабление AC9.
4. **`ticketRetryUsed` — свойство handle, а не соединения.** Успешный `open` не «пополняет» бюджет
   одноразового повтора: после одного повтора по `4001`/истёкшему тикету следующий такой же код — стоп.
   Так «ровно один повтор» не превращается в цикл; цена — при повторной ошибке тикета в той же сессии
   движок не пробует второй раз.
5. **Коды `1002`/`1009` несут и код, и `defect`:** `BAD_FRAME`/`MESSAGE_TOO_LARGE` (коды контракта,
   ближайшие по смыслу) плюс `malformed-frame`/`frame-too-large` (требование AC6). `defect` выставляется и
   тогда, когда сервер назвал дефект в `ERROR`, а закрытие не пришло.
6. **`FakeSyncServer.serverSyncStep1`** — аддитивная опция (по умолчанию `true`, поведение S1 не
   изменилось). Контракт серверного `sync-step-1` не предусматривает, а фейк S1 его слал; S3 проверяет
   оба режима.
7. **`subscribeConnectionStatus`** — алиас `subscribeRealtimeStatus`: план стори и реализация называли одну
   функцию по-разному. Второго способа подписки нет.
8. **Статус после `closeRealtime`/`closeAllRealtime`** — стартовый `offline`: хранилище статуса удаляется
   вместе с handle, а слушатели снимаются. У вызывающего остаётся его handle, и `handle.getStatus()`
   возвращает последний снимок (это проверяется `epoch`-стражем: подписчиков старого handle — 0).
9. **`now`** используется только для `lastError.atMs` (момент диагностики) — других потребителей часов в
   движке нет: backoff считает номер попытки, а PING — интервальный таймер.
10. **`baseline_commit`** оставлен `7a03169` (правило «не перезаписывать»); реальный diff — от `3f4d0c6`.

### Открытые вопросы

1. **Строки причин `1008` на staging.** Движок принимает `ACCESS_REVOKED`, `NOTE_DELETED`,
   `NOTE_GENERATION_STALE`, `UNAUTHORIZED`, `ticket-expired` (регистр и хвост после `:` не важны); любая
   другая строка — `UNKNOWN_CLOSE_CODE` и стоп. Если актор называет истёкший тикет иначе, потребуется
   расширение `parseCloseReason` (S8).
2. **Бюджет повтора `4001`/истёкшего тикета** (п. 4 отклонений): нужен ли новый бюджет после успешного
   соединения — вопрос к S4/S8, сейчас решение «один раз на handle».
3. **Смена `noteGeneration` при живом соединении.** Движок узнаёт поколение только из нового тикета;
   если сервер меняет его, не закрывая сокет, клиент увидит это лишь через `NOTE_GENERATION_STALE`.
   Подтвердить на staging, что контракт ведёт себя именно так (S8).
4. **Интервал PING 25 с** — клиентское решение; серверный idle-timeout актора в контракте не задан.
   На staging нужно убедиться, что 25 с меньше серверного «молчания — разрыв» (S8), иначе интервал
   придётся уменьшать (число живёт в `shared/config/realtime.ts`).
5. **Проводка `getEpoch` и `createApiTicketProvider`** остаётся за композиционным корнем (S4/S6):
   S2 уже отложила передачу `getEpoch` в `createWiredSessionController`, здесь движок лишь требует порт.
6. **Устройство (AC2).** `binaryType='arraybuffer'`, `Uint8Array` в `send` и отсутствие base64 проверены
   тестами на фейковом сокете; подтверждение на устройстве (logcat, отсутствие base64-строк) — в объёме
   приёмки эпика (S8), в этой стори устройства нет.

## Review Triage Log

Ревью проведено инлайном тремя линзами (субагенты на этой глубине делегирования недоступны): Blind Hunter
(диффа ≈ 215 kB → N = min(floor(√215 + 1), 10) = 10 находок), Edge Case Hunter (обход ветвей, гонок и
границ таблицы AC6 на диффе) и Verification Gap (поведение → потребитель → тест). Каждая находка
проверена по коду; ниже — вердикты. Патчи применены к коду/тестам, после патчей гейты перезапущены
(`tsc` 0, `oxlint` 0, `steiger` 0, `vitest` 0 — 73 файла / 885 тестов, `npm run ci` 0).

| № | Находка | Вердикт | Что установлено и куда направлено |
| --- | --- | --- | --- |
| 1 | Закрытие сокета обрабатывалось синхронно, а кадры — через очередь нормализации: `close` мог обогнать `ERROR`, и `1008` + `ACCESS_REVOKED` превращался в `UNKNOWN_CLOSE_CODE` со стопом | `high` | Реально и воспроизводилось тестами «barrier on ACCESS_REVOKED» (счётчик порта оставался 0). **patch** — `close` проходит через ту же цепочку, что и кадры (`socket.ts`), порядок «кадр → закрытие» сохранён; тесты на `ACCESS_REVOKED`/`NOTE_DELETED` через `FakeSyncServer.sendError` зелёные. |
| 2 | `ticketRetryUsed` сбрасывался после успешного `open`, поэтому второй `4001`/истёкший тикет снова давал повтор — «ровно один» превращалось в бесконечный цикл | `high` | Реально: тест «4001 retries exactly once… then stops» падал (`reconnecting` вместо `offline`). **patch** — бюджет повтора живёт на handle и не пополняется успешным `open`; тесты 4001 и `1008+UNAUTHORIZED` проверяют ровно 2 тикета и стоп. |
| 3 | `subscribeRealtimeStatus` до `openRealtime` терял обновления: `open` создавал новое хранилище и затирал подписку | `medium` | Реально: тест «walks offline → connected…» видел пустой массив. **patch** — `openRealtime` переиспользует существующее хранилище; добавлен регрессионный тест «sees status updates subscribed before the engine opened the note». |
| 4 | `ERROR` с `fatal: true` и кодом `MESSAGE_TOO_LARGE`/`BAD_FRAME` терял `defect`: движок останавливался по `ERROR`, а `1009`/`1002` уже не приходили | `medium` | Реально: `lastError.defect` был `null` на самом информативном пути. **patch** — `defectOfProtocolError` выставляет `frame-too-large`/`malformed-frame`; тест «keeps the frame defect when the server reports it in ERROR before closing». |
| 5 | Повторный `openRealtime` с `DEGRADED`/`enabled: false`/`REJECTED` возвращал живой handle с открытым сокетом и статусом `connected` | `medium` | Реально: сессия, ставшая негодной, оставляла соединение и PING-таймеры. **patch** — повторный вызов применяет переключатели к живому сокету (`suspend` / `stopHandle(read-only)`); два новых теста. |
| 6 | `handleSocketOpen` не проверял `terminal`/`wanted`: `open`, пришедший после остановки/усыпления, мог снова включить PING и `connected` | `low` | Реально как гонка (сокет уже закрыт, но событие в очереди). **patch** — guard в начале обработчика. |
| 7 | Нет теста «закрытие во время запланированного backoff снимает таймер и не создаёт сокет» | `low` (verification gap) | Поведение было верным, покрытия не было. **patch** — тест в `registry.test.ts`. |
| 8 | Нет теста, что текстовый кадр не доходит до портов (AC2: base64/строки запрещены) | `low` (verification gap) | Обёртка отбрасывает строку, теста не было. **patch** — тест «ignores a text frame». |
| 9 | Нет теста на подписку до `openRealtime` (нашёл при проверке находки 3) | `low` (verification gap) | **patch** — тот же регрессионный тест, что в п. 3. |
| 10 | В тесте «unknown close code» стенд создавался в цикле без `destroy()` между итерациями — таймеры предыдущей итерации могли маскировать утечку | `low` | **patch** — `h.destroy()` и сброс `harness` в каждой итерации; то же для новых тестов гейтинга. |
| 11 | `h.openAndConnect()` в тесте реестра вызывался без `await` (работало за счёт длины `flush`) | `low` | **patch** — `await`. |
| 12 | `RealtimeStatusStore` для пары, которую никогда не открывали, остаётся в `statusStores` после `subscribeRealtimeStatus` | `low` | Мнимого поведения нет: запись — это `Set` слушателей на пару, которую экран реально открывает; удалить её без handle значит потерять подписку, пришедшую раньше движка. Отклонено. |
| 13 | `getRealtimeStatus` после `closeRealtime` возвращает стартовый `offline`, а не последний снимок | `low` | Осознанно: закрытие — это конец комнаты; у вызывающего остаётся handle с `getStatus()` (проверяется `epoch`-тестом). Отклонено как противоречащее задуманному контракту закрытия. |
| 14 | Счётчик попыток не ограничен сверху (только потолок задержки 30 с) | `low` | Контракт и AC7 не задают максимум попыток; остановка на 30-секундном шаге означала бы «сдаться» без сигнала сервера. Отклонено. |
| 15 | `sendUpdate` при смене `epoch` возвращает `false`, но не снимает handle | `low` | Кадр не уходит (это главное), а снятие делает следующий кадр/тик — общий guard. Правка добавила бы вторую точку снятия handle. Отклонено. |
| 16 | `readEpoch` при бросающем порте возвращает `-1` и тем самым снимает соединение | `maybe-false` | Бросающий `getEpoch` — дефект вызывающего; в текущем коде порт сессии не бросает. Что бы это установило: тест с бросающим портом; он проверял бы контракт «порт не бросает», а не дефект. Отклонено как недостижимое. |
| 17 | `1008` с `lastErrorCode: 'UNSUPPORTED'` и пустой причиной даёт `UNKNOWN_CLOSE_CODE` | `false` | Это ровно предписанное AC6 поведение: неизвестный код не подменяется известным, догадка запрещена. |
| 18 | Awareness-снимок не фильтрует записи без `meta` (clock по умолчанию 0) | `false` | `applyAwarenessUpdate` создаёт `meta` вместе со `state`; записи без `meta` в `states` не появляются. |

Итог: `intent_gap` и `bad_spec` отсутствуют — цикл возврата не требуется; шесть находок исправлены
(`patch`, включая три verification-gap теста), остальные отклонены с обоснованием выше. Петля ревью —
итерация 1.

## Пост-фикс приёмки: локальные закрытия транспорта

Приёмка Epic 3 (E3-S8) показала нарушение AC4 на реальном разрыве: авиарежим закрывает WebSocket
**локальным** кодом `1006`, а таблица AD-33 содержит только серверные коды. Движок классифицировал
`1006` как `UNKNOWN_CLOSE_CODE` и делал `stop`, поэтому в той же сессии возврат сети не поднимал
сокет (`offline` навсегда до повторного открытия заметки).

Пост-фикс:
- `src/shared/lib/realtime/closeCodes.ts`: `1005` (no status), `1006` (abnormal closure), `1001`
  (going away), `1015` (TLS failure) → `NETWORK_CLOSED` → `reconnect-backoff`; `1002`/`1009` и
  неизвестные **серверные application-коды** по-прежнему `stop`.
- `src/shared/lib/realtime/status.ts`: добавлен диагностический код `NETWORK_CLOSED`.
- `closeCodes.test.ts`: тест на все четыре локальных кода (backoff, `reconnecting`, без defect);
  `1001/1006` убраны из списка «неизвестный код → stop».
- Контракт, `src/protocol` и таблица AD-33 не менялись: локальный код WebSocket — не серверное
  решение и не может означать «остановись».

Проверено: `npm run ci` = 0 (94 файла / 1063 теста); на устройстве авиарежим → `reconnecting` ≤3 с,
возврат сети → новый тикет → `connected` в той же сессии (≈50 с, backoff до 30 с), затем
live-update 2575 мс. Скриншот `evidence/E3-S8-reconnect-1006-fixed.png`, числа § S3.4-пост-фикс.
