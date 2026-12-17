---
type: epic-context
status: final
epic: 11
epic_id: E11
project: notespaces-app
date: "2026-12-16"
baseline:
  app_commit: "a3b048dea9af95184ce055ef7d322433d5527c96"
  backend_head: "73685e73debbcd97319286d8c37c24808d98e005"
  backend_worktree: "exclusive editing changes are uncommitted in the working tree; contracts/releases/2.0.0/ is untracked"
---

# Epic 11 — Context для реализации

## 1. Зачем нужен этот файл

Нарезка Epic 11 сделана на основе утверждённого Sprint Change Proposal и обновлённых артефактов. Здесь собрано то, что нужно разработчику до чтения полных стори: словарь, фактический контракт `2.0.0`, состояние кода и границы, которые нельзя переоткрывать.

## 2. Источники истины и порядок приоритета

1. **Контракт `2.0.0`** — `notespaces-backend/contracts/releases/2.0.0/{README.md,openapi.yaml,asyncapi.yaml,sync-core.json,checksums.sha256}`. Имена операций, полей, кадров, кодов и лимитов — только отсюда.
2. **Архитектура** — `ARCHITECTURE-SPINE.md` (AD-56–AD-59 и поправки к AD-27/28/30/31/33/34/42/44/48/49/54; производный `Architecture.md`).
3. **Sprint Change Proposal 2026-12-16** — утверждённые решения, §3.3, §4.4, §4.5, §5.3.
4. **UX-спека** — `_bmad-output/specs/spec-notes-pages-redesign/{SPEC.md,header-contract.md,page-layouts.md,stories.yaml}`; UI-стори 5–8 — согласуемые срезы.
5. **PRD эпика и epics.md** — эта нарезка.
6. **Код клиента** — только как фактическое состояние; имена из контракта не переписываются по коду.

При расхождении: контракт `2.0.0` → spine → proposal → UX-спека → нарезка. Если код противоречит контракту, правится код, а не контракт.

## 3. Словарь

- **Edit lease (право записи)** — ограниченное серверным временем эксклюзивное право одной сессии редактирования на одну заметку. Не равно workspace authorization lease (5 с) и realtime-тикету.
- **fence** — монотонный per-note токен; каждый новый grant получает больший fence; старый fence отклоняется после release/expiry/handover/revocation.
- **editSessionId** — ULID сессии редактирования, создаётся клиентом на попытку входа и входит в lease-запросы и save-пакет.
- **savedRevision** — серверная ревизия сохранённого контента, монотонна в пределах `noteGeneration`; принадлежит note actor.
- **saved version** — версия, принятая сервером как сохранение; наблюдатели получают только её.
- **локальный черновик** — durable неподтверждённый хвост (`yjs_updates`) или локальная правка без подтверждённого права; не виден другим и не резервирует заметку.
- **save batch** — префикс неподтверждённого хвоста + `editSessionId`, `fence`, `baseSavedRevision`, `requestId`, `update` (base64).
- **режим просмотра** — продуктовый режим открытой заметки без записи; **технический read-only** (схема, доступ, предел) — отдельное состояние, не получающее действие «Редактировать».
- **CREATING** — скрытое состояние новой заметки до первой сохранённой версии создателя; другие её не видят/не занимают/не удаляют.

## 4. Фактический контракт `2.0.0`

### 4.1 REST

- Base: note-scoped поверхность — `/v2`; note-unrelated API остаются `/v1` (`auth`, `workspaces`, `members`, `invitations`, `/me`) и не дублируются.
- Операции: `POST /v2/workspaces/{workspaceId}/notes`, `GET /v2/workspaces/{workspaceId}/notes`, `GET/DELETE /v2/notes/{noteId}`, `POST /v2/notes/{noteId}/restore`, `POST /v2/notes/{noteId}/first-saved-version`, `GET /v2/notes/{noteId}/lease`, `POST .../lease/{acquire,renew,release}`, `GET /v2/notes/{noteId}/content`, `POST /v2/notes/{noteId}/content/save`, `POST /v2/notes/{noteId}/realtime-ticket`, `PUT/DELETE /v2/notes/{noteId}/schedule` (с `X-Edit-Session`, `X-Edit-Fence`), `GET /v2/notes/{noteId}/occurrences`, `PATCH /v2/occurrences/{occurrenceId}` (вне lease), `POST /v2/sync/push` (с `editContexts` вне неизменяемого тела команд), `GET /v2/sync/pull`.
- Тела: `LeaseRequest { editSessionId, requestId? }`, `RenewLeaseRequest { editSessionId, fence, requestId? }`, `ReleaseLeaseRequest { editSessionId, fence }`, `LeaseGrantResult { lease, duplicate }`, `LeaseObservation { noteId, state, lease, savedRevision, noteGeneration, serverTime }`, `FirstSavedVersionRequest { editSessionId, requestId, update }`, `SaveNoteContentRequest { editSessionId, fence, baseSavedRevision, requestId, update }`, `EditContext { noteId, editSessionId, fence }`.
- `EditLease`: `noteId`, `fence`, `holderUserId`, `editSessionId`, `noteGeneration`, `workspaceAuthorizationEpoch`, `acquiredAt`, `expiresAt`.
- `Note.lifecycle` теперь включает `CREATING`; `CreateNoteRequest` требует `id`, `type`, `contentSchemaVersion`, опционально `schedule`.
- `Problem.code` включает lease-коды, `SAVED_REVISION_CONFLICT`, `NOTE_BUSY`, `NOTE_DELETED`, `NOTE_GENERATION_STALE`, `NOTE_NOT_READY`, `ACCESS_REVOKED`, `SESSION_REVOKED`, `DOCUMENT_SCHEMA_INVALID`, `MESSAGE_TOO_LARGE`, `UPGRADE_REQUIRED`, `UNSUPPORTED_PROTOCOL` и существующие коды.
- `UPGRADE_REQUIRED` для retired v1 note-путей — 426, non-retryable, не lease-ошибка.
- `PATCH_OCCURRENCE` вне lease. `PUT_SCHEDULE`/`DELETE_SCHEDULE` и checklist/marks/order — под правом.

### 4.2 Realtime `notespaces-yjs-v2`

Кадры (lib0 varUint frameType + payload):

| Код | Направление | Смысл |
| --- | --- | --- |
| `0x00` SYNC | оба | view sync; сервер отвечает step-2 + `DURABLE_STATE_VECTOR`; клиентский SYNC update/step-2 — не запись, отклоняется `WRITE_REQUIRES_SAVE` |
| `0x01` AWARENESS | оба | эфемерный, не авторизация, не персистится, ≤16 KiB |
| `0x02` DURABLE_STATE_VECTOR | server→client | durable state vector сохранённого контента |
| `0x03` PING/PONG | оба | эхо payload |
| `0x04` SAVE | client→server | `SaveBatchRequest` JSON (varUint length + UTF-8) |
| `0x05` SAVE_RESULT | server→client | `SaveResultFrame` JSON: `SAVED` (+`savedRevision`, `stateVector`) или `REJECTED` (+`error.code`, `fatal`) |
| `0x06` LEASE_STATE | server→client | `LeaseStateFrame` JSON: `FREE/BUSY`, holder/expiry, `savedRevision`, `noteGeneration` |
| `0x07` SAVED_UPDATE | server→client | `SavedUpdateFrame` JSON; broadcast только после durable commit |
| `0x7f` ERROR | server→client | `ProtocolError` JSON, fatal закрывает сокет |

- Субпротокол: `notespaces-yjs-v2`; `sync-core.json`: contractVersion `2.0.0`, yjs `13.6.33`, y-protocols `1.0.7`, schema v1, document 524288, update 921600, TTL 30 с, heartbeat 10 с, серверное время.
- Закрытия: 1000, 1002, 1008, 1009, 1011, 1013, 4001, 4002, 4003 (retired/unsupported protocol/upgrade — non-retryable).
- Лимиты: frame 1 048 576, update 921 600, awareness 16 384, document 524 288, connections per user/note 5.
- `notespaces-yjs-v1` и старые коды не переинтерпретируются. Golden-векторы 1.1.0 остаются историей, новые — в `fixtures.yaml` 2.0.0 (`exclusiveEditing.realtimeV2Frames`).

### 4.3 Фикстуры и conformance 2.0.0

`contracts/fixtures.yaml` 2.0.0 содержит `exclusiveEditing`: lease-параметры, creationBarrier, savedVersion, outcomes (autoRetry false), retiredV1, realtimeV2Frames (hex-векторы). `openapi.yaml`/`asyncapi.yaml`/`openapi.d.ts`/`sync-core.json` — в релизе. `checksums.sha256` — пин. `fixtures.yaml` в релиз не входит; клиент пинит его собственную копию по sha256.

## 5. Фактическое состояние клиента (baseline `a3b048d`)

- Контракт: `contracts/releases/1.1.0/`, `contracts/generated/openapi.d.ts` 1.1.0, `contracts/fixtures.yaml` 1.1.0; `src/shared/config/env.ts` — `API_ORIGIN` с `/v1`, `REALTIME_ORIGIN` `/v1/realtime`, `CONTRACT_VERSION = '1.1.0'`.
- API: `src/shared/api/{client,endpoints,errors,types,transport}.ts`; один `apiOrigin` на все пути; note-scoped пути собираются без `/v2` (база — `/v1`); `ProblemCode` — enum 1.1.0.
- Протокол: `src/protocol/*` — только `notespaces-yjs-v1` (SYNC/AWARENESS/DURABLE_STATE_VECTOR/PING/ERROR), `SUB_PROTOCOL` = `notespaces-yjs-v1`.
- Realtime: `src/shared/lib/realtime/{engine,awareness,handshake,closeCodes,...}.ts`; движок отправляет локальные Yjs-апдейты через `sync UPDATE`; awareness публикуется после sync-step-1 (из E10-S2); `getAwareness` используется для peer policy.
- Контент: `src/shared/lib/content/{bootstrap,tail/*,checklist/*,document/*,compaction/*}`; `commitLocalUpdate` персистит `yjs_updates`, затем отправляет кадр через realtime; `resendPendingTail` переотправляет неподтверждённый хвост; компакция по DV (AD-34 + Q1) — сохраняется.
- Открытая заметка: `src/entities/note/model/{noteSession,useOpenNote}.ts`, `src/pages/note-view/{model/noteViewState.ts,ui/NoteViewPage.tsx}`; редактор и нижняя панель монтируются при `note.editable`; есть `checklistPeers`/`checklistCollisionCode` из E10; `PageHeader` уже используется.
- Чек-лист: `src/entities/note/model/{checklistEditorState,useChecklistEditor}.ts`, `src/shared/lib/content/checklist/{read,write,edit,policy}.ts`, `src/features/edit-checklist/*`; есть peer guard `resolveReorderPolicy`.
- Расписание: `src/shared/lib/sync/{schedules,push,session}.ts`, `src/pages/note-schedule/ui/NoteSchedulePage.tsx`, `src/features/edit-schedule/*`; PUT/DELETE schedule идут through outbox; `PATCH_OCCURRENCE` — `src/shared/lib/sync/occurrences.ts`, `src/features/skip-occurrence/*`.
- Создание/удаление: `src/shared/lib/sync/notes.ts` (`createNote`, `deleteNote`, `restoreNote`, `CREATE_NOTE`/`DELETE_NOTE`), `src/features/create-note/*`, `src/features/delete-note/*`, `src/pages/notes-list/ui/NotesListPage.tsx`.
- Хранилище: `src/shared/lib/storage/migrations/0001…0008` (текущая схема v8), `yjs_snapshot`, `yjs_updates`, `outbox`, `sync_state`; `savedRevision` не хранится.
- UI-редизайн: стори 1–4 (`PageHeader`, сетка карточек, композиция заметки, шапка на остальных экранах) реализованы коммитами `c77a80e`, `b07d356`, `a7f3c35`, `9a72e94`. Стори 5–8 (`stories.yaml`) ещё не реализованы и покрывают view-first/режимы/офлайн/создание-удаление.
- Тесты E10: `src/test/epic10/{endToEnd,support}.test.ts`, `src/test/__tests__/{collaborationPolicy,epic10Boundaries}.test.ts`, `src/shared/lib/content/checklist/__tests__/policy.test.ts`, `src/test/convergence/*`.

## 6. Принятые решения, которые нельзя переоткрывать

- Один редактор на заметку; арбитр — сервер; право привязано к сессии редактирования, а не к устройству; второе устройство того же аккаунта получает busy.
- Заметка открывается в просмотре; вход в редактирование — явным действием. Просмотр автообновляется после нового сохранения.
- Право освобождается «Готово»/закрытием/таймаутом; удаление занятой заметки отклоняется; occurrence-отметка конкретного дня в календаре — вне права.
- Две версии не сливаются; при конфликте оригинал остаётся за серверной версией, локальная сохраняется отдельной копией в том же workspace; уведомление с «Open copy».
- Новая заметка скрыта до первой сохранённой версии создателя; первая версия и право создателя атомарны; офлайн-создание проходит тот же барьер.
- Контракт `2.0.0` — breaking major; `/v2` и `notespaces-yjs-v2`; единый staging-cutover; старые collaborative-клиенты не пишут; `production` не развёрнут.
- Yjs, редактор, схема v1, локальный durable-хвост и компакция по DV сохраняются; меняется модель записи поверх них.
- Awareness не является политикой; число клиентов не включает и не выключает действия.
- Автосохранение: debounce 1000 мс, максимум 5000 мс без публикации (клиентская конфигурация, не серверная гарантия); отдельной кнопки «Сохранить» нет.
- Сохранение пакета в приложении идёт одним путём: кадр `SAVE` (`0x04`) по v2-комнате, ответ — `SAVE_RESULT` (`0x05`). REST-операция `POST /v2/notes/{noteId}/content/save` остаётся контрактной, но приложение её не вызывает и второй прикладной save-двери не заводит. Если сокет недоступен, пакет не отправляется: правка остаётся durable локальным черновиком до восстановления соединения и подтверждённого права. Это выбор реализации в рамках контракта, а не новое API.
- При потере доступа/logout действует существующий барьер AD-32/AD-36 (purge/read-only), а не создание копии в отозванном workspace.

## 7. Что остаётся на момент нарезки

- Контракт `2.0.0` и backend-реализация ещё не закоммичены в `notespaces-backend`; клиентский пин возможен после фиксации релиза backend. Это внешняя зависимость E11-S1, а не открытый продуктовый вопрос.
- UI-стори 5–8 из `stories.yaml` реализуются вместе с E11-S2…S7; тексты спецификации не изменяются этой нарезкой.
- Исторические `epic-10-collaboration-final-report.md` и разделы `measurements.md` не переписываются; E11 добавляет новый раздел `[E11]` и новый отчёт.
- `sprint-status.yaml` в репозитории отсутствует; эта нарезка его не создаёт.
