---
title: 'Экран редактирования заметки: панель форматирования отдельной плакой внизу'
type: 'feature'
created: '2026-12-01'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: '5f5b00dc0ad53dd1380319c4bc6361d5034fef06'
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Панель форматирования стоит в потоке документа между полем заголовка и текстом: отнимает вертикаль, уезжает при прокрутке и оказывается в середине экрана на длинной заметке, а под плавающей нижней навигацией её край спрятан. При открытой клавиатуре до неё нужно дотянуться вверх, хотя рука внизу.

**Approach:** В шаблоне страницы `editor-web/index.html` узел `#toolbar-host` переезжает из середины (между `#title-input` и `#editor`) в конец колонки — сразу после `#editor`. Текст прокручивается внутри `#editor`, панель остаётся последним элементом колонки, поэтому не прокручивается и не перекрывает текст. Нативная сторона даёт странице нижний отступ под нижнюю навигацию и обнуляет его при открытой клавиатуре (её уже поднимает существующий `KeyboardAvoidingView`). Кнопок семь: H1, H2, B, I, U, S и сброс; сброс снимает четыре mark'а с выделения и не меняет уровень заголовка. H1 остаётся.

## Boundaries & Constraints

**Always:** H1 остаётся кнопкой, уровни 1 и 2 — в схеме v1; схема документа, её версия, `contracts/` и `EDITOR_BRIDGE_VERSION` не меняются, новых сообщений моста нет, форматирование применяется в странице ProseMirror; `src/widgets/app-tab-bar/**` и `app/providers/AppTabBarHost.tsx` без diff; кнопка не снимает выделение (`mousedown` с `preventDefault` сохраняется); цвета — только `--editor-*` из семантических токенов (AD-53), без hex; текст не уезжает под плаку; порядок «расписание и статус → заголовок → текст» один для всех состояний.

**Never:** менять список заметок, чек-листы, расписание, корзину, настройки области, серверный контракт, схему БД, синхронизацию; добавлять зависимости; новые виды форматирования; убирать H1 или уровни заголовков; второй экран отказа.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| RESET_SELECTION | «жирный курсив» в H2, нажатие сброса | B/I/U/S сняты, блок остался H2 | N/A |
| RESET_COLLAPSED | схлопнутый курсор в жирном тексте, нажатие сброса | сохранённые стили пусты, следующий ввод обычный | N/A |
| SCROLL_TEXT | текст длиннее экрана, прокрутка | плака на месте, текст до неё не доезжает | N/A |
| KEYBOARD_OPEN | фокус в тексте, клавиатура открыта | плака целиком над клавиатурой, без зазора высоты бара | N/A |
| BAR_VISIBLE | клавиатура закрыта | нижний край плаки выше навигации, ни одна кнопка не спрятана | N/A |
| READ_ONLY_FALLBACK | WebView не поднялся или `editable === false` | плаки нет, нативный read-only | N/A |

</frozen-after-approval>

## Open Questions

- Подпись кнопки сброса: вход её не называет, а человек её видит. `A` (метка «снять оформление» в ряду H1/H2/B/I/U/S) / `✕` (читается как «удалить») / `Tx` (шире прочих, ломает ряд). Решение принято делегированием: `A`, обратимо — одна строка в `LABELS`.

## Code Map

- `editor-web/index.html` — порядок `#title-input` → `#editor` → `#toolbar-host`; стили `.editor-toolbar-host` и `.ProseMirror`; палитра — `--editor-*`, маркер `editor-web:theme` не трогать.
- `editor-web/src/toolbar.ts` — `EDITOR_TOOLBAR_KEYS`, `EDITOR_FORMAT_TEST_IDS` (UX-DR1), `toolbarItems`, `toggleMark`/`toggleHeading`/`toolbarCommand`, `mountToolbar` с `mousedown`+`preventDefault`.
- `editor-web/src/main.ts` — `mountToolbar(view, toolbarParent)` по `#toolbar-host`; не меняется.
- `editor-web/src/schema.ts` — `EDITOR_MARK_NAMES`/`EditorMarkName`: источник имён mark'ов.
- `assets/editor/editor-web.bundle.ts` — генерируемый ассет, пересобрать `npm run editor:build` (AD-43, AD-45).
- `src/shared/ui/bottom-inset/AppBottomInset.tsx` — `useAppBottomInset` (высота бара) и `AppBottomPadded` — образец числового `style` внутри `shared/ui`.
- `src/shared/ui/screen/Screen.tsx` — `KeyboardAvoidingView` `behavior="padding"` уже поднимает содержимое.
- `src/pages/note-view/ui/NoteViewPage.tsx` — строка расписания и статуса (229–259), ветка редактора `Box fill` (427–455).
- `src/widgets/editor-host/ui/EditorHost.tsx` — единственная дверь к WebView; новых пропсов про мост нет.
- `src/test/editor/toolbar.test.ts` — состав клавиш и `testID`; `asset.test.ts` — каждый `testID` есть в ассете; `determinism.test.ts` — ассет совпадает с пересборкой; `surfaceTheme.test.ts` — цвета только через `var(--editor-*)`, строка `border-block: 1px solid var(--editor-border)` вне `:root`.

## Tasks & Acceptance

**Execution:**
- [x] `editor-web/index.html` — `#toolbar-host` после `#editor`, плака (`border-block`, фон `--editor-surface`, скругление сверху), нижний запас текста убран — CAP-1/CAP-2.
- [x] `editor-web/src/toolbar.ts` — седьмой ключ `reset`, `clearMarks`, ветка в `toolbarCommand`, флаг `toggle` (у сброса `aria-pressed` не ставится) — CAP-4/CAP-5.
- [x] `npm run editor:build` — пересобрать `assets/editor/editor-web.bundle.ts`, коммит вместе с шаблоном.
- [x] `src/shared/ui/bottom-inset/editorClearance.ts` — чистая `resolveEditorBottomClearance({ keyboardVisible, appBottomInset })`.
- [x] `src/shared/ui/bottom-inset/useKeyboardVisible.ts` — те же события `Keyboard`, что у `KeyboardAvoidingView`.
- [x] `src/shared/ui/bottom-inset/EditorBottomPadded.tsx` + `index.ts` — `flex-1` с числовым `paddingBottom` из резолвера.
- [x] `src/pages/note-view/ui/NoteViewPage.tsx` — обернуть `EditorHost` в `EditorBottomPadded`.
- [x] `src/test/editor/toolbar.test.ts` — семь `testID` и ключей, сброс не переключатель, снимает marks и сохраняет H2/сохранённые стили.
- [x] `src/test/editor/asset.test.ts` — заголовок про семь `testID` (перебор уже идёт по словарю).
- [x] `src/test/editor/formatPanel.test.ts` — страж шаблона (порядок узлов, плака вне `#editor`), ассета (сброс) и нативной обвязки.
- [x] `src/shared/ui/bottom-inset/__tests__/editorClearance.test.ts` — резолвер на четырёх комбинациях.

**Acceptance Criteria:**
- Given открытая заметка в правке, when экран отрисован, then сверху строка с расписанием и статусом, под ней заголовок, сразу текст, и между заголовком и первой строкой нет ни одной кнопки форматирования.
- Given текст длиннее экрана, when пользователь прокручивает его, then плака остаётся у нижнего края области редактирования, а её нижний край выше навигации.
- Given фокус в тексте, when клавиатура открыта, then плака целиком над её верхним краем без зазора высоты бара; когда закрыта — у нижнего края области редактирования.
- Given блок H2 с жирным курсивом, when нажата кнопка сброса, then текст стал обычным, блок остался H2; подчёркивание и зачёркивание снимаются так же.
- Given заголовок первого уровня, when нажата H1, then блок стал заголовком первого уровня.
- Given сборка, when прогоняются гейты, then `npm run typecheck`, `npm run lint`, `npm run steiger`, `npm run test` зелёные, пересобранный ассет совпадает с закоммиченным.

## Implementation Notes

- `editor-web/index.html` — `#toolbar-host` переехал за `</main>`; плака: `flex: 0 0 auto`, `background: var(--editor-surface)`, `border-block` (строка, которую сверяет `surfaceTheme.test.ts`), скругление верхних углов; кнопки внутри плаки — фон `--editor-bg` с рамкой, чтобы чипы читались на поверхности; `.ProseMirror` лишился `4rem` снизу (`padding: 0.75rem 1rem`). Палитра, маркер `editor-web:theme` и запрет hex не тронуты.
- `editor-web/src/toolbar.ts` — седьмой ключ `reset` и `clearMarks`: снимает `EDITOR_MARK_NAMES` с выделения, при схлопнутом курсоре очищает `storedMarks`; у элемента панели появился `toggle`, и `mountToolbar` ставит `aria-pressed` только переключателям. `mousedown`+`preventDefault` не тронут.
- Ассет пересобран `npm run editor:build`: 392 169 байт, sha256 `88046f60…4387`, `EDITOR_NETWORK_MARKERS=none`; `determinism.test.ts` подтвердил совпадение с закоммиченным файлом.
- `src/shared/ui/bottom-inset/` — новый чистый резолвер, хук видимости клавиатуры на тех же событиях, что у `KeyboardAvoidingView`, и `EditorBottomPadded` — единственное место с числовым `paddingBottom` (правило `Screen.tsx`). `NoteViewPage` оборачивает `EditorHost` этим контейнером.
- Неожиданность: кнопки панели создаются через `createElement`, поэтому в ассете нет литерала `data-testid="editor-format-reset"` — страж ассета проверяет строки словаря и то, что команда сброса (`removeMark`, `storedMarks`) действительно уехала в бандл. Ожидание «шесть testID» в `asset.test.ts` было только в заголовке теста; перебор уже шёл по словарю, поэтому проверка не ослаблена, а расширена соседним стражем.
- После сброса H2 остаётся отмеченным в панели: заголовок — свойство блока, и тест это фиксирует явно, чтобы сброс не перепутали с «вернуть параграф».
- Проверка: `npm run typecheck` — 0; `npm run lint` — 0 (665 файлов); `npm run steiger` — 0; `npm run test` — 258 файлов / 3 496 тестов, зелёное.
- После ревью (см. `## Review Triage Log`): `isActive` перешёл на `isEditorMarkName` вместо приведения типа, тест состава переключателей получил утверждение против расхождения двух списков, публичный API среза `bottom-inset` сузился до `EditorBottomPadded`; ассет пересобран ещё раз — 392 182 байта, sha256 `4cf70ed4…0778`, гейты повторно зелёные.
- На устройстве не проверялось: эмулятор в этой сессии не поднимался (см. `## Verification` → Manual checks).

## Spec Change Log

## Review Triage Log

Ревью проведено в этой сессии. На текущей глубине делегирования субагенты недоступны (уровень 0), поэтому три слоя выполнены последовательными проходами по диффу и по инструкциям слоёв: `blind-hunter` — по содержимому диффа (пол диффа 58,5 кБ → N = min(floor(sqrt(58,5)+1), 10) = 8 находок), `edge-case-hunter` и `verification-gap` — по своим инструкциям с проверкой каждой находки по коду.

- `editor-web/src/toolbar.ts` — `isActive` приводил ключ к `EditorMarkName` (`key as EditorMarkName`), поэтому переключатель, которого нет среди mark'ов, дал бы `editorSchema.marks[…] = undefined` и падение `rangeHasMark` на первом рендере. **medium** — исход реален: добавление третьего уровня в панель уронило бы страницу редактора. Маршрут `patch`: заменено на существующий предикат `isEditorMarkName` (обратная совместимость без нового кода).
- `EDITOR_TOGGLE_KEYS` — второй список рядом с `EDITOR_TOOLBAR_KEYS`: новый mark, забытый в нём, молча терял бы активное состояние, а проверка «toggle-набор равен списку» была тавтологией. **low** — вред для разработчика (панель тихо перестаёт отражать выделение). Маршрут `patch`: добавлено утверждение «ключи минус `reset` равны набору переключателей».
- `src/shared/ui/bottom-inset/index.ts` — хук и резолвер попали в публичный API среза при единственном потребителе; AD-50 требует публичный API без «запаса». **low** — вред для разработчика (лишняя поверхность, которую придётся держать). Маршрут `patch`: наружу остался `EditorBottomPadded`.
- `useKeyboardVisible` не сбрасывает состояние при уходе приложения в фон. **false**: и IME-insets, и `KeyboardAvoidingView` в `Screen` живут на тех же событиях; не приди `keyboardDidHide` — постоянный отступ остался бы у существующего `KeyboardAvoidingView`, то есть отказ был бы общим и появился до этой правки, а не из-за неё.
- `resolveEditorBottomClearance` не проверяет `NaN` (`Math.round(NaN)`). **false**: `onLayout` отдаёт измеренные размеры (конечные числа), а пути, где в резолвер попадает `NaN`, в диффе нет; `KeyboardAvoidingView` точно так же не проверяет свою высоту.
- `.editor-toolbar__button--active` переключается в `mountToolbar`, но правила для класса нет ни в шаблоне, ни в ассете. **false**: класса не читает ни один стиль и ни один тест, видимого исхода не существует; к тому же строка была до этой правки.
- Положение плаки (порядок узлов, отсутствие прокрутки вместе с текстом) проверяется сканом текста шаблона, а не рендером: CSS-регрессия вроде `position: fixed` прошла бы гейты. **low** — исход реален, но рендерера в закреплённом стеке нет (NFR2), это общий способ проверки у страницы редактора (`surfaceTheme`, `readOnly`). Маршрут `defer`: закрывается приёмкой на устройстве.
- `aria-pressed` только у переключателей не проверяется ни одним тестом (DOM в тестах не поднимается). **low** — a11y-регрессия (сброс стал бы «нажатой кнопкой») пройдёт гейты. Маршрут `defer`: закрывается вместе с компонентным harness, если он появится.
- Уменьшенный нижний отступ `.ProseMirror` и «последняя строка доезжает до плаки» подтверждаются только текстом шаблона. **low** — исход реален для читаемости длинной заметки. Маршрут `defer`: нужен взгляд на устройстве.
- Метка сброса `A` неоднозначна для человека. **low** — это записанное решение из `## Open Questions`, принятое делегированием; менять его — выбор человека, а не правка кода. Маршрут `defer`: проверить читаемость на устройстве.
- `clearMarks` перечисляет mark'и, а активность читает `isMarkActive` — две точки правды о составе mark'ов. **false**: источник один (`EDITOR_MARK_NAMES` из `schema.ts`), `isMarkActive` берёт тип из той же схемы, дублирования нет.
- На коротком экране плака может занять заметную часть страницы. **false**: `#editor` — скроллер с `overflow: auto`, его автоматический минимум равен нулю, поэтому текст остаётся прокручиваемым, а не выдавливается.

## Design Notes

`#editor` — единственный скроллер (`flex: 1 1 auto; overflow: auto`) при `html, body { height: 100% }`, поэтому сосед после него уже стоит у нижнего края: ни `fixed`, ни `sticky` не нужны, а текст физически не может под неё уехать. Высоту навигации знает только `AppBottomInset` (репорт `onLayout`), поэтому отступ считает нативная сторона и он живёт в `shared/ui` — как предписывает `Screen.tsx`. При открытой клавиатуре `KeyboardAvoidingView` уже поднимает содержимое, а окно Android 15 с edge-to-edge не уменьшается: навигация остаётся за клавиатурой, и оставленный отступ повис бы на её высоту. Сброс — не переключатель, поэтому у элемента панели появился флаг `toggle`.

## Verification

**Commands:**
- `npm run editor:build` — expected: `EDITOR_NETWORK_MARKERS=none`, ассет пересобран.
- `npm run typecheck` — expected: 0 ошибок.
- `npm run lint` — expected: 0 находок.
- `npm run steiger` — expected: границы слоёв без диагностик.
- `npm run test` — expected: всё зелёное, включая `determinism.test.ts`.

**Manual checks (если CLI не покрывает):**
- Эмулятор в этой сессии не поднимался: «плака над клавиатурой» остаётся приёмкой на устройстве (`expo run:android`, текстовая заметка, курсор в тексте) и проверяется значениями: резолвер, разметка, ассет.
