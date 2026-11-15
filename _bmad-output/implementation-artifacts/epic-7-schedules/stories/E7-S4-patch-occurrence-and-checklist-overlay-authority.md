---
story: E7-S4
epic: E7
title: "PATCH_OCCURRENCE: ветка occurrence и авторитет checklist overlay"
status: done
baseline_commit: 1b53b7824c724137cc35e771d8a0ec1c3ebc564b
depends_on: [E7-S2, E7-S3]
ad: [AD-20, AD-31, AD-38, AD-43, AD-49]
requirements: [FR4, FR5, FR9, FR10, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, AR4, AR5, AR6, AR10]
---

# E7-S4 — `PATCH_OCCURRENCE`: ветка occurrence и авторитет checklist overlay

## Цель

Отделить состояние выполнения от документа. `PATCH_OCCURRENCE` — единственная команда, которая несёт
`baseVersion` **occurrence**, а не заметки (AD-49), и паркуется по occurrence (AD-31). Одновременно
фиксируется правило recurring checklist (AD-20): для заметки `CHECKLIST` с `RECURRING`-расписанием
авторитетен только `checklistState` выбранного occurrence — `checked` в Yjs не читается и не пишется, новый
элемент читается как `false`, ID элементов неизменяемы и не переиспользуются.

Сегодня ничего из этого нет:

- `src/shared/lib/sync/outbox/types.ts:220–232` — `deriveEntityId` не знает `PATCH_OCCURRENCE`;
  `SUPPORTED_OUTBOX_TYPES` (три типа) его не содержит.
- `src/shared/lib/sync/conflicts.ts:224–262` — `canResolveConflict`/`toResolutionInput` разбирают только
  `DELETE_NOTE`/`RESTORE_NOTE`/`CREATE_NOTE`; ветки occurrence в резолюции нет. При этом `switch` без
  `default` — значит добавление типа обязано сломать сборку, а не «молча не разрешиться».
- `src/shared/lib/content/document/schema.ts:46,102–126` — корень `items` (Y.Array) проверяется как схема,
  но **читать** его элементы пока нечем: `noteBody.ts:28` прямо говорит, что `items` — предмет эпика
  checklist.

Эта стори добавляет ровно чтение (id + текст существующих пунктов) и запись **только** overlay: ни
добавления, ни удаления, ни переименования пунктов (R6 вне объёма).

## User story

Как пользователь, я хочу отмечать выполнение пунктов в конкретный день повторяющейся заметки, не превращая
это в правку самой заметки, — чтобы вчерашняя отметка не переносилась на сегодня, а конфликт по одному дню
не блокировал мне правку расписания.

## Acceptance Criteria

**AC1 — `PATCH_OCCURRENCE` ставится байтами в ветке occurrence.**
**Given** существующая строка `occurrences` (`version = OV`),
**When** пользователь меняет статус или overlay,
**Then** в `outbox` появляется строка `type = 'PATCH_OCCURRENCE'`, `entity_id = occurrenceId`,
`payload_json` — полный `PatchOccurrenceCommand`:
`{ commandId, type, occurrenceId, baseVersion: OV, base, changes }`,
**And** `baseVersion` равен локальному `occurrences.version` на момент постановки; `base` — значения, которые
клиент видел (`status`, `checklistState` — в зависимости от того, что меняется), `changes` — новые значения,
оба — `OccurrenceMutableFields` с `minProperties: 1` (пустой объект — типизированный отказ формы),
**And** `changes.checklistState` — **полная** карта оверлея, а не дельта: `application/merge-patch+json`
заменяет объект целиком, и частичная карта стёрла бы все остальные отметки; это решение названо здесь и
проверяется тестом (переключение одного пункта сохраняет остальные ключи),
**And** payload сериализуется один раз; повторная сериализация даёт те же байты; правка payload невозможна
(`Select-String 'UPDATE outbox'` — только `state`/`attempts`/`conflict_json`),
**And** **Given** строки `occurrences` нет, **Then** типизированный отказ `OCCURRENCE_NOT_PROJECTED`:
`baseVersion` взять неоткуда, и команда, которая гарантированно провалится, не ставится.

**AC2 — Конфликт паркует ветку occurrence, а не заметку.**
**Given** `CONFLICT` на `PATCH_OCCURRENCE`,
**When** результат применяется,
**Then** `conflict_json` = полученный `MetadataConflict` как есть, state `PARKED`, и **ветка occurrence**
(`entity_id = occurrenceId`) больше не отдаёт команд,
**And** ветка **заметки** этой же заметки продолжает отправляться: `PUT_SCHEDULE`/`DELETE_NOTE` не паркуются
из-за конфликта одного дня,
**And** **Given** конфликт на команде расписания, **Then** наоборот: паркуется ветка заметки, а
`PATCH_OCCURRENCE` этой заметки продолжает отправляться (проверяется парным тестом),
**And** pull применяет `OCCURRENCE_UPSERT` к проекции, но не снимает `PARKED` и не переписывает
`conflict_json`; после рестарта конфликт на месте.

**AC3 — Резолюция — новая команда против `currentVersion` ocurrence.**
**Given** `PARKED`-команда `PATCH_OCCURRENCE` с разбираемым конфликтом,
**When** пользователь разрешает конфликт,
**Then** `canResolveConflict` допускает резолюцию, `toResolutionInput` возвращает
`{ type: 'PATCH_OCCURRENCE', occurrenceId, baseVersion: conflict.currentVersion, base, changes }` с прежним
намерением,
**And** в одной эксклюзивной транзакции: прежняя строка → `RESOLVED`, неотправленные строки **той же ветки**
заменяются новой (новый ULID, новые байты), команды других веток не тронуты,
**And** `CREATE_NOTE` по-прежнему не разрешим (`reason: 'CREATE_NOTE'`), а новый тип команды обязан
появиться в `switch` — `default`-ветки нет, и её отсутствие проверяется тестом,
**And** **Given** конфликт с `entityId ≠ occurrenceId` строки, **Then** `readConflict` бросает
`SYNC_CONFLICT_ERROR_CODES.invalidConflict`, резолюция не выполняется.

**AC4 — `CHECKLIST` + `RECURRING`: авторитетен только overlay.**
**Given** заметку `CHECKLIST` с `RECURRING`-расписанием и occurrence с `checklistState`,
**When** строится список пунктов,
**Then** `checked` каждого пункта берётся **только** из `occurrences.checklist_state[itemId]`; отсутствие
ключа — `false` (новый элемент читается как `false`), а не значение из Yjs,
**And** `checked` из Yjs не читается ни в одном пути и не пишется ни при каком действии: переключение пункта
формирует `PATCH_OCCURRENCE` и **не** создаёт Yjs-транзакции, не добавляет строку `yjs_updates`, не меняет
документ (проверяется тестом на настоящем документе и `yjs_updates`),
**And** **Given** `ONE_TIME` или заметку без расписания, **Then** авторитетен `checked` в Yjs, а overlay не
показывается и не пишется (тоже проверяется парным тестом),
**And** порядок и набор пунктов берутся из документа (порядок документа), а не из карты overlay: ключ
overlay без пункта не создаёт строку, пункт без ключа показывается как `false`.

**AC5 — Чтение `items`: id и текст, без изобретения схемы.**
**Given** документ `CHECKLIST` с корнем `items` (`Y.Array`, схема v1),
**When** он читается,
**Then** возвращается список `{ id, text }` в порядке документа, где `id` — ULID элемента как строка,
неизменяемый и не переиспользуемый,
**And** элемент без строкового `id` (или не-`Map` элемент) — типизированный `Unsupported`: такой пункт не
показывается и не переключается, документ не меняется. Полная схема элемента `items` — предмет R6, здесь не
определяется,
**And** дубликат `id` — `Unsupported` (контракт отвергает такой документ: фикстура `duplicate checklist item
id` → `DOCUMENT_SCHEMA_INVALID`), а не «первый победил»,
**And** чтение не материализует корни и не пишет в документ; открытие заметки по-прежнему идёт путём
контентного слоя (AD-43).

**AC6 — Неизвестный item id: типизированный `422` без локальной мутации.**
**Given** `checklistState` (в команде или в ответе), содержащий id, которого нет в документе,
**When** пользователь переключает пункт или сервер отвечает `422 VALIDATION_FAILED`,
**Then** команда **не** ставится (локальная проверка до постановки) либо становится `REJECTED` (ответ
сервера); в обоих случаях строка `occurrences` не меняется, `checklistState` не переписывается,
**And** экрану доступен `problem.code` контракта (`VALIDATION_FAILED`); в текст не подставляется «понятная»
подмена кода (AD-38),
**And** **Given** overlay запрещён для этого вида (не `CHECKLIST`+`RECURRING`), **Then** тот же типизированный
отказ: контракт отвечает `422` и на это,
**And** правило «новый элемент — `false`» не ослабляется: отсутствие ключа не считается ошибкой и не требует
записи в overlay.

**AC7 — Границы, слои, гейты.**
**Given** полный прогон,
**When** гоняют гейты,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** фикстуры `yjsSchema` исполняются (пустой `CHECKLIST`-документ, дубликат id), порядок чтения `items`
проверен на фикстуре,
**And** `contracts/` (включая 1.1.0 и `fixtures.yaml`), `ARCHITECTURE-SPINE.md`,
`src/shared/api/transport.ts`, `src/protocol/`, `package.json` — без diff; новых зависимостей нет,
**And** правки живут в `shared/lib/sync`, `shared/lib/content` и `entities/occurrence`; `pages`/`widgets` не
импортируют `shared/lib`; `heroui-native` не появляется вне `shared/ui`,
**And** в логах — `occurrenceId`, `type`, `baseVersion`, число ключей overlay; ни `checklistState`, ни текста
пункта, ни payload (AD-39).

## Файлы/пути

- `src/shared/lib/sync/outbox/types.ts` — `SUPPORTED_OUTBOX_TYPES` += `PATCH_OCCURRENCE`;
  `deriveEntityId` → `occurrenceId`; `commandBranch` → `occurrence` (объявлена в E7-S3).
- `src/shared/lib/sync/outbox/enqueue.ts` — `PatchOccurrenceEnqueueInput` и сборка
  `PatchOccurrenceCommand`.
- `src/shared/lib/sync/occurrences.ts` — новый движок: `patchOccurrence` (общий вход),
  `setOccurrenceStatus`, `toggleOccurrenceItem`, `readOccurrenceIntent`, `OCCURRENCE_ERROR_CODES`
  (`OCCURRENCE_NOT_PROJECTED`, `OCCURRENCE_UNKNOWN_ITEM`, `OCCURRENCE_OVERLAY_FORBIDDEN`).
- `src/shared/lib/sync/conflicts.ts` — `canResolveConflict`/`toResolutionInput` += `PATCH_OCCURRENCE`.
- `src/shared/lib/sync/index.ts` — публичный API новых функций, кодов и типов.
- `src/shared/lib/content/checklist/read.ts` — новый read-only ридер `items`: `{ id, text }[]`,
  `Unsupported` на нераспознанном элементе и дубликате id; экспорт через `src/shared/lib/content/index.ts`.
- `src/entities/occurrence/index.ts`, `model/occurrenceChecklist.ts` — публичная модель overlay:
  `resolveOccurrenceChecklist({ items, overlay, mode })` → строки `{ id, text, checked }`,
  `nextChecklistState(overlay, itemId, next)` → полная карта, `unknownItemIds(overlay, items)`.
- Тесты: `sync/__tests__/occurrenceCommands.test.ts` (новый), `sync/outbox/__tests__/outbox.test.ts`
  (+`PATCH_OCCURRENCE`, `entity_id`), `sync/__tests__/conflicts.test.ts` (+резолюция occurrence, парный
  тест веток), `content/checklist/__tests__/read.test.ts` (новый),
  `entities/occurrence/model/__tests__/occurrenceChecklist.test.ts` (новый),
  `src/test/contract/yjsSchemaFixtures.test.ts` (+`items`).

**Где именно сегодняшнее поведение отсутствует (проверено по коду):**

- `src/shared/lib/sync/outbox/types.ts:87–94, 220–232` — тип не поддержан, `entity_id` не выводится.
- `src/shared/lib/sync/conflicts.ts:224–262` — резолюция без `PATCH_OCCURRENCE`; `switch` без `default`.
- `src/shared/lib/content/document/schema.ts:46` — `CHECKLIST_ROOT = 'items'`; `:102–126` — проверка формы
  корня, но не чтение элементов.
- `src/entities/note/model/noteBody.ts:28` — «ни чек-листа (`items` — предмет эпика checklist), ни записи в
  документ»: читателя элементов нет.
- `src/shared/lib/sync/conflicts.ts:396–572` — `readEntitySyncStates`/`listConflictedEntities` строятся по
  `outbox.entity_id`: для occurrence они заработают без правок, но снимок для экрана появится в S7.

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/shared/lib/sync/__tests__/occurrenceCommands.test.ts
npx vitest run src/shared/lib/sync/__tests__/conflicts.test.ts
npx vitest run src/shared/lib/content/checklist
npx vitest run src/entities/occurrence
npx vitest run src/test/contract
npx vitest run
npm run ci
```

Ветки и парковка (AC2, AC3):

```text
Select-String -Path src\shared\lib\sync\*.ts -Pattern "commandBranch|PATCH_OCCURRENCE|occurrenceId"
Select-String -Path src\shared\lib\sync\conflicts.ts -Pattern "PATCH_OCCURRENCE|currentVersion|default"
```

Вторая команда не должна находить `default`-ветку.

Overlay не пишет в Yjs (AC4, AC5):

```text
Select-String -Path src\shared\lib\sync\occurrences.ts,src\entities\occurrence\model\occurrenceChecklist.ts -Pattern "getMap|getArray|transact|applyUpdate"
Select-String -Path src\shared\lib\content\checklist\read.ts -Pattern "getArray|toJSON|id|text"
```

Первая команда обязана быть пустой: путь overlay не трогает Yjs.

Диф границ:

```text
git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
```

## Вне объёма

Редактор checklist (R6): добавление, удаление, переименование пунктов, порядок, `checked` в Yjs для
`ONE_TIME` — здесь **не** реализуется; читаются только существующие пункты, пишется только overlay. UI
(календарь, пропуск, отметки) — E7-S6/E7-S7: стори заканчивается на движке и чистой модели. Прямой
`PATCH /occurrences/{id}` из экрана — запрещён: намерение идёт только через outbox (R8). Второй владелец
документа не появляется (AD-27, AD-43). Правки `contracts/`, спины, `transport.ts`, `src/protocol/`,
`package.json`. Новые зависимости. Новая колонка под ветку — ветка выводится `commandBranch`.

Долги, которые эта стори **не** закрывает и не прячет: Q2 (серверная чистка `Y.Doc`, надгробия, клиентский
rebase) — не про occurrence; durable delete set (вариант B, контракт 1.2.0) — доказательство удалений в
Yjs, overlay его не заменяет; редактор checklist (R6) — прямо назван вне объёма; awareness — протокол умеет,
UI не делается; workspace и участники (R2–R4) — онлайн-мутации AD-48; уборка Q16-хвоста — отдельная работа.

## Ссылки на AD

- **AD-20** — правило recurring checklist: для recurring `checked` в Yjs игнорируется, читается overlay
  occurrence; иначе `checked` авторитетен. Здесь это становится функцией чтения и запретом на запись в Yjs.
- **AD-31** — `CONFLICT` паркует ветку сущности: для occurrence ветка — сам occurrence, а не заметка;
  `conflict_json` переживает рестарт, pull его не снимает, резолюция — новая команда против `currentVersion`.
- **AD-38** — неизвестный код/enum — `Unsupported`; `422` не маппится в «успех» и не приводит к локальной
  мутации.
- **AD-43** — схема на границе: неизвестная форма документа переводит заметку в read-only, а не
  «исправляется»; ридер `items` не материализует корни и не пишет.
- **AD-49** — occurrence — отдельный агрегат: `PATCH_OCCURRENCE` на `baseVersion` occurrence, `PUT`/`DELETE`
  расписания — на `noteBaseVersion`; checklist пишется по режиму.

## Задачи (чеклист)

- [x] `SUPPORTED_OUTBOX_TYPES` += `PATCH_OCCURRENCE`; `deriveEntityId` → `occurrenceId`;
      `commandBranch` → `occurrence`.
- [x] `toSyncCommand` собирает `PatchOccurrenceCommand` (`baseVersion`, `base`, `changes`).
- [x] `occurrences.ts`: `patchOccurrence`, `setOccurrenceStatus`, `toggleOccurrenceItem`, коды `OCCURRENCE_*`.
- [x] `changes.checklistState` — полная карта; тест «переключение одного пункта сохраняет остальные».
- [x] `conflicts.ts`: `canResolveConflict`/`toResolutionInput` += `PATCH_OCCURRENCE`; `default` нет.
- [x] Парный тест веток: конфликт occurrence не паркует заметку и наоборот.
- [x] `content/checklist/read.ts`: `{ id, text }`, `Unsupported` на нераспознанном/дубликате; без записи.
- [x] `entities/occurrence/model/occurrenceChecklist.ts`: `resolveOccurrenceChecklist`,
      `nextChecklistState`, `unknownItemIds`; `ONE_TIME` → `checked` из Yjs.
- [x] Тест «overlay не создаёт `yjs_updates` и не меняет документ».
- [x] Тест «неизвестный item id → `422`/`VALIDATION_FAILED` без мутации».
- [x] `OCCURRENCE_NOT_PROJECTED`; тест отказа постановки без строки проекции.
- [x] Фикстуры `yjsSchema`; гейты 0; границы без diff. Коммит `feat(E7-S4): …` делает разработчик стори.

## Отчёт по сборке

**Что изменено.**
- `src/shared/lib/sync/outbox/types.ts` — `SUPPORTED_OUTBOX_TYPES` += `PATCH_OCCURRENCE` (шестая и
  последняя команда контракта), `PatchOccurrenceCommand`/`OccurrenceMutableFields`,
  `PatchOccurrenceEnqueueInput` (`noteId?` — область fence, в payload не входит), `deriveEntityId` →
  `occurrenceId`. Ветка `occurrence` была объявлена в E7-S3 и заработала без правок: `nextBatch`,
  «одна команда на ветку», каскад `REJECTED` и замена неотправленных строк берут её из `COMMAND_BRANCHES`.
- `src/shared/lib/sync/outbox/enqueue.ts` — `toSyncCommand` собирает `PatchOccurrenceCommand` ровно из
  полей контракта; `assertCommandAllowed` проверяет fence occurrence по заметке-владельцу из входа.
- `src/shared/lib/sync/outbox/occurrencePayload.ts` (новый) — один разбор сохранённой строки для
  резолюции и намерения; `isOccurrenceMutableFields` — одна форма `minProperties: 1`/enum/карты на
  очередь и движок.
- `src/shared/lib/sync/occurrences.ts` (новый) — `patchOccurrence` (версия и `base` из проекции, форма
  `changes`, overlay только `CHECKLIST`+`RECURRING`, локальная проверка item id), `setOccurrenceStatus`,
  `toggleOccurrenceItem` (полная карта поверх прежнего намерения; `REJECTED` базой не становится),
  `readOccurrenceIntent`, `OCCURRENCE_*`, `OccurrenceError` с `problemCode` контракта.
- `src/shared/lib/sync/conflicts.ts` — `toResolutionInput` += `PATCH_OCCURRENCE` (прежние `base`/`changes`
  из строки против `currentVersion`), `default` нет; fence occurrence в резолюции — по проекции в той же
  транзакции (в payload заметки нет).
- `src/shared/lib/content/checklist/read.ts` (новый) — `{ id, text }` в порядке документа; не-`Y.Map`
  элемент, `id` не ULID и дубликат `id` — типизированный `ChecklistReadError`; корень не материализуется,
  документ не меняется.
- `src/entities/occurrence/` (новый срез) — `resolveChecklistAuthority`, `resolveOccurrenceChecklist`,
  `nextChecklistState`, `unknownItemIds`; чистая модель без Yjs и без записи.
- `src/shared/lib/core/ulid.ts` — `ULID_PATTERN` как один литерал на клиент; `schedules.ts` импортирует его
  вместо своей копии (поведение то же).
- Публичные API: `sync/index.ts`, `outbox/index.ts`, `content/index.ts`, `entities/occurrence/index.ts`.

**Переписанные старые ожидания (с причиной).**
- `outbox.test.ts` «refuses a command type that this build does not send» — `PATCH_OCCURRENCE` стал
  поддержан (все шесть типов контракта ставятся), поэтому отказ проверяется на типе вне контракта
  (`FUTURE_COMMAND`): очередь по-прежнему не угадывает ветку и `entity_id`.
- `outbox.test.ts` «derives entityId for the five supported commands and refuses the rest» → «six»:
  добавлен `PATCH_OCCURRENCE` → `occurrenceId`, отказ — на `FUTURE_COMMAND`.

**Числа гейтов (2026-11-15).** `npx tsc --noEmit` 0; `npx oxlint` 0 (432 файла, 97 правил); `npx steiger
./src` 0 («No problems found!»); `npx vitest run` 0 — **164 файла / 1956 тестов** (было 160 / 1893);
`npm run ci` 0. Точечно: `occurrenceCommands` 26, `conflicts` 29 (было 21), `sync/outbox` 78 (было 77),
`content/checklist` 11, `entities/occurrence` 13, `src/test/contract` 28 (было 24, включая новый
`yjsSchemaFixtures` — 4). Стражи: `conflicts.ts` без `default`; `occurrences.ts` +
`occurrenceChecklist.ts` — ни одного вызова Yjs; `UPDATE outbox` — только `state`/`attempts`/`conflict_json`;
`occ:v1:` в production-источниках пусто; границы (`contracts/`, спина, `transport.ts`, `src/protocol/`,
`package.json`) — без diff; новых зависимостей нет. Evidence: `evidence/E7-S4-patch-occurrence-gates.txt`.

**Отклонения и решения.**
- **`OCCURRENCE_INVALID_CHANGES`** добавлен к трём названным кодам: `minProperties: 1`, enum `status` и
  `additionalProperties: false` требуют типизированного отказа формы, а коды `OUTBOX_*` говорят о строке
  очереди, а не о значении с экрана. `UNKNOWN_ITEM`/`OVERLAY_FORBIDDEN`/`INVALID_CHANGES` несут
  `problemCode: 'VALIDATION_FAILED'` (контракт отвечает `422`), `NOT_PROJECTED` — `null`.
- **`steiger.config.ts`** — точечное исключение `fsd/insignificant-slice` для нового среза
  `entities/occurrence`: до E7-S7 у него нет ни одной ссылки, а AD-20/AD-50 требуют, чтобы правило overlay
  жило на слое сущности. Это смягчение риска 8 из `epics.md` E7 и прецедент `entities/note`/`workspace`;
  правка конфига названа как отклонение от «не править без явного AC», потому что AC7 требует и срез, и
  `steiger` = 0.
- **Новые файлы** `outbox/occurrencePayload.ts` и `content/checklist/read.ts` сверх списка «Файлов/путей»:
  один разбор payload на очередь/резолюцию/экран (по образцу `schedulePayload.ts`) и чтение документа там
  же, где живёт контент (AD-43).
- **`noteId?` в `PatchOccurrenceEnqueueInput`** — область fence, не поле контракта: `PatchOccurrenceCommand`
  её не несёт (`additionalProperties: false`), а отозванный доступ обязан запрещать постановку (AD-32).
  Резолюция проверяет fence сама, читая `occurrences` в своей транзакции.
- **`executedBy` у трассы `duplicate checklist item id`**: `executedInThisStory: false` — факт про E3-S7 и
  остаётся `false`; рядом появилось поле с файлом, который трассу исполняет с E7-S4. История не переписана.
- **Порядок «строка проекции → fence → форма»**: `OCCURRENCE_NOT_PROJECTED` сильнее отказа формы (как в
  E7-S3), поэтому `baseVersion` не выдумывается и команда не ставится.

**Отложено.** Новых долгов нет; `deferred-work.md` не менялся. Q2, durable delete set, редактор checklist
(R6), awareness и workspace/участники остаются вне объёма эпика, как и записано в `epics.md` (Приложение B).

**Открытых вопросов нет.** Спина и контракт не противоречат реализации: границы без diff, формы — из
`components['schemas']`, ни одной вычисленной даты или `occ:v1:` id в коде.

