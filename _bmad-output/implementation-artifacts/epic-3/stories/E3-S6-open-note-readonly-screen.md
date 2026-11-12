---
story: E3-S6
epic: 3
title: "Экран открытой заметки — переход из списка, read-only нативный рендер Y.Text/Y.XmlFragment, индикатор соединения, loading/error/unavailable"
status: ready-for-dev
baseline_commit: 7a03169
depends_on: [E3-S5]
ad: [AD-24, AD-26, AD-27, AD-33, AD-35, AD-41, AD-43, AD-47, AD-50, AD-52, AD-53, AD-55]
requirements: [FR10, FR11, FR12, NFR1, NFR2, NFR5, NFR7, NFR8, NFR9, UX-DR1, UX-DR2, UX-DR3, UX-DR4]
---

# E3-S6 — Экран открытой заметки (read-only)

## Цель

Пользователь тапает строку списка и видит настоящий текст заметки: заголовок из `doc.getText('title')`, тело
из `doc.getXmlFragment('body')` — параграфы, H1/H2, bold/italic/underline/strike, — нативно и только для
чтения, с честным индикатором соединения и явными состояниями `loading`/`error`/`unavailable`. Ни WebView,
ни ввода, ни каретки. Открытая заметка защищена от вытеснения, возврат к списку не ломает prefetch, офлайн и
бюджет.

## User story

Как пользователь, я хочу открыть заметку из списка и читать её настоящий текст, видеть, есть ли связь, и
понимать, почему контента нет, чтобы приложение не показывало пустой экран вместо ответа.

## Acceptance Criteria

**AC1**
**Given** список заметок с реальной проекцией (Epic 2),
**When** тапаю строку,
**Then** открывается маршрут `/note/{noteId}` (`app/note/[noteId].tsx`), экран запрашивает заметку по id, а не
по позиции в списке,
**And** возврат назад показывает тот же список: `notes-list-total` не изменился, окно prefetch не
пересоздалось, `DEGRADED`-баннер и офлайн-чтение работают как до открытия,
**And** правки Epic 2 строго перечислены и минимальны: `NoteListRow` получает проп `onPress`, страница списка
передаёт `router.push('/note/' + id)`, `app/_layout.tsx` регистрирует `<Stack.Screen name="note/[noteId]" />`
внутри `Stack.Protected` для `AUTHENTICATED`/`DEGRADED`; ничего другого в списке не меняется,
**And** типы маршрутов не ломают сборку: `.expo/types/router.d.ts` — сгенерированный и gitignored файл
(`.gitignore` содержит `.expo/`, а `tsconfig.include` подключает `.expo/types/**/*.ts`), после добавления
`app/note/[noteId].tsx` он устаревает, поэтому перед `npx tsc --noEmit` его удаляют или перегенерируют
(`npx expo customize tsconfig.json` / запуск dev-сервера); проверено, что без файла `tsc --noEmit` проходит,
и в коммит он не входит.

**AC2**
**Given** заметку, у которой нет локального контента,
**When** экран открывается,
**Then** показывается `loading` (не менее 8 скелетонов, `testID="note-view-loading"`), затем либо контент,
либо явное состояние (`error` с повтором или `unavailable` с причиной),
**And** при сетевом отказе (`429`/`503`/сеть) и при офлайне без локального контента — `error` с текстом и
кнопкой повтора (`note-view-error`, `note-view-retry`), повтор перезапускает загрузку и не теряет уже
показанный контент,
**And** при терминальных `404`/`409`/несовместимой схеме, а также при `EVICTED` (AD-55) — `unavailable`
(`note-view-unavailable`) с текстом «контент не загружен» и причиной, без бесконечного ретрая; офлайн при
отсутствующем контенте **не** называется `unavailable`, если нет терминальной причины/отметки вытеснения,
**And** приоритет однозначен: отметка (`EVICTED`/терминальная причина) сильнее отсутствия строки — офлайн +
`EVICTED` → `unavailable`, офлайн + `missing` без отметки → `error` с повтором.

**AC3**
**Given** загруженный документ,
**When** экран рендерит заголовок,
**Then** заголовок берётся из `doc.getText('title')`, а **не** из `notes.title` (проверяется тестом: колонка
подменена, экран показывает текст документа),
**And** пустой заголовок не оставляет пустую строку: заголовок скрывается, тело рендерится,
**And** живой апдейт заголовка (S3 → S4) меняет его на экране без перезапуска приложения.

**AC4**
**Given** `doc.getXmlFragment('body')`,
**When** экран рендерит тело,
**Then** рендер нативный и read-only: параграфы (`XmlElement('paragraph')`), заголовки
(`XmlElement('heading')` с `level` 1 или 2), marks `bold`/`italic`/`underline`/`strike` из атрибутов
`Y.XmlText`; число блоков равно длине фрагмента,
**And** ни одного элемента ввода: grep по `react-native-webview`, `TextInput`, `contentEditable`,
`onChangeText` в `src/pages/note-view`, `src/entities/note` и `app/note` — 0,
**And** неизвестный элемент/атрибут не роняет экран: его текст рендерится как параграф, факт фиксируется
типизированным предупреждением (без `throw`), тест на документ с `XmlElement('weird')`,
**And** разбор фрагмента вынесен в чистое ядро `src/entities/note/model/noteBody.ts`
(`readNoteBody(fragment)` → блоки и раны) и покрыт тестами без рендера (test-only документы, AD-43).

**AC5**
**Given** открытую заметку,
**When** смотрю индикатор,
**Then** видны ровно четыре различимых состояния с `testID`: `note-connection-connected` («Подключено»),
`note-connection-reconnecting` («Переподключение…»), `note-connection-offline` («Нет связи»),
`note-connection-read-only` («Только чтение»),
**And** `connected` — только после `open` и отправленного sync-step-1; `reconnecting` — только пока
запланирована попытка; `offline` — background/`DEGRADED`/`1002`/`1009`/исчерпанный `4001`;
`read-only` — `REJECTED`/`4002`/`NOTE_GENERATION_STALE`,
**And** отображение «состояние сессии + состояние загрузки + состояние соединения → экран» реализовано чистой
функцией `src/pages/note-view/model/noteViewState.ts` и покрыто тестом на все комбинации (без рендера).

**AC6**
**Given** состояния сессии,
**When** открываю заметку,
**Then** в `AUTHENTICATED` создаётся ровно один сокет на `(userId, noteId)`; в `DEGRADED` сокет **не**
создаётся (`new WebSocket` — 0 вызовов), контент читается из локального снапшота, индикатор `offline`;
в `REJECTED` — сокета нет, индикатор `read-only`, экран показывает то, что есть локально,
**And** уход с экрана закрывает сокет и снимает таймеры; уход в background закрывает сокет (S3) и не
переподключается,
**And** смена аккаунта в одном процессе не оставляет открытым сокет прошлого пользователя (регрессионный
тест-страж на чистом контроллере, см. AC8).

**AC7**
**Given** открытую заметку и бюджет контента (AD-55),
**When** экран смонтирован,
**Then** `setOpenNoteId(noteId)` держит её строки защищёнными: тест на синтетическом бюджете показывает
`evicted = 0` для этой заметки и `notes`/`title` не тронуты; после размонтирования защита снимается
(`setOpenNoteId(null)`) и вытеснение снова может её выбрать,
**And** prefetch и бюджет не «залипают»: после возврата к списку `[content] prefetch …` снова работает.

**AC8**
**Given** React Compiler включён (`app.json → experiments.reactCompiler: true`),
**When** пишу хук открытой заметки,
**Then** логика жизненного цикла (открыть/закрыть сокет, загрузить контент, обработать смену `noteId`/`epoch`)
живёт в чистом контроллере `src/entities/note/model/noteSession.ts`, у которого есть прямой тест, а React-хук
только связывает его с жизненным циклом,
**And** тест-страж: `key(noteId=A, epoch=1)` → `key(noteId=B, epoch=1)` и `key(A, epoch=1)` → `key(A, epoch=2)`
дают ровно одно закрытие и одно открытие, без «залипшего» сокета; значения передаются в замыкание/вызов, а
не через рукописные массивы зависимостей,
**And** в `src/pages/note-view` нет `useMemo`/`useEffect` с массивами зависимостей, от которых зависит
корректность (проверяется ревью и тестом контроллера, а не «глазами»).

**AC9**
**Given** `unavailable` — состояние, которого Epic 2 не показал на устройстве (дефект 7.2), и семантику
состояний из AC2 (`unavailable` = терминальный `404`/`409`/схема или `EVICTED` по AD-55; офлайн без контента —
`error` с повтором),
**When** выполняю сценарии на устройстве,
**Then** **семантика офлайна проверена детерминированно:** заметка вне окна prefetch (прокрутить список до
конца, взять строку с `note-row-content-missing`), авиарежим включён, контента нет → тап по строке →
`note-view-error` («не удалось загрузить контент», кнопка `note-view-retry`), **не** `unavailable`; после
выключения сети повтор загружает контент,
**And** **`unavailable` достигается через вытеснение (вариант «а»):** сборка с синтетически малым
`contentBudgetBytes` (локальная правка конфига, в коммит не входит, после снятия доказательств значение
возвращается) → prefetch/скролл выводят часть заметок из окна → вытеснение ставит отметку `EVICTED` (AD-55) →
авиарежим → тап по вытесненной строке → `note-view-unavailable` с причиной `EVICTED`, подтверждённый
`adb shell uiautomator dump` и скриншотом; возврат к списку показывает у этой строки
`note-row-content-unavailable`,
**And** вариант «б» (одноразовая заметка с `404`) **не используется**: клиент не создаёт заметок (PRD §4), а
подложить чужой id в проекцию значило бы править строки в обход контракта,
**And** если и вариант «а» недостижим без расширения объёма (например, вытеснение не выбирает кандидатов на
стенде), факт фиксируется в отчёте стори как открытый вопрос с причиной и записью в `deferred-work.md` —
«проверено тестами» вместо устройства не пишется; `noteViewState.test.ts` в этом случае остаётся единственным
доказательством.

**AC10**
**Given** staging и release-сборку x86_64,
**When** выполняю сценарий на `emulator-5554`,
**Then** по шагам: чистая установка → вход → список 25 → тап по строке → заголовок `staging hitl` и тело из
документа → индикатор `connected` → `am force-stop` + `am start -W` (без сети) → приложение открывается на
**списке** (маршрут открытой заметки не восстанавливается сам — это ожидаемое поведение) → тап по той же строке
→ заметка открывается из снапшота, индикатор `offline`, контент на месте → сеть назад → `connected` без
перезапуска,
**And** шаги, точные команды и наблюдаемый результат записаны в отчёт стори; на ключевые экраны сняты
скриншоты в `_bmad-output/implementation-artifacts/evidence/` (`cmd /c "adb exec-out screencap -p > …"`).

**AC11**
**Given** замеры (NFR6),
**When** записываю числа,
**Then** в `measurements.md` появляется раздел S3.1: время от тапа до первого отрендеренного блока (n ≥ 5,
медиана), число блоков и ранов на реальной заметке, длительность перехода между состояниями индикатора
(`offline → reconnecting → connected`), размер отрендеренного документа,
**And** методика и команды — рядом с числами; числа не дублируются в коде.

**AC12**
**Given** гейты и границы,
**When** запускаю проверки,
**Then** `npm run ci` — 0; `heroui-native` только в `src/shared/ui`; hex только в токенах;
`StyleSheet.create` только в `src/shared/ui`; `shared/lib` в `src/pages` — 0; `fetch(` в `src/pages`/
`src/entities` — 0; `new WebSocket` — только `src/shared/lib/realtime` (+ тесты); стрелки «стили по месту» нет.

## Файлы/пути

- `app/note/[noteId].tsx` — маршрут открытой заметки (тонкая обёртка над страницей)
- `app/_layout.tsx` — регистрация `<Stack.Screen name="note/[noteId]" />` (узкая правка Epic 2)
- `src/pages/note-view/index.ts`, `.../ui/NoteViewPage.tsx`, `.../ui/NoteViewLoading.tsx`,
  `.../ui/NoteViewError.tsx`, `.../ui/NoteViewUnavailable.tsx`, `.../model/noteViewState.ts`,
  `.../model/__tests__/noteViewState.test.ts`
- `src/entities/note/model/useOpenNote.ts` — React-связка (жизненный цикл + подписки)
- `src/entities/note/model/noteSession.ts` — чистый контроллер (открыть/закрыть, epoch, смена noteId)
- `src/entities/note/model/__tests__/noteSession.test.ts`
- `src/entities/note/model/noteBody.ts`, `.../model/__tests__/noteBody.test.ts` — разбор `Y.XmlFragment`
- `src/entities/note/ui/NoteBody.tsx`, `.../ui/NoteConnectionBadge.tsx`, `.../ui/NoteTitle.tsx`
- `src/entities/note/index.ts` — публичный API среза (добавляются `useOpenNote`, `readNoteBody`,
  `NoteConnectionBadge`, типы)
- `src/entities/note/ui/NoteListRow.tsx` — проп `onPress` (узкая правка Epic 2)
- `src/pages/notes-list/ui/NotesListPage.tsx` — `router.push('/note/' + id)` (узкая правка Epic 2)
- `src/entities/session/model/sessionAuth.ts` — переиспользуется как доступ к токену/refresh (без правок,
  если подписи совпадают)
- `_bmad-output/implementation-artifacts/evidence/E3-S6-*.png`
- `_bmad-output/implementation-artifacts/measurements.md` — раздел S3.1

## Проверка

```
npx tsc --noEmit                    # при ошибке типов маршрутов: удалить .expo/types/router.d.ts и повторить
npx oxlint
npx steiger ./src
npx vitest run
npm run ci
```

Grep-AC:

```powershell
Select-String -Path (Get-ChildItem app,src -Recurse -Include *.ts,*.tsx).FullName -Pattern 'heroui-native'        # только src/shared/ui
Select-String -Path (Get-ChildItem app,src -Recurse -Include *.ts,*.tsx).FullName -Pattern 'StyleSheet\.create'    # только src/shared/ui
Select-String -Path (Get-ChildItem app,src -Recurse -Include *.ts,*.tsx).FullName -Pattern '#[0-9a-fA-F]{3,8}\b'    # только src/shared/ui/tokens (+ тесты)
Select-String -Path (Get-ChildItem src\pages -Recurse -Include *.ts,*.tsx).FullName -Pattern 'shared/lib'          # пусто
Select-String -Path (Get-ChildItem src\pages\note-view,src\entities\note,app\note -Recurse -Include *.ts,*.tsx).FullName -Pattern 'react-native-webview|TextInput|contentEditable'  # пусто
Select-String -Path (Get-ChildItem src\pages,src\entities -Recurse -Include *.ts,*.tsx).FullName -Pattern '(?<![A-Za-z])fetch\('  # пусто
```

Устройство:

```powershell
.\gradlew.bat :app:assembleRelease -PreactNativeArchitectures=x86_64 --console=plain
adb -s emulator-5554 install -r android\app\build\outputs\apk\release\app-release.apk
adb -s emulator-5554 shell am force-stop com.sasaafanasienka.notespacesapp
adb -s emulator-5554 shell am start -W -n com.sasaafanasienka.notespacesapp/.MainActivity
adb -s emulator-5554 shell cmd connectivity airplane-mode enable      # AC9: офлайн+missing → error; вытеснение → unavailable
adb -s emulator-5554 shell uiautomator dump /sdcard/ui.xml; adb pull /sdcard/ui.xml
cmd /c "adb exec-out screencap -p > %TEMP%\E3-S6-note.png"
```

Тесты по частям:

```
npx vitest run src/pages/note-view
npx vitest run src/entities/note
```

## Вне объёма

Редактор, WebView/ProseMirror, любой ввод текста и клавиатура, awareness-UI и курсоры, outbox, `sync/*`,
создание/удаление/восстановление заметок, checklist и расписание, поиск, закладки, «поделиться», темы сверх
существующих, локализация, аналитика, Sentry, «пустые» `widgets`/`features` под будущее.

**Разрешённые правки Epic 2 (ровно три, узкие):** проп `onPress` у `NoteListRow`, `router.push` в
`NotesListPage`, регистрация маршрута в `app/_layout.tsx`. Поведение списка, prefetch, бюджет и сессия не
меняются.

## Ссылки на AD

- AD-24 — экран отрисовывается из локальных данных; сеть может обогатить, но не является условием показа.
- AD-26 — заголовок читается из документа; колонку пишет только контентный слой.
- AD-27 — `Y.Doc` — единственный владелец контента; экран его только читает, редактора нет.
- AD-33 — сокет открытой заметки один на пару; индикатор показывает реальное состояние движка.
- AD-35 — `read-only` при чужой/устаревшей generation; никакого автоматического rebase.
- AD-41 — данные — через `entities/*`, эфемерное состояние — в React, движок экрану не виден.
- AD-47 — до скачанного контента строка списка показывает плейсхолдер; открытая заметка показывает
  `unavailable`, а не пустоту.
- AD-50 — `pages` не импортируют `shared/lib`; экран работает через публичный API `entities/note`.
- AD-52, AD-53 — только обёртки `shared/ui` и семантические токены.
- AD-55 — открытая заметка защищена от вытеснения; после вытеснения — явное состояние «контент не загружен».

## Задачи (чеклист)

- [ ] Маршрут `app/note/[noteId].tsx` + регистрация в `app/_layout.tsx`; `onPress` у строки и `router.push`;
  `.expo/types/router.d.ts` удалён/перегенерирован перед `tsc` (файл gitignored, в коммит не входит).
- [ ] `noteBody.ts`: разбор `Y.XmlFragment` (параграфы, H1/H2, bold/italic/underline/strike, неизвестное) + тесты.
- [ ] `NoteBody.tsx` / `NoteTitle.tsx` / `NoteConnectionBadge.tsx` на `shared/ui` и токенах, `testID` состояний.
- [ ] `noteViewState.ts`: «сессия + загрузка + соединение → экран», тест на все комбинации.
- [ ] `noteSession.ts`: чистый контроллер открытия/закрытия/смены ключа и `epoch`; тест-страж React Compiler.
- [ ] `useOpenNote`: загрузка контента (snapshot + tail через S4/S5 API), подписка на статус, `setOpenNoteId`.
- [ ] `loading`/`error` с повтором/`unavailable` с причиной; пустой заголовок; живой апдейт заголовка.
- [ ] Устройство, AC10: после `am force-stop`/`am start` приложение открывается на списке — заметку открыть
  заново; затем офлайн, `offline`, контент из снапшота; сеть назад — `connected`.
- [ ] Устройство, AC9: офлайн + `missing` → `error` с повтором; `unavailable` — через вытеснение на малом
  `contentBudgetBytes` (`EVICTED`, локальная правка конфига без коммита), либо открытый вопрос с причиной.
- [ ] Evidence-скриншоты и `measurements.md` § S3.1.
- [ ] Гейты 0 и grep-AC; отчёт по стори; коммит `feat(E3-S6): …`.

## Отчёт по сборке

_Заполняется сборщиком._ Обязательно: сценарий на устройстве дословно (команды и наблюдаемые результаты),
достижим ли `unavailable` (и чем это доказано), числа § S3.1 (время до первого блока, блоки/раны, переходы
индикатора), что показали grep-AC (включая отсутствие `TextInput`/WebView), какие ровно правки Epic 2
сделаны, отклонения, открытые вопросы.
