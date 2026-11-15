# Эпик E7 «Расписания и occurrence» — финальный отчёт

Дата: 2026-11-15. Стори E7-S8 (приёмочная). Базовая линия эпика — `1b53b78` (коммит E6-S8),
последняя стори эпика — E7-S7 (`66cfc1e`); этот отчёт и коммит E7-S8 закрывают эпик.

Эпик дал расписанию и occurrence то же доверие, что E6 дал заметке: **даты приходят с сервера
и никогда не пересчитываются на клиенте**, намерение живёт в outbox байтами, проекция пишется
только подтверждением, конфликт паркует свою ветку, а состояние выполнения принадлежит
occurrence, а не Yjs-документу. Ниже — что доказано, чем, за сколько и что осталось
открытым. Ни текста заметок, ни `checklistState`, ни payload, ни тикетов, ни токенов здесь
нет (AD-39): только пути, числа, коды и решения.

## 1. Стори эпика

| Стори | Статус | Коммит | Чем проверено |
| --- | --- | --- | --- |
| E7-S1 — расписания и occurrence в проекции | done | `4fc984a` | `src/shared/lib/storage/migrations/__tests__/migrations.test.ts`, `.../repositories/__tests__/{schedules,occurrences}Repository.test.ts`, `src/shared/lib/session/__tests__/wipe.test.ts`, `src/test/__tests__/testInfrastructure.test.ts` |
| E7-S2 — pull потребляет оба вида | done | `0421fcc` | `src/shared/lib/sync/__tests__/changes.test.ts`, `pull.test.ts`, `purge.test.ts`, `accessBarrier.test.ts`, `src/test/contract/pullFixtures.test.ts` |
| E7-S3 — команды расписания байтами | done | `8d2254e` | `src/shared/lib/sync/__tests__/scheduleCommands.test.ts`, `push.test.ts`, `src/shared/lib/sync/outbox/__tests__/{outbox,batch,coalesce}.test.ts`, `src/test/contract/syncFixtures.test.ts` |
| E7-S4 — `PATCH_OCCURRENCE` и авторитет overlay | done | `141a555` | `src/shared/lib/sync/__tests__/occurrenceCommands.test.ts`, `conflicts.test.ts`, `src/entities/occurrence/model/__tests__/occurrenceChecklist.test.ts`, `src/test/contract/yjsSchemaFixtures.test.ts` |
| E7-S5 — экран расписания и конструктор | done | `9f9b199` | `src/entities/schedule/model/__tests__/*`, `src/features/edit-schedule/model/__tests__/editScheduleState.test.ts`, `src/pages/note-schedule/model/__tests__/scheduleScreenState.test.ts`, `src/test/__tests__/scheduleBoundary.test.ts` |
| E7-S6 — календарь и «сегодня» в зоне серии | done | `c3d9d08` | `src/entities/occurrence/model/__tests__/{occurrenceRange,occurrenceWindow,seriesToday,occurrenceListState}.test.ts`, `src/shared/api/__tests__/client.test.ts`, `src/test/contract/recurrenceFixtures.test.ts` |
| E7-S7 — пропуск и overlay на экране | done | `66cfc1e` | `src/features/skip-occurrence/**`, `src/features/toggle-checklist-item/**`, `src/entities/occurrence/model/__tests__/occurrenceChecklistView.test.ts`, `src/pages/note-schedule/model/__tests__/occurrenceScreenState.test.ts`, `src/test/__tests__/occurrenceBoundary.test.ts` |
| E7-S8 — сквозной сценарий, замер, отчёт | done | коммит `feat(E7-S8)` этой стори | `src/test/epic7/endToEnd.test.ts`, `src/test/__tests__/epic7Boundaries.test.ts`, § `[E7]` в `measurements.md` |

Порядок эпика — `S1 → S2 → {S3 → S4 → S7, S5 → S6 → S7} → S8`; обратных зависимостей не
появилось. Пять срезов кода E7 (`entities/schedule`, `entities/occurrence`,
`features/edit-schedule`, `features/skip-occurrence`, `features/toggle-checklist-item`) и одна
страница (`pages/note-schedule`) вошли в уже существующие слои без новых движков.

## 2. Что доказано и чем

1. **Проекция хранит ровно поля контракта 1.1.0, а даты — строки.** `schedules` — 6 колонок,
   `occurrences` — 9; `localDate`/`startDate` не парсятся в `Date`, `occurrence.id` не
   синтезируется (AD-14, AD-40). Доказано: миграции v6/v7, репозитории с guard'ом по версии,
   `seriesToday` (одно `Intl.DateTimeFormat` в зоне серии), статические стражи
   `scheduleBoundary`/`occurrenceBoundary` (ни `Date.parse`, ни `new Date(`, ни `occ:v1:` в
   продуктовых файлах) и `epic7Boundaries` (эпик-уровень).
2. **Страница pull применяется одной транзакцией, курсор — её последняя запись.** Доказано
   тестами порядка SQL и двумя инъекциями ошибки (`pull.test.ts`), повторная доставка не даёт
   второго эффекта, неизвестный `kind`/enum — `Unsupported` без частичного применения
   (`changes.test.ts`).
3. **Намерение — байты, проекция — подтверждение.** `PUT_SCHEDULE`/`DELETE_SCHEDULE` несут
   `noteBaseVersion` и `baseSchedule` из проекции, `PATCH_OCCURRENCE` — `baseVersion`
   occurrence; `APPLIED` меняет только `outbox.state` (AD-24, AD-29, AD-49). Доказано
   `scheduleCommands`/`occurrenceCommands` и телом `POST /sync/push`, собранным из
   сохранённых строк побайтово.
4. **Overlay авторитетен, документ не тронут.** Для `CHECKLIST` + `RECURRING` `checked`
   читается и пишется только в `occurrences.checklist_state`; карта — полная; путь overlay не
   создаёт ни `transact`, ни `yjs_updates` (AD-20). Доказано на настоящем `Y.Doc` и на
   настоящей SQLite, плюс сквозным прогоном E7-S8 (байты документа до и после совпали).
5. **Экран не импортирует движки.** Решения — в чистых функциях
   (`scheduleScreenState`, `occurrenceScreenState`, `skipOccurrenceState`,
   `toggleChecklistItemState`), разметка — по словарю `testID`; `pages`/`widgets` без
   `shared/lib`, `heroui-native`/hex/`StyleSheet.create` только в `shared/ui` (AD-50, AD-52,
   AD-53). Доказано тремя статическими стражами.
6. **Конвейер один и тот же.** Сквозной сценарий E7-S8 прошёл восемь прогонов `createSyncSession`
   подряд с трассой `pull (snapshot только без курсора) → push → pull → tickets → yjs-exchange →
   compaction`, по одному push и одному pull за шаг, и одной компакцией с работой по DV этого
   прогона (AD-30, AD-34 + Q1). DS-строка осталась `acked = 0`.
7. **Conformance исполняется в CI** (AD-44): `npx vitest run src/test/contract` — 6 файлов /
   37 тестов, включая `recurrence` (форма валидатора, не вычисление дат), `sync` (страница и
   push, включая `duplicate`), `noteLifecycle` (tombstone/restore) и `yjsSchema` (`items`,
   дубликат id). Неисполнимых фикстур не осталось.

## 3. Числа эпика

Полный раздел — § `[E7]` в `measurements.md` (стоит перед § `E4`, как § `[Q1]` и § `[E6]`;
`git diff --numstat` по файлу — **97 добавленных строк, 0 удалений**). Дословная команда:

```powershell
npx vitest run src/test/epic7/endToEnd.test.ts --reporter=verbose
```

| Число | Значение |
| --- | --- |
| Сессий AD-30 в сценарии | 8 |
| Страниц initial snapshot / всего страниц pull | 1 / 9 |
| Батчей push / команд в них | 6 / 7 (`PUT_SCHEDULE` 2, `DELETE_SCHEDULE` 1, `PATCH_OCCURRENCE` 4) |
| Результаты | `APPLIED` 6, `REJECTED` 1, `CONFLICT` 0, `duplicate: true` 1 |
| Тикетов / компакций | 16 / 8 (с работой — 1) |
| Строк `occurrences` / дат в окне / ключей overlay | 3 / 2 / 3 |
| Строк `yjs_updates` после overlay | 1 (DS-носитель, `acked = 0`) |
| Медиана времени прогона (5 повторов) | 76,86 мс (изолированные запуски — 75,81 / 76,22 / 76,53 мс; параллельно с другими файлами — 303,11 мс: загрузка хоста, а не конвейер) |

Смысл числа: **сквозной путь «назначил расписание → получил даты → пропустил день → отметил
пункт» стоит 7 команд, 9 страниц pull, 1 батча на сессию и одной компакции на прогон.** Время
— хостовое; на устройстве и на сети оно будет другим (см. § `[E7]`, «что не доказывает»).

## 4. Переписанные старые ожидания (все, с причиной)

Ни одно существующее утверждение не изменено «под код»: каждое переписано потому, что стори
меняла предмет проверки, и причина названа в отчёте соответствующей стори.

1. **`src/shared/lib/sync/__tests__/changes.test.ts` — три вида перестали быть `classified`**
   (S2). `SCHEDULE_UPSERT`, `OCCURRENCE_UPSERT` и `TOMBSTONE` с `entityType`
   `SCHEDULE`/`OCCURRENCE` получили собственные классы и применение; ожидание «`applied: 0,
   classified: 2`» описывало E6-S4, где виды не потребляли.
2. **`src/shared/lib/sync/purge.ts` — скоуп `SCHEDULE`/`OCCURRENCE`** (S2). Барьер чистит обе
   таблицы, `PurgeCounts` получил два числа, а комментарий «локальных таблиц этих видов нет»
   стал ложным и переписан; порядок `PURGE_STEPS` (AD-32) не менялся. Ожидания счётчиков
   обновлены в `purge.test.ts` и `accessBarrier.test.ts`.
3. **`outbox` — два новых типа и их ветки** (S3, S4). `PUT_SCHEDULE`/`DELETE_SCHEDULE`
   (`entity_id = noteId`, ветка заметки) и `PATCH_OCCURRENCE` (`entity_id = occurrenceId`,
   ветка occurrence); «неотправляемый тип» в тестах отказа сместился, «пять команд» → «шесть»,
   `nextBatch` отдаёт одну команду на ветку.
4. **`storage` public API** (S2). Список ключей среза вырос на 11 читателей/писателей — у
   каждого есть потребитель в `shared/lib/sync` (страница pull или барьер), поэтому список
   изменился по существу, а не «на будущее».
5. **Схема и инфраструктура — версия 5 → 7** (S1). `openAppDatabase.test.ts`,
   `testInfrastructure.test.ts`, `wipe.test.ts` (`SESSION_SCOPED_TABLES` 6 → 8),
   `migrations.test.ts` (имена миграций, список таблиц) — причина одна: AC эпика добавляют две
   таблицы и две миграции.
6. **Литералы `testID` и импорты в тестах экрана** (S6, S7). Словарь идентификаторов вырос,
   страница импортирует три среза действий вместо одного; проверяемое правило («страница не
   импортирует движки», «публичные API, а не внутренности») сохранено.
7. **Фикстуры `pullSupport`** (S2). `scheduleUpsertChange`/`occurrenceUpsertChange` переписаны
   из заготовок «локальной таблицы нет» в контрактные формы — иначе потребление нечем
   проверить.

Новых переписанных ожиданий E7-S8 **нет**: стори не меняет продуктовый код, поэтому ни один
существующий тест не правился. Добавлены только новые файлы (`src/test/epic7/*`,
`src/test/__tests__/epic7Boundaries.test.ts`).

## 5. Что эпик **не** доказывает

Каждый пункт назван с причиной, а не умолчанием.

- **Q2 — серверная чистка `Y.Doc`, надгробия и клиентский rebase.** Не делались: это уровень
  поколений и объёма документа, отдельное решение. Эпик не трогал ни серверную чистку, ни
  rebase — в клиенте нет ни одной строки, которая их изображает.
- **Durable delete set (вариант B, контракт 1.2.0).** Удаление по-прежнему не подтверждается:
  DS-строка живёт `acked = 0` бессрочно (см. § `[Q1]` и § `[E7]`). Нужен payload
  `DURABLE_STATE_VECTOR` из 1.2.0 — эпик его не вводил.
- **Редактор чек-листа (R6).** Добавление, удаление, переименование и порядок пунктов не
  делались: эпик отмечает **существующие** пункты для конкретной даты и прямо запрещает
  запись `checked` в документ для recurring.
- **Awareness.** Протокол умеет, UI не делался: ни одного нового экрана присутствия.
- **Workspace и участники (R2–R4).** Онлайн-мутации по AD-48 не делались; эпик читает личный
  workspace и не вводит ролей, приглашений и совместного редактирования.
- **Уборка Q16-хвоста (`transport.ts`, пакеты шаблона).** Отдельная работа перед нативным
  релизом: `src/shared/api/transport.ts` и `src/protocol/` в этом эпике без diff.
- **Напоминания по расписанию.** Deferred: нет канала и семантики доставки. Расписание —
  источник дат, а не уведомлений.
- **Сервер и сеть.** Все числа и утверждения получены на настоящей SQLite и `FakeTransport`:
  ни одного реального `POST /sync/push`, `GET /sync/pull`, окна или сокета не было. Что
  сервер материализует даты по `recurrence` — свойство сервера, а не этого клиента.
- **Устройство и эмулятор.** Приёмка на устройстве в объём не входит: UI проверяется
  моделями и статическими стражами, кадров и жестов в доказательствах нет.
- **Лимиты и коды закрытия «в бою».** Числа `1 048 576` / `921 600` / `524 288` / `16 384`,
  backoff `250…30 000`, ping `25 000` не менялись и не переизмерялись — они остаются
  доказанными в § `E4`/§ `E4-S5`/§ `E3H.4`.
- **Долги E6.** Не закрыты и не спрятаны (см. `deferred-work.md`): код отказа каскада
  (`problem.code` каскадированных `REJECTED` не сохраняется), подписка экрана списка на
  `outbox`, DV вне прогона сессии, черновики `CREATE_NOTE` в `REJECTED`/`PARKED`, проглатывание
  отказа локальной очистки по `410`.

## 6. Открытые вопросы

1. **Снимок строк occurrence не перечитывается после pull.** Конфликт, запаркованный pull'ом,
   виден только на следующем чтении (жест/`revision`); подписки страницы на прогон нет — это
   поведение E7-S6/S7, названо открытым в S7 и остаётся кандидатом на отдельную работу.
2. **`REJECTED` строки расписания без подтверждённого расписания** (E7-S3,
   `deferred-work.md`): жест «убрать» после `APPLIED`-`PUT_SCHEDULE` до прихода
   `SCHEDULE_UPSERT` теряется до следующего pull.
3. **Связка `problemCodes` → `problem.code` на экране расписания** (E7-S5,
   `deferred-work.md`): сквозной тест требует публичной тестовой двери к переходам очереди;
   сегодня обе половины покрыты по отдельности.
4. **Строки `schedules`/`occurrences` без своей заметки** (E7-S2, `deferred-work.md`): барьер
   не относит их ни к одному workspace, после отзыва доступа они остаются на устройстве
   невидимыми.
5. **Напоминания по расписанию** — Deferred до появления канала и семантики доставки.

## 7. Гейты и границы (2026-11-15, все exit 0)

`npx tsc --noEmit` — 0. `npx oxlint` — «Found 0 warnings and 0 errors» (486 файлов, 97
правил). `npx steiger ./src` — «No problems found!». `npx vitest run src/test/epic7/endToEnd.test.ts
--reporter=verbose` — 1 файл / 1 тест, строка `[E7]` в stdout. `npx vitest run
src/test/__tests__/epic7Boundaries.test.ts` — 9 тестов. `npx vitest run src/test/contract` — 6
файлов / 37 тестов. `npx vitest run` — **186 файлов / 2275 тестов** (было 184 / 2265).
`npm run ci` — 0.

Границы без diff: `contracts/` (включая 1.1.0 и `fixtures.yaml`), `ARCHITECTURE-SPINE.md`,
`src/shared/api/transport.ts`, `src/protocol/`, `package.json`; новых зависимостей нет.
`git diff --numstat` по `measurements.md` — 97 добавленных, **0 удалений**. Лимиты и коды
закрытия не менялись и не переизмерялись: их пины (`src/protocol/__tests__/limits.test.ts` —
1 048 576 / 921 600 / 524 288 / 16 384, `src/shared/lib/realtime/__tests__/backoff.test.ts` —
250 / 30 000, `.../boundaries.test.ts` — ping 25 000) зелёные, а `src/protocol/` без diff.
Evidence: `evidence/E7-gates.txt`.

## 8. Как читать доказательства

- Поведение — тестами срезов и движков (пути в таблице § 1).
- Границы — статическими стражами (`scheduleBoundary`, `occurrenceBoundary`,
  `epic7Boundaries`, `webviewBoundary`).
- Исход эпика — одним прогоном `src/test/epic7/endToEnd.test.ts` и числом § `[E7]`.
- Решения и отклонения — в «Отчёт по сборке» каждой стори и в `Spec Change Log`/`Review Triage
  Log` её спеки.

Отчёт не содержит ни текста заметок, ни `checklistState`, ни payload, ни base64, ни тикетов, ни
токенов (AD-39).
