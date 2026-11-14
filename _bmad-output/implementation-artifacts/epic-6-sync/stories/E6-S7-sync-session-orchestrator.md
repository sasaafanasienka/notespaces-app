---
story: E6-S7
epic: E6
title: "Оркестратор сессии AD-30: порядок, single-flight, триггеры, компакция"
status: done
baseline_commit: f10f4dfae1504f88596620e01170b7c7ba185aa5
depends_on: [E6-S2, E6-S3, E6-S4, E6-S5, E6-S6]
ad: [AD-2, AD-5, AD-26, AD-30, AD-33, AD-34, AD-41, AD-50]
requirements: [FR7, FR9, FR10, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, AR3, AR7, AR8, AR9, AR11]
---

# E6-S7 — Оркестратор сессии AD-30: порядок, single-flight, триггеры, компакция

## Цель

Собрать push, pull, outbox и realtime в **один** конвейер с одним порядком, который нельзя переставить:
[полный initial snapshot, только если курсора нет] → push → pull до `hasMore:false` → тикеты для открытых и
изменённых заметок → Yjs-обмен → компакция. Одновременно не более одного push и одного pull. Сессия
запускается по foreground, восстановлению сети (через восстановление сессии, без NetInfo), локальному коммиту
и явному жесту; повторный триггер во время прогона даёт ровно один дополнительный прогон, а не N.

Стори не добавляет новых правил обмена: push (S3), pull (S4), барьер (S5), конфликты (S6) уже проверены
отдельно. Она доказывает **порядок и единственность** и то, что компакция по-прежнему происходит только по
`DURABLE_STATE_VECTOR`, а не по факту отправки.

## User story

Как пользователь, я хочу, чтобы при возврате в приложение синхронизация шла одним предсказуемым проходом:
сначала мои изменения уходят, потом приходят чужие, потом обновляется открытая заметка и только потом
убирается хвост, — чтобы два прохода не гонялись за курсором, а компакция не выбрасывала то, что сервер ещё не
подтвердил.

## Acceptance Criteria

**AC1 — Порядок шагов наблюдаем и неизменен.**
**Given** чистое состояние (курсора нет),
**When** запускается сессия,
**Then** трасса вызовов ровно: `pull-initial-snapshot` (до `hasMore:false`) → `push` (один батч ≤50) →
`pull` (до `hasMore:false`) → `tickets` → `yjs-exchange` → `compaction`,
**And** ни один шаг не начинается до завершения предыдущего; `pull` после `push` идёт с курсором, полученным
из initial snapshot,
**And** **Given** курсор уже есть, **Then** `pull-initial-snapshot` не выполняется; сессия начинается с
`push`,
**And** **Given** push вернул `INITIAL_SYNC_REQUIRED`/pull вернул `InitialSyncRequired`, **Then** конвейер
перезапускается с начала **один** раз в рамках прогона; повторный такой ответ завершает прогон типизированной
ошибкой, а следующий триггер начинает новый (защита от бесконечного цикла названа, а не спрятана),
**And** порядок доказывается записывающими портами (client, tickets, compact), а не комментарием.

**AC2 — Один push и один pull.**
**Given** сессия идёт,
**When** приходит второй триггер,
**Then** второй параллельный push/pull не стартует; вызов возвращает тот же промис (single-flight),
**And** одновременно в полёте не более одного push и одного pull (AD-30); pull-цикл не запускает второй pull
из push-результата,
**And** **Given** push-батч был 50, а в outbox осталось больше, **Then** в этой сессии отправляется **ровно
один** батч; остаток уходит следующим триггером, а не вторым push,
**And** счётчики прогона (`pushedCommands`, `pullPages`, `pushBatches`, `pullCalls`) доступны результату и
тесту.

**AC3 — Триггеры без NetInfo.**
**Given** приложение,
**When** происходят события,
**Then** сессия запрашивается: (1) явным жестом (`syncNow()`), (2) переходом `AppState` в `active`,
(3) переходом сессии в `AUTHENTICATED` (в том числе после восстановления `userId` из S1), (4) локальным
коммитом (постановка команды в outbox или коммит контента; для контента — через публичный API `entities/note`,
без импорта `content → sync`),
**And** «восстановление сети» не заводит NetInfo и не слушает сеть напрямую: сеть считается восстановленной,
когда сессия снова `AUTHENTICATED` (AD-36) или когда HTTP-запрос прошёл,
**And** триггер во время прогона ставит флаг «нужен ещё один прогон»; после завершения выполняется **ровно
один** дополнительный прогон, даже если триггеров было пять,
**And** в `LOGGED_OUT`/`REJECTED` сессия не запускается; в `DEGRADED` сетевой прогон не запускается, но
локальная постановка команд разрешена.

**AC4 — Сессия требует принципала и поколения.**
**Given** `sessionState !== 'AUTHENTICATED'` или `userId === null`,
**When** вызывается `runSync()`,
**Then** сетевых шагов нет: ни push, ни pull, ни тикетов; результат — `{ skipped: 'no-principal' }`,
**And** **Given** epoch сменился посреди прогона, **Then** результат прогона не применяется: страница/результат
push с чужим epoch отбрасываются (S1/S3/S4), а сам прогон завершается без записи,
**And** `sync_state` читается и пишется только для текущего `userId` (AD-37).

**AC5 — Тикеты: открытые и изменённые, без сокета на весь workspace.**
**Given** список открытых заметок (`openNoteIds`) и изменения, принесённые push/pull,
**When** шаг `tickets`,
**Then** тикет запрашивается для каждой открытой заметки и для каждой изменённой заметки, которая открыта
(один сокет на пару `(userId, noteId)`, AD-33); для изменённых, но не открытых, транспорт — существующий
prefetch, а не сокет (AD-54),
**And** дубликаты по `noteId` устраняются; тикет не кешируется и не логируется (AD-33),
**And** коды закрытия, backoff `250…30 000`, ping `25 000` и лимиты кадра/апдейта/документа не меняются,
**And** **Given** тикет не выдан, **Then** сессия не падает: заметка остаётся в своём статусе, компакция для
неё не выполняется (нет DV), а ошибка типизирована.

**AC6 — Yjs-обмен и компакция только по DV.**
**Given** открытая заметка с полученным `DURABLE_STATE_VECTOR`,
**When** шаг `compaction`,
**Then** вызывается **существующая** `compactWithDurableStateVector({ noteId, generation, durableStateVector })`
один раз на заметку за прогон,
**And** компакция не вызывается для заметки, по которой в этом прогоне DV не пришёл: шаг пропускается, а не
подменяется «отправлено» или таймером,
**And** критерий AD-34 (с поправкой Q1) не меняется: структуры покрыты — впитываются, delete set остаётся
одной pending-строкой `acked = 0`, DS-строка не поднимает `applied_seq` и не получает `acked = 1`,
**And** `notes.title` компакцией не пишется (AD-26); дебаунс `300` мс не трогается,
**And** порядок «тикеты → обмен → компакция» доказывается трассой: `compact` не вызывается раньше `tickets`, а
`yjs-exchange` не начинается раньше выдачи тикета.

**AC7 — Замер `[E6]`.**
**Given** фикстура сессии (настоящая SQLite, `FakeTransport`, фейковый сокет, детерминированные id),
**When** прогоняется тест-замер,
**Then** печатается одна строка `[E6]` с числами: `snapshotPages`, `pushBatches`, `pushedCommands`,
`pullPages`, `duplicateResults`, `conflictResults`, `rejectedResults`, `tickets`, `compactions`, медиана
времени прогона,
**And** в `measurements.md` появляется раздел `[E6]` со стендом (Windows, PowerShell 5.1, Node `v22.23.4`,
`yjs 13.6.33`, настоящий SQLite, без сети и устройства), дословной командой, числами и разделом «что этот
замер не доказывает»,
**And** старые разделы не переписаны: `git diff --numstat` по `measurements.md` даёт **0 удалений**,
**And** в выводе нет ни текста заметки, ни payload, ни base64, ни тикета (AD-39).

**AC8 — Гейты и границы.**
**Given** полный прогон,
**When** гоняют гейты,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** фикстуры `sync`/`noteLifecycle`/`workspaceLifecycle` исполняются в общем прогоне,
**And** `contracts/` (включая 1.1.0), `ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts`, `src/protocol/`,
`package.json` — без diff; новых зависимостей нет,
**And** `shared/lib/sync` не импортирует `shared/lib/session` (порты), не импортирует React; `pages` и
`widgets` не импортируют `shared/lib`,
**And** backoff/ping/лимиты/дебаунс/бюджеты остались прежними; второго набора констант нет.

## Файлы/пути

- `src/shared/lib/sync/session.ts` — `createSyncSession(ports)`: фазы, single-flight, флаг дополнительного
  прогона, перезапуск после `InitialSyncRequired`, результат прогона.
- `src/shared/lib/sync/triggers.ts` — `requestSync(reason)`, подписка на `AppState`, событие локального
  коммита, `syncNow()`; никакой сети и таймеров.
- `src/shared/lib/sync/index.ts` — публичный API среза (`createSyncSession`, `requestSync`, типы результата),
  без SQL и без React.
- `src/entities/note/model/useNotesSync.ts` — композиция портов: клиент (`push`/`pull`), база, `getEpoch`,
  `getUserId`, `getSessionState`, outbox, realtime-тикеты, компакция; подписка экрана через
  `useSyncExternalStore`.
- `src/entities/note/model/noteSession.ts` — уведомление о локальном коммите через публичный порт (без
  импорта sync).
- `app/_layout.tsx` — `SyncSessionScope`: монтирование триггеров на уровне приложения (рядом с
  `ProjectionSessionScope`), а не внутри экрана.
- `src/pages/notes-list/ui/NotesListPage.tsx` — явный жест `syncNow` и индикатор прогона (без импорта
  `shared/lib`).
- `src/shared/lib/sync/__tests__/sessionOrder.test.ts` — трасса порядка и счётчики.
- `src/shared/lib/sync/__tests__/triggers.test.ts` — single-flight, один дополнительный прогон, состояния.
- `src/shared/lib/sync/__tests__/sessionCompaction.test.ts` — компакция только по DV, порядок.
- `_bmad-output/implementation-artifacts/measurements.md` — новый раздел `[E6]`.

**Где именно сегодняшнее поведение отсутствует (проверено по коду):**

- `src/shared/lib/sync/index.ts` — публикует только проекцию (`createProjectionRefresher`); сессии нет.
- `src/shared/lib/sync/projection.ts` — отдельный движок выгрузки метаданных по `/workspaces/{id}/notes`,
  не связанный с outbox/push/pull.
- `app/_layout.tsx` — `ProjectionSessionScope` есть; `SyncSessionScope` нет.
- `src/entities/note/model/useOpenNote.ts` — `compactWithDurableStateVector` уже вызывается контентным слоем
  по DV; оркестратор обязан **не** заводить второй путь, а ждать DV и вызывать ту же функцию один раз.
- `src/shared/lib/realtime/engine.ts` — один сокет на пару и коды закрытия уже есть; менять нечего.

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/shared/lib/sync/__tests__/sessionOrder.test.ts
npx vitest run src/shared/lib/sync/__tests__/triggers.test.ts
npx vitest run src/shared/lib/sync/__tests__/sessionCompaction.test.ts
npx vitest run
npm run ci
```

Замер:

```text
npx vitest run src/shared/lib/sync/__tests__/sessionOrder.test.ts --reporter=verbose
```

Порядок и единственность:

```text
Select-String -Path src\shared\lib\sync\session.ts -Pattern 'pull-initial|push|pull|tickets|exchange|compaction'
Select-String -Path src\shared\lib\sync\session.ts -Pattern 'NetInfo|setInterval|setTimeout'
```

Вторая команда не должна находить ни `NetInfo`, ни собственных таймеров сессии.

Не переписаны старые замеры:

```text
git diff --numstat -- _bmad-output/implementation-artifacts/measurements.md
```

Первая колонка — добавленные строки, вторая обязана быть `0`.

Диф границ:

```text
git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
```

## Вне объёма

Новые правила push/pull/барьера/конфликтов — они уже приняты и не переоткрываются. Фоновая синхронизация при
закрытом приложении, NetInfo, push-уведомления. Изменение критерия компакции, снятие DS-строки, вариант B.
Изменение backoff/ping/лимитов/дебаунса/бюджетов. Экранные кнопки создания/удаления (S8). Отчёт эпика и замер
на устройстве. Новые зависимости. Правки `contracts/`, spine, `transport.ts`, `package.json`. Логирование
контента и payload.

## Ссылки на AD

- AD-30 — один оркестратор и фиксированный порядок сессии; не более одного push и одного pull; страница и
  курсор одной транзакцией; `IN_FLIGHT` → `PENDING` на старте; `duplicate` терминален; батч ≤50; триггеры.
- AD-33 — один сокет на пару, тикет на каждый upgrade, коды закрытия; оркестратор не заводит второй сокет.
- AD-34 — компакция только по DV; «отправлено» не основание; DS-строка неприкосновенна.
- AD-5 — durable before ack; подтверждается только доказанное.
- AD-26 — `notes.title` — производная, единственный писатель — контентный слой; компакция её не пишет.
- AD-41 — три состояния, три владельца; экран читает публичный API, а не движок.
- AD-50 — движок живёт в `shared/lib/sync`, экран его не импортирует; композиция — на слое `app`/`entities`.

## Задачи (чеклист)

- [x] `createSyncSession`: фазы и порядок; порты вместо импортов.
- [x] Initial snapshot только без курсора; после push — pull с курсором.
- [x] Single-flight: один push и один pull; ровно один дополнительный прогон по триггеру.
- [x] Перезапуск после `InitialSyncRequired` один раз; повтор — типизированная ошибка прогона.
- [x] Триггеры: жест, `AppState active`, `AUTHENTICATED`, локальный коммит; без NetInfo и своих таймеров.
- [x] Сессия только при `AUTHENTICATED` и `userId`; epoch-гейт; `sync_state` по `user_id`.
- [x] Тикеты для открытых/изменённых открытых; без сокета на весь workspace.
- [x] Компакция: только по DV, один раз, существующей функцией; критерий не меняется.
- [x] `SyncSessionScope` в `app/_layout.tsx`; жест на экране без импорта `shared/lib`.
- [x] Замер `[E6]`: строка, раздел `measurements.md`, 0 удалений в старых разделах.
- [x] Гейты 0; границы без diff. Коммит `feat(E6-S7): …` делает разработчик стори.

## Отчёт по сборке

**Итог: стори закрыта.** Один оркестратор, один порядок, один push и один pull; компакция
вызывается только по DV прогона существующей функцией, критерий AD-34 (поправка Q1) не менялся.

### Что изменено

- `src/shared/lib/sync/session.ts` — `createSyncSession(ports)`: фазы `SYNC_SESSION_PHASES`,
  `[initial snapshot только без курсора] → push (один батч) → pull до hasMore:false → tickets →
  yjs-exchange → compaction`, single-flight с флагом дополнительного прогона, один рестарт после
  `INITIAL_SYNC_REQUIRED` со сбросом курсора, identity/epoch-гейт после каждого шага, счётчики,
  `changedNoteIds`/`prefetchNoteIds`/`rejectedCodes`, `IN_FLIGHT → PENDING` на старте.
- `src/shared/lib/sync/triggers.ts` + `localCommits.ts` — `requestSync`, `syncNow`, подписка
  `AppState → active`, событие локального коммита; ни сети, ни таймеров.
- `src/shared/lib/sync/outbox/enqueue.ts`, `outbox/coalesce.ts`, `conflicts.ts` — уведомление о
  локальном коммите после фактической записи (три двери, одно событие).
- `src/shared/lib/sync/index.ts` — публичный API сессии и триггеров.
- `src/entities/note/model/notesSyncPorts.ts` — композиция портов (push/pull раннеры, тикеты той же
  дверью `createApiTicketProvider` + fence + диагностика, DV-ящик, `compactWithDurableStateVector`,
  снимок store) без React и `react-native`, чтобы его можно было проверить без рендерера.
- `src/entities/note/model/useNotesSync.ts` — хук монтирования, `useNoteSyncStatus`, `syncNow`.
- `src/entities/note/model/noteSession.ts` — порт `recordDurableStateVector` вместо немедленной
  компакции; `onLocalCommit` после успешного `commitLocalUpdate`.
- `src/entities/note/model/useOpenNote.ts`, `src/entities/note/index.ts` — проводка и публичный API.
- `app/_layout.tsx` — `SyncSessionScope` рядом с `ProjectionSessionScope`.
- `src/pages/notes-list/model/screenState.ts` — чистая модель индикатора `formatNotesSyncStatus`;
  `ui/NotesListPage.tsx` — жест `syncNow`, индикатор, `problemCodes`/`revision` для снимка
  конфликтов (долг E6-S6 «экран не подписан на изменения outbox» закрыт настолько, насколько это
  возможно без второго стора).
- Тесты: `sessionSupport.ts`, `sessionOrder.test.ts` (14, включая замер), `triggers.test.ts` (6),
  `sessionCompaction.test.ts` (7), `notesSync.test.ts` (7), дополнения в `noteSession.test.ts` и
  `screenState.test.ts` (6).
- `measurements.md` — раздел `[E6]` (перед § `E4`, 0 удалений), evidence
  `evidence/E6-S7-session-gates.txt`, spec `spec-e6-s7-sync-session-orchestrator.md`.

### Какие старые ожидания переписаны и почему

- `src/entities/note/model/__tests__/noteSession.test.ts`: «durable state vector идёт в компакцию
  после апдейтов» → «durable state vector запоминается после апдейтов для шага компакции сессии».
  Причина: AC6 требует **один** шаг `compaction` в оркестраторе и запрещает второй путь компакции;
  контроллер экрана больше не компактит, он отдаёт DV портом. Порядок «апдейты → DV» сохранён и
  проверяется.
- `src/test/local-edit/localEdit.test.ts`: оснастка передаёт `recordDurableStateVector` вместо
  `compact`. Причина та же; правок ожиданий в самих тестах правки не потребовалось.

### Числа гейтов (2026-11-14, Windows, PowerShell 5.1.26100.9444, Node v22.23.4)

| Команда | Код | Вывод |
| --- | --- | --- |
| `npx tsc --noEmit` | 0 | без вывода |
| `npx oxlint` | 0 | 0 предупреждений, 0 ошибок; 398 файлов, 97 правил |
| `npx steiger ./src` | 0 | `No problems found!` (`steiger.config.ts` не менялся) |
| `npx vitest run` | 0 | `Test Files 151 passed (151)`, `Tests 1693 passed (1693)` |
| `npm run ci` | 0 | 151 / 1693 |
| точечно | 0 | sessionOrder 14, triggers 6, sessionCompaction 7, notesSync 7, noteSession 63, screenState 35 |

Прирост: +4 файла тестов, +40 тестов (было `147 / 1653`). Замер `[E6]`: `snapshotPages=2`,
`pushBatches=1`, `pushedCommands=4`, `pullPages=3`, `duplicateResults=1`, `conflictResults=1`,
`rejectedResults=1`, `tickets=1`, `compactions=1`, медиана прогона `22,64` мс (повторные запуски
`9,62` и `23,83`; геометрия совпала, время — хостовое).

### Отклонения (названы, а не спрятаны)

1. **DV идёт в компакцию через ящик.** `noteSession` запоминает последний DV, компактит шаг сессии —
   иначе «ждать DV» нечем, а второй путь компакции запрещён. Цена: DV, пришедший вне прогона,
   компактится на следующем триггере (foreground/жест/локальный коммит). Пятый триггер не заведён:
   AC3/AD-30 перечисляют четыре. Записано в `deferred-work.md`.
2. **Причина пропуска различает случаи.** `userId === null` → `no-principal`; известный
   пользователь без `AUTHENTICATED` → `not-authenticated`. AC4 сливает условия через `||`; оба
   случая дают `phases: []` и ноль сетевых шагов.
3. **Шаг `tickets` не выдаёт второй тикет живой паре.** Для `connected`/`reconnecting` движок сам
   берёт тикет на следующий upgrade (AD-33); тикет запрашивается только для `offline`, поэтому
   отказ тикета типизирован, а лишний одноразовый тикет возможен лишь там, где запрос всё равно
   падает до сервера.
4. **Появился пятый файл композиции — `notesSyncPorts.ts`.** Хук `useNotesSync.ts` остался
   публичным входом, но порты/store/mailbox вынесены из React-модуля, иначе тест композиции тянул
   бы `react-native` (рендерера в стеке нет).
5. **Счётчик `pushBatches` считает отправленные батчи.** Пустая очередь даёт `0`; «ровно один
   батч» проверяется на прогоне, где отправлять было что.
6. **Уведомление о локальном коммите живёт в `shared/lib/sync`.** `enqueue`/`coalesce`/резолюция и
   контентный слой зовут одно событие; цикл импортов разорван отдельным `localCommits.ts`.
7. **`watermark-changed`/`stale-generation`/`unsupported` из pull завершают прогон типизированной
   ошибкой `SYNC_INCOMPLETE_PULL`,** а не вторым рестартом: AC1 называет рестартом только
   `INITIAL_SYNC_REQUIRED`; следующий триггер начнёт с полного снапшота.

### Открытые вопросы

Нет блокирующих. Названные ограничения (не вопросы): компакция ждёт следующего триггера после DV вне
прогона; `prefetchNoteIds` знает только изменения push (pull отдаёт счётчики, а не id — менять S4
стори не разрешала); после рестарта приложения карта кодов `REJECTED` пуста (наследие S3/S6);
разметка `notes-sync-now` проверяется моделью, а не рендерером — его в стеке нет.

