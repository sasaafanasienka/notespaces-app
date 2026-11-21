---
title: 'Мелочи, которые видит пользователь: бейдж папки, меню создания и реестр маршрутов'
type: 'refactor'
created: '2026-11-21'
status: 'draft'
route: 'dispatch'
review_loop_iteration: 0
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Три вещи остались несделанными и видны либо пользователю, либо следующему разработчику. В строке корзины бейдж типа и бейдж папки выглядят одинаково, а длинное имя папки из ответа сервера не обрезается — строка ломается. Меню создания в нижнем баре собирается прямо в разметке хоста: какие пункты доступны и почему — не проверить без рендера, поэтому «создание вне папки» держится только на исходном тексте. Литералы маршрутов (`/`, `/trash`, `/workspace/<id>/notes`) и разбор пути размазаны по трём местам, и переименование маршрута приходится искать по всему `app`.

**Approach:** Бейдж папки получает иконку и обрезку; список пунктов создания становится чистой функцией с тестом; пути и разбор маршрута собираются в один модуль, который зовут и бар, и страница, и маршрут.

## Boundaries & Constraints

**Always:**
- Решение «какие пункты создания доступны» — чистая функция, проверяемая без рендера (рендерера в стеке нет).
- Обрезка имени — на уровне строки, а не источника: имя из справочника остаётся полным.
- Реестр маршрутов не тянет React и не знает про базу: только строки путей, сборка пути папки и разбор пути на идентификатор.
- AD-50: реестр живёт в `shared` (или `app`), потребители не импортируют друг друга ради строки.

**Never:**
- Не менять поведение создания: «+» по-прежнему создаёт в текущей папке, вне папки — в личной, на корзине кнопки нет.
- Не вводить компонентный harness и не тянуть тест-рендерер.
- Не трогать схему и миграции.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|---|---|---|---|
| CREATE_OPTIONS | папка задана | пункт «Заметка» доступен | — |
| CREATE_OPTIONS_NONE | папки нет | пунктов нет, кнопка не рисуется | — |
| LONG_NAME | имя длиннее лимита | бейдж обрезан многоточием | — |
| ROUTE_BUILD | id папки и имя | путь `/workspace/<id>/notes` с параметрами | имя не кодируется дважды |
| ROUTE_PARSE | путь с лишним сегментом/пустым id | `null`, а не «папка с именем notes» | — |

</frozen-after-approval>

## Code Map

- `src/shared/config/routes.ts` (новый) — `ROUTES.notes`, `ROUTES.trash`, `ROUTES.workspaces`, `ROUTES.folderNotes(id)`, `folderIdFromPath(pathname)`, `FOLDER_NOTES_ROUTE` для `router.push`; сюда переезжают `workspaceIdFromPath` из `src/pages/notes-list/model/folderRoute.ts` и литералы из `app/providers/AppTabBarHost.tsx` и `src/pages/workspaces/ui/WorkspacesPage.tsx`.
- `app/providers/AppTabBarHost.tsx` — создание через чистую `resolveCreateOptions({ folderId, canCreate })` из `src/widgets/app-tab-bar/model/` (новый), литералы — из реестра.
- `src/widgets/app-tab-bar/model/createOptions.ts` (новый) — пункты меню создания и признак «кнопка видна»; тест рядом.
- `src/entities/note/ui/NoteListRow.tsx` — бейдж папки: иконка + `numberOfLines={1}` и обрезка имени по пределу; бейдж типа остаётся как есть.
- `src/shared/config/copy.ts` — подпись и лимит имени, если нужен.
- Тесты: новый `createOptions.test.ts`, `routes.test.ts`; обновить `folderRoute.test.ts` (разбор пути переехал), `workspaceFoldersBoundary.test.ts` (литералы больше не в хосте), `noteRowFormat.test.ts` (обрезка).

## Tasks & Acceptance

**Execution:**
- [ ] `src/shared/config/routes.ts` — реестр путей и разбор — один источник для бара, страницы и маршрута.
- [ ] `src/pages/notes-list/model/folderRoute.ts`, `app/providers/AppTabBarHost.tsx`, `src/pages/workspaces/ui/WorkspacesPage.tsx` — звать реестр — литералы уходят из трёх мест.
- [ ] `src/widgets/app-tab-bar/model/createOptions.ts` — чистая функция пунктов создания — «доступно/нет» проверяется без рендера.
- [ ] `app/providers/AppTabBarHost.tsx` — разметка без решений — хост только передаёт данные.
- [ ] `src/entities/note/ui/NoteListRow.tsx` — иконка и обрезка бейджа папки — строка не ломается длинным именем.
- [ ] Тесты — матрица: папка есть/нет, длинное имя, сборка и разбор пути.

**Acceptance Criteria:**
- Given папка задана, when меню создания открыто, then «Заметка» доступна; given папки нет, then кнопки создания нет.
- Given имя папки длиннее лимита, when строка отрисована, then бейдж обрезан, а не переносится.
- Given маршрут папки собирается, when смотрим строку пути, then она собрана реестром, а не литералом на месте.
- Given путь `/workspace/notes` (пустой id), when разбираем, then результат `null`.
- Given `rg "\"/trash\"|'/trash'"` по `src` и `app`, when выполнен, then литерал встречается только в реестре и в объявлении маршрута.

## Implementation Notes

## Spec Change Log

## Review Triage Log

## Design Notes

Почему реестр в `shared`, а не в `app`: строку пути зовёт и срез страницы (бар получает её как данные), и маршрут. `app` не может быть импортирован из `pages` по AD-50, поэтому единственное место, доступное всем, — `shared/config`.

Почему обрезка в строке, а не в источнике: имя в справочнике — то, что пришло с сервера; «поправить» его значило бы показывать пользователю не то имя, которое он увидит на экране области.

## Verification

**Commands:**
- `npm run typecheck` — без ошибок.
- `npm run lint` — без предупреждений.
- `npm run steiger` — границы слоёв не нарушены.
- `npm run test` — все файлы зелёные.
- `npm run ci` — целиком зелёный.
