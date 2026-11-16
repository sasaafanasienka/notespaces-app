---
title: 'E9-S6 — сквозной сценарий чек-листа, § [E9] и отчёт эпика'
type: 'feature'
created: '2026-11-16'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: 'c17ea26242b61b4fd2c39908f732cf4d723d9a44'
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** механизмы эпика E9 доказаны по частям (S1–S5), но ни один прогон не проходит их подряд, а
`measurements.md` раздела `[E9]` не имеет: у эпика нет приёмочного числа и нет отчёта, который называет
переписанные ожидания и долги. Плюс два шва, названные в `deferred-work.md` и закрываемые только сквозным
прогоном: заголовок чек-листа на путях снапшота и входящего апдейта, и цена пересчёта заголовка.

**Approach:** один прогон на настоящей SQLite, настоящем `Y.Doc` и `FakeTransport`, без сети и без
рендерера, проходит путь целиком: `CHECKLIST`-заметка приходит в проект pull'ом и каноническим документом
из контрактной фикстуры через `GET /notes/{id}/content`; три пункта добавляются, один отмечается, порядок
меняется перестановкой, один пункт удаляется (DS-строка); компакция по DV впитывает структуры в
`yjs_snapshot`, и после перезапуска документ собирается `snapshot + tail`; офлайн-правка остаётся
`acked = 0` и переотправляется на переходе в `connected` теми же байтами по `seq`; сессия сводит входящий
Yjs-апдейт (чужой пункт) через realtime-порт на шаге `yjs-exchange`, не снимая `acked` и не заводя
`PARKED`/`RESOLVED`; recurring-заметка отдаёт `checked` из overlay occurrence и не пишет документ. Числа
печатаются одной строкой `[E9]`, раздел `[E9]` добавляется в `measurements.md` перед § `E4` с 0 удалений,
отчёт эпика называет доказательства, переписанные ожидания и то, что эпик не доказывает.

</frozen-after-approval>

## Boundaries & Constraints

**Always:** прогон идёт продуктовыми дверями — `loadNoteContent`, `openNoteDocument`, порт
`readChecklistDocument()` контроллера открытой заметки, `createChecklistEditor`, `createSyncSession` +
`createPushRunner`/`createPullRunner`, `compactWithDurableStateVector`, `resendPendingTail`,
`toggleOccurrenceItem`. Порядок AD-30 проверяется трассой (`phases` + порядок вызовов портов), а не числом:
`pull` (snapshot только без курсора) → `push` → `pull` до `hasMore:false` → `tickets` → `yjs-exchange` →
`compaction`; ровно один push за сессию; страница и курсор — одной транзакцией (счётчик эксклюзивных
транзакций pull-раннера равен числу страниц). Компакция — только по DV этого прогона (AD-34 + Q1), DS-строка
после удаления пункта остаётся `acked = 0`. `checked` для `CHECKLIST` + `RECURRING` берётся из overlay
(AD-49): документ не пишется, новых строк `yjs_updates` нет. Схема — v7, `SESSION_SCOPED_TABLES` — восемь
таблиц. Контент не логируется (AD-39): в печати, `measurements.md`, отчёте и evidence только id, коды,
счётчики, размеры и время. `measurements.md` правится только файловым инструментом, старые разделы не
переписываются (`git diff --numstat` — 0 удалений). Продуктовый код стори не меняет: только `src/test/epic9/*`,
`src/test/__tests__/epic9Boundaries.test.ts`, документы и стори.

**Never:** правки `src/` вне тестов; `contracts/`, спина, `src/shared/api/transport.ts`, `src/protocol/`,
`package.json`, `editor-web/`, `scripts/`, миграции; новый шаг сессии, второй оркестратор, второй путь
записи, вторая константа предела; сеть, WebView, рендерер; публикация текста пунктов, `checklistState`,
payload или base64 в вывод/документы; `push` или `--no-verify`; больше одного коммита.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| ARRIVAL | initial snapshot: workspace + `CHECKLIST` без расписания + `CHECKLIST`+`RECURRING`; контент — 200 с фикстурой пустого CHECKLIST | заметка в `notes`, документ из снапшота, 0 пунктов, `yjs_snapshot` есть | N/A |
| ADD_THREE | три `addItem()` + три `setItemText()` | 3 пункта, `id` ULID, `text` — `Y.Text`, `checked=false`, порядок добавления | — |
| CHECK_ONE | `setItemChecked(id2, true)` | `checked` в документе; `id`/`text` те же; `PATCH_OCCURRENCE` не ставится | — |
| REORDER | `moveUp(id2)` | порядок 2,1,3; тот же набор `id`; тексты и `checked` сохранены | — |
| DELETE_ONE | `removeItem(id1)` | 2 пункта; `id` не вернулся; последняя строка — чистый delete set, `acked = 0` | — |
| RESTART | компакция по DV, затем `deactivate` + новый контроллер | `snapshotStateBytes > 0`, `tailCount = 1` (DS-строка), те же 2 пункта | — |
| OFFLINE | `send → false` | `{ok:true, sent:false}`, строки `acked = 0`, документ содержит правку, `pendingSend` | — |
| CONNECTED_RESEND | переход в `connected` | те же байты в порядке `seq`, `acked` не изменился, новых строк нет | — |
| INCOMING_UPDATE | чужой пункт кадром `SYNC` на `yjs-exchange` | документ: 3 локальных + входящий; `acked = 0` у всех; `PARKED`/`RESOLVED` нет | — |
| RECURRING_TOGGLE | `toggleOccurrenceItem` для `CHECKLIST`+`RECURRING` | полная карта `checklistState`, документ байт-в-байт прежний, 0 новых строк | — |
| NO_CONTENT_IN_OUTPUT | строка `[E9]`, раздел, отчёт, evidence | ни текста пунктов, ни `checklistState`, ни payload, ни base64 | — |

## Code Map

- `src/test/epic9/support.ts` — **новый**: `openEpic9Scenario()` — настоящая SQLite (`openTestDatabase`),
  `FakeTransport` + журнал вызовов, фейковый realtime-порт с `emitStatus`/`emitUpdate`/`sends`, фабрика
  `NoteSessionDeps` (`readNote` через `readChecklistScheduleKind`, `readAvailability` =
  `readNoteContentState`, `openDocument` = `openNoteDocument` + запись `openResults`/`liveDocs`,
  `downloadContent` = `loadNoteContent`, `receiveUpdate` = `receiveRemoteUpdate`,
  `commitChecklistMutation`/`commitLocalUpdate`/`resendPendingTail` с `openDatabase`), вторая сессия для
  recurring-заметки, `createSyncSession` с `recordingDriver` (счётчик транзакций pull), шаги
  `script/run/readCursor/tailRows/outboxStates/snapshot/occurrences/readRow`, фикстуры двух заметок
  (`noteUpsertChange` + `schedule` в `extra`, `scheduleUpsertChange`, `occurrenceUpsertChange`), контент
  `GET /notes/{id}/content` из `YJS_SCHEMA_DOCUMENTS` (`src/test/contract/fixtures.ts`) и из
  `insertItem`-документа.
- `src/test/epic9/endToEnd.test.ts` — **новый**: сценарий выше на 5 повторов, одна строка `[E9] {…}` через
  `process.stdout.write`, проверки AC2 (outbox, `/sync/push`, AD-30, DS-строка, схема v7, 8 таблиц).
- `src/test/__tests__/epic9Boundaries.test.ts` — **новый**: статический страж (нет `outbox`-команд пунктов,
  нет `PATCH_OCCURRENCE` в документном пути, нет `Yjs` в overlay-срезе, нет `console.`/base64 в выводе
  теста, `pages`/`widgets` без `shared/lib`, § `[E9]` между `[E8]` и `E4`, отчёт с обязательными
  разделами, схема v7 и восемь таблиц).
- `_bmad-output/implementation-artifacts/measurements.md` — **правится**: новый раздел `## E9 — …` перед
  `## E4 —` (образец — § `[E8]`): стенд, дословная команда, таблица чисел, «Что этот раздел не доказывает».
- `_bmad-output/implementation-artifacts/epic-9-checklist-final-report.md` — **новый**: стори, что доказано
  и чем, числа, переписанные ожидания S1–S5 с причинами, «что эпик не доказывает», открытые вопросы.
- `_bmad-output/implementation-artifacts/evidence/E9-gates.txt` — **новый**: коды гейтов, число файлов и
  тестов, без содержимого.
- Не трогать: `src/**` вне `src/test/epic9` и `epic9Boundaries`; `contracts/`, спина, `transport.ts`,
  `src/protocol/`, `package.json`, `editor-web/`, `scripts/`.
- Образцы: `src/test/epic8/{support,endToEnd.test.ts}` (сессия, трасса, печать, повторы),
  `src/test/__tests__/epic8Boundaries.test.ts` (страж), `src/test/__tests__/checklistLimits.test.ts`
  (харнесс порта чек-листа на настоящей SQLite), § `[E8]` в `measurements.md`.

## Tasks & Acceptance

**Execution:**
- [x] `support.ts`: фикстуры двух `CHECKLIST`-заметок, фейковый сервер/сокет, сессия AD-30, чтения.
- [x] `endToEnd.test.ts`: 10 шагов сценария, печать `[E9]`, 5 повторов с совпадением геометрии.
- [x] AC2: 0 строк `outbox` от документных действий, 0 `POST /sync/push`, трасса AD-30, DS-строка
      `acked = 0`, v7 и 8 таблиц.
- [x] `epic9Boundaries.test.ts`: статический страж эпика.
- [x] `measurements.md`: § `[E9]`, `git diff --numstat` — 0 удалений.
- [x] `epic-9-checklist-final-report.md` и `evidence/E9-gates.txt`.
- [x] Гейты 0; границы без diff; один коммит `feat(E9-S6): …`.

**Acceptance:** сценарий проходит целиком, печатает `[E9]` без контента; § `[E9]` добавлен без правок
старых разделов; отчёт содержит все обязательные разделы (стори, доказательства, числа, переписанные
ожидания, «не доказывает», открытые вопросы); страж эпика зелёный; `tsc`, `oxlint`, `steiger`, `vitest`,
`npm run ci` — 0.

## Implementation Notes

- Входящий Yjs-апдейт приходит realtime-портом (`onUpdate`), а не страницей pull: страница несёт проекцию,
  документ — кадр. Прогон совмещает их в одной сессии (pull-страница + `yjs-exchange`), и это названо в
  § «Что этот раздел не доказывает».
- `clientID` документа недетерминирован (`ensureNonReservedClientId`), поэтому байтовые размеры между
  повторами могут отличаться на единицы байт: геометрия сравнивается по счётчикам, байты печатаются из
  первого прогона; расхождение называется, а не прячется.
- Писатель заголовка в прогоне — инертный: сквозной сценарий не проверяет дебаунс (это S4), а живой таймер
  писал бы в закрытую базу.

## Verification

```powershell
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/test/epic9/endToEnd.test.ts --reporter=verbose
npx vitest run src/test/__tests__/epic9Boundaries.test.ts
npx vitest run src/test/contract
npx vitest run
npm run ci
git diff --numstat -- _bmad-output/implementation-artifacts/measurements.md
git diff --stat -- contracts _bmad-output/planning-artifacts/architecture src/shared/api/transport.ts src/protocol package.json editor-web scripts
git status --porcelain contracts _bmad-output/planning-artifacts/architecture src/shared/api/transport.ts src/protocol package.json editor-web scripts
```

## Review Triage Log

**Слои ревью:** blind-hunter / edge-case-hunter / verification-gap. Субагенты недоступны (глубина
делегирования исчерпана), поэтому все три слоя пройдены вручную по диффу `c17ea26..рабочее дерево`; ниже —
находки, вердикты и маршруты. Найдено 10: закрыто патчами 6, отклонено 3 с обоснованием, 1 отклонена как
свойство формата.

| # | Слой | Находка | Вердикт | Проверка и маршрут |
| --- | --- | --- | --- | --- |
| 1 | blind-hunter | `support.ts:readAvailability` подставлял `SCHEMA_UNSUPPORTED` как причину любой недоступности — выдуманная причина скрыла бы настоящую (AD-38) | medium | Подтверждено чтением `readNoteContentState`/реестра. **Патч:** причина читается `readContentUnavailableReason`, как в `useOpenNote` |
| 2 | blind-hunter | `openNoteSession` не закрывал уже открытую сессию той же заметки: второй `activate` удвоил бы подписчиков и оставил первый документ живым | medium | Подтверждено: `records.set` перезаписывал запись без `close`. **Патч:** `records.get(noteId)?.close()` до создания новой |
| 3 | blind-hunter | Комментарий фикстуры содержал `globalThis.fetch`, и страж «сценарий не ходит в сеть» ловил пояснение, а не нарушение | low | Подтверждено падением стража. **Патч:** комментарий переформулирован, литерал убран |
| 4 | blind-hunter | Скан «второго пути записи» включал `console.`, и страж падал на существующем `pages/note-view/model/noteViewDiagnostics.ts` (диагностика E3H), к чек-листу отношения не имеющем | low | Подтверждено падением: единственное совпадение — чужой файл. **Патч:** литерал убран из этого скана; AD-39 держит отдельный страж печати |
| 5 | verification-gap | Строка `[E9]` не несла версию схемы, хотя AC2 требует «схема остаётся v7»; v7 проверялась утверждением, но не видна в числе | low | Подтверждено чтением `line`. **Патч:** `schemaVersion` в интерфейсе, в строке и в утверждении `toBe(7)` |
| 6 | edge-case-hunter | «Удалённый `id` не вернулся» проверялось только сразу после удаления, а не после следующих правок и слияния | low | Подтверждено: утверждение стояло до офлайн-добавления. **Патч:** утверждение на итоговом документе после слияния |
| 7 | edge-case-hunter | Байтовые размеры (`resendBytes`, `documentBytes`) нестабильны между повторами из-за случайного `clientID`, значит сравнение геометрии могло бы флакать | false | Проверено: сравнение повторов эти два числа исключает, диапазоны названы в § `[E9]` и отчёте, тест стабилен (5/5 и три отдельных запуска). Бадного исхода нет — только названное свойство формата |
| 8 | edge-case-hunter | Входящий кадр отдаётся всем `inputs` записи; после перезапуска старый handle мог бы получить кадр ещё раз и применить его дважды | false | Проверено: у каждой записи свой фейковый realtime, перезапуск создаёт новую запись (`records` очищается), а `inputs` живёт в объекте закрытой записи. Двойного применения нет (4 пункта, 4 строки) |
| 9 | verification-gap | В evidence стояли числа гейтов, ещё не подтверждённые прогоном `npm run ci` | false | Проверено: `npm run ci` выполнен — exit 0, 231 файл / 3135 тестов; evidence совпадает |
| 10 | verification-gap | В отчёте стори не было названо, какие шаги проверены утверждением, а какие — только «не упало» | low | Подтверждено. **Патч:** раздел «Что проверено утверждением, а что — только „не упало“» в «Отчёте по сборке» стори (спека не правится — правило ревью) |

Loopback не потребовался: `intent_gap` и `bad_spec` нет; шесть `patch`-находок закрыты до коммита, три
отклонены с проверкой, одна отклонена как свойство формата.

## Design Notes

- Сценарий сознательно **не** поднимает хук `useOpenNote`: фикстура собирает те же порты, что и хук, но без
  React. Это названо в «Отчёте по сборке» как «только не упало» — проводка хука остаётся за S2/S5.
- «Перезапуск» — это `deactivate` + новый контроллер на той же базе, а не новый процесс: документ
  собирается `openNoteDocument` из `yjs_snapshot` и хвоста, и оба источника видны в утверждениях
  (`snapshotStateBytes > 0`, `tailCount = 1`).
- Первая сессия короче по трассе, но не по `phases`: `readOpenNoteIds()` пуст, пока заметка не открыта, и
  это объявленная форма конвейера, а не переставленная ступень.

## Spec Change Log

- Спек создан в E9-S6 (автономный режим). Отклонений от стори нет; путь спины исправлен на реальный
  (`_bmad-output/planning-artifacts/architecture/architecture-notespaces-app-2026-11-11/ARCHITECTURE-SPINE.md`).
