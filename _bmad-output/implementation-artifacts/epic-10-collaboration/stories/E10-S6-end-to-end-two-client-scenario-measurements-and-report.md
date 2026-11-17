---
story: E10-S6
epic: E10
title: "Сквозной двухклиентский сценарий, `[E10]` и отчёт эпика"
status: ready
baseline_commit: 51057b2d7d3a289127385bbdf37b8a1ffdc05b27
depends_on: [E10-S5]
ad: [AD-30, AD-34, AD-39, AD-42, AD-44, AD-50]
requirements: [FR1, FR2, FR3, FR4, FR5, FR7, FR8, FR9, FR10, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, NFR11, AR2, AR3, AR4, AR5, AR7, AR10, AR11]
---

# E10-S6 — Сквозной двухклиентский сценарий, `[E10]` и отчёт эпика

## Цель

Доказать эпик целиком одним прогоном **двух** независимых клиентов на настоящей SQLite, настоящих `Y.Doc` и
фейковом транспорте: два клиента правят один документ чек-листа (дубликат кадра, задержка); перестановка при
втором клиенте недоступна и объяснена; два офлайн-клиента переставляют один пункт → слияние даёт отказ,
документ не «чинится», экран read-only с причиной; после снятия второго клиента перестановка снова работает.
Затем — раздел `[E10]` в `measurements.md` и `epic-10-collaboration-final-report.md`.

Два правила, которые здесь видны и нигде больше не проверяются:

1. **Эпик доказывается исходом, а не набором юнит-тестов.** Один прогон проходит сигнал (S2), политику (S3) и
   отказ (S4) подряд, в одной временной линии, на двух настоящих клиентах; порядок AD-30 в каждой сессии не
   переставляется: `pull` (snapshot — только без курсора) → `push` → `pull` до `hasMore:false` → `tickets` →
   `yjs-exchange` → `compaction`.
2. **Числа берутся из прогона, а не из ожиданий.** В `[E10]` попадают только те числа, которые прогон
   действительно печатает (кадры данных и awareness, дубли, задержки, наблюдаемые клиенты 0/1, отказы по
   кодам, байты документа, строки `yjs_updates`, сессии, медиана времени); отсутствие числа называется, а не
   заменяется оценкой.

## User story

Как владелец продукта, я хочу видеть один воспроизводимый прогон, в котором два участника правят одну
заметку — с дублями и задержками кадров, с недоступной перестановкой при втором клиенте, с честным отказом
при одновременной перестановке — чтобы принимать эпик по числу и трассе, а не по обещаниям.

## Acceptance Criteria

**AC1 — Сценарий проходит целиком, и каждый шаг проверен.**
**Given** два независимых клиента (своя настоящая SQLite, свой `Y.Doc` с разным `clientID`, своя
`createNoteSession`, свой фейковый REST-транспорт) и один документ чек-листа из байтов `yjsSchema`,
**When** прогоняется сценарий,
**Then** по шагам проверяется:
**And** оба клиента открывают заметку и видят друг друга: каждый публикует присутствие, каждый получает
чужое, `checklistPeers === 1` у обоих;
**And** правка одного клиента доезжает до второго через настоящий кадр, доставленный с **дублем** и
**задержкой** (расписание `duplicateEvery` + `delayEvery`), и оба документа сходятся (порядок, `id`, тексты);
**And** при втором клиенте перестановка недоступна: `canMoveUp`/`canMoveDown` ложны у обеих сторон, причина
взята из словаря, прямой вызов порта даёт `{ ok: false, code: 'REORDER_BLOCKED_PEER' }` без строки
`yjs_updates` и без кадра;
**And** оба клиента уходят офлайн (сокет закрыт, awareness пуст), и **оба** переставляют один и тот же пункт:
у каждого `sent === false`, строка `acked = 0`, локальный документ валиден;
**And** после возврата связи каждый получает чужой апдейт, и **обе** стороны отвергают его типизированно
(`CHECKLIST_DUPLICATE_ITEM_ID`): строки не появляется, `Y.encodeStateAsUpdate` документа байт-в-байт прежний,
`notes.title` не пересчитывается, «починки» нет;
**And** экран каждой стороны read-only с причиной (`note-view-checklist-collision`, код в словаре), строки
пунктов видимы, ни одного действия;
**And** второй клиент уходит (сокет закрыт, серверная сторона harness присылает removal-update — как это
делает сервер при отключении), у первого `checklistPeers === 0`, коллизия снята, перестановка снова
выполняется и даёт ровно одну новую строку `yjs_updates`, один кадр и ожидаемый порядок.

**AC2 — Ни одного второго пути и ни одной переставленной ступени.**
**Given** прогон,
**Then** в `outbox` не появилось ни одной строки от действий документа, `POST /sync/push` с командой правки не
отправлялся ни разу (команд для пунктов в `SyncCommand` контракта нет),
**And** порядок AD-30 не изменён: `phases` каждой сессии совпадает с `SYNC_SESSION_PHASES`, ровно один push и
один pull за сессию, страница и курсор — одной транзакцией; awareness-кадры не становятся шагом конвейера,
**And** компакция вызывается только по DV; после удаления/перестановки DS-строка остаётся `acked = 0`;
второго критерия нет,
**And** схема остаётся v7: `LATEST_SCHEMA_VERSION = 7`, миграций и новых таблиц нет,
`SESSION_SCOPED_TABLES` — те же восемь таблиц; `notes.title` пишет только существующий писатель (в прогоне
он инертный — это названо).

**AC3 — Раздел `[E10]` в `measurements.md`.**
**Given** `_bmad-output/implementation-artifacts/measurements.md`,
**Then** добавлен раздел `## E10 — сквозной сценарий совместной правки (<дата>)` со:
стендом (хост, PowerShell 5.1, Node, `yjs`/`y-protocols`, режим «только хост: две настоящие SQLite,
`LoopbackTransport` + фейковый сокет, ни эмулятора, ни сети», фикстура, сценарий, число повторов),
дословной командой запуска,
таблицей чисел (кадров данных и awareness, дублей, задержек, наблюдаемых клиентов 0/1, отказов по кодам,
байтов документа, строк `yjs_updates`, сессий, медианы времени),
**And** ни одного текста пункта, ни состояния awareness, ни payload, ни base64 в разделе нет (AD-39):
печатаются только счётчики, коды, размеры и время,
**And** **Given** старые разделы (§ S1–S3.4, G.1, E3H.*, E4-S1…S5, `E4`, `[Q1]`, `[E6]`, `[E7]`, `[E8]`,
`[E9]`), **Then** они **не переписаны**: `git diff --numstat` по файлу даёт **0 удалений**,
**And** есть подраздел «Что этот раздел не доказывает» с причинами (как минимум: время хостовое, сервер не
участвует, awareness снят harness-ом, устройство не проверялось, порядок при одновременной перестановке не
сливается).

**AC4 — Отчёт эпика.**
**Given** `_bmad-output/implementation-artifacts/epic-10-collaboration-final-report.md`,
**Then** он содержит: список стори со статусом и чем каждая проверена; что доказано и чем (по пунктам, с
путями тестов); числа § `[E10]`; переписанные старые ожидания — все, с причиной (S2: `awareness.ts` и
пять заглушек handle; S3: модель строки и словарь; S4: `incoming.test.ts` и режим экрана; S5:
`yjsSchemaFixtures` на входящем пути),
**And** честный перечень того, что эпик **не** доказывает: awareness-UI и присутствие (отложены спиной),
вариант B (durable delete set, контракт 1.2.0), Q2 (серверная чистка `Y.Doc`, клиентский rebase), слияние
порядка при одновременной перестановке (вариант A отказывает), создание `CHECKLIST`-заметки из UI, долги E4,
Q16-хвост, поиск/вложения/E2EE/web, приёмка на устройстве, Node 22.23.4 против 24.x спины,
**And** открытые вопросы названы отдельным разделом (минимум: расхождение документов после отказа и его
разрешение через Q2/вариант B; stale awareness — «слишком осторожно» или «слишком поздно»; ручной заголовок
чек-листа не редактируется с экрана; переотправка хвоста только для открытой заметки),
**And** отклонения от спины перечислены с причиной, а не спрятаны.

**AC5 — Conformance, границы и evidence.**
**Given** прогон и полный набор тестов,
**Then** фикстуры `yjsSchema` и `realtimeFrames` исполняются; неисполнимое названо с причиной,
**And** `contracts/` (включая 1.1.0, `fixtures.yaml`, `checksums.sha256`, `sync-core.json`),
`ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts`, `src/protocol/`, `package.json`, `editor-web/`,
`scripts/` — без diff; новых зависимостей нет,
**And** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** evidence — `_bmad-output/implementation-artifacts/evidence/E10-gates.txt` (коды гейтов, число файлов и
тестов, строка `[E10]`, без содержимого).

**AC6 — Повторяемость и честность чисел.**
**Given** пять повторов прогона на свежих базах,
**Then** геометрия (число пунктов, строк `yjs_updates`, сессий, страниц, тикетов, компакций, отказов,
таблиц) совпадает во всех повторах, а время и байтовые размеры могут расходиться — и это названо (случайный
`clientID` документа и загрузка хоста),
**And** медиана времени считается по пяти повторам и попадает в `[E10]`; порог по времени не вводится,
**And** ни одно утверждение сценария не закрывается словами «не упало»: шаги, проверенные только фактом
завершения, названы в отчёте отдельно.

## Файлы/пути

- `src/test/epic10/support.ts` — **новый**. Две независимые сборки: у каждой своя настоящая SQLite
  (`openTestDatabase`), свой `Y.Doc` (база — байты `yjsSchema`), своя `createNoteSession` с полным набором
  портов (`readNote`, `readAvailability`, `openDocument`, `receiveUpdate` = `receiveRemoteUpdate`,
  `commitChecklistMutation`, `reorderChecklistItem`, `resendPendingTail`, `realtime`-порт), свой фейковый
  REST-транспорт и своя сессия AD-30 с `recordingDriver`; сеть между клиентами — тот же
  `LoopbackTransport` для `SYNC` и `AWARENESS`-кадров; серверная сторона awareness — harness (пересылка
  присутствия и removal-update при отключении, как это делает сервер).
- `src/test/epic10/endToEnd.test.ts` — **новый**. Сценарий AC1 на 5 повторов и одна строка `[E10] {…}`.
- `src/test/__tests__/epic10Boundaries.test.ts` — **расширяется** при необходимости (страж эпика из S5).
- `_bmad-output/implementation-artifacts/measurements.md` — **правится**: новый раздел `[E10]` (перед
  § `E4`, как § `[Q1]`/`[E6]`/`[E7]`/`[E8]`/`[E9]`; старые разделы не переписываются).
- `_bmad-output/implementation-artifacts/epic-10-collaboration-final-report.md` — **новый**: отчёт эпика.
- `_bmad-output/implementation-artifacts/evidence/E10-gates.txt` — **новый**: коды гейтов, числа, строка
  `[E10]`.

**Где именно сегодняшнее поведение отсутствует (проверено по коду):**

- `src/test/epic7/endToEnd.test.ts`, `src/test/epic8/endToEnd.test.ts`, `src/test/epic9/endToEnd.test.ts` —
  образцы прогона и печати строки `[E7]`/`[E8]`/`[E9]`; все три поднимают **один** клиентский стек
  (`src/test/epic9/support.ts:383–427` — один `Epic9Scenario`). `src/test/epic10/` не существует.
- `_bmad-output/implementation-artifacts/measurements.md:2034` — раздел `[E8]`; `:2136` — `[E9]`; раздела
  `[E10]` нет. Формат чисел берётся из `[E9]` (стенд, дословная команда, таблица, «что не доказывает»).
- `_bmad-output/implementation-artifacts/epic-10-collaboration-final-report.md` — файла нет; образец —
  `epic-9-checklist-final-report.md`.
- `src/test/__tests__/epic9Boundaries.test.ts` — образец стража эпика; `epic10Boundaries` появляется в S5.

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/test/epic10/endToEnd.test.ts --reporter=verbose
npx vitest run src/test/__tests__/epic10Boundaries.test.ts
npx vitest run src/test/contract
npx vitest run
npm run ci
git diff --numstat -- _bmad-output/implementation-artifacts/measurements.md
git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json editor-web scripts
git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json editor-web scripts
```

`git diff --numstat` по `measurements.md` обязан показать **0 удалений** (формат строки: `<добавлено>\t0\t<путь>`);
две последние команды — пустые.

Два клиента, один документ, отказы и снятие (AC1):

```text
npx vitest run src/test/epic10/endToEnd.test.ts --reporter=verbose 2>&1 | Select-String -Pattern "\[E10\]"
Select-String -Path src\test\epic10\endToEnd.test.ts -Pattern "clientA|clientB|REORDER_BLOCKED_PEER|CHECKLIST_DUPLICATE_ITEM_ID|removal"
Get-ChildItem -Recurse src\test\epic10 -Include *.ts | Select-String -Pattern "POST /sync/push|CREATE_NOTE|INSERT INTO yjs_updates|fetch\(|new WebSocket"
```

Вторая — подтверждает, что шаги сценария названы; третья — пустая (нет второго пути, нет сети, нет ручной
записи в `yjs_updates`).

Раздел, отчёт и evidence (AC3–AC5):

```text
Select-String -Path _bmad-output\implementation-artifacts\measurements.md -Pattern "^## E10"
Select-String -Path _bmad-output\implementation-artifacts\measurements.md -Pattern "\[E10\]"
Get-Content _bmad-output\implementation-artifacts\measurements.md -Encoding UTF8 | Select-String -Pattern "^## "
Select-String -Path _bmad-output\implementation-artifacts\epic-10-collaboration-final-report.md -Pattern "^## "
Select-String -Path _bmad-output\implementation-artifacts\evidence\E10-gates.txt -Pattern "\[E10\]"
```

Третья — подтверждает, что старые заголовки разделов на месте (ни один не переименован и не удалён);
остальные — что раздел, отчёт и evidence существуют и содержат строку `[E10]`.

## Вне объёма

Новый продуктовый код: стори ничего не меняет в `src`, кроме тестов и документов. Awareness-UI, вариант B,
Q2, слияние порядка при одновременной перестановке, создание `CHECKLIST`-заметки из UI, приёмка на
устройстве, Node 24.x, любые новые зависимости, правки `contracts/`, спины, `transport.ts`, `src/protocol/`,
`package.json`, `editor-web/`, `scripts/`, миграции.

Долги, которые эта стори **не** закрывает и не прячет: расхождение документов после отказа и его разрешение
(вариант B/Q2); stale awareness; awareness-UI и присутствие; вариант B; Q2; создание `CHECKLIST`-заметки;
долги E4; Q16-хвост; поиск/вложения/E2EE/web; приёмка на устройстве; Node 22.23.4 против 24.x спины;
переотправка хвоста только для открытой заметки.

## Ссылки на AD

- **AD-30** — порядок сессии не переставляется; прогон проверяет это трассой обеих сессий, а не числом.
- **AD-34** — компакция только по DV; DS-строка `acked = 0` после перестановки/удаления.
- **AD-39** — в отчётах и evidence только id, коды, счётчики, размеры и время.
- **AD-42** — обмен идёт настоящим кодеком (`SYNC` и `AWARENESS`), а не «похожими объектами».
- **AD-44** — conformance: фикстуры исполняются, неисполнимое названо.
- **AD-50** — слои: прогон не создаёт второго пути и не обходит публичные API.

## Задачи (чеклист)

- [ ] `src/test/epic10/support.ts`: **две** независимые сборки (SQLite, `Y.Doc`, `noteSession`, REST-транспорт,
  сессия AD-30), общий `LoopbackTransport` для `SYNC` и `AWARENESS`, серверная сторона awareness и
  removal-update при отключении.
- [ ] `endToEnd.test.ts`: сценарий AC1 целиком (встреча → правка с дублем и задержкой → недоступная
  перестановка → офлайн-перестановка обоих → отказ у обеих сторон → read-only → уход клиента → перестановка
  снова работает).
- [ ] Печать строки `[E10] {…}` со счётчиками (без текста пунктов и без состояния awareness).
- [ ] Проверка «ни одной строки `outbox`» и «ни одного `POST /sync/push` с командой правки».
- [ ] Проверка порядка AD-30 и одной транзакции на страницу у каждой сессии.
- [ ] `measurements.md`: раздел `[E10]` в формате `[E9]`; `git diff --numstat` — 0 удалений.
- [ ] `epic-10-collaboration-final-report.md`: стори, доказательства, числа, переписанные ожидания, «что не
  доказывает», открытые вопросы.
- [ ] `evidence/E10-gates.txt`: коды гейтов и число файлов/тестов.
- [ ] Гейты 0; границы без diff. Коммит `feat(E10-S6): …` делает разработчик стори.

## Отчёт по сборке
