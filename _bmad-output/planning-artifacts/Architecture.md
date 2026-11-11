---
type: architecture
status: final
project: notespaces-app
derived: true
derivedFrom: "architecture/architecture-notespaces-app-2026-11-11/ARCHITECTURE-SPINE.md"
---

<!-- PRODUCTION NOTE: производный артефакт. Ниже — точная копия ARCHITECTURE-SPINE.md,
     подготовленная как Architecture.md для процесса нарезки стори. Источник истины —
     ARCHITECTURE-SPINE.md (и ARCHITECTURE-RATIONALE.md, OPEN-QUESTIONS.md рядом с ним).
     При расхождении побеждает spine. -->
---
name: "NoteSpaces Mobile"
type: architecture-spine
purpose: build-substrate
altitude: "project — мобильный клиент; наследует initiative spine"
paradigm: "Локально-первая реплика: SQLite-проекция + Yjs-контент под одним оркестратором; редактор — сменная проекция"
scope: "iOS/Android клиент NoteSpaces: локальное хранилище, outbox, Yjs-store, realtime, редактор, сессия"
status: final
created: "2026-11-11"
updated: "2026-11-11"
binds: [R1, R2, R3, R4, R5, R6, R7, R8, R9, R10, R11, R12, R13, R14, R15]
sources:
  - "_bmad-output/initiative-notespaces/initiative-notespaces.md"
  - "_bmad-output/initiative-notespaces/architecture-notespaces/architecture-notespaces.md"
  - "notespaces-backend/contracts/openapi.yaml"
  - "notespaces-backend/contracts/asyncapi.yaml"
  - "notespaces-backend/contracts/README.md"
  - "notespaces-backend/contracts/environments.yaml"
  - "notespaces-backend/contracts/fixtures.yaml"
companions:
  - "ARCHITECTURE-RATIONALE.md"
  - "OPEN-QUESTIONS.md"
---

# Architecture Spine — NoteSpaces Mobile

## Design Paradigm

У клиента три вида состояния, у каждого ровно один владелец:

- **Проекция (SQLite)** — подтверждённое сервером состояние плюс производные для чтения. Из неё рисуется список, навигация и расписание, в том числе офлайн.
- **Контент (Yjs)** — единственная правда о тексте заметки. `Y.Doc` живёт в нативном JS (Hermes), редактор в WebView — его сменное зеркало.
- **Намерение (outbox)** — всё, что ещё не подтверждено сервером, в виде неизменяемых байтов команд.

Транспорты разделены так же строго: REST принадлежит `sync/`, WebSocket — `realtime/`. Оркестратор решает, **когда** наступает сессия, и следит, чтобы одновременно не шло больше одного push и одного pull.

```mermaid
flowchart TB
  APP["app/ — маршруты Expo Router и провайдеры"] --> PAGES["pages/ — экраны"]
  PAGES --> WIDGETS["widgets/ — составные блоки"]
  PAGES --> FEATURES["features/ — действия пользователя"]
  WIDGETS --> FEATURES
  WIDGETS --> ENTITIES["entities/ — модели и UI сущностей"]
  FEATURES --> ENTITIES
  FEATURES --> SHUI["shared/ui — обёртки HeroUI, токены"]
  ENTITIES --> SHUI
  ENTITIES --> SHLIB["shared/lib — движки: protocol, storage, content, sync, realtime, session"]
  FEATURES --> SHAPI["shared/api — REST-клиент, query-фабрики"]
  PAGES -.->|"запрещено: только через entities и features"| SHLIB
```

Слои FSD и направление импортов — только вниз (AD-50). Движки живут в `shared/lib` и не являются сущностями; экран не импортирует их напрямую, а знает только публичные API `entities/*` и `features/*` (AD-41).

## Inherited Invariants

Родительский spine: `notespaces-backend/_bmad-output/initiative-notespaces/architecture-notespaces/architecture-notespaces.md`. ID не перенумеровываются; наши решения продолжают нумерацию с AD-24, поэтому ссылка на AD-3 всегда означает одно и то же.

| Inherited | From parent | Binds here |
| --- | --- | --- |
| AD-1 — один владелец на класс состояния | initiative | SQLite — проекция, Y.Doc — контент, outbox — намерение; клиент владеет только неподтверждённым и проекцией подтверждённого. |
| AD-2 — идентичность комнаты = noteId | initiative | Ключ сокета — только `(userId, noteId)`; workspace-, connection- и user-производные ключи запрещены. |
| AD-3 — контент сходится через Yjs | initiative | Никакого JSON-замещения контента и last-write-wins; заголовок тоже Yjs. |
| AD-4 — схема контента v1 | initiative | Ровно `meta` + `title` + один типовой корень; узлы, marks и ULID элементов checklist — по контракту. |
| AD-5 — durable before ack | initiative | Компакция только по `DURABLE_STATE_VECTOR`; лимиты кадра 1 MiB / апдейта 900 KiB / документа 512 KiB соблюдает клиент. |
| AD-6 — авторизация до комнаты | initiative | Одноразовый тикет на заметку, 43 символа, ≤60 с; query редактируется во всех телеметрических границах. |
| AD-7 — command/change репликация | initiative | Outbox, `commandId`, атомарная страница pull с курсором, барьер generation. |
| AD-8 — конфликты metadata явные | initiative | Клиент показывает base/local/remote/currentVersion и создаёт новую команду. |
| AD-9 — удаление через tombstone | initiative | `noteGeneration` продвигается; клиент карантинит апдейты старой generation. |
| AD-10 — personal workspace — инвариант БД | initiative | Следствие для UI: для `PERSONAL` нет удаления, передачи и приглашений; сама защита — на сервере. |
| AD-11 — две роли | initiative | `OWNER`/`MEMBER` — только UX; удаление workspace — saga, клиент её не отменяет. |
| AD-12 — ротация сессий и replay-детект | initiative | Single-flight refresh, `requestId`, 30-секундное окно повтора. |
| AD-13 — парольная идентичность | initiative | Только email/password; никаких писем, magic link и OAuth в v1. |
| AD-14 — серия и occurrence | initiative | Расписание и даты occurrence не пересчитываются на клиенте; ID occurrence формирует сервер. |
| AD-15 — контракты как релизы | initiative | Клиент пинит иммутабельный релиз контракта, не ветку. |
| AD-16 — бинарники вне транзакционных хранилищ | initiative | В v1 клиент не создаёт, не хранит и не передаёт бинарные вложения; Yjs и REST несут только идентификатор. |
| AD-17 — изоляция сред | initiative | Хосты и issuer/audience берутся из закреплённого `environments.yaml`. |
| AD-18 — граница offline | initiative | Офлайн: заметки, контент, расписание. Только онлайн: вход, workspace, участники, приглашения. |
| AD-19 — инициализация заметки сервером | initiative | Офлайн-созданный документ сливается с каноническим серверным; своя инициализация не каноническая. |
| AD-20 — правило recurring checklist | initiative | Для recurring `checked` в Yjs игнорируется, читается overlay occurrence; иначе `checked` авторитетен. |
| AD-21 — версия расписания в агрегате заметки | initiative | Команды расписания используют `noteBaseVersion`; отдельной версии расписания нет. |
| AD-22 — переноса заметки нет в v1 | initiative | UI не предлагает «переместить в workspace». |
| AD-23 — ограниченная эксплуатация | initiative | 429, 1013 и backoff — штатные состояния, а не баг. |

## Invariants & Rules

### AD-24 — Клиент — реплика, а не кэш [ADOPTED]

- **Binds:** R8, R9; `storage/`, `sync/`, `content/`
- **Prevents:** трактовку локальной БД как кэша, который можно сбросить и перезагрузить, — то есть потерю неподтверждённых правок и курсора.
- **Rule:** Локальная БД хранит проекцию подтверждённого, очередь неподтверждённых команд, Yjs-снапшот с tail и метаданные сессии. Любой экран обязан отрисоваться из БД без сетевого запроса. Очистка БД допустима только по AD-32 (отзыв доступа), AD-37 (смена пользователя и явный logout) и AD-46 (purge).

### AD-25 — Одно хранилище, одна транзакция [ADOPTED]

- **Binds:** R8; `storage/`
- **Prevents:** проекцию и контент в разных хранилищах, из-за чего заголовок и апдейт нельзя обновить согласованно, а после падения снапшот расходится с проекцией.
- **Rule:** Один SQLite-файл в режиме WAL: проекция, outbox, курсор, `yjs_snapshot`, `yjs_updates`. Все записи идут через один сериализованный писатель. Транзакция записи — `withExclusiveTransactionAsync`; `withTransactionAsync` запрещён, потому что в него могут присоединиться чужие запросы. Ссылочная целостность обеспечивается репозиториями, а не `PRAGMA foreign_keys`, который на выделенном соединении не гарантирован. Миграции версионированы и только вперёд.

### AD-26 — Заголовок — производная с одним писателем [ADOPTED]

- **Binds:** R5, R8; `storage/`, `content/`
- **Prevents:** двух владельцев одного значения, когда экран пишет заголовок в SQLite, а Yjs — свой, и список расходится с документом; а также потерю заголовка при падении в окне дебаунса.
- **Rule:** `notes.title` — производная колонка. Пишет её только контентный слой, отдельной транзакцией после дебаунса 300 мс, всегда пересчитывая из `doc.getText('title')`. Запись идемпотентна и повторяется при каждой загрузке документа, поэтому падение в окне дебаунса исправляется при следующем открытии или префетче. Ни экраны, ни sync-обработчики эту колонку не пишут. Открытая заметка читает Y.Doc, а не колонку; список может отставать не более чем на окно дебаунса.

### AD-27 — Владелец контента — нативный Y.Doc, редактор сменный [ADOPTED]

- **Binds:** R5, R7; `content/`, `editor-web/`, `realtime/`
- **Prevents:** WebView становится вторым источником истины, а сокет — вторым владельцем контента; выгрузка WebView теряет правки, а редактор начинает диктовать модель хранения.
- **Rule:** `Y.Doc` живёт в `content/` и персистится только им. Сокет открывает и держит `realtime/`; `content/` не открывает соединений, а получает апдейты и durable state vector от `realtime/`. WebView — зеркало с отдельным `clientID`; обмен идёт версионированным конвертом моста (`{v:1, type, b64}`) через `postMessage`, потому что `postMessage` принимает только строку: бинарные апдейты кодируются в base64 и режутся на чанки по 256 KiB. Перезагрузка WebView не теряет данных: состояние восстанавливается из нативного документа. Зеркало отправляет апдейт сразу после каждой транзакции, без локального батчинга, поэтому потеря при убийстве WebView ограничена одним postMessage-обменом. Замена редактора не затрагивает `storage/`, `sync/`, `realtime/`.

### AD-28 — Офлайн-создание начинается с локального документа [ADOPTED]

- **Binds:** R5–R9; `sync/`, `content/`
- **Prevents:** черновик в SQLite до ответа сервера (два пути кода и два поведения заметки) либо ожидание сети, нарушающее R8.
- **Rule:** `CREATE_NOTE` сразу создаёт локальный Y.Doc с корнями v1 и кладёт команду в outbox. Контентная синхронизация не начинается до `READY`; тикет до `READY` не запрашивается. После подтверждения локальный и серверный канонический документы сливаются Yjs-мержем. Локальный документ несёт `meta.schemaVersion` и `meta.noteType`, но после слияния авторитетна серверная `meta`: клиент её принимает, а не перезаписывает. Если серверная версия схемы выше локальной или `noteType` не совпал, заметка переходит в read-only и карантинится — «исправлять» чужую мета нельзя. Проверяется runtime-тестом сходимости с повышением `schemaVersion`, а не статической фикстурой.

### AD-29 — Outbox хранит байты, не объекты [ADOPTED]

- **Binds:** R8, R9; `sync/`
- **Prevents:** пересборку payload после постановки в очередь, из-за которой меняются значения (добавленное поле, иная нормализация числа) и сервер видит уже другую команду.
- **Rule:** Команда хранится как `(commandId, type, payloadJson, state, attempts, conflictJson)`. Отправка и любой ретрай передают сохранённую строку без изменений. Изменение сущности после постановки в очередь — новая команда с новым ULID; payload существующей команды не редактируется. Коалесценция — только замена неотправленной команды новой.

### AD-30 — Один оркестратор и фиксированный порядок сессии [ADOPTED]

- **Binds:** R8, R9; `sync/`
- **Prevents:** параллельные push и pull, частично применённые страницы, курсор, уехавший вперёд применённых данных, и «зависшие» команды после падения.
- **Rule:** Только sync-оркестратор мутирует outbox, курсор и ack-состояние; одновременно не более одного push и одного pull. Сессия — один конвейер с одним порядком: [полный initial snapshot (`snapshot: true`, `watermark` сохраняется), только если курсора нет] → push → pull до `hasMore:false` → тикеты для открытых и изменённых заметок → Yjs-обмен → компакция. Страница и `nextCursor` применяются одной транзакцией; изменения применяются в порядке страницы, повторный `changeId` игнорируется. Частично применённая страница запрещена. Ответ, требующий initial sync, перезапускает конвейер с начала. На старте команды в `IN_FLIGHT` возвращаются в `PENDING` с теми же байтами. Результат с `duplicate: true` терминален ровно как исходный; `COMMAND_ID_REUSED` — терминальный `REJECTED` без ретрая. Сессия запускается по foreground, восстановлению сети, локальному коммиту и явному жесту; батч — не более 50 команд.

### AD-31 — CONFLICT паркует ветку сущности [ADOPTED]

- **Binds:** R9–R12; `sync/`, `features/`
- **Prevents:** отправку последующих команд той же сущности с устаревшей baseVersion, которая перезаписывает чужое решение; потерю самого конфликта между перезапусками.
- **Rule:** `CONFLICT` сохраняется в `outbox.conflictJson` (base/local/remote/currentVersion), команда переходит в `PARKED`, последующие команды той же сущности не отправляются. Pull продолжает применяться к проекции, но не снимает `PARKED` и не переписывает сохранённый конфликт. Резолюция создаёт новую команду против `currentVersion`, а `PARKED` становится `RESOLVED`. `REJECTED` не откатывает контент: сущность помечается «не сохранено», зависимые команды тоже становятся `REJECTED`, пользователю показывается `problem.code`. Для `ACCESS_REVOKED` действует AD-32.

### AD-32 — Барьер авторизации и purge [ADOPTED]

- **Binds:** R2–R4, R9, R13; `sync/`, `storage/`, `realtime/`
- **Prevents:** сокет переживает отзыв и продолжает персистить, а purge удаляет маппинг заметки к workspace раньше, чем закрыт сокет.
- **Rule:** Порядок строгий и не переупорядочивается: (1) fence — запрет локальных записей для workspace, (2) закрытие его сокетов, (3) вычищение проекции и контента, (4) отброс его команд, (5) маркер «доступ отозван» без данных. Объём purge задаётся `invalidates` в изменении, если он есть; иначе — весь workspace. Остаётся только идентификатор workspace и флаг. Страница с `authorizationGeneration` выше локальной применяется атомарно старым курсором, затем курсор переходит в новую generation. `WORKSPACE_LIFECYCLE` для owner данные не вычищает, но pull и выдача тикетов для этого workspace прекращаются; owner сохраняет только статус удаления и restore. `INITIAL_SYNC_REQUIRED` — полный снапшот после purge manifest.

### AD-33 — Realtime: один сокет, тикет на каждый upgrade, назначенные коды [ADOPTED]

- **Binds:** R7; `realtime/`
- **Prevents:** утечку соединений, повторное использование тикета, подключение без свежей авторизации и неопределённое поведение на закрытии.
- **Rule:** Один сокет на `(userId, noteId)` на процесс независимо от числа экранов; владелец — `realtime/`. Тикет запрашивается непосредственно перед upgrade, не кешируется и не логируется. После каждого успешного upgrade отправляется sync-step-1 с локальным state vector. Background закрывает сокеты; backoff 250 мс–30 с full jitter, новый тикет на каждую попытку. Коды закрытия обрабатываются так: `1000` — переподключение с backoff; `1002` и `1009` — не переподключаться, логировать как дефект (клиент обязан не отправлять кадры сверх лимитов); `1008` — разбирать по последнему `ERROR`-кадру: `ACCESS_REVOKED` → AD-32, `NOTE_DELETED` → остановка и обновление метаданных, истёкший тикет → один повтор с новым; `1011` и `1013` — backoff; `4001` — ровно один повтор с новым тикетом; `4002` — заметка read-only до миграции, переподключений нет. `ERROR` несёт `code` и `fatal`: при `fatal: true` после назначенного действия работа с заметкой прекращается, при `false` соединение продолжается.

### AD-34 — Компакция только по durable state vector [ADOPTED]

- **Binds:** R7–R9; `content/`, `realtime/`
- **Prevents:** клиент считает сохранённым то, что сервер не закоммитил, и выбрасывает единственную копию правки; DV от чужой generation покрывает не те апдейты.
- **Rule:** Локальная правка сначала персистится в `yjs_updates` (`note_id`, `generation`, `seq`), затем отправляется. `DURABLE_STATE_VECTOR` принимается только для текущей generation документа и покрывает ровно те локальные апдейты, что существовали в момент его получения; более поздние не покрыты. Слияние tail в `yjs_snapshot` выполняется, когда `Y.diffUpdate(pending, durableSV)` пуст: контентный слой помечает покрытые апдейты `acked = 1` и только после этого переносит их в снапшот. «Отправлено» не основание для компакции. Открытие заметки = snapshot + tail по `seq`. Клиент не отправляет апдейт больше 900 KiB и не даёт документу превысить 512 KiB, показывая предел пользователю.

### AD-35 — Generation: карантин и явный rebase [ADOPTED]

- **Binds:** R9, R13; `content/`, `sync/`
- **Prevents:** правки из старой generation молча применяются к восстановленной заметке, а компакция уничтожает материал, нужный для решения пользователя.
- **Rule:** Апдейты и команды с generation ниже текущей кладутся в карантин и не применяются. `NOTE_GENERATION_STALE` останавливает синхронизацию заметки и требует явного решения пользователя. Строки старой generation сохраняются до решения; одна строка снапшота на заметку запрещена — снапшот и tail скоупится по generation. Автоматического rebase нет.

### AD-36 — Сессия переживает офлайн, logout — только явный [ADOPTED]

- **Binds:** R1; `session/`, `sync/`, `realtime/`
- **Prevents:** холодный старт без сети уходит в logout и вычищает офлайн-данные; параллельные refresh отзывают семейство; ответ, пришедший после logout, применяется к уже очищенному хранилищу.
- **Rule:** Состояния сессии: `AUTHENTICATED`, `DEGRADED` (access истёк, refresh не выполнен из-за сети), `REJECTED` (сервер отказал), `LOGGED_OUT`. Холодный старт с refresh-токеном всегда пытается refresh; сетевая ошибка переводит в `DEGRADED`, где чтение и запись локально разрешены, а выгрузка — нет. `REJECTED` — только при отказе сервера (невалидный/отозванный refresh): данные остаются, но read-only до входа. `LOGGED_OUT` — только явное действие пользователя. Все 401 ждут один single-flight refresh; `requestId` создаётся один раз и повторяется только внутри 30-секундного окна; вне окна или при отзыве семейства — `REJECTED`, не retry. Каждая исходящая операция несёт `epoch` сессии; явный logout инкрементирует epoch, вычищает данные и делает все ответы со старым epoch недействительными — они отбрасываются до применения. Access и refresh не попадают в URL никогда. Тикет передаётся только как query WebSocket-URL (этого требует контракт) и вычищается из логов, крэшей, аналитики и сообщений об ошибках.

### AD-37 — Хранилище скоупится по пользователю [ADOPTED]

- **Binds:** R1, R2; `storage/`, `session/`
- **Prevents:** второй пользователь на устройстве видит проекцию первого, чужие курсоры наследуются, а данные лежат на диске без объявленной защиты.
- **Rule:** Все локальные строки привязаны к `userId`. Смена пользователя и явный logout — полный wipe до записи новых строк. `REJECTED` и `DEGRADED` данные не вычищают. Защита at rest — песочница ОС и файловая защита платформы (iOS data protection, Android file-based encryption); SQLCipher и отдельный пароль БД в v1 не вводятся, потому что ключ пришлось бы хранить на том же устройстве.

### AD-38 — Ошибки типизированы, неизвестное не поддерживается [ADOPTED]

- **Binds:** R14; `core/`, `sync/`
- **Prevents:** неизвестный `code` молча маппится в существующий, и приложение делает неверный вывод — например, ретраит неретраибельное.
- **Rule:** `application/problem+json` разбирается в типизированную ошибку по `code` и `traceId`. Неизвестный `code` и неизвестное значение enum — `Unsupported`, не маппинг. Неизвестные поля ответа сохраняются в `raw_json` соответствующей строки проекции и не теряются при следующем изменении. Ретраи: GET по сети/429/503 с jitter; запись через outbox — только с тем же `commandId` и теми же байтами; онлайн-мутация — только с тем же `Idempotency-Key` и тем же телом; прочие 4xx не ретраятся.

### AD-39 — Наблюдаемость без секретов и контента [ADOPTED]

- **Binds:** all; `platform/`
- **Prevents:** токены, тикеты и текст заметок уезжают в крэш-репорты, аналитику и трейсы.
- **Rule:** `beforeSend` и `beforeBreadcrumb` вычищают `Authorization`, `ticket`, refresh/access, тело заметки и Yjs-пейлоады. Тела запросов не собираются вообще. `traceparent` пробрасывается, `traceId` из problem доступен в диагностике. Разрешены ID сущностей, коды ошибок и метрики синхронизации.

### AD-40 — Дата считается в таймзоне серии [ADOPTED]

- **Binds:** R10–R12; `core/`, `features/`
- **Prevents:** occurrence пересчитывается в таймзоне устройства и «переезжает» при поездке.
- **Rule:** `localDate` — `YYYY-MM-DD`, интерпретируется в IANA-таймзоне серии; устройство её не пересчитывает. Инстанты — RFC 3339 UTC. «Сегодня» для occurrence считается от таймзоны серии.

### AD-41 — Три состояния, три владельца [ADOPTED]

- **Binds:** all; `pages/`, `widgets/`, `features/`, `entities/`
- **Prevents:** единый глобальный store, куда свалено всё, — источник рассинхрона списка и редактора, лишних ре-рендеров и неработающего офлайна.
- **Rule:** Серверно-производные данные читаются только из SQLite через query-хуки; контент открытой заметки — только из Y.Doc; эфемерный UI — в React-состоянии. Слои и направление импортов выражены через FSD — AD-50.

### AD-42 — Кодек конверта — чистый TS-модуль [ADOPTED]

- **Binds:** R7, R14; `protocol/`
- **Prevents:** кодек обрастает RN-зависимостями, его нельзя переиспользовать веб-клиентом, и он тихо расходится с контрактом.
- **Rule:** `src/protocol/` реализует `notespaces-yjs-v1`: lib0 varUint `frameType`, sync-v1, awareness-v1, `DURABLE_STATE_VECTOR`, `PING`/`PONG`, `ERROR`, лимиты кадра. Никаких импортов React Native и Expo. Контракт даёт только три hex-вектора (ping, pong, пустой durable SV) — их кодек обязан воспроизводить байт-в-байт; для sync и awareness golden-векторы генерируются пинованной `yjs 13.6.33` и коммитятся в репозиторий, а round-trip проверяется против локального backend. Позже модуль выносится в пакет для web/PWA.

### AD-43 — Редактор: ассет, схема на границе, clientID не 1 [ADOPTED]

- **Binds:** R5, R14; `editor-web/`, `content/`
- **Prevents:** загрузка редактора из сети ломает офлайн; неизвестная схема документа перезаписывается «как получится»; детерминированные фикстуры с `clientID = 1` совпадают с реальным документом.
- **Rule:** Бандл редактора собирается в репозитории и поставляется локальным ассетом, без сетевых загрузок. Перед применением изменений проверяется `meta.schemaVersion`; неизвестная версия переводит заметку в read-only до миграции. Документ, не проходящий схему v1, не персистится. `clientID` документа — случайный, никогда не 1; фикстуры с `clientID = 1` применяются только в тестовых документах.

### AD-44 — Conformance — часть определения готовности [ADOPTED]

- **Binds:** R7–R9, R14; `tests/`
- **Prevents:** «работает у меня» вместо сходимости и дрейф от контракта.
- **Rule:** В CI исполняются доступные фикстуры контракта — email, recurrence, deduplication, refresh, sync, noteLifecycle, workspaceLifecycle, realtimeFrames, yjsSchema — и собственные тесты на то, чего в фикстурах нет: слияние офлайн-созданного документа с каноническим, генерация golden-векторов sync/awareness, коды закрытия, префетч заголовков. Convergence-тест поднимает два клиента и требует сходимости после duplicate, reorder и delay апдейтов. Тесты редактора идут отдельно от тестов нативного ядра.

### AD-45 — Среда, сборка и релиз фиксируются на сборке [ADOPTED]

- **Binds:** all; `platform/`
- **Prevents:** staging-хост в production-сборке, секреты в бандле, OTA-обновление, несовместимое с текущим контрактом.
- **Rule:** `apiOrigin`, `realtimeOrigin`, `jwtIssuer`, `jwtAudience` берутся из закреплённого релиза `environments.yaml` на этапе сборки; переключателя среды в рантайме нет. Если ответ с тикетом содержит `websocketUrl`, используется он; `realtimeOrigin` — фолбэк и проверка, что хост относится к закреплённой среде. Секретов в бандле нет. Staging-сборка имеет отдельный application id и канал. CI обязан валидировать контракт, прогонять `tsc`, фикстуры и convergence-тест; сборка, не прошедшая гейт, не публикуется. OTA разрешён только для JS, только в пределах закреплённого мажора контракта и при аддитивных изменениях; нативная часть обновляется через сторы. Минимальная поддерживаемая версия приложения объявляется в конфиге сборки.

### AD-46 — Корзина и retention [ADOPTED]

- **Binds:** R13; `storage/`, `features/`
- **Prevents:** удалённая заметка исчезает навсегда до истечения серверного окна либо остаётся редактируемой после purge.
- **Rule:** `TOMBSTONED` показывается в корзине и восстановима через `RESTORE_NOTE`; `purgeAfter` из изменения отображается пользователю. `PURGING` и `PURGED` не редактируются и не показываются в обычных списках. Локальная очистка происходит только по серверному сигналу (`PURGING`, purge-событие, `410`) или по явному «удалить навсегда»; собственного таймера очистки нет, потому что окно восстановления принадлежит серверу. После очистки остаются только идентификатор и флаг; `PURGED` — клиентское терминальное состояние, которого нет в серверном enum `lifecycle`.

### AD-47 — Заголовок существует только для скачанного контента [ADOPTED]

- **Binds:** R5, R8; `content/`, `features/`
- **Prevents:** список либо навсегда показывает пустые заголовки, либо открывает по сокету на каждую строку.
- **Rule:** Метаданные не несут заголовок. Заголовок существует только после того, как контент заметки скачан и применён к `Y.Doc`; до этого строка показывает детерминированный плейсхолдер (тип и дата), а не пустую строку. Транспорт префетча — AD-54: bootstrap-GET окном, не блокирует UI, не повторяется для уже скачанных, отменяется при уходе из workspace и ставится на паузу в background. Заголовок пишет только контентный слой после дебаунса 300 мс (AD-26). Контрактной возможности получить заголовок без контента по-прежнему нет: `GET /notes/{noteId}/content` отдаёт контент, а не `title`.

### AD-48 — Онлайн-мутации не проходят через outbox [ADOPTED]

- **Binds:** R2–R4; `features/`, `sync/`
- **Prevents:** очередь, в которой лежат операции, требующие живого ответа (роль, приглашение), и попытки повторить их офлайн с неясным результатом.
- **Rule:** Workspace, участники и приглашения мутируются прямым REST с `Idempotency-Key`; повтор — только с тем же ключом и тем же телом, иначе `IDEMPOTENCY_KEY_REUSED` показывается пользователю. Эти операции не ставятся в outbox, не выполняются в `DEGRADED` и не ретраятся автоматически. Создание заметки всегда идёт через `CREATE_NOTE` в outbox — отдельного онлайн-пути нет.

### AD-49 — Occurrence — отдельный агрегат, checklist пишется по режиму [ADOPTED]

- **Binds:** R6, R10–R12; `features/`, `content/`, `sync/`
- **Prevents:** occurrence-команды паркуются по версии заметки, а `checked` пишется в Yjs там, где авторитетен overlay.
- **Rule:** `PATCH_OCCURRENCE` использует `baseVersion` = `Occurrence.version` и паркуется по occurrence, а не по заметке; `PUT_SCHEDULE` и `DELETE_SCHEDULE` остаются на `noteBaseVersion`. Для заметки с recurring-расписанием `checked` в Yjs игнорируется: чтение и запись идут только в `checklistState` выбранного occurrence, новый элемент читается как `false`, ID элементов неизменяемы и не переиспользуются. Без расписания и при one-time авторитетен `checked` в Yjs.

### AD-50 — FSD: слои, срезы, публичные API [ADOPTED]

- **Binds:** all; `app/`, `src/`
- **Prevents:** импорты «через всё», превращение `shared` в свалку и расхождение структуры с владельцами состояния.
- **Rule:** Слои сверху вниз: `app` → `pages` → `widgets` → `features` → `entities` → `shared`; импорт только вниз, `processes` не используется. У каждого среза есть публичный API (`index.ts`), кросс-импорты между срезами одного слоя запрещены — композиция на слое выше. `app/` — маршруты Expo Router и провайдеры, `pages/` — экраны, `widgets/` — составные блоки, `features/` — действия пользователя, `entities/` — модели и UI сущностей, `shared/` — `ui`, `api`, `lib`, `config`. Движки (`protocol`, `storage`, `content`, `sync`, `realtime`, `session`) живут в `shared/lib/*` и не являются срезами сущностей; в AD они названы коротко (`sync/` = `shared/lib/sync`). `pages` и `widgets` не импортируют движки напрямую — только публичные API `entities/*` и `features/*` (AD-41). Направление импортов проверяется линтером границ (Steiger) в CI, а не договорённостью. Слои и срезы создаются под первый реальный срез: пустые `widgets`, `features` и `entities` «на будущее» не появляются, потому что пустая папка — не архитектурное решение, а место для спора «куда это положить».

### AD-51 — Библиотеки кэша запросов не вводим [ADOPTED]

- **Binds:** R2–R4; `shared/api`, `features/`
- **Prevents:** второй кэш серверного состояния рядом с SQLite-проекцией, «useQuery на список заметок» и скрытый рефетч, который перетирает локально применённые изменения.
- **Rule:** В v1 нет TanStack Query и любого другого клиентского кэша HTTP. Всё, что имеет локальную проекцию, читается из SQLite, контент — из Y.Doc. Для единственного класса онлайн-чтений без проекции (приглашения) и онлайн-мутаций (AD-48) пишутся обычные хуки с явными состояниями `idle/pending/error`; ответ мутации не кэшируется, список перезапрашивается после успеха, а изменения сущностей приходят через change feed. Вопрос переоткрывается, если появится третья и последующие независимые серверные read-поверхности или серверный поиск с пагинацией.

### AD-52 — HeroUI Native за собственным `shared/ui` [ADOPTED]

- **Binds:** R5, R6; `shared/ui`, `pages/`, `widgets/`
- **Prevents:** привязку экранов к API библиотеки версии 1.0.x и невозможность заменить кит без переписывания UI.
- **Rule:** `heroui-native` импортируется только внутри `shared/ui`; страницы и виджеты используют наши обёртки. Стилизация — классы Uniwind/Tailwind v4; произвольные значения и `StyleSheet` с сырыми числами запрещены вне `shared/ui` и токенов. Провайдеры (`HeroUINativeProvider`, `GestureHandlerRootView`) живут в `app/providers`. Обновление кита — изменение `shared/ui`, а не экранов. Кит принят **условно**: до включения в дизайн-систему проходит спайк на одном реальном экране (список с чек-листом) с замером холодного старта и скролла. Провал спайка означает замену кита вместе со стилевым слоем, но публичный интерфейс `shared/ui` при этом не меняется.

### AD-53 — Токены: два уровня, один источник [ADOPTED]

- **Binds:** all (UI); `shared/ui/tokens`, `global.css`
- **Prevents:** «цвет по месту», несовместимые оттенки в светлой и тёмной темах, дрейф между Figma и кодом.
- **Rule:** Примитивы — `--color-<hue>-<step>` (50–900) из палитры Figma плюс альфа-суффикс (`accent-500-60` = 60% непрозрачности). Семантика — `bg`, `surface`, `surface-raised`, `text`, `text-muted`, `border`, `accent`, `on-accent`, `danger`, `success`; каждая ссылается на примитив отдельно для light и dark. Компоненты используют только семантику. Имена HeroUI (`--background`, `--foreground`, `--accent`, `--accent-foreground`) маппятся на наши семантические переменные, чтобы кит наследовал палитру. Источник — `tokens/tokens.json`; из него генерируются `global.css` с `@theme` и TS-типы. Генератор обязан выдавать обе цели: CSS-переменные для Uniwind и обычные TS-объекты для `StyleSheet`, чтобы токены не зависели от стилевого рантайма. Сырые hex в компонентах не пишутся и проверяются на ревью. Контраст текстовых пар проверяется на уровне токенов.

### AD-54 — Bootstrap-контент по HTTP, prefetch окном [ADOPTED]

- **Binds:** R5, R8, R14; `content/`, `shared/api`, `storage/`
- **Prevents:** тикет и сокет на каждую строку списка; попытку префетчить все 1000 заметок, которая упирается в per-user лимит 30 burst / 10 rps и в объём контента; второго владельца заголовка.
- **Rule:** `GET /v1/notes/{noteId}/content` — единственный транспорт фонового префетча контента. WebSocket остаётся только для открытой или редактируемой заметки (AD-33, AD-34) и не используется для наполнения списка. Префетч ограничен окном: видимые строки и 1–2 экрана вперёд; окно сдвигается при скролле; при открытии workspace первыми идут видимые `READY`-заметки, а не весь workspace. Очередь: 2 параллельных запроса по умолчанию (максимум 4) и не более 10 запросов в секунду на пользователя (серверный burst 30, refill 10/с); `304` тоже расходует токен и читает актор. Бюджет сессии — 12 MiB по умолчанию и не более 512 KiB на заметку (лимит контракта); значения в конфиге, не в коде; повышение бюджета выше 16 MiB — только по замеру. ETag `ncb1` хранится в `yjs_snapshot.etag` на `(noteId, noteGeneration)`; `If-None-Match` → `304` без тела и без применения; `200` — полный state update, применяется к `Y.Doc` той же generation, после чего контентный слой пересчитывает `notes.title` с дебаунсом 300 мс (AD-26). Перед применением проверяются `noteGeneration` и `schemaVersion`: несовпадение — карантин/read-only (AD-35, AD-43), а не «исправление». Заметка с локальными неотправленными апдейтами не перезаписывается префетчем: она синхронизируется через realtime/sync. Ошибки: `404`/`409` терминальны и типизированы, `429`/`503` и сетевые — retry с jitter и `Retry-After`, `401` — single-flight refresh (AD-36), неизвестный `code` — `Unsupported` (AD-38). Вытеснение контента — по бюджету Q-3: вытесняются только `yjs_snapshot`/`yjs_updates`, никогда `acked = 0`, `quarantined = 1`, outbox, курсор и сессии; вытесненная заметка снова показывает плейсхолдер. `title` в `Note` не добавляется, серверная производная колонка не вводится. AD-54 заменяет транспортную часть AD-47; UX-инвариант AD-47 (плейсхолдер до скачанного контента) сохраняется.

## Consistency Conventions

| Concern | Convention |
| --- | --- |
| ID | Монотонный ULID на устройстве; `crypto.getRandomValues` обеспечивается полифилом `react-native-get-random-values` до первого использования. ID заметки, команды и элемента checklist — разные пространства. |
| Имена | JSON — camelCase по контракту; SQL — snake_case; типы — из `contracts/generated/openapi.d.ts`, руками не переписываются. |
| Время | Инстанты RFC 3339 UTC; all-day — `YYYY-MM-DD` + IANA-таймзона серии; «сегодня» — от таймзоны серии. |
| Версии | `version` — целое, ++ за принятую metadata-мутацию; версия расписания — версия заметки (AD-21); контент версионируется state vector и `generation`. |
| Ошибки | `application/problem+json` → типизированная ошибка по `code`; неизвестное — `Unsupported`; неизвестные поля — в `raw_json`. |
| Идемпотентность | Тело команды: `commandId`; побайтовый ретрай. Онлайн-мутации — `Idempotency-Key`, повтор с тем же ключом. |
| Пагинация | Только курсор; клиент его не парсит, не синтезирует и не переиспользует для другой identity. Батч push — не более 50 команд. |
| Контент | Любая правка текста — Yjs-транзакция; REST не принимает и не отдаёт JSON-замену контента. |
| Лимиты | Кадр ≤1 MiB, апдейт ≤900 KiB, документ ≤512 KiB, awareness ≤16 KiB; клиент проверяет до отправки. |
| Логи | Структурные, с `traceId` и ID сущностей; без токенов, тикетов и текста заметок. |
| Секреты | Только SecureStore; в коде, бандле и логах секретов нет. |
| Миграции | SQLite — версионированные, только вперёд; неизвестная схема документа — read-only. |

## Stack

| Name | Version |
| --- | --- |
| TypeScript | 7.0.2 |
| Expo SDK | 58 (`expo` 58.0.23) |
| React Native | 0.88.1 |
| React / @types/react | 19.3.1 / 19.3.0 |
| Expo Router | 58.0.30 |
| expo-linking | 58.0.16 |
| react-native-screens | 4.30.1 |
| react-native-safe-area-context | 5.11.1 |
| expo-sqlite | 58.0.15 |
| expo-secure-store | 58.0.2 |
| react-native-webview | 14.0.1 |
| react-native-get-random-values | 2.1.0 |
| HeroUI Native | 1.0.11 |
| Uniwind | 1.13.2 |
| Tailwind CSS | 4.3.5 |
| tailwind-variants / tailwind-merge | 3.3.1 / 3.7.0 |
| react-native-reanimated | 4.7.1 |
| react-native-gesture-handler | 3.5.0 |
| react-native-worklets | 0.13.1 |
| react-native-svg | 15.16.1 |
| Yjs | 13.6.33 |
| y-protocols | 1.0.7 |
| lib0 | 0.2.120 |
| y-prosemirror | 1.3.7 |
| prosemirror-model / -view / -state | 1.25.13 / 1.42.9 / 1.4.4 |
| ULID | 3.0.2 |
| Zod | 4.6.7 |
| Sentry React Native | 8.34.0 |
| Vitest / Vite | 5.1.0 / 8.3.8 |
| Steiger (границы FSD) | 0.10.0 |
| Node.js (тесты, сборка редактора) | 24.x, минимум 24.3 |

## Structural Seed

```text
notespaces-app/
  app/                      # Expo Router: маршруты и провайдеры (AD-50)
    providers/
  src/
    pages/                  # экраны
      notes-list/
      note-editor/
      workspace-settings/
      sign-in/
    widgets/                # составные блоки
      note-list/
      editor-host/
      sync-status/
      conflict-sheet/
    features/               # действия пользователя
      create-note/
      edit-schedule/
      resolve-conflict/
      invite-member/
      toggle-checklist-item/
    entities/               # модели и UI сущностей
      note/
      workspace/
      schedule/
      occurrence/
      session/
    shared/
      ui/                   # обёртки HeroUI, токены (AD-52, AD-53)
        tokens/
      api/                  # REST-клиент, query-фабрики (AD-51)
      lib/                  # движки
        core/
        protocol/
        storage/
        content/
        sync/
        realtime/
        session/
        platform/
      config/
      assets/
  editor-web/               # сборка ProseMirror (vite), ассет
  contracts/                # закреплённый релиз контракта + generated types
  tests/
    contract/               # conformance на fixtures.yaml + собственные векторы
    convergence/            # два клиента, duplicate/reorder/delay
```

```mermaid
erDiagram
  WORKSPACE ||--o{ NOTEREC : "содержит"
  WORKSPACE ||--o{ MEMBER : "участники"
  NOTEREC ||--o| SCHEDULE : "имеет"
  SCHEDULE ||--o{ OCCURRENCE : "порождает"
  NOTEREC ||--o{ Y_SNAPSHOT : "по generation"
  NOTEREC ||--o{ Y_UPDATE : "tail"
  NOTEREC ||--o{ OUTBOX : "команды"
  SYNC_STATE ||--|| USER : "курсор и generation"

  NOTEREC {
    text id PK
    text workspace_id
    text title "производная, AD-26"
    text type
    text lifecycle
    int note_generation
    int version
    text raw_json
  }
  OUTBOX {
    text command_id PK
    text entity_id
    text type
    text payload_json
    text state
    int attempts
    text conflict_json
  }
  Y_SNAPSHOT {
    text note_id PK
    int generation PK
    blob state
    int applied_seq
    text etag "ETag bootstrap-снапшота (AD-54)"
  }
  Y_UPDATE {
    text note_id PK
    int generation PK
    int seq PK
    blob update
    int acked
    int quarantined
  }
  SYNC_STATE {
    text user_id PK
    text cursor
    text watermark
    int authorization_generation
  }
  OCCURRENCE {
    text id PK
    text note_id
    text schedule_id
    text local_date
    int version
    text status
    text checklist_state_json
  }
```

`NOTEREC` — проекция заметки с производным `title`. `Y_SNAPSHOT` и `Y_UPDATE` скоупятся по `note_id` и `generation` (AD-34, AD-35); `Y_SNAPSHOT.etag` хранит валидатор последнего bootstrap-снапшота (AD-54), чтобы `If-None-Match` не требовал отдельной таблицы. `OUTBOX` хранит байты payload и конфликт (AD-29, AD-31). `SYNC_STATE` — единственное место, где живут курсор, watermark и `authorization_generation`.

```mermaid
sequenceDiagram
  participant U as Пользователь
  participant N as Нативное ядро
  participant DB as SQLite
  participant SY as Sync
  participant RT as Realtime
  participant API as REST API
  participant DO as Note Actor
  U->>N: создать заметку офлайн
  N->>DB: BEGIN EXCLUSIVE: локальный Y.Doc + CREATE_NOTE в outbox
  N->>DB: COMMIT
  N-->>U: заметка открыта, редактор работает
  SY->>API: POST /v1/sync/push (те же байты)
  API-->>SY: APPLIED, заметка READY
  SY->>DB: NOTE_UPSERT + outbox APPLIED
  RT->>API: POST realtime-ticket
  API-->>RT: тикет 60 c, одноразовый
  RT->>DO: upgrade + sync-step-1
  DO-->>RT: недостающие апдейты + durable SV
  RT->>DB: апдейты в yjs_updates
  N->>DB: компакция по durable SV
```

```mermaid
stateDiagram-v2
  [*] --> PENDING
  PENDING --> IN_FLIGHT: батч отправлен
  IN_FLIGHT --> APPLIED: APPLIED
  IN_FLIGHT --> CONFLICT: CONFLICT
  IN_FLIGHT --> REJECTED: REJECTED
  IN_FLIGHT --> PENDING: сеть, 429, 503, холодный старт
  CONFLICT --> PARKED: показать пользователю
  PARKED --> RESOLVED: новая команда против currentVersion
  APPLIED --> [*]
  REJECTED --> [*]
  RESOLVED --> [*]
```

## Capability → Architecture Map

| Capability / Area | Lives in | Governed by |
| --- | --- | --- |
| R1 аутентификация | `session/`, экран входа | parent AD-12, AD-13; AD-36, AD-37 |
| R2–R4 workspace и роли | проекция, `features/`, онлайн-мутации | parent AD-10, AD-11, AD-18; AD-32, AD-41, AD-48 |
| R5 текстовые заметки | `content/`, `editor-web/` | parent AD-3, AD-4; AD-26, AD-27, AD-43, AD-47, AD-54 |
| R6 checklist | `content/`, нативный список | parent AD-4, AD-20; AD-27, AD-49 |
| R7 совместное редактирование | `realtime/`, `protocol/` | parent AD-5, AD-6; AD-33, AD-34, AD-42 |
| R8 офлайн | `storage/`, `sync/`, `content/` | parent AD-18, AD-19; AD-24, AD-25, AD-28, AD-30, AD-47, AD-54 |
| R9 конфликты и сходимость | `sync/`, `content/` | parent AD-7, AD-8; AD-31, AD-35, AD-44 |
| R10–R12 расписание и occurrence | `features/`, проекция | parent AD-14, AD-21; AD-40, AD-49 |
| R13 восстановимое удаление | `storage/`, корзина | parent AD-9; AD-32, AD-46 |
| R14 контракт | `protocol/`, `contracts/` | parent AD-15; AD-38, AD-42, AD-44 |
| R15 медиа | — | отложено, parent AD-16 |
| Эксплуатация и среды | `platform/` | parent AD-17, AD-23; AD-39, AD-45 |

## Deferred

- **Web/PWA-клиент:** отдельный репозиторий позже; потребляет `protocol/` и ядро синхронизации. Границу держит AD-42, а не общий пакет.
- **Заголовок без контента:** решено AD-54 и контрактом 1.1.0: `GET /notes/{noteId}/content` отдаёт контент без сокета, но не `title`. Отдельный `title` в `Note` и серверная производная колонка не вводятся; Q-1 закрыт.
- **Курсоры соавторов (awareness):** протокол поддерживает, UI не делает; R7 — про сходимость, не про присутствие.
- **Фоновая синхронизация при закрытом приложении:** только foreground, локальная правка и восстановление сети.
- **Совместная работа вне открытой заметки:** префетч скачивает контент, но не держит сокеты всех заметок.
- **Push-уведомления и напоминания по расписанию:** нет выбора канала и семантики доставки.
- **Поиск:** решается вместе с индексацией, когда войдёт в объём.
- **Вложения (фото, аудио, рисунки):** parent AD-16 держит границу; в v1 бинарников нет.
- **E2EE:** отдельная архитектура ключей и шаринга, не адаптер.
- **Перенос заметки между workspace и гранулярные роли:** parent AD-11, AD-22; UI не должен намекать на возможность.
- **Офлайн-управление участниками и приглашениями:** parent AD-18, только онлайн.
- **Вытеснение контента при переполнении хранилища:** префетч делает объём заметным; инвариант и критерии политики — `OPEN-QUESTIONS.md`, Q-3.
- **Смена компилятора:** TypeScript 7.0.2 — нативный порт с иным API инструментов; критерии спайка и fallback на 5.9.x — `OPEN-QUESTIONS.md`, Q-2.
- **Локализация и доступность:** интерфейс стартует на русском; выносится в отдельное решение.
- **Планшет, split view, deep links, share sheet:** после v1.
