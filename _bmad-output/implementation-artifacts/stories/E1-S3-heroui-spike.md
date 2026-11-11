---
story: E1-S3
epic: 1
title: "HeroUI за shared/ui, провайдеры и методика замеров"
status: ready-for-dev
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
