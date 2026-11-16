---
story: E9-S6
epic: E9
title: "Сквозной сценарий, `[E9]` и отчёт эпика"
status: done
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

- [x] `src/test/epic9/support.ts`: фикстура пользователя, `CHECKLIST`-заметки, `RECURRING`-заметки, фейковый
      сервер и сокет; детерминированные идентификаторы.
- [x] `endToEnd.test.ts`: сценарий AC1 целиком (3 пункта → отметка → перестановка → удаление → перезапуск →
      офлайн → переотправка → pull → recurring overlay).
- [x] Печать строки `[E9] {…}` со счётчиками (без текста пунктов и без `checklistState`).
- [x] Проверка «ни одной строки `outbox`» и «ни одного `POST /sync/push` с командой чек-листа».
- [x] Проверка порядка AD-30 и одной транзакции на страницу.
- [x] `epic9Boundaries.test.ts`: статический страж эпика.
- [x] `measurements.md`: раздел `[E9]` в формате `[E7]`/`[E8]`; `git diff --numstat` — 0 удалений.
- [x] `epic-9-checklist-final-report.md`: стори, доказательства, числа, переписанные ожидания, «что не
      доказывает», открытые вопросы.
- [x] `evidence/E9-gates.txt`: коды гейтов и число файлов/тестов.
- [x] Гейты 0; границы без diff. Коммит `feat(E9-S6): …` делает разработчик стори.

## Отчёт по сборке

**Старт:** `git rev-parse HEAD` = `c17ea26242b61b4fd2c39908f732cf4d723d9a44` (коммит E9-S5), дерево чистое
(`git status --porcelain` пуст). Baseline из шапки стори — `272052c0` (нарезка эпика); реализация начата с
`c17ea26`, родительский гейт после S5 подтверждён оркестратором: 229 файлов / 3118 тестов.

### Что изменено

Продуктовый код **не менялся**: стори — приёмочная, и это названо в её «Вне объёма». Изменены только
тесты и документы.

- `src/test/epic9/support.ts` — **новый**: `openEpic9Scenario()` — настоящая SQLite, `FakeTransport` с
  журналом вызовов, фейковый realtime-порт (`emitStatus`/`emitUpdate`/`sends`/`setSendResult`), фабрика
  `NoteSessionDeps` (`readNote` через `readChecklistScheduleKind`, `readAvailability` =
  `readNoteContentState`, `openDocument` = `openNoteDocument` + запись `snapshotStateBytes`/`tailCount`,
  `downloadContent` = `loadNoteContent`, `receiveUpdate` = `receiveRemoteUpdate`, двери
  `commitChecklistMutation`/`commitLocalUpdate`/`resendPendingTail`), сессия AD-30 с `recordingDriver`
  (счётчик эксклюзивных транзакций pull), шаги `script/run/readCursor/tailRows/outboxRows/occurrence/snapshot`
  и фикстуры двух заметок. Пустой документ первой заметки — **байты контрактной фикстуры** `yjsSchema`
  (`src/test/contract/fixtures.ts`), второй документ собран писателями контентного слоя; оба приходят телом
  `GET /notes/{id}/content`, а не пишутся тестом в SQL.
- `src/test/epic9/endToEnd.test.ts` — **новый**: сценарий AC1 целиком на 5 повторов и одна строка `[E9]`
  через `process.stdout.write`.
- `src/test/__tests__/epic9Boundaries.test.ts` — **новый**: 16 статических стражей эпика (второй путь
  записи, overlay-путь без Yjs, единственный резолвер авторитета, слои и hex, схема v7 и восемь таблиц,
  § `[E9]` между `[E8]` и `E4`, обязательные разделы и долги отчёта, коды evidence, «прогон идёт продуктом»,
  печать без контента, conformance-строки `yjsSchema` с исполнением и адресами).
- `_bmad-output/implementation-artifacts/measurements.md` — **правится**: новый раздел
  `## E9 — сквозной сценарий чек-листа (2026-11-16)` перед § `E4` (101 добавленная строка, **0 удалений**).
- `_bmad-output/implementation-artifacts/epic-9-checklist-final-report.md` — **новый**: 8 разделов (стори,
  доказательства, числа, переписанные ожидания S1–S5, «что не доказывает», открытые вопросы, гейты и
  границы, как читать доказательства).
- `_bmad-output/implementation-artifacts/evidence/E9-gates.txt` — **новый**: коды гейтов, числа, стражи и
  строка `[E9]`, без содержимого.
- Спека `_bmad-output/implementation-artifacts/spec-e9-s6-…md` — **новая**.

### Сценарий: что и чем проверено

| Шаг | Утверждения |
| --- | --- |
| Приход | initial snapshot даёт 2 строки `notes`, 1 строку `schedules`, 1 `occurrences`; открытие даёт `phase = ready`, `connection = offline`, снапшот из `GET …/content` (`snapshotStateBytes > 0`, `tailCount = 0`), 0 строк хвоста, 0 кадров, `kind = items`, `empty = true`, `title = ""`; 0 строк `outbox` |
| Добавление трёх | `itemCount` 1→2→3, у каждого элемента ключи ровно `['id','text','checked']`, `id` проходит `ULID_PATTERN`, `text instanceof Y.Text`, `checked === false`; тексты и порядок — порядок добавления; `canToggle = true` |
| Отметка | `checked` в документе `[false, true, false]`; `id` и тексты не изменились; `outbox` — 0 строк (`PATCH_OCCURRENCE` не ставится); хвост вырос на одну строку |
| Перестановка | порядок `[id2, id1, id3]`; набор `id` тот же; тексты и `checked` каждого пункта совпадают до/после (`toEqual` по `{id,text,checked}`) |
| Удаление | осталось 2 пункта; удалённого `id` нет; последняя строка — чистый delete set (`carriesOnlyDeleteSet`), `acked = 0`; `outbox` — 0 |
| Компакция + перезапуск | `compacted = true`, `coveredUpdates = (строк до компакции − 1)`, `deleteSetRowSeq` = seq DS-строки; после — ровно одна строка хвоста (DS, `acked = 0`) и строка `yjs_snapshot`; новая сессия открывает `snapshot + tail` (`snapshotStateBytes > 0`, `tailCount = 1`) и читает те же два пункта; `GET …/content` за прогон ровно один |
| Офлайн | оба действия `{ok: true, sent: false}`; 3 строки хвоста, все `acked = 0`; `view.pendingSend` и `state.pendingSend` истинны; пункт и его текст на месте |
| `connected` | 3 кадра в порядке `seq`, `sameBytes` с байтами соответствующих строк, `noteId` тот же; хвост до/после совпадает (`toEqual`, включая `acked`); `pendingSend` снят |
| Слияние | 4 пункта в порядке «два выживших → офлайн-пункт → чужой»; у локальных тексты и `checked` не переписаны; текст чужого — на месте; 4 строки хвоста, все `acked = 0`; `outbox` — 0; `PARKED`/`RESOLVED` — 0; компакций по-прежнему одна (DV не приходил) |
| Recurring | `resolveChecklistAuthority('CHECKLIST','RECURRING') = overlay`, `checklistCheckAction` → `mode = overlay`, `canCheck = false`; в режиме документа первый пункт `checked = true`, в режиме overlay — все `false` и `canToggle = false`; `commandId` не null; байты документа до/после равны; строк хвоста у заметки 0 до и после; в `outbox` одна строка `PATCH_OCCURRENCE`/`PENDING` с `entity_id` occurrence и **полной** картой дня (прежняя отметка сервера + новая) |

AC2 отдельным блоком: DS-строка `acked = 0`; снимок таблиц (`outbox` 1, `access_revocations` 0, `notes` 2,
`schedules` 1, `occurrences` 1, `schema_version` 7); `SESSION_SCOPED_TABLES` — те же восемь; единственная
строка очереди — `PATCH_OCCURRENCE`; `PARKED`/`RESOLVED` — 0; `POST /sync/push` за прогон — **0**; все
записанные ответы `200`; число эксклюзивных транзакций pull равно числу страниц; шаги транспорта
израсходованы (`remaining = 0`).

### Что проверено утверждением, а что — только «не упало»

Проверено утверждением: всё в таблице выше, плюс точные числа строки `[E9]` (4/1/4/1, 4 строки хвоста, 1
DS-строка, 3 ожидающих, 3 переотправки, 3 сессии, 1 компакция, 4 страницы pull, 2 тикета, 2 чтения
контента, 0 push) и форма печати (ключи, отсутствие контента и base64).

Только «не упало», без отдельного утверждения: (1) проводка хука `useOpenNote` — фикстура собирает
`NoteSessionDeps` сама, поэтому доказан контроллер и дверь, а не композиция React; (2) планирование
пересчёта заголовка из `commitLocalUpdate` (`doc` передаётся) — писатель в прогоне инертный, запись в
`notes.title` не проверяется (это S4); (3) порт `recordDurableStateVector` — DV в прогоне считает фикстура,
порт `noteSession` не исполняется; (4) уведомление `onLocalCommit` — не проверяется (в фикстуре его нет);
(5) условный `GET` с `If-None-Match`/`304` — не исполняется: в прогоне два первых скачивания; (6) пути
чужого `epoch`, fence и карантина в этом прогоне не повторяются — они доказаны S5 и остались зелёными.

### Гейты и числа (стенд Windows, Node v22.23.4, yjs 13.6.33)

| Гейт | Код | Числа |
| --- | --- | --- |
| `npx tsc --noEmit` | 0 | — |
| `npx oxlint` | 0 | 0 warnings / 0 errors, 582 файла |
| `npx steiger ./src` | 0 | «No problems found» |
| `npx vitest run src/test/epic9/endToEnd.test.ts --reporter=verbose` | 0 | 1 файл / 1 тест (5 повторов), строка `[E9]` |
| `npx vitest run src/test/__tests__/epic9Boundaries.test.ts` | 0 | 1 файл / 16 тестов |
| `npx vitest run src/test/contract` | 0 | 6 файлов / 50 тестов |
| `npx vitest run` | 0 | **231 файл / 3135 тестов** (baseline 229 / 3118: +2 файла, +17 тестов) |
| `npm run ci` | 0 | 231 файл / 3135 тестов |

`git diff --numstat -- _bmad-output/implementation-artifacts/measurements.md` → `101	0	…` (0 удалений).
`git diff --stat`/`git status --porcelain` по `contracts`, спине (`_bmad-output/planning-artifacts/architecture`),
`src/shared/api/transport.ts`, `src/protocol`, `package.json`, `editor-web`, `scripts` — пусто. Схема — v7,
миграций нет, `SESSION_SCOPED_TABLES` — те же восемь таблиц.

### Отклонения (с причинами)

1. **Входящий Yjs-апдейт приходит realtime-портом, а не страницей pull.** Страница несёт проекцию и
   курсор, документ — кадр `SYNC`; в прогоне кадр отдаётся на шаге `yjs-exchange` той же сессии, поэтому
   «pull сводит чужой пункт» здесь означает «сессия, в которой pull и exchange идут в объявленном порядке».
   Это названо в § `[E9]`, а не выдано за свойство pull.
2. **Первая сессия не зовёт портов `tickets`/`yjs-exchange`.** `readOpenNoteIds()` пуст, пока заметка не
   открыта: `phases` у неё те же и в том же порядке (это утверждается), но трасса короче на три вызова.
   Полная трасса проверена двумя сессиями с открытой заметкой.
3. **Байтовые размеры гуляют между запусками** (`resendBytes` 227…230, `documentBytes` 549…561):
   `ensureNonReservedClientId` ставит случайный `clientID`, и varint-длина подписи разная. Геометрия при
   этом совпадает; поэтому в сравнении повторов исключены только время и два байтовых числа, а
   расхождение названо в § `[E9]`.
4. **Писатель заголовка в фикстуре инертный.** Живой таймер 300 мс после закрытия тестовой базы писал бы в
   закрытую строку, а дебаунс — предмет S4. Следствие названо в «только не упало».
5. **В `outbox` прогона одна строка — `PATCH_OCCURRENCE`.** Это не команда пункта: её ставит существующий
   движок E7 на overlay-шаге. AC2 («ни одной строки от действий чек-листа») проверяется как «0 строк после
   всех документных действий» + «единственная строка — occurrence-команда»; `POST /sync/push` — 0.
6. **Контрактные строки `yjsSchema` исполнимы все четыре** (пустой документ, дубликат `id`, строковый
   `text`, неизвестное поле) — неисполнимых строк у чек-листа не осталось; это записано данными в страже
   `epic9Boundaries` и в отчёте.
7. **`ARCHITECTURE-SPINE.md` в корне нет** — проверка «Проверки» стори исправлена на реальный путь
   `_bmad-output/planning-artifacts/architecture/architecture-notespaces-app-2026-11-11/ARCHITECTURE-SPINE.md`
   (как в S1–S5); обе команды границ пусты.

### Саморевью

Субагенты недоступны (глубина делегирования исчерпана), поэтому шаг ревью выполнен саморевью по диффу
`c17ea26..рабочее дерево`: слои blind-hunter / edge-case-hunter / verification-gap. Найдено 10 замечаний,
вердикты — в `## Review Triage Log` спеки
`_bmad-output/implementation-artifacts/spec-e9-s6-end-to-end-checklist-scenario-measurements-and-report.md`.
Шесть закрыты правками (выдуманная причина недоступности в фикстуре, незакрытая сессия той же заметки,
`globalThis.fetch` в комментарии, `console.` в скане второго пути, версия схемы в строке `[E9]`, проверка
невозврата удалённого `id` на итоговом документе), три отклонены с проверкой (стабильность сравнения
повторов, двойное применение кадра, числа evidence), одна названа свойством формата (байтовые размеры).

