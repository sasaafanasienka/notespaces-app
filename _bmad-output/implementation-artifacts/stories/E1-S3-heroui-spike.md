---
story: E1-S3
epic: 1
title: "HeroUI за shared/ui, провайдеры и методика замеров"
status: done
baseline_commit: 5c1393c97835023994e8964c947acf73c522c487
depends_on: [E1-S1, E1-S2]
ad: [AD-52, AD-50]
requirements: [NFR1, NFR2, NFR4, UX-DR3, UX-DR6, AR10, AR13]
---

# E1-S3 — HeroUI за `shared/ui`, провайдеры и методика замеров

## Цель

Провести спайк HeroUI Native: провайдеры в `app/providers`, обёртки в `shared/ui`, ни один экран не импортирует кит напрямую; зафиксировать воспроизводимую методику замеров и первый замер холодного старта.

## User story

Как разработчик UI, я хочу получить тонкий слой обёрток над HeroUI и честный замер его стоимости, чтобы кит можно было заменить или выбросить, не переписывая экраны.

## Acceptance Criteria

**AC1**
**Given** закреплённый стек,
**When** устанавливаю зависимости спайка,
**Then** в `package.json` точные пины: `heroui-native` 1.0.11, `react-native-reanimated` 4.7.1, `react-native-gesture-handler` 3.5.0, `react-native-worklets` 0.13.1, `react-native-svg` 15.16.1.
**And** `babel.config.js` и `metro.config.js` настроены так, как требуют `heroui-native` 1.0.11 и `uniwind` 1.13.2 (порядок плагинов, worklets, css-entry); точный конфиг фиксируется в отчёте по стори.

**AC2**
**Given** `app/providers`,
**When** приложение стартует,
**Then** `app/providers/index.tsx` экспортирует `AppProviders`, включающий `GestureHandlerRootView` и `HeroUINativeProvider` (порядок вложенности — по документации кита),
**And** `app/_layout.tsx` оборачивает `Stack` в `AppProviders`; провайдеров кита больше нигде нет.

**AC3**
**Given** `src/shared/ui`,
**When** смотрю публичный API (`src/shared/ui/index.ts`),
**Then** экспортируются минимум `Box`, `Text`, `Button`, `Screen`,
**And** каждый — наша обёртка: снаружи не протекают типы и пропсы `heroui-native`, варианты описаны через `tailwind-variants`, цвета — только семантические токены, классы — только Tailwind/Uniwind.
**And** ни один файл вне `src/shared/ui` не содержит `StyleSheet.create`.

**AC4**
**Given** запрет прямых импортов кита,
**When** выполняю `rg -n "heroui-native" app src` и исключаю совпадения внутри `src/shared/ui/`,
**Then** результат пуст (NFR4).
**And** обратное неверно: `src/shared/ui` **обязан** импортировать кит (иначе AC3 не выполнен).

**AC5**
**Given** страница-заглушка из Story 1.1,
**When** она переведена на обёртки,
**Then** она использует `Screen`/`Box`/`Text` из `@/shared/ui` и не содержит ни hex, ни `StyleSheet`, ни прямых импортов кита.
**And** страница по-прежнему рендерится на устройстве/эмуляторе в обеих темах.

**AC6**
**Given** необходимость воспроизводимых замеров,
**When** открываю `_bmad-output/implementation-artifacts/measurements.md`,
**Then** файл создан и содержит раздел **«Методика»** с: точной моделью устройства/эмулятора (модель, версия ОС, API level, ABI), типом сборки (release; dev допускается только с явной пометкой и указанием причины), определением холодного старта (процесс не запущен → первый кадр списка), числом запусков (n ≥ 5, первый отбрасывается), метриками (медиана и p90), дословными командами замера (`adb shell am start -W -n <pkg>/.MainActivity` для Android; альтернатива для iOS), критерием приёмки (медиана холодного старта ≤ 2000 мс),
**And** там же раздел **«Методика скролла 1000 строк»** (сценарий флингов ≥ 30 с, `adb shell dumpsys gfxinfo` с `framestats` до/после, метрики: доля кадров > 16.6 мс и > 33 мс, критерий ≤ 1 % кадров > 33 мс), хотя сами числа появятся в Story 1.6.

**AC7**
**Given** та же методика,
**When** выполняю замер холодного старта каркаса с провайдерами,
**Then** в `measurements.md` появляется раздел «S1.3 — холодный старт каркаса с провайдерами HeroUI»: дата, коммит, устройство/сборка, не менее 5 запусков, медиана, p90, вердикт относительно критерия,
**And** превышение критерия не «принимается молча»: оно записывается как риск спайка (нужно решение о ките), а не как успех.

**AC8**
**Given** гейты,
**When** запускаю `npx tsc --noEmit`, `npx oxlint`, `npx steiger`, `npx vitest run`,
**Then** все четыре зелёные (новых тестов стори не добавляет: она про слой UI, а не про логику).
**And** `npx steiger` не ругается на импорт `shared/ui` из `pages` (направление вниз разрешено).

## Файлы/пути

- `app/providers/index.tsx`, `app/_layout.tsx`
- `src/shared/ui/index.ts`
- `src/shared/ui/box/` (index + `Box.tsx`), `src/shared/ui/text/`, `src/shared/ui/button/`, `src/shared/ui/screen/`
- `src/pages/notes-list/ui/NotesListPage.tsx` (перевод на обёртки)
- `babel.config.js`, `metro.config.js`, `package.json`
- `_bmad-output/implementation-artifacts/measurements.md` (создан: «Методика» + «Методика скролла 1000 строк» + «S1.3 — холодный старт каркаса»)

## Проверка

```
npx tsc --noEmit
npx oxlint
npx steiger
npx vitest run
rg -n "heroui-native" app src          # вне src/shared/ui — пусто
rg -n "StyleSheet.create" app src      # вне src/shared/ui — пусто
npm run ci
```

Замер (Android, release-сборка):

```
adb shell am start -W -n <pkg>/.MainActivity   # ×5, первый отбрасывается
```

Числа и дословные команды — в `measurements.md`. iOS-альтернатива (если сборщик на macOS): `xcrun xctrace record --template 'App Launch'`, тот же протокол n ≥ 5.

## Вне объёма

Список, FlashList, скелетоны, SQLite, реальные данные, дизайн-система (полный набор компонентов), замена кита, замер скролла (методика — здесь, числа — Story 1.6), кастомная тема кита сверх маппинга токенов.

## Ссылки на AD

- AD-52 — `heroui-native` только внутри `shared/ui`; провайдеры (`HeroUINativeProvider`, `GestureHandlerRootView`) в `app/providers`; кит принят условно — спайк на реальном экране с замером холодного старта и скролла; провал спайка = замена кита без изменения публичного интерфейса `shared/ui`.
- AD-50 — направление импортов; `pages` → `shared/ui` разрешено.
- NFR1/NFR2 (методика), NFR4 (доказательство границы), UX-DR3, UX-DR6; AR10, AR13.

## Отчёт по сборке (2026-11-11)

### Задачи

- [x] AC1 — пины: `heroui-native` 1.0.11, `react-native-svg` 15.16.1, `react-native-gesture-handler` 3.5.0 (было 3.3.0), `react-native-worklets` 0.13.1 (было 0.13.0), `react-native-reanimated` 4.7.1 без изменений. Других зависимостей не добавлял, опциональные peer'ы кита не ставил.
- [x] AC2 — `app/providers/index.tsx` экспортирует `AppProviders` (`GestureHandlerRootView` → `UiProvider`, то есть `HeroUINativeProvider`); `app/_layout.tsx` оборачивает `Stack` в `AppProviders`.
- [x] AC3 — публичный API `src/shared/ui/index.ts`: `Box`, `Text`, `Button`, `Screen`, `UiProvider`; каждый — обёртка с `tailwind-variants`, классы только семантические; `StyleSheet.create` вне `src/shared/ui` нет ни одного.
- [x] AC4 — `heroui-native` импортируется ровно в трёх файлах, все внутри `src/shared/ui` (`text/Text.tsx`, `button/Button.tsx`, `provider/UiProvider.tsx`); вне среза — 0 совпадений.
- [x] AC5 — `NotesListPage` переведена на `Screen`/`Box`/`Text`/`Button`; hex, `StyleSheet` и импортов кита в ней нет; на устройстве рендерится в обеих темах.
- [x] AC6 — `measurements.md` создан: «Методика» (стенд, тип сборки, определение холодного старта, n ≥ 5, медиана/p90, дословные команды, критерий ≤ 2000 мс) и «Методика скролла 1000 строк».
- [x] AC7 — раздел «S1.3 — холодный старт каркаса с провайдерами HeroUI»: дата, коммит, стенд, 11 запусков в двух сериях, медиана/p90, вердикт.
- [x] AC8 — `tsc`, `oxlint`, `steiger ./src`, `vitest run` и `npm run ci` зелёные; новых тестов нет.

### Проверено (коды возврата)

```text
npx tsc --noEmit                     -> 0
npx oxlint                           -> 0   (0 warnings, 0 errors, 31 файл)
npx steiger ./src                    -> 0   (No problems found)
npx vitest run                       -> 0   (3 файла, 24 теста)
npm run ci                           -> 0
npx steiger (без аргумента)          -> 1   требует TTY (см. «Отклонения», п. 2)
```

Границы (эквивалент `rg -n "heroui-native" app src`; в этой среде `rg` нет в PATH, поэтому
`Get-ChildItem -Recurse app,src -Include *.ts,*.tsx | Select-String`):

```text
heroui-native вне src/shared/ui     -> 0 совпадений
StyleSheet.create вне src/shared/ui -> 0 совпадений
hex вне tokens/                     -> 0 совпадений
```

Сборка и запуск:

```text
:app:assembleRelease -PreactNativeArchitectures=x86_64 --console=plain  -> BUILD SUCCESSFUL in 7m 17s
adb install -r app-release.apk                                          -> Success
adb logcat (ReactNativeJS / AndroidRuntime)                             -> ни одной ошибки, краша нет
adb shell cmd uimode night yes|no                                       -> цвета меняются без перезапуска процесса
```

### Конфиг (AC1)

- `babel.config.js`: только `['babel-preset-expo']`. `react-native-worklets/plugin` руками **не**
  добавлен — при установленном `react-native-worklets` его подключает сам `babel-preset-expo`
  (`build/configs/expo.js`, «Automatically add worklets or reanimated plugin when package is
  installed»); вторая копия обрабатывала бы worklet-функции дважды. Отдельного babel-плагина
  `heroui-native` не требует. Причина зафиксирована комментарием в файле.
- `metro.config.js`: без изменений — и `uniwind`, и `heroui-native` требуют именно такой вид:
  `withUniwindConfig(getDefaultConfig(__dirname), { cssEntryFile: './global.css', dtsFile:
  './uniwind-types.d.ts' })`, обёртка Uniwind — самая внешняя.
- `global.css` (генерируется, правка в `scripts/gen-tokens.mjs`): `@import 'tailwindcss'` →
  `@import 'uniwind'` → **`@import 'heroui-native/styles'`** → наши `@theme`/`@layer theme`.
  Кит приносит свои служебные классы и `--color-*`-алиасы, наши токены идут ниже и перекрывают
  их, поэтому кит наследует палитру проекта, а не наоборот.
- Опциональные peer'ы `@gorhom/bottom-sheet` и `expo-blur` **не установлены**: провайдер,
  `Typography` и `Button` от них не зависят. Проверено запуском: приложение стартует, провайдер
  монтируется (`[GESTURE HANDLER] Initialize gesture handler for root view`), `PortalHost` и
  `ToastProvider` внутри провайдера без блюра работают.

### Решения

1. **NFR4 против AD-52 (провайдер кита и запрет импорта).** `HeroUINativeProvider` импортируется
   внутри `src/shared/ui/provider/UiProvider.tsx`; `app/providers/index.tsx` импортирует только
   `@/shared/ui` и `GestureHandlerRootView` (gesture-handler — не кит). Так кит остаётся за
   границей `shared/ui` (grep NFR4 проходит без исключений), а провайдеры остаются в
   `app/providers` (AD-52).
2. **`Box` и `Screen` — не на `Surface` из кита.** `Surface` задаёт свои обязательные `padding`
   (16) и `border-radius` (24), из-за чего перестаёт быть нейтральным контейнером раскладки;
   поэтому контейнеры собраны на `View` + семантические классы. Кит используется там, где он
   реально даёт поведение: типографика (`Typography`) и кнопка (`Button`).
3. **`Button`: только `primary` и `danger`.** Это единственные варианты кита, целиком собранные
   из замапленных переменных (`--accent`, `--danger`); `secondary`/`tertiary`/`outline`/`ghost`
   опираются на `--default`/`--muted`, которых нет в `tokens/tokens.json`, а расширение маппинга —
   это кастомная тема кита, вынесенная из объёма стори.
4. **`Screen`: `useSafeAreaInsets` + inline-`style` с числами.** Это единственное место в
   приложении, где числа в `style` допустимы (внутри `shared/ui`), и единственный inline-`style`
   вне `shared/ui` — `flex: 1` на `GestureHandlerRootView` (требование gesture-handler, не
   стилизация UI).
5. **`Typography`, а не `Text` из кита.** В `heroui-native/text` имя `Text` помечено deprecated,
   наружу это всё равно не протекает: наш публичный API — `Text`.
6. **Отключённая `Button` на заглушке.** Действия у неё нет (появится в S6), но спайк должен
   проверить интерактивный путь кита в рантайме; `isDisabled` даёт это без изменения продукта.

### Замеры

Протокол и дословные команды — в [`measurements.md`](../measurements.md). Итог раздела S1.3:
n = 5 (серия A) и n = 6 (серия B), первый запуск после установки APK отброшен.

| Серия | Медиана | p90 | Порог |
| --- | --- | --- | --- |
| A (×6) | 1182 мс | 1459 мс | ≤ 2000 мс |
| B (×7, контрольная) | 1004 мс | 1044 мс | ≤ 2000 мс |

Критерий выполнен; эмулятор рендерит софтверно, поэтому оценка консервативная.

### Скриншоты

`evidence/E1-S3-light.png` и `evidence/E1-S3-dark.png` — одна release-сборка, один запущенный
процесс, переключение системной темы через `cmd uimode night no|yes`. Это закрывает остаток AC7
из Story 1.2 (тема раньше была проверена только на уровне собранного бандла).

### Отклонения

1. **AC1, babel: явной строки `react-native-worklets/plugin` нет** — она не нужна и вредна
   (см. «Конфиг»); состав конфига зафиксирован комментарием в `babel.config.js`.
2. **`npx steiger` без аргумента не работает в этой среде** (`ERR_TTY_INIT_FAILED`: CLI пытается
   интерактивно угадать раскладку). Это свойство инструмента, существовавшее до стори; гейтом
   служит `npm run steiger` = `steiger ./src`, он зелёный.
3. **Ревью выполнено инлайном** тремя слоями (`blind-hunter`, `edge-case-hunter`,
   `verification-gap`): на этой глубине делегирования субагенты недоступны. Находки и вердикты —
   в `## Review Triage Log`; отклонение от процедуры шага 4, не от объёма стори.
4. **Серия A: первый запуск серии (1453 мс) отброшен как прогревающий** — правило «первый после
   установки» применено к 2724 мс (он опубликован отдельно), а к каждой серии применено правило
   «первый запуск серии — прогрев». Обе серии опубликованы целиком, чтобы выборка не выглядела
   подогнанной.
5. **После сборки APK правился только комментарий** в `app/providers/index.tsx`: литерал
   `StyleSheet.create` в тексте комментария давал ложное срабатывание в grep-проверке AC3.
   На исполняемый код это не влияет (release-бандл минифицирован, комментарии удаляются),
   поэтому APK не пересобирался.
6. **`react-native-svg` установлен, но в S3 не импортируется** — это обязательный peer кита из
   закреплённого стека; первый реальный потребитель появится вместе с иконками.

### Открытые вопросы

- **Автоматического гейта границы NFR4 нет**: доказательство — ручной grep, как и требует
  интент. Кандидат на будущее — правило Steiger или скрипт в `npm run ci`; в этой стори
  новых тестов не добавляем (AC8).
- **Типовая граница `shared/ui` не покрыта тестом**: то, что наружу не протекают типы кита,
  проверено чтением кода, а не тестом; UI-тест-раннера в стеке нет.
- **Опциональные peer'ы кита** (`@gorhom/bottom-sheet` ^5.2.9, `expo-blur` >= 14.0.0) не
  установлены. Пока используются только провайдер, текст и кнопка — они не нужны; при первом
  `BottomSheet`/`Dialog` с блюром понадобится решение и минимальные версии.
- **Кит использует свои `--default`, `--muted`, `--warning`, `--surface-secondary`** — они не
  замаплены в `tokens/tokens.json`. Расширять маппинг или запрещать эти варианты — вопрос к
  дизайн-системе, а не к спайку.
- **Вердикт по киту остаётся условным** до замера скролла 1000 строк (Story 1.6): методика
  готова, числа появятся там.
- **`caption` и `label` используют один тип кита (`body-sm`)**; если дизайн-система разведёт их
  по размеру или трекингу, правка — только в `src/shared/ui/text`.

## Review Triage Log

Ревью выполнено владельцем сборки инлайном тремя слоями (субагенты недоступны, см. «Отклонения»,
п. 3). Проверка велась по диффу от `5c1393c` (untracked включены).

| # | Слой | Находка | Вердикт | Маршрут |
| --- | --- | --- | --- | --- |
| 1 | blind | Обёртки не пробрасывают `ref` (`Box`/`Text`/`Button`/`Screen`) | false | — : ни одного потребителя `ref` в репозитории нет, а `shared/ui` по AD-52 остаётся тонким; фикс добавил бы публичную поверхность без демонстрированного вызова |
| 2 | blind | У `Screen` нет управления `edges` — при таб-баре/клавиатуре понадобится | low | reject: в повседневном использовании не встретится до S6, а фикс добавляет публичный API; записано в «Открытые вопросы» |
| 3 | blind | `caption` не muted по умолчанию и совпадает по типу с `label` | low | reject: косметика уровня API, спек не задаёт семантику `caption`; вынесено в «Открытые вопросы» |
| 4 | blind | Граница NFR4 держится на ручном grep, автоматического гейта нет | false | — : в этой точке граница выполняется (0 совпадений вне среза), интент требует именно grep-доказательство; хардненинг CI — за пределами объёма (AC8 запрещает новые тесты), записано в «Открытые вопросы» |
| 5 | blind | `react-native-svg` установлен, но не используется — мёртвая зависимость | false | — : обязательный peer кита из закреплённого стека (AC1 прямо его требует), потребитель появится с иконками |
| 6 | blind, verification-gap | Методика: в серии A отброшен первый запуск серии, хотя правило говорит про первый после установки; не указаны точные координаты свайпов для скролла | low | patch: `measurements.md` уточняет правило прогрева и приводит точные координаты/число свайпов |
| 7 | edge | `Screen` зависит от `SafeAreaProvider`: без него insets нулевые и контент уезжает под статус-бар | false | — : `SafeAreaProvider` даёт `expo-router` (`build/ExpoRoot.js`), на устройстве отступ сверху есть (скриншоты) |
| 8 | edge | `Text` принимает одновременно `truncate` и `numberOfLines` — неясный приоритет | false | — : у кита явный приоритет (`numberOfLines` перекрывает `truncate`), поведение детерминировано |
| 9 | edge | `Box background="accent"` без `tone="on-accent"` даёт нечитаемую пару | false | — : в диффе нет такого использования, это подсказка по API, а не дефект; пара проверяется контрастным тестом токенов (S1.2) |
| 10 | edge | Тёмная тема проверена переключением на живом процессе, а не холодным стартом в dark | false | — : холодный старт от темы не зависит (тема выбирается после первого кадра), а смена темы на живом процессе проверяет больше |
| 11 | verification-gap | Типовая граница («типы кита не протекают») не покрыта тестом | low | reject: UI-тест-раннера в стеке нет, добавление зависимости запрещено; проверено чтением публичного API (ни один файл среза не реэкспортирует типы кита) |
| 12 | verification-gap | `npx steiger` без аргумента падает | false | — : свойство CLI (интерактивный выбор раскладки), существовало до стори; гейт — `npm run steiger` = `steiger ./src` |
