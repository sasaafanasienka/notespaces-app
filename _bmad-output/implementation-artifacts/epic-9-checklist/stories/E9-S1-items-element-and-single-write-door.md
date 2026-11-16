---
story: E9-S1
epic: E9
title: "Элемент `items` по контракту и одна дверь записи"
status: ready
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

- [ ] `checklist/item.ts`: поля элемента, `text` строго `Y.Text`, `checked` (отсутствие → `false`),
      проверка неизвестных полей, `CHECKLIST_UNSUPPORTED_TEXT`.
- [ ] `checklist/read.ts`: строковый `text` — типизированный отказ; обход один, документ не меняется.
- [ ] `checklist/write.ts`: создание/вставка/правка текста минимальным diff/удаление; `id` — `createUlid()`,
      отказ при существующем `id`.
- [ ] `checklist/edit.ts`: `commitChecklistMutation` — схема → предел → `applyUpdate` → `commitLocalUpdate`;
      типизированные отказы; одна транзакция на действие.
- [ ] `content/index.ts`: публичный API писателей и нового кода.
- [ ] Тесты: раунд-трип (включая пустой `Y.Text`), строковый `text`, неизвестное поле, дубликат `id`,
      идентичность `Y.Map`/`Y.Text` при правке, предел, `sent === false`, fence, чужая generation.
- [ ] `yjsSchemaFixtures.test.ts`: `addItem` пишет `Y.Text`; причина переписанного ожидания названа.
- [ ] `read.test.ts` и остальные фикстуры-строители E7 — в контрактной форме (перечислены в отчёте стори).
- [ ] Строгая `text`-ветка и форма элемента закреплены `Select-String`-стражами из «Проверки».
- [ ] Гейты 0; границы без diff; без контента в логах. Коммит `feat(E9-S1): …` делает разработчик стори.

## Отчёт по сборке
