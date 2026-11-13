---
title: 'E5-S2 — замер [Q1] и согласование документов'
type: 'feature'
created: '2026-11-13'
status: 'done'
baseline_commit: '715dbb19de21db9a84d7a397ec859c60483988ae'
route: 'dispatch'
review_loop_iteration: 0
context:
  - '{project-root}/_bmad-output/implementation-artifacts/epic-5-context.md'
  - '{project-root}/_bmad-output/implementation-artifacts/epic-5-q1-compaction/stories/E5-S2-q1-measurement-and-document-reconciliation.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Q1 («что делать с хвостом, в котором есть удаления») получил решение — поправку AD-34 — и
механизм (E5-S1), но у вопроса нет **приёмочного числа**: § `E4` `measurements.md` хранит только отказ
(`DV_DOES_NOT_COVER`, 100 строк / 7 124 Б, `applied_seq = 0`), а число модели в записке Q1 получено на
другой фикстуре. Одновременно в репозитории остались три утверждения, которые поправка отменила: AR4 в
`epic-4-editor/PRD.md` и `epics.md` («критерий не меняется»), решение Q1 в `epic-3-hardening/decisions.md`
(«строку с delete set не схлопывать») и производная `Architecture.md` (`derived: true`, версия 2026-11-11 без
поправки). Читатель берёт их за действующие.

**Approach:** снять замер `[Q1]` **на той же фикстуре, что § `E4`** (`bodyBudget`, seed `20261113`, 100 КиБ,
100 правок, каждая третья — удаление, закреплённый `clientID`), записать числа в новый раздел
`measurements.md` и привести документы в согласие **пометками**, не переписывая историю: AR4 — переоткрыт
поправкой AD-34 и реализован эпиком E5; Q1 в E3H-решениях — перекрыт; `Architecture.md` перегенерируется
**командой** из спины (не ручной правкой); `deferred-work.md` получает `resolution` двум записям про DV и
удаления и новые записи о том, что осталось. Продуктовый код не меняется: механизм закрыт в S1.

## Boundaries & Constraints

**Always:** числа «до» — это § `E4`, они воспроизводятся побайтово и утверждаются тестом (100 строк /
7 124 Б / 100 из 100 с delete set / 34 чистых удаления); при расхождении — стоп и сообщение, а не подгонка AC;
`measurements.md` только дополняется (0 удалений по `git diff --numstat`), старые разделы — § `S1–S3.4`,
`G.1`, `E3H.*`, `E4-S1…S5`, `E4` — не переписываются; AR4 и Q1(E3H) сохраняются как история (0 удалений);
`Architecture.md` — только генерация из спины, `derived: true` и `derivedFrom` на месте, повторный прогон даёт
тот же SHA-256; контракт 1.1.0, спина, `transport.ts`, `src/protocol/`, `package.json`, `editor-web/`,
`pages`/`widgets`/`entities`, миграции — без diff; единственная правка кода — тест-замер; тесты без сети,
WebView и устройства; в логах, отчётах и evidence — только длины, счётчики, коды (AD-39); лимиты, backoff
`250…30 000` и ping `25 000` — из констант и без изменений.

**Never:** вариант B (durable delete set в payload `DURABLE_STATE_VECTOR`, релиз контракта 1.2.0), outbox,
sync, purge, rebase, coalescing (вариант D); замер на устройстве и замер входящих строк второго клиента;
стоимость DS-строки на тысячах удалений; переписывание истории AR4/Q1 по существу; новые зависимости;
новый скрипт в `scripts/` (воспроизводимость доказана командой); правка спины; тексты заметок, байты
апдейтов, base64, тикеты и токены в артефактах.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Q1_MEASURE | фикстура § `E4`, 100 правок, 34 удаления, DV покрывает все структуры | `COMPACTED`, `coveredUpdates = 66`, `deletedRows = 66`, `rowsAfter = 1`, `absorbedDeleteSetRows = 33`, `appliedSeqAfter = 99`, носитель `seq = 100` / `acked = 0` / 0 структур / 34 элемента, `tailBytesAfter = 119` | расхождение с § `E4` — стоп и отчёт, а не подгонка |
| Q1_CONTROL | та же сессия без удалений | `COMPACTED`, удалено 100, `0` строк, `deleteSetRowSeq = null` | — |
| Q1_OPEN | открытие до и после компакции, 5 прогонов | `tailCount` 100 → 1, медианы времени — хостовые числа без порога | — |
| Q1_APPLIED_SEQ | `applied_seq` после прохода | `99`, потому что сотая правка — удаление; в разделе отдельной строкой объяснено, что смысл поля сменился | — |
| DOC_MEASUREMENTS | дополнение `measurements.md` | новый раздел `[Q1]`; `git diff --numstat` — 0 удалений | правка старого раздела — откат |
| DOC_AR4 | AR4 в `PRD.md` и `epics.md` E4 | пометка «осознанно переоткрыт поправкой AD-34», исходный текст цел, 0 удалений | — |
| DOC_Q1_E3H | Q1 в `decisions.md` | пометка «перекрыто AD-34 / E5» + что осталось верным; 0 удалений | — |
| DERIVED_ARCH | `Architecture.md`, `derived: true` | тело содержит спину дословно, поправка AD-34 на месте, 0 `РЎ`/`вЂ`, два прогона — один SHA-256 | ручная правка запрещена |
| DEFERRED | `deferred-work.md` | `resolution` двум записям (DV/удаления) + новые записи о том, что осталось; 0 удалений | — |
| GATES | полный прогон | `tsc`/`oxlint`/`steiger`/`vitest`/`npm run ci` — код 0; границы без diff | — |

</frozen-after-approval>

## Code Map

- `src/shared/lib/content/tail/__tests__/q1StructuralCompaction.test.ts` — новый тест-замер `[Q1]`
  (единственная правка кода). Фикстура — `src/test/fixtures/bodyBudget.ts` (`buildBodyBudgetBlocks`,
  `createBodyBudgetDocument`, `BODY_BUDGET_CLIENT_ID`), сессия — как в `tailWithDeletions.test.ts`
  (`commitLocalUpdate`, фейковый сокет), компакция — `compactWithDurableStateVector`, открытие —
  `openNoteDocument` (`document/open.ts`; в `document/index.ts` он не экспортируется), база —
  `openTestDatabase`.
- `src/shared/lib/content/compaction/compaction.ts:176–224` — `CompactionResult`: числа для замера уже есть
  (`coveredUpdates`, `deletedRows`, `appliedSeqBefore/After`, `deleteSetRowSeq/Bytes/Elements`,
  `absorbedDeleteSetRows`, `deleteSetCreated`), второй доступ к базе не нужен.
- `src/shared/lib/content/document/open.ts:56–65,87–112` — `appliedSeq` и `tailCount` открытия; DS-строка
  применяется, но границу не поднимает — поэтому `appliedSeq` замера берётся из результата компакции
  (снапшот «до»), а не из открытия.
- `_bmad-output/implementation-artifacts/measurements.md` — новый раздел `[Q1]` перед § `E4`.
- `_bmad-output/planning-artifacts/epic-4-editor/PRD.md:271–274`, `epic-4-editor/epics.md:148–149` — пометки
  к AR4.
- `_bmad-output/planning-artifacts/epic-3-hardening/decisions.md:8` — строка Q1 и новый раздел «Перекрыто».
- `_bmad-output/planning-artifacts/Architecture.md` — производная (`derived: true`), перегенерация командой.
- `_bmad-output/implementation-artifacts/deferred-work.md` — `resolution` двум записям (§ E3-S5, § E4-S6) и
  четыре новые записи.

## Tasks & Acceptance

**Execution:**
- [x] `tail/__tests__/q1StructuralCompaction.test.ts` — замер `[Q1]`: одна строка `KEY=VALUE`, числа «до» из
  § `E4`, числа «после», контроль без удалений, медианы открытия (AC1).
- [x] `measurements.md` — новый раздел `[Q1]` (стенд, команда, таблица «до/после», `applied_seq = 99`,
  `absorbedDeleteSetRows`, «что не доказывает»); `numstat` — 0 удалений (AC2).
- [x] `PRD.md` и `epic-4-editor/epics.md` — пометка к AR4; исходный текст цел (AC3).
- [x] `epic-3-hardening/decisions.md` — пометка «перекрыто» и раздел «Перекрыто: Q1»; текст Q1 цел (AC4).
- [x] `Architecture.md` — перегенерация из спины командой, доказательства кодировки и повторяемости (AC5).
- [x] `deferred-work.md` — `resolution` двум записям + записи «что осталось» (AC6).
- [x] `epic-5-final-report.md` — итоговый отчёт эпика (AC7).

**Acceptance Criteria:**
- Given фикстура § `E4`, when прогоняют замер, then `[Q1]` печатает числа: `rowsBefore = 100`,
  `tailBytesBefore = 7124`, `rowsWithDeleteSetBefore = 100`, `rowsDeleteSetOnlyBefore = 34`,
  `rowsStructsBefore = 66`, `compactionReason = COMPACTED`, `coveredUpdates = 66`, `deletedRows = 66`,
  `absorbedDeleteSetRows = 33`, `rowsAfter = 1`, `dsStructs = 0`, `dsAcked = 0`, `dsSeq = 100`,
  `appliedSeqAfter = 99`, `openTailCountBefore/After = 100/1`, `controlRowsAfter = 0`.
- Given `measurements.md`, when смотрят diff, then новый раздел есть, а `git diff --numstat` даёт **0**
  удалений: старые разделы не переписаны.
- Given AR4 в E4, when читают после S2, then рядом стоит пометка о переоткрытии поправкой AD-34 и 0 удалений.
- Given Q1 в `epic-3-hardening/decisions.md`, when читают после S2, then сказано, что решение перекрыто, и
  названо, что осталось верным (state vector не доказывает удаление, контракт не трогается, вариант B не в
  этом эпике); 0 удалений.
- Given `Architecture.md`, when его перегенерируют командой, then тело содержит спину дословно, `derived: true`
  и `derivedFrom` на месте, `РЎ`/`вЂ` не встречаются, второй прогон даёт тот же SHA-256.
- Given `deferred-work.md`, when читают, then у двух записей про DV/удаления есть `resolution`, добавлены
  записи про (а) неподтверждаемое удаление до варианта B, (б) смену смысла `applied_seq`, (в) неизмеренную
  стоимость DS-строки, (г) редкость ветки INSERT.
- Given гейты, when их гоняют, then все код 0, а `contracts/`, спина, `transport.ts`, `src/protocol/`,
  `package.json`, `pages`/`widgets`/`entities`, миграции — без diff; продуктовый `src/` не менялся, кроме
  нового теста-замера.

## Implementation Notes

- **Куда встал раздел `[Q1]`.** Файл `measurements.md` в этой ревизии заканчивается **без завершающего
  перевода строки**, поэтому добавление в самый конец превратило бы последнюю строку § `E4` в «удалённую +
  добавленную» и дало бы `1` в колонке удалений `git diff --numstat` — ровно то, что AC2 запрещает. Раздел
  вставлен перед заголовком § `E4` (граница разделов, ни одна старая строка не тронута), и это названо в
  самом разделе и в отчёте стори. Проверено: `106 0 measurements.md`.
- **`appliedSeqBefore` — из результата компакции, а не из открытия.** `appliedSeq` открытия после применения
  tail'а — это high-water структур (то есть 99 уже «до»), а AC спрашивает про `applied_seq` снапшота до
  прохода. В замер печатается `compaction.appliedSeqBefore = 0`, а `tailCount` открытия — отдельными полями
  (`openTailCountBefore/After`), чтобы два разных смысла не смешивались в одном числе.
- **Воспроизводимость `Architecture.md` — командой, без нового скрипта.** Скрипт в `scripts/` не заводился:
  детерминированность даёт `[System.IO.File]::WriteAllText` с `UTF8Encoding($false)` и фиксированная шапка.
  Два прогона подряд: `CCCB87827EDE9E260DDFD4E16671F5EE6BCED91C1A9B26BD21F63486FF8089EB` (71 629 Б), тело
  содержит спину (`Contains` → `True`), `0` совпадений `РЎ|вЂ`, поправка AD-34 на месте.
- **В шапку производной добавлено `derivedAt: "2026-11-14"`.** AC5 требует, чтобы шапка указывала источник
  **и дату**; `derivedFrom` даёт источник, `derivedAt` — дату генерации. Значение фиксированное (не
  `Get-Date`), поэтому повторный прогон остаётся побайтово тем же.
- **Прежняя версия `Architecture.md` была не в двойной кодировке, а просто устаревшей.** Проверка
  закоммиченной версии (`[System.IO.File]::ReadAllText` + `[regex]::Matches`) дала `0` вхождений `РЎ`, `вЂ`,
  `Ð`, `Ñ`, `â€`: файл читается как чистый UTF-8. Отличие от спины — ровно поправка AD-34 (`+7` строк) и
  `updated: "2026-11-11"` против `2026-11-13`; двойное перекодирование в нарезке предполагалось, но на этой
  ревизии не подтвердилось (двойная кодировка действительно есть в `src/shared/api/transport.ts` и
  `src/test/database.ts` — они вне объёма и не тронуты).
- **Ожидание «`applied_seq` = 100» из записки Q1 неверно** и это записано прямо: сотая правка сессии —
  удаление, её `seq` принадлежит DS-строке, а DS-строка границу не поднимает. Замер даёт 99.
- **`dsDeleteSetClients = 1`** — в носителе один клиент delete set (закреплённый `clientID` фикстуры), 34
  элемента; AC требует `> 0`, и это отдельное число от числа элементов, чтобы не путать клиентов с
  диапазонами удалений.

## Spec Change Log

## Review Triage Log

Самопроверочный проход по диффу (субагенты недоступны: глубина делегирования исчерпана). Каждая находка
проверена командой или чтением файла, не по описанию.

| Находка | Вердикт | Что установлено |
| --- | --- | --- |
| Раздел `[Q1]` стоит не в конце `measurements.md`, а перед § `E4` — «новое должно быть внизу» | low | Осознанно и вынужденно: файл заканчивается без перевода строки, добавление в конец даёт 1 удаление в `numstat` (проверено первым прогоном: `106 1`). Вставка перед § `E4` сохраняет `0` удалений и целостность всех разделов; причина названа в самом разделе и в отчёте. |
| `appliedSeqBefore` = 0, хотя открытие уже видит 99 | false | AC спрашивает `applied_seq` **снапшота** до прохода; открытие хвост применяет, но снапшот не пишет, поэтому 0 — верное число. `tailCount` и время открытия вынесены в отдельные поля, смыслы не смешаны. |
| В шапку `Architecture.md` добавлено поле `derivedAt`, которого не было в команде из стори | low | AC5 требует дату в шапке; шапка — часть производного файла, а не спины, и фиксированная строка не ломает повторяемость (два прогона совпали). Спина не тронута: `git diff --stat -- _bmad-output/planning-artifacts/architecture` пуст. |
| Двойная кодировка `Architecture.md` из нарезки не воспроизвелась | false | Проверено на закоммиченной версии: 0 совпадений `РЎ`/`вЂ`/`Ð`/`Ñ`/`â€`. Устаревшей она была (2026-11-11, без AD-34) — это и исправлено генерацией. Заявление нарезки о кодировке относится, судя по `deferred-work.md`, к `transport.ts`/`src/test/database.ts`. |
| Пометка к AR4 добавлена отдельным абзацем внутри пункта AR4 — не превращает ли она E4 в «незакрытый» | false | Пометка прямо говорит: переоткрыто и закрыто другим эпиком ровно одно требование; текст AR4 цел (`numstat` — 0 удалений по обоим файлам). |
| Новая строка `Q1 ↗` в таблице `decisions.md` дублирует раздел «Перекрыто» | low | Дублирования по смыслу нет: строка — навигация рядом с прежним решением (иначе читатель таблицы не увидит пометку), раздел — формулировка и «что осталось верным». Обе вставки — новые строки, `numstat` = 0 удалений. |
| Записи `deferred-work.md` про (в) стоимость DS и (г) редкость INSERT не имеют числа | false | Их и не может быть: это ровно то, чего не измерили. Каждая запись называет, где число взять (модель записки Q1 § 5 помечена как модель, ветка INSERT проверяется `deleteSetRow.test.ts`). |
| Тест-замер дублирует `tailWithDeletions.test.ts` | false | Тот тест доказывает **поведение** (`COMPACTED`, 1 строка, `applied_seq = 99`) и утверждает числа «до»; этот снимает **приёмочный набор** чисел для `measurements.md`, включая время открытия, носитель и контроль, и печатает одну `[Q1]`-строку. Дублирование сценария — условие сопоставимости с § `E4`. |

## Design Notes

Почему замер обязан быть на фикстуре § `E4`, а не на новой: приёмочное число Q1 имеет смысл только в
сравнении «до/после» на одном и том же тексте, `clientID` и сценарии. Любая другая фикстура дала бы число,
которое нельзя сопоставить ни с § `E4`, ни с моделью записки Q1. Поэтому числа «до» не просто печатаются, а
**утверждаются** тестом: если фикстура или сценарий разойдутся, тест упадёт раньше, чем число попадёт в
`measurements.md`.

Почему «до»-числа — не предмет переговоров: они уже опубликованы в § `E4` как историческая запись. Подогнать
их под новый механизм значило бы переписать историю замера; вместо этого при расхождении стори
останавливается (AC1) — так и записано в отчёте.

## Verification

**Commands:**
- `npx vitest run src/shared/lib/content/tail/__tests__/q1StructuralCompaction.test.ts` — expected: 1 файл,
  1 тест, одна строка `[Q1]` с ожидаемыми числами
- `npx vitest run src/shared/lib/content/tail` — expected: все файлы зелёные
- `npx vitest run src/shared/lib/content/compaction` — expected: все файлы зелёные
- `npx tsc --noEmit` — expected: код 0
- `npx oxlint` — expected: код 0
- `npx steiger ./src` — expected: код 0
- `npx vitest run` — expected: код 0
- `npm run ci` — expected: код 0
- `git diff --numstat -- _bmad-output/implementation-artifacts/measurements.md` — expected: вторая колонка `0`
- `git diff --numstat -- _bmad-output/planning-artifacts/epic-4-editor/PRD.md _bmad-output/planning-artifacts/epic-4-editor/epics.md` — expected: вторая колонка `0`
- `git diff --numstat -- _bmad-output/planning-artifacts/epic-3-hardening/decisions.md` — expected: вторая колонка `0`
- `git diff --numstat -- _bmad-output/implementation-artifacts/deferred-work.md` — expected: вторая колонка `0`
- `[System.IO.File]::ReadAllText(Architecture.md).Contains([System.IO.File]::ReadAllText(spine))` — expected: `True`
- `Select-String -Path Architecture.md -Pattern 'РЎ|вЂ'` — expected: вывода нет
- `Get-FileHash Architecture.md -Algorithm SHA256` дважды — expected: один и тот же хеш
- `git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json src/pages src/widgets src/entities src/shared/lib/storage/migrations` — expected: пусто
- `git status --porcelain src` — expected: только новый тест-замер
