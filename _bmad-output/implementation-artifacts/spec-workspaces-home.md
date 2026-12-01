---
title: 'Корень приложения — список рабочих областей'
type: 'refactor'
created: '2026-12-01'
status: 'done'
baseline_commit: '151b71fd67b69d0793a37bce11d81a7dd1214ac9'
route: 'dispatch'
review_loop_iteration: 0
context:
  - '_bmad-output/specs/spec-workspaces-home/SPEC.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Приложение открывается на списке заметок личной папки, а рабочие области живут отдельным экраном `/workspaces`: первый экран отвечает «что я писал последним» вместо «где я работаю» и выглядит так, будто приложение — одна личная папка, хотя заметки живут внутри каждой области.

**Approach:** Корень `/` рендерит список областей существующей страницей `pages/workspaces`, заметки открываются только внутри области по `/workspace/<id>/notes`, отдельного адреса списка областей не остаётся. Нижний бар и серверный контракт не меняются. Канонический контракт интента — `_bmad-output/specs/spec-workspaces-home/SPEC.md` (Why, CAP-1…CAP-5, Constraints, Non-goals, Assumptions).

## Boundaries & Constraints

**Always:**
- Главная не фильтрует и не показывает заметок ни в одном состоянии: пусто — состояние, отказ — с повтором.
- Точка входа одна: `ROUTES.workspaces` и `ROUTES.notes` — один и тот же адрес корня из одного литерала; второго файла-маршрута для списка областей не существует.
- Личная область — обычная первая строка; остальные — в порядке ответа сервера (порядок контрактом не гарантирован, поэтому личная выносится вперёд на экране).
- «Где мы» определяется адресом места; выбранная область нигде не хранится (AD-24, AD-41).
- Адреса только из реестра `src/shared/config/routes.ts`; литералы путей в навигации запрещены стражем.
- Настройки области открываются из строки общей области существующим действием строки; у личной настройки открывает бар — принято в SPEC Assumptions.

**Never:**
- Менять `src/widgets/app-tab-bar/**` и `app/providers/AppTabBarHost.tsx` — ни код, ни комментарии. На главной бар по-прежнему считает корень личной папкой, «+» создаёт заметку в личных, настройки открывают личные: это принятая цена, названная в SPEC.
- Менять серверный контракт, схему БД, синхронизацию, корзину, расписания, настройки области, приглашения, дизайн строки области.
- Добавлять зависимости, кэш списка областей, «активную» область, deep link на области, редирект с `/workspaces`.
- Ослаблять стражи: `routes.test.ts`, `epic10Boundaries`, `workspaceBoundary` приводятся к новому поведению, но не теряют проверок навигации и маршрутов.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|---|---|---|---|
| Холодный старт | `AUTHENTICATED`, сеть есть | корень показывает список областей, заметок на первом экране нет | — |
| Офлайн-старт | `DEGRADED`, сети нет | `workspaces-error` с `workspaces-error-retry`, а не пустой список | сетевой отказ `repeatable: true`; повтор наполняет список |
| Тап по строке | личная или общая `READY` | `/workspace/<id>/notes?name=…&kind=…` | `canOpen: false` у `DELETING`/`TOMBSTONED` — строка не открывается |
| Возврат с заметок | стек главная → заметки | на список областей (системный «назад» и стрелка бара) | мёртвая папка — `router.replace(ROUTES.workspaces)` |
| Прежний адрес | `/workspaces` | маршрута нет: экран не открывается, редиректа нет | — |
| Порядок строк | сервер вернул общую раньше личной | личная первая, общие — в порядке сервера | — |

</frozen-after-approval>

## Code Map

- `app/index.tsx` — сейчас `NotesListPage`; корень перестаёт быть заметками.
- `app/workspaces.tsx` — файл маршрута `/workspaces`; удаляется: единственная точка входа.
- `app/_layout.tsx` — `Stack.Protected` объявляет `name="workspaces"` (стр. 155) и `name="index"` (стр. 138); объявление удаляемого маршрута уходит.
- `src/shared/config/routes.ts` — `ROUTES.notes` (стр. 45) и `ROUTES.workspaces` (стр. 49); сводятся к одному литералу корня, комментарии объясняют почему.
- `src/pages/workspaces/model/workspacesScreenState.ts` — `workspacesScreenState` строит `rows` из `list.rows` (стр. 286); порядок «личная первой» задаётся здесь.
- `src/pages/notes-list/model/folderRoute.ts` — `resolveBarFolderId` (стр. 317) и `resolveCreateFolderId` (стр. 341) сравнивают путь с `ROUTES.notes`; код не меняется, комментарии обязаны назвать новое «почему».
- `src/pages/notes-list/ui/NotesListPage.tsx` — шапка (стр. 84) и проп `folder` (стр. 163) описывают `/` как личную папку; правится только проза, поведение `trash` не трогается.
- `src/shared/config/__tests__/routes.test.ts` — утверждает `/workspaces` (стр. 114) и файл `app/workspaces.tsx` (стр. 123).
- `src/test/__tests__/epic10Boundaries.test.ts` — точный список `.tsx` в `app/` (стр. 333).
- `src/test/__tests__/workspaceBoundary.test.ts` — `app/workspaces.tsx` (стр. 49) и `name="workspaces"` (стр. 138).
- `src/pages/workspaces/model/__tests__/workspacesScreenState.test.ts` — добавляется проверка порядка строк.
- Не трогать: `app/providers/AppTabBarHost.tsx`, `src/widgets/app-tab-bar/**`, `notesListBoundary`, `scheduleBoundary`, `workspaceFoldersBoundary`, `invitationBoundary`, `folderRoute.test.ts` (их проверки остаются в силе).

## Tasks & Acceptance

**Execution:**
- [x] `src/shared/config/routes.ts` — свести `notes` и `workspaces` к одному литералу корня, переписать комментарии реестра — иначе два адреса одного экрана расходятся, а бар перестаёт попадать в цель.
- [x] `app/index.tsx` — рендерить `WorkspacesPage`, назвать маршрут по смыслу — корень становится списком областей.
- [x] `app/workspaces.tsx` — удалить файл маршрута — второй адрес списка областей исчезает.
- [x] `app/_layout.tsx` — убрать `Stack.Screen name="workspaces"`, поправить комментарии про корень — объявление несуществующего маршрута не остаётся.
- [x] `src/pages/workspaces/model/workspacesScreenState.ts` — выносить личную строку вперёд, остальные сохранять в порядке сервера — CAP-3.
- [x] `src/pages/notes-list/model/folderRoute.ts`, `src/pages/notes-list/ui/NotesListPage.tsx` — обновить прозу о корне — комментарий не должен описывать прежнюю точку входа.
- [x] `src/shared/config/__tests__/routes.test.ts` — утверждать корень как единственный адрес областей и отсутствие `app/workspaces.tsx` — страж не слабеет, а фиксирует новое поведение.
- [x] `src/test/__tests__/epic10Boundaries.test.ts` — обновить точный список маршрутов — список остаётся точным.
- [x] `src/test/__tests__/workspaceBoundary.test.ts` — проверять `app/index.tsx` и `name="index"`, отсутствие `app/workspaces.tsx` — страж маршрута области остаётся и меняет цель.
- [x] `src/pages/workspaces/model/__tests__/workspacesScreenState.test.ts` — тест на порядок строк (общая пришла первой) — CAP-3 проверяется, а не декларируется.

**Acceptance Criteria:**
- Given приложение в `AUTHENTICATED`, when холодный старт, then первый экран — `workspaces-screen`, заметок и `notes-list` на нём нет.
- Given главная, when тап по любой открываемой строке, then открывается `/workspace/<id>/notes` с именем и видом области, а «назад» приводит на главную.
- Given главная, when в `DEGRADED` без сети, then видно `workspaces-error` с `workspaces-error-retry`, и после появления сети повтор наполняет список.
- Given `ROUTES` и дерево `app/`, when читаем реестр, then у корня один файл-маршрут (`app/index.tsx`) и нет файла `app/workspaces.tsx`.
- Given сервер вернул общие области раньше личной, when экран собран, then первая строка — личная, остальные — в порядке сервера.
- Given изменённый код, when `npm run typecheck`, `npm run lint`, `npm run steiger`, `npm run test`, then все четыре зелёные.
- Given `git diff` по `src/widgets/app-tab-bar/**` и `app/providers/AppTabBarHost.tsx`, when он пуст, then бар не тронут.

## Verification

**Commands:**
- `npm run typecheck` — успех: 0 ошибок.
- `npm run lint` — успех: 0 замечаний.
- `npm run steiger` — успех: 0 нарушений границ слоёв.
- `npm run test` — успех: все файлы зелёные, включая `routes.test.ts`, `epic10Boundaries`, `workspaceBoundary`, `workspaceFoldersBoundary`, `invitationBoundary`.

**Manual checks (if no CLI):**
- На устройстве: холодный старт приложения на главной; тап по личной и общей области; возврат с заметок; режим полёта на главной (ошибка и повтор); «+» и настройки бара на главной (по-прежнему личная область).

## Implementation Notes

Сделано ровно по задачам, без расширения объёма: `app/index.tsx` (корень → `WorkspacesPage`, имя экрана `HomeScreen`), удалён `app/workspaces.tsx`, из `app/_layout.tsx` убрано объявление `name="workspaces"`, в `src/shared/config/routes.ts` появился один литерал `APP_HOME`, на который смотрят оба имени (`notes`, `workspaces`), порядок строк «личная первой» задан в `workspacesScreenState`, проза о корне обновлена в `folderRoute.ts`, `NotesListPage.tsx` и `WorkspacesPage.tsx`; стражи `routes.test.ts`, `epic10Boundaries`, `workspaceBoundary` приведены к новому поведению и усилены (отсутствие второго файла-маршрута, `app/index.tsx` не рендерит `NotesListPage`).

Решения, принятые на ходу (обратимые):
- Один литерал `APP_HOME` вместо двух совпадающих строк: «точка входа одна» выражена структурой, а не комментарием, и `ROUTES.workspaces === ROUTES.notes` проверяется тестом.
- Порядок строк вынесен в модель экрана, а не в `buildWorkspaceListState`: данные честно остаются «в порядке сервера», решение показа — на экране.

Наблюдения, не потребовавшие правок: `folderRoute.test.ts` держит литерал `/workspaces` как пример «чужого пути» для разбора — проверки остались в силе (такой путь и теперь не папочный), трогать их значило бы менять чужие стражи ради косметики; `.expo/types/router.d.ts` генерируется `expo` и в репозиторий не входит, поэтому `typecheck` прошёл на существующем файле.

Проверено: `npm run typecheck`, `npm run lint`, `npm run steiger`, `npm run test` — все четыре зелёные (256 файлов, 3476 тестов). На устройстве не проверялось: см. Manual checks.

Ревью (слои выполнены inline, см. `## Review Triage Log`) дало три правки в коде и две в стражах: уточнена проза `app/index.tsx` и `routes.ts`, назван инвариант склейки строк с тестом покрытия, в `workspaceBoundary` добавлены проверки обоих переходов строки, исправлено устаревшее название теста. Цифры прогонов выше — снимок на момент отчёта.

## Spec Change Log

## Review Triage Log

Ревью проведено в этой же сессии: слои `blind-hunter`, `edge-case-hunter` и `verification-gap` исполнены inline по их инструкциям (субагенты на этой глубине делегирования недоступны — запуск их был бы отказом, а не работой). Диф для ревью — `%TEMP%\swh-8a1c4dc6.diff` (снимок дерева на момент прохода).

| # | Слой | Находка | Вердикт | Что проверено и решение |
|---|---|---|---|---|
| 1 | blind-hunter | `app/index.tsx` обещает, что адрес «приходит из реестра», но файл не импортирует `ROUTES` | low | patch: проза переписана — адрес объявляет сам файл, реестр называет его |
| 2 | blind-hunter | Имя `ROUTES.notes` теперь значит «корень», а не заметки: ловушка для будущих вызовов | low | отклонено: исправление — переименование ключа, а его читает бар, который интент запрещает менять; объяснение добавлено в реестр и в `folderRoute.ts` |
| 3 | blind-hunter | У личной строки нет действия настроек, хотя CAP-4 говорит «из строки области» | false | Модель строки уже объявляет правило (`showSettings` только у общей, AD-10), SPEC фиксирует это в Assumptions; разметка ничего не обещает |
| 4 | blind-hunter | Ни один тест не проверяет, что строка открывает папку, а настройки — экран настроек | low | patch: в `workspaceBoundary` добавлены статические проверки `folderNotesTarget` и `FOLDER_SETTINGS_ROUTE` в странице |
| 5 | blind-hunter / edge-case | Склейка `personal + shared` опирается на невысказанный инвариант: строка может исчезнуть молча | low | patch: инвариант назван комментарием, тест проверяет покрытие всех прочитанных строк |
| 6 | blind-hunter | Комментарий в `routes.ts` приписывает «второй вход» литералу, хотя маршрут объявляет файл | low | patch: проза уточнена — второй вход появляется от файла-маршрута, а значение в реестре вело бы в пустоту |
| 7 | blind-hunter / edge-case | Старый адрес `/workspaces` теперь попадает на экран несовпавшего маршрута без сообщения | false | SPEC Assumptions прямо принимают исчезновение адреса, а Never запрещает редирект: внешних ссылок нет |
| 8 | blind-hunter | Название теста «вход в список областей есть в списке заметок» описывает снятый экран | low | patch: название исправлено на «в нижнем баре» |
| 9 | blind-hunter | В Implementation Notes спеки закреплены изменчивые числа (256 файлов / 3476 тестов) | low | отклонено: исправление — правка этой же спеки, такие находки шаг отклоняет по правилу |
| 10 | edge-case (deletion) | Удалённый `app/workspaces.tsx` нёс запрет на deep link, и в новом корне он не восстановлен | low | patch: в комментарии `app/index.tsx` названо, что deep link не вводится и `notespaces://invite` — единственная внешняя ссылка |
| 11 | edge-case (claim) | Утверждение «заметки открываются только внутри области» опровергается экраном `/trash` со списком заметок | low | отклонено: правка спеки; `/trash` — не список заметок области (корзина общая), и Non-goals запрещают её трогать |
| 12 | edge-case / свой трейс | Пункт «области» на экране заметок пушит корень, и в стеке появляется вторая главная | low | отклонено: «назад» из неё ведёт на заметки, а не в никуда, то есть наблюдаемого отказа нет; исправление потребовало бы правки бара |
| 13 | verification-gap | Пропусков проверки не найдено | — | Проверено: порядок строк (новый тест), корень → `WorkspacesPage` и отсутствие второго файла (`routes.test`, `workspaceBoundary`, `epic10Boundaries`), повтор после сетевого отказа (`useWorkspaceList.test.ts:256`), адреса бара из реестра (`routes.test.ts:353`) |
| 14 | свой трейс | Мёртвый `testID` `workspaces-back` в словаре экрана | low | defer: находка доставшаяся от прежнего кода (бар владеет «назад»); запись добавлена в `deferred-work.md` |

## Design Notes

Почему реестр, а не новый маршрут. Бар получает адреса из `ROUTES` и трогать его нельзя, поэтому «куда ведёт пункт областей» решается значением в реестре: `/workspaces` → корень. Два имени (`notes`, `workspaces`) на один литерал — не второй адрес, а две роли одного места: `workspaces` называет экран, `notes` — точку возврата из корзины и правило бара «корень = личная папка». Разные литералы здесь снова дали бы два входа.

Почему порядок строк на экране, а не в данных. `buildWorkspaceListState` честно держит «строки в порядке сервера»; требование «личная первой» — правило экрана, поэтому живёт в `workspacesScreenState` рядом с остальными решениями о виде строк.
