---
title: 'Переходы между экранами не вспыхивают белым: тема стека из токенов'
type: 'bugfix'
created: '2026-11-24'
status: 'done'
route: 'oneshot'
baseline_commit: 'f8625bc60feb0c3d9d1c62d80244059c6598fd77'
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** При открытии заметки на тёмной теме вспыхивает ярко-белый экран: стек навигации не получает тему приложения, поэтому `native-stack` рисует экран и свой контейнер светлой темой `react-navigation` по умолчанию (`rgb(242,242,242)`), а `Screen` с `bg-bg` появляется только после монтирования. Правило «все промежуточные экраны и начальные состояния — из базового цвета темы» нарушено на уровне навигации, а не страницы.

**Approach:** Тема навигации задаётся один раз на корне приложения: `ThemeProvider` из `expo-router` с `DefaultTheme`/`DarkTheme`, у которых цвета заменены на семантические токены (`bg`, `text`, `border`, `accent`, `danger`). Тема — `'dark' | 'light'` — приходит из одного резолвера поверх `useColorScheme()`, а не из инлайновых тернаров по месту. Белое пятно в области WebView-редактора в этот кусок не входит: оно правится отдельной спекой.

</frozen-after-approval>

## Implementation Notes

- `Stack` в `app/_layout.tsx` без `theme`: `ExpoRoot` не передаёт `theme` в `NavigationContainer`, тот берёт `DefaultTheme` (`node_modules/expo-router/build/fork/NavigationContainer.js:56`), а `NativeStackView` кладёт `colors.background` и в контейнер (`nativeContainerStyle`, `NativeStackView.native.js:378-379`), и в `contentStyle` каждого экрана (`:304-309`) — отсюда `rgb(242,242,242)` на весь переход.
- `expo-router` уже экспортирует `ThemeProvider`, `DefaultTheme`, `DarkTheme`, `Theme` (`build/exports.d.ts:24-29`) — новых зависимостей нет, `@react-navigation/native` в `package.json` отсутствует и остаётся отсутствующим.
- `ThemeProvider` стоит в layout, то есть **ниже** `NavigationContainer`. Это штатный способ Expo Router: контекст темы читают экраны и `NativeStackView` (`useTheme()` в `NativeStackView.native.js:366`), который красит и `contentStyle`, и `nativeContainerStyle`, а сам `NavigationContainer` остаётся со светлой темой. Поэтому корневому `View` в `app/_layout.tsx` добавлен `bg-bg`: это подложка под навигатором, а не экран — корневой layout лежит выше `Stack` и своей темы не имеет.
- Новый резолвер: `src/shared/ui/tokens/themeScheme.ts` (чистая `themeScheme`; `null`/`undefined` → `light`) и `useThemeScheme.ts` (хук над `useColorScheme()`), экспорт из `src/shared/ui/tokens/index.ts` → `@/shared/ui`. Инлайновый тернар в `src/shared/ui/popover/PopoverCaret.tsx:33` заменён на хук: резолвер один.
- Почему `null` → `light`: `Appearance.getColorScheme()` возвращает `null` только когда нативного модуля `Appearance` нет вовсе (`react-native/Libraries/Utilities/Appearance.js:91-104`), а `uniwind` берёт схему из того же вызова и при `null` подставляет `Light` (`uniwind/dist/module/core/native/runtime.js:5`). Значения `tokens[theme]` и классы `bg-bg`/`text-text` сходятся на одном fallback'е.
- `app/providers/navigationTheme.ts` — `buildNavigationTheme(scheme)`: спред базовой темы (`DarkTheme`/`DefaultTheme`), цвета: `background`/`card` = `bg`, `text`, `border`, `primary` = `accent`, `notification` = `danger`. Спред (а не сборка с нуля) сохранён, чтобы не потерять `fonts`.
- `app/providers/index.tsx` оборачивает детей в `ThemeProvider` и мемоизирует тему по схеме (`useMemo`) — новый `.tsx` в `app/` не появился: `epic10Boundaries.test.ts` фиксирует точный список `.tsx`.
- `app/_layout.tsx` не потерял контракт: `<Stack.Screen … />` остались самозакрытыми и внутри `guard={!needsSignIn}` (`scheduleBoundary.test.ts:302-316`).
- Стражи: `src/shared/ui/tokens/__tests__/themeScheme.test.ts` (`dark`/`light`/`null`/`undefined`) и `src/test/__tests__/navigationTheme.test.ts` — сканирует код `navigationTheme.ts` без комментариев и проверяет, что все шесть ключей `colors` читают семантику, `card` равен `bg`, а сырых цветов нет. Импортировать `buildNavigationTheme` в тест нельзя: он в `app/` и тянет `expo-router`, а `vitest` собирает только тесты под `src`.
- Проверка: `npm run typecheck` — 0; `npm run lint` — 0; `npm run steiger` — 0; `npm run test` — 254 файла / 3461 тест, зелёное.
- На устройстве не проверялось: эмулятор в этой сессии не поднимался, платформа приёмки — Android (`expo run:android`, тёмная тема: список → заметка). Заявление «вспышки нет» опирается на чтение кода библиотеки, а не на запись экрана; проверяемое без устройства здесь — значения темы (страж `navigationTheme.test.ts`).
- Вторая половина баг-репорта (белое пятно в области редактора) закрыта отдельной спекой `_bmad-output/implementation-artifacts/spec-editor-surface-theme.md` (коммит `d43cea87f658d4431ff99dc429ed02a1c0218b37`): контейнер `WebView` получает `tokens[theme].bg`, палитра страницы редактора — из того же резолвера. Общий прогон после обоих коммитов: `typecheck`/`lint`/`steiger` — 0, `test` — 256 файлов / 3473 теста.

## Review Triage Log

- `app/providers/navigationTheme.ts` — цвета нельзя проверить тестом (`vitest` собирает только `src`), возврат к светлой базе пройдёт CI. `medium`, patch: добавлен `src/test/__tests__/navigationTheme.test.ts` (скан кода без комментариев, шесть ключей).
- `themeScheme.ts` — `null → light` воссоздаёт вспышку, пока `Appearance` не ответил. `false`: `Appearance.getColorScheme()` отвечает синхронно и `null` только при отсутствии нативного модуля (`Appearance.js:91-104`); на Android схема известна на первом кадре.
- `themeScheme.ts` — uniwind независимо отвечает на тот же вопрос, инвариант не закреплён. `low`, patch: обоснование в комментарии заменено на сходимость по одному `Appearance`-fallback'у; `Uniwind.setTheme` нигде не вызывается.
- `themeScheme.ts` — «светлая — базовая тема кита» противоречит `global.css` (там нет безусловного `:root`). `low`, patch: обоснование переписано на fallback uniwind'а.
- `app/_layout.tsx` — комментарий объясняет `bg-bg` механизмом, которого больше нет (контейнер теперь темизирован). `low`, patch: комментарий переписан (корневой layout выше `Stack`, подложка `NavigationContainer`).
- `app/providers/index.tsx` — «тему читают `NativeStackView` и экраны, а не контейнер» неточно: `ScreenStack` тоже темизирован. `low`, patch: сказано, что `NativeStackView` красит и `contentStyle`, и `nativeContainerStyle`, а со своей темой остаётся `NavigationContainer`.
- `navigationTheme.ts` — `card: palette.bg` — решение без стража. `medium`, patch: тот же страж проверяет `card: semantic.bg`.
- `app/providers/index.tsx` — `useMemo` избыточен при React Compiler; предлагался константный рекорд тем. `low`, отклонено: в репозитории явный `useMemo` — конвенция (`Screen.tsx:46`), а `reactCompiler` — экспериментальный флаг `app.json`, на который контекст темы опираться не должен.
- `navigationTheme.ts` — `palette` затеняет публичные примитивы (`primitivesInternal`). `low`, patch: переименовано в `semantic`.
- `tokens/index.ts` — реэкспорт хука делает бочку `shared/ui/tokens` RN-зависимой. `low`, отклонено: ни один тест под `src` не импортирует эту бочку (проверено поиском), а `@/shared/ui` и так тянет RN; отдельная точка входа добавила бы API без достижимого вреда.
- `themeScheme.test.ts` — нет связи с `themes`: третья тема молча свернётся в светлую. `low`, отклонено: `ThemeName` типом фиксирует два значения, третья тема — осознанная правка этого же файла.
- Спека утверждала покрытие «неизвестной строки». `low`, patch: заметки исправлены (`dark`/`light`/`null`/`undefined`).
- Спека не имела формы соседей (`baseline_commit`, `status: done`, лог ревью). `low`, patch: добавлены `baseline_commit` и этот лог, статус `done`; `Code Map`/`Tasks` не возвращаются — маршрут `oneshot` их срезает намеренно.
- Спека цитировала устаревшие строки (`PopoverCaret.tsx:34`, `NativeStackView:367`). `low`, patch: сверено с кодом (`:33`, `:366`, `:378-379`).
- `themeScheme.ts` — `widgets/editor-host` назван текущим потребителем, хотя темы там ещё нет. `low`, patch: комментарий называет фон контейнера `WebView` следующим потребителем; сама правка — в отложенном куске.
- `.gitignore` — нет правила для `builds/`, а в дереве лежит незакоммиченный APK 115 МБ. `medium`, defer: `builds/` уже отслеживается репозиторием, это состояние до изменения; `git add -A` здесь не выполняется.
- `app.json` — фон заставки `#1B2531` дублирует `tokens.dark.bg` сырым hex, `expo-system-ui` установлен и не используется. `low`, defer: кадр запуска вне рамок этого изменения (нативная тема не менялась).
