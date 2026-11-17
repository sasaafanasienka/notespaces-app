---
title: 'E10-S1 — Двухклиентный harness и сходимость документа чек-листа'
type: 'feature'
created: '2026-11-17'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: '88fde79330fb01f59702732f62687125d7a56c9b'
context:
  - '_bmad-output/implementation-artifacts/epic-10-collaboration/stories/E10-S1-two-client-harness-and-document-convergence.md'
  - '_bmad-output/planning-artifacts/epic-10-collaboration/epics.md'
  - '_bmad-output/planning-artifacts/architecture/architecture-notespaces-app-2026-11-11/ARCHITECTURE-SPINE.md'
  - 'contracts/releases/1.1.0/asyncapi.yaml'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** AD-44 требует буквально: «Convergence-тест поднимает два клиента и требует сходимости после
duplicate, reorder и delay апдейтов». Сегодня это доказано только для `TEXT`-документа
(`convergence.test.ts:58–72` — база `meta` + `title` + `body`). Чек-лист отличается тем, что правка — не
только текст, но и **порядок**: перестановка удаляет и вставляет структуры (`write.ts:380–437`), и именно
там живёт дубликат `id`. Риск описан комментарием (`write.ts:362–366`), а отказа чтения
(`read.ts:130–135`) на двухклиентном пути не наблюдал ни один тест.

**Approach:** Расширить существующий двухклиентный harness на документ чек-листа: новый клиент
(`checklistClient.ts`) на настоящем `Y.Doc` с явным `clientID`, базой из байтов контрактной фикстуры
`yjsSchema` (пустой `CHECKLIST`), правками только писателями контентного слоя и настоящим кодеком
(`encodeSyncUpdate` → `encodeClientFrame`, `decodeFrame` → `readIncomingUpdate` → `decodeSyncMessage`).
Тесты (`checklistConvergence.test.ts`) доказывают: сходимость после duplicate/reorder/delay/комбинации;
одновременная перестановка одного пункта даёт на обеих сторонах **два живых пункта с одним `id`**
(документ 223 байта, state vector равен, `CHECKLIST_DUPLICATE_ITEM_ID`), а не «первый победил»; чтение
документ не меняет (AD-43).

## Boundaries & Constraints

**Always:** база — байты `yjsSchema`; `clientID` клиентов не 1 (AD-43); один кадр на одну правку; приём
ровно как в контентном слое (`readIncomingUpdate` до применения); документ не «чинится» — отказ на
дубликате `id` оставляет байты прежними; в печати и evidence только счётчики, размеры и коды (AD-39);
тесты без сети и таймеров (`src/test/setup.ts`), новых зависимостей нет; схема v7 и
`SESSION_SCOPED_TABLES` не трогаются: тесты стори не открывают SQLite и не поднимают сессию.

**Never:** awareness и любой UI присутствия (S2/S3); политика перестановки и её объяснение (S3); отказ
входящего апдейта и read-only (S4); conformance-стражи эпика (S5); сквозной сценарий (S6); правки
`convergence.test.ts`, `loopback.ts`, продуктового кода, `src/protocol/`, `contracts/`, спины,
`transport.ts`, `package.json`, `editor-web/`, `scripts/`; второй транспорт, второй кодек, сеть, таймеры.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|---|---|---|---|
| BASE_CONVERGENCE | 4 правки: каждый клиент добавляет пункт и меняет его текст | state vector и порядок пунктов совпадают, `id`/`text`/`checked` равны, 2 пункта, ни одна правка не потеряна | — |
| PRE_DELIVERY_DIFF | те же 4 правки до доставки | документы различаются (разные пункты и тексты), а не «два одинаковых документа» | — |
| DUPLICATE | `duplicateEvery: 1` | сходимость; `delivered === framesSent * 2`; `duplicates > 0` | — |
| REORDER | `reorderEvery: 1` | сходимость; `reorders > 0`; `delivered === framesSent` | — |
| DELAY | `delayEvery: 2, delayDepth: 2` | сходимость; `delays > 0` | — |
| COMBINED | `{duplicateEvery: 3, reorderEvery: 2, delayEvery: 4, delayDepth: 1}` | сходимость; все три счётчика > 0 | — |
| MOVE_ITEM | оба клиента переставляют **разные** пункты настоящим `moveItem` | сходимость; у каждого `id` ровно один живой пункт | — |
| SIMULTANEOUS_RECREATE | один пункт; оба клиента пересоздают его (`delete` + `insert` того же `id`) до обмена | в каждом документе 2 живых пункта с одним `id`, число пунктов 2, state vector совпадает, документ 223 байта | оба ридера: `CHECKLIST_DUPLICATE_ITEM_ID` |
| READ_DUPLICATE | документ с дубликатом `id` | типизированный отказ | `Y.encodeStateAsUpdate` до и после чтения совпадают побайтово |
| READ_NO_ROOT | документ без корня `items` | пустой список | `doc.share.has('items') === false` до и после; корень не создаётся |
| EMPTY_EDIT | мутация, не изменившая документ | harness падает до отправки | кадр без структур не отправляется |

</frozen-after-approval>

## Code Map

- `src/test/convergence/loopback.ts:142–180` — `LoopbackTransport.deliverAll` и `LoopbackSchedule` покрывают все четыре расписания; правок не потребовалось.
- `src/test/convergence/convergence.test.ts:58–72,75–143,183–247` — образец `TEXT`-harness (база, `edit`, `receive`, `runScenario`); файл не меняется.
- `src/test/contract/fixtures.ts:130–149,187` — `YJS_SCHEMA_DOCUMENTS` (пустой `CHECKLIST`) и `hexToBytes`; только чтение.
- `src/shared/lib/content/checklist/write.ts:205–246,257–329,339–349,380–437` — `insertItem`, `setItemText`, `setItemChecked`, `removeItemById`, `moveItem` (пересоздание), `findLiveItemIndex:183–196`.
- `src/shared/lib/content/checklist/read.ts:84–113,116–149` — `readChecklistItems` / `WithChecked`, отказ на дубликат `:130–135`.
- `src/shared/lib/content/checklist/item.ts:165–210,232–234,244–274` — форма элемента, `sameItemId`, `readItemText`/`readItemChecked`.
- `src/shared/lib/content/document/schema.ts:55,77–138` — `CHECKLIST_ROOT`, `readDocumentShape`; читатель не материализует корень.
- `src/protocol/sync.ts:95–101,109–142`; `src/protocol/frames.ts:132–183,194–196` — кодек кадра; `src/shared/lib/content/tail/incoming.ts:133–172` — `readIncomingUpdate`.
- `src/shared/lib/content/compaction/durableStateVector.ts:120–124` — `isEmptyUpdate`: страж «правка не пустая».
- `src/test/setup.ts` — `fetch`/`WebSocket` бросают; таймеров в harness нет.

## Tasks & Acceptance

**Execution:**
- [x] `src/test/convergence/checklistClient.ts` — новый клиент: `Y.Doc` с явным `clientID`, база фикстуры, мутации писателями в одной транзакции, кодирование `SYNC`-кадра, приём через `decodeFrame`/`readIncomingUpdate`/`decodeSyncMessage`, счётчики, `destroy()`.
- [x] `src/test/convergence/checklistConvergence.test.ts` — новый: AC1 (базовая сходимость), AC2 (duplicate/reorder/delay/комбинация + реальный `moveItem`), AC3 (дубликат `id` на обеих сторонах), AC4 (чтение не меняет байты и не создаёт корень).
- [x] Печать строки `[E10-S1] {…}`: сценарий, кадры, дубли, перестановки, задержки, байты, число пунктов; без текста пунктов и base64.
- [x] Проверка «до доставки документы различаются» (сценарий не вакуумный).
- [x] `convergence.test.ts` и `loopback.ts` не переписаны и без diff.
- [x] Стражи «Проверки»: в новых файлах нет `fetch`/`WebSocket`/таймеров, свой кодек не появился; границы без diff.
- [x] Гейты 0 (tsc, oxlint, steiger, vitest, `npm run ci`), evidence, отчёт стори, один коммит.

**Acceptance Criteria:**
- Given два клиента на базе `yjsSchema` и четыре правки, when кадры доставлены, then state vector, порядок и `id`/`text`/`checked` совпадают, ни одна правка не потеряна.
- Given расписания duplicate/reorder/delay и их комбинация, when `deliverAll` доставляет кадры, then клиенты сходятся, а счётчики подтверждают, что дубли/перестановки/задержки произошли.
- Given один пункт и два клиента, when оба пересоздают его до обмена, then в каждом документе 2 живых пункта с одним `id`, state vector равен, документ 223 байта, оба ридера отвечают `CHECKLIST_DUPLICATE_ITEM_ID`.
- Given документ с дубликатом, when он читается, then отказ типизирован, а байты до и после чтения совпадают; given документ без корня `items`, then чтение корень не создаёт.
- Given прогон, then в новых файлах нет сети/таймеров/своего кодека, `convergence.test.ts` и `loopback.ts` без diff, границы без diff.

## Implementation Notes

Сделано: `checklistClient.ts` (`checklistFixture`, `checklistBase`, `ChecklistLoopbackClient` с
`addItem`/`setText`/`setChecked`/`move`/`removeItem`/`recreateItem`/`items()`/`edit`/`receive`/`destroy`) и
`checklistConvergence.test.ts` (9 тестов). Продуктовый код не менялся.

Решения по ходу:
- `clientID` 101/202 — те же, на которых снята проба эпика. С ними документ AC3 занимает ровно **223**
  байта, поэтому это число утверждается тестом, а не пересказывается прозой.
- `recreateItem` — `removeItemById` + `insertItem` с тем же `id`/`text`/`checked`: `moveItem` отказывает,
  когда пункт уже на своей позиции, а на одном пункте переставлять некуда. Это ровно то же преобразование,
  которым `moveItem` переставляет на двух и более пунктах; реальный `moveItem` проверяется отдельным
  тестом на двух разных пунктах.
- `receive` пересчитывает state vector после применения (в `TEXT`-harness этого нет): иначе следующий кадр
  клиента повторял бы уже полученное, и `bytesSent`/`updatesSent` перестали бы означать «правки».
- `edit` отвергает пустой апдейт (`isEmptyUpdate`): кадр без структур не должен попадать в счётчики.
- `items()` возвращает `[]` на документе без корня и не зовёт `getArray` — иначе чтение создало бы корень
  (AD-43); дубликат `id` он не проверяет (это работа ридеров, а AC3 нужен сам документ).
- `loopback.ts` расширять не понадобилось: существующих расписаний хватило.
- Страж «Проверки» `Get-ChildItem src\test\convergence … WebSocket` **не пуст на baseline**: в нём
  `closeCodeObservations.ts`, `convergence.test.ts` и `loopback.ts` из E3-S7 (`FakeWebSocket`). Сужать
  чужой код нельзя, поэтому страж исполнен по новым файлам harness'а — он пуст; это отклонение от буквы
  команды названо в отчёте стори.

## Spec Change Log

## Review Triage Log

Саморевью (субагенты на глубине 0 недоступны): три роли — blind hunter, edge cases, verification gaps —
пройдены по diff и коду. Каждая находка проверена по файлам и строкам; вердикты и маршруты ниже.

| Находка | Вердикт | Доказательство / что сделано |
|---|---|---|
| Печать `[E10-S1]` в сценариях base и move-item не содержала `updatesReceived` (и байтов в move-item) — числа сценариев были несопоставимы | low, patch (применено) | В печать base добавлен `updatesReceived`, в печать move-item — `updatesReceived`/`bytesSent`/`bytesReceived`; строка каждого сценария теперь несёт одни и те же поля. |
| `receive` не проверяет, что доставлен именно `UPDATE`, до применения | false | `readIncomingUpdate` отвергает `sync-step-1` и `sync-step-2` (`incoming.ts:137–145`), поэтому проверка `messageType !== UPDATE` после применения недостижима для не-UPDATE; утверждение «до применения» обеспечивает `readIncomingUpdate`, а не вторая ветка. |
| AC3 утверждает 223 байта, но это зависит от версии `yjs` | false (наблюдаемо) | `yjs 13.6.33` пинован; прогон даёт 223 байта при `clientID` 101/202 и фиксированных ULID — число воспроизведено на этом стенде, как и проба эпика. |
| `items()` дублирует разбор формы элемента | false | Разбор — `readChecklistItemFields` из `checklist/item.ts`; своей копии формы в harness нет. |
| Нет теста на «удаление + вставка» через `moveItem` при одновременной перестановке | low, отклонено | Это ровно AC3-S4 (входящий отказ): S1 доказывает дубликат, а не поведение продукта; сценарий с `moveItem` на разных пунктах добавлен, а `recreateItem` ограничен документом из одного пункта. |
| `bytesSent`/`bytesReceived` считают байты апдейта, а не кадра | false | Так же считает `TEXT`-harness (`convergence.test.ts:115–137`); размер кадра — не предмет AC, а второго счётчика байтов не появляется. |
| Страж `Get-ChildItem … "WebSocket"` не может быть пустым на baseline | medium, spec-level (названо) | Совпадения — в неизменённых файлах E3-S7; узкий страж по двум новым файлам пуст. Записано в Implementation Notes и отчёте стори как отклонение от буквы команды. |

Loopback не потребовался: `intent_gap`/`bad_spec` не найдено.

## Design Notes

Дубликат `id` — арифметика формата, а не гипотеза. Оба клиента удаляют **один и тот же** интегрированный
`Y.Map` (структура клиента A) и вставляют каждый свой новый `Y.Map` с тем же `id`. При слиянии удаление
одно и то же (структура умирает один раз), а вставки разные — обе живые. Отсюда ровно два живых пункта с
одним `id` на обеих сторонах, одинаковый state vector и типизированный отказ читателя: документ
**сходится в невалидное состояние**, а не «первый побеждает».

## Verification

**Commands:**
- `npx tsc --noEmit`; `npx oxlint`; `npx steiger ./src`; `npx vitest run src/test/convergence`; `npx vitest run src/test/contract`; `npx vitest run`; `npm run ci` — код 0.
- `npx vitest run src/test/convergence/checklistConvergence.test.ts --reporter=verbose` — 1 файл / 9 тестов, строки `[E10-S1]`.
- `Select-String -Path src\test\convergence\checklistClient.ts,src\test\convergence\checklistConvergence.test.ts -Pattern "fetch\(|WebSocket|setTimeout|setInterval"` — пусто.
- `git diff --stat -- src/test/convergence/convergence.test.ts src/test/convergence/loopback.ts` — пусто.
- `git diff --stat -- contracts _bmad-output/planning-artifacts/architecture src/shared/api/transport.ts src/protocol package.json editor-web scripts` и `git status --porcelain …` — пусто.

**Результат (2026-11-17, Windows, Node v22.23.4):** `tsc` 0, `oxlint` 0/0 (584 файла), `steiger ./src` 0,
`vitest run` 232 файла / 3144 теста (baseline 231 / 3135: +1 файл, +9 тестов), `npm run ci` = 0. Числа
`[E10-S1]`: base 4/4 кадра — 189 Б, 2 пункта, документ 222 Б; duplicate 4→8 доставок; reorder 2; delay 2;
combined 4→5; move-item 2→3; simultaneous-recreate — 2 живых пункта, документ 223 Б,
`CHECKLIST_DUPLICATE_ITEM_ID`. Переписанных ожиданий нет: изменены только новые файлы.
