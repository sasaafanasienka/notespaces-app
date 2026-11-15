---
story: E7-S8
epic: E7
title: "Сквозной сценарий расписания и occurrence, раздел [E7] в замерах и отчёт эпика"
status: done
baseline_commit: 1b53b7824c724137cc35e771d8a0ec1c3ebc564b
depends_on: [E7-S5, E7-S6, E7-S7]
ad: [AD-30, AD-34, AD-39, AD-44, AD-50]
requirements: [FR1, FR2, FR3, FR4, FR5, FR6, FR7, FR8, FR9, FR10, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, AR9, AR10]
---

# E7-S8 — Сквозной сценарий расписания и occurrence, раздел `[E7]` в замерах и отчёт эпика

## Цель

Доказать эпик целиком, а не по частям, и оставить после себя число и отчёт. Стори собирает сценарий,
который проходит через все четыре новые поверхности — команды расписания, потребление из pull, окно
occurrence, overlay чек-листа — на настоящей SQLite, `FakeTransport` и фейковом сокете, и записывает
результат туда, где его найдут следующие эпики: раздел `[E7]` в `measurements.md` и
`epic-7-schedules-final-report.md`.

Числа не выдумываются. Формат — как у § `[Q1]` и § `[E6]`: стенд, дословная команда, таблица значений,
«что этот раздел не доказывает». Старые разделы (`S1–S3.4`, `G.1`, `E3H.*`, `E4-S1…S5`, `E4`, `[Q1]`,
`[E6]`) **не переписываются**: `git diff --numstat` по `measurements.md` обязан дать 0 удалений.

## User story

Как владелец продукта, я хочу видеть один прогон, в котором я назначаю расписание, получаю даты с сервера,
пропускаю один день и отмечаю пункты, — и число, которое говорит, сколько это стоит, — чтобы принять эпик по
доказательству, а не по описанию.

## Acceptance Criteria

**AC1 — Сквозной сценарий проходит целиком на настоящей SQLite и фейковом транспорте.**
**Given** пользователь, личный workspace, заметка `TEXT` в проекции и заметка `CHECKLIST`,
**When** прогоняется сценарий,
**Then** шаги идут в этом порядке и каждый проверяется утверждением:
(1) `putSchedule` для `TEXT`-заметки — `PUT_SCHEDULE` с `baseSchedule: null` и `noteBaseVersion` из
проекции; (2) push → `APPLIED`; (3) pull приносит `SCHEDULE_UPSERT` (и `NOTE_UPSERT` с `schedule`) — строка
`schedules` появляется, `Note.version` вырос; (4) `putSchedule` повторно — замена с
`baseSchedule` = подтверждённое расписание и новым `noteBaseVersion`, `generation` растёт; (5) окно
`GET /notes/{id}/occurrences?from&to` и/или pull приносят `OCCURRENCE_UPSERT` — строки `occurrences`
появляются с серверными `id` и `localDate`; (6) `setOccurrenceStatus('SKIPPED')` — `PATCH_OCCURRENCE` с
`baseVersion` occurrence; (7) `OCCURRENCE_UPSERT` со `status = SKIPPED` применяется; (8) для
`CHECKLIST`+`RECURRING` `toggleOccurrenceItem` меняет только overlay выбранного occurrence, документ не
меняется,
**And** на каждом шаге дополнительно утверждается, что `localDate` не изменился ни на одном переходе
(побайтово), что `occurrences` не появились раньше `OCCURRENCE_UPSERT`/окна, и что `schedules` не появился
раньше `SCHEDULE_UPSERT`/`NOTE_UPSERT.schedule`,
**And** ни одна команда не отправлена дважды, `duplicate: true` не даёт второго эффекта, а `REJECTED` одного
шага не мешает остальным независимым командам.

**AC2 — Порядок AD-30 и компакция не ослаблены.**
**Given** тот же прогон,
**When** сессия исполняется,
**Then** трасса шагов — `pull` (initial snapshot только без курсора) → `push` → `pull` до `hasMore:false` →
`tickets` → `yjs-exchange` → `compaction`, не более одного push и одного pull одновременно,
**And** компакция вызывается только по `DURABLE_STATE_VECTOR` этого прогона; критерий AD-34 + поправка Q1 не
изменён, DS-строка не получает `acked = 1`,
**And** `yjs_updates` не растёт от overlay-переключений (их путь вообще не пишет в контент),
**And** лимиты и коды закрытия не тронуты: кадр `1 048 576`, апдейт `921 600`, документ `524 288`,
awareness `16 384`, backoff `250…30 000`, ping `25 000`.

**AC3 — Раздел `[E7]` в `measurements.md`: стенд, команда, числа.**
**Given** прогон,
**When** он выполняется для замера,
**Then** в `measurements.md` добавлен раздел `## E7 — …` **перед** § `E4` (как это сделали § `[Q1]` и
§ `[E6]`), с подразделами: «Стенд и методика» (таблица: хост, Node, режим «только хост», настоящий SQLite,
`FakeTransport`, фикстура), «Команда (дословно)» (одна строка `npx vitest run …`), «Числа» (таблица
значений), «Что этот раздел не доказывает»,
**And** числа — фактические из прогона: страниц снапшота, батчей push, команд по типам (`PUT_SCHEDULE`,
`DELETE_SCHEDULE`, `PATCH_OCCURRENCE`), результатов по статусам, страниц pull, occurrence в окне, тикетов,
компакций, число ключей overlay, медиана времени прогона по пяти повторам,
**And** в stdout — одна строка `[E7] {…}` с этими числами; ни текста пункта, ни `checklistState`, ни
payload, ни base64, ни `localDate` как контента (AD-39),
**And** `git diff --numstat -- _bmad-output/implementation-artifacts/measurements.md` даёт **0 удалений**:
старые разделы не переписаны,
**And** если какое-то число получить нельзя, это названо в разделе прямо («на этом стенде не измерялось»),
а не заменено оценкой.

**AC4 — `epic-7-schedules-final-report.md` честен и полон.**
**Given** завершённый эпик,
**When** пишется отчёт,
**Then** он содержит: таблицу стори `E7-S1…E7-S8` со статусом и коммитами; «что доказано и чем» (с путями
тестов и фикстур); числа § `[E7]` со ссылкой; список переписанных старых ожиданий с причиной (как минимум:
`changes.ts` — три вида перестали быть `classified`; `purge.ts` — скоуп `SCHEDULE`/`OCCURRENCE`; `outbox`
— два новых типа и ветки; `storage` public API);
**And** раздел «что эпик **не** доказывает» перечисляет прямо: Q2 (серверная чистка `Y.Doc`, надгробия,
клиентский rebase), durable delete set (вариант B, контракт 1.2.0), редактор checklist (R6), awareness,
workspace и участники (R2–R4), уборка Q16-хвоста (`transport.ts`, пакеты шаблона), напоминания по
расписанию — каждый с причиной, а не молчанием,
**And** отчёт не содержит ни текста заметок, ни payload, ни `checklistState`, ни токенов (AD-39).

**AC5 — Conformance и границы.**
**Given** полный прогон,
**When** гоняют conformance,
**Then** исполняются фикстуры `recurrence` (форма валидатора, не вычисление дат), `sync` (страница и push,
включая `duplicate`), `noteLifecycle` (tombstone/restore), `yjsSchema` (`items`, дубликат id); неисполнимые
названы с причиной,
**And** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** `contracts/` (включая 1.1.0 и `fixtures.yaml`), `ARCHITECTURE-SPINE.md`,
`src/shared/api/transport.ts`, `src/protocol/`, `package.json` — без diff; новых зависимостей нет,
**And** `pages`/`widgets` не импортируют `shared/lib`; `heroui-native` — только в `shared/ui`; hex — только в
токенах,
**And** тест границ эпика `src/test/__tests__/epic7Boundaries.test.ts` подтверждает: ни одного `occ:v1:`
вне валидатора и тестов, ни одного `Date` в путях `localDate`, ни одной календарной библиотеки в
`package.json`.

## Файлы/пути

- `src/test/epic7/endToEnd.test.ts` — новый сквозной сценарий (одна группа, шаги как в AC1) и строка
  `[E7] {…}` в stdout.
- `src/test/epic7/support.ts` — фикстуры сценария: пользователь, workspace, заметка `TEXT` и `CHECKLIST`,
  курсор, детерминированные `commandId`, фейковый сервер с `SCHEDULE_UPSERT`/`OCCURRENCE_UPSERT`.
- `src/test/__tests__/epic7Boundaries.test.ts` — статический страж границ эпика (AC5).
- `_bmad-output/implementation-artifacts/measurements.md` — новый раздел `[E7]` перед § `E4`; старые разделы
  без изменений.
- `_bmad-output/implementation-artifacts/epic-7-schedules-final-report.md` — новый отчёт эпика.
- `_bmad-output/implementation-artifacts/evidence/E7-gates.txt` — вывод гейтов (допустимо вместо скриншотов:
  приёмка на устройстве в объём не входит).

**Где именно сегодняшнее состояние не соответствует (проверено по коду):**

- `src/test/` — нет ни одного сквозного сценария расписания: `src/test/contract/*` проверяет фикстуры,
  `src/test/convergence/*` — сходимость Yjs, `src/test/__tests__/notesListBoundary.test.ts` — границы списка;
  сценария уровня эпика для E7 нет.
- `_bmad-output/implementation-artifacts/measurements.md` — последние добавленные разделы: § `[Q1]`
  (`:1765`) и § `[E6]` (`:1871`), оба перед § `E4` (`:1937`); шаблон «стенд → дословная команда → числа →
  что не доказывает» уже устоялся, его и повторяем.
- `_bmad-output/implementation-artifacts/epic-6-sync-final-report.md` отсутствует как отдельный файл, но
  отчёты E1–E5 лежат рядом (`epic-1-final-report.md` … `epic-5-final-report.md`), значит формат отчёта эпика
  — устоявшийся жанр, а не изобретение.
- `_bmad-output/implementation-artifacts/deferred-work.md` — долги E6 (код отказа каскада, подписка экрана на
  `outbox`, DV вне прогона, черновики) остаются открытыми; отчёт обязан их назвать, а не «закрыть» словами.

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/test/epic7/endToEnd.test.ts --reporter=verbose
npx vitest run src/test/__tests__/epic7Boundaries.test.ts
npx vitest run src/test/contract
npx vitest run
npm run ci
```

Числа `[E7]` (AC3):

```text
npx vitest run src/test/epic7/endToEnd.test.ts --reporter=verbose
Select-String -Path _bmad-output\implementation-artifacts\measurements.md -Pattern "^## E7|^## \[E7\]|^## E6|^## Q1|^## E4"
```

Старые разделы не переписаны (AC3):

```text
git diff --numstat -- _bmad-output/implementation-artifacts/measurements.md
```

Первое число в выводе — добавленные строки, второе обязано быть `0`.

Границы эпика (AC5):

```text
Select-String -Path src -Pattern "occ:v1:" -Include *.ts,*.tsx
Select-String -Path src -Pattern "rrule|date-fns|react-native-calendars|@react-native-community/datetimepicker"
Select-String -Path package.json -Pattern "rrule|date-fns|calendar|datetimepicker"
Select-String -Path src\pages,src\widgets -Pattern "shared/lib" -Include *.ts,*.tsx
```

Вторая и третья команды обязаны быть пустыми; первая — находить только тесты и валидатор.

Диф границ:

```text
git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
```

## Вне объёма

Новые правила синхронизации: стори только собирает доказательства и пишет документы. Изменение порядка
AD-30, критерия AD-34/Q1, лимитов, кодов закрытия, `transport.ts`, `src/protocol/` — запрещено. Приёмка на
устройстве и эмуляторе — по требованию, а не по умолчанию (в отчёте это названо). Правки `contracts/`
(включая `fixtures.yaml`) и спины. Новые зависимости. Числа «на глаз»: отсутствие числа называется, а не
оценивается. Закрытие долгов чужих эпиков (Q2, вариант B, R6, awareness, R2–R4, Q16-хвост) — они
перечисляются как открытые, а не «попутно исправляются».

Долги, которые эта стори **не** закрывает и не прячет: Q2 (серверная чистка `Y.Doc`, надгробия, клиентский
rebase) — уровень поколений и объёма документа; durable delete set (вариант B, контракт 1.2.0) —
подтверждение удалений в Yjs; редактор checklist (R6) — добавление/удаление/переименование пунктов; awareness
— протокол умеет, UI не делается; workspace и участники (R2–R4) — онлайн-мутации AD-48; уборка Q16-хвоста
(`transport.ts`, пакеты шаблона) — отдельная работа перед нативным релизом; напоминания по расписанию —
Deferred (нет канала и семантики доставки).

## Ссылки на AD

- **AD-30** — порядок сессии и единственность push/pull: сквозной прогон обязан показать тот же порядок,
  что и § `[E6]`, а не новый.
- **AD-34 (+ поправка Q1)** — компакция только по durable state vector; сквозной сценарий не даёт повода
  ослабить критерий, и DS-строка не получает `acked = 1`.
- **AD-39** — наблюдаемость без секретов и контента: в замер и отчёт идут только длины, счётчики, коды и
  время.
- **AD-44** — conformance как часть определения готовности: фикстуры исполняются в CI, а не «работает у меня».
- **AD-50** — слои: сквозной тест живёт в `src/test`, не в срезах; страницы не импортируют движки.

## Задачи (чеклист)

- [x] `src/test/epic7/support.ts`: фикстуры пользователя/workspace/двух заметок, детерминированные
      `commandId`, фейковый сервер с `SCHEDULE_UPSERT`/`OCCURRENCE_UPSERT`.
- [x] `endToEnd.test.ts`: восемь шагов AC1 с утверждением на каждом; `localDate` побайтово на всех переходах.
- [x] Утверждения «проекция не опережает подтверждение»: `schedules`/`occurrences` не появляются раньше
      `SCHEDULE_UPSERT`/`OCCURRENCE_UPSERT`.
- [x] Трасса порядка AD-30 в прогоне; компакция только по DV.
- [x] Строка `[E7] {…}` в stdout; числа без контента.
- [x] § `[E7]` в `measurements.md` перед § `E4`: стенд, дословная команда, числа, «что не доказывает».
- [x] `git diff --numstat` по `measurements.md` — 0 удалений.
- [x] `epic-7-schedules-final-report.md`: стори, что доказано и чем, числа, переписанные ожидания, честный
      перечень «не доказывает», открытые вопросы.
- [x] `epic7Boundaries.test.ts`: `occ:v1:` только в валидаторе/тестах, нет календарных библиотек, нет
      `shared/lib` в `pages`/`widgets`.
- [x] Conformance: `recurrence`, `sync`, `noteLifecycle`, `yjsSchema`; неисполнимых нет.
- [x] Гейты 0; границы без diff. Коммит `feat(E7-S8): …` делает разработчик стори.

## Отчёт по сборке

### Что изменено

Эпик доказан целиком, а не по частям: один прогон прошёл все четыре поверхности — команды
расписания, потребление из pull, окно occurrence, overlay чек-листа — на настоящей SQLite,
`FakeTransport` и настоящем `Y.Doc`, и оставил после себя число и отчёт. Продуктовый код не
менялся: сценарий собран существующими движками S1–S7, и если бы он не прошёл, это была бы
находка для отчёта, а не повод править движок.

- **`src/test/epic7/support.ts`** (новый) — фикстура сценария: пользователь, личный workspace,
  `TEXT` и `CHECKLIST` в проекции через pull, настоящий хвост `CHECKLIST` из двух строк
  (`commitLocalUpdate`: структуры и чистое удаление), DV из этого документа, настоящий клиент
  поверх `FakeTransport`, окно как два контрактных шага (`listNoteOccurrences` + общая
  транзакционная запись движка), порты `createSyncSession` с боевыми
  `createPushRunner`/`createPullRunner` и компакцией `compactWithDurableStateVector` по DV
  прогона. Формы изменений переиспользованы из `pullSupport`/`pushSupport`, `commandId` —
  детерминированные.
- **`src/test/epic7/endToEnd.test.ts`** (новый) — восемь шагов AC1 по порядку: `putSchedule`
  (`baseSchedule: null`, `noteBaseVersion` из проекции) → push `APPLIED` → pull с
  `SCHEDULE_UPSERT`/`NOTE_UPSERT.schedule` (`Note.version` 1 → 2) → замена расписания
  (`baseSchedule` = подтверждённое, версия 2, `generation` 1 → 2) → окно и pull приносят
  `OCCURRENCE_UPSERT` (три строки, даты — байты фикстуры, курсор окно не двигает) →
  `setOccurrenceStatus('SKIPPED')` (`baseVersion` occurrence) → `OCCURRENCE_UPSERT` со
  `SKIPPED` (версия 2, дата та же) → `toggleOccurrenceItem` для `CHECKLIST` + `RECURRING`
  (полная карта, документ и `yjs_updates` байт-в-байт). Поверх — повтор с `duplicate: true`
  после обрыва сети (два тела `POST /sync/push` совпали побайтово, второй строки в очереди
  нет) и батч `APPLIED` + `REJECTED` (отказ одной команды не помешал другой и не тронул
  проекцию).
- **Числа** — пять прогонов на свежих базах внутри теста; геометрия сверяется между ними,
  время — медиана; печатается одна строка `[E7] {…}` (`process.stdout.write`), в ней только
  счётчики, типы, коды и время.
- **`src/test/__tests__/epic7Boundaries.test.ts`** (новый) — страж эпика: `occ:v1:` только в
  тестах, ни одного `Date.parse`/`new Date(`/`toISOString`/`toLocaleDateString` в путях
  `localDate`, ни одной календарной библиотеки (конфиг и импорты), `pages`/`widgets` без
  `shared/lib`, `heroui-native`/`StyleSheet.create`/hex только в `shared/ui` и `config`,
  сквозной сценарий собирается движком (нет `pushSyncCommands`/`pullSyncChanges`/своей
  транзакции), § `[E7]` стоит перед § `E4`, а прежние разделы на месте.
- **`measurements.md`** — новый § `[E7]` перед § `E4`: стенд и методика, дословная команда,
  таблица чисел, «что этот раздел не доказывает».
- **`epic-7-schedules-final-report.md`** (новый) — таблица стори E7-S1…S8 со статусами и
  коммитами, «что доказано и чем» с путями тестов и фикстур, числа § `[E7]`, семь
  переписанных старых ожиданий с причинами, честный перечень «не доказывает» (Q2, вариант B,
  R6, awareness, R2–R4, Q16-хвост, напоминания, сервер и сеть, устройство), открытые вопросы,
  гейты и границы.
- **`evidence/E7-gates.txt`** (новый) — дословный вывод всех гейтов, границ, conformance и
  оговорка про `Select-String` с каталогом в `-Path`.

### Переписанные старые ожидания (и почему)

**Нет.** Стори не меняет продуктовый код, поэтому ни одно существующее утверждение не
правилось. Добавлены только новые файлы: `src/test/epic7/{support,endToEnd.test}.ts`,
`src/test/__tests__/epic7Boundaries.test.ts`, § `[E7]`, финальный отчёт и evidence. Полный
список переписанных ожиданий **эпика** (S1–S7) с причинами — в разделе 4 финального отчёта
(как минимум: `changes.ts` — три вида перестали быть `classified`; `purge.ts` — скоуп
`SCHEDULE`/`OCCURRENCE`; `outbox` — два новых типа и ветки; `storage` public API).

### Числа гейтов (2026-11-15, все exit 0)

`npx tsc --noEmit` — 0. `npx oxlint` — «Found 0 warnings and 0 errors» (486 файлов, 97
правил). `npx steiger ./src` — «No problems found!». `npx vitest run
src/test/epic7/endToEnd.test.ts --reporter=verbose` — 1 файл / 1 тест, строка `[E7]`:
8 сессий, 1 страница снапшота, 6 батчей / 7 команд (`PUT_SCHEDULE` 2, `PATCH_OCCURRENCE` 4,
`DELETE_SCHEDULE` 1), `APPLIED` 6 / `REJECTED` 1 / `CONFLICT` 0 / `duplicate` 1, 9 страниц
pull, 16 тикетов, 8 компакций (с работой 1), 3 occurrence, 2 даты в окне, 3 ключа overlay,
1 строка хвоста (`acked = 0`), медиана 76,86 мс (повторы 75,81 / 76,22 / 76,53).
`npx vitest run src/test/__tests__/epic7Boundaries.test.ts` — 9. `npx vitest run
src/test/contract` — 6 файлов / 37 тестов. `npx vitest run` — **186 файлов / 2275 тестов**
(было 184 / 2265). `npm run ci` — 0. Границы (`contracts/`, спина, `transport.ts`,
`src/protocol/`, `package.json`) — без diff; новых зависимостей нет. `git diff --numstat` по
`measurements.md` — `97 0`. Evidence: `evidence/E7-gates.txt`.

### Отклонения

1. **Окно в сценарии — двумя контрактными половинами, а не контроллером.** Публичный API
   `entities/occurrence` идёт через баррель среза, а баррель ре-экспортирует UI и тянет
   React Native, которого в node-тесте нет (`Flow is not supported`). Поэтому шаг (5) зовёт
   `client.listNoteOccurrences` + `applyOccurrenceUpsertsInTransaction` — ровно те две
   половины, из которых собран `createAppOccurrenceWindow` (E7-S6); композицию проверяет
   статический страж `occurrenceBoundary`, а поведение окна — тесты E7-S6. Проверяемое
   свойство («окно не пишет своим SQL, курсор не двигает») сохранено.
2. **Пять повторов внутри одного теста, а не пять тестов.** Геометрия прогона сверяется между
   повторами (`toEqual` без `durationMs`), время — медиана; поэтому в stdout одна строка
   `[E7]`, как требует AC3.
3. **`medianRunMs` гуляет между запусками** (75,81–76,86 мс): в § `[E7]` записано значение
   прогона, чей вывод лежит в evidence, и перечислены остальные. Это хостовое измерение без
   порога, а не свойство конвейера.
4. **Компакций 8, с работой 1.** DV приходит в каждом прогоне (как сервер шлёт его на каждый
   апдейт), поэтому компакция вызывается каждую сессию; после первой она отвечает
   `ALREADY_COMPACTED`, и DS-строка остаётся `acked = 0`. Это число, а не дефект, и оно так и
   названо в § `[E7]`.
5. **`duplicate` смоделирован обрывом сети.** Тот же батч ушёл второй раз (политика повтора
   push-движка), сервер ответил `duplicate: true`; байты двух тел совпали, второй строки в
   очереди нет, версия проекции выросла на одну доставку. Это повтор одной попытки, а не второй
   push за прогон (AC2).
6. **`Select-String -Path <каталог> -Include …` в PowerShell 5.1 не сканирует каталог**,
   поэтому три команды «Проверки» с каталогом в `-Path` пусты по построению; эквивалентные
   рекурсивные проверки и их результаты записаны в evidence § 10 (в частности: 11 упоминаний
   `shared/lib` в `pages`/`widgets` — все в комментариях и в существующем страже
   `webviewBoundary.test.ts`, ни одного импорта).
7. **Число «occurrence в окне» = 2, «строк occurrences» = 3.** Одна строка пришла страницей
   pull (`TEXT`), две — окном (`CHECKLIST`); в отчёте это разные числа, а не одно «на глаз».
8. **Долги чужих эпиков не закрывались.** `deferred-work.md` не менялся: Q2, вариант B, R6,
   awareness, R2–R4, Q16-хвост, напоминания и долги E6/E7 перечислены в финальном отчёте как
   открытые.

### Открытые вопросы

- **Снимок строк occurrence не перечитывается после pull** (открытый вопрос E7-S7, кандидат
  в отдельную работу): запаркованный pull'ом конфликт виден только на следующем
  чтении/жесте, подписки страницы на прогон нет.
- **Контроллер окна не исполняется в node-тесте** (следствие отклонения 1): его половины
  покрыты тестами E7-S6, композиция — статическим стражем. Если появится рендерер в стеке,
  сквозной сценарий сможет позвать `createAppOccurrenceWindow` напрямую.
- **`DELETE_SCHEDULE` после `APPLIED`-`PUT_SCHEDULE` без подтверждённого расписания**
  (E7-S3, `deferred-work.md`): жест «убрать» теряется до следующего pull. В этом сценарии
  удаление проверено на подтверждённом расписании, поэтому долг не проявляется, но и не
  закрыт.
