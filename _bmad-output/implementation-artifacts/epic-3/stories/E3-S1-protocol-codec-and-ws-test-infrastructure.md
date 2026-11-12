---
story: E3-S1
epic: 3
title: "Фундамент — кодек notespaces-yjs-v1 в src/protocol, контрактные и собственные golden-векторы, WS-тест-инфраструктура"
status: ready-for-dev
baseline_commit: 7a03169
depends_on: []
ad: [AD-5, AD-15, AD-42, AD-44, AD-50]
requirements: [FR1, FR2, NFR1, NFR2, NFR3, NFR4, AR1, AR11, AR14]
---

# E3-S1 — Фундамент: кодек `notespaces-yjs-v1` и WS-тест-инфраструктура

## Цель

Дать остальным стори эпика то, без чего они не собираются: чистый TS-модуль `src/protocol/`, который
кодирует и декодирует кадры `notespaces-yjs-v1` ровно так, как их ждёт сервер (lib0 varUint `frameType`,
`sync-v1`/`awareness-v1` из `y-protocols 1.0.7`, `DURABLE_STATE_VECTOR`, `PING`/`PONG`, `ERROR`), проверяет
лимиты **до** отправки, воспроизводит три контрактных hex-вектора байт-в-байт и коммитит собственные
golden-векторы sync/awareness, сгенерированные `yjs 13.6.33`, — плюс тестовую инфраструктуру WebSocket
(фейковый сокет с очередью кадров и фейковый сервер), в которой нет сети.

## User story

Как разработчик NoteSpaces, я хочу один кодовый модуль протокола и одну тестовую обвязку сокета, чтобы
каждая следующая стори писала движок и экран, а не решала заново, как выглядит кадр, где проверять лимиты
и как проверить кадр без staging.

## Acceptance Criteria

**AC1**
**Given** `package.json` на baseline `7a03169` (`yjs 13.6.33`, `lib0 0.2.120` — точные пины),
**When** добавляю зависимости,
**Then** появляется ровно одна новая запись `"y-protocols": "1.0.7"` (точный пин, без `^`/`~`), `yjs`/`lib0`
не меняются, а `npm ls yjs lib0` даёт по одной версии каждого пакета без дублей,
**And** в `package.json` нет `y-websocket`, `isomorphic-ws`, `ws`, `uuid`, TanStack Query и YAML-парсера —
ни в `dependencies`, ни в `devDependencies`.

**AC2**
**Given** `contracts/releases/1.1.0/asyncapi.yaml` (`components.schemas.BinaryFrame`),
**When** смотрю `src/protocol/`,
**Then** там есть: `frames.ts` (тип кадра и `encodeFrame`/`decodeFrame`), `sync.ts` (sync-v1 через
`y-protocols/sync`), `awareness.ts` (awareness-v1 через `y-protocols/awareness`), `durableStateVector.ts`,
`ping.ts`, `protocolError.ts`, `limits.ts`, `closeCodes.ts`, `index.ts`,
**And** `frameType` — lib0 varUint: `SYNC 0`, `AWARENESS 1`, `DURABLE_STATE_VECTOR 2`, `PING/PONG 3`,
`ERROR 127`; `PING` и `PONG` имеют **один** `frameType = 3` и различаются только направлением, поэтому
декодер принимает направление аргументом — `decodeFrame(bytes, { direction: 'client-to-server' |
'server-to-client' })` (внутри `decodeClientFrame`/`decodeServerFrame`); из байтов направление не выводится,
**And** `SUB_PROTOCOL = 'notespaces-yjs-v1'` — одна константа, на которую ссылаются движок и тесты.

**AC3**
**Given** три вектора из `contracts/fixtures.yaml` → `realtimeFrames.vectors`,
**When** вызываю кодек,
**Then** `encodePing('abc')` возвращает ровно `03 03 61 62 63`, `encodePong('abc')` — те же байты, а
`encodeDurableStateVector(new Uint8Array([0x00]))` — ровно `02 01 00`,
**And** `decodeFrame(bytes, { direction: 'client-to-server' })` на `03 03 61 62 63` возвращает
`{ frameType: 'PING', payload }`, `decodeFrame(bytes, { direction: 'server-to-client' })` на **тех же байтах** —
`{ frameType: 'PONG', payload }`, а `02 01 00` даёт `DURABLE_STATE_VECTOR` с payload `00` — без потерь и без
нормализации,
**And** на оба направления есть отдельный тест (одни и те же байты, разные `frameType`), и `encodeFrame` тоже
принимает направление: `encodeFrame({ frameType: 'PING', payload }, { direction })` даёт те же три байта,
**And** значения транскрибированы в `src/protocol/__tests__/contractFrames.ts` и **построчно** сверяются с
пиновым `contracts/fixtures.yaml` (YAML-парсера в стеке нет; файл читается `fs` и сравнивается как текст),
а `contractPin.test.ts` остаётся зелёным.

**AC4**
**Given** `yjs 13.6.33` и `y-protocols 1.0.7`,
**When** генерирую собственные golden-векторы скриптом `scripts/gen-protocol-vectors.mjs`,
**Then** в `src/protocol/golden/vectors.ts` закоммичены байты: sync-step-1 с пустым и непустым state vector,
sync-step-2, `update` из документа с `clientID = 42`, awareness-update (`clientID 42`, `clock 1`, state JSON)
и durable state vector документа из трёх апдейтов,
**And** тест `goldenVectors.test.ts` **перегенерирует** те же векторы в памяти (те же `clientID`, тот же
порядок транзакций) и требует байтового равенства с закоммиченными — расхождение валит `npm run ci`,
**And** round-trip `decode(encode(x))` и `encode(decode(bytes))` совпадает с исходным для всех пяти видов кадров.

**AC5**
**Given** `x-notespaces-protocol.limits` контракта,
**When** кодирую кадр,
**Then** `PROTOCOL_LIMITS` содержит `maxInboundFrameBytes: 1048576`, `maxEncodedUpdateBytes: 921600`,
`maxAwarenessBytes: 16384`, `maxEncodedDocumentBytes: 524288`, `snapshotChunkBytes: 524288`,
`maxConnectionsPerUserPerNote: 5`,
**And** превышение отвергается **до** появления байтов: `ProtocolFrameError` с `code: 'MESSAGE_TOO_LARGE'` и
полем `limitBytes`, граница проверена с обеих сторон (ровно 1048576 — принято, 1048577 — отвергнуто;
921600/921601; 16384/16385; 524288/524289),
**And** эти числа встречаются в `src` только в `src/protocol/limits.ts`, а `src/shared/config/realtime.ts`
их реэкспортирует (тест-скан не находит ни арифметических, ни десятичных дублей в потребителях).

**AC6**
**Given** `components.schemas.ProtocolError` (`additionalProperties: false`, `required: [code, message, fatal]`),
**When** декодирую `ERROR`-кадр,
**Then** получаю типизированный `ProtocolErrorBody` с `code` из `PROTOCOL_ERROR_CODES` (10 значений:
`BAD_FRAME`, `UNSUPPORTED_PROTOCOL`, `SCHEMA_VERSION_UNSUPPORTED`, `DOCUMENT_SCHEMA_INVALID`, `UNAUTHORIZED`,
`ACCESS_REVOKED`, `NOTE_DELETED`, `NOTE_GENERATION_STALE`, `MESSAGE_TOO_LARGE`, `INTERNAL_ERROR`),
`message` (≤512 символов) и `fatal`,
**And** неизвестный `code` становится `'UNSUPPORTED'` (AD-38), а не подменяется известным; неразбираемый JSON
и UTF-8-мусор дают `ProtocolFrameError('BAD_FRAME')`, а не необработанное исключение.

**AC7**
**Given** повреждённые байты,
**When** вызываю `decodeFrame(bytes, { direction: 'server-to-client' })`,
**Then** каждый случай даёт типизированный `ProtocolFrameError`, а не `RangeError`/`TypeError`:
обрезанный varUint, переполнение varUint (> 2^32), объявленная длина больше остатка, лишние байты после
payload, пустой кадр, неизвестный `frameType` (например `0x05`),
**And** на каждый случай есть тест с фиксированными байтами, а `decodeFrame` никогда не читает за границей
буфера (проверяется на `Uint8Array` с `byteOffset > 0` и на срезе без копии).

**AC8**
**Given** инвариант «в `src/protocol` нет RN/Expo» (AD-42),
**When** запускаю grep-проверки,
**Then** в `src/protocol/**` нет импортов `react`, `react-native`, `expo`, `expo-*`, нет `@/`-алиасов в
приложение и нет обращений к `globalThis.WebSocket`, `fetch`, `console`,
**And** импорты ограничены `yjs`, `y-protocols/*`, `lib0/*` и относительными модулями; `tsc --noEmit`
проходит без `any` в публичных подписях.

**AC9**
**Given** тестовая инфраструктура WS (нужна S3, S7),
**When** пишу тест движка,
**Then** есть `src/test/webSocket.ts` — `FakeWebSocket` с минимальным глобальным API (`new WebSocket(url,
protocols)`, `binaryType`, `readyState`, `send`, `close`, `onopen`/`onmessage`/`onerror`/`onclose`,
`addEventListener`/`removeEventListener`), который записывает все отправленные кадры и умеет подавать
входящие по сценарию с очередью, задержкой, дублем и перестановкой,
**And** есть `src/test/fakeServer.ts` — фейковый сервер поверх `FakeWebSocket`: отвечает на sync-step-1
sync-step-2 и недостающими апдейтами, шлёт `DURABLE_STATE_VECTOR`, отвечает `PONG`, умеет прислать `ERROR`
и закрыть сокет заданным кодом,
**And** `src/test/setup.ts` по-прежнему ставит бросающий `globalThis.fetch` и **WebSocket**, ни один тест не
открывает соединений, а `vitest.config.ts` не меняет `include` (`src/**/*.test.ts`),
**And** `y-protocols` держит ресурсы: `new Awareness(doc)` запускает интервал, поэтому движок и тесты обязаны
вызывать `awareness.destroy()` в `afterEach`/при закрытии, уходе в background, смене `epoch` и размонтировании;
тест-страж проверяет, что после `destroy()` не остаётся активных таймеров и прогон завершается сам (проверено
на живой пробе `y-protocols 1.0.7`: без `destroy()` процесс/тест висит).

**AC10**
**Given** гейты,
**When** запускаю проверки,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** если Steiger пометит `src/protocol` как неизвестную структуру, исключение добавляется точечно в
`steiger.config.ts` (файл/каталог `src/protocol/**`, правило названо в комментарии со ссылкой на AD-42), а не
переносом кодека и не ослаблением `local/pages-no-shared-lib`.

## Файлы/пути

- `package.json` — `"y-protocols": "1.0.7"` (единственная новая зависимость)
- `src/protocol/index.ts` — публичный API модуля
- `src/protocol/frames.ts`, `.../sync.ts`, `.../awareness.ts`, `.../durableStateVector.ts`, `.../ping.ts`,
  `.../protocolError.ts`, `.../limits.ts`, `.../closeCodes.ts`
- `src/protocol/golden/vectors.ts` — закоммиченные golden-векторы (генерируются скриптом)
- `scripts/gen-protocol-vectors.mjs` — генератор golden-векторов (ручной запуск, не CI)
- `src/protocol/__tests__/contractFrames.ts`, `.../contractFrames.test.ts` (построчная сверка с `fixtures.yaml`)
- `src/protocol/__tests__/frames.test.ts`, `.../sync.test.ts`, `.../awareness.test.ts`, `.../errors.test.ts`,
  `.../limits.test.ts`, `.../goldenVectors.test.ts`, `.../malformed.test.ts`
- `src/test/webSocket.ts`, `src/test/fakeServer.ts`, `src/test/__tests__/webSocket.test.ts`
- `src/shared/config/realtime.ts` (реэкспорт `PROTOCOL_LIMITS` и `SUB_PROTOCOL`; остальные константы — S2/S3),
  `src/shared/config/index.ts`
- `steiger.config.ts` — только при необходимости точечного исключения для `src/protocol/**`

## Проверка

```
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run
npm run ci
node scripts/gen-protocol-vectors.mjs        # перегенерация векторов; diff должен быть пустым
npm ls yjs lib0 y-protocols
```

Grep-AC (эквиваленты `rg`, в этой среде `rg` может отсутствовать):

```powershell
Select-String -Path (Get-ChildItem src\protocol -Recurse -Include *.ts).FullName -Pattern "from '(react|react-native|expo)"   # пусто
Select-String -Path (Get-ChildItem src\protocol -Recurse -Include *.ts).FullName -Pattern 'WebSocket|fetch\(|console\.'      # пусто
Select-String -Path (Get-ChildItem src -Recurse -Include *.ts).FullName -Pattern '1048576|921600|524288|16384'               # только src/protocol/limits.ts (+ тесты)
Select-String -Path package.json -Pattern 'y-websocket|isomorphic-ws|"ws"|uuid|yaml'                                        # пусто
```

Тесты по частям (для отладки):

```
npx vitest run src/protocol
npx vitest run src/test
```

## Вне объёма

Realtime-движок и сокеты (S3), тикет и HTTP (S2), `yjs_updates` и миграции (S4), компакция (S5), экран
(S6), staging, `pages`/`entities`/`widgets`, base64-кодек контента (уже есть в
`src/shared/lib/content/codec/base64.ts`), awareness-UI, редактор, `ws`/`y-websocket`/`uuid`, YAML-парсер,
изменение `contracts/`.

## Ссылки на AD

- AD-5 — durable before ack: лимиты 1 MiB / 900 KiB / 512 KiB проверяет клиент, и проверяет до отправки.
- AD-15 — контракт пинится релизом: кодек исполняет `asyncapi.yaml`, а не «примерно его».
- AD-42 — кодек конверта — чистый TS-модуль без RN/Expo; три контрактных вектора + собственные golden-векторы.
- AD-44 — conformance — часть определения готовности: векторы и round-trip исполняются в CI.
- AD-50 — слои и публичные API; `src/protocol` — переиспользуемый модуль вне FSD-слоёв, исключение Steiger
  (если нужно) точечное и с обоснованием.

## Задачи (чеклист)

- [ ] `y-protocols: 1.0.7` точным пином; `npm ls` без дублей `yjs`/`lib0`.
- [ ] `frames.ts`: `frameType` varUint, `encodeFrame`/`decodeFrame` с аргументом `direction` для всех пяти
  кадров (PING/PONG — одни байты, разное направление), `SUB_PROTOCOL`.
- [ ] `sync.ts` и `awareness.ts` поверх `y-protocols/sync` и `y-protocols/awareness` с пинованной версией;
  `Awareness.destroy()` вызывается в тестах и в движке (иначе интервал держит процесс).
- [ ] `durableStateVector.ts`, `ping.ts` (`PING`/`PONG` различаются направлением), `protocolError.ts`
  (10 кодов + `UNSUPPORTED`, `message` ≤512).
- [ ] `limits.ts`: `PROTOCOL_LIMITS` и `ProtocolFrameError('MESSAGE_TOO_LARGE')` до появления байтов;
  реэкспорт в `shared/config/realtime.ts`.
- [ ] `closeCodes.ts`: значения 1000/1002/1008/1009/1011/1013/4001/4002 (маршрутизация — S3).
- [ ] `scripts/gen-protocol-vectors.mjs` + `src/protocol/golden/vectors.ts` (sync-step-1/2, update, awareness, DV).
- [ ] `contractFrames.ts` + построчная сверка с пиновым `contracts/fixtures.yaml`; три вектора байт-в-байт.
- [ ] `malformed.test.ts`: обрезка, переполнение varUint, лишние байты, неизвестный `frameType`, пустой кадр.
- [ ] `src/test/webSocket.ts` (очередь кадров, задержка/дубль/перестановка) и `src/test/fakeServer.ts`
  (sync-step-1/2, DV, PONG, ERROR + close); `globalThis.WebSocket` в setup бросает.
- [ ] Гейты 0; при необходимости — точечное исключение Steiger для `src/protocol/**`.
- [ ] Отчёт по стори (что сделано, чем проверено, отклонения, вопросы) и коммит `feat(E3-S1): …`.

## Отчёт по сборке

_Заполняется сборщиком._ Обязательно: что именно закоммичено в `src/protocol`, как проверены три контрактных
вектора и golden-векторы (команды и коды возврата), вывод `npm ls yjs lib0 y-protocols`, что показали
grep-AC, была ли правка `steiger.config.ts` и почему, отклонения от плана, открытые вопросы.
