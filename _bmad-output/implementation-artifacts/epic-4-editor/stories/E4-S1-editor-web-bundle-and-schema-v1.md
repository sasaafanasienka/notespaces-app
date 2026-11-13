---
story: E4-S1
epic: E4
title: "Сборка редактора и схема v1 на границе"
status: ready
baseline_commit: cb0cdbbf21937a1f1ba0e37c480eca336d01e360
depends_on: []
ad: [AD-4, AD-42, AD-43, AD-44, AD-45, AD-50, AD-52, AD-53]
requirements: [FR1, FR9, NFR1, NFR2, NFR4, NFR6, NFR7, NFR9, AR2, AR8, AR9, AR10, AR11, AR13, UX-DR1]
---

# E4-S1 — Сборка редактора и схема v1 на границе

## Цель

Появляется `editor-web/`: схема ProseMirror ровно v1 (`paragraph`, `heading` с `level` 1|2, marks
`bold`/`italic`/`underline`/`strike`, без произвольного HTML), отображение в `Y.XmlFragment('body')` и
`Y.Text('title')` через `y-prosemirror`, панель форматирования, сборка vite в один локальный ассет,
воспроизводимая команда сборки. Фундамент эпика: остальные стори монтируют и проверяют именно этот бандл.

## User story

Как пользователь, я хочу набирать в открытой заметке параграфы, заголовки H1/H2 и четыре mark'а —
bold, italic, underline, strike — и чтобы редактор при этом работал без сети, не тащил произвольный HTML
в документ и не терял ничего при пересборке.

## Acceptance Criteria

**AC1**
**Given** документ схемы v1: `body` — `Y.XmlFragment` из блоков `paragraph` и `heading` (`level` 1|2),
каждый блок — `Y.XmlText` с marks `bold`, `italic`, `underline`, `strike` по
`contracts/releases/1.1.0/asyncapi.yaml` (`x-notespaces-protocol.documentSchema`),
**When** он отображается в ProseMirror-дерево и обратно через `y-prosemirror` (binding в обе стороны),
**Then** получается байт-эквивалентный по содержанию `Y.XmlFragment`: порядок блоков, текст и набор
mark'ей сохранены,
**And** `blocks.length` совпадает с `fragment.length`,
**And** после round-trip ни один блок и ни один mark не теряется (сверка по снимку блоков, а не по глазам).

**AC2**
**Given** узел вне схемы v1 (вложенный элемент внутри параграфа, `heading` с `level = 3`, чужой mark),
**When** он приходит в отображение,
**Then** бандл не создаёт такой узел, не бросает и не теряет текст: текст сохраняется как текст,
**And** набор допустимых узлов и mark'ей совпадает с `contracts/releases/1.1.0/asyncapi.yaml`
(`x-notespaces-protocol.documentSchema`),
**And** в `editor-web/src/schema.ts` `heading` ограничен `level` 1|2, а набор marks — ровно четыре:
`bold`, `italic`, `underline`, `strike`.

**AC3**
**Given** HTML, вставленный из буфера (`<b>`, `<h3>`, `<table>`, `<script>`),
**When** он попадает в редактор,
**Then** в документ попадает текст (и разрешённые marks), а не HTML-узлы,
**And** в `body` не появляется ни одного узла вне схемы v1,
**And** `<script>` не исполняется и в документ не попадает.

**AC4**
**Given** собранный бандл-ассет,
**When** его сканируют статически на сетевые загрузки,
**Then** в ассете нет `http://`, `https://`, `fetch(`, `XMLHttpRequest` и внешних `<script src>`/`<link href>`,
**And** нет `import()` сетевого URL,
**And** скан — часть тестов, а не ручная проверка глазами.

**AC5**
**Given** повторный `npm run editor:build`,
**When** сравнивают результат с предыдущим прогоном,
**Then** файл совпадает байт-в-байт (детерминированная сборка),
**And** размер ассета записан числом (байты) в отчёт стори,
**And** сборка идёт из закреплённого в репозитории конфига с точными версиями зависимостей (без диапазонов).

**AC6**
**Given** панель форматирования,
**When** её размечают,
**Then** есть `testID` `editor-format-h1`, `editor-format-h2`, `editor-format-bold`, `editor-format-italic`,
`editor-format-underline`, `editor-format-strike`,
**And** активное состояние элемента видно (текущее выделение даёт активный mark/заголовок),
**And** панель доступна без сети и входит в бандл редактора,
**And** панель не использует `heroui-native` и не содержит сырых hex и `StyleSheet` с числами (AD-52, AD-53).

**AC7 — решение OQ2**
**Given** открытый вопрос OQ2 (форма локального ассета),
**When** ищут источник бандла,
**Then** ассет — сгенерированный TS-модуль, экспортирующий HTML-строку (`assets/editor/editor-web.bundle.ts`),
лежит в репозитории вне `dist/` (каталог в `.gitignore`), подключается импортом и **не** требует
`expo-asset`, `expo-file-system` или сетевой загрузки,
**And** новых зависимостей сверх AR13 нет,
**And** ассет попадает в сборку приложения, а не остаётся артефактом машины разработчика (риск R7).

**AC8 — решение OQ1**
**Given** среда с `node --version` = `v22.23.4`, а спина требует Node 24.x (минимум 24.3; AR13, риск R1),
**When** запускают `npm run editor:build` и все пять гейтов,
**Then** все команды дают код 0 **на этой среде**,
**And** в отчёт стори записаны числа: версия Node из `node --version`, время сборки и размер ассета,
**And** если на 22.23.4 сборка или хотя бы один гейт не зелёный — это **стоп**: обновление Node до 24.x и
повторный прогон, а не тихое отклонение,
**And** отклонение без чисел и без повторного прогона не принимается: OQ1 закрывается доказательством,
а не формулировкой «должно работать».

**AC9**
**Given** `editor-web/` и `scripts/build-editor-web.mjs`,
**When** проверяют границы слоёв,
**Then** `editor-web/` — сборка, а не слой FSD: ни один файл `src/` вне `src/test/` не импортирует
`editor-web/src/*`; импортируется только сгенерированный ассет,
**And** `npx steiger ./src` остаётся зелёным,
**And** `react-native-webview` в этой стори не добавляется и не импортируется (это S2),
**And** `pages` и `widgets` не начинают импортировать `shared/lib`.

**AC10**
**Given** гейты,
**When** их гоняют,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** `contracts/`, `ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts` без diff,
**And** `package.json` меняется только на зависимости S1 из AR13 (`y-prosemirror` 1.3.7,
`prosemirror-model` 1.25.13, `prosemirror-view` 1.42.9, `prosemirror-state` 1.4.4, `vite` 8.3.8 dev) с
точными версиями и на скрипт `editor:build`,
**And** тесты схемы лежат под `src/` (см. ниже), потому что `vitest.config.ts` включает только
`src/**/*.test.ts`: тесты, положенные только в `editor-web/src/__tests__/`, в `npx vitest run` не попадут.

## Файлы/пути

- `editor-web/vite.config.ts`, `editor-web/index.html` — сборка бандла в один ассет, конфиг в репозитории.
- `editor-web/src/schema.ts` — схема ровно v1: `paragraph`, `heading` 1|2, marks `bold`/`italic`/`underline`/`strike`.
- `editor-web/src/binding.ts` — `y-prosemirror` в обе стороны: `Y.XmlFragment('body')` и `Y.Text('title')`.
- `editor-web/src/toolbar.ts` — панель: `editor-format-h1`, `-h2`, `-bold`, `-italic`, `-underline`, `-strike`, активное состояние.
- `editor-web/src/main.ts` — точка входа бандла.
- `scripts/build-editor-web.mjs` — воспроизводимая сборка; печатает размер ассета и время сборки числами.
- `assets/editor/editor-web.bundle.ts` — генерируемый ассет (OQ2: TS-строка HTML, без `expo-asset`); лежит в
  репозитории, не в `dist/`.
- `package.json` — зависимости S1 из AR13 (точные версии) и скрипт `editor:build`.
- `src/test/editor/*.test.ts` — тесты схемы, round-trip, отказов на узлах вне v1, вставки HTML, скана ассета и
  детерминизма. **Обязательно под `src/`**: `vitest.config.ts` содержит `include: ['src/**/*.test.ts']`,
  тесты рядом с `editor-web/` в прогон не попадут. Импорт `editor-web/src/*` из тестов допустим (только тесты).
- `tsconfig.json` — только если `editor-web/` нужно исключить из нативного `tsc`; ослаблять `strict` нельзя.

## Проверка

```text
node --version
npm run editor:build
npm run editor:build
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run src/test/editor
npx vitest run
npm run ci
```

`npx steiger` без `./src` не запускать: падает на TTY (NFR1). Два прогона `npm run editor:build` — это и есть
проверка детерминизма (AC5): сравниваются байты файла, а не размер.

## Вне объёма

Монтирование WebView и мост (S2). Запись в `yjs_updates` и отправка в сокет (S3). Схема на границе и read-only
(S4). Предел документа (S5). **Undo/redo — вне объёма эпика целиком (OQ3):** `prosemirror-history`,
`prosemirror-keymap` и `prosemirror-commands` в спине нет, отдельной стори для них не заводится. Картинки,
ссылки, таблицы, списки, вставка HTML как HTML, awareness и курсоры, checklist-редактор, синхронизация
(outbox/push/pull), пакет `notespaces-yjs-v1`, уборка `transport.ts`. Правки `contracts/`, spine и
`src/shared/api/transport.ts`. Логирование текста заметки, байтов апдейта и base64 (AD-39).

## Ссылки на AD

- AD-4 — схема контента v1: ровно `meta` + `title` + один типовой корень; узлы и marks по контракту.
- AD-42 — кодек конверта не трогается; `editor-web/` не получает RN/Expo-зависимостей в кодек.
- AD-43 — бандл собирается в репозитории и поставляется локальным ассетом, без сетевых загрузок;
  `clientID` не 1 (в S1 — только схема и сборка).
- AD-44 — conformance: тесты редактора отдельно от тестов нативного ядра, но в том же прогоне.
- AD-45 — среда и сборка фиксируются на сборке; переключателя среды в рантайме нет, ассет локальный.
- AD-50 — `editor-web/` — сборка, а не слой FSD; импорт только вниз, границы проверяет Steiger.
- AD-52 — панель не использует `heroui-native`; нативные обёртки — только `shared/ui`.
- AD-53 — сырых hex и `StyleSheet` с числами вне `shared/ui`/токенов нет.

## Задачи (чеклист)

- [ ] `editor-web/` собирается `npm run editor:build` в один локальный ассет; конфиг в репозитории.
- [ ] Схема ровно v1; `heading` только 1|2; marks ровно четыре; узлы вне схемы не создаются и не бросают.
- [ ] Round-trip `Y.XmlFragment('body')` ↔ ProseMirror сохраняет блоки, текст и marks; `blocks.length` = `fragment.length`.
- [ ] Вставка HTML даёт текст и разрешённые marks, а не HTML-узлы; `<script>` не исполняется.
- [ ] Скан ассета: нет `http://`, `https://`, `fetch(`, `XMLHttpRequest`, внешних `<script src>`/`<link href>`.
- [ ] Панель с шестью `testID` и видимым активным состоянием; без HeroUI и сырых hex.
- [ ] OQ2 зафиксирован: TS-строка HTML, `assets/editor/editor-web.bundle.ts`, без `expo-asset`.
- [ ] OQ1 зафиксирован числами: `node --version` = v22.23.4, сборка и гейты — код 0; иначе стоп и Node 24.x.
- [ ] Тесты лежат в `src/test/editor/` (иначе `npx vitest run` их не увидит).
- [ ] Гейты 0. Коммит `feat(E4-S1): …` делает разработчик стори.

## Отчёт по сборке

<!-- Заполняет разработчик стори: что изменено, старые ожидания (что и почему переписано), числа гейтов,
размер ассета и время сборки, версия Node, отклонения, открытые вопросы. -->
