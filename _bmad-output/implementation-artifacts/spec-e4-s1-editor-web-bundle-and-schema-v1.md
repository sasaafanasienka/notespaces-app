---
title: 'E4-S1: editor-web — сборка, схема v1 и локальный ассет'
type: 'feature'
created: '2026-11-13'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: d82130ca0e5aecbb918756c3ccf3ddfab8759da9
context:
  - '{project-root}/_bmad-output/implementation-artifacts/epic-4-editor/stories/E4-S1-editor-web-bundle-and-schema-v1.md'
  - '{project-root}/_bmad-output/planning-artifacts/epic-4-editor/epics.md'
  - '{project-root}/_bmad-output/planning-artifacts/epic-4-editor/PRD.md'
  - '{project-root}/_bmad-output/planning-artifacts/architecture/architecture-notespaces-app-2026-11-11/ARCHITECTURE-SPINE.md'
  - '{project-root}/contracts/releases/1.1.0/asyncapi.yaml'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Ввода текста нет: `editor-web/` в репозитории отсутствует, поэтому нечего монтировать в S2 и нечем доказать «схема ровно v1». Заодно не решены два вопроса эпика: форма локального ассета (OQ2) и то, что сборка редактора требует Node 24.x, а среда — 22.23.4 (OQ1).

**Approach:** Появляется `editor-web/` на vite: схема ProseMirror ровно v1 (`paragraph`, `heading` с `level` 1|2, marks `bold`/`italic`/`underline`/`strike`), отображение `Y.XmlFragment('body')` ↔ ProseMirror через `y-prosemirror` в обе стороны, `Y.Text('title')` и панель форматирования. `npm run editor:build` собирает всё в один HTML и пишет его TS-строкой в `assets/editor/editor-web.bundle.ts` (OQ2), повторный прогон даёт байт-в-байт тот же файл. Числа OQ1 (Node, размер, время, коды гейтов) фиксируются в отчёте стори.

## Boundaries & Constraints

**Always:** AD-43 — ассет локальный, в бандле нет сетевых загрузок; AD-44 — тесты редактора отдельные, но в том же `npx vitest run`; AD-50 — `editor-web/` не слой FSD, из `src/` вне `src/test/` импортируется только сгенерированный ассет; AD-52/AD-53 — панель без `heroui-native`, без сырых hex и без `StyleSheet`; лимиты и контракт не переписываются. Тесты — только под `src/test/editor/` (в `vitest.config.ts` включено `src/**/*.test.ts`). Зависимости — ровно AR13 с точными версиями: `y-prosemirror` 1.3.7, `prosemirror-model` 1.25.13, `prosemirror-view` 1.42.9, `prosemirror-state` 1.4.4, `vite` 8.3.8 (dev). Тесты без сети и без DOM: WebView не поднимается.

**Never:** `react-native-webview` (S2), `expo-asset`/`expo-file-system`, `heroui-native` в бандле, правки `contracts/`, `ARCHITECTURE-SPINE.md`, `src/protocol/`, `src/shared/api/transport.ts`; монтирование WebView, запись в `yjs_updates`, отправка в сокет, read-only по схеме, предел документа, undo/redo, awareness, картинки/ссылки/таблицы/списки, вставка HTML как HTML; второй литерал лимитов; логирование текста, байтов и base64.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| v1 round-trip | `body`: `paragraph`/`heading` 1\|2 с marks `true` | PM-дерево и обратно: порядок блоков, текст и набор marks сохранены; `blocks.length` = `fragment.length` | — |
| Узел вне v1 | вложенный элемент, `heading` с `level` 3, чужой mark | текст сохранён как текст, узел вне схемы не создан; исключений нет; исходный Y-документ не мутирован | деградация до параграфа |
| Вставка HTML | `<b>`, `<h3>`, `<table>`, `<script>` | текст + разрешённые marks; узлов вне v1 нет; содержимое `<script>` не попадает и не исполняется | теги выброшены, текст сохранён |
| Скан ассета | сгенерированный `assets/editor/editor-web.bundle.ts` | нет `http://`, `https://`, `fetch(`, `XMLHttpRequest`, внешних `<script src>`/`<link href>`, `import()` сетевого URL | тест падает |
| Детерминизм | два прогона `npm run editor:build` | байт-в-байт тот же файл; размер и sha256 — числами | расхождение — стоп |
| Панель | выделение с bold/heading 2 | шесть `testID`, активное состояние видно (`aria-pressed`), панель есть в бандле | — |
| Node 22.23.4 | `node --version` = v22.23.4 | сборка и пять гейтов — код 0; числа в отчёт | иначе стоп и отчёт «нужно обновление Node» |

</frozen-after-approval>

## Code Map

- `src/shared/lib/content/document/schema.ts` — источник истины схемы на границе: `DOCUMENT_SCHEMA_VERSION = 1`, `META_ROOT`, `TITLE_ROOT`, `TEXT_ROOT`. Из `editor-web/` не импортируется (нельзя тащить RN), но тест сверяет версию и имена корней, чтобы литерал не разошёлся.
- `src/entities/note/model/noteBody.ts` — прецедент защитного разбора `Y.XmlFragment`: одна ветка на ребёнка, неизвестное — параграф с текстом, ничего не бросает. Тот же контракт нужен читателю редактора.
- `contracts/releases/1.1.0/asyncapi.yaml` (`x-notespaces-protocol.documentSchema`) — `meta.schemaVersion=1`, `meta.noteType` TEXT/CHECKLIST, `title` = `doc.getText("title")`, `body` = `doc.getXmlFragment("body")`, allowedElements `paragraph`/`heading` (level 1|2), textMarks — атрибуты `Y.XmlText`, значение `true` или отсутствие.
- `node_modules/y-prosemirror/src/{lib.js,plugins/sync-plugin.js}` — проверено пробой: `prosemirrorToYXmlFragment` пишет mark-атрибут как `{}` (нужна канонизация в `true`), а `yXmlFragmentToProseMirrorRootNode` на узле вне схемы **удаляет узел из Y.Doc** и теряет текст (неизвестный элемент, чужой mark, вложенный элемент), `heading level 3` создаёт как есть. Отсюда: читатель сначала нормализует копию в одноразовый `Y.Doc`, потом конвертирует y-prosemirror'ом; оригинал не мутируется.
- `vitest.config.ts` — `include: ['src/**/*.test.ts']`, `environment: 'node'`, `setupFiles: ['src/test/setup.ts']` (сеть бросает). Тесты — только `src/test/editor/`.
- `.oxlintrc.json` — `ignorePatterns` уже содержит `assets/**`; `editor-web/**` линтуется, `typescript/no-explicit-any` и `no-unused-vars` — error.
- `tsconfig.json` — `include: ["**/*.ts", ...]`, `strict: true`, `lib` из `expo/tsconfig.base` = `["DOM","ESNext"]`; `editor-web/**/*.ts` попадает в `tsc` сам, менять конфиг не требуется (DOM-типы есть).
- `.gitignore` — `dist/` игнорируется в любом каталоге, поэтому собранный HTML не может жить в `dist/`: ассет — TS-модуль в `assets/editor/`.
- `scripts/gen-tokens.mjs`, `scripts/measure-body-budget.mts` — стиль генераторов репозитория: `KEY=VALUE` в stdout, числа без контента.
- `src/test/__tests__/devContentRoute.test.ts` — прецедент статического стража по исходникам из теста.

## Tasks & Acceptance

**Execution:**
- [x] `editor-web/src/schema.ts` -- схема ровно v1 (`paragraph`, `heading` 1|2, четыре mark'а), `parseHtmlToDoc`/`htmlToSlice` без DOM (санитайзер HTML в текст и разрешённые marks) -- AC1–AC3
- [x] `editor-web/src/binding.ts` -- `readEditorDoc` (нормализация в одноразовый `Y.Doc` + `yXmlFragmentToProseMirrorRootNode`), `writeEditorDoc` (`prosemirrorToYXmlFragment` + канонизация атрибутов в `true`), `readTitle`/`replaceTitle` для `Y.Text('title')` -- AC1, AC2
- [x] `editor-web/src/toolbar.ts` -- шесть `testID`, активное состояние из `EditorState`, команды mark/heading на `prosemirror-state` без `prosemirror-commands` -- AC6
- [x] `editor-web/src/main.ts`, `editor-web/index.html`, `editor-web/vite.config.ts` -- точка входа, разметка/стили без hex и `StyleSheet`, конфиг сборки в репозитории -- AC6, AC9
- [x] `scripts/build-editor-web.mjs` -- программный `vite build` (`write: false`), инлайн JS/CSS в один HTML, запись `assets/editor/editor-web.bundle.ts` c `SHA256`/`BYTES`, печать чисел -- AC5, AC7
- [x] `package.json` -- зависимости AR13 точными версиями и скрипт `editor:build` -- AC5, AC10
- [x] `src/test/editor/*.test.ts` -- round-trip, отказы вне v1, HTML-вставка, скан ассета, панель, сверка версии схемы, границы слоёв -- AC1–AC4, AC6, AC9, AC10

**Acceptance Criteria:**
- Given документ схемы v1, when он идёт в PM и обратно, then блоки, текст и marks те же и `blocks.length` = `fragment.length`.
- Given узел вне схемы v1, when он приходит в отображение, then текст сохранён, исключений нет, исходный Y-документ не изменён.
- Given HTML из буфера, when он вставлен, then в документе только узлы и marks v1, `<script>` не попадает.
- Given собранный ассет, when его сканирует тест, then сетевых загрузок нет.
- Given два прогона сборки, when сравнивают байты, then файл идентичен, а размер и время — числа.
- Given панель, when её размечают, then шесть `testID` и активное состояние видны, HeroUI и сырых hex нет.

## Implementation Notes

- **`y-prosemirror` 1.3.7 на узле вне схемы разрушает документ.** Проба (в репозитории не осталась) показала:
  `yXmlFragmentToProseMirrorRootNode` на неизвестном элементе, вложенном элементе и чужом mark **удаляет
  узел из `Y.Doc`** и теряет текст, а `heading level 3` создаёт как есть. Поэтому чтение идёт через
  нормализованную копию в одноразовом `Y.Doc`, а конверсию делает тот же `y-prosemirror`. Тест
  `binding.test.ts` держит инвариант «исходный фрагмент не изменился».
- **Канонизация marks.** `prosemirrorToYXmlFragment` пишет атрибут как `mark.attrs`, то есть `{}`. Контракт
  требует `true`. `writeEditorDoc` канонизирует сразу; живой `ySyncPlugin` пишет мимо неё, поэтому
  `canonicalizeEditorMarks` вызывается ещё и из `main.ts` после каждой правки, а тест проверяет идемпотентность.
- **Перехват вставки — в capture-фазе.** ProseMirror обрабатывает `paste` на своём DOM и вставил бы HTML
  как HTML раньше всплытия до контейнера. Обработчик на контейнере с `capture: true` и `stopPropagation`
  гарантирует, что в документ идёт только `htmlToSlice`/`plainTextToSlice`.
- **`level` пишется числом.** `Y.XmlElement.setAttribute` в типах ждёт строку; контракт описывает `level`
  целым. Приведение типа локальное (`setLevelAttribute`), иначе в документ уехало бы `'2'`.
- **Детерминизм — часть гейта (AR9).** `determinism.test.ts` собирает бандл дважды в временные файлы,
  сравнивает их между собой и с закоммиченным ассетом. Сборка внутри `npx vitest run` занимает ~1,4 с.
- **Сборка не идёт через `dist/`.** vite собирается программно с `write: false`, HTML собирается в памяти и
  пишется TS-модулем: `dist/` в `.gitignore`, и ассет не может «жить только на машине разработчика» (риск R7).
- **Маркеры сети.** В бандле нашлись два диагностических сообщения зависимостей с URL
  (`prosemirror-model` — про non-generatable узлы, `yjs` — про две копии). Это строки сообщений, не загрузки;
  при сборке у них отрезается схема (`stripNetworkScheme`), поэтому AC4 выполняется буквально, а текст
  сообщений остаётся читаемым.
- **Проверка без DOM.** `EditorView`, `mountToolbar`, поле заголовка и `paste`-событие в тестах не
  поднимаются (NFR2, рендерера в стеке нет — отклонение E3H § 8.2). Тесты проверяют те же функции, что
  зовёт бандл: `parseHtmlToDoc`/`htmlToSlice`/`plainTextToSlice` + `tr.replaceSelection`, `toolbarItems` +
  `toolbarCommand`. Живой экран — приёмка S6.
- Строка матрицы «Node 22.23.4» покрыта числами: `determinism.test.ts` проверяет, что сборка печатает
  `EDITOR_NODE_VERSION`, байты, sha256 и `NETWORK_MARKERS=none`, а коды пяти гейтов записаны в отчёт стори.

## Spec Change Log

- **2026-11-13, ревью перед приёмкой — два дефекта живой ветки, не покрытые планом.** Триггер: (1) живой
  `ySyncPlugin` пишет marks как `{}`, а план канонизировал только `writeEditorDoc`; (2) `paste`-обработчик на
  контейнере срабатывал после обработчика ProseMirror и давал двойную вставку. Исправлено: `canonicalizeEditorMarks`
  экспортирована и вызывается из `main.ts`; `paste` переведён в capture-фазу с `stopPropagation`. Избегали
  состояния «в зеркале `bold: {}`, в нативном документе — как получится» и «HTML вставлен дважды».
  KEEP: нормализация через одноразовую копию перед `y-prosemirror`, запрет на мутацию исходного фрагмента,
  детерминизм как тест в гейте.

## Review Triage Log

| Finding | Verdict | Evidence |
| --- | --- | --- |
| `yXmlFragmentToProseMirrorRootNode` удаляет узлы вне схемы из `Y.Doc` — читатель должен нормализовать копию | high (fix) | проба на 1.3.7: `fragment.length` 1 → 0 на неизвестном элементе и чужом mark; текст терялся |
| `heading level 3` создаётся как заголовок 3-го уровня | high (fix) | проба: `{"type":"heading","attrs":{"level":3}}` при схеме без уровня 3 |
| `prosemirrorToYXmlFragment` пишет `bold: {}`, нарушая контракт `true`/отсутствие | medium (fix) | проба и `binding.test.ts`: до канонизации `{}`, после — `true` |
| Живой `ySyncPlugin` пишет мимо `writeEditorDoc`, значит канонизация в плане была только на тестовом пути | medium (fix) | `main.ts` вызывает `canonicalizeEditorMarks` после `view.updateState`; тест идемпотентности |
| `paste` на контейнере срабатывает после ProseMirror и вставлял бы HTML дважды | high (fix) | capture-фаза + `stopPropagation` в `main.ts` |
| `VOID_TAGS` не использовался, а `<meta>` в буфере уводил `skipElement` до конца документа | medium (fix) | `paste.test.ts`: «метаданные из буфера не съедают остальной текст» |
| DOM-часть (`EditorView`, панель, поле заголовка) не покрыта рендерером | low (defer) | отклонение E3H § 8.2 уже записано; S6 принимает на устройстве |
| `readEditorDoc` копирует документ (O(n) по тексту) на каждое чтение | low (accepted) | чтение — начальный рендер; обновления в S2 идут через `ySyncPlugin`, копия не на каждом кадре |

## Verification

**Commands:**
- `node --version` -- expected: `v22.23.4`
- `npm run editor:build` (дважды) -- expected: код 0, `EDITOR_BUNDLE_BYTES` и `EDITOR_BUNDLE_SHA256` совпадают
- `npx tsc --noEmit` -- expected: код 0
- `npx oxlint` -- expected: код 0
- `npx steiger ./src` -- expected: `No problems found!`
- `npx vitest run src/test/editor` -- expected: код 0
- `npx vitest run` -- expected: код 0
- `npm run ci` -- expected: код 0
