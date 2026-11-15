---
title: 'E7-S2 — Pull потребляет расписания и occurrence одной транзакцией'
type: 'feature'
created: '2026-11-15'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: '4fc984a03049857ad1c32882f2d757416a59c1de'
context:
  - '{project-root}/_bmad-output/planning-artifacts/epic-7-schedules/epics.md'
  - '{project-root}/_bmad-output/implementation-artifacts/epic-7-context.md'
  - '{project-root}/_bmad-output/implementation-artifacts/epic-7-schedules/stories/E7-S2-pull-consumes-schedules-and-occurrences.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Сервер уже присылает `SCHEDULE_UPSERT`, `OCCURRENCE_UPSERT` и `TOMBSTONE` с `entityType`
`SCHEDULE`/`OCCURRENCE`, но E6-S4 сознательно выбрасывал их (`changes.ts`: `classified`), поэтому расписание,
заданное на другом устройстве, не появляется на этом никогда. После E7-S1 таблицы существуют, а `purge.ts`
по-прежнему утверждает, что локальных таблиц у этих видов нет, — то есть данные отозванного workspace
остаются на устройстве. Дополнительно `Note` несёт `schedule`, и если `NOTE_UPSERT` его не отражает, в базе
появляются два ответа на вопрос «какое расписание у заметки».

**Approach:** Те же `classifyPage` → `applyPageInTransaction`, что и в E6-S4: три вида получают свои классы,
применяются в порядке страницы в **той же** эксклюзивной транзакции, что `nextCursor`, `watermark` и
`authorization_generation`, с guard по `generation`/`version` (идемпотентность — монотонность версии, а не
таблица `change_id`). `NOTE_UPSERT` приводит строку `schedules` к `Note.schedule` в той же транзакции; братья
по записи (`SCHEDULE_UPSERT`) держат обратное соответствие, поэтому инвариант «`schedules` = `raw_json.schedule`
или оба отсутствуют» проверяем после каждой страницы. `purge.ts` получает скоуп `SCHEDULE`/`OCCURRENCE`,
счётчики и обновлённый комментарий.

## Boundaries & Constraints

**Always:** одна эксклюзивная транзакция на страницу (AD-25); изменения в порядке массива, `nextCursor` —
последней строкой той же транзакции; `note_id` берётся из `data.noteId`, `id` — из `data.id`; `localDate` и
`startDate` пишутся и читаются байт-в-байт (никакого `Date` в пути хранения, AD-40); `recurrence` и
`checklistState` не нормализуются; guard — `schedule.generation` и `occurrence.version` только растут; в
`classifyChange` нет `default`-ветки; неизвестный `kind`/enum/форма — `Unsupported`, страница не применяется,
курсор не двигается (AD-38); `schedules`/`occurrences` пишутся только подтверждением сервера (AD-24); порядок
шагов AD-32 не переупорядочивается; в событиях — только числа, виды и коды (AD-39); числа — из существующих
констант и контракта.

**Never:** второй путь применения страницы; таблица `change_id`; новые колонки, миграции и зависимости;
оптимистичная запись в `schedules`/`occurrences`; вычисление даты повторения или `occ:v1:` id; команды
расписаний и occurrence (S3/S4); окно `GET /notes/{noteId}/occurrences` (S6); любой UI; таблицы
`workspaces`/`members`; `MEMBERSHIP_UPSERT`/`WORKSPACE_*` перестают быть `classified`; правки `contracts/`,
спины, `transport.ts`, `src/protocol/`, `package.json`, `steiger.config.ts`; логирование контента.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| SCHEDULE_NEW | `SCHEDULE_UPSERT`, строки нет | строка `schedules` создана, `note_id` = `data.noteId`, `start_date`/`recurrence` дословно | — |
| SCHEDULE_NEWER | `data.generation` > локальной | строка обновлена по `id`; `raw_json.schedule` заметки приведён к ней | — |
| SCHEDULE_STALE | `data.generation` ≤ локальной | ни строки, ни `raw_json`, ни курсора сверх страницы; изменение `ignored` | — |
| SCHEDULE_ENTITY_MISMATCH | `entityId` ≠ `data.noteId` (или пустой `id`) | страница не применена, курсор не двинулся | `Unsupported` |
| OCCURRENCE_NEWER | `version` > локальной или строки нет | строка записана целиком, `checklistState` — как объект, `localDate` дословно | — |
| OCCURRENCE_STALE | `version` ≤ локальной | без записи, `ignored` | — |
| UNKNOWN_ENUM | `status`/`noteType`/`scheduleKind` вне контракта | страница не применена | `Unsupported` |
| CHECKLIST_FORBIDDEN | `checklistState` у `TEXT`/`ONE_TIME` | страница не применена, поле не «проигнорировано» | `Unsupported` |
| NOTE_SCHEDULE | `NOTE_UPSERT` с `schedule` (объект/null/нет поля), `version` вырос | `schedules` приведён к `Note.schedule` той же транзакцией, guard по `generation`; `title` не тронут | — |
| NOTE_STALE | `NOTE_UPSERT` с `version` ≤ локальной | строка и `schedules` не тронуты (старая доставка не удаляет расписание) | — |
| TOMBSTONE_SCHEDULE | `entityType = SCHEDULE`, `entityId` = scheduleId | удалены строка `schedules` и все `occurrences` этой пары; повтор — ноль изменений; незнакомое — без создания строк | — |
| TOMBSTONE_OCCURRENCE | `entityType = OCCURRENCE` | удалена одна строка по `entityId`, соседние occurrence не тронуты | — |
| TOMBSTONE_NOTE | `entityType = NOTE` | поведение E6-S4 не меняется (корзина, `purgeAfter`, идемпотентность) | — |
| APPLY_FAULT | падение на втором изменении или на записи курсора | ни строк, ни нового курсора/watermark/generation | откат всей транзакции |
| PAGE_DUPLICATE | тот же `changeId` в странице / та же страница повторно | один эффект; повтор страницы — ноль изменений и те же байты | — |
| PURGE_SCOPED | `invalidates: ['SCHEDULE','OCCURRENCE']` | `schedules` и `occurrences` workspace вычищены, `notes`/контент не тронуты, `counts.schedules`/`.occurrences` > 0 | — |
| PURGE_FAILSAFE | `invalidates` пуст/отсутствует/неизвестен | чистится весь workspace, включая обе новые таблицы | — |

</frozen-after-approval>

## Code Map

- `src/shared/lib/sync/changes.ts` — `ChangeClass` (6 классов), `classifyChange` (switch без `default`, `asText`), `classifyPage` (дедуп по `changeId`, поиск барьера и `unsupported`), `applyNoteUpsert`, `applyTombstoneChange`, `workspaceOf`, `applyPageInTransaction` (fence/`stopped`/счётчики, `writeSyncStateInTransaction` последней строкой). Сюда добавляются 4 класса и 4 функции применения; второго пути нет.
- `src/shared/lib/storage/repositories/schedulesRepository.ts` — `readScheduleByNote` (`ORDER BY generation DESC, id ASC LIMIT 1`), `ScheduleRow`, `toSchedule`, `parseRecurrence`. Писателей нет — добавляются `upsertSchedule`, `deleteScheduleByNote`, `deleteSchedulesByWorkspace`.
- `src/shared/lib/storage/repositories/occurrencesRepository.ts` — `listOccurrencesInRange`, `readOccurrence`, `toOccurrence`, `OccurrenceRecord`, `OCCURRENCE_COLUMNS`. Писателей нет — добавляются `upsertOccurrence`, `deleteOccurrence`, `deleteOccurrencesBySchedule`, `deleteOccurrencesByWorkspace`.
- `src/shared/lib/storage/repositories/notesRepository.ts` — `upsertProjectionNote` (version-guard, `title` не пишется), `applyTombstone`, `mergeTombstone`, `ProjectionWriteOutcome`, `TOMBSTONE_SQL`. Сюда — слияние поля `schedule` в `raw_json` без смены `version`/`updated_at`.
- `src/shared/lib/storage/index.ts` — публичный API среза (список экспортов перечисляется тестом `notesRepository.test.ts`).
- `src/shared/lib/sync/purge.ts` — `PURGE_STEPS`, `INVALIDATES_SCOPES`, `PurgeCounts` (4 числа), `resolveInvalidateScope`, `purgeWorkspaceRows`, `applyAccessRevokedInTransaction`, комментарий «у `MEMBERSHIP`/`SCHEDULE`/`OCCURRENCE` нет таблиц» (`:36–40`) и `:462–463`. Чистка `notes`/контента идёт пачками `PARAM_CHUNK`, `withExclusiveTransaction` — снаружи.
- `src/shared/lib/sync/pull.ts` — `PullPageEvent` (счётчики), `pullPages` (событие страницы), `createPullRunner`. Порядок и курсор не меняются.
- `src/shared/lib/sync/index.ts` — публичный API движка; новые функции и классы экспортируются здесь.
- `src/shared/api/client.ts:603–655` — `isConsumedChangeData`: `default: true` пропускает новые виды; комментарий `:607` называет `SCHEDULE_UPSERT` непотребляемым — строка станет ложью, правится только комментарий.
- `contracts/releases/1.1.0/openapi.yaml:1136–1210` (`Schedule`, `Recurrence`), `:1225–1260` (`Occurrence`), `:1419–1495` (`ChangeBase`, `ScheduleUpsertChange`, `OccurrenceUpsertChange`, `TombstoneChange`); `contracts/fixtures.yaml:74–94` (`sync`, `noteLifecycle`).
- Тесты: `sync/__tests__/changes.test.ts` (сейчас ждёт `classified` для трёх видов — ожидания переписываются), `pull.test.ts`, `purge.test.ts`, `accessBarrier.test.ts` (`counts` без новых полей), `pullSupport.ts` (`scheduleUpsertChange`/`occurrenceUpsertChange` — фикстуры-заготовки), `repositories/__tests__/{schedules,occurrences}Repository.test.ts`, `test/contract/pullFixtures.test.ts`.
- Не менять: `contracts/`, спина, `transport.ts`, `src/protocol/`, `package.json`, `steiger.config.ts`; `pages`/`widgets` не импортируют `shared/lib`; движок не импортирует `shared/lib/session`.

## Tasks & Acceptance

**Execution:**

- [x] `src/shared/lib/storage/repositories/schedulesRepository.ts` — `upsertSchedule(tx, schedule)` (guard по `generation`, `INSERT … ON CONFLICT(id) DO UPDATE`, снос строк того же `note_id` с другим `id`), `deleteScheduleByNote(tx, noteId)`, `deleteSchedulesByWorkspace(tx, noteIds)` — проекция получает подтверждённого писателя, purge — объём.
- [x] `src/shared/lib/storage/repositories/occurrencesRepository.ts` — `upsertOccurrence(tx, occurrence)` (guard по `version`, `checklistState` — JSON или `NULL`), `deleteOccurrence(tx, id)`, `deleteOccurrencesBySchedule(tx, scheduleId)`, `deleteOccurrencesByWorkspace(tx, noteIds)` — то же для occurrence.
- [x] `src/shared/lib/storage/repositories/notesRepository.ts` — `writeNoteScheduleFieldInTransaction(tx, noteId, schedule)` — сливает поле в `raw_json`, сохраняя неизвестные поля; `version`/`updated_at`/`title` не трогает.
- [x] `src/shared/lib/storage/index.ts` — экспорт новых функций и типов; список публичного API обновлён с причиной.
- [x] `src/shared/lib/sync/changes.ts` — классы `schedule-upsert`, `occurrence-upsert`, `schedule-tombstone`, `occurrence-tombstone`; валидация формы (типы полей, `entityId`, известные enum, `checklistState` только для `CHECKLIST`+`RECURRING`); `applyScheduleUpsert`/`applyOccurrenceUpsert`/`applyScheduleTombstone`/`applyOccurrenceTombstone`; `applyNoteUpsert` приводит `schedules` и `raw_json.schedule` к одному ответу; резолв workspace для fence; switch без `default`.
- [x] `src/shared/lib/sync/purge.ts` — объёмы по `invalidates` (`SCHEDULE`/`OCCURRENCE`), `PurgeCounts.schedules`/`.occurrences`, чистка в шаге `purge-projection`, переписанный комментарий; `trace` не переупорядочен.
- [x] `src/shared/lib/sync/pull.ts` — `purgedSchedules`/`purgedOccurrences` в `PullPageEvent`; порядок шагов и запись курсора не меняются.
- [x] `src/shared/lib/sync/index.ts` — публичный API новых функций и классов.
- [x] `src/shared/api/client.ts` — только комментарий `isConsumedChangeData`: `SCHEDULE_UPSERT` больше не «непотребляемый вид» (названное отклонение, одна строка).
- [x] `src/shared/lib/sync/__tests__/{changes,pull,purge,accessBarrier}.test.ts`, `pullSupport.ts` — потребление, guard, дубли, `Unsupported`, инъекция ошибки, скоуп purge, счётчики; фикстуры-заготовки переписаны под контрактные формы.
- [x] `src/shared/lib/storage/repositories/__tests__/{schedules,occurrences}Repository.test.ts` — новые функции: guard, идемпотентность, `localDate` байт-в-байт, удаления.
- [x] `src/test/contract/pullFixtures.test.ts` — трасса «delete then restore» на расписании: `TOMBSTONE` → новый `SCHEDULE_UPSERT` с бо́льшим `generation`.

**Acceptance Criteria:**

- Given `SCHEDULE_UPSERT`, when страница применяется, then строка создана/обновлена только при росте `generation`, `note_id` из `data.noteId`, `recurrence` и `startDate` дословно; расхождение `entityId` — `Unsupported` без движения курсора.
- Given `OCCURRENCE_UPSERT`, then строка пишется целиком при росте `version`; `localDate` не парсится; неизвестный enum или `checklistState` не по режиму — `Unsupported`.
- Given `TOMBSTONE` `SCHEDULE`/`OCCURRENCE`, then удаление строки (и всех occurrence расписания) идемпотентно, строка для незнакомой локально сущности не создаётся, `NOTE` ведёт себя как прежде.
- Given `NOTE_UPSERT` с `schedule` или `schedule: null`, then `schedules` приведён к нему той же транзакцией; после любой страницы для каждой заметки `schedules` равен `raw_json.schedule` либо обе стороны отсутствуют.
- Given страница с новыми видами, when применение падает, then ни строк `schedules`/`occurrences`/`notes`, ни курсора/watermark/generation; повторная доставка страницы даёт ноль изменений.
- Given неизвестный `kind` или неизвестное значение enum, then `Unsupported`, страница не применена, курсор не двинулся, `default`-ветки нет.
- Given `ACCESS_REVOKED` с `invalidates: ['SCHEDULE','OCCURRENCE']`, then обе таблицы отозванного workspace пусты, `PurgeCounts` несёт два новых числа, `scope` = `'workspace'`; пустой/неизвестный `invalidates` чистит и их; порядок шагов — `PURGE_STEPS`.
- Given полный прогон, then `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0; `git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json` пуст.

## Implementation Notes

- **Один ответ на «какое расписание у заметки».** Писателей два — `NOTE_UPSERT.schedule` и
  `SCHEDULE_UPSERT`, — поэтому оба идут через `synchronizeScheduleProjection`: она применяет
  guard по `generation`, пишет строку `schedules` и приводит `raw_json.schedule` к
  **эффективному** значению (в том числе когда входящее правило проиграло guard'у). Без
  обратной записи `SCHEDULE_UPSERT` оставлял бы `raw_json` устаревшим, а это и есть «два
  ответа», которое запрещает AC4. `version`/`updated_at`/`title` при слиянии не меняются:
  меняется только поле, о котором пришло подтверждение.
- **`schedule` отсутствует = `schedule: null`.** Контракт объявляет поле необязательным
  (`schedule?: Schedule | null`), и AC4 требует «либо равен, либо оба отсутствуют»; второго
  чтения, при котором «ключа нет» значило бы «не трогать строку», инвариант не допускает.
  Удаление расписания делается только когда строка заметки реально записана (version вырос):
  старая доставка `NOTE_UPSERT` не имеет права снести более новое расписание (проверено
  тестом).
- **`entityId` сверяется с `data`.** `SCHEDULE_UPSERT`: `entityId` = `data.noteId` (расписание
  адресуется заметкой, AD-21; та же конвенция у серверных команд — `entity_id = noteId`,
  E7-S3). `OCCURRENCE_UPSERT`: `entityId` = `data.id` (у occurrence свой агрегат, AD-49).
  Расхождение — `Unsupported`, страница не применяется: «поверить одной из двух сторон»
  значило бы записать строку не той сущности.
- **Форма проверяется в `classifyChange`, до транзакции.** Неизвестный `status`/`noteType`/
  `scheduleKind`, `checklistState` не по режиму, пустые `id`/даты/`timezone`, `entityType` вне
  контракта — `Unsupported`, страница не применена ни одним изменением, курсор не двинулся
  (AD-38). Значения enum не маппятся; `localDate`/`startDate` не разбираются, только
  проверяются на непустоту.
- **`checklistState` — карта `ULID → boolean` или `NULL`.** Значения проверяются на `boolean`
  (строка `{"id":"true"}` читалась бы как `false`), поле разрешено только для
  `CHECKLIST`+`RECURRING`, отсутствие — `NULL` («поля нет»), а не `{}`.
- **Purge: объём — три флага, а не булев `scope`.** `resolveInvalidateVolume` превращает
  `invalidates` в `{notes, schedules, occurrences}`: `WORKSPACE`/`NOTE`/пусто/неизвестное — всё,
  `SCHEDULE` — расписания и их даты, `OCCURRENCE` — только даты, `MEMBERSHIP` — ничего.
  `scope` остался `'workspace' | 'none'`, но означает «чистились ли данные workspace»: иначе
  `['SCHEDULE','OCCURRENCE']` отчитывался бы как «ничего не вычищено». Шаг трассы тот же —
  `purge-projection`; `purge-content` появляется только когда чистятся заметки/контент.
- **Fence для новых видов.** `SCHEDULE_UPSERT`/`OCCURRENCE_UPSERT` не несут `workspaceId`:
  workspace выводится из `notes` по `noteId` внутри транзакции. Если заметку вычистил барьер
  **этой же** страницы, изменение относится к отозванному доступу по набору `purgedNoteIds`.
  Заметки, которой не было и до страницы, в наборе нет — ограничение названо в коде и в
  «Открытых вопросах».
- **Дедупликация `changeId` — только в пределах страницы**, идемпотентность — монотонность
  `generation`/`version`, таблицы `change_id` нет и не появилось.
- **`default:` нет ни в одном `sync/*.ts`** (тест + `Select-String`). В клиенте остался
  `default: true` валидатора формы страницы — он пропускает новые виды **до** движка, который
  отвечает `Unsupported` на неизвестный вид.
- **Изменён комментарий `src/shared/api/client.ts` (одна строка, без поведения):** он называл
  `SCHEDULE_UPSERT` «непотребляемым видом», что после этой стори — ложь. Это единственная
  правка вне `shared/lib/sync`/`shared/lib/storage`; названа отклонением.
- **`resolveInvalidateScope` заменён на `resolveInvalidateVolume`.** Функция экспортировалась из
  `purge.ts`, но не входила в публичный API среза (`sync/index.ts` её не реэкспортировал) и
  потребителей не имела; новая функция и `PurgeVolume` выходят через `index.ts` (S6/S8).
- **`schedulesRepository`/`occurrencesRepository` перестали быть «только чтением»** — шапки
  файлов переписаны: писатель у них теперь есть (подтверждение сервера), оптимистичной записи
  по-прежнему нет (AD-24).
- **Числа:** `PARAM_CHUNK = 400` — внутренний предел параметров SQLite, уже существовавший в
  `sync/purge.ts`; `storage` не импортирует `sync` (AD-50), поэтому константа повторена в двух
  репозиториях. Ни один контрактный лимит не переопределён.
- **Прирост:** +53 теста (159 файлов / 1833 против 159 / 1780 на baseline), новых файлов тестов
  нет. Измерений в этой стори нет: раздел `measurements.md` § `[E7]` — AC E7-S8.
- **Спека — ≈3000 токенов при ориентире 900–1600.** В автономном режиме оставлена полной: цель
  одна, а матрица и Code Map нужны исполнителю; риск context-rot назван.

## Spec Change Log

## Review Triage Log

Автономный режим: субагенты-ревьюеры недоступны (глубина делегирования исчерпана, `subagent`/
`subagent_fork` запрещены в этой сессии). По разрешённой замене три слоя — content (blind
hunter), edge-case (path tracer) и verification-gap — пройдены саморевью по их инструкциям
(`_bmad/render/.../review-prompts/*`), диф — `e7s2-*.patch` (≈330 КБ; порог blind hunter
`N = min(floor(sqrt(330) + 1), 10) = 10` находок). HALT не выполнялся: находки разобраны здесь.
Вердикты — из проверки кода, а не из формулировки находки. Loopback не потребовался: ни
`intent_gap`, ни `bad_spec` не подтвердились; `review_loop_iteration` = 0.

| # | Слой | Находка | Вердикт | Решение |
| --- | --- | --- | --- | --- |
| 1 | blind-hunter | Блок применения повторял шесть одинаковых веток со счётчиками — пять мест, где `applied`/`ignored` могли разойтись | `medium` | patch: один `applyEntry` + один путь счётчиков; `switch` без `default`, необработанный вид — отказ, а не пропуск |
| 2 | edge-case | Смена `id` расписания оставляла occurrence прежнего `id` — даты без расписания, чего не бывает | `medium` | patch: `synchronizeScheduleProjection` удаляет даты заменённого `id`; тест «drops the dates of the replaced schedule» |
| 3 | verification-gap | AC5 требует откат при падении **на записи курсора**, а с новыми видами это доказывалось только для заметок | `medium` | patch: тест с `failOn: INSERT INTO sync_state` на странице `SCHEDULE_UPSERT` + `OCCURRENCE_UPSERT` |
| 4 | verification-gap | Неизвестный `entityType` теперь `Unsupported`, но теста на это не было | `low` | patch: тест «refuses an entityType outside the contract» |
| 5 | verification-gap | `NOTE_UPSERT` с вложенным расписанием чужой заметки (`schedule.noteId !== data.id`) не был покрыт | `low` | patch: тест «refuses a Note whose embedded schedule names another note» |
| 6 | verification-gap | Форма вне контракта (пустые `timezone`/`startDate`) не была покрыта | `low` | patch: тест «refuses a schedule whose form is outside the contract» |
| 7 | verification-gap | Деление удаления на пачки (>400 id) у двух новых функций не проверялось — граница параметров SQLite | `low` | patch: два теста с 401 id (расписания и occurrence) |
| 8 | verification-gap | Новые счётчики события не проверялись на утечку контента (AD-39) | `low` | patch: сериализованное событие не содержит `checklistState` и `occ:v1:` |
| 9 | verification-gap | Комбинация объёмов (`['MEMBERSHIP','SCHEDULE']`) не проверялась — резолвер мог взять «последний вид» | `low` | patch: тест «combines volumes instead of taking the last one named» |
| 10 | edge-case | `SCHEDULE_UPSERT`/`OCCURRENCE_UPSERT` для заметки, вычищенной **прошлой** страницей/прогоном, нельзя отнести к workspace: изменение его не несёт, строки `notes` уже нет | `low` | отклонено как ограничение контракта: фикс требует `workspace_id` в изменении или в таблице, что запрещено AC. Названо в коде и в «Открытых вопросах» |
| 11 | edge-case | Строки расписания/occurrence с `note_id`, которого нет в `notes` (расписание пришло раньше заметки), барьер не относит ни к одному workspace — после отзыва они остаются | `low` | defer: `workspace_id` у таблиц нет и не появится (AC), а эвристика «удалить всех сирот» рискует данными живой доставки. Записано в `deferred-work.md` и в «Открытые вопросы» |
| 12 | blind-hunter | `resolveInvalidateScope` заменён публичной функцией `resolveInvalidateVolume` — «изменение публичного API» | `false` | Старая функция не входила в публичный API среза (`sync/index.ts` её не экспортировал) и потребителей не имела (`grep` по `src`); новая экспортируется осознанно (S6/S8), `tsc` и полный прогон зелёные |
| 13 | claim | `scope` стал `'workspace'` для `['SCHEDULE']`, хотя doc-комментарий говорил «чистились заметки и контент» | `low` | patch: семантика расширена и названа в типе («чистились ли данные workspace»), `counts` говорят, что именно; потребителей, ветвящихся по `scope`, нет |
| 14 | claim | `writeNoteScheduleFieldInTransaction` меняет `notes.raw_json` без роста `version`/`updated_at` — «проекция изменена вне подтверждённого ответа» | `false` | Запись вызвана подтверждённым изменением и меняет только поле `schedule`; неизвестные поля и `purgeAfter` сохраняются, единственный потребитель `raw_json` (`readPurgeAfter`) не затронут. Рост `version` синтезировал бы серверное число (AD-38) |
| 15 | claim | Сверка `entityId === data.noteId` у `SCHEDULE_UPSERT` отвергнет сервер, если он называет `scheduleId` | `false` | Так требует AC1; та же конвенция у команд расписания (`entity_id = noteId`, E7-S3). Риск назван в «Открытых вопросах», ослаблять AC самовольно нельзя |
| 16 | claim | Отсутствующее поле `schedule` трактуется как `null` и удаляет расписание | `low` | Это единственное прочтение, при котором инвариант AC4 («либо равен, либо оба отсутствуют») выполним; риск (сервер опускает поле у заметки с расписанием) назван в «Открытых вопросах», а не замаскирован |
| 17 | claim | `PARAM_CHUNK = 400` продублирован в двух репозиториях — «второй литерал» | `false` | Это внутренний предел параметров SQLite (не контрактное число), уже существовавший в `sync/purge.ts`; `storage` не импортирует `sync` (AD-50), а общий модуль ради одной константы был бы новой точкой связи |

Сводка: `high` — нет; `medium` — 3 (все закрыты патчами); `low` — 10 (7 закрыты патчами,
3 названы ограничениями и вынесены в «Открытые вопросы»/`deferred-work.md`); `false` — 4
(проверены и отклонены с доказательством). «Открытые вопросы» ниже — одноимённый раздел
отчёта стори (`## Отчёт по сборке`), чтобы ограничения жили рядом с доказательствами.

## Design Notes

**Почему `entityId` сверяется, а `note_id` берётся из `data`.** У расписания нет своей версии и своего агрегата
(AD-21): серверная команда расписания адресует заметку (`entity_id = noteId`, E7-S3), поэтому у
`SCHEDULE_UPSERT` `entityId` — заметка, а у `OCCURRENCE_UPSERT` — сама occurrence (`data.id`, AD-49). Расхождение
означает, что две стороны ответа называют разные сущности; «поверить одной» значило бы записать строку не туда.
Сверка делается в `classifyChange` (чистая функция), поэтому страница отсекается **до** транзакции.

**Один ответ на вопрос «какое расписание у заметки».** Писателей два: `NOTE_UPSERT` (несёт `Note.schedule`) и
`SCHEDULE_UPSERT`. Оба зовут одну функцию приведения, которая читает локальную строку, применяет guard по
`generation` и пишет `raw_json.schedule` тем же значением, что легло в `schedules` — включая случай, когда
входящее правило проиграло guard'у и в проекции остаётся более новое. Без обратной записи `SCHEDULE_UPSERT`
сделал бы `raw_json` устаревшим, а «два ответа» — ровно то, что AC запрещает. `version`/`updated_at`/`title`
при этом не меняются: меняется только то поле, о котором пришло подтверждение.

**Отсутствие `schedule` = «расписания нет».** Контракт объявляет поле необязательным (`schedule?: Schedule|null`);
`null` и отсутствие ключа читаются одинаково — иначе инвариант «либо равен, либо оба отсутствуют» был бы
непроверяем. Удаляется расписание только когда строка заметки действительно записана (version вырос): старая
доставка `NOTE_UPSERT` не имеет права снести более новое расписание.

**Объём purge — данные, а не «что у нас есть».** `invalidates` переводится в три независимых объёма
(`notes`/контент, `schedules`, `occurrences`): `WORKSPACE`/`NOTE`/пусто/неизвестное — всё, `SCHEDULE` —
расписания и их occurrence (расписание без дат — половина состояния), `OCCURRENCE` — только occurrence,
`MEMBERSHIP` — ничего. `scope` остаётся `'workspace' | 'none'`, но означает «чистились ли данные workspace», а
не «чистились ли заметки»: иначе `['SCHEDULE','OCCURRENCE']` отчитывался бы как «ничего не вычищено».

## Verification

**Commands:**
- `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src` — код 0.
- `npx vitest run src/shared/lib/sync/__tests__/changes.test.ts`, `pull.test.ts`, `purge.test.ts`, `npx vitest run src/shared/lib/storage`, `npx vitest run src/test/contract` — код 0.
- `npx vitest run` и `npm run ci` — код 0.
- `Select-String -Path src\shared\lib\sync\*.ts -Pattern 'default:'` — пусто.
- `Select-String -Path src\shared\lib\sync\changes.ts -Pattern "SCHEDULE_UPSERT|OCCURRENCE_UPSERT|classified|generation|schedule"` — новые виды больше не `classified`.
- `Select-String -Path src\shared\lib\sync\purge.ts -Pattern "schedules|occurrences|INVALIDATES_SCOPES|PurgeCounts"` — новые таблицы и числа.
- `git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json` — пусто.
- Evidence: `_bmad-output/implementation-artifacts/evidence/E7-S2-consumption-gates.txt`.

**Фактические результаты (2026-11-15, Windows, Node v22.23.4, npx vitest 5.1.0, настоящая SQLite):**

| Команда | Код | Вывод |
| --- | --- | --- |
| `npx tsc --noEmit` | 0 | без вывода |
| `npx oxlint` | 0 | `Found 0 warnings and 0 errors`, 419 файлов, 97 правил |
| `npx steiger ./src` | 0 | `No problems found!` |
| `npx vitest run src/shared/lib/sync/__tests__/changes.test.ts` | 0 | 1 файл / 50 тестов |
| `npx vitest run src/shared/lib/sync/__tests__/pull.test.ts` | 0 | 1 файл / 28 тестов |
| `npx vitest run src/shared/lib/sync/__tests__/purge.test.ts` | 0 | 1 файл / 14 тестов |
| `npx vitest run src/shared/lib/storage` | 0 | 8 файлов / 122 теста |
| `npx vitest run src/test/contract` | 0 | 4 файла / 24 теста |
| `npx vitest run` | 0 | `Test Files 159 passed (159)`, `Tests 1833 passed (1833)` |
| `npm run ci` | 0 | typecheck + lint + steiger + test; 159 / 1833 |

Прирост против baseline: **+53 теста**, новых файлов тестов нет. Границы
`git status --porcelain`/`git diff --stat` по `contracts`, спине, `transport.ts`,
`src/protocol`, `package.json` — пусто.
