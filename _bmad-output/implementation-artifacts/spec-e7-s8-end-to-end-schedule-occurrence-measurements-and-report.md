---
title: 'E7-S8 — Сквозной сценарий расписания и occurrence, раздел [E7] и отчёт эпика'
type: 'feature'
created: '2026-11-15'
status: 'done'
baseline_commit: '66cfc1edbf0a021f7180edbab3a74272d7ca6840'
route: 'dispatch'
review_loop_iteration: 0
context:
  - '_bmad-output/planning-artifacts/epic-7-schedules/epics.md'
  - '_bmad-output/implementation-artifacts/epic-7-context.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** эпик доказан по частям (S1–S7, каждый своим тестом), но ни одного прогона, который проходит
все четыре поверхности подряд — команды расписания, потребление из pull, окно occurrence, overlay
чек-листа — на настоящей SQLite нет. Без такого прогона приёмка эпика опирается на описание, а не на
доказательство, и следующий эпик не находит ни числа, сколько это стоит, ни честного перечня того, что
эпик не доказывает.

**Approach:** один сквозной сценарий в `src/test/epic7` из восьми шагов AC1 стори, каждый шаг — с
утверждением; поверх него строка `[E7] {…}` с числами (страницы, батчи, команды по типам, результаты,
тикеты, компакции, ключи overlay, медиана времени пяти повторов). Числа переезжают в § `[E7]`
`measurements.md` перед § `E4` и в новый `epic-7-schedules-final-report.md`. Продуктовый код не меняется:
если сценарий не проходит, это дефект сценария или находка для отчёта, а не повод править движок.

## Boundaries & Constraints

**Always:** даты и id occurrence — серверные данные из фикстуры (AD-14), `localDate` сравнивается как
строка побайтово; «сегодня» считается только `Intl` в зоне серии (AD-40) и в этом сценарии не считается
вовсе; окно пишет той же транзакционной функцией движка, что и страница (AR8); команды ставятся только
существующими `putSchedule`/`deleteSchedule`/`setOccurrenceStatus`/`toggleOccurrenceItem`; порядок и
единственность — существующим `createSyncSession` (AD-30); компакция — только
`compactWithDurableStateVector` по DV текущего прогона (AD-34 + Q1); в stdout и в документы — только
длины, счётчики, коды и время (AD-39); `measurements.md` дополняется, старые разделы не переписываются.

**Never:** править `contracts/`, `ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts`, `src/protocol/`,
`package.json`, миграции, `outbox/*`, движки `sync/{pull,push,session,changes,occurrences,schedules}.ts`,
`compactWithDurableStateVector`; ослаблять порядок AD-30, критерий AD-34/Q1, лимиты и коды закрытия;
считать даты повторения, строить `occ:v1:` в продукте, парсить `localDate` в `Date`; печатать текст
пункта, `checklistState`, payload, base64, тикеты, токены; закрывать словами чужие долги (Q2, вариант B,
R6, awareness, R2–R4, Q16-хвост, напоминания); добавлять зависимости.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Создание расписания | `TEXT` в проекции, `notes.version = 1`, расписания нет | `PUT_SCHEDULE` с `baseSchedule: null`, `noteBaseVersion: 1`; строки `schedules` нет | — |
| Подтверждение | push `APPLIED`, pull `SCHEDULE_UPSERT` + `NOTE_UPSERT.schedule` | `schedules` 1 строка, `Note.version` 2, `raw_json.schedule` есть | — |
| Замена | подтверждённое расписание, `Note.version = 2` | `PUT_SCHEDULE` с `baseSchedule` = подтверждённое, `noteBaseVersion: 2`; после pull `generation` 2 | — |
| Окно | `GET /notes/{id}/occurrences?from&to`, 2 элемента | обе строки в `occurrences`, `localDate` — байты сервера; курсор не сдвинут | — |
| Пропуск | `ACTIVE`, `occurrences.version` 1 | `PATCH_OCCURRENCE` c `baseVersion: 1`; после `OCCURRENCE_UPSERT` `SKIPPED`, `version` 2, `localDate` тот же | — |
| Overlay | `CHECKLIST` + `RECURRING`, 3 пункта | полная карта `checklistState`, документ и `yjs_updates` байт-в-байт | — |
| Повторная отправка | тот же `commandId`, ответ `duplicate: true` | байты запроса совпадают, `outbox.state = APPLIED`, версия проекции не растёт дважды | — |
| Отказ одной команды | батч из 2 команд: `APPLIED` + `422` | `APPLIED` применён, `REJECTED` терминален, `schedules` не изменился, `problem.code` как есть | AD-38 |
| Компакция | DV этого прогона, хвост со строкой только delete set | `compacted: true`, DS-строка остаётся `acked = 0`, повторный DV — `ALREADY_COMPACTED` | — |
| Пустой прогон | команд нет | push не делает батча, `phases` всё равно полный | — |

</frozen-after-approval>

## Code Map

- `src/shared/lib/sync/session.ts:394` — `createSyncSession`: порядок `pull-initial-snapshot → push → pull →
  tickets → yjs-exchange → compaction`, счётчики прогона. Не меняется; сценарий читает `phases` и числа.
- `src/shared/lib/sync/pull.ts:571` `createPullRunner`, `push.ts:448` `createPushRunner` — настоящие движки
  S3/S4; сценарий их не подменяет.
- `src/shared/lib/sync/schedules.ts:379` `putSchedule`, `:429` `deleteSchedule`; `occurrences.ts:330`
  `setOccurrenceStatus`, `:369` `toggleOccurrenceItem` — единственный вход команд.
- `src/shared/lib/sync/changes.ts:814` `applyScheduleUpsert`, `:841` `applyOccurrenceUpsert`, `:893`
  `applyOccurrenceUpsertsInTransaction` — путь записи страницы и окна.
- `src/entities/occurrence/model/occurrenceWindow.ts:319` `createAppOccurrenceWindow` — окно как транспорт
  (один GET + общая транзакционная запись), без второго пути.
- `src/shared/lib/content/index.ts:276` `compactWithDurableStateVector` (порт компакции; нужен
  `openDatabase`), `:249` `commitLocalUpdate` (засев хвоста), `:118` `openNoteDocument`, `:166`
  `readChecklistItems`.
- `src/shared/api/__tests__/fakeTransport.ts` — сценарный транспорт; `FakeStep` включает `fail`/`hang`.
- `src/test/database.ts` — `openTestDatabase()`: настоящая SQLite во временном каталоге.
- `src/shared/lib/sync/__tests__/pullSupport.ts:246` `scheduleUpsertChange`, `:289` `occurrenceUpsertChange`,
  `:383` `pullPage`, `:402` `pullResponse`, `:411` `problemStep`; `__tests__/pushSupport.ts:104`
  `appliedResult`, `:139` `rejectedResult`, `:159` `pushResponse` — формы контракта, переиспользуются,
  а не переписываются.
- `src/shared/lib/sync/outbox/__tests__/support.ts:51` `commandIds()` — детерминированные `commandId`;
  `src/shared/lib/sync/outbox` — `markInFlight`, `readRows`, состояния.
- `src/test/__tests__/occurrenceBoundary.test.ts`, `scheduleBoundary.test.ts` — образец статического
  стража (обход `src`, `importsOf`, анти-вакуумные проверки).
- Не менять: `contracts/`, спина, `transport.ts`, `src/protocol/`, `package.json`, миграции,
  `sync/{pull,push,session,changes,purge}.ts`, `outbox/*`, `content/compaction/*`.

## Tasks & Acceptance

**Execution:**

- [ ] `src/test/epic7/support.ts` — фикстура сценария: пользователь, workspace, `TEXT` и `CHECKLIST` в
      проекции через pull, настоящий хвост `CHECKLIST` (структуры + строка только delete set), DV,
      фейковый сервер (`SCHEDULE_UPSERT`/`OCCURRENCE_UPSERT`/окно), порты сессии, детерминированные
      `commandId` — всё остальное повторяло бы три фикстуры S3/S4/S7.
- [ ] `src/test/epic7/endToEnd.test.ts` — восемь шагов AC1 по порядку, утверждение на каждом шаге,
      `localDate` побайтово на всех переходах, «проекция не опережает подтверждение», трасса AD-30,
      duplicate/REJECTED, компакция по DV — одна группа, один прогон.
- [ ] Числа и строка `[E7] {…}`: пять повторов сценария на свежих базах, геометрия сверяется между
      повторами, время — медиана; печатаются только счётчики, коды и время.
- [ ] `src/test/__tests__/epic7Boundaries.test.ts` — страж эпика: `occ:v1:` только в тестах, ни одного
      `Date.parse`/`new Date(`/`toISOString` в путях `localDate`, ни одной календарной библиотеки,
      `pages`/`widgets` без `shared/lib`, `heroui-native`/hex/`StyleSheet.create` только в `shared/ui`.
- [ ] `_bmad-output/implementation-artifacts/measurements.md` — § `[E7]` перед § `E4`: стенд, дословная
      команда, таблица чисел, «что этот раздел не доказывает»; 0 удалений по `git diff --numstat`.
- [ ] `_bmad-output/implementation-artifacts/epic-7-schedules-final-report.md` — стори и коммиты, что
      доказано и чем, числа, переписанные ожидания, честный перечень «не доказывает», открытые вопросы.
- [ ] `_bmad-output/implementation-artifacts/evidence/E7-gates.txt` — вывод гейтов.
- [ ] Гейты 0; границы без diff; один коммит `feat(E7-S8): …`.

**Acceptance Criteria:**

- Given `TEXT`-заметка в проекции, when `putSchedule` ставится, then команда `PUT_SCHEDULE` с
  `baseSchedule: null` и `noteBaseVersion` из проекции, а строка `schedules` появляется только после
  `SCHEDULE_UPSERT`/`NOTE_UPSERT.schedule` и `Note.version` растёт ровно на доставку.
- Given подтверждённое расписание, when `putSchedule` повторяется, then `baseSchedule` — подтверждённое
  значение, `noteBaseVersion` — новая версия заметки, а после pull `generation` расписания растёт.
- Given окно `GET /notes/{id}/occurrences?from&to` и страница pull, then строки `occurrences` появляются
  с серверными `id`, `localDate` не меняется ни на одном переходе (побайтово), курсор окно не двигает.
- Given `ACTIVE`, when `setOccurrenceStatus('SKIPPED')`, then `PATCH_OCCURRENCE` с `baseVersion` occurrence,
  `status` в проекции меняется только после `OCCURRENCE_UPSERT`, `version` растёт, `localDate` тот же.
- Given `CHECKLIST` + `RECURRING`, when `toggleOccurrenceItem`, then `changes.checklistState` — полная карта,
  документ и `yjs_updates` не изменились ни на байт, ключей overlay ровно один.
- Given сессия, then трасса `pull (snapshot без курсора) → push → pull → tickets → yjs-exchange →
  compaction`, `pushBatches ≤ 1` и `pulls` не перекрываются, компакция — по DV этого прогона,
  DS-строка `acked = 0`.
- Given повторная отправка и отказ, then `duplicate: true` даёт те же байты и не второй эффект,
  `REJECTED` одного шага не мешает `APPLIED` другого и не меняет проекцию.
- Given полный прогон, then `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`,
  `npm run ci` — 0; `git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts
  src/protocol package.json` пуст.

## Implementation Notes

**Что сделано.** Эпик доказан одним прогоном: команды расписания, потребление из pull, окно
occurrence и overlay чек-листа прошли подряд на настоящей SQLite и настоящем `Y.Doc`, и вместе
с ними появились число (§ `[E7]`) и отчёт эпика. Продуктовый код не менялся — сценарий собран
существующими движками, и любая его поломка была бы находкой, а не поводом править движок.

- `src/test/epic7/support.ts` — фикстура: пользователь, личный workspace, `TEXT` и `CHECKLIST` в
  проекции через pull, хвост `CHECKLIST` из двух строк (`commitLocalUpdate`: структуры и чистое
  удаление), DV из этого документа, настоящий клиент поверх `FakeTransport`, окно двумя
  контрактными половинами (`listNoteOccurrences` + `applyOccurrenceUpsertsInTransaction`), порты
  `createSyncSession` с боевыми `createPushRunner`/`createPullRunner` и компакцией
  `compactWithDurableStateVector` по DV прогона. Формы изменений переиспользованы из
  `pullSupport`/`pushSupport`, `commandId` — детерминированные (`commandIds()`).
- `src/test/epic7/endToEnd.test.ts` — восемь шагов AC1 по порядку плюс повтор с `duplicate` и
  батч `APPLIED` + `REJECTED`; общая проверка формы прогона (порядок AD-30, один push, полный
  `phases`, ни одного невостребованного шага транспорта); пять повторов внутри теста, геометрия
  сверяется, время — медиана, в stdout одна строка `[E7] {…}`.
- `src/test/__tests__/epic7Boundaries.test.ts` — страж эпика: `occ:v1:` только в тестах, даты не
  разбираются в путях `localDate`, календарных библиотек нет, `pages`/`widgets` без
  `shared/lib`, кит/hex/`StyleSheet.create` только в `shared/ui` и `config`, сценарий собирается
  движком, § `[E7]` стоит перед § `E4` и прежние разделы на месте.
- `measurements.md` — § `[E7]` перед § `E4` (97 добавленных, 0 удалений).
- `epic-7-schedules-final-report.md`, `evidence/E7-gates.txt` — отчёт эпика и дословный вывод
  гейтов.

**Решения по ходу.**

1. **Окно — двумя половинами, а не контроллером.** Баррель `entities/occurrence` ре-экспортирует
   UI и тянет React Native, которого в node-тесте нет (`Flow is not supported`). Шаг (5) зовёт
   `client.listNoteOccurrences` + `applyOccurrenceUpsertsInTransaction` — ровно те две половины,
   из которых собран `createAppOccurrenceWindow` (E7-S6); композицию стережёт
   `occurrenceBoundary`, поведение окна — тесты E7-S6. Проверяемое свойство сохранено.
2. **Пять повторов в одном тесте.** AC3 требует одну строку `[E7]` и медиану по пяти повторам;
   пять отдельных тестов дали бы либо пять строк, либо необходимость склеивать вывод. Геометрия
   сверяется между повторами `toEqual` без `durationMs`.
3. **`duplicate` смоделирован обрывом сети** (`{fail:'network'}` + `duplicate: true`): тот же
   батч ушёл второй раз по политике повтора push-движка. Это повтор одной попытки, а не второй
   push за прогон; байты двух тел совпали побайтово.
4. **Компакция в каждой сессии.** DV приходит в каждом прогоне (как сервер шлёт его на каждый
   апдейт): 8 вызовов, с работой 1, остальные `ALREADY_COMPACTED`, DS-строка `acked = 0`.
5. **Лимиты не переизмерялись.** Их пины живут в `src/protocol/__tests__/limits.test.ts`,
   `shared/lib/realtime/__tests__/{backoff,boundaries}.test.ts` и зелёные; `src/protocol/` без
   diff. Второй литерал в сценарий не добавлен.
6. **`deferred-work.md` не менялся:** долги чужих эпиков перечислены в отчёте как открытые, а не
   «попутно закрытые».

## Spec Change Log

Пусто: разметка и поведение выведены из замороженного интента без правок плана (loopback не
потребовался).

## Review Triage Log

Автономный режим: субагенты-ревьюеры недоступны (глубина делегирования 0; `subagent` и
`subagent_fork` в этой сессии запрещены). По разрешённой замене три слоя пройдены саморевью:
`review-prompts/edge-case-hunter.md` и `review-prompts/verification-gap.md` прочитаны и
исполнены, blind-hunter — по его формулировке. Диф — `%TEMP%\e7s8-diff.patch` (2459 строк
добавлений; порог N = min(floor(sqrt(2459) + 1), 10) = 10). HALT не выполнялся: находки
разобраны здесь, вердикты — из проверки кода. `review_loop_iteration = 0`: intent_gap/bad_spec не
подтвердились. Патчи применены, проверка перезапущена (tsc, oxlint, steiger, vitest 186/2275,
`npm run ci` — 0).

| # | Слой | Находка | Вердикт | Решение |
| --- | --- | --- | --- | --- |
| 1 | edge-case | `medianRunMs` — единственное число, которое зависит от загрузки машины: при параллельном запуске с другими файлами медиана выросла с 76,86 до 303,11 мс | low | patch: в § `[E7]` и в отчёте названо прямо (изолированные запуски и параллельный), порог не вводится — время в замере не является свойством конвейера |
| 2 | edge-case | Окно не исполнено контроллером: при отказе `apply` сценарий не увидел бы разницу между «окно не применилось» и «применилось частично» | low | reject: шаг зовёт транзакционную функцию движка напрямую, и её отказ (исключение) упал бы тестом; поведение контроллера (фазы, отброс по поколению) — предмет тестов E7-S6, а не эпик-сценария |
| 3 | edge-case | Обрыв сети в шаге `duplicate` мог бы дать `exhausted`, если бы `HTTP_MAX_ATTEMPTS` был 1 | low | reject: `HTTP_MAX_ATTEMPTS` из конфига ≥ 2 и не менялся; сценарий утверждает `pushBatches: 1` и два тела запроса — при исчерпании попыток тест упал бы явно |
| 4 | blind-hunter | В `runScenarioOnce` осталась лишняя переменная (`fixture` = `s`) | low | patch: `const s = await openEpicScenario()` |
| 5 | blind-hunter | Страж hex/кита обходил файлы без анти-вакуумной проверки: пустой список прошёл бы вхолостую | medium | patch: `expect(sources.length).toBeGreaterThan(100)` до скана |
| 6 | blind-hunter | `support.ts` содержит SQL-чтения — не второй ли это путь записи? | false | Опровергнуто: чтения только `SELECT`; записи идут `commitLocalUpdate`, `applyOccurrenceUpsertsInTransaction`, `compactWithDurableStateVector` и командами движка |
| 7 | verification-gap | AC2 «лимиты и коды закрытия не тронуты» не проверяется сценарием | medium | reject: лимиты пинуются существующими тестами (`protocol/__tests__/limits.test.ts`, `realtime/__tests__/{backoff,boundaries}.test.ts`) и границей `src/protocol/` без diff; второй литерал в тесте был бы вторым источником правды |
| 8 | verification-gap | «`schedules` не появился раньше `SCHEDULE_UPSERT`» проверено до push и после pull, но не между ними | low | reject: между ними прогон не пишет проекцию по построению (`APPLIED` меняет только `outbox.state`), и это уже доказано тестами E7-S3/E7-S4; в сценарии состояние `schedules`/`occurrences` читается на каждом шаге, где оно меняется |
| 9 | verification-gap | `localDate` сравнивается с константной строкой фикстуры, а не с байтами ответа | false | Опровергнуто: строка фикстуры — и есть данные сервера (`occ:v1:` и `localDate` собираются только в фикстуре); сравнение побайтовое, вычисления даты нет ни в одной строке сценария |
| 10 | verification-gap | Проводка экрана (жест → команда → проекция) не исполняется: рендерера в стеке нет | low | reject: AC5 эпика требует чистых моделей и статического стража; проводка покрыта стражами и тестами моделей E7-S5–S7, а сценарий E7-S8 доказывает проводку **движка** |

## Design Notes

**Почему сценарий живёт в `src/test/epic7`, а не в срезах.** Он смотрит сразу на движки
(`sync`), контент (`content`) и документы замера; в срезе он нарушил бы AD-50, а в
`__tests__` движка — смешал бы «поведение S3/S4» с «исходом эпика». Отдельный каталог делает
границу видимой: `src/test/epic7` — доказательство эпика, а не ещё один модуль продукта.

**Почему фикстура сеет хвост `commitLocalUpdate`, а не SQL.** Своя вставка в `yjs_updates`
разошлась бы с тем, что читает `openNoteDocument`, и компакция доказывала бы работу на строке,
которой продукт не создал бы. Тот же путь даёт и «честное» удаление: вторая строка — чистое
delete set, и именно она остаётся носителем `acked = 0` после компакции.

**Почему пять повторов, а не один.** Геометрия прогона должна быть свойством кода, а не
случайностью одного запуска: `toEqual` по всем числам, кроме времени, ловит «иногда две
страницы» и «иногда два батча». Время остаётся единственным гуляющим числом, и это названо в
документе, а не спрятано.

**Почему отчёт эпика перечисляет чужие долги.** Приёмка, которая закрывает Q2/вариант B/R6
словами, врёт следующему эпику. Поэтому отчёт называет и то, что доказано (с путями), и то, что
не доказано (с причинами), и то, что осталось открытым (со ссылками на `deferred-work.md`).

## Verification

**Commands (все выполнены, exit 0; evidence — `evidence/E7-gates.txt`):**
- `npx tsc --noEmit` — 0, вывода нет.
- `npx oxlint` — «Found 0 warnings and 0 errors» (486 файлов, 97 правил).
- `npx steiger ./src` — «No problems found!».
- `npx vitest run src/test/epic7/endToEnd.test.ts --reporter=verbose` — 1 тест, строка `[E7]`:
  8 сессий, 1 страница снапшота, 6 батчей / 7 команд, `APPLIED` 6 / `REJECTED` 1 /
  `duplicate` 1, 9 страниц pull, 16 тикетов, 8 компакций (с работой 1), 3 occurrence, 2 даты
  в окне, 3 ключа overlay, 1 строка хвоста (`acked = 0`), медиана 76,86 мс.
- `npx vitest run src/test/__tests__/epic7Boundaries.test.ts` — 9 тестов.
- `npx vitest run src/test/contract` — 6 файлов / 37 тестов (recurrence, sync, noteLifecycle,
  yjsSchema; неисполнимых нет).
- `npx vitest run` — 186 файлов / 2275 тестов (было 184 / 2265).
- `npm run ci` — 0.
- `git diff --numstat -- _bmad-output/implementation-artifacts/measurements.md` — `97 0`.
- `git status --porcelain contracts ARCHITECTURE-SPINE.md src/shared/api/transport.ts
  src/protocol package.json` — пусто.
- `Select-String -Path <каталог> -Include …` в PowerShell 5.1 не сканирует каталог: три команды
  «Проверки» стори пусты по построению; эквивалентные рекурсивные проверки и их числа —
  evidence § 10 (в частности 11 упоминаний `shared/lib` в `pages`/`widgets` — все в
  комментариях и в существующем страже, ни одного импорта).
