---
title: 'E7-S6 — Календарь occurrence и «сегодня» в таймзоне серии: даты с сервера, окно как транспорт'
type: 'feature'
created: '2026-11-15'
status: 'done'
baseline_commit: '9f9b1994ac22d40c6bd8493cbc9c6f2b644d2b42'
route: 'dispatch'
review_loop_iteration: 0
context:
  - '_bmad-output/planning-artifacts/epic-7-schedules/epics.md'
  - '_bmad-output/implementation-artifacts/epic-7-context.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** occurrence уже приходят change feed'ом и лежат в `occurrences` (E7-S1/S2), но пользователь их не
видит: экран расписания (E7-S5) показывает только подтверждённое правило. Чтобы показать даты за диапазон,
клиенту нужен второй вход — окно `GET /notes/{noteId}/occurrences?from&to`, — и он обязан наполнять **ту же**
проекцию той же транзакционной функцией, что страница pull, иначе у occurrence появится второй путь записи со
своим guard'ом (AR8). Отдельно: «сегодня» для подсветки считается в IANA-таймзоне **серии**; при рантайме без
`timeZone` подсветки нет — но ни одна дата не пересчитывается в таймзону устройства (AD-40).

**Approach:** срез `entities/occurrence` получает чтение диапазона из SQLite, окно (`GET` → валидация формы →
одна эксклюзивная транзакция → перечитывание БД), «сегодня» одним `Intl.DateTimeFormat` с кэшем по зоне и
модель списка; `shared/api` — путь, метод и валидатор `{ items }`; `shared/lib/sync` — публичная
`applyOccurrenceUpsertsInTransaction` рядом с существующей страничной записью; страница `pages/note-schedule`
получает режим `calendar` с разметкой и `testID`. Ни одного вычисленного дня серии, ни одной даты в `Date`.

## Boundaries & Constraints

**Always:** `localDate` и `startDate` — строки `YYYY-MM-DD` из проекции, показываются как есть; диапазон
календаря — только транспортный параметр `from`/`to`, сравнение строковое (`BETWEEN` включительно, `from > to`
→ пусто, а не ошибка); порядок `local_date ASC, id ASC`; occurrence пишутся только подтверждением сервера и
только через `upsertOccurrence` + `readOccurrenceData` (тот же guard по `version`, тот же `Unsupported` на
неизвестный enum, `noteId` из `data.noteId`); экран читает SQLite после записи, ответ окна не кешируется
(AD-24, AD-51); «сегодня» — ровно один
`Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })` +
`formatToParts` по мгновенному времени, кэш — по зоне, `null` при отсутствии поддержки `timeZone`; epoch
проверяется до применения ответа, fence — до записи строк; решения экрана — чистые функции; логи (если есть) —
только `noteId`, `from`/`to`, счётчики и коды.

**Never:** вычислять дату повторения, «следующие N дат», границы месяца/недели или `occ:v1:` id; парсить
`localDate`/`startDate` в `Date`, `Date.parse`, `new Date(`, `toISOString`, `getDate`/`getMonth`/`getFullYear`;
пересчитывать дату в таймзону устройства (`getTimezoneOffset`, `toLocaleDateString` без `timeZone`); писать
occurrence мимо общей функции (свой SQL, свой guard, свой массив `changeId`); кешировать ответ окна; занимать
второй `push`/`pull` или менять порядок AD-30; добавлять зависимости (календарь, datepicker, `rrule`,
`date-fns`, `NetInfo`); править `contracts/`, `ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts`,
`src/protocol/`, `package.json`, миграции; ослаблять `local/pages-no-shared-lib`; делать `PATCH`/пропуск/
checklist-действия (E7-S7) и замер (E7-S8).

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Диапазон | `from=2026-10-01`, `to=2026-10-31` | строки `BETWEEN` включительно, порядок `local_date, id`, только свой `note_id` | — |
| Обратный диапазон | `from=2026-11-01`, `to=2026-10-01` | пустой список | не ошибка |
| Границы включительно | строка ровно `from` и ровно `to` | обе в результате | — |
| Другая заметка | строка чужого `note_id` | в результат не попадает | — |
| Окно обновлено | сеть есть, `200 {items}` | один GET с `from`+`to`, запись одной транзакцией, экран перечитывает БД | `applied`/`ignored` счётчики |
| Повторное открытие | строки уже в БД | чтение из SQLite, запроса нет | — |
| `404 NOT_FOUND` | окно | строки не стираются, состояние «даты недоступны» | `not-found` |
| Сеть/`429`/`503` | окно | повтор с jitter/`Retry-After` (политика `send`), затем состояние офлайна; строки видны | `offline` |
| `401` | окно | один single-flight refresh и одна переигровка | отказ после переигровки → `forbidden` |
| `signOut()` во время запроса | epoch сменился | ответ не применяется и не разбирается, состояние не меняется | `discarded` |
| Отозванный workspace | fence стоит на workspace заметки | ни одна строка не пишется, `fenced` > 0 | не ошибка |
| Неизвестный enum | `noteType/status` вне контракта | запись не выполняется, ответ не применяется | `unsupported` |
| Два `Intl`-рантайма | `Europe/Warsaw` и `Pacific/Kiritimati`, одно мгновение | разные «сегодня», обе даты occurrence не изменены | — |
| Нет `timeZone` | `Intl` бросает и на `UTC` | `seriesToday → null`, `todayAvailable: false`, подсветки нет | деградация |
| Зона серии неизвестна | `UTC` разрешается, зона — нет | тот же `null` | деградация |
| Пустой диапазон | строк нет | `calendar-empty` («в этом диапазоне дат нет») | не ошибка |
| Нет расписания | `schedules` пусто | `calendar-no-schedule` + «Назначить» (E7-S5) | — |

</frozen-after-approval>

## Code Map

- `src/shared/api/endpoints.ts` — `noteContentPath` (`:17`), `authPaths` (`:40`), `projectionPaths` (`:56`),
  `syncPaths` (`:77`), `pageQuery` (`:97`). Новый `occurrencePaths.list(noteId, { from, to })`: путь
  `/notes/{id}/occurrences`, оба параметра обязательны (контракт `openapi.yaml:671–700`), кодируются
  `encodeURIComponent`.
- `src/shared/api/types.ts` — `Occurrence` (`:216`), `Schedule` (`:186`), `PullSyncChangesInput` (`:160`).
  Новый `OccurrenceListPage { items }`; полей не копируем.
- `src/shared/api/client.ts` — `send` (`:1057`, политика: GET-ретрай по сети/`429`/`503`, один refresh на
  `401`), `parseSyncPullPage` (`:681`, образец строгого разбора формы), `ApiError.invalidResponse`
  (`errors.ts:169`), `pullSyncChanges` (`:1276`). `getEpoch` в `ApiClientOptions` (`:144`) — окно epoch
  проверяет само (как `pull.ts:271–272`), клиент остаётся «транспорт без политики применения».
- `src/shared/api/errors.ts` — `ApiError.kind` (`:72`): `problem`/`network`/`invalid-response`/`aborted`,
  `status`/`code`/`retryAfterMs`; по ним окно различает офлайн, 404 и невалидный ответ.
- `src/shared/lib/storage/repositories/occurrencesRepository.ts` — `listOccurrencesInRange` (`:166`) с
  `BETWEEN` и `ORDER BY local_date ASC, id ASC` (`:95–100`), `OccurrenceRecord` (`:49`), guard `version` в
  `upsertOccurrence` (`:248`). **Готово в E7-S1, не меняется.**
- `src/shared/lib/storage/index.ts` — экспортирует `listOccurrencesInRange`, `upsertOccurrence`,
  `readScheduleByNote`, `openAppDatabase`, типы `SqlDriver`/`OccurrenceRecord` (`:26–61`).
- `src/shared/lib/sync/changes.ts` — `readOccurrenceData` (`:414`, единственный разбор формы `Occurrence`),
  `applyOccurrenceUpsert` (`:822`), `applyPageInTransaction` (`:946`), `readNoteWorkspaceId` (`:901`),
  `isWorkspaceFenced` (`:1025`) — образец fence-гейта страницы. Здесь появляется
  `applyOccurrenceUpsertsInTransaction(driver, { noteId, occurrences })` и общий шаг записи для страницы и
  окна.
- `src/shared/lib/sync/index.ts` — публичный API движка (`:172–189`); новая функция и её типы экспортируются
  здесь.
- `src/shared/lib/content/access/fence.ts` — `isWorkspaceFenced` (`:190`), уже доступен движку
  (`changes.ts:54`).
- `src/shared/lib/session/api.ts` — `createSessionApi` (`:73`) строит клиент с `getAccessToken`,
  `onUnauthorized`, `getEpoch`; образец сборки клиента для сущности. `entities/session` отдаёт наружу
  `sessionAuth` (`index.ts:15`) — страница передаёт его аргументом.
- `src/entities/session/model/types.ts` — `SessionAuth { getAccessToken, refreshAccess, getEpoch,
  ensurePrincipal }`.
- `src/entities/note/model/noteRowFormat.ts:54–76` — образец `Intl` в `try/catch` с кэшем форматтера (кэш по
  ключу формата); переиспользуется **идея**, не код.
- `src/entities/note/model/useNoteContent.ts:103–158` — образец хука сущности: `createApiClient` с
  `SessionAuth`, контроллер + `useSyncExternalStore`, `openDatabase` инъектируется.
- `src/entities/schedule/model/useNoteSchedule.ts` — образец контроллера сущности (`:98–177`) и сборки с
  настоящими портами (`:185–208`); `scheduleState.ts:278–299` — образец чтения SQLite без сети.
- `src/entities/schedule/model/recurrenceForm.ts` — `checkTimezone` + `intlTimezoneProbe`: прецедент
  инъектируемой `Intl`-пробы и различения «зона неверна» / «рантайм не умеет».
- `src/entities/occurrence/model/occurrenceChecklist.ts` + `index.ts` — существующий срез (E7-S4): модель
  авторитета overlay; его публичный API сохраняется.
- `src/entities/schedule/index.ts`, `ui/ScheduleSummary.tsx` — образец публичного API сущности и её UI на
  `@/shared/ui`.
- `src/pages/note-schedule/model/scheduleScreenState.ts` — `SCHEDULE_SCREEN_TEST_IDS` (`:35`),
  `SCHEDULE_SCREEN_REQUIRED_TEST_IDS` (`:66`, ровно 14 и **не меняется**), `scheduleScreenState` (`:236`),
  `HIDDEN` (`:207`). Сюда — режим `calendar`, отдельный словарь календарных `testID` и чистая
  `calendarScreenState`.
- `src/pages/note-schedule/ui/NoteSchedulePage.tsx` — композиция срезов; место календарной секции и полей
  диапазона. `src/pages/note-schedule/index.ts` — публичный API страницы.
- `src/shared/ui` — `Box` (варианты `gap/padding/radius/border/background/className/testID`), `Text`
  (`variant`/`tone`/`testID`), `Button`, `Input` (`value/onChangeText/testID/invalid/keyboardType`), `Screen`.
  Новых примитивов не нужно; `StyleSheet`/hex вне `shared/ui` запрещены.
- `src/shared/api/__tests__/fakeTransport.ts` — `FakeTransport` со сценарием; `src/test/database.ts` —
  `openTestDatabase()` (настоящая SQLite с миграциями); `src/test/__tests__/scheduleBoundary.test.ts` — образец
  статического стража разметки и слоёв.
- `steiger.config.ts` — пять точечных `fsd/insignificant-slice: off` (включая `src/entities/occurrence/**`),
  `local/pages-no-shared-lib: error`. Новых исключений не требуется: срез уже существует.
- Не менять: `contracts/`, `ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts`, `src/protocol/`,
  `package.json`, миграции, `sync/{pull,push,purge,session}.ts`, фикстуры `sync`.

## Tasks & Acceptance

**Execution:**

- [x] `src/shared/api/endpoints.ts` — `occurrencePaths.list(noteId, { from, to })` с обязательными
      закодированными `from`/`to`; второй шаблон пути не появляется.
- [x] `src/shared/api/types.ts` — `OccurrenceListPage`; `client.ts` — `ListNoteOccurrencesInput`,
      `ApiClient.listNoteOccurrences` (`GET`, `signal`, политика `send`) и `parseOccurrenceListPage`
      (`INVALID_OCCURRENCE_PAGE`, форма `{ items: Occurrence[] }`).
- [x] `src/shared/lib/sync/changes.ts` — `writeOccurrenceInTransaction` (общий шаг: `upsertOccurrence`) и
      публичная `applyOccurrenceUpsertsInTransaction(driver, { noteId, occurrences })`: разбор через
      `readOccurrenceData`, `noteId` из `data.noteId`, одна `driver.withExclusiveTransaction`, fence по
      workspace заметки, счётчики `applied/ignored/fenced`; `applyOccurrenceUpsert` страницы зовёт тот же шаг;
      `sync/index.ts` — экспорт.
- [x] `src/entities/occurrence/model/occurrenceRange.ts` — `OccurrenceRange`, `WHOLE_RANGE`,
      `isRangeReady` (только форма `YYYY-MM-DD`), `readOccurrenceRange`, `readStoredRange` (границы из
      сохранённых строк, без арифметики).
- [x] `src/entities/occurrence/model/seriesToday.ts` — один `Intl.DateTimeFormat` + `formatToParts`,
      кэш по зоне, инъекция `now: () => number` и фабрики форматтера, `null` при отсутствии поддержки.
- [x] `src/entities/occurrence/model/occurrenceWindow.ts` — фазы `idle|loading|ready|error` и отказы
      `not-found|offline|forbidden|unsupported|invalid-page|unknown`; epoch-гейт до применения; номер
      обновления против ответа, обогнанного новым запросом; без кеша; `createAppOccurrenceWindow`
      (клиент + движок) собирается здесь же.
- [x] `src/entities/occurrence/model/occurrenceListState.ts` — `buildOccurrenceListState`: порядок
      `localDate, id`, `isToday` по строковому равенству, `todayAvailable`, `windowStatus`,
      `calendar`/`calendar-empty`/`calendar-no-schedule`.
- [x] `src/entities/occurrence/model/useNoteOccurrences.ts` — контроллер/хук: чтение БД → модель, окно только
      по жесту, после записи перечитать БД; `pages` получает публичный API, не движок.
- [x] `src/entities/occurrence/ui/OccurrenceList.tsx`, `ui/OccurrenceRow.tsx` — разметка на `@/shared/ui`,
      `testID` приходят пропами от страницы; `status` показывается как есть с fallback.
- [x] `src/entities/occurrence/index.ts` — публичный API: новые функции и типы рядом с overlay-моделью.
- [x] `src/pages/note-schedule/model/scheduleScreenState.ts` — `mode: 'schedule' | 'calendar'`, отдельный
      `CALENDAR_SCREEN_TEST_IDS`/`CALENDAR_SCREEN_REQUIRED_TEST_IDS` (9 идентификаторов AC7), чистая
      `calendarScreenState` (loading/error/calendar/calendar-empty/calendar-no-schedule, тексты, `todayAvailable`,
      `windowStatus`); `SCHEDULE_SCREEN_REQUIRED_TEST_IDS` остаётся 14.
- [x] `src/pages/note-schedule/ui/NoteSchedulePage.tsx` — календарная секция: `occurrence-list`,
      `occurrence-row`, `occurrence-today`, `occurrence-date`, `calendar-empty`, `calendar-no-schedule`,
      `calendar-window-from`, `calendar-window-to`, `calendar-refresh`; `ScrollView` для длинного списка;
      `index.ts` — экспорт нового.
- [x] Тесты: `entities/occurrence/model/__tests__/{occurrenceRange,seriesToday,occurrenceWindow,occurrenceListState,useNoteOccurrences}.test.ts`,
      `shared/api/__tests__/client.test.ts` (раздел occurrences), `pages/note-schedule/model/__tests__/calendarScreenState.test.ts`,
      `src/test/__tests__/occurrenceBoundary.test.ts` (стража разметки/слоёв/дат).
- [x] Гейты 0; границы без diff; evidence в `_bmad-output/implementation-artifacts/evidence/`.

**Acceptance Criteria:**

- Given строки `occurrences` за разные даты, when читается окно `from`/`to` в форме `YYYY-MM-DD`, then строки
  своего `note_id` с `local_date BETWEEN from AND to` в порядке `local_date, id`, границы включительно, `from >
  to` → пусто, без `Date` и без сети.
- Given сеть и открытое окно, when оно обновляется, then ровно один `GET` с обязательными `from`/`to`, ответ
  `{ items }` пишется одной эксклюзивной транзакцией через общую функцию, экран перечитывает SQLite, ответ
  нигде не кешируется; `404` → «даты недоступны» без стирания строк; `401` → один refresh и одна переигровка;
  сеть/`429`/`503` → ретрай политики и состояние офлайна с видимыми строками.
- Given окно прочитано, when экран открыт повторно, then запрос не выполняется, данные из SQLite; обновление —
  только явный жест; ответ после `signOut()` не применяется; отозванный workspace не получает строк; второго
  `push`/`pull` не появляется.
- Given `timezone` серии и инъектированное «сейчас», when считается «сегодня», then ровно один
  `Intl.DateTimeFormat('en-US', { timeZone, year, month, day })` + `formatToParts` → `YYYY-MM-DD`; две зоны при
  одном мгновении дают разные даты, и ни одна дата occurrence не пересчитана; подсвечена ровно совпавшая
  строка; кэш — по зоне.
- Given рантайм без `timeZone` (падает и на `UTC`) или неизвестная зона серии, then `seriesToday → null`,
  подсветки нет, `todayAvailable: false` видно модели, список и даты не изменены; в модулях нет
  `getTimezoneOffset`, `toLocaleDateString`, `new Date(`, `getDate(`, `getMonth(`.
- Given пустой диапазон / нет расписания, then `calendar-empty` / `calendar-no-schedule` с действием
  «Назначить»; строки по `localDate`, внутри дня по `id`; `status` в модели строки; решения — чистая функция.
- Given полный прогон, then `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`,
  `npm run ci` — 0; `pages/note-schedule` не импортирует `shared/lib`/`heroui-native`; разметка содержит все 9
  `testID`; фикстуры `sync` не переписаны; `git status --porcelain contracts ARCHITECTURE-SPINE.md
  src/shared/api/transport.ts src/protocol package.json` пуст; новых зависимостей нет.

## Implementation Notes

**Что сделано.** Даты заметки теперь видны на экране расписания, и ни одна из них не посчитана клиентом.

- `src/shared/api` — `occurrencePaths.list(noteId, { from, to })` (оба параметра обязательны, значения
  кодируются), `OccurrenceListPage`, `ListNoteOccurrencesInput`, `ApiClient.listNoteOccurrences` и
  `parseOccurrenceListPage` (`INVALID_OCCURRENCE_PAGE`). Ответ проверяется по форме до движка; значения enum
  не отвергаются — их судит движок (`Unsupported`, AD-38).
- `src/shared/lib/sync/changes.ts` — `writeOccurrenceInTransaction` (общий шаг записи),
  `applyOccurrenceUpsertsInTransaction(driver, { noteId, occurrences })`: тот же разбор
  (`readOccurrenceData`), та же запись (`upsertOccurrence`, guard по `version`), одна эксклюзивная транзакция,
  fence по workspace заметки, счётчики `applied/ignored/fenced`. Страница pull зовёт тот же шаг; второго SQL и
  второго guard'а нет. Экспорт — `sync/index.ts`.
- `src/entities/occurrence/model` — `occurrenceRange` (границы как транспорт, `BETWEEN` включительно,
  `readStoredRange` — границы прочитанного), `seriesToday` (один `Intl.DateTimeFormat` + `formatToParts`,
  кэш форматтеров по зоне, `null` при отсутствии `timeZone`, инъекция `now`/фабрики), `occurrenceWindow`
  (фазы, причины отказа, epoch-гейт до применения, номер обновления против обогнанного ответа, без кеша,
  `createAppOccurrenceWindow`), `occurrenceListState` (порядок `localDate, id`, `isToday` строковым
  равенством, `todayAvailable`, три состояния), `useNoteOccurrences` (контроллер + хук: SQLite → модель,
  сеть только по жесту, после записи перечитывание БД).
- `src/entities/occurrence/ui` — `OccurrenceList`/`OccurrenceRow` на `@/shared/ui`; `testID` приходят пропами
  от страницы (словарь один — тот, что проверяет AC7).
- `src/pages/note-schedule` — режим `calendar`, `CALENDAR_SCREEN_TEST_IDS` (9), чистая
  `calendarScreenState` (loading/error/calendar/calendar-empty/calendar-no-schedule, тексты, `busy`),
  календарная секция на экране, поля диапазона, «Обновить», `ScrollView`.

**Тесты (новые, 7 файлов, 82 теста).** `occurrenceRange` 8, `seriesToday` 9, `occurrenceWindow` 13 (включая
сборку с настоящим клиентом и fence), `occurrenceListState` 10, `useNoteOccurrences` 9,
`calendarScreenState` 17, `occurrenceBoundary` 17; плюс раздел occurrences в `shared/api/__tests__/client.test.ts`
(9 тестов). Матрица I/O покрыта построчно; запись окна проверена на настоящей SQLite, сеть — `FakeTransport`.

**Переписанные старые ожидания: одно, только импорт.** `occurrenceChecklist.test.ts` (E7-S4) импортировал
`@/entities/occurrence`; публичный API среза теперь отдаёт UI, а `react-native` в node-окружении теста не
разбирается, поэтому тест берёт модель напрямую (`../occurrenceChecklist`) — так же, как тесты
`entities/schedule`. Ни одно утверждение не изменено: 13 тестов зелёные с прежними ожиданиями.

**Отклонения, названные явно:**

1. **Календарные состояния страницы проверяются отдельным файлом** `calendarScreenState.test.ts`, а не
   дописаны в `scheduleScreenState.test.ts`: тот файл содержит давнюю порчу кодировки части строк, и любая его
   перезапись переписала бы чужие ожидания. Новый файл проверяет то же плюс неизменность списка из 14
   идентификаторов E7-S5.
2. **Диапазон по умолчанию — границы сохранённых строк**, а не «текущий месяц»: месяц на клиенте — это
   вычисление дат, запрещённое AD-14. Пока в проекции нет ни одной даты, диапазон пуст, экран подсказывает
   формат, а запрос не выполняется.
3. **Диапазон проверяется только по форме** `YYYY-MM-DD`: `2026-13-01` уйдёт на сервер и получит отказ
   контракта. Календарная проверка была бы вторым календарём на клиенте (AD-14), а её дубль —
   `isCalendarDate` из `entities/schedule` — импортировать между срезами нельзя (AD-50).
4. **Логов не добавлено.** AC7 перечисляет допустимое содержимое логов, а не требует их; статический страж
   запрещает `console.` в срезе и на странице, поэтому даты и `checklistState` утечь не могут. Числа
   (received/applied/ignored/fenced, коды отказов) отдаются в `OccurrenceWindowOutcome` и приведены в отчёте
   стори.
5. **Дополнительные файлы сверх списка стори:** `model/useNoteOccurrences.ts` (React-привязка отдельно от
   чистых решателей), `model/__tests__/useNoteOccurrences.test.ts` (контроллер), `calendarScreenState.test.ts`
   (см. пункт 1). Все — под уже названных потребителей.

**Гейты (2026-11-15, все exit 0).** `npx tsc --noEmit` — 0; `npx oxlint` — «Found 0 warnings and 0 errors»
(471 файл); `npx steiger ./src` — «No problems found»; `npx vitest run` — 180 файлов / 2183 теста;
`npm run ci` — 0. Границы (`contracts`, спина, `transport.ts`, `src/protocol`, `package.json`) — без diff.
Evidence: `evidence/E7-S6-occurrence-calendar-gates.txt`.

## Spec Change Log

## Review Triage Log

Автономный режим: субагенты-ревьюеры недоступны (глубина делегирования 0; `subagent`/`subagent_fork`
запрещены в этой сессии). По разрешённой замене три слоя пройдены саморевью по инструкциям ревьюеров
(`review-prompts/{edge-case-hunter,verification-gap}.md` прочитаны и исполнены как инструкции, blind-hunter —
по его промпту). Диф — `%TEMP%\e7s6-diff.patch` (`211,3` КБ; порог blind hunter
`N = min(floor(sqrt(211,3) + 1), 10) = min(floor(14,5 + 1), 10) = 10`). HALT не выполнялся: находки разобраны
здесь, вердикты — из проверки кода, а не из формулировки находки. `review_loop_iteration` = 0:
`intent_gap`/`bad_spec` не подтвердились. Патчи применены, проверка перезапущена (`tsc`, `oxlint`, `steiger`,
`vitest` 180/2183, `npm run ci` — 0).

| # | Слой | Находка | Вердикт | Решение |
| --- | --- | --- | --- | --- |
| 1 | blind-hunter | `scheduleSectionState` экспортировалась из barrel страницы, но потребителя нет — мёртвая публичная поверхность | `low` | patch: сделана приватной, из `index.ts` убрана |
| 2 | blind-hunter | `readOccurrenceRows`/`readDefaultRange` в `occurrenceListState` повторяли `readOccurrenceRange`/`readStoredRange` — две двери к одному чтению | `medium` | patch: дубли удалены, `useNoteOccurrences` зовёт функции диапазона напрямую |
| 3 | blind-hunter | `occurrenceWindowFailure` отдавалась наружу без потребителя | `low` | patch: убрана из barrel (осталась внутренним помощником модуля) |
| 4 | blind-hunter | `mode` со страницы всегда `'calendar'`; ветка `'schedule'` живёт только в тестах | `low` | reject: AC6 называет режим, и это шов модели (страница E7-S5 остаётся рабочей без календаря); удаление противоречило бы AC |
| 5 | blind-hunter | Логов нет, хотя AC7 перечисляет их допустимое содержимое | `low` | reject: AC7 ограничивает содержимое, а не требует логов; `console.` запрещён стражем; счётчики и коды отдаются в `OccurrenceWindowOutcome` и отчёте |
| 6 | blind-hunter | Поля диапазона показывались и при отсутствии расписания, когда обновление выключено, — ложное приглашение | `low` | patch: `showRangeFields: false` в состоянии `calendar-no-schedule` |
| 7 | blind-hunter | Два обновления подряд (или смена диапазона во время запроса) — ответ мог переписать фазу и записать диапазон, который уже не выбран | `medium` | patch: номер обновления `run`; ответ, обогнанный новым запросом, не применяется и состояние не меняет |
| 8 | blind-hunter | `accessibilityLabel` статуса дублирует видимый текст | `low` | reject: a11y-контракта в AC нет, дублирование безвредно, правка — косметика без наблюдаемого эффекта |
| 9 | blind-hunter | `WHOLE_RANGE` (`0000-01-01`/`9999-12-31`) — магическая пара | `low` | reject: это границы строкового домена для SQL-запроса, а не дата серии; серверу не отправляется, замена потребовала бы нового SQL в репозитории, то есть второго пути чтения |
| 10 | blind-hunter | `isOccurrenceItem` не проверяет форму `occ:v1:` у `id` | `false` | Опровергнуто: AD-14 прямо запрещает клиенту знать формулу `occurrence.id`; проверка формы была бы знанием серверной схемы, а неизвестный id обязан дочитаться как есть |
| 11 | blind-hunter | `useMemo` в `useNoteOccurrences` зависит от `options.openDatabase`/`client`/`transport`: новая ссылка пересоздавала бы контроллер | `low` | reject: тот же приём, что у `useNoteSchedule`; страница эти пропсы не передаёт, а документированный контракт хука — «передавай стабильные значения» |
| 12 | blind-hunter | `buildOccurrenceListState` сортирует копию на каждое построение представления | `low` | reject: объём ограничен окном, копия защищает вход от мутации; кеш здесь был бы вторым источником рядом с проекцией |
| 13 | blind-hunter | Комментарий клиента утверждал, что `INVALID_OCCURRENCE_PAGE` формирует движок | `low` | patch: комментарий исправлен — код формирует клиент, движок на него не смотрит |
| 14 | edge-case | `signOut` во время `apply`: запись уже началась, epoch проверен до применения | `false` | Опровергнуто: AC требует «ответ не применяется» — ответ получен до смены epoch, а запись после начала применения снимается барьером/wipe (AD-32, AD-37) |
| 15 | edge-case | `open()` при отсутствии сохранённых строк сохраняет прежний диапазон | `low` | reject: это введённый пользователем диапазон; сброс был бы потерей ввода, а состояние окна и так `idle` |
| 16 | edge-case | Пустой `items` всё равно открывает эксклюзивную транзакцию | `low` | reject: пустая транзакция не пишет ничего; ветка «не открывать» добавила бы условие без наблюдаемого эффекта |
| 17 | verification-gap | Сборка `createAppOccurrenceWindow`/`createAppNoteOccurrencesController` (клиент + движок + база) не покрывалась: регрессия «`items` не распакованы» прошла бы мимо тестов | `medium` | patch: два теста на настоящей SQLite с транспортом, объявленным в тесте, — один GET с `from`/`to`, запись через движок, «открытие без запроса». `FakeTransport` из `shared/api/__tests__` не используется: в срезе сущности это обход публичного API (`fsd/no-public-api-sidestep`) |
| 18 | verification-gap | Не было стража «окно не занимает второй push/pull»: вызов `pullPages` из среза не поймал бы ни один тест | `medium` | patch: `occurrenceBoundary` проверяет отсутствие `pullPages`/`runPush`/`pushSyncCommands`/`writeSyncStateInTransaction` в срезе |
| 19 | verification-gap | Страж «ровно один `Intl.DateTimeFormat`» считал упоминания в комментариях и ломался от правки текста | `low` | patch: считается `new Intl.DateTimeFormat(`, то есть вызов конструктора |
| 20 | verification-gap | Календарные состояния не проверялись в файле `scheduleScreenState.test.ts` | `low` | patch: отдельный `calendarScreenState.test.ts` (причина — порча кодировки в старом файле, см. «Отклонения») |

## Design Notes

**Почему окно — функция движка, а не сущности.** Разбор формы `Occurrence` (`readOccurrenceData`), guard по
`version` (`upsertOccurrence`) и fence (`isWorkspaceFenced`) живут в `shared/lib/sync`. Окно вызывает одну
публичную `applyOccurrenceUpsertsInTransaction`; страница pull идёт через тот же шаг записи
(`writeOccurrenceInTransaction`). Второго SQL, второго guard'а и второго словаря enum не появляется — это и
есть AR8, проверяемое тестом «окно и страница дают одинаковую строку».

**Почему в окне нет массива `changeId`.** Соблазн «сделать вид, что items — это изменения» потребовал бы
синтезировать `changeId` и превратил бы чтение в подделку страницы. Окно передаёт `Occurrence[]` как есть:
дедупликация не нужна, идемпотентность держится монотонностью `version`.

**Диапазон не вычисляется.** `from`/`to` — строки. Начальный диапазон экрана — границы **сохранённых** строк
(`readStoredRange` по `listOccurrencesInRange` с `WHOLE_RANGE`), то есть прочитанное с сервера, а не
выведенное из «сегодня»: месяц/неделя на клиенте не считаются (AD-14). `WHOLE_RANGE` — не дата серии, а
границы запроса «всё, что есть»; серверу она не отправляется.

**«Сегодня» — одно мгновение и одна зона.** `formatToParts` принимает числовой timestamp, поэтому
`new Date(...)` не нужен вовсе: `now: () => number` (по умолчанию `Date.now`) инъектируется тестом. Фабрика
форматтера тоже инъектируется — иначе ветку «рантайм без `timeZone`» нельзя проверить на Node с полным ICU.
Кэш держит **форматтеры** по зоне, а не результат: «сегодня» зависит от мгновения.

**Порядок старшинства календарных состояний.** «Нет расписания» → `calendar-no-schedule`; иначе пустой список →
`calendar-empty`; иначе `calendar`. Отказ сети не стирает строки и не делает список пустым: он меняет только
`windowStatus`/текст состояния.

## Verification

**Commands:**
- `npx tsc --noEmit` — expected: exit 0.
- `npx oxlint` — expected: exit 0, «0 warnings and 0 errors».
- `npx steiger ./src` — expected: «No problems found».
- `npx vitest run` — expected: exit 0, файлов/тестов больше, чем 173 / 2094.
- `npm run ci` — expected: exit 0.
- `Select-String -Path src\entities\occurrence\model\occurrenceRange.ts -Pattern "local_date|BETWEEN|ORDER BY"` — expected: совпадения в описании контракта чтения.
- `Select-String -Path src\entities\occurrence\model\seriesToday.ts -Pattern "Intl.DateTimeFormat|formatToParts|timeZone"` — expected: совпадения (ровно один `Intl.DateTimeFormat`).
- `Select-String -Path src\entities\occurrence -Include *.ts,*.tsx -Pattern "getTimezoneOffset|toLocaleDateString|new Date\(|getDate\(|getMonth\("` — expected: пусто.
- `Select-String -Path src\entities\occurrence\model\occurrenceWindow.ts -Pattern "listNoteOccurrences|withExclusiveTransaction|applyOccurrence"` — expected: совпадения.
- `Select-String -Path src\shared\api\endpoints.ts,src\shared\api\client.ts -Pattern "occurrences|listNoteOccurrences"` — expected: совпадения.
- `Select-String -Path src\pages\note-schedule -Include *.ts,*.tsx -Pattern "shared/lib|heroui-native"` — expected: пусто.
- `git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json` — expected: пусто.
