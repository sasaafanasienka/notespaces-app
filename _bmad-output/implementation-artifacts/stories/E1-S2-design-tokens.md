---
story: E1-S2
epic: 1
title: "Токены — один источник, две цели"
status: ready-for-dev
depends_on: [E1-S1]
ad: [AD-53, AD-52]
requirements: [UX-DR1, UX-DR2, UX-DR3, UX-DR6, NFR4, AR11, AR13]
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
