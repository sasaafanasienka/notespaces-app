---
story: E3-S2
epic: 3
title: "Тикет realtime — POST /v1/notes/{id}/realtime-ticket, 43 символа, ≤60 с, только query, redaction"
status: done
baseline_commit: 7a03169
depends_on: [E3-S1]
ad: [AD-5, AD-6, AD-15, AD-33, AD-36, AD-38, AD-39, AD-45, AD-50]
requirements: [FR3, NFR1, NFR2, NFR3, NFR5, AR2, AR6, AR10, AR15]
---

# E3-S2 — Тикет realtime: выдача, одноразовость, передача только через query

## Цель

Дать движку (S3) ровно одну операцию получения тикета и одну операцию построения URL сокета, в которых
невозможно случайно: закешировать тикет, переиспользовать его, положить в лог, положить в заголовок или в
БД, потерять `noteGeneration` или уйти на чужой хост. Всё остальное — движение кадров — начинается в S3.

## User story

Как разработчик NoteSpaces, я хочу получать одноразовый тикет на заметку и превращать его в URL сокета
одной функцией, чтобы авторизация realtime не разъезжалась с контрактом и не утекала в логи и отчёты.

## Acceptance Criteria

**AC1**
**Given** операция контракта `createRealtimeTicket` (`201` → `components['schemas']['RealtimeTicket']`),
**When** вызываю `client.createRealtimeTicket({ noteId })`,
**Then** уходит `POST` на `/notes/{noteId}/realtime-ticket` с `Authorization: Bearer <access>`, без тела и без
query-параметров; путь собирается из `realtimeTicketPath(noteId)` в `shared/api/endpoints.ts` (никаких
строк-шаблонов по месту), `noteId` кодируется `encodeURIComponent`,
**And** POST **не повторяется автоматически** ни при `429`, ни при `503`, ни при сетевом отказе: тест на
`FakeTransport` фиксирует ровно один запрос на каждый из этих исходов (`shouldRetry('POST', …) === false`),
**And** `AbortSignal` прерывает запрос и даёт `kind: 'aborted'`, не меняя счётчик попыток.

**AC2**
**Given** ответ `201`,
**When** клиент его разбирает,
**Then** возвращается `{ ticket, websocketUrl, protocol, noteGeneration, expiresAt }` **поверх**
`components['schemas']['RealtimeTicket']` (не копия полей), с проверками:
`ticket` соответствует `/^[A-Za-z0-9_-]{43}$/`, `protocol === 'notespaces-yjs-v1'`, `noteGeneration` — целое ≥ 1,
`expiresAt` — валидный RFC 3339, `websocketUrl` начинается с `wss://`,
**And** нарушение любой проверки — типизированная `ApiError` с `kind: 'invalid-response'` и
`code: 'INVALID_REQUEST'` (не `null`-тикет, не «попробуем как есть»), тест на каждый из пяти случаев,
**And** `expiresAt` проверяется как «не позже `now + REALTIME_TICKET_MAX_AGE_MS` (60000) с допуском
`REALTIME_CLOCK_SKEW_MS` (5000)» — стенд даёт ≈60 с и +1.6 с расхождения часов (PRD §5).

**AC3**
**Given** валидный ответ,
**When** строю URL сокета,
**Then** используется `websocketUrl` из ответа как есть (AD-45), тикет добавляется **ровно одним**
query-параметром: `?ticket=<43>`; ни `access`, ни `userId`, ни `workspaceId`, ни `epoch` в URL не попадают —
URL сравнивается целиком, `assert.equal(new URL(url).searchParams.size, 1)`,
**And** хост `websocketUrl` обязан совпадать с хостом закреплённой среды, иначе — типизированный отказ
`UNEXPECTED_REALTIME_HOST` (AD-45), без «на всякий случай подключимся»,
**And** фолбэка нет: `websocketUrl` в контракте **обязателен** (`required`, `format: uri`, `^wss://`), поэтому
пустое, невалидное или чужое значение — это `INVALID_REQUEST`/`UNEXPECTED_REALTIME_HOST`, а не повод собрать
URL из `REALTIME_ORIGIN`; `REALTIME_ORIGIN` используется только как ожидаемый хост для проверки и никогда как
источник URL сокета.

**AC4**
**Given** два последовательных обращения к операции,
**When** движку нужны два upgrade'а,
**Then** уходят два POST и приходят два разных тикета (`requestA.ticket !== requestB.ticket` в
`FakeTransport`), модуль не хранит тикет ни в модульной переменной, ни в `Map`, ни в `AsyncLocalStorage`,
**And** тикет не пишется в SQLite: grep по `src/shared/lib/storage` и по `src/shared/lib/content` даёт 0
совпадений `ticket`, а тест со `openTestDatabase()` после вызова операции подтверждает, что ни в одной
таблице (`sqlite_master` → все таблицы) нет значения, равного тикету,
**And** тикет не попадает в `notes`/`sync_state`/`yjs_*` и не переиспользуется: второй вызов с тем же
`noteId` — новый POST, а не возврат прошлого значения.

**AC5**
**Given** любой путь ошибки (404, 409, 429, 503, сеть, invalid-response, ошибка WebSocket в S3),
**When** формируется сообщение, лог или объект ошибки,
**Then** тикет в них отсутствует: `redactTicket(value)` и `redactTicketUrl(url)` заменяют значение на
`[redacted]`, `toString()`/`message`/`stack` ошибок тикета не содержат 43-символьной подстроки,
**And** тест перехватывает `console.log/info/warn/error/debug` на всех этих путях и валит прогон, если в
любом аргументе встречается `/ticket=[A-Za-z0-9_-]{43}/` или сам тикет,
**And** разрешённая диагностика (`noteId`, `traceId`, `code`, длина тикета) остаётся доступной — redaction не
превращается в «логировать нечего».

**AC6**
**Given** отказы тикета,
**When** клиент их классифицирует,
**Then** `404` → `code: 'NOT_FOUND'`, `409` → `code: 'CONFLICT'`, `429` → `RATE_LIMITED`,
`503` → `SERVICE_UNAVAILABLE`, сеть → `kind: 'network'`; первые два `retryable: false`, остальные
`retryable: true`, неизвестный `problem.code` → `UNSUPPORTED` (AD-38),
**And** каждому исходу соответствует ровно одно действие движка в закрытом наборе
(`{ retryable: true }` / `{ terminal: true }` / `{ readOnly: true }` для `409`-класса «схема не поддержана»
и `404` — «заметки нет»), набор описан типом и покрыт тестом.

**AC7**
**Given** build-time конфигурацию среды (AD-45),
**When** смотрю `src/shared/config`,
**Then** в `env.ts` есть `REALTIME_ORIGIN = 'wss://notespaces-backend-staging.afanasienka.workers.dev/v1/realtime'`
(литерал, не `process.env`; только ожидаемый хост для проверки `websocketUrl`, не источник URL),
а в `realtime.ts` — `REALTIME_SUBPROTOCOL = 'notespaces-yjs-v1'`,
`REALTIME_TICKET_LENGTH = 43`, `REALTIME_TICKET_PATTERN`, `REALTIME_TICKET_MAX_AGE_MS = 60000`,
`REALTIME_CLOCK_SKEW_MS = 5000`, реэкспорт `PROTOCOL_LIMITS` из S1,
**And** тест-скан доказывает, что в потребителях нет ни литерала `'notespaces-yjs-v1'`, ни `43`/`60000` в
роли этих значений (тесты могут передавать свои значения параметром).

**AC8**
**Given** сессию с `epoch`,
**When** тикет запрашивается и ответ приходит после смены `epoch` (logout или вход другим аккаунтом),
**Then** ответ отбрасывается через `applyInEpoch`-подобную проверку (`applied: false`) и **не** отдаётся
движку; тикет не «доживает» до новой сессии,
**And** токен берётся из сессии в момент запроса (не кешируется в модуле) и попадает только в заголовок
`Authorization`; тест сравнивает полный URL запроса и убеждается, что `?` в нём отсутствует.

**AC9**
**Given** staging (`apiOrigin` из `shared/config/env.ts`, аккаунт `notespaces.e2e.20261111215646@example.com`,
workspace `01M75ZGGNQ9419TA45QD8SFEFF`, заметка `TEXT`),
**When** выполняю пробу `POST /v1/notes/{noteId}/realtime-ticket` через
`System.Net.Http.HttpClient` + `TryAddWithoutValidation`,
**Then** получаю `201`, `ticket` длиной 43 и паттерном `[A-Za-z0-9_-]{43}`, `protocol: notespaces-yjs-v1`,
`noteGeneration: 1`, `expiresAt` ≈60 с, `websocketUrl` `wss://…/v1/realtime/notes/{noteId}` без query;
на неизвестный ULID — `404` + `application/problem+json`,
**And** в отчёт стори попадают только email, `noteId`, код, длина и паттерн тикета — сам тикет не печатается
ни в консоль, ни в файл.

**AC10**
**Given** гейты и границы,
**When** запускаю проверки,
**Then** `npm run ci` — 0; grep-AC: `ticket` в `src/pages`, `src/entities`, `src/shared/lib/storage` — 0;
`fetch(` в `src/pages`/`src/entities` — 0; `notespaces-yjs-v1` — только `src/shared/config/realtime.ts` и
`src/protocol` (+ тесты).

## Файлы/пути

- `src/shared/api/endpoints.ts` — `realtimeTicketPath(noteId)`
- `src/shared/api/types.ts` — `RealtimeTicketBody` = `components['schemas']['RealtimeTicket']`,
  `CreateRealtimeTicketResult` (валидированный тикет + URL)
- `src/shared/api/client.ts` — `createRealtimeTicket`, `buildRealtimeSocketUrl` (единственная точка сборки URL)
- `src/shared/api/redaction.ts` — `redactTicket`, `redactTicketUrl`, `TICKET_PATTERN`
- `src/shared/api/errors.ts` — коды/классы отказов тикета (расширение поверх существующего `ApiError`)
- `src/shared/config/env.ts` — `REALTIME_ORIGIN`
- `src/shared/config/realtime.ts` — `REALTIME_SUBPROTOCOL`, `REALTIME_TICKET_LENGTH`,
  `REALTIME_TICKET_PATTERN`, `REALTIME_TICKET_MAX_AGE_MS`, `REALTIME_CLOCK_SKEW_MS`, реэкспорт `PROTOCOL_LIMITS`
- `src/shared/config/index.ts` — реэкспорт
- тесты: `src/shared/api/__tests__/realtimeTicket.test.ts`, `.../ticketRedaction.test.ts`,
  `src/shared/config/__tests__/realtimeConfig.test.ts`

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
Select-String -Path (Get-ChildItem src\pages,src\entities,src\shared\lib\storage -Recurse -Include *.ts,*.tsx).FullName -Pattern 'ticket'   # пусто
Select-String -Path (Get-ChildItem src -Recurse -Include *.ts,*.tsx).FullName -Pattern 'notespaces-yjs-v1'                                 # config/realtime.ts, src/protocol (+ тесты)
Select-String -Path (Get-ChildItem src -Recurse -Include *.ts,*.tsx).FullName -Pattern '43|60000' -List                                                   # только config/realtime.ts (+ тесты)
```

Staging-проба (только `HttpClient`, тикет не печатать):

```powershell
# POST https://notespaces-backend-staging.afanasienka.workers.dev/v1/notes/{noteId}/realtime-ticket
# ожидается 201; в вывод — noteId, длина тикета, protocol, noteGeneration, expiresAt
```

Тесты по частям:

```
npx vitest run src/shared/api
npx vitest run src/shared/config
```

## Вне объёма

Создание сокета, `WebSocket`, subprotocol и кадры (S3), backoff и коды закрытия (S3), `yjs_updates` (S4),
компакция (S5), экран (S6), хранение тикетов где-либо, refresh токенов внутри операции (single-flight уже
существует), `sync/*`, изменение `contracts/`.

## Ссылки на AD

- AD-5 — durable before ack; тикет — часть авторизации до комнаты, а не «доступ по факту подключения».
- AD-6 — одноразовый тикет на заметку, 43 символа, ≤60 с; query редактируется во всех телеметрических границах.
- AD-15 — операция и схема берутся из закреплённого релиза контракта, а не из памяти.
- AD-33 — тикет запрашивается непосредственно перед upgrade, не кешируется и не логируется.
- AD-36 — `epoch` сессии: ответ старого поколения отбрасывается до применения; токены не ездят в URL.
- AD-38 — ошибки типизированы по `code`, неизвестный `code` → `Unsupported`.
- AD-39 — наблюдаемость без секретов: тикет вычищается из логов, ошибок и трейсов.
- AD-45 — среда и `realtimeOrigin` фиксируются на сборке; `websocketUrl` из ответа — единственный источник
  URL сокета, `REALTIME_ORIGIN` — проверка хоста.
- AD-50 — HTTP — в `shared/api`; экраны и сущности тикет не видят.

## Задачи (чеклист)

- [x] `realtimeTicketPath` + `createRealtimeTicket` в `shared/api` (POST, без автоповтора, `AbortSignal`).
- [x] Валидация ответа: паттерн 43, `protocol`, `noteGeneration ≥ 1`, `expiresAt` ≤60 с + skew, `wss://`.
- [x] `buildRealtimeSocketUrl`: `websocketUrl` обязателен (без фолбэка на `REALTIME_ORIGIN`), ровно один
  query-параметр `ticket`, проверка хоста закреплённой среды.
- [x] `redactTicket`/`redactTicketUrl` + тест на перехват `console` по всем путям ошибок.
- [x] Типизированные отказы и закрытый набор действий движка (`retryable`/`terminal`/`readOnly`).
- [x] Конфиг: `REALTIME_ORIGIN`, `REALTIME_SUBPROTOCOL`, длина/паттерн/возраст тикета, skew; тест-скан дублей.
- [x] `epoch`-проверка ответа; токен только в заголовке; URL без `?` в REST-запросе.
- [x] Staging-проба `201`/`404` через `HttpClient`; в отчёт — без тикета.
- [x] Гейты 0 и grep-AC; отчёт по стори; коммит `feat(E3-S2): …`.

## Отчёт по сборке

Дата: 2026-11-12. Baseline: `7a03169` — значение из front matter сохранено как есть
(правило «не перезаписывать»), HEAD на старте сборки — `d2b6a12` (`feat(E3-S1): …`),
дерево на старте было чистым. Реальный diff этой стори — от `d2b6a12`; от `7a03169`
в него вошёл бы закрытый E3-S1. `.env.local` читался только пробой, в коммит не входит,
пароль не печатался ни в консоль, ни в файл.

### Что сделано

| Файл | Содержимое |
| --- | --- |
| `src/shared/config/env.ts` | `REALTIME_ORIGIN = 'wss://notespaces-backend-staging.afanasienka.workers.dev/v1/realtime'` (build-time литерал) |
| `src/shared/config/realtime.ts` | `REALTIME_TICKET_LENGTH = 43`, `REALTIME_TICKET_ALPHABET`, `REALTIME_TICKET_PATTERN` (из длины), `REALTIME_TICKET_MAX_AGE_MS = 60000`, `REALTIME_CLOCK_SKEW_MS = 5000`, реэкспорты `REALTIME_SUBPROTOCOL`/`SUB_PROTOCOL`/`PROTOCOL_LIMITS` |
| `src/shared/config/index.ts` | реэкспорт новых констант |
| `src/shared/api/endpoints.ts` | `realtimeTicketPath(noteId)` c `encodeURIComponent` |
| `src/shared/api/types.ts` | `RealtimeTicketBody = components['schemas']['RealtimeTicket']`, `ValidatedRealtimeTicket = RealtimeTicketBody & { expiresAtMs }`, `CreateRealtimeTicketInput`, `CreateRealtimeTicketResult` (`applied: false` \| `applied: true` + `ticket` + `socketUrl`) |
| `src/shared/api/client.ts` | `buildRealtimeSocketUrl`, `createRealtimeTicket`, разбор RFC 3339 своим парсером, опции `now`/`getEpoch` |
| `src/shared/api/errors.ts` | `ClientProblemCode` (`UNSUPPORTED`, `UNEXPECTED_REALTIME_HOST`), `ApiError.unexpectedRealtimeHost`, `RealtimeTicketAction` (закрытый набор) и `realtimeTicketAction` |
| `src/shared/api/redaction.ts` | `TICKET_PATTERN`, `REDACTED_TICKET`, `redactTicket`, `redactTicketUrl` |
| `src/shared/api/index.ts` | публичные экспорты перечисленного |

`createRealtimeTicket` делает ровно один POST на `realtimeTicketPath` (тела нет,
`Content-Type` не ставится, query-параметров нет), `Authorization` берётся из
`getAccessToken` в момент запроса, `AbortSignal` пробрасывается в транспорт.
`401` — существующий путь: `onUnauthorized` один раз и один повтор (отдельного
кода в клиенте не появилось). `expiresAt` разбирается вручную (RFC 3339 +
проверка компонентов через `Date.UTC`), сравнивается с `now() + 60000 + 5000`.

### Одноразовость и отсутствие кеша (AC4)

- Два вызова подряд на `FakeTransport` дают **два** запроса и **два разных** тикета
  (`realtimeTicket.test.ts`, «issues a separate POST and a separate ticket for every call»).
- В `client.ts` нет ни модульной переменной, ни `Map`, ни замыкания на тикет:
  единственные замыкания — `getAccessToken`/`getEpoch`/`now`, значения тикета в них не попадают.
- `ticketRedaction.test.ts` сканирует `src/shared/lib/storage` и `src/shared/lib/content`
  на подстроку `ticket` — 0 совпадений (тест падает при первом же).
- Тест со `openTestDatabase()`: после успешного `createRealtimeTicket` перебираются
  **все** таблицы из `sqlite_master` (не только `notes`/`sync_state`/`yjs_snapshot`) и все
  строковые значения — ни одно не содержит тикет; таблиц в базе ≥ 3, `notes` непустая.

### Redaction (AC5)

`redactTicket(value)` заменяет любое 43-символьное значение из алфавита тикета на
`[redacted]`, `redactTicketUrl(url)` — сначала значение параметра `ticket` (в том числе
пустое), затем любое оставшееся 43-символьное значение в других параметрах.
Тест подменяет `console.log/info/warn/error/debug` на путях `404`, `409`, `429`, `503`,
сеть и `invalid-response`: клиент в этих путях не логирует вовсе (проверяется, что
перехвачено 0 записей), а диагностика, которую движку разрешено выводить
(`noteId`, `traceId`, `code`, длина тикета, `redactTicket(message)`, `redactTicketUrl(socketUrl)`),
не содержит ни самого тикета, ни совпадения `/ticket=[A-Za-z0-9_-]{43}/`, ни любого
43-символьного фрагмента — при этом `noteId`, `traceId`, `code` и длина в логе остаются.
Контрольный тест доказывает, что без redaction тот же URL тикет содержит, — перехват
не «пустой».

### Отказы (AC6)

`404 → NOT_FOUND` (terminal), `409 → CONFLICT` (readOnly), `429 → RATE_LIMITED`
(retryable), `503 → SERVICE_UNAVAILABLE` (retryable), сеть → `kind: 'network'`
(retryable), неизвестный `problem.code` → `UNSUPPORTED` (terminal),
`invalid-response`/`UNEXPECTED_REALTIME_HOST` → terminal, `aborted` → terminal.
Набор действий закрыт типом `retryable | terminal | readOnly` (ровно один ключ) и
покрыт табличным тестом на каждый исход.

### Epoch (AC8)

`getEpoch` читается до запроса и сверяется после разбора ответа; ответ старого
поколения превращается в `{ applied: false }` без тикета и без URL. Тест меняет
поколение в момент ответа (обёртка над `FakeTransport`) и проверяет, что запрос
был один, а результат — только `{ applied: false }`. Токен читается на каждом
запросе (тест меняет `access-1` на `access-2` между вызовами) и попадает только в
`Authorization`; полный URL REST-запроса сравнивается целиком и `?` в нём нет.

### Staging-проба (AC9) — тикет не печатался

Метод: только `System.Net.Http.HttpClient` (+ `TryAddWithoutValidation`), логин из
`.env.local` (пароль не печатался). Запросов тикета — ровно два: один успешный и один
`404`.

| Случай | Ожидание | Факт |
| --- | --- | --- |
| `POST /v1/notes/01M75ZH132A82KSVXSQ8F1X5SK/realtime-ticket` | 201 | **201**, `application/json` |
| `ticket` | 43, `[A-Za-z0-9_-]{43}` | **длина 43, паттерн true** (сам тикет не выводился) |
| `protocol` / `noteGeneration` | `notespaces-yjs-v1` / 1 | **`notespaces-yjs-v1` / 1** |
| `expiresAt` | ≈ +60 с | **+62117 мс** (60 с + расхождение часов ≈ 2.1 с) |
| `websocketUrl` | `wss://…/v1/realtime/notes/{noteId}`, без query | **`wss` / хост staging / путь `/v1/realtime/notes/01M75ZH132A82KSVXSQ8F1X5SK` / query пуст** |
| неизвестный ULID `01ARZ3NDEKTSV4RRFFQ69G5FAV` | 404 + problem+json | **404**, `application/problem+json`, `code: NOT_FOUND` |

Аккаунт приёмочный — `notespaces.e2e.20261111215646@example.com`. Тикет не попал ни в
консоль, ни в файл (в скрипте печатались только длина/паттерн/поля, скрипт во временном
каталоге удалён).

### Гейты (коды возврата)

| Команда | Код | Итог |
| --- | --- | --- |
| `npx tsc --noEmit` | 0 | ошибок нет |
| `npx oxlint` | 0 | 0 warnings, 0 errors (209 файлов) |
| `npx steiger ./src` | 0 | No problems found |
| `npx vitest run` | 0 | 62 файла, **749** тестов (из них новых: 46 + 14 + 7 = 67) |
| `npm run ci` | 0 | все четыре гейта зелёные |

### grep-AC

1. `ticket` в `src/pages`, `src/entities`, `src/shared/lib/storage` — **7 совпадений,
   все предсуществующие** в `src/entities/note/model/notesListState.ts` (локальная
   переменная-«тикет» защиты от гонки страниц из E1-S6/E2-S3, к realtime отношения не
   имеет; файл Epic 1/2 не менялся). E3-S2 в этих каталогах не добавила ни одного
   упоминания. Отклонение зафиксировано ниже.
2. `\bfetch\(` в `src/pages`/`src/entities` — **0** (grep из стори без границы слова
   ловит `prefetch(`, поэтому приведён вариант с `\b`).
3. `notespaces-yjs-v1` — `src/protocol/*` (+ тесты, `src/test/fakeServer.ts`) и тесты
   E3-S2. В production-коде вне `src/protocol` литерала нет: `config/realtime.ts`
   реэкспортирует `REALTIME_SUBPROTOCOL` (AD-42 — одна константа), поэтому сам литерал
   живёт в `src/protocol/frames.ts`.
4. `43`/`60000` **в роли значений** — только `src/shared/config/realtime.ts` (проверено
   тест-сканом `realtimeConfig.test.ts` по production-файлам, шаблон `(=|:|\?\?)\s*43\b`).
   «Сырой» `Select-String '43|60000'` шумит: `43` матчится в `AD-43` в комментариях
   (`content/*`, `client.ts`), а также в base64-фикстурах; поэтому в тесте сканируется
   позиция значения, а не любое вхождение.

### Отклонения

1. **`ticket` в `src/entities`.** AC10 требует 0; фактически 7 предсуществующих
   совпадений в `notesListState.ts` (E1-S6/E2-S3). Переименование — правка кода Epic 1/2,
   что запрещено рамками стори; не трогал. Открытый вопрос для приёмки эпика.
2. **`REALTIME_TICKET_ALPHABET`** добавлен в конфиг сверх списка AC7: без него алфавит
   `[A-Za-z0-9_-]` пришлось бы продублировать в `redaction.ts`, а смена контракта чинила
   бы валидацию, но не вычищала значение из логов.
3. **`SCHEMA_VERSION_UNSUPPORTED` → `{ readOnly: true }`** наравне с `CONFLICT`: AC6
   говорит о «409-классе „схема не поддержана“», а контракт различает эти коды. Оба
   означают «realtime для этой заметки не открываем, данные не рвём».
4. **`websocketUrl` с готовым query/fragment** отвергается как `INVALID_REQUEST`, а не
   дополняется через `&`: иначе в URL оказался бы чужой параметр, и проверка «ровно один
   `ticket`» ничего бы не доказывала.
5. **Границы `expiresAt`.** Проверяется только верхняя граница (`now + 60000 + 5000`),
   как в AC2; уже истёкший тикет клиент примет (см. открытые вопросы).
6. **`src/shared/api/transport.ts`** содержит комментарии в двойной кодировке
   (`РЎ...`) — предсуществующий дефект, к E3-S2 отношения не имеет, файл не менялся.

### Открытые вопросы

1. **`409` «схема не поддержана» до появления генерации.** Клиент отдаёт `readOnly`;
   движку (S3) нужно подтвердить, что сервер кодирует этот класс как `CONFLICT` или
   `SCHEMA_VERSION_UNSUPPORTED` (оба покрыты), и что `WORKSPACE_DELETION_IN_PROGRESS`
   остаётся терминальным (сейчас — `terminal`).
2. **Истёкший тикет.** AC2 задаёт только «не позже», поэтому `expiresAt` в прошлом
   принимается; S3 должна трактовать `4002`/истёкший тикет как «один повтор с новым
   тикетом» (AD-33), а не как валидный upgrade.
3. **Проводка `getEpoch`.** Клиент принимает `getEpoch`, но `createWiredSessionController`
   его пока не передаёт: это часть композиции realtime-движка (S3), в объём S2 не входит.
4. **Сравнение хоста** — точное сравнение authority (регистр не важен, порт учитывается).
   Для закреплённого литерала staging этого достаточно; если среда начнёт отдавать
   `:443`, это будет видимый `UNEXPECTED_REALTIME_HOST`, а не тихое подключение.

