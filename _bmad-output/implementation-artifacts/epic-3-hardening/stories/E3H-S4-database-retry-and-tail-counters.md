---
story: E3H-S4
epic: E3H
title: "Честный повтор открытия базы и счётчики хвоста открытой заметки"
status: done
baseline_commit: ee4204a
depends_on: [E3H-S1, E3H-S2, E3H-S3]
ad: [AD-25, AD-39, AD-45, AD-50]
requirements: [FR7, FR8, NFR1, NFR5, NFR7, UX-DR4, UX-DR5, AR10, AR13]
---

# E3H-S4 — Повтор открытия базы и счётчики хвоста

## Цель

Кнопка «Повторить» на списке не должна второй раз падать в тот же запомненный отказ `openAppDatabase`.
И на release-сборке, где файл базы снаружи не прочитать, должны быть видны число строк `yjs_updates` и
сумма их байт у открытой заметки — без текста и без байтов правок.

Функционально хватает E3H-S1 (сессия и база). В очереди стори стоит после S2 и S3: она правит тот же
список, что S2, и читает открытую заметку, экран которой доделывают S2 и S3. Код предела и предикат
строки она не вызывает.

## User story

Как пользователь, я хочу, чтобы «Повторить» после сбоя базы либо правда открыло список, либо честно
сказало, что нужен перезапуск, и чтобы на приёмочной сборке было видно, сколько хвоста осталось у
открытой заметки, не вытаскивая её текст.

## Acceptance Criteria

**AC1**
**Given** `openAppDatabase` (`src/shared/lib/storage/db/openDatabase.ts`) запоминает отклонённый промис
до смерти процесса (`appDatabase ??=`),
**When** первый вызов отвергается временной ошибкой, действие повтора списка сбрасывает запомненный
отказ и зовёт открытие снова, и второй вызов разрешается базой,
**Then** список загружается, кнопка `notes-list-retry` не показывает тот же текст отказа,
**And** успешное соединение по-прежнему одно на процесс: сброс касается только отклонённого промиса,
не живой базы,
**And** тест не ходит в сеть и не открывает настоящий `expo-sqlite`: открыватель подменяется.

**AC2**
**Given** открытие бросает `SchemaNewerThanAppError` (схема новее приложения),
**When** список показывает ошибку,
**Then** текст прямо говорит, что нужен перезапуск процесса,
**And** нажатие не вызывает `openAppDatabase` повторно и не делает вид, что пробует то же самое,
**And** это не общий текст «не удалось загрузить» с рабочей кнопкой повтора.

**AC3**
**Given** служебный маршрут `app/dev-content.tsx` (уже выключен на release без
`EXPO_PUBLIC_DEV_CONTENT_ROUTE=1`),
**When** флаг сборки включён и есть открытая заметка (`setOpenNoteId`),
**Then** на экране два числа: `COUNT(*)` строк `yjs_updates` этой заметки и сумма `length(update)`,
с `testID` `dev-content-tail-rows` и `dev-content-tail-bytes`,
**And** нет текста заметки, нет байтов апдейта, нет base64, нет `noteId` в подписи числа (идентификатор
открытой заметки на экране не печатать — достаточно «открытая заметка»),
**And** эти байты не пишутся в `console`,
**And** если открытой заметки нет, экран говорит, что считать нечего, и не подставляет другую заметку,
**And** release-сборка без переменной по-прежнему уводит маршрут на главный экран.

**AC4**
**Given** в репозитории один пакет `com.sasaafanasienka.notespacesapp` и нет второго production id,
**When** смотрю, чем включается маршрут,
**Then** он включается флагом сборки, не именем пакета,
**And** тест-страж падает, если маршрут становится включённым только из-за `package` в `app.json`,
**And** постоянное `EXPO_PUBLIC_DEV_CONTENT_ROUTE=1` в коммит не входит: флаг ставится на сборку приёмки,
**And** нового application id эта стори не заводит.

**AC5**
**Given** release x86_64 и `emulator-5554`,
**When** сборка приёмки собрана с флагом, заметка открыта, на маршруте диагностики прочитаны числа,
**Then** числа записаны в `measurements.md` раздел `E3H.4` (команда, что на экране, без содержимого),
скриншот `evidence/E3H-S4-tail-counters.png`,
**And** установка только на `emulator-5554`.

**AC6**
**Given** гейты,
**When** запускаю проверки,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** `src/shared/api/transport.ts` без diff, `package.json` без новых и без снятых зависимостей,
**And** миграций и новых таблиц нет.

## Файлы/пути

- `src/shared/lib/storage/db/openDatabase.ts` — забыть отклонённый промис; живой синглтон не трогать
- `src/shared/lib/storage/db/__tests__/openAppDatabase.test.ts`
- `src/pages/notes-list/ui/NotesListPage.tsx`, `src/pages/notes-list/model/` — повтор либо честный текст
  про перезапуск (`notes-list-retry`)
- `app/dev-content.tsx` — две строки счётчиков хвоста открытой заметки
- `src/shared/lib/content/` — чтение `COUNT` и `SUM(length(update))` по note id открытой заметки, без
  выборки BLOB в JS, если сумма считается в SQL
- `app.json` — не добавлять второй package и не включать флаг навсегда
- `_bmad-output/implementation-artifacts/measurements.md` — `E3H.4`
- `_bmad-output/implementation-artifacts/evidence/E3H-S4-tail-counters.png`

## Проверка

```text
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run
npm run ci
npx vitest run src/shared/lib/storage/db/__tests__/openAppDatabase.test.ts
```

Сборка приёмки (флаг только в этой команде, не в файле репозитория), архитектура x86_64, установка на
`emulator-5554`. HTTP не нужен. Скриншот — `cmd /c "adb exec-out screencap -p > …"`.

## Вне объёма

Кракозябры `src/shared/api/transport.ts`. Снятие пакетов шаблона Expo. Засев тела, замер ping, страж
delete set (S5). Редактор, sync, purge, новые зависимости, правка контракта и spine. Показ содержимого
апдейта «для отладки». Отдельный production application id.

## Ссылки на AD

- AD-25 — одно соединение; повтор не плодит вторую живую базу.
- AD-39 — счётчики без содержимого, тикетов и текста.
- AD-45 — среда закреплена на сборке; служебный экран не включается именем пакета.
- AD-50 — страница списка не импортирует движок ради открытия базы: повтор идёт через уже существующую
  дверь списка.

## Задачи (чеклист)

- [x] Временный отказ открывается со второй попытки. Успешный синглтон не сбрасывается.
- [x] `SchemaNewerThanAppError`: текст про перезапуск, кнопка не зовёт открытие снова.
- [x] На `dev-content` — число строк и сумма байт открытой заметки, без содержимого и без note id.
- [x] Release без флага маршрут прячет. Флаг не закоммичен включённым.
- [x] Числа с `emulator-5554` в `E3H.4` и скриншот.
- [x] `transport.ts` и зависимости без diff. Гейты 0.
- [x] Коммит `feat(E3H-S4): …` делает разработчик стори.

## Отчёт по сборке

**Что изменено.** Повтор списка перестал биться в запомненный отказ открытия базы, терминальный
отказ «схема новее приложения» получил честный экран про перезапуск без кнопки, а служебный маршрут
на release показывает два числа хвоста открытой заметки без чтения содержимого.

- `src/shared/lib/storage/db/openDatabase.ts` — признак `appDatabaseRejected`; `openAppDatabase`
  запоминает исход через `then(ok, fail)`; новая `forgetRejectedAppDatabase()` очищает **только**
  отвергнутый промис (`pending` и живое соединение не трогает) и возвращает, был ли сброс. Ленивый
  импорт `expoDriver` и путь `openDatabase` не тронуты.
- `src/shared/lib/storage/db/driver.ts` — `isSchemaNewerThanAppError`: `instanceof` **или**
  `name === 'SchemaNewerThanAppError'` (класс переживает пересоздание модуля и границу чанка).
- `src/shared/lib/storage/index.ts` — два новых экспорта среза.
- `src/entities/note/model/types.ts` — `NotesListFailureKind = 'retry' | 'restart-required'`, поле
  `failureKind` в состоянии, пустое состояние; тип в публичном API среза.
- `src/entities/note/model/notesListState.ts` — `readFailureKind(error)`; действие `failed` несёт вид
  отказа; `firstRequested`/`pageLoaded` его снимают; `retry` на `restart-required` выходит рано (не
  зовёт ни сброс, ни открытие), а на первом отказе сначала забывает отказ и потом читает; новая
  `createWorkspaceNotesList(workspaceId)` — сборка списка с настоящими точками чтения и портом
  сброса.
- `src/entities/note/model/useNotesList.ts` — стал тонкой привязкой: мемоизирует
  `createWorkspaceNotesList`, своих обращений к хранилищу больше не держит.
- `src/pages/notes-list/model/screenState.ts` — вход `listFailureKind`, вид `restart-required`
  (`canRetry: false`), тексты `NOTES_LIST_RESTART_TITLE`/`NOTES_LIST_RESTART_MESSAGE` («Нужен
  перезапуск процесса… Повтор не поможет, данные в базе останутся»).
- `src/pages/notes-list/ui/NotesListPage.tsx` — ветка `restart-required`: `NotesListError` без
  `onRetry`, `testID="notes-list-restart-required"`; баннер обновления проекции на этом виде скрыт.
- `src/shared/lib/content/tail/tailCounters.ts` — `readTailCounters(driver, noteId)` одним
  `SELECT COUNT(*), COALESCE(SUM(length("update")), 0)` (BLOB'ы в JS не выбираются) и
  `resolveTailCountersView` (`no-open-note` | `counters` — две строки ровно из чисел | `error`).
- `src/shared/lib/content/index.ts` — экспорт счётчиков и их представления.
- `app/dev-content.tsx` — секция «Хвост открытой заметки»: опрос раз в секунду, `openNoteId` из
  `getContentBudgetState()`, `openAppDatabase()` + `readTailCounters`, два `Text` с `testID`
  `dev-content-tail-rows` и `dev-content-tail-bytes`; без открытой заметки — «Открытой заметки нет —
  считать нечего» (`dev-content-tail-empty`), без чисел; `console` не используется. Экран получил
  `ScrollView`, секция хвоста стоит первой.
- Тесты: `openAppDatabase.test.ts` переписан (7 тестов, свежий модуль на тест); новый
  `notesListRetry.test.ts` (2) — список собирается той же `createWorkspaceNotesList`, что в
  приложении; `notesListState.test.ts` (+4); `useNotesList.test.ts` (+3); `screenState.test.ts` (+3,
  перебор 384 комбинаций); новый `tailCounters.test.ts` (8); новый `devContentRoute.test.ts` (7);
  `notesRepository.test.ts` (список экспортов среза); новый helper `src/test/fakeExpoSqlite.ts`.
- Evidence: `measurements.md` § `E3H.4`, `evidence/E3H-S4-tail-counters.png`,
  `evidence/E3H-S4-dev-route-hidden.png`; одна запись в `deferred-work.md`.

**Старые ожидания.** (1) `openAppDatabase.test.ts` переписан по форме, но не по смыслу: каждый тест
теперь грузит срез заново (`vi.resetModules()`), иначе модульный синглтон общий на файл и сценарий
«отказ → сброс → успех» невоспроизводим; прежние утверждения сохранены (тот же экземпляр,
`schemaVersion = 3`, node-драйвера нет в публичном API). (2) `notesRepository.test.ts` — в списке
экспортов storage появились `forgetRejectedAppDatabase` и `isSchemaNewerThanAppError`. (3)
`notesListState.test.ts` — начальное состояние теперь с `failureKind: null`. (4)
`screenState.test.ts` — комбинаций стало 384 вместо 128 (добавлен вид отказа), в набор видов вошёл
`restart-required`, проверка «повтор только у двух видов» уточнена, добавлен инвариант «вид
`restart-required` только при `error` + этом виде отказа». (5) `useNotesList.test.ts` — `failures`
фейкового репозитория расширены до `unknown` (чтобы бросить настоящий `SchemaNewerThanAppError`),
`createController` принимает порт сброса. (6) `useNotesList.ts` — два локальных загрузчика переехали
в `createWorkspaceNotesList`, поведение хука прежнее.

**Числа гейтов.** `npx tsc --noEmit` — 0; `npx oxlint` — 0 (293 файла); `npx steiger ./src` — 0;
`npx vitest run` — 0, `Test Files 99 passed (99)`, `Tests 1134 passed (1134)`; `npm run ci` — 0;
точечный `npx vitest run src/shared/lib/storage/db/__tests__/openAppDatabase.test.ts` — 0 (7/7).
`contracts/`, spine, `src/shared/api/transport.ts`, `package.json` и `app.json` без diff; миграций
и новых таблиц нет; backoff 250…30 000 и ping 25 000 не менялись.

**Evidence.** Release x86_64 с `EXPO_PUBLIC_DEV_CONTENT_ROUTE=1` только в командной строке сборки,
установка на `emulator-5554`. На экране `/dev-content` при открытой заметке: **31** строка и
**3594** байта (`uiautomator dump`: `resource-id=dev-content-tail-rows` / `dev-content-tail-bytes`);
без флага отдельная сборка уводит маршрут на главный экран. Скриншоты:
`evidence/E3H-S4-tail-counters.png`, `evidence/E3H-S4-dev-route-hidden.png`; команды, числа и
оговорка про кэш бандла — в `measurements.md` § `E3H.4`.

**Отклонения.** (1) Ревью этого прохода выполнено тремя линзами в самой сессии: подагентов на этой
глубине нет, поэтому `blind-hunter`, `edge-case-hunter` и `verification-gap` применены вручную к diff
от `baseline_commit`; триаж — в спеке. По итогам два патча (проводка списка вынесена в
`createWorkspaceNotesList`, чтобы её проверял тест; исправлен абзац в `measurements.md`, где
смешивались два прогона) и одна запись в `deferred-work.md` (разметка `restart-required` в странице
без рендерера). (2) `dev-content` получил `ScrollView`, а секция хвоста поставлена первой: на первой
сборке приёмки второе число уходило за нижний край экрана (строка `dev-content-tail-rows` была на
y=2410). (3) Проверка «release без флага» с первого раза была недействительной: Gradle переиспользовал
бандл, собранный с флагом (`EXPO_PUBLIC_DEV_CONTENT_ROUTE` не вход задачи бандла). После удаления
`index.android.bundle` и повторной сборки без переменной маршрут действительно уводит на главный
экран; это записано в `measurements.md`. (4) Счётчики на устройстве ненулевые (31/3594), потому что
компакция по DV удаляет только подтверждённые строки; значения живые и меняются между прогонами
(29 → 31), что и зафиксировано.

**Открытые вопросы.** Нет. Закрыт пункт, висевший в `deferred-work.md` с E1-S6 («Повторить» не
помогает, если упало открытие базы).

