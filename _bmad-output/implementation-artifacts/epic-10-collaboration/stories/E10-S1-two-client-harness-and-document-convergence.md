---
story: E10-S1
epic: E10
title: "Двухклиентный harness и сходимость документа чек-листа"
status: ready
baseline_commit: 51057b2d7d3a289127385bbdf37b8a1ffdc05b27
depends_on: []
ad: [AD-4, AD-27, AD-34, AD-43, AD-44]
requirements: [FR1, FR5, FR7, FR9, FR10, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, NFR11, AR1, AR2, AR7, AR10, AR11, AR12]
---

# E10-S1 — Двухклиентный harness и сходимость документа чек-листа

## Цель

Расширить существующий двухклиентный harness (`src/test/convergence/loopback.ts` + `convergence.test.ts`)
с `TEXT`-документа на **документ чек-листа** и доказать то, что AD-44 требует буквально: «Convergence-тест
поднимает два клиента и требует сходимости после duplicate, reorder и delay апдейтов». Сегодня это
доказано только для `TEXT` (`convergence.test.ts:58–72` — база `meta` + `title` + `body`), а чек-лист
отличается тем, что правка — не только текст, но и **порядок**: перестановка удаляет и вставляет структуры
(`write.ts:380–437`), и именно там живёт дубликат `id`.

Три правила, которые здесь впервые становятся наблюдаемым фактом:

1. **Документ чек-листа сходится на двух клиентах.** Два настоящих `Y.Doc` с разными `clientID`, один
   документ из байтов контрактной фикстуры, настоящий кодек, детерминированный транспорт. После
   duplicate/reorder/delay: одинаковый state vector, одинаковый порядок пунктов, одинаковые `id`/`text`/
   `checked`, ни одна правка не потеряна.
2. **Одновременная перестановка даёт дубликат `id`, а не «первый победил».** Оба клиента переставляют один
   пункт (удаление + вставка с тем же `id`), затем обмениваются апдейтами. Проба эпика: в каждом документе
   **2** живых пункта с одним `id`, число пунктов 2, state vector совпадает, документ 223 байта,
   `readChecklistItems` даёт `CHECKLIST_DUPLICATE_ITEM_ID`. Это не гипотеза из комментария — это результат
   формата перестановки.
3. **Чтение не «чинит» документ (AD-43).** Отказ на дубликате `id` не меняет байты: `encodeStateAsUpdate` до
   и после чтения совпадают побайтово.

## User story

Как участник совместной работы, я хочу, чтобы мои правки и правки второго участника не терялись при
дублях, перестановках и задержках кадров и чтобы одновременная перестановка одного пункта давала понятный
отказ, а не молчаливое «мой порядок победил», — чтобы доверять документу, который мы оба видим.

## Acceptance Criteria

**AC1 — Два настоящих клиента сходятся на документе чек-листа.**
**Given** документ чек-листа из байтов контрактной фикстуры `yjsSchema` (пустой CHECKLIST; базовые байты —
релизный артефакт с `clientID = 1`, что AD-43 разрешает только фикстурам) и два клиента с разными `clientID`,
каждый не 1,
**When** каждый клиент добавляет по пункту и меняет текст одного пункта и оба кадра доставлены,
**Then** `Y.encodeStateVector` клиентов совпадает побайтово, порядок пунктов одинаков, набор `id` одинаков,
значения `text` и `checked` каждого пункта равны, и ни одна из четырёх правок не потеряна,
**And** **Given** до доставки, **Then** состояния клиентов различаются (сценарий не «два одинаковых
документа»): порядок или тексты расходятся, и это утверждается явно.

**AC2 — Duplicate / reorder / delay и их комбинация.**
**Given** расписание доставки `duplicateEvery: 1`, `reorderEvery: 1`, `delayEvery: 2, delayDepth: 2` и
комбинация `{duplicateEvery: 3, reorderEvery: 2, delayEvery: 4, delayDepth: 1}`,
**When** кадры доставляются существующим `LoopbackTransport.deliverAll`,
**Then** во всех четырёх сценариях клиенты сходятся (AC1) и `LoopbackStats` подтверждает, что дубли,
перестановки и задержки действительно произошли (`duplicates > 0`, `reorders > 0`, `delays > 0` в своих
сценариях; в сценарии дублей `delivered === framesSent * 2`),
**And** ни одна операция расписания не меняет байты кадра: доставляется ровно то, что произвёл кодек.

**AC3 — Одновременная перестановка одного пункта даёт дубликат `id`, видимый обеими сторонами.**
**Given** один пункт в документе и два клиента,
**When** оба переставляют его (`delete` + `insert` нового `Y.Map` с тем же `id`, тем же текстом и тем же
`checked`) до обмена,
**Then** после обмена **оба** документа содержат два живых пункта с одним `id` (проба: 2 и 2), число
пунктов — 2, state vector клиентов совпадает,
**And** `readChecklistItems` на обоих документах отвечает типизированным `CHECKLIST_DUPLICATE_ITEM_ID`
(эквивалент контрактного `DOCUMENT_SCHEMA_INVALID`, фикстура `duplicate checklist item id`, `atomic: true`),
**And** ни «первый победил», ни «второй победил» не наблюдается: документы сходятся в **невалидное**
состояние, и это утверждается, а не обходится.

**AC4 — Чтение не меняет документ.**
**Given** документ с дубликатом `id`,
**When** он читается (`readChecklistItems` / `readChecklistItemsWithChecked`),
**Then** отказ типизирован, а `Y.encodeStateAsUpdate` до и после чтения совпадают побайтово (AD-43),
**And** **Given** документ без дубликата, **Then** чтение не создаёт корень `items` на документе, где его
нет (`doc.share.has('items') === false` до и после) — поведение E9-S1 не меняется.

**AC5 — Транспорт и среда: без сети, без таймеров, без новых зависимостей.**
**Given** прогон,
**Then** ни одного обращения к `fetch`/`WebSocket` нет (`src/test/setup.ts` бросает глобалы), в harness нет
`setTimeout`/`setInterval`/`Date.now`-зависимостей: расписание — порядок доставки, а не время,
**And** `src/test/convergence/convergence.test.ts` (TEXT) остаётся без diff и зелёным; существующий
`loopback.ts` не переписывается (расширяется только если не хватит расписания, и тогда причина названа в
отчёте стори),
**And** новых зависимостей нет: `package.json` и lock-файл — без diff; `src/protocol/`, `contracts/`,
спина — без diff.

**AC6 — Гейты и границы.**
**Given** изменения стори,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** тесты стори не пишут в SQLite и не поднимают сессию: это уровень документа и кадров; схема v7 и
`SESSION_SCOPED_TABLES` не тронуты,
**And** в логах и evidence — только идентификаторы, коды, счётчики и размеры: ни текста пунктов, ни байтов
апдейта в base64 (AD-39).

## Файлы/пути

- `src/test/convergence/checklistClient.ts` — **новый**. Клиент harness: настоящий `Y.Doc` с явным
  `clientID`, база из байтов `yjsSchema`, правки через **писатели контентного слоя** (`insertItem`,
  `setItemText`, `setItemChecked`, `removeItemById`, `moveItem` в собственной транзакции), кодирование
  `Y.encodeStateAsUpdate(doc, vector)` → `encodeSyncUpdate` → `encodeClientFrame`, приём кадра через
  `decodeFrame` → `readIncomingUpdate` → `decodeSyncMessage`, счётчики `updatesSent/Received`,
  `bytesSent/Received`, `destroy()`.
- `src/test/convergence/checklistConvergence.test.ts` — **новый**. Сценарии AC1–AC4 и печать чисел
  (сценарий, кадры, дубли, перестановки, задержки, байты, число пунктов) без текста пунктов.
- `src/test/convergence/loopback.ts` — **не переписывается**. Используется `LoopbackTransport` и типы
  `LoopbackSchedule`/`LoopbackStats` как есть; при нехватке расписания допускается аддитивное расширение с
  причиной в отчёте стори.
- `src/test/convergence/convergence.test.ts` — **не меняется** (TEXT-сценарии остаются доказательством
  E3-S7).
- `src/test/contract/fixtures.ts` — **только чтение**: `YJS_SCHEMA_DOCUMENTS` (байты пустого CHECKLIST),
  `hexToBytes`, `DUPLICATE_CHECKLIST_ITEM_TRACE`.

**Где именно сегодняшнее поведение отсутствует (проверено по коду):**

- `src/test/convergence/convergence.test.ts:58–72` — `createBase()` собирает `TEXT`-документ
  (`meta.schemaVersion`, `meta.noteType = 'TEXT'`, `title`, `body`); корня `items` в harness нет.
- `src/test/convergence/convergence.test.ts:75–143` — `LoopbackClient.edit()` правит `title` и `body`
  (`getText`/`getXmlFragment`); писателей чек-листа (`insertItem`/`moveItem`) в harness нет.
- `src/test/convergence/convergence.test.ts:183–247` — `runScenario` проверяет `title` и `readNoteBody`;
  проверки `readChecklistItems`, порядка `items` и дубликата `id` нет.
- `src/test/convergence/loopback.ts:142–180` — транспорт готов (duplicate/reorder/delay/комбинация);
  второй транспорт и второй кодек не нужны.
- `src/shared/lib/content/checklist/write.ts:362–366` — риск дубликата `id` описан комментарием; теста,
  который его наблюдает на двух клиентах, нет ни одного.
- `src/shared/lib/content/checklist/read.ts:130–135` — отказ на дубликат существует; проверки «документ не
  изменился» на двухклиентном пути нет.

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/test/convergence
npx vitest run src/test/contract
npx vitest run
npm run ci
```

Сценарии и их числа (AC1–AC3):

```text
npx vitest run src/test/convergence/checklistConvergence.test.ts --reporter=verbose
npx vitest run src/test/convergence/checklistConvergence.test.ts --reporter=verbose 2>&1 | Select-String -Pattern "\[E10-S1\]"
```

Вторая команда обязана напечатать строку `[E10-S1] {…}` со счётчиками и **не** печатать текст пунктов
(AD-39).

Отсутствие сети, таймеров и второго кодека (AC5):

```text
Get-ChildItem src\test\convergence -Include *.ts -Recurse | Select-String -Pattern "fetch\(|WebSocket|setTimeout|setInterval"
Select-String -Path src\test\convergence\checklistClient.ts,src\test\convergence\checklistConvergence.test.ts -Pattern "encodeSyncUpdate|readIncomingUpdate|decodeSyncMessage"
```

Первая команда обязана быть пустой; вторая — найти только существующий кодек (своего кодирования кадров в
harness не появляется).

Неизменность TEXT-доказательства и границ (AC5, AC6):

```text
git diff --stat -- src/test/convergence/convergence.test.ts src/test/convergence/loopback.ts
git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json editor-web scripts
git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json editor-web scripts
```

Первая команда обязана быть пустой либо содержать только аддитивное изменение `loopback.ts`, названное в
отчёте; две последние — пустыми.

## Вне объёма

Awareness и его публикация (S2), политика перестановки и её объяснение (S3), отказ входящего дубликата на
продуктовом пути и read-only (S4), conformance-стражи эпика (S5), сквозной сценарий двух сессий и `[E10]`
(S6). Новые зависимости, рендерер, правки `src/protocol/`, `contracts/`, спины, `transport.ts`,
`package.json`, `editor-web/`, `scripts/`, миграции и новые таблицы. Второй транспорт, второй кодек, сеть,
таймеры.

Долги, которые эта стори **не** закрывает и не прячет: awareness-UI и присутствие (отложены спиной), вариант
B (durable delete set, контракт 1.2.0), Q2 (серверная чистка `Y.Doc`, клиентский rebase), слияние порядка
при одновременной перестановке, создание `CHECKLIST`-заметки из UI, долги E4, Q16-хвост,
поиск/вложения/E2EE/web, приёмка на устройстве, Node 22.23.4 против 24.x спины.

## Ссылки на AD

- **AD-4** — схема контента v1: `items` — `Y.Array` из `Y.Map` с `id`/`text`(Y.Text)/`checked`; порядок — это
  порядок `Y.Array`.
- **AD-27** — владелец контента — нативный `Y.Doc`; harness работает с настоящими документами, а не с
  «тестовыми апдейтами».
- **AD-34** — компакция в этом пути не участвует: кадры — правка, не подтверждение.
- **AD-43** — схема на границе и «документ не чинится»: чтение и слияние не переписывают байты.
- **AD-44** — conformance: два клиента, duplicate/reorder/delay — часть определения готовности, а не
  пожелание.

## Задачи (чеклист)

- [ ] `checklistClient.ts`: `Y.Doc` с явным `clientID`, база из `YJS_SCHEMA_DOCUMENTS` (CHECKLIST), правки
      писателями контентного слоя, кодирование `sync-v1`-кадра, приём и применение кадра, счётчики.
- [ ] `checklistConvergence.test.ts`: AC1 (base convergence), AC2 (duplicate/reorder/delay/комбинация),
      AC3 (одновременная перестановка → дубликат `id` на обеих сторонах), AC4 (чтение не меняет байты).
- [ ] Печать строки `[E10-S1] {…}` со счётчиками; ни текста пунктов, ни base64.
- [ ] Проверка, что до доставки документы различаются (сценарий не вакуумный).
- [ ] `convergence.test.ts` и `loopback.ts` не переписаны (расширение — только аддитивное и названное).
- [ ] Стражи «Проверки» зелёные: нет сети/таймеров, свой кодек не появился.
- [ ] Гейты 0; границы без diff; без контента в логах. Коммит `feat(E10-S1): …` делает разработчик стори.

## Отчёт по сборке
