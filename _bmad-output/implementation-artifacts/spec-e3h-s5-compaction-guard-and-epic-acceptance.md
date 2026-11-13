---
title: 'E3H-S5: страж delete set и приёмка эпика E3H'
type: 'feature'
created: '2026-11-13'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: 5e72daae9d082ee32a482248c46eb977050782c9
context:
  - '{project-root}/_bmad-output/implementation-artifacts/epic-3-hardening/stories/E3H-S5-compaction-guard-and-epic-acceptance.md'
  - '{project-root}/_bmad-output/implementation-artifacts/epic-3-hardening-context.md'
  - '{project-root}/_bmad-output/planning-artifacts/epic-3-hardening/epics.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Критерий компакции «покрыто ⟺ в `Y.diffUpdate` ноль структур и ноль удалений» держится сегодня только кодом: теста, который падает, если кто-то начнёт выбрасывать delete set, нет. Плюс эпик E3H не принят: у 25 заметок staging `body.length = 0`, простой сокета без ping никогда не измерялся, а итогового отчёта нет.

**Approach:** Добавить страж `deleteSetGuard.test.ts`, который строит апдейт из одного delete set (нуль структур), доказывает, что он не покрыт durable state vector, и что `compactWithDurableStateVector` отвечает `DV_DOES_NOT_COVER` без `acked`, без записи снапшота и без удаления строк. Расширить `scripts/realtime-live-update.mts` тем же кодеком `src/protocol`: засеять одну заметку staging (абзац, заголовок раздела, bold/italic/underline/strike) и измерить простой сокета без ping до закрытия. Собрать `measurements.md` § `E3H.5` и `epic-3-hardening-final-report.md`.

## Boundaries & Constraints

**Always:** `src/shared/lib/content/compaction/durableStateVector.ts` — только чтение: критерий, порог и «игнорировать удаления» не меняются; клиентского rebase и запроса backend на подтверждение удалений нет, `contracts/` без diff. Backoff `250…30 000` не трогать. `REALTIME_PING_INTERVAL_MS` (`src/shared/config/realtime.ts`, единственное место числа) меняется только если сервер закрыл сокет раньше 25 с — вместе с тестами, которые ждут `25000`, и с причиной в отчёте. Числа гейтов — фактические. `measurements.md`: добавляется только § `E3H.5`, разделы `S3.1`–`S3.4`, `E3H.1`, `E3H.4` не переписываются. Засев — одна заметка аккаунта, остальные 24 и backend не трогать; в лог, скриншот и отчёт не попадают пароль, тикет, токен и текст чужих заметок (AD-39). Устройство — только `emulator-5554`. HTTP — `System.Net.Http.HttpClient` + `TryAddWithoutValidation`, не `curl.exe`. PowerShell 5.1: без `&&`, без `rg`, поиск — `Select-String`.

**Never:** Q10 и Q11 кодом: хуков `1013` / `1008`+`ACCESS_REVOKED` / `NOTE_DELETED` нет, новых кодов закрытия нет, `src/protocol/` на пакет не переключается. Q3: purge по `ACCESS_REVOKED` не добавляется, локальные строки отзыва не стираются. Продуктовый код S1–S4 не дописывается: дыра идёт в отчёт, а не в код. Редактор, WebView, ввод, awareness-UI, outbox, `sync/*`, change feed, серверная чистка `Y.Doc`, замер тела 50/100 КиБ, NetInfo и другие новые зависимости, кракозябры `transport.ts`, снятие пакетов шаблона, `contracts/`, spine, `src/shared/api/transport.ts`, набор зависимостей `package.json`, пуш, `--no-verify`, правка git config.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Апдейт только с удалением | структуры уже в DV, в апдейте нуль структур и один клиент delete set | `isEmptyUpdate` → `false`, `isCoveredByDurableStateVector` → `false` | N/A |
| Контроль: тот же апдейт без удаления | тот же DV, апдейт-вставка | покрыт → `true` (отказ вызван именно delete set) | N/A |
| Компакция с delete set в tail | снапшот-основа, tail `[вставка, удаление]`, DV покрывает структуры | `DV_DOES_NOT_COVER`, `acked = 0` у обеих строк, снапшот побайтово тот же, `applied_seq` 0, `deletedRows` 0 | N/A |
| Тот же tail без удаления | DV покрывает вставку | `COMPACTED`, строка удалена (страж не запрещает компакцию вообще) | N/A |
| Засев staging | `--note <id> --title <t> --body` | один SYNC update: заголовок + абзац + `heading level 2` + marks; печатаются длины и число блоков | нет step-2/DV → код выхода и `ERROR=…` без секретов |
| Простой без ping | `--idle --idle-max-ms 180000` | `IDLE_MS` и код закрытия либо `CLOSE=none` после лимита | нет закрытия за лимит → честная строка, `25000` остаётся |

</frozen-after-approval>

## Code Map

- `src/shared/lib/content/compaction/durableStateVector.ts` (только чтение) — `isEmptyUpdate` (нуль структур **и** нуль клиентов delete set), `isCoveredByDurableStateVector`, `countUncoveredUpdates`, `mergeTailUpdates`. Ни строки правки.
- `src/shared/lib/content/compaction/compaction.ts` — `compactWithDurableStateVector`: покрытие считается до транзакции, `DV_DOES_NOT_COVER` не пишет ничего (ни `acked`, ни снапшот, ни `DELETE`). Точка, которую страж обязан удержать.
- `src/shared/lib/content/compaction/__tests__/support.ts` — переиспользовать `seedNote`, `seedSnapshot`, `appendIncrements`, `readTailRows`, `readSnapshotRow`, `runCompaction`, `buildDocument`, `GENERATION`, `NOTE_ID`, `NOW`. Новых общих хелперов не добавлять: delete-set фикстура живёт в страж-файле.
- `src/test/database.ts` — `openTestDatabase()` на `node:sqlite` во временном каталоге; настоящая транзакция, а не заглушка.
- `src/shared/lib/content/compaction/__tests__/compaction.test.ts` — образец стиля (AC3-блок «дырявый DV» и проверки «строки не подтверждены, снапшот тот же»).
- `scripts/realtime-live-update.mts` — login → `/notes/{id}/realtime-ticket` → WS `notespaces-yjs-v1` → sync-step-1/2 → update → DV; кодек импортируется из `src/protocol/index.ts`, своего набора констант кадров нет. Расширить: `--body` (тело тем же кодеком: `Y.XmlFragment('body')`, `paragraph`, `heading` + `level`, marks атрибутами `Y.XmlText`) и `--idle` (сокет без ping, замер до закрытия). Печатать только длины, коды и времена.
- `src/entities/note/model/noteBody.ts` — схема v1 и её имена: `NOTE_BODY_ROOT` (`body`), `NOTE_TITLE_ROOT` (`title`), marks `bold`/`italic`/`underline`/`strike`. Скрипт обязан писать ровно эту схему; второго литерала `'body'` не заводить (в `.mts` импорт из `entities` тянет `@/`-алиасы — имена корней продублировать нельзя, поэтому скрипт берёт их из `src/shared/lib/content`, как и `noteBody.ts`).
- `src/shared/lib/content/document/schema.ts` — источник `TEXT_ROOT`/`TITLE_ROOT` для скрипта (публичный `index.ts` тянет хранилище и `expo-sqlite`, а этот модуль импортирует только `yjs`).
- `src/shared/config/realtime.ts` — `REALTIME_PING_INTERVAL_MS = 25000`, `REALTIME_BACKOFF_INITIAL_MS/MAX_MS`. Меняются только по замеру.
- `src/shared/lib/realtime/__tests__/boundaries.test.ts` (стр. 137, 152) и `ping.test.ts` (65, 142, 155) — литералы `25000`; трогать только вместе с константой.
- `src/shared/lib/realtime/__tests__/closeCodeTable.test.ts` — доказательство по `1013`/`1008`, если живых дампов нет.
- `_bmad-output/implementation-artifacts/evidence/E3-S8-close-codes.txt` — живые дампы `1008` (невалидный/просроченный тикет) и `4001`; `1013` недостижим.
- `_bmad-output/implementation-artifacts/measurements.md` — append § `E3H.5` после § `E3H.4`.
- `_bmad-output/implementation-artifacts/epic-3-hardening-final-report.md` — новый файл.

## Tasks & Acceptance

**Execution:**
- [x] `src/shared/lib/content/compaction/__tests__/deleteSetGuard.test.ts` — новый страж: чистое удаление не покрыто, контроль «без удаления покрыт», компакция не подтверждает и не пишет; статический страж критерия — AC1
- [x] `scripts/realtime-live-update.mts` — режимы `--body` и `--idle` тем же кодеком, без тикета/пароля в выводе — AC2, AC3
- [x] засев одной заметки staging + скриншот `evidence/E3H-S5-seeded-note.png` на `emulator-5554` — AC2
- [x] замер простоя сокета без ping (лимит 180 с), решение по `REALTIME_PING_INTERVAL_MS` — AC3
- [x] `measurements.md` § `E3H.5` — числа замера, засева и гейтов — AC2, AC3
- [x] `epic-3-hardening-final-report.md` — стори, коммиты, чем проверен каждый AC PRD §4, числа `E3H.1`–`E3H.5`, отклонения, открытые вопросы, email без пароля — AC5

**Acceptance Criteria:**
- Given апдейт, у которого `Y.diffUpdate` относительно DV оставляет delete set, when вызывается `isCoveredByDurableStateVector`, then `false`; when тот же апдейт идёт в `compactWithDurableStateVector`, then `DV_DOES_NOT_COVER`, строки без `acked`, снапшот не изменён, `deletedRows = 0`.
- Given staging и `emulator-5554`, when одна заметка засеяна скриптом, then на экране абзац, заголовок раздела и четыре marks, скриншот назван; остальные заметки не изменены.
- Given один сокет к staging без ping, when измерен простой до закрытия, then секунды и код закрытия в `measurements.md` § `E3H.5`; `25000` изменён только при закрытии раньше 25 с, backoff не изменён.
- Given гейты, when они запущены, then `tsc`, `oxlint`, `steiger`, `vitest`, `npm run ci` — код 0; `contracts/`, spine, `transport.ts` и `package.json` без diff; в дереве нет NetInfo.
- Given отчёт, when он прочитан, then в нём есть стори S1–S5 с коммитами, проверка каждого AC PRD §4, числа `E3H.1`–`E3H.5`, отклонения, открытые вопросы, email без пароля и тикета.

## Implementation Notes

- Страж переиспользует обвязку `support.ts` (`seedNote`, `seedSnapshot`, `appendIncrements`, `readTailRows`, `readSnapshotRow`, `runCompaction`), но delete-set фикстуру держит у себя: это свойство одного теста, а не общий сценарий компакции.
- Корни схемы в скрипте берутся из `src/shared/lib/content/document/schema.ts`, а не из `src/shared/lib/content/index.ts`: публичный срез тянет хранилище и `expo-sqlite`, а `document/schema.ts` импортирует только `yjs`. Литералы `'body'`/`'title'` в скрипте не появились.
- `--idle` — режим того же скрипта, а не второй файл: тикет, сабпротокол и кодек должны быть ровно те же, иначе замер перестаёт быть замером клиента.
- Засев сделан без удалений в теле (существующее тело было пустым, `BODY_BLOCKS_BEFORE = 0`): удаление старого заголовка остаётся единственным delete set, и он не компактится — это ровно инвариант Q1, а не помеха.
- Метка `BODY_MARKS` в первом прогоне печатала число прогонов (7). Исправлено на `BODY_RUNS` + `BODY_MARKS`; повторный засев не делался, чтобы не дублировать блоки в единственной заметке. Фактические marks (4) подтверждены экраном.
- Секунды простоя: 146,1 с (`1006`) в первом прогоне и «закрытия нет за 180 с» во втором. Порог «раньше 25 с» не сработал → `REALTIME_PING_INTERVAL_MS` и тесты на `25000` не менялись.
- Числа `E3H.2`/`E3H.3` не выдумывались: у S2 и S3 доказательство — vitest, устройство они не трогали; в итоговом отчёте это названо явно.

## Spec Change Log

## Review Triage Log

Ревью шло тремя линзами в этой же сессии: подагентов на этой глубине нет (делегирование исчерпано), поэтому линзы применены вручную к diff от `baseline_commit` (83 КБ; `blind-hunter` — N = min(floor(sqrt(83.0) + 1), 10) = 10 находок). Отклонение записано в отчёте стори и эпика.

- `low`, patch — `IDLE_MS` считается от создания сокета и включает upgrade (442/454 мс), то есть подпись «простой» завышена на полсекунды. Минимальная правка — назвать точку отсчёта в `measurements.md` § `E3H.5`; методику между прогонами одной серии не менять (иначе числа серии несравнимы), на порог 25 с это не влияет.
- `low`, patch — `writeBody` возвращал `{ blocks: 3 }`, которое никто не читает, а печатаемое число блоков берётся из `fragment.length`; второй источник правды разошёлся бы с реальным. Правка: функция ничего не возвращает.
- `low`, patch — отчёт и отчёт стори называли `295` файлов `oxlint`, а прогон печатает `294`: удалены временные файлы probes, и счётчик изменился. Правка: числа приведены к фактическим.
- `low`, patch — Code Map спеки указывал `src/shared/lib/content/index.ts` как источник корней, а скрипт берёт `document/schema.ts` (публичный срез тянет `expo-sqlite`). Правка: Code Map приведён к реализации, причина уже была в `Implementation Notes`.
- `low`, reject — статический страж критерия сравнивает исходник `durableStateVector.ts` после нормализации пробелов, то есть ломается от переформатирования. Проверка держит то, что не поймать поведением («оба слагаемых в одном условии», отсутствие опции «игнорировать удаления»), а парсер вместо регулярки — усложнение ради гипотетической правки; в репозитории такой приём уже принят (`devContentRoute.test.ts`, `dependencies.test.ts`).
- `low`, reject — фикстура стража бросает `Error`, если первый блок тела оказался не элементом/без прогона. Это падение теста с внятным текстом, а не тихий пропуск; пользователь ошибку не встречает.
- `low`, reject — режим `--idle` не выходит досрочно по `WS_ERROR` и в худшем случае ждёт весь лимит. Это измерительный скрипт с одним намеренным прогоном; досрочный выход добавил бы вторую ветку в тот же замер.
- `low`, reject — `--idle` вместе с `--title` молча игнорирует заголовок. Режим документирован как «только замер»; запись в нём сделала бы простой нечистым.
- `false` — «в отчёте у S5 нет хеша коммита». Хеш коммита не может быть внутри него самого; отсутствие названо в шапке отчёта и в § 1, S1–S4 даны полными хешами.
- `false` — «`closeCode`/`closeAtMs` не сбрасываются между прогонами». Процесс делает один прогон и завершается; второго замера в том же процессе нет.
- `false` (verification-gap) — «у скрипта засева нет автотеста». Скрипт — приёмочный инструмент вне `tsconfig`/`vitest`, а NFR3 запрещает сеть в тестах; его корректность доказывает живой прогон: 3 блока, `UPDATE_BYTES = 691`, DV за 146 мс и экран устройства.
- `false` (verification-gap) — «AC3 отчёта ссылается на `limits.test.ts` вместо контентного теста». Матрица называет и `limits.test.ts`, и `noteSession.test.ts`, и `noteViewState.test.ts`: отказ, доставка результата до снимка и текст на экране проверены раздельно.

## Design Notes

Ключ стража — контрольная пара. Первый апдейт (только delete set) обязан быть не покрыт, второй (та же вставка без удаления) — покрыт тем же DV. Без контроля тест проходил бы и при «дырявом» DV, то есть доказывал бы не то.

Второй ключ — `isEmptyUpdate` как единственное место критерия: страж проверяет и поведение (`false` на чистом удалении), и текст функции (в условии обязаны остаться оба слагаемых). Порог не вводится.

## Verification

**Commands:**
- `npx tsc --noEmit` -- expected: 0
- `npx oxlint` -- expected: 0
- `npx steiger ./src` -- expected: 0
- `npx vitest run` -- expected: 0
- `npm run ci` -- expected: 0
- `npx vitest run src/shared/lib/content/compaction` -- expected: 0
- `git diff 5e72daa -- contracts _bmad-output/planning-artifacts/architecture/architecture-notespaces-app-2026-11-11/ARCHITECTURE-SPINE.md package.json src/shared/api/transport.ts` -- expected: пусто по `contracts/`, spine, `transport.ts`
