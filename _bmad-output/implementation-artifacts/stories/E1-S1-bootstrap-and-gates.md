---
story: E1-S1
epic: 1
title: "Каркас приложения и четыре гейта (bootstrap)"
status: ready-for-dev
depends_on: []
ad: [AD-50]
requirements: [NFR3, AR1, AR2, AR3, AR4, AR12, AR13]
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
