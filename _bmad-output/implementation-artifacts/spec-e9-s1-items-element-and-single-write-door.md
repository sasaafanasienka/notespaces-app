---
title: 'E9-S1 — Элемент `items` по контракту и одна дверь записи'
type: 'feature'
created: '2026-11-16'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: 'c60efdc86dbb4b89cc52f375eef71203369f4592'
context:
  - '_bmad-output/implementation-artifacts/epic-9-checklist/stories/E9-S1-items-element-and-single-write-door.md'
  - '_bmad-output/planning-artifacts/epic-9-checklist/epics.md'
  - 'contracts/releases/1.1.0/asyncapi.yaml'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Пункт чек-листа сегодня не имеет контрактной формы и не имеет писателя. Читатель
(`content/checklist/read.ts:170–174`) отдаёт `''` и на контрактный документ (`text: Y.Text`), и на пункт без
`text`: это тихая потеря содержимого. Неизвестное поле элемента не проверяется вовсе, а записать в `items`
нечем — добавления, правки и удаления пункта в клиенте нет.

**Approach:** Появляется разбор элемента по контракту (`id` immutable ULID, `text` строго `Y.Text`,
`checked` boolean, неизвестные поля запрещены) и **одна** дверь записи `commitChecklistMutation`: проверка
схемы → проверка предела → `Y.applyUpdate` с меткой чек-листа → `commitLocalUpdate` (строка `yjs_updates`,
затем `send`). Строковый или отсутствующий `text` — типизированный отказ, а не пустая строка.

## Boundaries & Constraints

**Always:** `items` — `Y.Array<Y.Map{id,text,checked}>`; `id` не переиспользуется; дубликат — отказ целиком
(`CHECKLIST_DUPLICATE_ITEM_ID`). Неизвестное поле — `CHECKLIST_UNSUPPORTED_ITEM`, строковый/отсутствующий
`text` — `CHECKLIST_UNSUPPORTED_TEXT`; чтение документ не меняет ни на байт. Один предел —
`PROTOCOL_LIMITS.maxEncodedDocumentBytes` через `readLocalDocumentLimit`; `DOCUMENT_TOO_LARGE` + `limitBytes`.
Durable-before-send не ослабляется: `send === false` оставляет `acked = 0`. Отозванный доступ —
`ContentError('ACCESS_REVOKED')` до кодирования кадра и до записи; чужая generation — типизированный отказ,
ничего не записано. Всё действие — одна Yjs-транзакция, одна строка `yjs_updates`. Схема v7, миграций нет.
В логах/отчётах — только `noteId`, число пунктов, `seq`, длины в байтах, коды.

**Never:** экран, UI, перестановка, заголовок (S2–S4); outbox, `CREATE_NOTE`, расписания, workspace-операции;
новые таблицы/колонки/миграции; правки `contracts/`, спины, `transport.ts`, `src/protocol/`, `package.json`,
`editor-web/`, `scripts/`; второй литерал предела, второе измерение, второй код `DOCUMENT_TOO_LARGE`; веб-вью
и новые зависимости; логирование текста пунктов, байтов и base64; второй писатель `notes.title`.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|---|---|---|---|
| ELEMENT_OK | map с `id` ULID, `text: Y.Text`, `checked: boolean` | читается `{id,text,checked}`; раунд-трип сохраняет `YText` и значение | — |
| EMPTY_TEXT_ROUNDTRIP | `Y.Text('')` в map → `encodeStateAsUpdate` → `applyUpdate` | `text` — `YText`, значение `''`, ключи те же | — |
| TEXT_IS_STRING | `text` записан строкой | отказ; документ байт-в-байт прежний | `CHECKLIST_UNSUPPORTED_TEXT` |
| TEXT_ABSENT | у элемента нет `text` | отказ; документ не изменён | `CHECKLIST_UNSUPPORTED_TEXT` |
| EXTRA_FIELD | ключ сверх `id/text/checked` (виден `[...map.keys()]`) | отказ при чтении и при записи | `CHECKLIST_UNSUPPORTED_ITEM` |
| CHECKED_ABSENT | нет `checked` | читается `false` | — |
| ID_DUPLICATE | два живых пункта с одним `id` | отказ целиком, «первый победил» нет | `CHECKLIST_DUPLICATE_ITEM_ID` |
| INSERT_EXISTING_ID | вставка пункта с уже живым `id` | отказ без изменения документа | `CHECKLIST_DUPLICATE_ITEM_ID` |
| EDIT_TEXT | `"abc"` → `"abXc"`, затем `"совсем другой текст"` | тот же `Y.Map` и тот же `Y.Text` (`===`), `id`/`checked` прежние, длина верна | — |
| REMOVE_ITEM | удаление одного из трёх | исчез ровно один, порядок и `id` остальных сохранены | — |
| COMMIT_OK | корректная мутация, `send → true` | одна строка `yjs_updates`, `seq`, `sent: true`, `itemIds` | — |
| COMMIT_OFFLINE | `send → false` | строка остаётся `acked = 0`, не удаляется | — |
| LIMIT | документ после правки > 524 288 | отказ, документ прежний, строки нет, кадра нет | `DOCUMENT_TOO_LARGE` + `limitBytes` |
| FENCED | `fenceNotes([noteId])` | отказ до кадра и до записи | `ContentError('ACCESS_REVOKED')` |
| FOREIGN_GENERATION | `notes.note_generation ≠ generation` | отказ, ничего не записано | `GENERATION_MISMATCH` |
| SCHEMA_UNKNOWN | `meta.schemaVersion = 2` | отказ, документ не тронут | `SCHEMA_UNSUPPORTED` |
| DOCUMENT_SHAPE | посторонний корень / нет `meta` | отказ | `DOCUMENT_SCHEMA_INVALID` |
| NOTE_TYPE | документ `TEXT` | отказ | `NOTE_TYPE_UNSUPPORTED` |

</frozen-after-approval>

## Code Map

- `src/shared/lib/content/checklist/read.ts` — два ридера поверх одного обхода; `:47–52` словарь кодов; `:170–174` строковое чтение `text`, которое исчезает; публичный класс `ChecklistReadError` сохраняет имя и код.
- `src/shared/lib/content/document/schema.ts` — `CHECKLIST_ROOT = 'items'`, `DOCUMENT_SCHEMA_VERSION = 1`, `readDocumentShape` (корни/meta/тип), `materializeDocumentRoots`; `:46` — только комментарий о форме элемента.
- `src/shared/lib/content/tail/outgoing.ts` — `readLocalDocumentLimit` (`:103–112`, единственное измерение), `commitLocalUpdate` (`:157–200`: fence → кодек кадра → `appendUpdate` → `send`).
- `src/shared/lib/content/document/measure.ts` — `measureDocumentWithUpdate`, второй реализации измерения быть не должно.
- `src/shared/lib/content/access/fence.ts` — `isNoteFenced`, `resetFenceForTests`, `ContentError` из `bootstrap.ts`.
- `src/shared/lib/content/index.ts` — публичный API: `:166–174` чек-лист, `:248–255` tail; сюда добавляются писатели и код.
- `src/shared/lib/core/ulid.ts` — `createUlid()`, `ULID_PATTERN`, `ULID_LENGTH`.
- `src/shared/lib/content/tail/tailRepository.ts` — `appendUpdate` (эксклюзивная транзакция, `seq`); прямых SQL в двери записи быть не должно.
- `src/test/contract/yjsSchemaFixtures.test.ts:63–77` — `addItem` пишет `text` строкой; переписывается на `Y.Text`.
- `src/shared/lib/content/checklist/__tests__/read.test.ts:34–50` — helper `addItem`; тест `:78–88` «нет `text` → `''`» становится отказом (AR1), `:136` «плоская строка в `items`» остаётся отказом.
- Строители пунктов в тестах E7: `occurrenceChecklist.test.ts:173–182, :250–259`, `occurrenceChecklistView.test.ts:280–288`, `toggleChecklistItemState.test.ts:138–146, :246–255` — только `text` → `Y.Text`, утверждения не меняются.
- `src/test/database.ts` — `openTestDatabase()` для настоящей SQLite; `src/test/setup.ts` запрещает сеть.

## Tasks & Acceptance

**Execution:**
- [x] `src/shared/lib/content/checklist/item.ts` — новый: `CHECKLIST_ITEM_FIELDS`, словарь кодов, `ChecklistReadError`, разбор элемента (строгий `Y.Text`, `checked` по умолчанию `false`, неизвестные поля), помощник сравнения — одна точка формы, ею пользуются оба ридера и дверь записи.
- [x] `src/shared/lib/content/checklist/read.ts` — обход зовёт разбор из `item.ts`; строковый/отсутствующий `text` → `CHECKLIST_UNSUPPORTED_TEXT`; коды и класс реэкспортируются (публичный API не ломается).
- [x] `src/shared/lib/content/checklist/write.ts` — новый: `createItemMap`, `insertItem` (дубликат `id` — отказ), `setItemText` (общий префикс/суффикс, тот же `Y.Text`), `setItemChecked`, `removeItemById`; `id` — `createUlid()`.
- [x] `src/shared/lib/content/checklist/edit.ts` — новый: `CHECKLIST_EDIT_ORIGIN`, `commitChecklistMutation` (схема → предел → `applyUpdate` → `commitLocalUpdate`), типизированный результат; мутация исполняется на клоне, поэтому отказ не оставляет изменённого документа.
- [x] `src/shared/lib/content/index.ts` — экспорт писателей, кода и двери записи.
- [x] `src/shared/lib/content/document/schema.ts` — только комментарий: `items` — `Y.Array` из `Y.Map`, форма — `checklist/item.ts`.
- [x] `src/shared/lib/content/checklist/__tests__/{item,write,edit}.test.ts` — новые: раунд-трип (включая пустой `Y.Text`), строгий `text`, неизвестное поле, дубликат `id`, идентичность объектов при правке, порядок при удалении, предел, `sent === false`, fence, чужая generation, схема.
- [x] `read.test.ts` — helper пишет `Y.Text`; «нет `text` → `''`» переписан в отказ с причиной; добавлены отказы на строковый `text` и лишнее поле.
- [x] `yjsSchemaFixtures.test.ts` — `addItem` пишет `Y.Text`; причина названа в отчёте.
- [x] Тесты E7 (четыре файла, шесть строителей) — `text` пишется `Y.Text`; утверждения не меняются.
- [x] Гейты 0, `Select-String`-стражи пусты, границы без diff; отчёт в файле стори, один коммит `feat(E9-S1): …`.

**Acceptance Criteria:**
- Given элемент записан по контракту, when он читается и переживает раунд-трип, then ключи ровно `id/text/checked`, `text` — `YText`, `checked` — boolean.
- Given строковый или отсутствующий `text`, when документ читается, then `CHECKLIST_UNSUPPORTED_TEXT` и документ байт-в-байт прежний.
- Given лишнее поле или дубликат `id`, when документ читается или пишется, then `CHECKLIST_UNSUPPORTED_ITEM` / `CHECKLIST_DUPLICATE_ITEM_ID`, документ не изменён.
- Given правка текста, when она применяется, then тот же `Y.Map` и `Y.Text`, `id`/`checked`/порядок сохранены, одна строка `yjs_updates`.
- Given `commitChecklistMutation`, when она применяется, then порядок «схема → предел → `applyUpdate` → `commitLocalUpdate`», а при пределе/fence/чужой generation нет ни строки, ни кадра.
- Given фикстуры `yjsSchema`, when они исполняются, then пустой CHECKLIST-документ принимается, дубликат отвергается целиком, строковый `text` и неизвестное поле отвергаются.

## Implementation Notes

Сделано: `checklist/item.ts` (форма элемента, коды, `ChecklistReadError`, `ChecklistSchemaError`,
`readChecklistItemFields`, `createChecklistText`, `sameChecklistItem`), строгий обход в `read.ts`
(`CHECKLIST_UNSUPPORTED_TEXT` вместо пустой строки), `checklist/write.ts` (`createItemMap`, `insertItem`,
`setItemText` с минимальным diff, `setItemChecked`, `removeItemById`, `findLiveItemIndex`),
`checklist/edit.ts` (`CHECKLIST_EDIT_ORIGIN`, `commitChecklistMutation`), экспорт в `content/index.ts`,
комментарий в `document/schema.ts`.

Решения, принятые по ходу:
- Мутация исполняется на клоне (`Y.encodeStateAsUpdate` → `applyUpdate`), апдейт — `encodeStateAsUpdate(clone,
  encodeStateVector(doc))`, к живому документу одна транзакция `Y.applyUpdate(doc, update,
  CHECKLIST_EDIT_ORIGIN)`. Поэтому предел проверяется до применения, а любой отказ оставляет документ
  байт-в-байт прежним.
- Валидация результата — тот же `readChecklistItems(clone)`: второго описания формы элемента нет, а документ,
  ставший вне схемы, отвергается целиком.
- Мутация без изменений не пишет строку: `Y.decodeUpdate` показывает 0 структур и пустой delete set, результат
  `{ok:true, seq:null, sent:false, bytes:0}`. Иначе в хвост легла бы строка, которую нельзя отправить.
- `doc` в `commitLocalUpdate` не передаётся: правило заголовка чек-листа и его единственный писатель — S4.
- `createItemMap` не принимает текст: `Y.Text` вне `Y.Doc` не принимает `insert`, а `Y.Map` до интеграции не
  читается (`Invalid access`); текст ставит `insertItem` уже интегрированному `Y.Text`. Это выяснилось на
  прогоне тестов и записано в шапке `write.ts`.
- Чужая generation проверяется по `notes.note_generation` (как на входящем пути); отсутствие строки проекции —
  тоже несовпадение. Схема читается в try/catch: корень `items` другого типа Yjs не даёт прочитать, и это
  типизированный `DOCUMENT_SCHEMA_INVALID`, а не исключение.

## Spec Change Log

## Review Triage Log

Саморевью (субагенты на этой глубине недоступны): три роли пройдены по diff и коду, находки проверены по
файлам и строкам, вердикты и маршруты ниже.

| Находка | Вердикт | Доказательство / что сделано |
|---|---|---|
| Дверь не перепроверяет форму документа целиком после мутации (только `items`) | false | Мутация получает только `Y.Array` пунктов: корни и `meta` изменить нечем. Повторный `readDocumentShape` был бы второй копией guard'а, а не проверкой. |
| `createItemMap` не принимает текст — API выглядит неполным | low, отклонено | `Y.Text` вне документа не принимает операций (`Invalid access`), поэтому текст ставит `insertItem` после вставки; поведение покрыто тестом, шапка модуля объясняет причину. |
| `insertItem` с явным `id` может переиспользовать удалённый `id` | low, отклонено | В приложении `id` всегда из `createUlid()`, явный — только для фикстур. Фикс потребовал бы реестра исторических `id` и новой публичной поверхности; ограничение названо в JSDoc `NewChecklistItemShape`. |
| Гонка: fence ставится после первой проверки, до записи | low, отклонено | `commitLocalUpdate` перепроверяет fence перед записью, поэтому строки нет; документ при этом уже изменён — так же ведёт себя путь зеркала E4-S3. Отказ по-прежнему до кадра и до записи (AC5). |
| Документ без корня `items` и удаление последнего пункта не покрыты тестами | patch (применено) | Добавлены тесты `creates the items root on a document that had none…` и `removes the last item…`; код был верным, доказательства не хватало. |
| Корень `items`, созданный другим типом, бросает исключение из `getArray` | patch (применено) | `readDocumentShape` обёрнут в try/catch → `DOCUMENT_SCHEMA_INVALID`: граница отвечает типизированным отказом, а не исключением. |
| AC6: conformance не исполняет строковый `text` и неизвестное поле на байтах фикстуры | patch (применено) | Добавлены два теста в `yjsSchemaFixtures.test.ts` (отказ + байты документа не изменились). |
| AC2 требует отказа на обоих ридерах, тест проверял один | patch (применено) | В `read.test.ts` добавлена проверка `readChecklistItemsWithChecked` на том же документе. |
| AC3 «когда он пишется» для лишнего поля не проверен дверью | patch (применено) | В `edit.test.ts` добавлен кейс: документ с полем `extra` отвергается дверью, строки и изменения нет. |

Loopback не потребовался: `intent_gap`/`bad_spec` не найдено, все patch-находки исправлены в этом же проходе.

## Design Notes

Мутация исполняется на клоне документа: только так проверка предела стоит **до** `Y.applyUpdate` к живому
документу (AC5), а отказ не оставляет «применили и передумали». Апдейт — `Y.encodeStateAsUpdate(clone,
encodeStateVector(doc))`; к живому документу он применяется одной транзакцией с `CHECKLIST_EDIT_ORIGIN`.
Валидация результата — тот же `readChecklistItems(clone)`, поэтому форма элемента не описывается второй раз.
`doc` в `commitLocalUpdate` не передаётся: пересчёт заголовка — предмет S4, второго писателя в S1 нет.

## Verification

**Commands:**
- `npx tsc --noEmit`; `npx oxlint`; `npx steiger ./src`; `npx vitest run src/shared/lib/content/checklist`; `npx vitest run src/test/contract`; `npx vitest run`; `npm run ci` — код 0.
- `Get-ChildItem -Recurse src\shared\lib\content\checklist -Include *.ts | Select-String -Pattern "typeof text === 'string'|text: ''"` — пусто.
- `Get-ChildItem -Recurse src\shared\lib\content\checklist\read.ts | Select-String -Pattern "transact|applyUpdate|insert\(|delete\("` — пусто (читатель не пишет).
- `Select-String -Path src\shared\lib\content\checklist\edit.ts -Pattern "appendUpdate|withExclusiveTransaction|insert into|INSERT INTO"` — пусто (пишет `commitLocalUpdate`).
- `Get-ChildItem -Recurse src -Include *.ts,*.tsx | Select-String -Pattern "524288|524_288"` — только `src/protocol/limits.ts` и существующие стражи.
- `git diff --stat -- contracts _bmad-output/planning-artifacts/architecture src/shared/api/transport.ts src/protocol package.json editor-web scripts` и `git status --porcelain …` — пусто.

**Результат прогона (2026-11-16, стенд Windows / Node v22.23.4):** `tsc` 0, `oxlint` 0/0, `steiger ./src` 0,
`vitest run` 220 файлов / 2953 теста (baseline 217 / 2906: +3 файла, +47 тестов), `npm run ci` = 0; все
`Select-String`-стражи из «Проверки» — пусто, кроме положительных (форма элемента, `commitLocalUpdate` в двери).
