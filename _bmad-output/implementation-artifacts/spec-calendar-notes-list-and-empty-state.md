---
title: 'Календарь — список заметок по датам и пустое окно'
type: 'feature'
created: '2026-12-17'
baseline_commit: 'dc717165b9946f97200fe53ab0386c7189237251'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Календарь показывает все дни окна, включая пустые, с подписью «No notes» и датой `Tue, 2026-12-01`. Нужен список только дней с заметками: полоска даты `Thu, 12 Dec` во всю ширину и заметки под ней; пустые дни скрыты; если заметок нет во всём окне — пустое состояние, текст которого меняется с ростом окна.

**Approach:** `calendarScreenState` фильтрует дни, даёт подпись, выходные и текст пустого состояния по неделям; страница рисует полоску (`surface`; выходные — `accent`) со списком и `EmptyState`.

## Boundaries & Constraints

**Always:**
- В `CalendarScreenDay` только дни с заметками; `isEmpty/emptyText/emptyTestID` удаляются. CAP-2 «пустой день остаётся в ленте» отменяется: лента отдаёт все дни окна, фильтр — на экране.
- Подпись `Thu, 12 Dec` (текст `variant="hint"`) из `COPY.calendar.weekdays`, `parseCivilDate(date)` и `COPY.calendar.months`; невалидная дата — как есть.
- Выходные (`weekdayIndex` 0 или 6): `background="accent"`, текст `tone="on-accent"` (включая «Today»); будни — `surface`, «Today» тоном `accent`.
- Пустое состояние — только при `phase === 'ready'`, `window` и `today` и пустом списке дней; недели назад `floor((calendarSpanDays(from, today)−1)/7)`, вперёд `floor(calendarSpanDays(today, to)/7)`; 0 назад → `No notes in the next week`/`…next 2 weeks`, иначе `No notes in the previous week and the next 2 weeks`; при `null` от `calendarSpanDays` пустое состояние не показывать; ссылки роста остаются.
- Полоска во всю ширину: у дня нет `paddingX`, отступы внутри полоски и у списка; `border-b` убран.
- Строки — в `COPY`, testID — в словаре; `calendar-day-empty` и `COPY.calendar.dayEmpty` удаляются, добавляется `emptyState: 'calendar-no-notes'` (словарь + обязательный список).

**Never:**
- Не менять `calendarDayFeed.ts`, `calendarWindow.ts`, `calendarAutoload.ts`, `src/entities/**`, API, миграции, маршруты, навбар; без `Date`/`Intl`, раскрытия повторов, новых токенов/цветов.
- Пустые дни не рендерятся; пустого состояния нет при loading/error; `EmptyState`/`shared/ui` не меняются.
- Порядок заметок, шапка, ошибка с Retry, переход в заметку, автодогрузка и скелетоны сохраняются; стражи `occurrenceBoundary`, `englishCopyBoundary`, steiger не ослабляются.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| EMPTY_WINDOW | окно today…+6 / +13 / −7…+6 / −7…+13 без заметок | по числу недель: next week / next 2 weeks / previous week and the next week / previous week and the next 2 weeks | — |
| LOADING_ERROR | loading/error без дней | скелетоны/отказ с Retry; пустого состояния нет | — |

## Code Map

- `src/shared/config/copy.ts` — `calendar`: `months`, `dayLabel(weekday, day, month)`, `noNotesInWindow(previousWeeks, nextWeeks)`; удалить `dayEmpty`.
- `src/pages/calendar/model/calendarScreenState.ts` — фильтр дней, `isWeekend`, подпись через `parseCivilDate`, `emptyText`, testID; `calendarSpanDays` из `@/entities/occurrence`.
- `src/pages/calendar/ui/CalendarPage.tsx` — `EmptyState`, полоска + список заметок, акцент выходных.
- `src/pages/calendar/model/__tests__/calendarScreenState.test.ts` — тесты матрицы и словарей.


## Tasks & Acceptance

**Execution:**
- [x] `src/shared/config/copy.ts` — месяцы, новый `dayLabel`, `noNotesInWindow`, без `dayEmpty`.
- [x] `src/pages/calendar/model/calendarScreenState.ts` — фильтр, `isWeekend`, подпись, `emptyText`, словари.
- [x] `src/pages/calendar/ui/CalendarPage.tsx` — полоска на всю ширину, акцент выходных, список, `EmptyState`.
- [x] `src/pages/calendar/model/__tests__/calendarScreenState.test.ts` — тесты по матрице.

**Acceptance Criteria:**
- Given пустое окно, when ready, then `EmptyState` с `calendar-no-notes` и текстом по числу недель, полосок нет.
- Given пустое окно, when «Load later»/«Load earlier», then текст обновляется, ссылки остаются.
- Given 2 дня с заметками среди пустых, then 2 полоски формата «Tue, 1 Dec» со списками; выходной — `accent` + `on-accent`, будний — `surface`.
- Given loading/error, then пустого состояния нет, прочее поведение прежнее.

## Implementation Notes

- `CalendarPage`: фон полоски (`surface`/`accent`) — на отдельном контейнере полоски; список заметок лежит под ней на фоне экрана с `paddingX="md"`; `border-b` убран.
- `calendarScreenState.test.ts`: публичный API `entities/occurrence` реэкспортирует RN-компоненты, поэтому в Node-тесте замоканы `OccurrenceChecklist/List/Row`; календарные функции грузятся настоящие.
- `occurrenceBoundary.test.ts`: добавлен статический страж LOADING_ERROR (скелетоны, отказ с Retry, пустое окно только по `emptyText`).

## Spec Change Log

## Review Triage Log

| # | Находка | Вердикт | Доказательство и маршрут |
|---|---------|---------|---------------------------|
| BH-1 | Канонический `spec-calendar/SPEC.md` не обновлён под новое поведение | medium | Подтверждено: CAP-2, CAP-4, Constraints, Success signal, Assumptions описывают старые пустые дни и подпись. Маршрут: patch — обновить живой контракт. |
| BH-2 | «CAP-2 отменяется» шире изменения; ссылки на CAP-2 убраны из заголовков | false | В спеке отменяется ровно клауза «пустой день остаётся в ленте»; стартовое окно CAP-2 не менялось. Правка меток в комментариях — косметика, не дефект. |
| BH-3 | Пустой Spec Change Log и `context: []` | low | Отклонено: исправление — правка этого спека; Change Log заполняется только при bad_spec-петле. |
| BH-4 | Исторические `spec-calendar-s1-feed.md`, `spec-calendar-s3-window-growth.md` описывают старое поведение как текущее | low | Подтверждено. Маршрут: patch — пометка о замещении в начале файлов, историю не переписывать. |
| BH-5 | Подпись без года: 12 Dec 2026 и 12 Dec 2027 неразличимы | low | Формат задан пользователем; коллизия требует окна ≥ года (~52 нажатия «позже»). Отклонено: редкий случай, фикс — новая ветка, а не прямая правка. |
| BH-6 | `noNotesInWindow`: нулевые/частичные недели; ветка `previousWeeks>1` не тестирована | medium | «Next 0 weeks» подтверждён (EC-1). Маршрут: patch — не допускать 0 недель, добавить тесты `previousWeeks>1`. Округление частичных недель при сдвиге даты — low, отклонено (редко, меняет замороженную формулу). |
| BH-7 | AC «текст обновляется после роста окна» не покрыт тестом | medium | Подтверждено: тесты статичны. Маршрут: patch — модельный тест «пустое окно → рост → новый текст, ссылки на месте». |
| BH-8 | Маппинг выходных на `accent`/`on-accent`/`surface` не проверяется | medium | Подтверждено: мутация `background="surface"` проходит все тесты. Маршрут: patch — статический страж в `occurrenceBoundary`. |
| BH-9 | Сегодня без заметок скрывается вместе с «Today»; теста нет | low | Следствие правила «скрывать дни без заметок»; дефекта нет. Маршрут: patch (только тест) — зафиксировать фильтр сегодняшнего пустого дня. |
| BH-10 | A11y: выходные только цветом, пустое состояние без объяснения | false | Выходной различим текстом подписи (Sat/Sun); `EmptyState` читает заголовок; ссылки роста имеют `accessibilityLabel`. |
| BH-11 | `EmptyState` между ссылками роста, порядок не определён | false | Порядок совпадает с прежним: «раньше» над содержимым, «позже» под ним, по оси времени; дефекта чтения нет. |
| BH-12 | Матрица I/O слишком короткая | low | Отклонено: исправление — правка этого спека; сценарии покрыты тестами. |
| BH-13 | После удаления `border-b` соседние будние полосы сливаются | false | Полосы не соседние: между ними всегда список заметок дня (дни без заметок отфильтрованы) с `paddingY`; разделитель не нужен. |
| BH-14 | Верификация — только `npm run ci`, визуальные проверки не записаны | low | Отклонено: исправление — правка раздела Verification этого спека; рендерера и устройства в сессии нет. |
| EC-1 | `nextSpan<7` → «No notes in the next 0 weeks» | medium | Подтверждено: `reload()` обновляет `today`, окно сохраняет (`calendarDayFeed.ts:544-556`); окно 2026-12-01…12-07, today 2026-12-02 → `nextSpan=6` → `nextWeeks=0`. Маршрут: patch — не допускать 0 недель + тест. |
| EC-2 | `reload` с `today > window.to` → ready-пустое окно без `EmptyState` | low | Подтверждено, но нужно 7+ дней сохранённого окна; спек требует молчать при `null` от `calendarSpanDays` (заморожено); ссылки роста остаются. Отклонено как low: редко, фикс меняет контракт. |
| VG-1 | Маппинг выходных не верифицирован (filed defer) | medium | Подтверждено, то же, что BH-8. Маршрут: patch — статический страж; filed defer перевешен, страж ловит продемонстрированную мутацию. |
| VG-2 | Страж LOADING_ERROR проверяет только исходник (filed defer) | low | Подтверждено: перенос `EmptyState` в ветку error сохранит подстроки; закрывается только рендер-тестом, которого в стеке нет. Маршрут: defer. |
| VG-3 | Месяцы закреплены только для декабря (filed patch) | low | Подтверждено: тесты только Dec. Маршрут: patch — тест всех 12 месяцев. |
| VG-4 | Текст для ≥2 предыдущих недель не тестирован (filed patch) | low | Подтверждено: только 0/1. Маршрут: patch — добавить (2,1) и `noNotesInWindow(2,…)`. |
| VG-5 | Other: «next 0 weeks» / нет EmptyState при сдвиге today | medium | Подтверждено (EC-1, EC-2). Маршрут: patch для «0 недель»; часть про скрытие устаревшего окна — low, отклонено по EC-2. |

## Verification

**Commands:**
- `npm run ci` — все гейты зелёные.
