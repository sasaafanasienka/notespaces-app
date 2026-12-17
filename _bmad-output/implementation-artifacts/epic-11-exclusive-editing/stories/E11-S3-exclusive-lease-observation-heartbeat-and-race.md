---
story: E11-S3
epic: E11
title: "Эксклюзивный lease: наблюдение, heartbeat, гонка и потеря права"
status: review
baseline_commit: "a3b048dea9af95184ce055ef7d322433d5527c96"
depends_on: [E11-S2]
external_dependencies:
  - "contract 2.0.0 lease/realtime surface (pinned in E11-S1)"
  - "backend lease acquire/renew/release/observe + LEASE_STATE implementation (backend working tree)"
ad: [AD-33, AD-36, AD-38, AD-48, AD-56, AD-57, AD-59]
requirements: [FR3, FR11, FR12, NFR1, NFR2, NFR3, NFR4, NFR5, NFR7, NFR8, NFR9, NFR10, NFR12, AR1, AR7, AR8, AR9, AR11, AR12, AR14, AR15, UX-DR2, UX-DR3, UX-DR9, UX-DR12, UX-DR13, UX-DR16]
---

# E11-S3 — Эксклюзивный lease: наблюдение, heartbeat, гонка и потеря права

## Цель

Довести серверное право записи до полного жизненного цикла на клиенте. В S2 уже есть явный вход/выход и минимальные acquire/release. S3 добавляет наблюдение (`GET /v2/notes/{noteId}/lease` и кадр `LEASE_STATE`), heartbeat по контрактному интервалу с авторитетным `expiresAt`, истечение/передачу/освобождение, серверный арбитраж гонки и уведомление проигравшему, повторное включение «Редактировать» без перезахода, немедленное прекращение ввода при типизированной потере права и инвалидацию права отзывом доступа/logout/сменой epoch/generation. Право остаётся онлайн-операцией вне outbox; awareness и число клиентов не участвуют в решениях.

## User story

Как участник NoteSpaces, я хочу, чтобы занятость заметки и освобождение права были видны и обрабатывались по серверному состоянию, а право не могло «зависнуть» или ожить после истечения/передачи/отзыва, — чтобы писать мог ровно один участник, а остальные сразу видели актуальную доступность.

## Зависимости

**Внутренние:** E11-S2 — просмотр/режимы, минимальные acquire/release и состояния экрана. **Внешние:** контракт `2.0.0` lease/realtime и backend lease/actor реализация в рабочем дереве.

### Внешняя зависимость

Контракт `2.0.0` и lease-операции backend из рабочего дерева (`edit-lease.ts`, `d1-edit-lease-repository`, `do-edit-state`, `note-actor-edit`, `exclusive-editing-flow.mjs`). Клиентские тесты используют fake timers/transport/`LEASE_STATE`; реальная приёмка — S8 на staging.

## Acceptance Criteria

### AC1 — Наблюдение состояния права при открытии и в реальном времени

**Given** заметка открыта (`READY`), пользователь в просмотре,
**When** сессия получает состояние права,
**Then** она запрашивает `GET /v2/notes/{noteId}/lease` (без записи/lease-мутации) и подписывается на кадр `LEASE_STATE` (`FREE`/`BUSY`, `lease`, `savedRevision`, `noteGeneration`, holder/expiry) из v2-комнаты; наблюдение обновляет модель без перезахода/перезагрузки экрана.
**And** `FREE` — `note-view-edit` доступно (если нет другого запрета: технический read-only, offline-ошибка, pending); `BUSY` — `note-view-edit` disabled, в контенте `note-view-edit-busy` с причиной из держателя: для другого пользователя/неизвестного имени — `COPY.noteView.busyBy(who)`/`busyAnotherDevice` по доступным данным, для своей учётной записи на другом устройстве/сессии — `COPY.noteView.busyAnotherDevice`; новый источник присутствия/имена не вводится.
**And** после `LEASE_STATE` «свободно» (release/expiry/revoke) disabled-состояние и причина снимаются, `note-view-edit` снова доступно без перезахода; `LEASE_STATE` приходит на connect и при install/renew/release/revoke; наблюдение — advisory UX-состояние, не право: одно лишь `FREE` не включает ввод без успешного `LeaseGrantResult`.
**And** обновление `savedRevision` из наблюдения учитывается для базы сохранения (использование в save-пакете — S4), но не меняет локальный документ/хвост.

### AC2 — Гонка acquire и ровно один победитель

**Given** два клиента одновременно нажимают «Редактировать» на свободной заметке,
**When** оба отправляют acquire,
**Then** сервер выбирает ровно одного: победитель получает `LeaseGrantResult` (200) и входит в `editing`, проигравший получает `LEASE_BUSY` (409) с `details.currentHolder` и остаётся в просмотре; проигравший не получает ввод, видит уведомление `note-view-edit-race-lost` (`COPY.noteView.raceLost`) и disabled-действие с причиной; автозахвата в очередь/автоповтора нет.
**And** повторное явное нажатие позже (после освобождения) — новый acquire с новым `requestId`/тем же `editSessionId` или новым по правилу попытки; успех возможен без перезахода, как только сервер сообщил `FREE`/acquire успешен; `LEASE_BUSY` не ретраится автоматически и не маппится в сетевую ошибку.
**And** acquire того же держателя с тем же `editSessionId` идемпотентен по контракту (не создаёт второй fence, возвращает duplicate); повтор acquire после expiry/release — типизированный отказ, право не оживает.

### AC3 — Heartbeat и истечение по серверному времени

**Given** подтверждённый grant (`editSessionId`, `fence`, `expiresAt`, `holderUserId`, `noteGeneration`),
**When** идёт сессия редактирования,
**Then** клиент запускает heartbeat с интервалом 10 с (значение из контрактного/конфигурационного источника, не литерал в обработчике) и отправляет `POST /v2/notes/{noteId}/lease/renew` с `editSessionId`, `fence`, новым `requestId` на попытку; каждый renew продлевает только своё право; `expiresAt`/`serverTime` из ответа авторитетны, клиент не выводит TTL/истечение из собственных часов и не шлёт renew после release/потери/выхода из редакции.
**And** после успешного renew обновляются `expiresAt`/grant; после сетевого/429/503 отказа допустим повтор с тем же `requestId` и той же идентичностью по существующему backoff/jitter, но не бесконечный цикл; при `LEASE_EXPIRED`/`LEASE_NOT_HELD`/`LEASE_RELEASED`/`LEASE_STALE_FENCE`/`LEASE_BUSY`/ином типизированном отказе ввод немедленно прекращается, право не оживляется, renew не повторяется автоматически.
**And** если сервер сообщил `LEASE_STATE` без собственного grant или с чужим fence/другим `editSessionId`, сессия прекращает редактирование немедленно (локальный хвост сохраняется); собственный таймер не включает ввод обратно; при закрытии/уходе/`Done` heartbeat останавливается.

### AC4 — Освобождение и передача права

**Given** активная сессия редактирования,
**When** пользователь завершает её (`Done`/«Назад»/закрытие) или право передаётся/истекает,
**Then** release отправляется с текущими `editSessionId`/`fence`; повторный release тем же держателем/fence безопасен; release старым fence после нового grant не освобождает новое право (типизированный отказ/игнор, новое право не затронуто); после release/heartbeat-stop новых renewal нет.
**And** старый владелец после истечения/передачи не может писать: ввод прекращён, `canPublish` ложен; его запоздавшие save-пакеты/команды получат типизированный отказ на сервере и не будут повторяться автоматически (save-ошибки обрабатываются в S4, но S3 уже гарантирует, что ввод и heartbeat остановлены).

### AC5 — Потеря права и инвалидация авторизацией

**Given** происходит `LEASE_NOT_HELD`/`LEASE_EXPIRED`/`LEASE_RELEASED`/`LEASE_STALE_FENCE`/`LEASE_BUSY`/`NOTE_GENERATION_STALE`/`NOTE_DELETED`/`ACCESS_REVOKED`/`SESSION_REVOKED`/`UPGRADE_REQUIRED`/close `4003`/426,
**When** событие получено,
**Then** сессия редактирования завершается без молчаливого продолжения: ввод прекращается, heartbeat/lease-таймеры останавливаются, редактор/контролы размонтируются (модель уходит из `editing`), локальный durable-хвост не удаляется; для `ACCESS_REVOKED`/`SESSION_REVOKED`/logout/смена epoch действует существующий барьер AD-32/AD-36 (purge/read-only/закрытие сокетов), без попыток оживить право и без новых lease-запросов.
**And** `UPGRADE_REQUIRED`/`UNSUPPORTED_PROTOCOL`/4003 — терминальные, не ретраятся и не маппятся в `LEASE_*`; неизвестный код — `UNSUPPORTED`, без ветвления по `detail`; `LEASE_*` не считается сетевой ошибкой.
**And** lease-операции не ставятся в outbox, не выполняются в `DEGRADED`/офлайн, не запускаются «на всякий случай» при переподключении без явного grant/действия; при потере сети во время редактирования ввод не продолжается как «онлайн» (офлайн-черновик — S7; S3 сохраняет локальный хвост и прекращает сетевую запись).

### AC6 — Тесты без сети и гейты

**Given** `src/entities/note/model/noteSession.ts`/lease-контроллер и `src/shared/lib/realtime/engine.ts`,
**Then** тесты с fake timers/transport и fake `LEASE_STATE` доказывают: наблюдение FREE/BUSY обновляет UI-модель без перезахода; acquire race (один 200, один 409 `LEASE_BUSY`, уведомление, нет автоповтора); heartbeat идёт по интервалу 10 с и шлёт renew с тем же `editSessionId`/`fence` и новым `requestId`; успешный renew обновляет `expiresAt`; сетевой/503-ретрай с той же идентичностью; `LEASE_*` прекращает ввод без повтора; `LEASE_STATE` без своего grant прекращает редактирование; release/повторный release/старый fence; `ACCESS_REVOKED`/logout/epoch/generation инвалидируют; `LEASE_BUSY` не ставится в outbox; awareness/peer count не читаются.
**And** обновлены существующие тесты `noteSession.test.ts`, `engine.test.ts`/`closeCodes.test.ts`, `noteViewState.test.ts`, `notePageComposition.test.ts` при необходимости; новые тесты — `editLease*.test.ts` (или эквивалент в `entities/note/model/__tests__`); переписанные ожидания названы в отчёте с причиной.
**And** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — exit 0; на устройстве/эмуляторе проверены занятая заметка, освобождение вторым клиентом, гонка, истечение по таймауту/heartbeat и повторный вход; в логах нет тикетов/контента.

## Файлы/пути

- `src/entities/note/model/editSessionState.ts` — расширение модели S1: наблюдение/гонка/потеря/lease-переходы, `canInput`/`canPublish`, причины/`editAction`; `src/entities/note/index.ts` — публичные типы/действия.
- `src/entities/note/model/editLeaseController.ts` (новый, имя в рамках entities/note; чистый от React, с портами и подпиской) — acquire/renew/release/observe, heartbeat, идемпотентность, остановка по типизированным исходам, без записи в outbox; `src/entities/note/model/noteSession.ts` — интеграция контроллера/наблюдения/событий `LEASE_STATE`/закрытий в `NoteSessionView`; `src/entities/note/model/useOpenNote.ts` — проводка API-клиента/реального таймера и очистка при unmount.
- `src/shared/api/endpoints.ts`, `client.ts`, `types.ts` — методы observe (`GET lease`), renew, acquire/release (если не добавлены в S2), типы `LeaseObservation`/`LeaseGrantResult`/`RenewLeaseRequest`; никаких операций в outbox.
- `src/shared/lib/realtime/engine.ts`, `handshake.ts`, `closeCodes.ts`, `index.ts` — доставка `LEASE_STATE` подписчикам, обработка `LEASE_*`/`ACCESS_REVOKED`/`NOTE_DELETED`/4003, остановка сокета при revoke/epoch; `src/shared/lib/realtime/__tests__/*`.
- `src/pages/note-view/model/noteViewState.ts`, `ui/NoteViewPage.tsx` — busy/race/pending/lost-состояния и причины из модели, disabled-доступность, `COPY`/`testID` (расширение S2).
- `src/shared/config/copy.ts` — `noteView.raceLost` (если не добавлен в S2); `src/shared/config/realtime.ts`/`editLease.ts` — константы TTL/heartbeat/лимитов из контракта, если не заведены в S1 (один источник).
- Тесты: `src/entities/note/model/__tests__/{noteSession,editLeaseController,editSessionState}.test.ts`, `src/shared/lib/realtime/__tests__/{engine,closeCodes,epoch}.test.ts`, `src/pages/note-view/model/__tests__/noteViewState.test.ts`, `src/test/__tests__/notePageComposition.test.ts`, `src/test/__tests__/englishCopyBoundary.test.ts`.

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/entities/note/model
npx vitest run src/shared/lib/realtime
npx vitest run src/pages/note-view
npx vitest run src/test/__tests__/notePageComposition.test.ts
npx vitest run
npm run ci
```

Поведенческие пробы (fake timers/fake server, без сети):

```text
npx vitest run src/entities/note/model/__tests__/editLeaseController.test.ts --reporter=verbose
npx vitest run src/entities/note/model/__tests__/noteSession.test.ts --reporter=verbose
Select-String -Path src\entities\note\model\*.ts -Pattern "getAwareness|peerCount|checklistPeers"
Select-String -Path src\shared\lib\sync\*.ts,src\entities\note\model\editLeaseController.ts -Pattern "acquire|renew|release" 
```

Третья команда не должна показывать использование awareness/peer count в новой логике права; lease-вызовы не должны идти через outbox/repository outbox. На устройстве: занято/свободно, гонка, heartbeat/истечение, release, доступ после logout/отзыва.

## Границы стори и промежуточное состояние

- **Входит:** наблюдение права, heartbeat/истечение, acquire-гонка, release/передача, повторное включение действия по серверному состоянию, потеря/инвалидация, остановка ввода/heartbeat, типы/ошибки lease, тесты без сети.
- **Не входит:** save-пакет/автосохранение/статусы сохранения и «Готово»-flush (S4); запись чек-листа/расписания под правом (S5); новая заметка/удаление (S6); офлайн-черновик/копия/миграция (S7); снятие peer/awareness-политики и E10-тестов (S8).
- **Промежуточное состояние:** после S3 право живёт полноценно, но сохранение пакетом ещё не реализовано (S4); локальные правки остаются durable и не публикуются; экран при потере права прекращает редактирование, но копия при конфликте/потере появляется в S7. В отчёте стори это указать.

## Вне объёма

Backend/контракт/архитектура/PRD/UI-спеки/proposal; новые экраны/маршруты/таббар; новые зависимости/state-менеджеры; сохранение пакетом и автосохранение; правки чек-листа/расписания; создание/удаление; офлайн-режим черновика; копия при конфликте; awareness-политика/peer-guard; возврат совместной правки/merge.

## Ссылки на AD

- **AD-56** — lease/fence, TTL 30 с/heartbeat 10 с, серверное время, acquire/renew/release/наблюдение, потеря/передача, инвалидация авторизацией.
- **AD-33** — сокет/тикет/комната, `LEASE_STATE`, новые коды закрытия, тикет не право.
- **AD-36** — epoch/logout, очистка/отключение сокетов.
- **AD-48 + поправка** — lease-операции онлайн, не в outbox/DEGRADED.
- **AD-57** — просмотр/редакция и наблюдение, граница сохранения (S4).
- **AD-38** — типизированные исходы, неизвестное `Unsupported`, без ветвления по `detail`.
- **AD-39** — без контента/тикетов в логах/evidence.

## Задачи (чеклист)

- [x] Добавить API-клиент observe/renew (и недостающие acquire/release), контрактные константы TTL/heartbeat из одного источника.
- [x] Реализовать `editLeaseController` (или эквивалент): acquire-гонка, renew-heartbeat, release, наблюдение `LEASE_STATE`/GET lease, остановка по типизированным исходам, без outbox/awareness.
- [x] Интегрировать контроллер/наблюдение в `noteSession`/`useOpenNote`/`NoteSessionView` и модель; обеспечить повторное включение `note-view-edit` без перезахода.
- [x] Пробросить `LEASE_STATE`/закрытия/ошибки из realtime-движка; обработать auth-инвалидацию/epoch/generation/revoke/4003/426.
- [x] Обновить UI-состояния/причины/доступность (`raceLost`, busy, lost) и `COPY`/`testID` при необходимости.
- [x] Добавить/обновить тесты fake timers/transport/LEASE_STATE и стражи; переписанные ожидания — в отчёт.
- [ ] Гейты 0; проверка, что awareness/peer count не участвуют в праве, lease — не в outbox; устройство/эмулятор.
- [ ] Коммит `feat(E11-S3): …` (делает разработчик).

## Implementation Notes (E11-S3)

**Статус.** Локальная реализация S3 завершена; `npm run ci` зелёный. Статус — `review`:
ручная проверка на устройстве/эмуляторе не выполнялась, коммит не создан.

**Что сделано.**
- **Далее S2-код вынесен в контроллер.** Новый чистый
  `src/entities/note/model/editLeaseController.ts` владеет `EditSessionState`, таймерами и
  операциями права: acquire по явному действию, renew-heartbeat, release, наблюдение, остановка
  по типизированным исходам. Порты инъектируются; таймеры/`random`/`createUlid` тоже (в
  продакшене — `DEFAULT_EDIT_LEASE_TIMERS`, глобальный `setTimeout` с `unref`, и общий ULID).
  Ни outbox, ни awareness, ни локальных часов TTL в контроллере нет.
- **API.** `leasePaths.observe/renew` + `observeNoteLease`/`renewNoteLease` на `/v2`:
  `GET /notes/{id}/lease` (строгий разбор `LeaseObservation`), `POST .../lease/renew` с
  `editSessionId`/`fence`/`requestId`, ответ — `LeaseGrantResult`. `LEASE_BUSY`/`LEASE_*` остаются
  типизированными `Problem`, не ретраятся автоматически.
- **Наблюдение.** При открытии READY-заметки онлайн-сессия делает один `GET lease` (advisory, не
  право и не acquire). `LEASE_STATE` из v2-кадра применяется к модели без перезахода. `FREE`
  снимает busy-причину и включает доступность Edit (ввод при этом не включается без grant);
  `BUSY` даёт disabled-причину с серверным держателем (`busyBy`/`busyAnotherDevice`).
  `savedRevision` из наблюдения обновляется, документ/хвост не меняются.
- **Heartbeat.** После подтверждённого grant контроллер ставит таймер на
  `EDIT_LEASE_HEARTBEAT_INTERVAL_MS` (10 с из конфига/контракта), renew идёт с текущими
  `editSessionId`/`fence` и новым `requestId` на попытку. После успеха `expiresAt`/grant
  обновляются, следующий heartbeat планируется. Сетевой/`429`/`503` повторяется с тем же
  `requestId` и jitter-backoff (`HTTP_BASE_DELAY_MS`/`HTTP_MAX_ATTEMPTS`, не бесконечно).
  Типизированный `LEASE_*` немедленно прекращает ввод, снимает таймер и не перезапускает renew.
  `LEASE_STATE` без нашего grant/с чужим fence или FREE во время редакции завершает сессию
  (`LEASE_RELEASED`/`LEASE_STALE_FENCE`/`LEASE_BUSY`), локальный хвост остаётся.
- **Интеграция.** Контроллер создаётся на сессию в `noteSession`; его состояние зеркалируется в
  `NoteSessionView.edit` через `onState`. `requestEdit`/`finishEdit` делегируют в контроллер;
  `deactivate`/закрытие вызывает `dispose` (release best-effort только в `AUTHENTICATED`);
  `observe` вызывается на готовой заметке; `onLeaseState` проброшен из realtime-движка;
  `NOTE_DELETED` и auth-отзыв завершают право/снимают heartbeat. Потеря соединения
  (`connected → не connected`) и переход сессии в не-`AUTHENTICATED` при активной редакции
  прекращают онлайн-ввод (`SERVICE_UNAVAILABLE`), локальный хвост остаётся (офлайн-черновик —
  S7). Типизированные `LEASE_*`/`UPGRADE_REQUIRED`/`UNSUPPORTED_PROTOCOL` из `ERROR`-кадров
  также переводятся в `handleLeaseFailure` без маппинга в сетевую ошибку.
- **Модель/UI.** `applyLeaseObservation` сверяет и `editSessionId`, и `fence`, обновляет expiry
  собственного grant и `savedRevision`; потерянные lease-причины больше не блокируют будущий
  явный Edit навсегда (доступность решает наблюдение). `describeEditSessionPresentation`
  показывает типизированный lost-отказ как отказ по коду, а не как busy/сетевую ошибку; busy и
  race-lost используют существующие S2-тексты/`testID`. Новых `COPY`/`testID` не потребовалось.
- **Realtime.** `LEASE_STATE`/`SAVE_RESULT`/`SAVED_UPDATE` доставляются в порты без закрытия
  сокета; non-fatal `LEASE_*` `ERROR`-кадр не рвёт соединение. Тестовый harness записывает эти
  кадры.

**Переписанные ожидания.** В `noteSession.test.ts` прежние S2-проверки acquire/release остались
зелёными после выноса логики в контроллер; добавлены S3-проверки наблюдения, `LEASE_STATE`,
потери соединения, downgrade сессии и ACCESS_REVOKED. В `editSessionState.test.ts` потеря lease
теперь не блокирует повторный явный Edit (причина — S3 AC2/AC5), а `SAVED_REVISION_CONFLICT`
по-прежнему блокирует до S7.

**Проверки.** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npm run ci` — exit 0;
271 test files / 3781 tests. Новые/обновлённые тесты: `editLeaseController.test.ts` (15: observation, acquire/race,
heartbeat, retryable/typed loss, release/dispose/network loss/auth/read-only),
`editLease.test.ts` (renew/observe), `noteSession.test.ts` (S3-интеграция),
`engine.test.ts` (доставка `LEASE_STATE`/`SAVE_RESULT`/`SAVED_UPDATE`, non-fatal lease error),
`editSessionState.test.ts`. Evidence:
`_bmad-output/implementation-artifacts/evidence/E11-S3-gates.txt`.

**Ограничение промежуточного состояния.** После S3 онлайн-редакция и heartbeat работают, но
save-пакета ещё нет (S4): локальный хвост не публикуется. При потере связи/сессии ввод
останавливается без офлайн-черновика (S7). Устройство/эмулятор — внешний пункт приёмки.
