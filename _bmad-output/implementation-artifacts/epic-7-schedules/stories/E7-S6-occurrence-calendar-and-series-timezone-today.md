---
story: E7-S6
epic: E7
title: "Календарь occurrence: диапазон по localDate, окно через GET и «сегодня» в таймзоне серии"
status: done
baseline_commit: 1b53b7824c724137cc35e771d8a0ec1c3ebc564b
depends_on: [E7-S1, E7-S2]
ad: [AD-14, AD-24, AD-40, AD-51, AD-54]
requirements: [FR7, FR9, FR10, NFR1, NFR2, NFR3, NFR4, NFR5, NFR6, NFR7, NFR8, NFR9, NFR10, AR3, AR6, AR8, AR10]
---

# E7-S6 — Календарь occurrence: диапазон по `localDate`, окно через GET и «сегодня» в таймзоне серии

## Цель

Показать даты, которые **прислал сервер**, и ничего не посчитать. Occurrence читаются из локальной таблицы
за диапазон `[from, to]` включительно и в порядке `localDate`; окно диапазона обновляется
`GET /notes/{noteId}/occurrences?from&to` ровно так, как AD-54 обновляет контент: это **транспорт**, а не
владелец, ответ пишется в ту же проекцию **той же** транзакционной функцией, что и страница pull, и нигде не
кешируется (AD-51).

Отдельно и аккуратно решается «сегодня». Дата считается в IANA-таймзоне **серии**, одним
`Intl.DateTimeFormat(..., { timeZone })`, и только для подсветки. Если рантайм не умеет `timeZone`
(усечённый ICU в Hermes — реальный сценарий, ради которого `noteRowFormat.ts:54–76` уже держит `try/catch`),
деградация — «подсветки нет». Пересчёт даты occurrence в таймзону устройства запрещён: именно он «двигает»
даты при поездке (AD-40).

## User story

Как пользователь, я хочу открыть заметку с повторяющимся расписанием и увидеть список её дат за месяц, с
пометкой «сегодня» на той дате, которая сегодня в часовом поясе серии, — чтобы в поездке список не съезжал на
день и не начинал врать про сегодня.

## Acceptance Criteria

**AC1 — Диапазон читается из SQLite строковым сравнением.**
**Given** строки `occurrences` за разные даты,
**When** читается окно `from`/`to` в форме `YYYY-MM-DD`,
**Then** возвращаются строки с `local_date BETWEEN from AND to` в порядке `local_date ASC, id ASC`, границы
включительно, только для указанного `note_id`,
**And** сравнение строковое: `from > to` даёт пустой результат, а не ошибку и не «обратный» диапазон,
**And** в чтении нет ни `Date`, ни `Date.parse`, ни форматирования: `localDate` отдаётся как хранится,
**And** чтение не ходит в сеть: экран обязан отрисоваться офлайн (AD-24).

**AC2 — Окно обновляется `GET /notes/{noteId}/occurrences?from&to` и пишется той же функцией, что страница pull.**
**Given** открытое окно и сессия в состоянии, допускающем сеть,
**When** окно обновляется,
**Then** выполняется ровно один `GET /notes/{noteId}/occurrences` с **обязательными** `from` и `to` (контракт:
оба `required`, `format: date`), ответ валидируется как `{ items: Occurrence[] }`,
**And** `items` применяются **одной** эксклюзивной транзакцией через функцию, экспортированную в E7-S2 (тот же
guard по `version`, тот же `Unsupported` на неизвестный enum, тот же `noteId` из `data.noteId`), а не вторым
путём записи,
**And** после записи экран читает SQLite: ответ не отдаётся в UI напрямую и нигде не кешируется (AD-51),
**And** **Given** `404 NOT_FOUND`, **Then** типизированный отказ: окно не стирается, экран показывает
«даты недоступны», а не пустой календарь,
**And** **Given** `401`, **Then** один single-flight refresh и одна переигровка (политика `send`, AD-36);
**Given** сеть/`429`/`503`, **Then** повтор с jitter и `Retry-After`, а уже прочитанные строки остаются
видимыми.

**AC3 — Экран работает из БД, окно — не владелец.**
**Given** окно уже прочитано,
**When** экран открывается повторно без явного жеста,
**Then** данные рисуются из SQLite и сетевого запроса нет; запрос повторяется только по явному обновлению или
смене диапазона,
**And** **Given** сети нет, **Then** календарь показывает прочитанное (или пустое состояние), а недоступность
сети отражается состоянием офлайна, а не ошибкой чтения,
**And** обновление окна уважает epoch: ответ, пришедший после `signOut()`, не применяется (проверка до
разбора, как в существующем клиенте); запись уважает fence: отозванный workspace не получает строк,
**And** окно не занимает второго `push`/`pull` и не меняет порядок AD-30: это отдельное чтение, а не шаг
сессии.

**AC4 — «Сегодня» — в таймзоне серии, одним `Intl`.**
**Given** `timezone` серии (например `Pacific/Kiritimati`) и инъектированное «сейчас»,
**When** считается «сегодня»,
**Then** используется ровно один `Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit',
day: '2-digit' })` + `formatToParts` → строка `YYYY-MM-DD`; никакого `getDate`/`getMonth`/`getFullYear`,
никакого `toLocaleDateString` без `timeZone`, никакого сдвига через `Date`,
**And** тест с двумя таймзонами (`Europe/Warsaw`, `Pacific/Kiritimati`) при одном и том же мгновенном времени
даёт **разные** «сегодня» — и оба валидны, потому что зона серии разная,
**And** подсветка ставится ровно на строку, чей `localDate` совпал; остальные строки не меняются, и ни одна
дата occurrence не пересчитывается,
**And** результат не кешируется между разными `timezone` (кэш — по зоне, как в `noteRowFormat.ts`).

**AC5 — Честная деградация, когда рантайм не умеет `timeZone`.**
**Given** рантайм, в котором `Intl.DateTimeFormat` бросает и на контрольной зоне `'UTC'`,
**When** календарь рисуется,
**Then** `seriesToday(timezone)` возвращает `null`, подсветки «сегодня» нет, список и даты не меняются,
**And** деградация не подменяется пересчётом в таймзону устройства: `Select-String` не находит в модуле ни
`getTimezoneOffset`, ни `toLocaleDateString` без `timeZone`, ни `new Date(localDate)`,
**And** **Given** зона разрешается, но конкретная `timezone` серии — нет, **Then** тот же `null` (данные
пришли от сервера, и «сегодня» по неизвестной зоне не выдумывается),
**And** состояние деградации видно модели экрана (`todayAvailable: false`), а не только «нет подсветки» в
JSX.

**AC6 — Пустые состояния и порядок.**
**Given** пустой диапазон,
**Then** состояние `calendar-empty` («в этом диапазоне дат нет»), а не ошибка и не пустой экран,
**Given** у заметки нет расписания,
**Then** состояние `calendar-no-schedule` с действием «Назначить» (E7-S5),
**Given** данные есть,
**Then** строки идут по `localDate`; внутри одного дня — по `id`; `status` (`ACTIVE`/`SKIPPED`) уже
отражается в модели строки (действия — E7-S7),
**And** решения принимает чистая функция в `pages/note-schedule/model/scheduleScreenState.ts` (расширение
режимом `calendar`), а не JSX.

**AC7 — Слои, разметка, гейты.**
**Given** полный прогон,
**When** гоняют гейты,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** `pages/note-schedule` не импортирует `shared/lib`: клиент и окно живут в `entities/occurrence`, а
экран видит публичный API сущности (AD-50),
**And** разметка содержит `testID` `occurrence-list`, `occurrence-row`, `occurrence-today`,
`occurrence-date`, `calendar-empty`, `calendar-no-schedule`, `calendar-window-from`, `calendar-window-to`,
`calendar-refresh`; статический страж проверяет её и отсутствие `heroui-native`/`shared/lib` вне разрешённых
слоёв,
**And** фикстуры `sync` (страница pull) не переписаны; окно применяет те же правила, что страница,
**And** `contracts/` (включая 1.1.0 и `fixtures.yaml`), `ARCHITECTURE-SPINE.md`,
`src/shared/api/transport.ts`, `src/protocol/`, `package.json` — без diff; новых зависимостей нет,
**And** в логах — `noteId`, `from`/`to`, число полученных и применённых строк, коды; ни одной даты как
контента и ни одного `Occurrence` целиком (AD-39).

## Файлы/пути

- `src/entities/occurrence/index.ts` — публичный API среза.
- `src/entities/occurrence/model/occurrenceRange.ts` — чтение диапазона из проекции (границы включительно,
  порядок, строковое сравнение).
- `src/entities/occurrence/model/seriesToday.ts` — «сегодня» в таймзоне серии: один `Intl`, кэш по зоне,
  `null` при отсутствии поддержки.
- `src/entities/occurrence/model/occurrenceWindow.ts` — окно: `GET`, валидация формы, запись через функцию
  E7-S2, epoch/fence-гейты, состояния `idle|loading|ready|error`; без кеша.
- `src/entities/occurrence/model/occurrenceListState.ts` — состояние списка для экрана (строки, «сегодня»,
  `todayAvailable`, `windowStatus`).
- `src/entities/occurrence/ui/OccurrenceList.tsx`, `ui/OccurrenceRow.tsx` — разметка и `testID`; цвет — только
  токены (AD-53).
- `src/shared/api/endpoints.ts` — `occurrencePaths.list(noteId)` (сборка query `from`/`to`).
- `src/shared/api/client.ts` — `listNoteOccurrences({ noteId, from, to, signal })` + валидатор ответа
  (`INVALID_OCCURRENCE_PAGE`), по образцу `pullSyncChanges` (`:1274–1293`).
- `src/shared/api/types.ts` — `OccurrenceListPage`.
- `src/shared/lib/storage/repositories/occurrencesRepository.ts` — диапазон (объявлен в E7-S1, здесь
  используется впервые).
- `src/shared/lib/sync/changes.ts`, `src/shared/lib/sync/index.ts` — публичная транзакционная функция
  применения `Occurrence[]` (одна и та же для страницы и для окна).
- `src/pages/note-schedule/model/scheduleScreenState.ts`, `ui/NoteSchedulePage.tsx` — режим `calendar`,
  пустые состояния, `testID`.
- Тесты: `entities/occurrence/model/__tests__/occurrenceRange.test.ts`, `seriesToday.test.ts`,
  `occurrenceWindow.test.ts`, `api/__tests__/client.test.ts` (раздел occurrences),
  `pages/note-schedule/model/__tests__/scheduleScreenState.test.ts` (+календарные состояния).

**Где именно сегодняшнее поведение отсутствует (проверено по коду):**

- `src/shared/api/client.ts` — ни одного метода для occurrence; `endpoints.ts` знает `authPaths`,
  `projectionPaths`, `syncPaths` (`:40, :56, :77`), путей Schedules там нет.
- `src/shared/lib/storage/repositories/occurrencesRepository.ts` — появится в E7-S1; в E6 таблицы не было.
- `src/entities` — среза `occurrence` нет; `entities/note/model/noteRowFormat.ts` умеет форматировать
  **инстант** в русскую дату (`try/catch`, кэш форматтера), но не «сегодня» и не `localDate`.
- `src/shared/lib/sync/changes.ts:444–655` — применение страницы; публичной функции «применить набор
  occurrence» пока нет, её добавляет E7-S2 ровно для повторного использования здесь.
- `src/pages/notes-list/model/screenState.ts:166–240` — образец чистого решения экрана; календарных
  состояний (`calendar-empty`, `calendar-no-schedule`) в нём нет, они появятся в `note-schedule`.

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/entities/occurrence
npx vitest run src/shared/api/__tests__/client.test.ts
npx vitest run src/pages/note-schedule
npx vitest run src/test/contract
npx vitest run
npm run ci
```

Диапазон и «сегодня» (AC1, AC4, AC5):

```text
Select-String -Path src\entities\occurrence\model\occurrenceRange.ts -Pattern "local_date|BETWEEN|ORDER BY"
Select-String -Path src\entities\occurrence\model\seriesToday.ts -Pattern "Intl.DateTimeFormat|formatToParts|timeZone"
Select-String -Path src\entities\occurrence -Pattern "getTimezoneOffset|toLocaleDateString|new Date\(|getDate\(|getMonth\(" -Include *.ts,*.tsx
```

Третья команда обязана быть пустой.

Окно через одну транзакционную функцию (AC2):

```text
Select-String -Path src\entities\occurrence\model\occurrenceWindow.ts -Pattern "listNoteOccurrences|withExclusiveTransaction|applyOccurrence"
Select-String -Path src\shared\api\endpoints.ts,src\shared\api\client.ts -Pattern "occurrences|listNoteOccurrences"
Select-String -Path src\pages\note-schedule -Pattern "shared/lib|heroui-native" -Include *.ts,*.tsx
```

Диф границ:

```text
git diff --stat -- contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts src/protocol package.json
```

## Вне объёма

Пропуск/возврат occurrence и отметки чек-листа — E7-S7. Сквозной сценарий и замер — E7-S8. Вычисление дат,
предпросмотр «следующие N дат», локальная материализация серии — запрещено (AD-14). Второй путь записи
occurrence (мимо функции страницы) — запрещён. Кеш ответа окна — запрещён (AD-51). Сокет и realtime для
occurrence — не вводятся: occurrence приходят change feed'ом и окном GET, а не потоком. Прямой
`PATCH /occurrences/{id}` из экрана — нет (E7-S4/E7-S7, только outbox). Новые зависимости (календарь,
datepicker, rrule, date-fns) — нет. Правки `contracts/`, спины, `transport.ts`, `src/protocol/`,
`package.json`. Уведомления и напоминания по расписанию — Deferred.

Долги, которые эта стори **не** закрывает и не прячет: Q2 (серверная чистка `Y.Doc`, rebase) — не про
occurrence; durable delete set (вариант B, контракт 1.2.0) — про удаления в Yjs; редактор checklist (R6) —
календарь только показывает; awareness — UI не делается; workspace и участники (R2–R4) — онлайн-мутации
AD-48; уборка Q16-хвоста — отдельная работа.

## Ссылки на AD

- **AD-14** — даты occurrence не пересчитываются на клиенте; окно GET — транспорт серверных дат, а не способ
  их вычислить.
- **AD-24** — клиент — реплика, а не кеш: экран рисуется из SQLite, окно лишь наполняет проекцию.
- **AD-40** — дата считается в таймзоне серии; «сегодня» — от неё; инстанты — RFC 3339 UTC; при отсутствии
  поддержки `timeZone` — деградация, а не TZ устройства.
- **AD-51** — библиотек кеша запросов нет: ответ окна не кешируется, проекция — единственный источник для
  экрана.
- **AD-54** — bootstrap по HTTP окном: тот же принцип (окно, а не «весь workspace»; не блокирует UI;
  ограничено видимым диапазоном), тот же запрет на второго владельца.

## Задачи (чеклист)

- [x] `occurrencePaths.list(noteId)`; `listNoteOccurrences({ noteId, from, to })` + валидатор
      `{ items: Occurrence[] }` (`INVALID_OCCURRENCE_PAGE`).
- [x] `occurrenceRange`: `BETWEEN` включительно, порядок `local_date, id`, строковое сравнение, без `Date`.
- [x] `occurrenceWindow`: `GET`, запись через публичную функцию E7-S2, epoch/fence-гейты, состояния, без кеша.
- [x] `seriesToday`: один `Intl.DateTimeFormat` + `formatToParts`; кэш по зоне; `null` без поддержки.
- [x] Тест двух таймзон при одном мгновенном времени: разные «сегодня», ни одна дата occurrence не изменена.
- [x] Тест-страж: нет `getTimezoneOffset`/`toLocaleDateString`/`new Date(localDate)` в модулях occurrence.
- [x] `occurrenceListState`: строки, «сегодня», `todayAvailable`, `windowStatus`; `calendar-empty`,
      `calendar-no-schedule`.
- [x] `pages/note-schedule`: режим `calendar`, разметка и `testID`; `pages` не импортирует `shared/lib`.
- [x] Тест «окно не блокирует экран»: данные из БД видны до/без ответа сети.
- [x] Статический страж разметки; фикстуры `sync` не переписаны.
- [x] Гейты 0; границы без diff. Коммит `feat(E7-S6): …` делает разработчик стори.

## Отчёт по сборке

**Что изменено.** Список дат заметки теперь виден на экране расписания, и ни одна дата не вычислена
клиентом: `localDate` читается из SQLite и показывается как есть, диапазон — транспортный параметр, окно
`GET /notes/{noteId}/occurrences` только наполняет ту же проекцию, а «сегодня» считается одним `Intl` в
IANA-таймзоне серии.

- `src/shared/api/` — `occurrencePaths.list(noteId, { from, to })` (оба параметра обязательны, значения
  кодируются), `OccurrenceListPage`, `ListNoteOccurrencesInput`, `ApiClient.listNoteOccurrences`,
  `parseOccurrenceListPage` (`INVALID_OCCURRENCE_PAGE`); `index.ts` — экспорт.
- `src/shared/lib/sync/changes.ts` — `writeOccurrenceInTransaction` (общий шаг записи для страницы и окна) и
  публичная `applyOccurrenceUpsertsInTransaction(driver, { noteId, occurrences })`: тот же разбор формы
  (`readOccurrenceData`), тот же `upsertOccurrence` с guard'ом по `version`, одна `withExclusiveTransaction`,
  fence по workspace заметки, счётчики `applied/ignored/fenced`; `index.ts` — экспорт.
- `src/entities/occurrence/` — `model/occurrenceRange.ts` (границы и чтение диапазона, `readStoredRange`),
  `model/seriesToday.ts` (один `Intl.DateTimeFormat` + `formatToParts`, кэш форматтеров по зоне, `null` без
  поддержки, инъекция `now` и фабрики), `model/occurrenceWindow.ts` (фазы и причины отказа, epoch-гейт до
  применения, номер обновления против обогнанного ответа, без кеша, `createAppOccurrenceWindow`),
  `model/occurrenceListState.ts` (порядок `localDate, id`, `isToday` строковым равенством, `todayAvailable`,
  три состояния), `model/useNoteOccurrences.ts` (контроллер + хук: SQLite → модель, сеть только по жесту,
  после записи перечитывание БД), `ui/OccurrenceList.tsx`, `ui/OccurrenceRow.tsx`, `index.ts`.
- `src/pages/note-schedule/` — `model/scheduleScreenState.ts` (режим `calendar`, `CALENDAR_SCREEN_TEST_IDS` —
  9, `calendarScreenState`, прежние 14 идентификаторов не тронуты), `ui/NoteSchedulePage.tsx` (календарная
  секция, поля диапазона, «Обновить», `ScrollView`), `index.ts`.
- Тесты: `entities/occurrence/model/__tests__/{occurrenceRange,seriesToday,occurrenceWindow,occurrenceListState,useNoteOccurrences}.test.ts`,
  `pages/note-schedule/model/__tests__/calendarScreenState.test.ts`,
  `src/test/__tests__/occurrenceBoundary.test.ts`, раздел occurrences в `src/shared/api/__tests__/client.test.ts`.

**Переписанные старые ожидания — одно, и только импорт.** `src/entities/occurrence/model/__tests__/occurrenceChecklist.test.ts`
(E7-S4) импортировал `@/entities/occurrence`; публичный API среза теперь отдаёт UI, а node-окружение теста не
разбирает `react-native`, поэтому тест берёт модель напрямую (`../occurrenceChecklist`) — так же, как тесты
`entities/schedule`. Ни одно утверждение не изменено: 13 тестов зелёные с прежними ожиданиями.

**Числа гейтов (2026-11-15, все exit 0).** `npx tsc --noEmit` — 0; `npx oxlint` — «Found 0 warnings and 0
errors» (471 файл, 97 правил); `npx steiger ./src` — «No problems found»; `npx vitest run` — 180 файлов /
2186 тестов (baseline E7-S5: 173 / 2094, то есть +7 файлов и +92 теста); `npm run ci` — 0. Evidence:
`_bmad-output/implementation-artifacts/evidence/E7-S6-occurrence-calendar-gates.txt`.

**Отклонения, названные явно.**

1. **Календарь живёт на том же экране расписания**, режимом `calendar` в решении, без нового маршрута:
   стори называет файлом `pages/note-schedule`, и отдельный экран дат не требуется — «Назначить» и даты
   оказываются рядом, как и требует AC6.
2. **Диапазон по умолчанию — границы сохранённых строк**, а не «текущий месяц»: месяц на клиенте был бы
   вычислением дат (AD-14). Пока в проекции нет ни одной даты, поля пусты, экран подсказывает формат, запрос
   не выполняется; при открытии сети нет вовсе (AC3).
3. **Диапазон проверяется только по форме** `YYYY-MM-DD`: `2026-13-01` уйдёт на сервер и получит отказ
   контракта. Календарная проверка была бы вторым календарём на клиенте, а её готовый аналог
   (`isCalendarDate` из `entities/schedule`) недоступен без кросс-импорта срезов (AD-50).
4. **Логов не добавлено.** AC7 перечисляет допустимое содержимое логов, а не требует их; статический страж
   запрещает `console.` в срезе и на странице. Счётчики (`received/applied/ignored/fenced`) и коды отказов
   отдаются в `OccurrenceWindowOutcome` и приведены в evidence.
5. **`testID` живут в словарях, а не литералами в JSX.** Поэтому `Select-String`-стража из «Проверки»,
   которая искала бы литералы в `NoteSchedulePage.tsx`, заменена статическим тестом
   `occurrenceBoundary.test.ts`: он требует все девять идентификаторов в словаре и запрещает литералы в
   срезах (проверка стала сильнее, прецедент — E7-S5).
6. **`withExclusiveTransaction` в модуле окна — в описании, а не вызовом.** Транзакцию открывает
   `applyOccurrenceUpsertsInTransaction` (движок), иначе она была бы вложенной в очередь писателя; стори
   требует «окно пишет той же функцией», а не «окно открывает свою транзакцию».
7. **Файлы сверх списка стори:** `model/useNoteOccurrences.ts` (React-привязка отдельно от чистых
   решателей), `model/__tests__/useNoteOccurrences.test.ts` (контроллер), `calendarScreenState.test.ts`
   (календарные состояния страницы — отдельным файлом, потому что `scheduleScreenState.test.ts` содержит
   давнюю порчу кодировки части строк, и его перезапись переписала бы чужие ожидания).
8. **Тест проводки использует транспорт, объявленный в тесте, а не `FakeTransport`** из
   `shared/api/__tests__`: импорт тестового помощника чужого среза в `entities` — обход публичного API
   (`fsd/no-public-api-sidestep`, проверено `npx steiger ./src`).

**Открытые вопросы и долги.** Открытых вопросов нет: всё, чего стори не говорит, решено по контракту и спине
и записано в `Design Notes` спеки. Долги, которые эта стори не закрывает и не прячет: (а) отметки
`SKIPPED`/checklist-действия — E7-S7; (б) сквозной сценарий и замер `[E7]` — E7-S8; (в) закреплённая в
`deferred-work.md` сирота `schedules`/`occurrences` (заметки ещё нет в `notes`) этой стори не закрыта:
окно, как и страница, пишет строку, когда workspace неизвестен, и ограничение названо в `changes.ts`;
(г) срок жизни кэша форматтеров `seriesToday` не ограничен — записей ровно по числу встреченных зон.
