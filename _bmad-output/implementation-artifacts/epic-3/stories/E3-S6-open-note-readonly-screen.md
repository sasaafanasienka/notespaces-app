---
story: E3-S6
epic: 3
title: "Экран открытой заметки — переход из списка, read-only нативный рендер Y.Text/Y.XmlFragment, индикатор соединения, loading/error/unavailable"
status: done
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

- [x] Маршрут `app/note/[noteId].tsx` + регистрация в `app/_layout.tsx`; `onPress` у строки и `router.push`;
  `.expo/types/router.d.ts` удалён/перегенерирован перед `tsc` (файл gitignored, в коммит не входит).
- [x] `noteBody.ts`: разбор `Y.XmlFragment` (параграфы, H1/H2, bold/italic/underline/strike, неизвестное) + тесты.
- [x] `NoteBody.tsx` / `NoteTitle.tsx` / `NoteConnectionBadge.tsx` на `shared/ui` и токенах, `testID` состояний.
- [x] `noteViewState.ts`: «сессия + загрузка + соединение → экран», тест на все комбинации.
- [x] `noteSession.ts`: чистый контроллер открытия/закрытия/смены ключа и `epoch`; тест-страж React Compiler.
- [x] `useOpenNote`: загрузка контента (snapshot + tail через S4/S5 API), подписка на статус, `setOpenNoteId`.
- [x] `loading`/`error` с повтором/`unavailable` с причиной; пустой заголовок; живой апдейт заголовка.
- [x] Устройство, AC10: после `am force-stop`/`am start` приложение открывается на списке — заметку открыть
  заново; затем офлайн, `offline`, контент из снапшота; сеть назад — `connected`.
- [x] Устройство, AC9: офлайн + `missing` → `error` с повтором; `unavailable` — через вытеснение на малом
  `contentBudgetBytes` (`EVICTED`, локальная правка конфига без коммита), либо открытый вопрос с причиной.
- [x] Evidence-скриншоты и `measurements.md` § S3.1.
- [x] Гейты 0 и grep-AC; отчёт по стори; коммит `feat(E3-S6): …`.

## Отчёт по сборке

### Что построено

- `app/note/[noteId].tsx` — маршрут заметки: тонкая обёртка, `noteId` из пути (не из позиции списка).
- `app/_layout.tsx` — `<Stack.Screen name="note/[noteId]" />` внутри `Stack.Protected` (`AUTHENTICATED`/`DEGRADED`).
- `src/entities/note/model/noteBody.ts` — чистое ядро разбора `Y.XmlFragment('body')`: параграфы, H1/H2,
  marks из `toDelta()`, типизированные предупреждения вместо `throw`; `readNoteTitle` из `Y.Text('title')`.
- `src/entities/note/model/noteSession.ts` — чистый контроллер: ключ `(userId, noteId, epoch)`, «локальные данные →
  сеть», последовательная очередь портов (`onUpdate` → `receiveRemoteUpdate`, `onDV` → `compactWithDurableStateVector`),
  сокет на пару, `ACCESS_REVOKED`/`NOTE_DELETED`, `setOpenNoteId` (AD-55).
- `src/entities/note/model/useOpenNote.ts` — React-связка: `useSyncExternalStore` + два эффекта (активация ключа и
  размонтирование); HTTP-клиент, тикет-провайдер, `AppState`, `getEpoch` — из среза.
- `src/entities/note/model/ticketDiagnostics.ts` — диагностика отказа тикета: `kind`/HTTP-статус/код/длина сообщения
  в logcat (без тикета, URL и текста — AD-39), чтобы на устройстве отличать «нет сети» от «сервер отказал».
- `src/entities/note/ui/{NoteBody,NoteTitle,NoteConnectionBadge}.tsx` — нативный read-only рендер и индикатор.
- `src/pages/note-view/*` — экран: `model/noteViewState.ts` (чистое ядро «сессия + загрузка + соединение → экран»),
  `loading` (8 скелетонов), `error` с повтором, `unavailable` с причиной, `model/noteViewDiagnostics.ts` (замеры).
- Правки Epic 2 — ровно три (см. ниже).
- Публичный API контентного слоя: реэкспорт имён корней схемы (`TEXT_ROOT`/`TITLE_ROOT`/`CHECKLIST_ROOT`), чтобы
  второй литерал `'body'` не разошёлся с guard'ом схемы.

### Устройство: сценарий AC10 (дословно)

Стенд: `emulator-5554` (x86_64, API 37), release-сборка, staging-аккаунт из `.env.local`. Часы эмулятора
синхронизированы с хостом (см. отклонение 3).

```powershell
adb -s emulator-5554 uninstall com.sasaafanasienka.notespacesapp            # Success
adb -s emulator-5554 install -r android\app\build\outputs\apk\release\app-release.apk  # Success
adb -s emulator-5554 shell am start -W -n com.sasaafanasienka.notespacesapp/.MainActivity
# TotalTime: 1090 (чистая установка), экран входа
# вход: тапы 540,1212 и 540,1460, символы по одному (пауза 90–110 мс), submit 540,1620
adb -s emulator-5554 shell uiautomator dump /sdcard/d.xml
# notes-list-total = «Всего: 25»
adb -s emulator-5554 shell input tap 540 580
# note-view-screen; note-title = staging hitl; note-view-content; note-connection-connected
# logcat: [S3.1] note-open blocks=0 spans=0 documentBytes=83 mountToFirstBlockMs=40
#         [S3.1] connection=connected sinceMountMs=1655
adb -s emulator-5554 shell cmd connectivity airplane-mode enable
adb -s emulator-5554 shell am force-stop com.sasaafanasienka.notespacesapp
adb -s emulator-5554 shell am start -W -n com.sasaafanasienka.notespacesapp/.MainActivity
# TotalTime: 493; приложение открылось на СПИСКЕ (notes-list-screen, «Всего: 25»,
# session-notice-degraded). Маршрут открытой заметки не восстановился — ожидаемо.
adb -s emulator-5554 shell input tap 540 838    # строка смещена баннером: bounds [42,715][1038,962]
# note-view-content; note-title = staging hitl; note-connection-offline
# logcat: connection=offline; note-open … mountToFirstBlockMs=42
adb -s emulator-5554 shell cmd connectivity airplane-mode disable
```

Возврат сети в этом прогоне **не** дал `connected`: сессия после офлайн-холодного старта восстановилась с
`userId = null`, а сокет без `userId` не открывается (см. отклонение 1 и открытый вопрос 1). Восстановление
соединения без перезапуска процесса снято отдельным шагом на том же стенде:

```powershell
adb -s emulator-5554 shell input keyevent 3        # background
# connection=offline sinceMountMs=5141 (движок закрыл сокет по AppState)
adb -s emulator-5554 shell am start -W -n com.sasaafanasienka.notespacesapp/.MainActivity
# connection=connected sinceMountMs=11915; экран тот же, note-connection-connected
```

Скриншоты: `E3-S6-list-25.png`, `E3-S6-note-connected.png`, `E3-S6-offline-list.png`, `E3-S6-note-offline.png`,
`E3-S6-note-reconnected.png`, `E3-S6-final-list-25.png`, `E3-S6-final-note-connected.png`.

### Устройство: AC9 — семантика офлайна и достижимость `unavailable`

**Офлайн + отсутствующий контент → `error` с повтором (не `unavailable`).** Чистая установка, вход, сразу
`am force-stop` (как только в списке появилось «Всего: 25»), авиарежим, запуск, прокрутка до строк без
снапшота, тап:

```powershell
adb -s emulator-5554 shell input tap 540 2150      # строка без локального контента
# note-view-error + note-view-retry, note-connection-offline
adb -s emulator-5554 shell cmd connectivity airplane-mode disable
adb -s emulator-5554 shell input tap 540 605       # «Повторить»
# note-view-content + note-title = staging hitl (контент скачался после возврата сети)
```

Скриншоты: `E3-S6-note-error-offline.png` → `E3-S6-note-retry-loaded.png`.

**`unavailable` достигнут вариантом «а» (вытеснение).** Локальная правка `CONTENT_BUDGET_BYTES = 1024`
(`src/shared/config/content.ts`, в коммит не вошла, после доказательств значение возвращено) → сборка →
чистая установка → вход → прокрутка списка (окно prefetch двигается, старые заметки выходят из защиты):

```powershell
# logcat: [content] prefetch window=21 … budget=1024 evicted=4 exhausted=true
# список: 4 строки с note-row-content-unavailable
adb -s emulator-5554 shell cmd connectivity airplane-mode enable
adb -s emulator-5554 shell input tap 540 1129      # note-row-01M75ZKAM5YJXAH0ZR43E5CEJ8
# note-view-unavailable + note-view-unavailable-reason =
#   «контент вытеснен с устройства по бюджету»; note-connection-offline
```

Скриншоты: `E3-S6-list-evicted.png` (список с `note-row-content-unavailable`), `E3-S6-note-unavailable-evicted.png`.
Вариант «б» (одноразовая заметка с `404`) не использовался.

### Числа § S3.1

Выписаны в `measurements.md` § S3.1 вместе с методикой и командами: тап → первый блок — **медиана 67 мс**
(n = 5, p90 74 мс), `offline → connected` — **медиана 1454 мс** (n = 5, p90 2477 мс), блоков/ранов — **0/0**
(все 25 заметок staging содержат только `title`), размер отрендеренного документа — **83 байта**.

### Grep-AC (фактические результаты)

| Проверка | Результат |
| --- | --- |
| `heroui-native` вне `src/shared/ui` | 0 |
| `StyleSheet.create` | 0 |
| hex вне `src/shared/ui/tokens` (+ тесты) | 0 |
| `shared/lib` в `src/pages` | 0 |
| `react-native-webview`/`TextInput`/`contentEditable`/`onChangeText` в `src/pages/note-view`, `src/entities/note`, `app/note` | 0 |
| `fetch(` в `src/pages`, `src/entities` | 0 |
| `new WebSocket` вне `src/shared/lib/realtime` (+ тесты) | 0 |

### Гейты

| Команда | Код | Итог |
| --- | --- | --- |
| `npx tsc --noEmit` (после удаления `.expo/types/router.d.ts`) | 0 | ошибок нет |
| `npx oxlint` | 0 | 0 warnings, 0 errors (275 файлов) |
| `npx steiger ./src` | 0 | No problems found |
| `npx vitest run` | 0 | 89 файлов, **1036** тестов |
| `npm run ci` | 0 | все четыре гейта зелёные |

### Ровно три правки Epic 2

1. `src/entities/note/ui/NoteListRow.tsx` — проп `onPress?: (noteId: string) => void`, строка обёрнута в
   `Pressable`; прежний `testID` `note-row-<id>` сохранён на нажимаемом узле.
2. `src/pages/notes-list/ui/NotesListPage.tsx` — `useRouter()` и `router.push('/note/' + noteId)`; поведение
   списка, prefetch, бюджет и сессия не менялись.
3. `app/_layout.tsx` — регистрация `<Stack.Screen name="note/[noteId]" />` в защищённой группе.

### Отклонения

1. **`userId` не восстанавливается после офлайн-холодного старта.** `session.bootstrap()` в `DEGRADED`, затем
   первый успешный refresh диспатчит `refreshed` с `snapshot.userId`, то есть `null`. Контроллер S6 сознательно
   не открывает сокет без `userId` (AD-33: ключ `(userId, noteId)`), поэтому после возврата сети индикатор остаётся
   `offline` до повторного входа/foreground-цикла. Проверено логом `page session=AUTHENTICATED user=null`. Это
   пробел сессии (Epic 2), а не экрана; запись в `deferred-work.md`, открытый вопрос 1.
2. **На staging нет заметок с непустым телом.** Независимая проверка `GET /notes/{id}/content` + разбор Yjs:
   `body.length = 0` у всех проверенных заметок, документ — 83 байта (`title` + `meta`). Поэтому «тело из документа»
   на устройстве пустое; рендер параграфов/H1/H2/marks доказан тестами на тестовых документах (AD-43), а не
   подстановкой данных в staging. `deferred-work.md`, открытый вопрос 2.
3. **Часы эмулятора отставали на ~24 с.** Тикет отклонялся проверкой возраста (`expiresAt > now + 60 с + 5 с`),
   индикатор честно показывал `offline` с `code=TICKET_FAILED`. Стенд перезапущен (часы гостя снова с хоста),
   после чего `connected` стабилен. Это гигиена стенда; допуск 5 с — контракт E3-S2.
4. **Аварийное закрытие `1006` останавливает соединение.** Таблица AD-33 не содержит `1006`; движок даёт
   `UNKNOWN_CLOSE_CODE` → `stop`, поэтому возврат сети при открытой заметке сам не переподключается (только
   повторное открытие или foreground). Поведение движка S3; запись в `deferred-work.md`, открытый вопрос 3.
5. **`note-row-content-missing` не означает «снапшота нет».** Строка решает состояние по `notes.title` и реестру
   недоступности, поэтому свежескачанный контент с ещё не записанным заголовком тоже показывает «контент не
   загружен». Для AC9 сценарий строился по фактически отсутствующему снапшоту; правка списка — вне трёх
   разрешённых правок. `deferred-work.md`.
6. **`reconnecting` на устройстве виден только при отказах тикета** (авиарежим, `TICKET_FAILED attempt=5`), а не
   при аварийном закрытии (см. отклонение 4). Состояние подтверждено скриншотом и тестом движка (S3).
7. **Вложенные куски текста рисуются RN `Text`** (`src/entities/note/ui/NoteBody.tsx`): вложенный `Typography`
   кита задаёт свой размер шрифта и внутри H1 превратил бы marked-кусок в текст тела. AD-52 запрещает импорт кита
   вне `shared/ui`; RN-примитив с классом marks — не кит и не `StyleSheet`.
8. **Добавлена диагностика** `src/pages/note-view/model/noteViewDiagnostics.ts` (строка `[S3.1] …` на открытие и на
   смену соединения) и `src/entities/note/model/ticketDiagnostics.ts` (`[S3.2] ticket-failed kind/status/code/len`).
   Нужны для замеров NFR6 и для различимости отказов на устройстве; печатаются только коды и длины (AD-39).
9. **Публичный API контентного слоя расширен** реэкспортом имён корней схемы (`TEXT_ROOT`, `TITLE_ROOT`,
   `CHECKLIST_ROOT`), чтобы `entities/note` не держал второй литерал `'body'`. Тип тела назван `NoteBodyDocument`
   (имя `NoteBody` занято компонентом).
10. **`.expo/types/router.d.ts` удалён перед `tsc`** (файл gitignored и устаревает после нового маршрута; AC1 это
    предписывает). В коммит не входит.
11. **`baseline_commit` оставлен `7a03169`** (правило «не перезаписывать»); фактический diff — от `72dd1e4` (HEAD
    после S5).

### Открытые вопросы

1. **Кто восстанавливает `userId`.** Экрану нужен `userId` для ключа AD-33, а сессия после офлайн-холодного старта
   его не отдаёт. Варианты: (а) сессия восстанавливает `userId` из vault/JWT и диспатчит `refreshed` с ним (правка
   Epic 2, вне разрешённых трёх); (б) realtime получает идентификатор из тикета и ключуется иначе — противоречит
   AD-33 и рискует утечкой сокета между аккаунтами. Рекомендация — (а).
2. **Доказательство непустого тела на устройстве.** Нужен сценарий второго клиента (live-update, E3-S8) или
   заметка с телом, созданная вне этого клиента. Пока доказательство — тесты `noteBody`/`noteSession`.
3. **`1006` и возврат сети.** Нужно решение S7/S8: backoff для анормального закрытия либо явный reconnect по
   foreground для открытой заметки. Сейчас после потери сети пользователь видит `offline` до повторного открытия.


## Review Triage Log

Ревью проведено инлайном тремя линзами (субагенты на этой глубине делегирования недоступны): Blind Hunter
(чтение диффа целиком: 40 файлов, +3452/−19, из них 13 PNG — код и тесты просмотрены построчно), Edge Case
Hunter (ветви разбора/состояний и границы: пустой документ, узел без текста, `CHECKLIST`, ложные marks, гонка
«уход с экрана во время загрузки», смена ключа/epoch) и Verification Gap (поведение → потребитель → тест).
После патчей гейты перезапущены: `tsc` 0, `oxlint` 0, `steiger` 0, `vitest` 0 — 89 файлов / 1036 тестов,
`npm run ci` 0. Итерация ревью — 1.

| № | Находка | Вердикт | Что установлено и куда направлено |
| --- | --- | --- | --- |
| 1 | `openRealtime` вызывался в ветке смены состояния сессии вне `try`: бросающий порт (дефект URL/state vector) дал бы unhandled rejection из `activate` | `high` | **patch** — `deps.realtime.open` обёрнут в `try/catch`: состояние получает `error` и `connection=offline`, `connectionCode=SOCKET_FAILED`; тест «бросающий порт realtime не превращается в unhandled rejection». |
| 2 | Чтение `body` у чек-листа создало бы чужой корень и сломало guard схемы (AD-43) | `medium` | Код уже проверял `noteType === 'TEXT'`; **patch** — тест «чек-лист не читает и не создаёт корень body» (проверяет `doc.share.has('body') === false`). |
| 3 | `deactivate` во время загрузки мог прикрепить документ и открыть сокет после закрытия | `medium` | Код уже отбрасывал результат по `session.closing`; **patch** — тест «уход с экрана во время загрузки не оставляет документ и сокет» (с гейтом на `readNote`). |
| 4 | На устройстве тикет падал, а индикатор показывал только `offline` — причину не отличить от «нет сети» | `high` | **patch** — `ticketDiagnostics` (`kind`/статус/код/длина, без тикета и текста) + тесты. Находка сразу дала диагноз: `kind=invalid-response` → проверка возраста тикета → часы эмулятора отставали на ~24 с (отклонение 3). |
| 5 | AC10 «сеть назад → `connected`» не наступил после офлайн-холодного старта | `high` | Реально. Причина вне стори: `refreshed` диспатчится с `snapshot.userId = null`, сокет без `userId` не открывается (AD-33). Обход в экране запрещён → **defer** в `deferred-work.md` + открытый вопрос 1; восстановление без перезапуска дополнительно доказано foreground-циклом (`offline → connected`, 5141 → 11915 мс). |
| 6 | AC10 требует «тело из документа», а на staging у всех заметок тело пустое | `medium` | Реально и не зависит от кода: `GET /notes/{id}/content` + разбор Yjs дают `body.length = 0` у всех проверенных заметок (83 байта). **defer** в `deferred-work.md` + открытый вопрос 2; рендер блоков доказан тестами AD-43. |
| 7 | Аварийное закрытие `1006` останавливает соединение: возврат сети сам не переподключает | `medium` | Поведение движка S3 (`UNKNOWN_CLOSE_CODE` → `stop`), таблица AD-33 не содержит `1006`. **defer** в `deferred-work.md` + открытый вопрос 3 (решение S7/S8). |
| 8 | `note-row-content-missing` показывается и для заметок со снапшотом, но без записанного `notes.title` | `low` | Реально (проверено на устройстве: открытие шло из снапшота). Правка поведения списка — вне трёх разрешённых правок Epic 2 → **defer** в `deferred-work.md`. |
| 9 | Предупреждение `unexpected-text` копировало текст документа в диагностику | `low` | **patch** — `detail: 'text'`: в предупреждении остаётся факт узла, а не контент (AD-39). |
| 10 | Ветви «узел без текста», «ложные marks», «`level` строкой» не были покрыты | `low` | **patch** — три теста: `Y.XmlHook` → блок есть, `spans = []`, `unsupported-child`; `bold: false`/`italic: 0` не включают mark, `'true'` включает; `level: '1'` распознаётся как H1. |
| 11 | `ticketDiagnostics` не был покрыт тестом | `low` | **patch** — тест: успех не логируется, отказ печатает код/статус/флаг/длину и не печатает сообщение, неизвестная ошибка идёт как `unknown`. |
| 12 | `documentBytes` считается один раз при открытии и устаревает после живых апдейтов | `low` | Принято: это замер AC11 «размер отрендеренного документа» на открытии, а не состояние экрана; повторное кодирование на каждый апдейт дороже пользы. Зафиксировано комментарием. |
| 13 | Диагностические `useEffect` в `src/pages/note-view` — AC8 запрещает эффекты, от зависимостей которых зависит корректность | `low` | Принято: зависимости влияют только на число строк лога; повторы исключены рефами, жизненный цикл (сокет, документ, ключ) — в чистом контроллере. |
| 14 | RN `Text` для вложенных кусков в `entities/note/ui` — «примитив вне `shared/ui`» | `low` | Принято и обосновано: вложенный `Typography` кита задаёт свой размер шрифта и внутри H1 сделал бы marked-кусок телом; AD-52 запрещает кит, а не RN-примитив. Отклонение 7. |
| 15 | `resolveNoteView` показывает «Заметка пуста» и при пустом заголовке, и при пустом теле | `false` | Это и есть AD-47: явное состояние вместо пустого экрана. Комбинации покрыты тестом; поведение оставлено. |
| 16 | `retry()` во время идущей загрузки — no-op | `low` | Кнопка существует только в состоянии `error`, поэтому нажать её во время `loading` нельзя; защита `busy` нужна от двойного тапа. Принято. |
| 17 | `hasNoteBodyText` экспортировалась, но потребителя не было | `low` | **patch** — функция удалена (вместе с экспортом и ассертом): мёртвый публичный API хуже отсутствующего. |
| 18 | Типы маршрутов: `.expo/types/router.d.ts` устаревает после нового маршрута | `low` | Файл gitignored; удалён перед `tsc`, проверка без него проходит (AC1 это предписывает). В коммит не входит. |

Итог: `intent_gap` и `bad_spec` отсутствуют — цикл возврата не требуется; шесть находок исправлены патчами
(включая одну `high` про unhandled rejection и одну `high` про диагностику тикета), три переведены в
`deferred-work.md` (плюс одна как следствие), остальные отклонены с обоснованием. Петля ревью — итерация 1.

## Пост-фикс приёмки: принципал после DEGRADED → AUTHENTICATED

Находка 5 (офлайн-холодный старт не восстанавливает `userId`) закрыта частично на уровне движка сессии, без
расширения объёма экрана:

- `shared/lib/session/controller.ts`: после успешного refresh из `DEGRADED` при `userId === null` движок
  асинхронно (микрозадачей, вне single-flight) вызывает `GET /me` и восстанавливает принципал; повторные
  вызовы схлопываются, смена `epoch` отменяет запись, отказ `/me` не переводит сессию в `REJECTED`.
- Тест `controller.test.ts` расширен: `DEGRADED` → refresh → `/me` → `AUTHENTICATED` с `userId`, ровно три
  запроса (`refresh`, `refresh`, `/me`); холодный старт по-прежнему делает один `/me` (без дубля).
- Что осталось: переход `DEGRADED → AUTHENTICATED` по-прежнему требует **триггера refresh** (401/foreground-
  refresh). Сам по себе возврат сети без запроса сессию не поднимает — это политика Epic 2 (AD-36), а не экран;
  запись остаётся в `deferred-work.md` как открытый вопрос. Эпик-приёмка «разрыв в открытой заметке» этим не
  блокируется: там сессия остаётся `AUTHENTICATED`, а сокет переподключается по backoff.

Проверено: `npx vitest run src/shared/lib/session/__tests__/controller.test.ts` — 22/22; полный
`npm run ci` — 0 (89 файлов, 1036 тестов).
