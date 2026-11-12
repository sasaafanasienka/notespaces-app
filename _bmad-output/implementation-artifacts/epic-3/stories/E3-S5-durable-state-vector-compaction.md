---
story: E3-S5
epic: 3
title: "Компакция по DURABLE_STATE_VECTOR — покрытие на момент получения, acked = 1 до переноса в снапшот, без таймера"
status: done
baseline_commit: 7a03169
depends_on: [E3-S4]
ad: [AD-5, AD-25, AD-27, AD-34, AD-35, AD-55]
requirements: [FR9, FR8, NFR1, NFR2, NFR3, NFR4, NFR6, AR3, AR4, AR11]
---

# E3-S5 — Компакция по durable state vector

## Цель

Сливать tail в `yjs_snapshot` только тогда, когда сервер прислал `DURABLE_STATE_VECTOR` и
`Y.diffUpdate(pending, durableSV)` пуст: покрытые апдейты получают `acked = 1` и **после этого** переносятся в
снапшот одной транзакцией; апдейты, пришедшие после DV, не покрыты и не компактятся; «отправлено» само по
себе компакцию не запускает и таймера без DV нет.

## User story

Как пользователь, я хочу, чтобы приложение выбрасывало из локального хвоста только то, что сервер точно
закоммитил, чтобы правка не исчезла из-за того, что «кадр вроде ушёл».

## Acceptance Criteria

**AC1**
**Given** `DURABLE_STATE_VECTOR` из движка (`frameType 2`, payload — только байты `Y.encodeStateVector(serverDoc)`;
generation внутри кадра **нет**, она приходит аргументом вместе с байтами — generation сокета/открытого
документа),
**When** контентный слой его принимает,
**Then** DV принимается только для generation, переданной вместе с байтами, и только если она равна
`notes.note_generation`: иначе — типизированный отказ `GENERATION_MISMATCH`, никакой компакции и никакой
записи (тест: DV, пришедший с generation ниже текущей, не меняет ни одной строки),
**And** DV без открытой/загруженной заметки не «ждёт» в памяти как отложенное действие: он применяется к
строке `(noteId, generation)` либо отбрасывается, если переданная generation не совпала.

**AC2**
**Given** DV получен в момент `t`,
**When** контентный слой определяет покрытие,
**Then** фиксируется high-water `maxSeq` среди **существовавших на момент `t`** непустых, некарантинных
апдейтов; покрытыми считаются только `seq ≤ maxSeq`,
**And** апдейт, вставленный после `t` (даже с `seq = maxSeq + 1` и даже если он «про тот же» документ), не
попадает в покрытие и не получает `acked = 1` — тест вставляет апдейт между получением DV и компакцией,
**And** карантинные строки исключены из покрытия по определению.

**AC3**
**Given** покрытый набор апдейтов,
**When** проверяю покрытие,
**Then** `Y.diffUpdate(pendingMerged, durableSV)` (где `pendingMerged = Y.mergeUpdates(coveredUpdates)`) должен
быть **пустым** (`byteLength === 0`);
**And** если он непустой — компакция не выполняется: ни `acked`, ни записи снапшота, ни удаления; в
результате возвращается `{ compacted: false, reason: 'DV_DOES_NOT_COVER' }` и счётчик непокрытых апдейтов,
**And** есть тест с «дырявым» DV (DV, который не содержит одного из покрытых апдейтов) — строки остаются,
снапшот не изменяется.

**AC4**
**Given** пустой `diffUpdate` (покрытие полное),
**When** выполняется компакция,
**Then** всё происходит в **одной** эксклюзивной транзакции и в строгом порядке, который проверяется трассой:
1) `acked = 1` для покрытых `seq`; 2) слияние в `yjs_snapshot.state` (`Y.applyUpdate` покрытых апдейтов к
сохранённому снапшоту, или `Y.mergeUpdates`, если снапшота ещё нет); 3) `applied_seq = maxSeq`;
`last_used_at` = сейчас; 4) только затем удаление покрытых строк с `acked = 1`,
**And** удаляются **только** покрытые и подтверждённые строки; всё, что пришло после DV, остаётся,
**And** при падении между шагами (инъектированная ошибка в транзакции) база остаётся в состоянии «до»:
ни `acked`, ни снапшот, ни удаления (тест на откат).

**AC5**
**Given** апдейты были отправлены и даже подтверждены приложением (кадр ушёл, `send` вернул успех),
**When** DV не приходил,
**Then** компакция не запускается: строки остаются с `acked = 0`, `yjs_snapshot` не меняется,
**And** нет таймера/интервала/периодической задачи, которая компактит «по возрасту»: тест прокручивает
виртуальные часы на 10 минут и проверяет отсутствие записей; grep `setInterval|setTimeout` в модуле
компакции — 0,
**And** «отправлено» нигде не хранится как основание: в схеме нет колонки `sent`, в коде нет ветки
«if sent → ack».

**AC6**
**Given** повторный или устаревший DV,
**When** он приходит снова,
**Then** второй вызов идемпотентен: `applied_seq` не уменьшается, снапшот не перезаписывается теми же
байтами, удалять нечего; возвращается `{ compacted: false, reason: 'ALREADY_COMPACTED' }`,
**And** DV, чей `maxSeq` меньше или равен `yjs_snapshot.applied_seq`, — no-op,
**And** два DV подряд без новых апдейтов дают ровно одну компакцию (счётчик вызовов и записей).

**AC7**
**Given** документ после компакции,
**When** сравниваю его с документом «снапшот + оставшийся tail»,
**Then** оба дают одинаковый контент: одинаковые `Y.Text('title')`, `Y.XmlFragment('body')` и `Y.Map('meta')`
(сравнение по нормализованному представлению, а не по байтам — порядок операций Yjs не обязан совпадать),
**And** `Y.diffUpdate` между ними пуст в обе стороны (эквивалентность состояния),
**And** заголовок после компакции пересчитан существующим писателем (300 мс) и совпадает с
`doc.getText('title')`.

**AC8**
**Given** бюджет контента (AD-55),
**When** компакция меняет размеры `yjs_snapshot`/`yjs_updates`,
**Then** учёт объёма пересчитывается **в той же транзакции** (`enforceContentBudgetInTransaction` или его
эквивалент), а открытая заметка и строки `acked = 0` остаются защищёнными — компакция не может вытеснить то,
что только что подтвердила,
**And** тест на синтетическом бюджете: после компакции `bytesAfter ≤ budget` **или** кандидатов нет, и
`yjs_updates` открытой заметки не тронуты.

**AC9**
**Given** замеры (NFR6, форма `measurements.md` § S2.5–S2.8),
**When** запускаю `npx vitest run src/shared/lib/content/compaction --reporter=verbose`,
**Then** тест печатает строки `[S3.3]` с числами: число апдейтов до/после, байты `yjs_updates` до/после,
байты снапшота до/после, `applied_seq`, число удалённых строк, длительность компакции,
**And** эти числа переносятся в `measurements.md` § S3.3 (таблица «метрика → значение → откуда») вместе с
командой прогона; числа не дублируются в коде.

**AC10**
**Given** гейты и границы,
**When** запускаю проверки,
**Then** `npm run ci` — 0; компакция живёт в `src/shared/lib/content/compaction/**` и не импортирует
`shared/lib/realtime` (DV приходит байтами через порт),
**And** экраны и сущности не вызывают компакцию напрямую (grep в `src/pages`/`src/entities` по
`compact|DURABLE` — 0).

## Файлы/пути

- `src/shared/lib/content/compaction/compaction.ts` — `compactWithDurableStateVector(input)` и результат
- `src/shared/lib/content/compaction/coverage.ts` — high-water `maxSeq`, отбор покрытых строк
- `src/shared/lib/content/compaction/durableStateVector.ts` — разбор/валидация DV, `diffUpdate`
- `src/shared/lib/content/compaction/index.ts`
- `src/shared/lib/content/tail/tailRepository.ts` — при необходимости `markAcked`/`deleteAcked` в одной транзакции
- `src/shared/lib/content/snapshot/snapshotRepository.ts` — запись объединённого `state` и `applied_seq`
  (расширение существующего upsert, без новых колонок)
- `src/shared/lib/content/index.ts` — `compactWithDurableStateVector`, типы результата
- `src/shared/lib/content/compaction/__tests__/compaction.test.ts`, `.../coverage.test.ts`,
  `.../idempotency.test.ts`, `.../equivalence.test.ts`, `.../budget.test.ts`, `.../measurements.test.ts`
- `_bmad-output/implementation-artifacts/measurements.md` — новый раздел S3.3

## Проверка

```
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run
npm run ci
npx vitest run src/shared/lib/content/compaction --reporter=verbose
```

Grep-AC:

```powershell
Select-String -Path (Get-ChildItem src\shared\lib\content\compaction -Recurse -Include *.ts).FullName -Pattern 'setInterval|setTimeout'   # пусто
Select-String -Path (Get-ChildItem src\shared\lib\content\compaction -Recurse -Include *.ts).FullName -Pattern 'realtime'                 # пусто
Select-String -Path (Get-ChildItem src\pages,src\entities -Recurse -Include *.ts,*.tsx).FullName -Pattern 'compactWithDurableStateVector' # пусто
```

## Вне объёма

Таймерная компакция, компакция по факту отправки, изменение состава `yjs_snapshot`, вытеснение (уже есть в
E2-S6), экран и индикатор (S6), staging (S8), редактор, `sync/*`, outbox, изменение `contracts/`.

## Ссылки на AD

- AD-5 — durable before ack: компакция — ровно та точка, где «подтверждено» становится «сохранено».
- AD-25 — слияние tail и снапшота — одна транзакция, сериализованный писатель, порядок шагов проверяем.
- AD-27 — компакция — часть контентного слоя; движок передаёт байты DV и не решает, что с ними делать.
- AD-34 — покрытие «на момент получения», `Y.diffUpdate(...) === пусто`, `acked = 1` до переноса, без таймера.
- AD-35 — DV, пришедший с generation, отличной от текущей, не принимается; карантинные строки не покрываются
  и не удаляются.
- AD-55 — учёт объёма в той же транзакции; защищённые строки (открытая заметка, `acked = 0`) не вытесняются.

## Задачи (чеклист)

- [x] `coverage.ts`: high-water `maxSeq` на момент DV, отбор покрытых непустых некарантинных строк.
- [x] `durableStateVector.ts`: валидация DV, `Y.diffUpdate(pendingMerged, dv)` → пусто/непусто, типизированные причины.
- [x] `compactWithDurableStateVector`: порядок «acked → снапшот → applied_seq → удаление» в одной транзакции.
- [x] Отказ `DV_DOES_NOT_COVER` без побочных эффектов; откат транзакции при инъектированной ошибке.
- [x] Идемпотентность: повторный DV, DV с `maxSeq ≤ applied_seq`, два DV подряд.
- [x] Эквивалентность документа после компакции (`title`/`body`/`meta`, `diffUpdate` в обе стороны).
- [x] Учёт бюджета в транзакции, защита открытой заметки и `acked = 0`.
- [x] Тест-замер `[S3.3]` + раздел S3.3 в `measurements.md`.
- [x] Гейты 0 и grep-AC; отчёт по стори; коммит `feat(E3-S5): …`.

## Отчёт по сборке

### Что построено

- `src/shared/lib/content/compaction/coverage.ts` — `computeCoverage` (high-water `maxSeq` среди
  `acked = 0 AND quarantined = 0`, покрыто ровно `seq ≤ maxSeq`) и `coveredSeqs`;
- `src/shared/lib/content/compaction/durableStateVector.ts` — валидация DV (`Y.decodeStateVector` в
  `try/catch`), `isEmptyUpdate` (0 структур + 0 удалений), `isCoveredByDurableStateVector`,
  `countUncoveredUpdates`, `mergeTailUpdates`;
- `src/shared/lib/content/compaction/compaction.ts` — `compactWithDurableStateVector(input, options)`:
  `GENERATION_MISMATCH` → `ALREADY_COMPACTED` → `DV_DOES_NOT_COVER` → одна транзакция
  «acked → state снапшота → applied_seq/last_used_at → delete → бюджет»;
- `src/shared/lib/content/compaction/index.ts` — публичный API модуля; `content/index.ts` —
  `compactWithDurableStateVector` и типы результата (экраны и сущности не вызывают: grep-AC);
- правки S4, разрешённые стори: `tail/sequence.ts` (`NEXT_SEQ_SQL`, `nextSequence(maxSeq, appliedSeq)`),
  `tail/tailRepository.ts` (`markAckedInTransaction`, `deleteAckedInTransaction`), `snapshot/snapshotRepository.ts`
  (`writeSnapshotStateInTransaction`, `markSnapshotAppliedInTransaction`).

### Числа `[S3.3]` (NFR6)

Прогон: `npx vitest run src/shared/lib/content/compaction --reporter=verbose` (строка `[S3.3]`).
Сценарий: снапшот-основа 56 байт + **40** инкрементальных апдейтов; DV покрывает все 40.

| Метрика | Значение |
| --- | --- |
| апдейтов до / после | **40 → 0** |
| байт `yjs_updates` до / после | **3300 → 0** |
| байт снапшота до / после | **56 → 2965** |
| `applied_seq` после | **40** |
| удалено строк | **40** (`coveredUpdates` = 40) |
| длительность | **7 мс** |

Те же числа выписаны в `measurements.md` § S3.3 вместе с командой; в коде и в стори они не
дублируются — тест печатает их из прогона и проверяет инвариант, а не конкретное значение.

### Порядок шагов и откат (AC4)

Одна эксклюзивная транзакция, порядок доказан трассой SQL (`tracingDriver` в
`compaction/__tests__/support.ts` оборачивает и внешний драйвер, и `tx`):
`['tx:begin','ack','snapshot:state','snapshot:applied','delete','budget']` — ровно шесть меток, одна
транзакция, ни одного второго коммита. `ack` — `UPDATE yjs_updates SET acked = 1`, `snapshot:state` —
`INSERT … ON CONFLICT … SET state = excluded.state` (только `state`: `etag` остаётся прежним),
`snapshot:applied` — `UPDATE … SET applied_seq = MAX(applied_seq, ?)`, `delete` — `DELETE … WHERE
acked = 1 AND quarantined = 0 AND seq IN (…)`, `budget` — `enforceContentBudgetInTransaction` в той же
транзакции.

Откат проверен инъектированной ошибкой **внутри** транзакции, на трёх разных шагах:

- падение на шаге 3 (`SET applied_seq`) — строки остались `acked = 0`, `state` снапшота равен
  прежнему массиву байт, `applied_seq = 0`, документ по-прежнему собирается из «снапшот + tail»;
- падение на шаге 4 (`DELETE FROM yjs_updates`) — то же состояние «до» (подтверждение откатилось
  вместе с удалением);
- падение на шаге 5 (`SUM(length(state))` в учёте бюджета) — откатывается вся компакция, что и
  доказывает, что учёт объёма действительно внутри транзакции (AC8).

### «Апдейт после DV не покрыт» (AC2)

Тест вставляет четвёртый апдейт **между чтением pending и началом транзакции**
(`insertingAfterPendingDriver`): хук срабатывает после `SELECT … WHERE acked = 0 AND quarantined = 0`,
поэтому снимок покрытия — это ровно строки, существовавшие на момент DV. Результат:
`lateSeq = 4` (`appendUpdate` продолжил нумерацию), `coveredUpdates = 3`, `deletedRows = 3`,
`appliedSeqAfter = 3`; в tail осталась ровно одна строка `{seq: 4, acked: 0}`, она не подтверждена и
не удалена. Тот же сценарий проверен на эквивалентность: документ после компакции («снапшот +
оставшийся tail») нормализованно равен эталону, собранному применением всех четырёх апдейтов к основе.

### Монотонность `seq` — закрытие вопроса, оставленного S4

`appendUpdate` считает номер как
`max(COALESCE(MAX(seq) в tail, 0), COALESCE(applied_seq в yjs_snapshot, 0)) + 1` для пары
`(note_id, generation)`: `applied_seq` — нижняя граница, `seq` монотонен через компакцию.
Оба числа читаются одним `SELECT` (`NEXT_SEQ_SQL`) внутри той же эксклюзивной транзакции, что и
`INSERT`, поэтому параллельные вызовы по-прежнему дают непрерывный ряд без дублей и дыр.
Тесты: `tailRepository.test.ts` — «компакция удалила все acked-строки → новый апдейт получает
`seq = applied_seq + 1` (= 4), а не 1» и «берётся большее из `max(seq)` и `applied_seq`»;
`compaction.test.ts` — интеграционный: после реальной компакции `appendUpdate` даёт 4,
`openNoteDocument` возвращает `appliedSeq = 4`, `tailCount = 1`. Запись в `deferred-work.md`
помечена закрытой.

### Эквивалентность (AC7)

Документ до компакции и после сравниваются нормализованно: `Y.Text('title')`, `Y.XmlFragment('body')`
(`toString()`), `Y.Map('meta')` (`toJSON()`) — совпадают; `Y.diffUpdate` в обе стороны пуст (0 структур
и 0 удалений в каждом направлении). Второй кейс — с непокрытой строкой в tail: документ совпадает с
эталоном, собранным вручную из всех апдейтов. Заголовок после компакции не пишется самой компакцией
(она не меняет документ), а пересчитывается существующим писателем: `createTitleWriter` с
`TITLE_DEBOUNCE_MS` — до 299 мс `notes.title` остаётся `NULL`, после 300 мс равен
`doc.getText('title')` и ожидаемому заголовку сценария.

### Бюджет (AC8)

Учёт — шаг 5 той же транзакции (`enforceContentBudgetInTransaction`). Проверено:

- бюджет 40 KiB при двух соседних заметках по 32 KiB: вытеснение срабатывает (`reason = 'evicted'`),
  `bytesAfter ≤ budget`, скомпактированная заметка (самая свежая) остаётся;
- открытая заметка и непокрытая строка: `budgetBytes = 1`, `openNoteId = noteId` → `reason =
  'open-note'`, бюджет превышен, но снапшот на месте, непокрытая строка осталась `acked = 0`;
- все кандидаты защищены (`protectedNoteIds`) → `reason = 'no-candidates'`, `exhausted = true`,
  ни одна строка не вытеснена;
- компакция добавляет скомпактированную заметку в `protectedNoteIds` на этот проход: «только что
  подтверждённое» не вытесняется сразу же (`reason = 'no-candidates'` на единственной заметке);
- падение учёта объёма откатывает компакцию целиком (см. AC4).

### Идемпотентность (AC6)

Повторный DV → `ALREADY_COMPACTED`, `state`/`applied_seq`/`etag`/`last_used_at` не меняются (сравнение
до/после). Три DV подряд → `[COMPACTED, ALREADY_COMPACTED, ALREADY_COMPACTED]`, в трассе ровно одна
`tx:begin`, одна запись `state` и одно удаление. Устаревший DV при непустом tail → `DV_DOES_NOT_COVER`
(no-op), `applied_seq` остаётся 3, новая строка цела. Прямая попытка записать меньший `applied_seq`
(`markSnapshotAppliedInTransaction(…, 1)`) оставляет 5→9→9: `MAX`, а не присваивание. Повторные и
устаревшие DV отвечают **без** пишущей транзакции (быстрый путь по `applied_seq` до `BEGIN`).

### Grep-AC (фактические результаты)

| Проверка | Результат |
| --- | --- |
| `setInterval\|setTimeout` в `src/shared/lib/content/compaction` | 0 совпадений |
| `realtime` в `src/shared/lib/content/compaction` (с учётом регистра) | 0 совпадений |
| импорт `…/realtime` в `src/shared/lib/content` | 0 совпадений |
| `compactWithDurableStateVector` в `src/pages`, `src/entities` | 0 совпадений |
| `withTransactionAsync` в `src` | 0 совпадений |
| колонка `sent` в `yjs_updates`/`notes` | нет (состав колонок проверен тестом) |

Замечание к `realtime`: `Select-String` без `-CaseSensitive` находит `vi.useRealTimers()` в двух
тестовых файлах модуля (это API Vitest, не импорт движка). По смыслу AC — «не импортирует
`shared/lib/realtime`» — совпадений 0; проверка с учётом регистра тоже даёт пусто.

### Гейты

| Команда | Код | Итог |
| --- | --- | --- |
| `npx tsc --noEmit` | 0 | ошибок нет |
| `npx oxlint` | 0 | 0 warnings, 0 errors (256 файлов) |
| `npx steiger ./src` | 0 | No problems found |
| `npx vitest run` | 0 | 84 файла, **973** теста (S5 добавила 45: 40 в 6 новых файлах + 5 в обновлённых S4-файлах) |
| `npm run ci` | 0 | все четыре гейта зелёные |

### Отклонения

1. **«Пустой `diffUpdate`» — не `byteLength === 0`.** На закреплённом `yjs 13.6.33`
   `Y.diffUpdate` полностью покрытого апдейта возвращает канонический пустой update `00 00` (2 байта).
   Поэтому пустота определяется содержимым: `Y.decodeUpdate(diff)` — 0 структур и 0 клиентов delete set
   (`isEmptyUpdate`). Смысл AC3/AC7 сохранён: «в разнице нет ни новых операций, ни удалений».
2. **Новая причина отказа `INVALID_DURABLE_STATE_VECTOR`.** Закрытый набор AC1 предполагал только
   `GENERATION_MISMATCH`, но DV может быть нечитаемым (`Unexpected end of array`). Это отказ без
   записи; превращать его в «пустой DV» значило бы принять решение по мусору. Добавлена в
   `CompactionReason`, покрыта тестом.
3. **`diffUpdate` всегда несёт delete set.** Апдейт, содержащий удаления, не может быть признан
   покрытым строгим критерием — такие строки не компактятся (в этом эпике локальных удалений нет:
   редактора нет). Запись в `deferred-work.md` и открытый вопрос 1.
4. **Защита скомпактированной заметки на один проход бюджета.** Шаг 5 добавляет `noteId` в
   `protectedNoteIds` (вместе с переданными вызывающим): AD-55 такого пункта не содержит, но иначе
   компакция могла бы вытеснить снапшот сразу после подтверждения — «заметка пропала» на ровном
   месте. Открытая заметка и `acked = 0` защищены и без этого (guard'ы E2-S6).
5. **Быстрый путь для повторного DV.** Проверка `maxSeq ≤ applied_seq` выполняется ещё до
   транзакции (и повторяется внутри по актуальному состоянию), чтобы каждый DV не открывал пишущую
   транзакцию ради ответа «делать нечего».
6. **`baseline_commit` оставлен `7a03169`** (правило «не перезаписывать»); фактический diff S5 — от
   `292b4f8` (HEAD после S4).
7. **Общая обвязка тестов** — `compaction/__tests__/support.ts` (документ, DV трёх видов, драйверы-обёртки,
   чтение строк, `runCompaction`). Это не production-код, но он входит в модуль и в grep-AC (оба grep'а
   по нему пусты).
8. **`failingDriver` бросает и на `getAll`:** учёт объёма — это `SELECT`, и проверка «падение учёта
   откатывает компакцию» без этого была бы непроверяемой.
9. **`deferred-work.md`:** запись S4 про продолжение `seq` помечена закрытой (`resolution`), добавлена
   запись про delete set.

### Открытые вопросы

1. **Апдейты с удалениями не компактятся.** `Y.diffUpdate` переносит delete set апдейта независимо от
   state vector, поэтому `DV_DOES_NOT_COVER` для строк с удалениями — навсегда (tail растёт). В этом
   эпике удалений нет; критерий (считать покрытие по структурам и отдельно доказывать DS) нужно выбрать
   вместе с редактором, чтобы не потерять несent-удаление.
2. **`maxSeq` в AC6.** В реализации `maxSeq` — high-water pending (AC2), а не «максимум DV». Поэтому
   устаревший DV при непустом tail даёт `DV_DOES_NOT_COVER`, а не `ALREADY_COMPACTED`; оба варианта —
   no-op без записей, но диагностика различается.
3. **Кто вызывает компакцию в production.** Публичная дверь есть (`content/index.ts`), но композиция
   (DV из движка → вызов) — задача S6: экран открытой заметки и проводка realtime-порта. В S5 вызов не
   подключён ни к одному экрану, как и требует граница стори.
4. **`durationMs` включает открытие базы** (на холодном старте это доминирующая часть). Для гейта это
   не важно, но при сравнении с S2.6 числа несопоставимы напрямую.
5. **Параллельные компакции одной пары.** Очередь писателя сериализует транзакции; второй вызов
   прочитает покрытие до удаления первого и сообщит `deletedRows = 0`; данные не теряются (Yjs
   идемпотентен, `applied_seq` — `MAX`), но числа результата относятся к одному вызову, а не к «итогу
   пары». В production DV приходит из одного движка, поэтому гонки нет.

## Review Triage Log

Ревью проведено инлайном тремя линзами (субагенты на этой глубине делегирования недоступны): Blind
Hunter (дифф 143.1 kB → N = min(floor(√143.1 + 1), 10) = 10 находок), Edge Case Hunter (обход ветвей и
границ изменённых строк) и Verification Gap (поведение → потребитель → тест). Каждая находка проверена
по коду; после патчей гейты перезапущены: `tsc` 0, `oxlint` 0, `steiger` 0, `vitest` 0 — 84 файла /
973 теста, `npm run ci` 0. Итерация ревью — 1.

| № | Находка | Вердикт | Что установлено и куда направлено |
| --- | --- | --- | --- |
| 1 | AC3/AC7 требуют `Y.diffUpdate(...).byteLength === 0`, но на `yjs 13.6.33` полностью покрытый апдейт даёт `00 00` (2 байта) | `high` | Реально: буквальная проверка объявила бы `DV_DOES_NOT_COVER` на полном покрытии, и компакция не работала бы вовсе. **patch** — `isEmptyUpdate` (`Y.decodeUpdate`: 0 структур и 0 клиентов delete set); отклонение 1 в отчёте; тесты покрытия и эквивалентности используют новый критерий. |
| 2 | `diffUpdate` всегда переносит delete set: апдейт с удалением никогда не станет «покрытым» | `medium` | Реально, но в этом эпике локальных удалений нет (редактора нет), а ослабить критерий до «только структуры» значило бы подтвердить несent-удаление. **defer** → `deferred-work.md` + открытый вопрос 1. |
| 3 | Повторный DV открывал пишущую транзакцию ради no-op — очередь писателя занята чужой работой | `medium` | **patch** — быстрый путь `maxSeq ≤ applied_seq` до `BEGIN` (плюс та же проверка внутри транзакции по актуальному состоянию); тест «два DV подряд» фиксирует одну `tx:begin`. |
| 4 | `readSnapshot` читал полный `state` до проверки `applied_seq`: полмегабайта на каждый heartbeat-DV | `medium` | **patch** — сначала `SELECT applied_seq`, байты — только когда есть работа. |
| 5 | Шаг 5 мог вытеснить заметку, которую компакция только что подтвердила (если она самый старый кандидат) | `medium` | **patch** — `noteId` добавляется в `protectedNoteIds` этого прохода; тест «never evicts the note it has just compacted»; отклонение 4. |
| 6 | `INVALID_DURABLE_STATE_VECTOR` — причина, которой нет в закрытом наборе AC1 | `low` | **patch** — набор расширен осознанно: нечитаемый DV не должен трактоваться как «пустой». Отказ без записи, тест есть; отклонение 2. |
| 7 | Verification gap: карантинные строки не проверялись end-to-end (только в чистой функции) | `low` | **patch** — тест «leaves quarantined rows out of the coverage and out of the delete»: `maxSeq` без карантина, строка остаётся `quarantined = 1, acked = 0`. |
| 8 | Verification gap: публичный экспорт `content/index.ts` не проверялся | `low` | **patch** — тест через публичный реэкспорт (barrel): `compactWithDurableStateVector` — функция (AC6 стори требует публичный API). |
| 9 | Verification gap: падение шага 5 (учёт бюджета) не проверялось | `low` | **patch** — инъекция ошибки в `SUM(length(state))`; полный откат. Потребовало научить `failingDriver` бросать и на `getAll` (отклонение 8). |
| 10 | Поле `coveredUpdates` описано как «подтверждено», но на пути `ALREADY_COMPACTED` ничего не подтверждается | `low` | **patch** — комментарий поля уточнён: «сколько строк покрытие считает покрытыми; на COMPACTED — подтверждено». Поведение не менялось. |
| 11 | `markAckedInTransaction` не фильтрует `quarantined`: строка, ушедшая в карантин между чтением и транзакцией, получит `acked = 1` | `low` | Влияния нет: `deleteAckedInTransaction` и `listPending` фильтруют `quarantined = 0`, «подтвердить карантин» ≠ «применить». Отклонено (как S4 finding 16). |
| 12 | Дублирование `SELECT note_generation` в `tail/incoming.ts` и `compaction/compaction.ts` | `low` | Вынос потребовал бы нового файла вне объёма стори; оба — приватные однострочные константы, оба в контентном слое (AD-27). Отклонено. |
| 13 | `seq IN (…, …)` при десятках тысяч строк упирается в лимит переменных SQLite | `low` | Ограничение унаследовано из S4 (`markAcked`/`deleteAcked`), S5 его не ухудшает; батчинг — отдельное решение. Отклонено (как S4 finding 7). |
| 14 | `mergeIntoSnapshotState` бросает Yjs-исключение на испорченном `state` | `low` | Это правильное поведение: транзакция откатывается, «полукомпакции» не остаётся. Проверено тестами отката (общий механизм). Отклонено. |
| 15 | Компакция ставит `last_used_at = now`, хотя открытия не было — LRU-сигнал искажается | `false` | AC4 прямо предписывает `last_used_at = now`; это же защищает только что скомпактированную заметку от вытеснения (находка 5). Отклонено на опровержении. |
| 16 | Параллельные компакции одной пары: второй вызов прочитает покрытие до удаления первого | `low` | Данные не теряются (Yjs идемпотентен, `applied_seq` — `MAX`); числа результата относятся к одному вызову. В production DV идёт из одного движка. Отклонено, отражено в открытом вопросе 5. |
| 17 | `grep-AC` с `realtime` без `-CaseSensitive` находит `vi.useRealTimers()` в тестах | `low` | Буквальное «пусто» недостижимо: это API Vitest, а не импорт движка. Проверка по импортам и с учётом регистра — 0; замечание в отчёте. Отклонено. |
| 18 | Тестовые помощники (`support.ts`, ~500 строк) — «слишком много инфраструктуры на стори» | `false` | Шесть файлов проверяют разные правила одной операции; копия фикстуры в каждом разошлась бы в ожиданиях. Общий модуль дешевле и честнее; оба grep-AC по нему пусты. Отклонено на опровержении. |

Итог: `intent_gap` и `bad_spec` отсутствуют — цикл возврата не требуется; восемь находок исправлены
патчами (включая один `high`), одна переведена в `deferred-work.md`, остальные отклонены с обоснованием
выше. Петля ревью — итерация 1.