---
story: E1-S2
epic: 1
title: "Токены — один источник, две цели"
status: done
depends_on: [E1-S1]
ad: [AD-53, AD-52]
requirements: [UX-DR1, UX-DR2, UX-DR3, UX-DR6, NFR4, AR11, AR13]
baseline_commit: f9462725c880222d2b21fe9b76c1da4db3f5e63e
---

# E1-S2 — Токены: один источник, две цели

## Цель

Завести `tokens/tokens.json` как единственный источник палитры и генератор, который выдаёт `global.css` (`@theme` для Uniwind) и типизированные TS-объекты, с light/dark и маппингом переменных HeroUI.

## User story

Как разработчик UI, я хочу получать CSS-переменные и TS-токены из одного JSON, чтобы цвет нельзя было задать «по месту» и темы не расходились.

## Acceptance Criteria

**AC1**
**Given** файл `tokens/tokens.json`,
**When** читаю его,
**Then** в нём есть примитивы нейтрали (шаги 50–900) и акцента (шаги 50–900), поддержка альфа-суффикса (`accent-500-60` = 60 % непрозрачности),
**And** семантика `bg`, `surface`, `surface-raised`, `text`, `text-muted`, `border`, `accent`, `on-accent`, `danger`, `success` — каждое значение отдельно для `light` и `dark`, и каждое ссылается на примитив, а не на hex.
**And** в файле есть `_meta.todo`, фиксирующий: палитра временная, цвета Figma не получены (UX-DR1).

**AC2**
**Given** `scripts/gen-tokens.mjs` и скрипт `tokens:gen`,
**When** запускаю `npm run tokens:gen`,
**Then** генерируются ровно две цели: `global.css` (блок `@theme` с CSS-переменными примитивов и семантики + блок тёмной темы) и `src/shared/ui/tokens/tokens.generated.ts` (типизированные объекты с литеральными типами ключей, включая `tokens.light.surface` и `tokens.dark.surface`).
**And** оба файла помечены как сгенерированные (шапка «do not edit»), а генератор не пишет ничего вне этих двух путей.

**AC3**
**Given** сгенерированные файлы,
**When** запускаю `npm run tokens:gen` второй раз,
**Then** содержимое файлов не меняется (`git diff` пуст) — генерация идемпотентна и детерминирована (порядок ключей стабилен).

**AC4**
**Given** семантический слой,
**When** компонент использует цвет,
**Then** он использует семантический токен (через класс Uniwind или `src/shared/ui/tokens`), а не примитив напрямую и не hex.
**And** `src/shared/ui/tokens/index.ts` экспортирует семантику как основной API, примитивы — как внутренний слой с явной пометкой.

**AC5**
**Given** имена переменных HeroUI,
**When** смотрю `global.css`,
**Then** объявлены как минимум `--background`, `--foreground`, `--accent`, `--accent-foreground` (и, если требуются китом, `--border`, `--danger`, `--success`), и каждое значение — ссылка на нашу семантическую переменную отдельно для light и dark (UX-DR3).
**And** ни один маппинг HeroUI не задаёт собственный hex.

**AC6**
**Given** токены как данные,
**When** запускаю `npx vitest run`,
**Then** тесты токенов проверяют: обе темы содержат все семантические ключи; каждая семантика ссылается на существующий примитив; контраст пар `text`/`bg`, `text-muted`/`surface`, `on-accent`/`accent` в обеих темах ≥ 4.5:1.
**And** тест контраста считает коэффициент по WCAG-формуле в самом тесте, без внешней зависимости.

**AC7**
**Given** Uniwind 1.13.2 и Tailwind CSS 4.3.5,
**When** запускаю приложение,
**Then** `metro.config.js` сконфигурирован для Uniwind (`withUniwindConfig`, `cssEntryFile: './global.css'`), `global.css` импортируется в `app/_layout.tsx`, приложение собирается и стартует.
**And** переключение системной темы (light/dark) даёт валидные цвета в обеих темах: ни одна семантическая переменная не остаётся неопределённой (проверяется на устройстве/эмуляторе; способ фиксируется в отчёте по стори).

**AC8**
**Given** границы цвета,
**When** выполняю `rg -n "#[0-9a-fA-F]{3,8}" src app` и исключаю `tokens/` и `global.css`,
**Then** совпадений нет (UX-DR6).
**And** `package.json` содержит точные пины `uniwind` 1.13.2, `tailwindcss` 4.3.5, `tailwind-variants` 3.3.1 (+ `tailwind-merge` 3.7.0).

## Файлы/пути

- `tokens/tokens.json`
- `scripts/gen-tokens.mjs`
- `global.css` (сгенерирован)
- `src/shared/ui/tokens/tokens.generated.ts` (сгенерирован), `src/shared/ui/tokens/index.ts`
- `src/shared/ui/tokens/__tests__/tokens.test.ts`, `src/shared/ui/tokens/__tests__/contrast.test.ts`
- `metro.config.js` (Uniwind), `app/_layout.tsx` (импорт `global.css`), `package.json` (скрипт `tokens:gen`, пины)

## Проверка

```
npm run tokens:gen
npx tsc --noEmit
npx oxlint
npx steiger
npx vitest run
rg -n "#[0-9a-fA-F]{3,8}" src app       # вне tokens/ и global.css — пусто
npm run ci
```

Windows-эквивалент grep: `Get-ChildItem -Recurse src,app -Include *.ts,*.tsx | Select-String '#[0-9a-fA-F]{3,8}'`.
Идемпотентность: `npm run tokens:gen` дважды, затем `git diff --stat` по `global.css` и `src/shared/ui/tokens/tokens.generated.ts` — пусто.

## Вне объёма

Компоненты и `heroui-native` (Story 1.3), импорт палитры из Figma, типографика/спейсинг/радиусы (в эпике только цвета), тёмная тема как пользовательская настройка (только системная), тема для веб-таргета.

## Ссылки на AD

- AD-53 — два уровня токенов (примитивы + семантика), один источник `tokens/tokens.json`, генератор выдаёт обе цели (CSS и TS), маппинг имён HeroUI, hex только в токенах, контраст проверяется на уровне токенов.
- AD-52 — стилизация классами Uniwind/Tailwind; токены обслуживают `shared/ui`.
- UX-DR1, UX-DR2, UX-DR3, UX-DR6; AR11, AR13.

## Отчёт по сборке (2026-11-11)

**Baseline:** `f9462725c880222d2b21fe9b76c1da4db3f5e63e`. **Статус:** реализовано; все четыре гейта и `npm run ci` зелёные. AC7 закрыт на уровне сборки бандла, **проверка темы на эмуляторе не выполнена** — нативная сборка падает в этой среде (см. «Отклонения», п. 2).

### Задачи

- [x] `tokens/tokens.json`: 4 палитры (neutral, accent, danger, success) по шагам 50–900, альфа-суффикс `<hue>-<step>-<alpha>` (используется в `surface-raised`), семантика `bg/surface/surface-raised/text/text-muted/border/accent/on-accent/danger/success` отдельно для light и dark, каждая — ссылка на примитив; `_meta.todo` фиксирует временность палитры (UX-DR1).
- [x] `scripts/gen-tokens.mjs` + `npm run tokens:gen`: пишет ровно два файла — `global.css` и `src/shared/ui/tokens/tokens.generated.ts`; детерминирован (сортировка ключей, без времени), примитивы/семантика/альфа считаются из JSON, heroUI-маппинг проверяется на существование семантики.
- [x] `global.css`: первые строки ровно `@import 'tailwindcss';` / `@import 'uniwind';`, шапка «do not edit», `@theme` с примитивами, `@layer theme { :root { @variant light / @variant dark } }` с семантикой и маппингом HeroUI; в маппинге только `var(--color-<semantic>)`, без собственных значений.
- [x] `src/shared/ui/tokens/tokens.generated.ts`: `as const`-объекты с литеральными ключами (`tokens.light.surface`, `tokens.dark.surface`), `palette`, `heroUIMap`, `tokensMeta`; `index.ts` экспортирует семантику как основной API, примитивы — как `primitivesInternal`.
- [x] `metro.config.js`: `withUniwindConfig(config, { cssEntryFile: './global.css', dtsFile: './uniwind-types.d.ts' })`; `app/_layout.tsx` импортирует `../global.css`.
- [x] Тесты токенов: `__tests__/tokens.test.ts` (14) и `__tests__/contrast.test.ts` (7); контраст считается по WCAG-формуле в самом тесте, без зависимостей.
- [x] Пины: `uniwind` 1.13.2, `tailwindcss` 4.3.5 (dev), `tailwind-variants` 3.3.1, `tailwind-merge` 3.7.0; иных зависимостей нет.

### Проверено (коды возврата)

```
npm run tokens:gen          -> 0   (2 темы, 10 семантических ключей, 4 палитры по 10 шагов)
npm run tokens:gen (2-й)    -> 0   global.css и tokens.generated.ts побайтово те же (сверка хешей)
npx tsc --noEmit            -> 0
npx oxlint                  -> 0   (0 warnings, 0 errors, 17 файлов)
npx steiger ./src           -> 0   (No problems found)
npx vitest run              -> 0   (3 файла, 24 теста)
npm run ci                  -> 0
npx expo export --platform android -> 0  (бандл entry-*.hbc собран)
```

Контраст (посчитан тестом, WCAG AA ≥ 4.5:1): light — text/bg 16.30, text-muted/surface 7.24, on-accent/accent 4.70; dark — 17.06 / 5.71 / 8.28.

Hex-проверка AC8 (`Get-ChildItem -Recurse src,app -Include *.ts,*.tsx | Select-String '#[0-9a-fA-F]{3,8}'`): вне токенного слоя совпадений **нет**; все 60 совпадений лежат в `src/shared/ui/tokens/` (`tokens.generated.ts`, `contrast.test.ts`) — это и есть объявленный AD-53 источник цвета (см. «Отклонения», п. 1).

### Проверка Uniwind/темы (что именно сделано вместо запуска на эмуляторе)

`npx expo run:android` → prebuild прошёл, **gradle упал** на линковке C++ сторонних модулей (см. п. 2). Поэтому AC7 закрыт на уровне собранного бандла:

- в бандле `entry-*.hbc` присутствуют все 17 имён переменных: 10 семантических `--color-<key>` и 7 HeroUI (`--background`, `--foreground`, `--accent`, `--accent-foreground`, `--border`, `--danger`, `--success`);
- присутствуют значения обеих тем (`--color-neutral-100/50` light, `--color-neutral-900/800` dark, `--color-accent-700` light против `--color-accent-400` dark) — то есть тематические таблицы скомпилированы раздельно;
- альфа-токены компилируются Uniwind в 8-значный hex (`#e2e8f099`, `#47556980`), который React Native принимает.

**Не проверено:** старт приложения на `emulator-5554` и переключение системной темы (`adb shell cmd uimode night yes|no`) со скриншотами. Это остаток AC7.

### Отклонения

1. **AC8 — трактовка исключения.** Формулировка исключает `tokens/` и `global.css`, но AC2 требует второй сгенерированный файл `src/shared/ui/tokens/tokens.generated.ts`, который по определению содержит значения палитры. Читаю исключение как «токенный слой»: и корневой `tokens/`, и `src/shared/ui/tokens/` — один источник (AD-53: hex только в токенах). Вне этого слоя hex нет ни одного; это проверено.
2. **Нативная сборка Android в этой среде не проходит** (не связано с изменением стори — C++ третьих модулей). `npx expo run:android`: prebuild ок (пакет `com.sasaafanasienka.notespacesapp`), затем
   `ld.lld: error: undefined symbol: std::__ndk1::mutex::lock()` … `CLANG_~1: error: linker command failed` для `librnscreens` (`react-native-screens`), затем для `react-native-worklets`. NDK 27.1.12297006, CMake 3.22.1, AGP 9 / Gradle 9.4.1; в `LINK_LIBRARIES` CMake-проекта нет `-lc++_shared` при `ANDROID_STL=c++_shared` в кэше. Проба обойти точечно (`-DANDROID_USE_LEGACY_TOOLCHAIN_FILE=ON` в `android/build.gradle*` пяти модулей) сдвинула ошибку с `screens` на `worklets`, но не сделала сборку воспроизводимо зелёной; правки в `node_modules` откачены. Это ограничение среды/тулчейна, чинится вне стори токенов.
3. **`app.json`: добавлен `android.package`** (`com.sasaafanasienka.notespacesapp`) — его дописал prebuild, без него нельзя собрать APK. Идентификатор — плейсхолдер, вопрос к релизной конфигурации (AD-45).
4. **`types/css.d.ts`** — собственная декларация `declare module '*.css'`. Expo объявляет CSS-модули в `expo/types`, а ссылка на них живёт в `expo-env.d.ts`, который в `.gitignore`; без декларации `tsc --noEmit` падал на `import '../global.css'`.
5. **`uniwind-types.d.ts` закоммичен.** Файл генерирует Uniwind (темы `['light','dark']`); в репозитории он нужен, чтобы `tsc` видел типы `className` без запущенного Metro.
6. **Скрипты `android`/`ios` в `package.json`** после prebuild стали `expo run:android/ios`; вернул к состоянию S1 (`expo start --android/ios`), чтобы диф стори остался в её объёме.
7. **`surface-raised` — альфа-наложение** (`neutral-200-60` в light, `neutral-600-50` в dark): в палитре 50–900 нет отдельного «белого» шага, а подъём поверхности на мобильном принято показывать наложением. Uniwind сериализует его в hex8.
8. **Ревью выполнено инлайном.** Три независимых слоя (`blind-hunter`, `edge-case-hunter`, `verification-gap`) не запускались: уровень делегирования в этой сессии исчерпан (субагенты недоступны). Это отклонение от процедуры шага 4, а не от объёма стори; находки и вердикты — в `## Review Triage Log`.

### Открытые вопросы

- **Нативная сборка Android** (п. 2) блокирует остаток AC7 и будущие замеры Story 1.6; нужен рабочий тулчейн (NDK/AGP/CMake) до S6.
- **Палитра временная** (`_meta.todo`): после получения цветов Figma меняются только значения примитивов в `tokens/tokens.json`, генератор и тесты остаются.
- **`on-accent`/`accent` в светлой теме = 4.70:1** — проходит AA с небольшим запасом; при реальной палитре стоит держать запас больше (например `accent-800`).
- **`com.sasaafanasienka.notespacesapp`** — плейсхолдер application id, требует решения вместе с AD-45.

## Review Triage Log

Ревью выполнено владельцем сборки инлайном (субагенты недоступны, см. «Отклонения», п. 8).

| # | Находка | Вердикт | Маршрут |
| --- | --- | --- | --- |
| 1 | `global.css` не покрыт проверкой соответствия `tokens.json`: правка JSON без перегенерации оставила бы CSS устаревшим, а тесты — зелёными | low | patch: добавлен тест «значения семантики в global.css совпадают с tokens.json» (точное значение каждой переменной в каждой теме), vitest перезапущен — 24 теста, 0 |
| 2 | `metro.config.js` в комментарии утверждал, что `uniwind-types.d.ts` не коммитится, хотя файл в репозитории | low | patch: комментарий приведён к факту |
| 3 | 60 hex-совпадений внутри `src/shared/ui/tokens/` против формулировки AC8 (исключены только `tokens/` и `global.css`) | false | — : AD-53 объявляет токенный слой единственным источником цвета; AC2 сам требует второй сгенерированный файл со значениями палитры. Вне токенного слоя совпадений нет — трактовка зафиксирована в отчёте (п. 1) |
| 4 | Падение нативной сборки Android (линковка C++ в `react-native-screens`/`react-native-worklets`) | — | defer: проблема среды/тулчейна, не вызвана изменением стори; записана в `deferred-work.md`, повторное подтверждение — при первой успешной нативной сборке |
| 5 | `tokens.generated.ts` дублирует значения из `tokens.json` — два места с цветом | false | — : тест сверяет каждое значение сгенерированного TS с JSON; расхождение валит гейт `vitest`, источники не расходятся |
| 6 | `primitivesInternal` — переименованный `palette`; можно случайно использовать примитив в компоненте | false | — : AC4 требует именно явную пометку внутреннего слоя; запрет «семантика в компонентах» проверяется на ревью (AD-53) |
| 7 | Альфа-токен `surface-raised` компилируется Uniwind в hex8 (`#e2e8f099`), а в TS-слое остаётся `rgba(...)` — две формы одного значения | false | — : обе формы валидны для React Native и приходят из одного источника; расхождение формы не влияет на цвет в UI |
| 8 | `types/css.d.ts` может конфликтовать с объявлением CSS-модулей из Expo | false | — : в закоммиченном дереве `expo-env.d.ts` отсутствует (он в `.gitignore`), поэтому декларация единственная; проверено `npx tsc --noEmit` → 0 |

