---
status: final
stepsCompleted: [1, 2, 3, 4]
baseline_commit: f10f4dfae1504f88596620e01170b7c7ba185aa5
epic: 6
epic_id: E6
inputDocuments:
  - "_bmad-output/planning-artifacts/PRD.md"                                                                          # R2–R4, R7–R9, R13; вне объёма E1–E5
  - "_bmad-output/planning-artifacts/epic-4-editor/PRD.md"                                                            # «Эпик синхронизации целиком» назван и не нарезан; § 3, AR4
  - "_bmad-output/planning-artifacts/epic-4-editor/epics.md"                                                          # раздел «Epics после E4 — не нарезаются в этом проходе», Приложение B
  - "_bmad-output/planning-artifacts/epic-5-q1-compaction/epics.md"                                                   # что закрыто E5 и что осталось синхронизации
  - "_bmad-output/planning-artifacts/epic-4-editor/decision-q1-tail-compaction.md"                                    # Q1: DV не подтверждает удаления; «отправлено» — не основание
  - "_bmad-output/planning-artifacts/architecture/architecture-notespaces-app-2026-11-11/ARCHITECTURE-SPINE.md"       # источник истины: AD-5, AD-25, AD-29…AD-35, AD-38, AD-41, AD-44…AD-46, AD-48, AD-49, AD-54, AD-55
  - "contracts/releases/1.1.0/openapi.yaml"                                                                           # /sync/push, /sync/pull, /notes/*, /workspaces/*; команды, watermark, authorizationGeneration, коды
  - "contracts/releases/1.1.0/asyncapi.yaml"                                                                          # DV = ровно Y.encodeStateVector; коды закрытия; лимиты — не меняются
  - "contracts/releases/1.1.0/sync-core.json"                                                                         # пин sync-core; документ 512 KiB, апдейт 900 KiB
  - "contracts/releases/1.1.0/checksums.sha256"                                                                       # пин релиза: контракт не редактируется
  - "_bmad-output/implementation-artifacts/epic-3-hardening-final-report.md"                                          # Q3 (purge) назван первым куском синхронизации; доказательства сессии и сокетов
  - "_bmad-output/implementation-artifacts/epic-4-editor-final-report.md"                                             # что уже есть: правка, durable tail, компакция; outbox/push/pull отсутствуют
  - "_bmad-output/implementation-artifacts/epic-5-final-report.md"                                                    # [Q1]: DS-строка и смена смысла applied_seq
  - "_bmad-output/implementation-artifacts/deferred-work.md"                                                          # долги E3-S2 (getEpoch), E3-S4 (closeAllRealtime), E3-S6 (userId)
  - "_bmad-output/implementation-artifacts/measurements.md"                                                           # § S1–S3.4, G.1, E4, [Q1]; числа не выдумываются
  - "_bmad-output/implementation-artifacts/epic-5-q1-compaction/stories/E5-S1-structural-compaction-delete-set-row.md" # образец формата стори
  - "src/shared/lib/sync/projection.ts"                                                                               # применение страниц проекции, epoch, single-flight
  - "src/shared/lib/storage/migrations/0001_init.ts"                                                                  # notes/sync_state; outbox ещё нет
  - "src/shared/lib/storage/migrations/0002_yjs_snapshot.ts"                                                          # generation-скоуп, etag, last_used_at
  - "src/shared/lib/storage/migrations/0003_yjs_updates.ts"                                                           # 6 колонок tail; не меняются
  - "src/shared/lib/content/tail/*"                                                                                   # durable before send, seq, компакция
  - "src/shared/lib/content/compaction/*"                                                                             # AD-34 + поправка Q1; критерий не меняется
  - "src/shared/lib/realtime/*"                                                                                       # один сокет, epoch, sendUpdate, closeAllRealtime, коды закрытия
  - "src/shared/lib/session/controller.ts"                                                                            # композиционный корень: epoch, logout, userId
  - "src/shared/lib/session/index.ts"                                                                                 # проводка closeAllRealtime и единственный движок
  - "src/shared/api/client.ts"                                                                                        # getEpoch уже есть; push/pull ещё нет
  - "src/entities/note/model/useOpenNote.ts"                                                                          # userId обязателен для ключа сокета
  - "src/entities/note/model/noteSession.ts"                                                                          # контент, realtime, компакция
  - "src/pages/notes-list/*"                                                                                          # где появятся создать/удалить/корзина
note: >
  Эпик E6 нарезан по спине и контракту 1.1.0, без новых зависимостей и без правок `src/`. Восемь стори:
  S1 — доверие к сессии (три долга из `deferred-work.md`), S2 — outbox байтами, S3 — push, S4 — pull,
  S5 — барьер авторизации и purge (Q3), S6 — конфликты metadata, S7 — оркестратор сессии AD-30,
  S8 — создание/удаление/корзина (R13, AD-46). Расхождение приоритетов: spine → контракт 1.1.0 → этот
  эпик. UX-контракта нет, UX-DR не выводятся. Baseline нарезки — `f10f4dfa`; рабочее дерево на входе было
  чистым. Меню скилла на каждом шаге взято как C (автономный режим задачи), `workflow.activation_steps_*`
  и `persistent_facts` пусты, `workflow.on_complete` пуст.
---

# notespaces-app — Epic 6: синхронизация

## Overview

Epic 1 закрыл офлайн-список. Epic 2 — вход, проекцию, prefetch и бюджет. Epic 3 — открытую заметку в
реальном времени, хвост и компакцию по `DURABLE_STATE_VECTOR`. E3H закрыл дыры приёмки сессии, E4 — редактор,
E5 — хвост с удалениями. После пяти эпиков у клиента есть **чтение** серверного состояния и **запись**
контента в сокет, но нет **намерения**: ни одной команды, которая переживёт офлайн-закрытие приложения и
доедет до сервера. `outbox` объявлен в спине (AD-29) и упоминается защитой вытеснения
(`content/budget/candidates.ts`, `OUTBOX_TABLE = 'outbox'`), но **таблицы нет ни в одной миграции**: v1
создаёт `notes` и `sync_state`, v2 — `yjs_snapshot`, v3 — `yjs_updates`. Тест бюджета создаёт `outbox`
только у себя, «как её создаст sync-эпик». `POST /sync/push` и `GET /sync/pull` есть в контракте 1.1.0 и в
`contracts/generated/openapi.d.ts`, но клиент их не вызывает: в `shared/api/client.ts` нет ни одного метода
синхронизации, а в `shared/api/endpoints.ts` — ни одного пути `/sync/*`.

Из этого следуют три вещи, которые эпик обязан сделать одновременно и не по частям:

1. **Намерение.** Команда хранится **байтами** и отправляется ровно тем, что лежит в базе (AD-29), иначе
   ретрай — это уже другая команда, а `commandId` перестаёт быть доказательством идемпотентности.
2. **Сессия.** Один оркестратор, строгий порядок initial snapshot → push → pull до `hasMore:false` →
   тикеты → Yjs-обмен → компакция, не более одного push и одного pull (AD-30). Страница и курсор
   применяются одной транзакцией; частично применённая страница запрещена.
3. **Доверие.** Всё это ничего не стоит, если ответ старого поколения применяется после logout, если сокет
   переживает wipe и пишет в стёртую базу, или если после офлайн-холодного старта у сессии нет `userId` и
   сокет открытой заметки не открывается вовсе. Поэтому S1 — фундамент, а не «доработка ради красоты».

Первое число, которое эпик не выдумывает, уже существует: § `[Q1]` `measurements.md` — 100 строк / 7 124 Б
превращаются в 1 строку / 119 Б, `applied_seq = 99`, а удаление по-прежнему не подтверждается. Синхронизация
не имеет права ослабить этот критерий: «отправлено» не является основанием для компакции (AD-34), backoff
`250…30 000` и ping `25 000` не двигаются, `yjs_updates` остаётся шестиколоночной, DS-строка живёт до смены
generation.

**Почему 8 стори.** Каждая стори закрывает один тип доказательства и оставляет репозиторий зелёным:

| Стори | Что доказывает |
| --- | --- |
| S1 | ответы и сокеты принадлежат текущему поколению; `userId` восстанавливается |
| S2 | команда — неизменяемые байты; очередь переживает рестарт и коалесцируется только неотправленной |
| S3 | push: ≤50, результаты 1:1, `duplicate`, `COMMAND_ID_REUSED`, `PARKED`/`REJECTED` |
| S4 | pull: snapshot на watermark, страница+курсор одной транзакцией, `hasMore:false`, дубли |
| S5 | барьер `ACCESS_REVOKED`: fence → сокеты → вычищение → команды → маркер (Q3) |
| S6 | конфликт metadata виден и разрешается новой командой против `currentVersion` |
| S7 | порядок AD-30 и единственность push/pull; компакция только после DV |
| S8 | пользователь создаёт, удаляет и восстанавливает заметку офлайн; корзина по AD-46 |

Разделять иначе — значит либо оставить «полу-сессию», которую доделывает следующая стори (запрещено), либо
смешать в одной стори три независимых доказательства (сессия, барьер, корзина) и потерять проверяемость.

Источник объёма — спина (AD-24…AD-55), контракт 1.1.0 и `deferred-work.md`. Источник чисел —
`measurements.md` § S1–S3.4, G.1, E4, `[Q1]` и контракт. Архитектура и контракт **не меняются**.

## Requirements Inventory

### Functional Requirements

FR1 (AD-36, AD-2, AD-37) — **Доверие к сессии.** (а) `getEpoch` проводится в HTTP-клиент на композиционном
корне, поэтому ответ старого поколения отбрасывается в production, а не только в тесте; (б) `closeAllRealtime()`
вызывается при logout **до** wipe; (в) `userId` восстанавливается после офлайн-холодного старта, иначе сокет
открытой заметки не открывается вовсе. Три долга из `deferred-work.md` (E3-S2, E3-S4, E3-S6) закрываются
этой стори с `resolution:`. → S1.

FR2 (AD-29, AD-24, AD-25) — **Outbox хранит байты.** Команда — строка `(commandId, type, payloadJson, state,
attempts, conflictJson)` плюс `entityId`; `payloadJson` — полный `SyncCommand` и сериализуется один раз.
Отправка и любой ретрай передают сохранённую строку без изменений. Редактирование payload существующей
команды запрещено; изменение сущности — новая команда с новым ULID. Коалесценция — только замена
неотправленной команды (PENDING, `attempts = 0`) новой. На старте `IN_FLIGHT` → `PENDING` с теми же байтами. → S2.

FR3 (AD-7, AD-30, AD-38) — **Push.** Один push за сессию, батч не более 50 команд (контракт допускает 100,
спина — 50). Результаты 1:1 и в порядке запроса; `APPLIED` меняет только outbox; `CONFLICT` паркует ветку;
`REJECTED` терминален; `duplicate: true` терминален ровно как исходный результат; `COMMAND_ID_REUSED` —
терминальный `REJECTED` без ретрая. Ретрай — только сеть/429/503, теми же байтами. → S3.

FR4 (AD-7, AD-30, AD-32) — **Pull.** Без курсора — полный initial snapshot на одном `watermark`; страницы до
`hasMore:false`; страница и `nextCursor` применяются одной транзакцией; изменения — в порядке страницы;
повторный `changeId` игнорируется; ответ, требующий initial sync (`400`), перезапускает конвейер с начала. → S4.

FR5 (AD-32, Q3) — **Барьер авторизации и purge.** `ACCESS_REVOKED` обрабатывается строгим порядком: fence →
закрытие сокетов → вычищение проекции и контента → отброс команд → маркер «доступ отозван» без данных.
Объём — по `invalidates`, иначе весь workspace. Страница с `authorizationGeneration` выше локальной
применяется атомарно старым курсором, затем курсор переходит в новую generation. `WORKSPACE_LIFECYCLE` для
owner данные не вычищает, но прекращает pull и тикеты. → S5.

FR6 (AD-31, AD-8) — **Конфликты metadata.** `CONFLICT` сохраняется в `outbox.conflictJson` (base/local/remote/
currentVersion), команда — `PARKED`, последующие команды сущности не отправляются. Pull применяется к
проекции, но не снимает `PARKED` и не переписывает конфликт. Резолюция создаёт **новую** команду против
`currentVersion`, `PARKED` → `RESOLVED`; `REJECTED` не откатывает контент, сущность помечается «не сохранено»,
пользователю виден `problem.code`. → S6.

FR7 (AD-30) — **Оркестратор сессии.** Один конвейер с одним порядком: initial snapshot (только если курсора
нет) → push → pull до `hasMore:false` → тикеты для открытых и изменённых заметок → Yjs-обмен → компакция.
Не более одного push и одного pull; single-flight; триггеры — foreground, восстановление сети (через
восстановление сессии, без NetInfo), локальный коммит, явный жест. → S7.

FR8 (R13, AD-28, AD-46) — **Создание, удаление, корзина.** `CREATE_NOTE` офлайн создаёт локальный `Y.Doc` и
команду; заметка видна в списке из outbox и не пишется в `notes` до подтверждения. `DELETE_NOTE` уводит
заметку в корзину по `TOMBSTONE` из pull; `RESTORE_NOTE` возвращает её. `TOMBSTONED` восстановима и
показывает `purgeAfter`; `PURGING`/`PURGED` не редактируются и не показываются в обычном списке; локальная
очистка — только по серверному сигналу или явному «удалить навсегда», своего таймера нет. → S8.

FR9 (AD-44) — **Conformance.** Исполняются доступные фикстуры контракта: `sync`, `noteLifecycle`,
`workspaceLifecycle`, `realtimeFrames`; добавляются собственные тесты на то, чего в фикстурах нет: дубли
`changeId`, повторный `changeId` + `commandId`, рестарт с `IN_FLIGHT`, сходимость двух клиентов после
`duplicate`/`reorder`/`delay`. → S3, S4, S5, S8.

FR10 (AD-39) — **Наблюдаемость без контента.** Счётчики синхронизации (страницы, команды, результаты, коды)
логируются; payload, текст заметки, токены, тикеты и Yjs-байты — никогда. → S1–S8.

### NonFunctional Requirements

NFR1 — **Гейты каждой стори:** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`,
`npm run ci` — код 0. `npx steiger` без `./src` не запускать (TTY).
NFR2 — **Тесты без сети и без реальных таймеров:** настоящий SQLite (`openTestDatabase`), `FakeTransport`,
фейковый сокет; `globalThis.fetch`/`WebSocket` в setup бросают; backoff/повторы — на инъектированном
планировщике.
NFR3 — **Секреты и контент не логируются (AD-39):** ни текста заметки, ни payload, ни base64, ни тикета, ни
токена — в `console`, отчётах и evidence. Печатаются длины, счётчики, коды и время.
NFR4 — **Границы:** `contracts/` (включая 1.1.0), `ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts`,
`src/protocol/`, `package.json`, `editor-web/` — без diff. Новых зависимостей нет (AR13).
NFR5 — **Числа не выдумываются:** батч 50 (контракт 100), страница pull 200 (контракт 1…500), тикет 43
символа/60 с, backoff `250…30 000`, ping `25 000`, дебаунс заголовка `300`, документ `524 288`, кадр
`1 048 576`, апдейт `921 600`, awareness `16 384`, чанк моста `262 144`, бюджет `64 MiB`/`12 MiB`,
повтор HTTP `3` попытки/`500` мс база, повтор принципала `5 000` мс. Потребители берут константы, второй
литерал запрещён.
NFR6 — **Трассируемость:** одна стори — один коммит `feat(E6-S<n>): …` (коммит делает разработчик стори).
Нарезка коммитит только документы (`docs(E6): slice sync into 8 stories`).
NFR7 — **Не ломать E1–E5:** список, сессия, prefetch, бюджет, офлайн, открытая заметка, редактор, предел
документа, read-only по схеме, компакция по DV (включая DS-строку) остаются зелёными. Старые ожидания
переписываются только там, где поведение действительно изменилось, с причиной.
NFR8 — **Слои (AD-50):** правки движка — в `shared/lib/sync`, `shared/lib/storage`, `shared/lib/session`;
экран не импортирует `shared/lib`; `pages`/`widgets` знают только публичные API `entities/*` и `features/*`.
NFR9 — **Стенд:** Windows, PowerShell 5.1 — нет `&&`, нет `rg`, нет `curl.exe`; поиск — `Select-String`.
NFR10 — **Честность:** ни один AC не закрывается словами «проверено глазами»; замер `[E6]` — на хосте, с
записанным стендом и командой; отсутствие числа называется, а не заменяется оценкой.

### Additional Requirements

AR1 (AD-29) — **Схема outbox.** Миграция v4: `command_id TEXT PRIMARY KEY`, `entity_id TEXT NOT NULL`,
`type TEXT NOT NULL`, `payload_json TEXT NOT NULL`, `state TEXT NOT NULL`, `attempts INTEGER NOT NULL
DEFAULT 0`, `conflict_json TEXT NULL`, индекс для выборки pending. `payload_json` — полный `SyncCommand`.
Состояния: `PENDING`, `IN_FLIGHT`, `APPLIED`, `PARKED`, `RESOLVED`, `REJECTED`; `CONFLICT` — результат
сервера, а не durable-состояние (AD-31 говорит «переходит в PARKED»). Порядок отправки — `rowid` вставки;
отдельной колонки времени нет, потому что спина её не объявляет.
AR2 (AD-25) — **Одна транзакция на страницу.** Изменения страницы, `nextCursor`, `watermark` и
`authorization_generation` пишутся одной эксклюзивной транзакцией; частично применённая страница запрещена.
AR3 (AD-30) — **Один push и один pull.** Оркестратор — единственный, кто мутирует outbox, курсор и
ack-состояние; одновременных push/pull нет; батч ≤50; single-flight.
AR4 (AD-31) — **Конфликт не теряется.** `conflict_json` хранит `MetadataConflict` как есть; pull не
переписывает его; резолюция — новая команда, а не правка payload.
AR5 (AD-32) — **Порядок purge не переупорядочивается:** fence → сокеты → вычищение → команды → маркер.
AR6 (AD-36) — **Epoch на композиционном корне.** `getEpoch` доходит до HTTP-клиента; ответы старого
поколения отбрасываются до разбора и применения.
AR7 (AD-50) — **Порты, а не импорты.** Движок синхронизации получает клиент, базу, сессию, realtime и
компакцию портами; он не импортирует `shared/lib/session` и не знает React.
AR8 (AD-15, AD-38) — **Контракт — релиз 1.1.0.** Пути, команды, результаты и problem-коды берутся из
`contracts/generated/openapi.d.ts`; неизвестный enum/код — `Unsupported`, не маппинг; `contracts/` не
редактируется.
AR9 (AD-39) — **Без секретов и контента** в логах, отчётах, evidence и именах тестов.
AR10 (AD-46, R13) — **Корзина и retention.** `TOMBSTONED` — корзина; `PURGING`/`PURGED` — не редактируются и
не показываются в обычных списках; локальная очистка только по серверному сигналу (`PURGING`, purge-событие,
`410`) или явному «удалить навсегда»; `purgeAfter` берётся из изменения и показывается; своего таймера нет.
AR11 (AD-44) — **Conformance в CI**, а не «работает у меня»: фикстуры контракта + собственные сценарии
дублей, рестарта и сходимости.
AR12 (AD-55) — **Outbox защищает контент.** Заметка с командами в `PENDING`/`IN_FLIGHT`/`PARKED`/`RESOLVED`
не вытесняется — существующий guard `content/budget/candidates.ts` теперь находит реальную таблицу и
проверяется тестом, а не только тестовой схемой.
AR13 — **Стек без изменений.** Новых зависимостей нет: ни NetInfo, ни TanStack Query, ни `ws`/`y-websocket`,
ни парсера YAML. Всё, что нужно, уже есть: `yjs 13.6.33`, `y-protocols 1.0.7`, `lib0 0.2.120`, `expo-sqlite`,
`react-native-get-random-values` (для ULID), `vitest 5.1.0`.

### FR Coverage Map

| Требование | Стори | Что покрыто |
| --- | --- | --- |
| FR1 | E6-S1 | epoch в HTTP-клиенте, сокеты до wipe, `userId` после офлайн-старта |
| FR2 | E6-S2 | миграция outbox, байты payload, запрет правки, коалесценция, рестарт |
| FR3 | E6-S3 | один push, ≤50, результаты 1:1, `duplicate`, `COMMAND_ID_REUSED`, PARKED/REJECTED |
| FR4 | E6-S4 | snapshot/watermark, страница+курсор, `hasMore`, дубли, `400` → перезапуск |
| FR5 | E6-S5 | `ACCESS_REVOKED`, `invalidates`, порядок пяти шагов, маркер, generation |
| FR6 | E6-S6 | `PARKED`, `conflictJson`, резолюция, «не сохранено», pull не снимает PARKED |
| FR7 | E6-S7 | порядок AD-30, single-flight, триггеры, тикеты, компакция |
| FR8 | E6-S8 | CREATE/DELETE/RESTORE, корзина, retention, `purgeAfter` |
| FR9 | E6-S3, E6-S4, E6-S5, E6-S8 | фикстуры `sync`/`noteLifecycle`/`workspaceLifecycle`, дубли, сходимость |
| FR10 | E6-S1…E6-S8 | счётчики без контента |
| NFR1–NFR10 | E6-S1…E6-S8 | гейты, тесты без сети, границы, числа, слои, стенд, честность |
| AR1, AR3 | E6-S2, E6-S3, E6-S7 | схема, батч, единственность push |
| AR2, AR5 | E6-S4, E6-S5 | транзакция страницы, порядок purge |
| AR4 | E6-S3, E6-S6 | `conflictJson` сохраняется и не переписывается pull |
| AR6 | E6-S1, E6-S3, E6-S4 | epoch до клиента; ответы старого поколения отбрасываются |
| AR7 | E6-S7 | движок на портах |
| AR8 | E6-S2…E6-S8 | типы и коды из контракта, `Unsupported` |
| AR9 | E6-S1…E6-S8 | AD-39 |
| AR10 | E6-S8 | корзина и retention |
| AR11 | E6-S3, E6-S4, E6-S5 | conformance |
| AR12 | E6-S2, E6-S8 | защита вытеснения реальной таблицей |
| AR13 | E6-S1…E6-S8 | новых зависимостей нет |

**Сознательно не покрыто стори реализации:**

| Пункт | Почему не стори |
| --- | --- |
| Расписания, occurrence, участники, workspace-мутации | В схеме клиента нет таблиц `workspaces`/`members`/`schedules`/`occurrences`; изменения этих видов приходят в pull и классифицируются как непотребляемые (E6-S4), а команды `PUT_SCHEDULE`/`DELETE_SCHEDULE`/`PATCH_OCCURRENCE` не ставятся в outbox. Это записано, а не сымитировано пустыми таблицами |
| Checklist-редактор (R6) | Другая схема (`items`), другой UI; `CHECKLIST` остаётся read-only |
| Awareness и курсоры соавторов | Протокол поддерживает, UI не делается |
| Durable delete set (вариант B, контракт 1.2.0) | Новый носитель доказательства; в 1.1.0 удаление не подтверждается |
| Online-мутации workspace/участников (AD-48) | Уже имеют прямой REST-путь; в outbox не идут |
| Серверная чистка `Y.Doc` и клиентский rebase (Q2) | Другой вопрос (надгробия и объём документа) |
| Удаление PARKED-команды без резолюции | AD-31 описывает резолюцию как новую команду; отказ от намерения — отдельное решение |
| NetInfo и фоновая синхронизация при закрытом приложении | Новых зависимостей нет; триггеры — foreground/восстановление сессии/локальный коммит/жест |
| Пуш-уведомления, поиск, вложения, E2EE, web/PWA | Вне объёма эпика (спина, Deferred) |

## Epic List

### Epic 1: Walking skeleton — офлайн-список заметок (закрыт)

В этом проходе не пересматривается.

### Epic 2: Authorized content bootstrap (закрыт)

Вход, проекция, prefetch, бюджет и вытеснение. Узкие точки для E6: `upsertMany`, `sync_state`, `applyInEpoch`,
`enforceContentBudgetInTransaction`.

### Epic 3: Open note in real time (закрыт)

Открытая заметка, сокет, tail, компакция по DV. Узкие точки: `commitLocalUpdate`, `receiveRemoteUpdate`,
`compactWithDurableStateVector`, `closeAllRealtime`.

### Epic E3H: Session, errors, diagnostics (закрыт)

Офлайн-старт, сокеты до wipe, честная строка, предел, счётчики, страж delete set. Долги E3-S2/E3-S4/E3-S6
формально остались в `deferred-work.md` и закрываются в E6-S1.

### Epic E4: Редактор (закрыт)

Ввод и durable-персист правки. Синхронизация в E4 названа отдельным эпиком и не нарезана.

### Epic E5: Q1 — структурная компакция хвоста с удалениями (закрыт)

Структуры впитываются, delete set остаётся одной pending-строкой. E6 не меняет критерий и не снимает DS-строку.

### Epic E6: Синхронизация — намерение, сессия, доверие (этот проход)

**Цель.** Пользователь офлайн создаёт, удаляет и восстанавливает заметки, а при возврате сети его намерение
доезжает до сервера **один раз** и в правильном порядке; чужие изменения доезжают до устройства страницами,
которые применяются целиком; конфликт metadata не затирается молча; отзыв доступа вычищает ровно тот объём,
который назвал сервер, и не оставляет после себя данных. **FRs covered:** FR1–FR10. **NFRs:** NFR1–NFR10.
**AR:** AR1–AR13. **Стори:** 8 (E6-S1…E6-S8).

### Epics после E6 — не нарезаются в этом проходе

- **Расписания и occurrence (R10–R12).** Нужны таблицы и UI; в E6 их изменения классифицируются, но не
  потребляются.
- **Участники, приглашения, роли (R2–R4).** Онлайн-мутации (AD-48) и экраны; в E6 нет локальных таблиц.
- **Checklist-редактор (R6).**
- **Durable delete set (вариант B).** Контракт 1.2.0 и backend.
- **Awareness-UI, поиск, вложения, E2EE, web/PWA.**

## Story List

| ID | Название | Цель одной строкой | Зависит от | AD | Проверка |
| --- | --- | --- | --- | --- | --- |
| E6-S1 | Сессия, которой можно верить | epoch доходит до HTTP-клиента, logout закрывает сокеты до wipe, `userId` восстанавливается после офлайн-старта | — | AD-2, AD-36, AD-37, AD-50 | `vitest` (epoch mid-flight, порядок epoch → сокеты → wipe, DEGRADED → AUTHENTICATED с `userId`, отказ после logout), `Select-String` по `deferred-work.md` |
| E6-S2 | Outbox: команда — неизменяемые байты | миграция v4, payload сериализуется один раз, правка payload невозможна, коалесценция только неотправленной, IN_FLIGHT → PENDING теми же байтами | E6-S1 | AD-24, AD-25, AD-29, AD-55 | `vitest` (колонки, байты, запрет UPDATE payload, коалесценция, рестарт, батч 50, защита вытеснения), `PRAGMA table_info` |
| E6-S3 | Push: команды, результаты, ретрай | один push ≤50, результаты 1:1, `duplicate` терминален, `COMMAND_ID_REUSED` без ретрая, CONFLICT → PARKED, REJECTED терминален | E6-S1, E6-S2 | AD-7, AD-30, AD-31, AD-38 | `vitest` (тело из сохранённых строк, результаты, duplicate, reused, парковка, каскад REJECTED, ретрай только сеть/429/503), фикстуры `sync` |
| E6-S4 | Pull: страница, курсор, watermark | initial snapshot на одном watermark, страницы до `hasMore:false`, страница+курсор одной транзакцией, дубли `changeId`, `400` → перезапуск | E6-S1, E6-S2 | AD-7, AD-25, AD-30, AD-38 | `vitest` (watermark, атомарность, дубли, kinds, generation, `400`, `INITIAL_SYNC_REQUIRED`), фикстуры `noteLifecycle` |
| E6-S5 | Барьер авторизации и purge (Q3) | `ACCESS_REVOKED` в строгом порядке fence → сокеты → вычищение → команды → маркер; объём по `invalidates` | E6-S4 | AD-32, AD-35, AD-36 | `vitest` (трасса пяти шагов, scope, маркер, generation, сокеты, `WORKSPACE_LIFECYCLE`), фикстуры `workspaceLifecycle` |
| E6-S6 | Конфликты metadata и резолюция | `PARKED` + `conflictJson`, pull не снимает парковку, резолюция — новая команда против `currentVersion` | E6-S3, E6-S4 | AD-8, AD-31, AD-38 | `vitest` (конфликт сохранён, блокировка сущности, резолюция, «не сохранено», `problem.code`), статический страж разметки |
| E6-S7 | Оркестратор сессии AD-30 | порядок snapshot → push → pull → тикеты → Yjs → компакция, один push и один pull, триггеры без NetInfo | E6-S2, E6-S3, E6-S4, E6-S5, E6-S6 | AD-30, AD-26, AD-34, AD-41, AD-50 | `vitest` (трасса порядка, single-flight, повторный триггер, AUTHENTICATED-only, компакция только по DV), `measurements.md` § `[E6]` |
| E6-S8 | Создать, удалить, восстановить: корзина | офлайн-создание из outbox, удаление в корзину по `TOMBSTONE`, восстановление, `purgeAfter`, без своего таймера | E6-S7 | AD-19, AD-28, AD-46, AD-50, AD-55 | `vitest` (draft до NOTE_UPSERT, корзина, restore, retention, PURGING, экранные состояния), `npm run ci` = 0 |

## Epic E6: стори

Полные тексты — `_bmad-output/implementation-artifacts/epic-6-sync/stories/`:
`E6-S1-session-epoch-principal-and-sockets.md`,
`E6-S2-outbox-command-bytes.md`,
`E6-S3-push-commands-and-results.md`,
`E6-S4-pull-changes-page-and-cursor.md`,
`E6-S5-authorization-barrier-and-purge.md`,
`E6-S6-metadata-conflicts-and-resolution.md`,
`E6-S7-sync-session-orchestrator.md`,
`E6-S8-create-delete-restore-and-trash.md`.
Ниже — то, без чего следующий проход не начнётся: цель, зависимости, AD, файлы, ключевые AC.

### E6-S1 — Сессия, которой можно верить

**Цель.** Закрыть три долга, без которых watermark, push и pull недоказуемы: `getEpoch` в HTTP-клиенте на
композиционном корне; `closeAllRealtime()` при logout **до** wipe; `userId` после офлайн-холодного старта.
Два последних уже проведены в коде E3H, но доказаны тестом, который сам передаёт `closeSockets` и сам зовёт
`closeAllRealtime`; стори переносит доказательство на собранный `createWiredSessionController` и на реальный
композиционный корень, а первый долг действительно закрывает.

**Зависимости.** Нет. Фундамент: без него ответы старого поколения и сокеты после logout делают любые
доказательства синхронизации ложными.

**AD.** AD-2 (ключ сокета — `(userId, noteId)`), AD-36 (epoch, logout, single-flight), AD-37 (user scope, wipe),
AD-50 (композиция на слое).

**Файлы и пути.** `src/shared/lib/session/api.ts` (принять `getEpoch`, передать в `createApiClient`),
`src/shared/lib/session/controller.ts` (передать `() => controller.getEpoch()`), `src/shared/lib/session/index.ts`
(композиция; `closeSockets: closeAllRealtime` остаётся), `src/shared/lib/session/__tests__/epochWiring.test.ts`
(новый), `controller.test.ts`, `wipe.test.ts`, `src/entities/note/model/__tests__/noteSession.test.ts` (открытие
сокета после восстановления `userId`), `deferred-work.md` (три `resolution:`).

**Ключевые AC.**

- **Given** запрос сессии в полёте, **When** `signOut()` инкрементирует epoch, **Then** ответ отбрасывается до
  разбора и применения (`applied: false`), состояние и vault не меняются, refresh не запускается.
- **Given** живой сокет, **When** `signOut()`, **Then** трасса ровно `epoch + 1` → `closeAllRealtime` (реестр
  пуст, `realtimeSocketsCount() = 0`) → `wipeSessionData`; ни одного `DELETE` до закрытия; падение закрытия не
  отменяет wipe.
- **Given** refresh-токен и нет сети, **When** холодный старт, **Then** `DEGRADED`, `userId = null`, тикета и
  сокета нет; **When** сеть вернулась, **Then** refresh и `GET /me` восстанавливают `userId` без перезапуска,
  повтор — `5 000` мс и по `active`, single-flight; открытая заметка после этого открывает сокет.
- **Given** ответ `/me` пришёл после logout, **When** он разрешается, **Then** `userId` не восстанавливается.
- **Given** гейты, **Then** `tsc`/`oxlint`/`steiger ./src`/`vitest`/`npm run ci` — 0; `contracts/`, spine,
  `transport.ts`, `package.json` без diff.
- **Given** `deferred-work.md`, **Then** три записи (E3-S2, E3-S4, E3-S6) имеют `resolution:` и не удалены.

### E6-S2 — Outbox: команда — неизменяемые байты

**Цель.** Появляется `outbox` (миграция v4) ровно с полями AD-29 плюс `entity_id`; payload — полный
`SyncCommand`, сериализованный один раз; отправка и ретрай берут сохранённую строку; правка payload запрещена;
коалесценция — только замена неотправленной; на старте `IN_FLIGHT` → `PENDING` теми же байтами; батч ≤50.

**Зависимости.** E6-S1 (запись очереди — user-scoped операция под epoch).

**AD.** AD-24 (реплика, не кэш), AD-25 (одна транзакция), AD-29 (байты), AD-55 (outbox защищает контент).

**Файлы и пути.** `src/shared/lib/storage/migrations/0004_outbox.ts`, `migrations/index.ts`,
`src/shared/lib/storage/migrations/__tests__/migrations.test.ts`, `src/shared/lib/session/wipe.ts` (outbox в
списке), `src/shared/lib/sync/outbox/*` (`types.ts`, `repository.ts`, `enqueue.ts`, `coalesce.ts`, `batch.ts`,
`index.ts`), тесты `src/shared/lib/sync/outbox/__tests__/*`, `src/shared/lib/content/budget/__tests__/candidates.test.ts`
(реальная таблица вместо тестовой).

**Ключевые AC.**

- **Given** чистая база, **When** миграции v1→v4, **Then** `PRAGMA table_info('outbox')` — ровно 7 колонок
  (`command_id, entity_id, type, payload_json, state, attempts, conflict_json`), `LATEST_SCHEMA_VERSION = 4`,
  миграция только вперёд; wipe чистит outbox.
- **Given** `CreateNoteRequest`, **When** enqueue, **Then** `payload_json` — полный `SyncCommand` с
  `commandId`/`type`/`entityId`, сериализованный один раз детерминированно (только строки/целые/enum/массивы/
  объекты; фиксированный порядок ключей); повторная сериализация того же объекта даёт те же байты; колонки
  `command_id`/`type` равны полям внутри payload.
- **Given** сохранённая команда, **When** её читают, **Then** API репозитория не содержит операции,
  меняющей `payload_json`, `command_id`, `type`, `entity_id`; `Select-String 'UPDATE outbox'` показывает только
  `state`/`attempts`/`conflict_json`; изменение сущности — новая команда с новым ULID.
- **Given** неотправленная команда (`PENDING`, `attempts = 0`), **When** коалесценция, **Then** в одной
  транзакции вставляется новая команда (новый ULID и новые байты) и удаляется прежняя; `IN_FLIGHT`,
  `FAILED`/`attempts > 0`, `PARKED`, `RESOLVED`, `APPLIED`, `REJECTED` не заменяются никогда; payload'ы не
  сливаются.
- **Given** строки `IN_FLIGHT` после падения, **When** старт сессии, **Then** все становятся `PENDING` в одной
  транзакции, `payload_json` побайтово тот же, `attempts` сохранён, `conflict_json` не тронут.
- **Given** 120 pending команд, **When** `nextBatch()`, **Then** не более 50, в порядке `rowid`, команды одной
  сущности — в порядке постановки; сущность с `PARKED` не отдаёт ни одной команды.
- **Given** заметка с командой в `PENDING`/`IN_FLIGHT`/`PARKED`/`RESOLVED`, **When** вытеснение, **Then**
  заметка не кандидат — проверяется на настоящей таблице.
- **Given** гейты и границы, **Then** 0; новых зависимостей и колонок сверх объявленных нет.

### E6-S3 — Push: команды, результаты, ретрай

**Цель.** `POST /sync/push` вызывается один раз за сессию батчем ≤50; тело собрано из сохранённых строк без
пересборки; результаты 1:1; `APPLIED` меняет только outbox; `duplicate` терминален; `COMMAND_ID_REUSED` —
`REJECTED` без ретрая; `CONFLICT` паркует; `REJECTED` терминален и каскадит на зависимые команды.

**Зависимости.** E6-S1, E6-S2.

**AD.** AD-7 (command/change), AD-30 (порядок), AD-31 (парковка), AD-38 (типизированные ошибки), AD-39.

**Файлы и пути.** `src/shared/api/endpoints.ts` (`/sync/push`), `src/shared/api/client.ts` (`pushSyncCommands`),
`src/shared/api/types.ts` (алиасы `SyncCommand`, `SyncCommandResult`, `SyncPushResult`), `src/shared/lib/sync/push.ts`,
`src/shared/lib/sync/outbox/repository.ts`, тесты `src/shared/lib/sync/__tests__/push.test.ts`,
`src/shared/api/__tests__/client.test.ts`.

**Ключевые AC.**

- **Given** батч из сохранённых строк, **When** push, **Then** тело — `{"commands":[<payload_json>,…]}`,
  собранное конкатенацией без `JSON.parse`/`JSON.stringify` команд; побайтовое сравнение с сохранёнными
  строками; `Authorization` только в заголовке.
- **Given** второй вызов при идущем push, **When** он приходит, **Then** возвращается тот же промис; в полёте
  не более одного push; батч ≤50.
- **Given** ответ `results`, **When** их длина ≠ длине команд, **Then** типизированный `INVALID_SYNC_RESULT`,
  ни outbox, ни проекция не меняются.
- **Given** `APPLIED`, **Then** команда `APPLIED`; строки `notes` push не создаёт и не меняет; `entityId`/
  `version` доступны только в результате и не выдумывают колонку.
- **Given** `duplicate: true`, **Then** исход ровно тот же, что у первого результата, без второго применения и
  без ретрая.
- **Given** `CONFLICT`, **Then** `conflict_json` = `MetadataConflict` без изменений, state `PARKED`;
  последующие команды сущности не отправляются; остальные команды батча применяются независимо.
- **Given** `REJECTED`, **Then** state `REJECTED`, `problem` сохранён как есть (неизвестный код — не маппинг);
  контент не откатывается; последующие незавершённые команды той же сущности становятся `REJECTED` в той же
  транзакции; `COMMAND_ID_REUSED` — терминальный, без ретрая.
- **Given** сеть/429/503, **When** ретрай, **Then** те же байты, `attempts + 1`, `Retry-After` учтён, не более
  `HTTP_MAX_ATTEMPTS` попыток с `HTTP_BASE_DELAY_MS`; прочие 4xx не ретраятся; `401` — один refresh и одна
  переигровка с теми же байтами.
- **Given** epoch сменился, пока ответ ехал, **Then** результат не применяется, строки остаются `IN_FLIGHT` и
  нормализуются на старте; payload не меняется.
- **Given** гейты и conformance, **Then** 0; фикстуры `sync` исполнены; `contracts/`, spine, `transport.ts`,
  `package.json` без diff.

### E6-S4 — Pull: страница, курсор, watermark

**Цель.** `GET /sync/pull` с курсором и `limit = 200` (в пределах 1…500); initial snapshot без курсора на
одном `watermark`; страницы до `hasMore:false`; страница и `nextCursor` — одной транзакцией; изменения в
порядке страницы; дубли `changeId` не дают второго эффекта; `400`/`INITIAL_SYNC_REQUIRED` перезапускает
конвейер с начала.

**Зависимости.** E6-S1, E6-S2.

**AD.** AD-7, AD-25, AD-30, AD-38.

**Файлы и пути.** `src/shared/api/endpoints.ts` (`/sync/pull`), `src/shared/api/client.ts` (`pullSyncChanges`),
`src/shared/api/types.ts` (`SyncPullPage`, `SyncChange`), `src/shared/lib/sync/pull.ts`,
`src/shared/lib/sync/changes.ts` (применение `NOTE_UPSERT`/`TOMBSTONE`, классификация остальных),
`src/shared/lib/sync/state.ts` (`sync_state`: cursor/watermark/authorization_generation, `user_id`),
`src/shared/lib/storage/repositories/notesRepository.ts` (tombstone/merge), тесты
`src/shared/lib/sync/__tests__/pull.test.ts`, `changes.test.ts`, `state.test.ts`.

**Ключевые AC.**

- **Given** нет курсора, **When** pull, **Then** запрос без `cursor`; страница `snapshot: true` и её
  `watermark` сохраняется; пока `snapshot` истинно, каждый следующий `watermark` равен сохранённому, иначе
  курсор отбрасывается и initial sync начинается заново (ни один новый курсор не остаётся).
- **Given** страница, **When** применение, **Then** изменения применяются в порядке массива, `nextCursor`,
  `watermark`, `authorizationGeneration` пишутся **той же** эксклюзивной транзакцией; падение откатывает всё;
  частично применённой страницы не существует.
- **Given** `NOTE_UPSERT`, **Then** `upsertMany`: `raw_json` целиком, неизвестные поля сохранены, `title` не
  трогается (AD-26), строка применяется, только если `version` больше локальной.
- **Given** `TOMBSTONE`, **Then** `notes.lifecycle = 'TOMBSTONED'`, `deletedAt`/`purgeAfter` сливаются в
  `raw_json`, `updated_at` обновлён; повторное применение не меняет строку.
- **Given** та же страница повторно (включая дубли `changeId` внутри неё), **Then** проекция и курсор
  побайтово те же, второго эффекта нет; `changeId` не хранится — идемпотентность держится на `version`/
  `lifecycle` и порядке.
- **Given** `WORKSPACE_UPSERT`/`WORKSPACE_LIFECYCLE`/`MEMBERSHIP_UPSERT`/`SCHEDULE_UPSERT`/
  `OCCURRENCE_UPSERT`, **Then** они классифицируются и считаются, но не создают строк и не маппятся на
  `NOTE_UPSERT`; неизвестный `kind` — типизированный `Unsupported`, страница не применяется, курсор не
  двигается.
- **Given** `authorizationGeneration` выше локальной, **Then** страница применяется атомарно со старым
  курсором, затем курсор и generation пишутся вместе; следующая страница запрашивается новым курсором;
  страница с меньшей generation не применяется, сессия перезапускается без курсора.
- **Given** `400` (`INITIAL_SYNC_REQUIRED`/испорченный курсор), **Then** типизированный отказ, `cursor` и
  `watermark` сбрасываются, следующий проход — initial snapshot; отвергнутая страница не применена.
- **Given** `hasMore: true`, **Then** страница запрашивается снова; `hasMore: false` — единственное условие
  завершения pull.
- **Given** гейты и conformance, **Then** 0; фикстуры `noteLifecycle`; границы без diff.

### E6-S5 — Барьер авторизации и purge (Q3)

**Цель.** `ACCESS_REVOKED` исполняется строгим порядком AD-32: fence → закрытие сокетов → вычищение
проекции/контента → отброс команд → маркер «доступ отозван» без данных. Объём — по `invalidates`, иначе весь
workspace. `WORKSPACE_LIFECYCLE` owner'а данные не чистит, но прекращает pull и тикеты.

**Зависимости.** E6-S4 (барьер приходит страницей pull).

**AD.** AD-32, AD-35, AD-36, AD-2, AD-37.

**Файлы и пути.** `src/shared/lib/storage/migrations/0005_access_revocations.ts`, `migrations/index.ts`,
`src/shared/lib/session/wipe.ts` (маркер в списке),
`src/shared/lib/sync/purge.ts`, `src/shared/lib/sync/changes.ts` (барьер в порядке страницы),
`src/shared/lib/sync/state.ts` (generation), `src/shared/lib/realtime/engine.ts` (только использование
`closeAllRealtime`/`closeRealtime`, без правок), тесты `src/shared/lib/sync/__tests__/purge.test.ts`,
`accessBarrier.test.ts`, `src/shared/lib/session/__tests__/wipe.test.ts`.

**Ключевые AC.**

- **Given** `ACCESS_REVOKED` в странице, **When** применение, **Then** трасса ровно: `fence` → `close-sockets`
  → `purge-projection` → `purge-content` → `drop-commands` → `marker`; каждый шаг до следующего; падение любого
  DB-шага откатывает все DB-шаги (сокеты уже закрыты и не «воскресают»).
- **Given** `invalidates`, **Then** `WORKSPACE` чистит заметки, `yjs_snapshot`, `yjs_updates` и команды
  workspace; `NOTE` — тот же объём данных (отдельной таблицы workspace нет, и это названо); `SCHEDULE`/
  `OCCURRENCE`/`MEMBERSHIP` не имеют локальных таблиц и не имитируются; пустой/отсутствующий `invalidates` —
  весь workspace (fail-safe).
- **Given** завершённый purge, **Then** от workspace остаётся только строка-маркер
  (`workspace_id`, `authorization_generation`, `purged_at`), ни одной заметки/строки контента/команды; маркер
  читается как «доступ отозван» и переживает рестарт; wipe сессии удаляет и его.
- **Given** сокет открытой заметки этого workspace, **Then** он закрыт до удаления строк; `realtimeSocketsCount`
  не включает его; новый тикет для workspace не запрашивается, пока generation не продвинулась.
- **Given** fence, **Then** локальные записи workspace (применение страницы, enqueue, `commitLocalUpdate`)
  отвергаются типизированно; fence не снимается частичным прогрессом.
- **Given** `WORKSPACE_LIFECYCLE` для owner, **Then** данные не чистятся, заметки остаются в проекции, но pull
  не применяет его изменения, тикеты не выдаются; owner сохраняет статус и restore (экран — вне E6).
- **Given** страница после барьера, **Then** изменения отозванного workspace в ней не применяются и считаются
  `fenced`; изменения других workspace применяются как обычно.
- **Given** гейты и conformance, **Then** 0; фикстуры `workspaceLifecycle`; `contracts/`, spine без diff.

### E6-S6 — Конфликты metadata и резолюция

**Цель.** `CONFLICT` не теряется между перезапусками: `conflictJson` (base/local/remote/currentVersion),
`PARKED`; pull применяет проекцию, но не снимает парковку и не переписывает конфликт; резолюция создаёт
**новую** команду против `currentVersion`; `REJECTED` показывает «не сохранено» и `problem.code`.

**Зависимости.** E6-S3 (результат CONFLICT), E6-S4 (проекция обновляется, парковка остаётся).

**AD.** AD-8, AD-31, AD-38, AD-41.

**Файлы и пути.** `src/shared/lib/sync/conflicts.ts` (чтение/резолюция), `outbox/repository.ts`
(`PARKED` → `RESOLVED`), `src/entities/note/model/useNoteSyncState.ts` (публичное состояние для экрана),
`src/widgets/conflict-sheet/*` (`index.ts`, `model/conflictSheet.ts`, `ui/ConflictSheet.tsx`),
`src/pages/notes-list/model/screenState.ts` (бейдж «не сохранено»), тесты
`src/shared/lib/sync/__tests__/conflicts.test.ts`, `src/widgets/conflict-sheet/model/__tests__/*`,
`src/test/__tests__/conflictSheetBoundary.test.ts`.

**Ключевые AC.**

- **Given** `CONFLICT`, **Then** `conflict_json` равен полученному `MetadataConflict` (все поля, включая
  `fields[]` с `path/base/local/remote` и `currentVersion`), state `PARKED`; после рестарта конфликт на месте.
- **Given** `PARKED`-команда, **When** pull приносит `NOTE_UPSERT` той же сущности, **Then** проекция
  обновлена, `PARKED` и `conflict_json` не изменены; ни одна команда сущности не отправлена.
- **Given** резолюция «повторить против currentVersion», **When** она выполняется, **Then** в одной транзакции:
  новая команда (новый ULID) с `baseVersion`/`noteBaseVersion` = `currentVersion` и неизменённым намерением,
  прежняя `PARKED` → `RESOLVED`, прочие неотправленные команды сущности заменены новой (AD-29), payload ни
  одной существующей команды не изменён.
- **Given** `REJECTED`, **Then** сущность помечена «не сохранено», контент не откатывается, экран получает
  `problem.code`; неизвестный код — `Unsupported`, а не подмена; повтора нет.
- **Given** экран, **Then** `conflict-sheet` показывает base/local/remote/currentVersion без рендера — чистая
  функция + статический страж `testID`; кнопка резолюции `conflict-retry-current`; закрытие листа не меняет
  `PARKED`; автоматической резолюции и last-write-wins нет.
- **Given** гейты, **Then** 0; `pages` не импортирует `shared/lib`; новых зависимостей нет.

### E6-S7 — Оркестратор сессии AD-30

**Цель.** Один оркестратор и один порядок: initial snapshot (только если курсора нет) → push → pull до
`hasMore:false` → тикеты для открытых и изменённых заметок → Yjs-обмен → компакция. Не более одного push и
одного pull. Триггеры: foreground, восстановление сессии, локальный коммит, явный жест. Компакция — только по
полученному DV и существующим критерием.

**Зависимости.** E6-S2, E6-S3, E6-S4, E6-S5, E6-S6.

**AD.** AD-5, AD-26, AD-30, AD-33, AD-34, AD-41, AD-50.

**Файлы и пути.** `src/shared/lib/sync/session.ts` (конвейер), `src/shared/lib/sync/enqueueTrigger.ts`,
`src/shared/lib/sync/index.ts` (публичный API), `src/entities/note/model/useNotesSync.ts` (композиция портов:
клиент, база, сессия, realtime, компакция), `src/pages/notes-list/ui/NotesListPage.tsx` (жест и статус),
`src/shared/lib/content/compaction/*` (вызов существующей функции, без правок критерия), тесты
`src/shared/lib/sync/__tests__/sessionOrder.test.ts`, `triggers.test.ts`, `measurements.md` § `[E6]`.

**Ключевые AC.**

- **Given** курсора нет, **When** сессия, **Then** трасса: `pull(initial, snapshot)` до `hasMore:false` →
  `push` (один батч ≤50) → `pull(cursor)` до `hasMore:false` → `tickets` → `yjs-exchange` → `compaction`;
  ровно один push и один pull одновременно; ни одного шага вне порядка.
- **Given** курсор есть, **Then** initial snapshot не выполняется; сессия начинается с `push`.
- **Given** состояние не `AUTHENTICATED` или `userId = null`, **Then** сетевой сессии нет; локальная запись
  разрешена только в `DEGRADED` и без сети; в `REJECTED`/`LOGGED_OUT` — ничего.
- **Given** локальный коммит/постановка команды, **When** сессия уже идёт, **Then** запускается ровно один
  дополнительный прогон после завершения, не N; single-flight на все триггеры.
- **Given** `INITIAL_SYNC_REQUIRED`, **Then** конвейер перезапускается с начала один раз в рамках прогона;
  повторный требует новый триггер (защита от бесконечного цикла названа).
- **Given** тикеты, **Then** они запрашиваются только для открытых/изменённых заметок, не для всего
  workspace; коды закрытия и backoff `250…30 000`, ping `25 000` не меняются.
- **Given** компакция, **Then** она вызывается только после Yjs-обмена и только с DV, полученным в нём;
  «отправлено» не основание; критерий AD-34 + Q1 не меняется; DS-строка не получает `acked = 1`.
- **Given** `measurements.md`, **Then** новый раздел `[E6]`: стенд, дословная команда, страницы/команды/
  результаты/порядок, медиана времени; старые разделы не переписаны (`git diff --numstat` — 0 удалений).
- **Given** гейты, **Then** 0; `pages`/`widgets` без импортов `shared/lib`; новых зависимостей нет.

### E6-S8 — Создать, удалить, восстановить: корзина

**Цель.** Пользователь офлайн создаёт заметку (локальный `Y.Doc` + `CREATE_NOTE` в outbox), видит её в списке
до подтверждения, удаляет в корзину, восстанавливает; `TOMBSTONED` показывает `purgeAfter`; `PURGING` не
редактируется; локальная очистка — только по серверному сигналу.

**Зависимости.** E6-S7 (команды должны доезжать и применяться).

**AD.** AD-19, AD-24, AD-26, AD-28, AD-46, AD-50, AD-55.

**Файлы и пути.** `src/features/create-note/*`, `src/features/delete-note/*`, `src/entities/note/model/useNotesList.ts`
(черновики из outbox + фильтр корзины), `notesListState.ts` (запрос), `src/pages/notes-list/ui/NotesListPage.tsx`
(кнопки, вход в корзину), `src/pages/notes-list/model/screenState.ts`, `src/shared/lib/sync/notes.ts`
(create/delete/restore команды), `src/shared/lib/storage/repositories/notesRepository.ts` (tombstone), тесты
`src/features/create-note/model/__tests__/*`, `src/entities/note/model/__tests__/notesListDrafts.test.ts`,
`src/pages/notes-list/model/__tests__/screenState.test.ts`, `src/shared/lib/sync/__tests__/notesLifecycle.test.ts`.

**Ключевые AC.**

- **Given** офлайн и нажатие «Создать», **When** создание, **Then** в одной транзакции появляются локальный
  `Y.Doc` (схема v1, `meta.noteType = TEXT`) и `CREATE_NOTE` в outbox с новым ULID; в `notes` строки **нет**;
  список показывает черновик из outbox; при рестарте черновик и документ на месте.
- **Given** черновик, **When** открытие, **Then** редактор открывается из локального документа; тикет не
  запрашивается до `READY`(AD-28); после `APPLIED` и `NOTE_UPSERT` строка появляется в `notes`, черновик
  исчезает, локальный и серверный документы сливаются Yjs-мержем, серверная `meta` авторитетна.
- **Given** заметка `READY`, **When** «Удалить», **Then** `DELETE_NOTE` с `baseVersion = note.version`; пока
  команда не завершена, строка не показывается в обычном списке; по `TOMBSTONE` из pull заметка уходит в
  корзину с `purgeAfter` из изменения; `notes.lifecycle = 'TOMBSTONED'`.
- **Given** корзина, **When** «Восстановить», **Then** `RESTORE_NOTE` с текущей `baseVersion`; после `APPLIED`
  и `NOTE_UPSERT` заметка снова в обычном списке; `409`/`410` типизированы (410 — локальная очистка).
- **Given** `PURGING`/`PURGED`, **Then** заметка не редактируется и не показывается в обычном списке; контент
  очищается только по серверному сигналу (`PURGING`, purge-событие, `410`) или явному «удалить навсегда»;
  своего таймера и своей константы retention нет.
- **Given** экран, **Then** `notes-trash-open`/`notes-trash-list`/`note-restore`/`notes-trash-empty` — чистая
  модель + статический страж; пустая корзина — не ошибка; контент не логируется.
- **Given** outbox-черновик, **Then** заметка с незавершёнными командами не вытесняется (AD-55), а её
  контент не перезаписывается prefetch (AD-54).
- **Given** гейты, **Then** 0; `npm run ci` = 0; зависимости не менялись; отчет эпика — вне этой нарезки.

## Epic E6: инварианты и порядок

**Epic goal.** Превратить локальное намерение в доказанную синхронизацию: команда — байты, сессия — один
конвейер, страница — одна транзакция, конфликт — видимое состояние, отзыв доступа — чистое вычищение.

**Что эпик доказывает и что нет.** Доказывает: ответы и сокеты принадлежат текущему поколению; команда
переживает рестарт и отправляется теми же байтами; push и pull не идут параллельно и применяются целиком;
`duplicate` и `COMMAND_ID_REUSED` не создают второго эффекта; конфликт не теряется и разрешается новой
командой; `ACCESS_REVOKED` вычищает ровно объявленный объём и оставляет маркер; пользователь офлайн создаёт,
удаляет и восстанавливает заметку. **Не доказывает:** что удаление в Yjs подтверждено сервером (вариант B не
сделан); что расписания и участники синхронизируются (нет таблиц и UI); что фоновая синхронизация при
закрытом приложении существует; что конфликт разрешается «красиво» без потери намерения (только новая
команда против `currentVersion`); что хвост не растёт от входящих строк второго клиента.

### Инварианты эпика (действуют на все стори)

1. **Контракт и spine неприкосновенны.** `contracts/` (включая 1.1.0), `ARCHITECTURE-SPINE.md`,
   `src/shared/api/transport.ts`, `src/protocol/`, `package.json` — без diff. Пути/команды/коды — из
   `contracts/generated/openapi.d.ts`.
2. **Байты, а не объекты (AD-29).** `payload_json` сериализуется один раз; отправка и ретрай берут строку;
   правки payload не существует; изменение сущности — новая команда с новым ULID.
3. **Одна транзакция на страницу (AD-25, AD-30).** Изменения + `nextCursor` + `watermark` +
   `authorization_generation` — атомарно; частично применённой страницы нет.
4. **Один push и один pull (AD-30).** Оркестратор — единственный писатель outbox, курсора и ack; батч ≤50.
5. **Порядок purge не переупорядочивается (AD-32).** fence → сокеты → вычищение → команды → маркер.
6. **Конфликт не затирается (AD-31).** `PARKED` и `conflict_json` переживают pull и рестарт; резолюция —
   новая команда против `currentVersion`.
7. **AD-34 не ослаблен.** «Отправлено» — не основание для компакции; DS-строка не получает `acked = 1` и не
   поднимает `applied_seq`; backoff/ping/лимиты не меняются.
8. **Epoch — до применения (AD-36).** Ответ старого поколения отбрасывается до разбора и записи; logout
   закрывает сокеты до wipe.
9. **User scope (AD-37).** Все строки привязаны к пользователю; logout и смена пользователя — wipe;
   `sync_state` — по `user_id`.
10. **Корзина без своего таймера (AD-46).** Только серверный сигнал или явное «удалить навсегда»;
    `purgeAfter` показывается, а не вычисляется.
11. **Секреты и контент не логируются (AD-39).** Только длины, счётчики, коды и время.
12. **Одна стори — один коммит** `feat(E6-S<n>): …`. Нарезка коммитит только документы (`docs(E6): …`).
13. **Не ломать E1–E5.** Существующие тесты зелёные; переписанные ожидания названы с причиной.
14. **Новых зависимостей нет (AR13).** NetInfo, TanStack Query, `ws`/`y-websocket`, YAML-парсер не появляются.

### Порядок реализации и зависимости

```text
E6-S1 (сессия: epoch, сокеты до wipe, userId)
  ├── E6-S2 (outbox: миграция v4, байты, коалесценция, батч)
  │     ├── E6-S3 (push: один батч ≤50, результаты, duplicate, PARKED/REJECTED)
  │     └── E6-S4 (pull: snapshot/watermark, страница+курсор, generation, 400)
  │           └── E6-S5 (барьер ACCESS_REVOKED и purge, Q3)
  │                 └── E6-S6 (конфликты: PARKED, резолюция, «не сохранено»)
  │                       └── E6-S7 (оркестратор AD-30: порядок, триггеры, компакция)
  │                             └── E6-S8 (создание, удаление, корзина, retention)
```

Обоснование. S1 — фундамент доверия и не оставляет полу-сессии. S2 — единственное место, где появляются
неизменяемые байты; без него push и pull нечего доказывать. S3 и S4 — две половины обмена, каждая
самодостаточна и проверяема отдельно. S5 идёт после S4, потому что барьер приходит страницей pull. S6 — после
S3 и S4, потому что конфликт рождается push'ем и проверяется на проекции из pull. S7 — после всех, потому что
он только выстраивает их в один порядок и не добавляет новых правил. S8 — последняя, потому что показывает
пользователю то, что уже доказано движком. Обратных зависимостей нет.

### Риски

1. **Синхронизация «молча врёт».** Без S1 ответ старого поколения применяется к очищенной базе, сокет
   переживает wipe, а после офлайн-старта нет `userId`. Смягчение: S1 идёт первой, три AC проверяют порядок и
   отбрасывание, а не «код написан».
2. **Payload пересобирается.** `JSON.parse` + `JSON.stringify` меняют порядок ключей/числа, и ретрай — уже
   другая команда. Смягчение: AC S2 на побайтовое равенство и скан отсутствия правки payload.
3. **Частично применённая страница.** Курсор уехал вперёд данных — потеря изменений. Смягчение: AC S4 на одну
   транзакцию и откат; `git diff` не спасает, поэтому нужен тест с инъекцией ошибки.
4. **Курсор через generation.** Старый курсор с новой generation — 400 и полный ресинк. Смягчение: AC S4/S5 на
   атомарный переход и на страницу с меньшей generation.
5. **Purge не в том порядке.** Удаление маппинга заметки раньше закрытия сокета оставляет живую запись в
   стёртую базу. Смягчение: трасса шагов в AC S5 и тест с живым сокетом.
6. **Автоматическая резолюция конфликта.** Соблазн «взять remote» ломает AD-31/AD-8. Смягчение: AC S6 прямо
   запрещает LWW и авторезолюцию; резолюция — только новая команда.
7. **Параллельные push/pull.** Два прохода дают гонку курсора и двойную отправку. Смягчение: single-flight и
   «ровно один push/pull» в AC S7.
8. **Черновик попал в проекцию.** `notes` перестаёт быть «подтверждённым», prefetch/вытеснение ломаются.
   Смягчение: AC S8 — черновик живёт в outbox, `notes` не пишется до `NOTE_UPSERT`.
9. **Неизвестный вид изменения.** Молчаливый `default` в switch теряет данные. Смягчение: AC S4 — `Unsupported`
   и страница не применяется; известные, но непотребляемые виды считаются и названы.
10. **NetInfo и «фоновая сеть».** Добавление зависимости нарушает AR13. Смягчение: триггеры — только
    существующие `AppState`/восстановление сессии/локальный коммит/жест.
11. **Миграции на существующей базе.** v4/v5 обязаны применяться к базе с данными E1–E5. Смягчение: AC S2/S5 на
    `LATEST_SCHEMA_VERSION`, `PRAGMA` и тест миграции с непустыми `notes`/`yjs_*`.
12. **Соблазн «починить» компакцию.** Синхронизация не имеет права менять критерий или снимать DS-строку.
    Смягчение: инвариант 7 и AC S7 «компакция только по DV, критерий не меняется».

## Приложение A. Числа и факты, которые эпик не выдумывает

| Что | Значение | Где живёт |
| --- | --- | --- |
| Батч push: спина / контракт | **50** / 100 (`maxItems`) | AD-30; `openapi.yaml` `/sync/push` |
| Страница pull: по умолчанию / максимум | **200** / 500 (`limit`) | `openapi.yaml` `/sync/pull` |
| Тикет realtime | 43 символа, ≤60 с, одноразовый | `RealtimeTicket`, AD-6/AD-33 |
| Backoff / ping | `250…30 000` / `25 000` мс | AD-33, `shared/config/realtime.ts` |
| Дебаунс заголовка | `300` мс | AD-26, `TITLE_DEBOUNCE_MS` |
| Документ / кадр / апдейт / awareness / чанк моста | `524 288` / `1 048 576` / `921 600` / `16 384` / `262 144` Б | `PROTOCOL_LIMITS`, `shared/config/editor.ts` |
| Бюджет контента / сессии prefetch | `64 MiB` / `12 MiB` | AD-55, AD-54 |
| Повтор HTTP | `3` попытки, база `500` мс | `HTTP_MAX_ATTEMPTS`, `HTTP_BASE_DELAY_MS` |
| Повтор принципала | `5 000` мс | `PRINCIPAL_RETRY_MS` (E3H-S1) |
| Схема клиента до эпика | v1 `notes`/`sync_state`, v2 `yjs_snapshot`, v3 `yjs_updates` (6 колонок) | `migrations/0001…0003` |
| Схема после эпика | +v4 `outbox` (7 колонок), +v5 `access_revocations` | этот эпик |
| Outbox сегодня | **таблицы нет**: `OUTBOX_TABLE` упоминается, тест создаёт её у себя | `content/budget/candidates.ts`, `candidates.test.ts` |
| `applied_seq` после Q1 | `99`, а не 100: high-water **структурных** строк | `measurements.md` § `[Q1]` |
| Хвост до/после Q1 | `100` строк / `7 124` Б → `1` строка / `119` Б | § `[Q1]` |
| Baseline нарезки | `f10f4dfae1504f88596620e01170b7c7ba185aa5` | `git rev-parse HEAD` |

## Приложение B. Что остаётся вне объёма

1. **Durable delete set (вариант B).** Расширение payload `DURABLE_STATE_VECTOR` и контракт 1.2.0; удаление
   не подтверждается, DS-строка живёт до смены generation.
2. **Расписания и occurrence.** Нет таблиц и UI; изменения `SCHEDULE_UPSERT`/`OCCURRENCE_UPSERT` и команды
   `PUT_SCHEDULE`/`DELETE_SCHEDULE`/`PATCH_OCCURRENCE` не потребляются.
3. **Workspace, участники, приглашения.** Нет таблиц; `MEMBERSHIP_UPSERT` классифицируется, онлайн-мутации —
   AD-48, вне outbox.
4. **Checklist-редактор (R6)**, awareness/presence.
5. **Серверная чистка `Y.Doc`, клиентский rebase (Q2).**
6. **Удаление PARKED-команды без резолюции.** AD-31 описывает резолюцию новой командой; отказ от намерения —
   отдельное решение.
7. **Фоновая синхронизация при закрытом приложении и NetInfo.** Триггеры — foreground/сессия/локальный
   коммит/жест.
8. **Пуш, релиз в стор, правки backend**, `contracts/`, спины и `transport.ts`.
9. **Логирование контента, payload, base64, тикетов и токенов.**
10. **Отчёт эпика и замер на устройстве.** E6 доказывается на хосте, настоящей SQLite и фейковом транспорте;
    устройство — отдельная приёмка, если понадобится.

## Validation summary (шаг 4 скилла)

| Проверка | Результат |
| --- | --- |
| Каждый FR1–FR10 покрыт хотя бы одной стори | Да: FR Coverage Map, пустых ячеек нет |
| NFR1–NFR10 покрыты | Да: гейты, тесты без сети, границы, числа, слои, стенд, честность — в AC каждой стори |
| AR1–AR13 покрыты | Да: таблица покрытия AR |
| Нет forward-зависимостей | Да: S1 → S2 → {S3, S4} → S5 → S6 → S7 → S8; `depends_on` каждой стори ссылается только на предыдущие |
| S1 — фундамент и не оставляет полу-сессии | Да: три долга + доказательство на собранном композиционном корне |
| Каждая стори самодостаточна и оставляет репозиторий зелёным | Да: свои AC, файлы, команды; движки проверяются отдельно, конвейер завершает S7 |
| AC не ослаблены против спины и контракта | Да: байты payload, одна транзакция страницы, один push/pull, порядок purge, PARKED, `invalidates`, retention |
| Числа совпадают с контрактом/спиной/замерами | Да: 50/100, 200/500, 60 с, лимиты, `applied_seq = 99`, 7 124 → 119 Б; model-числа не используются |
| Объём не шире контракта 1.1.0 | Да: команды `CREATE_NOTE`/`DELETE_NOTE`/`RESTORE_NOTE`; расписания и участники названы вне объёма |
| Новых зависимостей и правок контракта нет | Да: AR13, инвариант 1 |
| Старые ожидания, которые обязаны измениться, названы | Да: `wipe` (outbox/маркер), `candidates.test.ts` (реальная таблица), `noteSession` (userId после восстановления) |
| Starter template | Не применяется: приложение собрано эпиками 1–5 |
| Никакого кода в нарезке | Да: только `epics.md` и восемь файлов стори |
| UX | UX-контракта нет; UX-DR не выводятся; экраны описаны состояниями, а не макетами |

Меню шага 4 взято как **C** (автономный режим задачи). `workflow.on_complete` пуст. Следующий навык по
каталогу — `bmad-sprint-planning`; эта нарезка его не запускает.
