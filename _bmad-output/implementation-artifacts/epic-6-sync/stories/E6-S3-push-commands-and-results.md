---
story: E6-S3
epic: E6
title: "Push: один батч, результаты 1:1, duplicate и терминальные отказы"
status: ready
baseline_commit: f10f4dfae1504f88596620e01170b7c7ba185aa5
depends_on: [E6-S1, E6-S2]
ad: [AD-7, AD-25, AD-29, AD-30, AD-31, AD-38]
requirements: [FR3, FR9, FR10, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, AR1, AR3, AR4, AR6, AR8, AR9, AR11, AR13]
---

# E6-S3 — Push: один батч, результаты 1:1, duplicate и терминальные отказы

## Цель

`POST /sync/push` впервые вызывается из приложения — и вызывается так, чтобы `commandId` действительно был
доказательством идемпотентности. Тело собирается **конкатенацией сохранённых `payload_json`**, без
`JSON.parse`/`JSON.stringify` команд: любая пересборка изменила бы порядок ключей или форму числа, и сервер
увидел бы другую команду. Батч — не более 50 (спина), хотя контракт допускает 100. Результаты — 1:1 и в
порядке запроса. `duplicate: true` терминален ровно как исходный результат. `COMMAND_ID_REUSED` — терминальный
`REJECTED` без ретрая. `CONFLICT` паркует ветку сущности. `REJECTED` терминален, не откатывает контент и
каскадит на зависимые команды той же сущности.

Стори не строит сессию (S7) и не применяет проекцию: push — это transport + outbox, а `notes` меняет только
pull (AD-1: у подтверждённого и намерения разные владельцы).

## User story

Как пользователь, я хочу, чтобы при возврате сети мои офлайн-команды ушли на сервер одним упорядоченным
пакетом, а ответ был разобран по каждой команде отдельно: успешная не тянет за собой упавшую, конфликт
остаётся видимым, а повторная отправка не создаёт вторую заметку и не переписывает чужое изменение.

## Acceptance Criteria

**AC1 — Тело запроса — сохранённые байты, а не пересобранный объект.**
**Given** батч из N ≤ 50 команд, каждая с `payload_json` из outbox,
**When** выполняется push,
**Then** тело запроса — ровно `{"commands":[<payload_json 1>,<payload_json 2>,…]}`: открывающая скобка,
`"commands":`, `[`, сохранённые строки через запятую, `]}`, без пробелов и без повторной сериализации,
**And** тест сравнивает тело с `'{"commands":[' + payloads.join(',') + ']}'` побайтово, а не по разобранному
JSON,
**And** `Content-Type: application/json`, `Authorization: Bearer …` только в заголовке; `Idempotency-Key` не
передаётся — идентичность команды несёт `commandId` внутри payload (контракт: идемпотентная запись
повторяется только с тем же `commandId` и теми же байтами),
**And** токен не попадает в URL, лог и сообщение ошибки (AD-36, AD-39).

**AC2 — Один push, порядок, результаты 1:1.**
**Given** два вызова push подряд,
**When** первый ещё в полёте,
**Then** второй получает тот же промис (single-flight), второго HTTP-запроса нет,
**And** одновременно в полёте не более одного push (AD-30),
**And** **Given** ответ `{ results: SyncCommandResult[] }`, **Then** `results.length === commands.length`,
`results[i].commandId === commands[i].commandId` и порядок сохранён,
**And** **Given** длина не совпала или `commandId` не совпал по позиции, **Then** типизированный
`INVALID_SYNC_RESULT`, ни одна строка outbox и ни одна строка проекции не изменены, повтор не выполняется
автоматически.

**AC3 — `APPLIED` меняет только outbox.**
**Given** результат `{ status: 'APPLIED', duplicate, entityId, version }`,
**When** он применяется,
**Then** команда переходит в `APPLIED`, `attempts` сохраняется, `conflict_json` остаётся `NULL`,
**And** `notes`, `yjs_snapshot`, `yjs_updates` push не трогает: строка заметки появляется/обновляется только
из pull (`NOTE_UPSERT`), а удаление — из `TOMBSTONE`,
**And** `entityId` и `version` не заводят новую колонку и не выдумывают локальную строку: они доступны в
результате прогона для диагностики, а источником истины остаётся pull,
**And** «удалить»/«создать» на экране читает состояние команды (S8), а не подделанную проекцию.

**AC4 — `duplicate: true` терминален ровно как исходный результат.**
**Given** ответ с `duplicate: true` для `APPLIED`, `CONFLICT` или `REJECTED`,
**When** он применяется,
**Then** команда получает то же состояние и те же данные, что получила бы при `duplicate: false`: `APPLIED` →
`APPLIED`, `CONFLICT` → `PARKED` + `conflict_json`, `REJECTED` → `REJECTED` + `problem`,
**And** второго применения нет: счётчики эффектов (строки outbox, `conflict_json`, каскад) не меняются,
**And** повторной отправки нет: `duplicate` — ответ сервера, а не повод ретраить,
**And** повторный запуск сессии не отправляет уже терминальную команду.

**AC5 — `CONFLICT` паркует ветку сущности.**
**Given** результат `{ status: 'CONFLICT', conflict: MetadataConflict }`,
**When** он применяется,
**Then** `conflict_json` содержит ровно полученный объект `MetadataConflict`
(`entityId`, `currentVersion`, `fields[]` с `path`/`base`/`local`/`remote`), без переименований и без
«нормализации»,
**And** состояние команды — `PARKED` (`CONFLICT` — статус результата, а не durable-состояние),
**And** последующие команды той же сущности не отправляются ни в этом батче, ни в следующих (AD-31),
**And** остальные команды батча применяются независимо: отклонение/конфликт одной команды не откатывает
независимые (контракт),
**And** конфликт читается после рестарта: `PARKED` + `conflict_json` на месте.

**AC6 — `REJECTED`: терминально, без откатa контента, с каскадом.**
**Given** результат `{ status: 'REJECTED', problem }`,
**When** он применяется,
**Then** state `REJECTED`, `problem` сохранён как есть; типизированный код берётся из `problem.code`; неизвестный
код — `Unsupported`, а не маппинг на известный (AD-38),
**And** контент не откатывается: `yjs_updates`/`yjs_snapshot`/`notes` не меняются, сущность помечается «не
сохранено» (состояние команды — единственный носитель),
**And** зависимые команды — все незавершённые команды той же сущности с большим `rowid` — становятся
`REJECTED` в той же транзакции, что и результат; их `problem` — исходный `problem` отвергнутой команды (одна
причина, а не выдуманная на каждую),
**And** `COMMAND_ID_REUSED` — терминальный `REJECTED` без ретрая: повтор с теми же байтами не выполняется,
**And** `problem.code` доступен экрану (S6/S8) без разбора `detail`.

**AC7 — Ретрай: только сеть, 429, 503 — и теми же байтами.**
**Given** сетевой отказ, `429` или `503`,
**When** выполняется повтор,
**Then** тело запроса побайтово то же (сравнение строк), `commandId` тот же, `attempts` инкрементирован ровно на
одну попытку,
**And** `Retry-After` важнее расчёта; иначе — задержка `nextDelayMs` (full jitter, база
`HTTP_BASE_DELAY_MS = 500`), попыток не больше `HTTP_MAX_ATTEMPTS = 3`; второго набора констант нет,
**And** по исчерпании попыток все строки батча возвращаются в `PENDING` с теми же байтами и `attempts`
сохранён; следующий триггер (S7) отправит их снова,
**And** прочие `4xx`, объявленные для push (`400`, `413`, `422`), не ретраятся: `413`/`422` — типизированный
терминальный отказ прогона без изменения outbox и без по-командных результатов (контракт даёт их только на
`200`); любой problem без `results` — типизированный отказ прогона, а не выдуманный результат команды,
**And** `401` обрабатывается клиентом один раз: single-flight refresh и одна переигровка с тем же телом; второй
`401` терминален,
**And** **Given** epoch сменился, пока ответ ехал, **Then** результат не применяется, строки остаются
`IN_FLIGHT` и нормализуются в `PENDING` на старте следующей сессии; payload не меняется.

**AC8 — Conformance и границы.**
**Given** полный прогон,
**When** гоняют гейты,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** фикстуры контракта `sync` исполняются: `APPLIED`/`CONFLICT`/`REJECTED`, `duplicate`, порядок результатов
(`src/test/contract/fixtures.test.ts` или отдельный тест на тех же данных),
**And** `contracts/` (включая 1.1.0), `ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts`, `src/protocol/`,
`package.json` — без diff; новых зависимостей нет,
**And** `pages`/`widgets` не импортируют `shared/lib`, `outbox` не импортирует `session` (порты), `realtime` не
участвует в push,
**And** в логах — `commandId`, `type`, `status`, `code`, длины; payload, текст заметки, base64, токен — никогда
(AD-39).

## Файлы/пути

- `src/shared/api/endpoints.ts` — `syncPaths.push = '/sync/push'` (путь берётся из контракта).
- `src/shared/api/types.ts` — алиасы `SyncCommand`, `SyncCommandResult`, `SyncPushResult`, `MetadataConflict`
  поверх `components['schemas']`; руками поля не переписываются.
- `src/shared/api/client.ts` — `pushSyncCommands({ payloads, signal })`: тело собирается из строк, разбор
  `results`, проверка формы; `Authorization` из сессии; без автоповтора POST.
- `src/shared/lib/sync/push.ts` — `runPush(ports)`: батч, тело, отправка, применение результатов, ретрай,
  epoch-гейт.
- `src/shared/lib/sync/outbox/repository.ts` — переходы `markInFlight`/`markApplied`/`markParked`/
  `markRejected`/`markPending`, каскад по `entity_id` и `rowid`.
- `src/shared/lib/sync/__tests__/push.test.ts` — AC1–AC7 на `FakeTransport` и настоящей SQLite.
- `src/shared/lib/sync/__tests__/pushCascade.test.ts` — каскад `REJECTED`.
- `src/shared/api/__tests__/client.test.ts` — путь, заголовки, тело, форма ответа.
- `src/test/contract/fixtures.test.ts` (или `src/test/contract/syncFixtures.test.ts`) — фикстуры `sync`.

**Где именно сегодняшнее поведение отсутствует (проверено по коду):**

- `src/shared/api/client.ts:128–180` — в `ApiClient` нет метода push; `createApiClient` не знает `/sync/push`.
- `src/shared/api/endpoints.ts:38–59` — только auth и projection; `/sync/*` нет.
- `src/shared/lib/sync/index.ts` — публикует только проекцию; push-модуля нет.
- `src/shared/lib/storage/migrations/*` — таблицы outbox нет (появляется в S2).
- `src/shared/api/retry.ts:39–41` — `shouldRetry` намеренно не ретраит POST; повтор push — решение движка
  синхронизации, а не клиента, и оно использует `nextDelayMs`/`isRetryableStatus`.

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/shared/lib/sync/__tests__/push.test.ts
npx vitest run src/shared/lib/sync/__tests__/pushCascade.test.ts
npx vitest run src/shared/api/__tests__/client.test.ts
npx vitest run src/test/contract
npx vitest run
npm run ci
```

Тело из сохранённых строк (обязан найти только сборку тела, без `JSON.stringify` команд):

```text
Select-String -Path src\shared\lib\sync\push.ts,src\shared\api\client.ts -Pattern 'commands|payload'
Select-String -Path src\shared\lib\sync\push.ts -Pattern 'JSON.parse|JSON.stringify'
```

Вторая команда обязана не находить ни одного `JSON.parse`/`JSON.stringify` над командами.

Диф границ:

```text
git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
```

## Вне объёма

Сессия и порядок (S7): push вызывается как шаг, а не как самостоятельная сессия. Pull и проекция (S4).
Барьер и purge (S5). Резолюция конфликта (S6) — здесь только `PARKED` и `conflict_json`; UI конфликта — S6.
Экранные кнопки (S8). Команды расписаний/occurrence (`Unsupported`). Новые состояния и колонки. Изменение
`shouldRetry` (GET-only) и политики повторов HTTP. Правки `contracts/`, spine, `transport.ts`,
`package.json`. Логирование payload.

## Ссылки на AD

- AD-7 — command/change репликация: `commandId`, атомарная страница pull, барьер generation; повтор — тот же
  `commandId` и те же байты.
- AD-29 — отправка и ретрай передают сохранённую строку; payload существующей команды не редактируется.
- AD-30 — одновременно не более одного push; батч не более 50; `duplicate` терминален как исходный;
  `COMMAND_ID_REUSED` — терминальный `REJECTED` без ретрая.
- AD-31 — `CONFLICT` сохраняется в `conflictJson`, команда `PARKED`, последующие команды сущности не
  отправляются; `REJECTED` не откатывает контент, сущность «не сохранено», зависимые команды тоже `REJECTED`.
- AD-38 — типизированные ошибки; неизвестный код — `Unsupported`; ретраи только сеть/429/503.
- AD-25 — состояние результата и каскад пишутся одной транзакцией; частичного применения батча нет.

## Задачи (чеклист)

- [ ] `syncPaths.push` и `ApiClient.pushSyncCommands`; тело из сохранённых строк.
- [ ] `runPush`: батч ≤50, single-flight, порядок результатов, `INVALID_SYNC_RESULT`.
- [ ] `APPLIED` меняет только outbox; проекция не выдумывается.
- [ ] `duplicate` терминален для всех трёх статусов.
- [ ] `CONFLICT` → `PARKED` + точный `conflict_json`; блокировка сущности.
- [ ] `REJECTED` → `REJECTED` + `problem`; каскад на зависимые команды; `COMMAND_ID_REUSED` без ретрая.
- [ ] Ретрай: те же байты, `nextDelayMs`/`HTTP_MAX_ATTEMPTS`, `Retry-After`; прочие 4xx терминальны.
- [ ] Epoch-гейт: результат старого поколения не применяется; строки нормализуются на старте.
- [ ] Фикстуры `sync` исполнены; `client.test.ts` и `push.test.ts` зелёные.
- [ ] Гейты 0; границы без diff; логи без payload. Коммит `feat(E6-S3): …` делает разработчик стори.

## Отчёт по сборке
