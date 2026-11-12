---
type: prd
status: final
title: "NoteSpaces Mobile — Epic 3: Open note in real time (derived)"
project: notespaces-app
epic: 3
created: "2026-11-12"
derived: true
derivedFrom: "_bmad-output/initiative-notespaces/initiative-notespaces.md (notespaces-backend)"
baseline: "7a03169"
---

# Epic 3 — Open note in real time

> **PRODUCTION NOTE — производный артефакт.**
> Это не исходный PRD продукта. Epic 1 закрыл walking skeleton (офлайн-список из SQLite),
> Epic 2 — авторизованный bootstrap контента (сессия, workspace, реальные заметки, заголовки
> по AD-54/55). Epic 3 добавляет вертикальный срез **открытой заметки в реальном времени без
> редактора**: настоящий контент из `Y.Doc`, WebSocket-апдейты, переподключение и durable
> компакция tail’а. Источник требований — инициатива
> `notespaces-backend/_bmad-output/initiative-notespaces/initiative-notespaces.md`,
> `contracts/asyncapi.yaml` и `contracts/openapi.yaml` (релиз 1.1.0), архитектура —
> `ARCHITECTURE-SPINE.md` (AD-24…AD-55). При расхождении побеждает spine.

## 1. Product

NoteSpaces — offline-first заметки с личными и общими workspace. Epic 2 довёл клиент до
«настоящего приложения на staging»: вход, личный workspace, реальные заметки, заголовки из
скачанного Yjs-контента, офлайн-чтение, бюджет. Но открыть заметку и увидеть её содержимое
приложение всё ещё не умеет: список показывает только строку, а контент живёт в SQLite как
непрозрачный снапшот.

Epic 3 закрывает ровно этот разрыв и **ни строкой больше**: пользователь открывает заметку из
списка, видит её настоящий текст (нативный read-only рендер `Y.Text`/`Y.XmlFragment`, без WebView
и без ввода), получает изменения второго клиента по WebSocket за секунды, переживает разрыв
соединения с backoff, а локальный tail апдейтов персистится и компактится только по durable state
vector — без потери правок и без «оптимистичной» компакции по факту отправки.

**Почему именно этот срез.** R7 (совместное редактирование) требует трёх вещей, которых нет:
бинарного протокола `notespaces-yjs-v1`, одноразовых тикетов и WebSocket-движка. Все три
проверяемы отдельно и не требуют редактора: достаточно read-only рендера и второго клиента
(второй native-документ или node-скрипт с тем же кодеком). Редактор, ввод, awareness-UI, outbox и
sync — следующие эпики; здесь они запрещены, потому что каждый из них меняет владельца состояния
(AD-1, AD-27) и не может быть «заодно».

## 2. Requirements (subset инициативы)

- **R7 — Collaborative content.** Несколько авторизованных участников одновременно работают с
  одной заметкой онлайн без потери корректных конкурентных изменений. Клиент открывает сокет на
  `(userId, noteId)`, обменивается Yjs sync-v1/awareness-v1 кадрами по контракту, принимает
  persisted updates и показывает их. Awareness — только протокол, без UI и курсоров.
- **R9 (остаток) — Offline convergence.** Независимые изменения сходятся через CRDT; компакция
  tail’а выполняется только по `DURABLE_STATE_VECTOR` (AD-34), «отправлено» — не основание.
  Апдейты и кадры чужой generation — в карантин, не применяются (AD-35); автоматического rebase
  нет. Конфликты metadata (AD-31) остаются следующему эпику.
- **R5 (read) — Text notes.** Открытая заметка читает `Y.Doc`: `title` из `doc.getText('title')`,
  тело — из `doc.getXmlFragment('body')` (параграфы, H1/H2, bold/italic/underline/strike).
  Редактор, ввод и WebView не входят: рендер нативный и только для чтения.
- **R8 (realtime) — Offline notes.** Разрыв сети в открытой заметке не теряет ни локальный tail,
  ни уже показанный контент: индикатор честно показывает `reconnecting`/`offline`, переподключение
  идёт с backoff 250 мс–30 с и full jitter, тикет запрашивается заново на каждую попытку.
  Офлайн-список и prefetch Epic 2 остаются работоспособными.
- **R14 — Contract.** Клиент пинит контракт 1.1.0: `RealtimeTicket`, `NoteContent`,
  `notespaces-yjs-v1` из `asyncapi.yaml`, лимиты и коды закрытия. Кодек воспроизводит три
  контрактных hex-вектора байт-в-байт и коммитит собственные golden-векторы sync/awareness,
  сгенерированные пинованной `yjs 13.6.33`.

## 3. Scope

1. **`src/protocol/` — чистый TS-кодек `notespaces-yjs-v1` (AD-42).**
   - lib0 varUint `frameType`: `SYNC 0`, `AWARENESS 1`, `DURABLE_STATE_VECTOR 2`, `PING/PONG 3`,
     `ERROR 127`; `sync-v1` и `awareness-v1` из пинованного `y-protocols 1.0.7`.
   - Кодирование/декодирование кадров, `ProtocolError` (`code`, `message`, `fatal`), лимиты:
     кадр ≤1 MiB, апдейт ≤900 KiB, документ ≤512 KiB, awareness ≤16 KiB.
   - Никаких импортов `react`/`react-native`/`expo` (AD-42). Три hex-вектора из
     `contracts/fixtures.yaml` (`ping abc`, `pong abc`, пустой durable SV) воспроизводятся
     байт-в-байт; собственные golden-векторы sync/awareness генерируются `yjs 13.6.33` и
     коммитятся; round-trip против staging проверяется вручную в приёмке.
2. **Тикет (AD-6, AD-33).**
   - `POST /v1/notes/{noteId}/realtime-ticket` → `ticket` 43 символа, `websocketUrl`,
     `protocol: notespaces-yjs-v1`, `noteGeneration`, `expiresAt` ≤60 с.
   - Тикет передаётся **только** query-параметром WebSocket-URL, не логируется, не кешируется и
     вычищается из текстов ошибок/URL в логах; одноразовый: новая попытка — новый тикет.
3. **Realtime-движок `shared/lib/realtime` (AD-27, AD-33).**
   - Один сокет на `(userId, noteId)` на процесс, subprotocol `notespaces-yjs-v1`, бинарные кадры.
   - После каждого успешного upgrade — sync-step-1 с локальным state vector; приём persisted
     updates и `DURABLE_STATE_VECTOR`; awareness только протоколом; PING/PONG; ERROR-кадр с
     `code` и `fatal`.
   - Коды закрытия по контракту: `1000` → переподключение с backoff; `1002`/`1009` → не
     переподключаться, логировать как дефект; `1008` → разбор по последнему ERROR
     (`ACCESS_REVOKED` → AD-32, `NOTE_DELETED` → остановка и обновление метаданных, истёкший
     тикет → один повтор с новым); `1011`/`1013` → backoff; `4001` → ровно один повтор с новым
     тикетом; `4002` → read-only до миграции, без переподключений.
   - Backoff 250 мс–30 с, full jitter; новый тикет на каждую попытку; background закрывает сокет.
4. **Персистентность tail’а (AD-34).**
   - Миграция v3: `yjs_updates(note_id, generation, seq, update BLOB, acked, quarantined)` с
     PK `(note_id, generation, seq)`; миграция только вперёд; писатель сериализован.
   - Локальная правка сначала персистится в `yjs_updates`, потом отправляется; открытие заметки =
     snapshot + tail по `seq`.
5. **Компакция по `DURABLE_STATE_VECTOR` (AD-34).**
   - DV принимается только для текущей generation и покрывает ровно те локальные апдейты, что
     существовали в момент получения.
   - `Y.diffUpdate(pending, durableSV)` пуст → покрытые апдейты помечаются `acked = 1` и только
     после этого переносятся в `yjs_snapshot`; апдейты после DV остаются непокрытыми.
   - «Отправлено» не основание для компакции; таймера без DV нет.
6. **Generation (AD-35).**
   - Апдейты и кадры чужой generation — в карантин, не применяются; снапшот и tail скоупятся по
     generation; автоматического rebase нет; карантинные строки сохраняются.
7. **Экран открытой заметки (read-only).**
   - Переход из списка по id, контент из `Y.Doc` (нативный рендер без WebView и без ввода),
     заголовок из документа, индикатор соединения (`connected`/`reconnecting`/`offline`/
     `read-only`), состояния `loading`/`error`/`unavailable`.
   - Возврат к списку не ломает prefetch, офлайн-список и бюджет; открытая заметка защищена от
     вытеснения (AD-55).
8. **Тесты и приёмка.**
   - Golden-векторы, таблица кодов закрытия на фейковом сокете, ticket-redaction, порядок
     «персист → отправка», компакция только после DV, карантин generation, лимиты.
   - Convergence-тест AD-44: два клиента (приложение + node-скрипт или два native-документа через
     loopback-транспорт) с duplicate/reorder/delay сходятся.
   - CI без сети: фейковый WS-транспорт с очередью кадров; staging — только ручная приёмка.

## 4. Non-goals (жёстко)

Редактор и WebView/ProseMirror, любой ввод текста, awareness-UI и курсоры, outbox, `sync/push` и
`sync/pull`, change feed, создание/удаление/восстановление заметок, checklist и его поведение,
расписание и occurrence, shared workspace и приглашения, поиск, вложения, push, TanStack Query
(AD-51), Sentry, E2EE, компакция по инициативе таймера без durable SV. Никаких пустых срезов и
таблиц «на будущее»; `widgets`/`features` создаются только под реального потребителя.

## 5. Constraints

- **Контракт неприкосновенен.** `contracts/` (включая `contracts/generated/openapi.d.ts`,
  `contracts/releases/1.1.0/`, `fixtures.yaml`) не редактируется; пин проверяет
  `src/shared/config/__tests__/contractPin.test.ts`. `asyncapi.yaml` — источник трёх hex-векторов,
  `ProtocolError`, лимитов и кодов закрытия.
- **Зависимости.** Добавляется ровно одна: `y-protocols 1.0.7` (есть в Spine Stack). `yjs 13.6.33`
  и `lib0 0.2.120` — существующие точные пины и не меняются. Запрещены `y-websocket`,
  `isomorphic-ws`, `ws`, `uuid`, TanStack Query и любой YAML-парсер. Base64 и кодек конверта —
  свои.
- **WebSocket — глобальный.** В RN используется глобальный `WebSocket`
  (`binaryType = 'arraybuffer'`, subprotocol передаётся конструктором), в node-скрипте — глобальный
  `WebSocket` Node 22; сторонняя WS-библиотека не вводится.
- **Тикеты.** Не логировать, не кешировать, не переиспользовать, не класть в URL логов и
  сообщений об ошибках. В отчётах — только email, без пароля и тикета.
- **Хранилище.** Один SQLite-файл WAL; все записи — через сериализованный писатель
  (`writerQueue.ts`); миграция v3 только вперёд; `yjs_updates` появляется впервые.
- **Сессия и сеть.** `fetch`/WebSocket инициируют только движки `shared/lib/*`; `pages` и
  `widgets` не импортируют `shared/lib` (Steiger `local/pages-no-shared-lib`). В `DEGRADED`
  realtime не подключается; `REJECTED` — read-only.
- **React Compiler включён** (`app.json → experiments.reactCompiler: true`) и игнорирует
  рукописные массивы зависимостей: значения переносятся в замыкание/вызов, регрессии
  закрываются тестами-стражами (как дефект смены аккаунта в Epic 2).
- **Окружение.** Windows, PowerShell 5.1, Node 22.23.4, npm; release-сборка x86_64 на
  debug-keystore, эмулятор `emulator-5554` (4 ГБ), Metro недоступен — release без Metro.
  `adb input text` теряет символы — ввод по одному символу с паузой 100–150 мс.
- **Гейты.** `npm run ci` = `tsc --noEmit && oxlint && steiger ./src && vitest run` → 0;
  `npx steiger` без аргумента падает (TTY) — гейт всегда `steiger ./src`.
- **Staging.** `https://notespaces-backend-staging.afanasienka.workers.dev/v1`, realtime
  `wss://notespaces-backend-staging.afanasienka.workers.dev/v1/realtime`; аккаунт
  `notespaces.e2e.20261111215646@example.com`, workspace `01M75ZGGNQ9419TA45QD8SFEFF`,
  25 заметок `TEXT` с контентом («staging hitl»). Проверено 2026-11-12: login `200`, `GET /me`
  `200`, `POST /notes/{id}/realtime-ticket` `201` — ticket 43 символа (`[A-Za-z0-9_-]{43}`),
  `websocketUrl` `wss://…/v1/realtime/notes/{noteId}` без query, `protocol: notespaces-yjs-v1`,
  `noteGeneration: 1`, `expiresAt` ≈60 с от серверного времени (клиент видит +1.6 с из-за
  расхождения часов стенда). HTTP-пробы — только `System.Net.Http.HttpClient` +
  `TryAddWithoutValidation`; `curl.exe` в этой среде теряет кавычки.

## 6. Staging seed (операционная необходимость)

Контент и тикеты уже засеяны и выдаются staging: 25 `TEXT`-заметок в личном workspace. Seeding
backend-скриптом (`scripts/staging-hitl-smoke.mjs`) в этом эпике **не требуется** и не
выполняется: клиент не создаёт заметок. Для live-update второй клиент — node-скрипт из
`scripts/`, использующий **тот же** кодек `src/protocol/`: login → ticket → WS → sync-step-1 →
update, меняющий `title`. Скрипт запускается вручную, не в CI, и не печатает тикет.

## 7. Acceptance criteria эпика

1. **Открытие заметки.** Тап по строке списка открывает заметку по id; контент берётся из
   `Y.Doc` (snapshot + tail), заголовок — из `doc.getText('title')`, тело — нативный read-only
   рендер `Y.XmlFragment` (параграфы, H1/H2, bold/italic/underline/strike), без WebView и без
   ввода. Пока контент грузится — `loading`; ошибка — `error` с повтором; вытесненный/недоступный
   контент — явное состояние `unavailable` (AD-55).
2. **Индикатор соединения.** В открытой заметке виден `connected`/`reconnecting`/`offline`/
   `read-only`; `DEGRADED` не открывает сокет; `REJECTED` показывает read-only, а не пустой экран.
3. **Live-update.** Второй клиент (node-скрипт с тем же кодеком) после sync-step-1 отправляет
   update, меняющий `title`; в открытой заметке на устройстве текст и заголовок обновляются без
   перезапуска за секунды (цель ≤5 с, измеряется).
4. **Разрыв.** Авиарежим в открытой заметке переводит индикатор в `reconnecting`/`offline`;
   локальный tail не теряется; сеть возвращается → новый тикет, sync-step-1, состояние сходится;
   backoff 250 мс–30 с, full jitter, новый тикет на каждую попытку.
5. **Коды закрытия.** `4001` воспроизведён на staging (два подключения с одним тикетом) и даёт
   ровно один повтор с новым тикетом; `1013`/`1008` воспроизводятся, если достижимы. Остальные
   коды закрыты табличным тестом на фейковом сокете (`1000`, `1002`, `1009`, `1011`, `4002`,
   `1008`+`ACCESS_REVOKED`/`NOTE_DELETED`/expired ticket).
6. **Компакция.** Тест «update → `DURABLE_STATE_VECTOR` → компакция»: покрытые апдейты получают
   `acked = 1` и переносятся в `yjs_snapshot`; апдейт, пришедший после DV, не покрыт и не
   компактится; `yjs_updates` очищается только для покрытых и `acked`; «отправлено» само по себе
   компакцию не запускает.
7. **Generation.** Апдейт старой generation не применяется и уходит в карантин (тест + проверка,
   что снапшот не перезаписан); карантинные строки сохраняются; rebase не автоматический.
8. **Лимиты.** Кадр >1 MiB, апдейт >900 KiB, документ >512 KiB, awareness >16 KiB отвергаются
   **до отправки** с типизированной причиной и тестом.
9. **Кодек.** Три контрактных hex-вектора воспроизводятся байт-в-байт; golden-векторы
   sync/awareness сгенерированы `yjs 13.6.33` и закоммичены; в `src/protocol` нет импортов
   `react`/`react-native`/`expo`; round-trip с staging выполнен вручную.
10. **Тикеты.** 43 символа, ≤60 с, одноразовый, привязан к `userId`/`noteId`/`noteGeneration`/
    `workspaceAuthorizationEpoch`; передаётся только query-параметром; не логируется, не
    кешируется, вычищается из ошибок (тест на перехват логов).
11. **Гейты и границы.** `npm run ci` — 0; grep-проверки (`heroui-native`, hex, `StyleSheet.create`,
    `fetch`/`axios`/`NetInfo`, `shared/lib` в `pages`, RN/Expo в `src/protocol`) — 0 совпадений;
    дерево чистое; каждая стори закоммичена с id.
12. **Отчёт.** `epic-3-final-report.md`: стори и коммиты, что проверено и чем, числа
    (кадры/апдейты/время сходимости/размер снапшота), отклонения, открытые вопросы, staging email
    без пароля.

## 8. Definition of done

Пользователь на staging открывает заметку из списка и видит её настоящий текст; второй клиент
меняет заголовок, и он появляется в открытой заметке за секунды; разрыв сети не теряет tail и
завершается переподключением с новым тикетом; компакция выполняется только по durable state
vector, апдейты чужой generation уходят в карантин; лимиты и коды закрытия покрыты тестами; все
гейты зелёные; отчёт и коммиты на месте. Редактор, ввод, awareness-UI, outbox и sync в эпик не
входят.
