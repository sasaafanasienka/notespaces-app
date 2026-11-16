---
story: E9-S6
epic: E9
title: "Сквозной сценарий, `[E9]` и отчёт эпика"
status: ready
baseline_commit: 272052c09c40ab23ad8b92c0d6f45fe75fd31bb0
depends_on: [E9-S4, E9-S5]
ad: [AD-30, AD-34, AD-39, AD-44, AD-49, AD-50]
requirements: [FR2, FR4, FR5, FR6, FR8, FR9, FR10, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, NFR11, AR2, AR3, AR4, AR5, AR7, AR11, AR12]
---

# E9-S6 — Сквозной сценарий, `[E9]` и отчёт эпика

## Цель

Доказать эпик целиком одним прогоном на настоящей SQLite, настоящем `Y.Doc` и `FakeTransport`:
`CHECKLIST`-заметка приходит в проект → пользователь добавляет три пункта → отмечает один → переставляет →
удаляет один → переживает перезапуск (документ собирается `snapshot + tail`) → правит офлайн → pull сводит
чужие изменения → recurring-заметка берёт `checked` из overlay и не пишет документ. Затем — раздел `[E9]` в
`measurements.md` и `epic-9-checklist-final-report.md`.

Два правила, которые здесь видны и нигде больше не проверяются:

1. **Эпик доказывается исходом, а не набором юнит-тестов.** Один прогон проходит все механизмы S1–S5 подряд,
   и порядок AD-30 в нём не переставляется: `pull` (snapshot — только без курсора) → `push` → `pull` до
   `hasMore:false` → `tickets` → `yjs-exchange` → `compaction`.
2. **Числа берутся из прогона, а не из ожиданий.** В `[E9]` попадают только те числа, которые прогон
   действительно печатает (пункты, строки `yjs_updates`, переотправки, байты документа, медиана времени);
   отсутствие числа называется, а не заменяется оценкой.

## User story

Как владелец продукта, я хочу видеть один воспроизводимый прогон, в котором чек-лист проживает полный путь —
наполнение, отметка, перестановка, удаление, перезапуск, офлайн, сведение, recurring-отметка, — чтобы
принимать эпик по числу и трассе, а не по обещаниям.

## Acceptance Criteria

**AC1 — Сценарий проходит целиком и каждый шаг проверен.**
**Given** `CHECKLIST`-заметку в проекции с каноническим документом (как он приходит сервером; создание
`CHECKLIST`-заметки из UI — вне объёма эпика, Приложение B, п. 1),
**When** прогоняется сценарий,
**Then** по шагам проверяется:
**And** добавление трёх пунктов: в `items` три элемента, `id` — ULID, `text` — `Y.Text`, `checked = false`,
порядок — порядок добавления;
**And** отметка одного пункта (без расписания или `ONE_TIME`): меняется `checked` в документе, `id` и `text`
не меняются, `PATCH_OCCURRENCE` не ставится;
**And** перестановка: порядок изменился, набор `id` тот же, тексты и `checked` сохранены;
**And** удаление одного пункта: осталось два, удалённый `id` не вернулся, появилась строка `yjs_updates` с
delete set;
**And** перезапуск: документ, собранный `snapshot + tail` из базы, читается теми же двумя пунктами с теми же
`id`/текстами/`checked`;
**And** офлайн-правка: строка `acked = 0`, `send` вернул `false`, правка не потеряна;
**And** `connected` → переотправка: ушли те же байты в порядке `seq`, `acked` не изменился;
**And** pull сводит входящий апдейт (чужой пункт): локальный документ содержит и свои два пункта, и входящий,
`acked` не снят, `PARKED`/`RESOLVED` не появились;
**And** recurring-заметка (`CHECKLIST` + `RECURRING`): переключение пункта идёт через
`toggleOccurrenceItem`, `checklistState` — полная карта, документ **не** изменился и новых строк
`yjs_updates` не появилось; `checked` в документе этой заметки не читается.

**AC2 — Ни одного второго пути и ни одной переставленной ступени.**
**Given** прогон,
**Then** в `outbox` не появилось ни одной строки от действий чек-листа, `POST /sync/push` с командой
чек-листа не отправлялся ни разу (команд для пунктов в `SyncCommand` контракта нет),
**And** порядок AD-30 не изменён: `phases` каждой сессии совпадает с `SYNC_SESSION_PHASES`, ровно один push и
один pull за сессию, страница и курсор — одной транзакцией,
**And** компакция вызывается только по DV; DS-строка после удаления пункта остаётся `acked = 0`; второго
критерия нет,
**And** схема остаётся v7: `LATEST_SCHEMA_VERSION = 7`, миграций и новых таблиц нет,
`SESSION_SCOPED_TABLES` — те же восемь таблиц.

**AC3 — Раздел `[E9]` в `measurements.md`.**
**Given** `_bmad-output/implementation-artifacts/measurements.md`,
**Then** добавлен раздел `## E9 — сквозной сценарий чек-листа (<дата>)` со:
стендом (хост, PowerShell 5.1, Node, `yjs`, режим «только хост: настоящая SQLite, `FakeTransport`, фейковый
сокет», фикстура, сценарий, число повторов),
дословной командой запуска,
таблицей чисел (пунктов добавлено/удалено, строк `yjs_updates`, переотправок и их байтов, байтов документа
после сценария, сессий, страниц, багчей, тикетов, компакций, медианы времени),
**And** ни одного текста пункта, ни `checklistState`, ни payload, ни base64 в разделе нет (AD-39): печатаются
только счётчики, коды, размеры и время,
**And** **Given** старые разделы (§ S1–S3.4, G.1, E3H.*, E4-S1…S5, `E4`, `[Q1]`, `[E6]`, `[E7]`, `[E8]`),
**Then** они **не переписаны**: `git diff --numstat` по файлу даёт **0 удалений**,
**And** есть подраздел «Что этот раздел не доказывает» с причинами (см. AC5; как минимум: время хостовое,
сервер не участвует, устройство не проверялось).

**AC4 — Отчёт эпика.**
**Given** `_bmad-output/implementation-artifacts/epic-9-checklist-final-report.md`,
**Then** он содержит: список стори со статусом и чем каждая проверена; что доказано и чем (по пунктам, с
путями тестов); числа § `[E9]`; переписанные старые ожидания — все, с причиной (S1: `addItem` +
фикстуры-строители E7; S2: режим `noteViewState`; S3: словарь `testID`; S4: `titleWriter` через
`resolveNoteTitle`; S5: `noteSession` + переотправка);
**And** честный перечень того, что эпик **не** доказывает: R7 и awareness (и названный риск перестановки при
нескольких писателях), вариант B (durable delete set, контракт 1.2.0), Q2 (серверная чистка `Y.Doc`,
клиентский rebase), создание `CHECKLIST`-заметки из UI, долги E4 (исход применения апдейта в мосте, цена
проверки предела), уборка Q16, поиск/вложения/E2EE/web/PWA, приёмка на устройстве, Node 22.23.4 против 24.x
спины,
**And** открытые вопросы названы отдельным разделом (минимум: переотправка работает только для открытой
заметки; поведение при одновременной перестановке; ручной заголовок чек-листа не редактируется с экрана).

**AC5 — Conformance и границы.**
**Given** прогон и полный набор тестов,
**Then** фикстуры `yjsSchema` исполняются (пустой CHECKLIST, дубликат `id`, строковый `text`, неизвестное
поле); неисполнимое названо с причиной,
**And** `contracts/` (включая 1.1.0, `fixtures.yaml`, `checksums.sha256`, `sync-core.json`),
`ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts`, `src/protocol/`, `package.json`, `editor-web/`,
`scripts/` — без diff; новых зависимостей нет,
**And** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** evidence — `_bmad-output/implementation-artifacts/evidence/E9-gates.txt` (коды гейтов, число файлов и
тестов, без содержимого).

## Файлы/пути

- `src/test/epic9/support.ts` — **новый**: пользователь и личный workspace, `CHECKLIST`-заметка в проекции с
  каноническим документом, `TEXT`/`RECURRING`-заметка для overlay-шага, фейковый сервер (`pull` с
  входящим апдейтом и `OCCURRENCE_UPSERT`), фейковый сокет, детерминированные `commandId`/`epoch`.
- `src/test/epic9/endToEnd.test.ts` — **новый**: сценарий AC1 целиком, печать одной строки `[E9] {…}` со
  счётчиками.
- `src/test/__tests__/epic9Boundaries.test.ts` — **новый**: статический страж эпика (нет `outbox`-команд
  чек-листа, нет `PATCH_OCCURRENCE` в документном пути, нет `Yjs` в overlay-пути, нет hex/`StyleSheet.create`
  вне `shared/ui`, нет `shared/lib` в `pages`, `editor-web` не упоминается).
- `_bmad-output/implementation-artifacts/measurements.md` — **правится**: новый раздел `[E9]` (перед
  § `E4`, как § `[Q1]`, `[E6]`, `[E7]`, `[E8]`; старые разделы не переписываются).
- `_bmad-output/implementation-artifacts/epic-9-checklist-final-report.md` — **новый**: отчёт эпика.
- `_bmad-output/implementation-artifacts/evidence/E9-gates.txt` — **новый**: коды гейтов.

**Где именно сегодняшнее поведение отсутствует (проверено по коду):**

- `src/test/epic7/endToEnd.test.ts`, `src/test/epic8/endToEnd.test.ts` — образцы прогона и печати строки
  `[E7]`/`[E8]`; `src/test/epic9/` не существует.
- `_bmad-output/implementation-artifacts/measurements.md:2034` — раздел `[E8]` последний из добавленных;
  раздела `[E9]` нет. Формат чисел берётся из `[E7]`/`[E8]` (стенд, дословная команда, таблица, «что не
  доказывает»).
- `_bmad-output/implementation-artifacts/epic-9-checklist-final-report.md` — файла нет; образец —
  `epic-8-workspaces-final-report.md`.
- `src/test/__tests__/epic8Boundaries.test.ts` — образец стража эпика; `epic9Boundaries` нет.

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/test/epic9/endToEnd.test.ts --reporter=verbose
npx vitest run src/test/__tests__/epic9Boundaries.test.ts
npx vitest run src/test/contract
npx vitest run
npm run ci
git diff --numstat -- _bmad-output/implementation-artifacts/measurements.md
git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json editor-web scripts
git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json editor-web scripts
```

`git diff --numstat` по `measurements.md` обязан показать **0 удалений** (формат строки: `<добавлено>\t0\t<путь>`);
две последние команды — пустые.

Один путь и отсутствие контента в выводе (AC1, AC2, AC3):

```text
npx vitest run src/test/epic9/endToEnd.test.ts --reporter=verbose 2>&1 | Select-String -Pattern "\[E9\]"
Get-ChildItem -Recurse src\test\epic9 -Include *.ts | Select-String -Pattern "POST /sync/push|CREATE_NOTE|yjs_updates.*INSERT"
```

Вторая — пустая: сценарий не создаёт команд чек-листа в outbox и не пишет `yjs_updates` в обход контентного
слоя.

Раздел и его границы (AC3):

```text
Select-String -Path _bmad-output\implementation-artifacts\measurements.md -Pattern "^## E9"
Select-String -Path _bmad-output\implementation-artifacts\measurements.md -Pattern "\[E9\]"
Get-Content _bmad-output\implementation-artifacts\measurements.md -Encoding UTF8 | Select-String -Pattern "^## "
```

Третья — подтверждает, что старые заголовки разделов на месте (ни один не переименован и не удалён).

## Вне объёма

Новый продуктовый код: стори ничего не меняет в `src`, кроме тестов и документов. Создание
`CHECKLIST`-заметки из UI, R7/awareness, вариант B, Q2, приёмка на устройстве, Node 24.x, любые новые
зависимости, правки `contracts/`, спины, `transport.ts`, `src/protocol/`, `package.json`, `editor-web/`,
`scripts/`, миграции.

Долги, которые эта стори **не** закрывает и не прячет: R7 и awareness (включая риск перестановки при
нескольких писателях), вариант B (удаление пункта не подтверждается), Q2, создание `CHECKLIST`-заметки,
долги E4, Q16-хвост, поиск/вложения/E2EE/web, приёмка на устройстве, Node 22.23.4 против 24.x спины,
переотправка хвоста только для открытой заметки.

## Ссылки на AD

- **AD-30** — порядок сессии не переставляется; прогон это проверяет трассой, а не числом.
- **AD-34** (+ Q1) — компакция только по DV; DS-строка `acked = 0` после удаления пункта.
- **AD-39** — в отчётах и evidence только id, коды, счётчики, размеры и время.
- **AD-44** — conformance: фикстуры исполняются, неисполнимое названо.
- **AD-49** — авторитет `checked`: recurring берёт overlay, документ не пишется.
- **AD-50** — слои: прогон не создаёт второго пути и не обходит публичные API.

## Задачи (чеклист)

- [ ] `src/test/epic9/support.ts`: фикстура пользователя, `CHECKLIST`-заметки, `RECURRING`-заметки, фейковый
      сервер и сокет; детерминированные идентификаторы.
- [ ] `endToEnd.test.ts`: сценарий AC1 целиком (3 пункта → отметка → перестановка → удаление → перезапуск →
      офлайн → переотправка → pull → recurring overlay).
- [ ] Печать строки `[E9] {…}` со счётчиками (без текста пунктов и без `checklistState`).
- [ ] Проверка «ни одной строки `outbox`» и «ни одного `POST /sync/push` с командой чек-листа».
- [ ] Проверка порядка AD-30 и одной транзакции на страницу.
- [ ] `epic9Boundaries.test.ts`: статический страж эпика.
- [ ] `measurements.md`: раздел `[E9]` в формате `[E7]`/`[E8]`; `git diff --numstat` — 0 удалений.
- [ ] `epic-9-checklist-final-report.md`: стори, доказательства, числа, переписанные ожидания, «что не
      доказывает», открытые вопросы.
- [ ] `evidence/E9-gates.txt`: коды гейтов и число файлов/тестов.
- [ ] Гейты 0; границы без diff. Коммит `feat(E9-S6): …` делает разработчик стори.

## Отчёт по сборке
