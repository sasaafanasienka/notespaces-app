---
title: 'E7-S4 — PATCH_OCCURRENCE и авторитет checklist overlay'
type: 'feature'
created: '2026-11-15'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: '8d2254ef936899f7bbcd026477a35b758c5a8125'
context:
  - '{project-root}/_bmad-output/planning-artifacts/epic-7-schedules/epics.md'
  - '{project-root}/_bmad-output/implementation-artifacts/epic-7-context.md'
  - '{project-root}/_bmad-output/implementation-artifacts/epic-7-schedules/stories/E7-S4-patch-occurrence-and-checklist-overlay-authority.md'
  - '{project-root}/_bmad-output/planning-artifacts/architecture/architecture-notespaces-app-2026-11-11/ARCHITECTURE-SPINE.md'
  - '{project-root}/contracts/releases/1.1.0/openapi.yaml'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** После E7-S1…S3 расписание и occurrence видны в проекции и расписание правится байтами, но состояние выполнения по-прежнему некуда положить: `outbox` знает пять команд заметки, `deriveEntityId` на `PATCH_OCCURRENCE` бросает `OUTBOX_UNSUPPORTED_COMMAND`, в резолюции конфликтов ветки occurrence нет вовсе (`switch` без `default` — добавление типа обязано сломать сборку), а прочитать пункты `Y.Array('items')` нечем: `noteBody.ts` прямо говорит, что `items` — предмет эпика checklist. Без этого нельзя ни пропустить день серии, ни отметить пункт в конкретный день, не превратив отметку в правку документа.

**Approach:** `PATCH_OCCURRENCE` — шестая команда очереди и единственная в ветке `occurrence` (AD-49): `entity_id = occurrenceId`, `baseVersion` снимается с `occurrences.version`, `base` — значения, которые клиент видел, `changes` — новые. `changes.checklistState` — **полная** карта оверлея, а не дельта: `application/merge-patch+json` заменяет объект целиком, и частичная карта стёрла бы остальные отметки; поэтому повторное переключение строится поверх уже поставленного намерения. Overlay авторитетен только для `CHECKLIST`+`RECURRING` (AD-20): `checked` в Yjs не читается и не пишется, новый элемент читается как `false`. Пункты документа читает новый read-only ридер (`{ id, text }`, порядок документа), а `checked` в модель приходит снаружи — путь overlay не трогает Yjs ни одним вызовом.

## Boundaries & Constraints

**Always:** payload сериализуется один раз каноническим JSON и не редактируется (AD-29); `baseVersion` = `occurrences.version` из проекции на момент постановки, `base`/`changes` — `OccurrenceMutableFields` с `minProperties: 1`; `localDate` и `occ:v1:` id не вычисляются (AD-14); ветка occurrence паркуется, каскадит и «одна за батч» по `commandBranch`, не по совпадению id (AD-21, AD-49); `CONFLICT` переживает рестарт, pull его не снимает (AD-31); резолюция — новая команда против `currentVersion` в одной транзакции; неизвестный item id — типизированный отказ без локальной мутации, `problem.code` контракта (`VALIDATION_FAILED`) доступен экрану и не подменяется (AD-38); неизвестная форма элемента `items` — типизированный `Unsupported`, документ не «исправляется» (AD-43); в логах — `occurrenceId`, `type`, `baseVersion`, число ключей overlay, без `checklistState`, текста и payload (AD-39); правки — в `shared/lib/sync`, `shared/lib/content`, `entities/occurrence`.

**Never:** редактор checklist (R6): добавление/удаление/переименование пунктов, порядок, `checked` в Yjs для `ONE_TIME`; UI (E7-S5…S7); прямой `PATCH /occurrences/{id}` из экрана (R8); второй путь записи `occurrences` (проекцию пишут только pull и окно GET, AD-24); новые колонки, миграции, зависимости; правки `contracts/`, спины, `transport.ts`, `src/protocol/`, `package.json`; правка payload/`command_id`/`type`/`entity_id` существующей строки; удаление `PARKED`-строки без резолюции; логирование контента.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| PATCH_STATUS | occurrence `ACTIVE`, `version = OV` | `PATCH_OCCURRENCE`: `entity_id = occurrenceId`, `base {status:'ACTIVE'}`, `changes {status:'SKIPPED'}`, `baseVersion = OV` | — |
| PATCH_OVERLAY_TOGGLE | `CHECKLIST`+`RECURRING`, overlay `{A:true}`, переключение `B` | `changes.checklistState` = полная карта `{A:true,B:true}`; ключи `A` сохранены | — |
| PATCH_OVERLAY_NEW_ITEM | пункт без ключа в overlay | читается как `false`; записи в overlay не требуется | — |
| PATCH_REPEAT | неотправленный `PATCH_OCCURRENCE` этой occurrence | прежняя строка заменена (новый ULID, новые байты), полная карта учитывает прежнее намерение | — |
| PATCH_NOT_PROJECTED | строки `occurrences` нет | команда не поставлена, `baseVersion` не выдуман | `OCCURRENCE_NOT_PROJECTED` |
| PATCH_UNKNOWN_ITEM | overlay содержит id, которого нет в документе | команда не поставлена, `occurrences` не изменена | `OCCURRENCE_UNKNOWN_ITEM` + `VALIDATION_FAILED` |
| PATCH_OVERLAY_FORBIDDEN | `TEXT` или `ONE_TIME` | команда не поставлена: контракт отвечает `422` и на это | `OCCURRENCE_OVERLAY_FORBIDDEN` + `VALIDATION_FAILED` |
| PATCH_INVALID_CHANGES | `{}`, лишний ключ, `status` вне enum | команда не поставлена, значение не нормализовано | `OCCURRENCE_INVALID_CHANGES` |
| PATCH_FENCED | заметка occurrence зафенсена | ни одной строки в `outbox` | существующий `ACCESS_REVOKED` |
| CONFLICT_OCCURRENCE | `CONFLICT` на `PATCH_OCCURRENCE` | `PARKED`, `conflict_json` как есть, ветка occurrence молчит, `PUT_SCHEDULE`/`DELETE_NOTE` этой заметки уходят | — |
| CONFLICT_NOTE | `CONFLICT` на `PUT_SCHEDULE` | ветка заметки запаркована, `PATCH_OCCURRENCE` этой заметки продолжает уходить | — |
| PULL_UPSERT_PARKED | `OCCURRENCE_UPSERT` при `PARKED` | проекция обновлена, `PARKED`/`conflict_json` не тронуты, переживают рестарт | — |
| RESOLVE_OCCURRENCE | `PARKED` с разбираемым конфликтом | новая команда с `baseVersion = currentVersion`, тем же `base`/`changes`, старые байты не изменены, старые неотправленные строки ветки заменены | — |
| RESOLVE_MISMATCH | `conflict.entityId ≠ entity_id` строки | резолюция не выполнена, строки не изменены | `CONFLICT_INVALID` |
| RESOLVE_UNKNOWN_TYPE | `switch` без `default` | новый тип команды обязан появиться в резолюции; тест вызывает `toResolutionInput` на каждом типе контракта | — |
| SERVER_422 | `REJECTED`/`VALIDATION_FAILED` на `PATCH_OCCURRENCE` | `REJECTED` терминален, `occurrences` не изменена, `problem.code` доступен | — |
| CHECKLIST_READ | `Y.Array('items')` с `Y.Map`-элементами | `{ id, text }[]` в порядке документа, документ не изменён | — |
| CHECKLIST_UNSUPPORTED_ITEM | элемент не `Y.Map` или `id` не строка-ULID | список не возвращается, документ не изменён | `CHECKLIST_UNSUPPORTED_ITEM` |
| CHECKLIST_DUPLICATE_ID | два элемента с одним ULID | типизированный отказ, а не «первый победил» | `CHECKLIST_DUPLICATE_ITEM_ID` |
| OVERLAY_RESOLVE_RECURRING | items с `checked: true` в Yjs + overlay | `checked` только из overlay; ключ без пункта строки не создаёт; пункт без ключа — `false` | — |
| OVERLAY_RESOLVE_ONETIME | items с `checked: true`, overlay передан | `checked` из Yjs, overlay не показан и не пишется | — |

</frozen-after-approval>

## Code Map

- `src/shared/lib/sync/outbox/types.ts` — `SUPPORTED_OUTBOX_TYPES` (`:119–125`), `SupportedOutboxCommand` (`:136–141`), `deriveEntityId` (`:370–385`), `COMMAND_BRANCHES` (`:162–169`, уже знает ветку occurrence). Добавляются тип, форма входа и `occurrenceId` в `deriveEntityId`.
- `src/shared/lib/sync/outbox/enqueue.ts` — `toSyncCommand` (`:57–104`), `assertCommandAllowed` (`:163–179`): шестая форма и сборка `PatchOccurrenceCommand`; fence occurrence — по заметке-владельцу (payload её не несёт).
- `src/shared/lib/sync/outbox/repository.ts` — `toSupportedType` (`:266–274`), `replaceUnsentForEntityInTransaction` (`:742–763`); каскад и парковка уже по ветке.
- `src/shared/lib/sync/outbox/coalesce.ts` — `blockingTypes`/`replacementTypes` (`:63–80`): замена неотправленного намерения (для occurrence — тем же типом).
- `src/shared/lib/sync/outbox/occurrencePayload.ts` — новый разбор сохранённого `PATCH_OCCURRENCE` (по образцу `schedulePayload.ts`): резолюции нужны прежние `base`/`changes` из строки, а не из экрана.
- `src/shared/lib/sync/occurrences.ts` — новый движок: `patchOccurrence`, `setOccurrenceStatus`, `toggleOccurrenceItem`, `readOccurrenceIntent`, `OCCURRENCE_ERROR_CODES`, `OccurrenceError`.
- `src/shared/lib/sync/conflicts.ts` — `canResolveConflict` (`:228–245`), `toResolutionInput` (`:257–292`): ветка `PATCH_OCCURRENCE` против `currentVersion`; `default`-ветки нет и не появляется.
- `src/shared/lib/content/checklist/read.ts` — новый read-only ридер `items`: `{ id, text }[]`, `ChecklistReadError` (Unsupported на нераспознанном элементе и дубликате id), без записи и без материализации корня.
- `src/shared/lib/content/index.ts`, `src/shared/lib/sync/index.ts`, `src/shared/lib/sync/outbox/index.ts` — публичный API новых функций, кодов и типов.
- `src/entities/occurrence/index.ts`, `model/occurrenceChecklist.ts` — чистая модель overlay: `resolveChecklistAuthority`, `resolveOccurrenceChecklist`, `nextChecklistState`, `unknownItemIds`; ни Yjs, ни SQL.
- Тесты: `sync/__tests__/occurrenceCommands.test.ts` (новый), `sync/__tests__/conflicts.test.ts`, `sync/outbox/__tests__/outbox.test.ts`, `content/checklist/__tests__/read.test.ts` (новый), `entities/occurrence/model/__tests__/occurrenceChecklist.test.ts` (новый), `test/contract/yjsSchemaFixtures.test.ts` (новый).
- Не менять: `contracts/`, спина, `transport.ts`, `src/protocol/`, `package.json`, `push.ts`, `batch.ts`, `pull.ts`, `changes.ts`, `purge.ts`, `session.ts`.

## Tasks & Acceptance

**Execution:**

- [x] `outbox/types.ts` — `SUPPORTED_OUTBOX_TYPES` += `PATCH_OCCURRENCE`; `PatchOccurrenceCommand`/`OccurrenceMutableFields`; `PatchOccurrenceEnqueueInput`; `deriveEntityId` → `occurrenceId`.
- [x] `outbox/enqueue.ts` — `toSyncCommand` собирает `PatchOccurrenceCommand` (ровно поля контракта); fence occurrence — по заметке-владельцу, payload её не несёт.
- [x] `outbox/occurrencePayload.ts` — разбор сохранённой команды (`occurrenceId`, `baseVersion`, `base`, `changes`) с типизированным отказом на испорченной строке.
- [x] `sync/occurrences.ts` — `patchOccurrence` (база и версия из проекции, форма `changes`, overlay только для `CHECKLIST`+`RECURRING`, неизвестные item id), `setOccurrenceStatus`, `toggleOccurrenceItem` (полная карта поверх намерения), `readOccurrenceIntent`, `OCCURRENCE_*`.
- [x] `conflicts.ts` — `canResolveConflict`/`toResolutionInput` += `PATCH_OCCURRENCE` против `currentVersion` с прежними `base`/`changes`; `default` нет.
- [x] Парный тест веток: конфликт occurrence не паркует заметку и наоборот; pull при `PARKED` не снимает парковку (в т.ч. после рестарта).
- [x] `content/checklist/read.ts` — `{ id, text }` в порядке документа, `Unsupported` на нераспознанном элементе и дубликате, без записи и без материализации корня.
- [x] `entities/occurrence/model/occurrenceChecklist.ts` — `resolveChecklistAuthority`, `resolveOccurrenceChecklist`, `nextChecklistState`, `unknownItemIds`; `ONE_TIME` → `checked` из Yjs.
- [x] Тест «overlay не создаёт `yjs_updates` и не меняет документ» (`getStateVector`/`encodeStateAsUpdate` до и после).
- [x] Тест «неизвестный item id → отказ с `VALIDATION_FAILED` без мутации» и «`422` от сервера → `REJECTED`, проекция не тронута».
- [x] Фикстуры `yjsSchema` исполняются: пустой `CHECKLIST`-документ и дубликат id; порядок `items` проверен на фикстуре.
- [x] Гейты 0, границы без diff, evidence `_bmad-output/implementation-artifacts/evidence/E7-S4-*.txt`.

**Acceptance Criteria:**

- Given `PATCH_OCCURRENCE`, when он поставлен, then `payload_json` — канонический `{commandId,type,occurrenceId,baseVersion,base,changes}`, `entity_id = occurrenceId`, `baseVersion` = `occurrences.version` на момент постановки, `base`/`changes` — непустые `OccurrenceMutableFields`, повторная сериализация даёт те же байты, `UPDATE outbox` не трогает payload.
- Given отсутствие строки `occurrences`, then команда не ставится: `OCCURRENCE_NOT_PROJECTED`.
- Given `changes.checklistState`, then это полная карта: переключение одного пункта сохраняет остальные ключи.
- Given `CONFLICT` на `PATCH_OCCURRENCE`, then `PARKED` + `conflict_json` как есть, ветка occurrence не отдаёт команд, ветка заметки той же заметки продолжает отправляться; при конфликте команды расписания — наоборот; pull применяет `OCCURRENCE_UPSERT` и не снимает парковку.
- Given резолюция `PATCH_OCCURRENCE`, then новая команда с `baseVersion = conflict.currentVersion` и прежними `base`/`changes`, `PARKED → RESOLVED`, неотправленные строки той же ветки заменены, чужие не тронуты; `CREATE_NOTE` по-прежнему не разрешим; `entityId ≠ occurrenceId` — `CONFLICT_INVALID`.
- Given `CHECKLIST`+`RECURRING`, then `checked` берётся только из overlay, отсутствие ключа — `false`, `checked` из Yjs не читается и не пишется (ни `yjs_updates`, ни документа); при `ONE_TIME`/без расписания авторитетен `checked` в Yjs, overlay не показывается; порядок и набор пунктов — из документа.
- Given документ с `items`, then `{ id, text }` в порядке документа; элемент без строкового ULID `id` и дубликат — типизированный `Unsupported`, документ не изменён.
- Given неизвестный item id, then локальная проверка до постановки отвергает команду с `OCCURRENCE_UNKNOWN_ITEM` и `problem.code = VALIDATION_FAILED`, а серверный `422` даёт `REJECTED` без мутации проекции.
- Given полный прогон, then `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0; `git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json` пуст.

## Implementation Notes

- **Спека — ≈2 400 токенов при ориентире 900–1600** (≈9 600 символов, оценка `chars/3.2`). Оставлена полной: цель одна (команда ветки occurrence + авторитет overlay), но матрица и Code Map нужны исполнителю; риск context-rot назван, а не спрятан.
- **Что изменено.** `outbox/types.ts` (+`PATCH_OCCURRENCE`, `PatchOccurrenceCommand`, `OccurrenceMutableFields`, `PatchOccurrenceEnqueueInput`, `deriveEntityId` → `occurrenceId`); `outbox/enqueue.ts` (шестая форма `toSyncCommand`, fence occurrence по заметке-владельцу); новый `outbox/occurrencePayload.ts` (один разбор сохранённой строки для резолюции и намерения, `isOccurrenceMutableFields` — одна форма полей на очередь и движок); новый `sync/occurrences.ts` (`patchOccurrence`, `setOccurrenceStatus`, `toggleOccurrenceItem`, `readOccurrenceIntent`, `OCCURRENCE_*`, `OccurrenceError` с `problemCode`); `conflicts.ts` (ветка резолюции против `currentVersion`, fence occurrence по проекции в транзакции); новый `content/checklist/read.ts` (`{ id, text }`, `ChecklistReadError`); новый срез `entities/occurrence` (чистая модель overlay); публичные API — `sync/index.ts`, `outbox/index.ts`, `content/index.ts`, `entities/occurrence/index.ts`.
- **Новые файлы — названные отклонения от «Файлов/путей» стори:** `outbox/occurrencePayload.ts` (по образцу `schedulePayload.ts` из E7-S3: два потребителя одного разбора) и `content/checklist/read.ts` (там же, где живут чтения документа). Второго объявления ветки, второго разбора payload и второй формы `OccurrenceMutableFields` нет.
- **Отклонение: `OCCURRENCE_INVALID_CHANGES`.** Четвёртый код к трём названным в стори: `minProperties: 1`, enum `status` и «`additionalProperties: false`» требуют типизированного отказа формы, а коды очереди (`OUTBOX_*`) говорят о строке, а не о значении с экрана. Коды `OCCURRENCE_UNKNOWN_ITEM`/`OCCURRENCE_OVERLAY_FORBIDDEN`/`OCCURRENCE_INVALID_CHANGES` несут `problemCode: 'VALIDATION_FAILED'` (контракт отвечает `422` на первые два), `OCCURRENCE_NOT_PROJECTED` — `null`: серверного аналога у него нет.
- **Отклонение: `steiger.config.ts`.** Новый срез `entities/occurrence` до E7-S7 не имеет ни одной ссылки, поэтому `fsd/insignificant-slice` шумит; шум снят точечно на срез — ровно смягчение риска 8 из `epics.md` E7 и прецедент `entities/note`/`workspace`/`widgets/*`/`features/*`. Это правка конфига без отдельного AC, названная здесь явно: AC7 стори требует и срез, и `steiger` = 0.
- **Отклонение: `noteId?` в `PatchOccurrenceEnqueueInput`.** Область fence, не поле контракта: `PatchOccurrenceCommand` её не несёт (`additionalProperties: false`), а отозванный доступ обязан запрещать постановку (AD-32). Движок передаёт её из проекции, резолюция проверяет fence сама (читает `occurrences` в своей транзакции и зовёт `assertNoteFence`); поэтому поле необязательно, и «его нет» означает «заметку здесь взять негде», а не «проверка не нужна».
- **Отклонение: `ULID_PATTERN` переехал в `core/ulid.ts`** и импортируется `schedules.ts`: три новых места проверяют ULID (ключи overlay, `id` пункта, разбор payload), и четвёртая копия литерала разошлась бы с контрактом молча. Поведение `schedules.ts` не изменилось (тот же шаблон), его тесты зелёные.
- **Отклонение: `executedBy` у `DUPLICATE_CHECKLIST_ITEM_TRACE`.** `executedInThisStory: false` — факт про E3-S7 и остаётся `false`; рядом появляется поле с файлом, который трассу исполняет с E7-S4. История не переписывается.
- **Переписанные старые ожидания (с причиной):** `outbox.test.ts` «refuses a command type that this build does not send» — все шесть типов контракта поддержаны, поэтому отказ проверяется на типе вне контракта (`FUTURE_COMMAND`); `outbox.test.ts` «derives entityId for the five supported commands and refuses the rest» → «six», `PATCH_OCCURRENCE` → `occurrenceId`, отказ — на `FUTURE_COMMAND`.
- **Прирост тестов:** +4 файла и +63 теста (было 160 / 1893 на `8d2254e`, стало 164 / 1956): `occurrenceCommands.test.ts` — 26, `conflicts` — 29 (было 21), `outbox` — 78 (было 77), `content/checklist/read` — 11, `entities/occurrence` — 13, `test/contract` — 28 (было 24, включая новый `yjsSchemaFixtures` — 4).
- **Гейты (2026-11-15):** `tsc` 0, `oxlint` 0 («Found 0 warnings and 0 errors», 432 файла), `steiger` «No problems found», `vitest` 164 / 1956, `npm run ci` 0. Границы (`contracts`, спина, `transport.ts`, `src/protocol`, `package.json`) — без diff; `occ:v1:` в production-источниках — пусто; `conflicts.ts` без `default`. Evidence: `evidence/E7-S4-patch-occurrence-gates.txt`.

## Spec Change Log

Loopback не потребовался: ни `intent_gap`, ни `bad_spec` в саморевью не подтвердились, `review_loop_iteration` = 0. Изменений в нефрозен-секциях спеки после начала реализации нет; уточнения, которые появились по ходу, записаны в `## Implementation Notes` и `## Design Notes`, а не переписыванием intent.

## Review Triage Log

Автономный режим: субагенты-ревьюеры недоступны (глубина делегирования 0, `subagent`/`subagent_fork` запрещены в этой сессии). По разрешённой замене три слоя — content (blind hunter), edge-case (path tracer + deletion/claims check) и verification-gap — пройдены саморевью по их инструкциям; диф — `%TEMP%\e7s4-diff-final.patch` (`188 443` Б ≈ 184,0 КБ; порог blind hunter `N = min(floor(sqrt(184,0) + 1), 10) = 10`). HALT не выполнялся: находки разобраны здесь. Вердикты — из проверки кода, а не из формулировки находки. `patch`-находки исправлены в коде/тестах, проверка перезапущена (`tsc`, `oxlint`, `steiger`, `vitest`, `npm run ci` — 0).

| # | Слой | Находка | Вердикт | Решение |
| --- | --- | --- | --- | --- |
| 1 | blind-hunter | `assertOccurrenceNoteFence` экспортировался из `sync/index.ts`, хотя потребителей вне модуля нет — лишняя публичная поверхность (AD-50) | `low` | patch: экспорт убран, функция стала модульной; наружу fence отдаёт `sync/outbox` (`assertNoteFence`), которым пользуется резолюция |
| 2 | blind-hunter | `outbox/index.ts` реэкспортировал `parseOccurrenceCommand`/`isOccurrenceMutableFields`/константы и `assertNoteFence`, хотя потребители импортируют модуль напрямую (как `schedulePayload` в E7-S3) | `low` | patch: реэкспорты убраны; `conflicts.ts` импортирует `assertNoteFence` из `./outbox/enqueue`, `occurrences.ts` и `conflicts.ts` — `occurrencePayload` напрямую |
| 3 | blind-hunter | `unknownOverlayIds` в `occurrences.ts` дублирует `unknownItemIds` из `entities/occurrence` — два источника одного правила | `false` | `shared` не импортирует `entities` (AD-50), поэтому повторение структурно, а не случайно: предикат — три строки чистого кода, и причина названа в коде. Поднять его выше слоя значило бы завести третий срез ради одной функции |
| 4 | blind-hunter | `toggleOccurrenceItem` брал базу overlay из `REJECTED`-намерения: отвергнутая карта возвращалась в следующую команду, и сервер отвергал её снова | `medium` | patch: seed исключает `REJECTED` (AD-31: «не сохранено» — не намерение); тест «does not seed the next toggle with a rejected overlay» |
| 5 | blind-hunter | `readChecklistItems` зовёт `doc.getArray` без проверки класса корня: документ с `items` не-массивом упал бы `TypeError` | `false` | Проверено по `node_modules/yjs`: в формате обновления класс корня не передаётся, а `doc.getArray` на уже типизированном чужом корне **конвертирует** его (то есть guard после вызова сам мутировал бы документ), `instanceof` до вызова не различает декодированный `AbstractType` и `Y.Array` — та же оговорка, что в `schema.ts`. Документ с другим корнем отвергается guard'ом схемы раньше (AD-43); причина записана в модуле |
| 6 | blind-hunter | После skip→unskip `setOccurrenceStatus` ставит команду, у которой `changes == base` (no-op), вместо отмены неотправленного намерения | `false` | Итоговое состояние верно: прежнее неотправленное намерение заменяется, `base` равен подтверждённому, сервер видит no-op, а не чужое значение; путь отмены — новая поверхность, которой спека не называет. Тест «does not enqueue a command when the state already is the requested one» фиксирует границу «цель совпала с действующим значением» |
| 7 | blind-hunter | `OCCURRENCE_UNKNOWN_ITEM` используется и для «нет `itemIds`», хотя неизвестных id в этом случае нет — код врёт о причине | `low` | rejected: четвёртый код не вводится (спека называет три), сообщение называет настоящую причину, пользовательского вреда нет — команда просто не ставится |
| 8 | blind-hunter | `readChecklistItems` возвращает `text: ''` для пункта без текста: пустая строка выглядит как «пункт есть, текста нет» | `false` | Схему элемента определяет R6 (вне объёма); несущее поле — `id` (AC5), а отказ из-за отсутствующего текста скрыл бы существующий пункт, то есть сделал бы ровно то, что AC5 запрещает |
| 9 | blind-hunter | `PatchOccurrenceInput.itemIds` необязателен в типе, хотя для overlay обязателен; отказ приходит только в runtime | `false` | AC6 требует локальной проверки до постановки — она есть и типизирована; дискриминированный union усложнил бы вход, не изменив поведения (второй такой формы нет) |
| 10 | blind-hunter | `base.checklistState` не проверяется на известность id (проверяется только `changes`), поэтому `422` может прийти из-за `base` | `false` | `422` в этом случае обработан: команда становится `REJECTED`, проекция не меняется (AC6). Стухший ключ в `base` — состояние проекции, а не намерение; локальная проверка «того, что клиент видел» подменяла бы серверную истину |
| 11 | edge-case | `resolveWithCurrentVersion` для occurrence читает проекцию: если строки уже нет (`TOMBSTONE` одной даты), fence не проверяется и резолюция вставит команду против удалённой occurrence | `low` | rejected: исход — типизированный отказ сервера, локальные строки не меняются; «резолюция против удалённой occurrence» — новая ветка, которой спека не определяет, а окно закрыто тем, что purge удаляет и команду, и строку в одной транзакции |
| 12 | edge-case | Чтение seed и `coalesceCommand` — не одна транзакция: два одновременных переключения разных пунктов могут потерять первое | `low` | rejected: единственный писатель сериализован, потребителя до E7-S7 нет, вызывающий обязан дождаться промиса; исправление — новая транзакционная операция в репозитории (не «direct correction») |
| 13 | edge-case / deletion | `schedules.ts` потерял локальную константу `ULID_PATTERN` в пользу `core/ulid` — не ослабла ли проверка формы | `false` | Тот же литерал (`^[0-9A-HJKMNP-TV-Z]{26}$`), дубликат убран; `scheduleCommands.test.ts` и `outbox` зелёные, поведение не изменилось |
| 14 | verification-gap | Ветка `invalid('base.status')` (подтверждённый `status` вне enum) не покрыта тестом | `low` | patch: тест «refuses changes when the projected status is outside the contract enum» |
| 15 | verification-gap | Испорченный сохранённый `PATCH_OCCURRENCE` (нет `base`/`changes`) не покрыт ни в резолюции, ни в `readOccurrenceIntent` | `low` | patch: два теста — `CONFLICT_INVALID` при резолюции (строки не изменены) и `OUTBOX_INVALID_COMMAND` при чтении намерения |
| 16 | verification-gap | Исправление №4 (seed без `REJECTED`) не было покрыто тестом | `low` | patch: тест добавлен вместе с исправлением |
| 17 | verification-gap | Тест «нет `default`-ветки» — утверждение о тексте исходника, а не о поведении | `false` | AC3 требует именно этого, и TypeScript уже делает пропуск ветки ошибкой компиляции (`switch` без ветки не собирается); текстовый страж — дополнительная фиксация, прецедент — `changes.test.ts` |



## Design Notes

**Ветка occurrence — та же таблица, что у E7-S3.** `COMMAND_BRANCHES` уже объявляет `PATCH_OCCURRENCE: 'occurrence'`, поэтому `nextBatch`, «одна команда на ветку», каскад `REJECTED` и `replaceUnsentForEntityInTransaction` начинают работать для неё без правок: ветка — пара «объявленный вид + `entity_id`», а не совпадение id. Единственное, чего не хватало, — самого типа в `SUPPORTED_OUTBOX_TYPES` и `deriveEntityId`.

**`base` — из проекции, а не с экрана.** «Значения, которые клиент видел» — это подтверждённая строка `occurrences` (AD-24); экран не может подсудить свою версию, иначе `409` стал бы неотличим от «клиент соврал». `baseVersion` — та же строка (`occurrences.version`).

**Overlay-изменение требует полной карты.** `application/merge-patch+json` заменяет объект целиком; частичная карта стёрла бы остальные отметки. Поэтому `toggleOccurrenceItem` берёт за основу overlay прежнего неотправленного намерения (или проекции) и возвращает полную карту, а тест «переключение одного пункта сохраняет остальные ключи» — часть AC1.

**Порядок и набор пунктов — из документа.** `resolveOccurrenceChecklist` идёт по `items`, а не по ключам overlay: ключ без пункта строки не создаёт (пункт мог быть удалён в другом документе, а overlay серверный), пункт без ключа показывается как `false` — «новый элемент читается как false» без записи.

**`checked` в Yjs не читается для recurring.** Модель принимает `items` с необязательным `checked` (значение документа, которое подаёт вызывающий), но при `mode = 'overlay'` это поле игнорируется; при `mode = 'document'` overlay игнорируется. Ни `occurrences.ts`, ни `occurrenceChecklist.ts` не импортируют Yjs — проверяется сканом из «Проверки» стори.

**Неизвестный `noteType`/`scheduleKind`.** `resolveChecklistAuthority` возвращает `null` для значений вне контракта (AD-38: не маппим неизвестное на известное), а не «наверное, document».

## Verification

**Commands:**
- `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src` — код 0.
- `npx vitest run src/shared/lib/sync/__tests__/occurrenceCommands.test.ts`, `conflicts.test.ts`, `src/shared/lib/sync/outbox`, `src/shared/lib/content/checklist`, `src/entities/occurrence`, `src/test/contract` — код 0.
- `npx vitest run` и `npm run ci` — код 0.
- `Select-String -Path src\shared\lib\sync\*.ts -Pattern "commandBranch|PATCH_OCCURRENCE|occurrenceId"`.
- `Select-String -Path src\shared\lib\sync\conflicts.ts -Pattern "PATCH_OCCURRENCE|currentVersion|default"` — `default` не находится.
- `Select-String -Path src\shared\lib\sync\occurrences.ts,src\entities\occurrence\model\occurrenceChecklist.ts -Pattern "getMap|getArray|transact|applyUpdate"` — пусто.
- `Select-String -Path src\shared\lib\sync\outbox\repository.ts -Pattern "UPDATE outbox"` — только `state`/`attempts`/`conflict_json`.
- `git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json` — пусто.
- Evidence: `_bmad-output/implementation-artifacts/evidence/E7-S4-patch-occurrence-gates.txt`.
