---
story: E2-S1
epic: 2
title: "Фундамент — контракт 1.1.0, конфиг, shared/api, миграция v2 yjs_snapshot, BLOB и тестовая инфраструктура"
status: done
baseline_commit: 8659389
depends_on: []
ad: [AD-15, AD-25, AD-38, AD-45, AD-50, AD-51, AD-54, AD-55]
requirements: [R14, NFR1, NFR2, NFR3, NFR4, NFR7]
---

# E2-S1 — Фундамент: контракт, конфиг, `shared/api`, миграция v2, BLOB, тестовая инфраструктура

## Цель

Дать остальным стори эпика то, без чего они не собираются: импорт закреплённых типов 1.1.0 из одного модуля, build-time конфиг лимитов, типизированный HTTP-клиент (`fetch`-транспорт, `Problem` → типизированная ошибка, retry GET по сети/429/503 с jitter, `Authorization: Bearer`, отмена через `AbortSignal`, `304` без тела), миграцию v2 с таблицей `yjs_snapshot` (полный набор колонок AD-55), поддержку BLOB в драйвере и тестовую инфраструктуру, в которой нет сети и нет рендера.

## User story

Как разработчик NoteSpaces, я хочу один типизированный сетевой клиент, одну схему контента и одну тестовую обвязку, чтобы каждая следующая стори писала логику, а не заново решала, как читать `application/problem+json`, куда класть Yjs-байты и как проверить это без сети.

## Acceptance Criteria

**AC1**
**Given** закреплённый релиз контракта 1.1.0 (`contracts/releases/1.1.0`, пин `8659389`),
**When** смотрю, откуда клиент берёт типы,
**Then** единственный модуль, ссылающийся на `contracts/generated/openapi.d.ts`, — `src/shared/api/contract.ts`; он реэкспортирует `components`, `operations`, `paths` и ничего не переписывает,
**And** `contractPin.test.ts` остаётся зелёным (пин и байтовая идентичность типов не тронуты), а локальные надстройки (например, `NoteContentResponse`) описаны в `shared/api` **поверх** `components['schemas']['NoteContent']`, а не копией полей.

**AC2**
**Given** PRD §3 и AD-54/AD-55,
**When** смотрю `src/shared/config`,
**Then** там есть модуль `content.ts` с константами: `CONTENT_BUDGET_BYTES = 64 * 1024 * 1024`, `CONTENT_BUDGET_MAX_WITHOUT_MEASUREMENT_BYTES = 128 * 1024 * 1024`, `CONTENT_SESSION_BUDGET_BYTES = 12 * 1024 * 1024`, `CONTENT_MAX_NOTE_BYTES = 512 * 1024`, `CONTENT_MAX_BASE64_CHARS = 699052`, `CONTENT_MAX_CONCURRENT = 2`, `CONTENT_MAX_CONCURRENT_HARD_CAP = 4`, `CONTENT_MAX_REQUESTS_PER_SECOND = 10`, `CONTENT_PREFETCH_AHEAD_SCREENS = 2`, `TITLE_DEBOUNCE_MS = 300`, `REFRESH_RETRY_WINDOW_MS = 30000`, `HTTP_MAX_ATTEMPTS = 3`, `HTTP_BASE_DELAY_MS`,
**And** они доступны через `@/shared/config` (реэкспорт), а тест-скан доказывает, что этих чисел нет в коде потребителей (тесты могут передавать свои значения параметром).

**AC3**
**Given** `shared/api`,
**When** вызываю любой метод клиента,
**Then** запрос уходит через инъектируемый `fetch`-транспорт с таймаутом и `AbortSignal`, с заголовком `Authorization: Bearer <access>` при наличии токена,
**And** транспорт возвращает `{ status, headers, text }`, поэтому `304` отличим от `200` без разбора тела, а токен и тело запроса не попадают в `console` (проверяется тестом на перехват логов).

**AC4**
**Given** ответ `application/problem+json`,
**When** клиент его разбирает,
**Then** ошибка типизирована как `{ kind: 'problem', code, status, traceId, retryAfterMs?, detail? }`, где `code` — значение enum контракта, а неизвестный `code` становится `UNSUPPORTED` (AD-38), не маппингом,
**And** `404`/`409` помечены `retryable: false`, `429`/`503`/сетевой отказ — `retryable: true`; на каждый `Problem.code` из сгенерированного enum есть тест, плюс тест на «неизвестный код».

**AC5**
**Given** GET-запрос,
**When** приходит сетевой отказ, `429` или `503`,
**Then** клиент повторяет запрос не более `HTTP_MAX_ATTEMPTS` раз с экспоненциальной задержкой и full jitter, учитывая `Retry-After` (секунды → миллисекунды),
**And** POST не повторяется автоматически ни при каких условиях; `AbortSignal` прерывает и запрос, и серию повторов; задержки и число попыток проверяются тестом с подставленными часами и генератором случайности (никаких реальных таймеров в тестах).

**AC6**
**Given** истёкший access token,
**When** сервер отвечает `401`,
**Then** клиент вызывает инжектированный `onUnauthorized()` ровно один раз за запрос, ждёт его завершения и повторяет запрос один раз с новым токеном,
**And** повторный `401` отдаётся как терминальная ошибка сессии (без третьей попытки), а токен никогда не попадает в query string.

**AC7**
**Given** `GET /notes/{noteId}/content`,
**When** сервер отвечает `304`,
**Then** клиент возвращает `{ kind: 'notModified', etag }` без тела и без разбора JSON; на `200` — `{ kind: 'content', etag, body: NoteContent }`,
**And** отсутствие `ETag` на `200` — типизированная ошибка (`INVALID_REQUEST`-класс), а не «пустой etag»; тесты используют тела из фикстур.

**AC8**
**Given** база версии 1 с данными Epic 1 (1000 заметок, `sync_state`),
**When** применяются миграции,
**Then** создаётся таблица
`yjs_snapshot(note_id TEXT NOT NULL, generation INTEGER NOT NULL, state BLOB NOT NULL, applied_seq INTEGER NOT NULL DEFAULT 0, etag TEXT NULL, last_used_at INTEGER NOT NULL, PRIMARY KEY (note_id, generation))`
с индексом по `last_used_at`, `PRAGMA user_version` становится 2, `LATEST_SCHEMA_VERSION === 2`,
**And** строки `notes`/`sync_state` не теряются, повторный запуск миграций — no-op, а таблица `yjs_updates` не создаётся.

**AC9**
**Given** драйвер хранилища (`db/driver.ts`),
**When** пишу и читаю `Uint8Array`,
**Then** `SqlValue` включает `Uint8Array`, обе реализации (`expoDriver` на `expo-sqlite`, `nodeDriver` на `node:sqlite`) связывают и возвращают BLOB без искажений — проверка на 1 байте, на байтах `0x00` и на 512 KiB,
**And** `length(state)` в SQL возвращает число байт, а `state` не хранится в base64 ни в одной таблице (grep + тест).

**AC10**
**Given** тестовая инфраструктура,
**When** запускаю `npx vitest run`,
**Then** доступны: `FakeTransport` (сценарии ответов по очереди, запись всех запросов, поддержка `AbortSignal`), `openTestDatabase()` (nodeDriver + `openDatabase` + `close`, временный файл или `:memory:`) и setup-файл, где `globalThis.fetch` бросает при вызове,
**And** ни один тест не открывает соединений; тесты, которым нужен HTTP, используют только `FakeTransport`; `vitest.config.ts` подключает setup через `setupFiles`.

**AC11**
**Given** пиновые фикстуры клиента `contracts/fixtures.yaml` (sha256 `521dfc3d116940edec5d9823f833039f2e4f20b35f22000ec959cdfb1ca3ff0a`, запись о пине — в `contracts/README.md`, проверка — в `contractPin.test.ts`, здесь не дублируется),
**When** запускаю тесты контракта,
**Then** секции `noteContentBootstrap` (пустые документы, ETag-векторы, `conditional`, `denialMatrix`, `limits`), `refresh.traces` и `yjsSchema` транскрибированы в `contractFixtures.ts`,
**And** отдельный тест читает пиновый файл и **построчно** сверяет с транскрипцией нужные значения (base64 `update`/`stateVector` обоих пустых документов, четыре ETag-вектора, `limits`, трассы `refresh`, строки `conditional`/`denialMatrix`) — без YAML-библиотеки, которой в стеке нет; расхождение валит `npm run ci`,
**And** каждый ETag-вектор дополнительно пересчитан независимо: `sha256(domain || 0x00 || noteId || 0x00 || decimal(generation) || 0x00 || stateVectorBytes)` → base64url без паддинга → `"ncb1.<43 символа>"` (ровно 50 символов), и результат совпал и с транскрипцией, и с файлом,
**And** генераторный fingerprint из шапки `contracts/generated/openapi.d.ts` (`fixtures.yaml=…`) как источник истины **не используется**: он не воспроизводится ни на рабочей копии backend-а, ни на байтах коммита, поэтому пин держится на sha256 клиентской копии.

**AC12**
**Given** гейты,
**When** запускаю `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci`,
**Then** все завершаются с кодом 0, а `npx steiger` без аргумента по-прежнему падает (`ERR_TTY_INIT_FAILED`) — гейт остаётся `steiger ./src`.

## Файлы/пути

- `src/shared/api/contract.ts` — единственная точка импорта сгенерированных типов
- `src/shared/api/transport.ts`, `.../client.ts`, `.../errors.ts`, `.../retry.ts`, `.../endpoints.ts`, `.../types.ts`, `.../index.ts`
- `src/shared/config/content.ts`, `src/shared/config/index.ts`
- `src/shared/lib/storage/db/driver.ts` (`SqlValue` + `Uint8Array`), `.../db/expoDriver.ts`, `.../db/nodeDriver.ts`
- `src/shared/lib/storage/migrations/0002_yjs_snapshot.ts`, `.../migrations/index.ts`
- `src/shared/lib/storage/migrations/__tests__/migrations.test.ts` (кейс v1→v2), `src/shared/lib/storage/db/__tests__/blob.test.ts`
- `src/shared/api/__tests__/fakeTransport.ts`, `.../client.test.ts`, `.../errors.test.ts`, `.../retry.test.ts`, `.../contractFixtures.ts`, `.../contractFixtures.test.ts` (построчная сверка с `contracts/fixtures.yaml` + пересчёт ETag-векторов)
- `src/test/setup.ts`, `vitest.config.ts`

## Проверка

```
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run
npm run ci
```

Grep-AC (эквиваленты `rg`, в этой среде `rg` может отсутствовать):

```powershell
Select-String -Path (Get-ChildItem src -Recurse -Include *.ts,*.tsx).FullName -Pattern 'generated/openapi'   # только src/shared/api/contract.ts (+ тесты)
Select-String -Path (Get-ChildItem src -Recurse -Include *.ts).FullName -Pattern 'yjs_updates'               # пусто
Select-String -Path (Get-ChildItem src -Recurse -Include *.ts).FullName -Pattern '67108864|699052'           # только src/shared/config/content.ts
```

Тесты по частям (для отладки):

```
npx vitest run src/shared/api
npx vitest run src/shared/lib/storage
```

## Вне объёма

Сессия и `expo-secure-store`, любые экраны и маршруты, реальные сетевые вызовы и работа со staging (кроме чтения контракта), prefetch и окно, бюджет и вытеснение, `yjs`/`lib0` как зависимости (появятся в E2-S4), `yjs_updates`, outbox, `sync/*`, TanStack Query (AD-51), Sentry, YAML-парсер фикстур, тест-рендерер.

## Ссылки на AD

- AD-15 — контракт пинится иммутабельным релизом; типы генерируются, а не переписываются.
- AD-25 — одно хранилище, одна транзакция; миграции только вперёд; новая таблица — новой миграцией.
- AD-38 — ошибки типизированы по `code`, неизвестный `code` → `Unsupported`, неизвестные поля → `raw_json`.
- AD-45 — среда и `apiOrigin` фиксируются на сборке, рантайм-переключателя нет.
- AD-50 — движки в `shared/lib`, публичные API срезов, никаких «запасных» структур.
- AD-51 — никакого клиентского кэша HTTP; клиент — транспорт, не кэш.
- AD-54 — `GET /notes/{id}/content` с ETag/`304` — транспорт prefetch; `304` не имеет тела.
- AD-55 — `yjs_snapshot` несёт `etag` и `last_used_at`; учёт объёма — по байтам `state`.

## Задачи (чеклист)

- [x] `shared/api/contract.ts` с реэкспортом `components`/`operations`/`paths`; grep подтверждает единственность импорта.
- [x] `shared/config/content.ts` со всеми лимитами + реэкспорт + тест-скан на отсутствие дублей чисел.
- [x] Транспорт: `fetch`-обёртка с таймаутом/`AbortSignal`, `{status, headers, text}`, тест на отмену.
- [x] `errors.ts`: `Problem` → типизированная ошибка, `UNSUPPORTED` для неизвестного кода, `retryable`-флаги.
- [x] `retry.ts`: backoff + full jitter + `Retry-After`, только GET, ≤ `HTTP_MAX_ATTEMPTS`.
- [x] `client.ts`: `Bearer`, single `onUnauthorized()` + один повтор, `getNoteContent` с `304`.
- [x] Миграция `0002_yjs_snapshot.ts` + регистрация в `MIGRATIONS`; тест v1→v2 без потери данных.
- [x] `SqlValue` + `Uint8Array` в обоих драйверах; тест round-trip (1 байт, `0x00`, 512 KiB) + `length(state)`.
- [x] `FakeTransport`, `openTestDatabase()`, `src/test/setup.ts` с запретом сети, `setupFiles` в `vitest.config.ts`.
- [x] `contractFixtures.ts` + тест: построчная сверка нужных секций с пиновым `contracts/fixtures.yaml` и независимый пересчёт четырёх ETag-векторов; sha256 файла берётся из `contractPin.test.ts`, а не проверяется второй раз.
- [x] Отчёт по стори: что сделано, чем проверено, отклонения, вопросы; коммит `feat(E2-S1): …`.

## Отчёт по сборке (2026-11-11)

Baseline: `8659389` — значение из front matter сохранено как есть. HEAD на старте сборки:
`c251e12` (`docs(epic-2): slice epic into 8 stories with dependencies and acceptance`); стори
собрана поверх него. Дерево на старте было чистым, `.env.local` не читался и в коммит не входит;
`contracts/generated/openapi.d.ts` и `contractPin.test.ts` не изменялись.

### Задачи

- [x] AC1 — единственная точка импорта сгенерированных типов — `src/shared/api/contract.ts`:
  `export type { components, operations, paths }` из `contracts/generated/openapi`, ничего не
  переписано. Локальные надстройки — `src/shared/api/types.ts`: `NoteContentBody` — это ровно
  `components['schemas']['NoteContent']`, `ProblemDocument` — ровно `components['schemas']['Problem']`,
  а `NoteContentResponse` — union «`304` без тела / `200` с телом» **поверх** схемы, без копии полей.
  Grep: `generated/openapi` встречается только в `contract.ts` (+ `contractPin.test.ts`, тест, ему
  разрешено). `contractPin.test.ts` зелёный без правок (9 тестов).
- [x] AC2 — `src/shared/config/content.ts`: все 13 констант из AC (`CONTENT_BUDGET_BYTES = 64 * 1024 * 1024`,
  `CONTENT_BUDGET_MAX_WITHOUT_MEASUREMENT_BYTES = 128 * 1024 * 1024`,
  `CONTENT_SESSION_BUDGET_BYTES = 12 * 1024 * 1024`, `CONTENT_MAX_NOTE_BYTES = 512 * 1024`,
  `CONTENT_MAX_BASE64_CHARS = 699052`, `CONTENT_MAX_CONCURRENT = 2`,
  `CONTENT_MAX_CONCURRENT_HARD_CAP = 4`, `CONTENT_MAX_REQUESTS_PER_SECOND = 10`,
  `CONTENT_PREFETCH_AHEAD_SCREENS = 2`, `TITLE_DEBOUNCE_MS = 300`,
  `REFRESH_RETRY_WINDOW_MS = 30000`, `HTTP_MAX_ATTEMPTS = 3`, `HTTP_BASE_DELAY_MS = 500`);
  реэкспорт из `@/shared/config` проверен тестом; тест-скан
  (`src/shared/config/__tests__/content.test.ts`) доказывает, что арифметических и десятичных форм
  этих чисел в production-модулях больше нет (тесты и сам конфиг исключены — AC2 разрешает тестам
  передавать свои значения параметром). Тест также выводит `CONTENT_MAX_BASE64_CHARS` из
  `CONTENT_MAX_NOTE_BYTES` (`ceil(bytes / 3) * 4`), чтобы 699052 не был «магическим».
- [x] AC3 — `src/shared/api/transport.ts`: `createFetchTransport({ fetch, timeoutMs })` —
  инъектируемый `fetch`, свой таймаут (`DEFAULT_HTTP_TIMEOUT_MS = 15000`), композиция внешнего
  `AbortSignal` с внутренним контроллером, результат `{ status, headers, text }` с ключами в нижнем
  регистре. `304` читается без тела: тест подставляет `text()`, который бросает, и доказывает, что
  он не вызывался. `Authorization: Bearer <token>` ставит клиент (`client.ts`,
  `buildHeaders`), заголовок отсутствует без токена. Токен и тело не попадают в `console`:
  два теста на перехват (`console.log/info/warn/error/debug`) — на транспорте (тело запроса +
  `Authorization`) и на клиенте (токен, ретрай, ошибка).
- [x] AC4 — `src/shared/api/errors.ts`: `ApiError` с `kind: 'problem'`, `code`, `status`, `traceId`,
  `retryAfterMs?`, `detail?` (+ `retryable`, `raw` для неизвестных полей, AD-38). `PROBLEM_CODES` —
  все 21 значения enum контракта, тип элемента `ProblemCode`, поэтому пропуск/лишний код не
  компилируется; тест дополнительно доказывает покрытие union через `Exclude<…, typeof PROBLEM_CODES[number]>`.
  На каждый код — параметризованный тест, плюс тест «неизвестный код → `UNSUPPORTED`» (и «тело не
  JSON → `UNSUPPORTED`»), `404`/`409` → `retryable: false`, `429`/`503` → `true`, сетевой отказ →
  `kind: 'network'`, `retryable: true`, `Retry-After` читается из заголовка.
- [x] AC5 — `src/shared/api/retry.ts`: `shouldRetry` (только GET), `isRetryableStatus` (429/503),
  `fullJitterDelayMs` (`random() * base * 2^(attempt-1)`), `nextDelayMs` (`Retry-After` важнее
  расчёта, отрицательное значение → 0); лимит попыток — `HTTP_MAX_ATTEMPTS` из конфига. Задержки и
  число попыток проверяются на подставленных `sleep` (записывает запрошенные мс) и `random`
  (`() => 0.5`) — реальных таймеров в тестах ретраев нет. `AbortSignal` прерывает и запрос
  (`kind: 'aborted'`, без повтора), и серию повторов (отмена во время паузы → `ApiError` `aborted`,
  один запрос). POST не повторяется ни при каких условиях — тест политики; POST-пути у клиента в
  этой стори нет (см. «Решения», п. 3).
- [x] AC6 — `src/shared/api/client.ts`: токен читается перед каждой попыткой, `401` вызывает
  `onUnauthorized()` ровно один раз на запрос, ждёт его и повторяет запрос один раз уже с новым
  токеном (тест: первый запрос с `access-1`, второй с `access-2`, `onUnauthorized` вызван один раз);
  повторный `401` — терминальная ошибка (`code` из `Problem`, `retryable: false`) без третьей
  попытки; токен никогда не попадает в query string (URL сравнивается целиком, `?` отсутствует).
- [x] AC7 — `getNoteContent` возвращает `{ kind: 'notModified', etag }` на `304` (без разбора тела:
  тест подставляет не-JSON тело) и `{ kind: 'content', etag, body }` на `200`. Отсутствие `ETag` —
  типизированная ошибка `kind: 'invalid-response'`, `code: 'INVALID_REQUEST'` (не «пустой etag»).
  Тела ответов взяты из фикстуры: base64/stateVector пустого TEXT-документа из
  `contractFixtures.ts` (AC11), ETag — из ETag-вектора.
- [x] AC8 — `src/shared/lib/storage/migrations/0002_yjs_snapshot.ts` + регистрация в `MIGRATIONS`;
  DDL ровно по AC (`note_id TEXT NOT NULL`, `generation INTEGER NOT NULL`, `state BLOB NOT NULL`,
  `applied_seq INTEGER NOT NULL DEFAULT 0`, `etag TEXT NULL`, `last_used_at INTEGER NOT NULL`,
  `PRIMARY KEY (note_id, generation)`) и индекс `idx_yjs_snapshot_last_used_at` по `last_used_at`.
  Тест v1→v2: база собирается только с миграцией v1, в неё пишутся `notes` и `sync_state`, затем
  открывается через `openDatabase` — версия 2, колонки `yjs_snapshot` точные, строки проекции и
  `sync_state` (вместе с `authorization_generation = 7`) на месте, новая таблица пуста. Повторный
  запуск миграций — no-op (`PRAGMA schema_version` не меняется), `LATEST_SCHEMA_VERSION === 2`,
  таблицы апдейтов нет (проверяется, что префикс `yjs_` даёт ровно `yjs_snapshot`).
- [x] AC9 — `SqlValue = string | number | null | Uint8Array` в `db/driver.ts`; `expoDriver` и
  `nodeDriver` связывают и возвращают BLOB без конверсий (обвязка `expo-sqlite` исполняется
  по-настоящему поверх `node:sqlite` через `vi.mock`; дополнительно проверяется, что в биндинг
  уходит именно `Uint8Array`). Тесты: 1 байт, байт `0x00`, 512 KiB — в обеих реализациях; `length(state)`
  возвращает число байт (1 / 1 / 524288). `state` не хранится в base64: проверяются тип колонки
  (`BLOB`), отсутствие колонок с `base64` в имени/типе во всех таблицах живой схемы и DDL миграции.
- [x] AC10 — `src/shared/api/__tests__/fakeTransport.ts` (`FakeTransport`: сценарий по очереди,
  запись всех запросов, `AbortSignal`/«зависший» ответ, явная ошибка при исчерпании сценария);
  `src/test/database.ts` — `openTestDatabase()` (`nodeDriver` + `openDatabase` + `close` на временном
  файле, удаляет каталог); `src/test/setup.ts` ставит бросающий `globalThis.fetch` на загрузке и в
  `beforeEach`; `vitest.config.ts` подключает его через `setupFiles`. Тестов, открывающих сеть, нет:
  HTTP-тесты используют только `FakeTransport`. Отдельный тест подтверждает, что `fetch` в тестах
  действительно бросает.
- [x] AC11 — `src/shared/api/__tests__/contractFixtures.ts`: `noteContentBootstrap`
  (кодировка, ETag-схема и домен, оба пустых документа с base64, четыре ETag-вектора, `conditional`,
  `denialMatrix`, `limits`), `refresh.traces`, `yjsSchema` (два документа, корни, отвергаемый дубль).
  `contractFixtures.test.ts` читает пиновый `contracts/fixtures.yaml` **построчно** (YAML-библиотеки
  нет и не появилось): каждая транскрибированная строка обязана существовать в файле в том же виде,
  а количество элементов в секции совпадает с транскрипцией (4 ETag, 8 `conditional`, 12 `denialMatrix`,
  3 трассы refresh, 2+1 записи `yjsSchema`). base64 обоих пустых документов декодируется и сверяется
  с hex-векторами `yjsSchema` (и перекодируется обратно в канонический base64). Каждый ETag-вектор
  пересчитан независимо: `sha256(domain ‖ 0x00 ‖ noteId ‖ 0x00 ‖ decimal(generation) ‖ 0x00 ‖ stateVectorBytes)`
  → base64url без паддинга → `"ncb1.<43 символа>"`, ровно 50 символов; совпало и с транскрипцией, и
  с файлом. Генераторный fingerprint из шапки `openapi.d.ts` как источник истины не используется;
  sha256 файла берётся из `contractPin.test.ts` и здесь не дублируется.
- [x] AC12 — все гейты с кодом 0 (см. ниже), `npx steiger` без аргумента по-прежнему падает с
  `ERR_TTY_INIT_FAILED` (код 1), гейт остаётся `steiger ./src`.

### Проверено (коды возврата)

```text
npx tsc --noEmit             -> 0
npx oxlint                   -> 0   (0 warnings, 0 errors, 88 файлов, 97 правил)
npx steiger ./src            -> 0   (No problems found!)
npx vitest run               -> 0   (20 файлов, 214 тестов; новых — 95: 92 в 8 новых файлах + 3 в migrations.test.ts)
npm run ci                   -> 0
npx steiger (без аргумента)  -> 1   (ERR_TTY_INIT_FAILED: uv_tty_init returned EBADF; свойство CLI, гейт — npm run ci)
```

Grep-AC (эквиваленты `rg` через `Select-String`, в этой среде `rg` нет):

```text
generated/openapi  -> 2 совпадения в src/shared/api/contract.ts + 1 в src/shared/config/__tests__/contractPin.test.ts (тест)
yjs_updates        -> 0 совпадений
67108864|699052    -> только src/shared/config/content.ts (3 строки: константа и два упоминания в комментарии)
```

### Решения

1. **`HTTP_MAX_ATTEMPTS` — это число попыток, включая первую.** Имя константы говорит `attempts`, а не
   `retries`, поэтому повторов максимум два (3 попытки). Тест фиксирует и число запросов, и то, что
   третьей паузы уже нет.
2. **`HTTP_BASE_DELAY_MS = 500`.** AC2 называет константу без значения. 500 мс — компромисс между
   «быстро восстановиться после `503`» и «не добивать сервер»: при трёх попытках и full jitter
   суммарное ожидание не превышает ~1.5 с. Значение живёт в конфиге и меняется без правки кода.
3. **Клиент — только транспорт чтения.** В стори входит `getNoteContent`; POST-пути нет, поэтому
   запрет автоповтора POST закреплён тестом политики (`shouldRetry('POST', …) === false`), а не
   проверкой несуществующего вызова. Онлайн-мутации (AD-48) придут со своими правилами и
   `Idempotency-Key`.
4. **Таймаут транспорта — не контентный лимит.** `DEFAULT_HTTP_TIMEOUT_MS = 15000` живёт в
   `shared/api/transport.ts`: AC2 перечисляет лимиты контента и не содержит таймаута HTTP, а
   смешивать транспортные и контентные числа в одном модуле значило бы связать несвязанные политики.
5. **Ошибка — класс `ApiError`, а не литерал.** `throw` объекта, не являющегося `Error`, ломает стек,
   а `instanceof` даёт рантайм-проверку. Поля AC4 (`kind`, `code`, `status`, `traceId`,
   `retryAfterMs`, `detail`) — свойства экземпляра; `raw` сохраняет неизвестные поля документа
   (AD-38), чтобы диагностика не теряла данные.
6. **`401` обрабатывается отдельно от retry-политики.** Reauth-повтор не расходует бюджет попыток
   (AC6: «повторяет запрос один раз»), второй `401` терминален, `retryable` у `401` — `false`.
7. **Один `onUnauthorized()` на запрос, а не на процесс.** Межзапросный single-flight refresh —
   обязанность движка сессии (AD-36, E2-S2); клиент гарантирует ровно то, что требует AC6.
8. **Лимиты фикстуры берутся из конфига.** `CONTENT_LIMITS` в `contractFixtures.ts` собирается из
   `CONTENT_MAX_NOTE_BYTES`/`CONTENT_MAX_BASE64_CHARS`: AC2 запрещает дублировать числа лимитов вне
   `shared/config`, а построчная сверка с `fixtures.yaml` при этом сохраняется (и заодно доказывает,
   что конфиг клиента и контракт согласованы).
9. **`openTestDatabase()` — временный файл, а не `:memory:`.** WAL, на котором держится AD-25, у
   `:memory:` не включается; тестовая база должна вести себя как файловая.
10. **Минимальная валидация тела `NoteContent`.** Проверяются пять полей схемы; JSON-Schema-библиотеки
    в стеке нет, а строгий разбор (`update` канонический base64, лимиты) — предмет E2-S4.
11. **Ревью выполнено инлайном** тремя линзами (blind hunter, edge cases, verification gaps): на этой
    глубине делегирования субагенты недоступны. Находки и вердикты — в `## Review Triage Log`.
12. **Контекст эпика не материализован в `epic-2-context.md`.** Стори, `epics.md`, `slicing-report.md`
    и `ARCHITECTURE-SPINE.md` прочитаны напрямую; кэш-файл вне стори не создавался, чтобы не
    добавлять артефакт, который пришлось бы либо коммитить, либо оставлять в грязном дереве.

### Отклонения

1. **Изменён существующий `src/shared/lib/storage/db/__tests__/openAppDatabase.test.ts`** (ожидания
   версии схемы 1 → 2). Файла нет в «Файлы/пути», но правка обязательна: после миграции v2 эти
   проверки утверждали бы несуществующую схему, и гейт был бы красным. Сами проверки не ослаблены.
2. **`src/shared/api/contract.ts` импортирует сгенерированные типы относительным путём**
   (`../../../contracts/generated/openapi`), а не через `@/`: алиас `@/*` покрывает только `src`, а
   менять `tsconfig` в этой стори не за чем. Импорт — `export type`, в бандл ничего не попадает.
3. **Добавлен `src/test/database.ts`** (`openTestDatabase()`), которого нет в «Файлы/пути» (там
   только `src/test/setup.ts`). AC10 требует `openTestDatabase()`, а держать его в setup-файле,
   который исполняется перед каждым тестом, — значит платить открытием базы за каждый тест.
4. **Тест-скан AC2 не сканирует тесты и `__tests__`.** AC2 прямо разрешает тестам свои значения
   («тесты могут передавать свои значения параметром»), а `contractPin.test.ts` содержит `512 * 1024`
   и должен остаться без правок.
5. **`yjs_updates` не упоминается в `src` ни разу** (grep-AC «пусто»): вместо утверждения на это имя
   тест проверяет, что префикс `yjs_` даёт ровно `yjs_snapshot`. Комментарии миграции и конфига
   переформулированы, чтобы не нарушать grep-AC и не терять смысл.
6. **`304` без `ETag` трактуется как ошибка контракта**, хотя AC7 говорит только про `200`: ветка
   общая с `200`, а вызывающему в обоих случаях нужен валидатор. Это расширение трактовки в сторону
   строгости, не ослабление.
7. **Ревью инлайном** (см. «Решения», п. 11) — вместо трёх субагентов, недоступных на этой глубине
   делегирования.

### Открытые вопросы

- **`Retry-After` без верхней границы.** Сервер может попросить паузу в часы, и клиент её выдержит
  (серия повторов «уснёт»). AC5 потолка не задаёт, а новая константа в `content.ts` расширила бы
  AC2. Кандидат решения — `HTTP_MAX_RETRY_AFTER_MS` (например, 30 с, по аналогии с backoff
  realtime AD-33) в следующей стори, которая трогает транспорт.
- **`retryable` для `500`/`502` — `false`.** AD-38 перечисляет только сеть/`429`/`503`, поэтому
  `502` от прокси терминален для префетча. Если staging начнёт отдавать `502` при деградации,
  поведение придётся пересмотреть осознанно, а не «на всякий случай».
- **Полноценный POST-путь не проверен вживую** — его нет в объёме (сессия и мутации — E2-S2/E2-S3).
  Политика `shouldRetry` готова, но реальный вызов появится там же.
- **Межзапросный single-flight refresh** появляется в E2-S2: сейчас два параллельных запроса с
  истёкшим токеном вызовут `onUnauthorized()` дважды (по одному разу на запрос). Это соответствует
  AC6, но при реализации сессии колбэк должен сам схлопывать параллельные обновления (AD-36).
- **`yjs_snapshot` не связан внешним ключом с `notes`** — намеренно (AD-25: целостность через
  репозитории, `PRAGMA foreign_keys` не гарантирован). Чистку строк при вытеснении и purge
  обеспечит контентный слой (E2-S6), и её нужно проверить там же.
- **Индекс `idx_yjs_snapshot_last_used_at`** покрывает порядок вытеснения, но не пары
  `(note_id, generation)` в обратном порядке: для чтения снапшота работает PK, для компакции в
  realtime-эпике может понадобиться отдельный индекс под `applied_seq`.

## Review Triage Log

Ревью выполнено владельцем сборки инлайном тремя линзами (blind hunter, edge cases, verification
gaps): субагенты на этой глубине делегирования недоступны (см. «Отклонения», п. 7). Проверка велась
по диффу от `c251e12` (untracked включены). Ниже — findings, вердикты и маршруты.

| # | Слой | Находка | Вердикт | Маршрут |
| --- | --- | --- | --- | --- |
| 1 | verification | AC3 «тело запроса не в `console`» проверялось только на клиенте, где тела нет | medium | patch: добавлен тест транспорта с телом и `Authorization` под перехватом `console` |
| 2 | verification | `Accept: application/json` не проверялся | low | patch: ассерт в `client.test.ts` |
| 3 | edge | `Retry-After` не ограничен сверху — сервер может «усыпить» серию повторов | medium | открытый вопрос (вне AC5/AC2, решение — новая константа) |
| 4 | edge | Два параллельных `401` вызовут `onUnauthorized()` дважды | false | AC6 требует один вызов **на запрос**; межзапросный single-flight — AD-36/E2-S2 |
| 5 | blind | Запрет повтора POST закреплён только тестом политики | low | решение 3: POST-пути в объёме нет, тест политики — единственная проверяемая точка |
| 6 | verification | Единственность импорта `generated/openapi` подтверждается только ручным grep, не тестом | low | принято: тест потребовал бы fs-скана из файла вне «Файлы/пути»; grep зафиксирован в отчёте |
| 7 | edge | `FakeTransport` при исчерпании сценария бросает обычную ошибку, которую клиент классифицирует как сетевую | low | принято: тестовая утилита, сообщение явное; на проде такого пути нет |
| 8 | blind | `openTestDatabase()` не проверяет удаление временного каталога | low | принято: `close()` проверен отказом водителя; путь каталога наружу не отдаётся намеренно |

