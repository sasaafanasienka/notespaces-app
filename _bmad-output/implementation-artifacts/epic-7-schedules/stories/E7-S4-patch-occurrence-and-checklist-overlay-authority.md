---
story: E7-S4
epic: E7
title: "PATCH_OCCURRENCE: ветка occurrence и авторитет checklist overlay"
status: ready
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

- [ ] `SUPPORTED_OUTBOX_TYPES` += `PATCH_OCCURRENCE`; `deriveEntityId` → `occurrenceId`;
      `commandBranch` → `occurrence`.
- [ ] `toSyncCommand` собирает `PatchOccurrenceCommand` (`baseVersion`, `base`, `changes`).
- [ ] `occurrences.ts`: `patchOccurrence`, `setOccurrenceStatus`, `toggleOccurrenceItem`, коды `OCCURRENCE_*`.
- [ ] `changes.checklistState` — полная карта; тест «переключение одного пункта сохраняет остальные».
- [ ] `conflicts.ts`: `canResolveConflict`/`toResolutionInput` += `PATCH_OCCURRENCE`; `default` нет.
- [ ] Парный тест веток: конфликт occurrence не паркует заметку и наоборот.
- [ ] `content/checklist/read.ts`: `{ id, text }`, `Unsupported` на нераспознанном/дубликате; без записи.
- [ ] `entities/occurrence/model/occurrenceChecklist.ts`: `resolveOccurrenceChecklist`,
      `nextChecklistState`, `unknownItemIds`; `ONE_TIME` → `checked` из Yjs.
- [ ] Тест «overlay не создаёт `yjs_updates` и не меняет документ».
- [ ] Тест «неизвестный item id → `422`/`VALIDATION_FAILED` без мутации».
- [ ] `OCCURRENCE_NOT_PROJECTED`; тест отказа постановки без строки проекции.
- [ ] Фикстуры `yjsSchema`; гейты 0; границы без diff. Коммит `feat(E7-S4): …` делает разработчик стори.

## Отчёт по сборке
