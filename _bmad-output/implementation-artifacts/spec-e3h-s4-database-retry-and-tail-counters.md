---
title: 'E3H-S4: честный повтор открытия базы и счётчики хвоста'
type: 'bugfix'
created: '2026-11-13'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: 88f94130d6b70dfcc2186ec211c622a746c66ed7
context:
  - '{project-root}/_bmad-output/implementation-artifacts/epic-3-hardening/stories/E3H-S4-database-retry-and-tail-counters.md'
  - '{project-root}/_bmad-output/implementation-artifacts/epic-3-hardening-context.md'
  - '{project-root}/_bmad-output/planning-artifacts/epic-3-hardening/epics.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** `openAppDatabase` кэширует не только соединение, но и отказ (`appDatabase ??=`), поэтому «Повторить» на списке второй раз получает тот же rejected-промис: список навсегда остаётся с ошибкой до перезапуска процесса, даже если сбой был временным. Отдельно: `SchemaNewerThanAppError` показывается как общий отказ чтения с рабочей кнопкой повтора, хотя повторять нечего, а на release-сборке снаружи не видно, сколько хвоста `yjs_updates` осталось у открытой заметки.

**Approach:** хранилище получает узкую операцию «забыть запомненный отказ» — она очищает переменную только если промис уже отвергнут, живой синглтон не трогает, поэтому успешное соединение по-прежнему одно на процесс. Повтор списка (`retry` контроллера в `entities/note`) сначала забывает отказ, затем читает снова; отказ «схема новее приложения» даёт отдельный вид экрана с текстом про перезапуск процесса и без кнопки повтора — повтор отвергается и не зовёт открытие. Служебный маршрут `app/dev-content.tsx` под флагом сборки показывает у открытой заметки только два числа: `COUNT(*)` строк `yjs_updates` и `SUM(length(update))`, без текста, байтов, base64 и `noteId`.

## Boundaries & Constraints

**Always:** AD-25 (одно соединение; сбрасывается только отказ), AD-39 (никакого текста заметки, байтов апдейта, base64, `noteId`, тикетов и токенов — ни на экране, ни в `console`), AD-45 (маршрут включается флагом сборки, не именем пакета), AD-50 (`pages` не импортирует `shared/lib`; повтор идёт дверью списка в `entities/note`). Числа хвоста считает SQL (`COUNT`/`SUM(length("update"))`), BLOB в JS не выбирается. Флаг `EXPO_PUBLIC_DEV_CONTENT_ROUTE=1` — только в командной строке сборки приёмки, в коммит включённым не входит. Backoff 250…30 000, ping 25 000, миграции и таблицы не меняются. Гейты: `tsc --noEmit`, `oxlint`, `steiger ./src`, `vitest run`, `npm run ci` — 0.

**Never:** `contracts/`, `ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts`, `package.json` (ни новых, ни снятых зависимостей), NetInfo, второй application id, правка `package` в `app.json`, тесты с сетью (fetch/WebSocket бросают), настоящий `expo-sqlite` в тестах. S5, редактор, sync, purge, засев, замер ping, кракозябры `transport.ts`, снятие пакетов шаблона.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Временный отказ, повтор | промис открытия отвергнут; живой базы нет | `forgetRejectedAppDatabase()` → `true`, следующий `openAppDatabase()` открывает заново | N/A |
| Живое соединение | промис разрешён | «забыть» → `false`, повторный `openAppDatabase()` даёт тот же экземпляр | N/A |
| Ничего не открывали | `undefined` | «забыть» → `false`, открытия не происходит | N/A |
| Схема новее | открытие бросило `SchemaNewerThanAppError` | вид `restart-required`: текст про перезапуск процесса, кнопки нет, `retry` не зовёт открытие | не общий текст «не удалось загрузить» |
| Список после повтора | первый `loadFirst` упал, второй открывается | `status` не `error`, `error` пуст, тот же текст отказа не показывается | N/A |
| Хвост открытой заметки | `setOpenNoteId` задан, строки есть/нет | два числа: `dev-content-tail-rows`, `dev-content-tail-bytes` | пустой хвост — «0» и «0» |
| Открытой заметки нет | `openNoteId === null` | экран говорит «считать нечего», числа не показываются, другая заметка не подставляется | N/A |

</frozen-after-approval>

## Code Map

- `src/shared/lib/storage/db/openDatabase.ts` — модульные `appDatabase` и признак «промис отвергнут»; `openAppDatabase` заворачивает `openApplicationDatabase()` в `then(ok, fail)` и запоминает исход. Новая `forgetRejectedAppDatabase(): boolean` очищает переменную только при отвергнутом промисе (не при `pending`/живом), ленивый импорт `expoDriver` и путь `openDatabase` не трогать.
- `src/shared/lib/storage/db/driver.ts` — рядом с классом `SchemaNewerThanAppError` новый предикат `isSchemaNewerThanAppError(value)`: `instanceof` ИЛИ `name === 'SchemaNewerThanAppError'` (класс переживает пересоздание модуля в тестах и бандл).
- `src/shared/lib/storage/index.ts` — экспорт `forgetRejectedAppDatabase`, `isSchemaNewerThanAppError`.
- `src/shared/lib/storage/db/__tests__/openAppDatabase.test.ts` — существующий `vi.mock('expo-sqlite')` поверх `node:sqlite` сохраняется; тесты переезжают на `vi.resetModules()` + динамический импорт среза (иначе модульный синглтон один на файл). Новые сценарии AC1/AC2 + сценарий «список загружается после повтора» через `createNotesListController`.
- `src/entities/note/model/types.ts` — `NotesListFailureKind = 'retry' | 'restart-required'`; поле `failureKind` в `NotesListState`; `EMPTY_NOTES_LIST_STATE.failureKind = null`; тип в публичном API среза.
- `src/entities/note/model/notesListState.ts` — действие `failed` несёт `failureKind` (по умолчанию `retry`); `firstRequested`/`pageLoaded` сбрасывают в `null`; новый `readFailureKind(error)` через `isSchemaNewerThanAppError`; в опциях контроллера `forgetRejectedDatabase?: () => void` (по умолчанию — нет); `retry` выходит рано при `restart-required`, а при пустом списке сначала забывает отказ и только потом читает.
- `src/entities/note/model/useNotesList.ts` — в `createNotesListController` передаётся `forgetRejectedDatabase: forgetRejectedAppDatabase`; другой логики не добавлять (AD-50: страница движок не импортирует).
- `src/pages/notes-list/model/screenState.ts` — вход `listFailureKind?: NotesListFailureKind | null`; новый вид `restart-required` (только при `listStatus === 'error'` и этом виде отказа), `canRetry: false`; экспортируемые тексты `NOTES_LIST_RESTART_TITLE`/`NOTES_LIST_RESTART_MESSAGE` («…закройте приложение полностью и запустите снова»).
- `src/pages/notes-list/ui/NotesListPage.tsx` — `screen.kind === 'restart-required'` рисует `NotesListError` без `onRetry` с `testID="notes-list-restart-required"`; ветка `error` с `notes-list-retry` остаётся для повторяемых отказов.
- `src/shared/lib/content/tail/tailCounters.ts` — новый: `readTailCounters(driver, noteId)` → `{ rows, bytes }` одним `SELECT COUNT(*) … COALESCE(SUM(length("update")),0) … WHERE note_id = ?` (без выбора BLOB) и `describeTailCounters({ openNoteId, counters, failed })` → `no-open-note` | `counters` (две строки из чисел) | `error`. Текстов заметок и id не возвращает.
- `app/dev-content.tsx` — секция «Хвост открытой заметки»: опрос раз в секунду, `openNoteId` из `getContentBudgetState()`, `openAppDatabase()` + `readTailCounters`; `Text testID="dev-content-tail-rows"` и `testID="dev-content-tail-bytes"`; при отсутствии открытой заметки — сообщение, чисел нет; `console` не использовать.
- `src/test/__tests__/devContentRoute.test.ts` — страж: `app.json` содержит ровно один `package`; в `app.json` нет `EXPO_PUBLIC_DEV_CONTENT_ROUTE`; включение маршрута в `app/dev-content.tsx` не смотрит на `package`/`applicationId`; источник не пишет в `console` и содержит оба `testID`.
- Не менять: `contracts/`, spine, `transport.ts`, `package.json`, миграции, `src/shared/lib/realtime/*`, `noteSession`, `useOpenNote`, `src/shared/lib/content/budget/*`.

## Tasks & Acceptance

**Execution:**
- [x] `src/shared/lib/storage/db/openDatabase.ts` — забыть только отвергнутый промис — AC1
- [x] `src/shared/lib/storage/db/driver.ts`, `src/shared/lib/storage/index.ts` — предикат и экспорт — AC2
- [x] `src/entities/note/model/{types,notesListState,useNotesList}.ts` — вид отказа, честный `retry` — AC1, AC2
- [x] `src/pages/notes-list/model/screenState.ts`, `ui/NotesListPage.tsx` — вид `restart-required` без повтора — AC2
- [x] `src/shared/lib/content/tail/tailCounters.ts` + `content/index.ts` — два числа по открытой заметке — AC3
- [x] `app/dev-content.tsx` — секция счётчиков — AC3
- [x] тесты: `openAppDatabase.test.ts`, `notesListState.test.ts`, `useNotesList.test.ts`, `screenState.test.ts`, `tailCounters.test.ts`, `devContentRoute.test.ts` — AC1–AC4
- [x] `measurements.md` § `E3H.4` + `evidence/E3H-S4-tail-counters.png` с `emulator-5554` — AC5
- [x] гейты 0 — AC6

**Acceptance Criteria:**
- Given первый `openAppDatabase` отвергнут временной ошибкой, when повтор списка сбрасывает запомненный отказ и зовёт открытие снова, then второй вызов разрешается базой, список загружается, тот же текст отказа не показывается; успешное соединение одно на процесс.
- Given открытие бросило `SchemaNewerThanAppError`, when список показывает ошибку, then текст прямо говорит про перезапуск процесса, кнопки повтора нет, `openAppDatabase` повторно не вызывается.
- Given флаг сборки включён и открыта заметка, when смотрю `dev-content`, then два числа с `testID` `dev-content-tail-rows`/`dev-content-tail-bytes`, без текста, байтов, base64 и `noteId`; открытой заметки нет — «считать нечего», другая не подставляется; без флага release уводит на главный экран.
- Given гейты, when они запущены, then код 0, `transport.ts` и `package.json` без diff, миграций нет.
- Given release x86_64 и `emulator-5554`, when числа прочитаны, then они в `measurements.md` § `E3H.4` и на скриншоте `evidence/E3H-S4-tail-counters.png`; установка только на `emulator-5554`.

## Implementation Notes

- Решение (не расширяет объём): у `restart-required` кнопки нет вовсе, а не «есть, но ничего не делает» — AC2 запрещает притворяться повтором. `retry` контроллера дополнительно выходит рано, чтобы отсутствие кнопки не было единственной защитой.
- Решение: текст про перезапуск — русский, статический, без технических `schemaVersion`/`supportedVersion` (числа схемы пользователю ничего не дают, а AD-39 требует не тащить диагностику в UI).
- Решение: `failureKind` — отдельное поле состояния, а не новый `NotesListStatus`: четыре состояния списка закреплены E1-S6, а вид отказа — свойство ошибки.
- Сценарий «повтор списка читает базу» вынесен в `src/entities/note/model/__tests__/notesListRetry.test.ts`: Steiger (`fsd/forbidden-imports`) запрещает `shared` импортировать `entities`, а дверь повтора живёт в `entities/note` (AD-50). Подменённый открыватель общий — `src/test/fakeExpoSqlite.ts`.
- `app/dev-content.tsx` получил `ScrollView` и порядок «хвост первым»: на первой сборке приёмки второе число уходило за нижний край экрана (строка `dev-content-tail-rows` была на y=2410).
- Проверка «release без флага» потребовала удалить кэш бандла: `EXPO_PUBLIC_DEV_CONTENT_ROUTE` не является входом задачи `createBundleReleaseJsAndAssets`, и первая сборка без переменной переиспользовала бандл с флагом. Подробности — в `measurements.md` § `E3H.4`.
- Патч ревью: сборка списка вынесена в `createWorkspaceNotesList` (`src/entities/note/model/notesListState.ts`), `useNotesList` только мемоизирует её. Иначе проводку «повтор забывает запомненный отказ» проверяла копия в тесте, и удаление аргумента из хука оставалось зелёным; теперь `notesListRetry.test.ts` проходит через ту же функцию, что приложение.

## Spec Change Log

## Review Triage Log

Ревью шло тремя линзами в этой же сессии: подагентов на этой глубине нет (делегирование исчерпано), поэтому линзы применены вручную к diff от `baseline_commit` (`blind-hunter` — 10 находок при N = min(floor(sqrt(109.6 КБ) + 1), 10) = 10; `edge-case-hunter` — обход ветвей по diff; `verification-gap` — трассировка до потребителей и чтение тестов). Отклонение записано в отчёте стори.

- `false` — «`appDatabaseRejected` — второе состояние промиса и может разъехаться с ним». Переменную присваивает только `openAppDatabase` в том же выражении, что и `appDatabase`, и только `forgetRejectedAppDatabase` её сбрасывает вместе с промисом; других писателей в репозитории нет.
- `false` — «повтор зовёт `forgetRejectedDatabase` и для отказов не про открытие базы». Операция — no-op, пока промис не отвергнут (`forgetRejectedAppDatabase` возвращает `false`), поэтому лишний вызов ничего не меняет; это записано в комментарии контроллера.
- `false` — «после `restart-required` рост версии проекции всё равно зовёт `openAppDatabase`». Он возвращает тот же запомненный rejected-промис: нового открытия нет, свойство AC2 «не открывать повторно» держится и там.
- `low`, reject — гонка чтений в `app/dev-content.tsx`: интервал не ждёт предыдущего чтения, и два `SELECT` могут идти одновременно. Служебный экран, числа остаются числами, последняя запись побеждает; страж (флаг «в полёте») — усложнение ради сценария, которого пользователь не встречает.
- `low`, reject — `toCount` зажимает отрицательный/`NaN` агрегат в 0. Значение достижимо только при испорченной строке, а показывать на экране `NaN` хуже, чем 0.
- `low`, reject — `catch` в `app/dev-content.tsx` не печатает причину. Печатать её нельзя: в тексте ошибки SQL, а AD-39 запрещает диагностику контента в UI и логе; «не удалось прочитать» — честный ответ служебного экрана.
- `low`, reject — `listFailureKind` необязателен, и забытый аргумент молча понижает терминальный отказ до повторяемого. Единственный вызывающий — `NotesListPage`, и он передаёт поле; сделать его обязательным значит править сигнатуру ради гипотетического второго вызывающего.
- `low`, reject — тесты `openAppDatabase.test.ts`/`notesListRetry.test.ts` не закрывают `:memory:`-базы. Две базы на прогон, ресурс освобождает процесс; закрытие потребовало бы доступа к внутреннему singleton'у.
- `low`, reject — страж `devContentRoute.test.ts` сверяет исходный текст и ломается от переформатирования. Это единственный доступный способ проверить сборку маршрута без рендерера; в репозитории он уже принят (`dependencies.test.ts`, скан лимитов S3).
- `medium`, patch — в `measurements.md` § `E3H.4` строка «29 строк до открытия заметки и 31 после» смешивала два прогона: 29 и 31 — это два чтения на сборке с флагом, между которыми заметка открывалась заново. Абзац переписан: числа названы двумя прогонами, причина расхождения — новыми апдейтами.
- `medium`, patch (verification-gap) — проводка «повтор забывает отказ» в `useNotesList` не проверялась: тест собирал контроллер своей копией, поэтому удаление `forgetRejectedDatabase` из хука осталось бы зелёным. Патч: сборка списка вынесена в `createWorkspaceNotesList` (`notesListState.ts`), хук зовёт её, а `notesListRetry.test.ts` проходит через неё — сломанная проводка теперь роняет тест (без сброса второй `openDatabaseAsync` не случился бы, список остался бы в ошибке).
- `low`, defer (verification-gap) — проводка `listFailureKind` и разметка вида `restart-required` в `NotesListPage.tsx` не покрыты тестом: рендерера в стеке нет. Запись в `deferred-work.md`, как и такой же разрыв S3.

## Verification

**Commands:**
- `npx tsc --noEmit` -- expected: 0
- `npx oxlint` -- expected: 0
- `npx steiger ./src` -- expected: 0
- `npx vitest run` -- expected: 0
- `npm run ci` -- expected: 0
- `npx vitest run src/shared/lib/storage/db/__tests__/openAppDatabase.test.ts` -- expected: 0
