---
story: E5-S1
epic: E5
title: "Структурная компакция: delete set остаётся pending-строкой"
status: ready
baseline_commit: 6684a7531ddad2a28bbbfb5a20d914c260290bad
depends_on: []
ad: [AD-5, AD-25, AD-27, AD-34, AD-35, AD-44, AD-50, AD-55]
requirements: [FR1, FR2, FR3, FR4, FR5, FR6, FR7, FR10, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, AR1, AR2, AR3, AR4, AR5, AR6, AR7, AR8, AR9]
---

# E5-S1 — Структурная компакция: delete set остаётся pending-строкой

## Цель

Вернуть компакцию в рабочее состояние для хвоста, в котором есть удаления, **не подтвердив ни одного байта
delete set**. Критерий покрытия расщепляется на два независимых: «в `Y.diffUpdate(pending, dv)` нет
структур» (проверяется как прежде) и «delete set подтверждён» (отдельный предикат; в контракте 1.1.0 не
выполняется никогда). Покрытая по структурам строка сливается в снапшот как сегодня, а остаток
`Y.diffUpdate(merged, dv)` (0 структур + весь delete set) сливается `Y.mergeUpdates` в **одну**
pending-строку `(note_id, generation)` с `acked = 0`, в той же транзакции. Повторный проход дописывает
остаток в ту же строку, а прежние pending DS-строки (в § `E4` — 34, по одной на правку-удаление)
сводятся тем же проходом к одной: носитель — наибольший `seq`, остальные поглощены, `acked` остаётся 0.
DS-строка опознаётся по содержимому, не участвует в переносе в снапшот, не
считается покрытой даже при `seq` ниже high-water и не поднимает `applied_seq`. Открытие остаётся
«snapshot + tail по `seq`» и применяет DS-строку идемпотентно.

Стори самодостаточна: она не оставляет «полу-транзакций», которые доделывает следующая. Расщепление
предиката без переноса остатка потеряло бы delete set (запрещено AD-5); перенос без правки high-water
вернул бы `DV_DOES_NOT_COVER` навсегда (самоблокировка); всё вместе без открытия разошлось бы с исходным
документом.

## User story

Как пользователь, я хочу, чтобы заметка с удалениями не тащила за собой весь хвост правок вечно: пусть
подтверждённые сервером структуры уходят в снапшот, а неподтверждённое удаление остаётся одной маленькой
строкой, которая честно ждёт доказательства, — чтобы открытие заметки не превращалось в «применить всю
историю правок», а удаление не потерялось.

## Acceptance Criteria

**AC1 — Предикат расщеплён, критерий живёт в одном месте.**
**Given** апдейт, состоящий только из delete set (0 структур, непустой delete set) и DV, который
покрывает **все** структуры документа,
**When** проверяют покрытие,
**Then** «структуры покрыты» = `true`, а «delete set подтверждён» = `false`, и это верно при **любом** DV,
включая `Y.encodeStateVector` документа, вобравшего все правки,
**And** контроль: та же вставка без удаления даёт `true` у обоих предикатов тем же DV,
**And** оба ответа считаются из **одного** `Y.diffUpdate(update, dv)` и живут в
`src/shared/lib/content/compaction/durableStateVector.ts`; второго критерия в коде нет,
**And** `isCoveredByDurableStateVector` остаётся и равен конъюнкции половин (смысл для диагностики не
меняется), `isEmptyUpdate` больше не является критерием компакции,
**And** старый страж `deleteSetGuard.test.ts` **падает** до его переписывания: он проверяет текст
`decoded.structs.length === 0 && decoded.ds.clients.size === 0` как единственное условие (это и есть
доказательство, что страж стерёг формулировку), **And** падение зафиксировано в
`_bmad-output/implementation-artifacts/evidence/E5-S1-red-guard.txt` (имя теста, сообщение, без текста
заметок и байтов), **And** после переписывания страж зелёный и по-прежнему падает на ослаблении
(игнорирование удалений, порог, «покрыто по структурам = покрыто») — ни один из этих вариантов не
проходит.

**AC2 — Delete set сохраняется одной pending-строкой в той же транзакции.**
**Given** pending из N строк, все структуры которых покрыты DV, и среди них есть delete set — как в
строке «структуры + удаление», так и в pending DS-строках, оставшихся от сессии (в § `E4`: 100 строк,
из них 34 — чистые удаления с 0 структур),
**When** выполняется компакция,
**Then** `reason = 'COMPACTED'` (**не** `DV_DOES_NOT_COVER`), `uncoveredUpdates = 0`,
**And** покрытые структурные строки получили `acked = 1` и удалены (`deletedRows` = их число), снапшот
содержит все структуры (предикат «структуры покрыты» по `snapshot.state` истинен),
**And** `applied_seq` = high-water **структурных** строк (`coverage.maxSeq`) — это не обязательно последний
`seq` пары: на фикстуре § `E4` это 99, потому что сотая строка — удаление, а не структура,
**And** в `yjs_updates` пары остаётся **ровно одна** строка: `acked = 0`, `quarantined = 0`,
`Y.decodeUpdate(update).structs.length === 0`, `ds.clients.size > 0`,
**And** носитель выбирается детерминированно: им становится pending DS-строка с **наибольшим** `seq`, её
`seq` не пересчитывается; остальные pending DS-строки после слияния удаляются, а их число отдаётся в
результате (`absorbedDeleteSetRows`),
**And** delete set носителя равен `Y.mergeDeleteSets` delete set'ов всех поглощённых строк плюс остатка
`Y.diffUpdate(merged, dv)` (`Y.equalDeleteSets`), то есть ни один байт не потерян,
**And** если pending DS-строк нет, а остаток непуст, строка вставляется с `seq = max(max(seq) пары,
applied_seq) + 1` — при отсутствии более поздних строк это `applied_seq + 1`, — `acked = 0`,
`quarantined = 0`,
**And** если остаток пуст (0 структур и 0 удалений) и pending DS-строк нет, DS-строка не создаётся,
**And** edge: если pending состоит **только** из DS-строк (сессия сплошных удалений — структурных строк
нет вовсе), **When** приходит DV, **Then** они всё равно сводятся к одной (носитель — наибольший `seq`,
остальные поглощены), но `applied_seq` и снапшот не меняются, `acked` остаётся 0, а результат честный:
`compacted = false`, `reason = 'ALREADY_COMPACTED'`, `absorbedDeleteSetRows > 0`, `deleteSetRowSeq` — номер
носителя, **And** повторный DV после этого — истинный no-op (`absorbedDeleteSetRows = 0`, ни одной записи),
**And** всё это — **одна** эксклюзивная транзакция: `tx:begin` в трассе один, порядок
`ack → snapshot:state → snapshot:applied → delete-set → delete → budget`, где шагов `delete` может быть
два (поглощённые DS-строки и подтверждённые структурные) — оба после `delete-set` и до `budget`,
**And** падение на записи DS-строки (инъекция ошибки в `INSERT INTO yjs_updates` / `UPDATE yjs_updates SET
"update"`) откатывает всё: `acked` прежние, снапшот и `applied_seq` прежние, DS-строки те же,
**And** результат компакции отдаёт числа наружу (номер носителя, его байты, элементов delete set,
поглощённых DS-строк, создан или дописан носитель), чтобы отчёт и S2 не угадывали.

**AC3 — Одна DS-строка, её переиспользование и анти-самоблокировка.**
**Given** после первого прохода в tail одна DS-строка `seq = S` и `applied_seq = S - 1`,
**When** приходит структурная строка `seq = S + 1` и DV, покрывающий её структуры,
**Then** компакция снова `COMPACTED` (а не `DV_DOES_NOT_COVER`) — это и есть анти-самоблокировка,
**And** структурная строка удалена и `acked = 1` на ней, `applied_seq = S + 1`,
**And** DS-строка — **та же**: тот же `seq = S`, `acked = 0`, `quarantined = 0`, её delete set — объединение
прежнего и нового (`Y.equalDeleteSets` с `Y.mergeDeleteSets`), её байты переписаны, а не добавлена вторая
строка,
**And** третий проход (ещё одна структурная строка `S + 2` и покрывающий DV) даёт то же: строк с
`acked = 0` в паре — одна, DS-строка по-прежнему одна, `applied_seq = S + 2`,
**And** edge: карантинная DS-строка (AD-35) не сливается, не переписывается и не удаляется; pending
DS-строка создаётся отдельно, потому что карантин — материал решения пользователя, а не контент,
**And** повторный DV без новых строк ничего не делает: `ALREADY_COMPACTED`, ни транзакции, ни записи.

**AC4 — DS-строка не покрыта, не задаёт high-water и не поднимает `applied_seq`.**
**Given** в tail только DS-строка `seq = S` и `applied_seq = S - 1` (или 0),
**When** приходит DV, который «покрывает всё»,
**Then** `computeCoverage` не берёт `S` в `maxSeq` (`maxSeq = 0`), `covered` пуст,
**And** результат — `ALREADY_COMPACTED`, `applied_seq` не меняется, DS-строка не подтверждена и не удалена,
**And** **Given** DS-строка имеет `seq` **ниже** high-water (структурные строки 3 и 4, DS-строка 2, после
прохода `applied_seq = 4`), **When** выполняется любой следующий проход, **Then** DS-строка (seq 2)
по-прежнему не входит ни в `covered`, ни в `acked`, ни в `merged` — она цела, `acked = 0`,
**And** `coverage.ts` остаётся чистой функцией (ни базы, ни часов), но знает про DS-строки: отбор
исключает их и из high-water, и из покрытия, опираясь на общий классификатор из `durableStateVector.ts`,
**And** комментарии `coverage.ts`/`compaction.ts` называют новый инвариант прямо: «`applied_seq` = high-water
**структур**; DS-строка в покрытие не входит ни при каком `seq`».

**AC5 — AD-5 не ослаблен: ни один байт delete set не получает `acked = 1`.**
**Given** DS-строка (0 структур, непустой delete set) и любой проход компакции,
**When** проход завершается (успешно или отказом),
**Then** её `acked` остаётся 0, `quarantined` не меняется, `deleteAcked` её не удаляет (условие
`acked = 1 AND quarantined = 0` не выполнено),
**And** ни одна строка пары, у которой `Y.decodeUpdate(update).ds.clients.size > 0` и
`structs.length === 0`, не имеет `acked = 1` ни после одного, ни после трёх проходов,
**And** учёт бюджета (AD-55) вытеснением её не забирает: при бюджете меньше объёма пары вытеснение
запускается, а DS-строка (`acked = 0`) на месте — второго guard'а не заводится, работает существующий,
**And** generation-скоуп не меняется: DS-строка живёт в паре `(note_id, generation)` и не видна другой
generation (AD-35).

**AC6 — Открытие: snapshot + tail, идемпотентность, парковка до структур.**
**Given** снапшот и DS-строка с `seq` **ниже** структурных строк (удаление пришло раньше структур, которых
оно касается),
**When** вызывается `openNoteDocument`,
**Then** документ равен эталону «снапшот + все апдейты в порядке `seq`» (`title`, `body`, `meta`), то есть
DS-строка применилась после появления структур, а не потерялась,
**And** повторное применение тех же байтов DS-строки (второй вызов открытия, повторный `Y.applyUpdate`) не
меняет ни один корень документа,
**And** `appliedSeq` открытия **не** поднимается DS-строкой: для пары «DS-строка `seq = 3` и снапшот
`applied_seq = 2`» открытие даёт `2`, а не 3,
**And** `tailCount` считает применённые строки (включая DS-строку — она применяется),
**And** карантинная DS-строка не применяется и не влияет на `appliedSeq` (существующий фильтр, AD-35).

**AC7 — Эквивалентность документа: «снапшот + DS-строка» ≡ «снапшот + исходные строки».**
**Given** сценарий на настоящем Yjs с удалениями (два документа, `clientID` не 1, N инкрементов, часть —
только delete set), снапшот-основа и все инкременты в tail,
**When** компакция выполнена с DV, покрывающим все структуры,
**Then** `openNoteDocument` даёт `title`/`body`/`meta`, равные эталону, собранному применением основы и
всех инкрементов в порядке `seq`,
**And** эквивалентность состояния пуста в обе стороны по **структурам**: `Y.diffUpdate(a, sv(b))` и
`Y.diffUpdate(b, sv(a))` не содержат ни одной структуры,
**And** delete set не потерян и не выдуман: delete set DS-строки равен `Y.mergeDeleteSets` delete set'ов
исходных строк (`Y.equalDeleteSets`), замеряется на байтах апдейтов, а не на документах (GC документов
укорачивает delete set и сделал бы проверку ложной),
**And** повторная компакция (второй вызов с тем же DV) документ не меняет.

**AC8 — Ни колонки-флага, ни миграции: DS-строка опознаётся по содержимому.**
**Given** схема после стори,
**When** читают `PRAGMA table_info('yjs_updates')`,
**Then** ровно 6 колонок: `note_id, generation, seq, update, acked, quarantined` — без `kind`, `is_delete_set`,
`flag`, `sent`,
**And** в `src/shared/lib/storage/migrations/` нет нового файла (список миграций прежний), `storage/` без
diff по существу,
**And** классификатор DS-only — единственная точка правила и читает только `Y.decodeUpdate(update)`
(`structs.length === 0 && ds.clients.size > 0`); тест-скан доказывает, что второго такого правила нет
(`Select-String` по `is_delete_set`/`isDeleteSet`/`delete_set_flag` в `tail/` и `compaction/` пуст),
**And** `appendUpdate` не меняется: DS-строка пишется только `...InTransaction`-функцией, потому что
вложенный `BEGIN` запрещён (AD-25).

**AC9 — Гейты, границы, переписанные ожидания.**
**Given** полный прогон,
**When** гоняют гейты,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** `contracts/` (включая 1.1.0), `ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts`,
`src/protocol/`, `package.json` — без diff; новых зависимостей и миграций нет,
**And** `pages/`, `widgets/`, `entities/` без diff (NFR8): порт компакции не расширяется, DS-строка —
понятие контентного слоя,
**And** старые ожидания, которые обязаны измениться, переписаны и перечислены в отчёте стори с причиной:
`deleteSetGuard.test.ts` (страж критерия — новая форма, AC1) и `tailWithDeletions.test.ts` (после
компакции теперь `COMPACTED`, в хвосте 1 строка, `applied_seq = 99`, `uncoveredUpdates = 0`; числа «до»
— 100 строк / 7 124 Б — тест по-прежнему воспроизводит),
**And** `measurements.md` этой стори не правится (раздел `[Q1]` — S2; § `E4` — историческая запись),
**And** в логах и evidence нет ни текста заметки, ни байтов апдейта, ни delete set (AD-39).

## Файлы/пути

- `src/shared/lib/content/compaction/durableStateVector.ts` — две половины предиката из одного
  `Y.diffUpdate`, классификатор DS-only, извлечение остатка; `isEmptyUpdate` перестаёт быть критерием.
- `src/shared/lib/content/compaction/coverage.ts` — DS-строки вне `maxSeq` и вне `covered`; новый
  комментарий-инвариант.
- `src/shared/lib/content/compaction/compaction.ts` — проверка по структурам, перенос остатка в DS-строку
  (шаг `delete-set` между `applied_seq` и удалением), `applied_seq` = high-water структур, поля результата
  (`deleteSetRowSeq`, `deleteSetBytes`, `deleteSetElements`, `deleteSetMerged`), `uncoveredUpdates` =
  строки с непокрытыми **структурами**.
- `src/shared/lib/content/compaction/index.ts` — публичные предикаты и типы результата (без утечки SQL).
- `src/shared/lib/content/tail/tailRepository.ts` — `writeDeleteSetRowInTransaction` (найти pending
  DS-строку по содержимому → `Y.mergeUpdates` в неё, иначе INSERT с `acked = 0`), чтение DS-строк в
  транзакции; `appendUpdate` не трогается.
- `src/shared/lib/content/tail/sequence.ts` — вычисление следующего `seq` внутри транзакции вызывающего
  (`NEXT_SEQ_SQL`/`nextSequence` уже есть: второй формулы не появляется).
- `src/shared/lib/content/tail/types.ts` — вход/результат записи DS-строки.
- `src/shared/lib/content/document/open.ts` — `appliedSeq` не поднимается DS-строкой; DS-строка
  применяется как все строки по `seq`.
- `src/shared/lib/content/compaction/__tests__/deleteSetGuard.test.ts` — переписанный страж (AC1).
- `src/shared/lib/content/compaction/__tests__/coverage.test.ts` — DS-строки и high-water (AC4).
- `src/shared/lib/content/compaction/__tests__/compaction.test.ts` — DS-строка, трасса транзакции,
  атомарность, анти-самоблокировка (AC2, AC3); существующие сценарии с «дырявым» DV остаются.
- `src/shared/lib/content/compaction/__tests__/equivalence.test.ts` — эквивалентность с удалениями (AC7).
- `src/shared/lib/content/compaction/__tests__/deleteSetRow.test.ts` — новый файл: одна строка, объединение,
  `acked = 0`, `applied_seq`, карантин, миграции нет.
- `src/shared/lib/content/compaction/__tests__/support.ts` — тег `delete-set` в `traceTag` и сценарий с
  удалениями для новых тестов.
- `src/shared/lib/content/tail/__tests__/tailRepository.test.ts` — in-transaction запись DS-строки.
- `src/shared/lib/content/tail/__tests__/tailWithDeletions.test.ts` — ожидания после компакции (AC9).
- `src/shared/lib/content/document/__tests__/*` — открытие с DS-строкой, парковка, `appliedSeq` (AC6).
- `src/shared/lib/content/compaction/__tests__/budget.test.ts` — DS-строка не вытесняется (AC5), если
  сценарий бюджета уже есть рядом.

**Где именно сегодняшнее поведение ломается (проверено по коду, не по описанию):**

- `compaction/durableStateVector.ts:76–80` — `isEmptyUpdate` требует «0 структур **и** 0 клиентов delete
  set», то есть строка с любым удалением не пуста ни при каком DV; `:88–93` —
  `isCoveredByDurableStateVector` = `isEmptyUpdate(Y.diffUpdate(update, dv))`. Здесь критерий расщепляется
  (AC1), а `isEmptyUpdate` перестаёт быть критерием компакции.
- `compaction/compaction.ts:386–402` — `merged` собирается из **всех** `coverage.covered`, и полнота
  покрытия проверяется **одной** проверкой: одного delete set достаточно для отказа всему pending-хвосту.
  Здесь появляется проверка по структурам и перенос остатка (AC2).
- `compaction/coverage.ts:49–63` — `computeCoverage` отбирает строки только по `seq` и флагам
  `acked`/`quarantined` и про delete set не знает ничего. Здесь DS-строки исключаются и из `maxSeq`, и из
  `covered` (AC4).
- `compaction/__tests__/deleteSetGuard.test.ts:5–9, 210–218` — страж читает исходник критерия и требует,
  чтобы тот содержал ровно `decoded.structs.length === 0 && decoded.ds.clients.size === 0`. На новой
  реализации он **обязан упасть**; это ожидаемое красное состояние фиксируется в evidence, после чего
  страж переписывается в новую форму (AC1).

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/shared/lib/content/compaction
npx vitest run src/shared/lib/content/tail
npx vitest run src/shared/lib/content/document
npx vitest run
npm run ci
```

Точечно, до и после переписывания стража (AC1):

```text
npx vitest run src/shared/lib/content/compaction/__tests__/deleteSetGuard.test.ts
```

Скан «второго правила» и «флага» (обязан ничего не найти):

```text
Select-String -Path src\shared\lib\content\tail\*.ts,src\shared\lib\content\compaction\*.ts -Pattern 'is_delete_set|isDeleteSet|delete_set_flag'
```

Диф границ:

```text
git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
git diff --stat -- src/pages src/widgets src/entities
git status --porcelain src/pages src/widgets src/entities src/shared/lib/storage/migrations src/protocol contracts ARCHITECTURE-SPINE.md package.json
```

## Вне объёма

Подтверждение delete set и вариант B (`durable delete set` в payload DV, релиз контракта 1.2.0) — только
названо. Расширение payload DV, кодека, кадров, новый `frameType`. Повторная отправка хвоста, outbox,
ретрай (механизма нет ни до, ни после). Серверная чистка `Y.Doc`, клиентский rebase (Q2). Coalescing всего
хвоста (вариант D). Изменение бюджета, политики вытеснения и лимитов (AD-55). Переопределение смысла
`applied_seq` для остального кода за пределы инварианта «DS-строка не входит в покрытие». Миграции,
колонки-флаги, новые зависимости. Правки `pages`, `widgets`, `entities`. Замер `[Q1]` и правки
`measurements.md`/`Architecture.md` (это S2). Логирование контента, байтов апдейтов и delete set.

## Ссылки на AD

- AD-34 (поправка 2026-11-13, Q1) — нормативная формулировка: критерий расщеплён, delete set остаётся
  одной pending-строкой, DS-строка опознаётся по содержимому, не поднимает `applied_seq`, открытие
  применяет её идемпотентно, AD-5 не ослаблен.
- AD-5 — durable before ack: подтверждается только доказанное DV; ни один байт delete set не получает
  `acked = 1`.
- AD-25 — одно хранилище, одна транзакция: перенос, DS-строка, `applied_seq`, удаление и бюджет — атомарно,
  `withExclusiveTransaction`, вложенных `BEGIN` нет.
- AD-27 — владелец контента нативный `Y.Doc`; контентный слой соединений не открывает и не знает имён
  кадров.
- AD-35 — generation: DS-строка скоупится парой и уходит вместе с generation; карантин исключён.
- AD-44 — conformance как часть готовности: страж критерия переписывается, а не удаляется; падение на
  ослаблении обязательно.
- AD-50 — слои: правки в `shared/lib/content`; `pages`/`widgets` не импортируют движки.
- AD-55 — бюджет и вытеснение не меняются; DS-строка защищена существующим guard'ом `acked = 0`.

## Задачи (чеклист)

- [ ] Предикат расщеплён на две половины из одного `Y.diffUpdate`; классификатор DS-only — одна точка.
- [ ] Красный прогон старого стража зафиксирован в `evidence/E5-S1-red-guard.txt`, затем страж переписан
      и падает на ослаблении (игнорирование удалений, порог, «структуры = покрыто»).
- [ ] Остаток `Y.diffUpdate(merged, dv)` сохраняется одной pending-строкой в той же транзакции; прежние
      pending DS-строки сводятся к одной (носитель — наибольший `seq`, остальные поглощены), повторный проход
      дописывает в носитель; второй строки не появляется; хвост из одних DS-строк тоже сводится; карантинная
      DS-строка не сливается.
- [ ] `computeCoverage` не берёт DS-строку ни в high-water, ни в покрытие; `applied_seq` = high-water
      структур; второй DV снова компактит.
- [ ] DS-строка не получает `acked = 1`, не удаляется и не вытесняется; generation-скоуп сохранён.
- [ ] `openNoteDocument` применяет DS-строку идемпотентно, паркует до структур, `appliedSeq` не поднимает.
- [ ] Эквивалентность документа доказана (структуры в обе стороны, delete set на байтах апдейтов).
- [ ] `PRAGMA table_info('yjs_updates')` — 6 колонок; миграций нет; сканы пусты.
- [ ] Переписанные ожидания (`deleteSetGuard`, `tailWithDeletions`) перечислены в отчёте с причиной.
- [ ] Гейты 0; границы без diff. Коммит `feat(E5-S1): …` делает разработчик стори.

## Отчёт по сборке
