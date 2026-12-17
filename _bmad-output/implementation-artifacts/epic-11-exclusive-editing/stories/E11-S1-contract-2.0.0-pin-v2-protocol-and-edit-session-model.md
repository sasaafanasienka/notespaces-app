---
story: E11-S1
epic: E11
title: "Контракт 2.0.0, /v2, notespaces-yjs-v2 и модель сессии редактирования"
status: review
baseline_commit: "a3b048dea9af95184ce055ef7d322433d5527c96"
depends_on: []
external_dependencies:
  - "notespaces-backend/contracts/releases/2.0.0 (published release commit; currently in backend working tree)"
  - "notespaces-backend exclusive-editing implementation (edit lease, save, creation barrier, v2 realtime; working tree)"
ad: [AD-15, AD-27, AD-30, AD-33, AD-36, AD-38, AD-42, AD-45, AD-48, AD-56, AD-57, AD-58, AD-59]
requirements: [FR1, FR2, FR11, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, NFR11, NFR12, AR1, AR2, AR4, AR5, AR7, AR8, AR9, AR10, AR12, AR13, AR14, AR15, AR16, UX-DR16]
---

# E11-S1 — Контракт 2.0.0, `/v2`, `notespaces-yjs-v2` и модель сессии редактирования

## Цель

Закрепить в клиенте контрактный релиз `2.0.0` и убрать старую collaborative-модель записи на уровне контракта, API, протокола и чистой модели состояния. После этой стори клиент компилируется и проходит гейты на типах/фикстурах/кодеках `2.0.0`, говорит с note-scoped REST только через `/v2`, открывает сокет только как `notespaces-yjs-v2`, не отправляет Yjs-обновления как запись и имеет одну чистую модель режимов «просмотр/ожидание/редактирование/черновик», права, сохранённой версии и ошибок, на которую опираются S2–S8.

Стори не добавляет UI, не подключает сетевой lease и не реализует сохранение пакетом — это S2–S4. Она создаёт контрактный фундамент, на котором это можно делать без старых путей и без изобретённых имён.

## User story

Как участник NoteSpaces, я хочу, чтобы приложение работало только на новом контракте `2.0.0` с эксклюзивной моделью записи, чтобы ни один старый путь не мог обойти серверное право, а все экранные режимы и ошибки потом строились на одном типизированном источнике.

## Зависимости

**Внутренние (стори эпика):** нет — первая стори E11. **Внешние:** опубликованный релиз контракта `2.0.0` и backend-реализация исключительного редактирования в рабочем дереве.

### Внешняя зависимость

Блокирующая и **не клиентская задача**: в `notespaces-backend` должны быть доступны закоммиченный (опубликованный) релиз `contracts/releases/2.0.0/` и реализация исключительного редактирования в рабочем дереве (`edit-lease`, `save-note-content`, `complete-note-creation`, `note-actor-edit`, D1/DO-хранилище права, миграция `0016_exclusive_editing.sql`, `exclusive-editing-flow.mjs`). На момент нарезки релиз и реализация лежат в рабочем дереве backend незакоммиченными/untracked; клиентский пин возможен только по опубликованному релизу. Backend-код, контракт и backend-тесты этой стори не меняются.

## Acceptance Criteria

### AC1 — Пин контракта `2.0.0`

**Given** опубликованный релиз `notespaces-backend/contracts/releases/2.0.0/`,
**When** клиентский репозиторий пинит его,
**Then** в `contracts/releases/2.0.0/` лежат ровно артефакты релиза (`openapi.yaml`, `asyncapi.yaml`, `openapi.d.ts`, `sync-core.json`, `checksums.sha256`, `README.md`), `contracts/generated/openapi.d.ts` байт-идентичен релизному `openapi.d.ts`, `contracts/fixtures.yaml` — копия фикстур 2.0.0 (с собственным sha256 в `contracts/README.md`), а `contracts/README.md` содержит пин: релиз `2.0.0`, commit релиза backend, дату, checksums, хеш фикстур, sync-core `notespaces-yjs-v2`/`2.0.0`, `yjs 13.6.33`, `y-protocols 1.0.7`.
**And** `contracts/releases/1.1.0/` остаётся иммутабельной историей и ниоткуда в `src/` не импортируется; его файлы и golden-векторы не редактируются и не переинтерпретируются под v2.

**Given** `src/shared/config/__tests__/contractPin.test.ts`,
**When** запускается `npm run ci`,
**Then** тест проверяет release `2.0.0`, все четыре checksum-артефакта, байтовую идентичность generated types, хеш `contracts/fixtures.yaml`, `sync-core.json` (`contractVersion 2.0.0`, `syncCore.package notespaces-yjs-v2`, `syncCore.version 2.0.0`, `yjs 13.6.33`, `documentSchemaVersion 1`, `maxEncodedDocumentBytes 524288`, `editLeaseTtlSeconds 30`, `editLeaseHeartbeatSeconds 10`) и падает при подмене/правке любого из них.
**And** `src/shared/config/env.ts` объявляет `CONTRACT_VERSION = '2.0.0'` и минимальную поддерживаемую версию контракта (`MINIMUM_SUPPORTED_CONTRACT_VERSION = '2.0.0'`; имя константы — в одном месте, потребители импортируют его, литерал `'2.0.0'` в потребителях не дублируется); тест пина проверяет оба значения.

### AC2 — Origins и `/v2` для note-scoped API

**Given** `notespaces-backend/contracts/environments.yaml` 2.0.0 (`apiOrigin`, `apiV2Origin`, `realtimeOrigin`, `contractVersion`, `minimumSupportedVersion`),
**When** клиент собирается для закреплённой среды,
**Then** конфигурация задаёт: базовый origin для note-unrelated `/v1` API (`apiOrigin + /v1`), origin note-scoped `/v2` API (`apiV2Origin`), realtime origin (`realtimeOrigin`, заканчивается на `/v2/realtime`), issuer/audience из того же манифеста; переключателя среды в рантайме нет; комментарии/тесты ссылаются на релиз `2.0.0`.
**And** `src/shared/api/client.ts` умеет адресовать операцию к v1- или v2-origin по явному признаку (не по угадыванию пути); для всех note-scoped путей используется v2-origin, для `auth`, `workspaces`, `members`, `invitations`, `me` — v1-origin.

**Given** `src/shared/api/endpoints.ts` и тесты URL,
**When** вызывается любая note-scoped операция,
**Then** итоговый URL содержит ровно один `/v2` и не содержит `/v1`:
- список/создание заметок — `/v2/workspaces/{workspaceId}/notes`;
- заметка, restore, first-saved-version, lease, content, content/save, realtime-ticket, schedule, occurrences — под `/v2/notes/{noteId}…`;
- `PATCH` occurrence — `/v2/occurrences/{occurrenceId}`;
- sync — `/v2/sync/push` и `/v2/sync/pull`;
- realtime ticket/комната — через `websocketUrl` из ответа с проверкой хоста и пути закреплённой среды.

**And** в продовом коде и в `endpoints.ts` нет retired note-scoped v1-путей (`/v1/notes…`, `/v1/sync…`, `/v1/occurrences…`, `/v1/workspaces/{workspaceId}/notes`); старые URL-константы удалены или переадресованы на v2; тест явно доказывает отсутствие v1 note-путей в собранных путях.
**And** `RealtimeTicket` валидируется с `protocol = 'notespaces-yjs-v2'`; тикет, пришедший с `notespaces-yjs-v1`, отклоняется как `UNSUPPORTED_PROTOCOL`/несовместимый, а не переиспользуется; тикет по-прежнему не логируется и не попадает в ошибки.

### AC3 — Кодек `notespaces-yjs-v2`

**Given** `src/protocol/`,
**When** реализуется новое поколение протокола,
**Then** `SUB_PROTOCOL = 'notespaces-yjs-v2'`; кодек — чистый TypeScript без импортов React Native/Expo; lib0 varUint; поддержаны все кадры контракта `2.0.0`:
`0x00 SYNC` (y-protocols sync-v1 payload), `0x01 AWARENESS` (y-protocols awareness-v1, лимит 16 384), `0x02 DURABLE_STATE_VECTOR` (server→client), `0x03 PING/PONG`, `0x04 SAVE` (client→server; varUint length + UTF-8 JSON `SaveBatchRequest`), `0x05 SAVE_RESULT` (server→client; `SaveResultFrame`), `0x06 LEASE_STATE` (server→client; `LeaseStateFrame`), `0x07 SAVED_UPDATE` (server→client; `SavedUpdateFrame`), `0x7f ERROR` (server→client; `ProtocolError`).
**And** типы/поля JSON-кадров совпадают с `asyncapi.yaml` 2.0.0: `SaveBatchRequest { editSessionId, fence, baseSavedRevision, requestId, update }`, `SaveResultFrame { requestId, status: SAVED|REJECTED, savedRevision?, stateVector?, duplicate?, error? }`, `LeaseStateFrame { noteId, state: FREE|BUSY, lease, savedRevision, noteGeneration }`, `SavedUpdateFrame { noteId, savedRevision, update }`; `ProtocolError` содержит `code` из enum 2.0.0, `message`, `fatal`; неизвестный `code` не маппится в известный (типизированный несовместимый/`UNSUPPORTED_PROTOCOL` исход).

**Given** `contracts/fixtures.yaml` 2.0.0 `exclusiveEditing.realtimeV2Frames`,
**When** исполняется conformance,
**Then** четыре hex-вектора (`lease state free`, `save result rejected lease not held`, `client save batch`, `synced viewer update`) кодируются/декодируются байт-в-байт и round-trip стабилен; `maxInboundFrameBytes 1 048 576`, `maxEncodedUpdateBytes 921 600`, `maxEncodedDocumentBytes 524 288`, `maxAwarenessBytes 16 384`, `maxConnectionsPerUserPerNote 5` берутся из одного контрактного/конфигурационного источника, дублей чисел в потребителях нет.
**And** старые golden-векторы/фикстуры `1.1.0` не переписываются; тесты старых кодов/кадров не притворяются тестами v2; для v2 golden-набор — из контракта 2.0.0.

### AC4 — v1 note-scoped пути и collaborative-запись отключены

**Given** retired `1.1.0` note-scoped поверхность и `notespaces-yjs-v1`,
**When** клиент работает на `2.0.0`,
**Then** клиент не подключается с `notespaces-yjs-v1`, не отправляет `SYNC UPDATE`/step-2 как запись, не вызывает `resendPendingTail` с отправкой кадров и не использует старые note-scoped `/v1`-пути; единственный исходящий sync-кадр клиента при подключении — `sync-step-1` (просмотр), а `SAVED_UPDATE` — единственный realtime-путь получения сохранённого обновления контента (начальное сохранённое состояние по-прежнему читается через bootstrap `GET /v2/notes/{noteId}/content`).
**And** локальные правки по-прежнему durable пишутся в `yjs_updates` (`acked = 0`), но не уходят в сеть по одной; локальный хвост и `yjs_snapshot` не удаляются и не «компактятся» по факту отправки; существующие правила компакции по DV (AD-34 + Q1), `acked=0` и delete-set остаются.
**And** HTTP `426 UPGRADE_REQUIRED` и протокольные `UPGRADE_REQUIRED`/`UNSUPPORTED_PROTOCOL`/закрытие `4003` — типизированные неретраибельные терминальные исходы, не маппятся на lease-ошибки и не запускают бесконечный retry; `Problem.code = UPGRADE_REQUIRED`/`UNSUPPORTED_PROTOCOL` входит в `ProblemCode`/`PROBLEM_CODES` 2.0.0 и разбирается как `problem`-ошибка; неизвестный код по-прежнему `UNSUPPORTED`.

**Given** существующие тесты отправки/переотправки локальных апдейтов и `FakeWebSocket`/loopback,
**When** они обновляются под v2,
**Then** тесты доказывают: без подтверждённого права/без save-пакета ни один байт Yjs-обновления не уходит в сокет; попытка старого пути не предусмотрена API; получатель `SAVED_UPDATE` получает только сохранённое; старые ожидания переписаны явно и с причиной в отчёте стори (не ослаблены).

### AC5 — Generated types и типизированные контрактные ошибки

**Given** `contracts/generated/openapi.d.ts` 2.0.0,
**When** клиент экспортирует типы поверх него (`src/shared/api/*`),
**Then** доступны типы схем 2.0.0: `EditLease`, `LeaseRequest`, `RenewLeaseRequest`, `ReleaseLeaseRequest`, `LeaseGrantResult`, `LeaseObservation`, `FirstSavedVersionRequest`, `FirstSavedVersionResult`, `SaveNoteContentRequest`, `SaveContentResult`, `EditContext`, `CreateNoteRequest`, `NoteContent` с `savedRevision`; локальные api-типы — алиасы/надстройки над `components['schemas'][…]`, поля не переписаны руками.
**And** `ProblemCode`/`PROBLEM_CODES` покрывают enum `2.0.0`, включая `LEASE_BUSY`, `LEASE_NOT_HELD`, `LEASE_EXPIRED`, `LEASE_RELEASED`, `LEASE_STALE_FENCE`, `SAVED_REVISION_CONFLICT`, `NOTE_BUSY`, `NOTE_DELETED`, `NOTE_GENERATION_STALE`, `NOTE_NOT_READY`, `ACCESS_REVOKED`, `SESSION_REVOKED`, `DOCUMENT_SCHEMA_INVALID`, `MESSAGE_TOO_LARGE`, `UPGRADE_REQUIRED`, `UNSUPPORTED_PROTOCOL`; тест `errors.test.ts` доказывает полноту union и разбор каждого кода; неизвестный код по-прежнему даёт `UNSUPPORTED` и сохраняется в `raw`.
**And** `RealtimeTicket`/`NoteContent`/`Note` валидаторы учитывают новые поля/значения (`Note.lifecycle` включает `CREATING`; клиентский `NOTE_LIFECYCLES`/маппинг не превращает `CREATING` в `UNSUPPORTED`; обычный список/корзина по-прежнему показывают только `READY`/`TOMBSTONED` и скрывают `CREATING`), `NoteContent.savedRevision` читается и доступен потребителям.
**And** классификация ошибок: `lease`-коды, `SAVED_REVISION_CONFLICT`, `NOTE_BUSY`, `NOTE_GENERATION_STALE`, `ACCESS_REVOKED`, `SESSION_REVOKED`, `UPGRADE_REQUIRED`, `UNSUPPORTED_PROTOCOL`, schema/limit, retryable (network/429/503) различаются типом; ветвление только по `code`, не по `detail`; для тикет-провайдера `UPGRADE_REQUIRED`/`UNSUPPORTED_PROTOCOL` не считаются `readOnly`/retryable.

### AC6 — Чистая модель сессии редактирования (без UI и без сети)

**Given** новый чистый модуль модели (например, `src/entities/note/model/editSessionState.ts`; имя файла — в рамках entities/note, без React/RN/SQLite/сети/таймеров),
**When** модель получает события и серверные состояния,
**Then** она описывает как минимум:
- режим: `view | requesting | editing | draft` (плюс отдельный технический read-only не выражается как редактируемый режим);
- наблюдение права: `unknown | free | busy` + держатель (`holderUserId`, `editSessionId`, `expiresAt`) из `LeaseObservation`/`LeaseStateFrame`;
- подтверждённый grant: `editSessionId`, `fence`, `expiresAt`, `holderUserId`, `noteGeneration`;
- `savedRevision` (число или `null` до загрузки) и `saveStatus`: `saved | saving | unsaved | draft | failed`;
- типизированные причины (`LEASE_BUSY`, `LEASE_NOT_HELD`, `LEASE_EXPIRED`, `LEASE_RELEASED`, `LEASE_STALE_FENCE`, `SAVED_REVISION_CONFLICT`, `NOTE_BUSY`, `NOTE_DELETED`, `NOTE_GENERATION_STALE`, `ACCESS_REVOKED`, `SESSION_REVOKED`, `UPGRADE_REQUIRED`, `UNSUPPORTED_PROTOCOL`, `DOCUMENT_SCHEMA_INVALID`, `MESSAGE_TOO_LARGE`, `SERVICE_UNAVAILABLE`, `UNSUPPORTED`) и производные state-переходы;
- `editAction` (label/enabled/disabledReason/testID-ключ для будущего UI) и `busyReason` (`who` → «Edited by {who}» / «Open on another device» / pending) без литералов и без импорта UI;
- `canEdit` (только `view` и наблюдение не busy, либо `draft` по явному действию), `canInput` (только подтверждённый grant в `editing` или явный `draft`), `canPublish` (только `editing` с подтверждённым grant/fence), `needsCopy` для `SAVED_REVISION_CONFLICT`/потери права.
**And** модель не вычисляет TTL/истечение из собственных часов (`Date.now`/таймеры/`expiresAt - now` как источник права отсутствуют): она принимает уже серверное/контроллерное состояние и `expiresAt` только как данные для отображения; `editing` невозможен без подтверждённого grant; `draft` не даёт `canPublish`; технический read-only не даёт Edit.
**And** модель не импортирует `realtime`, `sync`, `storage`, `content` (или их порты) и не знает про awareness/число клиентов; для будущих UI-строк она возвращает ключи `COPY`/словаря, а не русские/английские литералы в разметке (тексты будут добавлены в S2–S7).

### AC7 — Границы, промежуточное состояние и гейты

**Given** объём S1,
**Then** UI, lease-сеть, save-пакет и сохранение ещё не подключены: экран заметки до S2 сохраняет текущую разметку/поведение монтирования редактора, но сетевой публикации локальных правок больше нет (она появится в S4 как save-пакет); это осознанное промежуточное состояние, оно названо в отчёте стори и не маскируется тестами; gates зелёные.
**And** `package.json` не получает новых runtime-зависимостей; `contracts/` (кроме добавления релиза `2.0.0`, обновления `generated/openapi.d.ts`, `fixtures.yaml`, `README.md`), `notespaces-backend`, `ARCHITECTURE-SPINE.md`, PRD, UI-спеки и proposal не изменяются; `src/protocol` остаётся чистым TS; `pages`/`widgets` не импортируют `shared/lib`.
**And** обновлены/добавлены тесты: `contractPin.test.ts`, `src/shared/api/__tests__/*` (URLs `/v2`, отсутствие v1, разбор новых ошибок/ticket), `src/protocol/__tests__/*` (v2 frames/hex/лимиты/направления/неизвестные коды), `src/entities/note/model/__tests__/editSessionState.test.ts`, `src/shared/config/__tests__/*` (origins/version); старые 1.1.0-ожидания переписаны/удалены с причиной и перечислены в отчёте.
**And** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — exit 0; в логах/evidence нет контента/тикетов/токенов/байтов.

## Файлы/пути

- `contracts/releases/2.0.0/*` — новые файлы релиза (копия из опубликованного релиза backend), `contracts/generated/openapi.d.ts` — новый сгенерированный файл 2.0.0, `contracts/fixtures.yaml` — фикстуры 2.0.0 (копия байтов коммита backend), `contracts/README.md` — пин, дата, commit, hashes, sync-core 2.0.0; `contracts/releases/1.1.0/**` — без изменений.
- `src/shared/config/env.ts` — `CONTRACT_VERSION 2.0.0`, минимальная версия, origins (`v1` retained, `v2` note-scoped, realtime `/v2/realtime`), issuer/audience из manifest; `src/shared/config/realtime.ts` — реэкспорт новых лимитов/субпротокола/параметров lease из контрактного источника (без дублирующих литералов).
- `src/shared/config/__tests__/contractPin.test.ts` — пин 2.0.0 и проверки; `src/shared/config/__tests__/*` — origins/версии.
- `src/shared/api/contract.ts` — реэкспорт generated types (без ручных полей); `src/shared/api/types.ts` — типы схем/ProblemCode/NoteContent/Lease/FirstVersion/EditContext поверх 2.0.0; `src/shared/api/errors.ts` — enum `PROBLEM_CODES` 2.0.0, классификация lease/upgrade/unsupported, `UNSUPPORTED` для неизвестного; `src/shared/api/endpoints.ts` — note-scoped пути `/v2`, retained `/v1`; `src/shared/api/client.ts` — v1/v2 origins, обновлённые валидаторы `Note`/`NoteContent`/`RealtimeTicket`/`Problem`, новые note-scoped пути существующих операций (list/content/ticket/sync/occurrences); `src/shared/api/__tests__/*`.
- `src/protocol/frames.ts`, `src/protocol/protocolError.ts`, `src/protocol/limits.ts`, `src/protocol/durableStateVector.ts`, `src/protocol/sync.ts`, `src/protocol/awareness.ts`, `src/protocol/ping.ts`, `src/protocol/closeCodes.ts`, `src/protocol/index.ts` — v2-кодек/лимиты/закрытия/ошибки; `src/protocol/golden/vectors.ts` — 2.0.0-векторы из фикстур; `src/protocol/__tests__/*` — v2 conformance/направления/лимиты/неизвестное.
- `src/shared/lib/realtime/engine.ts`, `handshake.ts`, `socket.ts`, `closeCodes.ts`, `index.ts` — `notespaces-yjs-v2`, sync-step-1 только на просмотр, без отправки update/step-2 как записи, декодирование `LEASE_STATE`/`SAVED_UPDATE` в события движка (применение — S3/S4), закрытие 4003/426 terminal; `src/shared/lib/realtime/__tests__/*`.
- `src/shared/lib/content/tail/outgoing.ts`, `resend.ts`, `incoming.ts`, `src/shared/lib/content/*` — удаление/отключение отправки локальных апдейтов по одному и `resendPendingTail` как сетевой записи; локальный durable-хвост и компакция не меняются; `src/shared/lib/content/**/__tests__/*` — обновление ожиданий.
- `src/entities/note/model/editSessionState.ts` — новая чистая модель; `src/entities/note/index.ts` — публичные типы/функции модели; `src/entities/note/model/__tests__/editSessionState.test.ts`.
- `src/shared/lib/storage/repositories/*` (если нужно для `CREATING`/`savedRevision` в NoteContent-типах: только типы/маппинг, без новой миграции в S1; хранилище `savedRevision` — S4) и тесты маппинга.
- Отчёт стори: `_bmad-output/implementation-artifacts/spec-e11-s1-*.md` (по процессу, если ведётся) или раздел в evidence; записи о переписанных ожиданиях.

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/shared/config
npx vitest run src/shared/api
npx vitest run src/protocol
npx vitest run src/shared/lib/realtime
npx vitest run src/shared/lib/content
npx vitest run src/entities/note/model
npx vitest run
npm run ci
```

Пин и cutover:

```text
Get-Content contracts/releases/2.0.0/checksums.sha256
Get-ChildItem contracts/releases/1.1.0 | Select-Object Name,Length
Select-String -Path src\shared\api\endpoints.ts,src\shared\api\client.ts -Pattern "/v1/notes|/v1/sync|/v1/occurrences|/v1/workspaces/.*/notes"
Select-String -Path src\protocol\*.ts,src\shared\lib\realtime\*.ts -Pattern "notespaces-yjs-v1"
```

Первые две команды — проверка иммутабельности истории; две последние не должны находить рабочих v1 note-путей/субпротокола (допустимы только явные исторические/страж-комментарии, перечисленные в отчёте).

Протокол:

```text
npx vitest run src/protocol/__tests__/contractFrames.test.ts src/protocol/__tests__/goldenVectors.test.ts --reporter=verbose
npx vitest run src/shared/api/__tests__/contractFixtures.test.ts --reporter=verbose
```

Гейты и границы:

```text
git diff --stat -- contracts/releases/1.1.0 ARCHITECTURE-SPINE.md _bmad-output/planning-artifacts/PRD.md _bmad-output/planning-artifacts/architecture _bmad-output/specs
git diff --stat -- package.json
npm run ci
```

Ожидаемо: `1.1.0`, архитектура, PRD, UI-спеки — без diff; `package.json` — без новых зависимостей; гейты — 0.

## Границы стори и промежуточное состояние

- **Входит:** пин `2.0.0` и фикстур; origins/конфигурация; generated types и типизированные ошибки; v2-кодек/лимиты/закрытия; перевод существующих note-scoped вызовов на `/v2`; удаление v1 note-путей и отправки локальных Yjs-апдейтов как записи; чистая модель режимов/права/сохранения; обновление тестов под v2.
- **Не входит (следующие стори):** UI-режимы/шапка/просмотр по умолчанию (S2); сетевой acquire/release, heartbeat, наблюдение, гонка (S2/S3); save-пакет, `savedRevision` в хранилище, автосохранение, статусы (S4); чек-лист/расписание под правом (S5); создание/удаление (S6); офлайн-копия и миграция (S7); снятие peer-политики и collaborative-тестов, приёмка/отчёт (S8).
- **Промежуточное состояние:** до S4 локальные правки накапливаются durable и не публикуются; до S2 экран ещё использует старую разметку `editable`, но сетевой записи через неё нет. Это не релизное состояние; оно должно быть явно указано в отчёте стори.

## Вне объёма

Backend-код, контракт, backend-миграции и backend-тесты; изменение `ARCHITECTURE-SPINE.md`, `Architecture.md`, общего PRD, `epic-10-collaboration`, UI-спек и proposal; новые экраны/маршруты/таббар; новый state-менеджер/редактор/UI-кит/зависимость; возврат совместной правки, awareness-политики, peer-guard, merge, серверного черновика/истории версий; реализация UI-режимов, lease-сети, save-пакета и офлайн-копии в этой стори; изменение исторических golden/фикстур `1.1.0`.

## Ссылки на AD

- **AD-15** — контракт как релиз, пин/immutability; generated types — источник.
- **AD-27** — `Y.Doc`/мост остаются владельцем контента; меняется только сетевой путь публикации.
- **AD-30** — порядок сессии сохраняется; новая модель не добавляет второго оркестратора.
- **AD-33** — один сокет, назначенные коды; комната/тикет — просмотр, не запись; v2-субпротокол.
- **AD-36** — epoch/generation; тикет не логируется.
- **AD-38** — типизированные коды, неизвестное — `Unsupported`, без ветвления по тексту.
- **AD-42** — кодек — чистый TS; новые golden-векторы 2.0.0, старые 1.1.0 — история.
- **AD-45** — среды/источники из `environments.yaml`, минимальная версия, сборка без рантайм-переключателя.
- **AD-48** — lease-операции онлайн вне outbox (подключение — S2/S3); создание остаётся в outbox.
- **AD-56/AD-57/AD-58** — право, просмотр/сохранённая версия, офлайн-черновик/конфликт; S1 закладывает типы и модель, поведение — S2–S7.
- **AD-59** — `2.0.0`, `/v2`, единый cutover, retire v1 note-scoped и `notespaces-yjs-v1`.

## Задачи (чеклист)

- [x] Скопировать/запинить релиз `2.0.0`, фикстуры и generated types; обновить `contracts/README.md` и `contractPin.test.ts`.
- [x] Обновить `env.ts`/realtime-конфиг: origins, версия, минимальная версия, контрактные числа из `sync-core`/фикстур.
- [x] Перевести `shared/api` на v1/v2 origins, новые generated types, `ProblemCode`/ошибки, валидаторы `Note`/`NoteContent`/`RealtimeTicket`, `/v2` note-scoped пути; удалить v1 note-пути.
- [x] Реализовать v2-кодек, лимиты, закрытия, `SAVE`/`SAVE_RESULT`/`LEASE_STATE`/`SAVED_UPDATE`, conformance-векторы, направления/ошибки.
- [x] Отключить v1-субпротокол и отправку Yjs-апдейтов как записи; оставить durable-хвост, компакцию и обновиться тестами.
- [x] Реализовать чистую `editSessionState` (режимы/наблюдение/grant/savedRevision/saveStatus/причины/`editAction`/`can*`/`needsCopy`) и тесты переходов; без `Date.now`, сети, React, awareness.
- [x] Обновить/добавить тесты URL, типов, ошибок, v2-кадров, пина, модели; переписанные старые ожидания — в отчёт с причиной.
- [x] Проверить отсутствие v1 note-путей/«рабочих» ссылок на `notespaces-yjs-v1`, отсутствие новых зависимостей и изменений запрещённых артефактов; гейты 0.
- [ ] Коммит `feat(E11-S1): …` (делает разработчик; нарезка коммитит только документы).

## Implementation Notes (E11-S1)

**Статус.** Реализация S1 завершена, гейты зелёные (`npm run ci`: typecheck + oxlint + steiger +
vitest). Статус — `review`, потому что AC1 в части **публикации** релиза backend ещё не выполнен:
`contracts/releases/2.0.0/` скопирован из рабочего дерева `notespaces-backend` без изменений,
checksums/фикстуры/типы проверены, но commit публикации релиза `2.0.0` в backend не создан.
Это единственное внешнее расхождение; commit hash в `contracts/README.md` не выдуман и помечен
как `pending publication`.

**Что сделано.**
- Контракт: релиз `2.0.0` (6 файлов) и `contracts/generated/openapi.d.ts`, `contracts/fixtures.yaml`
  2.0.0 (LF, sha256 зафиксирован), `contracts/README.md` с пином и pending-publication;
  `contracts/releases/1.1.0/` не изменялся. `contractPin.test.ts` проверяет 4 checksum,
  байтовую идентичность типов, sha256 фикстур, sync-core и неизменность истории 1.1.0.
- Конфиг: `CONTRACT_VERSION`/`MINIMUM_SUPPORTED_CONTRACT_VERSION` = `2.0.0`, `API_ORIGIN` (retained
  `/v1`), `API_V2_ORIGIN` (`/v2`), `REALTIME_ORIGIN` (`/v2/realtime`); TTL 30/ heartbeat 10 из
  sync-core в одном месте; автосохранение 1000/5000 мс заведено в конфиге для S4.
- API: `send` выбирает origin по явному `api: 'v1' | 'v2'`; note-scoped операции (content, notes,
  ticket, sync push/pull, occurrences) идут на `/v2`; `ProblemCode`/`PROBLEM_CODES` 2.0.0 (36 кодов),
  `classifyProblemCode`/`classifyApiError`, типы lease/first-version/EditContext, `NoteContent`
  требует `savedRevision`; ticket принимает только `notespaces-yjs-v2` и проверяет хост и путь
  `/v2/realtime`.
- Протокол: `notespaces-yjs-v2`; кадры `0x00…0x07, 0x7f`, JSON-кадры с varUint длиной; 20 кодов
  `ProtocolError`; close code `4003` → `UPGRADE_REQUIRED` (terminal); golden-векторы из
  `exclusiveEditing.realtimeV2Frames`; лимит `maxSaveUpdateBase64Chars` 699052 в `limits.ts`.
- Realtime: движок больше не имеет `sendUpdate` и не шлёт SYNC update/step-2; `LEASE_STATE`,
  `SAVE_RESULT`, `SAVED_UPDATE` доставляются в опциональные порты (реализация S3/S4);
  `UPGRADE_REQUIRED`/`UNSUPPORTED_PROTOCOL` терминальны.
- Контент: `commitLocalUpdate` пишет только durable-строку (`sent: false`, порт `send` не
  вызывается); `resendPendingTail` больше не шлёт SYNC-кадры и возвращает остаток; durable-хвост,
  `acked=0`, delete-set и компакция по DV сохранены. Обработчик `SAVED_UPDATE`/save-пакет — S4.
- Модель: `src/entities/note/model/editSessionState.ts` — режимы view/requesting/editing/draft,
  наблюдение free/busy/unknown, grant, savedRevision, saveStatus, типизированные причины,
  `editAction`, `busyReason`, `canEdit`/`canInput`/`canPublish`/`needsCopy`; без сети, таймеров,
  `Date.now`, React, awareness. Публичный API — `src/entities/note/index.ts`.
- Маппинг `NoteLifecycle` знает `CREATING`, список/корзина по-прежнему выбирают только
  `READY`/`TOMBSTONED`.

**Переписанные ожидания (с причиной).**
- `src/protocol/__tests__/{frames,errors,limits,goldenVectors}.test.ts` — v2-кодек, 20 кодов, 9 close
  codes, golden-векторы 2.0.0 вместо самоснятых 1.1.0; удалены ожидания SYNC-отправки.
- `src/shared/lib/realtime/__tests__/{engine,epoch,closeCodes}.test.ts` — `sendUpdate` удалён по
  AD-59; `4003` теперь `UPGRADE_REQUIRED`, а не unknown; проверки «доставки локального SYNC».
- `src/shared/lib/content/tail/__tests__/{resend,ordering,localEditMeasurements}.test.ts`,
  `content/checklist/__tests__/edit.test.ts`, `entities/note/model/__tests__/{noteSession,useChecklistEditor}.test.ts`,
  `test/local-edit/*`, `protocol/__tests__/limits.test.ts` — локальная правка durable и не
  публикуется SYNC-кадром (S1); `sent` стал `false`, кадров записи нет.
- `src/test/epic10/endToEnd.test.ts` и `support.ts` **удалены**: сценарий доказывал старую
  collaborative/awareness-модель (доставка SYNC-правок, peer-guard, коллизии), которая снята S1/S8;
  новый двухклиентский harness — S8.
- `src/test/epic9/endToEnd.test.ts` — убраны ожидания SYNC-переотправки и ассерты «кадр ушёл»;
  durable-хвост, компакция по DV, входящий апдейт и recurring-путь сохранены.
- `src/test/epic10Boundaries.test.ts` — список файлов awareness обновлён (golden vectors больше не
  упоминают awareness); `src/test/__tests__/checklistLimits.test.ts` — `sent: false`;
  `src/test/contract/yjsSchemaFixtures.test.ts` — durable-коммит без кадра.
- `src/shared/config/__tests__/{contractPin,realtimeConfig,content}.test.ts`,
  `src/shared/api/__tests__/*` — origin `/v2`, путь realtime, `savedRevision` в телах контента,
  новые коды ошибок и v2-классификация.
- `assets/editor/editor-web.bundle.ts` пересобран (`npm run editor:build`): в бандл входит
  `protocol/limits.ts` с новым лимитом; детерминизм-тест зелёный.

**Промежуточное состояние.** После S1 приложение компилируется и читает/пишет локально durable,
но lease/save-пакет/UI-режимы ещё не подключены (S2–S4): локальные правки не публикуются.
Это ожидаемое промежуточное состояние, зафиксированное в плане нарезки.

**Проверки.** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`,
`npm run ci` — exit 0; 268 test files / 3729 tests (на момент прогона S1). Evidence:
`_bmad-output/implementation-artifacts/evidence/E11-S1-gates.txt`.
