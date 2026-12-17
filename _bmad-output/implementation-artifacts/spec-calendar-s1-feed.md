---
title: 'Стори 1: пункт «календарь» в навбаре и лента семи дней из локальной проекции'
type: 'feature'
created: '2026-12-01'
baseline_commit: 'd62b033b39b28d335d776bddc6d28af67709e8d1'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
context: []
---

> **Надстроено:** поведение пустого дня ниже (`No notes`, `dayEmpty`, видимые пустые дни) заменено
> [spec-calendar-notes-list-and-empty-state.md](spec-calendar-notes-list-and-empty-state.md):
> экран показывает только дни с заметками, а пустое окно — состояние с текстом по числу недель.
> Эта история сохранена как исходная; остальные её решения действуют.

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Даты у заметок есть (расписание, повторы, даты чек-листа), но увидеть их можно только по одной заметке — «что у меня на эту неделю» требует открыть каждую. Заодно в нижнем навбаре висит лишняя кнопка «назад», хотя возврат на Android и так даёт система.

**Approach:** Пункт «назад» нижнего навбара заменяется пунктом «календарь». Новый экран `/calendar` показывает сегодняшний день и шесть следующих подряд, в каждом дне — заметки, у которых на эту дату материализована occurrence; пустой день остаётся в ленте с подписью «нет заметок». Лента читает только локальную проекцию (SQLite): ни одного сетевого запроса в этой стори нет. Тап по строке открывает существующий маршрут заметки.

## Boundaries & Constraints

**Always:**
- Навбар теряет ровно один пункт: уходят `canGoBack`, `onBack` и `testIDs.back`; приходит «календарь» (`testIDs.calendar`). «Области», «корзина», «меню» и «+» не меняются — ни порядок, ни обработчики, ни `testID`.
- Маршрут объявлен константой `ROUTES.calendar` в `src/shared/config/routes.ts`, файлом `app/calendar.tsx` и `<Stack.Screen name="calendar" />` **внутри** `Stack.Protected` в `app/_layout.tsx`.
- Экран — срез `src/pages/calendar` (`model` + `ui`, по образцу `pages/workspaces`): тексты и `testID` в модели, а не в JSX. Копирайт — только `COPY` (английский).
- Даты — строки `YYYY-MM-DD`. Арифметика по календарю считается целочисленно из года/месяца/дня строки; `Date`, `Date.parse`, `toISOString`, `getDate(`/`getMonth(`/`getFullYear(` в срезе occurrence и на странице календаря не появляются.
- «Сегодня» стартового окна — календарный день устройства: один `Intl.DateTimeFormat` **без** `timeZone` + `formatToParts`, без пересчёта зоны серии и без сдвига.
- Порядок дней — по возрастанию даты; окно — ровно семь подряд идущих дней (сегодня + шесть). Уже показанные дни не исчезают при перечитывании.
- Лента читается одним запросом `occurrences JOIN notes` за диапазон дат: заголовок приходит из `notes.title`, строки заметок `TOMBSTONED`/`PURGING`/`PURGED` в ленту не попадают. Читаются все области, к которым есть доступ (активной области нет).
- Внутри дня строки без дублей: пара `(дата, note_id)` встречается один раз, порядок — по `note_id` ASC (детерминированный, без сортировки по заголовку).
- Строка дня несёт `note_id` и заголовок; пустой/пробельный заголовок подменяется текстом `COPY.calendar.untitledNote`.
- Тап по строке ведёт на существующий маршрут `NOTE_ROUTE` (`/note/<id>`) через `router.push`. Нового маршрута «заметка на дату» не заводится.
- У экрана нет своей стрелки «назад»: возврат — только системный (Android).
- Списки файлов в статических стражах (`occurrenceBoundary`, `epic10Boundaries`, `routes.test`) **расширяются** новыми путями; правила не ослабляются и не удаляются.

**Never:**
- Ни одного сетевого вызова в календаре: ни `createApiClient`/`fetch`/`XMLHttpRequest`/`NetInfo`, ни окна `GET /notes/{id}/occurrences`. Это стори 2.
- Никаких ссылок «загрузить раньше/позже», роста окна на неделю и второй границы окна (`to` параметром) — это стори 3.
- Ни новых миграций, ни новых индексов, ни второго пути записи в `occurrences`; календарь только читает.
- Ни вычисления дат повторения из `recurrence` (AD-14): раскрытие повторов серверное.
- Ни месячной сетки, перетаскивания, создания заметки из календаря, изменения экрана расписания и экрана occurrence.
- Ни новых зависимостей.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| HAPPY_PATH | «сегодня» = 2026-12-01, в проекции даты 12-01 (заметка A), 12-03 (B) | Семь строк 12-01…12-07; 12-01 → [A], 12-03 → [B]; 12-02, 12-04…12-07 подписаны «нет заметок» | N/A |
| EMPTY_PROJECTION | проекция без единой occurrence | Все семь дней видны, каждый подписан «нет заметок» | N/A |
| TOMBSTONED_NOTE | occurrence есть, `notes.lifecycle` = `TOMBSTONED` (а также `PURGING`/`PURGED`) | Строки нет ни в одном дне; остальные даты не меняются | N/A |
| DUPLICATE_DATE | две occurrence одной заметки на одну дату | Одна строка в этом дне; порядок по `note_id` | N/A |
| MONTH_YEAR_EDGE | «сегодня» = 2026-12-30 или 2027-02-26 | Окно переходит через месяц/год без пропусков и повторов (2026-12-30 → …→ 2027-01-05) | N/A |
| LEAP_DAY | «сегодня» = 2028-02-27 | Окно содержит 2028-02-29 | N/A |
| EMPTY_TITLE | `notes.title` = `NULL` или `'   '` | Строка дня показывает `Untitled note` | N/A |
| READ_FAILURE | драйвер бросает на чтении | Экран показывает состояние отказа с текстом `COPY.calendar.readFailed`; лента не выдаёт себя за пустую | Текст без содержимого и без кода ошибки |
| NO_DEVICE_DATE | `Intl` не отдал части даты | Экран показывает `COPY.calendar.dateUnavailable`; запрос не выполняется | Тот же экран отказа, отдельный текст |
| TAP | тап по строке дня | `router.push({ pathname: NOTE_ROUTE, params: { noteId } })` | N/A |

</frozen-after-approval>

## Code Map

- `src/shared/config/routes.ts` — реестр адресов; сюда добавляется `ROUTES.calendar = '/calendar'` (рядом с `trash`). Литералов путей в переходах быть не должно: это проверяет `src/shared/config/__tests__/routes.test.ts`.
- `src/shared/config/copy.ts` — единственный словарь строк; секция `calendar` рядом с `notes`/`workspaces`.
- `src/shared/lib/storage/repositories/occurrencesRepository.ts` — тут живёт единственный SQL по `occurrences`; сейчас есть только `listOccurrencesInRange` (по `note_id`). Нужен второй читатель: диапазон по всем заметкам с `JOIN notes` за заголовком и фильтром `lifecycle NOT IN ('TOMBSTONED','PURGING','PURGED')`, порядок `local_date ASC, note_id ASC`. Индекс `idx_occurrences_note_date` (миграция 0007) остаётся единственным — второй не заводится.
- `src/shared/lib/storage/index.ts` — публичная дверь хранилища: сюда добавляется экспорт нового читателя и его типа строки.
- `src/entities/occurrence/model/occurrenceRange.ts`, `occurrenceListState.ts`, `seriesToday.ts` — образцы: строковые границы, чистая модель, один `Intl` для даты. `seriesToday` считает день **в зоне серии** и для календаря не переиспользуется: у глобального календаря зоны серии нет.
- `src/entities/occurrence/model/calendarWindow.ts` (новый) — «сегодня» устройства, `addDays`, `weekdayIndex`, окно из N подряд идущих дней; всё на целых числах из строки.
- `src/entities/occurrence/model/calendarDayFeed.ts` (новый) — модель ленты: `buildCalendarFeed` (день = дата + индекс дня недели + строки заметок), контроллер с портом чтения и хук `useCalendarFeed` по образцу `useWorkspaceDirectory`/`useNoteOccurrences` (`useSyncExternalStore`, без React в контроллере).
- `src/entities/occurrence/index.ts` — публичный API среза: экспорт новых функций, типов и хука.
- `src/pages/calendar/model/calendarScreenState.ts` (новый) — словарь `testID`, тексты, чистая `calendarScreenState({feed})`: состояния `loading | ready | error`, подписи дней (`Tue, 2026-12-01`), пометка «сегодня», текст пустого дня.
- `src/pages/calendar/ui/CalendarPage.tsx` (новый) — `Screen` + `ScrollView` c `useAppScrollPaddingBottom`, дни `Box`/`ListRow`/`Text`, строки — `Pressable` с `accessibilityRole="button"`. Никаких решений о состоянии в JSX.
- `src/pages/calendar/index.ts` (новый) — публичный API страницы по образцу `pages/workspaces`.
- `app/calendar.tsx` (новый) — тонкий маршрут: `<CalendarPage />` (как `app/trash.tsx`).
- `app/_layout.tsx` — `<Stack.Screen name="calendar" />` внутри `Stack.Protected guard={!needsSignIn}`.
- `src/widgets/app-tab-bar/ui/AppTabBar.tsx` — раскладка бара: снять `canGoBack`/`onBack` и `testIDs.back`, добавить `calendarActive`/`onCalendar`/`testIDs.calendar`, иконка `calendar-outline`.
- `app/providers/AppTabBarHost.tsx` — композиция бара: убрать `router.canGoBack()` и обработчик back, добавить `NOTES_CALENDAR_OPEN_TEST_ID` (по образцу `NOTES_TRASH_OPEN_TEST_ID`) и `router.push(ROUTES.calendar)`; `calendarActive` — из `routePathname(pathname) === ROUTES.calendar`.
- `src/test/__tests__/occurrenceBoundary.test.ts` — статический страж дат и границ: расширяется срез `pages/calendar` и запрещённые сетевые вызовы.
- `src/test/__tests__/epic10Boundaries.test.ts` — список маршрутов `app/**` расширяется `calendar.tsx`.
- `src/shared/config/__tests__/routes.test.ts` — список «шаблон ↔ файл» расширяется `app/calendar.tsx`.

## Tasks & Acceptance

**Execution:**
- [x] `src/shared/config/routes.ts` — добавить `calendar: '/calendar'` в `ROUTES` — адрес объявлен один раз.
- [x] `src/shared/config/copy.ts` — секция `calendar` (`tab`, `title`, `dayEmpty`, `untitledNote`, `readFailed`, `dateUnavailable`, `openNoteA11y`, `weekdays`, `dayLabel`) — тексты только из словаря.
- [x] `src/shared/lib/storage/repositories/occurrencesRepository.ts` — читатель `listCalendarRange(driver, from, to)` + тип строки (`CalendarNoteEntry`/`CalendarNoteRow`) — один SQL на диапазон всех заметок.
- [x] `src/shared/lib/storage/index.ts` — экспорт читателя и типа.
- [x] `src/entities/occurrence/model/calendarWindow.ts` — `deviceToday`, `addDays`, `weekdayIndex`, `calendarWindowDays(start, count)` — арифметика по строкам без `Date`.
- [x] `src/entities/occurrence/model/calendarDayFeed.ts` — `buildCalendarFeed`, `createCalendarFeedController`, `createAppCalendarFeedController`, `useCalendarFeed` — модель и единственное локальное чтение.
- [x] `src/entities/occurrence/index.ts` — экспорт нового публичного API.
- [x] `src/pages/calendar/model/calendarScreenState.ts` — `CALENDAR_SCREEN_TEST_IDS`, `CALENDAR_SCREEN_REQUIRED_TEST_IDS`, `CALENDAR_SCREEN_TEXTS`, `calendarScreenState`.
- [x] `src/pages/calendar/ui/CalendarPage.tsx` + `src/pages/calendar/index.ts` — экран и его публичный API.
- [x] `app/calendar.tsx`, `app/_layout.tsx` — маршрут и его объявление в защищённой группе.
- [x] `src/widgets/app-tab-bar/ui/AppTabBar.tsx`, `app/providers/AppTabBarHost.tsx` — замена пункта бара.
- [x] тесты: `src/entities/occurrence/model/__tests__/calendarWindow.test.ts`, `.../calendarDayFeed.test.ts`, `src/pages/calendar/model/__tests__/calendarScreenState.test.ts`, `src/shared/lib/storage/repositories/__tests__/calendarRange.test.ts` — матрица I/O на настоящем SQLite и на чистых моделях.
- [x] стражи: `src/test/__tests__/occurrenceBoundary.test.ts` (срез календаря + отсутствие сети + отсутствие `back` в баре), `epic10Boundaries.test.ts` (маршрут), `routes.test.ts` (шаблон ↔ файл).

**Acceptance Criteria:**
- Given любой экран приложения, when нажать пункт «календарь», then открывается `/calendar`, а пункта «назад» в баре нет ни на одном экране.
- Given календарь открыт, when проекция прочитана, then видно ровно семь подряд идущих дней начиная с сегодняшнего (по календарю устройства), в порядке возрастания.
- Given день без occurrence, when экран отрисован, then день остаётся в ленте с подписью «нет заметок».
- Given occurrence заметки на дату, when экран отрисован, then в этом дне есть строка с заголовком заметки, а тап по ней открывает `/note/<id>`.
- Given заметка `TOMBSTONED`/`PURGING`/`PURGED`, when экран отрисован, then её строк в ленте нет.
- Given открытый календарь, when смотреть исходники среза и страницы, then в них нет ни одного сетевого вызова, ни `Date`/`Date.parse`/`toISOString`/`getDate(`.
- Given `npm run typecheck && npm run lint && npm run steiger && npm run test`, when прогнать, then всё зелёное.

## Implementation Notes

Реализовано ровно в объёме стори 1.

- **Маршрут.** `ROUTES.calendar = '/calendar'`, файл `app/calendar.tsx` (тонкий, монтирует
  `CalendarPage`), `<Stack.Screen name="calendar" />` внутри `Stack.Protected`.
  `.expo/types/router.d.ts` — gitignored и сгенерированный: после нового маршрута
  перегенерирован штатной функцией `regenerateDeclarations` из `@expo/router-server`,
  иначе `tsc --noEmit` падает на устаревшем союзе маршрутов. В коммит файл не входит.
- **Навбар.** `canGoBack`/`onBack`/`testIDs.back` сняты, `testIDs.calendar` добавлен,
  `NOTES_CALENDAR_OPEN_TEST_ID = 'notes-calendar-open'` объявлен рядом с
  `NOTES_TRASH_OPEN_TEST_ID`. Вместе с пунктом ушёл и его личный признак: у
  `TabButton` больше нет пропа `disabled` — единственным его потребителем был «назад».
  «Области», «корзина», «меню» и «+» не менялись.
- **Чтение.** `listCalendarRange` — один `SELECT … FROM occurrences JOIN notes` за
  диапазон, порядок `local_date, note_id`, фильтр `lifecycle NOT IN (…трёх
  терминальных…)`. Индекс остался единственным (`idx_occurrences_note_date`), новая
  миграция не появилась; тест `calendarRange.test.ts` проверяет и то, и другое.
- **Даты.** `calendarWindow.ts`: разбор `YYYY-MM-DD` с проверкой календаря
  (`2026-02-30` → `null`), сдвиг через дни от 1970-01-01, номер дня недели,
  окно из N дней и `deviceToday` — один `Intl.DateTimeFormat` без `timeZone`.
- **Лента.** `calendarDayFeed.ts`: `buildCalendarFeed` (пустые дни остаются, дубли
  «дата + заметка» схлопываются, порядок `noteId`), контроллер с портами
  `today`/`read` и хук на `useSyncExternalStore`. Сети и записи в проекцию нет.
- **Экран.** `calendarScreenState` собирает подписи (`Tue, 2026-12-01`), пометку
  «Today», текст «No notes», подстановку `Untitled note` и `testID`; страница только
  рисует.
- **Отклонение от Code Map:** в разметке дня использован `Box` с `border-b`, а не
  `ListRow` — у дня нет горизонтальных отступов `ListRow` (они нужны строке, а не
  группе), и `border-b` у последнего дня отключается тем же `className`.
- **`revision`** в `useCalendarFeed` не передаётся: у экрана нет своего источника
  роста версии проекции, а перечитывание по таймеру в этой стори не заявлено.
- **Матрица I/O** покрыта: `calendarWindow.test.ts` (границы месяца/года, 29 февраля,
  мусор, `null` даты), `calendarDayFeed.test.ts` (7 дней, пустой день, дубли, дата вне
  окна, отказ чтения, отсутствие «сегодня»), `calendarScreenState.test.ts` (пустой
  день, «сегодня», пустой заголовок, пустая проекция, состояния), `calendarRange.test.ts`
  (SQLite: диапазон, порядок, три терминальных `lifecycle`, `NULL` заголовок,
  единственный индекс), статический страж (сеть, `Date`, маршрут тапа).
- **Гейты.** `npm run typecheck`, `npm run lint`, `npm run steiger`, `npm run test`
  (262 файла / 3548 тестов) — зелёные.
- **После ревью** (см. `## Review Triage Log`) добавлено: снимок состояния в
  контроллере кешируется (иначе `useSyncExternalStore` уходит в цикл), возврат с
  заметки перечитывает ленту (`useFocusEffect`, первый фокус пропускается), в отказе
  есть «Повторить», уже прочитанные дни при отказе остаются на экране, пункт
  «календарь» на своём экране ведёт к заметкам (как корзина), год в дате
  дополняется до четырёх цифр, у строки есть отступ как цель нажатия, тест «сегодня»
  больше не зависит от зоны машины.

Отложено осознанно: автодогрузка дат видимого окна (стори 2) и рост окна на неделю
(стори 3). Пока стори 2 не сделана, календарь на свежем устройстве показывает семь
дней и подписи «нет заметок» — это и есть риск, принятый при нарезке
(`.memlog.md`, «риск „стори 1 без догрузки выглядит пустой" принят»). Ни одного
сетевого вызова в календаре нет, поэтому «пусто» здесь — честное «локально дат нет»,
а не ошибка.

## Spec Change Log

## Review Triage Log

Проход 1. Три линзы (content, edge cases, verification gaps) выполнены **в этой же
сессии**: делегирование вложенных субагентов в запуске недоступно (глубина 1 из 1),
поэтому отдельные контекст-свободные ревьюеры не поднимались. Ниже — находки с
проверкой и вердиктом; всё, что признано настоящим, исправлено до коммита.

| Находка | Вердикт | Что установлено |
|---|---|---|
| `getView()` собирал новый объект на каждый вызов — `useSyncExternalStore` сравнивает снимки по ссылке, и экран ушёл бы в бесконечный цикл перерисовок | `high` → patch | Проверено: снимок собирался в `view()` при каждом вызове, кеша не было. Исправлено: снимок хранится в контроллере и пересобирается только в `emit`. |
| Тест «сегодня» утверждал конкретную дату для мгновения `2026-12-01T09:00Z` — в зоне UTC−10 это 30 ноября, тест падал бы на другой машине | `medium` → patch | Проверено: `deviceToday` без `timeZone` берёт зону устройства, спана 26 часов между UTC−12 и UTC+14 не покрывает ни одна дата. Исправлено: проверяется форма `YYYY-MM-DD` и то, что сутки спустя дата равна `addDays(today, 1)`. |
| Повторное нажатие «календарь» на самом календаре кладёт в стек второй такой же экран | `low` → patch | Проверено: обработчик всегда звал `router.push(ROUTES.calendar)`. Исправлено как у корзины: на своём экране пункт ведёт к заметкам. |
| `reload` в хуке не вызывался ниоткуда — мёртвая публичная поверхность, а у состояния отказа нет повтора | `low` → patch | Проверено: страница использовала только `feed`, `reload` не вызывался. Исправлено: кнопка «Повторить» в отказе и перечитывание при возврате с заметки. |
| Отказ чтения прятал уже прочитанные дни: контроллер их сохранял, а разметка показывала только текст отказа | `medium` → patch | Проверено: ветка `kind === 'error'` заменяла весь список. Исправлено: текст отказа — отдельный блок, лента остаётся, если дни есть. |
| `formatCivilDate` не дополнял год до четырёх цифр — `addDays('0100-01-01', 0)` выходил из домена `YYYY-MM-DD` | `low` → patch | Проверено: `padStart` был только у месяца и дня. Исправлено: год дополняется так же. |
| Подпись дня при неизвестном индексе дня недели давала `, 2026-12-01` | `low` → patch | Проверено: `weekdays[index] ?? ''` склеивался с датой. Исправлено: без имени дня остаётся одна дата. |
| Цель нажатия строки — одна строка текста без отступа | `low` → patch | Проверено: у `Pressable` не было ни `py`, ни `minHeight`. Исправлено: вертикальный отступ `py-2`. |
| Тест отписки только проверял, что подписчик звался до неё | `low` → patch | Проверено: после `unsubscribe` ничего не вызывалось. Исправлено: после отписки выполняется `reload` и счётчик вызовов обязан не измениться. |
| Нет поколения чтений: параллельные `open` и `reload` могли бы перезаписать свежие дни старыми | `false` | Проверено: `reload` достижим только из состояния отказа и по фокусу после монтирования, `revision` страница не передаёт, поэтому два чтения одновременно не запускаются. Понадобится в стори 2, где появится догрузка и перечитывание после записи. |
| Строка occurrence без строки `notes` молча выпадает из `JOIN` | `false` | Проверено: `notes` строку не удаляет ни `TOMBSTONE`, ни `applyPurgeInTransaction` (остаётся `PURGED` с идентификатором), поэтому сиротской occurrence, которую терял бы `JOIN`, в проекции не бывает. |
| Терминальные значения `lifecycle` перечислены литералами в SQL, хотя в `notesRepository` есть свои константы | `low` → отклонено | Проверено: такой же локальный набор уже есть в `pages/notes-list/model/folderRoute.ts`, то есть это действующая практика репозитория; вынос общей константы — рефакторинг с расширением публичной поверхности, а не прямая правка. |
| Навигация бара и маршрут проверены статическим стражем, а не поведенческим тестом | `low` → отклонено | Проверено: рендерера в закреплённом стеке нет, и все экраны репозитория проверяются так же; поведенческая проверка потребовала бы тест-раннера, то есть больше, чем прямая правка. |
| Строки дня делят один `testID` `calendar-note-title` | `false` | Проверено: так же устроены все списки репозитория (`occurrence-row`, `workspace-row`): идентификатор адресует класс строк, а не конкретную. |

## Design Notes

- **Почему свой читатель, а не `listOccurrencesInRange` по заметкам.** Запрос «по каждой заметке» был бы N запросов и N проходов по индексу; календарю нужен один диапазон по всем заметкам. `JOIN notes` даёт заголовок без второго чтения, а фильтр `lifecycle` — то же правило, что у списка заметок (`READY`), только с точностью до трёх терминальных значений.
- **Индекс.** `idx_occurrences_note_date` начинается с `note_id`, поэтому диапазон по `local_date` без `note_id` его не покрывает; миграция 0007 объявляет существующий индекс достаточным и запрещает второй. Локальная проекция на устройстве мала, поэтому сканирование `occurrences` принимается осознанно; менять схему в этой стори запрещено.
- **Арифметика дат.** День недели и сдвиг на N дней считаются из гражданской даты (year/month/day, извлечённые `slice` из строки) по алгоритму days-from-civil; так «сегодня + 6» не зависит от `Date`, зоны устройства и перехода на летнее время.
- **`status` occurrence не фильтруется.** Стори 1 показывает все материализованные сервером даты; правило «пропущенную дату не показывать» спекой не заявлено, а фильтр по `status` был бы вторым правилом, которого никто не просил. Если продукт решит иначе — это отдельная стори.
- **Дубли внутри дня схлопываются по `note_id`.** Две серии одной заметки на одну дату — это одна заметка в этом дне; порядок строк — `note_id` ASC, чтобы повторное чтение не переставляло строки.
- **Заголовок.** `notes.title` — производная колонка контентного слоя (AD-26) и может быть пустой; подстановка `Untitled note` живёт в модели страницы, а не в SQL.

## Verification

**Commands:**
- `npm run typecheck` — без ошибок.
- `npm run lint` — без предупреждений.
- `npm run steiger` — без нарушений слоёв.
- `npm run test` — все тесты зелёные, включая обновлённые стражи.

**Manual checks:**
- `Get-ChildItem app -Filter *.tsx` — в списке маршрутов есть `calendar.tsx`.
- Поиск по `src/widgets/app-tab-bar` и `app/providers/AppTabBarHost.tsx` — нет `canGoBack`, `onBack`, `notes-calendar-open` присутствует.
- Поиск по `src/pages/calendar` и `src/entities/occurrence/model/calendar*` — нет `fetch(`, `createApiClient`, `new Date(`, `toISOString`, `getDate(`.
