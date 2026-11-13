---
story: E4-S6
epic: E4
title: "Приёмка эпика на устройстве и отчёт"
status: ready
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

- [ ] Release x86_64 собран и установлен на `emulator-5554`.
- [ ] Ввод, H1/H2 и четыре mark'и на устройстве; скриншот и `uiautomator dump` приложены.
- [ ] Три правки + перезагрузка WebView: текст цел, дублей нет, строк в `yjs_updates` столько, сколько транзакций.
- [ ] Офлайн: редактор открывается, запросов за ассетом нет.
- [ ] Неизвестная схема: правка выключена, полоска `note-view-editor-read-only` видна.
- [ ] Правка у предела: полоска `note-view-document-too-large`, текст на месте, числа = S5.
- [ ] `measurements.md` § `E4`: 143 405 Б / 27,35 %, коэффициент, бюджет текста, кодирование, base64, хвост.
- [ ] Отчёт `epic-4-editor-final-report.md`: стори, коммиты, чем проверено, числа, отклонения, открытые вопросы.
- [ ] `deferred-work.md` обновлён: что осталось (R3, awareness, undo/redo, синхронизация).
- [ ] Гейты 0, diff границ пуст. Коммит `feat(E4-S6): …` делает разработчик стори.

## Отчёт по сборке

<!-- Заполняет разработчик стори: что изменено, старые ожидания, числа гейтов, отклонения, открытые вопросы. -->
