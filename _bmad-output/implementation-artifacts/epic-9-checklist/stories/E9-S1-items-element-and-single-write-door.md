---
story: E9-S1
epic: E9
title: "Элемент `items` по контракту и одна дверь записи"
status: done
baseline_commit: 272052c09c40ab23ad8b92c0d6f45fe75fd31bb0
depends_on: []
ad: [AD-4, AD-5, AD-25, AD-34, AD-38, AD-43]
requirements: [FR1, FR2, FR8, FR9, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, NFR11, AR1, AR2, AR6, AR7, AR11, AR12]
---

# E9-S1 — Элемент `items` по контракту и одна дверь записи

## Цель

Дать пункту чек-листа форму, которую требует контракт, и **одну** дверь записи, через которую потом пойдёт
экран: `items` — `Y.Array` из `Y.Map` ровно с `id` (immutable ULID), `text` (**`Y.Text`**) и `checked`
(boolean); читатель отвечает типизированным отказом на документ вне схемы вместо пустой строки; правка
персистится до отправки и упирается в существующий предел документа.

Три правила, которые здесь появляются и больше нигде не проверяются:

1. **`text` — `Y.Text`, а не строка.** Сегодня читатель (`content/checklist/read.ts:170–174`) отдаёт `''`
   на контрактный документ: это тихая потеря содержимого. Строковый `text` — документ вне схемы, и он
   отвергается типизированно, а не «приводится».
2. **Неизвестное поле — это документ вне схемы.** Контракт говорит буквально: «Unknown fields are forbidden
   in schema v1». Значит `extra` в `Y.Map` — отказ, а не «лишнее, которое можно игнорировать».
3. **Запись идёт тем же путём, что правка редактора.** Проверка схемы → проверка предела → `Y.applyUpdate`
   → `commitLocalUpdate` (строка `yjs_updates`, потом `send`). Outbox, `CREATE_NOTE`, расписания и
   workspace-операции не участвуют.

## User story

Как пользователь, я хочу, чтобы пункт чек-листа был настоящим пунктом документа — с неизменяемым
идентификатором и живым текстом, — чтобы моя правка не терялась, не превращалась в пустую строку и не
превращала список в список-призрак, который сервер считает невалидным.

## Acceptance Criteria

**AC1 — Форма элемента ровно по контракту и раунд-трип.**
**Given** новый пункт, который пишется в `items`,
**When** он записан,
**Then** элемент — `Y.Map` с ключами ровно `id`/`text`/`checked`; `id` — ULID из `createUlid()`
(26 символов, `ULID_PATTERN`), `text` — **`Y.Text`**, `checked` — boolean,
**And** **Given** `Y.encodeStateAsUpdate` → `Y.applyUpdate` в новый `Y.Doc`, **Then** элемент читается тем
же: `text.constructor.name === 'YText'`, значение сохраняется, ключи те же (проба на `yjs 13.6.33`:
элемент с `Y.Text` переживает раунд-трип),
**And** **Given** пустой `Y.Text` (только что добавленный пункт без текста), **Then** после раунд-трипа
`text` — `YText` со значением `''`, а не отсутствующее поле (проба подтвердила: пустой `Y.Text` в `Y.Map`
не исчезает при кодировании),
**And** `checked` у нового пункта — `false`.

**AC2 — Строковый `text` — типизированный отказ, а не пустая строка.**
**Given** документ, в котором `text` записан строкой (как сегодня пишет
`src/test/contract/yjsSchemaFixtures.test.ts:63–77`),
**When** он читается через публичный API чек-листа,
**Then** возвращается типизированный отказ с кодом `CHECKLIST_UNSUPPORTED_TEXT`
(новый код в существующем словаре `CHECKLIST_ERROR_CODES`),
**And** документ не изменён ни на байт: `Y.encodeStateAsUpdate` до и после чтения совпадают побайтово
(чтение ничего не «чинит», AD-43),
**And** молчаливой подстановки `''` не происходит ни на одном из двух ридеров
(`readChecklistItems`, `readChecklistItemsWithChecked`).

**AC3 — Неизвестное поле и дубликат `id` — отказ целиком.**
**Given** элемент с лишним полем (`extra`),
**When** он читается и когда он пишется,
**Then** типизированный отказ `CHECKLIST_UNSUPPORTED_ITEM`; поле `extra` видно guard'у
(`[...map.keys()]`, проба подтвердила, что лишний ключ переживает раунд-трип),
**And** **Given** два живых пункта с одним `id`, **Then** `CHECKLIST_DUPLICATE_ITEM_ID` (эквивалент
`DOCUMENT_SCHEMA_INVALID` из фикстуры `duplicate checklist item id`, `atomic: true`), «первый победил» не
появляется,
**And** **Given** попытка вставить новый пункт с `id`, который уже есть в документе, **Then** типизированный
отказ без изменения документа,
**And** элемент не-`Y.Map` и `id` не-ULID дают те же коды, что и сегодня (поведение E7-S4 не меняется).

**AC4 — Правка и удаление не пересоздают пункт.**
**Given** пункт с текстом `"abc"`,
**When** текст меняется на `"abXc"`,
**Then** это **тот же** объект `Y.Map` и **тот же** объект `Y.Text` (`===` до и после), `id` и `checked` не
изменились, число живых пунктов прежнее, длина `Y.Text` равна 4,
**And** **Given** замена содержимого целиком (`"abc"` → `"совсем другой текст"`), **Then** тот же `id` и
тот же `Y.Text`, значение равно новому (никакого «string, потом перезапишем мапу»),
**And** **Given** удаление пункта, **Then** из `items` исчезает ровно один пункт, остальные сохраняют порядок
и `id`, а удалённый `id` не возвращается в этой сессии,
**And** все операции одного действия идут **одной** Yjs-транзакцией (одна правка — не более одной строки
`yjs_updates`).

**AC5 — Дверь записи: предел, durable-before-send, отказы.**
**Given** `commitChecklistMutation` с корректной правкой,
**When** она применяется,
**Then** порядок ровно такой: проверка схемы → проверка предела → `Y.applyUpdate` с меткой чек-листа →
`commitLocalUpdate` (строка `yjs_updates`, затем `send`),
**And** **Given** `send === false` (сокета нет, чужой `epoch`), **Then** строка остаётся `acked = 0` и не
удаляется,
**And** **Given** документ после правки стал бы больше `PROTOCOL_LIMITS.maxEncodedDocumentBytes`
(524 288), **Then** отказ `DOCUMENT_TOO_LARGE` с `limitBytes`, документ байт-в-байт прежний, строки в
`yjs_updates` нет, кадр не отправлен; второго литерала и второго измерения нет — используется
`readLocalDocumentLimit` (`tail/outgoing.ts:103–112`),
**And** **Given** отозванный доступ (`isNoteFenced`), **Then** `ContentError('ACCESS_REVOKED')` до
кодирования кадра и до записи (как в `commitLocalUpdate`, `tail/outgoing.ts:167–172`),
**And** **Given** чужая generation, **Then** типизированный отказ, ничего не записано (AD-35).

**AC6 — Conformance формы.**
**Given** фикстуры `yjsSchema`,
**When** они исполняются на новом коде,
**Then** пустой CHECKLIST-документ принимается (`items` пуст; чтение не создаёт корень), трасса дубликата
`id` даёт `CHECKLIST_DUPLICATE_ITEM_ID` целиком, элемент со строковым `text` и элемент с неизвестным полем
отвергаются,
**And** `src/test/contract/yjsSchemaFixtures.test.ts` пишет пункт контрактной формы (`Y.Text`), а не строкой:
старое ожидание переписано **с причиной** в отчёте стори (сегодня `addItem` пишет `item.set('text', fields.text)`,
`:70`), `sync`/`noteLifecycle` не трогались,
**And** те же строители-фикстуры в тестах E7 переписаны на `Y.Text` (все четыре файла, каждый — с причиной):
`src/shared/lib/content/checklist/__tests__/read.test.ts:34–50` (helper `addItem`; тест `:136` «плоская
строка в `items`» остаётся отказом), `src/entities/occurrence/model/__tests__/occurrenceChecklist.test.ts:173–182`
и `:250–259`, `src/entities/occurrence/model/__tests__/occurrenceChecklistView.test.ts:280–288`,
`src/features/toggle-checklist-item/model/__tests__/toggleChecklistItemState.test.ts:138–146` и `:246–255`;
причина одна и та же: до R6 пункт писался строкой, потому что писателя не было, а читатель молча отдавал `''` —
после S1 такая фикстура описывает документ, которого контракт не допускает.

**AC7 — Наблюдаемость и границы.**
**Given** любая операция,
**Then** в логах и evidence — `noteId`, число пунктов, `seq`, длины в байтах и коды; ни текста пункта, ни
байтов апдейта, ни base64 (AD-39),
**And** `contracts/` (включая 1.1.0 и `fixtures.yaml`), `ARCHITECTURE-SPINE.md`,
`src/shared/api/transport.ts`, `src/protocol/`, `package.json`, `editor-web/`, `scripts/` — без diff; новых
зависимостей нет,
**And** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0;
схема остаётся v7, миграций нет, `SESSION_SCOPED_TABLES` — те же восемь таблиц.

## Файлы/пути

- `src/shared/lib/content/checklist/item.ts` — **новый**. Константы формы (`CHECKLIST_ITEM_FIELDS =
  ['id','text','checked']`), разбор `text` (обязан быть `Y.Text`), разбор `checked` (отсутствие — `false`),
  проверка неизвестных полей, `sameItem`-помощники для тестов и моделей.
- `src/shared/lib/content/checklist/read.ts` — **правится**: `:170–174` перестаёт читать `text` строкой,
  появляется `CHECKLIST_UNSUPPORTED_TEXT`, обход остаётся один (два ридера поверх него).
- `src/shared/lib/content/checklist/write.ts` — **новый**. `createItemMap`, `insertItem`, `setItemText`
  (минимальный diff: общий префикс/суффикс не переписываются), `setItemChecked`, `removeItemById`;
  генерация `id` — `createUlid()` из `shared/lib/core/ulid`.
- `src/shared/lib/content/checklist/edit.ts` — **новый**. `commitChecklistMutation({noteId, generation, doc,
  mutation, send})` — гейт схемы, `readLocalDocumentLimit` (та же функция, что у входящего и у зеркального
  пути), `Y.applyUpdate(doc, update, CHECKLIST_EDIT_ORIGIN)`, `commitLocalUpdate`; типизированный результат
  `{ok:true, seq, sent, itemIds} | {ok:false, code}`.
- `src/shared/lib/content/index.ts` — публичный API: новые функции и коды (рядом с `:155` и `:166–174`, где
  уже экспортируется чек-лист).
- `src/shared/lib/content/document/schema.ts` — **только комментарий**: `:46` объясняет, что `items` — это
  `Y.Array` из `Y.Map`, и ссылается на `checklist/item.ts`; поведение guard'а не меняется.
- Тесты: `src/shared/lib/content/checklist/__tests__/{item,write,edit}.test.ts` (**новые**),
  `src/shared/lib/content/checklist/__tests__/read.test.ts` (правится: `:34–50` helper пишет `Y.Text`,
  `:136` «plain string» остаётся отказом), `src/test/contract/yjsSchemaFixtures.test.ts` (правится `addItem`),
  `src/entities/occurrence/model/__tests__/occurrenceChecklist.test.ts` (`:173–182`, `:250–259`),
  `src/entities/occurrence/model/__tests__/occurrenceChecklistView.test.ts` (`:280–288`),
  `src/features/toggle-checklist-item/model/__tests__/toggleChecklistItemState.test.ts` (`:138–146`, `:246–255`)
  — все три правятся только в строителе пункта, утверждения тестов не меняются.

**Где именно сегодняшнее поведение отсутствует (проверено по коду):**

- `src/shared/lib/content/checklist/read.ts:11–12` — шапка прямо говорит: «Добавления, удаления и
  переименования пунктов здесь нет: R6 вне объёма, и записывать в `items` этот модуль не имеет права ни при
  каком исходе». `:170–174` — `text: typeof text === 'string' ? text : ''`.
- `src/shared/lib/content/document/schema.ts:46` — `CHECKLIST_ROOT = 'items'`; `:119–121` корень проверяется
  только на присутствие; о форме элемента в модуле не сказано ничего.
- `src/shared/lib/content/document/measure.ts` — второго измерения нет и не появляется; предел уже один.
- `src/shared/lib/content/tail/outgoing.ts:157–200` — `commitLocalUpdate` есть; «двери» для чек-листа нет.
- `src/shared/lib/content/index.ts:166–174` — наружу отдаются только два ридера; писателей нет.
- `src/test/contract/yjsSchemaFixtures.test.ts:63–77` — `addItem` пишет `text` строкой; это единственное
  место в `src`, где форма пункта закреплена «не по контракту» (остальные фикстуры-строители — в тестах
  E7, они перечислены в AC6 и правятся здесь же).

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/shared/lib/content/checklist
npx vitest run src/test/contract
npx vitest run
npm run ci
```

Строгий `text` и запрет записи читателем (AC2, AC4):

```text
Get-ChildItem -Recurse src\shared\lib\content\checklist -Include *.ts | Select-String -Pattern "typeof text === 'string'|text: ''"
Get-ChildItem -Recurse src\shared\lib\content\checklist\read.ts | Select-String -Pattern "transact|applyUpdate|insert\(|delete\("
```

Первая команда обязана быть пустой (строкового чтения больше нет); вторая — тоже: читатель не пишет.

Форма элемента и запрет второго измерения/литерала (AC1, AC5):

```text
Get-ChildItem -Recurse src\shared\lib\content\checklist -Include *.ts | Select-String -Pattern "CHECKLIST_ITEM_FIELDS|'text'|'checked'|'id'"
Get-ChildItem -Recurse src -Include *.ts,*.tsx | Select-String -Pattern "524288|524_288"
```

Вторая команда обязана дать **только** существующее место константы (`src/protocol/limits.ts`) и тесты
стражей: новый литерал не появляется, страж `documentLimit.test.ts` не дублируется.

Durable-before-send и предел (AC5):

```text
Get-ChildItem -Recurse src\shared\lib\content\checklist -Include *.ts | Select-String -Pattern "commitLocalUpdate|readLocalDocumentLimit|DOCUMENT_TOO_LARGE"
Select-String -Path src\shared\lib\content\checklist\edit.ts -Pattern "appendUpdate|withExclusiveTransaction|insert into|INSERT INTO"
```

Вторая команда обязана быть пустой: дверь записи не пишет в базу сама — это делает `commitLocalUpdate`.

Диф границ:

```text
git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json editor-web scripts
git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json editor-web scripts
```

Обе команды обязаны быть пустыми.

## Вне объёма

Экран и действия пользователя (S2), перестановка и авторитет `checked` (S3), заголовок (S4), офлайн-доставка
и read-only на экране (S5), сквозной сценарий (S6). Создание `CHECKLIST`-заметки (`CREATED_NOTE_TYPE` —
`TEXT`), расширение `editor-web` чек-листом, вложенные пункты, массовые операции, undo/redo, новые
зависимости, правки `contracts/`, спины, `transport.ts`, `src/protocol/`, `package.json`, новые миграции и
таблицы.

Долги, которые эта стори **не** закрывает и не прячет: R7/awareness, вариант B (durable delete set,
контракт 1.2.0), Q2 (серверная чистка `Y.Doc`, rebase), долги E4 (исход применения апдейта в мосте, цена
проверки предела — правка чек-листа платит ту же цену), Q16-хвост, поиск/вложения/E2EE/web, приёмка на
устройстве, Node 22.23.4 против 24.x спины.

## Ссылки на AD

- **AD-4** — схема контента v1: ровно `meta` + `title` + один типовой корень; «узлы, marks и ULID элементов
  checklist — по контракту». Здесь форма элемента впервые становится кодом.
- **AD-5** — durable before ack: правка персистится до отправки; лимиты кадра/апдейта/документа соблюдает
  клиент; компакция — только по `DURABLE_STATE_VECTOR`.
- **AD-25** — одно хранилище, одна транзакция: строка `yjs_updates` пишется транзакцией
  `withExclusiveTransactionAsync` через существующий репозиторий.
- **AD-34** (+ Q1) — критерий компакции не меняется: дверь записи не ставит `acked`, DS-строка остаётся
  отдельной pending-строкой.
- **AD-38** — ошибки типизированы: неизвестный `code`/форма — `Unsupported`, а не маппинг; строковый `text`
  не превращается в известную форму.
- **AD-43** — схема на границе: документ, не проходящий v1, не персистится и не «чинится»; `clientID` не 1.

## Задачи (чеклист)

- [x] `checklist/item.ts`: поля элемента, `text` строго `Y.Text`, `checked` (отсутствие → `false`),
      проверка неизвестных полей, `CHECKLIST_UNSUPPORTED_TEXT`.
- [x] `checklist/read.ts`: строковый `text` — типизированный отказ; обход один, документ не меняется.
- [x] `checklist/write.ts`: создание/вставка/правка текста минимальным diff/удаление; `id` — `createUlid()`,
      отказ при существующем `id`.
- [x] `checklist/edit.ts`: `commitChecklistMutation` — схема → предел → `applyUpdate` → `commitLocalUpdate`;
      типизированные отказы; одна транзакция на действие.
- [x] `content/index.ts`: публичный API писателей и нового кода.
- [x] Тесты: раунд-трип (включая пустой `Y.Text`), строковый `text`, неизвестное поле, дубликат `id`,
      идентичность `Y.Map`/`Y.Text` при правке, предел, `sent === false`, fence, чужая generation.
- [x] `yjsSchemaFixtures.test.ts`: `addItem` пишет `Y.Text`; причина переписанного ожидания названа.
- [x] `read.test.ts` и остальные фикстуры-строители E7 — в контрактной форме (перечислены в отчёте стори).
- [x] Строгая `text`-ветка и форма элемента закреплены `Select-String`-стражами из «Проверки».
- [x] Гейты 0; границы без diff; без контента в логах. Коммит `feat(E9-S1): …` делает разработчик стори.

## Отчёт по сборке

**Старт:** `git rev-parse HEAD` = `c60efdc86dbb4b89cc52f375eef71203369f4592` (нарезка E9), дерево чистое
(`git status --porcelain` пуст). Baseline из шапки стори (`272052c0`) — коммит, на котором нарезался эпик;
реализация начата с `c60efdc`.

### Что изменено

**Контентный слой (`src/shared/lib/content/`):**

- `checklist/item.ts` — **новый**. Одна точка формы элемента: `CHECKLIST_ITEM_FIELDS = ['id','text','checked']`,
  `CHECKLIST_ERROR_CODES` (+ `unsupportedText: 'CHECKLIST_UNSUPPORTED_TEXT'`), `ChecklistSchemaError` →
  `ChecklistReadError`, `readChecklistItemFields` (`Y.Map`, `id` — ULID, `text` — строго `Y.Text`, `checked` —
  boolean или отсутствует → `false`, неизвестные поля видны `[...map.keys()]` и отвергаются),
  `createChecklistText`, `sameChecklistItem`, `isChecklistItemField`, `collectUnknownItemFields`.
- `checklist/read.ts` — обход `items` зовёт разбор из `item.ts`; строковый и отсутствующий `text` больше не
  превращаются в пустую строку, а дают `CHECKLIST_UNSUPPORTED_TEXT`; коды и класс реэкспортируются, поэтому
  публичный API (`src/shared/lib/content/index.ts`) не ломается.
- `checklist/write.ts` — **новый**. `createItemMap` (ключи ровно `id`/`text`/`checked`, `text` — пустой
  `Y.Text`, `checked` — `false`), `insertItem` (дубликат `id` — `CHECKLIST_DUPLICATE_ITEM_ID` до вставки),
  `setItemText` (общий префикс/суффикс не переписываются, объект `Y.Text` сохраняется), `setItemChecked`,
  `removeItemById` (`true`/`false`, удаляется ровно один), `findLiveItemIndex`; `id` — `createUlid()`.
- `checklist/edit.ts` — **новый**. `CHECKLIST_EDIT_ORIGIN` и `commitChecklistMutation`: fence →
  `readDocumentShape`/`DOCUMENT_SCHEMA_VERSION`/`noteType` → `notes.note_generation` → мутация на клоне и её
  валидация тем же `readChecklistItems` → `readLocalDocumentLimit` → `Y.applyUpdate(doc, update,
  CHECKLIST_EDIT_ORIGIN)` → `commitLocalUpdate` (строка `yjs_updates`, затем `send`). Результат:
  `{ok:true, seq: number | null, sent, itemIds, itemCount, bytes}` или `{ok:false, code, limitBytes?,
  documentBytes?}`; `ACCESS_REVOKED` бросается `ContentError`'ом, как в `commitLocalUpdate`.
- `index.ts` — экспорт новых модулей: поля и разбор элемента, писатели, дверь записи, типы.
- `document/schema.ts` — **только комментарий** у `CHECKLIST_ROOT`: `items` — `Y.Array` из `Y.Map`, форма
  элемента живёт в `checklist/item.ts`; поведение guard'а не менялось.

**Тесты:**

- `checklist/__tests__/item.test.ts` — **новый** (12 тестов): раунд-трип элемента и пустого `Y.Text`,
  `constructor.name === 'YText'`, отсутствие `checked` → `false`, строковый/отсутствующий `text`, неизвестное
  поле после раунд-трипа, не-`Y.Map`, не-ULID `id`, не-boolean `checked`.
- `checklist/__tests__/write.test.ts` — **новый** (17 тестов): форма элемента, дубликат `id`, минимальный diff
  и идентичность `Y.Map`/`Y.Text`, замена и сокращение текста, отсутствие операций на то же значение,
  отказ на строковом `text`, удаление одного пункта с сохранением порядка, новый `id` после удаления.
- `checklist/__tests__/edit.test.ts` — **новый** (13 тестов на настоящей SQLite): одна строка на действие
  (включая составное), `send === false` → `acked = 0`, документ без корня `items`, no-op без строки, предел
  `DOCUMENT_TOO_LARGE` + `limitBytes` без строки/кадра/изменения документа, fence → `ACCESS_REVOKED`, чужая
  и отсутствующая generation, `SCHEMA_UNSUPPORTED`/`DOCUMENT_SCHEMA_INVALID`/`NOTE_TYPE_UNSUPPORTED`,
  дубликат `id`, строковый `text` и поле `extra` как отказ при записи, идентичность объектов при правке,
  удаление одного и последнего пункта.
- `checklist/__tests__/read.test.ts` — helper пишет `Y.Text`; добавлены отказы на строковый `text` (на обоих
  ридерах), отсутствующий `text` и `extra`; утверждения про порядок/байты не менялись.
- `src/test/contract/yjsSchemaFixtures.test.ts` — `addItem` пишет `Y.Text`; добавлены два conformance-кейса
  (строковый `text` и `extra` на байтах фикстуры, документ не изменён).
- Строители пунктов в тестах E7 — `text` пишется `Y.Text` (список ниже).

### Переписанные ожидания и причина

Причина у всех одна: до R6 писателя пунктов не было, пункт писали строкой (`item.set('text', '…')`), а
читатель молча отдавал `''`. После S1 такая фикстура описывает документ, которого контракт не допускает
(`text: Y.Text`), и чтение по ней — типизированный отказ. Утверждения тестов, кроме формы `text`, не менялись.

Переписано **9 строителей в 7 файлах**:

1. `src/test/contract/yjsSchemaFixtures.test.ts:addItem` (назван в стори);
2. `src/shared/lib/content/checklist/__tests__/read.test.ts:addItem` (назван);
3. `src/entities/occurrence/model/__tests__/occurrenceChecklist.test.ts:documentWithCheckedItems` (первый);
4. он же (второй, группа E7-S7);
5. `src/entities/occurrence/model/__tests__/occurrenceChecklistView.test.ts:checklistDocument`;
6. `src/features/toggle-checklist-item/model/__tests__/toggleChecklistItemState.test.ts:documentWithCheckedItems`;
7. он же `checklistDocument`;
8. `src/test/epic7/support.ts:buildChecklistDocument` — **сверх списка стори**: его документ читает
   `readChecklistItems` в сквозном сценарии E7 (`readChecklistItems(opened.doc)`), поэтому строковый `text`
   сломал бы E7-S8; утверждения сценария не менялись;
9. `src/shared/lib/sync/__tests__/occurrenceCommands.test.ts` (inline-строитель) — **сверх списка стори**: тест
   читает документ через `readChecklistItems`; менялась только форма `text`.

Одно утверждение переписано по существу (не только форма `text`): `read.test.ts` «пункт без `text` читается
пустой строкой» стал отказом `CHECKLIST_UNSUPPORTED_TEXT` — этого прямо требует AR1 («строковый **или
отсутствующий** `text` — отказ») и AC2. Остальные утверждения не менялись.

`src/test/epic8/support.ts` (`seedChecklistTail`) **не** трогался: его документ никем не читается через
ридер чек-листа, а `id` там (`item-A`, `item-B`) изначально не ULID — это фикстура хвоста/компакции, а не
документ, который читает экран. Названо, а не спрятано.

### Гейты и числа (стенд Windows, Node v22.23.4, yjs 13.6.33)

| Гейт | Код | Числа |
| --- | --- | --- |
| `npx tsc --noEmit` | 0 | — |
| `npx oxlint` | 0 | 0 warnings / 0 errors, 554 файла |
| `npx steiger ./src` | 0 | «No problems found» |
| `npx vitest run src/shared/lib/content/checklist` | 0 | 4 файла / 56 тестов |
| `npx vitest run src/test/contract` | 0 | 6 файлов / 45 тестов |
| `npx vitest run` | 0 | **220 файлов / 2953 теста** (baseline 217 / 2906: +3 файла, +47 тестов) |
| `npm run ci` | 0 | 220 файлов / 2953 теста |

Стражи «Проверки»:

- `typeof text === 'string'|text: ''` в `src/shared/lib/content/checklist` — **пусто**;
- `transact|applyUpdate|insert(|delete(` в `checklist/read.ts` — **пусто** (читатель не пишет);
- `appendUpdate|withExclusiveTransaction|INSERT INTO` в `checklist/edit.ts` — **пусто** (пишет
  `commitLocalUpdate`);
- `524288|524_288` по `src` — только существующие `src/protocol/limits.ts`, `src/shared/config/content.ts` и
  стражи (`limits.test.ts`, `documentLimit.test.ts`, `socketFrameCeiling.test.ts`, `migrations.test.ts`,
  `noteViewState.test.ts`) — новый литерал не появился, второй предел не заведён;
- `git diff --stat`/`git status --porcelain` по `contracts`, спине, `src/shared/api/transport.ts`,
  `src/protocol`, `package.json`, `editor-web`, `scripts` — **пусто**.

Схема остаётся v7 (миграций и новых таблиц нет), `SESSION_SCOPED_TABLES` — те же восемь таблиц (полный
прогон `migrations.test.ts`/`testInfrastructure.test.ts` зелёный). Логи: ни текста пунктов, ни байтов, ни
base64 — в коде нет ни одного `console.*`; сообщения отказов содержат позицию элемента и имя поля.

### Отклонения и открытые вопросы

1. **`seq: null` для no-op.** Мутация, не изменившая документ (`setItemText` в то же значение), возвращает
   `{ok:true, seq:null, sent:false, bytes:0}` и не пишет строку: строка без структур и без delete set
   засорила бы хвост и «ждала отправки» вечно. Форма результата из стори (`seq`) расширена этим одним
   исходом; AC5 не нарушен — строки нет, кадра нет.
2. **`createItemMap` не принимает текст.** Проба на yjs 13.6.33: `Y.Text` вне `Y.Doc` не принимает `insert`, а
   `Y.Map` до интеграции не читается (`Invalid access: Add Yjs type to a document before reading data`).
   Поэтому `insertItem` сначала вставляет элемент с пустым `Y.Text`, затем ставит текст; это не ослабляет AC1
   (`text` — `Y.Text`) и объяснено в шапке `write.ts`.
3. **Заголовок не пересчитывается.** `commitLocalUpdate` зовётся без `doc`: правило «первый непустой пункт» и
   единственный писатель — S4. Второго писателя в S1 нет.
4. **Строгий читатель не «чинит» документ вне схемы.** Документ, где уже лежит пункт со строковым `text` или
   лишним полем, отвергается и при записи (валидация на клоне) — включая попытку добавить новый пункт. Это
   следует из AC2/AC3 (документ не «исправляется», AD-43) и названо как поведение: такой документ остаётся
   read-only до миграции/решения, а не «починится» первой правкой.
5. **Явный `id` в `insertItem` не проверяется на «когда-либо удалённый».** Приложение `id` не передаёт (только
   `createUlid()`); история идентификаторов — серверная (`historicalItemIds`), клиент её не ведёт. Ограничение
   записано в JSDoc `NewChecklistItemShape`.
6. **Гонка fence.** Fence проверяется первым шагом двери и повторно в `commitLocalUpdate` перед записью; между
   ними документ может быть уже изменён, но строка не появится. Так же ведёт себя путь зеркала E4-S3; AC5
   («до кодирования кадра и до записи») выполнен.
7. **`src/test/epic8/support.ts` оставлен как есть** — причина в разделе о переписанных ожиданиях.
8. **Не сделано и не делалось (вне объёма S1):** экран и действия (S2), перестановка и авторитет `checked`
   (S3), заголовок (S4), офлайн-доставка/переотправка хвоста и read-only на экране (S5), сквозной сценарий
   (S6), `CREATED_NOTE_TYPE`, расширение `editor-web`, новые зависимости. Долги E4 (исход применения апдейта в
   мосте, цена проверки предела — правка чек-листа платит ту же цену), Q2, вариант B, R7/awareness, Q16-хвост,
   приёмка на устройстве и расхождение Node 22.23.4 / 24.x остаются как названы в эпике.
