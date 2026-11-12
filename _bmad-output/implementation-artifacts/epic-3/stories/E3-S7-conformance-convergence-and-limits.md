---
story: E3-S7
epic: 3
title: "Conformance — сходимость двух клиентов AD-44, лимиты до отправки, таблица кодов закрытия, фикстуры realtimeFrames/yjsSchema"
status: ready-for-dev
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

- [ ] `src/test/contract/fixtures.ts` + построчная сверка с `contracts/fixtures.yaml`; пустые TEXT/CHECKLIST
  документы применяются и дают ожидаемые корни.
- [ ] Loopback-транспорт с детерминированным расписанием duplicate/reorder/delay.
- [ ] Convergence-тест на двух `Y.Doc` + двух движках: `title`, `body`, `meta`, state vector, `diffUpdate` пуст.
- [ ] Лимиты: 1 MiB / 900 KiB / 16 KiB до отправки, документ 512 KiB после применения и без записи в БД.
- [ ] Сводная таблица кодов закрытия с наблюдениями (число сокетов, тикетов, финальный статус).
- [ ] Сводный ticket-redaction по всем путям ошибок.
- [ ] Интеграция tail + компакция + карантин на одной базе (AC6).
- [ ] Замеры `[S3.2]` + раздел S3.2 в `measurements.md`.
- [ ] Гейты 0 и grep-AC; отчёт по стори (включая отклонение `tests/` → `src/test/`); коммит `feat(E3-S7): …`.

## Отчёт по сборке

_Заполняется сборщиком._ Обязательно: таблица «код закрытия → наблюдение», числа `[S3.2]`, как доказано
«0 кадров при превышении лимита», результат сверки фикстур, чем подтверждена эквивалентность после
компакции, отклонение по расположению тестов, отклонение по checklist-трассе, открытые вопросы.
