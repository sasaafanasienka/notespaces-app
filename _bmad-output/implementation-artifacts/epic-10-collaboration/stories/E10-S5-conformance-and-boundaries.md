---
story: E10-S5
epic: E10
title: "Conformance и границы"
status: ready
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

- [ ] `awarenessFixtures.test.ts`: чтение `sync-core.json` и `asyncapi.yaml`; сверка 0x01, лимитов,
  `awarenessPersisted: false`, `awarenessProtocol`.
- [ ] `epic10Boundaries.test.ts`: отсутствие UI присутствия, awareness в storage/migrations, `console.*`,
  `shared/lib` в `pages`/`widgets`, hex/`StyleSheet.create`/`heroui-native` вне `shared/ui`.
- [ ] Проверка «один путь перестановки» и «`checklistPeers` только в `entities`» (дублирует S3 на уровне
  эпика, но без второго источника).
- [ ] `yjsSchemaFixtures.test.ts`: трасса дубликата на входящем пути (ссылка на S4).
- [ ] `realtimeFrames`/`sync`/`noteLifecycle`: без изменений, тесты зелёные; неисполнимое названо.
- [ ] Проверка «тесты без сети» и «нет новых зависимостей» (`package.json`, lock — без diff).
- [ ] Steiger без ослаблений; `local/pages-no-shared-lib` присутствует.
- [ ] Гейты 0; границы без diff; evidence без контента. Коммит `feat(E10-S5): …` делает разработчик стори.

## Отчёт по сборке
