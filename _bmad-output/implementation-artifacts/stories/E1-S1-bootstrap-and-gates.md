---
story: E1-S1
epic: 1
title: "Каркас приложения и четыре гейта (bootstrap)"
status: done
depends_on: []
ad: [AD-50]
requirements: [NFR3, AR1, AR2, AR3, AR4, AR12, AR13]
baseline_commit: 7374e20de4ed8d57afbacb792491b90a94c650fe
---

# E1-S1 — Каркас приложения и четыре гейта (bootstrap)

## Цель

Из пустого репозитория получить собирающееся Expo-приложение со строгим TypeScript, слоями FSD, линтером границ и одной командой, которая гоняет все четыре гейта.

## User story

Как разработчик NoteSpaces, я хочу получить каркас приложения с одной командой проверки, чтобы каждая следующая стори проверялась одинаково и не тратила время на споры о структуре.

## Acceptance Criteria

**AC1**
**Given** пустой репозиторий (только `.agents/`, `_bmad/`, `_bmad-output/`, `.gitignore`),
**When** проект создан стандартным шаблоном Expo (SDK 58) и пины выставлены,
**Then** в корне есть `package.json` шаблона, `app.json`/`app.config.ts`, `tsconfig.json`, `metro.config.js`, `babel.config.js` и **ровно один** lockfile.
**And** менеджер пакетов — тот, которым создан шаблон; второго менеджера и второго lockfile нет.

**AC2**
**Given** созданный каркас,
**When** смотрю дерево проекта,
**Then** существуют `app/` (маршруты и будущие провайдеры), `src/pages/`, `src/shared/`.
**And** `src/widgets/`, `src/features/`, `src/entities/` **не созданы** (AD-50), даже пустыми файлами-заглушками.

**AC3**
**Given** маршрутизация Expo Router,
**When** приложение запускается,
**Then** `app/_layout.tsx` рендерит `Stack`, а `app/index.tsx` рендерит страницу `src/pages/notes-list`.
**And** страница импортируется только через публичный API среза (`@/pages/notes-list`), а не по внутреннему пути файла.

**AC4**
**Given** `tsconfig.json`,
**When** запускаю `npx tsc --noEmit`,
**Then** команда завершается с кодом 0.
**And** включён `strict: true`; настроены `paths` для алиаса `@/*`; в `strict`-наборе нет отключённых проверок, ослабляющих `null`-безопасность.

**AC5**
**Given** `oxlint` 1.93.0 и конфиг `.oxlintrc.json` в корне,
**When** запускаю `npx oxlint`,
**Then** команда завершается с кодом 0 на текущем дереве.
**And** искусственное нарушение (неиспользуемая переменная и/или `any` в `src/`) даёт **ненулевой** код возврата; после отката нарушения — снова 0.

**AC6**
**Given** `steiger` 0.10.0 и `steiger.config.ts`,
**When** запускаю `npx steiger`,
**Then** команда завершается с кодом 0 на текущем дереве.
**And** действует правило «`pages` и `widgets` не импортируют `shared/lib`»; искусственный импорт из `src/pages/notes-list` в `src/shared/lib/...` даёт **ненулевой** код возврата, а после отката — 0.

**AC7**
**Given** `vitest` 5.1.0 и `vitest.config.ts`,
**When** запускаю `npx vitest run`,
**Then** тесты проходят, и их минимум один — реальный тест модуля `src/shared/config/app.ts` (имя и версия приложения, которые использует страница-заглушка), а не пустой `it('ok')`.

**AC8**
**Given** четыре гейта,
**When** запускаю **одну** команду `ci` из `package.json` менеджером шаблона,
**Then** она последовательно (fail-fast) выполняет `tsc --noEmit`, `oxlint`, `steiger`, `vitest run` (`npm run ci` — пример для npm; если шаблон создал другой менеджер, команда та же по смыслу и через него).
**And** падение любого из четырёх шагов делает общий код возврата ненулевым; успех всех — нулевым.

**AC9**
**Given** закреплённый стек,
**When** проверяю `package.json`,
**Then** в нём точные версии (без `^`/`~`) для того, что установлено этой стори: `expo` 58.0.23, `react-native` 0.88.1, `react` 19.3.1, `typescript` 7.0.2, `expo-router` 58.0.30, `oxlint` 1.93.0, `steiger` 0.10.0, `vitest` 5.1.0.
**And** транзитивные пины шаблона (`expo-linking` 58.0.16, `react-native-screens` 4.30.1, `react-native-safe-area-context` 5.11.1) соответствуют закреплённому стеку; иных зависимостей эпика не добавлено.

## Файлы/пути

- `package.json`, lockfile (создаёт шаблон), `app.json`/`app.config.ts`, `tsconfig.json`, `metro.config.js`, `babel.config.js`
- `.oxlintrc.json`, `steiger.config.ts`, `vitest.config.ts`
- `app/_layout.tsx`, `app/index.tsx`
- `src/pages/notes-list/index.ts`
- `src/pages/notes-list/ui/NotesListPage.tsx` — страница-заглушка: имя приложения из `shared/config` и текст «Список заметок появится в Story 1.6»
- `src/shared/config/app.ts`, `src/shared/config/app.test.ts`, `src/shared/config/index.ts`
- `src/shared/ui/index.ts` — пока публичный API без компонентов (единственный файл в `shared/ui`, чтобы срез существовал; компоненты появятся в Story 1.3)

## Проверка

Точные команды (гейты):

```
npx tsc --noEmit
npx oxlint
npx steiger
npx vitest run
npm run ci          # менеджер шаблона; пример для npm
```

Ручные пробы гейтов (обязательны, с фиксацией кодов возврата):

1. Добавить в `src/pages/notes-list/ui/NotesListPage.tsx` неиспользуемую переменную → `npx oxlint` должен вернуть ненулевой код; удалить.
2. Добавить в `src/pages/notes-list/` импорт из `src/shared/lib/...` → `npx steiger` должен вернуть ненулевой код; удалить.
3. Убедиться, что `npm run ci` падает при любом из нарушений и зеленеет после отката.

## Вне объёма

Токены, Uniwind/Tailwind, HeroUI, `expo-sqlite`, любой реальный экран, любые `widgets`/`features`/`entities`, сеть, `expo-secure-store`, Sentry, тесты компонентов, CI-провайдер (GitHub Actions и т.п.) — только локальный скрипт.

## Ссылки на AD

- AD-50 — слои FSD, направление импортов, публичные API срезов, запрет пустых `widgets`/`features`/`entities`, проверка границ Steiger в CI.
- AR1 (starter template), AR2 (TypeScript 7.0.2, один компилятор), AR12 (инструменты и Node 24), AR13 (пины).
- Q-2 — **не решается**: если `tsc --noEmit` не проходит на 7.0.2, стори эскалирует Q-2, а не меняет компилятор.
- Q-b — `steiger` 0.10.0 без FSD-плагина в пинах: правило границ обязано работать без зависимостей сверх стека, иначе эскалация.

## Отчёт по сборке (2026-11-11)

**Baseline:** `7374e20de4ed8d57afbacb792491b90a94c650fe`. **Статус:** реализовано, все гейты зелёные.

### Задачи

- [x] Каркас Expo SDK 58 из официального шаблона, пины без `^`/`~`, один lockfile, менеджер — npm.
- [x] Слои: `app/` в корне, `src/pages/`, `src/shared/`; `src/widgets`, `src/features`, `src/entities` не созданы.
- [x] Маршруты: `app/_layout.tsx` (`Stack`) и `app/index.tsx` → `@/pages/notes-list` (публичный API среза).
- [x] `tsconfig.json`: `strict: true`, `paths` `@/*` → `./src/*`.
- [x] `.oxlintrc.json`, `steiger.config.ts` (FSD-recommended + правило `local/pages-no-shared-lib`), `vitest.config.ts`.
- [x] Тест `src/shared/config/app.test.ts` — реальные значения `APP_NAME`/`APP_SLUG`/`APP_VERSION` сверяются с `app.json`.
- [x] Скрипт `ci` (fail-fast: `typecheck` → `lint` → `steiger` → `test`).

### Проверено (коды возврата)

```
npx tsc --noEmit   → 0
npx oxlint         → 0   (0 warnings, 0 errors)
npx steiger ./src  → 0   (No problems found)
npx vitest run     → 0   (1 файл, 3 теста)
npm run ci         → 0
```

Ручные пробы:

- oxlint: неиспользуемая переменная в `NotesListPage.tsx` → `1`; после отката → `0`.
- steiger: временный `src/shared/lib/probe.ts` + импорт `@/shared/lib/probe` в странице → `1` (правило `local/pages-no-shared-lib`); после отката → `0`.
- steiger: удалённый `src/pages/notes-list/index.ts` → `1` (`fsd/public-api`) — подтверждает, что рекомендованный FSD-набор активен, а не только локальное правило; после отката → `0`.
- `npm run ci` с нарушением oxlint → `1` (останавливается на втором шаге, steiger/vitest не запускаются); с падающим тестом → `1`.
- Сборка бандла (проверка AC3 «приложение запускается»): `npx expo export --platform android` → `0`, Metro собрал `entry-*.hbc` через `expo-router/entry`.

### Отклонения

1. Bare `npx steiger` в неинтерактивной среде падает с `ERR_TTY_INIT_FAILED` (`uv_tty_init`), поэтому гейт и скрипт `ci` вызывают `steiger ./src`. Операционная деталь, объём стори не меняет.
2. `create-expo-app@5.0.0` в этой среде не запускается: bundled `create-expo` требует `@expo/env.boolish`, которого нет ни в одной опубликованной версии пакета. Каркас взят из официального пакета шаблона `expo-template-default@58.0.32` (dist-tag `sdk-58`) — того же артефакта, который скачивает `create-expo-app`. Демо-исходники шаблона (`src/app`, `src/components`, `src/constants`, `src/hooks`, `src/global.css`, `scripts/`) удалены: они не являются слоями FSD и ломают гейт границ, а их `global.css` относится к Story 1.2. Маршруты — в корневом `app/`. Один `package-lock.json`, npm.
3. `babel.config.js` и `metro.config.js` добавлены вручную: шаблон SDK 58 их не содержит, а AC1 требует. Содержимое стандартное (`babel-preset-expo`, `getDefaultConfig`), конфигурация Uniwind появится в Story 1.2.
4. Пины шаблона вне списка AC9 оставлены как в шаблоне: `react-native-gesture-handler` 3.3.0, `react-native-worklets` 0.13.0, `react-native-reanimated` 4.7.1. Таблица «Стек» в spine указывает 3.5.0 / 0.13.1 / 4.7.1; эти пакеты не устанавливаются этой стори и не используются её кодом — выравнивание оставлено Story 1.3 (HeroUI), чтобы не расширять объём S1.
5. Node в среде — 22.23.4, AR12 требует 24.x (минимум 24.3) для тестов. Гейты на 22 проходят; это ограничение среды, не кода.
6. Не ошибки, но предупреждения: `steiger.config.ts` и `vitest.config.ts` загружаются как ESM в CJS-пакете (`MODULE_TYPELESS_PACKAGE_JSON`, `configLoader: 'native'`). Устранение требует `"type": "module"`, что ломает CommonJS `babel.config.js`/`metro.config.js`; оставлено как есть, коды возврата нулевые.

### Открытые вопросы

- **Q-2** — `tsc --noEmit` на 7.0.2 проходит (код 0); эскалация не требуется, компилятор не менялся.
- **Q-b** — правило границ реализовано без зависимостей сверх стека: FSD-набор приходит транзитивной зависимостью `steiger` 0.10.0 (`@feature-sliced/steiger-plugin` 0.8.2), локальное правило — inline-плагин в `steiger.config.ts`.
- Нужно ли выравнивать `react-native-gesture-handler`/`react-native-worklets` по таблице стека раньше Story 1.3 — вопрос к планированию; в S1 не решался.

## Review Triage Log

Ревью выполнено владельцем сборки инлайном: субагенты в этой сессии недоступны (исчерпан уровень делегирования), поэтому три независимых слоя (`blind-hunter`, `edge-case-hunter`, `verification-gap`) не запускались; это отклонение от процедуры шага 4, а не от объёма стори.

| # | Находка | Вердикт | Маршрут |
| --- | --- | --- | --- |
| 1 | `.oxlintrc.json` дополнительно включал `typescript/no-non-null-assertion` — правило сверх AC5, задающее политику, которой стори не требовала | low | patch: правило удалено, гейты перепроверены (tsc 0, oxlint 0, steiger 0, vitest 0, ci 0) |
| 2 | `src/shared/config/app.ts` дублирует `name`/`slug`/`version` из `app.json` — два источника истины | false | — : `app.test.ts` сверяет значения с `app.json`, расхождение валит гейт `vitest` |
| 3 | `steiger` запускается на `./src`, поэтому `app/` не покрыт FSD-правилами (например, `fsd/no-ui-in-app`) | false | — : AC6 требует правило для `pages`/`widgets`; оно покрыто. Ограничение области — операционное (bare `npx steiger` падает без TTY) и зафиксировано в отклонениях |
| 4 | Регексп правила `local/pages-no-shared-lib` ищет `shared/lib` в любой строке с кавычками, включая комментарии | low | отклонено: ложное срабатывание требует упоминания `shared/lib` в кавычках внутри `pages`/`widgets`; исправление — разбор AST, а не прямая правка |
| 5 | Зависимости шаблона, не используемые после удаления демо-экранов: `@expo/ui`, `expo-device`, `expo-glass-effect`, `expo-image`, `expo-symbols`, `expo-web-browser` (а также gesture-handler 3.3.0 / worklets 0.13.0 против таблицы стека) | low | defer: манифест шаблона сохранён по AR1; запись в `deferred-work.md`, выравнивание — в Story 1.3 вместе с зависимостями UI-кита |
| 6 | Тест `app.test.ts` импортирует `../../../app.json` за пределы `src` | false | — : JSON резолвится `resolveJsonModule` (tsc) и Vite (vitest); чтение через `node:fs` не лучше |


