---
status: final
stepsCompleted: [1, 2, 3, 4]
baseline_commit: 7a03169
epic: 3
inputDocuments:
  - "_bmad-output/planning-artifacts/epic-3/PRD.md"                                                             # ПРОИЗВОДНЫЙ (derived: true) — главный вход по объёму
  - "_bmad-output/planning-artifacts/architecture/architecture-notespaces-app-2026-11-11/ARCHITECTURE-SPINE.md"  # источник истины (AD-24…AD-55)
  - "_bmad-output/planning-artifacts/architecture/architecture-notespaces-app-2026-11-11/ARCHITECTURE-RATIONALE.md"
  - "_bmad-output/planning-artifacts/architecture/architecture-notespaces-app-2026-11-11/OPEN-QUESTIONS.md"      # Q-4 — владелец пакета protocol
  - "_bmad-output/implementation-artifacts/epic-2-final-report.md"                                               # форма чисел, дефекты и уроки эпика 2
  - "_bmad-output/implementation-artifacts/measurements.md"                                                      # разделы S2.5–S2.8 — эталон замеров
  - "_bmad-output/planning-artifacts/epic-2/epics.md"                                                            # эталон формы сводки
  - "_bmad-output/implementation-artifacts/epic-2/stories/E2-S1-foundation-contract-config-api-client.md"        # эталон формата файла стори
  - "_bmad-output/implementation-artifacts/epic-2/stories/E2-S7-notes-list-ui-and-offline-states.md"             # эталон формата файла стори
  - "contracts/releases/1.1.0/asyncapi.yaml"                                                                     # notespaces-yjs-v1: frameType, ProtocolError, closeCodes, limits, reconnect
  - "contracts/releases/1.1.0/openapi.yaml"                                                                      # RealtimeTicket, createRealtimeTicket, NoteContent
  - "contracts/fixtures.yaml"                                                                                    # realtimeFrames, yjsSchema, noteContentBootstrap
  - "contracts/releases/1.1.0/sync-core.json"                                                                    # пин sync-core: yjs 13.6.33 / y-protocols 1.0.7
note: >
  PRD.md в этом каталоге — производный артефакт Epic 3 (derived: true): он дистиллирует R7, остаток R9,
  read-часть R5, realtime-часть R8 и R14 из родительской инициативы и фиксирует вариант A (открытая заметка
  в реальном времени, БЕЗ редактора). При расхождении PRD со spine побеждает spine (AD-24…AD-55) — так
  записано и в самом PRD. Это сводка эпика: полные тексты стори (AC, файлы, проверка, «вне объёма»)
  живут в отдельных файлах `_bmad-output/implementation-artifacts/epic-3/stories/E3-S<N>-<slug>.md`,
  здесь — только таблица, одна строка цели и ссылка.
  UX-контракта (DESIGN.md/EXPERIENCE.md) в репозитории нет: UX-DR1…UX-DR4 выведены из PRD §3.7, §7 AC1–AC2,
  AD-47, AD-52/AD-53 и явно помечены как не-UX-спецификация.
  Baseline нарезки — `7a03169`; рабочее дерево на входе было чистым, кроме неотслеживаемого каталога
  `_bmad-output/planning-artifacts/epic-3/` (PRD этого прохода).
---

# notespaces-app — Epic 3: Open note in real time

## Overview

Epic 1 закрыл офлайн-список из SQLite; Epic 2 — авторизованный bootstrap контента: вход, личный workspace,
25 реальных заметок, заголовки из скачанного Yjs-контента (AD-54/AD-26), офлайн-чтение, бюджет и вытеснение
(AD-55). Осталось ровно одно: **открыть заметку и увидеть её содержимое**, причём живым.

Epic 3 добавляет вертикальный срез «открытая заметка в реальном времени без редактора»: тап по строке списка
открывает заметку по id, контент берётся из `Y.Doc` (snapshot + tail), заголовок — из `doc.getText('title')`,
тело — нативный read-only рендер `Y.XmlFragment('body')`; изменения второго клиента приходят по WebSocket
(`notespaces-yjs-v1`), разрыв переживается backoff'ом с новым тикетом на каждую попытку, локальный tail
персистится и компактится **только** по `DURABLE_STATE_VECTOR`, апдейты с generation, отличной от текущей,
уходят в карантин.

**Почему это отдельный эпик и почему без редактора.** R7 требует трёх вещей, которых нет ни в одном эпике:
бинарного протокола `notespaces-yjs-v1`, одноразовых тикетов и WebSocket-движка. Все три проверяемы
без ввода текста: достаточно read-only рендера и второго клиента (node-скрипт с тем же кодеком). Редактор,
awareness-UI, outbox и sync — следующие эпики: каждый из них меняет владельца состояния (AD-1, AD-27) и не
может быть «заодно» (PRD §4).

Нарезано **8 стори**, каждая проверяема отдельно, без forward-зависимостей: S1 фундамент (`src/protocol/` +
тест-инфраструктура WS) → S2 тикет → S3 realtime-движок → S4 миграция v3 и durable tail → S5 компакция по
DV → S6 экран открытой заметки → S7 conformance (сходимость, лимиты, коды закрытия) → S8 приёмка эпика.

Источник истины по требованиям — производный `epic-3/PRD.md` + родительская инициатива; по архитектуре —
`ARCHITECTURE-SPINE.md` (AD-24…AD-55); по бинарному формату — `contracts/releases/1.1.0/asyncapi.yaml`
(не редактируется).

## Requirements Inventory

### Functional Requirements

FR1 (R14, AD-42) — **Кодек `notespaces-yjs-v1`.** `src/protocol/` — чистый TS-модуль: lib0 varUint `frameType`
(`SYNC 0`, `AWARENESS 1`, `DURABLE_STATE_VECTOR 2`, `PING/PONG 3`, `ERROR 127`), `sync-v1` и `awareness-v1`
из пинованного `y-protocols 1.0.7`, кодирование/декодирование кадров, `ProtocolError` (`code`, `message`,
`fatal`), лимиты. Никаких импортов `react`/`react-native`/`expo`. → S1, S7.

FR2 (R14) — **Векторы.** Три контрактных hex-вектора (`ping abc` → `03 03 61 62 63`, `pong abc` → те же байты,
пустой durable SV → `02 01 00`) воспроизводятся байт-в-байт; собственные golden-векторы sync/awareness
генерируются `yjs 13.6.33`/`y-protocols 1.0.7` и коммитятся; round-trip с staging — в приёмке. → S1, S7.

FR3 (R7, AD-6) — **Тикет.** `POST /v1/notes/{noteId}/realtime-ticket` → `ticket` 43 символа (`[A-Za-z0-9_-]{43}`),
`websocketUrl`, `protocol: notespaces-yjs-v1`, `noteGeneration ≥ 1`, `expiresAt` ≤60 с; одноразовый, только
query-параметр WebSocket-URL, не логируется, не кешируется, вычищается из ошибок. → S2, S8.

FR4 (R7, AD-2, AD-33) — **Realtime-движок.** Один сокет на `(userId, noteId)` на процесс, subprotocol
`notespaces-yjs-v1`, `binaryType = 'arraybuffer'`, sync-step-1 с локальным state vector после каждого upgrade,
приём persisted updates и `DURABLE_STATE_VECTOR`. → S3, S7.

FR5 (R7) — **Awareness только протоколом.** awareness-v1 кадры кодируются/декодируются и складываются в
эфемерное состояние; UI, курсоров и персиста нет. → S3.

FR6 (R7, AD-33) — **PING/PONG, ERROR и коды закрытия.** `PING`/`PONG`, `ERROR` с `code`/`fatal`; таблица:
`1000` → reconnect; `1002`/`1009` → стоп + дефект; `1008` → по последнему ERROR (`ACCESS_REVOKED` → AD-32,
`NOTE_DELETED` → стоп, истёкший тикет → один повтор); `1011`/`1013` → backoff; `4001` → ровно один повтор
с новым тикетом; `4002` → read-only без переподключений; backoff 250 мс–30 с full jitter, новый тикет на
каждую попытку, background закрывает сокет. → S3, S7, S8.

FR7 (R9, AD-34) — **Durable tail.** Миграция v3 `yjs_updates(note_id, generation, seq, update, acked,
quarantined)`, PK `(note_id, generation, seq)`; локальная правка сначала персистится, потом отправляется;
открытие заметки = snapshot + tail по `seq`. → S4, S7.

FR8 (R9, AD-35) — **Generation.** Апдейты, пришедшие с generation, отличной от `notes.note_generation`
(generation приходит из тикета/открытого документа — в кадре её нет: `SYNC`/`DURABLE_STATE_VECTOR` несут только
байты Yjs, `ERROR` — только `{code, message, fatal}`), уходят в карантин и не применяются; снапшот и tail
скоупятся по generation; карантинные строки сохраняются; автоматического rebase нет. → S4, S5, S7.

FR9 (R9, AD-34) — **Компакция по `DURABLE_STATE_VECTOR`.** DV принимается только для generation, переданной
вместе с байтами (сам кадр generation не несёт), и покрывает ровно апдейты, существовавшие в момент получения;
`Y.diffUpdate(pending, durableSV)` пуст → `acked = 1`, затем перенос в `yjs_snapshot`; «отправлено» — не
основание; таймера без DV нет. → S5, S7, S8.

FR10 (R5 read, AD-27) — **Экран открытой заметки.** Переход из списка по id; контент из `Y.Doc`
(snapshot + tail); заголовок из `doc.getText('title')`; тело — нативный read-only рендер `Y.XmlFragment`
(параграфы, H1/H2, bold/italic/underline/strike); без WebView и без ввода. → S6.

FR11 (R8, AD-33/AD-36) — **Индикатор соединения.** `connected`/`reconnecting`/`offline`/`read-only`;
`DEGRADED` не открывает сокет, `REJECTED` показывает read-only, а не пустой экран. → S3, S6.

FR12 (R8) — **Разрыв не теряет.** Авиарежим в открытой заметке: контент и локальный tail сохраняются,
индикатор честный; сеть вернулась → новый тикет, sync-step-1, состояние сходится. → S3, S4, S6, S8.

FR13 (R14, AD-44) — **Conformance.** Сходимость двух клиентов после duplicate/reorder/delay; лимиты кадра
1 MiB / апдейта 900 KiB / документа 512 KiB / awareness 16 KiB отвергаются до отправки; таблица кодов
закрытия на фейковом сокете; ticket-redaction; карантин generation; компакция только после DV. CI без сети. →
S7, S8.

FR14 (R7) — **Приёмка и отчёт.** Staging + release x86_64: live-update заголовка вторым клиентом (цель ≤5 с,
измеряется), разрыв и восстановление, `4001`; итоговый `epic-3-final-report.md` с числами, отклонениями и
открытыми вопросами. → S8.

**Вне объёма (жёстко, PRD §4):** редактор и WebView/ProseMirror, любой ввод текста, awareness-UI и курсоры,
outbox, `sync/push` и `sync/pull`, change feed, создание/удаление/восстановление заметок, checklist и его
поведение, расписание и occurrence, shared workspace и приглашения, поиск, вложения, push, TanStack Query
(AD-51), Sentry, E2EE, компакция по таймеру без durable SV, пустые срезы и таблицы «на будущее».

### NonFunctional Requirements

NFR1 — **Гейты:** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src` (без аргумента падает — TTY),
`npx vitest run`, `npm run ci` — 0 в каждой стори.
NFR2 — **Границы:** `contracts/` не редактируется (пин проверяет `src/shared/config/__tests__/contractPin.test.ts`);
`src/protocol` без `react`/`react-native`/`expo`; `heroui-native` только в `shared/ui`; hex только в токенах;
`StyleSheet.create` только в `shared/ui`; `pages`/`widgets` не импортируют `shared/lib` (Steiger
`local/pages-no-shared-lib`); сеть (`fetch`, `WebSocket`) инициируют только движки `shared/lib/*`.
NFR3 — **Тесты без сети и без секретов:** `globalThis.fetch` в setup падает; WS-тесты — только фейковый сокет;
реальных таймеров нет (часы, планировщик и `random` инъектируются); тикеты не попадают в `console`, ошибки,
QLite и файлы.
NFR4 — **Лимиты и числа:** кадр ≤1 MiB (1048576), апдейт ≤900 KiB (921600), документ ≤512 KiB (524288),
awareness ≤16 KiB (16384), `maxConnectionsPerUserPerNote` 5, backoff 250–30000 мс; значения живут в
`src/protocol/limits.ts` и реэкспортируются `shared/config/realtime.ts`, в потребителях дублей нет.
NFR5 — **Тикеты:** 43 символа, ≤60 с, одноразовый, привязан к `userId`/`noteId`/`noteGeneration`/
`workspaceAuthorizationEpoch`; передаётся только query-параметром; в отчётах — только email, без пароля и тикета.
NFR6 — **Трассируемость:** одна стори — один коммит с id (`feat(E3-S<n>): …`); отчёт по стори — в её файле;
числа — в `measurements.md` (§ S3.1–S3.4), не в коде.
NFR7 — **Сборка и стенд:** staging-конфиг build-time (AD-45); стори с нативным/сборочным эффектом (S6, S8)
пересобирают release x86_64, ставят APK и проверяют AC на `emulator-5554`; HTTP-пробы — только
`System.Net.Http.HttpClient` + `TryAddWithoutValidation` (не `curl.exe`).
NFR8 — **React Compiler:** `app.json → experiments.reactCompiler: true` игнорирует рукописные массивы
зависимостей — значения переносятся в замыкание/вызов, регрессии закрываются тестами-стражами (урок эпика 2).
NFR9 — **Сессия:** каждая операция несёт `epoch`; смена аккаунта в одном процессе не оставляет состояния
движка (реестр сокетов, backoff, awareness, карантин) — регрессионные тесты-стражи (урок эпика 2, дефект 7.1).

### Additional Requirements

AR1 — **Одна новая зависимость:** `y-protocols 1.0.7` (точный пин, S1). `yjs 13.6.33` и `lib0 0.2.120` не
меняются. Запрещены `y-websocket`, `isomorphic-ws`, `ws`, `uuid`, любой YAML-парсер, TanStack Query.
Base64 и кодек конверта — свои (`src/shared/lib/content/codec/base64.ts`, `src/protocol`). → S1.
AR2 — **WebSocket — глобальный:** в RN — `globalThis.WebSocket` (`binaryType = 'arraybuffer'`, subprotocol
передаётся конструктором), в node-скрипте — `WebSocket` Node 22. Сторонняя WS-библиотека не вводится. → S2, S3.
AR3 — **Хранилище:** один SQLite-файл WAL, все записи через `withExclusiveTransaction`/`writerQueue`
(`withTransactionAsync` запрещён), миграции только вперёд; v3 добавляет `yjs_updates`. → S4, S5.
AR4 — **Владельцы состояния (AD-27, AD-41):** `Y.Doc` персистит только `shared/lib/content`; сокет держит
только `shared/lib/realtime`; `realtime` не импортирует `content` и `storage`; обмен — значениями через
инъектированные порты. → S3, S4, S5.
AR5 — **Идентичность комнаты (AD-2):** ключ сокета — только `(userId, noteId)`; workspace-, connection- и
user-производные ключи запрещены. → S3.
AR6 — **Один сокет и тикет на upgrade (AD-33):** один сокет на пару на процесс независимо от числа экранов;
тикет запрашивается непосредственно перед upgrade, не кешируется и не переиспользуется. → S2, S3.
AR7 — **Барьер авторизации (AD-32):** `ACCESS_REVOKED`/`1008` → закрыть сокет, отбросить записи, пометить
«доступ отозван»; purge-объём — забота sync-эпика, здесь только fence и закрытие. → S3.
AR8 — **Защита открытой заметки от вытеснения (AD-55):** пока экран открыт, `setOpenNoteId` держит строки
заметки; вытеснение их не трогает; после ухода защита снимается. → S6.
AR9 — **Заголовок — производная с одним писателем (AD-26):** после живого апдейта `notes.title`
пересчитывает только контентный слой с дебаунсом 300 мс; экран читает `Y.Doc`, а не колонку. → S4, S6.
AR10 — **Наблюдаемость без секретов и контента (AD-39):** `ticket`, токены, тело заметки и Yjs-пейлоады не
логируются; допустимы ID, коды, счётчики кадров/апдейтов/размеров. → S2, S3, S7.
AR11 — **Conformance (AD-44):** в CI исполняются доступные фикстуры (`realtimeFrames`, `yjsSchema`,
`noteContentBootstrap`) и собственные тесты: golden-векторы, коды закрытия, сходимость, карантин, компакция.
YAML-парсера в стеке нет — нужные секции транскрибируются в TS и сверяются построчно с пиновым
`contracts/fixtures.yaml`. → S1, S7.
AR12 — **Staging как проверяемая среда:** `apiOrigin` staging, realtime
`wss://notespaces-backend-staging.afanasienka.workers.dev/v1/realtime`; аккаунт
`notespaces.e2e.20261111215646@example.com`, workspace `01M75ZGGNQ9419TA45QD8SFEFF`, 25 `TEXT`-заметок;
`POST /notes/{id}/realtime-ticket` → `201` (проверено 2026-11-12). → S2, S8.
AR13 — **Слои и пустые срезы (AD-50):** `pages` не импортируют `shared/lib`; новые срезы — только под
реального потребителя; `src/protocol` живёт вне FSD-слоёв как переиспользуемый модуль (AD-42), и если
Steiger пометит его, исключение точечное и с обоснованием, а не перенос кодека. → S1, S6.
AR14 — **`clientID` документа случайный и не 1 (AD-43):** `clientID = 1` допустим только в тестовых
документах и golden-векторах. → S1, S4, S7.
AR15 — **Среда закреплена на сборке (AD-45):** `websocketUrl` из ответа тикета обязателен и является
единственным источником URL сокета (пустое/невалидное/чужое значение — `INVALID_REQUEST`/
`UNEXPECTED_REALTIME_HOST`, фолбэка нет); `REALTIME_ORIGIN` — только ожидаемый хост для проверки
принадлежности закреплённой среде. → S2, S3.

### UX Design Requirements

UX-контракта в репозитории нет; ниже — инварианты из PRD §3.7, §7 AC1–AC2, AD-47 и AD-52/AD-53, не являющиеся
UX-спецификацией.

UX-DR1 — **Состояния открытой заметки:** `loading` (скелетон), `error` (сообщение + повтор),
`unavailable` (контент не загружен и без сети не вернуть), `ready`. Пустой экран вместо состояния
невозможен. → S6.
UX-DR2 — **Индикатор соединения:** четыре различимых состояния с `testID`
(`note-connection-connected` / `-reconnecting` / `-offline` / `-read-only`) и русскими подписями; `connected`
только после успешного upgrade и отправленного sync-step-1. → S3, S6.
UX-DR3 — **Read-only рендер:** заголовок и тело читаются как текст: параграфы, H1/H2, bold/italic/underline/
strike; ни одного элемента ввода, клавиатуры, каретки и `contentEditable`; стили — только `shared/ui` и
семантические токены (AD-52/AD-53). → S6.
UX-DR4 — **Переход из списка:** тап по строке открывает заметку по id; возврат не ломает список, prefetch,
бюджет и офлайн-чтение. → S6.

### FR Coverage Map

| Требование | Стори | Что покрыто |
| --- | --- | --- |
| FR1 (R14) | 3.1, 3.7 | `src/protocol/`: frameType, sync-v1/awareness-v1, DV, PING/PONG, ERROR, лимиты; без RN/Expo |
| FR2 (R14) | 3.1, 3.7 | три контрактных hex-вектора байт-в-байт + собственные golden-векторы sync/awareness |
| FR3 (R7) | 3.2, 3.3, 3.8 | `POST /realtime-ticket`, 43 символа, ≤60 с, одноразовый, только query, redaction |
| FR4 (R7) | 3.3, 3.7 | один сокет на `(userId, noteId)`, subprotocol, sync-step-1, persisted updates, DV |
| FR5 (R7) | 3.3 | awareness-v1 как протокол: декодирование и эфемерное состояние, без UI и персиста |
| FR6 (R7) | 3.3, 3.7, 3.8 | PING/PONG, ERROR, таблица кодов закрытия, backoff 250 мс–30 с, тикет на попытку, background |
| FR7 (R9) | 3.4, 3.7 | миграция v3 `yjs_updates`, «персист → отправка», открытие = snapshot + tail по `seq` |
| FR8 (R9) | 3.4, 3.5, 3.7 | карантин generation, пришедшей с апдейтом (в кадре её нет), снапшот не перезаписан, строки сохранены, rebase не автоматический |
| FR9 (R9) | 3.5, 3.7, 3.8 | компакция только по DV, `acked = 1` до переноса, апдейты после DV не покрыты, без таймера |
| FR10 (R5) | 3.6 | навигация из списка, заголовок из `Y.Text`, тело из `Y.XmlFragment`, без WebView и ввода |
| FR11 (R8) | 3.3, 3.6 | четыре состояния индикатора; `DEGRADED` без сокета; `REJECTED` — read-only |
| FR12 (R8) | 3.3, 3.4, 3.6, 3.8 | авиарежим не теряет tail и контент; новый тикет; sync-step-1; сходимость |
| FR13 (R14) | 3.7, 3.8 | сходимость duplicate/reorder/delay, лимиты до отправки, таблица кодов, redaction |
| FR14 (R7) | 3.8 | staging + устройство: live-update ≤5 с, разрыв, `4001`, отчёт и числа |

**Покрытие PRD §3 (Scope):**

| §3 | Пункт | Стори |
| --- | --- | --- |
| 1 | `src/protocol/` — кодек, векторы, лимиты | 3.1, 3.7 |
| 2 | Тикет (AD-6, AD-33) | 3.2, 3.8 |
| 3 | Realtime-движок (AD-27, AD-33) | 3.3, 3.7 |
| 4 | Персистентность tail'а (AD-34) | 3.4 |
| 5 | Компакция по DV (AD-34) | 3.5 |
| 6 | Generation (AD-35) | 3.4, 3.5 |
| 7 | Экран открытой заметки (read-only) | 3.6 |
| 8 | Тесты и приёмка | 3.7, 3.8 |

**Покрытие PRD §7 (Acceptance criteria эпика):**

| AC | Пункт | Стори |
| --- | --- | --- |
| 1 | Открытие заметки: id из списка, snapshot + tail, title из `Y.Text`, тело read-only, `loading`/`error`/`unavailable` | 3.6 |
| 2 | Индикатор соединения; `DEGRADED` без сокета; `REJECTED` read-only | 3.3, 3.6 |
| 3 | Live-update вторым клиентом, цель ≤5 с, измеряется | 3.8 |
| 4 | Разрыв: `reconnecting`/`offline`, tail не теряется, новый тикет, backoff 250 мс–30 с | 3.3, 3.4, 3.6, 3.8 |
| 5 | Коды закрытия: `4001` на staging, остальные — табличный тест | 3.3, 3.7, 3.8 |
| 6 | Компакция: DV → `acked` → снапшот; апдейт после DV не покрыт; «отправлено» не компактит | 3.5, 3.7 |
| 7 | Generation: старая generation в карантин, снапшот не перезаписан, rebase не автоматический | 3.4, 3.5, 3.7 |
| 8 | Лимиты >1 MiB / >900 KiB / >512 KiB / >16 KiB отвергаются до отправки | 3.1, 3.3, 3.7 |
| 9 | Кодек: три вектора, golden-векторы, нет RN/Expo, round-trip с staging | 3.1, 3.7, 3.8 |
| 10 | Тикеты: 43 символа, ≤60 с, одноразовый, только query, не логируется/кешируется, redaction | 3.2, 3.7 |
| 11 | Гейты и границы: `ci` 0, grep-проверки 0, дерево чистое, коммит с id | 3.1–3.8 |
| 12 | Отчёт `epic-3-final-report.md` с числами, отклонениями, открытыми вопросами | 3.8 |

## Epic List

### Epic 1: Walking skeleton — офлайн-список заметок (закрыт)

Пользователь без сети видит список из 1000 заметок из SQLite; каркас, токены, HeroUI за `shared/ui`, миграции,
репозиторий и гейты готовы к следующему эпику. В этом проходе не пересматривается.

### Epic 2: Authorized content bootstrap (закрыт)

Вход на staging → личный workspace → 25 реальных заметок → заголовки из скачанного Yjs-контента (AD-54) →
офлайн-чтение → бюджет и вытеснение (AD-55). В этом проходе не пересматривается; правки Epic 2 допускаются
только как узкие точки подключения, перечисленные в S6.

### Epic 3: Open note in real time (этот проход)

Пользователь открывает заметку из списка, видит её настоящий текст (нативный read-only рендер `Y.Text`/
`Y.XmlFragment`), получает изменения второго клиента по WebSocket за секунды, переживает разрыв с backoff,
а локальный tail апдейтов персистится и компактится только по durable state vector — без потери правок.
**FRs covered:** FR1–FR14. **NFRs:** NFR1–NFR9. **UX-DR:** UX-DR1–UX-DR4. **Стори:** 8 (3.1–3.8).

### Epics 4+ — не нарезаются в этом проходе

Только границы, чтобы требования не выглядели забытыми:

- **Редактор (R5 в полном объёме):** WebView-зеркало ProseMirror, версионированный конверт моста, схема на
  границе (AD-43), `editor-web/`; ввод текста и локальные правки как первоклассный поток.
- **Awareness-UI:** курсоры и присутствие поверх уже существующего протокола (AD-27: UI — сменная проекция).
- **Outbox и sync (R8 в полном объёме, R9):** `sync/push`/`sync/pull`, change feed, конфликты metadata
  (AD-29/AD-30/AD-31), курсор и `authorization_generation`.
- **Удаление и корзина (R13):** tombstone/restore/purge, retention (AD-46), полный purge-объём AD-32.
- **Checklist, расписание, occurrence (R6, R10–R12):** AD-49, AD-40.
- **Shared workspace и приглашения (R3, R4):** AD-48.
- **Вложения (R15), push, поиск, E2EE** — отложенные границы родительского spine.

## Story List

| ID | Название | Цель одной строкой | Зависит от | AD | Проверка | Файл стори |
| --- | --- | --- | --- | --- | --- | --- |
| E3-S1 | Фундамент: кодек `notespaces-yjs-v1` и WS-тест-инфраструктура | `src/protocol/` с frameType, sync-v1/awareness-v1, DV, PING/PONG, ERROR, лимитами, тремя контрактными и собственными golden-векторами, плюс фейковый сокет и фейковый сервер для остальных стори | — | AD-5, AD-15, AD-42, AD-44, AD-50 | `vitest` (векторы, round-trip, лимиты, malformed), `npm run ci`, grep «в `src/protocol` нет RN/Expo» | [E3-S1](../../implementation-artifacts/epic-3/stories/E3-S1-protocol-codec-and-ws-test-infrastructure.md) |
| E3-S2 | Тикет realtime | `POST /v1/notes/{id}/realtime-ticket` в `shared/api`: 43 символа, ≤60 с, только query, без кеша/повтора/логов, с redaction и типизированными отказами | S1 | AD-5, AD-6, AD-15, AD-33, AD-36, AD-38, AD-39, AD-45, AD-50 | `vitest` (FakeTransport, redaction, валидация), staging-probe `201` | [E3-S2](../../implementation-artifacts/epic-3/stories/E3-S2-realtime-ticket-and-redaction.md) |
| E3-S3 | Realtime-движок | Один сокет на `(userId, noteId)`: subprotocol, sync-step-1, кадры, awareness без UI, PING/PONG, ERROR, таблица кодов закрытия, backoff 250 мс–30 с full jitter, новый тикет на попытку, background, `epoch` | S1, S2 | AD-2, AD-5, AD-27, AD-32, AD-33, AD-34, AD-36, AD-41, AD-50 | `vitest` (реестр, таблица кодов, backoff, epoch, AppState) на фейковом сокете | [E3-S3](../../implementation-artifacts/epic-3/stories/E3-S3-realtime-engine.md) |
| E3-S4 | Durable tail и generation | Миграция v3 `yjs_updates`, порядок «персист → отправка», снапшот + tail по `seq`, карантин апдейтов с generation, отличной от текущей (generation — аргумент вызова, не поле кадра) | S3 | AD-5, AD-25, AD-26, AD-27, AD-34, AD-35, AD-43, AD-50 | `vitest` (миграция v2→v3, порядок записи, карантин, открытие документа) | [E3-S4](../../implementation-artifacts/epic-3/stories/E3-S4-durable-tail-and-generation-quarantine.md) |
| E3-S5 | Компакция по durable state vector | Компакция только по DV: покрытие ровно существовавших апдейтов, `acked = 1` до переноса в `yjs_snapshot`, «отправлено» не основание, таймера нет | S4 | AD-5, AD-25, AD-27, AD-34, AD-35, AD-55 | `vitest` (DV покрывает/не покрывает, порядок, идемпотентность), замеры `[S3.3]` | [E3-S5](../../implementation-artifacts/epic-3/stories/E3-S5-durable-state-vector-compaction.md) |
| E3-S6 | Экран открытой заметки | Тап по строке → заметка по id, read-only нативный рендер `Y.Text`/`Y.XmlFragment`, заголовок из документа, индикатор `connected`/`reconnecting`/`offline`/`read-only`, состояния `loading`/`error`/`unavailable`, защита от вытеснения | S5 | AD-24, AD-26, AD-27, AD-33, AD-35, AD-41, AD-43, AD-47, AD-50, AD-52, AD-53, AD-55 | `vitest` (чистые ядра, состояния, разбор `Y.XmlFragment`), release x86_64 + `adb` + evidence | [E3-S6](../../implementation-artifacts/epic-3/stories/E3-S6-open-note-readonly-screen.md) |
| E3-S7 | Conformance: сходимость, лимиты, коды | Convergence-тест AD-44 (duplicate/reorder/delay), лимиты до отправки, таблица кодов закрытия, redaction, карантин и компакция интеграционно, фикстуры `realtimeFrames`/`yjsSchema` | S1–S6 | AD-5, AD-33, AD-34, AD-35, AD-42, AD-44 | `vitest` (convergence, limits, close-codes), CI без сети, замеры `[S3.2]` | [E3-S7](../../implementation-artifacts/epic-3/stories/E3-S7-conformance-convergence-and-limits.md) |
| E3-S8 | Приёмка эпика | Staging + release x86_64: live-update ≤5 с, разрыв и восстановление, `4001`, `unavailable` на устройстве, гейты/границы/зависимости, `epic-3-final-report.md` и числа | S1–S7 | AD-6, AD-15, AD-33, AD-34, AD-35, AD-39, AD-44, AD-45, AD-50, AD-55 | все гейты + staging + `adb` + отчёт, замеры § S3.4 | [E3-S8](../../implementation-artifacts/epic-3/stories/E3-S8-epic-acceptance.md) |

## Epic 3: инварианты и порядок

**Epic goal.** Довести клиент от «список с заголовками» до «открытая заметка, которая живёт»: настоящий
контент из `Y.Doc`, realtime-канал по закреплённому бинарному контракту, durable tail и компакция по
durable state vector — без редактора, без ввода, без outbox и без sync.

**Что эпик доказывает и что нет.** Доказывает: контракт `notespaces-yjs-v1` исполняется в коде байт-в-байт
(три hex-вектора и собственные golden-векторы), тикет одноразовый и не утекает, сокет один на пару и живёт
по таблице кодов, разрыв переживается backoff'ом с новым тикетом, tail персистится до отправки и компактится
только по DV, чужая generation не применяется, открытая заметка рендерится нативно и обновляется живым
апдейтом, два клиента сходятся после duplicate/reorder/delay. Не доказывает: редактирование и ввод,
awareness-UI, сходимость metadata-конфликтов, offline-создание, purge и retention, checklist и расписания.

### Инварианты эпика (действуют на все стори)

1. **Контракт неприкосновенен:** `contracts/` (включая `contracts/fixtures.yaml`, `releases/1.1.0/`,
  `generated/openapi.d.ts`) не редактируется; `contractPin.test.ts` зелёный; `asyncapi.yaml` — источник
  frameType, `ProtocolError`, лимитов и кодов закрытия.
2. **Одна новая зависимость:** `y-protocols 1.0.7`; `yjs`/`lib0` остаются точными пинами; `y-websocket`,
  `isomorphic-ws`, `ws`, `uuid`, YAML-парсер, TanStack Query не появляются.
3. **`src/protocol` — чистый TS:** ни `react`, ни `react-native`, ни `expo`, ни `@/`-алиасов в приложение;
  зависимость только от `yjs`, `y-protocols`, `lib0` и относительных модулей.
4. **Сеть — только в движках:** `WebSocket` создаётся только в `src/shared/lib/realtime` (+ тесты);
  `fetch` — в `src/shared/api` и движках; `pages`/`widgets` не импортируют `shared/lib` (Steiger).
5. **Тесты без сети и без реальных таймеров:** фейковый сокет с очередью кадров, фейковый сервер,
  инъектированные часы/планировщик/`random`; `globalThis.fetch` в setup падает.
6. **Тикеты не логируются, не кешируются, не переиспользуются:** один тикет — один upgrade; в отчётах и
  логах только `noteId`, `traceId`, коды и длины.
7. **Хранилище:** один SQLite WAL, все записи через `withExclusiveTransaction`/`writerQueue`, миграции только
  вперёд; `yjs_updates` появляется впервые в v3 и только с колонками AD-34.
8. **Владельцы состояния:** `Y.Doc` — `shared/lib/content`; сокет — `shared/lib/realtime`; `realtime` не
  импортирует `content`/`storage`; экран не пишет ни в БД, ни в сокет.
9. **`title` пишет только контентный слой** (AD-26) с дебаунсом 300 мс; экран читает `Y.Text`.
10. **`epoch` сессии:** состояние движка (реестр сокетов, backoff, awareness, карантин) скоупится сессией;
    смена аккаунта в одном процессе не оставляет сокетов, таймеров и кадров прошлой сессии.
11. **React Compiler:** нельзя полагаться на массивы зависимостей `useMemo`/`useEffect` — значения
    переносятся в замыкание/вызов, состояние живёт в чистых ядрах с тестами-стражами.
12. **Одна стори — один коммит** с id (`feat(E3-S<n>): …`); дерево чистое; числа — в `measurements.md`.
13. **Объём не расширяется:** находка, требующая редактора/outbox/sync/awareness-UI/checklist/расписания, —
    открытый вопрос или запись в `deferred-work.md`, а не реализация.

### Порядок реализации и зависимости

```text
E3-S1 (фундамент: src/protocol + контрактные и golden-векторы + фейковый сокет/сервер)
  └── E3-S2 (тикет: POST /realtime-ticket, 43 символа, ≤60 с, redaction)
        └── E3-S3 (движок: один сокет, sync-step-1, кадры, awareness, ping/pong, ERROR, коды, backoff, epoch)
              └── E3-S4 (миграция v3 yjs_updates, «персист → отправка», snapshot + tail, карантин generation)
                    └── E3-S5 (компакция по DURABLE_STATE_VECTOR)
                          └── E3-S6 (экран открытой заметки: навигация, read-only рендер, индикатор)
                                └── E3-S7 (conformance: сходимость, лимиты, коды закрытия)
                                      └── E3-S8 (приёмка эпика: staging, устройство, отчёт)
```

Обоснование порядка: (а) без кодека и фейкового сокета нельзя написать ни один realtime-тест — S1 идёт
первой и включает обе зависимости; (б) без тикета не существует upgrade, а без upgrade нет ни одного кадра
— S2 перед S3; (в) движок обязан отдавать апдейты, но персистить их может только контентный слой, поэтому
durable tail (S4) идёт сразу после движка и до компакции (S5): компакция без tail нечего проверять;
(г) экран (S6) — первый потребитель, которому нужны и документ, и статус соединения, поэтому он после S5;
(д) conformance (S7) требует все три слоя сразу; (е) приёмка (S8) требует всё остальное. Обратных
зависимостей нет: каждая стори опирается только на предыдущие.

## Риски

1. **S1 — самая «чужеродная» стори.** Кодек пишется впервые и проверяется байтами: ошибка в varUint или в
   порядке sync-подтипов проявится только на staging. Смягчение: три контрактных вектора + собственные
   golden-векторы от пинованных `yjs`/`y-protocols` + round-trip на staging в S8.
2. **`src/protocol` вне FSD-слоёв.** Steiger 0.10.0 может пометить каталог `src/protocol` как неизвестную
   структуру. Смягчение: точечное исключение в `steiger.config.ts` с обоснованием AD-42 (модуль позже
   выносится в пакет), а не перенос кодека и не ослабление правила `local/pages-no-shared-lib`.
3. **Тикет как секрет в чужом коде.** Любая строка лога с URL сокета содержит тикет. Смягчение: единственная
   точка построения URL (`shared/lib/realtime/ticketUrl.ts`), redaction на всех сообщениях об ошибках,
   тест на перехват `console`, grep-AC «тикет не встречается в `pages`/`entities`/`storage`».
4. **Один сокет на процесс + смена аккаунта** — точный класс дефекта Epic 2 (7.1). Смягчение: реестр
   ключуется `(userId, noteId)`, состояние скоупится `epoch`, регрессионные тесты-стражи в S3 и S6.
5. **React Compiler игнорирует deps-массивы.** Эффект открытия/закрытия сокета может «не перезапуститься»
   при смене `noteId` или сессии. Смягчение: значения переносятся в замыкание, состояние — в чистом ядре
   (`noteSession.ts`), тест-страж на смену ключа.
6. **Лимиты до отправки, а не после.** 1 MiB кадра и 900 KiB апдейта легко «проверить» уже после
   `socket.send`, что бессмысленно. Смягчение: проверка в `encodeFrame`/`encodeUpdate` (S1) + тест, что
   сокет не получил ни байта при превышении (S7).
7. **DV покрывает не те апдейты.** Если считать покрытие по «текущему» набору, а не по набору на момент
   получения, поздний апдейт будет ошибочно помечен `acked` и потерян. Смягчение: high-water `seq` в момент
   DV и тест «апдейт после DV не покрыт» (S5, S7).
8. **`unavailable` на устройстве недостижим** (унаследовано из Epic 2, 7.2). Смягчение: в S6 сценарий
   сделан достижимым детерминированно — заметка вне окна prefetch + авиарежим + открытие; если и это
   окажется недостижимым, состояние фиксируется как открытый вопрос и запись в `deferred-work.md`, а не
   «проверено тестами».
9. **`emulator-5554` и release-сборка** — единственный способ доказать живой апдейт; Gradle может собрать
   UP-TO-DATE и скрыть расхождение дерева. Смягчение: сборка фиксируется командой и кодом возврата, APK
   ставится из этого дерева, сценарий — с числами и скриншотами.
10. **Staging-поведение `4001`/`1013`/`1008` не гарантировано.** `4001` воспроизводим (два upgrade одним
    тикетом); `1013`/`1008` могут быть недостижимы без нагрузки/удаления заметки. Смягчение: таблица кодов
    закрыта тестом (S3, S7), а недостижимость на staging фиксируется как факт с причиной (S8).
11. **Node 22 против Node 24 в spine** — отклонение Epic 1 сохраняется; скрипт живого апдейта (S8) должен
    запускаться на 22.23.4. Смягчение: скрипт использует глобальный `WebSocket` Node и тот же кодек; способ
    запуска TS-скрипта фиксируется командой и кодом возврата.
12. **`y-protocols` тянет `lib0`/`yjs` второй раз.** Точные пины обязаны совпасть, иначе в дереве окажутся
    две копии `yjs` и state vector перестанет сходиться. Смягчение: `npm ls yjs lib0` в S1 и S8 даёт одно
    дерево без дублей.

## Приложение A. Стек и пины, используемые эпиком

| Что | Версия | Откуда |
| --- | --- | --- |
| Expo SDK / `expo` | 58.0.23 | `package.json` Epic 1 |
| React Native / React | 0.88.1 / 19.3.1 | там же |
| Expo Router | 58.0.30 | там же |
| `expo-sqlite` | 58.0.15 | там же |
| `@shopify/flash-list` | 2.3.3 | там же |
| `yjs` | **13.6.33** (точный пин, существующий) | `package.json`, `sync-core.json` |
| `lib0` | **0.2.120** (точный пин, существующий) | там же |
| `y-protocols` | **1.0.7** (единственная новая зависимость, E3-S1) | spine Stack, `sync-core.json` |
| TypeScript / oxlint / steiger / vitest | 7.0.2 / 1.93.0 / 0.10.0 / 5.1.0 | `package.json` Epic 1 |
| Контракт | 1.1.0 (`RealtimeTicket`, `maxInboundFrameBytes` 1048576, closeCodes) | `contracts/releases/1.1.0`, пин `7a03169` |
| Фикстуры | `contracts/fixtures.yaml`, sha256 `521dfc3d…` | пиновый артефакт клиента |
| Staging REST | `https://notespaces-backend-staging.afanasienka.workers.dev/v1` | `src/shared/config/env.ts` |
| Staging realtime | `wss://notespaces-backend-staging.afanasienka.workers.dev/v1/realtime` | PRD §5, `asyncapi.yaml` |

Других зависимостей эпик не добавляет: ни `y-websocket`, ни `isomorphic-ws`, ни `ws`, ни `uuid`, ни
YAML-парсера, ни TanStack Query, ни библиотеки base64.

## Приложение B. Открытые вопросы и границы (не решаются в эпике)

1. **Q-4 (владелец пакета `protocol`)** остаётся открытым: пакета `notespaces-yjs-v1` нет, клиент живёт со
   своей копией в `src/protocol/` и сверяется контрактными и собственными golden-векторами. Переоткрывается
   при старте web/PWA-клиента.
2. **Интервал `PING` контрактом не задан.** В S3 фиксируется значение 25 000 мс (`REALTIME_PING_INTERVAL_MS`)
   как клиентское решение: оно переживает типичные idle-timeout прокси и не создаёт трафик чаще секунды.
3. **Чек-лист вне объёма:** `yjsSchema` содержит и CHECKLIST-документ, и трассу отказа дублирующегося ULID;
   в этом эпике исполняется только TEXT-часть (пустые TEXT/CHECKLIST-документы и их state vector), а отказ
   `DOCUMENT_SCHEMA_INVALID` для дублирующегося ULID отложен до эпика checklist — записано в S7 как
   отклонение с причиной.
4. **`unavailable` на устройстве** остаётся риском 8: семантика зафиксирована (терминальный
   `404`/`409`/схема или `EVICTED`; офлайн без контента — `error` с повтором), а достижимый сценарий —
   вытеснение на синтетически малом `contentBudgetBytes` (локальная правка конфига без коммита). Если стенд
   его не даст — открытый вопрос и запись в `deferred-work.md`, без подмены тестами.
5. **`1013`/`1008` на staging** могут быть недостижимы без нагрузки/удаления заметки — фиксируется фактом
   в S8, а не имитацией.
6. **Бюджет 64 MiB и вытеснение** не пересматриваются (AD-55, Q-3 закрыт); открытая заметка защищена, но
   изменение бюджета — настройка конфига, а не решение эпика.
7. **Скрипт живого апдейта** (S8) — единственный инструмент, который запускает второй клиент; он не входит
   в CI и не печатает тикет. Способ запуска: `scripts/realtime-live-update.mts` (`.mts` не попадает под
   `tsconfig.include: ["**/*.ts"]`, поэтому `allowImportingTsExtensions` не нужен) с импортом
   `../src/protocol/index.ts` и запуском `node --experimental-strip-types …`; в конце `process.exit(0)`, иначе
   `Awareness`-интервал и сокет держат процесс. Fallback — `.ts` + `allowImportingTsExtensions` с обоснованием.
8. **Типизированные маршруты:** `.expo/types/router.d.ts` генерируется Expo Router и gitignored
   (`.gitignore`: `.expo/`), но входит в `tsconfig.include` (`.expo/types/**/*.ts`); после добавления
   `app/note/[noteId].tsx` он устаревает, и перед `tsc` его удаляют/перегенерируют. В коммит файл не входит.

## Приложение C. Проверка на staging: инструменты и ограничения

- **HTTP-пробы — только `System.Net.Http.HttpClient`** с `TryAddWithoutValidation` для `Authorization`.
  `curl.exe` в этой среде теряет кавычки и даёт ложные ответы (зафиксировано в Epic 2).
- **`POST /v1/notes/{noteId}/realtime-ticket`** проверен 2026-11-12: `201`, `ticket` 43 символа
  (`[A-Za-z0-9_-]{43}`), `websocketUrl` `wss://…/v1/realtime/notes/{noteId}` без query,
  `protocol: notespaces-yjs-v1`, `noteGeneration: 1`, `expiresAt` ≈60 с от серверного времени.
- **Тикет — секрет.** В логах, отчётах и скриншотах допускаются только длина/паттерн и `noteId`; тикет
  печатать запрещено (в том числе в скрипте живого апдейта).
- **`4001`** воспроизводится двумя upgrade'ами с одним тикетом; выполняется на staging в S8 и только на
  приёмочном аккаунте (одноразовых аккаунтов не требуется).
- **Устройство:** release-сборка x86_64 (`.\gradlew.bat :app:assembleRelease
  -PreactNativeArchitectures=x86_64`), `adb install -r`, `am force-stop`/`am start -W`; скриншоты —
  `cmd /c "adb exec-out screencap -p > …"` (PowerShell портит PNG); `uiautomator dump` для `testID`.
- **Авиарежим:** `adb shell cmd connectivity airplane-mode enable|disable`; backoff наблюдается по logcat
  (только коды и задержки, без тикетов и контента).
- **Креды** — только в `.env.local` и SecureStore; в отчётах и документах допускается только email.

## Validation summary (шаг 4 скилла)

| Проверка | Результат |
| --- | --- |
| Каждое требование PRD §3 покрыто хотя бы одной стори | Да: §3.1 → 3.1/3.7, §3.2 → 3.2/3.8, §3.3 → 3.3/3.7, §3.4 → 3.4, §3.5 → 3.5/3.7, §3.6 → 3.4/3.5/3.7, §3.7 → 3.6, §3.8 → 3.7/3.8 |
| Каждый AC PRD §7 покрыт хотя бы одной стори | Да: AC1–AC12 → таблица «Покрытие PRD §7» (ни одной пустой ячейки) |
| Нет forward-зависимостей внутри эпика | Да: строго линейно S1 → S2 → S3 → S4 → S5 → S6 → S7 → S8; каждая стори ссылается только на предыдущие |
| S1 — фундамент, остальные по возрастанию | Да: S1 даёт кодек и фейковый сокет/сервер; S2 тикет; S3 движок; S4 tail; S5 компакция; S6 экран; S7 conformance; S8 приёмка |
| У каждой стори есть конкретные файлы/пути и команды проверки | Да: «Файлы/пути» + «Проверка» в каждом файле стори; гейты `tsc`/`oxlint`/`steiger ./src`/`vitest`/`npm run ci`, для S6/S8 — release x86_64 и `adb` |
| `src/protocol` явно без RN/Expo | Да: инвариант 3, AC S1, grep-AC в S1/S8 |
| `y-protocols 1.0.7` — единственная новая зависимость | Да: AR1, AC1 S1, AC7 S8 (`git diff 7a03169 -- package.json`) |
| Числа лимитов и backoff совпадают с контрактом и PRD | Да: 1048576 / 921600 / 524288 / 16384 / 250 / 30000 / 43 / 60 с — NFR4, AC S1, AC S2, AC S3, AC S7 |
| Каждая стори проверяема отдельно | Да: свои AC, файлы, команды; S6/S8 дополнительно требуют staging + release x86_64 + `adb` |
| Замеры — часть стори | Да: S5 → `measurements.md` § S3.3, S6 → § S3.1, S7 → § S3.2, S8 → § S3.4 и `epic-3-final-report.md` |
| Объём не шире PRD | Да: ни редактора, ни ввода, ни awareness-UI, ни outbox, ни sync, ни checklist, ни расписания; grep-AC в S8 |
| Пустых срезов нет | Да: `src/protocol` (потребители — S3, S7), `shared/lib/realtime` (потребитель — S6), `yjs_updates` (потребитель — S5), `pages/note-view` (потребитель — S6); «на будущее» ничего не создаётся |
| Полные тексты стори не дублируются здесь | Да: AC, файлы, проверка и «вне объёма» — в файлах стори (колонка «Файл стори») |
