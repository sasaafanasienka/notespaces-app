---
story: E11-S4
epic: E11
title: "Сохранённая версия, save batch, автосохранение и завершение"
status: review
baseline_commit: "a3b048dea9af95184ce055ef7d322433d5527c96"
depends_on: [E11-S3]
external_dependencies:
  - "contract 2.0.0 SAVE/SAVE_RESULT/SAVED_UPDATE frames and savedRevision (pinned in E11-S1)"
  - "backend note-actor-edit save path (backend working tree)"
ad: [AD-27, AD-30, AD-34, AD-38, AD-39, AD-48, AD-54, AD-56, AD-57]
requirements: [FR4, FR11, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, NFR12, AR1, AR2, AR5, AR7, AR8, AR9, AR11, AR13, AR14, AR15, UX-DR1, UX-DR5, UX-DR9, UX-DR10, UX-DR11, UX-DR12, UX-DR13, UX-DR15, UX-DR16]
---

# E11-S4 — Сохранённая версия, save batch, автосохранение и завершение

## Цель

Ввести границу сохранённой версии. Локальные правки по-прежнему durable пишутся в `yjs_updates`, но не публикуются по одной и не видны другим. Контентный слой запечатывает префикс неподтверждённого хвоста в один save-пакет (`editSessionId`, `fence`, `baseSavedRevision`, `requestId`, `update`) и отправляет его кадром `SAVE`; `SAVE_RESULT` подтверждает новую `savedRevision` или типизированно отклоняет. Автосохранение работает без кнопки «Сохранить», статусы сохранения честные, «Готово»/«Назад»/закрытие сохраняют и освобождают право, наблюдатели получают только принятые сервером сохранения (`SAVED_UPDATE`), а ошибка сохранения не теряет текст.

## User story

Как участник NoteSpaces, я хочу, чтобы мои правки сохранялись сами и честно показывали, сохранены ли они на сервере, а другие видели только действительно сохранённую версию, — чтобы при плохой сети или ошибке я не терял текст и не думал, что он уже сохранён, когда это не так.

## Зависимости

**Внутренние:** E11-S3 — право/fence, наблюдение, heartbeat и прекращение ввода при потере. **Внешние:** контракт `2.0.0` SAVE/SAVE_RESULT/SAVED_UPDATE/savedRevision и backend note-actor save в рабочем дереве.

### Внешняя зависимость

Кадры `SAVE`/`SAVE_RESULT`/`SAVED_UPDATE` и `savedRevision` — из контракта `2.0.0` (S1). Backend note actor `note-actor-edit.ts`/`save-note-content.ts` в рабочем дереве должен принимать пакет с fence/base и возвращать durable `savedRevision`/state vector. Клиентский save-путь один: кадр `SAVE`/`SAVE_RESULT` по v2-комнате; REST `POST /v2/notes/{noteId}/content/save` в приложении не используется и второй прикладной save-двери не создаёт.

## Acceptance Criteria

### AC1 — Локальная правка durable и непубликуема

**Given** заметка в редактировании, пользователь меняет текст/заголовок/чек-лист,
**When** транзакция контента завершена,
**Then** обновление сначала durable пишется в `yjs_updates` (`acked = 0`) для текущей `noteGeneration`; никакой сетевой кадр с этим обновлением как `SYNC UPDATE`/step-2 не отправляется; `sendUpdate`/старый поток «каждый локальный коммит → кадр» в рантайме отсутствует.
**And** до принятого сервером сохранения локальный хвост не виден другим клиентам и не становится сохранённой версией; просмотр/`SAVED_UPDATE` другого клиента его не перезаписывает; локальный хвост не удаляется и не компактится по факту «отправлено».
**And** если заметка не в `editing` (просмотр/технический read-only/нет подтверждённого grant), публикация невозможна; `canPublish` модели ложен.

### AC2 — Save-пакет: состав, отправка и идентичность

**Given** в `editing` есть подтверждённый grant (`editSessionId`, `fence`) и неподтверждённый хвост,
**When** наступает момент сохранения,
**Then** контентный слой выбирает **префикс** неподтверждённого хвоста текущей generation, собирает его в один Yjs update (без потери более поздних правок), кодирует base64 и формирует `SaveBatchRequest` ровно с полями контракта: `editSessionId`, `fence`, `baseSavedRevision`, `requestId`, `update`; `baseSavedRevision` — сохранённая ревизия из bootstrap/наблюдения/`SAVE_RESULT`, а не «на глаз»; `requestId` — новый ULID на попытку.
**And** пакет отправляется кадром `SAVE` (`0x04`) через v2-соединение; одновременно допускается не более одного save-пакета в полёте на заметку; пока он в полёте, новые правки продолжают копиться в tail и не попадают в уже отправленный префикс; при следующем сохранении база — новая `savedRevision`.
**And** лимиты соблюдаются до отправки: `update` ≤ 699 052 base64-символов / 900 KiB декодированных, документ ≤ 512 KiB; превышение — типизированная ошибка, пакет не отправляется, текст не теряется.
**And** повтор пакета после сетевого/429/503 или неопределённого ответа идёт с тем же `requestId` и теми же байтами (payload), пока право действует; при смене намерения/новом сохранении — новый `requestId`; при `IDEMPOTENCY_KEY_REUSED`/несовпадении — терминальная ошибка без ретрая; `SAVE` с чужим/истёкшим fence/base получает типизированный `SAVE_RESULT REJECTED` и не маскируется под успех.

### AC3 — `SAVE_RESULT` и `SAVED_UPDATE`: подтверждение, сохранённая ревизия, наблюдатели

**Given** сервер прислал `SAVE_RESULT`,
**When** он обрабатывается,
**Then** `status: SAVED` с `requestId` текущего пакета подтверждает durable-сохранение: клиент сохраняет новую `savedRevision` и durable state vector, помечает принятый префикс хвоста как опубликованный (не «удалённый»), сохраняет более поздний неподтверждённый остаток `acked = 0`; `duplicate: true`/повтор того же `requestId` идемпотентны и не создают второго сохранения.
**And** `status: REJECTED` с `error.code` обрабатывается типизированно (AC6) и не меняет `savedRevision`/сохранённую версию; пакет не применяется частично; локальный текст/хвост остаётся.
**And** `SAVED_UPDATE` (`noteId`, `savedRevision`, `update`) применяется только для текущей generation и только как сохранённая версия: наблюдатель видит новую версию без перезахода; собственный broadcast после `SAVE_RESULT` не применяется повторно/идемпотентно; `SAVED_UPDATE` не смешивается с неподтверждённым локальным хвостом (при наличии открытого черновика/хвоста он не перезаписывает локальную версию; конфликт версий обрабатывается в S7).
**And** компакция идёт по существующим правилам AD-34 + Q1 по durable state vector: подтверждённый пакет даёт основание для компакции только в пределах доказанного покрытия; принятые пакеты не переопубликовываются даже если отдельные байты (delete set) ждут доказательства; состояние публикации и доказательство компакции различаются; delete-set-строка/`acked=0`/карантин не ослабевают.

### AC4 — Автосохранение и честные статусы

**Given** активная сессия редактирования с правом,
**When** пользователь вносит правки,
**Then** автосохранение включается без отдельной кнопки «Сохранить»: debounce 1000 мс и максимум 5000 мс без публикации (клиентская конфигурация из одного места, не серверная гарантия; литералы в обработчике не дублируются); по срабатыванию отправляется пакет по AC2, если есть неподтверждённый хвост и право действительно.
**And** модель/экран показывают честный статус (ключи `COPY` и `testID` из UX-спеки): `Saving…` (`note-view-save-saving`) при отправленном/идущем сохранении; `Saved` (`note-view-save-saved`) только после `SAVE_RESULT SAVED`/подтверждённого отсутствия неподтверждённых правок; `Not saved` (`note-view-save-unsaved`) при наличии неподтверждённых правок/ошибке без права; `Draft on this device` (`note-view-save-draft`) для офлайн-черновика/без права (S7); ошибка — `note-view-save-failed` и текст `COPY.noteView.save.failed` тоном danger; статус не полагается только на цвет и объявляется live-region.
**And** ошибка сохранения не removes текст: локальный документ и durable tail сохраняются, статус не становится `Saved`, пользователь видит отказ; после успешного повтора статус обновляется; при новом вводе статус снова `Not saved`/`Saving…` по факту.

### AC5 — «Готово», «Назад», закрытие и завершение сессии

**Given** режим редактирования,
**When** пользователь нажимает `note-view-done`,
**Then** клиент останавливает приём новых правок/запускает финальный flush (один пакет/цепочка по текущему хвосту), дожидается `SAVE_RESULT`: при `SAVED`/отсутствии хвоста освобождает право (release), возвращается в просмотр и показывает сохранённую версию; при сетевой/503/429 ошибке остаётся в редактировании с `note-view-save-failed`, локальный текст и хвост сохранены, право не освобождается молча и экран не притворяется, что сохранено; повтор «Готово»/автосохранение может повторить пакет с той же идентичностью.
**Given** «Назад» или закрытие заметки во время редакции,
**Then** клиент делает финальную попытку сохранить хвост и освободить право; если сохранение принято — seссия завершается, просмотр показывает сохранённое; если нет (сеть/отказ) — локальный хвост остаётся durable, приложение не показывает ложное «сохранено», освобождение права выполняется best-effort, а не теряет текст; при следующем открытии незавершённый черновик не теряется (копия/резюме — S7).
**And** переход в расписание из активной редакции не завершает сессию и не освобождает право (контролы/запись расписания — S5); «Готово» на заметке после возврата из расписания сохраняет и освобождает право.
**And** повторный `Done`/`Back` не создаёт второй пакет с другим `requestId` на те же байты; отменённые/устаревшие ответы после смены поколения/epoch отбрасываются по существующим правилам AD-36/AD-35.

### AC6 — Типизированные отказы сохранения

**Given** `SAVE_RESULT REJECTED` или сетевая/HTTP-ошибка сохранения,
**When** код обрабатывается,
**Then**:
- `LEASE_NOT_HELD`, `LEASE_EXPIRED`, `LEASE_RELEASED`, `LEASE_STALE_FENCE`, `LEASE_BUSY`, `NOTE_DELETED`, `NOTE_GENERATION_STALE`, `ACCESS_REVOKED`, `SESSION_REVOKED` — ввод прекращается по S3/AC5, локальный хвост сохраняется, пакет не переотправляется автоматически; `ACCESS_REVOKED`/`SESSION_REVOKED` дополнительно следуют существующему барьеру AD-32/AD-36;
- `SAVED_REVISION_CONFLICT` — сохранение не применено, версии не сливаются, `savedRevision` не растёт, ввод прекращается, локальная версия сохраняется как черновик для копии (S7), автоматического ретрая нет; знакомый код не маппится в `LEASE_*`;
- `DOCUMENT_SCHEMA_INVALID` / `MESSAGE_TOO_LARGE` — сохранение отклонено, сохранённая версия не меняется, документ/хвост локально сохранены, показывается типизированная ошибка без потери текста; `IDEMPOTENCY_KEY_REUSED` — терминально;
- `SERVICE_UNAVAILABLE`/сеть/`429` — только повтор с той же идентичностью и backoff/jitter (без бесконечного цикла; пока право действует), иначе ошибка/черновик;
- неизвестный код/ответ — `UNSUPPORTED`, не маппится и не ретраится; решения только по `code`, не по `detail`.
**And** ошибка не удаляет локальные `yjs_updates`, не переводит `savedRevision` вперёд и не показывает `Saved`; при `SERVICE_UNAVAILABLE` с `Retry-After` интервал учитывается; в логах нет текста/`update`/base64.

### AC7 — Durable `savedRevision`/публикация и границы хранилища

**Given** `savedRevision` и состояние публикации нужны после перезапуска,
**When** пакет принят/загружен bootstrap/наблюдение обновило ревизию,
**Then** клиент durable хранит `savedRevision` и признак опубликованности/базы для `(note_id, generation)` (в существующем SQLite-хранилище; при необходимости — версионированная миграция вперёд, следующий номер после `0008`, с тестами миграций и согласованным `LATEST_SCHEMA_VERSION`); после перезапуска приложение не публикует уже принятый пакет повторно и знает базу для следующего сохранения.
**And** схема документа v1 не меняется; новое хранилище — не второй контентный владелец; `yjs_snapshot`/`yjs_updates`/`outbox`/`sync_state`/`notes` и существующие механизмы компакции/вытеснения не ломаются; бюджет/вытеснение не удаляют открытую заметку, `acked=0` и черновики.
**And** bootstrap/префетч (`GET /v2/notes/{noteId}/content`) читает `savedRevision` из 2.0.0 `NoteContent`; префетч не перезаписывает заметку с локальным неподтверждённым хвостом и не публикует его; `SAVED_UPDATE`/bootstrap той же generation не создают конфликт с уже подтверждённым.

### AC8 — Тесты, стражи и гейты

**Given** S4,
**Then** тесты с fake WS/fake transport/настоящей SQLite и `Y.Doc` доказывают: локальный коммит не уходит кадром; save-пакет содержит ровно поля контракта и префикс хвоста; один пакет в полёте; подтверждение двигает `savedRevision`, помечает префикс опубликованным и оставляет более поздний tail; повтор с тем же `requestId` идемпотентен; `REJECTED` по каждому классу (lease/base/schema/limit/retryable/unknown); автосохранение по debounce/max; статусы и `testID`; Done/Back/close; `SAVED_UPDATE` наблюдателя и идемпотентность собственного broadcast; компакция по DV/Q1 и delete-set; перезапуск с durable `savedRevision`; ошибка не теряет текст.
**And** обновлены/добавлены `src/shared/lib/content/**/__tests__/*`, `src/shared/lib/realtime/__tests__/engine.test.ts`, `src/entities/note/model/__tests__/{noteSession,editSessionState}.test.ts`, `src/pages/note-view/model/__tests__/noteViewState.test.ts`, `src/test/__tests__/notePageComposition.test.ts`, `src/test/__tests__/englishCopyBoundary.test.ts`, тесты миграций/хранилища; переписанные старые ожидания названы с причиной.
**And** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — exit 0; на устройстве/эмуляторе проверены автосохранение, статусы, «Готово»/«Назад»/закрытие, ошибка сохранения без потери текста, наблюдение сохранённого вторым клиентом; в логах нет контента/тикетов/base64.

## Файлы/пути

- `src/shared/lib/content/tail/outgoing.ts` — сборка save-пакета (префикс хвоста, `baseSavedRevision`, `requestId`, base64, лимиты), без отправки по одному; `src/shared/lib/content/tail/resend.ts` — переотправка/финализация как save-пакет, не как SYNC update; `src/shared/lib/content/tail/*` — маркировка опубликованного префикса/остатка, сохранение `acked`/delete set.
- `src/shared/lib/content/index.ts`, `src/shared/lib/content/state.ts`, `bootstrap.ts`, `document/*`, `compaction/*` — публичный API сохранения, чтение `savedRevision`, применение `SAVED_UPDATE`, компакция по durable SV; новые файлы в `content/` по необходимости.
- `src/shared/lib/realtime/engine.ts`, `handshake.ts`, `socket.ts`, `index.ts` — отправка `SAVE`, доставка `SAVE_RESULT`/`SAVED_UPDATE` подписчикам, лимиты/ошибки; `src/protocol` — уже из S1.
- `src/entities/note/model/editSessionState.ts`, `noteSession.ts`, `useOpenNote.ts` — save-статусы, `canPublish`, flush/Done/Back/close, запрос save через порт, обработка исходов; `src/entities/note/index.ts`.
- `src/pages/note-view/model/noteViewState.ts`, `ui/NoteViewPage.tsx` — статусы `note-view-save-*`, ошибка/уведомления, `Done` flush; `src/shared/config/copy.ts` — `noteView.save.{saving,saved,unsaved,draft,failed}`; `src/shared/config/content.ts` (или существующий конфиг) — debounce 1000/5000 мс.
- `src/shared/lib/storage/migrations/0009_*.ts`, `index.ts`, `repositories/*`, `src/shared/lib/storage/repositories/__tests__/*` — durable `savedRevision`/публикация (следующий номер миграции; имена в миграции/тестах).
- Тесты: `src/shared/lib/content/**/__tests__/*`, `src/shared/lib/realtime/__tests__/*`, `src/entities/note/model/__tests__/*`, `src/pages/note-view/model/__tests__/noteViewState.test.ts`, `src/test/__tests__/*` (композиция, копии, границы), `src/test/editor/readOnly.test.ts`, `src/shared/lib/storage/migrations/__tests__/migrations.test.ts`.

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/shared/lib/content
npx vitest run src/shared/lib/realtime
npx vitest run src/entities/note/model
npx vitest run src/pages/note-view
npx vitest run src/shared/lib/storage
npx vitest run
npm run ci
```

Ключевые пробы:

```text
npx vitest run src/shared/lib/content --reporter=verbose
npx vitest run src/shared/lib/realtime/__tests__/engine.test.ts --reporter=verbose
Select-String -Path src\entities\note\model\*.ts,src\pages\note-view\**\*.tsx -Pattern "note-view-save-|SAVED|SAVED_REVISION_CONFLICT"
Select-String -Path src\shared\lib\content\**\*.ts -Pattern "sendUpdate|SYNC_UPDATE|saveBatch|baseSavedRevision"
```

Последняя команда: в продовом пути не должно остаться отправки локальных апдейтов как SYNC update; save-пакет должен использовать `baseSavedRevision`/`requestId`. На устройстве: правка → `Saving…` → `Saved`; ошибка сети → `Not saved`/ошибка без потери; «Готово» сохраняет и отпускает; второй клиент видит только сохранённое; перезапуск не переопубликовывает пакет.

## Границы стори и промежуточное состояние

- **Входит:** единый save-пакет по WS `SAVE`/`SAVE_RESULT`, `SAVED_UPDATE`, автосохранение/статусы, Done/Back/close flush, типизированные отказы, durable `savedRevision`/публикация, сохранение компакции/бюджета, тесты.
- **Не входит:** запись чек-листа/расписания под правом (S5); создание/удаление (S6); офлайн-черновик/копия/миграция (S7); снятие peer-политики/E10-тестов (S8); REST `content/save` как прикладной путь.
- **Промежуточное состояние:** после S4 онлайн-редактирование и сохранение работают; офлайн-конфликт сохраняет черновик без копии до S7; чек-лист/расписание под правом — S5; новая заметка — S6. В отчёте стори указать.

## Вне объёма

Backend/контракт/архитектура/PRD/UI-спеки/proposal; новые экраны/маршруты/таббар; новые зависимости/state-менеджеры/редактор; серверный черновик/история версий/merge; REST-путь сохранения как второй путь; офлайн-копия/миграция; новая заметка/удаление; peer/awareness-политика.

## Ссылки на AD

- **AD-57** — граница сохранённой версии, пакет, автосохранение 1000/5000, Done/close, наблюдатель только сохранённое.
- **AD-56** — сохранение только с подтверждённым правом/fence, base revision.
- **AD-34 + Q1** — компакция по DV, delete set, `acked=0`, публикация ≠ доказательство компакции.
- **AD-27/AD-54** — владелец контента, bootstrap только сохранённого, `savedRevision`.
- **AD-30** — порядок сессии/один оркестратор; save-пакет не в outbox.
- **AD-38/AD-39** — типизированные отказы, неизвестное `Unsupported`, без контента в логах.

## Задачи (чеклист)

- [x] Реализовать сборку/отправку save-пакета (префикс хвоста, baseSavedRevision, requestId, update, лимиты) и один пакет в полёте; убрать отправку по одному.
- [x] Обработать `SAVE_RESULT`/`SAVED_UPDATE`: подтверждение, новая `savedRevision`, публикация префикса, остаток хвоста, идемпотентность, типизированные отказы; сохранить компакцию по DV/Q1.
- [x] Добавить автосохранение (1000/5000 мс из конфигурации), статусы `Saving…`/`Saved`/`Not saved`/`Draft on this device`/ошибка, `COPY`/`testID`.
- [x] Реализовать Done/Back/close: финальный flush, release после сохранения/ошибка без потери, отсутствие ложного «сохранено»; переход в расписание сам сессию не завершает (запись/контролы и полная приёмка перехода — E11-S5).
- [x] Добавить durable `savedRevision`/публикацию (миграция вперёд 0009) и чтение из bootstrap; перезапуск не переопубликовывает; префетч не затирает local tail.
- [x] Обновить/добавить тесты модели/контента/сокета/хранилища/экрана/копий; переписанные ожидания — с причиной.
- [x] Гейты 0; в логах/evidence нет контента/base64.
- [ ] Ручная проверка на устройстве/эмуляторе: автосохранение, статусы, Done/Back/close, ошибка без потери текста, наблюдение сохранённого вторым клиентом.
- [ ] Коммит `feat(E11-S4): …` (делает разработчик).

## Implementation Notes (E11-S4)

**Статус.** Локальная реализация S4 завершена; `npm run ci` зелёный. Статус — `review`:
ручная проверка на устройстве/эмуляторе не выполнялась, коммит не создан, публикация
backend-контракта 2.0.0 остаётся внешним остатком.

**Что сделано.**
- **Save-пакет.** `src/shared/lib/content/save/saveBatch.ts` читает неопубликованный
  локальный хвост (`acked = 0`, `quarantined = 0`, `published = 0`) текущей
  generation, сливает максимальный помещающийся **префикс** через `Y.mergeUpdates` и
  формирует `SaveBatchRequest` ровно с полями `editSessionId`, `fence`,
  `baseSavedRevision`, `requestId`, `update`. Проверяются `maxSaveUpdateBase64Chars`,
  `maxEncodedUpdateBytes` и `maxEncodedDocumentBytes`; превышение — типизированный
  `MESSAGE_TOO_LARGE`, строки хвоста не удаляются и сеть не трогается. Более поздние
  правки остаются в хвосте. `requestId` — новый ULID на новое намерение; повтор
  сетевого/`SERVICE_UNAVAILABLE` идёт с теми же `requestId`, base, fence и байтами.
- **Один пакет в полёте.** `noteSession` держит единственный `pendingSave`; движок
  `RealtimeHandle.sendSave` дополнительно отказывает второму `SAVE` до `SAVE_RESULT`
  и очищает состояние на результате/закрытии. Кадр — `SAVE` (`0x04`) по v2-сокету;
  REST `content/save` приложение не вызывает.
- **Realtime.** `engine` отправляет `SAVE`, доставляет `SAVE_RESULT`/`SAVED_UPDATE`
  в порты, не закрывает сокет от non-fatal отказа; `onSaveResult`/`onSavedUpdate`
  проброшены из `noteSession`.
- **Подтверждение.** `src/shared/lib/content/save/acceptSave.ts` одной транзакцией
  двигает durable `savedRevision` и помечает принятый префикс `published = 1`
  (`acked` не трогается, строки не удаляются). `stateVector` из `SAVE_RESULT`
  запускает компакцию только по опубликованным строкам (`publishedOnly`), поэтому
  более поздний локальный хвост остаётся `acked = 0`; Q1/delete set/карантин не
  ослаблены. Публикация и доказательство компакции — разные признаки.
- **`SAVED_UPDATE`.** `receiveSavedUpdate` применяет только сохранённую версию
  текущей generation, идемпотентно по ревизии; при наличии локального
  неопубликованного хвоста не смешивает/не перезаписывает документ
  (`LOCAL_UNPUBLISHED`, конфликт версий — S7). Наблюдатель видит новую версию без
  перезахода; собственный broadcast после `SAVE_RESULT` повторно не применяется.
- **Хранилище.** Миграция вперёд `0009_saved_revisions.ts`: колонка
  `yjs_updates.published` (`DEFAULT 0`) и таблица `note_saved_revisions`
  (`note_id`, `generation`, `saved_revision` с монотонным upsert). `savedRevision`
  читается из bootstrap `NoteContent`, наблюдения/`LEASE_STATE`, `SAVE_RESULT` и
  `SAVED_UPDATE`, пишется durable; bootstrap/префетч не применяет серверную версию
  поверх неопубликованного локального хвоста. `note_saved_revisions` включена в
  purge и session wipe; схема документа v1, `yjs_snapshot` и бюджет/вытеснение не
  менялись.
- **Автосохранение и статусы.** Debounce `AUTOSAVE_DEBOUNCE_MS` (1000) и максимум
  `AUTOSAVE_MAX_WAIT_MS` (5000) берутся из `shared/config/content.ts`; литералов в
  обработчике нет. Статусы `saving/saved/unsaved/draft/failed` маппятся в
  `COPY.noteView.save.*` и `testID` `note-view-save-saving/saved/unsaved/draft/failed`
  с live-region; ошибка — danger, не только цвет. Ошибка не удаляет документ/хвост;
  новый ввод снова даёт `Not saved`/`Saving…`.
- **Завершение.** «Готово» останавливает новые правки и делает цепочку пакетов до
  пустого хвоста; release выполняется только после `SAVED`. Сетевой/503/429 отказ
  оставляет редакцию с `failed` и тем же пакетом для повтора; типизированные
  lease/conflict/schema/limit/idempotency-отказы не ретраятся автоматически, текст
  остаётся. «Назад» ждёт финальный flush перед переходом; закрытие/unmount пытается
  финальный flush и release best-effort. Потеря соединения во время финального
  flush не завершает сессию молча; обычная потеря связи в редакции сохраняет
  поведение S3. Переход в расписание сам сессию не завершает; запись/контролы и
  приёмка перехода — E11-S5.
- **Типизированные отказы.** `SAVE_RESULT REJECTED` обрабатывается по
  `error.code`: lease-коды и `SAVED_REVISION_CONFLICT` прекращают ввод через S3 без
  auto-retry; `SERVICE_UNAVAILABLE` — только повтор с той же идентичностью и
  backoff/jitter, ограниченно; `DOCUMENT_SCHEMA_INVALID`, `MESSAGE_TOO_LARGE`,
  `IDEMPOTENCY_KEY_REUSED` — терминально; неизвестный код — `UNSUPPORTED`.
  Контент/base64 в логи не пишутся.
- **Тесты.** Добавлены `src/shared/lib/content/save/__tests__/saveBatch.test.ts`
  (реальная SQLite + `Y.Doc`: поля/префикс пакета, published-исключение, accept с
  DV-компакцией и остатком, монотонная ревизия, `SAVED_UPDATE` идемпотентность и
  local tail, лимит размера) и S4-группы в `noteSession.test.ts` (debounce/один
  пакет в полёте, retry той же идентичностью, Done/Back/close, потеря соединения,
  `SAVED_UPDATE`, типизированные отказы), `editSessionState.test.ts`
  (`COPY`/`testID` статусов), `noteViewState.test.ts` (перенос статуса в экран),
  `engine.test.ts` (`SAVE`-кадр и один пакет в полёте). Обновлены тесты миграций и
  границы схемы/таблиц/whitelist'а storage API под v9 и
  `note_saved_revisions`/`published`. Переписанные ожидания: схема v8 → v9 (новая
  forward-миграция S4); `yjs_updates` теперь семь колонок (добавлен `published`,
  не `sent` и не DS-флаг); список миграций/сессионных таблиц расширен на
  `0009_saved_revisions`/`note_saved_revisions`; DS-страж отдельно проверяет, что
  0009 не добавляет DS-флаг/доказательство; E1–E6-сравнение игнорирует новую
  колонку с `DEFAULT 0`, а её значение проверяется отдельным v9-тестом.

**Проверки.** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`,
`npx vitest run`, `npm run ci` — exit 0; 272 test files / 3804 tests.
Evidence: `_bmad-output/implementation-artifacts/evidence/E11-S4-gates.txt`.

**Ограничение промежуточного состояния.** После S4 онлайн-редактирование,
сохранение пакетом, статусы и завершение работают; офлайн-черновик/копия при
конфликте — S7, чек-лист/расписание под правом — S5, новая заметка/отказ удаления —
S6. Контракт 2.0.0 в backend всё ещё ожидает публикационный commit; ручная
проверка на устройстве/эмуляторе не выполнялась.
