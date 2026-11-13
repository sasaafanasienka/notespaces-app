---
title: 'E4-S6 — приёмка эпика на устройстве и отчёт'
type: 'feature'
created: '2026-11-13'
status: 'done'
route: 'dispatch'
review_loop_iteration: 0
baseline_commit: 3d5f9cbcb156697d2da78aa407f7c4c9619a58c4
context:
  - '{project-root}/_bmad-output/implementation-artifacts/epic-4-editor/stories/E4-S6-epic-acceptance-and-report.md'
  - '{project-root}/_bmad-output/implementation-artifacts/epic-4-context.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** S1–S5 влиты, но эпик ни разу не доказан на настоящем приложении: ввод, панель, перезагрузка
зеркала, офлайн-ассет, read-only по чужой схеме и полоска предела существуют в тестах и в коде, а на
`emulator-5554` не проверялись. Без этого «редактор работает» — утверждение, а не факт, и числа эпика
(§ G.1, § E4-S1…S5) не связаны с устройством.

**Approach:** прогнать release x86_64 на `emulator-5554` по каждому AC, снять скриншоты и `uiautomator
dump`, записать числа в **новый** раздел `measurements.md` § `E4` (включая первое число хвоста с
локальными удалениями — R3/Q1), собрать итоговый отчёт `epic-4-editor-final-report.md` и хвост в
`deferred-work.md`. Продуктовой поверхности стори не добавляет; правки кода допускаются только те,
без которых AC1–AC5 нельзя доказать (seed/диагностика), и они не меняют лимиты, критерий компакции,
контракт и слои.

## Boundaries & Constraints

**Always:** только `emulator-5554` (release x86_64, пакет `com.sasaafanasienka.notespacesapp`); установка
`adb -s emulator-5554`; скриншоты — `cmd /c "adb exec-out screencap -p > …"`; бинарные операции adb — только
с `-s`; числа — из существующих констант (`524 288`, `262 144`, `921 600`, `1 048 576`); staging-аккаунт
`notespaces.e2e.20261111215646@example.com`, пароль только из `.env.local`; в evidence — только своя
тестовая заметка и числа; § S1–S3.4, § G.1, § E3H.*, § E4-S1…S5 в `measurements.md` не переписываются.

**Never:** правки `contracts/`, `ARCHITECTURE-SPINE.md`, `src/shared/api/transport.ts`, `src/protocol/`,
`steiger.config.ts`; новые зависимости; второй лимит/полоска/экран; outbox, sync/push, sync/pull, change
feed, purge, rebase, awareness, undo/redo, checklist; смена критерия компакции по `DURABLE_STATE_VECTOR`;
ослабление guard'ов ради чисел; текст заметок (кроме своей тестовой), байты апдейтов, base64, тикеты,
токены, пароль в evidence, отчётах и логах; второй файл итогового отчёта; пуш, `--no-verify`, правки
`git config`, коммит `.env.local`.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Ввод и панель | release, `TEXT`, известная схема | шесть кнопок (`h1`,`h2`,`bold`,`italic`,`underline`,`strike`) применяются; скриншот + dump | если WebView не поднялся — нативный read-only, крэша нет |
| Перезагрузка зеркала | 3 правки, затем новый WebView | тот же текст, дублей 0; строк в `yjs_updates` = транзакциям; источник — нативный `Y.Doc` | состояние снова приходит по `ready` → `document` |
| Офлайн | сеть выключена, заметка уже в базе | редактор открывается, панель доступна, запросов за ассетом 0 | ошибок сети нет, баннер соединения штатный |
| Чужая схема | `meta.schemaVersion = 2` живым апдейтом | ввод выключен, полоска `note-view-editor-read-only`, текст читается | экрана/кнопки повтора нет |
| Предел | документ < 524 288, правка выводит за предел | полоска `note-view-document-too-large`, текст на месте, отказ `limitBytes = 524 288` | документ, база и сокет не меняются |

</frozen-after-approval>

## Code Map

- `_bmad-output/implementation-artifacts/epic-4-editor/stories/E4-S6-epic-acceptance-and-report.md` — AC1–AC8 и чеклист; отчёт по сборке пишется сюда.
- `_bmad-output/implementation-artifacts/measurements.md` — § G.1 (143 405 Б/27,35 %/1 350–1 485 Б/КиБ/≈350–390 КиБ) и § E4-S1…S5 (ассет, чанки, `commitLocalUpdate`, 10,25 мс) — только чтение, новый раздел `E4` в конец.
- `_bmad-output/implementation-artifacts/epic-3-hardening-final-report.md` — формат итогового отчёта (матрица AC → чем доказано, гейты, отклонения, открытые вопросы).
- `app/dev-content.tsx` — счётчики хвоста открытой заметки на release (`EXPO_PUBLIC_DEV_CONTENT_ROUTE=1`), единственный способ прочитать `yjs_updates` с устройства без доступа к базе; `getContentBudgetState().openNoteId`.
- `scripts/realtime-live-update.mts` — второй клиент staging (ticket → сокет → `SYNC` update); расширяется режимами количества тела и `meta.schemaVersion`, печатает только длины/коды.
- `src/widgets/editor-host/{ui/EditorHost.tsx,model/editorHost.ts}` — единственная дверь к WebView, `reloadCount`, `attach`/`reload`; здесь же `fallback`.
- `src/pages/note-view/{ui/NoteViewPage.tsx,model/noteViewState.ts}` — две ветки контента (редактор / нативный read-only), полоски, `describeDocumentLimit` (`524 288` только из `limitBytes`).
- `src/entities/note/model/{noteSession.ts,editorBridge.ts}` — `applyMirrorUpdate` (схема → предел → запись), `editable`/`readOnlyReason`, `documentBytes`; `readEditorDocument`.
- `src/shared/lib/content/{tail/outgoing.ts,tail/incoming.ts,document/measure.ts,compaction/*}` — `readLocalDocumentLimit`, `receiveRemoteUpdate`, `compactWithDurableStateVector` (ADR4: критерий не меняется).
- `src/pages/note-view/model/noteViewDiagnostics.ts` — logcat-строка `[S3.1] note-open … documentBytes=…` (числа без контента).
- `src/test/fixtures/bodyBudget.ts` — детерминированный генератор тела § G.1 (seed `20261113 + КиБ`).

## Tasks & Acceptance

**Execution:**
- [ ] `_bmad-output/implementation-artifacts/spec-e4-s6-epic-acceptance-and-report.md` — эта спека — фиксирует объём приёмки.
- [ ] `scripts/realtime-live-update.mts` — режимы `--body-bytes` (детерминированное тело v1, измерение размера до отправки) и `--schema-version` — иначе AC4/AC5 на устройстве нечем построить; печать только чисел.
- [ ] `src/shared/lib/content/tail/__tests__/tailWithDeletions.test.ts` — замер хвоста с локальными удалениями (R3/Q1) и стоимости кодирования/проверки предела при ~350 КиБ — числа § E4 без смены критерия.
- [ ] `measurements.md` — новый раздел `E4` — числа устройства, S5, NFR8 и первое число хвоста.
- [ ] `_bmad-output/implementation-artifacts/epic-4-editor-final-report.md` — итоговый отчёт — стори, коммиты, чем доказано, числа, отклонения, OQ1–OQ3/Q1/Q2/Q3/Q11/Q16.
- [ ] `_bmad-output/implementation-artifacts/deferred-work.md` — хвост «что осталось» — найденное на устройстве и отложенное.
- [ ] `evidence/E4-*.png`, `evidence/E4-*.txt` — скриншоты и dump'ы — доказательство без контента чужих заметок.

**Acceptance Criteria:**
- Given release x86_64 на `emulator-5554`, when открыта своя `TEXT`-заметка, then ввод и все шесть формат-кнопок работают, скриншот и `uiautomator dump` приложены.
- Given три правки, when WebView пересоздан, then текст тот же, дублей 0, строк в `yjs_updates` ровно по транзакциям, состояние пришло из нативного `Y.Doc`.
- Given сеть выключена, when открыта заметка, then редактор и панель работают, обращений за ассетом 0.
- Given чужой `schemaVersion = 2`, when заметка открыта, then ввод выключен, полоска `note-view-editor-read-only` видна, текст читается.
- Given правка у предела, when она сделана, then полоска `note-view-document-too-large` видна, текст на месте, `limitBytes = 524 288`, второй константы нет.
- Given гейты, when они прогнаны, then `tsc`/`oxlint`/`steiger ./src`/`vitest`/`npm run ci` — 0, diff границ пуст, в `package.json` только объявленные S1/S2 версии.
- Given `measurements.md`, when добавлен § `E4`, then старые разделы не переписаны, числа S5/кодирования/хвоста записаны, контента и base64 нет.
- Given отчёт, when его читают, then в нём стори, коммиты, чем проверено, числа, отклонения, открытые вопросы, и нет контента/тикетов/токенов.

## Implementation Notes

- Приёмка на `emulator-5554` вскрыла два дефекта `editor-web`, которых не видели S1–S5 (DOM-путь не
  поднимается в vitest): TDZ `view` в `dispatchTransaction` (редактор не монтировался) и отдельная
  транзакция канонизации marks (5 строк `yjs_updates` на правку, неконтрактный `{}` в первом
  апдейте, сервер закрывал сокет `DOCUMENT_SCHEMA_INVALID`). Оба исправлены в `editor-web/src/main.ts`
  без изменения протокола и лимитов.
- Дубль заголовка снят на уровне страницы: `NoteTitle` остался только в `fallback`, в режиме
  правки заголовок рисует бандл. `editor-web/` из-за этого не трогали.
- `clientID` в фикстуре § G.1 закреплён: размер снапшота зависел от длины varuint случайного
  `clientID`, из-за чего S5-тест падал примерно в каждом шестом прогоне. Числа § G.1 совпали.
- Второй клиент staging расширен режимами `--body-bytes` и `--schema-version` — иначе AC4/AC5 на
  устройстве нечем построить; печатаются только длины и коды.
- AC4 на стенде недостижим: сервер отвергает `schemaVersion=2` фатальным `DOCUMENT_SCHEMA_INVALID`;
  поведение read-only закрыто тестами S4, сценарий — в `deferred-work.md`.
- Постоянной диагностики в продукте не осталось: временные DIAG-строки из `EditorHost` и
  `editor-web` удалены, evidence снято до их удаления.

## Spec Change Log

## Review Triage Log

Слои ревью `bmad-build` (blind-hunter, edge-case-hunter, verification-gap) субагентами не
запускались: глубина делегирования в сессии исчерпана (как в S3–S5). Проведён самопроверочный
проход по диффу от `baseline_commit` и по evidence; находки:

| Находка | Вердикт | Чем закрыта |
| --- | --- | --- |
| Редактор на устройстве не монтируется (пустая HTML-заготовка) | high | исправлено: `dispatchTransaction` через `this`; проверено скриншотом и accessibility-деревом |
| Пять строк `yjs_updates` на одну правку; первый апдейт с `{}` | high | исправлено: канонизация в одной транзакции Yjs; 3 транзакции → +3 строки |
| Тест § G.1 плавает из-за случайного `clientID` (133 009 vs 135 184 Б) | high | исправлено: `BODY_BUDGET_CLIENT_ID` закреплён; три прогона совпали |
| AC4 «полоска read-only на устройстве» не доказан | high | не исправляется кодом: сервер не пропускает `schemaVersion=2`; тесты S4 + `deferred-work.md` |
| Дубль заголовка в режиме правки | medium | исправлено на уровне страницы; `fallback` сохраняет заголовок |
| `DOC_BYTES_BEFORE` в скрипте равен `_AFTER` | low | запись в `deferred-work.md` (инструмент приёмки, на выводы не влияет) |
| Сокет закрывался `DOCUMENT_SCHEMA_INVALID` при живой правке | medium | после объединения транзакций не воспроизведён в отдельных прогонах; полный прогон — в `deferred-work.md`, находка не закрыта молча |
| Перезагрузка WebView без кнопки в UI | low | false: кнопки reload в продукте нет намеренно; доказательство — закрытие/открытие заметки |

## Verification

**Commands:**
- `git rev-parse HEAD` — expected: `3d5f9cbcb156697d2da78aa407f7c4c9619a58c4` до начала.
- `adb -s emulator-5554 devices` — expected: `emulator-5554 device`.
- `cd android; .\gradlew.bat :app:assembleRelease -PreactNativeArchitectures=x86_64 --console=plain` — expected: BUILD SUCCESSFUL.
- `adb -s emulator-5554 install -r android\app\build\outputs\apk\release\app-release.apk` — expected: Success.
- `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — expected: код 0.
- `git diff --stat -- contracts src/shared/api/transport.ts _bmad-output/planning-artifacts/architecture package.json` — expected: пусто по границам, `package.json` — только объявленные S1/S2.

**Manual checks (if no CLI):**
- На экране заметки: шесть кнопок панели, применённые mark'и и заголовки видны; полоски read-only и предела — внутри `note-view-content`, кнопки повтора нет.
