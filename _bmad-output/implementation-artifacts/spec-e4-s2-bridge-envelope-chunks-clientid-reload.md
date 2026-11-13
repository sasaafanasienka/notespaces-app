---
title: 'E4-S2 — мост: конверт, чанки, clientID, восстановление зеркала'
type: 'feature'
created: '2026-11-13'
status: 'done'
baseline_commit: 'a4dfa5e14a9b7776abc1a6134e3e5f359e11365d'
route: 'dispatch'
review_loop_iteration: 0
context:
  - '{project-root}/_bmad-output/implementation-artifacts/epic-4-editor/stories/E4-S2-bridge-envelope-chunks-clientid-reload.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** S1 собрала бандл редактора, но он живёт сам по себе: слоя `widgets/editor-host` нет, обмена
`postMessage` нет, нативный `Y.Doc` и зеркало не связаны, `react-native-webview` не объявлен. Текст,
набранный в WebView, не попадает в нативный документ, а перезагрузка зеркала теряет правки.

**Approach:** добавить `src/widgets/editor-host` — единственное место импорта `react-native-webview` 14.0.1,
чистый протокол моста в `src/shared/lib/content/bridge` (числа — в `src/shared/config/editor.ts`) и
зеркальный клиент в `editor-web/src/bridge.ts` тем же кодеком base64. Композиция по AD-50: страница получает
порт моста из публичного API `entities/note` и отдаёт его виджету пропсами; виджет не импортирует
`shared/lib`, ассет и функции моста приходят сверху.

## Boundaries & Constraints

**Always:** владелец контента — нативный `Y.Doc`; WebView не персистит и не открывает соединений; мост не
пишет в базу и не шлёт кадры (это S3); конверт ровно `{v:1,type,b64}`; base64 — существующий кодек
`codec/base64.ts`; чанк 262 144 Б **исходных** байт и версия конверта — только из
`shared/config/editor.ts`; `clientID` зеркала случаен, ≠ 1 и ≠ нативному; отказы типизированы (AD-38);
`react-native-webview` — только в `src/widgets/editor-host`; `local/pages-no-shared-lib` не ослабляется.

**Never:** персист/`sendUpdate` (S3), read-only по схеме (S4), предел документа (S5), awareness, undo/redo,
батчинг в зеркале, правки `contracts/`, spine, `transport.ts`, `src/protocol/`, `steiger.config.ts`;
логирование текста, байтов, base64; WebView в тестах; реальные таймеры в тестах; зависимости сверх
`react-native-webview` 14.0.1.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| MIRROR_READY | зеркало смонтировалось, шлёт `{v:1,type:'ready',b64:''}` | мост отдаёт состояние нативного `Y.Doc` чанками `document` + `end` | нет документа — `document`/`end` без байтов |
| LARGE_DOC | состояние 300 000 Б | ≥ 2 чанка, каждый ≤ 262 144 Б исходных байт, обратная сборка байт-в-байт | чанк сверх лимита → `CHUNK_TOO_LARGE` |
| MIRROR_UPDATE | правка в зеркале, чанки `update` + `end` | апдейт применён к нативному `Y.Doc`, `accepted = 1` | отказ разбора → `refused`, документ не меняется |
| BAD_ENVELOPE | `v:2`, неизвестный `type`, лишнее поле, битый base64 | типизированный код отказа, ни `Y.Doc`, ни база не меняются | `UNSUPPORTED` / `MALFORMED` / `MALFORMED_BASE64` |
| RELOAD | три правки в зеркале, WebView пересоздан | новый `clientID`, состояние снова из нативного документа, дублей блоков и marks нет | — |
| WEBVIEW_FAILED | `onError` / процесс WebView упал | статус `unavailable`, виджет отдаёт нативный read-only проп `fallback` | крэша нет, экраны `unavailable`/`error` не меняются |
| NOT_TEXT | `CHECKLIST` или `schemaVersion ≠ 1` | порт моста не создаётся, страница рисует нативный read-only | — |

</frozen-after-approval>

## Code Map

- `src/shared/config/editor.ts` — версия конверта, чанк 262 144 Б, закрытый список `type`, origin зеркала.
- `src/shared/lib/content/bridge/{envelope,chunking,session,clientId,index}.ts` — чистый протокол; `session`
  собирает/разбирает последовательности и не знает про `Y.Doc` (порты `readState`/`applyUpdate`).
- `src/shared/lib/content/{index,document/open}.ts` — публичный экспорт моста; страховка «`clientID` ≠ 1» при
  сборке нативного документа; `readDocumentSchemaVersion` для гейта редактора.
- `src/entities/note/{model/editorBridge.ts,model/noteSession.ts,model/useOpenNote.ts,index.ts}` — дверь к
  мосту: `readEditorDocument()` на контроллере, порт `EditorBridgePort`, ассет через `@/assets/editor/...`.
- `src/widgets/editor-host/{index.ts,ui/EditorHost.tsx,model/editorHost.ts}` — единственный импорт
  `react-native-webview`; чистая модель жизненного цикла (React Compiler, NFR7).
- `editor-web/src/{main,bridge}.ts` — зеркальный клиент: `ready`, приём чанков, отправка после каждой
  транзакции, `clientID` из инъекции; тот же `codec/base64.ts` и те же константы (относительные импорты).
- `src/pages/note-view/ui/NoteViewPage.tsx` — монтирует `EditorHost` только при `TEXT` и известной схеме;
  `CHECKLIST`/отказ — существующий `NoteBody`.
- `src/test/editor/boundaries.test.ts` — ожидание «`react-native-webview` отсутствует» из S1 переписывается
  на «ровно 14.0.1»: это и есть AC7 стори.
- `src/test/setup.ts`, `vitest.config.ts` — не меняются: сеть бросает, тесты только `src/**/*.test.ts`.

## Tasks & Acceptance

**Execution:**
- [x] `src/shared/config/editor.ts` — числа и закрытый список `type` — единственный источник протокола.
- [x] `src/shared/lib/content/bridge/*` — конверт, чанки, сборка последовательности, отказы, `clientID`.
- [x] `src/shared/lib/content/index.ts`, `document/open.ts`, `document/schema.ts` — публичный API и guard `clientID ≠ 1`.
- [x] `editor-web/src/bridge.ts`, `main.ts` — зеркало отвечает `ready`, принимает документ, шлёт апдейты без батчинга; пересобрать ассет.
- [x] `src/entities/note/*` — `readEditorDocument`, порт моста, гейт `TEXT` + схема, ассет.
- [x] `src/widgets/editor-host/*` — модель, `EditorHost`, публичный API; `react-native-webview` только здесь.
- [x] `src/pages/note-view/ui/NoteViewPage.tsx` — монтирование и `fallback`.
- [x] Тесты: конверт/чанки/отказы, `clientID` на многих созданиях, перезагрузка без дублей, модель виджета, скан импорта WebView, зеркальный клиент на фейковом канале.
- [x] `package.json`/`package-lock.json` — `react-native-webview` 14.0.1 ровно, без диапазона.
- [x] `measurements.md` § E4-S2, отчёт в файле стори, один коммит.

**Acceptance Criteria:**
- Given нативный документ 100 КиБ и документ > 262 144 Б, when он уходит в зеркало, then чанки ≤ 262 144 Б исходных байт, base64 канонический из общего кодека, сборка совпадает с `Y.encodeStateAsUpdate`.
- Given сообщение с чужим `v`, неизвестным `type`, лишним полем или битым base64, when его разбирают, then возвращается код отказа, `Y.Doc` и база не меняются, логов нет.
- Given несколько созданий зеркала, when его `clientID` сравнивают, then он случаен, ≠ 1 и ≠ `clientID` нативного документа.
- Given три правки в зеркале и пересоздание WebView, when зеркало снова просит состояние, then текст и marks те же, дублей нет, правки есть в нативном `Y.Doc`.
- Given `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci`, when их гоняют, then код 0; release x86_64 собирается.

## Implementation Notes

## Spec Change Log

## Review Triage Log

## Design Notes

Разделение «протокол ↔ транспорт»: `shared/lib/content/bridge` знает конверт, чанки и типизированные отказы,
но не знает `Y.Doc` — он получает `readState`/`applyUpdate`. Виджет не знает ни конверта, ни констант: он
получает от страницы порт `{ mirrorClientId, encodeDocument, receive, observe }` и только передаёт готовые
строки в `WebView.postMessage`. Зеркальный клиент в `editor-web` использует те же модули относительным
импортом: второго кодировщика base64 не появляется (AC1).

## Verification

**Commands:**
- `npx tsc --noEmit`, `npx oxlint`, `npx steiger ./src`, `npx vitest run`, `npm run ci` — код 0.
- `npx vitest run src/shared/lib/content/bridge` и `npx vitest run src/widgets/editor-host` — точечные прогоны.
- `npm run editor:build` — ассет пересобран, `EDITOR_NETWORK_MARKERS=none`.
- `cd android; .\gradlew.bat :app:assembleRelease -PreactNativeArchitectures=x86_64 --console=plain` — BUILD SUCCESSFUL.
