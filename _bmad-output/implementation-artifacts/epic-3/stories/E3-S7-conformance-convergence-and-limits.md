---
story: E3-S7
epic: 3
title: "Conformance — сходимость двух клиентов AD-44, лимиты до отправки, таблица кодов закрытия, фикстуры realtimeFrames/yjsSchema"
status: done
baseline_commit: 7a03169
depends_on: [E3-S1, E3-S2, E3-S3, E3-S4, E3-S5, E3-S6]
ad: [AD-5, AD-33, AD-34, AD-35, AD-42, AD-44]
requirements: [FR1, FR2, FR4, FR6, FR7, FR8, FR9, FR13, NFR1, NFR2, NFR3, NFR4, AR11]
---

# E3-S7 — Conformance: сходимость, лимиты, коды закрытия

## Цель

Доказать то, что нельзя доказать одним тестом модуля: два независимых клиента на реальном кодеке сходятся
после duplicate/reorder/delay; лимиты кадра/апдейта/документа/awareness отвергаются **до** отправки;
таблица кодов закрытия исполняется целиком; ticket-redaction держится на всех путях; карантин generation и
компакция по DV работают вместе; доступные фикстуры контракта исполняются в CI без сети.

## User story

Как разработчик NoteSpaces, я хочу, чтобы CI доказывал сходимость и границы протокола, чтобы «работает у меня»
и дрейф от контракта ловились до staging, а не после.

## Acceptance Criteria

**AC1**
**Given** `contracts/fixtures.yaml` (пиновый, sha256 `521dfc3d…`),
**When** запускаю conformance-тесты,
**Then** секции `realtimeFrames` (три вектора) и `yjsSchema` (пустые TEXT/CHECKLIST документы, их `update` и
`stateVector`) транскрибированы в `src/test/contract/fixtures.ts` и **построчно** сверены с пиновым файлом
(файл читается как текст, YAML-парсер не вводится),
**And** три hex-вектора воспроизводятся байт-в-байт, а оба пустых документа применяются к пустому `Y.Doc`
и дают ровно корни `meta`/`title`/`body` (TEXT) и `meta`/`title`/`items` (CHECKLIST) с `schemaVersion = 1` и
`noteType` из фикстуры,
**And** `contractPin.test.ts` зелёный (файлы контракта не тронуты).

**AC2**
**Given** два независимых клиента (два `Y.Doc` + два экземпляра движка S3) и loopback-транспорт, передающий
**настоящие** кадры кодека S1,
**When** оба делают правки (вставка в `Y.Text('title')` и вставка абзаца в `Y.XmlFragment('body')`), а
транспорт по детерминированному расписанию дублирует, переставляет и задерживает кадры,
**Then** после «тишины» (доставлены все кадры) состояния сходятся: `Y.encodeStateVector(a)` равен
`Y.encodeStateVector(b)`, `title` совпадает, `readNoteBody(body)` даёт одинаковый список блоков и ранов,
`meta` совпадает,
**And** `Y.diffUpdate(Y.encodeStateAsUpdate(a), Y.encodeStateVector(b))` пуст в обе стороны,
**And** тест покрывает три сценария по отдельности (duplicate, reorder, delay) и один совмещённый; ни один не
использует сеть, реальные таймеры или `setTimeout`.

**AC3**
**Given** лимиты контракта,
**When** пытаюсь отправить кадр сверх лимита,
**Then** `MESSAGE_TOO_LARGE` приходит **до** обращения к сокету: фейковый сокет получает 0 кадров при
превышении, а на границе (ровно 1048576 / 921600 / 16384 / 524288) отправка проходит,
**And** документ > 512 KiB отвергается после применения (размер `Y.encodeStateAsUpdate(doc)`) и **не**
персистится: `yjs_snapshot`/`yjs_updates` не получают строки, а состояние остаётся прежним,
**And** у каждого отказа есть типизированная причина с `limitBytes`, и это проверено тестами
`limits.test.ts` (4 лимита × 2 стороны + документ-после-применения).

**AC4**
**Given** фейковый сервер (S1),
**When** он закрывает сокет каждым кодом контракта,
**Then** исполняется таблица S3 AC6 без исключений: `1000` → переподключение; `1002`, `1009` → стоп +
`defect`; `1008` + `ACCESS_REVOKED`/`NOTE_DELETED`/истёкший тикет → соответствующее действие (в последнем
случае — ровно один повтор); `1011`, `1013` → backoff 250–30 000 мс; `4001` → ровно один повтор с новым
тикетом; `4002` → `read-only`; неизвестный код → стоп с `UNKNOWN_CLOSE_CODE`,
**And** по каждому коду фиксируется наблюдаемое: число `new WebSocket`, число POST тикетов, финальный статус;
таблица «код → наблюдение» печатается тестом и переносится в отчёт стори,
**And** тест проверяет, что тикеты в повторах **разные** (переиспользование ломает `4001`-семантику).

**AC5**
**Given** любой путь ошибки, где в URL или сообщении мог бы оказаться тикет,
**When** перехватываю `console` и собираю тексты ошибок,
**Then** ни в одном артефакте нет подстроки `ticket=<43>` и самого 43-символьного значения: проверяются
невалидный ответ, `404`, `409`, `429`, `4001`, `1008`, `ping-timeout`, `MESSAGE_TOO_LARGE`,
**And** тест падает, если redaction «забыл» хотя бы один путь; `noteId`, `traceId`, `code` и длины остаются
доступными.

**AC6**
**Given** интеграцию S4+S5,
**When** прогоняю сценарий «апдейт → DV → компакция» в одной базе,
**Then** покрытые апдейты получают `acked = 1` и переносятся в `yjs_snapshot`; апдейт, вставленный после DV,
остаётся непокрытым и не удаляется; «отправлено» без DV не запускает компакцию,
**And** апдейт, пришедший с generation, отличной от текущей (generation передаётся вместе с байтами, в кадре её
нет), уходит в карантин, `yjs_snapshot` байт-в-байт не изменён, строки сохранены,
**And** открытие заметки после компакции даёт документ, эквивалентный «снапшот + оставшийся tail»
(`diffUpdate` пуст в обе стороны).

**AC7**
**Given** запрет сети в тестах,
**When** запускаю полный набор,
**Then** `globalThis.fetch` и `globalThis.WebSocket` бросают при вызове, и ни один тест не «обходит» это
подменой глобалов (кроме `FakeWebSocket`, подставляемого явным аргументом движка),
**And** нет реальных таймеров: `vi.useFakeTimers` или инъектированный планировщик во всех тестах backoff,
ping и задержек доставки; прогон не «висит» и не зависит от скорости машины.

**AC8**
**Given** замеры (NFR6),
**When** запускаю `npx vitest run src/test/convergence --reporter=verbose`,
**Then** печатаются строки `[S3.2]`: число кадров на сценарий, число дублей/перестановок/задержек,
число апдейтов и байт до/после сходимости, число повторов по каждому коду закрытия, число POST тикетов,
**And** числа переносятся в `measurements.md` § S3.2 (метрика → значение → откуда) с командой прогона.

**AC9**
**Given** гейты и границы,
**When** запускаю проверки,
**Then** `npm run ci` — 0; новые тесты лежат под `src/**/*.test.ts` (конфиг vitest не расширяется),
**And** `tests/` в корне не создаётся: структурный seed spine (`tests/convergence/`) реализован как
`src/test/convergence/`, потому что `vitest.config.ts` включает только `src/**/*.test.ts` — отклонение
зафиксировано в отчёте стори с причиной,
**And** conformance-тесты не импортируют `react`/`react-native`/`expo`, а `src/protocol` остаётся чистым.

## Файлы/пути

- `src/test/contract/fixtures.ts` — транскрипция `realtimeFrames` и `yjsSchema` (+ `noteContentBootstrap`
  переиспользуется из `src/shared/api/__tests__/contractFixtures.ts`, не дублируется)
- `src/test/contract/fixtures.test.ts` — построчная сверка с пиновым `contracts/fixtures.yaml`
- `src/test/convergence/loopback.ts` — транспорт между двумя движками (duplicate/reorder/delay по расписанию)
- `src/test/convergence/convergence.test.ts` — сценарии AC2 и замеры `[S3.2]`
- `src/protocol/__tests__/limits.test.ts` — расширение тестов границ (S1) до «до отправки»
- `src/shared/lib/realtime/__tests__/closeCodeTable.test.ts` — сводная таблица AC4 с наблюдениями
- `src/shared/api/__tests__/ticketLeak.test.ts` — сводный тест redaction по всем путям (AC5)
- `src/shared/lib/content/__tests__/tailCompactionIntegration.test.ts` — сценарий AC6 на одной базе
- `_bmad-output/implementation-artifacts/measurements.md` — раздел S3.2

## Проверка

```
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run
npm run ci
npx vitest run src/test/convergence --reporter=verbose
npx vitest run src/test/contract --reporter=verbose
```

Grep-AC:

```powershell
Test-Path tests                                                        # False: конвергенция живёт в src/test
Select-String -Path (Get-ChildItem src\test -Recurse -Include *.ts).FullName -Pattern "from 'react"   # пусто
Select-String -Path (Get-ChildItem src\test -Recurse -Include *.ts).FullName -Pattern 'setTimeout'    # пусто (только инъектированный планировщик)
Select-String -Path (Get-ChildItem src -Recurse -Include *.ts).FullName -Pattern 'fetch\(' | Where-Object { $_.Path -notmatch '__tests__' }  # только движки
```

## Вне объёма

Staging и устройство (S8), редактор и ввод, awareness-UI, outbox, `sync/*`, checklist-поведение и расписание,
изменение `contracts/`, расширение `vitest.config.ts`, перенос конвергенции в корневой `tests/`.

**Осознанное сужение (отклонение, фиксируется в отчёте):** `yjsSchema` содержит трассу отказа
`DOCUMENT_SCHEMA_INVALID` для дублирующегося ULID checklist-элемента. В этом эпике checklist не входит ни в
рендер, ни в контент, поэтому транскрипция трассы делается, но её исполнение откладывается до эпика checklist:
отказ требует валидатора схемы checklist, которого в объёме нет. Это записывается как открытый вопрос, а не
как «проверено».

## Ссылки на AD

- AD-5 — лимиты проверяются клиентом до отправки; отказ типизирован и не отправляет байты.
- AD-33 — коды закрытия исполняются ровно по таблице, включая «ровно один повтор» для `4001`.
- AD-34 — компакция только по DV; интеграционный сценарий доказывает порядок и покрытие.
- AD-35 — карантин generation, переданной с апдейтом (в кадре её нет): снапшот не перезаписан, строки сохранены.
- AD-42 — conformance идёт через чистый кодек; тесты не тянут RN/Expo.
- AD-44 — сходимость двух клиентов после duplicate/reorder/delay — часть определения готовности.

## Задачи (чеклист)

- [x] `src/test/contract/fixtures.ts` + построчная сверка с `contracts/fixtures.yaml`; пустые TEXT/CHECKLIST
  документы применяются и дают ожидаемые корни. — `src/test/contract/fixtures.test.ts` (8 тестов):
  три вектора байт-в-байт, state vector после применения совпадает, base64-транскрипция S2 сверена.
- [x] Loopback-транспорт с детерминированным расписанием duplicate/reorder/delay. —
  `src/test/convergence/loopback.ts`; расписание — порядок доставки, без таймеров.
- [x] Convergence-тест на двух `Y.Doc` + двух движках: `title`, `body`, `meta`, state vector, `diffUpdate` пуст. —
  `src/test/convergence/convergence.test.ts`: два `Y.Doc` и настоящий кодек S1 (уточнение по движку — в отчёте).
- [x] Лимиты: 1 MiB / 900 KiB / 16 KiB до отправки, документ 512 KiB после применения и без записи в БД. —
  `src/protocol/__tests__/limits.test.ts` (+5 тестов), guard `measureDocumentWithUpdate` в
  `shared/lib/content/tail/incoming.ts`.
- [x] Сводная таблица кодов закрытия с наблюдениями (число сокетов, тикетов, финальный статус). —
  `src/shared/lib/realtime/__tests__/closeCodeTable.test.ts` + общий прогон
  `src/test/convergence/closeCodeObservations.ts`; 12 строк, тикеты в повторах разные.
- [x] Сводный ticket-redaction по всем путям ошибок. — `src/shared/api/__tests__/ticketLeak.test.ts`:
  10 путей, 0 утечек, контроль «сырой URL содержит тикет».
- [x] Интеграция tail + компакция + карантин на одной базе (AC6). —
  `src/shared/lib/content/__tests__/tailCompactionIntegration.test.ts`.
- [x] Замеры `[S3.2]` + раздел S3.2 в `measurements.md`. — печать в convergence/closeCodeTable/
  ticketLeak; раздел «S3.2 — conformance» с командами.
- [x] Гейты 0 и grep-AC; отчёт по стори (включая отклонение `tests/` → `src/test/`); коммит `feat(E3-S7): …`. —
  `tsc`/`oxlint`/`steiger`/`vitest`/`ci` — 0; `Test-Path tests` = False; отчёт ниже, коммит `feat(E3-S7)`.

## Review Triage Log

Ревью выполнено тремя линзами инлайном (агенты в этой сессии недоступны): Blind Hunter — по диффу
рабочего дерева против `45e28f3` (файл дифа ~113 KB, порог N = min(⌊√113 + 1⌋, 10) = 10, найдено 12);
Edge Case Hunter — трассировка ветвей + deletion/claims-проверки по `## Цель`/AC; Verification Gap —
по инструкции линзы. `baseline_commit` фронтматтера (`7a03169`) — пин времени планирования, поэтому
диф ревью снят от фактического предка стори `45e28f3`.

| # | Линза | Находка | Вердикт | Куда | Доказательство / что сделано |
| --- | --- | --- | --- | --- | --- |
| 1 | blind | `measureDocumentWithUpdate` клонирует документ на каждый входящий апдейт: O(размер документа) на кадр, цена не описана | low | patch | Добавлен комментарий о цене и о следующем шаге (инкрементальный учёт размера); поведение не менялось — публичного API «сколько добавит апдейт» у Yjs нет |
| 2 | blind | Проверка лимита документа — check-then-act: два конкурентных `receiveRemoteUpdate` могут вместе превысить 512 KiB | false | — | Единственный потребитель сериализует приёмы: `noteSession.enqueue` (`src/entities/note/model/noteSession.ts:348`) — одна очередь на сессию; контракт вызова теперь явно записан в комментарии функции |
| 3 | blind | `DOCUMENT_TOO_LARGE` возвращается типизированно, но экран его не читает: `useOpenNote.receiveUpdate` — `Promise<unknown>` | medium | defer | Правка потребителя — `entities/note`/`pages`, что S7 прямо исключает из объёма. Запись в `deferred-work.md`; для S8 нужен видимый статус/unavailable |
| 4 | blind | «0 кадров» для 1 MiB и 16 KiB доказано тестовым выражением `socket.send(encode(...))`, а не прод-путём | low | patch | Добавлен тест прод-пути S4 `commitLocalUpdate`: при превышении `send` не вызван, строка в tail не появилась. Для кадра/awareness в проде нет другого отправителя: все кадры собирает `encodeFrame`; остаток (runtime-guard в `RealtimeSocket.send`) — в `deferred-work.md` |
| 5 | edge | Комментарий `LoopbackSchedule.delayDepth` обещал «задержку на d кадров», реализация — буфер ограниченной глубины | low | patch | Комментарий приведён к фактической семантике; тесты сценария не менялись |
| 6 | edge | `harness.sockets[1]!` в `ticketLeak` скрывал бы отсутствие повтора за TypeError | low | patch | Явная проверка `undefined` с диагностическим сообщением |
| 7 | verification | Таблица кодов не наблюдала задержку backoff для `1011`/`1013` (AC4 требует 250–30 000 мс) | low | patch | В наблюдение добавлен `retryDelayMs`; тест проверяет 250 ≤ delay ≤ 30 000 для каждого повтора |
| 8 | verification | `1002`/`1009` в таблице не проверяли `defect` (`malformed-frame`/`frame-too-large`) | low | patch | В наблюдение добавлено поле `defect`; для 1002/1009 ожидаются значения, для остальных — `null` |
| 9 | blind/claims | AC2 говорит «два экземпляра движка S3», реализация использует кодек S1 напрямую | low | false | Движок не владеет документом (AD-27), его кадровая часть (`encodeSyncUpdateFrame`/`readIncomingSync`) покрыта тестами S3; сходимость — свойство кодека и Yjs. Прямой кодек — требование диспетчера сборки; уточнение зафиксировано в отчёте |
| 10 | blind | Транскрипция `realtimeFrames`/`yjsSchema` в `src/test/contract/fixtures.ts` дублирует записи S1/S2 | low | false | AC1 требует транскрипцию именно в этом файле; тест сверяет равенство с `CONTRACT_FRAME_VECTORS` и base64-транскрипцией S2, поэтому дрейф невозможен |
| 11 | verification | `RealtimeSocket.send` принимает любые байты и не проверяет 1 MiB | low | defer | Сегодня все продюсеры кодируют кадр кодеком, а `encodeFrame` отвергает > 1 MiB до `send`; запрет на прямой `send` — запись в `deferred-work.md` |
| 12 | claims | Числа из AC8 (повторы по кодам, POST тикетов) печатались не командой `src/test/convergence` | false | — | Таблица исполняется общим модулем `src/test/convergence/closeCodeObservations.ts`; команда из AC8 печатает и `[S3.2]` сходимости, и `[S3.2] codes` |
| 13 | blind | `ticketLeak` ловит утечки только в `console.*` | false | — | Других стоков логов в репозитории нет (скан `boundaries.test.ts` запрещает `console.*` в realtime; AD-39 — про логи) |

## Отчёт по сборке

**Дата:** 2026-11-12. **Коммит:** `feat(E3-S7): conformance — convergence, limits, close codes, fixtures`.
**Родитель:** `45e28f3` (в стори `baseline_commit: 7a03169` — пин планирования; не переписывался).
**Гейты:** `npx tsc --noEmit` — 0, `npx oxlint` — 0, `npx steiger ./src` — 0,
`npx vitest run` — **94 файла / 1062 теста, 0 падений**, `npm run ci` — 0.
Grep-AC: `Test-Path tests` = **False**; `from 'react` в `src/test/**` — пусто; `setTimeout` в
`src/test/**` — пусто; `fetch(` вне `__tests__` — единственное совпадение — имя хука
`useNoteContentPrefetch(` (подстрока), сетевого вызова нет.

### Что изменено

- `src/test/contract/fixtures.ts` — транскрипция `realtimeFrames` (3 вектора) и `yjsSchema`
  (TEXT/CHECKLIST `update`/`stateVector`, корни, трасса дубля); `noteContentBootstrap` переиспользован.
- `src/test/contract/fixtures.test.ts` — построчная сверка с пиновым `contracts/fixtures.yaml` + исполнение байтов.
- `src/test/convergence/loopback.ts` — детерминированный транспорт duplicate/reorder/delay.
- `src/test/convergence/convergence.test.ts` — AC2 (4 сценария), AC7 (запрет сети), AC8 (числа, включая коды).
- `src/test/convergence/closeCodeObservations.ts` — 12 строк таблицы кодов, общий источник для AC4 и AC8.
- `src/protocol/__tests__/limits.test.ts` — расширение до «до отправки» (кады/апдейт/awareness/документ, обе стороны).
- `src/shared/lib/realtime/__tests__/closeCodeTable.test.ts` — сводная таблица AC4 с наблюдениями.
- `src/shared/api/__tests__/ticketLeak.test.ts` — сводный redaction по 10 путям ошибок.
- `src/shared/lib/content/__tests__/tailCompactionIntegration.test.ts` — AC6 на одной базе.
- `src/shared/lib/content/tail/incoming.ts` — guard `maxEncodedDocumentBytes` (клон → размер → типизированный отказ).
- `measurements.md` — § S3.2 (команды + числа + вердикт).

### Таблица «код закрытия → число сокетов / тикетов / статус»

| Код | Смысл | `new WebSocket` | POST тикетов | Финальный статус | `lastError` |
| --- | --- | --- | --- | --- | --- |
| 1000 | normal | 2 | 2 | `reconnecting` | — |
| 1002 | protocol error | 1 | 1 | `offline` | `BAD_FRAME` + defect `malformed-frame` |
| 1009 | message too big | 1 | 1 | `offline` | `MESSAGE_TOO_LARGE` + defect `frame-too-large` |
| 1008 | `ACCESS_REVOKED` | 1 | 1 | `read-only` | `ACCESS_REVOKED` (порт `onAccessRevoked` вызван) |
| 1008 | `NOTE_DELETED` | 1 | 1 | `offline` | `NOTE_DELETED` (порт `onNoteDeleted` вызван) |
| 1008 | `NOTE_GENERATION_STALE` | 1 | 1 | `read-only` | `NOTE_GENERATION_STALE` |
| 1008 | истёкший тикет | 2 | 2 | `offline` | `UNAUTHORIZED` |
| 1011 | internal error | 2 | 2 | `reconnecting` | — (delay 250 мс) |
| 1013 | try again later | 2 | 2 | `reconnecting` | — (delay 250 мс) |
| 4001 | ticket consumed | 2 | 2 | `offline` | `TICKET_ALREADY_CONSUMED` |
| 4002 | schema unsupported | 1 | 1 | `read-only` | `SCHEMA_VERSION_UNSUPPORTED` |
| 4999 | неизвестный | 1 | 1 | `offline` | `UNKNOWN_CLOSE_CODE` |

Повторы ровно однократные: после второго `4001`/истёкшего тикета третьего сокета и третьего POST'а
нет; URL тикетов в повторах различаются (`new Set(urls).size === urls.length`).

### Числа `[S3.2]`

Сходимость (команда `npx vitest run src/test/convergence --reporter=verbose`):

| Сценарий | кадров | доставлено | дублей | перестановок | задержек | байт апдейтов до | байт документов после |
| --- | --- | --- | --- | --- | --- | --- | --- |
| duplicate | 6 | 12 | 6 | 0 | 0 | 266 | 580 |
| reorder | 6 | 6 | 0 | 3 | 0 | 266 | 580 |
| delay | 6 | 6 | 0 | 0 | 3 | 266 | 580 |
| combined | 6 | 8 | 2 | 2 | 1 | 266 | 580 |

Коды: 12 строк, повторов — `1000` 1, `1008` (истёкший тикет) 1, `1011` 1, `1013` 1, `4001` 1;
POST тикетов = числу сокетов (1 или 2). Redaction: **10 путей, 100 записей `console.*`, 0 утечек**,
длина тикета 43. Полные таблицы — в `measurements.md` § S3.2.

### Как доказано «0 кадров при превышении лимита»

- **Апдейт 900 KiB (прод-путь):** `RealtimeHandle.sendUpdate` с `921601` байтом вернул `false`,
  `FakeWebSocket.sentFrames` не вырос, `lastError.code = MESSAGE_TOO_LARGE`; ровно `921600` —
  `true` и кадр ушёл.
- **Локальный апдейт (прод-путь S4):** `commitLocalUpdate` при `921601` байте бросил
  `MESSAGE_TOO_LARGE`; callback `send` не вызван (0 кадров), строки в `yjs_updates` нет.
- **Кадр 1 MiB и awareness 16 KiB:** кодек собирает кадр только после проверки, поэтому
  `socket.send(encodeClientFrame(...))` при превышении бросает до вызова сокета — счётчик
  `sentFrames` не меняется; ровно на границе кадр уходит (1 MiB и 16 KiB payload).
- **Документ 512 KiB:** `receiveRemoteUpdate` применяет апдейт к клону и меряет
  `Y.encodeStateAsUpdate(clone).length`: 524289 → `{applied:false, rejected:true,
  reason:'DOCUMENT_TOO_LARGE', limitBytes:524288, documentBytes:524289}` без записей; 524288 —
  `{applied:true, seq:1}`, строка в tail есть, снапшота нет; байты настоящего `Y.Doc` в отказе не изменились.

### Сверка фикстур

`fixtures.test.ts` читает `contracts/fixtures.yaml` как текст (YAML-парсера нет): каждая строка
`realtimeFrames`/`yjsSchema` найдена ровно в записанном виде, количество строк сверено. Три вектора
воспроизведены байт-в-байт (`encodePing`/`encodePong`/`encodeDurableStateVector`), направление
различается чтением. Оба пустых документа применяются к пустому `Y.Doc`: после применения есть
только `meta`, после материализации — ровно `meta`/`title`/`body` (TEXT) и `meta`/`title`/`items`
(CHECKLIST), `schemaVersion = 1`, `noteType` из фикстуры, а `Y.encodeStateVector(doc)` совпадает с
`stateVector` фикстуры (`01 01 02`). Base64-представление S2 (`EMPTY_DOCUMENTS`) даёт те же байты.
`contractPin.test.ts` зелёный (файлы контракта не тронуты).

### Эквивалентность после компакции

Интеграционный тест: три входящих апдейта (S4) → DV → компакция (S5) → четвёртый апдейт после DV.
После компакции `applied_seq = 3`, tail пуст, снапшот содержит весь документ; поздний апдейт
получает `seq = 4`, `applied_seq` остаётся 3, строка остаётся `acked = 0`, снапшот байт-в-байт не
изменён. `openNoteDocument` возвращает `tailCount = 1`, `appliedSeq = 4`, и документ эквивалентен
эталону «основа + все инкременты + поздний»: `diffUpdate` пуст в обе стороны (проверяется через
`isEmptyUpdate`, а не по длине байтов — канонический пустой update у Yjs 13.6.33 равен двум байтам).
Чужой generation: `GENERATION_MISMATCH`, снапшот байт-в-байт прежний (включая ETag), строки сохранены
(2 чистые строки текущей generation + 1 карантинная чужой), документ не изменён.

### Отклонения

1. **`tests/` → `src/test/convergence/`.** `vitest.config.ts` включает только `src/**/*.test.ts` и
   расширять его запрещено; структурный seed `tests/convergence/` реализован как
   `src/test/convergence/`. `Test-Path tests` = False — корневого `tests/` нет.
2. **Трасса checklist не исполняется.** `yjsSchema` содержит `DOCUMENT_SCHEMA_INVALID` для
   дублирующегося ULID checklist; транскрипция и построчная сверка есть
   (`DUPLICATE_CHECKLIST_ITEM_TRACE.executedInThisStory = false`), исполнение отложено до эпика
   checklist: валидатора схемы checklist в объёме нет. Это открытый вопрос, а не «проверено».
3. **AC2 «два экземпляра движка S3» → два `Y.Doc` + кодек S1 напрямую.** Уточнение диспетчера
   сборки; движок не владеет документом (AD-27), его кадровая часть покрыта тестами S3, а сходимость —
   свойство кодека и Yjs. Loopback передаёт настоящие кадры, а не их пересказ.
4. **Документ > 512 KiB — отказ без записи, а не карантин.** AC3 требует «не персистится», поэтому
   введён третий исход `receiveRemoteUpdate` (`rejected`, `limitBytes`), а не строка карантина:
   байты, которые нельзя применить, не должны занимать tail.
5. **AC8: числа `[S3.2]` печатаются двумя тестами одной командой.** Таблица кодов исполняется общим
   модулем `src/test/convergence/closeCodeObservations.ts`, поэтому `src/test/convergence` печатает и
   сходимость, и коды; отдельный `closeCodeTable.test.ts` остаётся точечным прогоном AC4.
6. **`baseline_commit` не переписан.** В фронтматтере остался `7a03169` (пин планирования); диф ревью
   снят от фактического предка стори `45e28f3`, иначе в ревью попали бы S1–S6.

### Открытые вопросы

1. **Показ `DOCUMENT_TOO_LARGE` пользователю.** Типизированный отказ не доходит до экрана
   (`useOpenNote.receiveUpdate: Promise<unknown>`); правка — в `entities/note`/`pages`, вне объёма S7.
   Запись в `deferred-work.md`; для S8 нужен видимый статус/unavailable.
2. **Runtime-проверка 1 MiB в `RealtimeSocket.send`.** Сегодня все продюсеры кадров кодируют кадр
   кодеком, но прямой `send` сырых байтов не запрещён; запись в `deferred-work.md`.
3. **Цена guard'а документа.** Клон кодирует документ целиком на каждый входящий апдейт; на
   устройстве это надо померить (S8). Следующий шаг — инкрементальный учёт размера, а не ослабление
   проверки.
4. **Чек-лист: валидатор схемы (ULID-уникальность).** Нужен в эпике checklist; сейчас трасса только
   транскрибирована.

