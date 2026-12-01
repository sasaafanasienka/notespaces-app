---
title: 'Стори 2: автодогрузка дат видимого окна календаря'
type: 'feature'
created: '2026-12-01'
baseline_commit: 'b64f345946aae05c625124d3b15a420555fb2e03'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Календарь открывается на семи днях, но даты в нём — только то, что уже лежит в локальной проекции; на свежем устройстве все семь дней подписаны «нет заметок», хотя у заметок есть расписание. CAP-5 спеки требует, чтобы даты видимого окна догружались сами.

**Approach:** При открытии календаря (и при каждом перечитывании экрана) после публикации локально прочитанных строк сущность `entities/occurrence` делает фан-аут: один существующий `GET /notes/{noteId}/occurrences?from&to` на каждую заметку, чьё расписание пересекает окно, с существующей параллельностью (`resolveConcurrency`, потолок 4), запись — только `applyOccurrenceUpsertsInTransaction`, после записи экран перечитывает SQLite. Сети на странице нет; без сети остаётся локально прочитанное и честный текст состояния. Повтор раскрывает сервер — клиент не вычисляет ни одной даты серии.

## Boundaries & Constraints

**Always:**
- Догрузка живёт только в `src/entities/occurrence`; в `src/pages/calendar` не появляется ни `createApiClient`, ни `createFetchTransport`, ни `fetch(`, ни `listNoteOccurrences`, ни `createAppOccurrenceWindow`. Страница получает доступ к сессии объектом (`auth`, как у `useNoteOccurrences`) и передаёт его в сущность.
- Пересечение расписания с окном решается без раскрытия правила повторения: повторяющееся (`recurrence` не null) пересекает любое окно после `start_date`, одноразовое — если `start_date` попадает в окно. Ни одной даты серии на клиенте.
- Один запрос на заметку за окно; заметки дедуплицируются по `noteId`, порядок — `noteId` ASC. Заметки в терминальном цикле (`TOMBSTONED`/`PURGING`/`PURGED`) не запрашиваются.
- Параллельность — `resolveConcurrency()` из `shared/lib/content/prefetch/queue.ts`; своего числа не вводится.
- Порядок: сначала публикуются локальные строки, потом идёт догрузка. Отказ сети не стирает уже прочитанные дни.
- После успешной записи экран перечитывает SQLite; ответ сервера никуда не отдаётся и не кешируется.
- Поколение сессии проверяется до применения: `signOut` во время запроса отменяет ответ (внутри окна), а догрузка перестаёт выдавать новые запросы.
- Курсор синхронизации не двигается, второго pull/push нет, миграций и индексов нет.

**Never:**
- Рост окна на неделю и ссылки «загрузить раньше/позже» — это стори 3; нижний бар не трогается.
- Второй путь записи, кеш ответа в UI, второй pull/push, новое число параллельности, новые зависимости.
- Локальная экспансия повторений, вычисление дат серии, `Date`-арифметика.
- Кнопка «обновить»/рост окна, месячная сетка, создание заметки из календаря.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| HAPPY_PATH | окно 2026-12-01…07; расписание заметки A — одноразовое 12-03, B — недельное с 11-01 | Локальные строки показаны сразу; после фан-аута — два GET (A и B) с границами окна; даты из ответов видны в днях после перечитывания | N/A |
| EMPTY_TARGETS | ни одно расписание не пересекает окно | Ни одного запроса, лента — локальные строки, текст догрузки не показывается | N/A |
| OFFLINE | запросы падают сетью | Дни не изменились, показан честный текст «нет сети»; повтор при следующем открытии | Текст без содержимого и кода |
| PARTIAL_FAILURE | одна заметка ответила 403/5xx, другая — успешно | Успешная запись видна после перечитывания, отказ — текст «не удалось обновить», дни не стираются | Первая причина, приоритет `offline` |
| RECURRENCE_INTERSECTION | недельное с `start_date` до окна; одноразовое `start_date` = границе окна | Оба запрошены; одноразовое вне окна — не запрошено | N/A |
| TOMBSTONED | `notes.lifecycle` = `TOMBSTONED`/`PURGING`/`PURGED` | Заметка не запрашивается | N/A |
| SESSION_CHANGED | `signOut` во время фан-аута | Ответ не применён; новых запросов нет; экран не утверждает «обновили» | N/A |
| WINDOW_EDGE | окно переходит через месяц/год | Запрос идёт с теми же строковыми границами, без сдвига | N/A |
| NO_TODAY | «сегодня» устройства неизвестно | Догрузки нет; прежний текст отказа, запросов — ноль | N/A |

</frozen-after-approval>

## Code Map

- `src/shared/lib/storage/repositories/schedulesRepository.ts` — читатель `listCalendarScheduleTargets(driver, from, to)` + типы `CalendarScheduleTarget` (`noteId`) и `CalendarScheduleTargetRow`. SQL: `schedules JOIN notes`, фильтр `notes.lifecycle NOT IN (три терминальных)`, условие пересечения `(recurrence IS NOT NULL AND start_date <= to) OR (recurrence IS NULL AND start_date BETWEEN from AND to)`, `ORDER BY note_id`; перевёрнутое окно (`from > to`) отсекается до запроса. Правило пересечения живёт здесь одним местом: оно сравнивает строки и ничего не вычисляет. Индексов не добавлять.
- `src/shared/lib/storage/index.ts` — экспорт читателя и типа (единственная дверь хранилища).
- `src/entities/occurrence/model/calendarAutoload.ts` (новый) — публично: `createCalendarAutoload(ports)` (чистый контроллер фан-аута: `run(from, to)` → `CalendarAutoloadSummary`, `dispose()`), `createAppCalendarAutoload({ auth, openDatabase?, client?, transport?, apiOrigin? })`, типы `CalendarAutoload`, `CalendarAutoloadPorts`, `CalendarAutoloadSummary`, `CalendarAutoloadTarget`. Внутри: окно на заметку через `createAppOccurrenceWindow` (у каждого окна свой `run`-счётчик, поэтому контроллер на заметку), `resolveConcurrency(undefined)`, причина отказа — тот же `OccurrenceWindowFailure` (второго словаря ошибок нет), `OccurrenceSessionAuth` из `./useNoteOccurrences` (type-only).
- `src/entities/occurrence/model/calendarDayFeed.ts` — в `CalendarFeedControllerDeps` поле `autoload?: CalendarAutoload`; в `CalendarFeedView` поле `autoload: CalendarAutoloadView` (`phase` `idle|loading|ready|error` + `text`); `open`/`reload`: `readWindow` → `emit` → `autoload.run` → при `applied > 0` перечитать `readWindow` → `emit`; счётчик проходов не даёт старому проходу перетереть состояние нового; в `dispose` — `deps.autoload?.dispose()`. `createAppCalendarFeedController` принимает `auth` и собирает `createAppCalendarAutoload`; `useCalendarFeed` требует `auth`. Тексты — `COPY.calendar.autoloadLoading/autoloadOffline/autoloadFailed` (константы модуля, как `READ_FAILURE_TEXT`).
- `src/entities/occurrence/index.ts` — экспорт нового публичного API и типов.
- `src/shared/config/copy.ts` — три ключа в секции `calendar` (английский).
- `src/pages/calendar/model/calendarScreenState.ts` — `testID.autoload = 'calendar-autoload'` в словарь и обязательный минимум; `CalendarScreenView.autoloadText`/`autoloadTone` (`muted` при загрузке, `danger` при отказе) из `feed.autoload`.
- `src/pages/calendar/ui/CalendarPage.tsx` — `auth: sessionAuth` из `@/entities/session` в `useCalendarFeed`; строка состояния догрузки отдельным блоком. Сети в файле не появляется.
- `src/test/__tests__/occurrenceBoundary.test.ts` — новый тест: догрузка объявлена в сущности (`createAppOccurrenceWindow`, `resolveConcurrency`), а страница и модель экрана не содержат проводки догрузки; существующие списки не ослаблять.
- `src/test/__tests__/epic7Boundaries.test.ts` — `DATE_PATHS` расширить `entities/occurrence/model/calendarAutoload.ts`.
- Тесты: `src/entities/occurrence/model/__tests__/calendarAutoload.test.ts` (чистый контроллер и сборка с настоящими портами: порядок, параллельность, дедуп, отказы, поколение), `.../calendarDayFeed.test.ts` (порядок публикации, перечитывание после записи, офлайн не стирает дни, счётчик проходов), `src/shared/lib/storage/repositories/__tests__/calendarScheduleTargets.test.ts` (матрица пересечения на настоящем SQLite), `src/pages/calendar/model/__tests__/calendarScreenState.test.ts` (текст и `testID` догрузки).
- Не трогать: `app/providers/AppTabBarHost.tsx`, `src/widgets/app-tab-bar/**`, миграции, `listCalendarRange`, `applyOccurrenceUpsertsInTransaction`, `occurrenceWindow.ts`.

## Tasks & Acceptance

**Execution:**
- [x] `src/shared/lib/storage/repositories/schedulesRepository.ts` — читатель целей догрузки за окно — одно место правила пересечения.
- [x] `src/shared/lib/storage/index.ts` — экспорт читателя и типа — дверь хранилища.
- [x] `src/entities/occurrence/model/calendarAutoload.ts` — чистый контроллер фан-аута и его сборка с настоящими портами — единственное место, где живёт сеть догрузки.
- [x] `src/entities/occurrence/model/calendarDayFeed.ts` — порядок «локальные строки → догрузка → перечитывание», состояние догрузки, проводка `auth`.
- [x] `src/entities/occurrence/index.ts` — публичный API.
- [x] `src/shared/config/copy.ts` — тексты состояния догрузки.
- [x] `src/pages/calendar/model/calendarScreenState.ts`, `ui/CalendarPage.tsx` — строка состояния и передача `auth`; страница без сети.
- [x] Тесты и стражи (см. Code Map), включая расширение `DATE_PATHS` и новый тест границы.

**Acceptance Criteria:**
- Given календарь открыт с сетью и расписание заметки пересекает окно, when фан-аут завершён, then в днях видны даты, записанные сервером, и это результат перечитывания SQLite, а не ответа.
- Given локально прочитанные строки есть, when догрузка ещё идёт, then дни уже на экране (первый `emit` раньше первого запроса).
- Given сеть недоступна, when догрузка отказала, then прочитанные дни остались, а состояние честно говорит об отсутствии сети.
- Given повторяющееся расписание с `start_date` до окна и одноразовое вне окна, when считается список целей, then запрошено только пересекающее.
- Given два и более цели, when фан-аут идёт, then одновременно в полёте не больше `resolveConcurrency()` запросов, и на заметку приходится один запрос.
- Given `signOut` во время фан-аута, when ответ пришёл, then он не записан и новых запросов нет.
- Given `src/pages/calendar`, when искать `createApiClient`/`createFetchTransport`/`fetch(`/`listNoteOccurrences`, then ни одного вхождения; бар, маршрут и миграции не изменены.
- Given `npm run typecheck && npm run lint && npm run steiger && npm run test`, when прогнать, then всё зелёное.

## Implementation Notes

Реализовано ровно в объёме стори 2; роста окна и ссылок «раньше/позже» нет.

- **Список целей.** `listCalendarScheduleTargets(driver, from, to)` — один запрос
  `schedules JOIN notes` с фильтром трёх терминальных `lifecycle` и условием
  пересечения `(recurrence IS NOT NULL AND start_date <= to) OR (recurrence IS NULL
  AND start_date BETWEEN from AND to)`, порядок `note_id ASC`. Второго индекса нет:
  тест проверяет, что у `schedules` остался ровно `idx_schedules_note`.
- **Фан-аут.** `calendarAutoload.ts`: чистый контроллер (`readTargets`, `loadNote`,
  `getEpoch`) и сборка с настоящими портами. Параллельность — `resolveConcurrency`;
  функция объявляет аргумент обязательным, поэтому вызов записан как
  `resolveConcurrency(undefined)`: значение по-прежнему существующее
  (`CONTENT_MAX_CONCURRENT`), своего числа нет.
- **Окно на заметку.** `createOccurrenceWindow` держит один счётчик обновлений на
  контроллер, поэтому контроллер свой у каждой заметки (`Map<noteId, …>`); сборка
  переиспользует `createAppOccurrenceWindow`, то есть тот же `GET` и ту же
  транзакционную запись. Курсор синхронизации не трогается.
- **Порядок и перечитывание.** `open`/`reload`: `readWindow` → `emit` →
  `autoloadWindow` → при `applied > 0` снова `readWindow` → `emit`. Отказ догрузки
  не стирает дни: `autoloadWindow` только меняет состояние строки и при
  `applied === 0` не перечитывает.
- **Сессия.** Окно проверяет поколение до применения (как раньше), а фан-аут
  перестаёт выдавать новые запросы, если поколение сменилось; новый `run`
  отменяет прежний проход, `dispose` контроллера ленты освобождает и догрузку.
- **Экран.** Строка состояния (`calendar-autoload`) — отдельный блок под лентой;
  текст приходит из модели ленты, тон (`muted`/`danger`) решает модель экрана.
  Страница получила `auth: sessionAuth` и по-прежнему не содержит ни одного
  сетевого вызова (страж `occurrenceBoundary` это проверяет).
- **Найдено при реализации.** Счётчик «не начатые из-за отмены заметки» сначала
  считался по `applied + failed + discarded`, из-за чего успешный, но пустой ответ
  (`applied: 0`, `ignored: n`) попадал в `discarded` и экран молчал вместо
  «обновлено». Исправлено отдельным счётчиком `settled`; тест «не перечитывает то,
  что не записалось» это и ловит.
- **Гейты.** `npm run typecheck`, `npm run lint`, `npm run steiger`,
  `npm run test` (264 файла / 3586 тестов) — зелёные.
- **После ревью** (см. `## Review Triage Log`) исправлено: счётчик проходов экрана
  (итог старого прохода не перетирает новый), ранний возврат `[]` на перевёрнутое
  окно в читателе расписаний, сокращение публичной формы цели до `noteId`, а также
  три теста — падение загрузчика, ответ после `dispose`, перевёрнутое окно с
  повторяющимся расписанием.

Отложено осознанно: рост окна на неделю и ссылки «загрузить раньше/позже»
(стори 3), а также сохранение «какие заметки уже спрошены» между открытиями —
повторное открытие календаря снова спрашивает сервер, потому что кеша ответа и
второго источника дат быть не должно (AD-24, AD-51).

## Spec Change Log

## Review Triage Log

Проход 1. Три линзы (content, edge cases, verification gaps) выполнены **в этой же
сессии**: делегирование вложенных субагентов в запуске недоступно (глубина 1 из 1),
поэтому отдельные контекст-свободные ревьюеры не поднимались. Ниже — находки с
проверкой и вердиктом; всё, что признано настоящим, исправлено до коммита.

| Находка | Вердикт | Что установлено |
|---|---|---|
| Публичные `startDate`/`recurring` в `CalendarScheduleTarget` не читает ни один продуктовый вызывающий — поверхность «на будущее» | `low` → patch | Проверено: поля приходили из SQL, но использовались только тестом; правило пересечения проверяется самим фактом попадания заметки в список. Убраны; выборка отдаёт только `note_id` |
| Пересечение проходов `open`/`reload`: итог стартовавшего раньше прохода мог перетереть новый — «нет сети» после успешного обновления | `medium` → patch | Проверено: `autoloadWindow` писал состояние последним пришедшим ответом, а `reload` достижим кнопкой «Повторить» и возвратом с заметки. Исправлено счётчиком проходов: итог пишет только текущий проход; тест «не отдаёт итог догрузки проходу, который стартовал раньше» |
| `from > to` обещан пустым результатом, но повторяющееся расписание с `start_date <= to` попадало в перевёрнутое окно | `medium` → patch | Проверено на SQLite: тест с односторонним расписанием проходил, с повторяющимся — нет. Исправлено ранним возвратом `[]` до запроса; тест расширен обеими формами |
| Ветка `catch` вокруг `loadNote` (загрузчик бросил) не покрыта тестом | `low` → patch | Проверено: ветка есть, теста нет. Добавлен тест «падение загрузки одной заметки не роняет проход» |
| `dispose` контроллера не проверен на «ответ пришёл после освобождения» | `low` → patch | Проверено: ветка `disposed` есть, теста нет; без неё регресс перечитывания после размонтирования не поймался бы. Добавлен тест |
| `EMPTY_CALENDAR_AUTOLOAD_SUMMARY` и типы автодогрузки экспортированы из индекса сущности, хотя нужны тестам | `false` | Проверено: так же устроен весь публичный API среза (`IDLE_OCCURRENCE_WINDOW`, `createOccurrenceWindow`, `OCCURRENCE_WINDOW_FAILURES`) — это действующая практика, а не новая поверхность |
| `autoloadLoading` дословно повторяет `COPY.schedule.calendar.refreshing` — два источника одной строки | `false` | Проверено: словарь COPY разложен по экранам, и одинаковые по смыслу строки уже встречаются в разных секциях (`retry`). Общая секция связала бы экраны, у которых разные причины обновления |
| Статусная строка без `accessibilityLiveRegion` — обновление не объявляется скринридером | `low` → отклонено | Проверено: пропа у `shared/ui/Text` нет; правка требует нового пропа в общей двери разметки (AD-52) и поведения, зависящего от платформы, — это больше прямой правки |
| `windows` в `createAppCalendarAutoload` не чистится, когда заметка уходит из окна | `false` | Проверено: карта ограничена числом заметок с расписанием на устройстве (одна запись на заметку), очищается в `dispose`; роста «на каждый проход» нет |
| Однократное перечитывание после всего фан-аута (а не по каждой заметке) не описано в Design Notes | `low` → отклонено | Находка верна по факту, но её правка — текст этой же спеки; правило шага запрещает правки спеки как исправление находки. Решение зафиксировано в `## Implementation Notes` |
| Догрузка запускается и при повторе после отказа чтения SQLite | `false` | Проверено: повтор — это тот же проход «локальное → сеть»; если чтение проекции отказало, чтение целей, скорее всего, откажет тоже, и экран скажет «не удалось обновить», а не соврёт |
| `dispose` не прерывает уже отправленный HTTP-запрос (окно не передаёт `AbortSignal`) | `false` | Проверено: SPEC требует, чтобы ответ не был применён (AD-36), — это `createOccurrenceWindow` гарантирует (`disposed`/поколение). Обрыва сокета никто не обещал, а его проводка живёт в `occurrenceWindow.ts`, который этой стори трогать запрещено |

## Design Notes

- **Почему фан-аут по заметкам, а не по дням.** Контракт даёт только `GET /notes/{noteId}/occurrences?from&to`; глобального диапазона нет. «Один запрос на заметку за окно» — минимум обращений, который спека разрешает.
- **Почему контроллер окна на заметку.** У `createOccurrenceWindow` один счётчик обновлений на контроллер: два одновременных `load` на одном контроллере отбрасывали бы ответ друг друга. Отдельный контроллер на заметку сохраняет параллельность и оставляет guard поколения там, где он уже написан.
- **Почему не очередь `createPrefetchQueue`.** Она считает байты контента в бюджете сессии и помечает контент недоступным; для дат это чужая бухгалтерия. Переиспользуется ровно то, что спека называет общим, — `resolveConcurrency`.
- **Почему правило пересечения в SQL.** Это выбор строк по двум колонкам, а не вычисление даты: `start_date` сравнивается строкой, `recurrence` — только на `null`. Повторяющееся расписание запрашивается и тогда, когда серия уже закончилась: клиент не знает `end` и не считает его, а лишний GET честнее догадки.
- **Почему `autoload` в модели ленты, а не в странице.** Страница не имеет права на сеть (AD-50); порядок «локальное → сеть → перечитывание» — это порядок модели, а не разметки.
- **Один текст на причину.** `offline` отличается от прочих отказов: «нет сети» — состояние устройства, остальное — отказ обновления. Тексты совпадают по смыслу с экраном расписания (`COPY.schedule.calendar`), но живут в секции календаря.

## Verification

**Commands:**
- `npm run typecheck` — без ошибок.
- `npm run lint` — без предупреждений.
- `npm run steiger` — без нарушений слоёв.
- `npm run test` — всё зелёное, включая новые тесты и стражи.

**Manual checks:**
- Поиск по `src/pages/calendar` — нет `createApiClient`, `createFetchTransport`, `fetch(`, `listNoteOccurrences`, `createAppOccurrenceWindow`.
- Поиск по `src/entities/occurrence` — нет `Date.parse`, `new Date(`, `toISOString`, `getDate(`, SQL-ключевых слов.
- `git diff --name-only` — нет изменений в `app/providers/AppTabBarHost.tsx`, `src/widgets/app-tab-bar/**`, `src/shared/lib/storage/migrations/**`.
