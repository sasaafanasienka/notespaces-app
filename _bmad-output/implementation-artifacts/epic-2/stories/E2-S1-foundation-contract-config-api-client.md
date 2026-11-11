---
story: E2-S1
epic: 2
title: "Фундамент — контракт 1.1.0, конфиг, shared/api, миграция v2 yjs_snapshot, BLOB и тестовая инфраструктура"
status: drafted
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

- [ ] `shared/api/contract.ts` с реэкспортом `components`/`operations`/`paths`; grep подтверждает единственность импорта.
- [ ] `shared/config/content.ts` со всеми лимитами + реэкспорт + тест-скан на отсутствие дублей чисел.
- [ ] Транспорт: `fetch`-обёртка с таймаутом/`AbortSignal`, `{status, headers, text}`, тест на отмену.
- [ ] `errors.ts`: `Problem` → типизированная ошибка, `UNSUPPORTED` для неизвестного кода, `retryable`-флаги.
- [ ] `retry.ts`: backoff + full jitter + `Retry-After`, только GET, ≤ `HTTP_MAX_ATTEMPTS`.
- [ ] `client.ts`: `Bearer`, single `onUnauthorized()` + один повтор, `getNoteContent` с `304`.
- [ ] Миграция `0002_yjs_snapshot.ts` + регистрация в `MIGRATIONS`; тест v1→v2 без потери данных.
- [ ] `SqlValue` + `Uint8Array` в обоих драйверах; тест round-trip (1 байт, `0x00`, 512 KiB) + `length(state)`.
- [ ] `FakeTransport`, `openTestDatabase()`, `src/test/setup.ts` с запретом сети, `setupFiles` в `vitest.config.ts`.
- [ ] `contractFixtures.ts` + тест: построчная сверка нужных секций с пиновым `contracts/fixtures.yaml` и независимый пересчёт четырёх ETag-векторов; sha256 файла берётся из `contractPin.test.ts`, а не проверяется второй раз.
- [ ] Отчёт по стори: что сделано, чем проверено, отклонения, вопросы; коммит `feat(E2-S1): …`.
