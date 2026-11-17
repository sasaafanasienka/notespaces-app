---
story: E10-S5
epic: E10
title: "Conformance и границы"
status: done
baseline_commit: 51057b2d7d3a289127385bbdf37b8a1ffdc05b27
depends_on: [E10-S4]
ad: [AD-38, AD-39, AD-42, AD-44, AD-50, AD-52, AD-53]
requirements: [FR2, FR6, FR7, FR9, FR10, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, NFR11, AR1, AR4, AR7, AR9, AR10, AR11]
---

# E10-S5 — Conformance и границы

## Цель

Доказать, что эпик не расширил контракт и не завёл второй источник правды. Awareness и его лимит — из
контракта 1.1.0 (`maxAwarenessBytes: 16384`, `awarenessPersisted: false`, `AWARENESS` = 0x01,
`awarenessProtocol: y-protocols/awareness-v1`); `yjsSchema` исполняется на двухклиентном пути и на входящем
отказе; `realtimeFrames` не переписаны; awareness не появляется ни в SQLite, ни в логах, ни в разметке
присутствия; слои и Steiger держатся; тесты эпика не ходят в сеть и не поднимают рендерер.

Почему отдельная стори. S1–S4 добавляют поведение; S5 доказывает **отсутствие** того, чего быть не должно:
таблицы awareness, поля присутствия, второго литерала 16 384, второго транспорта, второго источника
«сколько клиентов», ослабленного Steiger. Такие утверждения проверяются сканом и текстом контракта — и
именно они чаще всего «дописываются по памяти», поэтому вынесены в отдельный проход.

Три правила, которые здесь появляются:

1. **Контракт читается, а не пересказывается.** Тест читает `contracts/releases/1.1.0/sync-core.json`
   (JSON) и `contracts/releases/1.1.0/asyncapi.yaml` (как текст, без YAML-парсера — так же, как
   `src/test/editor/schema.test.ts` и `src/test/contract/fixtures.test.ts`) и сверяет факты с клиентом.
   Копии контракта в тесте не появляется.
2. **Отсутствие — утверждение.** Нет таблицы/колонки/миграции awareness; нет `console.*`; нет `testID`
   присутствия; нет `shared/lib` в `pages`/`widgets`; нет второго литерала лимита. Каждое — отдельный скан.
3. **Conformance исполняется на путях эпика.** Пустой CHECKLIST-документ — база двух клиентов (S1), трасса
   дубликата `id` — отказ входящего (S4), `realtimeFrames` (ping/pong/пустой DV) — без изменений;
   неисполнимое названо.

## User story

Как владелец продукта, я хочу видеть, что «совместная правка» не принесла с собой ни нового хранилища, ни
UI присутствия, ни собственных копий контракта, — чтобы принимать эпик по проверяемым утверждениям, а не по
обещаниям.

## Acceptance Criteria

**AC1 — Факты контракта исполняются, а не пересказываются.**
**Given** `contracts/releases/1.1.0/sync-core.json`,
**When** он читается тестом,
**Then** `syncCore.awarenessProtocol === 'y-protocols/awareness-v1'`, `syncCore.yProtocols === '1.0.7'`,
`syncCore.yjs === '13.6.33'`, `maxEncodedDocumentBytes === 524288`, `maxEncodedUpdateBytes === 921600`, и клиент
не расходится с ними (`PROTOCOL_LIMITS`),
**And** **Given** `contracts/releases/1.1.0/asyncapi.yaml`, **Then** тест находит `"0x01": AWARENESS`,
`awarenessProtocol: y-protocols/awareness-v1`, `maxAwarenessBytes: 16384`, `awarenessPersisted: false` и
`maxInboundFrameBytes: 1048576`; отсутствие любой строки — падение теста,
**And** в клиенте `PROTOCOL_LIMITS.maxAwarenessBytes` — **единственный** литерал 16 384 (`src/protocol/limits.ts`),
второго литерала нет; стражи `src/protocol/__tests__/limits.test.ts` и
`src/protocol/__tests__/awareness.test.ts` не дублируются и остаются зелёными.

**AC2 — Awareness не персистится.**
**Given** весь клиент,
**Then** `LATEST_SCHEMA_VERSION = 7`, миграций и новых таблиц нет, `SESSION_SCOPED_TABLES` — те же восемь
таблиц (`notes`, `yjs_snapshot`, `yjs_updates`, `sync_state`, `outbox`, `access_revocations`, `schedules`,
`occurrences`),
**And** `Select-String` по `src/shared/lib/storage` (включая `migrations/`) не находит `awareness`,
**And** ни один SQL в `src` не содержит `awareness` (ни таблицы, ни колонки, ни индекса),
**And** **Given** прогон тестов эпика, **Then** число строк в таблицах не меняется от awareness-кадров:
проверка «до/после» на существующей SQLite (тизеры S2/S4 уже считают снимок таблиц).

**AC3 — Нет UI присутствия и второго пути в слоях.**
**Given** статический страж эпика `src/test/__tests__/epic10Boundaries.test.ts`,
**Then** он доказывает: в `src` нет `testID`, начинающихся с `note-presence-`, и нет слов `avatar`/`cursor`
в контексте присутствия (аватары, курсоры, список «кто здесь» не появились),
**And** `pages`/`widgets` не импортируют `shared/lib`; `getAwareness` встречается только в
`src/shared/lib/realtime` и `src/entities/note` (и в тестах), но не в `pages`/`widgets`/`features`,
**And** `heroui-native` и `StyleSheet.create` — только в `src/shared/ui`; hex — только в токенах; в
продовом коде эпика нет `console.*`,
**And** `steiger.config.ts` не ослаблен: `local/pages-no-shared-lib` остаётся ошибкой; точечное исключение
допустимо только с причиной и только если без него Steiger ложно срабатывает (в базовом варианте — не
нужно).

**AC4 — Фикстуры исполняются на путях эпика.**
**Given** `yjsSchema`, **Then** пустой CHECKLIST-документ — база обоих клиентов (S1), трасса дубликата `id`
исполняется на входящем пути (S4), `sync`/`noteLifecycle` не переписаны,
**And** **Given** `realtimeFrames`, **Then** ping/pong/пустой DV воспроизводятся как прежде
(`src/protocol/__tests__/contractFrames`/`frames`-тесты зелёные); awareness-векторов в контракте нет, и это
названо, а не заменено выдуманным golden-вектором,
**And** **Given** неисполнимое на клиенте, **Then** оно названо с причиной (например, серверная рассылка
awareness и серверная валидация `DOCUMENT_SCHEMA_INVALID` — не клиентские пути).

**AC5 — Тесты эпика: без сети, без рендерера, без новых транспортов.**
**Given** `src/test/setup.ts`,
**Then** `fetch` и `WebSocket` бросают в каждом тесте эпика; единственные транспорты —
`LoopbackTransport` (S1/S6) и `FakeWebSocket`/`FakeSyncServer` (S2/S4); второго транспорта нет,
**And** рендерера нет: разметка проверяется словарями `testID` и сканами, а не `react-test-renderer`/
`@testing-library/react-native` (их нет в `package.json`),
**And** `package.json` и lock-файл — без diff; новых зависимостей нет (ни awareness-библиотек, ни
presence-китов, ни state-менеджеров).

**AC6 — Границы и гейты.**
**Given** изменения эпика,
**Then** `git diff --stat`/`git status --porcelain` по `contracts`, спине,
`src/shared/api/transport.ts`, `src/protocol/`, `package.json`, `editor-web/`, `scripts/` — пусты,
**And** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** в отчётах и evidence — только id, коды, счётчики, размеры и время: ни состояния awareness, ни текста
пунктов, ни payload, ни base64 (AD-39),
**And** схема v7 и восемь таблиц подтверждены положительной проверкой (`migrations.test.ts`,
`testInfrastructure.test.ts` зелёные), а не отсутствием падений.

## Файлы/пути

- `src/test/__tests__/epic10Boundaries.test.ts` — **новый**. Статический страж эпика: отсутствие UI
  присутствия, awareness в `storage`/`migrations`, `console.*` в проде, `shared/lib` в `pages`/`widgets`,
  `heroui-native`/`StyleSheet.create`/hex вне `shared/ui`; один путь перестановки; `checklistPeers` только в
  `entities`; `testID` коллизии объявлен словарём.
- `src/test/contract/awarenessFixtures.test.ts` — **новый**. Чтение `sync-core.json` (JSON) и
  `asyncapi.yaml` (текст, без YAML-парсера) и сверка фактов AC1: `AWARENESS` 0x01, `awarenessProtocol`,
  `maxAwarenessBytes`, `awarenessPersisted: false`, лимиты кадра/апдейта/документа. Копии контракта в тесте
  нет — только проверка существующего файла.
- `src/test/contract/yjsSchemaFixtures.test.ts` — **правится только ссылкой на двухклиентный путь**: трасса
  дубликата уже исполняется; добавляется утверждение, что тот же отказ приходит на входящем пути (S4).
- `src/protocol/__tests__/{limits,awareness}.test.ts` — **не дублируются**: остаются единственными стражами
  литерала 16 384 и round-trip awareness.
- `steiger.config.ts` — **без ослаблений** (в базовом варианте не меняется; при необходимости — точечное
  исключение с причиной в отчёте стори).

**Где именно сегодняшнее поведение отсутствует (проверено по коду):**

- `src/test/contract/` — шесть файлов (`fixtures`, `pullFixtures`, `recurrenceFixtures`, `syncFixtures`,
  `workspaceLifecycleFixtures`, `yjsSchemaFixtures`); контрактного теста на awareness и его лимит нет.
- `src/test/editor/schema.test.ts:40` — пример чтения `contracts/releases/1.1.0/asyncapi.yaml` как текста;
  теста, который читает `sync-core.json` рядом, нет.
- `src/test/__tests__/` — стражи эпиков E6–E9 (`epic6Boundaries`…`epic9Boundaries`); стража E10 нет.
- `src/protocol/__tests__/limits.test.ts` — единственный страж десятичного литерала лимитов; нового
  литерала awareness быть не должно, но проверки «awareness не попал в storage» нет ни в одном тесте.
- `src/shared/lib/storage/migrations/` — девять файлов (`0001…0007` + `index.ts` + `migrate.ts`); теста,
  который сканирует их на `awareness`, нет.

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/test/__tests__
npx vitest run src/test/contract
npx vitest run src/protocol
npx vitest run
npm run ci
```

Контракт и лимиты (AC1):

```text
npx vitest run src/test/contract/awarenessFixtures.test.ts --reporter=verbose
Select-String -Path contracts\releases\1.1.0\asyncapi.yaml -Pattern "AWARENESS|maxAwarenessBytes|awarenessPersisted|awarenessProtocol"
Select-String -Path contracts\releases\1.1.0\sync-core.json -Pattern "awarenessProtocol|maxEncodedDocumentBytes"
Get-ChildItem -Recurse src -Include *.ts,*.tsx | Select-String -Pattern "16384|16_384"
```

Последняя — только `src/protocol/limits.ts` и существующие стражи лимитов.

Отсутствие персиста и присутствия (AC2, AC3):

```text
Get-ChildItem -Recurse src\shared\lib\storage -Include *.ts | Select-String -Pattern "awareness"
Get-ChildItem -Recurse src -Include *.ts | Select-String -Pattern "INSERT INTO .*awareness|CREATE TABLE .*awareness"
Get-ChildItem -Recurse src -Include *.ts,*.tsx | Select-String -Pattern "note-presence-|presence-avatar|presence-cursor"
Get-ChildItem -Recurse src\pages,src\widgets -Include *.ts,*.tsx | Select-String -Pattern "@/shared/lib|shared/lib/"
```

Первые три — пустые; последняя — пустая (слои держатся).

Границы, зависимости и гейты (AC5, AC6):

```text
git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json editor-web scripts
git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json editor-web scripts
git diff --stat -- package.json pnpm-lock.yaml package-lock.json yarn.lock
Select-String -Path steiger.config.ts -Pattern "pages-no-shared-lib|insignificant-slice" -Context 0,2
```

Две первые и третья — пустые; четвёртая показывает, что `local/pages-no-shared-lib` присутствует и не
отключён.

## Вне объёма

Сквозной двухклиентный сценарий, `[E10]` и отчёт (S6). Правки контракта, спины, `transport.ts`,
`src/protocol/`, `package.json`, `editor-web/`, `scripts/`, миграции и таблицы. Awareness-UI, вариант B, Q2,
серверная валидация и рассылка awareness, новые зависимости и рендерер.

Долги, которые эта стори **не** закрывает и не прячет: серверная половина conformance (рассылка awareness,
серверный `DOCUMENT_SCHEMA_INVALID`) — вне клиента; вариант B, Q2, awareness-UI, создание
`CHECKLIST`-заметки из UI, долги E4, Q16-хвост, поиск/вложения/E2EE/web, приёмка на устройстве, Node 22.23.4
против 24.x спины.

## Ссылки на AD

- **AD-38** — типизированные коды и `Unsupported`: conformance проверяет коды, а не тексты.
- **AD-39** — наблюдаемость без контента: evidence и логи без состояния awareness.
- **AD-42** — кодек — чистый TS-модуль; контрактные факты читаются из пинового релиза, второй копии нет.
- **AD-44** — conformance — часть DoD: фикстуры исполняются, неисполнимое названо.
- **AD-50** — слои и публичные API: присутствие не просачивается в `pages`/`widgets`.
- **AD-52**/**AD-53** — UI только через `shared/ui`, hex только в токенах.

## Задачи (чеклист)

- [x] `awarenessFixtures.test.ts`: чтение `sync-core.json` и `asyncapi.yaml`; сверка 0x01, лимитов,
  `awarenessPersisted: false`, `awarenessProtocol`.
- [x] `epic10Boundaries.test.ts`: отсутствие UI присутствия, awareness в storage/migrations, `console.*`,
  `shared/lib` в `pages`/`widgets`, hex/`StyleSheet.create`/`heroui-native` вне `shared/ui`.
- [x] Проверка «один путь перестановки» и «`checklistPeers` только в `entities`» (дублирует S3 на уровне
  эпика, но без второго источника).
- [x] `yjsSchemaFixtures.test.ts`: трасса дубликата на входящем пути (ссылка на S4).
- [x] `realtimeFrames`/`sync`/`noteLifecycle`: без изменений, тесты зелёные; неисполнимое названо.
- [x] Проверка «тесты без сети» и «нет новых зависимостей» (`package.json`, lock — без diff).
- [x] Steiger без ослаблений; `local/pages-no-shared-lib` присутствует.
- [x] Гейты 0; границы без diff; evidence без контента. Коммит `feat(E10-S5): …` делает разработчик стори.

## Отчёт по сборке

Сделано: эпик доказан **отсутствием** того, чего быть не должно, и чтением контракта вместо его пересказа.
`awarenessFixtures.test.ts` (11 тестов) читает `sync-core.json` как JSON и `asyncapi.yaml` как текст — YAML-парсера
нет, как и в `src/test/editor/schema.test.ts` и `src/test/contract/fixtures.test.ts` — и сверяет факты с клиентом:
`AWARENESS` = `0x01` в контракте и в `FRAME_TYPE`, `awarenessProtocol`/`syncProtocol`, `maxAwarenessBytes`,
`maxInboundFrameBytes`, `maxEncoded{Update,Document}Bytes` против `PROTOCOL_LIMITS`, `yjs`/`y-protocols` против
`package.json`, `awarenessPersisted: false` вместе с формулировкой «is never persisted». Числа лимитов в тесте
литералами не записаны — они парсятся из файла (это утверждается отдельно по исходнику теста).

`epic10Boundaries.test.ts` (27 тестов) доказывает отсутствия сканом и поведением: `awareness` нет ни в
`src/shared/lib/storage` (включая миграции), ни в SQL; в продовом `src` слово встречается ровно в девяти файлах
(протокол, realtime, сессия) — allowlist закрыт, десятый файл обязан появиться в диффе; настоящий движок с
awareness-кадром и продлением присутствия не меняет счётчики всех восьми таблиц и не создаёт в `sqlite_master`
ни таблицы, ни колонки, ни индекса awareness; схеме v7 и восьми `SESSION_SCOPED_TABLES` есть положительное
подтверждение. UI присутствия нет: ни `note-presence-*`, ни аватаров, ни «кто здесь», `cursor` — только курсор
пагинации; набор маршрутов `app/` не расширился. Слои: `pages`/`widgets` без импортов `shared/lib`,
`getAwareness` не поднимается выше `entities` (два файла), `checklistPeers` — поле снимка в `entities` и один
пропс на странице, `resolveReorderPolicy` объявлена один раз, `REORDER_BLOCKED_PEER` — только политика и дверь.
Кит, `StyleSheet.create` и hex — только `shared/ui`. Steiger не ослаблен: `local/pages-no-shared-lib` остаётся
`'error'`, `fsd/insignificant-slice` выключается только списком `files`. Сеть в тестах проверена вызовом, а не
чтением setup; рендерера и presence-зависимостей в манифесте нет; в продукте сеть и сокет создаются ровно в двух
файлах, тесты эпика второго транспорта не заводят.

`yjsSchemaFixtures.test.ts` (+2 теста, чистое дополнение) связывает conformance с путями эпика:
`checklistBase()`/`ChecklistLoopbackClient` S1 стартуют с **контрактных** байтов пустого CHECKLIST (state vector
равен фикстурному), а дубликат `id`, рождённый двумя настоящими клиентами, отвергается `receiveRemoteUpdate` тем
же кодом `CHECKLIST_DUPLICATE_ITEM_ID`: ноль строк `yjs_updates`, байты документа прежние, `titleWriter.schedule`
не зван. Conformance-таблица в страже эпика называет четыре исполненные строки и три неисполнимые с причиной
(awareness-вектор в контракте, серверная рассылка awareness, серверный `DOCUMENT_SCHEMA_INVALID`).

**Что изменено по файлам.** Новые: `src/test/contract/awarenessFixtures.test.ts` (11 тестов),
`src/test/__tests__/epic10Boundaries.test.ts` (27 тестов). Дополнен: `src/test/contract/yjsSchemaFixtures.test.ts`
(+2 теста, существующие ожидания не тронуты). Документы: спека
`spec-e10-s5-conformance-and-boundaries.md`, evidence `evidence/E10-S5-gates.txt`, файл стори. Продуктовых файлов
не изменено ни одного: код и спека — 4 файла, 1199 добавленных строк, 0 удалённых; удаления в коммите есть только
в файле стори (заменённые строки чеклиста и раздела отчёта).

**Переписанные старые ожидания (все, с причиной).** Ни одного. Дифф не удаляет и не меняет ни одной строки
E1–E9: `realtimeFrames`, `sync`, `noteLifecycle`, `yjsSchema`-транскрипция, стражи `src/protocol/` — те же;
`src/protocol/__tests__/{limits,awareness}.test.ts` не дублированы и остаются единственными стражами литерала
16 384 и round-trip awareness (9 файлов / 95 тестов зелёные).

**Гейты (2026-11-17, все exit 0).** `npx tsc --noEmit` — 0. `npx oxlint` — 0 предупреждений, 0 ошибок (589
файлов). `npx steiger ./src` — «No problems found!». `npx vitest run` и `npm run ci` — 236 файлов / 3278 тестов
(baseline E10-S4: 234 / 3238; +2 файла, +40 тестов). Точечные: `src/test/__tests__` 22/304, `src/test/contract`
7/64, `src/protocol` 9/95. Границы (`contracts`, спина, `transport.ts`, `src/protocol`, `package.json`,
`editor-web`, `scripts`, lock-файлы) — без diff; `git status --porcelain` по ним пуст; `tail/outgoing.ts` и
`sync/` не тронуты; схема v7, миграций нет, восемь таблиц. Evidence — `evidence/E10-S5-gates.txt`.

**Отклонения.**

1. Стори говорит «тизеры S2/S4 уже считают снимок таблиц». Проверено по коду: такого снимка в репозитории нет —
   `noteSession.test.ts` работает на фейковом порту, realtime-тесты базу не открывают. Проверка «до/после»
   реализована в этой стори на настоящей SQLite: засеянная заметка + настоящий движок с awareness-кадром и
   продлением присутствия.
2. `Select-String`-стражи стори («первые три — пустые, последняя — пустая») буквально дают совпадения: строки
   `note-presence-*` и `shared/lib` встречаются в комментариях, которые **объясняют** границу, и в тестах,
   которые её охраняют. Страж эпика меряет код без комментариев и без тестовых файлов — там ноль.
3. «В продовом коде эпика нет `console.*`» уточнено: в `src` есть четыре легальных `console.info` диагностики
   E1–E9 (`ticketDiagnostics`, `noteViewDiagnostics`, `useNoteContentPrefetch`). Проверяется обещанное: ни один
   файл со словом `awareness` не логирует, и сигнальный/контентный путь эпика (`realtime`, `content/checklist`,
   `content/tail`, `noteSession`, `checklistMutations`) не содержит `console.*` вообще.
4. Проверка «awareness-векторов в контракте нет» сужена до строк, где встречается `awareness`: hex-скан по всему
   `asyncapi.yaml` падал бы на любом легальном байте в контракте и запрещал бы правку, к awareness не относящуюся.
5. «Единственный литерал 16 384» не переписан в новом тесте: это страж `src/protocol/__tests__/limits.test.ts`
   (сканирует продовый код), и дублировать его запрещено AC1. Новый тест утверждает, что страж на месте и что сам
   он литералов лимита не содержит.

**Ответы на прямые вопросы.**

(а) Может ли документ с дубликатом `id` появиться через наш путь и что тогда происходит? — Через наш путь
документ с дубликатом не появляется: источник — чужие байты, слияние двух перестановок одного пункта (S1).
Входящий апдейт, после которого два живых пункта имеют один `id`, отвергается целиком **до** `appendUpdate` и
**до** `Y.applyUpdate`: `{applied:false, rejected:true, reason:'DOCUMENT_SCHEMA_INVALID',
code:'CHECKLIST_DUPLICATE_ITEM_ID'}`, ноль строк `yjs_updates`, ноль карантинных строк, байты документа и
`yjs_snapshot` прежние, `titleWriter.schedule` не зван, документ не «чинится» (AD-43). На экране — read-only с
причиной из словаря; локальные правки при этом отвергаются тем же кодом и не создают второй путь. Новый тест S5
доказывает это на дубликате, **рождённом двумя настоящими клиентами** S1, а не на собранном вручную апдейте.

(б) Пишется ли awareness куда-либо в базу и логируется ли контент? — Нет. Ни таблицы, ни колонки, ни миграции,
ни SQL со словом `awareness`; счётчики всех восьми таблиц до и после awareness-кадра и продления присутствия
равны, `sqlite_master` не содержит ни таблицы, ни колонки, ни индекса awareness. Логирование: ни один файл со
словом `awareness` не зовёт `console.*`, сигнальный и контентный путь эпика — без `console.*`; в evidence и в
этом отчёте только id, коды, счётчики, размеры и время (AD-39).

(в) Не появился ли UI присутствия? — Нет. Ни `testID` вида `note-presence-*`, ни аватаров, ни курсоров
соавтора, ни списка «кто здесь», ни нового экрана или маршрута: набор маршрутов `app/` тот же, что до эпика.
Единственное, что эпик добавил в разметку, — существующая полоса причины с `testID`
`note-view-checklist-collision` из словаря страницы.

(г) Не изменились ли порядок сессии, число push/pull и `tail/outgoing.ts`? — Нет. `sync/` и `tail/outgoing.ts`
без diff, порядок AD-30 (`pull → push → pull → tickets → yjs-exchange → compaction`) не переставлялся, один
push/один pull, компакция по DV и durable-before-send прежние; `src/protocol/`, `transport.ts`, `contracts/`,
спина и `package.json` — без diff.

