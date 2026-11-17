---
title: 'E10-S2 — Awareness как внутренний сигнал безопасности'
type: 'feature'
created: '2026-11-17'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: 'd0c26f2f74e5cb4c87e1e486b34fec9412ecf213'
context:
  - '_bmad-output/implementation-artifacts/epic-10-collaboration/stories/E10-S2-awareness-internal-safety-signal.md'
  - '_bmad-output/planning-artifacts/epic-10-collaboration/epics.md'
  - '_bmad-output/planning-artifacts/architecture/architecture-notespaces-app-2026-11-11/ARCHITECTURE-SPINE.md'
  - 'contracts/releases/1.1.0/asyncapi.yaml'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Awareness живёт только в движке: `awareness.ts:62` делает `setLocalState(null)`, поэтому клиент
ничего не публикует, а `noteSession.ts` не упоминает awareness ни разу. Два клиента этого приложения физически
не видят друг друга, и «сессия не видит других клиентов» — утверждение ни о чём. Guard варианта A (S3) без
сигнала вырожден.

**Approach:** Публиковать минимальное эфемерное присутствие (пустой маркер, без контента) после успешного
`sync-step-1`; снимок отдавать только по **чужим** клиентам; довести число видимых клиентов до продукта одним
полем `NoteSessionView.checklistPeers` через подписку; уничтожать состояние вместе с сокетом, background и
`epoch`. Ни UI присутствия, ни базы, ни логов.

## Boundaries & Constraints

**Always:** порядок `upgrade → sync-step-1 → connected` не меняется; присутствие публикуется после
`setStatus('connected')` и только если `send(step1)` вернул `true`; состояние — маркер `{}` (ни `noteId`, ни
`userId`, ни текста, ни заголовка, ни токена), размер ≤ `PROTOCOL_LIMITS.maxAwarenessBytes` (второго литерала
нет); снимок исключает собственный `clientID`, «никого» — пустая карта; один awareness и один интервал на
сокет (AD-33); чужой `epoch` не применяется и не публикуется (AD-36); `AWARENESS` не попадает в `onUpdate`,
`yjs_updates` и `notes.title`; ноль записи в SQLite (схема v7, те же 8 таблиц `SESSION_SCOPED_TABLES`), ноль
`console.*` с состоянием, в отчётах только счётчики (AD-39); `durable-before-send`, порядок AD-30 и компакция
AD-34+Q1 не трогаются; `src/protocol/`, `contracts/`, спина, `transport.ts`, `package.json`, `editor-web/`,
`scripts/` — без diff.

**Never:** любой UI присутствия (аватары, курсоры, «кто здесь», `testID` вида `note-presence-*`), новый экран
или маршрут; политика перестановки и объяснение недоступности (S3); отказ входящего дубликата и read-only (S4);
conformance-стражи эпика (S5); сквозной сценарий и `[E10]` (S6); второй awareness, второй интервал, второе
поле «сколько клиентов», второй источник числа; новые зависимости, рендерер, миграции, таблицы, колонки;
правки `src/protocol/` и второго литерала 16 384; логирование состояния.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|---|---|---|---|
| PRESENCE_ON_CONNECT | upgrade + принятый `sync-step-1` | ровно один кадр `AWARENESS` после `connected`, состояние `{}`, payload ≤ `maxAwarenessBytes` | — |
| STEP1_SEND_FAILED | `send(step1)` вернул `false` | `connected` не выставлен, кадра присутствия нет | сокет отброшен, backoff (существующий путь) |
| REOPEN_SAME_PAIR | повторный `openRealtime` при живом сокете | второго awareness-состояния, второго интервала и второго кадра нет | — |
| RECONNECT | новый upgrade после `1000`/сети | новое состояние, ровно один кадр на новый сокет, старый интервал снят | — |
| INBOUND_TOO_LARGE | `AWARENESS` payload = `maxAwarenessBytes + 1` | `MESSAGE_TOO_LARGE` в диагностике (`limitBytes` — из лимита), снимок не изменён, сокет не закрыт | кадр отброшен, `status` остаётся `connected` |
| UNKNOWN_FRAME_TYPE | неизвестный `frameType` | `BAD_FRAME` (AD-38), состояния не касается | кадр отброшен |
| PEER_VISIBLE | применён чужой awareness | снимок = 1 запись (чужой `clientId`), собственный исключён; `checklistPeers` = 1 | — |
| SELF_ONLY | только собственное присутствие | снимок пуст (`size === 0`), `checklistPeers` = 0 | — |
| TEARDOWN | `close`/`background`/`ACCESS_REVOKED`/смена `epoch` | снимок пуст, интервал снят, `checklistPeers` = 0, подписка снята | без `console.*` |

</frozen-after-approval>

## Code Map

- `src/shared/lib/realtime/awareness.ts:56–98` — `createRealtimeAwareness`; `:62` `setLocalState(null)` →
  присутствие-маркер (конструктор `Awareness` уже ставит `{}`); `:72–84` `snapshot()`; `:86–92` `destroy()`.
  Добавить `peerCount()`, `subscribe()`, уведомление после `apply` и на `destroy` (пустой снимок).
- `src/shared/lib/realtime/engine.ts:152–175` — интерфейс `RealtimeHandle` (рядом с `:161` `subscribeStatus` и
  `:165` `getAwareness`); `:187–252` `RealtimeHandleImpl`; `:557–610` `handleSocketOpen` (место публикации);
  `:633–639` маршрутизация `AWARENESS` (не менять); `:924–936` `discardSocket`, `:771–780` `handleSocketClose`,
  `:904–913` `dropStaleHandle` — существующие точки уничтожения. Импорт `encodeAwareness` из
  `../../../protocol/awareness` и `encodeClientFrame` из `../../../protocol/frames`.
- `src/shared/lib/realtime/index.ts:64` — публичные типы awareness (добавить тип подписки рядом).
- `src/entities/note/model/noteSession.ts:321–416` `NoteSessionView`, `:419–439` `INITIAL_NOTE_SESSION_VIEW`,
  `:805–834` `publish` (сравнение полей), `:933–1051` `openRealtime` (`:1017` `session.handle = handle`,
  `:1021` guard подписки на статус — образец), `:1281–1305` `closeSession`, `:1355–1373` литерал `ActiveSession`.
- `src/entities/note/model/useOpenNote.ts:263` — `realtime: { open: openRealtime, close: closeRealtime }`; правки
  не нужны: подписка живёт в контроллере.
- Тесты: `src/shared/lib/realtime/__tests__/awareness.test.ts` (стенд `remoteUpdate`), `engine.test.ts`
  (стенд `harness.ts`, `FakeSyncServer.receivedAwareness` — `src/test/fakeServer.ts:133–157`),
  `epoch.test.ts:183–203`, `src/entities/note/model/__tests__/noteSession.test.ts:181–255`
  (`createFakeRealtime`). Заглушки handle с `getAwareness: () => new Map()`:
  `noteSession.test.ts:217`, `useChecklistEditor.test.ts:173`, `src/test/epic9/support.ts:321`,
  `src/test/local-edit/localEdit.test.ts:124`, `src/test/__tests__/checklistLimits.test.ts:230`.
- Не трогать: `src/protocol/*`, `contracts/*`, `spine`, `transport.ts`, `package.json`, `editor-web/`,
  `scripts/`, `src/pages/*`, `src/features/*`, `src/shared/lib/storage/*`, `src/shared/lib/session/*`.

## Tasks & Acceptance

**Execution:**
- [x] `src/shared/lib/realtime/awareness.ts` — присутствие вместо `null`, `snapshot()` без своего `clientID`,
      `peerCount()`, `subscribe()`, уведомление на `apply`/`destroy`; `destroy()` снимает интервал ровно один раз.
- [x] `src/shared/lib/realtime/engine.ts` — `publishPresence(handle)` после `connected`; `subscribeAwareness` на
      handle; снимок/подписка переживают пересоздание сокета; одна точка публикации `AWARENESS`.
- [x] `src/entities/note/model/noteSession.ts` — `checklistPeers` в `NoteSessionView`/`INITIAL`, подписка в
      `openRealtime`, отписка и сброс в `closeSession`, сравнение поля в `publish`.
- [x] Тесты: `awareness.test.ts` (+присутствие, снимок без своего клиента, подписка, `peerCount`, destroy),
      `engine.test.ts` (+публикация после step-1, отсутствие при `send(step1) === false`, лимит входящего,
      непопадание в `onUpdate`, два клиента), `noteSession.test.ts` (+`checklistPeers` и сброс).
- [x] Заглушки handle в пяти тестах дополнены `subscribeAwareness` (причина — новый метод интерфейса).
- [x] Стражи «Проверки» стори зелёные; гейты 0; границы без diff; отчёт по сборке и коммит.

**Acceptance Criteria:**
- Given открытый сокет и принятый `sync-step-1`, when upgrade завершён, then порядок `upgrade → sync-step-1 →
  connected` не изменён и после него отправлен ровно один `AWARENESS`-кадр; повторный `openRealtime` кадра не
  добавляет; given `send(step1) === false`, then `connected` не выставлен и присутствия нет.
- Given опубликованное присутствие, when оно декодируется, then состояние — `{}` без единого поля контента, а
  размер ≤ `PROTOCOL_LIMITS.maxAwarenessBytes`; в `src` нет второго литерала лимита.
- Given входящий `AWARENESS` больше лимита, then `MESSAGE_TOO_LARGE` в диагностике, снимок не изменён, сокет
  открыт; неизвестный `frameType` — `BAD_FRAME`; `AWARENESS` не доходит до `onUpdate`.
- Given применён чужой awareness, when сессия читает снимок, then в нём ровно чужие записи, собственный
  `clientID` исключён; «никого» — пустая карта; `checklistPeers` в `NoteSessionView` = числу чужих клиентов,
  обновляется по подписке и сбрасывается в 0 при закрытии; второго поля нет.
- Given два клиента, then каждый видит ровно одного чужого клиента, а не себя.
- Given закрытие сокета, background, `ACCESS_REVOKED`, смена `epoch` или `resetRealtimeForTests()`, then
  awareness уничтожен, интервал снят, снимок пуст, `checklistPeers = 0`, живых интервалов не остаётся.
- Given любое действие, then в SQLite нет ни таблицы, ни колонки, ни строки (`LATEST_SCHEMA_VERSION = 7`,
  восемь таблиц `SESSION_SCOPED_TABLES`), `Select-String` не находит `awareness` в `storage` и `session`, нет
  `console.*` со состоянием.
- Given изменения, then `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` —
  0; `src/protocol/`, `contracts/`, спина, `package.json` — без diff; порядок AD-30 не тронут.

## Implementation Notes

Сделано: публикация присутствия (маркер `{}`, clock 1), снимок только по чужим клиентам, подписка и
`peerCount`, доведение числа до `NoteSessionView.checklistPeers`, сессионная отписка и сброс. Продуктовых
файлов — четыре: `awareness.ts`, `engine.ts`, `index.ts`, `noteSession.ts`; `useOpenNote.ts` не понадобился
(подписка живёт в контроллере, порт `realtime.open` не менялся).

Решения по ходу:

- **clock 1, а не 0.** `new Awareness(doc)` уже ставит `{}` с clock **0**, а `applyAwarenessUpdate` принимает
  update только при `currClock < clock`. То есть публикация «как есть» была бы невидима и серверу, и второму
  клиенту: тест на декодирование чужого состояния падал с `undefined`. Поэтому маркер ставится вторым
  `setLocalState({})` — clock 1. Это же объясняет пробу эпика «6 байт»: payload = `1 + varUint(clientID) + 1
  + 3`; на этом стенде случайный `clientID` занимает 5 байт varUint, поэтому измерено **9–10 байт** при лимите
  16 384. Число байт не утверждается как константа (оно зависит от `clientID`), утверждается «≤ лимита» и
  «состояние — пустой объект».
- **Собственный `clientID` исключается явно** — иначе `getStates()` всегда непуст (конструктор положил `{}`), и
  «в заметке один клиент» стало бы недостижимым вместе с guard'ом S3.
- **Подписка живёт на handle, а не на состоянии сокета.** Состояние пересоздаётся на каждый upgrade, поэтому
  продукт подписывается один раз, а движок перевешивает мост на новое состояние в `handleSocketOpen`;
  `destroy()` состояния уведомляет наблюдателей (снимок уже пуст) — так `checklistPeers` гаснет при закрытии
  сокета, background, `ACCESS_REVOKED` и смене `epoch` без второй подписки и без опроса.
- **Один кадр присутствия на upgrade.** Повторный `openRealtime` той же пары не создаёт ни второго состояния,
  ни второго интервала, ни второго кадра; порядок `upgrade → sync-step-1 → connected` не изменён, публикация
  стоит после `setStatus('connected')` и недостижима при `send(step1) === false`.
- **Входящий лимит не закрывает соединение.** `AWARENESS` больше 16 384 отвергается кодеком до применения;
  движок записывает `MESSAGE_TOO_LARGE` в диагностику и продолжает работу (закрытие `1009` назначено кадру, а
  не эфемерному сигналу). Тест утверждает и типизированный отказ `ProtocolFrameError` с `limitBytes`.
- **Переписанные старые ожидания (два, оба с причиной).** `engine.test.ts`: четыре проверки «в сокет ушёл один
  кадр» переведены на `handshakeFrames` (кадр присутствия не должен попадать в счёт шага рукопожатия; само
  присутствие проверяется отдельным тестом). `src/test/local-edit/boundaries.test.ts` (страж E4-S3): продюсеров
  `encodeClientFrame` стало четыре — добавлен `engine.ts` с названной причиной (присутствие публикуется
  впервые), плюс новый страж «присутствие кодируется ровно в одном месте».
- **Заглушки handle в пяти тестах** дополнены `subscribeAwareness`: причина — новый метод интерфейса
  `RealtimeHandle`, без него TypeScript не принимает заглушку.
- **Страж `console.` в `realtime` не пуст на baseline** (`closeCodeTable.test.ts:87`, диагностическая сводка
  E3-S7). Сужать чужой тест нельзя, поэтому страж исполнен по продовым файлам — пусто.
- **Продление присутствия (исправлено на гейте ревью).** Первая версия публиковала присутствие один раз за
  upgrade, и `y-protocols` снимал чужое состояние через `outdatedTimeout` (30 с): на живом сокете второй
  клиент исчезал, и guard S3 разрешил бы перестановку при живом соседе. Теперь присутствие продлевается
  двумя независимыми источниками, оба без нового таймера: (1) `awareness.ts` подписан на собственные события
  `update` библиотеки (`origin === 'local'`) — это её штатное продление каждые ~15 с, и теперь оно уходит в
  сокет; (2) движок вызывает `renew()` на **существующем** тике `PING` (25 с), то есть окно продления ≤ 25 с
  при `outdatedTimeout` 30 с. Отправка по-прежнему одна: `renew()`/событие только поднимают clock и уведомляют,
  а кадр собирает `publishPresence` — единственная точка `encodeAwareness`. Повторная отправка того же clock
  бесполезна: `applyAwarenessUpdate` принимает только `currClock < clock`, поэтому продление обязано менять
  clock (это и проверяет тест).

## Spec Change Log

## Review Triage Log

Саморевью (субагенты на глубине 0 недоступны): три роли — blind hunter, edge cases, verification gaps —
пройдены по diff и по коду. Каждая находка проверена по файлам и строкам; вердикты и маршруты ниже.

| Находка | Вердикт | Доказательство / что сделано |
|---|---|---|
| Присутствие публикуется один раз за upgrade, а `y-protocols` снимает чужое состояние через `outdatedTimeout = 30 000` мс без обновлений: второй клиент перестаёт видеть первого на живом сокете, и guard S3 разрешил бы перестановку при живом соседе | medium, patch (применено) | Дефект подтверждён: продление локального clock библиотека делает сама (`awareness.js:59–77`), но эти update никуда не уходили. Исправлено двумя источниками без нового таймера: подписка на собственные события `update` (`origin === 'local'`) в `awareness.ts` и `renew()` на существующем тике `PING` (25 000 мс < 30 000 мс). Отправка осталась одна — `publishPresence`; продление обязано поднимать clock, потому что `applyAwarenessUpdate` принимает только `currClock < clock`. Доказано: `engine.test.ts` «renews presence on the existing PING tick…» (после тика 25 с — второй кадр присутствия, у второго клиента clock 1 → 2, а повторная отправка того же кадра clock не меняет) и `awareness.test.ts` «lets the library time an un-renewed peer out, and a renewal brings it back» (возраст метаданных ≥ `outdatedTimeout` снимает состояние на следующем тике библиотеки, продление возвращает). Запись в `deferred-work.md` удалена как закрытая. |
| `publishPresence` игнорирует `false` из `socket.send` | low, отклонено | Присутствие эфемерно по контракту (`awarenessPersisted: false`), статус соединения от него зависеть не должен, а о смерти сокета движок узнает из `close`. Запись отказа в статус добавила бы поле ради сигнала, который `1009`/`1011` всё равно перекрывают. |
| `snapshot()` выделяет карту на каждый вызов, а `peerCount()` зовёт `snapshot()` — то есть на каждый входящий awareness-кадр | low, отклонено | Потолок — единицы клиентов (ADR-33: один сокет на пару, лимит соединений 5); замеров, показывающих цену, нет, а второй счётчик стал бы вторым источником правды (прямо запрещено AC4). |
| `RealtimeAwarenessState.native` отдаёт сырой `Awareness`, и потребитель мог бы изменить состояние в обход единственной точки публикации | false | `Select-String "\.native\b" src` → только `engine.ts:1033` и тесты `awareness.test.ts`; тип `RealtimeAwarenessState` не экспортируется через `index.ts` (экспортированы только `AwarenessClientState`, `AwarenessListener`, `AwarenessSnapshot`). Второго потребителя нет. |
| `closeSession` публиковал `checklistPeers: 0` и после `dispose()`, то есть эмиссия уходила в уже снятый с экрана контроллер | low, patch (применено) | Добавлен guard `if (!disposed)`; тесты `deactivate`/`dispose` в `noteSession.test.ts` зелёные (72 теста). |
| Присутствие требует второго `setLocalState({})`: без него clock 0 не принимается ни сервером, ни вторым клиентом | false (не дефект, а исправление по ходу) | Тест на декодирование чужого состояния падал с `undefined`; по `y-protocols/awareness.js` `applyAwarenessUpdate` принимает только `currClock < clock`. С двумя вызовами состояние `{}` декодируется (тест «publishes an empty presence marker»). |
| `AWARENESS` может попасть в `onUpdate`/`yjs_updates` | false | Маршрутизация одна: `case 'AWARENESS'` → `handle.awareness?.apply`; тесты «applies awareness without touching onUpdate» и новый «rejects an inbound presence frame…» проверяют, что `h.updates` не меняется; `yjs_updates` в тестах стори не открывается вовсе (SQLite не поднимается). |
| Нет теста, где число клиентов приходит от настоящего движка в настоящую сессию (две сессии на настоящей SQLite) | low, defer | Стори держит слои раздельно: кадры проверяет S1/harness, сигнал — движок, порт сессии — `noteSession.test.ts` на фейковом handle. Сквозной двухклиентный прогон — AC E10-S6. Записано в `deferred-work.md` с условием закрытия. |
| `send(step1) === false` покрыт подменой `socket.send`, а не поведением платформы | low, отклонено | `socket.ts:193–211`: `RealtimeSocket.send` возвращает `false` ровно при `disposed`, не-`OPEN` и исключении платформы; подмена воспроизводит последний путь, другого способа получить `false` на открытом сокете нет. |
| В тесте лимита используется `PROTOCOL_LIMITS.maxAwarenessBytes + 2` — не второй ли лимит | false | `+2` — это байт `frameType` и один байт сверх лимита payload, а не второе число лимита: `Select-String "16384\|16_384" src` даёт только `src/protocol/limits.ts:27` и существующие стражи (`limits.test.ts`, `documentLimit.test.ts`). |
| Страж E4-S3 «продюсеров кадров ровно три» переписан | low, patch (применено) | Причина в комментарии теста: присутствие публикуется впервые, продюсер ровно один (`engine.ts`), контентных продюсеров по-прежнему три; добавлен новый страж «присутствие кодируется ровно в одном месте». |
| Переписанные ожидания «один кадр в сокет» в `engine.test.ts` | false (не дефект) | Объявленное переписанное ожидание: счёт через `handshakeFrames` продолжает доказывать «один шаг рукопожатия», а присутствие проверяется отдельным тестом — иначе счёт доказывал бы другое утверждение. |

## Design Notes

Присутствие — маркер, а не «пустое состояние курсо­ров»: `{}` в `state` — единственный байт смысла («я здесь»),
и любое поле в нём было бы контентом, который AD-39 и контракт запрещают. Собственный `clientID` **обязан**
исключаться явно: `new Awareness(doc)` кладёт `{}` в конструкторе (проверено по
`node_modules/y-protocols/awareness.js:81`), поэтому `getStates()` содержит собственную запись при любом
варианте, и без исключения «один клиент» никогда не даёт пустую карту — guard S3 запретил бы перестановку
всегда.

Уведомление на `destroy` — не удобство: `background`, `ACCESS_REVOKED` и смена `epoch` уничтожают состояние из
движка, и без уведомления сессия осталась бы с `checklistPeers = 1` при мёртвом соединении. Поэтому
`destroy()` сначала помечает себя уничтоженным, потом уведомляет: `snapshot()`/`peerCount()` уже возвращают
пусто.

## Verification

**Commands:**
- `npx tsc --noEmit`; `npx oxlint`; `npx steiger ./src`; `npx vitest run`; `npm run ci` — код 0.
- `npx vitest run src/shared/lib/realtime/__tests__/engine.test.ts --reporter=verbose`;
  `npx vitest run src/shared/lib/realtime/__tests__/awareness.test.ts --reporter=verbose`;
  `npx vitest run src/entities/note/model/__tests__/noteSession.test.ts --reporter=verbose`.
- `Get-ChildItem -Recurse src\shared\lib\realtime -Include *.ts | Select-String -Pattern "encodeAwareness|frameType: 'AWARENESS'"`
  — только `engine.ts` (вне `__tests__`).
- `Get-ChildItem -Recurse src -Include *.ts,*.tsx | Select-String -Pattern "16384|16_384"` — только
  `src/protocol/limits.ts` и существующие стражи лимитов.
- `Get-ChildItem -Recurse src\shared\lib\storage … "awareness"`, `… src\shared\lib\session … "awareness"` — пусто.
- `Select-String -Path src\shared\lib\realtime\engine.ts -Pattern "case 'AWARENESS'" -Context 0,4`.
- `git diff --stat -- contracts _bmad-output/planning-artifacts/architecture src/shared/api/transport.ts src/protocol package.json editor-web scripts` — пусто.

**Результат (2026-11-17, Windows, Node v22.23.4, PowerShell 5.1, baseline `d0c26f2f`):** `tsc` 0, `oxlint` 0/0
(584 файла), `steiger ./src` — «No problems found!», `vitest run` 232 файла / 3163 теста (baseline 232 / 3144:
+19 тестов, +0 файлов), `npm run ci` = 0. Точечно: `src/shared/lib/realtime` 13 файлов / 156 тестов,
`src/entities/note/model` 21 файл / 282 теста.

**Числа `[E10-S2]`:** присутствие — 1 кадр на handshake и 1 кадр на продление; payload **9–10 байт** при
лимите 16 384 (формат `1 + varUint(clientID) + 1 + 3`; проба эпика «6 байт» — тот же формат при
`clientID < 128`), состояние `{}` без единого ключа; продление на тике `PING` (25 000 мс < 30 000 мс) — второй
кадр, clock у получателя 1 → 2, а повторная отправка того же кадра clock не меняет; два клиента — у каждого
**1** чужой клиент, у себя **0**; после background/`ACCESS_REVOKED` — **0** и пустой снимок; входящий
`AWARENESS` на байт сверх лимита — `MESSAGE_TOO_LARGE` без закрытия сокета; `awareness` в `storage`/`session` —
0 совпадений; `console.` в продовых файлах `realtime` — 0; литерал `16384` — только
`src/protocol/limits.ts:27` и существующие стражи; `encodeAwareness` — одна точка (`engine.ts`); новых
таймеров нет (`engine.ts` планирует только `reconnect`); `git status --porcelain` по границам — пусто.
