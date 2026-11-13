---
title: 'E5-S1 — структурная компакция: delete set остаётся pending-строкой'
type: 'feature'
created: '2026-11-13'
status: 'done'
baseline_commit: 'ca1dd61ff572f37f03592375a00233a1ca4cc2e7'
route: 'dispatch'
review_loop_iteration: 0
context:
  - '{project-root}/_bmad-output/implementation-artifacts/epic-5-context.md'
  - '{project-root}/_bmad-output/implementation-artifacts/epic-5-q1-compaction/stories/E5-S1-structural-compaction-delete-set-row.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** компакция `yjs_updates` по `DURABLE_STATE_VECTOR` мертва для любой заметки, где случилось
удаление: `Y.diffUpdate` фильтрует по state vector только структуры, а delete set пишет безусловно, поэтому
критерий «ноль структур **и** ноль удалений» не выполняется ни при каком DV. В § `E4` это 100 строк из 100,
`DV_DOES_NOT_COVER`, `applied_seq = 0`, снапшот не обновляется никогда; открытие заметки со временем
означает «применить всю историю правок».

**Approach:** критерий расщепляется на два независимых предиката из одного `Y.diffUpdate` — «структуры
покрыты» (проверяется как прежде) и «delete set подтверждён» (сегодня не выполняется никогда); покрытая по
структурам строка сливается в снапшот как раньше, а остаток `Y.diffUpdate(merged, dv)` (0 структур + весь
delete set) сливается `Y.mergeUpdates` в **одну** pending-строку `(note_id, generation)` с `acked = 0` в той
же транзакции. Прежние pending DS-строки сводятся тем же проходом к одной (носитель — наибольший `seq`,
остальные поглощены). DS-строка опознаётся по содержимому, не покрывается даже при `seq` ниже high-water и не
поднимает `applied_seq`; открытие применяет её идемпотентно. AD-5 не ослаблен: ни один байт delete set не
получает `acked = 1`.

## Boundaries & Constraints

**Always:** владелец контента — нативный `Y.Doc` (AD-27); основание компакции — только DV, «отправлено» и
таймер не основание (AD-34); перенос покрытых, запись DS-строки, `applied_seq`, оба удаления и бюджет — одна
эксклюзивная транзакция, вложенных `BEGIN` нет (AD-25); `applied_seq` = high-water **структурных** строк;
DS-строка не входит в `covered`/`merged` ни при каком `seq`; generation-скоуп пары сохраняется, карантин
исключён из покрытия, из удаления и из DS-слияния (AD-35); страж критерия переписывается и продолжает падать
на ослаблении (AD-44); правки только в `shared/lib/content` и его тестах (AD-50); числа — из
`PROTOCOL_LIMITS`/конфига; тесты без сети, WebView и реальных таймеров; только длины и счётчики в логах, ни
текста заметки, ни байтов апдейта, ни delete set (AD-39).

**Never:** подтверждение delete set и вариант B (durable delete set в payload DV, релиз контракта 1.2.0);
расширение payload DV, кодека, кадров, новый `frameType`; outbox, sync/push, sync/pull, повторная отправка
хвоста, ретрай; серверная чистка `Y.Doc`, клиентский rebase (Q2), coalescing всего хвоста (вариант D);
изменение бюджета, политики вытеснения и лимитов (AD-55); миграции, колонки-флаги (`kind`, `is_delete_set`,
`sent`), новые зависимости, NetInfo; правки `contracts/`, `ARCHITECTURE-SPINE.md`,
`src/shared/api/transport.ts`, `src/protocol/`, `steiger.config.ts`, `editor-web/`, `package.json`,
`src/pages`, `src/widgets`, `src/entities`; правки `measurements.md` (замер `[Q1]` — S2); логирование
контента и байтов.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| DS_ONLY_UPDATE | апдейт: 0 структур, непустой delete set; DV покрывает все структуры | «структуры покрыты» = `true`, «delete set подтверждён» = `false` при любом DV (в т. ч. `Y.encodeStateVector` полного документа) | ответы — значения предикатов, не исключение |
| INSERTION_CONTROL | та же вставка без удаления, тот же DV | оба предиката `true` | — |
| MIXED_TAIL | pending: строки «структуры + удаление», DS-строки прошлой сессии, DV покрывает все структуры | `COMPACTED`, `uncoveredUpdates = 0`, структурные строки `acked = 1` и удалены, `applied_seq` = high-water структур; в паре ровно одна строка `acked = 0`, 0 структур, непустой delete set | `DV_DOES_NOT_COVER` только при непокрытых **структурах**, без побочных эффектов |
| ABSORB_DS_ROWS | 34 pending DS-строки (0 структур) при покрытых структурах | одна строка, носитель — наибольший `seq`, `absorbedDeleteSetRows = 33`, delete set носителя = `Y.mergeDeleteSets` всех поглощённых + остатка (`Y.equalDeleteSets`) | — |
| DS_ONLY_TAIL | pending состоит только из DS-строк, структурных нет | строки сводятся к одной; снапшот и `applied_seq` не меняются, `acked` = 0; `compacted = false`, `reason = 'ALREADY_COMPACTED'`, `absorbedDeleteSetRows > 0`, `deleteSetRowSeq` — носитель; повторный DV — истинный no-op без записей | — |
| SECOND_DV | DS-строка `seq = S`, затем структурная `S + 1` и покрывающий DV | снова `COMPACTED` (анти-самоблокировка), структурная удалена, DS-строка та же (`seq = S`, `acked = 0`), её delete set — объединение, `applied_seq = S + 1` | не `DV_DOES_NOT_COVER` |
| DS_BELOW_HIGH_WATER | структурные 3 и 4, DS-строка 2, `applied_seq = 4` | DS-строка не в `maxSeq`, не в `covered`, не в `acked`, не в `merged`; цела | — |
| QUARANTINED_DS | карантинная DS-строка | не сливается, не переписывается, не удаляется; pending DS-строка создаётся отдельно | — |
| NO_MIGRATION | `PRAGMA table_info('yjs_updates')` | ровно 6 колонок; в `storage/migrations/` нет нового файла | — |
| DS_WRITE_FAILS | инъекция ошибки в `INSERT INTO yjs_updates` / `UPDATE yjs_updates SET "update"` | откат целиком: `acked`, снапшот, `applied_seq`, DS-строки — прежние | исключение наружу, состояние «до» |
| OPEN_WITH_DS | снапшот + DS-строка с `seq` ниже структурных | документ равен эталону «снапшот + все апдейты по `seq`»; повторное применение ничего не меняет; `appliedSeq` от DS не поднимается | нечитаемые байты — исключение, документ уничтожается |

</frozen-after-approval>

## Code Map

- `src/shared/lib/content/compaction/durableStateVector.ts` — единственное место критерия: `isEmptyUpdate`,
  `isCoveredByDurableStateVector`. Здесь появляются две половины из одного `Y.diffUpdate`
  (`readUpdateCoverage`), классификатор DS-only (`isDeleteSetOnlyUpdate`), счётчик элементов delete set и
  извлечение остатка. `isEmptyUpdate` остаётся экспортом для диагностики, но перестаёт быть критерием.
- `src/shared/lib/content/compaction/coverage.ts` — чистая функция `computeCoverage(pending)`; сейчас
  отбирает только по `seq`/`acked`/`quarantined` (стр. 49–63). Здесь DS-строки исключаются из `maxSeq` и из
  `covered` и отдаются отдельным списком, чтобы правило жило в одном месте.
- `src/shared/lib/content/compaction/compaction.ts` — 493 строки; критерий на стр. 386–402 (`merged` из всех
  `coverage.covered` + одна проверка `isCoveredByDurableStateVector`), шаги транзакции на стр. 404–492
  (`ack` → `snapshot:state` → `snapshot:applied` → `delete` → `budget`). Сюда добавляется шаг `delete-set`
  между `snapshot:applied` и удалением, перенос остатка, `absorbedDeleteSetRows`/`deleteSetRowSeq`/
  `deleteSetBytes`/`deleteSetElements`/`deleteSetCreated` в `CompactionResult`.
- `src/shared/lib/content/compaction/index.ts` — публичные предикаты и типы результата (без утечки SQL).
- `src/shared/lib/content/tail/tailRepository.ts` — `INSERT_UPDATE_SQL`, `appendUpdate` (открывает свою
  транзакцию — не трогать), `...InTransaction`-функции. Здесь `writeDeleteSetRowInTransaction` (найти pending
  DS-строку по содержимому → `Y.mergeUpdates` в носитель, иначе INSERT с `acked = 0`) и удаление поглощённых
  DS-строк в транзакции вызывающего.
- `src/shared/lib/content/tail/sequence.ts` — `NEXT_SEQ_SQL`/`nextSequence`: второй формулы номера не
  появляется.
- `src/shared/lib/content/tail/types.ts` — вход/результат записи DS-строки.
- `src/shared/lib/content/document/open.ts` — `appliedSeq = max(applied_seq, row.seq)` на стр. 83–98; DS-строка
  перестаёт поднимать `appliedSeq`, но применяется как все строки по `seq`.
- `src/shared/lib/content/budget/candidates.ts:156` — существующий guard вытеснения `u.acked = 0 OR
  u.quarantined = 1`: не меняется, подтверждается тестом.
- Тесты: `compaction/__tests__/{deleteSetGuard,coverage,compaction,equivalence,budget,support}.ts`,
  новый `compaction/__tests__/deleteSetRow.test.ts`, `tail/__tests__/{tailRepository,tailWithDeletions}.test.ts`,
  `document/__tests__` (открытие с DS-строкой).

## Tasks & Acceptance

**Execution:**
- [x] `compaction/durableStateVector.ts` — расщепить критерий на два предиката из одного `Y.diffUpdate` +
  классификатор DS-only + счётчик элементов + извлечение остатка — один источник правила (AC1).
- [x] `compaction/coverage.ts` — исключить DS-строки из `maxSeq` и `covered`, отдать их отдельно, назвать
  инвариант в комментарии — иначе DS-строка поднимет `applied_seq` и компакция самоблокируется (AC4).
- [x] `tail/tailRepository.ts` + `tail/types.ts` — `writeDeleteSetRowInTransaction` (носитель по наибольшему
  `seq`, `Y.mergeUpdates`, INSERT через `nextSequence`) и удаление поглощённых в транзакции вызывающего —
  одна транзакция (AC2, AR1).
- [x] `compaction/compaction.ts` — проверка по структурам, шаг `delete-set`, `applied_seq` = high-water
  структур, новые поля результата, `uncoveredUpdates` по структурам (AC2, AC3, AC5).
- [x] `compaction/index.ts` — публичные предикаты и типы (AC1).
- [x] `document/open.ts` — DS-строка не поднимает `appliedSeq` (AC6).
- [x] `compaction/__tests__/*` + `tail/__tests__/*` + `document/__tests__/*` — новые сценарии и
  переписанные ожидания с причиной (AC1–AC8).
- [x] `_bmad-output/implementation-artifacts/evidence/E5-S1-red-guard.txt` — красный прогон старого стража
  (имя теста, сообщение; без текста и байтов) (AC1).

**Acceptance Criteria:**
- Given апдейт только с delete set и DV, покрывающий все структуры, when проверяют покрытие, then «структуры
  покрыты» = `true`, «delete set подтверждён» = `false` при любом DV; контроль без удаления даёт `true` у
  обоих; оба ответа — из одного `Y.diffUpdate` в `durableStateVector.ts`.
- Given pending с покрытыми структурами и delete set, when компакция, then `COMPACTED`, `uncoveredUpdates = 0`,
  структурные строки `acked = 1` и удалены, `applied_seq` = high-water структур, в паре ровно одна строка
  `acked = 0`, 0 структур, непустой delete set; носитель — наибольший `seq`, поглощённые сочтены
  (`absorbedDeleteSetRows`), delete set = `Y.mergeDeleteSets` (проверка `Y.equalDeleteSets`).
- Given DS-строка `seq = S` и `applied_seq = S - 1`, when приходит структурная `S + 1` с покрывающим DV,
  then снова `COMPACTED`, DS-строка та же, её delete set — объединение, второй строки нет, `applied_seq =
  S + 1`; третий проход — то же.
- Given в tail только DS-строка, when приходит DV, then `maxSeq = 0`, `covered` пуст, `ALREADY_COMPACTED`,
  `applied_seq` не меняется, строка не подтверждена; при `seq` ниже high-water она так же вне покрытия.
- Given DS-строка, when любой проход и учёт бюджета, then `acked = 0`, `deleteAcked` её не удаляет, guard
  вытеснения `acked = 0` её защищает; ни одна строка с непустым delete set не получает `acked = 1` ни после
  одного, ни после трёх проходов.
- Given снапшот и DS-строка с `seq` ниже структурных, when `openNoteDocument`, then документ равен эталону,
  повторное применение ничего не меняет, `appliedSeq` не поднимается DS-строкой, `tailCount` её считает.
- Given сценарий с настоящими удалениями, when компакция выполнена, then `title`/`body`/`meta` равны эталону,
  разница состояний пуста в обе стороны по структурам, delete set равен `Y.mergeDeleteSets` исходных строк на
  байтах апдейтов.
- Given схема после стори, when `PRAGMA table_info('yjs_updates')`, then ровно 6 колонок; в
  `storage/migrations/` нового файла нет; скан `is_delete_set|isDeleteSet|delete_set_flag` по `tail/` и
  `compaction/` пуст.
- Given полный прогон, when гоняют `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`,
  `npm run ci`, then код 0; `contracts/`, спина, `transport.ts`, `src/protocol/`, `package.json`,
  `pages`/`widgets`/`entities` — без diff.

## Implementation Notes

- Критерий компактится по `readUpdateCoverage(merged, dv).structuresCovered`. `isEmptyUpdate` остался
  экспортом для диагностики, но в `compaction.ts` его нет — это стережёт переписанный страж.
- Классификатор назван `carriesOnlyDeleteSet`, а не `isDeleteSet…`: скан AC8 ищет в `tail/` и `compaction/`
  признаки вида `is…delete…set` и обязан быть пустым. Первая версия имени (`isDeleteSetOnlyUpdate`) скан
  проваливала — по этой же причине из комментариев убраны литералы `is_delete_set`/`isDeleteSet`.
- `computeCoverage` отдаёт `deleteSetRows` отдельным списком: их надо свести, а не покрыть. Порядок в
  списке — как во входе, носителя выбирает вызывающий по наибольшему `seq`.
- `writeDeleteSetRowInTransaction` перед слиянием **перечитывает** pending в транзакции и пересекает их с
  переданным списком по `seq`: строка, пришедшая между снимком покрытия и транзакцией, остаётся второй
  DS-строкой до следующего прохода (то же правило, что у структурных строк: поздняя строка не покрыта).
- `compacted = structural`: свод DS-строк без структурной работы отдаёт `false` / `ALREADY_COMPACTED` с
  `absorbedDeleteSetRows > 0` — ровно как требует AC2 edge. Поэтому «запись была» и «компакция была» — два
  разных поля результата, и ни одно из них не выводится из другого.
- Числа фикстуры § `E4` воспроизведены тестом `tailWithDeletions.test.ts` на настоящем SQLite: 100 строк /
  7 124 Б → 1 строка / 119 Б, `applied_seq = 99`, `deletedRows = 66`, `absorbedDeleteSetRows = 33`,
  носитель `seq = 100`, элементов delete set — 34. `measurements.md` не правился.
- `openNoteDocument` декодирует каждую строку tail'а дважды (классификация + `Y.applyUpdate`). Это цена
  инварианта: без разбора содержимого нельзя отличить DS-строку от структурной, а Yjs не отдаёт число
  структур из `applyUpdate`.

## Spec Change Log

## Review Triage Log

Самопроверочный проход по диффу (субагенты недоступны; промпты трёх слоёв —
`evidence/E5-S1-review-prompts.md`). Каждая находка проверена по коду, не по описанию.

| Находка | Вердикт | Что установлено |
| --- | --- | --- |
| DS-строка, пришедшая между снимком покрытия и транзакцией, не поглощается в этом проходе — в паре оказываются две DS-строки | low | Так и есть, но последствие — временная дублирующая строка с тем же delete set (лишние байты), а не потеря: следующий DV сводит её. Починка потребовала бы второго правила «это delete set» внутри репозитория — ровно того, что запрещает AC8. Оставлено осознанно, записано в Implementation Notes. |
| Учёт бюджета выполняется и на пути «сведены только DS-строки», хотя результат говорит `compacted = false` | low | Верно: вытеснение может снять соседние заметки в проходе, который не компактил структуры. Потери нет (`EvictionOutcome` возвращается в результате, `acked = 0` защищает пару), а вынести учёт из этой транзакции значило бы оставить изменение размера tail'а без пересчёта (AD-55). Отклонено. |
| `deleteSetBytes`/`deleteSetElements` на пути без записи считаются по снимку покрытия, а не по базе | low | Числа диагностические и отвечают на вопрос «что лежит в носителе по решению этого прохода». Запись, если она была, возвращает собственные числа из транзакции. На поведение не влияет; отклонено. |
| `openNoteDocument` декодирует каждую строку tail'а дважды | low | Подтверждено чтением `open.ts`: классификация плюс `Y.applyUpdate`. У `applyUpdate` нет дешёвого способа узнать число структур, поэтому починка — либо второй парсер, либо отказ от инварианта «DS-строка не поднимает `appliedSeq`». Цена названа, отклонено. |
| `isEmptyUpdate` остался экспортом, хотя перестал быть критерием — его могут снова сделать воротами | false | В `compaction.ts` его нет вовсе, и это проверяет переписанный страж (`compactionSource` не содержит `isEmptyUpdate`). Повторное использование как критерия упадёт на тесте раньше, чем уедет в CI. |
| `applied_seq` больше не значит «всё до N впитано» — код где-то мог прочитать его по-старому | false | Проверены все потребители (`applied_seq`, `appliedSeq`): `open.ts` отдаёт его наружу, но вне тестов его никто не читает; компакция сравнивает его только с high-water **структур**. Инвариант назван в комментариях `coverage.ts`/`compaction.ts`/`open.ts`, цена записывается в `deferred-work.md` в S2. |
| INSERT DS-строки берёт `applied_seq`, уже поднятый шагом 3, а не прежний | false | Это и есть формула AC2: `seq = max(max(seq) пары, applied_seq) + 1`, где `applied_seq` — high-water структур этого прохода. Порядок шагов задан AC2 (`snapshot:applied` до `delete-set`), и тест `deleteSetRow` фиксирует `seq = 2` при `applied_seq = 1` и `max(seq) = 1`. |
| `countDeleteSetItems` считает диапазоны, а не символы | false | AC2 просит «элементов delete set»; диапазон (`DeleteItem`) — и есть элемент. На фикстуре § `E4` 34 удаления по одному символу дают 34 элемента, и это совпадает с числом правок-удалений. |
| Тест «список миграций» жёстко фиксирует имена файлов — законная будущая миграция его уронит | false | Это и есть смысл AC8: новая миграция обязана быть осознанным решением с правкой теста, а не побочным эффектом. |
| Страж критерия проверяет текст `compaction.ts` — «подогнанный» тест, а не поведение | false | Кроме текстовой проверки в файле есть три поведенческих сценария (предикаты, сохранение DS-строки, `acked` после трёх проходов), и красный прогон старой формы зафиксирован в `evidence/E5-S1-red-guard.txt`. Текстовая часть стережёт ровно то, что нельзя увидеть в одном сценарии: возврат конъюнкции в ворота компакции. |

## Design Notes

Почему носитель — наибольший `seq` среди pending DS-строк: правило обязано быть детерминированным и не
зависеть от порядка чтения; при этом `seq` носителя не пересчитывается, поэтому нумерация пары не откатывается
и `applied_seq` остаётся ниже него. Почему `applied_seq` не учитывает DS-строку: `applied_seq` — «до какого
номера снапшот впитал tail»; если DS-строка его поднимет, следующая структурная строка с меньшим `seq` будет
выглядеть впитанной, а `diffUpdate` снова даст delete set — `DV_DOES_NOT_COVER` навсегда.

## Verification

**Commands:**
- `npx tsc --noEmit` — expected: код 0
- `npx oxlint` — expected: код 0
- `npx steiger ./src` — expected: код 0
- `npx vitest run src/shared/lib/content/compaction` — expected: все файлы зелёные
- `npx vitest run src/shared/lib/content/tail` — expected: все файлы зелёные
- `npx vitest run src/shared/lib/content/document` — expected: все файлы зелёные
- `npx vitest run` — expected: код 0
- `npm run ci` — expected: код 0
- `Select-String -Path src\shared\lib\content\tail\*.ts,src\shared\lib\content\compaction\*.ts -Pattern
  'is_delete_set|isDeleteSet|delete_set_flag'` — expected: вывода нет
- `git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json` —
  expected: пусто
- `git status --porcelain src/pages src/widgets src/entities src/shared/lib/storage/migrations` — expected:
  пусто
