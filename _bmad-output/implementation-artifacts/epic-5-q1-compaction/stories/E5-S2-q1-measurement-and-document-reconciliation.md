---
story: E5-S2
epic: E5
title: "Замер [Q1] и согласование документов"
status: done
baseline_commit: 6684a7531ddad2a28bbbfb5a20d914c260290bad
depends_on: [E5-S1]
ad: [AD-34, AD-44, AD-39, AD-15, AD-26]
requirements: [FR8, FR9, FR10, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR9, NFR10, AR4, AR5, AR6, AR10]
---

# E5-S2 — Замер `[Q1]` и согласование документов

## Цель

Дать Q1 приёмочное число на **той же** фикстуре, что § `E4`, и привести документы в согласие с поправкой
AD-34. Замер: `bodyBudget` (seed `20261113`, закреплённый `clientID` `0x7fffffff`), 100 КиБ текста,
100 правок по одной транзакции, каждая третья — удаление символа (34 удаления), настоящая SQLite,
фейковый сокет, DV, покрывающий все структуры. Числа «до» обязаны совпасть с § `E4` побайтово (это
встроенная проверка, что фикстура и сценарий те же), числа «после» — стать первым приёмочным ответом на
вопрос «сколько строк и байт остаётся». Документы: AR4 в E4 помечается переоткрытым, Q1 в E3H-решениях —
перекрытым, производная `Architecture.md` перегенерируется из спины (не правится вручную), `deferred-work.md`
получает `resolution` и новые записи.

Стори не меняет продуктовый код: механизм сделан в S1. Единственная правка кода — тест-замер `[Q1]`.

## User story

Как команда, которая только что переписала критерий компакции, я хочу увидеть на той же фикстуре, что и
первое число Q1, что хвост из 100 строк с удалениями действительно сжимается до одной и что `applied_seq`
снова растёт, — и хочу, чтобы документы в репозитории больше не утверждали обратное.

## Acceptance Criteria

**AC1 — Замер `[Q1]`: приёмочные числа на фикстуре § `E4`.**
**Given** фикстура § `E4` (`buildBodyBudgetBlocks`, seed `20261113`, 100 КиБ = 102 400 Б текста,
`createBodyBudgetDocument` с закреплённым `clientID` `0x7fffffff`, зеркало с `clientID` 9001),
100 правок по одной транзакции, каждая третья — удаление (`DELETE_EVERY = 3`, 34 удаления), настоящий
`openTestDatabase`, фейковый сокет (`send: () => true`),
**When** прогоняют замер и затем компакцию по DV, который покрывает **все** структуры,
**Then** печатается ровно одна строка `[Q1] {…}` с числами: `bodyKib`, `blocks`, `documentBytes`, `edits`,
`deleteEvery`, `deleteEdits`, `firstDeleteSetRowBefore`, `rowsBefore`, `rowsWithDeleteSetBefore`,
`rowsStructsBefore`,
`rowsDeleteSetOnlyBefore`, `tailBytesBefore`, `compactionReason`, `coveredUpdates`, `deletedRows`,
`absorbedDeleteSetRows`, `appliedSeqBefore`, `appliedSeqAfter`, `rowsAfter`, `rowsWithDeleteSetAfter`,
`dsStructs`, `dsDeleteSetClients`, `dsAcked`, `dsSeq`, `tailBytesAfter`, `openTailCountBefore`,
`openTailCountAfter`, `openMsMedianBefore`, `openMsMedianAfter`, `controlRowsAfter`,
**And** числа «до» совпадают с § `E4` **точно**: `rowsBefore = 100`, `rowsWithDeleteSetBefore = 100`,
`tailBytesBefore = 7124` (71,24 Б на строку), `firstDeleteSetRowBefore = 1`,
**And** в этом же прогоне видно, что 34 строки — чистые удаления: `rowsDeleteSetOnlyBefore = 34`,
`rowsStructsBefore = 66`,
**And** после компакции: `compactionReason = 'COMPACTED'`, `coveredUpdates = 66`, `deletedRows = 66`,
`absorbedDeleteSetRows = 33`, `rowsAfter = 1`, `dsAcked = 0`, `dsStructs = 0`,
`dsDeleteSetClients > 0`, `appliedSeqAfter = 99`, `tailBytesAfter` > 0,
**And** `appliedSeqAfter` — это high-water **структурных** строк, а не последний `seq`: сотая правка сессии
— удаление (`index 99 % 3 === 0`), поэтому 99, и это записано в разделе чисел отдельной строкой (иначе
«ожидание 100» из записки Q1 было бы неверным),
**And** `openTailCountBefore = 100` и `openTailCountAfter = 1` (до компакции открытие применяет 100 строк
tail'а, после — снапшот и одну DS-строку), `openMsMedianBefore`/`openMsMedianAfter` — медианы 5 прогонов,
помечены как хостовые числа без порога,
**And** контроль без удалений в том же файле по-прежнему даёт `controlRowsAfter = 0` (компакция выполнена,
удалено 100),
**And** если любое из ожидаемых чисел не совпало — стори **останавливается** и сообщает расхождение, а не
подгоняет AC (числа «до» — это § `E4`, они не предмет переговоров).

**AC2 — `measurements.md`: новый раздел, старые не переписаны.**
**Given** `_bmad-output/implementation-artifacts/measurements.md`,
**When** добавляют раздел `[Q1]` (например `## Q1 — структурная компакция хвоста с удалениями (2026-11-13)`),
**Then** в нём есть: стенд (Windows, Node `v22.23.4`, `yjs` `13.6.33`, настоящий SQLite, без сети,
staging и устройства), дословная команда запуска теста-замера, таблица чисел «до/после», строка про
`applied_seq = 99` с объяснением, что high-water считается по структурам, строка про
`absorbedDeleteSetRows = 33` и «что этот раздел не доказывает» (устройство; входящие строки второго
клиента; стоимость DS на длинной истории; что удаление доехало до сервера),
**And** `git diff --numstat` по файлу даёт **0** в колонке удалений: § `G.1`, § `E4`, § `E4-S5`, § `E3H.5`
и остальные разделы не переписаны,
**And** в логе теста и в разделе нет ни текста заметки, ни байтов апдейта, ни delete set, ни base64 (AD-39).

**AC3 — AR4 в `epic-4-editor/PRD.md` и `epics.md` помечен переоткрытым.**
**Given** `_bmad-output/planning-artifacts/epic-4-editor/PRD.md` (AR4: «компакция не меняется, критерий
„0 структур и 0 удалений“ остаётся») и `epic-4-editor/epics.md` (AR4 там же),
**When** их читают после S2,
**Then** рядом с AR4 стоит пометка: критерий **осознанно переоткрыт** поправкой AD-34 от 2026-11-13 (Q1,
вариант A) и заменён ею; действующая формулировка — в спине и в `epic-5-q1-compaction/epics.md`,
**And** исходный текст AR4 сохранён как есть (история не переписывается), `git diff --numstat` по обоим
файлам даёт **0** удалений,
**And** пометка не превращает E4 в «незакрытый»: она говорит только о том, что одно требование E4
переоткрыто и закрыто другим эпиком,
**And** Приложение B п. 4 того же `epics.md` (порог переоткрытия Q1) **не** переписывается: это запись
состояния на момент E4; действующим считается пометка к AR4 и `epic-5-q1-compaction/epics.md`.

**AC4 — Q1 в `epic-3-hardening/decisions.md` помечен перекрытым.**
**Given** `_bmad-output/planning-artifacts/epic-3-hardening/decisions.md`, строка Q1 («A сейчас. Строку с
delete set не схлопывать… B не в этом эпике»),
**When** её читают после S2,
**Then** рядом (или отдельным разделом «Перекрыто») сказано: решение Q1 перекрыто поправкой AD-34
(2026-11-13) и реализовано эпиком E5; вариант, выбранный тогда («не схлопывать»), заменён структурной
компакцией с сохранением delete set одной строкой,
**And** сам текст Q1, его обоснование и триггер переоткрытия сохранены (0 удалений по `git diff --numstat`),
**And** пометка называет, что осталось верным из прежнего решения: state vector не доказывает удаление,
контракт не трогается, вариант B не в этом эпике.

**AC5 — Производная `Architecture.md` перегенерирована из спины.**
**Given** `_bmad-output/planning-artifacts/Architecture.md` (`derived: true`, `derivedFrom` — спина;
прежняя версия от 2026-11-11, без поправки AD-34 и в двойной кодировке: 66 359 Б, `РЎ`/`вЂ` в каждой
русской строке),
**When** её перегенерируют **командой**, а не правкой вручную,
**Then** тело файла содержит спину дословно
(`[System.IO.File]::ReadAllText($derived).Contains([System.IO.File]::ReadAllText($spine))` → `True`),
включая блок «Поправка 2026-11-13 (Q1) — структурная компакция»,
**And** `derived: true` и `derivedFrom` указывают на
`architecture/architecture-notespaces-app-2026-11-11/ARCHITECTURE-SPINE.md`,
**And** файл читается как UTF-8 без двойного перекодирования: `Select-String -Pattern 'РЎ|вЂ'` не находит
ничего, а `Select-String -Pattern 'Поправка 2026-11-13'` находит строку — то есть кириллица в файле
нормальная, а не `РџСЂРѕРёР·РІРѕРґРЅС‹Р№` (замечание стенда: `Get-Content` в PowerShell 5.1 показывает
BOM-less UTF-8 как кракозябры и для заведомо исправных файлов репозитория, поэтому проверка кодировки —
`Select-String`/`[System.IO.File]::ReadAllText`, а не `Get-Content`),
**And** команда перегенерации записана в отчёте стори и в разделе файла «Проверка»; повторный прогон даёт
тот же файл байт-в-байт (проверяется сравнением `Get-FileHash` до и после второго прогона),
**And** в отчёте названо, чем прежняя версия отличалась: дата (2026-11-11 против 2026-11-13), отсутствие
поправки AD-34, двойная кодировка; и что руками она не правилась.

**AC6 — `deferred-work.md`: `resolution` и что осталось.**
**Given** `_bmad-output/implementation-artifacts/deferred-work.md`,
**When** его читают после S2,
**Then** запись от `spec-e4-s6-epic-acceptance-and-report.md` про хвост с локальными удалениями имеет
`resolution:` — закрыто в E5-S1/S2, с числом § `[Q1]` (100 строк / 7 124 Б → 1 строка, `applied_seq = 99`)
и указанием, что подтверждение удаления остаётся за вариантом B,
**And** добавлены записи о том, что осталось: (а) удаление не подтверждается никогда до смены generation
или варианта B; (б) `applied_seq` больше не означает «всё до N впитано» — DS-строка не входит в покрытие,
и это надо помнить при чтении этого поля; (в) стоимость DS-строки на длинной истории (тысячи удалений) и
потолок для неё не измерены,
**And** `git diff --numstat` даёт 0 удалений (записи только добавляются, формат файла сохранён).

**AC7 — Честность границ: Q1 не объявлен закрытым целиком.**
**Given** итоговый отчёт стори и раздел § `[Q1]`,
**When** их читают,
**Then** нигде не сказано, что «удаления теперь подтверждаются» или «Q1 закрыт полностью»: сказано, что
структуры впитываются, delete set живёт одной pending-строкой до смены generation, а доказательства
доставки удаления по-прежнему нет,
**And** вариант B (durable delete set в payload `DURABLE_STATE_VECTOR`, релиз контракта 1.2.0) назван как
продолжение и **не** реализован,
**And** контракт 1.1.0 не тронут: `git diff --stat -- contracts` пуст.

**AC8 — Гейты и границы.**
**Given** полный прогон,
**When** гоняют гейты,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** `contracts/`, `ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts`, `src/protocol/`,
`package.json` — без diff,
**And** продуктовый `src/` не менялся: `git status --porcelain src` показывает только новый файл
теста-замера (и ни одной правки существующих файлов),
**And** `src/pages`, `src/widgets`, `src/entities`, `src/shared/lib/storage/migrations` — без diff.

## Файлы/пути

- `src/shared/lib/content/tail/__tests__/q1StructuralCompaction.test.ts` — новый тест-замер `[Q1]`
  (фикстура `src/test/fixtures/bodyBudget.ts`, сценарий сессии как в `tailWithDeletions.test.ts`,
  компакция `compactWithDurableStateVector`, открытие `openNoteDocument`); единственная правка кода в стори.
- `_bmad-output/implementation-artifacts/measurements.md` — новый раздел § `[Q1]`; старые не переписываются.
- `_bmad-output/planning-artifacts/epic-4-editor/PRD.md` — пометка к AR4 (переоткрыт поправкой AD-34).
- `_bmad-output/planning-artifacts/epic-4-editor/epics.md` — та же пометка к AR4.
- `_bmad-output/planning-artifacts/epic-3-hardening/decisions.md` — пометка к Q1 (перекрыт AD-34 / E5).
- `_bmad-output/planning-artifacts/Architecture.md` — перегенерация из спины (не ручная правка).
- `_bmad-output/implementation-artifacts/deferred-work.md` — `resolution` + три новые записи.
- `_bmad-output/implementation-artifacts/epic-5-q1-compaction/` — отчёт стори (если ведётся отдельным файлом).

## Проверка

Замер и точечные прогоны:

```text
npx vitest run src/shared/lib/content/tail/__tests__/q1StructuralCompaction.test.ts
npx vitest run src/shared/lib/content/tail
npx vitest run src/shared/lib/content/compaction
```

Перегенерация производной `Architecture.md` (выполнять из корня репозитория; команда — единственный способ
править файл, у которого `derived: true`):

```powershell
$spine = '_bmad-output\planning-artifacts\architecture\architecture-notespaces-app-2026-11-11\ARCHITECTURE-SPINE.md'
$target = '_bmad-output\planning-artifacts\Architecture.md'
$header = @"
---
type: architecture
status: final
project: notespaces-app
derived: true
derivedFrom: "architecture/architecture-notespaces-app-2026-11-11/ARCHITECTURE-SPINE.md"
---

<!-- PRODUCTION NOTE: производный артефакт. Ниже — точная копия ARCHITECTURE-SPINE.md,
     подготовленная как Architecture.md для процесса нарезки стори. Источник истины —
     ARCHITECTURE-SPINE.md (и ARCHITECTURE-RATIONALE.md, OPEN-QUESTIONS.md рядом с ним).
     При расхождении побеждает spine. -->

"@
$spineRaw = [System.IO.File]::ReadAllText((Resolve-Path $spine))
[System.IO.File]::WriteAllText((Join-Path (Get-Location) $target), $header + $spineRaw, (New-Object System.Text.UTF8Encoding($false)))
```

Проверка производной (первая команда обязана дать `True`; вторая — ничего не найти, то есть двойной
кодировки нет; третья — `True`, то есть поправка AD-34 в теле есть):

```powershell
$spine = '_bmad-output\planning-artifacts\architecture\architecture-notespaces-app-2026-11-11\ARCHITECTURE-SPINE.md'
$target = '_bmad-output\planning-artifacts\Architecture.md'
[System.IO.File]::ReadAllText((Resolve-Path $target)).Contains([System.IO.File]::ReadAllText((Resolve-Path $spine)))
Select-String -Path $target -Pattern 'РЎ|вЂ'
Select-String -Path $target -Pattern 'Поправка 2026-11-13 \(Q1\) — структурная компакция' -Quiet
```

Повторяемость (хеш до и после второго прогона команды перегенерации обязан совпасть):

```powershell
Get-FileHash '_bmad-output\planning-artifacts\Architecture.md' -Algorithm SHA256 | Select-Object -ExpandProperty Hash
```

Документы и «история не переписана» (вторая колонка `numstat` — удаления — обязана быть `0`):

```text
git diff --numstat -- _bmad-output/implementation-artifacts/measurements.md
git diff --numstat -- _bmad-output/planning-artifacts/epic-4-editor/PRD.md _bmad-output/planning-artifacts/epic-4-editor/epics.md
git diff --numstat -- _bmad-output/planning-artifacts/epic-3-hardening/decisions.md
git diff --numstat -- _bmad-output/implementation-artifacts/deferred-work.md
```

Пометки на месте:

```text
Select-String -Path _bmad-output\planning-artifacts\epic-4-editor\PRD.md -Pattern 'AR4' -Context 0,3
Select-String -Path _bmad-output\planning-artifacts\epic-3-hardening\decisions.md -Pattern 'Q1' -Context 0,2
Select-String -Path _bmad-output\implementation-artifacts\deferred-work.md -Pattern 'resolution:'
```

Гейты и границы:

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run
npm run ci
git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json src/pages src/widgets src/entities src/shared/lib/storage/migrations
git status --porcelain src/shared/lib/storage/migrations src/protocol contracts ARCHITECTURE-SPINE.md package.json src/shared/api/transport.ts src/pages src/widgets src/entities
git status --porcelain src
```

## Вне объёма

Замер на устройстве (`emulator-5554`) и время открытия при хвосте в сотни строк на телефоне. Замер
входящих строк второго клиента. Стоимость DS-строки на 5 000 удалений и потолок для неё. Вариант B и
контракт 1.2.0. Правка `ARCHITECTURE-SPINE.md` (поправка AD-34 там уже есть — в этом эпике она не
переписывается). Переписывание истории AR4/Q1 по существу. Изменение продуктового кода, миграции,
зависимости, `pages`/`widgets`/`entities`. Логирование контента, байтов апдейтов и delete set.

## Ссылки на AD

- AD-34 (поправка 2026-11-13, Q1) — нормативная формулировка, которую этот замер доказывает числом;
  «Границы»: контракт 1.1.0 не меняется, носитель доказательства для delete set — отдельное будущее решение.
- AD-44 — conformance как часть готовности: замер — часть доказательства, а не приложение к нему.
- AD-39 — наблюдаемость без секретов и контента: в замере только длины и счётчики.
- AD-15 — контракты как релизы: 1.1.0 пинится, вариант B — только следующий релиз.
- AD-26 — `notes.title` пишется единственным писателем; замер его не трогает.
- AD-25 — одна транзакция: замер проверяет существующее поведение, новых транзакций не вводит.

## Задачи (чеклист)

- [x] Тест-замер `[Q1]` печатает числа § `E4` «до» точно (100 строк / 7 124 Б / 100 из 100 / 34 DS-only).
- [x] После компакции: 1 строка, `acked = 0`, 0 структур, `applied_seq = 99`, удалено 66, поглощено 33.
- [x] Контроль без удалений: 0 строк; время открытия записано как хостовое число.
- [x] `measurements.md`: новый раздел `[Q1]`, 0 удалений в `numstat`, старые разделы не переписаны.
- [x] AR4 в E4 PRD и `epics.md` помечен переоткрытым; исходный текст цел.
- [x] Q1 в `epic-3-hardening/decisions.md` помечен перекрытым; исходный текст цел.
- [x] `Architecture.md` перегенерирована из спины, содержит поправку AD-34, читается как UTF-8, хеш
      повторяется, команда записана.
- [x] `deferred-work.md`: `resolution` + три записи о том, что осталось.
- [x] Границы: контракт, spine, `transport.ts`, `src/protocol/`, `package.json`, миграции без diff;
      продуктовый `src/` без diff, кроме теста-замера.
- [x] Гейты 0. Коммит `feat(E5-S2): …` делает разработчик стори.

## Отчёт по сборке

Дата: 2026-11-13/14. Baseline: `715dbb19de21db9a84d7a397ec859c60483988ae` (E5-S1). Спека сборки:
`_bmad-output/implementation-artifacts/spec-e5-s2-q1-measurement-and-document-reconciliation.md`.
Контекст эпика: `_bmad-output/implementation-artifacts/epic-5-context.md`.

### Что изменено

**Тест-замер `[Q1]` — единственная правка кода.** Новый файл
`src/shared/lib/content/tail/__tests__/q1StructuralCompaction.test.ts`: та же фикстура, что § `E4`
(`buildBodyBudgetBlocks(102 400, 20261113)`, `createBodyBudgetDocument` с закреплённым `clientID`
`0x7fffffff`, зеркало `clientID` 9001), те же 100 правок по одной транзакции, каждая третья — удаление
(`index % 3 === 0`, 34 удаления), тот же DV (`Y.encodeStateVector` документа со всеми правками), настоящий
SQLite и фейковый сокет. Печатается **одна** строка `[Q1] {…}` с числами «до/после», носителем, временем
открытия (медиана 5 прогонов) и контролем без удалений. Числа «до» не только печатаются, но и
**утверждаются** (`100` строк, `7 124` Б, delete set в каждой строке, первая — 1-я, `34` чистых удаления,
`66` структурных): если фикстура или сценарий разойдутся с § `E4`, тест падает раньше, чем число попадёт в
`measurements.md`. В выводе нет ни текста заметки, ни байтов апдейта, ни base64 (AD-39).

**`measurements.md` — новый раздел `## Q1 — структурная компакция хвоста с удалениями (2026-11-13/14)`**
со стендом, дословной командой, таблицей «до/после», объяснением `applied_seq = 99`, отдельным абзацем о
смене смысла `applied_seq`, разбором `absorbedDeleteSetRows = 33` и 34 элементов delete set, абзацем о
редкости ветки INSERT и списком «что этот раздел не доказывает». Старые разделы (§ `S1–S3.4`, `G.1`,
`E3H.*`, `E4-S1…S5`, `E4`) не переписаны.

**Согласование документов — только пометки, история цела.** В `epic-4-editor/PRD.md` (после AR4) и
`epic-4-editor/epics.md` (после AR4) добавлен абзац «Пометка E5-S2»: AR4 **осознанно переоткрыт** поправкой
AD-34 от 2026-11-13 (Q1, вариант A) и заменён ею, действующая формулировка — в спине и в
`epic-5-q1-compaction/epics.md`; Приложение B п. 4 не переписывается. В `epic-3-hardening/decisions.md`
добавлены строка `Q1 ↗` рядом с прежним решением и отдельный раздел «Перекрыто: Q1» — с указанием, что
осталось верным (state vector не доказывает удаление, контракт 1.1.0 не трогается, вариант B не в этом
эпике). В `deferred-work.md` две записи про DV/удаления (`spec-e3-s5-…`, `spec-e4-s6-…`) получили
`resolution:`, и добавлены четыре записи о том, что осталось.

### Числа `[Q1]`

| Метрика | До | После |
| --- | --- | --- |
| Строк в `yjs_updates` | **100** | **1** |
| Байт хвоста | **7 124** (71,24 Б на строку) | **119** |
| Строк с delete set | 100 из 100 (первая — 1-я) | 1 (носитель) |
| Чистых удалений / структурных | **34 / 66** | 1 / 0 |
| Исход компакции | — | `COMPACTED`, непокрытых **0**, покрыто **66**, удалено **66** |
| `applied_seq` | **0** | **99** (high-water **структурных** строк: сотая правка — удаление) |
| `absorbedDeleteSetRows` | — | **33** (34 прежние DS-строки минус носитель) |
| Носитель | — | `seq = 100`, `acked = 0`, 0 структур, 1 клиент delete set, **34** элемента, 119 Б, создан заново — нет |
| Открытие: строк tail'а / медиана 5 прогонов | 100 / 12,754 и 12,111 мс | 1 / 0,514 и 0,499 мс |
| Контроль без удалений | 100 строк | **0** строк (`COMPACTED`, удалено 100, `deleteSetRowSeq = null`) |

Два прогона подряд совпали по всем размерам и счётчикам; времена открытия — нет (хостовые числа, порог не
вводится). Ветка INSERT в замере не срабатывала: в реальной сессии удаление само становится носителем.

### `Architecture.md`: как перегенерирован и чем доказана воспроизводимость

Файл `derived: true`, поэтому правился **только** командой из «Проверки» стори (две строки шапки — источник
и дата — фиксированы, остальное — дословная копия спины):

```powershell
$spine = '_bmad-output\planning-artifacts\architecture\architecture-notespaces-app-2026-11-11\ARCHITECTURE-SPINE.md'
$target = '_bmad-output\planning-artifacts\Architecture.md'
$header = @"
---
type: architecture
status: final
project: notespaces-app
derived: true
derivedFrom: "architecture/architecture-notespaces-app-2026-11-11/ARCHITECTURE-SPINE.md"
derivedAt: "2026-11-14"
---

<!-- PRODUCTION NOTE: производный артефакт. Ниже — точная копия ARCHITECTURE-SPINE.md,
     подготовленная как Architecture.md для процесса нарезки стори. Источник истины —
     ARCHITECTURE-SPINE.md (и ARCHITECTURE-RATIONALE.md, OPEN-QUESTIONS.md рядом с ним).
     При расхождении побеждает spine. -->

"@
$spineRaw = [System.IO.File]::ReadAllText((Resolve-Path $spine))
[System.IO.File]::WriteAllText((Join-Path (Get-Location) $target), $header + $spineRaw, (New-Object System.Text.UTF8Encoding($false)))
```

Доказательства (все — командами из «Проверки»):

- `[System.IO.File]::ReadAllText($target).Contains([System.IO.File]::ReadAllText($spine))` → **`True`**
  (тело содержит спину дословно, включая блок «Поправка 2026-11-13 (Q1) — структурная компакция»);
- `Select-String -Path $target -Pattern 'РЎ|вЂ'` → **вывода нет** (двойного перекодирования нет);
  `Select-String -Pattern 'Поправка 2026-11-13 \(Q1\) — структурная компакция' -Quiet` → **`True`**;
- **два прогона** команды подряд → один и тот же SHA-256:
  **`CCCB87827EDE9E260DDFD4E16671F5EE6BCED91C1A9B26BD21F63486FF8089EB`** (71 629 Б), SHA-256 спины —
  `0F1C1F237358B67EBDD625BFD3A50FAA113D8ACF82BC0C71BAD68C177999E599`;
- `derived: true` и `derivedFrom: "architecture/architecture-notespaces-app-2026-11-11/ARCHITECTURE-SPINE.md"`
  на месте, спине добавлено только `derivedAt: "2026-11-14"` (фиксированная строка, не `Get-Date`, поэтому
  повторяемость не ломается);
- `git diff --stat -- _bmad-output/planning-artifacts/architecture` пуст: спина не тронута.

Чем прежняя версия отличалась: дата (`updated: "2026-11-11"` против `2026-11-13`), отсутствие поправки
AD-34 (`+7` строк поправки) — и всё. **Двойной кодировки в закоммиченной версии не было**: проверка дала
`0` вхождений `РЎ`, `вЂ`, `Ð`, `Ñ`, `â€`, файл читается как чистый UTF-8. Руками файл не правился ни разу:
единственный способ его изменения — команда выше.

### Согласование: 0 удалений по `git diff --numstat`

```text
106  0  _bmad-output/implementation-artifacts/measurements.md
 10  0  _bmad-output/planning-artifacts/epic-4-editor/PRD.md
  8  0  _bmad-output/planning-artifacts/epic-4-editor/epics.md
 29  0  _bmad-output/planning-artifacts/epic-3-hardening/decisions.md
 18  0  _bmad-output/implementation-artifacts/deferred-work.md
```

### Гейты (все код 0)

```text
npx tsc --noEmit               0
npx vitest run …q1StructuralCompaction.test.ts   1 файл / 1 тест, строка [Q1] напечатана
npx vitest run src/shared/lib/content/tail        все файлы зелёные
npx vitest run src/shared/lib/content/compaction  все файлы зелёные
npx oxlint                     0 (0 warnings, 0 errors; 340 файлов, 97 правил)
npx steiger ./src              0 (No problems found)
npx vitest run                 124 файла, 1352 теста — все зелёные
npm run ci                     0
git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol steiger.config.ts package.json src/pages src/widgets src/entities src/shared/lib/storage/migrations editor-web   пусто
git status --porcelain src     ?? src/shared/lib/content/tail/__tests__/q1StructuralCompaction.test.ts
```

Было 123 файла / 1351 тест (после S1), стало 124 / 1352: **+1** файл, **+1** тест — замер `[Q1]`.

### Отклонения от стори и решения по ходу

1. **Раздел `[Q1]` вставлен перед § `E4`, а не в конец файла.** `measurements.md` заканчивается **без
   завершающего перевода строки**, поэтому добавление в самый конец превращало последнюю строку § `E4` в
   «удалённую + добавленную»: первый прогон дал `106 1` в `numstat`, что нарушает AC2. Вставка перед
   заголовком § `E4` (граница разделов, ни одна старая строка не тронута) даёт `106 0`; причина названа в
   самом разделе и в спеке.
2. **В шапку производной добавлено `derivedAt: "2026-11-14"`** сверх шаблона команды: AC5 требует дату в
   шапке, а `derivedFrom` даёт только источник.
3. **Двойная кодировка `Architecture.md` не воспроизвелась** — версия в HEAD читается как чистый UTF-8 и
   была устаревшей только по содержанию (2026-11-11, без AD-34). Двойное перекодирование есть в
   `src/shared/api/transport.ts` и `src/test/database.ts`; они вне объёма и не тронуты.
4. **`appliedSeqBefore` в замере — `applied_seq` снапшота (0), а не `appliedSeq` открытия (99).** AC
   спрашивает состояние снапшота «до»; чтобы смыслы не смешивались, `tailCount` и время открытия вынесены
   в отдельные поля.
5. **Новый скрипт в `scripts/` не заводился** — воспроизводимость доказана одной командой (детерминированная
   запись UTF-8 без BOM). Сторi разрешает скрипт только если без него воспроизводимость не доказать; здесь
   доказана без него.
6. **Ревью-слои не запускались субагентами** (глубина делегирования исчерпана): вместо запуска —
   самопроверочный проход по диффу, находки в `## Review Triage Log` спеки S2.

### Открытые вопросы

1. **Вариант B (durable delete set, контракт 1.2.0)** — не реализован: удаление не подтверждается никогда до
   смены generation. Это единственный способ снять DS-строку и единственный ответ на «дошло ли удаление».
2. **`applied_seq` сменил смысл** — «структуры до N», а не «всё до N»; запись в `deferred-work.md` есть,
   публичного переопределения для остального кода нет.
3. **Стоимость DS-строки на длинной истории** — 119 Б и 34 элемента здесь; тысячи удалений и потолок не
   измерялись.
4. **Устройство** — время открытия при хвосте в сотни строк на `emulator-5554` не мерилось: числа хостовые.
5. **Входящие строки второго клиента** — в фикстуре § `E4` их не было; отдельный прогон, не этот эпик.
