---
story: E3-S3
epic: 3
title: "Realtime-движок — один сокет на (userId, noteId), sync-step-1, кадры, awareness без UI, PING/PONG, ERROR, коды закрытия, backoff 250 мс–30 с, epoch"
status: ready-for-dev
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

- [ ] Реестр `(userId, noteId)` + один сокет на процесс; `closeRealtime`/`closeAllRealtime` без утечек.
- [ ] `socket.ts`: `new WebSocket(url, ['notespaces-yjs-v1'])`, `binaryType = 'arraybuffer'`, бинарные кадры;
  на устройстве подтверждено: `send` принимает `Uint8Array`, кадры не кодируются в base64 (AC2).
- [ ] sync-step-1 после каждого `open`; `SYNC`-кадры → порт `onUpdate`; `DV` → порт `onDurableStateVector`.
- [ ] Awareness: декодирование в эфемерное состояние, без UI и персиста (AC3); `awareness.destroy()` при
  закрытии/background/смене `epoch`/`closeAllRealtime()`, тест-страж на отсутствие активных таймеров.
- [ ] PING/PONG на инъектированном планировщике, таймаут → `reconnecting`.
- [ ] `ERROR`: `fatal`, `ACCESS_REVOKED`/`NOTE_DELETED`/`NOTE_GENERATION_STALE`, неизвестный код → `UNSUPPORTED`.
- [ ] Таблица кодов закрытия целиком (AC6) на фейковом сокете, включая «ровно один повтор» для `4001`/истёкшего тикета.
- [ ] Backoff `fullJitter` 250–30 000, сброс после успеха, новый тикет на каждую попытку.
- [ ] `AppState`: background закрывает и не переподключается; `DEGRADED`/`REJECTED` не открывают сокет.
- [ ] `epoch`-скоуп + регрессионные тесты-стражи смены аккаунта (AC9).
- [ ] Модель статуса и подписка (AC10), табличный тест переходов.
- [ ] Гейты 0 и grep-AC; отчёт по стори; коммит `feat(E3-S3): …`.

## Отчёт по сборке

_Заполняется сборщиком._ Обязательно: таблица кодов закрытия «код → наблюдаемое действие» с числами
(сколько попыток, сколько тикетов), значения backoff при `random = 0`/`1` для первых попыток, доказательство
«один сокет на пару» и «состояние не переживает `epoch`», что именно проверяет тест-страж смены аккаунта,
отклонения, открытые вопросы (в частности: выбранный интервал `PING` и его обоснование).
