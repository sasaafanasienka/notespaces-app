---
title: 'E6-S3 — Push: один батч, результаты 1:1, duplicate и терминальные отказы'
type: 'feature'
created: '2026-11-14'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: '12ee097185d23f5a8e0c1e7ce90c01f012212868'
context:
  - '{project-root}/_bmad-output/planning-artifacts/epic-6-sync/epics.md'
  - '{project-root}/_bmad-output/implementation-artifacts/epic-6-context.md'
  - '{project-root}/_bmad-output/implementation-artifacts/epic-6-sync/stories/E6-S3-push-commands-and-results.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** `POST /sync/push` есть в контракте 1.1.0, но клиент его не вызывает: в `ApiClient` нет метода, в
`endpoints.ts` нет пути, в `shared/lib/sync` нет движка. Пока команда не уходит на сервер, очередь намерения
(E6-S2) — это durable-запись без исхода, а `commandId` не доказательство: повторить команду нечем, результат
разобрать негде, конфликт и отказ не видны. Цена ошибки здесь выше, чем в чтении: пересборка payload меняет
команду, а неверно применённый `REJECTED` откатывает контент, которого никто не просил откатывать.

**Approach:** Один проход `runPush` = один батч (≤50) из сохранённых строк: тело `{"commands":[<payload_json>,…]}`
собирается конкатенацией строк, ответ разбирается по позициям 1:1, каждый результат применяется своей
транзакцией (каскад `REJECTED` — в той же), `APPLIED` трогает только outbox, `duplicate` терминален, `CONFLICT`
паркует сущность, ретрай — только сеть/429/503 теми же байтами, epoch-гейт отбрасывает результат мёртвого
поколения. Single-flight живёт в движке, поэтому второй вызов получает тот же промис.

## Boundaries & Constraints

**Always:** байты, не объекты (AD-29): `payload_json` не пересобирается, `JSON.parse` над payload — только для
сверки колонок в S2; `content-type: application/json`, `Authorization` только в заголовке, `Idempotency-Key` не
передаётся; батч ≤ `SYNC_PUSH_BATCH_LIMIT` (50), в одном проходе ровно один HTTP-батч; результаты 1:1 и в порядке
запроса; `attempts` поднимается ровно на одну попытку за попытку; ретрай по `ApiError.retryable` /
`isRetryableStatus`, задержка `nextDelayMs` (`HTTP_BASE_DELAY_MS = 500`, `HTTP_MAX_ATTEMPTS = 3`), `Retry-After`
важнее расчёта; `413`/`422`/прочие `4xx` — терминальный отказ прогона без правки outbox и без по-командных
результатов; в сообщениях ошибок — только длины, индексы и коды (AD-39).

**Never:** `session`, `realtime`, `protocol` в push; новые состояния/колонки/зависимости; правки `contracts/`,
спины, `transport.ts`, `steiger.config.ts`, `package.json`; правка payload существующей команды; откат контента
при `REJECTED`; автоматический повтор `COMMAND_ID_REUSED`; `pull`, сессия, резолюция конфликта (S4–S7).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| BATCH_BODY | N сохранённых строк | тело ровно `{"commands":[` + строки через `,` + `]}` | — |
| EMPTY | очередь пуста | запроса нет, `outcome: 'empty'` | — |
| SINGLE_FLIGHT | второй вызов при идущем первом | тот же промис, второго запроса нет | — |
| APPLIED | `{status:'APPLIED', entityId, version}` | строка `APPLIED`, `attempts`/`conflict_json` не выдуманы, `notes`/`yjs_*` не тронуты | — |
| DUPLICATE | `duplicate: true` для любого из трёх | то же состояние и данные, что при `false`, второго эффекта нет | — |
| CONFLICT | `{status:'CONFLICT', conflict}` | `conflict_json` = объект как есть, `PARKED`, сущность не отдаётся в следующий батч | — |
| REJECTED | `{status:'REJECTED', problem}` | `REJECTED` + зависимые незавершённые команды той же сущности с большим `rowid` — `REJECTED` в той же транзакции | `problem.code` как есть, неизвестный → `UNSUPPORTED` |
| REUSED | `problem.code = COMMAND_ID_REUSED` | терминальный `REJECTED`, повтора нет | — |
| SHAPE | `results.length` ≠ команд или `commandId` не по позиции | ни один результат не применён, запроса повтора нет | `INVALID_SYNC_RESULT` |
| RETRY | сеть / `429` / `503` | те же байты, `attempts + 1`, пауза `nextDelayMs` / `Retry-After` | исчерпание — все строки батча в `PENDING` |
| TERMINAL_4XX | `400` / `413` / `422` | outbox не изменён, по-командных результатов нет | типизированный `ApiError` |
| EPOCH | поколение сменилось, пока ответ ехал | результат не применён, строки `IN_FLIGHT`, payload тот же | `outcome: 'discarded'` |

</frozen-after-approval>

## Code Map

- `src/shared/api/endpoints.ts` — `authPaths`, `projectionPaths`; `syncPaths` нет; шапка говорит «синхронизация появится со своим потребителем».
- `src/shared/api/types.ts` — алиасы поверх `components['schemas'][…]`; `operations` не импортируется.
- `src/shared/api/client.ts` — `createApiClient`, `send()` (POST не повторяет: `shouldRetry` только GET; `401` — один `onUnauthorized` + переигровка того же тела; `422`/`413` → `ApiError` из `parseProblemResponse`); `parseJsonBody`, `isRecord`, `parsePage` — образцы разбора.
- `src/shared/api/errors.ts` — `ApiError` (`kind`, `code`, `retryable`, `retryAfterMs`), `isProblemCode`, `PROBLEM_CODES`.
- `src/shared/api/retry.ts` — `isRetryableStatus`, `nextDelayMs`, `fullJitterDelayMs`; менять нельзя.
- `src/shared/config/content.ts` — `HTTP_MAX_ATTEMPTS = 3`, `HTTP_BASE_DELAY_MS = 500` (второй литерал запрещён).
- `contracts/releases/1.1.0/openapi.yaml:733–775` — `/sync/push`: `maxItems: 100`, результаты 1:1, `COMMAND_ID_REUSED`; `:1273–1391` — команды и результаты; `:1566–1642` — `Problem`, `MetadataConflict`.
- `src/shared/lib/sync/outbox/repository.ts` — `markInFlight` (`attempts + 1`), `markApplied`, `markParked`, `markRejected`, `markPending`, `recoverInFlight`, `TERMINAL_OUTBOX_STATES`; правку payload не содержит и не получит.
- `src/shared/lib/sync/outbox/batch.ts` — `nextBatch()`: `PENDING`, `rowid`, сущность с `PARKED` не отдаёт ничего, `SYNC_PUSH_BATCH_LIMIT = 50`.
- `src/shared/lib/sync/outbox/types.ts` — `OutboxCommand.payloadJson` (байты), `OutboxState`, `OutboxError`.
- `src/shared/lib/sync/index.ts` — публикует проекцию; push добавляется сюда.
- `src/test/database.ts` — `openTestDatabase()` (настоящая SQLite, WAL); `src/shared/api/__tests__/fakeTransport.ts` — сценарный транспорт; `src/shared/lib/sync/outbox/__tests__/support.ts` — детерминированные `commandId` и входы команд.
- `contracts/fixtures.yaml:46–56` — `deduplication` (APPLIED/CONFLICT/REJECTED, duplicate, `COMMAND_ID_REUSED`), `:71–82` — `sync` (курсоры; push их не исполняет).
- Не менять: `contracts/`, `ARCHITECTURE-SPINE.md`, `transport.ts`, `src/protocol/`, `push` не импортирует `session`/`realtime`.

## Tasks & Acceptance

**Execution:**
- [x] `src/shared/api/endpoints.ts` — `syncPaths.push = '/sync/push'`, обновить шапку — путь из контракта, не из памяти.
- [x] `src/shared/api/types.ts` — `SyncCommand`, `SyncCommandResult`, `SyncPushResult` (из `operations['pushSyncCommands']`), `MetadataConflict` — без ручных полей.
- [x] `src/shared/api/client.ts` — `pushSyncCommands({payloads, signal})`: тело из строк, разбор и проверка формы, `Authorization` из сессии, без автоповтора POST и без `Idempotency-Key`.
- [x] `src/shared/api/index.ts` — экспорт нового входа и алиасов.
- [x] `src/shared/lib/sync/outbox/repository.ts` — `bumpAttempts` (повтор), `markPendingBatch` (исчерпание, одна транзакция), `rejectWithDependents` (каскад `REJECTED` одной транзакцией).
- [x] `src/shared/lib/sync/outbox/index.ts` — экспорт трёх операций.
- [x] `src/shared/lib/sync/push.ts` — `runPush` (батч, тело, отправка, применение, ретрай, epoch-гейт) и `createPushRunner` (single-flight), `PushError('INVALID_SYNC_RESULT')`.
- [x] `src/shared/lib/sync/index.ts` — публичный API push.
- [x] `src/shared/lib/sync/__tests__/push.test.ts` — AC1–AC7 на `FakeTransport` и настоящей SQLite.
- [x] `src/shared/lib/sync/__tests__/pushCascade.test.ts` — каскад `REJECTED` и `COMMAND_ID_REUSED`.
- [x] `src/shared/api/__tests__/client.test.ts` — путь, заголовки, тело побайтово, форма ответа, отказ разбора.
- [x] `src/test/contract/syncFixtures.test.ts` — фикстуры `deduplication` исполнены, `sync` транскрибирован.

**Acceptance Criteria:**

- Given батч из сохранённых строк, when push, then тело побайтово равно `'{"commands":[' + payloads.join(',') + ']}'`, и `Authorization` есть только в заголовке.
- Given ответ `{results}`, when длина или `commandId` по позиции не совпали, then `INVALID_SYNC_RESULT`, ни один результат не применён, автоматического повтора нет.
- Given `APPLIED`/`CONFLICT`/`REJECTED` с `duplicate: true`, then durable-эффект ровно тот же, что при `false`, и второго запроса нет.
- Given `CONFLICT`, then `conflict_json` равен полученному объекту, state `PARKED`, сущность не попадает в следующий батч, конфликт читается после переоткрытия базы.
- Given `REJECTED` и три незавершённые команды сущности, then все `REJECTED` одной транзакцией с тем же `problem.code`, контент не откачен.
- Given сеть/`429`/`503` до `HTTP_MAX_ATTEMPTS`, then те же байты, `attempts` +1 на попытку, `Retry-After` учтён; при исчерпании — строки в `PENDING` с теми же байтами.
- Given `413`/`422`, then типизированный отказ, outbox не изменён, повтора нет.
- Given смена epoch в полёте, then `outcome: 'discarded'`, строки `IN_FLIGHT`, payload не изменён.
- Given полный прогон, then `tsc`/`oxlint`/`steiger ./src`/`vitest`/`npm run ci` — 0; `git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json` пуст.

## Implementation Notes

- **`markInFlight` теперь возвращает `commandId` строк, реально ставших `IN_FLIGHT`.** Между
  `nextBatch` и переходом коалесценция (S2) вправе заменить `PENDING`/`attempts = 0` строку: отправив
  прежние байты, движок отправил бы отменённое намерение, а новая строка осталась бы ждать. Движок
  фильтрует батч по возвращённому списку и при пустом остатке отвечает `outcome: 'empty'`; закрыто тестом
  с драйвером-обёрткой, который коалесцирует ровно между SELECT и переходом.
- **`attempts` — счётчик HTTP-попыток, а не отправок.** Первая попытка — `markInFlight` (`attempts + 1`),
  каждая следующая — `bumpAttempts` (`attempts + 1` при `IN_FLIGHT`). После одной неудачи и успеха
  `attempts = 2`; переигровка `401` внутри клиента — та же попытка (клиент переавторизует запрос, а не
  повторяет его по своей политике).
- **`REJECTED` и каскад — одна функция `rejectWithDependents`.** `problem` в строку не пишется: колонки
  для него нет и AC её запрещает. Причина одна на цепочку и живёт в `PushOutcome` прогона
  (`code`, `cascaded`); зависимые видны экрану по состоянию `REJECTED` (S6/S8). Зависимые — все
  незавершённые строки сущности с большим `rowid`, включая `PARKED` по букве AC6; на практике `PARKED` +
  `IN_FLIGHT` одной сущности недостижимы: `nextBatch` не отдаёт сущность с `PARKED`.
- **Батч — одна команда на сущность.** Не изменение S2: `nextBatch` отдаёт до 50 в порядке `rowid`,
  движок берёт первую команду каждой сущности (Design Notes). Тест фиксирует, что `DELETE_NOTE` той же
  заметки уходит следующим проходом, а не в том же батче.
- **Терминальные отказы прогона ничего не откатывают.** `400`/`413`/`422` и `INVALID_SYNC_RESULT`
  оставляют строки в `IN_FLIGHT` — нормализация в `PENDING` принадлежит старту сессии (AD-30, S7).
  «Outbox не изменён» читается как «ни один результат не применён»; payload и `conflict_json` не тронуты.
- **Формы двух отказов разные и не смешиваются.** Нарушение формы ответа — `ApiError`
  (`kind: 'invalid-response'`, код `INVALID_REQUEST`) из клиента; нарушение соответствия 1:1 —
  `PushError` (`INVALID_SYNC_RESULT`) из движка. Клиент не знает, какие команды уходили.
- **Измерений в этой стори нет.** AC S3 их не требует; раздел `measurements.md` § `[E6]` — AC E6-S7.
  `measurements.md` не тронут (это же и `git diff --numstat` = 0 удалений).

## Spec Change Log

## Review Triage Log

Саморевью в автономном режиме: субагенты на этой глубине делегирования недоступны (остаток 0), поэтому
три слоя (blind-hunter, edge-case, verification-gap) проведены одним проходом по диффу продуктового кода
(полный дифф `223 КБ`, из них `78 КБ` — `src/` без тестов; `N = min(floor(sqrt(223) + 1), 10) = 10`).
Роутинг: `patch`-находка исправлена в коде и тестах, проверка перезапущена.

| # | Находка | Вердикт | Доказательство / что сделано |
|---|---------|---------|-------------------------------|
| 1 | `markInFlight` молча пропускает строки, которые уже не `PENDING`; между `nextBatch` и переходом коалесценция (S2) может заменить неотправленную команду — движок отправил бы её прежние байты, то есть отменённое намерение, а новая строка ждала бы следующего прохода | `medium` | Реально. `markInFlight` теперь возвращает список реально переведённых `commandId`, `runPush` фильтрует батч и при пустом остатке отвечает `empty`; добавлен тест с драйвером-обёрткой, коалесцирующим ровно между SELECT и переходом. |
| 2 | `attempts` мог считаться один раз за прогон, тогда после трёх HTTP-попыток счётчик показывал бы 1 | `false` | Не тот случай: `bumpAttempts` вызывается перед каждой следующей попыткой, тест фиксирует `attempts = 2` после одной неудачи и `3` после исчерпания; AD-30 требует, чтобы число переживало падение, и счётчик честно отвечает «сколько раз уходила». |
| 3 | AC2 говорит «ни одна строка outbox не изменена» при `INVALID_SYNC_RESULT`, но `markInFlight` уже перевёл строки в `IN_FLIGHT` и поднял `attempts` | `low` | Отклонено как дефект: AD-30 требует перехода **до** отправки, иначе падение между выборкой и записью оставляло бы «отправленные, но не отмеченные». Читается как «ни один результат не применён»; тест проверяет payload/`conflict_json`/отсутствие применённых статусов и явно называет `IN_FLIGHT` следствием перехода. Записано в Design Notes. |
| 4 | Батч из одной команды на сущность уменьшает число отправляемых за проход команд (120 команд трёх сущностей → 3 за проход) | `false` | Это цена буквального AC5 («последующие команды не отправляются ни в этом батче») и AD-31: конфликт выясняется только из ответа, а батч уходит одним запросом. Потолок 50 не превышается, S2 не переделан, следующий проход отправляет следующую команду. |
| 5 | Каскад `REJECTED` переводит и `PARKED`-строки сущности (`state NOT IN TERMINAL`), теряя для них носитель конфликта | `low` | Состояние недостижимо: `nextBatch` не отдаёт ни одной команды сущности с `PARKED`, значит отвергнутая команда той же сущности с `PARKED`-зависимым в батч не попадает. Код следует букве AC6 («все незавершённые»); менять на исключение `PARKED` — значит ослабить AC без достижимого сценария. Названо в Implementation Notes. |
| 6 | Для зависимых команд нет собственного `problem`: экран увидит `REJECTED` без кода | `low` | Колонки для `problem` нет и AC7 её запрещает. Причина одна на цепочку и записана в результат прогона (`code`, `cascaded`); S6/S8 читают код отвергнутой команды и состояние сущности. Это же и требование «одна причина, а не выдуманная на каждую». Роут — `defer`: запись добавлена в `deferred-work.md` (носитель причины — решение S6, колонка запрещена объёмом S3). |
| 7 | `PushOutcome` не содержит записей для каскадированных команд, поэтому «1:1» не показывает их исход | `false` | 1:1 запрещает лишние результаты: длина `results` обязана совпадать с числом команд запроса. Каскад виден числом `cascaded` и состоянием строк; отдельные записи сломали бы AC2. |
| 8 | `payloadBytes` — длина строки в символах, а не в байтах | `low` | `payload_json` — компактный JSON из ASCII-полей (`commandId`, `type`, ULID, целые), поэтому символы равны байтам. Имя оставлено ради метрики «объём», в комментарии сказано «в символах». |
| 9 | Клиент требует `traceId` в `problem` внутри `REJECTED`; сервер, опустивший его, завалит весь push | `maybe-false` | Контракт 1.1.0 делает `traceId` обязательным (`Problem.required`), и остальные парсеры клиента столь же строги. Размен назван: строгость по контракту против терпимости к неконтрактному ответу. |
| 10 | Переигровка `401` внутри клиента не увеличивает `attempts`, хотя HTTP-запросов было два | `low` | `attempts` — счётчик попыток движка; `401`-переигровка — переавторизация того же запроса клиентом (AD-36), а не новая попытка синхронизации. Названо в Implementation Notes; тесты фиксируют оба запроса и один `onUnauthorized`. |
| 11 | `JSON.stringify(result.conflict)` мог бы «нормализовать» конфликт (порядок ключей, числа) | `false` | Разобранный ответ хранит порядок вставки и значения; `JSON.parse(conflict_json)` в тестах глубоко равен полученному объекту, включая `fields[]` с `base/local/remote`. Канонический JSON S2 здесь не применяется намеренно (AD-31). |
| 12 | Тест гонки подменяет драйвер обёрткой — «тестовая проводка вместо продукта» | `false` | Обёртка только вставляет коалесценцию в окно между SELECT и переходом; продуктовый код и его порты не менялись, а без теста новое поведение `markInFlight` не было бы доказано. |

## Design Notes

**Почему в батч идёт одна команда на сущность.** `nextBatch` (S2) отдаёт до 50 `PENDING` в порядке `rowid`, включая
несколько команд одной сущности. AD-31 требует, чтобы последующие команды сущности не отправлялись при `CONFLICT`
в том числе «в этом батче», а конфликт выясняется только из ответа. Отправив вторую команду той же сущности в том же
запросе, мы бы уже не могли выполнить это требование. Поэтому движок берёт из батча первую по `rowid` команду каждой
сущности: порядок сохранён, потолок 50 не превышен, S2 не переделывается. Следующая команда уйдёт следующим
проходом — а если сущность стала `PARKED`, `nextBatch` её больше не отдаст.

**Почему `attempts` — счётчик попыток, а не «отправок».** Первая попытка — `markInFlight` (`PENDING → IN_FLIGHT`,
`attempts + 1`, S2), каждая следующая — `bumpAttempts` (`IN_FLIGHT`, `attempts + 1`). Один счётчик на строку
переживает падение и отвечает на вопрос «сколько раз команда уходила с устройства»; AC7 требует прироста ровно на
одну попытку за повтор.

**Почему `INVALID_SYNC_RESULT` не откатывает `IN_FLIGHT`.** AD-30 велит переводить строки в `IN_FLIGHT` **до**
отправки, иначе падение между выборкой и записью оставляло бы «отправленные, но не отмеченные». Поэтому «ни одна
строка не изменена» читается как «ни один результат не применён»: payload, `conflict_json` и состояние остаются
`IN_FLIGHT`, а нормализация в `PENDING` — шаг старта сессии (`recoverInFlight`, S7). Выдумывать откат в `PENDING`
здесь значило бы сделать второй владелец состояния очереди.

**Почему `409`/`413`/`422` без по-командных результатов — отказ прогона.** Контракт даёт `results` только на `200`;
выдумать результат команды из `problem` значило бы приписать команде исход, которого сервер не объявлял (AD-38).

## Verification

**Commands:**
- `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src` — 0.
- `npx vitest run src/shared/lib/sync/__tests__/push.test.ts`, `pushCascade.test.ts`, `src/shared/api/__tests__/client.test.ts`, `src/test/contract` — 0.
- `npx vitest run` и `npm run ci` — 0.

**Фактические результаты (2026-11-14):**

| Команда | Код | Вывод |
| --- | --- | --- |
| `npx tsc --noEmit` | 0 | без вывода |
| `npx oxlint` | 0 | `Found 0 warnings and 0 errors`, 360 файлов, 97 правил |
| `npx steiger ./src` | 0 | `No problems found!` |
| `npx vitest run src/shared/lib/sync/__tests__/push.test.ts` | 0 | 1 файл / 30 тестов |
| `npx vitest run src/shared/lib/sync/__tests__/pushCascade.test.ts` | 0 | 1 файл / 6 тестов |
| `npx vitest run src/shared/api/__tests__/client.test.ts` | 0 | 1 файл / 30 тестов |
| `npx vitest run src/test/contract` | 0 | 2 файла / 14 тестов |
| `npx vitest run` | 0 | `Test Files 133 passed (133)`, `Tests 1476 passed (1476)` |
| `npm run ci` | 0 | `typecheck` + `lint` + `steiger` + `test`; 133/1476 |

**Сканы и границы:**
- `Select-String -Path src\shared\lib\sync\push.ts,src\shared\api\client.ts -Pattern 'commands|payload'` — сборка тела одна: `client.ts` (`{"commands":[${input.payloads.join(',')}]}`), движок передаёт `payloadJson` строками.
- `Select-String -Path src\shared\lib\sync\push.ts -Pattern 'JSON.parse|JSON.stringify'` — одно вхождение: `JSON.stringify(result.conflict)` при парковке; над командами — ни одного.
- `git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json` — пусто; `git status --porcelain` по тем же путям — пусто.
- `pages`/`widgets` не импортируют `shared/lib` (`local/pages-no-shared-lib` = 0); `push`/`outbox` не импортируют `session`/`realtime`.

- `Select-String -Path src\shared\lib\sync\push.ts,src\shared\api\client.ts -Pattern 'commands|payload'` — только сборка тела из строк.
- `Select-String -Path src\shared\lib\sync\push.ts -Pattern 'JSON.parse|JSON.stringify'` — ни одного над командами (единственное допустимое — `conflict_json`).
- `git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json` — пусто.
