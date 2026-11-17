---
title: 'E10-S5 — Conformance и границы'
type: 'feature'
created: '2026-11-17'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: '59a3f7b80ac70feb3234b80b4e64f994ceb69289'
context:
  - '_bmad-output/implementation-artifacts/epic-10-collaboration/stories/E10-S5-conformance-and-boundaries.md'
  - '_bmad-output/planning-artifacts/epic-10-collaboration/epics.md'
  - '_bmad-output/planning-artifacts/architecture/architecture-notespaces-app-2026-11-11/ARCHITECTURE-SPINE.md'
  - 'contracts/releases/1.1.0/asyncapi.yaml'
  - 'contracts/releases/1.1.0/sync-core.json'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** S1–S4 добавили поведение, но ничего не доказывает **отсутствие** того, чего быть не должно:
таблицы/колонки/миграции awareness, второго литерала 16 384, второго транспорта, второго источника «сколько
клиентов», UI присутствия, ослабленного Steiger, копии контракта в тесте. Такие утверждения нарушаются не
исключением, а тихой привычкой («сохраню состояние присутствия в базу», «впишу лимит числом»), поэтому
проверяются сканом и чтением контракта — и именно поэтому вынесены в отдельный проход.

**Approach:** Новый контрактный тест читает `sync-core.json` (JSON) и `asyncapi.yaml` (текст, без
YAML-парсера) и сверяет факты с клиентом; ограничения на числа берутся **из файла**, а не переписываются в
тест. Новый статический страж эпика доказывает отсутствия (awareness в `storage`/миграциях/SQL, `console.*`
на сигнальном пути, UI присутствия, `shared/lib` в `pages`/`widgets`, hex/кит/`StyleSheet` вне `shared/ui`,
ослаблений в `steiger.config.ts`), единственность источника числа клиентов и единственный путь перестановки.
Поведенчески доказывается то, что сканом не докажешь: awareness-кадры не меняют ни одной строки в настоящей
SQLite и не создают таблицу awareness; пустой CHECKLIST-документ контракта — база обоих клиентов S1, а
дубликат `id`, рождённый двухклиентным путём, отвергается входящим путём S4 тем же кодом. `yjsSchemaFixtures`
правится только ссылкой на двухклиентный путь; неисполнимое на клиенте (серверная рассылка awareness,
серверный `DOCUMENT_SCHEMA_INVALID`) названо с причиной, а не заменено выдуманным golden-вектором.

</frozen-after-approval>

## Boundaries & Constraints

**Always:** `contracts/`, спина, `src/shared/api/transport.ts`, `src/protocol/`, `package.json`, `editor-web/`,
`scripts/`, миграции и таблицы — без diff; контракт **читается**, копии фактов в тесте нет (числа парсятся из
файла); схема v7 и те же восемь `SESSION_SCOPED_TABLES`; awareness эфемерен (не в SQLite, не в логах, без
контента, ≤ `PROTOCOL_LIMITS.maxAwarenessBytes`); R7 — сходимость, не присутствие (никакого UI присутствия,
нового экрана и маршрута); слои AD-50/52/53; порядок AD-30, один push/один pull, `tail/outgoing.ts`, компакция
по DV — не трогать; тесты без сети (setup бросает `fetch`/`WebSocket`), без рендерера; гейты 0; один коммит.

**Never:** дублировать стражи `src/protocol/__tests__/{limits,awareness}.test.ts` (они остаются единственными
стражами литерала 16 384 и round-trip awareness); второй транспорт, второй источник числа клиентов, второй
путь перестановки, второй словарь кодов; правка `steiger.config.ts` без причины; новые зависимости;
переписывать существующие conformance-ожидания `realtimeFrames`/`sync`/`noteLifecycle`.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|---|---|---|---|
| CONTRACT_JSON | `contracts/releases/1.1.0/sync-core.json` | `awarenessProtocol`, `syncProtocol`, `yProtocols`, `yjs`, `maxEncoded{Document,Update}Bytes` прочитаны и равны клиенту (`package.json`, `PROTOCOL_LIMITS`) | расхождение — падение теста |
| CONTRACT_TEXT | `asyncapi.yaml` как текст | найдены `"0x01": AWARENESS`, `awarenessProtocol`, `maxAwarenessBytes`, `awarenessPersisted: false`, `maxInboundFrameBytes` | отсутствие любой строки — падение |
| CONTRACT_NO_COPY | сам тест | в тесте нет десятичных литералов лимитов: числа парсятся из файла | литерал в тесте — падение |
| AWARENESS_VECTORS | `contracts/fixtures.yaml`, `asyncapi.yaml` | awareness golden-векторов в контракте нет; это названо, выдуманного вектора нет | — |
| STORAGE | `src/shared/lib/storage/**` | в коде и миграциях нет `awareness`; SQL в `src` awareness не содержит | совпадение — падение |
| AWARENESS_FILES | продовый `src` | слово `awareness` встречается ровно в девяти файлах (протокол + realtime + сессия) — второго источника нет | новый файл — падение |
| DB_BEFORE_AFTER | настоящая SQLite + настоящий движок с awareness-кадрами | счётчики всех восьми таблиц до и после равны; в `sqlite_master` нет таблицы/колонки/индекса awareness | расхождение — падение |
| PRESENCE_UI | продовый `src` (без комментариев) | нет `note-presence-*`, `presence-avatar`, `presence-cursor`, `avatar`, «кто здесь»; `cursor` только в пагинации | совпадение — падение |
| LAYERS | `pages`/`widgets`/`features` | нет импортов `shared/lib`; `getAwareness` только в `shared/lib/realtime` и `entities/note` (+тесты) | импорт/вызов выше `entities` — падение |
| PEERS_SOURCE | продовый `src` | `checklistPeers` — поле снимка в `entities` и один пропс на странице; политика перестановки объявлена один раз | второй источник — падение |
| STYLE | продовый `src` | `heroui-native` и `StyleSheet.create` — только `shared/ui`; hex — только там же/токены | нарушение — падение |
| STEIGER | `steiger.config.ts` | `local/pages-no-shared-lib` объявлен и `'error'`; новых `off` для него нет | ослабление — падение |
| TRANSPORTS | `src/test/setup.ts`, `package.json`, тесты эпика | `fetch`/`WebSocket` бросают; нет `react-test-renderer`/`@testing-library/react-native`; в тестах эпика нет `globalThis.fetch`/`new WebSocket` | второй транспорт — падение |
| SCHEMA_POSITIVE | `migrations.test.ts`, `testInfrastructure.test.ts`, `wipe.test.ts` | v7 и восемь таблиц подтверждены положительно, а не отсутствием падений | — |
| S1_BASE | `checklistClient.ts` + фикстура | `checklistBase()` — байты контрактного пустого CHECKLIST; два клиента сходятся на них | вторая база — падение |
| S4_INCOMING | дубликат из двухклиентного пути | `receiveRemoteUpdate` → `rejected`, `DOCUMENT_SCHEMA_INVALID`, `CHECKLIST_DUPLICATE_ITEM_ID`, ноль строк, байты прежние | — |
| UNEXECUTABLE | сервер awareness-рассылка, серверный `DOCUMENT_SCHEMA_INVALID` | названы с причиной в таблице conformance | выдача за проверенное — падение |

## Code Map

- `src/test/contract/awarenessFixtures.test.ts` — **новый**. Чтение `contracts/releases/1.1.0/sync-core.json`
  (`JSON.parse`) и `contracts/releases/1.1.0/asyncapi.yaml` (`readFileSync`, регексы, YAML-парсера нет).
  Сверка: `FRAME_TYPE.AWARENESS === 0x01`; `PROTOCOL_LIMITS.{maxInboundFrameBytes,maxAwarenessBytes,
  maxEncodedUpdateBytes,maxEncodedDocumentBytes}` равны значениям из контракта; `package.json`
  `dependencies.{yjs,y-protocols}` равны `syncCore.{yjs,yProtocols}`; `syncCore.awarenessProtocol`/
  `syncProtocol` — строки контракта; `awarenessPersisted` — `false`. Отдельно: awareness golden-векторов в
  `contracts/fixtures.yaml` нет, и это названо; сам тест не содержит десятичных литералов лимитов.
- `src/test/__tests__/epic10Boundaries.test.ts` — **новый**. Образец — `epic9Boundaries.test.ts` (обход
  `src`, `codeOf`, `projectPath`, анти-вакуум `expect(files.length)`). Группы: awareness вне SQLite (скан
  `storage`/миграций, allowlist девяти файлов, сравнение счётчиков восьми таблиц на настоящей SQLite после
  awareness-кадров, скан `sqlite_master`); отсутствие UI присутствия (`codeOf`, запрещённые подстроки,
  `cursor` только в пагинации); слои (`pages`/`widgets` без `shared/lib`, `getAwareness` только в realtime и
  `entities/note`, `checklistPeers` — поле снимка плюс один пропс, `resolveReorderPolicy` объявлена один раз);
  кит/`StyleSheet.create`/hex только в `shared/ui`; схема v7 и восемь таблиц положительно (плюс проверка, что
  стражи `migrations.test.ts`/`testInfrastructure.test.ts` на месте); `steiger.config.ts` без ослаблений;
  тесты эпика без сети и без рендерера; conformance-таблица «исполнено/неисполнимо и почему».
- `src/test/contract/yjsSchemaFixtures.test.ts` — **правится только добавлением**. Новый `describe` группы
  AC4: (1) `checklistBase()`/`checklistFixture()` из `src/test/convergence/checklistClient.ts` — байты
  контрактного пустого CHECKLIST, два клиента S1 стартуют с них; (2) дубликат `id`, рождённый двумя
  клиентами `ChecklistLoopbackClient` (оба вставляют трассовый ULID), отвергается `receiveRemoteUpdate` тем же
  кодом `CHECKLIST_ERROR_CODES.duplicateItemId`, без строки и без байта изменения.
- `src/protocol/__tests__/{limits,awareness}.test.ts` — **не трогать**: остаются единственными стражами
  литерала 16 384 и round-trip awareness; E10 не дублирует их ожидания.
- `steiger.config.ts` — **не трогать**: `local/pages-no-shared-lib` остаётся `'error'`.
- Не трогать: `contracts/*`, спина, `src/protocol/*`, `src/shared/api/transport.ts`, `package.json`,
  `editor-web/`, `scripts/`, `src/shared/lib/storage/*`, `src/shared/lib/sync/*`, `tail/outgoing.ts`,
  `entities/occurrence`, `features/toggle-checklist-item`.

## Tasks & Acceptance

**Execution:**
- [x] `awarenessFixtures.test.ts`: контракт читается, факты сверяются с клиентом, копии в тесте нет.
- [x] `epic10Boundaries.test.ts`: отсутствия сканом; awareness вне SQLite поведением; слои и стиль; Steiger;
      тесты без сети; conformance-таблица.
- [x] `yjsSchemaFixtures.test.ts`: ссылка на двухклиентный путь (S1) и отказ входящего (S4) тем же кодом.
- [x] Гейты 0, границы без diff, evidence `E10-S5-gates.txt`, отчёт по сборке, один коммит.

**Acceptance Criteria:**
- Given `sync-core.json` и `asyncapi.yaml`, then все перечисленные факты найдены, отсутствие любой строки валит
  тест, а `PROTOCOL_LIMITS` и версии `yjs`/`y-protocols` из `package.json` с ними совпадают.
- Given продовый `src`, then `awareness` нет ни в `src/shared/lib/storage`, ни в SQL, а встречается ровно в
  девяти файлах (протокол, realtime, сессия); таблиц/колонок/индексов awareness в `sqlite_master` нет.
- Given настоящая SQLite и настоящий движок, when приходит awareness-кадр и продление присутствия, then
  счётчики всех восьми таблиц не изменились, а `notes` в базе остаётся ровно одна засеянная строка.
- Given продовый `src` без комментариев, then нет `note-presence-*`, `avatar`, «кто здесь», а `cursor`
  встречается только вне контекста присутствия; `getAwareness` не поднимается выше `entities`; `checklistPeers`
  объявлено один раз в `entities` и передаётся одним пропсом; `resolveReorderPolicy` — одна.
- Given `pages`/`widgets`, then импортов `shared/lib` нет; `heroui-native` и `StyleSheet.create` — только
  `shared/ui`; hex — только `shared/ui`/токены.
- Given `steiger.config.ts`, then `local/pages-no-shared-lib` объявлен и `'error'`; `fsd/insignificant-slice`
  выключен только точечно на срезы (не на слой).
- Given `src/test/setup.ts` и `package.json`, then сеть запрещена в каждом тесте, рендерера в зависимостях нет,
  а тесты эпика не зовут `globalThis.fetch`/`new WebSocket`.
- Given фикстуры, then пустой CHECKLIST — база обоих клиентов S1, дубликат `id` отвергается входящим путём S4,
  `realtimeFrames`/`sync`/`noteLifecycle` не переписаны, awareness-векторов в контракте нет, неисполнимое
  названо.
- Given изменения, then `contracts/`, спина, `transport.ts`, `src/protocol/`, `package.json`, `editor-web/`,
  `scripts/` без diff; `tsc`/`oxlint`/`steiger`/`vitest`/`npm run ci` — 0.

## Implementation Notes

Чекпойнт 1 (автономный режим: рекомендуется «Approve and continue»): спека утверждена сразу
`ready-for-dev`, реализация продолжается в этой же сессии. Оценка объёма — около 1,8 тыс. токенов (лимит 1600
превышен; причина — шесть AC стори и матрица из семнадцати строк), риск context rot принят: реализация идёт по
`## Code Map`.

Сделано: `awarenessFixtures.test.ts` (11 тестов: `sync-core.json` как JSON, `asyncapi.yaml` как текст, факты
сверяются с `PROTOCOL_LIMITS`, `FRAME_TYPE`, `package.json`; отсутствие awareness-векторов названо);
`epic10Boundaries.test.ts` (27 тестов: awareness вне `storage`/SQL/схемы, allowlist девяти файлов, before/after
счётчиков на настоящей SQLite, отсутствие UI присутствия, слои и один источник числа клиентов, кит/стили/hex,
Steiger, сеть/рендерер/транспорты, conformance-таблица); `yjsSchemaFixtures.test.ts` (+2 теста: база обоих
клиентов S1 — контрактная, дубликат `id`, рождённый двумя клиентами, отвергается входящим путём тем же кодом).

Решения по ходу (отклонения от плана спеки названы с причиной):

- **Проверка «до/после» на SQLite реализована впервые.** Стори говорит «тизеры S2/S4 уже считают снимок
  таблиц», но такого снимка в репозитории нет: `noteSession.test.ts` работает на фейковом порту, а
  `src/shared/lib/realtime/__tests__` не открывает базу. Поэтому снимок восьми таблиц считается здесь
  (`openTestDatabase` + `insertMany` + настоящий движок с awareness-кадром и продлением присутствия).
- **Allowlist девяти файлов.** Слово `awareness` в продовом `src` встречается ровно в девяти файлах; список
  закрыт, и это записано как утверждение, а не как «проверим только `storage`».
- **`console.*` проверяется дважды и узко.** В продовом `src` есть четыре легальных `console.info` в
  диагностике E1–E9 (`ticketDiagnostics`, `noteViewDiagnostics`, `useNoteContentPrefetch`), поэтому «нет
  ни одного `console.*` во всём `src`» было бы ложью. Проверяется то, что обещает AC: сигнальный и контентный
  путь эпика (`realtime`, `content/checklist`, `content/tail`, `noteSession`, `checklistMutations`) без
  `console.*`, и ни один файл со словом `awareness` не логирует.
- **`fsd/insignificant-slice` выключается только `files`.** В `steiger.config.ts` восемь таких блоков; тест
  требует, чтобы у каждого выключения рядом стоял список `files` (иначе правило выключено шире, чем названо).
  Сам конфиг не менялся.
- **Тесты считают не литерал, а контракт.** Числа лимитов парсятся из `asyncapi.yaml`; тест дополнительно
  проверяет по собственному исходнику, что присвоения лимиту числа в нём нет. Версии `yjs`/`y-protocols`
  сверяются одновременно с контрактом и `package.json` — это строки пина, а не лимиты.
- **`realtimeFrames`/`sync`/`noteLifecycle` не переписаны** — диффа в них нет; conformance-таблица ссылается на
  существующие тесты (`fixtures.test.ts`, `pullFixtures.test.ts`), а свидетельство ищется в объявленном файле,
  а не «где-нибудь в наборе».

## Spec Change Log

## Review Triage Log

Субагенты на глубине 0 недоступны (глубина делегирования исчерпана), поэтому три слоя — `blind-hunter`,
`edge-case-hunter`, `verification-gap` — пройдены саморевью по diff от `baseline_commit` (4 файла, 1199 строк,
0 удалений) и по коду вокруг него. Ниже все находки с вердиктами; патчи применены и перепроверены гейтами.

| Находка | Вердикт | Доказательство / что сделано |
|---|---|---|
| `hexVectors`-скан по всему `asyncapi.yaml` падал бы на любом легальном hex в контракте (например, примере digest), хотя AC говорит только об awareness-векторах | low, patch (применено) | Скан сужен до строк, где встречается `awareness`: ни одна такая строка байтов не несёт. Тест `не подменяет отсутствующий вектор выдуманным hex` зелёный. |
| Шапка `awarenessFixtures.test.ts` утверждала «копии контракта в тесте нет», а файл сравнивает версии `13.6.33`/`1.0.7` литералами | low, patch (применено) | Правило уточнено: копии **лимитов** нет (числа парсятся), версии — часть пина и сверяются одновременно с контрактом и `package.json`. Поведение теста не менялось. |
| AC3 стори требует проверки «`testID` коллизии объявлен словарём», а в первой версии стража её не было (она жила только в `collaborationPolicy.test.ts`) | medium, patch (применено) | Добавлен тест: `'note-view-checklist-collision'` объявлен ровно один раз, разметка читает `CHECKLIST_ACTION_TEST_IDS.collision` и `view.checklistCollisionText`. |
| AC3 стори требует «в продовом коде эпика нет `console.*`», а в первой версии стража такой проверки не было вовсе | medium, patch (применено) | Два теста: ни один файл со словом `awareness` не зовёт `console.*`; сигнальный и контентный путь эпика (`realtime`, `checklist`, `tail`, `noteSession`, `checklistMutations`) без `console.*`. Легальные `console.info` диагностики E1–E9 не затронуты. |
| Conformance-таблица искала свидетельство в общем «стоге» из четырёх файлов, поэтому строка могла «исполниться» чужим тестом | medium, patch (применено) | Свидетельство ищется в файле, объявленном в `where`; строка про `sync`/`noteLifecycle` указывает на `pullFixtures.test.ts` (там они и транскрибируются, и исполняются). |
| Список запрещённых подстрок в страже транспортов содержал бы `new WebSocket(` и `implements HttpTransport` литералами, и страж валил бы сам себя (файл входит в свой же обход) | medium, patch (применено) | Строки собраны из частей; тест проверяет и себя, и `src/test/convergence`, и `realtime/__tests__`. |
| `'ws'` как подстрока в проверке зависимостей давала ложное срабатывание на `expo-web-browser` | medium, patch (применено) | Точное сравнение имён плюс отдельные префиксные проверки (`@testing-library/`, `presence-kit`). Тест зелёный на реальном `package.json`. |
| `executed`/`executed: false` без дискриминированного типа: `entry.reason` не типизировался, тест не собирался | medium, patch (применено) | Введён `ConformanceRow` (юнион) и предикат в `filter`; `tsc --noEmit` — 0. |
| Набор маршрутов `app/` в первой версии стража был выдуман (`note-view.tsx`, `note-schedule.tsx`), реальные маршруты другие | medium, patch (применено) | Список снят с диска и сверяется целиком; нового маршрута под совместную правку нет. |
| Ретроспективно: «снимок таблиц уже считают тизеры S2/S4» (утверждение стори) в репозитории не подтвердилось | medium, patch (применено) | Проверка реализована в этой стори (`openTestDatabase` + настоящий движок); отклонение названо в отчёте стори и в `## Implementation Notes`. |
| `expect(matchingFiles(...).length).toBeGreaterThan(0)` пересчитывает обход дважды — микро-цена в тесте | low, отклонено | Читаемость важнее: две строки вместо сохранённой переменной; обход по 500 файлам занимает единицы миллисекунд. |
| `readdirSync(..., { recursive: true })` ведёт себя по-разному на Windows/POSIX | false | Возвращаются относительные пути с разделителем платформы, и тест нормализует `\\` → `/`; на этом стенде (Windows) список совпал с диском. |
| Allowlist девяти файлов со словом `awareness` может «зашуметь» при следующем эпике | false (не дефект) | Это и есть утверждение AC: появление десятого файла — событие, которое обязано быть видно в диффе. Причина записана в `## Design Notes`. |
| Golden-вектор awareness в `src/protocol/golden/vectors.ts` содержит состояние с `user.name`/`color` — не нарушает ли это «awareness без контента»? | false | Вектор принадлежит кодеку E3 и проверяет round-trip библиотеки, продукт публикует пустой маркер `{}` (`realtime/__tests__/awareness.test.ts:146`, E10-S2). `src/protocol/` этой стори не меняется, а продуктовая публикация в allowlist не входит. |
| Проверка «единственный литерал 16 384» не продублирована в новой стори — не потеряно ли утверждение? | false | Стражи `src/protocol/__tests__/limits.test.ts` (сканирование продовых литералов) и `awareness.test.ts` остаются единственными и зелёными (95 тестов `src/protocol`); дублировать их запрещено AC1 стори. `awarenessFixtures.test.ts` проверяет, что они на месте. |
| `git diff`-границы (contracts, спина, transport.ts, protocol, package.json, editor-web, scripts) не проверяются тестом, только командой | false | Это состояние дерева, а не свойство кода: проверяется в `## Verification` и в отчёте; тест на `git` внутри vitest был бы вторым источником истины о репозитории. |
| `awarenessPersisted: false` проверяется и как `false`, и словами контракта — не избыточно ли? | false | Флаг и текст отвечают на разные вопросы: флаг — на «персистится ли», текст — на «можно ли класть контент». Оба в контракте 1.1.0, оба дешёвы. |

## Design Notes

Почему числа парсятся, а не пишутся. AC1 требует «контракт читается, а не пересказывается». Литерал `16384` в
тесте прошёл бы при расхождении файла и клиента — ровно тот дефект, который ловит этот тест. Поэтому значения
лимитов берутся регексами из `asyncapi.yaml`/`sync-core.json`, а тест отдельно утверждает, что сам он
десятичных литералов лимитов не содержит.

Почему «девять файлов» — тоже утверждение. Позволить `awareness` появляться где угодно и проверять только
`storage` значило бы разрешить второй источник (например, кэш присутствия в `entities`). Список из девяти
файлов — это протокол, realtime и сессия; новый файл со словом `awareness` обязан появиться в диффе стража.

Почему before/after на настоящей SQLite. «Ноль строк в таблицах awareness» вакуумно: такой таблицы нет и не
может быть, а `INSERT` в существующую таблицу страж не увидел бы. Поэтому засевается одна заметка, после
awareness-кадров и продления присутствия сравниваются счётчики всех восьми таблиц и скан `sqlite_master`.

Почему ссылка на S1, а не второй harness. Двухклиентный путь уже существует (`ChecklistLoopbackClient`,
`LoopbackTransport`); второй экземпляр в контрактном тесте стал бы вторым источником «как выглядят два
клиента». Новый тест импортирует S1 и проверяет, что отказ входящего приходит на байтах, рождённых этим путём.

Почему `console.*` проверяется узко. В `src` есть легальная диагностика E1–E9 с четырьмя `console.info`; запрет
«вообще везде» был бы ложным утверждением и заставил бы либо удалить чужую диагностику, либо ослабить тест.
Проверяется ровно обещанное: сигнальный и контентный путь эпика и любой файл, где живёт `awareness`.

## Verification

**Commands:**
- `npx tsc --noEmit` — 0; `npx oxlint` — 0 предупреждений, 0 ошибок (589 файлов);
  `npx steiger ./src` — «No problems found!»; `npx vitest run` — 236 файлов / 3278 тестов; `npm run ci` — 0.
- `npx vitest run src/test/__tests__` — 22 файла / 304 теста; `npx vitest run src/test/contract` — 7 / 64;
  `npx vitest run src/protocol` — 9 / 95 (стражи лимитов и round-trip awareness зелёные, не дублированы).
- `Select-String -Path contracts\releases\1.1.0\asyncapi.yaml -Pattern "AWARENESS|maxAwarenessBytes|awarenessPersisted|awarenessProtocol"` — 7 строк, все на месте.
- `Get-ChildItem -Recurse src\shared\lib\storage -Include *.ts | Select-String -Pattern "awareness"` — пусто.
- `Get-ChildItem -Recurse src -Include *.ts | Select-String -Pattern "INSERT INTO .*awareness|CREATE TABLE .*awareness"` — пусто.
- `Get-ChildItem -Recurse src\pages,src\widgets -Include *.ts,*.tsx | Select-String -Pattern "@?/?shared/lib"` — пусто.
- `git diff --stat`/`git status --porcelain` по `contracts`, спине, `transport.ts`, `src/protocol`, `package.json`,
  `editor-web`, `scripts`, lock-файлам — пусто.
