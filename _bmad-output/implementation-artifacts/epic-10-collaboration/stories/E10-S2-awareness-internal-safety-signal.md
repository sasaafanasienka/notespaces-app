---
story: E10-S2
epic: E10
title: "Awareness как внутренний сигнал безопасности"
status: done
baseline_commit: 51057b2d7d3a289127385bbdf37b8a1ffdc05b27
depends_on: [E10-S1]
ad: [AD-27, AD-33, AD-36, AD-39, AD-42]
requirements: [FR2, FR5, FR6, FR9, FR10, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, NFR11, AR1, AR2, AR3, AR4, AR10, AR11, AR12]
---

# E10-S2 — Awareness как внутренний сигнал безопасности

## Цель

Довести awareness из движка до продукта и сделать его пригодным как **сигнал** «вижу другого клиента», а не
как присутствие в UI. Сегодня awareness живёт только в движке: `engine.ts:165` отдаёт снимок, `:572–573`
создаёт его на сокет, `:633–639` применяет кадр, `:779–780`/`:930–931` уничтожает, `:302` не переживает
`epoch`. Но `awareness.ts:62` сразу делает `setLocalState(null)`, то есть **клиент ничего не публикует**, а
`noteSession.ts` не упоминает awareness ни разу: снимок недостижим из продукта. Два клиента этого
приложения поэтому физически не видят друг друга, и фраза «сессия не видит других клиентов» — утверждение
ни о чём.

Три правила, которые здесь появляются и больше нигде не проверяются:

1. **Присутствие публикуется, но ничего не сообщает.** После успешного `sync-step-1` движок отправляет один
   `AWARENESS`-кадр с пустым состоянием-маркером. Ни `noteId`, ни `userId`, ни текста пункта, ни заголовка,
   ни токена. Проба эпика: такой update — **6 байт**, лимит — 16 384.
2. **Снимок — только чужие клиенты.** Собственное состояние не должно считаться «другим клиентом», иначе
   guard варианта A запретит перестановку всегда: `new Awareness(doc)` кладёт локальное состояние `{}` в
   конструкторе, а `setLocalState({})` оставляет его в `getStates()` (проба). Поэтому снимок явно исключает
   `awareness.clientID`, и пустая карта — единственный признак «в заметке один клиент».
3. **Awareness умирает вместе с соединением и поколением.** Закрытие сокета, background, `ACCESS_REVOKED` и
   смена `epoch` уничтожают состояние и снимают интервал `y-protocols`; в SQLite не остаётся ни строки, в
   логах — ни состояния.

## User story

Как участник совместной работы, я хочу, чтобы приложение замечало второго участника в заметке без того,
чтобы показывать его аватар или курсор и без того, чтобы хранить что-либо о нём на устройстве, — чтобы
перестановка могла опереться на этот сигнал, а не на догадку.

## Acceptance Criteria

**AC1 — Публикация присутствия после `sync-step-1`, порядок соединения не изменён.**
**Given** открытый сокет,
**When** upgrade завершён и `sync-step-1` принят сокетом,
**Then** порядок `upgrade → sync-step-1 → connected` не изменён (`connected` по-прежнему ставится только
после успешного `send(step1)`, `engine.ts:599–608`), и после этого отправлен ровно **один** кадр
`AWARENESS` (`encodeClientFrame({frameType:'AWARENESS', payload})`, `frameType = 1`),
**And** повторный `onOpen`/повторный `openRealtime` для той же пары не создаёт второй awareness и второй
интервал: состояние по-прежнему одно на сокет (AD-33),
**And** **Given** `send(step1)` вернул `false`, **Then** `connected` не выставляется и присутствие не
публикуется (соединение уже негодно).

**AC2 — Состояние без контента и в пределах 16 384.**
**Given** опубликованное присутствие,
**When** оно декодируется и измеряется,
**Then** состояние — пустой объект-маркер (ни `id` пункта, ни текста, ни заголовка, ни `userId`, ни токена),
размер update ≤ `PROTOCOL_LIMITS.maxAwarenessBytes` (**16 384**; проба: 6 байт при пустом состоянии),
**And** в `src` нет второго литерала 16 384: число живёт только в `src/protocol/limits.ts:27`, стражи
`limits.test.ts`/`socketFrameCeiling.test.ts` не дублируются,
**And** **Given** локальное состояние попытались расширить контентом, **Then** это ловится тестом (в
состоянии нет ключей, кроме маркера), а не «доверием к вызывающему».

**AC3 — Входящий awareness: лимит и типизированный отказ.**
**Given** входящий `AWARENESS`-кадр,
**When** его payload больше 16 384,
**Then** типизированный `ProtocolFrameError('MESSAGE_TOO_LARGE')` с `limitBytes`, состояние awareness **не
изменено**, сокет не закрывается (кадр отброшен; превращать лимит awareness в закрытие соединения нельзя —
`1009` назначен кадру, а не эфемерному сигналу),
**And** **Given** кадр с неизвестным `frameType`, **Then** существующий `BAD_FRAME`/`Unsupported`, а не
маппинг (AD-38),
**And** **Given** `AWARENESS`-кадр, **Then** он **не** попадает ни в `onUpdate`, ни в `yjs_updates`, ни в
`notes.title` — маршрутизация `engine.ts:629–639` остаётся единственной.

**AC4 — Снимок отдаёт только чужих клиентов, и это видно продукту.**
**Given** движок применил чужой awareness,
**When** сессия читает снимок,
**Then** карта содержит ровно чужие записи (`clientId → {clock, state}`), собственный `clientID` исключён
(проба: `setLocalState({})` оставляет собственное состояние в `getStates()`, поэтому исключение — явное
правило, а не следствие),
**And** **Given** чужого нет, **Then** карта пуста (`size === 0`) — единственный признак «один клиент»,
**And** `noteSession` публикует число видимых клиентов в `NoteSessionView` (поле `checklistPeers`), обновляет
его по подписке на awareness и сбрасывает в 0 при закрытии сессии; второго поля и второго источника нет,
**And** **Given** два клиента (S1 harness или `FakeWebSocket`), **Then** каждый видит ровно одного чужого
клиента, а не себя.

**AC5 — Awareness умирает вместе с сокетом, background и `epoch`.**
**Given** закрытие сокета (`1000`, сеть, `closeRealtime`), уход в background, `ACCESS_REVOKED` или смена
`epoch`,
**Then** awareness уничтожен, интервал `y-protocols` снят, снимок пуст, `checklistPeers = 0`,
**And** **Given** кадр чужого `epoch` (`getEpoch()` не совпал), **Then** awareness не применяется и не
публикуется, handle снимается с реестра существующим `dropStaleHandle` (AD-36),
**And** **Given** `resetRealtimeForTests()`/`closeAllRealtime()`, **Then** ни одного живого интервала не
остаётся (тест не «висит»).

**AC6 — Ноль персиста и ноль контента в логах.**
**Given** любое действие с awareness,
**Then** в SQLite не появляется ни таблицы, ни колонки, ни строки: миграций нет, `LATEST_SCHEMA_VERSION = 7`,
`SESSION_SCOPED_TABLES` — те же восемь таблиц,
**And** `Select-String` по `src/shared/lib/storage` (включая `migrations/`) не находит `awareness`,
**And** в коде нет `console.*` со состоянием awareness; в отчётах и evidence — только счётчики (AD-39),
**And** **Given** спека/отчёт стори, **Then** в них нет ни одного фрагмента состояния присутствия.

**AC7 — Гейты и границы.**
**Given** изменения стори,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** `src/protocol/`, `contracts/`, спина, `package.json` — без diff; новых зависимостей нет
(`y-protocols 1.0.7` уже в стеке),
**And** порядок AD-30 не тронут: awareness не становится шагом сессии, триггером и не влияет на `acked`.

## Файлы/пути

- `src/shared/lib/realtime/awareness.ts` — **правится**. `:62` перестаёт обнулять присутствие: состояние —
  маркер (`{}`), собственный `clientID` запоминается; `snapshot()` (`:72–84`) исключает собственный
  `clientID`; добавляется `subscribe(listener)` (уведомление после `apply`, идемпотентная отписка) и
  `peerCount()`; `destroy()` (`:86–92`) остаётся единственной точкой снятия интервала.
- `src/shared/lib/realtime/engine.ts` — **правится**. Новый `publishPresence(handle)` внутри
  `handleSocketOpen` (`:557–610`) **после** успешного `send(step1)` и `setStatus('connected')`: кодирование
  `encodeAwareness(handle.awareness)` (лимит проверяет кодек) и `socket.send(encodeClientFrame({frameType:
  'AWARENESS', payload}))`; `RealtimeHandle` получает `subscribeAwareness(listener)` (делегирует в
  состояние, снимается вместе с handle); `getAwareness()` (`:243`) остаётся прежним по смыслу.
- `src/shared/lib/realtime/index.ts` — публичный тип подписки и (если нужно) `AwarenessSnapshot` остаётся
  экспортированным.
- `src/entities/note/model/noteSession.ts` — **правится**. `NoteSessionView` получает `checklistPeers: number`
  (в `INITIAL_NOTE_SESSION_VIEW` — 0); `openRealtime` (`:933–1051`) подписывается на
  `handle.subscribeAwareness` после `session.handle = handle` (`:1017`) и публикует число; `closeSession`
  (`:1281–1305`) отписывается и сбрасывает в 0. Никакой второй подписки, никакого второго поля.
- `src/entities/note/model/useOpenNote.ts` — **правится только если** для публикации нужен порт; в базовом
  варианте правка не нужна: подписка живёт в контроллере, а не в хуке.
- Тесты: `src/shared/lib/realtime/__tests__/awareness.test.ts` (+присутствие, снимок без своего клиента,
  подписка, destroy), `src/shared/lib/realtime/__tests__/engine.test.ts` (+публикация после step-1, лимит,
  непопадание в `onUpdate`), `src/entities/note/model/__tests__/noteSession.test.ts` (+`checklistPeers` при
  чужом awareness и сброс при закрытии).

**Где именно сегодняшнее поведение отсутствует (проверено по коду):**

- `src/shared/lib/realtime/awareness.ts:62` — `awareness.setLocalState(null)`: публиковать нечего; в шапке
  прямо сказано «локальных курсоров у движка нет (UI — S6)».
- `src/shared/lib/realtime/awareness.ts:72–84` — `snapshot()` возвращает **все** записи `getStates()`, включая
  собственную, если она появится.
- `src/shared/lib/realtime/engine.ts:557–610` — `handleSocketOpen` создаёт awareness, PING и шлёт
  `sync-step-1`; ни одного `AWARENESS`-кадра не отправляется: `encodeAwareness` из `engine.ts` не вызывается.
- `src/shared/lib/realtime/engine.ts:165`/`:243` — `getAwareness()` есть, но `Select-String` по `src` (без
  тестов) даёт **ноль** вызовов: продовый код снимок не читает.
- `src/entities/note/model/noteSession.ts` — ноль упоминаний awareness; `NoteSessionView` (`:321–416`) не
  содержит числа клиентов; подписки на awareness нет.
- Пять тестовых заглушек `getAwareness: () => new Map()` (`noteSession.test.ts:217`,
  `useChecklistEditor.test.ts:173`, `src/test/epic9/support.ts:321`, `local-edit/localEdit.test.ts:124`,
  `__tests__/checklistLimits.test.ts:230`) — после появления `subscribeAwareness` их придётся дополнить;
  причина: заглушка handle обязана реализовать новый метод интерфейса.

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/shared/lib/realtime
npx vitest run src/entities/note/model
npx vitest run
npm run ci
```

Публикация, порядок и лимит (AC1–AC3):

```text
npx vitest run src/shared/lib/realtime/__tests__/engine.test.ts --reporter=verbose
npx vitest run src/shared/lib/realtime/__tests__/awareness.test.ts --reporter=verbose
Get-ChildItem -Recurse src\shared\lib\realtime -Include *.ts | Select-String -Pattern "encodeAwareness|frameType: 'AWARENESS'"
Get-ChildItem -Recurse src -Include *.ts,*.tsx | Select-String -Pattern "16384|16_384"
```

Третья команда обязана найти **одну** точку публикации (`engine.ts`); четвёртая — только
`src/protocol/limits.ts` и существующие стражи лимитов (второго литерала нет).

Отсутствие персиста и контента (AC6):

```text
Get-ChildItem -Recurse src\shared\lib\storage -Include *.ts | Select-String -Pattern "awareness"
Get-ChildItem -Recurse src\shared\lib\realtime -Include *.ts | Select-String -Pattern "console\."
Get-ChildItem -Recurse src\shared\lib\session -Include *.ts | Select-String -Pattern "awareness"
```

Все три команды обязаны быть пустыми (awareness не попадает ни в хранилище, ни в логи, ни в сессию).

Маршрутизация кадра и границы (AC3, AC7):

```text
Select-String -Path src\shared\lib\realtime\engine.ts -Pattern "case 'AWARENESS'" -Context 0,4
git diff --stat -- src/protocol contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts package.json editor-web scripts
git status --porcelain src/protocol contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts package.json editor-web scripts
```

Первая — подтверждает, что `AWARENESS` уходит только в `handle.awareness?.apply(...)`; две последние —
пусты.

## Вне объёма

Политика перестановки и объяснение недоступности (S3), отказ входящего дубликата и read-only (S4),
conformance-стражи эпика (S5), сквозной сценарий и `[E10]` (S6). Awareness-UI: ни аватаров, ни курсоров, ни
списка «кто здесь», ни `testID` присутствия. Новые зависимости, рендерер, правки `src/protocol/`,
`contracts/`, спины, `transport.ts`, `package.json`, миграции и таблицы. Второй awareness, второй интервал,
второе поле «сколько клиентов».

Долги, которые эта стори **не** закрывает и не прячет: присутствие как продуктовая функция (отложено
спиной), вариант B, Q2, слияние порядка при одновременной перестановке, создание `CHECKLIST`-заметки из UI,
долги E4, Q16-хвост, поиск/вложения/E2EE/web, приёмка на устройстве, Node 22.23.4 против 24.x спины.

## Ссылки на AD

- **AD-27** — движок не открывает документ контента: awareness живёт на «эфирном» `Y.Doc`, содержимое
  которого не читается и не отправляется.
- **AD-33** — один сокет на пару, назначенные коды закрытия; awareness — свойство соединения.
- **AD-36** — `epoch`: чужое поколение не применяется и не публикуется; снимок после смены пуст.
- **AD-39** — наблюдаемость без контента: состояние присутствия не логируется.
- **AD-42** — кодек конверта — чистый TS-модуль; `AWARENESS` кодируется существующим `protocol/awareness.ts`.

## Задачи (чеклист)

- [x] `awareness.ts`: присутствие-маркер вместо `setLocalState(null)`; `snapshot()` без собственного
      `clientID`; `subscribe`/`peerCount`; `destroy()` снимает интервал ровно один раз.
- [x] `engine.ts`: `publishPresence` после успешного `sync-step-1`; `subscribeAwareness` на handle; одна
      точка публикации; порядок `upgrade → sync-step-1 → connected` не изменён.
- [x] `noteSession.ts`: `checklistPeers` в `NoteSessionView`, подписка в `openRealtime`, сброс и отписка в
      `closeSession`.
- [x] Тесты: публикация и её отсутствие при `send(step1) === false`; лимит 16 384 на входе и на выходе;
      `AWARENESS` не попадает в `onUpdate`; снимок без своего клиента; `epoch`, close, background, reset.
- [x] Заглушки handle в пяти тестах дополнены `subscribeAwareness` (причина названа в отчёте).
- [x] Стражи «Проверки» зелёные: ноль awareness в `storage`/`session`, ноль `console.` в `realtime`.
- [x] Гейты 0; `src/protocol/` и `contracts/` без diff; без контента в логах. Коммит `feat(E10-S2): …` делает
      разработчик стори.

## Отчёт по сборке

**Что изменено.** Продуктовых файлов пять, все — в объявленных путях стори:
`src/shared/lib/realtime/awareness.ts` (присутствие-маркер `{}` вместо `setLocalState(null)`, второй
`setLocalState` для clock 1, снимок без собственного `clientID`, `peerCount()`, `subscribe()`, `renew()`,
подписка на собственные события `update` библиотеки с признаком `local`, уведомление на `destroy`, сырое
состояние `native` для единственной точки кодирования),
`src/shared/lib/realtime/engine.ts` (`publishPresence` после `setStatus('connected')` и на продлении,
`subscribeAwareness` на handle, мост «состояние → handle» с продлением, `notifyAwareness(handle, peerCount)`,
`onTick` для продления на тике `PING`), `src/shared/lib/realtime/ping.ts` (необязательный хук `onTick`,
вызываемый на уже существующем тике; второго таймера не появляется),
`src/shared/lib/realtime/index.ts` (публичные типы `AwarenessListener`, `AwarenessChange`),
`src/entities/note/model/noteSession.ts` (`checklistPeers` в `NoteSessionView` и `INITIAL`, сравнение поля в
`publish`, подписка после `session.handle = handle`, отписка и сброс в 0 в `closeSession`, поле
`unsubscribeAwareness` в `ActiveSession`). `useOpenNote.ts` не менялся: подписка живёт в контроллере, порт
`realtime.open` остался прежним.

Тесты: `awareness.test.ts` (+5: присутствие и его состав по декодированному update, снимок без своего
клиента, подписка с идемпотентной отпиской и разбором `local`, уведомление об изменении локального состояния
и путь продления самой библиотеки, таймаут `outdatedTimeout` снимает состояние и продление возвращает его),
`engine.test.ts` (+10: кадр присутствия после `sync-step-1` и `connected`, один кадр на upgrade, отсутствие
кадра при `send(step1) === false`, отказ входящего кадра сверх лимита с `limitBytes`, `BAD_FRAME` на
неизвестном `frameType`, два клиента видят по одному чужому, продление на тике `PING` с ростом clock,
число клиентов по подписке и его сброс на background и `ACCESS_REVOKED`), `noteSession.test.ts` (+2:
`checklistPeers` по подписке и сброс при закрытии, единственная подписка на пару), `boundaries.test.ts`
(+1 страж «присутствие кодируется в одном месте»), плюс `subscribeAwareness` в пяти заглушках handle
(`noteSession.test.ts`, `useChecklistEditor.test.ts`, `src/test/epic9/support.ts`,
`src/test/local-edit/localEdit.test.ts`, `src/test/__tests__/checklistLimits.test.ts`).

**Отклонение, найденное по ходу (и исправленное).** Публикация «как есть» была бы невидима: конструктор
`Awareness` ставит `{}` с clock **0**, а `applyAwarenessUpdate` принимает только `currClock < clock`, то есть
clock 0 не принимает никто — ни сервер, ни второй клиент (тест на декодирование чужого состояния падал с
`undefined`). Поэтому маркер ставится вторым `setLocalState({})` (clock 1). Это объясняет и пробу эпика «6
байт»: payload = `1 + varUint(clientID) + 1 + 3`, и на этом стенде случайный `clientID` занимает 5 байт
varUint, поэтому измерено **9–10 байт** при лимите 16 384. Число байт не утверждается константой (оно зависит
от `clientID`); утверждается «≤ лимита» и «состояние — пустой объект».

**Переписанные старые ожидания (два, оба с причиной).**

1. `src/shared/lib/realtime/__tests__/engine.test.ts` — четыре проверки вида «в сокет ушёл один кадр»
   переведены на хелпер `handshakeFrames`, который исключает `AWARENESS`. Причина: публикация присутствия
   добавляет ровно один кадр после `sync-step-1`, и прежний счёт начал бы доказывать другое утверждение
   («шаг плюс маркер» вместо «один шаг рукопожатия»). Само присутствие проверяется отдельным тестом на том же
   стенде, включая порядок кадров.
2. `src/test/local-edit/boundaries.test.ts` (страж E4-S3 «продюсеров кадров ровно три») — список стал
   четырёхэлементным (`engine.ts` добавлен) с причиной в комментарии: присутствие публикуется впервые,
   контентных продюсеров `SYNC` по-прежнему три, нового пути записи нет. Добавлен отдельный страж «присутствие
   кодируется ровно в одном месте — в движке».

**Числа гейтов (2026-11-17, Windows, Node v22.23.4, PowerShell 5.1, baseline `d0c26f2f`).**
`npx tsc --noEmit` — 0. `npx oxlint` — 0 предупреждений, 0 ошибок (584 файла, 97 правил).
`npx steiger ./src` — «No problems found!». `npx vitest run src/shared/lib/realtime` — 13 файлов / 156 тестов.
`npx vitest run src/entities/note/model` — 21 файл / 282 теста. `npx vitest run` — 232 файла / **3163** теста
(baseline нарезки 232 / 3144: +19 тестов, файлов не прибавилось). `npm run ci` — exit 0, те же 232 / 3163.
Границы (`contracts`, спина, `src/shared/api/transport.ts`, `src/protocol`, `package.json`, `editor-web`,
`scripts`) — `git diff --stat` и `git status --porcelain` пусты; `src/shared/lib/sync`, `entities/occurrence`,
`features`, `pages`, `shared/lib/storage`, `shared/lib/session` — без diff. Новых таймеров нет: `engine.ts`
планирует только `reconnect`, продление едет на уже существующем тике `PING`.

**Стражи «Проверки».** `encodeAwareness`/`frameType: 'AWARENESS'` — в продовых файлах только `engine.ts`
(совпадения в `__tests__` — тестовые кадры и декодеры). Литерал `16384` — только `src/protocol/limits.ts:27` и
существующие стражи (`limits.test.ts`, `documentLimit.test.ts`), второго литерала нет. `awareness` в
`src/shared/lib/storage` и `src/shared/lib/session` — 0 совпадений. `console.` в продовых файлах
`src/shared/lib/realtime` — 0. `case 'AWARENESS'` — единственная ветка: `handle.awareness?.apply(...)`, ни
`onUpdate`, ни `yjs_updates`, ни `notes.title`. Схема v7 и восемь таблиц `SESSION_SCOPED_TABLES` не тронуты:
миграций нет, `LATEST_SCHEMA_VERSION` не менялся.

**Отклонения от буквы стори.** (1) Страж `Get-ChildItem -Recurse src\shared\lib\realtime … "console\."` **не
пуст на baseline**: `closeCodeTable.test.ts:87` печатает диагностическую сводку E3-S7. Сужать чужой тест
нельзя, поэтому страж исполнен по продовым файлам — пусто. (2) Число байт присутствия не равно пробе эпика
(9–10 против 6) — причина выше, формат тот же. (3) Раздел `[E10]` в `measurements.md` не добавлялся: по плану
эпика его пишет E10-S6, а переписывать старые разделы запрещено; измерения этой стори — здесь и в
`evidence/E10-S2-gates.txt`.

**Продление присутствия — исправлено на гейте ревью (было: единственный кадр на upgrade).** Первая версия
стори оставляла настоящую дыру: `y-protocols` снимает чужое состояние, если `now - meta.lastUpdated >=
outdatedTimeout` (30 000 мс), а продление локального clock библиотека делает сама, но эти update никуда не
уходили. На живом сокете второй клиент исчезал из снимка примерно через 30 с, и guard перестановки (S3)
разрешил бы операцию при живом соседе — это противоречило решению 2 эпика. Исправлено двумя независимыми
источниками, оба без нового таймера и без новой зависимости:

1. `awareness.ts` подписан на собственные события `update` библиотеки (`origin === 'local'`) и уведомляет
   движок с признаком `change.local`; наблюдатели получают ещё и `peerCount`. Это штатная частота
   `y-protocols` (~15 с), и теперь она действительно уходит в сокет.
2. Движок вызывает `renew()` на **существующем** тике `PING` (`shared/config/realtime.ts:25` — 25 000 мс),
   который и так стоял на каждый живой сокет. `renew()` поднимает clock маркера и уведомляет; кадр собирает
   по-прежнему единственная точка `publishPresence` (один вызов `encodeAwareness`, лимит из
   `PROTOCOL_LIMITS`). Итоговое окно продления ≤ 25 000 мс при `outdatedTimeout` 30 000 мс, то есть меньше
   порога библиотеки в любом случае; в проде к нему добавляется собственная частота библиотеки (~15 с).

Почему повторной отправки того же кадра недостаточно и почему продление обязано менять clock: кадр несёт
`clock`, и `applyAwarenessUpdate` принимает состояние только при `currClock < clock` (`awareness.js:230`);
при равном clock `meta.lastUpdated` у получателя **не** обновляется, и таймаут всё равно наступает. Поэтому
`renew()` идёт через `setLocalState`, который поднимает clock.

**Чем доказано (без реальных 15/30 секунд и без флаки).** Время библиотеки подделать нельзя: `lib0/time.js`
держит ссылку на исходный `Date.now` (`export const getUnixTime = Date.now`), поэтому `vi.useFakeTimers()` не
двигает её часы — первая версия теста на fake timers падала именно на этом, и это названо. Доказательство
построено на управляемых часах движка:

- `engine.test.ts` «renews presence on the existing PING tick…»: `h.timers.runDelay(25_000)` — тик
  существующего таймера; у первого клиента появляется **второй** кадр присутствия
  (handshake 1 → 2), второй клиент принимает продление и его clock для первого клиента растёт 1 → 2, а
  размер снимка остаётся 1. Контроль невакуумности в том же тесте: повторная отправка **того же** кадра
  clock не меняет (остаётся 1) — значит тест измеряет именно рост clock, а не «ещё один кадр в журнале».
- `awareness.test.ts` «lets the library time an un-renewed peer out, and a renewal brings it back»:
  метаданные получателя состарены на `outdatedTimeout`, один тик интервала библиотеки (двигается fake
  timers) снимает состояние — таймаут реален; `renew()` + повторное применение возвращает присутствие.
  Часы библиотеки при этом не подменяются: состаривается `lastUpdated`, а не время.

**Числа кадров присутствия:** handshake — 1 кадр на сокет (сразу после `connected`, порядок `upgrade →
sync-step-1 → connected` не изменён); продление — 1 кадр на тик (25 с) плюс 1 кадр на собственную частоту
библиотеки (~15 с), состояние в каждом — пустой маркер 9–10 байт; после `destroy` (закрытие, background,
`ACCESS_REVOKED`, `epoch`) кадров нет вовсе.

**Саморевью.** Субагенты на глубине 0 недоступны, поэтому три роли (blind hunter, edge cases, verification
gaps) пройдены самостоятельно; 12 находок с вердиктами и доказательствами — в `## Review Triage Log` спеки
`spec-e10-s2-awareness-internal-safety-signal.md`. Применено два патча (эмиссия `checklistPeers` в `dispose`;
продление присутствия — находка «medium», сначала отложенная, на гейте ревью признана дефектом и исправлена),
одна находка отложена с условием закрытия, остальные отклонены с доказательствами.

**Открытые вопросы.** (а) Нужен ли продуктовый потребитель `checklistPeers` помимо guard'а перестановки — S3.
(б) Связка «настоящий движок → настоящая сессия» сквозным тестом не покрыта — AC E10-S6 (записано в
`deferred-work.md`). (в) Расхождение стенда (Node `v22.23.4` против 24.x спины) не менялось.
(г) Частота продления в проде складывается из двух источников (~15 с библиотека и 25 с тик `PING`); если S5
решит оставить один, второй снимается одной строкой, инварианты не меняются.
