---
story: E4-S6
epic: E4
title: "Приёмка эпика на устройстве и отчёт"
status: done
baseline_commit: cb0cdbbf21937a1f1ba0e37c480eca336d01e360
depends_on: [E4-S1, E4-S2, E4-S3, E4-S4, E4-S5]
ad: [AD-23, AD-39, AD-43, AD-44, AD-45]
requirements: [FR1, FR2, FR9, FR10, FR11, FR12, NFR1, NFR3, NFR4, NFR8, NFR10, NFR11, AR11, UX-DR1, UX-DR4]
---

# E4-S6 — Приёмка эпика на устройстве и отчёт

## Цель

Доказать эпик на `emulator-5554` (release x86_64): ввод, четыре mark'и, H1/H2, перезагрузка WebView без
потери правок, офлайн-ассет, read-only по схеме, полоска предела. Числа — в `measurements.md` § `E4`;
итоговый отчёт эпика и гейты. Стори не добавляет продуктовой поверхности: она собирает приёмку.

## User story

Как пользователь, я хочу, чтобы кто-то проверил на настоящем приложении, что я действительно могу писать
заметку, форматировать её и не терять правки при перезагрузке и без сети, — и чтобы это было записано
числами, а не словами «работает».

## Acceptance Criteria

**AC1**
**Given** release x86_64, установленный на `emulator-5554`,
**When** открывают заметку `TEXT`,
**Then** ввод работает,
**And** панель даёт H1, H2, bold, italic, underline, strike — все шесть,
**And** скриншот и `uiautomator dump` приложены к evidence,
**And** в evidence нет текста чужих заметок (своя тестовая — можно), ни тикетов, ни токенов (AD-39).

**AC2**
**Given** три правки,
**When** WebView перезагружается,
**Then** текст тот же, дублей нет,
**And** в `yjs_updates` столько строк, сколько транзакций, и ни одной лишней,
**And** нативный `Y.Doc` остался владельцем: после перезагрузки состояние пришло из него, а не из кэша WebView.

**AC3**
**Given** выключенная сеть,
**When** открывают редактор,
**Then** он открывается (ассет локальный),
**And** ни одного сетевого запроса за ассетом — проверено отсутствием обращений к host за бандлом,
**And** панель форматирования доступна без сети (FR1).

**AC4**
**Given** документ с неизвестной схемой,
**When** его открывают на устройстве,
**Then** правка выключена,
**And** полоска `note-view-editor-read-only` видна,
**And** текст читается, второго экрана и кнопки повтора нет.

**AC5**
**Given** правка у предела,
**When** её пробуют,
**Then** видна полоска `note-view-document-too-large`,
**And** текст не пропал: заголовок и тело на месте,
**And** числа совпадают с тестом S5 (предел 524 288, `limitBytes` из отказа),
**And** второй константы и второго экрана нет и на устройстве.

**AC6**
**Given** гейты и границы,
**When** их проверяют,
**Then** `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0,
**And** `git diff` по `contracts/`, spine и `src/shared/api/transport.ts` пуст,
**And** `package.json` содержит только зависимости, объявленные в S1/S2, с точными версиями.

**AC7**
**Given** числа приёмки,
**When** их записывают,
**Then** в `measurements.md` появляется **новый** раздел `E4`, а разделы `S1–S3.4`, `G.1`, `E3H.*` не
переписываются,
**And** в разделе `E4` — числа S5 (143 405 Б при 100 КиБ, 27,35 %, коэффициент 1 350–1 485 Б/КиБ, бюджет
≈350–390 КиБ текста), время кодирования документа на правку и base64-моста (NFR8),
**And** первое число хвоста на реалистичной сессии с локальными удалениями (риск R3) — строками и байтами,
без смены критерия компакции,
**And** ни текста заметки, ни байтов апдейта, ни base64 в файле нет.

**AC8**
**Given** отчёт,
**When** его читают,
**Then** файл `_bmad-output/implementation-artifacts/epic-4-editor-final-report.md` содержит: стори, коммиты,
чем проверено, числа `E4`, отклонения, открытые вопросы (включая OQ1, OQ2, OQ3, R3),
**And** в нём нет ни текста заметок, ни тикетов, ни токенов, ни base64,
**And** `npm run ci` = 0, а хвост «что осталось» записан в `deferred-work.md`.

## Файлы/пути

- `_bmad-output/implementation-artifacts/measurements.md` — новый раздел `E4`; старые разделы не переписываются.
- `_bmad-output/implementation-artifacts/epic-4-editor-final-report.md` — итоговый отчёт (имя из PRD § 4 п. 11
  и `epics.md`; второго файла отчёта не заводится).
- `_bmad-output/implementation-artifacts/evidence/E4-*.png` — скриншоты приёмки; `uiautomator dump` без текста
  чужих заметок.
- `_bmad-output/implementation-artifacts/deferred-work.md` — что осталось (хвост Q1, awareness, undo/redo и т. п.).
- `contracts/`, `ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts` — **без diff**, только чтение.

## Проверка

```text
git status --porcelain
git diff --stat -- contracts
git diff --stat -- src/shared/api/transport.ts
git diff --stat -- _bmad-output/planning-artifacts/architecture
adb devices
cd android
.\gradlew.bat :app:assembleRelease -PreactNativeArchitectures=x86_64 --console=plain
adb install -r android/app/build/outputs/apk/release/app-release.apk
adb shell am force-stop com.sasaafanasienka.notespacesapp
adb shell am start -W -n com.sasaafanasienka.notespacesapp/.MainActivity
adb shell uiautomator dump /sdcard/window.xml
adb pull /sdcard/window.xml
cmd /c "adb exec-out screencap -p > %TEMP%\shot.png"
npx tsc --noEmit
npx oxlint
npx steiger ./src
npx vitest run
npm run ci
```

Установка — только на `emulator-5554`; другой AVD или телефон в этой приёмке не участвует (NFR10).
`npx steiger` без `./src` не запускать: падает на TTY.

## Вне объёма

Приёмка синхронизации (outbox/push/pull), checklist, awareness, undo/redo (OQ3 — вне объёма эпика).
Засев чужих заметок и правки backend. Правки `contracts/`, spine и `transport.ts`. Смена критерия компакции
(риск R3 только замеряется). Ослабление guard'ов ради чисел производительности. Логирование контента.

## Ссылки на AD

- AD-43 — ассет локальный, схема на границе, `clientID` не 1 — доказывается на устройстве, не только тестом.
- AD-44 — conformance: приёмка — часть определения готовности, тесты редактора отдельно от ядра.
- AD-45 — сборка фиксируется на сборке: release x86_64, без сетевых загрузок ассета, без переключателя среды.
- AD-39 — наблюдаемость без секретов и контента: ни текста заметок, ни тикетов, ни токенов в отчётах и evidence.
- AD-23 — ограниченная эксплуатация: штатные состояния (429, 1013, backoff) — не баг и не повод менять поведение.

## Задачи (чеклист)

- [x] Release x86_64 собран и установлен на `emulator-5554` (APK 42 676 125 Б, `install -r` → Success).
- [x] Ввод, H1/H2 и четыре mark'и на устройстве; скриншот и `uiautomator dump` приложены.
- [x] Три правки + перезагрузка WebView: текст цел, дублей нет, строк в `yjs_updates` столько, сколько транзакций (231 → 234, ровно +3; две перезагрузки — 234).
- [x] Офлайн: редактор открывается, запросов за ассетом нет (`EDITOR_NETWORK_MARKERS=none`, панель в dump).
- [x] Неизвестная схема: на устройстве недостижимо — сервер отвечает фатальным `DOCUMENT_SCHEMA_INVALID` на `schemaVersion = 2`; поведение закрыто тестами S4 и стражем разметки (отклонение 4 отчёта, evidence `E4-S6-schema-blocked.txt`).
- [x] Правка у предела: полоска `note-view-document-too-large`, текст на месте, числа = S5 (документ 524 117 Б, предел 524 288).
- [x] `measurements.md` § `E4`: 143 405 Б / 27,35 %, коэффициент, бюджет текста, кодирование, base64, хвост (100 строк / 7 124 Б).
- [x] Отчёт `epic-4-editor-final-report.md`: стори, коммиты, чем проверено, числа, отклонения, открытые вопросы.
- [x] `deferred-work.md` обновлён: что осталось (R3/Q1, AC4 на устройстве, живой сокет, диагностика скрипта).
- [x] Гейты 0, diff границ пуст. Коммит `feat(E4-S6): …` делает разработчик стори.

## Отчёт по сборке

**Что изменено.** Продуктовой поверхности стори не добавила: это приёмка. Но живой прогон вскрыл
два дефекта `editor-web`, без которых AC1–AC3 нечего было доказывать, и они исправлены минимально:

1. `editor-web/src/main.ts` — `dispatchTransaction` обращался к `const view` из замыкания, а
   `ySyncPlugin` в конструкторе `EditorView` уже отправляет первую транзакцию: на устройстве
   редактор не монтировался вовсе (`Cannot access 'view' before initialization`). Теперь обработчик
   берёт вид из `this` (ProseMirror вызывает `dispatchTransaction.call(view, tr)`).
2. `editor-web/src/main.ts` — канонизация marks и запись `ySyncPlugin` идут в одной транзакции Yjs.
   Раньше мост отправлял два апдейта на одну правку: первый с mark-атрибутами `{}` (не по
   контракту), второй с `true`. На устройстве это давало 5 строк `yjs_updates` на одно нажатие,
   а сервер закрывал сокет `DOCUMENT_SCHEMA_INVALID`. Теперь 3 нажатия — ровно 3 строки.
3. `src/pages/note-view/ui/NoteViewPage.tsx` — нативный `NoteTitle` в режиме правки убран: поле
   заголовка рисует сам редактор, дубль заголовка (отклонение 8 S3) снят; в `fallback` заголовок
   остался (UX-DR4).
4. `src/test/fixtures/bodyBudget.ts` — `clientID` документа замера закреплён
   (`BODY_BUDGET_CLIENT_ID = 0x7FFFFFFF`). Причина: `Y.Doc` выбирает `clientID` случайно, а его
   varuint пишется в заголовке каждой структуры — 4-байтовый даёт 133 009 Б вместо записанных в
   § G.1 135 184 Б, из-за чего тест S5 падал примерно в каждом шестом прогоне. С закреплённым
   `clientID` числа § G.1 воспроизводятся побайтово (три прогона подряд совпали).
5. `scripts/realtime-live-update.mts` — режимы `--body-bytes <n>` (детерминированное тело схемы v1,
   измерение размера на клоне до отправки, отказ `REFUSED_OVER_LIMIT` вместо порчи заметки) и
   `--schema-version <n>`; тело собирается из фиксированной фразы, печатаются только длины и коды.
6. `src/shared/lib/content/tail/__tests__/tailWithDeletions.test.ts` — тест-замер § `E4` (R3/Q1 и
   NFR8 при 350 КиБ).
7. `measurements.md` — новый § `E4`; `epic-4-editor-final-report.md` — итоговый отчёт;
   `deferred-work.md` — четыре записи; `evidence/E4-S6-*` — скриншоты и текстовые логи.
   `assets/editor/editor-web.bundle.ts` пересобран (387 839 Б, sha256 `747df525…02df`).

**Старые ожидания: что переписано и почему.** Ни один тест Epic 1–4 не ослаблен. Переписаны:

1. `src/test/fixtures/bodyBudget.ts` — `createBodyBudgetDocument` принимает `clientId`; по умолчанию
   закреплён. Это меняет не смысл § G.1, а его воспроизводимость: раньше число зависело от
   случайной длины `clientID`. Числа § G.1 в `measurements.md` не переписаны — они совпали.
2. `src/pages/note-view/ui/NoteViewPage.tsx` — заголовок в ветке редактора больше не рисуется
   страницей; `resolveNoteView` и его тесты не менялись (`showTitle` остаётся входом).

**Что проверено на устройстве и чем.**

- AC1: ввод и все шесть форматов — H1, H2, bold, italic, underline, strike — применены кнопками
  панели; `uiautomator` отдаёт WebView в accessibility-дерево, кнопки `editor-format-h1…strike` с
  `checked`; скриншот `evidence/E4-S6-formatting.png`, dump `evidence/E4-S6-formatting.txt`.
- AC2: 3 нажатия (по одной транзакции) → строки хвоста 231 → **234** (ровно +3); две перезагрузки
  WebView (закрыть/открыть заметку) → **234** строки и тот же текст (162 символа, 8 строк, дублей
  0); `[S3.1] note-open documentBytes=5199` в обоих открытиях. `evidence/E4-S6-reload.png|txt`.
- AC3: airplane-mode — редактор и панель на месте, сетевых маркеров в ассете нет
  (`EDITOR_NETWORK_MARKERS=none`, скан `asset.test.ts`). `evidence/E4-S6-offline.png|txt`.
- AC4: **не воспроизведён на стенде**: `--schema-version 2` → `SERVER_ERROR
  code=DOCUMENT_SCHEMA_INVALID fatal=true`, `WS_CLOSE 1002`; bootstrap такой документ не открывает.
  Поведение закрыто тестами S4 (`readOnly.test.ts`, `noteViewState.test.ts`, `noteSession.test.ts`).
  `evidence/E4-S6-schema-blocked.txt`; запись в `deferred-work.md`.
- AC5: тело доведено до 522 045 Б; после принятых вставок документ **524 117 Б**, правка отвергнута,
  полоска `note-view-document-too-large` с числом **524 288** видна, текст на месте; сервер в тот же
  момент закрыл сокет `MESSAGE_TOO_LARGE` — предел один. `evidence/E4-S6-document-limit.png|txt`.
- Расхождение зеркала после отказа: WebView показывал вставленные символы, которых в нативном
  документе нет; после перезагрузки текст снова пришёл из нативного документа (запись S5
  подтверждена на устройстве).

**Числа.**

| Метрика | Значение |
| --- | --- |
| `npx tsc --noEmit` | 0 |
| `npx oxlint` | 0 (`Found 0 warnings and 0 errors`, 338 файлов, 97 правил) |
| `npx steiger ./src` | 0 (`No problems found!`) |
| `npx vitest run` | 0 (**122** файла / **1320** тестов) |
| `npm run ci` | 0 |
| Release x86_64 | `BUILD SUCCESSFUL in 1m 59s`, APK **42 676 125 Б** |
| Ассет | **387 839 Б**, sha256 `747df525…02df`, `EDITOR_NETWORK_MARKERS=none` |
| Строки `yjs_updates` | 231 → **234** (+3 за 3 транзакции), после двух перезагрузок — **234** |
| Предел на устройстве | документ **524 117 Б**, отказ с `limitBytes = 524 288` |
| § `E4` хвост (R3/Q1) | **100 строк / 7 124 Б**, компакция `DV_DOES_NOT_COVER`, контроль без удалений — 0 строк |
| § `E4` NFR8 при 350 КиБ | проверка предела **15,1–24,3 мс**, полное кодирование **3,4–5,3 мс**, base64-мост **18,6–22,7 мс** / 3 сообщения / 636 409 символов |
| Диф границ | пусто (`contracts/`, spine, `transport.ts`, `src/protocol/`, `steiger.config.ts`, `package.json`) |

**Отклонения** (полностью — § 7 отчёта эпика): (1) TDZ `view` в `dispatchTransaction` — редактор не
монтировался, починено `this`; (2) пять строк на правку из-за отдельной транзакции канонизации marks
— починено объединением; (3) тест S5 был плавающим из-за случайного `clientID` — закреплён; (4) AC4
на стенде недостижим; (5) дубль заголовка снят на уровне страницы; (6) перезагрузка WebView на
устройстве — закрытие/открытие заметки (кнопки reload в UI нет); (7) рендерера в стеке нет
(наследуется); (8) Node 22.23.4 (OQ1); (9) `DOCUMENT_SCHEMA_INVALID` при живой правке наблюдался
один раз до починки, полного повторного прогона всех форматов на живом сокете не делали; (10)
расхождение зеркала после отказа воспроизведено; (11) `MESSAGE_TOO_LARGE` сервера у предела — тот же
предел, не баг; (12) `DOC_BYTES_BEFORE` в скрипте равен `_AFTER` (диагностика, вынесено в
`deferred-work.md`).

**Что отложено** (`deferred-work.md`): критерий компакции для delete set (Q1 — первое число есть),
устройство-сценарий read-only по чужой схеме, полный прогон шести форматов на живом сокете,
диагностика `DOC_BYTES_BEFORE` в скрипте.

**Открытые вопросы.** Новых, требующих решения до сдачи эпика, нет: OQ1 зафиксирован числами, OQ2
закрыт в S1, OQ3/Q2/Q3/Q11/Q16 остаются вне объёма, Q1 получил первое число и решение вынесено
отдельно.