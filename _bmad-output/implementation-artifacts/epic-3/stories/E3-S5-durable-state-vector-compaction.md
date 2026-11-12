---
story: E3-S5
epic: 3
title: "Компакция по DURABLE_STATE_VECTOR — покрытие на момент получения, acked = 1 до переноса в снапшот, без таймера"
status: ready-for-dev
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

- [ ] `coverage.ts`: high-water `maxSeq` на момент DV, отбор покрытых непустых некарантинных строк.
- [ ] `durableStateVector.ts`: валидация DV, `Y.diffUpdate(pendingMerged, dv)` → пусто/непусто, типизированные причины.
- [ ] `compactWithDurableStateVector`: порядок «acked → снапшот → applied_seq → удаление» в одной транзакции.
- [ ] Отказ `DV_DOES_NOT_COVER` без побочных эффектов; откат транзакции при инъектированной ошибке.
- [ ] Идемпотентность: повторный DV, DV с `maxSeq ≤ applied_seq`, два DV подряд.
- [ ] Эквивалентность документа после компакции (`title`/`body`/`meta`, `diffUpdate` в обе стороны).
- [ ] Учёт бюджета в транзакции, защита открытой заметки и `acked = 0`.
- [ ] Тест-замер `[S3.3]` + раздел S3.3 в `measurements.md`.
- [ ] Гейты 0 и grep-AC; отчёт по стори; коммит `feat(E3-S5): …`.

## Отчёт по сборке

_Заполняется сборщиком._ Обязательно: числа `[S3.3]` (апдейты/байты до и после, `applied_seq`, длительность),
чем доказан порядок шагов и откат, как проверено «апдейт после DV не покрыт», что показал тест эквивалентности,
что показали grep-AC, отклонения, открытые вопросы.
